const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function pageHarness() {
  function MediaSource() { this.sourceBuffers = []; }
  MediaSource.prototype.addSourceBuffer = function () {
    const buffer = new SourceBuffer();
    this.sourceBuffers.push(buffer);
    return buffer;
  };
  function SourceBuffer() {
    this.listeners = new Map();
    this.buffered = {length: 0, start() {}, end() {}};
    this.updating = false;
    this.mode = 'segments';
    this.timestampOffset = 0;
    this.appendWindowStart = 0;
    this.appendWindowEnd = Infinity;
  }
  SourceBuffer.prototype.addEventListener = function (name, fn) {
    if (!this.listeners.has(name)) this.listeners.set(name, new Set());
    this.listeners.get(name).add(fn);
  };
  SourceBuffer.prototype.removeEventListener = function (name, fn) { this.listeners.get(name)?.delete(fn); };
  SourceBuffer.prototype.dispatch = function (name) { for (const fn of this.listeners.get(name) || []) fn.call(this); };
  SourceBuffer.prototype.appendBuffer = function () { if (this.rejectAppend) throw new Error('fixture rejected append'); };
  SourceBuffer.prototype.changeType = function () {};
  SourceBuffer.prototype.abort = function () {};
  const reports = [];
  const claims = [];
  const announcements = [];
  const elements = [];
  const roots = [];
  const logs = [];
  const aborted = [];
  const retryStorage = new Map();
  let objectURLCount = 0;
  class PageURL extends URL {}
  PageURL.createObjectURL = () => 'blob:https://www.youtube.com/fixture-' + (++objectURLCount);
  const playerData = {video_id: 'sampleVid01', title: 'Page fixture'};
  const media = {readyState: 1, duration: 60, mediaKeys: null, currentTime: 0, paused: true, loop: false,
    async play() { this.paused = false; }, pause() { this.paused = true; }};
  const context = vm.createContext({
    console: Object.fromEntries(['info', 'warn', 'error', 'log'].map(level =>
      [level, message => logs.push({level, message})])),
    window: {MediaSource, SourceBuffer, addEventListener() {}},
    document: {readyState: 'loading', addEventListener() {},
      documentElement: {appendChild(node) { roots.push(node); }},
      createElement(tag) {
        const node = {tag, style: {}, children: [], listeners: {},
          setAttribute() {}, appendChild(child) { this.children.push(child); },
          addEventListener(event, callback) { this.listeners[event] = callback; }};
        elements.push(node);
        return node;
      },
      getElementById() { return {getVideoData() { return playerData; }}; },
      querySelector() { return media; }},
    location: {href: 'https://www.youtube.com/watch?v=sampleVid01'},
    sessionStorage: {getItem(key) { return retryStorage.get(key) || null; },
      setItem(key, value) { retryStorage.set(key, value); }, removeItem(key) { retryStorage.delete(key); }},
    URL: PageURL, setTimeout, clearTimeout, setInterval, clearInterval,
    pageApi: {
      capture: {async start() {}, async write() {}, async complete() {}, async abort(key) { aborted.push(key); }},
      onMessage() {},
      async send(message) {
        announcements.push(message);
        return message.type === 'capture-validate' ? {ok: true, data: {captureProtocol: 'capture-validation-v1'}} : {ok: true};
      },
      commands: {
        async claim(id) { claims.push(id); return {accepted: true, resumeToken: 'fixture-token'}; },
        async report(id, report) { reports.push({id, ...report}); },
      },
    },
  });
  const source = fs.readFileSync(path.join(__dirname, '../page/capture.js'), 'utf8');
  // Browser injection wraps the file in an async function; keep its early-return syntax.
  vm.runInContext('(async function(){' + source + `
    this.receive = receiveCommand;
    this.setCapture = function(fn){runCapture=fn;};
    this.runPageCapture = function(){return runCapture();};
    this.getButtonDefault = function(){return injectDownloadButton;};
    this.announcement = playerAnnouncement;
    this.announce = schedulePlayerAnnouncement;
    this.stopAnnouncement = stopPlayerAnnouncement;
    this.resetPage = resetForPageNavigation;
    this.installControls = installButton;
    this.initialize = initializeControls;
    this.getUI = function(){return ui;};
    this.isRunning = function(){return captureRunning;};
    this.setStatus = updateStatus;
    this.loadRange = loadAround;
    this.setLoadRange = function(fn){loadAround = fn;};
    this.page = currentPage;
    this.player = currentPlayer;
    this.recordsFor = recordsForVideo;
    this.health = checkCaptureHealth;
    this.waitPlayer = waitForPlayer;
    this.fastWait = function(){wait = async function() {};};
    this.setWait = function(fn){wait = fn;};
    this.useRecords = function(value){records = value;};
    this.seekCapture = seekForCapture;
    this.recoverPlayback = recoverCapturePlayback;
    this.recoveryAnchor = recoveryAnchor;
    this.canRetry = canRetryCapture;
    this.startPlayback = startCapturePlayback;
    this.clearBuffers = clearBufferedMedia;
    this.diagnostics = logCaptureDiagnostics;
    this.cancel = function(){cancelRequested = true;};
    this.pinCapture = function(video) {
      capturePage = currentPage(); captureVideoID = capturePage.videoId;
      captureVideo = video; captureSource = sourceForVideo(video);
      captureRecords = recordsForVideo(video, capturePage.shorts);
      captureRecords.forEach(function(record, index){record.index=index; record.boundVideoID=captureVideoID;});
      captureActive = true; captureRunning = true;
      captureOwnsCache = true;
      return captureRecords;
    };
    this.preloadSnapshot = reusablePreloads;
    this.preloadState = function(buffer){return preloadsByBuffer.get(buffer);};
    this.preloadUsage = function(){return {bytes:preloadBytes, tracks:preloadEntries.size};};
    this.preloadConfig = function(){return {
      total:maxPreloadBytes, track:maxPreloadTrackBytes, tracks:maxPreloadTracks,
      chunks:maxPreloadChunks, upload:uploadSliceSize
    };};
    this.preloadLimits = function(total, track, tracks, chunks){
      maxPreloadBytes=total; maxPreloadTrackBytes=track; maxPreloadTracks=tracks; maxPreloadChunks=chunks;
    };
    this.enablePreloadReuse = function(){captureReusesPreload=true;};
    this.setClearBuffers = function(fn){clearBufferedMedia=fn;};
    var originalCompletion = completeCapture;
    this.restoreCompletion = function(){completeCapture=originalCompletion;};
    this.drainCapture = function(){return Promise.all(currentCaptureRecords().map(function(record){return record.queue;}));};
    this.markSubmitted = function(){captureSubmitted = true;};
    this.flush = flushRecord;
    this.safeFailure = safeCaptureFailure;
    this.validateTarget = validateCaptureTarget;
    this.bridgeError = captureBridgeError;
    this.scheduleRetry = scheduleAutomaticRetry;
    this.consumeRetry = function(){automaticRetryPending = consumeAutomaticRetry(); return automaticRetryPending;};
    this.addBuffer = function(){return registerBuffer({}, 'video/mp4');};
    this.prepareLoading = function(driver) {
      records = [driver.record];
      seekForCapture = async function() {driver.seeks++;};
      wait = async function() {
        driver.waits++;
        if (driver.onWait) await driver.onWait(driver);
      };
      startCapturePlayback = async function() {driver.wakes.push('play'); driver.playing = true;};
      pauseCaptureVideo = function() {driver.playing = false; driver.pauses++;};
      rememberBuffered = function(video, coverage) {return driver.coverage || coverage;};
    };
    this.prepareCapture = function(showUI, errorMessage) {
      injectDownloadButton = showUI;
      waitForPlayer = async function() {
        if (errorMessage) throw new Error(errorMessage);
        var video = document.querySelector('video');
        Object.assign(video, {currentTime: 0, paused: true, muted: false, playbackRate: 1});
        return video;
      };
      clearBufferedMedia = async function() {};
      loadAround = async function() {return [[0, 60]];};
      completeCapture = async function() {};
      currentTitle = function() {return 'Capture fixture';};
      seek = function() {};
    };
    this.prepareRetry = function() {
      automaticRetryPending = true;
      retryCommand = {requestId: 'b'.repeat(32), resumeToken: 'fixture-token', videoId: 'sampleVid01'};
      schedulePlayerAnnouncement = function() {};
    };
  }).call(this)`, context);
  return {context, reports, claims, announcements, playerData, media, elements, roots, logs, aborted};
}

