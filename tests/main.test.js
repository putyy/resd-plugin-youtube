const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function plugin() {
  const context = vm.createContext({});
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../main.js'), 'utf8'), context);
  return context;
}

function observedResponse(rawURL, statusCode = 200, headers = {}) {
  const url = new URL(rawURL);
  return {request: {url: rawURL, host: rawURL.split('/')[2], path: url.pathname, headers},
    response: {statusCode}};
}

function correlationAPI() {
  const aliases = new Map();
  return {correlate: {
    register({groupKey, trackId, role, aliases: keys}) {
      for (const key of keys) {
        const entries = aliases.get(key) || [];
        if (!entries.some(ref => ref.groupKey === groupKey && ref.trackId === trackId && ref.role === role)) {
          entries.push({groupKey, trackId, role});
        }
        aliases.set(key, entries);
      }
    },
    find(key) { return aliases.get(key) || null; },
  }};
}

function fixture(name) {
  return JSON.parse(fs.readFileSync(path.join(__dirname, '../fixtures', name + '.json'), 'utf8'));
}

test('incremental preview pairs the observed tracks in either order, keeping the original addresses', () => {
  const {observations: [metadata, video, audio], expected} = fixture('video-detail');
  for (const order of [[video, audio], [audio, video]]) {
    const api = correlationAPI();
    const tracks = new Map();
    for (const obs of [metadata, ...order]) {
      // Each hook has a fresh runtime. Like the host, merge tracks by ID and
      // preserve URLs/headers when an update contains only a reference.
      const resource = plugin().onObservation(obs, api).resources[0];
      for (const track of resource.tracks) {
        tracks.set(track.id, {...tracks.get(track.id), ...track});
      }
      if (obs !== order[1]) {
        assert.equal(resource.preview?.audioTrackId, undefined);
        continue;
      }
      const ids = [resource.preview.trackId, resource.preview.audioTrackId];
      assert.deepEqual(ids, ['video-137', 'audio-140']);
      assert.equal(resource.tracks.filter(t => t.url).length, 1);
      const plan = plugin().createDownloadPlan({resource: {...resource, tracks: [...tracks.values()]},
        options: {selectedTrackIds: ids}});
      assert.deepEqual(Array.from(plan.inputs, input => input.url), expected.resourceUrls);
      assert.deepEqual(Array.from(plan.inputs, input => input.id), ids);
    }
  }
});

test('preview references never cross videos or treat an unresolved placeholder as downloadable', () => {
  const api = correlationAPI();
  const [metadata, video, audio] = fixture('video-detail').observations;
  const p = plugin();
  p.onObservation(metadata, api);
  p.onObservation(audio, api);
  const other = observedResponse('https://r1---sn-example.googlevideo.com/videoplayback?id=other&itag=137&mime=video%2Fmp4',
    206, {Referer: ['https://www.youtube.com/watch?v=sampleVid01']});
  assert.equal(p.onObservation(other, api).resources[0].preview.audioTrackId, undefined);
  const unmerged = p.onObservation(video, api).resources[0];
  assert.equal(unmerged.preview.audioTrackId, 'audio-140');
  assert.equal(p.createDownloadPlan({resource: unmerged}), null);
});

test('late playback ranges retain the preferred quality and its compatible audio', () => {
  for (const [quality, ids] of [['lowest', ['video-136', 'audio-140']], ['best', ['video-248', 'audio-251']]]) {
    const api = correlationAPI();
    let resource;
    for (const [itag, mime] of [[136, 'video/mp4'], [251, 'audio/webm'], [248, 'video/webm'],
      [140, 'audio/mp4'], [136, 'video/mp4']]) {
      const obs = observedResponse('https://r1---sn-example.googlevideo.com/videoplayback?id=fixture&itag=' + itag +
        '&mime=' + encodeURIComponent(mime), 206, {Referer: ['https://www.youtube.com/watch?v=sampleVid01']});
      obs.settings = {quality};
      resource = plugin().onObservation(obs, api).resources[0];
    }
    assert.deepEqual([resource.preview.trackId, resource.preview.audioTrackId], ids);
    assert.equal(new Set(resource.tracks.map(track => track.id)).size, resource.tracks.length);
  }
});

