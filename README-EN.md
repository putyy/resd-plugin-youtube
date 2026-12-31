# YouTube Plugin

[中文](README.md) | [English](README-EN.md)

A YouTube video plugin for [res-downloader](https://github.com/putyy/res-downloader).

## Features

- Supports regular watch pages and Shorts.
- Detects available video and audio tracks, captures them, and merges them for download.
- App versions with split-track preview can play video and audio together once both tracks are available. If the audio fails to load, the video can still play silently.
- Lets you select captured qualities and view capture and download progress in the application.
- Keeps YouTube playback fragments, video thumbnails on `ytimg.com`, and YouTube search sounds out of the standalone resource list; other paths retain generic detection.

## Installation

Once published, the plugin can be installed from Plugin Management in `res-downloader`. You can also download the source ZIP for the desired version and import it using the option to install from an archive.

## Usage

If segments still need to be captured, click **Capture and download** directly on the resource row. You can start while the player is loading; capture waits up to 10 seconds for it to become ready. Check capture progress in the resource list, then download and merge progress on the download tasks page once queued.

Expand **Advanced operations** on the Plugin Management card to use **Current video**, which reads the title, URL and duration of the current page; it does not provide site-wide search. **Capture and download** is hidden from automation by default and can be enabled explicitly in the app.

## Settings

- **Show download button**: Disabled by default; use the application controls. Enable it to capture, view progress, and cancel on the page. Change this setting only when no capture is running, then save and refresh the page.
- **Download quality**: Defaults to the highest captured quality; the lowest is also available. Choices depend on the qualities actually loaded by the browser.

## Notes

- Split-track preview works without FFmpeg. Merging video and audio for download requires FFmpeg 6.0 or later.
- Stay on the current video during capture. Do not close or manually refresh the page, seek, or switch Shorts until capture finishes and the download is queued. Seeing the next video in the list does not mean its capture is complete.
- Do not capture the same video on multiple pages at once. Cancel app-started captures in operation history; cancellation does not undo downloads already created. Manual reloads or navigation interrupt capture and require a fresh submission.
- Starting capture partway through a video may return playback to the beginning to reload the tracks. If fragments are missing or out of order, or playback stalls, the plugin can automatically reload and retry once. If capture still fails, refresh the page and click **Capture and download** again from the beginning. Captures started from the app require a host version that supports reload continuation.
- Refresh the page after installing or reloading the plugin, or restarting the app. If the capture action is missing or a URL expires, reopen or refresh the target page and play the video.
- Only ordinary on-demand content that plays normally is supported. Live streams, DRM-protected content, paid or members-only content, server-side inserted ads, and inaccessible content are not supported.

## Development and Validation

Run these commands from the `res-downloader` project root. The package is written to `dist/plugin.zip` inside the plugin directory:

```bash
go run main.go plugin lint ./plugins/resd-plugin-youtube
go run main.go plugin replay ./plugins/resd-plugin-youtube ./plugins/resd-plugin-youtube/fixtures/video-detail.json
go run main.go plugin replay ./plugins/resd-plugin-youtube ./plugins/resd-plugin-youtube/fixtures/video-detail-progressive.json
go run main.go plugin replay ./plugins/resd-plugin-youtube ./plugins/resd-plugin-youtube/fixtures/video-detail-sabr.json
go run main.go plugin replay ./plugins/resd-plugin-youtube ./plugins/resd-plugin-youtube/fixtures/shorts-detail.json
node --test ./plugins/resd-plugin-youtube/tests/*.test.js
go run main.go plugin pack ./plugins/resd-plugin-youtube
```

`fixtures/` contains sanitized replay inputs; the SABR and Shorts examples are synthetic. `tests/` contains plugin and page-logic tests and is excluded from the installation package. Static checks and offline tests do not replace real usage verification. After installation, manually check detection on regular watch pages and consecutive Shorts, available previews, capture progress, download and merge behavior, and audio/video synchronization in the resulting files.