const command = (videoId = 'sampleVid01') => ({
  protocol: 1, type: 'resource-action', actionId: 'capture-download', requestId: 'a'.repeat(32),
  data: {videoId}, resource: {id: 'resource-fixture', groupKey: 'youtube:' + videoId},
});

test('preflight failure is reported before player mutation or cache operations and preserves old caches', async () => {
  const {context, reports, media, aborted, logs} = pageHarness();
  context.prepareCapture(false);
  const previous = context.addBuffer();
  previous.started = Promise.resolve();
  previous.key = 'fixture-previous-submitted-cache';
  let pauses = 0;
  let starts = 0;
  let loads = 0;
  media.pause = () => { pauses++; };
  context.pageApi.capture.start = async () => { starts++; };
  context.setLoadRange(async () => { loads++; return [[0, 60]]; });
  context.pageApi.send = async () => ({ok: false, error: 'raw fixture-private-token', data: {
    captureProtocol: 'capture-validation-v1', validation: {code: 'origin_mismatch', checks: {originMatches: false}},
  }});
  await context.receive(command());
  assert.equal(pauses, 0);
  assert.equal(starts, 0);
  assert.equal(loads, 0);
  assert.equal(aborted.length, 0);
  assert.equal(reports.at(-1).state, 'failed');
  assert.ok(reports.at(-1).message.includes('抓取页面与会话来源不一致'));
  assert.ok(logs.some(entry => entry.message.includes('origin_mismatch')));
  assert.ok(logs.every(entry => !entry.message.includes('fixture-private-token')));
});

test('preflight uses the current SPA page and detects stale plugin code without silently proceeding', async () => {
  const {context, announcements} = pageHarness();
  context.location.href = 'https://www.youtube.com/shorts/sampleVid01';
  await context.validateTarget(context.page());
  assert.deepEqual(JSON.parse(JSON.stringify(announcements.at(-1))), {
    type: 'capture-validate', pageUrl: 'https://www.youtube.com/shorts/sampleVid01', videoId: 'sampleVid01',
  });
  for (const response of [{ok: true}, {ok: false, error: 'unsupported message'}, null]) {
    context.pageApi.send = async () => response;
    await assert.rejects(context.validateTarget(context.page()), /插件与页面脚本版本不一致/);
  }
});

test('navigation during preflight cancels before starting cache capture or touching the next video', async () => {
  const {context, reports, media, aborted} = pageHarness();
  context.prepareCapture(false);
  const previous = context.addBuffer();
  previous.started = Promise.resolve();
  previous.key = 'fixture-previous-submitted-cache';
  let pauses = 0;
  let starts = 0;
  media.pause = () => { pauses++; };
  context.pageApi.capture.start = async () => { starts++; };
  context.pageApi.send = async () => {
    context.location.href = 'https://www.youtube.com/watch?v=otherVid001';
    context.resetPage();
    return {ok: true, data: {captureProtocol: 'capture-validation-v1'}};
  };
  await context.receive(command());
  assert.equal(pauses, 0);
  assert.equal(starts, 0);
  assert.equal(aborted.length, 0);
  assert.equal(reports.at(-1).state, 'cancelled');
});

test('preflight has a bounded timeout with a safe console message', async () => {
  const {context} = pageHarness();
  const pending = [];
  context.setTimeout = (callback, delay) => { pending.push({callback, delay}); return pending.length; };
  context.clearTimeout = () => {};
  context.pageApi.send = () => new Promise(() => {});
  const checking = context.validateTarget(context.page());
  const rejection = assert.rejects(checking, /校验抓取页面超时/);
  assert.equal(pending[0].delay, 10000);
  pending[0].callback();
  await rejection;
  assert.equal(context.safeFailure(new Error('校验抓取页面超时')), '抓取失败：校验抓取页面超时');
});

test('capture rejection logs only recognized codes and boolean checks, even for hostile bridge payloads', () => {
  const {context, logs} = pageHarness();
  const error = context.bridgeError({ok: false, error: 'fixture-private-token', data: {validation: {
    code: 'video_mismatch', checks: {videoMatches: false, originMatches: 'fixture-private-token'},
    pageUrl: 'https://example.invalid/?token=fixture-private-token',
  }}});
  assert.equal(context.safeFailure(error), '抓取失败：抓取视频与页面视频不一致，请打开对应视频后重试');
  assert.ok(logs.some(entry => entry.message.includes('"videoMatches":false')));
  assert.ok(logs.every(entry => !/fixture-private-token|https:/.test(entry.message)));
  for (const code of ['constructor', '__proto__', 'fixture-private-token']) {
    const count = logs.length;
    const unknown = context.bridgeError({error: 'fixture-private-token', data: {validation: {code}}});
    assert.equal(logs.length, count);
    assert.equal(context.safeFailure(unknown), '抓取失败，请在软件中查看错误详情');
  }
});

test('mismatching video is rejected before any claim or capture', async () => {
  const {context, reports, claims} = pageHarness();
  context.setCapture(async () => { assert.fail('wrong video captured'); });
  await context.receive(command('otherVid001'));
  assert.equal(claims.length, 0);
  assert.equal(reports[0].state, 'rejected');
  assert.equal(context.getButtonDefault(), false);
});

test('matching command is claimed once and duplicate delivery cannot toggle capture', async () => {
  const {context, claims} = pageHarness();
  let captures = 0;
  context.setCapture(async videoId => { assert.equal(videoId, 'sampleVid01'); captures++; });
  await context.receive(command());
  await context.receive(command());
  assert.equal(claims.length, 1);
  assert.equal(captures, 1);
});

for (const [label, errorMessage, terminal] of [
  ['completion', null, 'completed'],
  ['failure', 'fixture capture error', 'failed'],
  ['cancellation', '已取消', 'cancelled'],
]) {
  test('disabled page UI stays absent through capture ' + label + ' while reporting to host', async () => {
    const {context, reports, elements, roots} = pageHarness();
    context.prepareCapture(false, errorMessage);
    context.installControls();
    await context.receive(command());
    assert.equal(context.getUI(), null);
    assert.equal(elements.length, 0);
    assert.equal(roots.length, 0);
    assert.equal(context.isRunning(), false);
    assert.equal(reports.at(-1).state, terminal);
    if (!errorMessage) {
      assert.ok(reports.some(report => report.state === 'running'));
      assert.equal(reports.at(-1).progress, 100);
    }
  });
}

