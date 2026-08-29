var NativeMediaSource = window.MediaSource;
var NativeSourceBuffer = window.SourceBuffer;

if (!NativeMediaSource || !NativeSourceBuffer) return;

var records = [];
var recordsByBuffer = new WeakMap();
var pageGeneration = 0;
var captureActive = false;
var captureRunning = false;
var cancelRequested = false;
var captureVideoID = "";
var ui = null;
var maxBuffers = 4;
var uploadSliceSize = 16 * 1024 * 1024;
var retryStorageKey = "__resDownloaderYoutubeCaptureRetry";
var automaticRetry = false;

function bytesFrom(value) {
  if (value instanceof ArrayBuffer) return new Uint8Array(value).slice();
  if (ArrayBuffer.isView(value)) return new Uint8Array(value.buffer, value.byteOffset, value.byteLength).slice();
  return null;
}

function readUint32(bytes, offset) {
  return ((bytes[offset] * 0x1000000) + (bytes[offset + 1] << 16) + (bytes[offset + 2] << 8) + bytes[offset + 3]) >>> 0;
}

function looksLikeInitialization(bytes) {
  if (!bytes || bytes.length < 4) return false;
  if (bytes[0] === 0x1a && bytes[1] === 0x45 && bytes[2] === 0xdf && bytes[3] === 0xa3) return true;
  var cursor = 0;
  var sawFtyp = false;
  var sawMoov = false;
  while (cursor + 8 <= bytes.length) {
    var size = readUint32(bytes, cursor);
    var type = String.fromCharCode(bytes[cursor + 4], bytes[cursor + 5], bytes[cursor + 6], bytes[cursor + 7]);
    if (type === "ftyp") sawFtyp = true;
    if (type === "moov") sawMoov = true;
    if (sawFtyp && sawMoov) return true;
    if (size < 8 || cursor + size > bytes.length) break;
    cursor += size;
  }
  return false;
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

function registerBuffer(buffer, mime) {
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
    generation: pageGeneration,
    index: records.length,
    mime: String(mime || (current && current.mime) || ""),
    role: roleFromMime(mime || (current && current.mime)),
    init: null,
    key: "",
    started: null,
    queue: Promise.resolve(),
    seen: new Set(),
    pending: [],
    pendingBytes: 0,
    bytes: 0,
    mediaSegments: 0,
    initializations: 0,
    failed: null
  };
  records.push(record);
  recordsByBuffer.set(buffer, record);
  if (captureActive && record.index < maxBuffers) prepareRecord(record);
  return record;
}

function patchMediaSourceConstructor(Constructor) {
  if (!Constructor || !Constructor.prototype || typeof Constructor.prototype.addSourceBuffer !== "function") return;
  var nativeAddSourceBuffer = Constructor.prototype.addSourceBuffer;
  if (nativeAddSourceBuffer.__resDownloaderCaptureHook) return;
  function addSourceBuffer(type) {
    var buffer = nativeAddSourceBuffer.call(this, type);
    registerBuffer(buffer, type);
    return buffer;
  }
  addSourceBuffer.__resDownloaderCaptureHook = true;
  Constructor.prototype.addSourceBuffer = addSourceBuffer;
}

patchMediaSourceConstructor(NativeMediaSource);
if (window.ManagedMediaSource && window.ManagedMediaSource !== NativeMediaSource) patchMediaSourceConstructor(window.ManagedMediaSource);

var nativeAppendBuffer = NativeSourceBuffer.prototype.appendBuffer;
NativeSourceBuffer.prototype.appendBuffer = function (value) {
  var bytes = bytesFrom(value);
  var record = registerBuffer(this, "");
  var initialization = bytes && looksLikeInitialization(bytes);
  if (initialization) record.init = bytes;
  if (bytes && captureActive && record.index < maxBuffers) queueSegment(record, bytes, initialization);
  return nativeAppendBuffer.call(this, value);
};

if (typeof NativeSourceBuffer.prototype.changeType === "function") {
  var nativeChangeType = NativeSourceBuffer.prototype.changeType;
  NativeSourceBuffer.prototype.changeType = function (type) {
    registerBuffer(this, type);
    return nativeChangeType.call(this, type);
  };
}

async function digest(bytes) {
  if (window.crypto && window.crypto.subtle) {
    var value = await window.crypto.subtle.digest("SHA-256", bytes);
    return Array.from(new Uint8Array(value)).map(function (item) { return item.toString(16).padStart(2, "0"); }).join("");
  }
  var hash = 2166136261;
  for (var index = 0; index < bytes.length; index += Math.max(1, Math.floor(bytes.length / 4096))) {
    hash ^= bytes[index];
    hash = Math.imul(hash, 16777619);
  }
  return bytes.length + ":" + (hash >>> 0).toString(16);
}