test('preview follows quality and container selection without adding audio to muxed or HLS video', () => {
  const p = plugin();
  const format = (itag, mimeType) => ({itag, mimeType,
    url: 'https://r1---sn-example.googlevideo.com/videoplayback?id=fixture&itag=' + itag});
  const adaptiveFormats = [format(136, 'video/mp4'), format(248, 'video/webm'),
    format(140, 'audio/mp4'), format(251, 'audio/webm')];
  const select = (quality, streamingData) => {
    const obs = fixture('video-detail-progressive').observation;
    const payload = JSON.parse(obs.response.body);
    if (streamingData) payload.streamingData = streamingData;
    obs.response.body = JSON.stringify(payload);
    obs.settings = {quality};
    return p.onObservation(obs, correlationAPI()).resources[0];
  };
  for (const [quality, ids] of [['lowest', ['video-136', 'audio-140']], ['best', ['video-248', 'audio-251']]]) {
    const resource = select(quality, {adaptiveFormats});
    assert.deepEqual([resource.preview.trackId, resource.preview.audioTrackId], ids);
    const plan = p.createDownloadPlan({resource, options: {settings: {quality}}});
    assert.deepEqual(Array.from(plan.inputs, input => input.id), ids);
    const previewPlan = p.createDownloadPlan({resource, options: {selectedTrackIds: ids}});
    assert.deepEqual(Array.from(previewPlan.inputs, input => input.id), ids);
  }
  const progressive = select('best');
  assert.equal(progressive.preview.trackId, 'muxed-18');
  assert.equal(progressive.preview.audioTrackId, undefined);
  const formats = JSON.parse(fixture('video-detail-progressive').observation.response.body).streamingData.formats;
  const withAudio = select('best', {formats, adaptiveFormats: [format(140, 'audio/mp4')]});
  assert.equal(withAudio.preview.trackId, 'muxed-18');
  assert.equal(withAudio.preview.audioTrackId, undefined);
  const hls = select('best', {hlsManifestUrl: 'https://r1---sn-example.googlevideo.com/fixture.m3u8'});
  assert.equal(hls.preview.trackId, 'hls');
  assert.equal(hls.preview.audioTrackId, undefined);
});

test('YouTube playback fragments are claimed without inventing uncorrelated or SABR tracks', () => {
  const p = plugin();
  const api = {log() {}, correlate: {find() { return []; }}};
  const base = 'https://r1---sn-example.googlevideo.com:443/videoplayback';
  for (const status of [200, 206]) {
    for (const query of ['source=youtube&sabr=1', 'source=youtube&itag=137&range=0-1023',
      'source=youtube&itag=140&rn=2', 'itag=137&range=1024-2047']) {
      const result = p.onObservation(observedResponse(base + '?' + query, status,
        {Range: ['bytes=0-1023'], Referer: ['https://www.youtube.com/']}), api);
      assert.equal(result.handled, true, query);
      assert.equal(result.resources.length, 0, 'fragments must not become fake complete tracks');
    }
  }
});

test('correlated media still emits its video resource with or without a source parameter', () => {
  const p = plugin();
  const api = {log() {}, correlate: {find() {
    return [{groupKey: 'youtube:sampleVid01', role: 'video', trackId: 'video-137'}];
  }}};
  for (const source of ['', '&source=youtube']) {
    const result = p.onObservation(observedResponse('https://r1---sn-example.googlevideo.com/videoplayback' +
      '?id=fixture&itag=137&mime=video%2Fmp4&range=0-1023' + source, 206), api);
    assert.equal(result.handled, true);
    assert.equal(result.resources[0].groupKey, 'youtube:sampleVid01');
    assert.equal(result.resources[0].tracks.length, 1);
  }
});