test('disabled page UI stays absent when automatic retry cannot reclaim its command', async () => {
  const {context, elements, roots} = pageHarness();
  context.prepareRetry();
  context.pageApi.commands.claim = async () => { throw new Error('fixture lease expired'); };
  await context.initialize();
  assert.equal(context.getUI(), null);
  assert.equal(elements.length, 0);
  assert.equal(roots.length, 0);
});

test('enabled page UI retains controls and completion progress for desktop capture', async () => {
  const {context, reports, roots} = pageHarness();
  context.prepareCapture(true);
  context.installControls();
  await context.receive(command());
  const ui = context.getUI();
  assert.equal(roots.length, 1);
  assert.equal(ui.button.textContent, '抓取视频');
  assert.equal(typeof ui.button.listeners.click, 'function');
  assert.equal(ui.status.textContent, '抓取完成，已加入下载任务');
  assert.equal(ui.progress.style.width, '100%');
  assert.equal(reports.at(-1).state, 'completed');
});

for (const showUI of [false, true]) {
  test('console capture status is independent of page UI setting: ' + showUI, async () => {
    const {context, logs} = pageHarness();
    context.prepareCapture(showUI);
    await context.receive(command());
    assert.ok(logs.some(entry => entry.message.includes('开始抓取')));
    assert.ok(logs.some(entry => entry.message.includes('正在抓取 0%')));
    assert.ok(logs.some(entry => entry.message.includes('抓取完成，已加入下载任务')));
    assert.ok(logs.every(entry => entry.message.startsWith('[res-downloader][YouTube] ')));
    assert.ok(logs.every(entry => !entry.message.includes('fixture-token')));
  });
}

test('console deduplicates integer progress and still logs stage changes', () => {
  const {context, logs} = pageHarness();
  context.setStatus('正在抓取 12%', 12.1);
  context.setStatus('正在抓取 12%', 12.9);
  context.setStatus('正在抓取 13%', 13.2);
  context.setStatus('正在写入缓存…', 100);
  context.setStatus('正在写入缓存…', 100);
  assert.equal(logs.length, 3);
  assert.ok(logs[0].message.endsWith('正在抓取 12%'));
  assert.ok(logs[1].message.endsWith('正在抓取 13%'));
  assert.ok(logs[2].message.endsWith('正在写入缓存… (100%)'));
});

test('console errors never contain raw exceptions or bridge secrets', async () => {
  const {context, logs, reports} = pageHarness();
  const sensitiveError = 'fixture-token https://example.invalid/private?token=fixture-secret';
  context.prepareCapture(false, sensitiveError);
  await context.receive(command());
  assert.ok(logs.some(entry => entry.level === 'error' && entry.message.includes('抓取失败')));
  assert.ok(logs.every(entry => !/fixture-token|https:|fixture-secret/.test(entry.message)));
  assert.ok(reports.at(-1).message.includes(sensitiveError));
});

test('console cancellation uses warning level', async () => {
  const {context, logs} = pageHarness();
  context.prepareCapture(false, '已取消');
  await context.receive(command());
  assert.ok(logs.some(entry => entry.level === 'warn' && entry.message.endsWith('已取消')));
});

test('a throwing page console cannot break capture or host reporting', async () => {
  const {context, reports} = pageHarness();
  context.console.info = () => { throw new Error('fixture console override'); };
  context.prepareCapture(false);
  await context.receive(command());
  assert.equal(reports.at(-1).state, 'completed');
  assert.equal(context.isRunning(), false);
});

function loadingDriver(onWait) {
  return {waits: 0, wakes: [], seeks: 0, pauses: 0, playing: false, coverage: null, onWait,
    record: {receivedSegments: 0, mediaSegments: 0, failed: null, buffer: {}}};
}

test('slow segment arrival gets a second player wake and time to recover', async () => {
  const {context, logs} = pageHarness();
  const driver = loadingDriver(state => {
    assert.equal(state.playing, true, 'buffer loading must not wait with playback paused');
    if (state.waits === 18) {
      state.record.receivedSegments++;
      state.coverage = [[0, 3]];
    }
  });
  context.prepareLoading(driver);
  const coverage = await context.loadRange({duration: 60}, 0, []);
  assert.equal(coverage[0][1], 3);
  assert.deepEqual(driver.wakes, ['play', 'play']);
  assert.equal(driver.seeks, 2);
  assert.equal(driver.pauses, 1);
  assert.equal(driver.playing, false);
  assert.equal(driver.waits, 18);
  assert.ok(logs.some(entry => entry.message.includes('再次唤醒播放器')));
});

test('no new segments fail only after a second wake and the bounded polling window', async () => {
  const {context} = pageHarness();
  const driver = loadingDriver();
  context.prepareLoading(driver);
  await assert.rejects(context.loadRange({duration: 60}, 0, []), /等待新的媒体分片超时/);
  assert.deepEqual(driver.wakes, ['play', 'play']);
  assert.equal(driver.waits, 60);
  assert.equal(driver.pauses, 1);
});

test('received segments are not mistaken for missing page traffic while processing lags', async () => {
  const {context} = pageHarness();
  const driver = loadingDriver(state => { if (state.waits === 1) state.record.receivedSegments++; });
  context.prepareLoading(driver);
  await assert.rejects(context.loadRange({duration: 60}, 0, []), /目标区间加载超时/);
  assert.equal(driver.record.mediaSegments, 0);
  assert.equal(driver.waits, 60);
});

test('cache connection failures stop capture before buffer clearing and never request a reload', async () => {
  const {context, reports, logs} = pageHarness();
  context.prepareCapture(false);
  context.addBuffer();
  context.pageApi.capture.start = async () => { throw new Error('fixture-token connection denied'); };
  await context.receive(command());
  assert.equal(reports.at(-1).state, 'failed');
  assert.ok(reports.at(-1).message.includes('连接宿主缓存失败'));
  assert.ok(!logs.some(entry => /清理播放器缓冲|重新连接播放器/.test(entry.message)));
  assert.ok(logs.some(entry => entry.message.endsWith('抓取失败：连接宿主缓存失败')));
  assert.ok(logs.every(entry => !entry.message.includes('fixture-token')));
});

test('cache write failure takes precedence over a no-segment timeout', async () => {
  const {context} = pageHarness();
  context.pageApi.capture.write = async () => { throw new Error('fixture-secret write denied'); };
  const driver = loadingDriver(async state => {
    if (state.waits !== 2) return;
    const record = {key: 'fixture-cache', pendingBytes: 1, pending: [new Uint8Array([1])]};
    try { await context.flush(record); } catch (error) { state.record.failed = error; }
  });
  context.prepareLoading(driver);
  await assert.rejects(context.loadRange({duration: 60}, 0, []), error => {
    assert.ok(error.message.includes('写入宿主缓存失败'));
    assert.equal(context.safeFailure(error), '抓取失败：写入宿主缓存失败');
    return true;
  });
  assert.equal(driver.waits, 2);
  assert.deepEqual(driver.wakes, ['play']);
  assert.equal(driver.pauses, 1);
});