function captureKey(record) {
  return "youtube:" + captureVideoID + ":mse:" + record.index;
}

function resetPending(record) {
  record.pending = [];
  record.pendingBytes = 0;
}

function appendPending(record, bytes) {
  record.pending.push(bytes);
  record.pendingBytes += bytes.length;
}

async function flushRecord(record) {
  if (!record.pendingBytes) return;
  var combined = new Uint8Array(record.pendingBytes);
  var cursor = 0;
  record.pending.forEach(function (bytes) {
    combined.set(bytes, cursor);
    cursor += bytes.length;
  });
  resetPending(record);
  for (var offset = 0; offset < combined.length; offset += uploadSliceSize) {
    await withTimeout(
      pageApi.capture.write(record.key, combined.subarray(offset, Math.min(combined.length, offset + uploadSliceSize))),
      60000,
      "写入宿主缓存超时"
    );
  }
}

function prepareRecord(record) {
  if (record.started) return record.started;
  record.key = captureKey(record);
  record.seen = new Set();
  resetPending(record);
  record.bytes = 0;
  record.mediaSegments = 0;
  record.initializations = 0;
  record.failed = null;
  record.queue = Promise.resolve();
  var initial = record.init;
  record.started = withTimeout(pageApi.capture.start(record.key), 10000, "连接宿主缓存超时").then(async function () {
    if (!initial) return;
    var key = await digest(initial);
    record.seen.add(key);
    appendPending(record, initial);
    record.bytes += initial.length;
    record.initializations = 1;
  }).catch(function (error) {
    record.failed = error;
    throw error;
  });
  return record.started;
}

function queueSegment(record, bytes, initialization) {
  if (!record || !bytes || !bytes.length || record.index >= maxBuffers || record.failed) return;
  prepareRecord(record);
  record.queue = record.queue.then(async function () {
    if (record.failed || record.generation !== pageGeneration) return;
    await record.started;
    if (initialization) {
      await withTimeout(pageApi.capture.start(record.key), 10000, "重置宿主缓存超时");
      record.seen = new Set();
      resetPending(record);
      record.bytes = 0;
      record.mediaSegments = 0;
      record.initializations++;
    }
    var key = await digest(bytes);
    if (record.seen.has(key)) return;
    record.seen.add(key);
    appendPending(record, bytes);
    record.bytes += bytes.length;
    if (!initialization) record.mediaSegments++;
    if (record.pendingBytes >= uploadSliceSize) await flushRecord(record);
  }).catch(function (error) {
    record.failed = error;
  });
}

function currentVideoID() {
  try {
    var direct = new URL(location.href).searchParams.get("v") || "";
    if (/^[A-Za-z0-9_-]{11}$/.test(direct)) return direct;
  } catch (error) {}
  var player = document.getElementById("movie_player");
  try {
    var data = player && typeof player.getVideoData === "function" ? player.getVideoData() : null;
    return data && /^[A-Za-z0-9_-]{11}$/.test(data.video_id) ? data.video_id : "";
  } catch (error) {
    return "";
  }
}

function currentTitle() {
  var value = String(document.title || "").replace(/\s*-\s*YouTube\s*$/i, "").trim();
  return value || "YouTube 视频";
}

function consumeAutomaticRetry() {
  try {
    var raw = sessionStorage.getItem(retryStorageKey);
    sessionStorage.removeItem(retryStorageKey);
    if (!raw) return false;
    var value = JSON.parse(raw);
    return value && value.videoId === currentVideoID() && Number(value.expiresAt) > Date.now();
  } catch (error) {
    return false;
  }
}

function scheduleAutomaticRetry() {
  if (automaticRetry) return false;
  var videoID = currentVideoID();
  if (!videoID) return false;
  try {
    sessionStorage.setItem(retryStorageKey, JSON.stringify({videoId: videoID, expiresAt: Date.now() + 60000}));
    return true;
  } catch (error) {
    return false;
  }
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
  var staleRecords = records.slice();
  captureActive = false;
  if (captureRunning) cancelRequested = true;
  pageGeneration++;
  records = [];
  captureVideoID = "";
  staleRecords.filter(function (record) {
    return !!record.started && !!record.key;
  }).forEach(function (record) {
    withTimeout(pageApi.capture.abort(record.key), 2000, "清理旧页面缓存超时").catch(function () {});
  });
  if (ui) {
    ui.progress.style.width = "0";
    updateStatus(captureRunning ? "页面已切换，正在停止旧抓取…" : "已切换视频，可以开始抓取", 0);
  }
}

async function playBriefly(video, milliseconds) {
  try {
    await Promise.race([
      Promise.resolve(video.play()).catch(function () {}),
      wait(1500)
    ]);
    await wait(milliseconds);
  } catch (error) {}
  try { video.pause(); } catch (error) {}
}