test('unattributed and other-service GoogleVideo traffic retains generic detection', () => {
  const p = plugin();
  const api = {log() {}, correlate: {find() { return []; }}};
  for (const url of [
    'https://r1---sn-example.googlevideo.com/videoplayback?source=webdrive&itag=137',
    'https://r1---sn-example.googlevideo.com/videoplayback?itag=137',
    'https://r1---sn-example.googlevideo.com/videoplayback?itag=invalid',
    'https://r1---sn-example.googlevideo.com/videoplayback?sabr=1',
    'https://r1---sn-example.googlevideo.com/other?source=youtube',
    'https://r1---sn-example.googlevideo.com/videoplayback-other?source=youtube',
    'https://googlevideo.com.evil.example/videoplayback?source=youtube',
  ]) assert.notEqual(p.onObservation(observedResponse(url), api).handled, true, url);
  const otherService = observedResponse('https://r1---sn-example.googlevideo.com/videoplayback?source=webdrive&itag=137',
    200, {Referer: ['https://www.youtube.com/']});
  assert.notEqual(p.onObservation(otherService, api).handled, true);
  assert.notEqual(p.onObservation(observedResponse('https://r1---sn-example.googlevideo.com/videoplayback?source=youtube', 403), api).handled, true);
});

test('only video thumbnails and YouTube search sounds are hidden as page assets', () => {
  const p = plugin();
  const api = {log() {}, correlate: {find() { return []; }}};
  for (const url of [
    'https://i.ytimg.com/vi/sampleVid01/hqdefault.jpg?fixture=1',
    'https://i1.ytimg.com:443/vi/sampleVid01/hqdefault.jpg',
    'https://i.ytimg.com/vi_webp/sampleVid01/maxresdefault.webp',
    ...['open', 'failure', 'no_input', 'success'].map(name => 'https://www.youtube.com:443/s/search/audio/' + name + '.mp3'),
  ]) {
    const result = p.onObservation(observedResponse(url), api);
    assert.equal(result.handled, true, url);
    assert.equal(result.resources.length, 0);
  }
  for (const url of [
    'https://i.ytimg.com/other/sampleVid01/hqdefault.jpg',
    'https://i.ytimg.com/vi/invalid/hqdefault.jpg',
    'https://i.ytimg.com/vi/sampleVid01/video.mp4',
    'https://i.ytimg.com.evil.example/vi/sampleVid01/hqdefault.jpg',
    'https://other.example/vi/sampleVid01/hqdefault.jpg',
    'https://www.youtube.com/music/success.mp3',
    'https://other.example/s/search/audio/success.mp3',
  ]) assert.notEqual(p.onObservation(observedResponse(url), api).handled, true, url);
});

test('asset observation rules use existing domains and do not read response bodies', () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(__dirname, '../plugin.json'), 'utf8'));
  for (const [host, path] of [['*.ytimg.com', '/vi/*'], ['*.ytimg.com', '/vi_webp/*'],
    ...['youtube.com', 'www.youtube.com', 'm.youtube.com'].map(host => [host, '/s/search/audio/*'])]) {
    const rule = manifest.match.find(rule => rule.host === host && rule.path === path);
    assert.ok(rule, host + path);
    assert.equal(rule.stage, 'response');
    assert.equal(rule.readBody, false);
    assert.ok(manifest.permissions.domains.includes(host));
  }
});

test('SABR-only resources offer desktop capture without a ready download track', () => {
  const p = plugin();
  const resource = p.playerResource({
    playabilityStatus: {status: 'OK'},
    videoDetails: {videoId: 'sampleVid01', title: 'Fixture'},
    streamingData: {serverAbrStreamingUrl: 'https://r1---sn-example.googlevideo.com/videoplayback?sabr=1'},
  }, {url: 'https://www.youtube.com/watch?v=sampleVid01'}, {
    log() {}, correlate: {find() { return []; }, register() {}},
  });
  assert.equal(resource.actions[0].id, 'capture-download');
  assert.equal(resource.actions[0].data.videoId, 'sampleVid01');
  assert.equal(resource.tracks.length, 0);
  assert.equal(resource.requiredTracks[0], 'video');
});