test('partial interval coverage updates host-visible progress before the interval completes', async () => {
  const {context, logs} = pageHarness();
  const driver = loadingDriver(state => {
    state.coverage = [[0, state.waits === 1 ? 1 : 3]];
  });
  context.prepareLoading(driver);
  await context.loadRange({duration: 60}, 0, []);
  assert.ok(logs.some(entry => entry.message.includes('正在抓取 1%')));
  assert.ok(logs.some(entry => entry.message.includes('正在抓取 5%')));
});

test('coverage arriving on the final poll is accepted instead of timing out', async () => {
  const {context} = pageHarness();
  const driver = loadingDriver(state => { if (state.waits === 60) state.coverage = [[0, 3]]; });
  context.prepareLoading(driver);
  const coverage = await context.loadRange({duration: 60}, 0, []);
  assert.equal(coverage[0][1], 3);
});

test('Shorts ignores seekTo silently: native currentTime fallback is verified', async () => {
  const {context, media} = shortsHarness();
  media.currentTime = 10;
  context.fastWait();
  await context.seekCapture(media, 0);
  assert.equal(media.currentTime, 0);
  assert.equal(media.paused, true);
});

test('a seek that never reaches its target fails rather than starting the wrong interval', async () => {
  const {context, media} = shortsHarness();
  Object.defineProperty(media, 'currentTime', {get() {return 10;}, set() {}});
  context.fastWait();
  await assert.rejects(context.seekCapture(media, 0), /播放器定位失败/);
});

test('seeking can wait for data without blocking the playback request', async () => {
  const {context, media} = shortsHarness();
  media.seeking = true;
  context.fastWait();
  await context.seekCapture(media, 0);
  await context.startPlayback(media);
  assert.equal(media.paused, false);
});

test('play rejection is reported without leaking browser error details', async () => {
  const {context, media} = pageHarness();
  media.play = async () => { throw new Error('https://example.invalid/?token=fixture-secret'); };
  context.fastWait();
  await assert.rejects(context.startPlayback(media), error => {
    assert.match(error.message, /播放器无法开始播放/);
    assert.ok(!error.message.includes('fixture-secret'));
    return true;
  });
});

test('pending play keeps loading alive and does not pause on the wake timeout', async () => {
  const {context, media} = pageHarness();
  media.play = () => { media.paused = false; return new Promise(() => {}); };
  context.fastWait();
  await context.startPlayback(media);
  assert.equal(media.paused, false);
});

test('real interval loading keeps Shorts playing until delayed coverage arrives', async () => {
  const {context, media} = shortsHarness();
  let coverage = [];
  let polls = 0;
  media.buffered = {get length() {return coverage.length;}, start: i => coverage[i][0], end: i => coverage[i][1]};
  context.setWait(async milliseconds => {
    if (milliseconds !== 500) return;
    assert.equal(media.paused, false, 'Shorts must keep playing during every buffer poll');
    if (++polls === 18) coverage = [[0, 3]];
  });
  const result = await context.loadRange(media, 0, []);
  assert.equal(result[0][1], 3);
  assert.equal(polls, 18);
  assert.equal(media.paused, true, 'pause only after the interval is ready');
});

test('interval cleanup does not pause a newly selected Shorts video', async () => {
  const {context, media, playerData} = shortsHarness();
  media.buffered = {length: 0};
  context.pinCapture(media);
  context.setWait(async milliseconds => {
    if (milliseconds !== 500) return;
    context.location.href = 'https://www.youtube.com/shorts/otherVid001';
    playerData.video_id = 'otherVid001';
    context.resetPage();
  });
  await assert.rejects(context.loadRange(media, 0, []), /页面已切换/);
  assert.equal(media.paused, false, 'reused video element now belongs to the new clip');
});

function stuckShortsHarness({anchorReady = true, fillsHead = true} = {}) {
  const harness = shortsHarness();
  const {context, media, shortsPlayer} = harness;
  const state = {moves: [], polls: 0, ranges: [[10, 16]], visitedAnchor: false};
  media.duration = 16;
  media.seeking = true;
  media.readyState = 1;
  media.buffered = {get length() {return state.ranges.length;},
    start: i => state.ranges[i][0], end: i => state.ranges[i][1]};
  shortsPlayer.seekTo = time => {
    state.moves.push(time);
    media.currentTime = time;
    if (time > 1) {
      state.visitedAnchor = true;
      media.seeking = !anchorReady;
      media.readyState = anchorReady ? 4 : 1;
    } else {
      const ready = state.visitedAnchor && fillsHead;
      media.seeking = !ready;
      media.readyState = ready ? 4 : 1;
      if (ready) state.ranges = [[0, 16]];
    }
  };
  const record = context.recordsFor(media, true)[0];
  record.receivedSegments = 4;
  context.setWait(async milliseconds => {
    if (milliseconds === 500 && ++state.polls === 1) record.receivedSegments++;
  });
  return {...harness, state};
}

test('tail-only buffering with currentTime zero escapes seeking before returning to the head', async () => {
  const {context, media, state, logs} = stuckShortsHarness();
  const coverage = await context.loadRange(media, 0, []);
  assert.equal(coverage[0][0], 0);
  assert.equal(coverage[0][1], 16);
  assert.deepEqual(state.moves, [0, 10.25, 0]);
  assert.equal(media.paused, true);
  assert.ok(logs.some(entry => entry.message.includes('定位尚未完成')));
});

test('returning to zero is not treated as recovery if head buffering is still missing', async () => {
  const {context, media, state} = stuckShortsHarness({fillsHead: false});
  await assert.rejects(context.loadRange(media, 0, []), /目标区间加载超时/);
  assert.deepEqual(state.moves, [0, 10.25, 0]);
  assert.equal(state.polls, 60, 'recovery cannot reset or extend the polling window');
  assert.equal(media.paused, true);
});

test('alternate position must finish seeking and have a frame, not merely the right time', async () => {
  const {context, media, state} = stuckShortsHarness({anchorReady: false});
  await assert.rejects(context.loadRange(media, 0, []), /播放器定位恢复超时/);
  assert.deepEqual(state.moves, [0, 10.25]);
  assert.equal(media.paused, true);
});

test('anchor selection ignores empty, tiny and near-target buffered ranges', () => {
  const {context, media} = shortsHarness();
  media.buffered = {length: 0};
  assert.equal(context.recoveryAnchor(media, 0), null);
  const ranges = [[0, 0.2], [0.3, 0.9], [10, 16]];
  media.duration = 16;
  media.buffered = {length: ranges.length, start: i => ranges[i][0], end: i => ranges[i][1]};
  assert.equal(context.recoveryAnchor(media, 0).time, 10.25);
});

test('navigation while verifying the alternate position cannot seek the next Shorts back to zero', async () => {
  const {context, media, state, playerData} = stuckShortsHarness({anchorReady: false});
  context.pinCapture(media);
  context.setWait(async milliseconds => {
    if (milliseconds !== 100) return;
    context.location.href = 'https://www.youtube.com/shorts/otherVid001';
    playerData.video_id = 'otherVid001';
    context.resetPage();
  });
  await assert.rejects(context.recoverPlayback(media, 0), /页面已切换/);
  assert.deepEqual(state.moves, [10.25]);
});

