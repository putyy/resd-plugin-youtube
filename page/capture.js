var NativeMediaSource = window.MediaSource;
var NativeSourceBuffer = window.SourceBuffer;

if (!NativeMediaSource || !NativeSourceBuffer) return;

var records = [];
var recordsByBuffer = new WeakMap();
var mediaSourcesByURL = new Map();
var preloadsByBuffer = new WeakMap();
var preloadEntries = new Map();
var preloadBytes = 0;
var maxPreloadBytes = 128 * 1024 * 1024;
var maxPreloadTrackBytes = 64 * 1024 * 1024;
var maxPreloadTracks = 32;
var maxPreloadChunks = 4096;
var captureReusesPreload = false;
var captureOwnsCache = false;
var captureRecords = null;
var captureSource = null;
var captureVideo = null;
var capturePage = null;
var captureSubmitted = false;
var captureFinalizing = false;
var pageGeneration = 0;
var pageNavigating = false;
var captureActive = false;
var clearingBuffers = false;
var captureRunning = false;
var cancelRequested = false;
var captureVideoID = "";
var captureRunID = 0;
var ui = null;
var maxBuffers = 4;
var uploadSliceSize = 16 * 1024 * 1024;
var fragmentError = "媒体分片不完整或顺序异常，请从视频开头重新抓取";
var activeOperation = null;
var operationStarting = false;
var retryStorageKey = "__resDownloaderYoutubeCaptureRetry";
var automaticRetryPending = false;
var injectDownloadButton = false;
var lastStatus = {message: "正在准备抓取", progress: 0};
var lastConsoleStatus = "";
var reportQueue = Promise.resolve();
var lastReportAt = 0;
var reportTimer = null;
var announcementTimer = null;
var announcementGeneration = 0;
var announcementSending = false;
var announcedVideoID = "";

function bytesFrom(value) {
  if (value instanceof ArrayBuffer) return new Uint8Array(value).slice();
  if (ArrayBuffer.isView(value)) return new Uint8Array(value.buffer, value.byteOffset, value.byteLength).slice();
  return null;
}

function readUint32(bytes, offset) {
  return ((bytes[offset] * 0x1000000) + (bytes[offset + 1] << 16) + (bytes[offset + 2] << 8) + bytes[offset + 3]) >>> 0;
}

function initializationLength(bytes) {
  if (!bytes || bytes.length < 4) return 0;
  if (readUint32(bytes, 0) === 0x1a45dfa3) {
    // WebM media begins at the first Cluster, possibly in this same append.
    for (var pos = 4; pos + 4 <= bytes.length; pos++) {
      if (readUint32(bytes, pos) === 0x1f43b675) return pos;
    }
    return bytes.length;
  }
  var cursor = 0;
  var sawFtyp = false;
  while (cursor + 8 <= bytes.length) {
    var size = readUint32(bytes, cursor);
    if (size < 8 || size > bytes.length - cursor) return 0;
    var type = readUint32(bytes, cursor + 4);
    cursor += size;
    if (type === 0x66747970) sawFtyp = true; // ftyp
    if (type === 0x6d6f6f76) return sawFtyp ? cursor : 0; // moov
  }
  return 0;
}

function sameInitialization(previous, bytes, length) {
  if (!previous || initializationLength(previous) !== length) return false;
  for (var index = 0; index < length; index++) {
    if (previous[index] !== bytes[index]) return false;
  }
  return true;
}

function roleFromMime(mime) {
  var clean = String(mime || "").toLowerCase();
  if (clean.indexOf("audio/") === 0) return "audio";
  if (clean.indexOf("video/") === 0) return "video";
  return "";
}

function extensionFromMime(mime, role) {
  var clean = String(mime || "").toLowerCase();
  if (clean.indexOf("webm") >= 0) return ".webm";
  if (role === "audio" && clean.indexOf("mp4") >= 0) return ".m4a";
  return ".mp4";
}

function discardPreload(history) {
  if (!history) return;
  preloadBytes -= history.bytes;
  history.bytes = 0;
  history.chunks = [];
  history.init = null;
  history.valid = false;
  preloadEntries.delete(history.buffer);
}

function invalidatePreload(buffer) {
  discardPreload(preloadsByBuffer.get(buffer));
  if (captureReusesPreload && captureRunning && !captureSubmitted) {
    currentCaptureRecords().forEach(function (record) {
      if (record.buffer === buffer) record.failed = new Error("预加载媒体已变化，请刷新详情页后重试");
    });
  }
}

function onPreloadFailure() { invalidatePreload(this); }

function preloadParserCompatible(buffer) {
  // Raw cached fragments do not encode SourceBuffer timeline/window overrides.
  return buffer.mode === "segments" && buffer.timestampOffset === 0 &&
    buffer.appendWindowStart === 0 && buffer.appendWindowEnd === Infinity;
}

function preloadHistory(record) {
  var history = preloadsByBuffer.get(record.buffer);
  if (history) return history;
  history = {buffer: record.buffer, source: record.source, videoId: "", init: null,
    chunks: [], bytes: 0, valid: false, observable: false};
  preloadsByBuffer.set(record.buffer, history);
  if (typeof record.buffer.addEventListener === "function") {
    record.buffer.addEventListener("error", onPreloadFailure);
    record.buffer.addEventListener("abort", onPreloadFailure);
    history.observable = true;
  }
  return history;
}

function rememberPreload(record, bytes, initialization) {
  var history = preloadHistory(record);
  if (!preloadParserCompatible(record.buffer)) {
    invalidatePreload(record.buffer);
    return;
  }
  if (captureActive && currentCaptureRecords().indexOf(record) >= 0) {
    discardPreload(history);
    return;
  }
  if (initialization) {
    discardPreload(history);
    history.source = record.source;
    history.videoId = "";
    // Reinitialization over existing media may leave ranges from a different
    // timeline in SourceBuffer. Only a clean initialization can start a history.
    history.valid = history.observable && !!record.source && record.buffer.buffered.length === 0;
  }
  if (!history.valid) return;
  var player = currentPlayer();
  if (player && sourceForVideo(player.video) === history.source) {
    if (history.videoId && history.videoId !== player.page.videoId) {
      discardPreload(history);
      return;
    }
    history.videoId = player.page.videoId;
  }
  if (!bytes || !bytes.length || history.bytes + bytes.length > maxPreloadTrackBytes ||
      history.chunks.length >= maxPreloadChunks) {
    discardPreload(history);
    return;
  }
  while (preloadEntries.size && (preloadBytes + bytes.length > maxPreloadBytes ||
      !preloadEntries.has(history.buffer) && preloadEntries.size >= maxPreloadTracks)) {
    var oldest = preloadEntries.values().next().value;
    discardPreload(oldest);
    // Once any bytes are lost, do not cache a misleading tail-only history.
    if (oldest === history) return;
  }
  if (initialization) history.init = bytes;
  else history.chunks.push(bytes);
  history.bytes += bytes.length;
  preloadBytes += bytes.length;
  preloadEntries.delete(history.buffer);
  preloadEntries.set(history.buffer, history);
}

function reusablePreloads(video) {
  var selected = currentCaptureRecords();
  var source = sourceForVideo(video);
  if (!source || source !== captureSource || !selected.length || source.sourceBuffers.length !== selected.length) return null;
  var snapshots = [];
  var roles = {};
  for (var index = 0; index < selected.length; index++) {
    var record = selected[index];
    var history = preloadsByBuffer.get(record.buffer);
    // A later range would be written before the gap that loadAround fills.
    // Check each track, since video.buffered only shows their intersection.
    if (record.source !== source || record.buffer.updating || !record.role || roles[record.role] || !preloadParserCompatible(record.buffer) ||
        !history || !history.valid || history.source !== source || !history.init ||
        history.init !== record.init || !history.chunks.length ||
        history.videoId && history.videoId !== captureVideoID) return null;
    var ranges = record.buffer.buffered;
    if (ranges.length !== 1 || ranges.start(0) > 0.1 || ranges.end(0) <= 0) return null;
    snapshots.push({record: record, chunks: history.chunks.slice()});
    roles[record.role] = true;
  }
  // Bind only after every track passes; never borrow a neighbour's buffers or
  // assume that a partial set of cached audio/video explains video.buffered.
  selected.forEach(function (record) { preloadsByBuffer.get(record.buffer).videoId = captureVideoID; });
  return snapshots;
}