test('page settings only disclose the button flag, defaulting to false', () => {
  const p = plugin();
  for (const enabled of [undefined, false, true]) {
    const result = p.onPageMessage({type: 'page-ready'}, {settings: {injectDownloadButton: enabled, privateValue: 'not-for-the-page'}}, {});
    assert.equal(result.data.injectDownloadButton, enabled === true);
    assert.deepEqual(Object.keys(result.data), ['injectDownloadButton']);
  }
});

test('player announcement publishes a partial actionable resource without auto download', () => {
  const p = plugin();
  const message = {type: 'player-ready', videoId: 'sampleVid01', title: 'Example video', lengthSeconds: 60,
    pageUrl: 'https://www.youtube.com/watch?v=sampleVid01'};
  // The session URL may still point to the previous video after SPA navigation.
  const context = {origin: 'https://www.youtube.com', scriptId: 'media-source-capture',
    pageUrl: 'https://www.youtube.com/watch?v=otherVid001', settings: {injectDownloadButton: false}};
  const result = p.onPageMessage(message, context, {});
  assert.equal(result.ok, true);
  assert.notEqual(result.autoDownload, true);
  assert.equal(result.resources[0].tracks.length, 0);
  assert.equal(result.resources[0].requiredTracks[0], 'video');
  assert.equal(result.resources[0].actions[0].data.videoId, 'sampleVid01');
  assert.equal(result.resources[0].groupKey, 'youtube:sampleVid01');
  for (const invalid of [
    {...message, videoId: 'invalid'},
    {...message, pageUrl: 'https://other.example/watch?v=sampleVid01'},
    {...message, pageUrl: 'https://www.youtube.com/watch?v=otherVid001'},
    {...message, title: 'x'.repeat(501)},
    {...message, lengthSeconds: '60'},
    {...message, lengthSeconds: Infinity},
  ]) {
    assert.equal(p.onPageMessage(invalid, context, {}).ok, false);
  }
});

test('completed capture prefers captured tracks over previously observed URLs', () => {
  const p = plugin();
  const plan = p.createDownloadPlan({resource: {
    metadata: {'youtube.captureMode': 'media-source'},
    tracks: [
      {id: 'muxed-18', role: 'video', url: 'https://r1---sn-example.googlevideo.com/videoplayback', width: 1920},
      {id: 'muxed-capture-0', role: 'video', executor: 'capture-file', captureKey: 'youtube:sampleVid01:mse:0', extension: '.mp4'},
    ],
  }, options: {}});
  assert.equal(plan.inputs[0].executor, 'capture-file');
});

test('capture keys accept legacy and isolated runs but reject mismatched indices', () => {
  const p = plugin();
  const base = {index: 0, role: 'video', mime: 'video/mp4', size: 100};
  const key = 'youtube:sampleVid01:mse:0';
  assert.ok(p.captureTrack({...base, captureKey: key}, 'sampleVid01', false));
  assert.ok(p.captureTrack({...base, captureKey: key + ':' + 'a'.repeat(32) + ':1'}, 'sampleVid01', false));
  assert.equal(p.captureTrack({...base, index: 1, captureKey: key}, 'sampleVid01', false), null);
  assert.equal(p.captureTrack({...base, captureKey: key}, 'otherVid001', false), null);
});

test('Shorts IDs come from the exact path, not an unrelated query parameter', () => {
  const p = plugin();
  assert.equal(p.youtubeVideoID('https://www.youtube.com/shorts/sampleVid01?v=otherVid001'), 'sampleVid01');
  for (const value of [
    'https://other.example/shorts/sampleVid01',
    'https://www.youtube.com.evil.example/shorts/sampleVid01',
    'https://www.youtube.com@other.example/shorts/sampleVid01',
    'https://www.youtube.com/shorts/sampleVid01/extra',
    'https://www.youtube.com/shorts/invalid?v=sampleVid01',
  ]) assert.equal(p.youtubePage(value), null);
  assert.equal(p.youtubeVideoID('https://www.youtube.com/watch?v=sampleVid01'), 'sampleVid01');
  assert.equal(p.youtubeVideoID('https://youtu.be/sampleVid01'), 'sampleVid01');
});