test('head timeout with 38 percent tail coverage still schedules only one automatic reload', async () => {
  const {context, reports, announcements} = pageHarness();
  const scheduled = [];
  let reloads = 0;
  const nativeTimeout = context.setTimeout;
  context.setTimeout = (callback, milliseconds) => {
    if (milliseconds === 150) {scheduled.push(callback); return 0;}
    return nativeTimeout(callback, milliseconds);
  };
  context.location.reload = () => {reloads++;};
  context.prepareCapture(false);
  context.setLoadRange(async () => {
    context.setStatus('正在抓取 38%', 38);
    throw new Error('目标区间加载超时');
  });
  await context.receive(command());
  assert.equal(scheduled.length, 1);
  assert.ok(reports.some(report => report.message === '正在重新连接播放器…'));
  assert.ok(!reports.some(report => report.state === 'completed' || report.state === 'failed'));
  assert.ok(!announcements.some(message => message.type === 'capture-complete'));
  scheduled[0]();
  assert.equal(reloads, 1);
  assert.equal(context.consumeRetry(), true);
  assert.equal(context.scheduleRetry(true), false);
});

test('retry eligibility uses the unresolved head gap and preserves cache-error exclusions', () => {
  const {context} = pageHarness();
  for (const reason of ['目标区间加载超时', '播放器定位失败，请刷新详情页后重试',
    '播放器定位恢复超时，请刷新详情页后重试']) {
    assert.equal(context.canRetry(reason, 0), true);
    assert.equal(context.canRetry(reason, 10), false);
    assert.equal(context.canRetry(reason, null), false);
  }
  for (const reason of ['连接宿主缓存失败', '写入宿主缓存失败', '已取消',
    '清理播放器缓冲失败，请刷新详情页后重试', '播放器无法开始播放，请先手动播放视频后重试']) {
    assert.equal(context.canRetry(reason, 0), false);
  }
  assert.equal(context.safeFailure(new Error('播放器定位恢复超时，请刷新详情页后重试')),
    '抓取失败：播放器定位恢复超时，请刷新详情页后重试');
});

for (const fail of [false, true]) {
  test('capture restores paused and loop state on ' + (fail ? 'failure' : 'success'), async () => {
    const {context, media, reports} = pageHarness();
    context.prepareCapture(false);
    media.loop = true;
    context.setLoadRange(async () => {
      assert.equal(media.loop, false);
      assert.equal(media.playbackRate, 1);
      media.paused = false;
      if (fail) throw new Error('fixture failure');
      return [[0, 60]];
    });
    await context.receive(command());
    assert.equal(reports.at(-1).state, fail ? 'failed' : 'completed');
    assert.equal(media.loop, true);
    assert.equal(media.paused, true);
  });
}

function removableBuffer(remove) {
  const listeners = new Map();
  return {updating: false, listeners,
    addEventListener(name, listener) {listeners.set(name, listener);},
    removeEventListener(name) {listeners.delete(name);},
    remove};
}

test('successful buffer clearing waits for update completion and removes listeners', async () => {
  const {context} = pageHarness();
  const buffer = removableBuffer(function(start, end) {
    assert.equal(start, 0);
    assert.equal(end, 61);
    this.updating = true;
  });
  context.useRecords([{buffer}]);
  context.setWait(async () => {buffer.updating = false;});
  await context.clearBuffers(60);
  assert.equal(buffer.listeners.size, 0);
});

test('buffer removal errors are explicit and stop before the next track', async () => {
  const {context} = pageHarness();
  const first = removableBuffer(() => {throw new Error('fixture-secret');});
  const second = removableBuffer(() => assert.fail('must not continue clearing'));
  context.useRecords([{buffer: first}, {buffer: second}]);
  await assert.rejects(context.clearBuffers(60), /清理播放器缓冲失败/);
  assert.equal(first.listeners.size, 0);
});

test('buffer update timeout never proceeds to remove an updating track', async () => {
  const {context} = pageHarness();
  const buffer = removableBuffer(() => assert.fail('still updating'));
  buffer.updating = true;
  context.useRecords([{buffer}]);
  context.fastWait();
  await assert.rejects(context.clearBuffers(60), /清理播放器缓冲超时/);
  assert.equal(buffer.listeners.size, 0);
});

test('asynchronous buffer error is not mistaken for successful clearing', async () => {
  const {context} = pageHarness();
  const buffer = removableBuffer(function() {this.updating = true;});
  context.useRecords([{buffer}]);
  context.setWait(async () => {buffer.listeners.get('error')(); buffer.updating = false;});
  await assert.rejects(context.clearBuffers(60), /清理播放器缓冲失败/);
  assert.equal(buffer.listeners.size, 0);
});

test('cancellation during buffer clearing removes listeners and does not clear another track', async () => {
  const {context} = pageHarness();
  const buffer = removableBuffer(function() {this.updating = true;});
  context.useRecords([{buffer}, {buffer: removableBuffer(() => assert.fail('cancelled'))}]);
  context.setWait(async () => context.cancel());
  await assert.rejects(context.clearBuffers(60), /已取消/);
  assert.equal(buffer.listeners.size, 0);
});

test('diagnostic snapshots include only bounded numeric state and fixed role labels', () => {
  const {context, media, logs} = pageHarness();
  const ranges = {length: 20, start: i => i, end: i => i + 0.5};
  context.useRecords([{role: 'https://example.invalid/?token=fixture-secret',
    key: 'fixture-token', mime: 'fixture-secret', bytes: 42, receivedSegments: 2,
    mediaSegments: 1, buffer: {buffered: ranges, updating: false}}]);
  media.buffered = ranges;
  media.error = {code: 3, message: 'fixture-secret'};
  context.diagnostics(media, 0);
  const line = logs.at(-1).message;
  assert.ok(!/https:|fixture-secret|fixture-token/.test(line));
  const snapshot = JSON.parse(line.slice(line.indexOf('{')));
  assert.equal(snapshot.buffered.length, 8);
  assert.equal(snapshot.tracks[0].role, 'unknown');
  assert.equal(snapshot.tracks[0].bytes, 42);
});

test('stored continuation is consumed once; only a new run gets another retry allowance', () => {
  const {context} = pageHarness();
  assert.equal(context.scheduleRetry(), true);
  assert.equal(context.consumeRetry(), true);
  assert.equal(context.scheduleRetry(true), false);
  assert.equal(context.consumeRetry(), false);
  assert.equal(context.scheduleRetry(false), true);
});