function registerBuffer(buffer, mime, source) {
  var current = recordsByBuffer.get(buffer);
  if (current && current.generation === pageGeneration) {
    if (mime) {
      current.mime = String(mime);
      current.role = roleFromMime(current.mime);
    }
    return current;
  }
  var record = {
    buffer: buffer,
    source: source || current && current.source || null,
    boundVideoID: current && current.boundVideoID || "",
    generation: pageGeneration,
    index: records.length,
    mime: String(mime || (current && current.mime) || ""),
    role: roleFromMime(mime || (current && current.mime)),
    init: current && (!current.boundVideoID || current.boundVideoID === currentVideoID()) ? current.init : null,
    key: "",
    started: null,
    queue: Promise.resolve(),
    pending: [],
    pendingBytes: 0,
    bytes: 0,
    mediaSegments: 0,
    receivedSegments: 0,
    initializations: 0,
    failed: null
  };
  records.push(record);
  recordsByBuffer.set(buffer, record);
  if (captureActive && captureRecords && captureRecords.length < maxBuffers &&
      (captureSource ? record.source === captureSource : !capturePage.shorts)) {
    record.index = captureRecords.length;
    record.boundVideoID = captureVideoID;
    captureRecords.push(record);
    if (captureReusesPreload) record.failed = new Error("预加载媒体已变化，请刷新详情页后重试");
    else prepareRecord(record);
  }
  return record;
}

function patchMediaSourceConstructor(Constructor) {
  if (!Constructor || !Constructor.prototype || typeof Constructor.prototype.addSourceBuffer !== "function") return;
  var nativeAddSourceBuffer = Constructor.prototype.addSourceBuffer;
  if (nativeAddSourceBuffer.__resDownloaderCaptureHook) return;
  function addSourceBuffer(type) {
    var buffer = nativeAddSourceBuffer.call(this, type);
    registerBuffer(buffer, type, this);
    return buffer;
  }
  addSourceBuffer.__resDownloaderCaptureHook = true;
  Constructor.prototype.addSourceBuffer = addSourceBuffer;
}

patchMediaSourceConstructor(NativeMediaSource);
if (window.ManagedMediaSource && window.ManagedMediaSource !== NativeMediaSource) patchMediaSourceConstructor(window.ManagedMediaSource);

// Associate SourceBuffers with the media element actually playing their object URL.
// The bounded page-local map is never sent to the host or written to a fixture.
if (typeof URL.createObjectURL === "function") {
  var nativeCreateObjectURL = URL.createObjectURL;
  URL.createObjectURL = function (object) {
    var url = nativeCreateObjectURL.apply(this, arguments);
    if (object instanceof NativeMediaSource ||
        window.ManagedMediaSource && object instanceof window.ManagedMediaSource) {
      mediaSourcesByURL.set(url, object);
      if (mediaSourcesByURL.size > 64) mediaSourcesByURL.delete(mediaSourcesByURL.keys().next().value);
    }
    return url;
  };
}

function sourceForVideo(video) {
  if (!video) return null;
  var source = video.srcObject;
  if (source && (source instanceof NativeMediaSource ||
      window.ManagedMediaSource && source instanceof window.ManagedMediaSource)) return source;
  return mediaSourcesByURL.get(video.currentSrc || video.src || "") || null;
}

function recordsForVideo(video, shorts) {
  var source = sourceForVideo(video);
  if (!source) return shorts ? [] : records.slice(0, maxBuffers);
  var selected = [];
  for (var index = 0; index < source.sourceBuffers.length; index++) {
    selected.push(registerBuffer(source.sourceBuffers[index], "", source));
  }
  return selected.slice(0, maxBuffers);
}

function currentCaptureRecords() {
  return captureRecords || records.slice(0, maxBuffers);
}

var nativeAppendBuffer = NativeSourceBuffer.prototype.appendBuffer;
NativeSourceBuffer.prototype.appendBuffer = function (value) {
  var record = registerBuffer(this, "");
  var capturing = captureActive && currentCaptureRecords().indexOf(record) >= 0;
  var bytes = !capturing && value && value.byteLength > maxPreloadTrackBytes ? null : bytesFrom(value);
  var headerLength = initializationLength(bytes);
  var initialization = headerLength > 0;
  // Only accepted append calls belong to capture/preload history. If the native
  // call throws, preserve its behaviour and do not record the rejected bytes.
  var result = nativeAppendBuffer.call(this, value);
  // The player can resend a header after media has already been written.
  // Compare before replacing record.init, and keep any trailing media in order.
  if (initialization && capturing && sameInitialization(record.init, bytes, headerLength)) {
    bytes = bytes.subarray(headerLength);
    initialization = false;
  } else if (initialization) {
    record.init = bytes;
  }
  if (captureActive && capturePage && !captureTargetMatches()) {
    captureActive = false;
    cancelRequested = true;
    updateStatus("页面已切换，正在停止旧抓取…");
  }
  try { rememberPreload(record, bytes, initialization); }
  catch (error) { discardPreload(preloadsByBuffer.get(this)); }
  if (captureReusesPreload && captureRunning && initialization && currentCaptureRecords().indexOf(record) >= 0) invalidatePreload(this);
  if (bytes && captureActive && (!clearingBuffers || initialization) && currentCaptureRecords().indexOf(record) >= 0) {
    queueSegment(record, bytes, initialization);
  }
  return result;
};

if (typeof NativeSourceBuffer.prototype.changeType === "function") {
  var nativeChangeType = NativeSourceBuffer.prototype.changeType;
  NativeSourceBuffer.prototype.changeType = function (type) {
    var result = nativeChangeType.call(this, type);
    invalidatePreload(this);
    registerBuffer(this, type);
    return result;
  };
}

if (typeof NativeSourceBuffer.prototype.abort === "function") {
  var nativeAbortBuffer = NativeSourceBuffer.prototype.abort;
  NativeSourceBuffer.prototype.abort = function () {
    var result = nativeAbortBuffer.call(this);
    invalidatePreload(this);
    return result;
  };
}

function captureKey(record) {
  return "youtube:" + captureVideoID + ":mse:" + record.index + ":" + pageApi.pageSessionId + ":" + captureRunID;
}

function resetPending(record) {
  record.pending = [];
  record.pendingBytes = 0;
}

function appendPending(record, bytes) {
  record.pending.push(bytes);
  record.pendingBytes += bytes.length;
}

// SourceBuffer appends may split a fragment at any byte, or contain several
// fragments. Only deduplicate whole moof/mdat pairs or sized WebM clusters.
function resetTrack(record, initial) {
  resetPending(record);
  record.seen = new Map();
  record.lastFragment = null;
  record.headerBytes = 0;
  record.bytes = 0;
  record.mediaSegments = 0;
  if (!initial) return;
  record.webm = readUint32(initial, 0) === 0x1a45dfa3;
  var end = initializationLength(initial);
  if (!end) throw new Error(fragmentError);
  record.headerBytes = end;
  record.bytes = initial.length;
  if (end < initial.length) record.mediaSegments++;
  appendPending(record, initial);
}

function mp4Child(bytes, start, end, name) {
  while (start + 8 <= end) {
    var size = readUint32(bytes, start);
    if (size < 8 || size > end - start) break;
    if (readUint32(bytes, start + 4) === name) return bytes.subarray(start, start + size);
    start += size;
  }
  throw new Error(fragmentError);
}

function mp4Fragment(bytes, start) {
  var moof = null;
  for (var pos = start; pos + 8 <= bytes.length; pos += size) {
    var size = readUint32(bytes, pos);
    var type = readUint32(bytes, pos + 4);
    if (size < 8) throw new Error(fragmentError);
    if (size > bytes.length - pos) return null;
    if (type === 0x6d6f6f66 && !moof) { // moof
      moof = bytes.subarray(pos, pos + size);
    } else if (type === 0x6d646174 && moof) { // mdat
      var mfhd = mp4Child(moof, 8, moof.length, 0x6d666864);
      var traf = mp4Child(moof, 8, moof.length, 0x74726166);
      var tfdt = mp4Child(traf, 8, traf.length, 0x74666474);
      if (mfhd.length < 16 || tfdt.length < 16 || tfdt[8] > 1 || (tfdt[8] && tfdt.length < 20)) throw new Error(fragmentError);
      var time = readUint32(tfdt, 12);
      if (tfdt[8]) time = time * 0x100000000 + readUint32(tfdt, 16);
      if (!Number.isSafeInteger(time)) throw new Error(fragmentError);
      return {time: time, sequence: readUint32(mfhd, 12), end: pos + size};
    } else if (type !== 0x73747970 && type !== 0x73696478 && type !== 0x656d7367 && type !== 0x70726674) {
      throw new Error(fragmentError); // optional styp, sidx, emsg, prft
    }
  }
  return null;
}