test('Shorts announcement and completion preserve the Shorts link and validate origin', () => {
  const p = plugin();
  const context = {origin: 'https://www.youtube.com', scriptId: 'media-source-capture',
    pageUrl: 'https://www.youtube.com/shorts/otherVid001'};
  const message = {type: 'player-ready', videoId: 'sampleVid01', title: 'Shorts fixture', lengthSeconds: 16,
    pageUrl: 'https://www.youtube.com/shorts/sampleVid01'};
  const announced = p.onPageMessage(message, context, {});
  assert.equal(announced.ok, true);
  assert.equal(announced.resources[0].source.pageUrl, message.pageUrl);
  assert.equal(announced.resources[0].actions[0].data.videoId, 'sampleVid01');
  assert.notEqual(announced.autoDownload, true);
  const completed = {...message, type: 'capture-complete', tracks: [
    {index: 0, role: 'video', mime: 'video/mp4', size: 100, captureKey: 'youtube:sampleVid01:mse:0'},
  ]};
  const result = p.onPageMessage(completed, context, {log() {}});
  assert.equal(result.ok, true);
  assert.equal(result.autoDownload, true);
  assert.equal(result.resources[0].source.pageUrl, message.pageUrl);
  for (const type of ['player-ready', 'capture-complete']) {
    for (const pageUrl of ['https://other.example/shorts/sampleVid01',
      'https://m.youtube.com/shorts/sampleVid01', 'https://www.youtube.com/shorts/otherVid001']) {
      assert.equal(p.onPageMessage({...completed, type, pageUrl}, context, {}).ok, false);
    }
  }
});

function captureMessage() {
  return {type: 'capture-complete', videoId: 'sampleVid01', title: 'Capture fixture',
    pageUrl: 'https://www.youtube.com/shorts/sampleVid01',
    tracks: [{index: 0, role: 'video', mime: 'video/mp4', size: 100, captureKey: 'youtube:sampleVid01:mse:0'}]};
}

const captureContext = {origin: 'https://www.youtube.com', scriptId: 'media-source-capture',
  pageUrl: 'https://www.youtube.com/watch?v=otherVid001'};

test('completed split capture previews its cache files and keeps default downloads on the capture', () => {
  const p = plugin();
  const message = captureMessage();
  message.tracks.push({index: 1, role: 'audio', mime: 'audio/mp4', size: 20, captureKey: 'youtube:sampleVid01:mse:1'});
  const resource = p.onPageMessage(message, captureContext, {}).resources[0];
  assert.ok(resource.capabilities.includes('preview'));
  const ids = [resource.preview.trackId, resource.preview.audioTrackId];
  assert.deepEqual(ids, ['capture-video-0', 'capture-audio-1']);
  const preview = p.createDownloadPlan({resource, options: {selectedTrackIds: ids}});
  assert.deepEqual(Array.from(preview.inputs, input => input.captureKey), message.tracks.map(t => t.captureKey));
  const networkIDs = ['video-137', 'audio-140'];
  resource.tracks.push(...networkIDs.map(id => ({id, role: id.split('-')[0], executor: 'http-file',
    url: 'https://r1---sn-example.googlevideo.com/videoplayback?itag=' + id.split('-')[1]})));
  resource.preview = {renderer: 'video', trackId: networkIDs[0], audioTrackId: networkIDs[1]};
  const network = p.createDownloadPlan({resource, options: {selectedTrackIds: networkIDs}});
  assert.deepEqual(Array.from(network.inputs, input => input.id), networkIDs);
  assert.deepEqual(Array.from(p.createDownloadPlan({resource}).inputs, input => input.id), ids);
});