for (const previousFailed of [false, true]) {
  for (const nextVideoID of ['sampleVid01', 'otherVid001']) {
    test('each new Shorts command gets one retry after a resumed run: ' + previousFailed + '/' + nextVideoID, async () => {
      const {context, media, playerData, reports, claims} = shortsHarness();
      // The neighbouring source already exists before capturing the first clip.
      const nextSource = new context.window.MediaSource();
      nextSource.addSourceBuffer('video/mp4').appendBuffer(new Uint8Array([0,0,0,8,102,116,121,112,0,0,0,8,109,111,111,118]));
      const nextURL = context.URL.createObjectURL(nextSource);
      const scheduled = [];
      const nativeTimeout = context.setTimeout;
      context.setTimeout = (callback, delay) => {
        if (delay === 150) { scheduled.push(callback); return 0; }
        return nativeTimeout(callback, delay);
      };
      context.location.reload = () => {};
      context.prepareCapture(false);
      context.prepareRetry();
      if (previousFailed) context.setLoadRange(async () => { throw new Error('等待新的媒体分片超时'); });
      await context.initialize();
      assert.equal(reports.at(-1).state, previousFailed ? 'failed' : 'completed');
      assert.equal(scheduled.length, 0, 'resumed task must not refresh again');
      const claimCount = claims.length;
      await context.initialize();
      assert.equal(claims.length, claimCount, 'continuation must not survive bootstrap');

      if (nextVideoID !== 'sampleVid01') {
        context.location.href = 'https://www.youtube.com/shorts/' + nextVideoID;
        playerData.video_id = nextVideoID;
        media.currentSrc = nextURL;
        context.resetPage();
      }
      context.setLoadRange(async () => { throw new Error('等待新的媒体分片超时'); });
      const next = {...command(nextVideoID), requestId: 'c'.repeat(32)};
      await context.receive(next);
      assert.equal(scheduled.length, 1, 'new command gets a fresh retry allowance');
      const saved = JSON.parse(context.sessionStorage.getItem('__resDownloaderYoutubeCaptureRetry'));
      assert.equal(saved.videoId, nextVideoID);
      assert.equal(saved.command.videoId, nextVideoID);
      assert.equal(saved.command.requestId, next.requestId);
      assert.equal(reports.at(-1).state, 'running');
      scheduled[0]();
      assert.equal(context.consumeRetry(), true);
      await context.initialize();
      assert.equal(scheduled.length, 1, 'same command must stop after its single refresh');
      assert.equal(reports.at(-1).id, next.requestId);
      assert.equal(reports.at(-1).state, 'failed');
      assert.ok(reports.at(-1).message.includes('等待新的媒体分片超时'));
    });
  }
}

test('a new page-button capture gets its own retry after an automatic continuation', async () => {
  const {context} = pageHarness();
  context.prepareCapture(true);
  context.prepareRetry();
  await context.initialize();
  const scheduled = [];
  const nativeTimeout = context.setTimeout;
  context.setTimeout = (callback, delay) => {
    if (delay === 150) { scheduled.push(callback); return 0; }
    return nativeTimeout(callback, delay);
  };
  context.setLoadRange(async () => { throw new Error('等待新的媒体分片超时'); });
  await context.runPageCapture();
  assert.equal(scheduled.length, 1);
  const saved = JSON.parse(context.sessionStorage.getItem('__resDownloaderYoutubeCaptureRetry'));
  assert.equal(saved.command, null, 'old desktop command must not leak into a page-button retry');
  assert.equal(context.consumeRetry(), true);
  await context.initialize();
  assert.equal(scheduled.length, 1);
});

test('failed continuation claims are consumed rather than retried on another initialization', async () => {
  const {context} = pageHarness();
  context.prepareRetry();
  let claims = 0;
  context.pageApi.commands.claim = async () => { claims++; return {accepted: false}; };
  await context.initialize();
  await context.initialize();
  assert.equal(claims, 1);
});

test('safe console errors disclose exact known reasons but not appended private data', () => {
  const {context} = pageHarness();
  assert.equal(context.safeFailure(new Error('等待新的媒体分片超时')), '抓取失败：等待新的媒体分片超时');
  assert.equal(context.safeFailure(new Error('目标区间加载超时')), '抓取失败：目标区间加载超时');
  assert.equal(context.safeFailure(new Error('目标区间加载超时 https://example.invalid/?token=fixture')),
    '抓取失败，请在软件中查看错误详情');
});

test('ready player is announced with the page button disabled and deduplicated', async () => {
  const {context, announcements} = pageHarness();
  try {
    context.announce();
    await new Promise(resolve => setImmediate(resolve));
    context.announce();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(context.getButtonDefault(), false);
    assert.equal(announcements.length, 1);
    assert.equal(announcements[0].type, 'player-ready');
    assert.equal(announcements[0].videoId, 'sampleVid01');
  } finally { context.stopAnnouncement(); }
});

test('SPA announcement waits for the matching player and publishes the new video', async () => {
  const {context, announcements, playerData, media} = pageHarness();
  try {
    context.announce();
    await new Promise(resolve => setImmediate(resolve));
    context.resetPage();
    context.location.href = 'https://www.youtube.com/watch?v=otherVid001';
    assert.equal(context.announcement(), null);
    playerData.video_id = 'otherVid001';
    context.announce();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(announcements.length, 2);
    assert.equal(announcements[1].videoId, 'otherVid001');
    media.duration = Infinity;
    assert.equal(context.announcement(), null);
    media.duration = 60;
    media.mediaKeys = {};
    assert.equal(context.announcement(), null);
  } finally { context.stopAnnouncement(); }
});

// Sanitized model of the observed desktop page: shorts-player and a dormant
// movie_player coexist; the Shorts player's getVideoData identifies the active clip.
function shortsHarness() {
  const harness = pageHarness();
  const {context, media, playerData} = harness;
  context.location.href = 'https://www.youtube.com/shorts/sampleVid01';
  const dormant = {readyState: 0, duration: NaN};
  const shortsPlayer = {getVideoData() { return playerData; }, querySelector() { return media; }, seekTo() {}};
  context.document.getElementById = id => id === 'shorts-player' ? shortsPlayer :
    {getVideoData() { return {}; }, querySelector() { return dormant; }};
  const source = new context.window.MediaSource();
  const buffer = source.addSourceBuffer('video/mp4');
  media.currentSrc = context.URL.createObjectURL(source);
  // Minimal ftyp + moov markers, not downloaded video bytes.
  buffer.appendBuffer(new Uint8Array([0,0,0,8,102,116,121,112,0,0,0,8,109,111,111,118]));
  return {...harness, source, buffer, dormant, shortsPlayer};
}

const preloadInit = () => new Uint8Array([0,0,0,8,102,116,121,112,0,0,0,8,109,111,111,118]);
const timeRanges = pairs => ({length: pairs.length, start: i => pairs[i][0], end: i => pairs[i][1]});

test('preload defaults allow 128 MiB per page and 64 MiB per track without increasing upload batches', () => {
  const {context} = pageHarness();
  assert.deepEqual(JSON.parse(JSON.stringify(context.preloadConfig())), {
    total: 128 * 1024 * 1024, track: 64 * 1024 * 1024,
    tracks: 32, chunks: 4096, upload: 16 * 1024 * 1024,
  });
  assert.equal(context.preloadUsage().bytes, 0, 'limits must not preallocate media memory');
});