function webmFragment(bytes, start) {
  if (start + 5 > bytes.length) return null;
  if (readUint32(bytes, start) !== 0x1f43b675) throw new Error(fragmentError);
  var pos = start + 4;
  var width = Math.clz32(bytes[pos]) - 23;
  if (width > 8) throw new Error(fragmentError);
  if (pos + width > bytes.length) return null;
  var size = bytes[pos++] & (255 >> width);
  for (var i = 1; i < width; i++) size = size * 256 + bytes[pos++];
  if (!Number.isSafeInteger(size) || size === Math.pow(2, 7 * width) - 1) throw new Error(fragmentError);
  var end = pos + size;
  if (end > bytes.length) return null;
  // YouTube places the timestamp (E7) first, in milliseconds.
  if (pos + 2 > end || bytes[pos++] !== 0xe7) throw new Error(fragmentError);
  var length = bytes[pos++] - 128;
  if (length < 1 || length > 8 || pos + length > end) throw new Error(fragmentError);
  var time = 0;
  while (length--) time = time * 256 + bytes[pos++];
  if (!Number.isSafeInteger(time)) throw new Error(fragmentError);
  return {time: time, end: end};
}

function orderedBatch(record, bytes, final) {
  var start = record.headerBytes;
  var fragments = [];
  while (start < bytes.length) {
    var fragment = record.webm ? webmFragment(bytes, start) : mp4Fragment(bytes, start);
    if (!fragment) break;
    fragment.start = start;
    fragments.push(fragment);
    start = fragment.end;
  }
  if (start < bytes.length) {
    if (final || bytes.length - start >= 2 * uploadSliceSize) throw new Error(fragmentError);
    appendPending(record, bytes.slice(start));
  }
  var ordered = new Uint8Array(start);
  var cursor = record.headerBytes;
  ordered.set(bytes.subarray(0, cursor));
  record.headerBytes = 0;
  fragments.sort(function (a, b) { return a.time - b.time; });
  fragments.forEach(function (part) {
    var length = part.end - part.start;
    var previous = record.lastFragment;
    var known = record.seen.get(part.time);
    if (known) {
      if (known.end - known.start !== length || known.sequence !== part.sequence) throw new Error(fragmentError);
      record.bytes -= length;
      return;
    }
    // Already uploaded batches cannot be reordered. Reject holes or a late
    // unseen fragment before the host can mark either track complete.
    if (previous) {
      if (part.time <= previous.time || (!record.webm && part.sequence !== previous.sequence + 1)) throw new Error(fragmentError);
    } else if (record.webm ? part.time > 100 : part.sequence > 1) {
      throw new Error(fragmentError);
    }
    record.lastFragment = part;
    record.seen.set(part.time, part);
    ordered.set(bytes.subarray(part.start, part.end), cursor);
    cursor += length;
  });
  return ordered.subarray(0, cursor);
}

async function captureStoreCall(callback, milliseconds, timeoutMessage, failureMessage) {
  try {
    return await withTimeout(callback(), milliseconds, timeoutMessage);
  } catch (error) {
    var detail = error && error.message || "";
    var safeMessage = detail === timeoutMessage ? timeoutMessage : failureMessage;
    var failure = new Error(safeMessage + (detail && detail !== safeMessage ? "：" + detail : ""));
    failure.safeCaptureMessage = safeMessage;
    throw failure;
  }
}

async function flushRecord(record, final) {
  if (!record.pendingBytes) return;
  var combined = new Uint8Array(record.pendingBytes);
  var cursor = 0;
  record.pending.forEach(function (bytes) {
    combined.set(bytes, cursor);
    cursor += bytes.length;
  });
  resetPending(record);
  combined = orderedBatch(record, combined, final);
  for (var offset = 0; offset < combined.length; offset += uploadSliceSize) {
    await captureStoreCall(
      function () { return pageApi.capture.write(record.key, combined.subarray(offset, Math.min(combined.length, offset + uploadSliceSize))); },
      60000,
      "写入宿主缓存超时", "写入宿主缓存失败"
    );
  }
}

function prepareRecord(record) {
  if (record.started) return record.started;
  record.key = captureKey(record);
  record.receivedSegments = 0;
  record.initializations = 0;
  record.failed = null;
  record.queue = Promise.resolve();
  var initial = record.init;
  record.started = captureStoreCall(function () { return pageApi.capture.start(record.key); },
    10000, "连接宿主缓存超时", "连接宿主缓存失败").then(function () {
    resetTrack(record, initial);
    if (initial) record.initializations = 1;
  }).catch(function (error) {
    record.failed = error;
    throw error;
  });
  // Buffers created during capture may not receive a segment immediately. Observe startup
  // rejection now; the capture loop and queue still propagate record.failed to the user.
  record.started.catch(function () {});
  return record.started;
}

function queueSegment(record, bytes, initialization) {
  if (!record || !bytes || !bytes.length || record.index >= maxBuffers || record.failed) return;
  prepareRecord(record);
  if (!initialization) record.receivedSegments++;
  record.queue = record.queue.then(async function () {
    if (record.failed || record.generation !== pageGeneration) return;
    await record.started;
    if (initialization) {
      if (record.mediaSegments) {
        logStatus("抓取失败：新收到的初始化段与已写入的媒体不匹配，请固定播放画质后重试");
        throw new Error(fragmentError);
      }
      await captureStoreCall(function () { return pageApi.capture.start(record.key); },
        10000, "重置宿主缓存超时", "重置宿主缓存失败");
      resetTrack(record, bytes);
      record.initializations++;
      return;
    }
    appendPending(record, bytes);
    record.bytes += bytes.length;
    record.mediaSegments++;
    if (record.pendingBytes >= uploadSliceSize) await flushRecord(record, false);
  }).catch(function (error) {
    record.failed = error;
  });
}

function currentPage() {
  try {
    var url = new URL(location.href);
    if (!/^https:\/\/(?:www\.|m\.)?youtube\.com$/.test(url.origin)) return null;
    var shorts = /^\/shorts\/([A-Za-z0-9_-]{11})\/?$/.exec(url.pathname);
    var id = shorts ? shorts[1] : url.pathname === "/watch" ? url.searchParams.get("v") || "" : "";
    if (!/^[A-Za-z0-9_-]{11}$/.test(id)) return null;
    return {videoId: id, shorts: !!shorts, pageUrl: url.origin + (shorts ? "/shorts/" + id : "/watch?v=" + id)};
  } catch (error) {}
  return null;
}

function currentVideoID() {
  var page = currentPage();
  return page ? page.videoId : "";
}

function currentPlayer() {
  var page = currentPage();
  if (!page) return null;
  var player = document.getElementById(page.shorts ? "shorts-player" : "movie_player");
  try {
    var data = player && typeof player.getVideoData === "function" ? player.getVideoData() : null;
    if (!data && !page.shorts) {
      var details = window.ytInitialPlayerResponse && window.ytInitialPlayerResponse.videoDetails;
      if (details) data = {video_id: details.videoId, title: details.title};
    }
    if (!data || data.video_id !== page.videoId) return null;
    var video = player && typeof player.querySelector === "function" ? player.querySelector("video") : null;
    // Never fall back to the first document-wide video on Shorts: movie_player can
    // coexist there with shorts-player, and neighbouring clips may be preloaded.
    if (!video && !page.shorts) video = document.querySelector("video.html5-main-video") || document.querySelector("video");
    return video ? {page: page, player: player, video: video, data: data} : null;
  } catch (error) { return null; }
}

