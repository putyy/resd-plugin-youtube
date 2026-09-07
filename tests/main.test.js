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