test('preloaded neighbour bytes survive SPA navigation without borrowing the first video tracks', () => {
  const {context, media, playerData, buffer} = shortsHarness();
  buffer.appendBuffer(new Uint8Array([1,2,3,4]));
  const next = new context.window.MediaSource();
  const nextBuffer = next.addSourceBuffer('video/mp4');
  nextBuffer.appendBuffer(preloadInit());
  const mediaBytes = new Uint8Array([9,8,7,6]);
  nextBuffer.appendBuffer(mediaBytes);
  mediaBytes.fill(0); // Native caller memory must not remain aliased.
  const nextURL = context.URL.createObjectURL(next);
  context.location.href = 'https://www.youtube.com/shorts/otherVid001';
  playerData.video_id = 'otherVid001';
  media.currentSrc = nextURL;
  context.resetPage();
  context.pinCapture(media);
  const snapshots = context.preloadSnapshot(media);
  assert.equal(snapshots.length, 1);
  assert.equal(snapshots[0].record.buffer, nextBuffer);
  assert.deepEqual(Array.from(snapshots[0].chunks[0]), [9,8,7,6]);
  assert.equal(context.preloadState(nextBuffer).videoId, 'otherVid001');
});

test('reuse requires complete histories for every track and rejects in-flight updates and other video bindings', () => {
  const {context, source, buffer, media} = shortsHarness();
  buffer.appendBuffer(new Uint8Array([1,2,3,4]));
  const audio = source.addSourceBuffer('audio/mp4');
  context.pinCapture(media);
  assert.equal(context.preloadSnapshot(media), null, 'audio has no initialization or media');
  // A snapshot must not accept data while the native append is still updating.
  source.sourceBuffers.pop();
  context.pinCapture(media);
  buffer.updating = true;
  assert.equal(context.preloadSnapshot(media), null);
  buffer.updating = false;
  context.preloadState(buffer).videoId = 'otherVid001';
  assert.equal(context.preloadSnapshot(media), null);
  assert.equal(context.preloadState(audio), undefined);
});

test('rejected appends are not retained; async errors, aborts and type changes invalidate histories', () => {
  for (const invalidate of [buffer => buffer.dispatch('error'), buffer => buffer.dispatch('abort'),
    buffer => buffer.abort(), buffer => buffer.changeType('video/webm')]) {
    const {context, buffer} = shortsHarness();
    buffer.appendBuffer(new Uint8Array([1,2,3,4]));
    const count = context.preloadUsage().bytes;
    buffer.rejectAppend = true;
    assert.throws(() => buffer.appendBuffer(new Uint8Array([5,6,7,8])), /fixture rejected append/);
    assert.equal(context.preloadUsage().bytes, count);
    buffer.rejectAppend = false;
    invalidate(buffer);
    assert.equal(context.preloadUsage().bytes, 0);
    assert.equal(context.preloadState(buffer).valid, false);
    buffer.appendBuffer(new Uint8Array([5,6,7,8]));
    assert.equal(context.preloadUsage().bytes, 0, 'tail appends cannot repair missing history');
  }
});

test('timeline overrides and reinitialization over existing buffered media cannot be reused', () => {
  for (const changes of [{mode: 'sequence'}, {timestampOffset: 3}, {appendWindowStart: 1}, {appendWindowEnd: 10}]) {
    const {context, media, buffer} = shortsHarness();
    Object.assign(buffer, changes);
    buffer.appendBuffer(new Uint8Array([1,2,3,4]));
    context.pinCapture(media);
    assert.equal(context.preloadSnapshot(media), null);
  }
  const {context, media, buffer} = shortsHarness();
  buffer.appendBuffer(new Uint8Array([1,2,3,4]));
  buffer.buffered = timeRanges([[0, 10]]);
  buffer.appendBuffer(preloadInit());
  buffer.appendBuffer(new Uint8Array([5,6,7,8]));
  context.pinCapture(media);
  assert.equal(context.preloadSnapshot(media), null);
});

test('preload eviction enforces total, track, count and chunk bounds and requires a fresh initialization', () => {
  const {context} = pageHarness();
  context.preloadLimits(48, 32, 2, 2);
  function track() {
    const buffer = new context.window.MediaSource().addSourceBuffer('video/mp4');
    buffer.appendBuffer(preloadInit());
    buffer.appendBuffer(new Uint8Array(8));
    return buffer;
  }
  const first = track();
  const second = track();
  const third = track();
  assert.equal(context.preloadState(first).valid, false);
  assert.equal(context.preloadUsage().bytes, 48);
  assert.equal(context.preloadUsage().tracks, 2);
  first.appendBuffer(new Uint8Array(8));
  assert.equal(context.preloadState(first).valid, false);
  third.appendBuffer(new Uint8Array(16)); // 24 + 16 exceeds per-track bound.
  assert.equal(context.preloadState(third).valid, false);
  second.appendBuffer(new Uint8Array(1));
  second.appendBuffer(new Uint8Array(1)); // Third media chunk exceeds the count limit.
  assert.equal(context.preloadUsage().bytes, 0);
  first.appendBuffer(preloadInit());
  first.appendBuffer(new Uint8Array(4));
  assert.equal(context.preloadState(first).valid, true);
  context.preloadLimits(128, 32, 1, 2);
  track();
  assert.equal(context.preloadUsage().tracks, 1);
  assert.equal(context.preloadState(first).valid, false);
});

test('reuse initialization changes and source track replacement fail closed with bounded retry eligibility', () => {
  for (const mutate of [buffer => buffer.appendBuffer(preloadInit()), buffer => buffer.dispatch('error')]) {
    const {context, media, buffer} = shortsHarness();
    buffer.appendBuffer(new Uint8Array([1,2,3,4]));
    context.pinCapture(media);
    context.enablePreloadReuse();
    mutate(buffer);
    assert.throws(() => context.health(), /预加载媒体已变化/);
    assert.equal(context.canRetry('预加载媒体已变化，请刷新详情页后重试', 0), true);
    assert.equal(context.scheduleRetry(true), false);
  }
  const {context, media, source, buffer} = shortsHarness();
  buffer.appendBuffer(new Uint8Array([1,2,3,4]));
  context.pinCapture(media);
  context.enablePreloadReuse();
  source.sourceBuffers[0] = {};
  assert.throws(() => context.health(), /预加载媒体已变化/);
});

for (const full of [false, true]) {
  test('complete preload history seeds capture and ' + (full ? 'skips loading' : 'loads only the remaining gap'), async () => {
    const {context, media, buffer, source, logs, reports} = shortsHarness();
    const audio = source.addSourceBuffer('audio/mp4');
    audio.appendBuffer(preloadInit());
    buffer.appendBuffer(new Uint8Array([1,2,3,4]));
    audio.appendBuffer(new Uint8Array([5,6,7,8]));
    media.buffered = timeRanges([[0, full ? 60 : 10]]);
    buffer.buffered = media.buffered;
    audio.buffered = media.buffered;
    const starts = [];
    const writes = [];
    context.pageApi.capture.start = async key => { starts.push(key); };
    context.pageApi.capture.write = async (key, bytes) => { writes.push({key, bytes: Array.from(bytes)}); };
    assert.equal(starts.length, 0, 'passive preloading cannot write to the host');
    context.prepareCapture(false);
    context.setClearBuffers(async () => { assert.fail('complete preload history must not be cleared'); });
    let loads = 0;
    context.setLoadRange(async (video, target, coverage) => {
      loads++;
      assert.equal(target, 10);
      assert.equal(coverage[0][1], 10);
      return [[0, 60]];
    });
    // Keep the real completion routine: cached initialization and media must be
    // flushed before publishing, even when no further append event is needed.
    context.restoreCompletion();
    await context.receive(command());
    assert.equal(loads, full ? 0 : 1);
    assert.equal(starts.length, 2);
    assert.equal(writes.length, 2);
    assert.ok(writes.some(write => write.bytes.slice(-4).join() === '1,2,3,4'));
    assert.ok(writes.some(write => write.bytes.slice(-4).join() === '5,6,7,8'));
    assert.equal(reports.at(-1).state, 'completed');
    assert.ok(logs.some(entry => entry.message.includes('正在复用预加载分片')));
    assert.equal(context.preloadUsage().bytes, 0);
  });
}

