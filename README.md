# YouTube 插件

`res-downloader` 的 YouTube 视频详情页抓取插件。

## 实现方式

YouTube 页面上的 `<video src="blob:...">` 是 MediaSource 的页面内句柄，不是可直接下载的视频地址。本插件不执行 YouTube 播放器的签名解密算法，而是组合两种捕获方式：

1. 从详情页 HTML 或 `youtubei/v1/player` 响应读取视频标题、封面、视频 ID、渐进式/分离式格式和 HLS 清单。
2. 用插件关联表登记媒体身份与逻辑视频资源。
3. 观察浏览器实际发出的 `googlevideo.com/videoplayback` 请求，复用浏览器已经完成签名和 `n` 参数变换后的地址。
4. 删除 `range`、`rn`、`rbuf` 等仅属于当前播放分片的参数，得到可由宿主重新执行 Range 下载的完整轨道地址。
5. 下载视频轨和音频轨，并通过 FFmpeg 无损封装为 MP4 或 MKV。

当页面只暴露 SABR 时，插件会在 `document-start` Hook `MediaSource` / `SourceBuffer.appendBuffer()`，得到 YouTube 播放器已经解包的原始媒体分片。用户点击页面右下角的“抓取视频”后，脚本会自动跳转到尚未加载的时间区间，将音视频分片分别写入宿主 Capture Store；新的 MP4/WebM 初始化段会重置对应轨道，保证缓存从有效容器边界开始。页面分片按 16 MiB 合批写入，减少桥接和磁盘同步开销。完整覆盖后资源会自动进入下载队列，并由 FFmpeg 合并。这条路径不需要理解 SABR/UMP 协议，也不是屏幕录制或重新编码。

这种方式不依赖经常变化的 YouTube 播放器混淆代码。插件不会保存 Cookie、Authorization 或页面 Blob。

## 使用

- 打开 `https://www.youtube.com/watch?v=...` 详情页。
- 普通媒体地址会在播放几秒后自动识别；如果资源一直等待轨道，点击页面右下角的“抓取视频”。
- 如果当前页面的播放器轨道尚未与页面 Hook 连接，插件会自动刷新并重试一次，不需要再次点击。
- 播放器唤醒和宿主缓存连接都有超时保护，不会无限停留在 `正在抓取 0%`。
- 在 YouTube 站内切换视频时会淘汰上一视频的轨道记录；自动重连会立即刷新，不再等待旧抓取队列。
- 自动抓取期间不要手动拖动进度条；插件完成后会恢复原播放位置。
- 抓取完成后会自动创建下载任务，可直接在 `res-downloader` 的下载任务页查看进度。
- 如果切换过清晰度，插件会保留浏览器实际加载过的多个视频轨；插件设置可选择最高或最低已捕获画质。

目前面向普通 VOD 详情页。插件支持浏览器暴露的普通 `videoplayback`、VOD HLS，以及通过 MediaSource 自动补齐的 SABR 播放分片。自动补齐速度受 YouTube 缓冲策略和网络影响；直播、DRM、付费/会员内容、服务端插播广告以及浏览器当前账号无权播放的内容不在支持范围内。签名地址过期后，需要重新打开详情页并播放几秒以刷新。

## 开发与校验

在 `res-downloader` 项目根目录执行：

```bash
go run main.go plugin lint ./plugins/resd-plugin-youtube
go run main.go plugin replay ./plugins/resd-plugin-youtube ./plugins/resd-plugin-youtube/fixtures/video-detail.json
go run main.go plugin pack ./plugins/resd-plugin-youtube
```

需要 FFmpeg 6.0 或更高版本。
