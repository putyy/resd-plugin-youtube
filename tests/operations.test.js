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
  const announcements = [];
  const operationStates = [];
  const documentListeners = new Map();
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
    document: {readyState: 'loading', addEventListener(name, callback) {
      if (!documentListeners.has(name)) documentListeners.set(name, []);
      documentListeners.get(name).push(callback);
    },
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
      operations: {
        handle() { return () => {}; },
        hasPendingReload() { return false; },
        async setState(state) { operationStates.push(state); return {revision: 'fixture-revision'}; },
      },
    },
  });
  const source = fs.readFileSync(path.join(__dirname, '../page/capture.js'), 'utf8');
  // Browser injection wraps the file in an async function; keep its early-return syntax.
  vm.runInContext('(async function(){' + source + `
    this.receive = async function(request) {
      var context = {input: request.input, executionId: request.executionId, signal: request.signal, reload: request.reload, reloadCount: request.reloadCount || 0,
        report: async function(progress) { return this.recordProgress(progress); }.bind(this)};
      try {
        var result = await receiveOperation(context);
        this.recordResult(result);
      } catch (error) { this.recordFailure(error); }
    };
    this.setCapture = function(fn){runCapture=fn;};
    this.runPageCapture = function(resumed){return runCapture(undefined, resumed);};
    this.consumeRetry = consumeAutomaticRetry;
    this.scheduleRetry = scheduleAutomaticRetry;
    this.retryAllowed = canRetryCapture;
    this.setRetryPending = function(value){automaticRetryPending=value;};
    this.getButtonDefault = function(){return injectDownloadButton;};
    this.announcement = playerAnnouncement;
    this.announce = schedulePlayerAnnouncement;
    this.stopAnnouncement = stopPlayerAnnouncement;
    this.resetPage = resetForPageNavigation;
    this.installControls = installButton;
    this.initialize = initializeControls;
    this.getUI = function(){return ui;};
    this.isRunning = function(){return captureRunning;};
    this.getOperation = function(){return activeOperation;};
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
      completeCapture = async function() {return {type: "capture-complete"};};
      currentTitle = function() {return 'Capture fixture';};
      seek = function() {};
    };
  }).call(this)`, context);
  context.recordProgress = progress => reports.push({state: 'running', progress});
  context.recordResult = result => { if (result?.data) announcements.push(result.data); reports.push({state: 'completed', progress: 100}); };
  context.recordFailure = error => reports.push({state: /取消|页面已切换/.test(error.message) ? 'cancelled' : 'failed', });
  const dispatchDocument = name => { for (const listener of documentListeners.get(name) || []) listener(); };
  return {context, reports, announcements, operationStates, dispatchDocument, playerData, media, elements, roots, logs, aborted};
}