function captureTargetMatches() {
  if (!capturePage || !captureVideo) return true;
  var current = currentPlayer();
  return !!current && current.page.pageUrl === capturePage.pageUrl && current.video === captureVideo &&
    (!captureSource || sourceForVideo(captureVideo) === captureSource) && !captureVideo.mediaKeys;
}

function currentTitle() {
  var value = String(document.title || "").replace(/\s*-\s*YouTube\s*$/i, "").trim();
  return value || "YouTube 视频";
}

function playerAnnouncement() {
  try {
    var current = currentPlayer();
    if (!current) return null;
    var data = current.data;
    var video = current.video;
    // During SPA navigation the address can change before the player does.
    if (!video || video.readyState < 1 || !isFinite(video.duration) || video.duration <= 0 || video.mediaKeys) return null;
    var title = typeof data.title === "string" && data.title.trim() ? data.title.trim() :
      current.page.shorts ? "YouTube Shorts " + current.page.videoId : currentTitle();
    return {type: "player-ready", videoId: current.page.videoId, title: title.slice(0, 500),
      pageUrl: current.page.pageUrl, lengthSeconds: video.duration};
  } catch (error) { return null; }
}

function stopPlayerAnnouncement() {
  announcementGeneration++;
  if (announcementTimer) clearTimeout(announcementTimer);
  announcementTimer = null;
}

function schedulePlayerAnnouncement() {
  stopPlayerAnnouncement();
  var generation = announcementGeneration;
  async function attempt(number) {
    if (generation !== announcementGeneration) return;
    var message = playerAnnouncement();
    void updateOperationState().catch(function () {});
    if (message && message.videoId === announcedVideoID) return;
    if (message && !announcementSending) {
      announcementSending = true;
      try {
        var result = await withTimeout(pageApi.send(message), 5000, "上报页面资源超时");
        if (result && result.ok && generation === announcementGeneration) {
          announcedVideoID = message.videoId;
          return;
        }
      } catch (error) { /* Retry a temporarily unavailable bridge, within this readiness window. */ }
      finally { announcementSending = false; }
    }
    if (number < 29 && generation === announcementGeneration) {
      announcementTimer = setTimeout(function () { void attempt(number + 1); }, 1000);
    }
  }
  void attempt(0);
}

function consumeAutomaticRetry() {
  try {
    var raw = sessionStorage.getItem(retryStorageKey);
    sessionStorage.removeItem(retryStorageKey);
    if (!raw) return false;
    var value = JSON.parse(raw);
    // Local page-button continuation never accepts operation tickets or legacy
    // page-command credentials. The SDK exclusively owns operation continuation.
    return !!value && !value.command && value.local === true && value.videoId === currentVideoID() && Number(value.expiresAt) > Date.now();
  } catch (error) { return false; }
}

function scheduleAutomaticRetry(retryUsed) {
  if (retryUsed || activeOperation) return false;
  var videoID = currentVideoID();
  if (!videoID) return false;
  try {
    sessionStorage.setItem(retryStorageKey, JSON.stringify({local: true, videoId: videoID, expiresAt: Date.now() + 60000}));
    return true;
  } catch (error) { return false; }
}

function canRetryCapture(message, target) {
  if (message === fragmentError || message === "预加载媒体已变化，请刷新详情页后重试") return true;
  if (message === "播放器尚未准备完成" || message === "等待新的媒体分片超时") return true;
  // Tail-only coverage can report substantial progress while the first gap is
  // still zero. Recovery eligibility must not depend on that percentage.
  return target === 0 && (message === "目标区间加载超时" ||
    message === "播放器定位失败，请刷新详情页后重试" ||
    message === "播放器定位恢复超时，请刷新详情页后重试");
}

function wait(milliseconds) {
  return new Promise(function (resolve) { setTimeout(resolve, milliseconds); });
}

function withTimeout(value, milliseconds, message) {
  return new Promise(function (resolve, reject) {
    var timer = setTimeout(function () { reject(new Error(message)); }, milliseconds);
    Promise.resolve(value).then(function (result) {
      clearTimeout(timer);
      resolve(result);
    }, function (error) {
      clearTimeout(timer);
      reject(error);
    });
  });
}

function resetForPageNavigation() {
  pageNavigating = true;
  stopPlayerAnnouncement();
  announcedVideoID = "";
  void pageApi.operations.setState({ready: false, login: "unknown", context: currentVideoID()}).catch(function () {});
  // Once submitted, completed cache belongs to the download queue, not page navigation.
  var staleRecords = captureRunning && captureOwnsCache && !captureSubmitted ? currentCaptureRecords().slice() : [];
  captureActive = false;
  if (captureRunning) cancelRequested = true;
  pageGeneration++;
  records = [];
  if (!captureRunning) captureVideoID = "";
  staleRecords.filter(function (record) {
    return !!record.started && !!record.key;
  }).forEach(function (record) {
    withTimeout(pageApi.capture.abort(record.key), 2000, "清理旧页面缓存超时").catch(function () {});
  });
  updateStatus(captureRunning ? "页面已切换，正在停止旧抓取…" : "已切换视频，可以开始抓取", 0);
}

async function startCapturePlayback(video) {
  checkCaptureHealth();
  var rejected = false;
  try {
    await Promise.race([
      Promise.resolve(video.play()).catch(function () { rejected = true; }),
      wait(1500)
    ]);
  } catch (error) { rejected = true; }
  checkCaptureHealth();
  if (rejected) throw new Error("播放器无法开始播放，请先手动播放视频后重试");
  // A pending play() can still load data. Keep it alive until this interval's
  // coverage is sufficient; pausing after a fixed delay stalls Shorts loading.
}

function pauseCaptureVideo(video) {
  if (!captureTargetMatches()) return;
  try { video.pause(); } catch (error) {}
}

async function waitForPlayer(expectedVideoID) {
  for (var attempt = 0; attempt < 100; attempt++) {
    if (cancelRequested || expectedVideoID && currentVideoID() !== expectedVideoID) throw new Error("页面已切换，已停止原视频抓取");
    var current = currentPlayer();
    var video = current && current.video;
    if (video && video.mediaKeys) throw new Error("不支持受 DRM 保护的视频");
    if (video && isFinite(video.duration) && video.duration > 0 && video.readyState >= 1) {
      var selected = recordsForVideo(video, current.page.shorts);
      if (selected.length && (!current.page.shorts || selected.some(function (record) { return record.role === "video" && !!record.init; }))) return video;
    }
    await wait(100);
  }
  var page = currentPage();
  throw new Error(page && page.shorts ? "无法关联当前短视频的媒体轨道，请刷新详情页后重试" : "播放器尚未准备完成");
}

async function clearBufferedMedia(duration) {
  // Sequential removal leaves no other cleanup task running if one buffer fails.
  var activeRecords = currentCaptureRecords();
  for (var index = 0; index < activeRecords.length; index++) {
    var buffer = activeRecords[index].buffer;
    await waitForBufferIdle(buffer);
    var failed = false;
    var onFailure = function () { failed = true; };
    buffer.addEventListener("error", onFailure);
    buffer.addEventListener("abort", onFailure);
    try {
      checkCaptureHealth();
      try { buffer.remove(0, duration + 1); }
      catch (error) { throw new Error("清理播放器缓冲失败，请刷新详情页后重试"); }
      await waitForBufferIdle(buffer);
      if (failed) throw new Error("清理播放器缓冲失败，请刷新详情页后重试");
    } finally {
      buffer.removeEventListener("error", onFailure);
      buffer.removeEventListener("abort", onFailure);
    }
  }
}

async function waitForBufferIdle(buffer) {
  for (var attempt = 0; attempt < 50; attempt++) {
    checkCaptureHealth();
    if (!buffer.updating) return;
    await wait(100);
  }
  checkCaptureHealth();
  if (buffer.updating) throw new Error("清理播放器缓冲超时，请刷新详情页后重试");
}

function seek(video, seconds) {
  var target = Math.max(0, Math.min(seconds, Math.max(0, video.duration - 0.1)));
  var current = currentPlayer();
  var player = current && current.video === video ? current.player : null;
  try {
    if (player && typeof player.seekTo === "function") {
      player.seekTo(target, true);
      return;
    }
  } catch (error) {}
  video.currentTime = target;
}

