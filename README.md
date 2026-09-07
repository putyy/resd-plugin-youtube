# YouTube 插件

`res-downloader` 的 YouTube 插件（`official.youtube`），支持普通视频详情页和 Shorts，识别音视频轨并通过 FFmpeg 合并下载。需要 FFmpeg 6.0 或更高版本。

## 使用

1. 安装插件后刷新 YouTube 详情页，播放视频，等待软件识别标题和资源。
2. 有完整媒体地址时可直接下载；需要从播放器补齐分片时，在对应资源的操作菜单中选择“抓取并下载”。
3. 在软件资源列表查看抓取进度和错误，完成后在下载任务页查看下载与合并进度。

抓取期间必须停留在对应视频：不要关闭、手动刷新、拖动进度条或上下滑切换。显示“抓取完成，已加入下载任务”后即可离开页面，再抓取下一条 Shorts。列表提前出现下一条视频不代表其分片已完整。

从 YouTube 首页站内进入详情页后，若没有操作入口，请刷新目标页面一次。抓取速度受播放器缓冲策略和网络影响；部分停滞情况会自动刷新重试，每次抓取最多一次。

## 设置

- **注入下载按钮**：默认关闭，页面不显示插件按钮、进度或提示，使用软件入口操作。开启后，页面提供抓取进度和取消入口；从页面按钮启动时，抓取进度在页面显示，入队后的任务在软件显示。请在空闲时修改，保存后刷新详情页。
- **下载画质**：默认选择最高已捕获画质，也可选择最低；可用画质取决于浏览器实际加载的轨道。

## 说明与限制

- 普通详情页和 Shorts 均可复用预加载分片，减少重复加载；无法复用时重新补齐。预加载暂存每页面合计最多 128 MiB、单轨最多 64 MiB；单轨指独立视频流或音频流。按实际使用占用，不是文件大小或浏览器总内存上限。
- 仅支持可正常播放的普通点播内容；直播、DRM、付费/会员内容、服务端插播广告和无权访问的内容不在支持范围内。页面主线程无法关联的媒体源（如 Worker 内的 MSE）不支持此抓取路径。
- 安装、重载插件后需刷新详情页。媒体地址过期时，重新打开页面并播放后再试。
- 不要同时通过多个页面按钮抓取同一视频。宿主没有抓取命令取消按钮；需要页面取消入口时，请提前开启“注入下载按钮”。
- 浏览器控制台始终输出带 `[res-downloader][YouTube]` 前缀的状态。反馈问题请提供软件错误和插件诊断，不要分享 Cookie、账号或带签名的完整网络地址。

## 开发

在 `res-downloader` 项目根目录执行，安装包输出到 `dist/plugin.zip`：

```bash
go run main.go plugin lint ./plugins/resd-plugin-youtube
go run main.go plugin replay ./plugins/resd-plugin-youtube ./plugins/resd-plugin-youtube/fixtures/video-detail.json
go run main.go plugin replay ./plugins/resd-plugin-youtube ./plugins/resd-plugin-youtube/fixtures/video-detail-progressive.json
go run main.go plugin replay ./plugins/resd-plugin-youtube ./plugins/resd-plugin-youtube/fixtures/video-detail-sabr.json
go run main.go plugin replay ./plugins/resd-plugin-youtube ./plugins/resd-plugin-youtube/fixtures/shorts-detail.json
node --test ./plugins/resd-plugin-youtube/tests/*.test.js
go run main.go plugin pack ./plugins/resd-plugin-youtube
```

`fixtures/` 为脱敏回放输入，其中 SABR 与 Shorts 样例是合成数据；`tests/` 包含插件和页面逻辑用例，不随安装包分发。静态检查或离线测试不能替代实际使用验证：安装后需手动检查普通详情页及连续 Shorts 的识别、可用预览、抓取进度、下载合并和成品音画同步。