const command = (videoId = 'sampleVid01') => ({
  input: {videoId}, executionId: 'a'.repeat(32), signal: new AbortController().signal,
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

test('enabled page UI returns to idle after successful desktop capture', async () => {
  const {context, reports, roots} = pageHarness();
  context.prepareCapture(true);
  context.installControls();
  await context.receive(command());
  const ui = context.getUI();
  assert.equal(roots.length, 1);
  assert.equal(ui.button.textContent, '抓取视频');
  assert.equal(typeof ui.button.listeners.click, 'function');
  assert.equal(ui.status.textContent, '自动加载完整音视频分片');
  assert.equal(ui.progress.style.width, '0%');
  assert.equal(reports.at(-1).state, 'completed');
});

for (const showUI of [false, true]) {
  test('console capture status is independent of page UI setting: ' + showUI, async () => {
    const {context, logs} = pageHarness();
    context.prepareCapture(showUI);
    await context.receive(command());
    assert.ok(logs.some(entry => entry.message.includes('开始抓取')));
    assert.ok(logs.some(entry => entry.message.includes('正在抓取 0%')));
    assert.ok(logs.some(entry => entry.message.includes('抓取完成，正在提交结果')));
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
  assert.ok(!logs.some(entry => /清理播放器缓冲|重新连接播放器/.test(entry.message)));
  assert.ok(logs.some(entry => entry.message.endsWith('抓取失败：连接宿主缓存失败')));
  assert.ok(logs.every(entry => !entry.message.includes('fixture-token')));
});

test('cache write failure takes precedence over a no-segment timeout', async () => {
  const {context} = pageHarness();
  context.pageApi.capture.write = async () => { throw new Error('fixture-secret write denied'); };
  const driver = loadingDriver(async state => {
    if (state.waits !== 2) return;
    const record = {key: 'fixture-cache', headerBytes: 1, pendingBytes: 1, pending: [new Uint8Array([1])]};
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

test('capture accepts a loading page but still waits for the player and rejects DRM', async () => {
  const {context, media, operationStates, announcements} = pageHarness();
  assert.equal(operationStates.at(-1).ready, true, 'registered handlers accept requests before DOMContentLoaded');
  media.readyState = 0;
  media.duration = NaN;
  const failures = [];
  let waits = 0;
  context.recordFailure = error => failures.push(error.message);
  context.setWait(async () => { waits++; });
  try {
    context.announce();
    assert.equal(operationStates.at(-1).ready, true);
    assert.equal(announcements.length, 0);
    await context.receive({...command(), reloadCount: 1});
    assert.equal(waits, 100, 'capture enters the existing bounded player wait');
    assert.equal(failures.at(-1), '播放器尚未准备完成');
    media.mediaKeys = {};
    await context.receive({...command(), reloadCount: 1});
    assert.equal(failures.at(-1), '不支持受 DRM 保护的视频');
    assert.equal(waits, 100, 'DRM is rejected before further waiting or capture');
  } finally { context.stopAnnouncement(); }
});

test('loading-page admission retains wrong-video and busy-operation checks', async () => {
  const {context, media} = pageHarness();
  media.readyState = 0;
  const failures = [];
  context.recordFailure = error => failures.push(error.message);
  let captures = 0;
  let release;
  context.setCapture(() => { captures++; return new Promise(resolve => { release = resolve; }); });
  await context.receive(command('otherVid001'));
  assert.equal(captures, 0);
  const pending = context.receive(command());
  await context.receive(command());
  assert.equal(captures, 1);
  assert.equal(failures.length, 2);
  assert.ok(failures.every(message => message === '请打开对应视频并等待当前抓取结束'));
  release({type: 'capture-complete'});
  await pending;
});

test('durationchange resumes metadata publication after the bounded announcement window', async () => {
  const {context, media, operationStates, announcements, dispatchDocument} = pageHarness();
  operationStates.length = 0;
  const timers = new Map();
  let nextTimer = 0;
  context.setTimeout = callback => { const id = ++nextTimer; timers.set(id, callback); return id; };
  context.clearTimeout = id => timers.delete(id);
  media.duration = NaN;
  try {
    context.announce();
    for (let retry = 0; retry < 29; retry++) {
      assert.equal(timers.size, 1);
      const [id, callback] = timers.entries().next().value;
      timers.delete(id);
      callback();
    }
    assert.equal(timers.size, 0, 'the original 30 attempts finish without endless polling');
    assert.equal(operationStates.length, 30);
    assert.ok(operationStates.every(state => state.ready));
    assert.equal(announcements.length, 0);
    media.duration = 60;
    dispatchDocument('durationchange');
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(operationStates.at(-1).ready, true);
    assert.equal(announcements.length, 1);
    assert.equal(announcements[0].lengthSeconds, 60);
    assert.equal(timers.size, 0);
  } finally { context.stopAnnouncement(); }
});

test('navigation keeps operation admission closed until finish even when media events arrive', () => {
  const {context, media, operationStates, dispatchDocument} = pageHarness();
  media.duration = NaN;
  try {
    dispatchDocument('yt-navigate-start');
    dispatchDocument('durationchange');
    assert.equal(operationStates.at(-1).ready, false);
    dispatchDocument('yt-navigate-finish');
    assert.equal(operationStates.at(-1).ready, true);
    context.location.href = 'https://www.youtube.com/';
    dispatchDocument('yt-navigate-finish');
    assert.equal(operationStates.at(-1).ready, false);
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
const uint32 = n => Buffer.from([n >>> 24, n >>> 16, n >>> 8, n]);
const box = (name, ...parts) => Buffer.concat([uint32(8 + parts.reduce((n, p) => n + p.length, 0)), Buffer.from(name), ...parts]);
function mp4Part(sequence, payload = [1,2,3,4]) {
  const header = box('mfhd', uint32(0), uint32(sequence));
  const clock = box('tfdt', uint32(0), uint32((sequence - 1) * 90000));
  return Buffer.concat([box('moof', header, box('traf', clock)), box('mdat', Buffer.from(payload))]);
}
const webmInit = Buffer.from([0x1a,0x45,0xdf,0xa3,0x80]);
const cluster = time => Buffer.from([0x1f,0x43,0xb6,0x75,0x40,0x06,0xe7,0x84,...uint32(time)]);

// The watch player resent a 700-byte AV1 initialization after a cache write.
// Model the boundary with synthetic boxes, without retaining any video bytes.
const watchInit = (marker = 0) => Buffer.concat([box('ftyp', Buffer.from('dash')), box('moov', Buffer.alloc(680, marker))]);

test('repeated MP4 headers after a write preserve the cache, trailing media and sequence checks', async () => {
  const {context, media, reports, announcements} = pageHarness();
  const source = new context.window.MediaSource();
  media.currentSrc = context.URL.createObjectURL(source);
  const buffer = source.addSourceBuffer('video/mp4; codecs="av01.0.05M.08"');
  buffer.appendBuffer(watchInit());
  const writes = [];
  let starts = 0;
  let reloads = 0;
  context.pageApi.capture.start = async () => { starts++; };
  context.pageApi.capture.write = async (_, bytes) => { writes.push(Buffer.from(bytes)); };
  context.prepareCapture(false);
  context.restoreCompletion();
  context.setLoadRange(async () => {
    const [record] = context.recordsFor(media, false);
    buffer.appendBuffer(mp4Part(1));
    await context.drainCapture();
    await context.flush(record, false);
    buffer.appendBuffer(watchInit());
    buffer.appendBuffer(Buffer.concat([watchInit(), mp4Part(1), mp4Part(2)]));
    return [[0, 60]];
  });
  await context.receive({...command(), reload: async () => { reloads++; throw new Error('unexpected reload'); }});
  assert.equal(reloads, 0);
  assert.equal(starts, 1);
  assert.equal(reports.at(-1).state, 'completed');
  const expected = Buffer.concat([watchInit(), mp4Part(1), mp4Part(2)]);
  assert.deepEqual(Buffer.concat(writes), expected);
  assert.equal(announcements.at(-1).tracks[0].size, expected.length);
});

test('identical headers can repeat while reusing preloaded MP4 and WebM tracks', async () => {
  const {context, media, buffer, source, reports} = shortsHarness();
  const audio = source.addSourceBuffer('audio/webm');
  buffer.appendBuffer(mp4Part(1));
  audio.appendBuffer(webmInit);
  audio.appendBuffer(cluster(0));
  media.buffered = buffer.buffered = audio.buffered = timeRanges([[0, 10]]);
  const writes = [];
  context.pageApi.capture.write = async (_, bytes) => { writes.push(Buffer.from(bytes)); };
  context.prepareCapture(false);
  context.restoreCompletion();
  context.setLoadRange(async (_, target) => {
    assert.equal(target, 10);
    buffer.appendBuffer(preloadInit());
    buffer.appendBuffer(mp4Part(2));
    audio.appendBuffer(Buffer.concat([webmInit, cluster(10000)]));
    return [[0, 60]];
  });
  await context.receive(command());
  assert.equal(reports.at(-1).state, 'completed');
  assert.deepEqual(writes, [Buffer.concat([preloadInit(), mp4Part(1), mp4Part(2)]), Buffer.concat([webmInit, cluster(0), cluster(10000)])]);
});

test('changed headers of the same size and gaps after identical headers still fail closed', async () => {
  for (const changed of [true, false]) {
    const {context, media, aborted, reports} = pageHarness();
    const source = new context.window.MediaSource();
    media.currentSrc = context.URL.createObjectURL(source);
    const buffer = source.addSourceBuffer('video/mp4');
    buffer.appendBuffer(watchInit());
    context.prepareCapture(false);
    context.restoreCompletion();
    context.setLoadRange(async () => {
      buffer.appendBuffer(mp4Part(1));
      buffer.appendBuffer(changed ? watchInit(1) : watchInit());
      buffer.appendBuffer(mp4Part(changed ? 2 : 3));
      return [[0, 60]];
    });
    await context.receive({...command(), reloadCount: 1});
    assert.equal(reports.at(-1).state, 'failed');
    assert.equal(aborted.length, 1);
  }
});

test('mid-video or disjoint preload on either track forces a clean capture from zero', async () => {
  for (const tail of [true, false]) {
    const {context, media, reports} = pageHarness();
    const source = new context.window.MediaSource();
    media.currentSrc = context.URL.createObjectURL(source);
    const buffer = source.addSourceBuffer('video/mp4');
    buffer.appendBuffer(preloadInit());
    const audio = source.addSourceBuffer('audio/webm');
    audio.appendBuffer(webmInit);
    audio.appendBuffer(cluster(340001));
    buffer.appendBuffer(mp4Part(61));
    media.buffered = buffer.buffered = audio.buffered = timeRanges([[0, 60]]);
    if (tail) buffer.buffered = timeRanges([[346.3, 369.5]]);
    else audio.buffered = timeRanges([[0, 15], [340, 370]]);
    context.prepareCapture(false);
    context.restoreCompletion();
    let clears = 0;
    context.setClearBuffers(async () => { clears++; buffer.appendBuffer(mp4Part(62)); });
    context.setLoadRange(async (_, target) => {
      assert.equal(target, 0);
      buffer.appendBuffer(mp4Part(1));
      audio.appendBuffer(cluster(0));
      return [[0, 60]];
    });
    const writes = [];
    context.pageApi.capture.write = async (_, bytes) => { writes.push(Buffer.from(bytes)); };
    await context.receive(command());
    assert.equal(clears, 1);
    assert.equal(reports.at(-1).state, 'completed');
    assert.deepEqual(writes, [Buffer.concat([preloadInit(), mp4Part(1)]), Buffer.concat([webmInit, cluster(0)])]);
  }
});

test('orders complete MP4 and WebM fragments and deduplicates differently split retries', async () => {
  const {context, media, buffer, source, reports, announcements} = shortsHarness();
  const audio = source.addSourceBuffer('audio/webm');
  audio.appendBuffer(webmInit);
  const repeated = Buffer.alloc(32768, 7);
  const first = mp4Part(1, Buffer.concat([repeated, repeated]));
  const second = mp4Part(2);
  buffer.appendBuffer(Buffer.concat([second, first.subarray(0, -65536)]));
  buffer.appendBuffer(repeated);
  buffer.appendBuffer(repeated);
  buffer.appendBuffer(first);
  audio.appendBuffer(cluster(10001).subarray(0, 5));
  audio.appendBuffer(Buffer.concat([cluster(10001).subarray(5), cluster(0), cluster(10001)]));
  media.buffered = buffer.buffered = audio.buffered = timeRanges([[0, 60]]);
  const writes = [];
  context.pageApi.capture.write = async (_, bytes) => { writes.push(Buffer.from(bytes)); };
  context.prepareCapture(false);
  context.restoreCompletion();
  await context.receive(command());
  assert.equal(reports.at(-1).state, 'completed');
  assert.deepEqual(writes, [Buffer.concat([preloadInit(), first, second]), Buffer.concat([webmInit, cluster(0), cluster(10001)])]);
  assert.deepEqual(Array.from(announcements.at(-1).tracks, track => track.size), writes.map(bytes => bytes.length));
});

test('a split mdat survives an upload boundary and a later repeat is skipped', async () => {
  const {context, media, buffer} = shortsHarness();
  const [record] = context.pinCapture(media);
  const writes = [];
  context.pageApi.capture.write = async (_, bytes) => { writes.push(Buffer.from(bytes)); };
  const part = mp4Part(1);
  buffer.appendBuffer(part.subarray(0, -2));
  await context.drainCapture();
  await context.flush(record, false);
  buffer.appendBuffer(Buffer.concat([part.subarray(-2), part, mp4Part(2)]));
  await context.drainCapture();
  await context.flush(record, true);
  assert.deepEqual(Buffer.concat(writes), Buffer.concat([preloadInit(), part, mp4Part(2)]));
});

test('truncated fragments and sequence gaps cannot finalize the cache or submit a download', async () => {
  for (const bytes of [mp4Part(1).subarray(0, -1), Buffer.concat([mp4Part(1), mp4Part(3)]), mp4Part(61)]) {
    const {context, buffer, reports, aborted, announcements} = shortsHarness();
    let completed = 0;
    context.pageApi.capture.complete = async () => { completed++; };
    context.prepareCapture(false);
    context.restoreCompletion();
    context.setLoadRange(async () => { buffer.appendBuffer(bytes); return [[0, 60]]; });
    await context.receive({...command(), reloadCount: 1});
    assert.equal(reports.at(-1).state, 'failed');
    assert.equal(completed, 0);
    assert.equal(aborted.length, 1);
    assert.ok(!announcements.some(message => message.type === 'capture-complete'));
  }
});

test('an invalid preload requests one reload and the resumed capture ignores preload history', async () => {
  const {context, media, buffer, reports, aborted} = shortsHarness();
  buffer.appendBuffer(mp4Part(61));
  media.buffered = buffer.buffered = timeRanges([[0, 60]]);
  context.prepareCapture(false);
  context.restoreCompletion();
  let reloads = 0;
  await context.receive({...command(), reload: async () => { reloads++; throw {sdkReload: true}; }});
  assert.equal(reloads, 1);
  assert.equal(aborted.length, 1);
  buffer.buffered = timeRanges([]);
  buffer.appendBuffer(preloadInit());
  buffer.appendBuffer(mp4Part(61));
  buffer.buffered = media.buffered;
  let clears = 0;
  context.setClearBuffers(async () => { clears++; });
  context.setLoadRange(async () => { buffer.appendBuffer(mp4Part(1)); return [[0, 60]]; });
  await context.receive({...command(), reloadCount: 1});
  assert.equal(clears, 1);
  assert.equal(reports.at(-1).state, 'completed');
});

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
  nextBuffer.buffered = timeRanges([[0, 10]]);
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

test('reuse initialization changes and source track replacement fail closed', () => {
  for (const mutate of [buffer => buffer.appendBuffer(watchInit(1)), buffer => buffer.dispatch('error')]) {
    const {context, media, buffer} = shortsHarness();
    buffer.appendBuffer(new Uint8Array([1,2,3,4]));
    context.pinCapture(media);
    context.enablePreloadReuse();
    mutate(buffer);
    assert.throws(() => context.health(), /预加载媒体已变化/);
  }
  const {context, media, source, buffer} = shortsHarness();
  buffer.appendBuffer(new Uint8Array([1,2,3,4]));
  context.pinCapture(media);
  context.enablePreloadReuse();
  source.sourceBuffers[0] = {};
  assert.throws(() => context.health(), /预加载媒体已变化/);
});

test('page errors display safe known reasons and hide unrecognized private details', async () => {
  for (const [message, expected] of [
    ['播放器尚未准备完成', '抓取失败：播放器尚未准备完成'],
    ['fixture-token https://example.invalid/?secret=fixture', '抓取失败，请在软件中查看错误详情'],
    ['已取消', '已取消'],
  ]) {
    const {context} = pageHarness();
    context.prepareCapture(true, message);
    await context.runPageCapture(true);
    assert.equal(context.getUI().status.textContent, expected);
  }
});

test('reload eligibility retains the old exact error and first-gap rules', () => {
  const {context} = pageHarness();
  for (const message of ['预加载媒体已变化，请刷新详情页后重试', '播放器尚未准备完成', '等待新的媒体分片超时']) {
    assert.equal(context.retryAllowed(message, 10), true);
  }
  for (const message of ['目标区间加载超时', '播放器定位失败，请刷新详情页后重试', '播放器定位恢复超时，请刷新详情页后重试']) {
    assert.equal(context.retryAllowed(message, 0), true);
    assert.equal(context.retryAllowed(message, 10), false);
  }
  for (const message of ['连接宿主缓存失败', '写入宿主缓存失败', '不支持受 DRM 保护的视频', '已取消',
    '页面已切换，已停止原视频抓取', '等待新的媒体分片超时 fixture-private-token']) {
    assert.equal(context.retryAllowed(message, 0), false);
  }
});

function reloadHarness() {
  const harness = pageHarness();
  harness.context.prepareCapture(false);
  const record = harness.context.addBuffer();
  harness.context.setLoadRange(async () => { throw new Error('等待新的媒体分片超时'); });
  return {...harness, record};
}

test('operation reload drains and aborts the old cache before passing the SDK sentinel unchanged', async () => {
  const {context, record, announcements} = reloadHarness();
  const events = [];
  const sentinel = {sdkReload: true};
  let observedFailure;
  context.recordFailure = error => { observedFailure = error; };
  context.setLoadRange(async () => {
    record.queue = Promise.resolve().then(() => { events.push('drained'); });
    throw new Error('等待新的媒体分片超时');
  });
  context.pageApi.capture.abort = async () => { events.push('aborted'); };
  await context.receive({...command(), reload: async () => {
    assert.equal(context.isRunning(), true, 'retain the capture lock until the SDK takes over');
    assert.ok(context.getOperation());
    events.push('checkpoint');
    throw sentinel;
  }});
  assert.deepEqual(events, ['drained', 'aborted', 'checkpoint']);
  assert.equal(observedFailure, sentinel);
  assert.equal(context.sessionStorage.getItem('__resDownloaderYoutubeCaptureRetry'), null);
  assert.ok(!announcements.some(message => message.type === 'capture-complete'));
});

test('reload checkpoint waits for pending plugin progress reports', async () => {
  const {context} = reloadHarness();
  let releaseReport;
  let reportStarted;
  const entered = new Promise(resolve => { reportStarted = resolve; });
  context.recordProgress = () => { reportStarted(); return new Promise(resolve => { releaseReport = resolve; }); };
  let reloads = 0;
  const pending = context.receive({...command(), reload: async () => { reloads++; throw {sdkReload: true}; }});
  await entered;
  assert.equal(reloads, 0);
  releaseReport();
  await pending;
  assert.equal(reloads, 1);
});

for (const reason of ['resumed', 'cancel', 'navigation', 'abort-failure', 'cache-write', 'submitted']) {
  test('operation cannot refresh after ' + reason, async () => {
    const {context, record, reports} = reloadHarness();
    let reloads = 0;
    context.pageApi.capture.abort = async () => {
      if (reason === 'cancel') context.cancel();
      if (reason === 'navigation') context.location.href = 'https://www.youtube.com/watch?v=otherVid001';
      if (reason === 'abort-failure') throw new Error('fixture-private-token');
    };
    context.setLoadRange(async () => {
      if (reason === 'cache-write') record.failed = new Error('写入宿主缓存失败');
      if (reason === 'submitted') context.markSubmitted();
      throw new Error('等待新的媒体分片超时');
    });
    await context.receive({...command(), reloadCount: reason === 'resumed' ? 1 : 0,
      reload: async () => { reloads++; throw new Error('unexpected reload'); }});
    assert.equal(reloads, 0);
    assert.notEqual(reports.at(-1).state, 'completed');
    assert.equal(context.sessionStorage.getItem('__resDownloaderYoutubeCaptureRetry'), null);
  });
}

test('cache finalization forbids reload even before result submission', async () => {
  const {context, media, buffer} = shortsHarness();
  buffer.appendBuffer(mp4Part(1));
  media.buffered = timeRanges([[0, 60]]);
  buffer.buffered = media.buffered;
  context.prepareCapture(false);
  context.restoreCompletion();
  context.pageApi.capture.complete = async () => { buffer.appendBuffer(preloadInit()); };
  let reloads = 0;
  await context.receive({...command(), reload: async () => { reloads++; throw new Error('unexpected reload'); }});
  assert.equal(reloads, 0);
});

test('missing or failed host reload never falls back to a local page capture', async () => {
  for (const missing of [true, false]) {
    const {context} = reloadHarness();
    let failure;
    context.recordFailure = error => { failure = error; };
    await context.receive({...command(), reload: missing ? undefined : async () => { throw new Error('host rejected checkpoint'); }});
    assert.match(failure.message, missing ? /宿主不支持刷新续接/ : /host rejected checkpoint/);
    assert.equal(context.sessionStorage.getItem('__resDownloaderYoutubeCaptureRetry'), null);
    assert.equal(context.isRunning(), false);
  }
});

test('local reload continuation is consumed once and rejects expired, other-video and legacy command data', () => {
  const {context} = pageHarness();
  const key = '__resDownloaderYoutubeCaptureRetry';
  assert.equal(context.scheduleRetry(false), true);
  assert.equal(context.consumeRetry(), true);
  assert.equal(context.consumeRetry(), false);
  assert.equal(context.scheduleRetry(true), false);
  for (const value of [
    {local: true, videoId: 'sampleVid01', expiresAt: Date.now() - 1},
    {local: true, videoId: 'otherVid001', expiresAt: Date.now() + 60000},
    {local: true, videoId: 'sampleVid01', expiresAt: Date.now() + 60000, command: {resumeToken: 'legacy'}},
  ]) {
    context.sessionStorage.setItem(key, JSON.stringify(value));
    assert.equal(context.consumeRetry(), false);
    assert.equal(context.sessionStorage.getItem(key), null);
  }
});

test('a local page-button failure reloads once and resumes without another click', async () => {
  const {context} = reloadHarness();
  const timers = [];
  let reloads = 0;
  const nativeTimeout = context.setTimeout;
  context.setTimeout = (callback, delay) => delay === 150 ? (timers.push(callback), 0) : nativeTimeout(callback, delay);
  context.location.reload = () => { reloads++; };
  await context.runPageCapture();
  assert.equal(timers.length, 1);
  timers[0]();
  assert.equal(reloads, 1);
  assert.equal(context.consumeRetry(), true);
  const used = reloadHarness();
  await used.context.runPageCapture(true);
  assert.equal(used.context.sessionStorage.getItem('__resDownloaderYoutubeCaptureRetry'), null,
    'a failed automatic continuation cannot schedule another reload');
  // A new document would get new capture state and run with its consumed flag.
  const resumed = reloadHarness();
  let continued = 0;
  resumed.context.setCapture(async (videoID, used) => { continued++; assert.equal(used, true); });
  resumed.context.setRetryPending(true);
  try {
    await resumed.context.initialize();
    await resumed.context.initialize();
    assert.equal(continued, 1);
  } finally { resumed.context.stopAnnouncement(); }
});

test('SDK pending reload takes priority over stale local button continuation', async () => {
  const {context} = pageHarness();
  let localRuns = 0;
  context.setCapture(async () => { localRuns++; });
  context.pageApi.operations.hasPendingReload = () => true;
  context.setRetryPending(true);
  try {
    await context.initialize();
    context.pageApi.operations.hasPendingReload = () => false;
    await context.initialize();
    assert.equal(localRuns, 0);
  } finally { context.stopAnnouncement(); }
});

for (const full of [false, true]) {
  test('complete preload history seeds capture and ' + (full ? 'skips loading' : 'loads only the remaining gap'), async () => {
    const {context, media, buffer, source, logs, reports} = shortsHarness();
    const audio = source.addSourceBuffer('audio/mp4');
    audio.appendBuffer(preloadInit());
    buffer.appendBuffer(mp4Part(1));
    audio.appendBuffer(mp4Part(1, [5,6,7,8]));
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
  buffer.appendBuffer(mp4Part(1));
  media.buffered = timeRanges([[0, 60]]);
  buffer.buffered = media.buffered;
  const writes = [];
  context.pageApi.capture.start = async () => {
    await Promise.resolve();
    buffer.appendBuffer(mp4Part(2, [5,6,7,8]));
  };
  context.pageApi.capture.write = async (key, bytes) => { writes.push(Array.from(bytes)); };
  context.prepareCapture(false);
  context.restoreCompletion();
  context.setClearBuffers(async () => { assert.fail('unexpected clearing'); });
  await context.receive(command());
  assert.equal(reports.at(-1).state, 'completed');
  assert.deepEqual(writes[0], [...preloadInit(), ...mp4Part(1), ...mp4Part(2, [5,6,7,8])]);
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
