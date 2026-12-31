function stringValue(value) {
  return typeof value === "string" ? value : "";
}

function numberValue(value) {
  var parsed = Number(value);
  return isFinite(parsed) && parsed > 0 ? parsed : 0;
}

function firstHeader(headers, name) {
  if (!headers || typeof headers !== "object") return "";
  var wanted = String(name || "").toLowerCase();
  var keys = Object.keys(headers);
  for (var index = 0; index < keys.length; index++) {
    if (keys[index].toLowerCase() !== wanted) continue;
    var value = headers[keys[index]];
    return Array.isArray(value) ? stringValue(value[0]) : stringValue(value);
  }
  return "";
}

function hostname(value) {
  return String(value || "").split(":")[0].toLowerCase();
}

function decodePart(value) {
  try {
    return decodeURIComponent(String(value || "").replace(/\+/g, " "));
  } catch (error) {
    return String(value || "");
  }
}

function queryValue(rawValue, name) {
  var source = String(rawValue || "");
  var question = source.indexOf("?");
  var query = question >= 0 ? source.slice(question + 1) : source;
  var hash = query.indexOf("#");
  if (hash >= 0) query = query.slice(0, hash);
  var parts = query.split("&");
  var wanted = String(name || "").toLowerCase();
  for (var index = 0; index < parts.length; index++) {
    var separator = parts[index].indexOf("=");
    var rawName = separator >= 0 ? parts[index].slice(0, separator) : parts[index];
    if (decodePart(rawName).toLowerCase() !== wanted) continue;
    return decodePart(separator >= 0 ? parts[index].slice(separator + 1) : "");
  }
  return "";
}

function parsePayload(body) {
  var source = String(body || "").trim();
  if (!source) return null;
  if (source.indexOf("for (;;);") === 0) source = source.slice(9).trim();
  if (source.indexOf(")]}'") === 0) {
    var newline = source.indexOf("\n");
    source = newline >= 0 ? source.slice(newline + 1) : source.slice(4);
  }
  try {
    return JSON.parse(source);
  } catch (error) {
    return null;
  }
}

var DIAGNOSTIC_KEYS = {};
var DIAGNOSTIC_COUNT = 0;

function logOnce(api, key, message) {
  var safeKey = String(key || "");
  if (!api || typeof api.log !== "function" || DIAGNOSTIC_KEYS[safeKey]) return;
  if (DIAGNOSTIC_COUNT >= 200) {
    DIAGNOSTIC_KEYS = {};
    DIAGNOSTIC_COUNT = 0;
  }
  DIAGNOSTIC_KEYS[safeKey] = true;
  DIAGNOSTIC_COUNT++;
  api.log("[youtube] " + String(message || ""));
}

function extractAssignedJSON(html, marker) {
  var source = String(html || "");
  var searchFrom = 0;
  while (searchFrom < source.length) {
    var markerIndex = source.indexOf(marker, searchFrom);
    if (markerIndex < 0) return null;
    var cursor = markerIndex + marker.length;
    while (/\s/.test(source.charAt(cursor))) cursor++;
    if (source.charAt(cursor) !== "=") {
      searchFrom = cursor;
      continue;
    }
    cursor++;
    while (/\s/.test(source.charAt(cursor))) cursor++;
    if (source.charAt(cursor) !== "{" && source.charAt(cursor) !== "[") {
      searchFrom = cursor;
      continue;
    }

    var start = cursor;
    var depth = 0;
    var quoted = false;
    var escaped = false;
    for (; cursor < source.length; cursor++) {
      var character = source.charAt(cursor);
      if (quoted) {
        if (escaped) escaped = false;
        else if (character === "\\") escaped = true;
        else if (character === "\"") quoted = false;
        continue;
      }
      if (character === "\"") quoted = true;
      else if (character === "{" || character === "[") depth++;
      else if (character === "}" || character === "]") {
        depth--;
        if (depth === 0) {
          try {
            return JSON.parse(source.slice(start, cursor + 1));
          } catch (error) {
            return null;
          }
        }
      }
    }
    return null;
  }
  return null;
}

function extractPlayerResponse(html) {
  var markers = [
    "ytInitialPlayerResponse",
    "window.ytInitialPlayerResponse",
    "window['ytInitialPlayerResponse']",
    'window["ytInitialPlayerResponse"]'
  ];
  for (var index = 0; index < markers.length; index++) {
    var payload = extractAssignedJSON(html, markers[index]);
    if (payload) return payload;
  }
  return null;
}

function youtubeOrigin(value) {
  // Match browser origin serialization, without treating different subdomains or
  // non-default ports as the same origin. Goja does not provide the browser URL API.
  var source = stringValue(value);
  if (/[\u0000-\u0020\u007f]/.test(source)) return "";
  var match = /^https:\/\/((?:www\.|m\.)?youtube\.com)(?::443)?$/i.exec(source);
  return match ? "https://" + match[1].toLowerCase() : "";
}