function waitForEvent(target, name, timeout) {
  return new Promise(function (resolve) {
    var settled = false;
    function finish() {
      if (settled) return;
      settled = true;
      target.removeEventListener(name, finish);
      resolve();
    }
    target.addEventListener(name, finish, {once: true});
    setTimeout(finish, timeout);
  });
}

async function waitForPlayer() {
  for (var attempt = 0; attempt < 100; attempt++) {
    var video = document.querySelector("video.html5-main-video") || document.querySelector("video");
    if (video && isFinite(video.duration) && video.duration > 0 && records.length) return video;
    await wait(100);
  }
  throw new Error("播放器尚未准备完成");
}

async function clearBufferedMedia(duration) {
  var tasks = records.slice(0, maxBuffers).map(async function (record) {
    var buffer = record.buffer;
    try {
      if (buffer.updating) await waitForEvent(buffer, "updateend", 5000);
      buffer.remove(0, duration + 1);
      if (buffer.updating) await waitForEvent(buffer, "updateend", 5000);
    } catch (error) {}
  });
  await Promise.all(tasks);
}

function seek(video, seconds) {
  var target = Math.max(0, Math.min(seconds, Math.max(0, video.duration - 0.1)));
  var player = document.getElementById("movie_player");
  try {
    if (player && typeof player.seekTo === "function") {
      player.seekTo(target, true);
      return;
    }
  } catch (error) {}
  video.currentTime = target;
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

function updateStatus(text, progress) {
  if (!ui) return;
  ui.status.textContent = text;
  if (typeof progress === "number") ui.progress.style.width = Math.max(0, Math.min(100, progress)) + "%";
}

function capturedMediaSegments() {
  return records.slice(0, maxBuffers).reduce(function (total, record) {
    return total + record.mediaSegments;
  }, 0);
}

async function loadAround(video, target, coverage) {
  var startingSegments = capturedMediaSegments();
  seek(video, target);
  await waitForEvent(video, "seeked", 4000);
  await playBriefly(video, 500);
  var previousEnd = -1;
  var stalled = 0;
  for (var attempt = 0; attempt < 60; attempt++) {
    if (cancelRequested) throw new Error("已取消");
    coverage = rememberBuffered(video, coverage);
    var containing = null;
    for (var index = 0; index < coverage.length; index++) {
      if (coverage[index][0] <= target + 0.75 && coverage[index][1] >= target) containing = coverage[index];
    }
    if (containing && (containing[1] >= target + 2 || containing[1] >= video.duration - 0.5)) return coverage;
    var end = containing ? containing[1] : -1;
    stalled = end === previousEnd ? stalled + 1 : 0;
    previousEnd = end;
    if (attempt === 10 && capturedMediaSegments() === startingSegments) {
      throw new Error("捕获轨道尚未连接");
    }
    if (stalled === 12) {
      await playBriefly(video, 750);
    }
    await wait(500);
  }
  throw new Error("目标区间加载超时");
}

async function completeCapture(videoID, title) {
  captureActive = false;
  var activeRecords = records.slice(0, maxBuffers).filter(function (record) { return !!record.started; });
  await Promise.all(activeRecords.map(function (record) { return record.queue; }));
  activeRecords.forEach(function (record) {
    if (record.failed) throw record.failed;
  });
  activeRecords = activeRecords.filter(function (record) { return record.bytes > 0 && record.mediaSegments > 0 && record.role; });

  var largestByRole = {};
  activeRecords.forEach(function (record) {
    if (!largestByRole[record.role] || record.bytes > largestByRole[record.role].bytes) largestByRole[record.role] = record;
  });
  var selectedRecords = Object.keys(largestByRole).map(function (role) { return largestByRole[role]; });
  var discardedRecords = records.slice(0, maxBuffers).filter(function (record) {
    return !!record.started && selectedRecords.indexOf(record) < 0;
  });
  activeRecords = selectedRecords;
  if (!activeRecords.some(function (record) { return record.role === "video"; })) throw new Error("没有捕获到视频轨道");
  await Promise.all(activeRecords.map(flushRecord));
  await Promise.all(discardedRecords.map(function (record) {
    resetPending(record);
    return withTimeout(pageApi.capture.abort(record.key), 5000, "清理宿主缓存超时").catch(function () {});
  }));
  await Promise.all(activeRecords.map(function (record) {
    return withTimeout(pageApi.capture.complete(record.key), 10000, "完成宿主缓存超时");
  }));
  var result = await withTimeout(pageApi.send({
    type: "capture-complete",
    videoId: videoID,
    title: title,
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
  }), 10000, "创建下载任务超时");
  if (!result || !result.ok) throw new Error(result && result.error || "资源上报失败");
}

async function runCapture() {
  if (captureRunning) {
    cancelRequested = true;
    updateStatus("正在取消…");
    return;
  }
  captureRunning = true;
  cancelRequested = false;
  ui.button.textContent = "取消抓取";
  var video = null;
  var original = null;
  var completedSuccessfully = false;
  var furthestProgress = 0;
  var runGeneration = pageGeneration;
  try {
    video = await waitForPlayer();
    captureVideoID = currentVideoID();
    if (!captureVideoID) throw new Error("无法识别视频 ID");
    original = {time: video.currentTime, paused: video.paused, muted: video.muted, rate: video.playbackRate};
    video.muted = true;
    captureActive = true;
    records.slice(0, maxBuffers).forEach(function (record) {
      record.started = null;
      prepareRecord(record);
    });
    updateStatus("正在清理播放器缓冲…", 0);
    await clearBufferedMedia(video.duration);
    if (cancelRequested || runGeneration !== pageGeneration) throw new Error("已取消");
    var coverage = [];
    var loops = 0;
    while (loops++ < 2000) {
      var target = firstGap(coverage, video.duration);
      if (target === null) break;
      var progress = video.duration ? coveredSeconds(coverage, video.duration) / video.duration * 100 : 0;
      furthestProgress = Math.max(furthestProgress, progress);
      updateStatus("正在抓取 " + Math.floor(progress) + "%", progress);
      coverage = await loadAround(video, target, coverage);
    }
    if (firstGap(coverage, video.duration) !== null) throw new Error("视频区间没有完整覆盖");
    if (cancelRequested || runGeneration !== pageGeneration) throw new Error("已取消");
    updateStatus("正在写入缓存…", 100);
    await completeCapture(captureVideoID, currentTitle());
    completedSuccessfully = true;
    updateStatus("抓取完成，已加入下载任务", 100);
  } catch (error) {
    captureActive = false;
    var message = error && error.message || "未知错误";
    if ((message === "播放器尚未准备完成" || message === "捕获轨道尚未连接" ||
        (message === "目标区间加载超时" && furthestProgress < 1)) && scheduleAutomaticRetry()) {
      updateStatus("正在重新连接播放器…", 0);
      setTimeout(function () { location.reload(); }, 150);
    } else {
      updateStatus(message === "已取消" ? "已取消" : "抓取失败：" + message);
    }
  } finally {
    captureActive = false;
    await Promise.all(records.slice(0, maxBuffers).map(function (record) {
      return Promise.resolve(record.queue).catch(function () {});
    }));
    if (!completedSuccessfully) {
      await Promise.all(records.slice(0, maxBuffers).filter(function (record) {
        return !!record.started && !!record.key;
      }).map(function (record) {
        return withTimeout(pageApi.capture.abort(record.key), 5000, "清理宿主缓存超时").catch(function () {});
      }));
    }
    captureRunning = false;
    cancelRequested = false;
    ui.button.textContent = "抓取视频";
    if (video && original && runGeneration === pageGeneration) {
      try {
        video.muted = original.muted;
        video.playbackRate = original.rate;
        seek(video, original.time);
        if (!original.paused) Promise.resolve(video.play()).catch(function () {});
      } catch (error) {}
    }
  }
}

function installButton() {
  if (ui || !document.documentElement) return;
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
  button.textContent = "抓取视频";
  button.style.width = "100%";
  button.style.padding = "9px 12px";
  button.style.border = "0";
  button.style.borderRadius = "7px";
  button.style.background = "#ff0033";
  button.style.color = "#fff";
  button.style.fontWeight = "600";
  button.style.cursor = "pointer";
  var status = document.createElement("div");
  status.textContent = "自动加载完整音视频分片";
  status.style.marginTop = "8px";
  status.style.wordBreak = "break-word";
  var bar = document.createElement("div");
  bar.style.height = "3px";
  bar.style.marginTop = "8px";
  bar.style.overflow = "hidden";
  bar.style.borderRadius = "2px";
  bar.style.background = "rgba(255,255,255,.2)";
  var progress = document.createElement("div");
  progress.style.width = "0";
  progress.style.height = "100%";
  progress.style.background = "#ff0033";
  progress.style.transition = "width .2s ease";
  bar.appendChild(progress);
  root.appendChild(button);
  root.appendChild(status);
  root.appendChild(bar);
  document.documentElement.appendChild(root);
  ui = {root: root, button: button, status: status, progress: progress};
  button.addEventListener("click", runCapture);
  if (automaticRetry) {
    updateStatus("正在自动重试抓取…", 0);
    setTimeout(runCapture, 0);
  }
}

document.addEventListener("yt-navigate-start", resetForPageNavigation, true);
window.addEventListener("pageshow", function (event) {
  if (event.persisted) resetForPageNavigation();
});

automaticRetry = consumeAutomaticRetry();
if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", installButton, {once: true});
else installButton();