async function seekForCapture(video, seconds) {
  checkCaptureHealth();
  pauseCaptureVideo(video);
  var target = Math.max(0, Math.min(seconds, Math.max(0, video.duration - 0.1)));
  for (var pass = 0; pass < 2; pass++) {
    checkCaptureHealth();
    try {
      if (pass === 0) seek(video, target);
      else video.currentTime = target;
    } catch (error) { /* Verify the actual position before failing or falling back. */ }
    for (var attempt = 0; attempt < 20; attempt++) {
      checkCaptureHealth();
      // seeked may wait for missing media data. Verify the requested position,
      // then allow play() to load it instead of waiting for seeked while paused.
      if (isFinite(video.currentTime) && Math.abs(video.currentTime - target) <= 0.75) return;
      await wait(100);
    }
    checkCaptureHealth();
    if (isFinite(video.currentTime) && Math.abs(video.currentTime - target) <= 0.75) return;
  }
  throw new Error("播放器定位失败，请刷新详情页后重试");
}

function recoveryAnchor(video, target) {
  // Use only the pinned video's *live* buffered ranges, not remembered coverage
  // or a neighbouring Shorts player. Stay away from range ends and the gap.
  var best = null;
  var ranges = video.buffered;
  if (!ranges) return null;
  for (var index = 0; index < Math.min(ranges.length, 32); index++) {
    var start = Math.max(0, ranges.start(index));
    var end = Math.min(video.duration, ranges.end(index));
    if (!isFinite(start) || !isFinite(end) || end - start < 0.5) continue;
    var candidate = Math.max(start + 0.25, Math.min(target, end - 0.25));
    if (Math.abs(candidate - target) <= 1) continue;
    if (!best || Math.abs(candidate - target) < Math.abs(best.time - target)) {
      best = {time: candidate, start: start, end: end};
    }
  }
  return best;
}

async function recoverCapturePlayback(video, target) {
  checkCaptureHealth();
  var anchor = video.seeking || video.readyState < 2 ? recoveryAnchor(video, target) : null;
  if (anchor) {
    updateStatus("定位尚未完成，正在重新加载目标区间…");
    await seekForCapture(video, anchor.time);
    await startCapturePlayback(video);
    var ready = false;
    for (var attempt = 0; attempt <= 30; attempt++) {
      checkCaptureHealth();
      // currentTime alone only acknowledges a seek request. Require a usable
      // frame at the alternate position before requesting the original gap.
      if (!video.seeking && video.readyState >= 2 &&
          video.currentTime >= anchor.start && video.currentTime < anchor.end) {
        ready = true;
        break;
      }
      if (attempt < 30) await wait(100);
    }
    if (!ready) throw new Error("播放器定位恢复超时，请刷新详情页后重试");
    checkCaptureHealth();
  }
  await seekForCapture(video, target);
  await startCapturePlayback(video);
  // This is a request, not proof of recovery. loadAround still requires actual
  // target coverage, and its original bounded polling window is not reset.
}

function mergeRanges(values) {
  values.sort(function (left, right) { return left[0] - right[0]; });
  var merged = [];
  values.forEach(function (value) {
    if (!merged.length || value[0] > merged[merged.length - 1][1] + 0.25) merged.push(value.slice());
    else if (value[1] > merged[merged.length - 1][1]) merged[merged.length - 1][1] = value[1];
  });
  return merged;
}

function rememberBuffered(video, coverage) {
  var values = coverage.slice();
  for (var index = 0; index < video.buffered.length; index++) values.push([video.buffered.start(index), video.buffered.end(index)]);
  return mergeRanges(values);
}

function firstGap(coverage, duration) {
  var cursor = 0;
  for (var index = 0; index < coverage.length; index++) {
    if (coverage[index][0] > cursor + 0.75) return cursor;
    if (coverage[index][1] > cursor) cursor = coverage[index][1];
  }
  return cursor >= duration - 0.75 ? null : cursor;
}

function coveredSeconds(coverage, duration) {
  var total = 0;
  coverage.forEach(function (value) { total += Math.max(0, Math.min(duration, value[1]) - Math.max(0, value[0])); });
  return Math.min(duration, total);
}

function logStatus(message, progress) {
  var level = message.indexOf("失败") >= 0 ? "error" :
    /取消|重新连接|停止旧抓取|停止原视频抓取|再次唤醒|定位尚未完成/.test(message) ? "warn" : "info";
  var percent = typeof progress === "number" && isFinite(progress) ? Math.floor(Math.max(0, Math.min(100, progress))) : null;
  var line = message + (percent !== null && message.indexOf("%") < 0 ? " (" + percent + "%)" : "");
  var key = level + ":" + line;
  if (key === lastConsoleStatus) return;
  lastConsoleStatus = key;
  // Only fixed status text and numeric progress belong here, never bridge errors or payloads.
  try {
    if (typeof console === "undefined") return;
    var write = console[level] || console.log;
    if (typeof write === "function") write.call(console, "[res-downloader][YouTube] " + line);
  } catch (error) { /* A website's console override must not interrupt capture. */ }
}

var captureValidationMessages = {
  context_missing: "页面会话上下文缺失，请重新加载插件并刷新详情页",
  script_mismatch: "页面脚本不匹配，请重新安装插件并刷新详情页",
  page_invalid: "视频页面地址无效，请打开对应详情页后重试",
  video_id_invalid: "抓取消息中的视频 ID 无效，请刷新详情页后重试",
  video_mismatch: "抓取视频与页面视频不一致，请打开对应视频后重试",
  origin_invalid: "页面会话来源无效，请刷新详情页后重试",
  origin_mismatch: "抓取页面与会话来源不一致，请刷新详情页后重试"
};

function captureBridgeError(result) {
  var validation = result && result.data && result.data.validation;
  var code = validation && validation.code;
  if (typeof code === "string" && Object.prototype.hasOwnProperty.call(captureValidationMessages, code)) {
    var checks = {};
    ["contextPresent", "scriptMatches", "pageParsed", "videoIdValid", "videoMatches", "originValid", "originMatches"].forEach(function (key) {
      var value = validation.checks && validation.checks[key];
      checks[key] = typeof value === "boolean" ? value : null;
    });
    // Copy only fixed codes and boolean checks from the bridge, never its payload.
    logStatus("页面消息校验失败 " + JSON.stringify({code: code, checks: checks}));
    return new Error(captureValidationMessages[code]);
  }
  return new Error(result && result.error || "资源上报失败");
}

async function validateCaptureTarget(page) {
  var result = await withTimeout(pageApi.send({type: "capture-validate", pageUrl: page.pageUrl, videoId: page.videoId}),
    10000, "校验抓取页面超时");
  if (!result || !result.data || result.data.captureProtocol !== "capture-validation-v1") {
    throw new Error("插件与页面脚本版本不一致，请重新安装插件并刷新详情页");
  }
  if (result.ok !== true) throw captureBridgeError(result);
}

function safeCaptureFailure(error) {
  // Exact allowlist only: raw browser/bridge errors may contain private URLs or tokens.
  var known = ["播放器尚未准备完成", "等待新的媒体分片超时", "目标区间加载超时",
    fragmentError, "预加载媒体已变化，请刷新详情页后重试",
    "播放器无法开始播放，请先手动播放视频后重试", "播放器定位失败，请刷新详情页后重试",
    "播放器定位恢复超时，请刷新详情页后重试",
    "清理播放器缓冲失败，请刷新详情页后重试", "清理播放器缓冲超时，请刷新详情页后重试",
    "无法关联当前短视频的媒体轨道，请刷新详情页后重试", "不支持受 DRM 保护的视频",
    "没有捕获到视频轨道", "无法识别视频 ID", "页面已切换，请打开对应视频后重试",
    "视频区间没有完整覆盖", "资源上报失败", "确认业务操作超时", "创建下载任务超时", "校验抓取页面超时",
    "插件与页面脚本版本不一致，请重新安装插件并刷新详情页",
    "连接宿主缓存超时", "连接宿主缓存失败", "重置宿主缓存超时", "重置宿主缓存失败",
    "写入宿主缓存超时", "写入宿主缓存失败", "完成宿主缓存超时", "完成宿主缓存失败", "清理宿主缓存超时", "清理宿主缓存失败",
    "宿主不支持刷新续接，请更新软件后重试"];
  var message = error && error.safeCaptureMessage || error && error.message;
  var validationKnown = Object.keys(captureValidationMessages).some(function (key) { return captureValidationMessages[key] === message; });
  return known.indexOf(message) >= 0 || validationKnown ? "抓取失败：" + message : "抓取失败，请在软件中查看错误详情";
}