test('capture validation canonicalizes HTTPS authorities without folding paths or video IDs', () => {
  const p = plugin();
  for (const origin of ['https://www.youtube.com', 'https://www.youtube.com:443', 'HTTPS://WWW.YOUTUBE.COM:443']) {
    for (const pageUrl of ['https://www.youtube.com/shorts/sampleVid01',
      'HTTPS://WWW.YOUTUBE.COM:443/shorts/sampleVid01', 'https://www.youtube.com:443/watch?v=sampleVid01']) {
      const message = {...captureMessage(), pageUrl};
      for (const type of ['capture-validate', 'capture-complete']) {
        const result = p.onPageMessage({...message, type}, {...captureContext, origin}, {});
        assert.equal(result.ok, true, origin + ' ' + pageUrl);
        if (type === 'capture-validate') {
          assert.equal(result.data.captureProtocol, 'capture-validation-v1');
          assert.equal(result.resources, undefined);
          assert.notEqual(result.autoDownload, true);
        } else assert.equal(result.autoDownload, true);
      }
      assert.equal(p.onPageMessage({...message, type: 'player-ready', lengthSeconds: 16}, {...captureContext, origin}, {}).ok, true);
    }
  }
  for (const origin of ['http://www.youtube.com', 'https://www.youtube.com:444',
    'https://www.youtube.com.evil.example', 'https://www.youtube.com@evil.example',
    'https://user@www.youtube.com', 'https://www.youtube.com/', 'https://www.youtube.com\n']) {
    assert.equal(p.youtubeOrigin(origin), '', origin);
  }
  for (const pageUrl of ['https://www.youtube.com/SHORTS/sampleVid01',
    'https://www.youtube.com/shorts/sampleVid01\n', 'https://www.youtube.com:444/shorts/sampleVid01']) {
    assert.equal(p.youtubePage(pageUrl), null);
  }
  assert.equal(p.onPageMessage({...captureMessage(), videoId: 'SampleVid01'}, captureContext, {}).ok, false);
});

test('preflight and completion reject the same invalid identity with bounded non-secret diagnostics', () => {
  const p = plugin();
  const secret = 'fixture-private-token';
  const message = captureMessage();
  const cases = [
    [message, null, 'context_missing'],
    [message, {...captureContext, scriptId: secret}, 'script_mismatch'],
    [{...message, pageUrl: 'https://other.example/private?token=' + secret}, captureContext, 'page_invalid'],
    [{...message, pageUrl: undefined}, captureContext, 'page_invalid'],
    [{...message, pageUrl: 42}, captureContext, 'page_invalid'],
    [{...message, videoId: secret}, captureContext, 'video_id_invalid'],
    [{...message, videoId: 42}, captureContext, 'video_id_invalid'],
    [{...message, videoId: 'otherVid001'}, captureContext, 'video_mismatch'],
    [message, {...captureContext, origin: 'null'}, 'origin_invalid'],
    [message, {...captureContext, origin: 'https://other.example/?token=' + secret}, 'origin_invalid'],
    [message, {...captureContext, origin: 'https://m.youtube.com'}, 'origin_mismatch'],
  ];
  for (const [input, context, code] of cases) {
    for (const type of ['capture-validate', 'capture-complete']) {
      const logs = [];
      const result = p.onPageMessage({...input, type}, context, {log(message) { logs.push(message); }});
      assert.equal(result.ok, false);
      assert.equal(result.data.validation.code, code);
      assert.ok(result.error.length > 0);
      assert.equal(result.resources, undefined);
      assert.notEqual(result.autoDownload, true);
      assert.deepEqual(Object.keys(result.data.validation).sort(), ['checks', 'code']);
      assert.equal(Object.keys(result.data.validation.checks).length, 7);
      assert.ok(Object.values(result.data.validation.checks).every(value => typeof value === 'boolean'));
      assert.ok(!/fixture-private-token|https:|sampleVid01|otherVid001/.test(JSON.stringify({result, logs})));
    }
  }
});
