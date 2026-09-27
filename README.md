# YouTube 插件

[中文](README.md) | [English](README-EN.md)

[res-downloader](https://github.com/putyy/res-downloader) 的 YouTube 视频插件。

## 功能

- 支持普通视频详情页和 Shorts。
- 识别可用音视频轨，抓取并合并下载。
- 支持选择已捕获的画质，在软件中查看抓取及下载进度。

## 安装

发布后可在 `res-downloader` 的“插件管理”页面安装。也可以下载对应版本的源码 ZIP，通过“从压缩包安装”导入。

## 使用

需要补齐分片时，在资源菜单选择“抓取并下载”。在资源列表查看抓取进度，入队后到下载任务页查看下载和合并进度。

## 设置

- **注入下载按钮**：默认关闭，使用软件入口操作；开启后可在页面抓取、查看进度和取消。请在没有抓取任务时修改，保存后刷新页面。
- **下载画质**：默认最高已捕获画质，也可选择最低；取决于浏览器实际加载的画质。

## 注意事项

- 需要配置 FFmpeg 6.0 或更高版本。
- 抓取期间停留在当前视频，不要关闭、手动刷新、拖动进度条或切换 Shorts；完成并加入下载任务后才可离开。列表出现下一条不代表其已抓取完整。
- 不要同时在多个页面抓取同一视频。软件没有抓取取消按钮，需要取消时请提前开启页面按钮。
- 安装或重载插件后需刷新页面；操作入口缺失或地址过期时，重新打开或刷新目标页面并播放。
- 仅支持可正常播放的普通点播内容，不支持直播、DRM、付费/会员内容、服务端插播广告和无权访问的内容。

## 开发与校验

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