function updateStatus(text, progress, consoleMessage) {
  lastStatus = {message: String(text).slice(0, 250), progress: typeof progress === "number" ? Math.max(0, Math.min(100, progress)) : lastStatus.progress};
  logStatus(consoleMessage || lastStatus.message, progress);
  if (activeOperation && Date.now() - lastReportAt >= 1500) void reportOperation("running");
  if (!ui) return;
  ui.status.textContent = text;
  if (typeof progress === "number") ui.progress.style.width = Math.max(0, Math.min(100, progress)) + "%";
}

function reportOperation(state) {
  if (!activeOperation || state !== "running") return Promise.resolve();
  var operation = activeOperation;
  lastReportAt = Date.now();
  reportQueue = reportQueue.catch(function () {}).then(function () {
    return withTimeout(operation.report(lastStatus.progress), 10000, "报告抓取进度超时");
  });
  return reportQueue.catch(function () {
    if (activeOperation === operation) cancelRequested = true;
  });
}

function receivedMediaSegments() {
  return currentCaptureRecords().reduce(function (total, record) {
    return total + record.receivedSegments;
  }, 0);
}

function checkCaptureHealth() {
  if (!captureTargetMatches()) throw new Error("页面已切换，已停止原视频抓取");
  if (cancelRequested) throw new Error("已取消");
  if (captureReusesPreload) {
    var selected = currentCaptureRecords();
    if (!captureSource || captureSource.sourceBuffers.length !== selected.length || selected.some(function (record, index) {
      return record.buffer !== captureSource.sourceBuffers[index];
    })) throw new Error("预加载媒体已变化，请刷新详情页后重试");
  }
  currentCaptureRecords().forEach(function (record) {
    if (record.failed) throw record.failed;
  });
}

async function loadAround(video, target, coverage) {
  checkCaptureHealth();
  var startingSegments = receivedMediaSegments();
  try {
    await seekForCapture(video, target);
    await startCapturePlayback(video);
    var previousEnd = -1;
    var stalled = 0;
    var wakeAttempted = false;
    for (var attempt = 0; attempt <= 60; attempt++) {
      checkCaptureHealth();
      coverage = rememberBuffered(video, coverage);
      var progress = Math.min(99, coveredSeconds(coverage, video.duration) / video.duration * 100);
      if (Math.floor(progress) > Math.floor(lastStatus.progress)) updateStatus("正在抓取 " + Math.floor(progress) + "%", progress);
      var containing = null;
      for (var index = 0; index < coverage.length; index++) {
        if (coverage[index][0] <= target + 0.75 && coverage[index][1] >= target) containing = coverage[index];
      }
      if (containing && (containing[1] >= target + 2 || containing[1] >= video.duration - 0.5)) return coverage;
      if (attempt === 60) break;
      var end = containing ? containing[1] : -1;
      stalled = end === previousEnd ? stalled + 1 : 0;
      previousEnd = end;
      if (!wakeAttempted && stalled >= 10) {
        wakeAttempted = true;
        updateStatus("加载暂时停滞，正在再次唤醒播放器…");
        logCaptureDiagnostics(video, target);
        await recoverCapturePlayback(video, target);
      }
      await wait(500);
    }
    checkCaptureHealth();
    if (receivedMediaSegments() === startingSegments) throw new Error("等待新的媒体分片超时");
    throw new Error("目标区间加载超时");
  } catch (error) {
    // Snapshot before finally pauses the video, preserving the failure state.
    logCaptureDiagnostics(video, target);
    throw error;
  } finally {
    pauseCaptureVideo(video);
  }
}

function logCaptureDiagnostics(video, target) {
  // Only bounded numeric state and fixed role labels; never URLs, exceptions,
  // MIME strings, command parameters, cache keys or page/session identifiers.
  function number(value) { return typeof value === "number" && isFinite(value) ? Math.round(value * 1000) / 1000 : null; }
  function ranges(buffer) {
    var result = [];
    try {
      var values = buffer.buffered;
      for (var index = 0; index < Math.min(values.length, 8); index++) result.push([number(values.start(index)), number(values.end(index))]);
    } catch (error) {}
    return result;
  }
  try {
    console.warn("[res-downloader][YouTube] 播放器诊断 " + JSON.stringify({
      target: number(target), time: number(video.currentTime), duration: number(video.duration),
      captureMode: captureReusesPreload ? "preload" : "fresh",
      mediaSourceState: captureSource && ["open", "ended", "closed"].indexOf(captureSource.readyState) >= 0 ? captureSource.readyState : "unknown",
      paused: !!video.paused, seeking: !!video.seeking, readyState: number(video.readyState),
      mediaError: video.error ? number(video.error.code) : null, buffered: ranges(video),
      tracks: currentCaptureRecords().slice(0, maxBuffers).map(function (record) {
        return {role: record.role === "audio" ? "audio" : record.role === "video" ? "video" : "unknown",
          received: number(record.receivedSegments), segments: number(record.mediaSegments), bytes: number(record.bytes), initializations: number(record.initializations),
          updating: !!record.buffer.updating, buffered: ranges(record.buffer)};
      })
    }));
  } catch (error) {}
}

async function completeCapture(videoID, title, generation) {
  captureActive = false;
  var activeRecords = currentCaptureRecords().filter(function (record) { return !!record.started; });
  await Promise.all(activeRecords.map(function (record) { return record.queue; }));
  activeRecords.forEach(function (record) {
    if (record.failed) throw record.failed;
  });
  var expectsAudio = activeRecords.some(function (record) { return record.role === "audio"; });
  activeRecords = activeRecords.filter(function (record) { return record.bytes > 0 && record.mediaSegments > 0 && record.role; });

  var largestByRole = {};
  activeRecords.forEach(function (record) {
    if (!largestByRole[record.role] || record.bytes > largestByRole[record.role].bytes) largestByRole[record.role] = record;
  });
  var selectedRecords = Object.keys(largestByRole).map(function (role) { return largestByRole[role]; });
  var discardedRecords = currentCaptureRecords().filter(function (record) {
    return !!record.started && selectedRecords.indexOf(record) < 0;
  });
  activeRecords = selectedRecords;
  if (expectsAudio && !largestByRole.audio) throw new Error(fragmentError);
  if (!activeRecords.some(function (record) { return record.role === "video"; })) throw new Error("没有捕获到视频轨道");
  for (var index = 0; index < activeRecords.length; index++) {
    var track = activeRecords[index];
    if (!track.initializations) throw new Error(fragmentError);
    await flushRecord(track, true);
    if (!track.lastFragment) throw new Error(fragmentError);
  }
  await Promise.all(discardedRecords.map(function (record) {
    resetPending(record);
    return withTimeout(pageApi.capture.abort(record.key), 5000, "清理宿主缓存超时").catch(function () {});
  }));
  // Completed cache leaves the page's abortable write set; never restart the
  // capture after crossing this boundary, even before resource submission.
  captureFinalizing = true;
  await Promise.all(activeRecords.map(function (record) {
    return captureStoreCall(function () { return pageApi.capture.complete(record.key); },
      10000, "完成宿主缓存超时", "完成宿主缓存失败");
  }));
  if (cancelRequested || generation !== pageGeneration || currentVideoID() !== videoID) throw new Error("已取消");
  checkCaptureHealth();
  logStatus("正在创建下载任务", 100);
  if (activeOperation) {
    await reportQueue.catch(function () {});
    await withTimeout(activeOperation.report(100), 10000, "确认业务操作超时");
  }
  if (cancelRequested || generation !== pageGeneration || currentVideoID() !== videoID) throw new Error("已取消");
  checkCaptureHealth();
  captureSubmitted = true;
  var payload = {
    type: "capture-complete",
    pageUrl: capturePage ? capturePage.pageUrl : location.href,
    videoId: videoID,
    title: String(title).slice(0, 500),
    tracks: activeRecords.map(function (record) {
      return {
        index: record.index,
        role: record.role,
        captureKey: record.key,
        mime: record.mime,
        extension: extensionFromMime(record.mime, record.role),
        size: record.bytes
      };
    })
  };
  if (activeOperation) return payload;
  var result = await withTimeout(pageApi.send(payload), 10000, "创建下载任务超时");
  if (!result || !result.ok) {
    captureSubmitted = false;
    throw captureBridgeError(result);
  }
}