test('missing preloaded media falls back to clearing and full gap loading', async () => {
  const {context, media, buffer} = shortsHarness();
  media.buffered = timeRanges([[0, 60]]);
  buffer.buffered = media.buffered;
  context.prepareCapture(false);
  let clears = 0;
  let loads = 0;
  context.setClearBuffers(async () => { clears++; });
  context.setLoadRange(async (video, target) => { loads++; assert.equal(target, 0); return [[0, 60]]; });
  await context.receive(command());
  assert.equal(clears, 1);
  assert.equal(loads, 1, 'browser buffering alone cannot stand in for saved bytes');
});

test('live appends during host initialization follow saved preload media in the write queue', async () => {
  const {context, media, buffer, reports} = shortsHarness();
  buffer.appendBuffer(new Uint8Array([1,2,3,4]));
  media.buffered = timeRanges([[0, 60]]);
  buffer.buffered = media.buffered;
  const writes = [];
  context.pageApi.capture.start = async () => {
    await Promise.resolve();
    buffer.appendBuffer(new Uint8Array([5,6,7,8]));
  };
  context.pageApi.capture.write = async (key, bytes) => { writes.push(Array.from(bytes)); };
  context.prepareCapture(false);
  context.restoreCompletion();
  context.setClearBuffers(async () => { assert.fail('unexpected clearing'); });
  await context.receive(command());
  assert.equal(reports.at(-1).state, 'completed');
  assert.deepEqual(writes[0].slice(-8), [1,2,3,4,5,6,7,8]);
});

test('navigation while settling preloads cannot abort a previous submitted cache', async () => {
  const {context, media, buffer, reports, aborted} = shortsHarness();
  const previous = context.recordsFor(media, true)[0];
  previous.started = Promise.resolve();
  previous.key = 'fixture-previous-submitted-cache';
  buffer.updating = true;
  context.prepareCapture(false);
  context.setWait(async () => {
    context.location.href = 'https://www.youtube.com/shorts/otherVid001';
    context.resetPage();
  });
  await context.receive(command());
  assert.equal(reports.at(-1).state, 'cancelled');
  assert.equal(aborted.length, 0);
});

test('Shorts uses its own player rather than the dormant movie_player', () => {
  const {context, media, playerData} = shortsHarness();
  const value = context.announcement();
  assert.equal(value.videoId, 'sampleVid01');
  assert.equal(value.pageUrl, 'https://www.youtube.com/shorts/sampleVid01');
  assert.equal(value.lengthSeconds, media.duration);
  context.location.href = 'https://www.youtube.com/shorts/otherVid001';
  assert.equal(context.announcement(), null);
  playerData.video_id = 'otherVid001';
  assert.equal(context.announcement().videoId, 'otherVid001');
  media.mediaKeys = {};
  assert.equal(context.announcement(), null);
});

test('Shorts without a matching player never falls back to a document-wide video', () => {
  const {context} = shortsHarness();
  context.document.getElementById = () => null;
  assert.equal(context.player(), null);
  assert.equal(context.announcement(), null);
});

test('Shorts capture requires a known source binding even if unrelated buffers exist', async () => {
  const {context, media} = shortsHarness();
  media.currentSrc = 'blob:https://www.youtube.com/unknown-fixture';
  assert.equal(context.recordsFor(media, true).length, 0);
  context.fastWait();
  await assert.rejects(context.waitPlayer('sampleVid01'), /无法关联当前短视频的媒体轨道/);
});

test('Shorts capture excludes preloaded buffers from another MediaSource', async () => {
  const {context, media, buffer} = shortsHarness();
  const background = new context.window.MediaSource();
  const backgroundBuffer = background.addSourceBuffer('video/mp4');
  context.URL.createObjectURL(background);
  const selected = context.pinCapture(media);
  backgroundBuffer.appendBuffer(new Uint8Array([1,2,3,4]));
  buffer.appendBuffer(new Uint8Array([5,6,7,8]));
  await context.drainCapture();
  assert.equal(selected.length, 1);
  assert.equal(selected[0].buffer, buffer);
  assert.equal(selected[0].receivedSegments, 1);
  assert.equal(selected[0].mediaSegments, 1);
});

test('source replacement stops a pinned Shorts capture even when the URL ID is unchanged', () => {
  const {context, media} = shortsHarness();
  context.pinCapture(media);
  const replacement = new context.window.MediaSource();
  media.currentSrc = context.URL.createObjectURL(replacement);
  assert.throws(() => context.health(), /页面已切换/);
});

test('swiping during a desktop capture cancels instead of completing the old or new clip', async () => {
  const {context, reports, announcements, playerData} = shortsHarness();
  context.prepareCapture(false);
  context.setLoadRange(async () => {
    context.location.href = 'https://www.youtube.com/shorts/otherVid001';
    playerData.video_id = 'otherVid001';
    context.resetPage();
    return [[0, 60]];
  });
  await context.receive(command());
  assert.equal(reports.at(-1).state, 'cancelled');
  assert.ok(!reports.some(report => report.state === 'completed'));
  assert.ok(!announcements.some(message => message.type === 'capture-complete'));
});

test('scrolling back can rediscover source buffers without mixing a previously bound video', () => {
  const {context, media, playerData} = shortsHarness();
  const first = context.recordsFor(media, true)[0];
  assert.ok(first.init);
  context.pinCapture(media);
  context.resetPage();
  const sameVideo = context.recordsFor(media, true)[0];
  assert.ok(sameVideo.init);
  assert.notEqual(sameVideo, first);
  context.location.href = 'https://www.youtube.com/shorts/otherVid001';
  playerData.video_id = 'otherVid001';
  context.resetPage();
  const differentVideo = context.recordsFor(media, true)[0];
  assert.equal(differentVideo.init, null);
});

test('navigation does not delete cache already submitted to the host download queue', async () => {
  const {context, media, buffer, aborted} = shortsHarness();
  context.pinCapture(media);
  buffer.appendBuffer(new Uint8Array([1,2,3,4]));
  await context.drainCapture();
  context.markSubmitted();
  context.resetPage();
  assert.equal(aborted.length, 0);
});

test('navigation cleans only the unfinished pinned capture, not preloaded neighbours', async () => {
  const {context, media, buffer, aborted} = shortsHarness();
  const otherSource = new context.window.MediaSource();
  const otherBuffer = otherSource.addSourceBuffer('video/mp4');
  const selected = context.pinCapture(media);
  buffer.appendBuffer(new Uint8Array([1,2,3,4]));
  otherBuffer.appendBuffer(new Uint8Array([5,6,7,8]));
  await context.drainCapture();
  context.resetPage();
  assert.deepEqual(aborted, [selected[0].key]);
});