function youtubePage(value) {
  var source = stringValue(value);
  if (/[\u0000-\u0020\u007f]/.test(source)) return null;
  var authority = /^([^/]+:\/\/[^/?#]+)([/?#].*)?$/.exec(source);
  var origin = authority && youtubeOrigin(authority[1]);
  if (!origin) return null;
  // Only the authority is case-insensitive. Paths and video IDs remain exact.
  var match = /^(\/watch|\/shorts\/([A-Za-z0-9_-]{11})\/?)(?:\?[^#]*)?(?:#.*)?$/.exec(authority[2] || "");
  if (!match) return null;
  var videoID = match[2] || queryValue(source, "v");
  return /^[A-Za-z0-9_-]{11}$/.test(videoID) ? {origin: origin, videoId: videoID, shorts: !!match[2]} : null;
}

function youtubeVideoID(value) {
  var page = youtubePage(value);
  if (page) return page.videoId;
  var shortMatch = /^https:\/\/youtu\.be\/([A-Za-z0-9_-]{11})(?:[/?#]|$)/i.exec(String(value || ""));
  return shortMatch ? shortMatch[1] : "";
}

function canonicalPageURL(videoID, pageURL) {
  var page = youtubePage(pageURL);
  if (page && page.shorts && page.videoId === videoID) return page.origin + "/shorts/" + videoID;
  return "https://www.youtube.com/watch?v=" + videoID;
}

function groupKey(videoID) {
  return "youtube:" + videoID;
}

function videoIDFromGroupKey(value) {
  var match = /^youtube:([A-Za-z0-9_-]{11})$/.exec(String(value || ""));
  return match ? match[1] : "";
}

function safeGooglevideoURL(value) {
  var url = stringValue(value);
  if (!/^https:\/\//i.test(url) || url.length > 32768) return "";
  var match = /^https:\/\/([^/:?#]+)(?::[0-9]+)?(?:[/?#]|$)/i.exec(url);
  if (!match) return "";
  var host = match[1].toLowerCase();
  return host === "googlevideo.com" || host.slice(-16) === ".googlevideo.com" ? url : "";
}

function safeYouTubeManifestURL(value) {
  var url = stringValue(value);
  if (!/^https:\/\//i.test(url) || url.length > 32768) return "";
  var match = /^https:\/\/([^/:?#]+)(?::[0-9]+)?(?:[/?#]|$)/i.exec(url);
  if (!match) return "";
  var host = match[1].toLowerCase();
  if (host === "youtube.com" || host.slice(-12) === ".youtube.com") return url;
  if (host === "googlevideo.com" || host.slice(-16) === ".googlevideo.com") return url;
  return "";
}

function formatURL(format) {
  if (!format || typeof format !== "object") return "";
  var direct = safeGooglevideoURL(stringValue(format.url));
  if (direct) return direct;
  var cipher = stringValue(format.signatureCipher || format.cipher);
  return safeGooglevideoURL(queryValue(cipher, "url"));
}

function formatIdentity(value) {
  var url = safeGooglevideoURL(value);
  if (!url) return "";
  var id = queryValue(url, "id");
  var itag = queryValue(url, "itag");
  if (!/^[A-Za-z0-9_-]{1,256}$/.test(id) || !/^[0-9]{1,6}$/.test(itag)) return "";
  return "youtube-format:" + id + ":" + itag;
}

function stripTransientMediaParameters(value) {
  var source = safeGooglevideoURL(value);
  if (!source) return "";
  var hashIndex = source.indexOf("#");
  if (hashIndex >= 0) source = source.slice(0, hashIndex);
  var question = source.indexOf("?");
  if (question < 0) return source;
  var base = source.slice(0, question);
  var parts = source.slice(question + 1).split("&");
  var transient = {
    range: true,
    rn: true,
    rbuf: true,
    alr: true,
    ump: true,
    srfvp: true
  };
  var kept = [];
  for (var index = 0; index < parts.length; index++) {
    if (!parts[index]) continue;
    var separator = parts[index].indexOf("=");
    var rawName = separator >= 0 ? parts[index].slice(0, separator) : parts[index];
    if (!transient[decodePart(rawName).toLowerCase()]) kept.push(parts[index]);
  }
  return kept.length ? base + "?" + kept.join("&") : base;
}

function mimeOnly(value) {
  return String(value || "").split(";")[0].trim().toLowerCase();
}

function codecsFromMime(value) {
  var match = /codecs\s*=\s*"([^"]+)"/i.exec(String(value || ""));
  return match ? match[1] : "";
}

function formatKind(format) {
  var mime = mimeOnly(format && format.mimeType);
  if (mime.indexOf("audio/") === 0) return "audio";
  if (mime.indexOf("video/") === 0) return format && format.audioQuality ? "muxed" : "video";
  return "";
}

function roleFromMediaURL(url, fallback) {
  if (fallback === "video" || fallback === "audio") return fallback;
  var mime = mimeOnly(queryValue(url, "mime"));
  if (mime.indexOf("video/") === 0) return "video";
  if (mime.indexOf("audio/") === 0) return "audio";
  var itag = Number(queryValue(url, "itag"));
  return AUDIO_ITAGS[itag] ? "audio" : (VIDEO_ITAGS[itag] ? "video" : "");
}

var VIDEO_ITAGS = {
  160: [256, 144, "144p"], 133: [426, 240, "240p"], 134: [640, 360, "360p"],
  135: [854, 480, "480p"], 136: [1280, 720, "720p"], 137: [1920, 1080, "1080p"],
  138: [3840, 2160, "2160p"], 242: [426, 240, "240p"], 243: [640, 360, "360p"],
  244: [854, 480, "480p"], 247: [1280, 720, "720p"], 248: [1920, 1080, "1080p"],
  271: [2560, 1440, "1440p"], 272: [3840, 2160, "2160p"], 278: [256, 144, "144p"],
  298: [1280, 720, "720p60"], 299: [1920, 1080, "1080p60"], 302: [1280, 720, "720p60"],
  303: [1920, 1080, "1080p60"], 308: [2560, 1440, "1440p60"], 313: [3840, 2160, "2160p"],
  315: [3840, 2160, "2160p60"], 330: [256, 144, "144p60 HDR"], 331: [426, 240, "240p60 HDR"],
  332: [640, 360, "360p60 HDR"], 333: [854, 480, "480p60 HDR"], 334: [1280, 720, "720p60 HDR"],
  335: [1920, 1080, "1080p60 HDR"], 336: [2560, 1440, "1440p60 HDR"], 337: [3840, 2160, "2160p60 HDR"],
  394: [256, 144, "144p"], 395: [426, 240, "240p"], 396: [640, 360, "360p"],
  397: [854, 480, "480p"], 398: [1280, 720, "720p"], 399: [1920, 1080, "1080p"],
  400: [2560, 1440, "1440p"], 401: [3840, 2160, "2160p"], 402: [7680, 4320, "4320p"]
};

var AUDIO_ITAGS = {
  139: 48000, 140: 128000, 141: 256000, 249: 50000, 250: 70000, 251: 160000,
  256: 192000, 258: 384000, 325: 256000, 328: 384000
};

function itagDetails(itag, role) {
  var numeric = Number(itag);
  if (role === "video" && VIDEO_ITAGS[numeric]) {
    return {
      width: VIDEO_ITAGS[numeric][0],
      height: VIDEO_ITAGS[numeric][1],
      quality: VIDEO_ITAGS[numeric][2],
      bitrate: 0
    };
  }
  if (role === "audio" && AUDIO_ITAGS[numeric]) {
    return {width: 0, height: 0, quality: Math.round(AUDIO_ITAGS[numeric] / 1000) + "K", bitrate: AUDIO_ITAGS[numeric]};
  }
  return {width: 0, height: 0, quality: itag ? "itag " + itag : "", bitrate: 0};
}

function extensionFor(mime, role) {
  var clean = mimeOnly(mime);
  if (clean.indexOf("webm") >= 0) return ".webm";
  if (role === "audio" && clean.indexOf("mp4") >= 0) return ".m4a";
  if (role === "video" && clean.indexOf("mp4") >= 0) return ".mp4";
  return role === "audio" ? ".m4a" : ".mp4";
}

function mediaHeaders(request, videoID) {
  var headers = {
    Referer: videoID ? canonicalPageURL(videoID) : "https://www.youtube.com/",
    Origin: "https://www.youtube.com"
  };
  var userAgent = firstHeader((request || {}).headers, "User-Agent");
  if (userAgent && userAgent.length <= 4096 && !/[\r\n]/.test(userAgent)) headers["User-Agent"] = userAgent;
  return headers;
}

function expiryMillis(url) {
  var seconds = numberValue(queryValue(url, "expire"));
  return seconds ? Math.floor(seconds * 1000) : 0;
}

function thumbnailURL(playerResponse) {
  var details = playerResponse && playerResponse.videoDetails || {};
  var microformat = playerResponse && playerResponse.microformat && playerResponse.microformat.playerMicroformatRenderer || {};
  var sources = [
    details.thumbnail && details.thumbnail.thumbnails,
    microformat.thumbnail && microformat.thumbnail.thumbnails
  ];
  var best = null;
  for (var sourceIndex = 0; sourceIndex < sources.length; sourceIndex++) {
    var thumbnails = sources[sourceIndex];
    if (!Array.isArray(thumbnails)) continue;
    for (var index = 0; index < thumbnails.length; index++) {
      var item = thumbnails[index] || {};
      var url = stringValue(item.url);
      if (!/^https:\/\/[^\s]+$/i.test(url)) continue;
      if (!best || numberValue(item.width) * numberValue(item.height) > numberValue(best.width) * numberValue(best.height)) best = item;
    }
  }
  return best ? stringValue(best.url) : "";
}

function textValue(value) {
  if (typeof value === "string") return value;
  if (!value || typeof value !== "object") return "";
  if (typeof value.simpleText === "string") return value.simpleText;
  if (!Array.isArray(value.runs)) return "";
  var result = "";
  for (var index = 0; index < value.runs.length; index++) result += stringValue((value.runs[index] || {}).text);
  return result;
}

function trackFromFormat(format, role, url, request, videoID) {
  var itag = String(format && format.itag || queryValue(url, "itag"));
  var rawMime = stringValue(format && format.mimeType) || queryValue(url, "mime");
  var mime = mimeOnly(rawMime);
  var details = itagDetails(itag, role);
  var width = numberValue(format && format.width) || details.width;
  var height = numberValue(format && format.height) || details.height;
  var bitrate = numberValue(format && format.bitrate) || details.bitrate;
  var size = numberValue(format && format.contentLength) || numberValue(queryValue(url, "clen"));
  var duration = numberValue(queryValue(url, "dur"));
  if (!bitrate && size && duration) bitrate = Math.round(size * 8 / duration);
  return {
    id: role + "-" + itag,
    role: role,
    executor: "http-file",
    url: stripTransientMediaParameters(url),
    mime: mime,
    extension: extensionFor(mime, role),
    size: size,
    quality: stringValue(format && (format.qualityLabel || format.audioQuality)) || details.quality,
    width: width,
    height: height,
    bitrate: bitrate,
    codecs: codecsFromMime(rawMime),
    headers: mediaHeaders(request, videoID)
  };
}

function hlsTrack(url, request, videoID) {
  return {
    id: "hls",
    role: "video",
    executor: "hls",
    url: url,
    mime: "application/vnd.apple.mpegurl",
    extension: ".ts",
    quality: "HLS",
    headers: mediaHeaders(request, videoID)
  };
}

function directURLIsReady(url) {
  return !!safeGooglevideoURL(url) && !queryValue(url, "n") && queryValue(url, "sabr") !== "1";
}

function captureActions(videoID) {
  return /^[A-Za-z0-9_-]{11}$/.test(videoID) ? [{id: "capture-download", data: {videoId: videoID}}] : [];
}

function playerResource(playerResponse, request, api, settings) {
  if (!playerResponse || typeof playerResponse !== "object") return null;
  var playability = playerResponse.playabilityStatus || {};
  if (playability.status && playability.status !== "OK") return null;
  var details = playerResponse.videoDetails || {};
  var microformat = playerResponse.microformat && playerResponse.microformat.playerMicroformatRenderer || {};
  var videoID = stringValue(details.videoId) || youtubeVideoID(request && request.url);
  if (!/^[A-Za-z0-9_-]{11}$/.test(videoID)) return null;

  var streaming = playerResponse.streamingData || {};
  var adaptive = Array.isArray(streaming.adaptiveFormats) ? streaming.adaptiveFormats : [];
  var progressive = Array.isArray(streaming.formats) ? streaming.formats : [];
  var formats = adaptive.concat(progressive);
  var hlsURL = safeYouTubeManifestURL(streaming.hlsManifestUrl);
  var hasSABR = !!safeGooglevideoURL(streaming.serverAbrStreamingUrl);
  var tracks = [];
  var registered = 0;
  var hasVideo = false;
  var hasAudio = false;
  for (var index = 0; index < formats.length; index++) {
    var format = formats[index] || {};
    var kind = formatKind(format);
    var role = kind === "muxed" ? "video" : kind;
    var url = formatURL(format);
    var identity = formatIdentity(url);
    var itag = String(format.itag || queryValue(url, "itag"));
    if (!kind || !url || !identity || !/^[0-9]{1,6}$/.test(itag)) continue;
    var trackID = kind + "-" + itag;
    api.correlate.register({
      groupKey: groupKey(videoID),
      trackId: trackID,
      role: role,
      aliases: [identity]
    });
    registered++;
    if (kind === "video") hasVideo = true;
    else if (kind === "audio") hasAudio = true;
    if (stringValue(format.url) && directURLIsReady(url)) {
      var track = trackFromFormat(format, role, url, request, videoID);
      track.id = trackID;
      tracks.push(track);
    }
  }

  if (hlsURL) tracks.push(hlsTrack(hlsURL, request, videoID));

  logOnce(api, "player:" + videoID,
    "player response: adaptive=" + adaptive.length +
    ", progressive=" + progressive.length +
    ", registered=" + registered +
    ", direct=" + tracks.length +
    ", hls=" + (hlsURL ? "yes" : "no") +
    ", sabr=" + (hasSABR ? "yes" : "no"));

  if (!registered && !tracks.length) {
    if (hasSABR) logOnce(api, "sabr-only:" + videoID, "SABR-only player response observed; no ordinary downloadable media URL was exposed.");
    if (!hasSABR) return null;
  }
  var title = stringValue(details.title) || textValue(microformat.title) || "YouTube 视频 " + videoID;
  var author = stringValue(details.author) || stringValue(microformat.ownerChannelName);
  var duration = numberValue(details.lengthSeconds || microformat.lengthSeconds);
  var splitTracks = hasVideo && hasAudio;
  var traits = [];
  if (hlsURL) traits.push("segmented", "streaming");
  if (splitTracks) traits.push("multiTrack", "mergeRequired");
  var resource = {
    groupKey: groupKey(videoID),
    kind: "media.video",
    primaryType: "video",
    traits: traits,
    title: title.slice(0, 500),
    actions: captureActions(videoID),
    coverUrl: thumbnailURL(playerResponse),
    tracks: tracks,
    requiredTracks: hlsURL ? ["video"] : (splitTracks ? ["video", "audio"] : ["video"]),
    capabilities: ["download"],
    metadata: {
      platform: "youtube",
      "youtube.videoId": videoID,
      author: author,
      lengthSeconds: duration
    },
    source: {pageUrl: canonicalPageURL(videoID, request && request.url), domain: "youtube.com"}
  };
  if (hlsURL) {
    resource.preview = {renderer: "video", mode: "proxy", mime: "application/vnd.apple.mpegurl", trackId: "hls"};
  }
  setFilePreview(resource, settings, api);
  return resource;
}

function mediaResource(url, request, ref, api, settings) {
  var role = roleFromMediaURL(url, ref && ref.role);
  var itag = queryValue(url, "itag");
  if (!role || !/^[0-9]{1,6}$/.test(itag) || queryValue(url, "sabr") === "1") return null;
  var targetGroup = stringValue(ref && ref.groupKey);
  var videoID = videoIDFromGroupKey(targetGroup) || youtubeVideoID(firstHeader(request.headers, "referer"));
  if (!targetGroup && videoID) targetGroup = groupKey(videoID);
  if (!targetGroup) return null;

  var mime = mimeOnly(queryValue(url, "mime"));
  var track = trackFromFormat({itag: Number(itag), mimeType: mime}, role, url, request, videoID);
  if (ref && ref.trackId) track.id = ref.trackId;
  var expiration = expiryMillis(url);
  var resource = {
    groupKey: targetGroup,
    actions: captureActions(videoID),
    kind: "media.video",
    primaryType: "video",
    traits: ["multiTrack", "mergeRequired"],
    tracks: [track],
    requiredTracks: ["video", "audio"],
    capabilities: ["download", "preview", "open", "copy"],
    lifecycle: expiration ? {expiresAt: expiration} : {},
    metadata: {
      platform: "youtube",
      "youtube.itag": itag
    },
    source: {pageUrl: videoID ? canonicalPageURL(videoID) : "https://www.youtube.com/", domain: "youtube.com"}
  };
  if (videoID) resource.metadata["youtube.videoId"] = videoID;
  setFilePreview(resource, settings, api);
  return resource;
}

function isPlayerRequest(request) {
  var host = hostname(request && request.host);
  var path = String(request && request.path || "");
  return (host === "youtube.com" || host === "www.youtube.com" || host === "m.youtube.com" || host === "youtubei.googleapis.com") && path.indexOf("/youtubei/v1/player") === 0;
}

function isWatchRequest(request) {
  var host = hostname(request && request.host);
  var path = String(request && request.path || "");
  return (host === "youtube.com" || host === "www.youtube.com" || host === "m.youtube.com") &&
    (/^\/watch(?:[?#]|$)/.test(path) || /^\/shorts\/[A-Za-z0-9_-]{11}\/?(?:[?#]|$)/.test(path));
}

function isGooglevideoRequest(request) {
  var host = hostname(request && request.host);
  var path = String(request && request.path || "");
  return host.slice(-16) === ".googlevideo.com" && /^\/videoplayback(?:[?#]|$)/.test(path);
}

function isYouTubePageAsset(request) {
  var host = hostname(request && request.host);
  var path = String(request && request.path || "");
  if (host.slice(-10) === ".ytimg.com") {
    return /^\/(?:vi|vi_webp)\/[A-Za-z0-9_-]{11}\/[^/?#]+\.(?:jpe?g|png|webp)(?:[?#]|$)/i.test(path);
  }
  return (host === "youtube.com" || host === "www.youtube.com" || host === "m.youtube.com") &&
    /^\/s\/search\/audio\/[^/?#]+\.mp3(?:[?#]|$)/.test(path);
}

function onObservation(observation, api) {
  var request = observation.request || {};
  var response = observation.response || {};

  if ((response.statusCode === 200 || response.statusCode === 206) && isYouTubePageAsset(request)) {
    return {decision: "continue", handled: true, resources: []};
  }

  if (isGooglevideoRequest(request)) {
    var source = queryValue(request.url, "source");
    if ((source && source !== "youtube") || (response.statusCode !== 200 && response.statusCode !== 206)) return {decision: "continue"};
    if (!source && !/^[0-9]{1,6}$/.test(queryValue(request.url, "itag"))) return {decision: "continue"};
    var identity = formatIdentity(request.url);
    var refs = identity ? api.correlate.find(identity) || [] : [];
    var youtubeReferer = /^https:\/\/(?:www\.|m\.)?youtube\.com(?::443)?(?:[/?#]|$)/i.test(firstHeader(request.headers, "referer"));
    if (!source && !refs.length && !youtubeReferer) return {decision: "continue"};
    var resources = [];
    for (var refIndex = 0; refIndex < refs.length; refIndex++) {
      var matched = mediaResource(request.url, request, refs[refIndex], api, observation.settings);
      if (matched) resources.push(matched);
    }
    if (!refs.length) {
      var fallback = mediaResource(request.url, request, null, api, observation.settings);
      if (fallback) resources.push(fallback);
    }
    if (!resources.length) {
      var diagnosticKey = queryValue(request.url, "sabr") === "1" ? "unmatched-sabr" : "unmatched-media";
      var diagnosticMessage = queryValue(request.url, "sabr") === "1"
        ? "YouTube SABR response suppressed as a standalone resource; use page capture for complete media."
        : "Uncorrelated YouTube media response suppressed as a standalone resource; waiting for video metadata or page capture.";
      logOnce(api, diagnosticKey, diagnosticMessage);
    }
    return {decision: "continue", handled: true, resources: resources};
  }

  if (response.statusCode !== 200 || !response.body || response.truncated) return {decision: "continue"};
  var payload = null;
  if (isWatchRequest(request)) payload = extractPlayerResponse(response.body);
  else if (isPlayerRequest(request)) payload = parsePayload(response.body);
  if (!payload) {
    logOnce(api, isWatchRequest(request) ? "watch-payload-missing" : "player-payload-missing",
      isWatchRequest(request) ? "watch response did not contain a readable player response." : "player API response was not readable JSON.");
    return {decision: "continue"};
  }
  var resource = playerResource(payload, request, api, observation.settings);
  return {decision: "continue", handled: !!resource, resources: resource ? [resource] : []};
}

function captureTrack(value, videoID, hasAudio) {
  if (!value || typeof value !== "object") return null;
  var role = value.role === "audio" ? "audio" : (value.role === "video" ? "video" : "");
  var captureKey = stringValue(value.captureKey);
  var mime = mimeOnly(value.mime);
  var index = value.index === 0 ? "0" : String(value.index || "");
  var size = numberValue(value.size);
  var keyMatch = /^youtube:([A-Za-z0-9_-]{11}):mse:([0-3])(?::[a-f0-9]{32}:[1-9][0-9]{0,8})?$/.exec(captureKey);
  if (!role || !keyMatch || keyMatch[1] !== videoID) return null;
  if (!/^[0-3]$/.test(index) || keyMatch[2] !== index || size <= 0 || Math.floor(size) !== size) return null;
  if (captureKey.indexOf("youtube:" + videoID + ":mse:") !== 0) return null;
  if ((role === "video" && mime.indexOf("video/") !== 0) || (role === "audio" && mime.indexOf("audio/") !== 0)) return null;
  var id = role === "video" && !hasAudio ? "muxed-capture-" + index : "capture-" + role + "-" + index;
  return {
    id: id,
    role: role,
    executor: "capture-file",
    captureKey: captureKey,
    mime: mime,
    extension: extensionFor(mime, role),
    size: size,
    quality: "浏览器捕获",
    codecs: codecsFromMime(stringValue(value.mime))
  };
}

function captureMessageValidation(message, context) {
  var videoID = stringValue(message && message.videoId);
  var page = youtubePage(message && message.pageUrl);
  var origin = youtubeOrigin(context && context.origin);
  var checks = {
    contextPresent: !!context && typeof context === "object",
    scriptMatches: !!context && context.scriptId === "media-source-capture",
    pageParsed: !!page,
    videoIdValid: /^[A-Za-z0-9_-]{11}$/.test(videoID),
    videoMatches: !!page && page.videoId === videoID,
    originValid: !!origin,
    originMatches: !!page && !!origin && page.origin === origin
  };
  var code = !checks.contextPresent ? "context_missing" :
    !checks.scriptMatches ? "script_mismatch" :
    !checks.pageParsed ? "page_invalid" :
    !checks.videoIdValid ? "video_id_invalid" :
    !checks.videoMatches ? "video_mismatch" :
    !checks.originValid ? "origin_invalid" :
    !checks.originMatches ? "origin_mismatch" : "";
  return {code: code, checks: checks};
}

function captureValidationReply(validation, api) {
  var errors = {
    context_missing: "页面会话上下文缺失，请重新加载插件并刷新详情页",
    script_mismatch: "页面脚本不匹配，请重新安装插件并刷新详情页",
    page_invalid: "视频页面地址无效，请打开对应详情页后重试",
    video_id_invalid: "抓取消息中的视频 ID 无效，请刷新详情页后重试",
    video_mismatch: "抓取视频与页面视频不一致，请打开对应视频后重试",
    origin_invalid: "页面会话来源无效，请刷新详情页后重试",
    origin_mismatch: "抓取页面与会话来源不一致，请刷新详情页后重试"
  };
  // Never return/log raw URLs, IDs, context, capture keys, or command tokens.
  var data = {captureProtocol: "capture-validation-v1", validation: {code: validation.code, checks: validation.checks}};
  if (validation.code) logOnce(api, "capture-validation:" + validation.code, "Capture message validation failed: " + JSON.stringify(data.validation));
  return validation.code ? {ok: false, error: errors[validation.code], data: data} : {ok: true, data: data};
}

function pagePlayerResource(message, context) {
  var videoID = stringValue(message.videoId);
  if (captureMessageValidation(message, context).code ||
      typeof message.title !== "string" || !message.title.trim() || message.title.length > 500 ||
      typeof message.lengthSeconds !== "number" || !isFinite(message.lengthSeconds) || message.lengthSeconds <= 0) return null;
  return {
    groupKey: groupKey(videoID), kind: "media.video", primaryType: "video",
    title: message.title.trim(), tracks: [], requiredTracks: ["video"], capabilities: ["download"],
    actions: captureActions(videoID),
    metadata: {platform: "youtube", "youtube.videoId": videoID, lengthSeconds: message.lengthSeconds},
    source: {pageUrl: message.pageUrl, domain: "youtube.com"}
  };
}

function onPageMessage(message, context, api) {
  if (message && message.type === "operation-result") {
    if (message.operationId === "current-content") return {ok: true};
    if (message.operationId !== "capture-download" || !message.data) return {ok: false};
    message = message.data;
  }
  if (message && message.type === "player-ready") {
    var announced = pagePlayerResource(message, context);
    if (!announced) return {ok: false, error: "invalid player resource"};
    // Publish only metadata/actions. Existing observed tracks are merged, never replaced,
    // and an announcement must not enqueue a download without a user command.
    return {ok: true, data: {accepted: true}, resources: [announced]};
  }
  if (message && message.type === "page-ready") {
    return {ok: true, data: {injectDownloadButton: !!(context.settings && context.settings.injectDownloadButton === true)}};
  }
  if (!message || (message.type !== "capture-complete" && message.type !== "capture-validate")) return {ok: false, error: "unsupported message"};
  var validation = captureMessageValidation(message, context);
  if (validation.code || message.type === "capture-validate") return captureValidationReply(validation, api);
  var videoID = stringValue(message.videoId);
  var pageURL = message.pageUrl;
  var inputTracks = Array.isArray(message.tracks) ? message.tracks.slice(0, 4) : [];
  var hasAudio = false;
  for (var inputIndex = 0; inputIndex < inputTracks.length; inputIndex++) {
    if ((inputTracks[inputIndex] || {}).role === "audio") hasAudio = true;
  }
  var tracks = [];
  for (var trackIndex = 0; trackIndex < inputTracks.length; trackIndex++) {
    var track = captureTrack(inputTracks[trackIndex], videoID, hasAudio);
    if (track) tracks.push(track);
  }
  var hasVideo = false;
  hasAudio = false;
  for (var index = 0; index < tracks.length; index++) {
    if (tracks[index].role === "video") hasVideo = true;
    if (tracks[index].role === "audio") hasAudio = true;
  }
  if (!hasVideo) return {ok: false, error: "captured video track is missing"};
  var resource = {
    groupKey: groupKey(videoID),
    kind: "media.video",
    primaryType: "video",
    traits: hasAudio ? ["multiTrack", "mergeRequired"] : [],
    title: (stringValue(message.title) || "YouTube 视频 " + videoID).slice(0, 500),
    actions: captureActions(videoID),
    // Replace expired network-link lifetime; Capture Store still validates cache availability.
    lifecycle: {expiresAt: Date.now() + 24 * 60 * 60 * 1000},
    tracks: tracks,
    requiredTracks: hasAudio ? ["video", "audio"] : ["video"],
    capabilities: ["download"],
    metadata: {
      platform: "youtube",
      "youtube.videoId": videoID,
      "youtube.captureMode": "media-source",
      "youtube.captureTrackIds": tracks.map(function (track) { return track.id; })
    },
    source: {pageUrl: canonicalPageURL(videoID, pageURL), domain: "youtube.com"}
  };
  if (hasAudio) setFilePreview(resource, context.settings);
  logOnce(api, "capture-complete:" + videoID, "MediaSource capture completed with " + tracks.length + " track(s).");
  return {ok: true, data: {accepted: true}, resources: [resource], autoDownload: true};
}

// Each observation gets a fresh runtime. Remember only IDs of resolved media
// for this video, never signed URLs, page credentials or unready formats.
function addPreviewReferences(tracks, key, correlate) {
  var prefix = "youtube-preview:" + key + ":";
  var seen = {};
  tracks.forEach(function (track) {
    var container = mimeOnly(track.mime).indexOf("webm") >= 0 ? "webm" : "mp4";
    correlate.register({groupKey: key, role: track.role, trackId: track.id, aliases: [prefix + container]});
    seen[track.id] = true;
  });
  ["mp4", "webm"].forEach(function (container) {
    (correlate.find(prefix + container) || []).forEach(function (ref) {
      if (ref.groupKey !== key || seen[ref.trackId]) return;
      var match = /^(video|audio|muxed)-(\d{1,6})$/.exec(ref.trackId);
      if (!match || ref.role !== (match[1] === "audio" ? "audio" : "video")) return;
      var details = itagDetails(match[2], ref.role);
      tracks.push({id: ref.trackId, role: ref.role, mime: ref.role + "/" + container,
        itag: match[2], width: details.width, height: details.height, bitrate: details.bitrate});
      seen[ref.trackId] = true;
    });
  });
}

function setFilePreview(resource, settings, api) {
  var tracks = resource.tracks.filter(function (track) { return track.executor !== "hls"; });
  if (!tracks.length) return;
  if (api && api.correlate && api.correlate.register && api.correlate.find) {
    addPreviewReferences(tracks, resource.groupKey, api.correlate);
  }
  var lowest = (settings || {}).quality === "lowest";
  var video = selectedTrack(tracks, "video", [], lowest);
  if (!video) return;
  var audio = video.id.indexOf("muxed-") === 0 ? null : compatibleAudio(tracks, video, [], lowest);
  if (!audio) {
    var muxed = tracks.filter(function (track) { return track.id.indexOf("muxed-") === 0; });
    video = selectedTrack(muxed, "video", [], lowest) || video;
  }
  // ID-only references preserve the other observation's URL and headers on
  // merge. If the catalog was cleared meanwhile, the track remains partial.
  [video, audio].forEach(function (track) {
    if (track && !track.url && !track.captureKey) resource.tracks.push({id: track.id, role: track.role});
  });
  resource.capabilities = ["download", "preview", "open", "copy"];
  resource.preview = {renderer: "video", mode: "range-proxy", mime: video.mime, codecs: video.codecs, trackId: video.id};
  if (audio) resource.preview.audioTrackId = audio.id;
}

function selectedTrack(tracks, role, selectedIDs, lowest) {
  var candidates = [];
  for (var index = 0; index < tracks.length; index++) {
    var track = tracks[index] || {};
    if (track.role !== role) continue;
    if (selectedIDs.length && selectedIDs.indexOf(track.id) >= 0) return track;
    candidates.push(track);
  }
  if (!candidates.length) return null;
  candidates.sort(function (left, right) {
    if (role === "video") {
      var pixels = numberValue(left.width) * numberValue(left.height) - numberValue(right.width) * numberValue(right.height);
      if (pixels) return pixels;
    }
    var bitrate = numberValue(left.bitrate) - numberValue(right.bitrate);
    if (bitrate) return bitrate;
    return numberValue(left.itag || queryValue(left.url, "itag")) - numberValue(right.itag || queryValue(right.url, "itag"));
  });
  return lowest ? candidates[0] : candidates[candidates.length - 1];
}

function compatibleAudio(tracks, video, selectedIDs, lowest) {
  var selected = selectedTrack(tracks, "audio", selectedIDs, lowest);
  if (!selected || selectedIDs.indexOf(selected.id) >= 0) return selected;
  var wantsWebM = mimeOnly(video.mime).indexOf("webm") >= 0;
  var compatible = [];
  for (var index = 0; index < tracks.length; index++) {
    var track = tracks[index] || {};
    if (track.role !== "audio") continue;
    if ((mimeOnly(track.mime).indexOf("webm") >= 0) === wantsWebM) compatible.push(track);
  }
  return compatible.length ? selectedTrack(compatible, "audio", [], lowest) : selected;
}

function createDownloadPlan(input) {
  var resource = input.resource || {};
  var tracks = (resource.tracks || []).filter(function (track) { return track && (track.url || track.captureKey); });
  var options = input.options || {};
  var settings = options.settings || {};
  var selectedIDs = Array.isArray(options.selectedTrackIds) ? options.selectedTrackIds : [];
  // A later player response can offer an explicit network preview while a
  // completed capture still owns the default download.
  var preview = resource.preview || {};
  var paired = preview.audioTrackId && selectedIDs.length === 2 &&
    selectedIDs[0] === preview.trackId && selectedIDs[1] === preview.audioTrackId &&
    selectedIDs.every(function (id) { return tracks.some(function (track) { return track.id === id && track.url; }); });
  // Completed browser capture should not fall back to previously observed, possibly expired URLs.
  if (!paired && (resource.metadata || {})["youtube.captureMode"] === "media-source") {
    var capturedIDs = (resource.metadata || {})["youtube.captureTrackIds"];
    tracks = tracks.filter(function (track) {
      return track.executor === "capture-file" && (!Array.isArray(capturedIDs) || capturedIDs.indexOf(track.id) >= 0);
    });
  }
  var lowest = settings.quality === "lowest";
  var video = selectedTrack(tracks, "video", selectedIDs, lowest);
  if (!video) return null;
  if (video.executor === "hls") {
    return {
      inputs: [{
        id: video.id,
        executor: "hls",
        url: video.url,
        headers: video.headers || {},
        extension: video.extension || ".ts",
        options: {variant: lowest ? "lowest" : "highest", requireEndList: true},
        processors: video.processors || []
      }],
      output: {input: video.id, extension: video.extension || ".ts", mime: "video/mp2t"}
    };
  }
  if (String(video.id || "").indexOf("muxed-") === 0) {
    return {
      inputs: [{
        id: video.id,
        executor: video.executor || "http-file",
        url: video.url,
        captureKey: video.captureKey || "",
        headers: video.headers || {},
        extension: video.extension || ".mp4",
        processors: video.processors || []
      }],
      output: {input: video.id, extension: video.extension || ".mp4", mime: video.mime || "video/mp4"}
    };
  }
  var audio = compatibleAudio(tracks, video, selectedIDs, lowest);
  if (!audio) {
    var muxedTracks = [];
    var hlsFallback = null;
    for (var muxedIndex = 0; muxedIndex < tracks.length; muxedIndex++) {
      if (String((tracks[muxedIndex] || {}).id || "").indexOf("muxed-") === 0) muxedTracks.push(tracks[muxedIndex]);
      if ((tracks[muxedIndex] || {}).executor === "hls") hlsFallback = tracks[muxedIndex];
    }
    var muxed = selectedTrack(muxedTracks, "video", selectedIDs, lowest);
    if (!muxed && hlsFallback) {
      return {
        inputs: [{
          id: hlsFallback.id,
          executor: "hls",
          url: hlsFallback.url,
          headers: hlsFallback.headers || {},
          extension: hlsFallback.extension || ".ts",
          options: {variant: lowest ? "lowest" : "highest", requireEndList: true},
          processors: hlsFallback.processors || []
        }],
        output: {input: hlsFallback.id, extension: hlsFallback.extension || ".ts", mime: "video/mp2t"}
      };
    }
    if (!muxed) return null;
    return {
      inputs: [{
        id: muxed.id,
        executor: muxed.executor || "http-file",
        url: muxed.url,
        captureKey: muxed.captureKey || "",
        headers: muxed.headers || {},
        extension: muxed.extension || ".mp4",
        processors: muxed.processors || []
      }],
      output: {input: muxed.id, extension: muxed.extension || ".mp4", mime: muxed.mime || "video/mp4"}
    };
  }

  var videoInput = {
    id: video.id,
    executor: video.executor || "http-file",
    url: video.url,
    captureKey: video.captureKey || "",
    headers: video.headers || {},
    extension: video.extension || ".mp4",
    processors: video.processors || []
  };
  var audioInput = {
    id: audio.id,
    executor: audio.executor || "http-file",
    url: audio.url,
    captureKey: audio.captureKey || "",
    headers: audio.headers || {},
    extension: audio.extension || ".m4a",
    processors: audio.processors || []
  };
  var mp4 = mimeOnly(video.mime).indexOf("mp4") >= 0 && mimeOnly(audio.mime).indexOf("mp4") >= 0;
  var extension = mp4 ? ".mp4" : ".mkv";
  var mime = mp4 ? "video/mp4" : "video/x-matroska";
  return {
    inputs: [videoInput, audioInput],
    pipeline: [{id: "muxed", executor: "builtin.media.mux", inputs: [videoInput.id, audioInput.id], options: {extension: extension}}],
    output: {input: "muxed", extension: extension, mime: mime}
  };
}

function refreshResource(input) {
  return {
    status: "recaptureRequired",
    resource: input.resource,
    message: "YouTube 播放地址已过期，请重新打开详情页并播放几秒后再下载。"
  };
}