async function runCapture(expectedVideoID, resumedAfterReload) {
  if (captureRunning) {
    cancelRequested = true;
    updateStatus("正在取消…");
    return;
  }
  // A new user command/button click gets its own allowance, even for the same
  // video. Only the explicit bootstrap continuation has already used its retry.
  var retryUsed = resumedAfterReload === true;
  automaticRetryPending = false;
  captureRunning = true;
  captureReusesPreload = false;
  captureOwnsCache = false;
  captureSubmitted = false;
  captureFinalizing = false;
  // No cache belongs to this run until preflight succeeds and prepareRecord starts.
  // A failed preflight must not abort a preceding run's submitted download cache.
  captureRecords = [];
  captureRunID++;
  lastConsoleStatus = "";
  cancelRequested = false;
  installButton();
  if (ui) ui.button.textContent = "取消抓取";
  var video = null;
  var original = null;
  var completedSuccessfully = false;
  var target = null;
  var loadingInterval = false;
  var runGeneration = pageGeneration;
  var retryScheduled = false;
  var runVideoID = expectedVideoID || currentVideoID();
  var operationPayload = null;
  var operationFailure = null;
  if (activeOperation) reportTimer = setInterval(function () { void reportOperation("running"); }, 15000);
  try {
    updateStatus("开始抓取，正在等待播放器…", 0);
    video = await waitForPlayer(runVideoID);
    captureVideoID = currentVideoID();
    if (!captureVideoID) throw new Error("无法识别视频 ID");
    if (expectedVideoID && captureVideoID !== expectedVideoID) throw new Error("页面已切换，请打开对应视频后重试");
    capturePage = currentPage();
    captureVideo = video;
    captureSource = sourceForVideo(video);
    checkCaptureHealth();
    updateStatus("正在校验抓取页面…", 0);
    await validateCaptureTarget(capturePage);
    if (cancelRequested || runGeneration !== pageGeneration) throw new Error("已取消");
    checkCaptureHealth();
    captureRecords = recordsForVideo(video, capturePage.shorts);
    if (capturePage.shorts && (!captureSource || !captureRecords.length)) throw new Error("无法关联当前短视频的媒体轨道，请刷新详情页后重试");
    captureRecords.forEach(function (record, index) {
      record.index = index;
      record.boundVideoID = captureVideoID;
      record.failed = null;
    });
    var player = currentPlayer();
    var captureTitle = player && typeof player.data.title === "string" && player.data.title.trim() ? player.data.title :
      capturePage.shorts ? "YouTube Shorts " + captureVideoID : currentTitle();
    original = {time: video.currentTime, paused: video.paused, muted: video.muted, rate: video.playbackRate, loop: video.loop};
    pauseCaptureVideo(video);
    video.muted = true;
    video.playbackRate = 1;
    video.loop = false;
    // Stop playback and settle accepted appends before taking an all-track
    // snapshot. No host writes happen during passive preloading.
    for (var preloadIndex = 0; preloadIndex < captureRecords.length; preloadIndex++) {
      await waitForBufferIdle(captureRecords[preloadIndex].buffer);
    }
    checkCaptureHealth();
    var preloaded = retryUsed ? null : reusablePreloads(video);
    captureReusesPreload = !!preloaded;
    clearingBuffers = !preloaded;
    captureOwnsCache = true;
    captureActive = true;
    updateStatus(preloaded ? "正在复用预加载分片…" : "正在连接宿主缓存…", 0);
    var starts = currentCaptureRecords().map(function (record) {
      record.started = null;
      var started = prepareRecord(record);
      discardPreload(preloadsByBuffer.get(record.buffer));
      return started;
    });
    // Enqueue saved media synchronously before yielding to live append events.
    // prepareRecord has already enqueued each track's initialization segment.
    if (preloaded) preloaded.forEach(function (snapshot) {
      snapshot.chunks.forEach(function (bytes) { queueSegment(snapshot.record, bytes, false); });
    });
    preloaded = null;
    await Promise.all(starts);
    checkCaptureHealth();
    var coverage = [];
    if (captureReusesPreload) {
      await Promise.all(currentCaptureRecords().map(function (record) { return record.queue; }));
      checkCaptureHealth();
      coverage = rememberBuffered(video, []);
    } else {
      updateStatus("正在清理播放器缓冲…", 0);
      if (video.currentTime > 0.75) await seekForCapture(video, 0);
      await clearBufferedMedia(video.duration);
      clearingBuffers = false;
    }
    if (cancelRequested || runGeneration !== pageGeneration) throw new Error("已取消");
    var loops = 0;
    while (loops++ < 2000) {
      target = firstGap(coverage, video.duration);
      if (target === null) break;
      var progress = video.duration ? coveredSeconds(coverage, video.duration) / video.duration * 100 : 0;
      updateStatus("正在抓取 " + Math.floor(progress) + "%", progress);
      loadingInterval = true;
      coverage = await loadAround(video, target, coverage);
      loadingInterval = false;
    }
    if (firstGap(coverage, video.duration) !== null) throw new Error("视频区间没有完整覆盖");
    if (cancelRequested || runGeneration !== pageGeneration) throw new Error("已取消");
    updateStatus("正在写入缓存…", 100);
    operationPayload = await completeCapture(captureVideoID, captureTitle, runGeneration);
    completedSuccessfully = true;
    updateStatus(activeOperation ? "抓取完成，正在提交结果" : "抓取完成，已加入下载任务", 100);
  } catch (error) {
    captureActive = false;
    if (video && !loadingInterval) logCaptureDiagnostics(video, target);
    var message = error && error.message || "未知错误";
    operationFailure = error;
    retryScheduled = !retryUsed && !cancelRequested && !captureSubmitted && !captureFinalizing &&
      !(activeOperation && activeOperation.signal.aborted) && runGeneration === pageGeneration &&
      currentVideoID() === runVideoID && captureTargetMatches() && canRetryCapture(message, target);
    if (retryScheduled) updateStatus("正在重新连接播放器…", 0);
    else {
      var cancelled = message === "已取消" || message === "页面已切换，已停止原视频抓取";
      updateStatus(cancelled ? message : safeCaptureFailure(error));
    }
  } finally {
    captureActive = false;
    clearingBuffers = false;
    if (reportTimer) clearInterval(reportTimer);
    reportTimer = null;
    var stoppedRecords = currentCaptureRecords().slice();
    var cleanupFailure = null;
    await Promise.all(stoppedRecords.map(function (record) {
      return Promise.all([Promise.resolve(record.started).catch(function (error) { cleanupFailure = error; }),
        Promise.resolve(record.queue).catch(function (error) { cleanupFailure = error; })]);
    }));
    stoppedRecords.forEach(function (record) {
      if (record.failed && record.failed.message !== fragmentError &&
          record.failed.message !== "预加载媒体已变化，请刷新详情页后重试") cleanupFailure = record.failed;
      resetPending(record);
      record.seen = null;
    });
    if (captureOwnsCache && !completedSuccessfully && !captureSubmitted) {
      await Promise.all(stoppedRecords.filter(function (record) {
        return !!record.started && !!record.key;
      }).map(function (record) {
        return withTimeout(pageApi.capture.abort(record.key), 5000, "清理宿主缓存超时").catch(function (error) {
          cleanupFailure = new Error(error && error.message === "清理宿主缓存超时" ? "清理宿主缓存超时" : "清理宿主缓存失败");
        });
      }));
    }
    if (retryScheduled && activeOperation) {
      // Finish plugin-owned progress before the SDK seals the old page's lease.
      // A late report must not turn an accepted checkpoint into cancellation.
      await reportQueue.catch(function () { cancelRequested = true; });
    }
    if (retryScheduled) {
      if (cleanupFailure) operationFailure = cleanupFailure;
      else if (cancelRequested || activeOperation && activeOperation.signal.aborted) operationFailure = new Error("已取消");
      else if (runGeneration !== pageGeneration || currentVideoID() !== runVideoID || !captureTargetMatches()) operationFailure = new Error("页面已切换，已停止原视频抓取");
      else if (captureFinalizing || captureSubmitted) operationFailure = new Error("资源上报失败");
      else operationFailure = null;
      if (operationFailure) {
        retryScheduled = false;
        var failureMessage = operationFailure.message;
        updateStatus(failureMessage === "已取消" || failureMessage === "页面已切换，已停止原视频抓取" ? failureMessage : safeCaptureFailure(operationFailure));
      }
    }
    captureRunning = retryScheduled;
    if (!retryScheduled) cancelRequested = false;
    if (reportTimer) clearInterval(reportTimer);
    reportTimer = null;
    if (ui) {
      ui.button.textContent = retryScheduled ? "正在刷新…" : "抓取视频";
      if (completedSuccessfully) {
        // The page's capture work is done. Subsequent result submission and
        // download progress belong to the host, so leave these controls idle.
        ui.status.textContent = "自动加载完整音视频分片";
        ui.progress.style.width = "0%";
      }
    }
    if (!retryScheduled && video && original && runGeneration === pageGeneration && captureTargetMatches()) {
      try {
        video.muted = original.muted;
        video.playbackRate = original.rate;
        video.loop = original.loop;
        seek(video, original.time);
        if (original.paused) video.pause();
        else Promise.resolve(video.play()).catch(function () {});
      } catch (error) {}
    }
    captureRecords = null;
    captureReusesPreload = false;
    captureOwnsCache = false;
    captureSource = null;
    captureVideo = null;
    capturePage = null;
    captureSubmitted = false;
    captureFinalizing = false;
  }
  if (retryScheduled) {
    if (activeOperation) {
      if (typeof activeOperation.reload !== "function") {
        captureRunning = false;
        var unsupported = new Error("宿主不支持刷新续接，请更新软件后重试");
        updateStatus(safeCaptureFailure(unsupported));
        throw unsupported;
      }
      // SDK success throws its private reload sentinel. Do not catch it, return
      // an empty result, or fall back to a page-local capture on failure.
      await activeOperation.reload();
    } else if (scheduleAutomaticRetry(retryUsed)) {
      setTimeout(function () {
        if (!cancelRequested && runGeneration === pageGeneration && currentVideoID() === runVideoID) location.reload();
        else {
          try { sessionStorage.removeItem(retryStorageKey); } catch (error) {}
          captureRunning = false;
          updateStatus("页面已切换，已停止原视频抓取");
        }
      }, 150);
      return;
    } else {
      captureRunning = false;
      if (ui) ui.button.textContent = "抓取视频";
      updateStatus("无法安排刷新，请手动刷新页面后重试");
    }
  }
  if (activeOperation && operationFailure) throw operationFailure;
  return operationPayload;
}

function installButton() {
  if (!injectDownloadButton || ui || !document.documentElement) return;
  var root = document.createElement("div");
  root.setAttribute("data-res-downloader-youtube", "capture");
  root.style.position = "fixed";
  root.style.right = "18px";
  root.style.bottom = "18px";
  root.style.zIndex = "2147483647";
  root.style.width = "220px";
  root.style.padding = "12px";
  root.style.borderRadius = "10px";
  root.style.background = "rgba(20,20,20,.94)";
  root.style.color = "#fff";
  root.style.font = "13px/1.4 -apple-system,BlinkMacSystemFont,Segoe UI,sans-serif";
  root.style.boxShadow = "0 6px 24px rgba(0,0,0,.35)";
  var button = document.createElement("button");
  button.type = "button";
  button.textContent = captureRunning ? "取消抓取" : "抓取视频";
  button.style.width = "100%";
  button.style.padding = "9px 12px";
  button.style.border = "0";
  button.style.borderRadius = "7px";
  button.style.background = "#ff0033";
  button.style.color = "#fff";
  button.style.fontWeight = "600";
  button.style.cursor = "pointer";
  var status = document.createElement("div");
  status.textContent = captureRunning ? lastStatus.message : "自动加载完整音视频分片";
  status.style.marginTop = "8px";
  status.style.wordBreak = "break-word";
  var bar = document.createElement("div");
  bar.style.height = "3px";
  bar.style.marginTop = "8px";
  bar.style.overflow = "hidden";
  bar.style.borderRadius = "2px";
  bar.style.background = "rgba(255,255,255,.2)";
  var progress = document.createElement("div");
  progress.style.width = captureRunning ? lastStatus.progress + "%" : "0";
  progress.style.height = "100%";
  progress.style.background = "#ff0033";
  progress.style.transition = "width .2s ease";
  bar.appendChild(progress);
  root.appendChild(button);
  root.appendChild(status);
  root.appendChild(bar);
  document.documentElement.appendChild(root);
  ui = {root: root, button: button, status: status, progress: progress};
  button.addEventListener("click", function () { if (captureRunning || !operationStarting) void runCapture(); });
}

async function receiveOperation(context) {
  var videoID = context.input && context.input.videoId;
  if (typeof videoID !== "string" || !/^[A-Za-z0-9_-]{11}$/.test(videoID) || videoID !== currentVideoID() ||
      captureRunning || operationStarting || activeOperation || context.signal.aborted) {
    throw new Error("请打开对应视频并等待当前抓取结束");
  }
  operationStarting = true;
  activeOperation = context;
  var cancel = function () { cancelRequested = true; };
  context.signal.addEventListener("abort", cancel, {once: true});
  try {
    var data = await runCapture(videoID, context.reloadCount > 0);
    if (context.signal.aborted || !data) throw new Error("已取消");
    return {data: data, count: 1};
  } finally {
    context.signal.removeEventListener("abort", cancel);
    captureRunning = false;
    if (ui) ui.button.textContent = "抓取视频";
    activeOperation = null;
    operationStarting = false;
  }
}

function updateOperationState() {
  // Accept capture while metadata loads; waitForPlayer still validates the player,
  // associated tracks and DRM before capture touches playback or cached media.
  return pageApi.operations.setState({ready: !pageNavigating && !!currentPage(), login: "unknown", context: currentVideoID()});
}

function finishPageNavigation() {
  pageNavigating = false;
  schedulePlayerAnnouncement();
}

pageApi.operations.handle("capture-download", receiveOperation);
pageApi.operations.handle("current-content", async function (context) {
  if (context.signal.aborted) throw new Error("已取消");
  var player = playerAnnouncement();
  if (!player) throw new Error("播放器尚未准备完成");
  return {data: {id: player.videoId, pluginId: pageApi.pluginId, kind: "media.video", title: player.title,
    pageUrl: player.pageUrl, duration: player.lengthSeconds, capabilities: ["resolve"]}, count: 1};
});
void updateOperationState().catch(function () {});

async function initializeControls() {
  schedulePlayerAnnouncement();
  try {
    var settings = await withTimeout(pageApi.send({type: "page-ready"}), 10000, "读取插件设置超时");
    injectDownloadButton = !!(settings.ok && settings.data && settings.data.injectDownloadButton === true);
  } catch (error) { /* Fail closed: no page UI if settings cannot be read. */ }
  if (injectDownloadButton) installButton();
  void updateOperationState().catch(function () {});
  if (automaticRetryPending) {
    automaticRetryPending = false;
    if (captureRunning || operationStarting || pageApi.operations.hasPendingReload && pageApi.operations.hasPendingReload()) return;
    operationStarting = true;
    try { await runCapture(currentVideoID(), true); }
    finally { operationStarting = false; }
  }
}

document.addEventListener("yt-navigate-start", resetForPageNavigation, true);
document.addEventListener("yt-navigate-finish", finishPageNavigation, true);
document.addEventListener("yt-page-data-updated", schedulePlayerAnnouncement, true);
document.addEventListener("loadedmetadata", schedulePlayerAnnouncement, true);
document.addEventListener("durationchange", schedulePlayerAnnouncement, true);
window.addEventListener("pagehide", stopPlayerAnnouncement);
window.addEventListener("pageshow", function (event) {
  if (event.persisted) {
    resetForPageNavigation();
    finishPageNavigation();
  }
});

automaticRetryPending = consumeAutomaticRetry();
if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", initializeControls, {once: true});
else void initializeControls();
