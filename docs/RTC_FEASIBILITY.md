# Phase 0 可行性与风险

核对日期：2026-12-02。

| 项目 | 核对结果 |
| --- | --- |
| 官方示例 | `volcengine/RTC_Meeting_Demo` 的 `master` 快照 `d7ff326` 包含各端会议示例。Web 示例使用 Umi 3、React 16 和 `@volcengine/rtc@~4.66.20`。未找到覆盖仓库根目录或 Web 示例的许可证。MathMeeting 独立实现会议业务。 |
| SDK | npm 的稳定标签为 `@volcengine/rtc@4.69.6`，发布包附有 BSD-3-Clause 许可证。官网 SDK 概览列出的版本为 4.69.5。以锁定版本的 `index.d.ts` 核对调用。 |
| 实时音视频 | SDK 提供 `joinRoom`、`publishStream`、`subscribeStream`、`updateToken`。网页和自建服务只交换会务消息与授权。 |
| 屏幕共享 | 浏览器在用户操作时调用 `getDisplayMedia`，SDK 通过 `setVideoSourceType` 和 `setExternalVideoTrack` 接入外部采集。`setScreenEncoderConfig` 接受宽、高、帧率、Kbps 及 `contentHint`。`publishScreen` 和 `subscribeScreen` 分别控制发布与订阅。 |
| 采集和接收诊断 | `onLocalVideoSizeChanged`、`onRemoteVideoSizeChanged`、`onLocalStreamStats`、`onRemoteStreamStats` 可分别观察实际尺寸与发送/接收统计。屏幕流可以使用 `RENDER_MODE_FIT` 按比例显示完整画面。 |
| Token | 官方 Token 示例使用 `001` 格式与 HMAC-SHA256。`onTokenWillExpire` 在进房权限到期前约 30 秒触发，客户端可调用 `updateToken`。官方文档说明进房权限过期后用户会被移出，可见用户的离房事件原因为 `onUserTokenDidExpire`。真实入房、过期、重放和续期行为仍须验收。 |
| 供应商强制结束 | `BanRoomUser`（2023-11-01）可移除指定用户或清空房间。正的 `ForbiddenInterval` 会阻止重新进房，可配置 10 至 604800 秒。`KickUser` 与 `DismissRoom` 已被官方标记为不推荐使用。管理接口使用独立 IAM 凭证，`GetRoomOnlineUsers` 可用于核对结果。 |
| 供应商用量 | `ListUsages`（2024-03-01）返回纯音频、360P、720P、1080P、2K 和 4K 的通话分钟数。数据按北京时间的自然日聚合，约延迟 8 小时，查询最多回溯 30 天。API 统计和最终账单可能存在差异。 |
| 免费资源 | 每 AppID 每月自动获得 10,000 分钟，纯音频和各档普通视频以 1:1 抵扣免费包。用户在房且未接收视频时，即使静音或独自留在房间也计音频时长。多路接收视频分别累计，有视频接收的时段只计视频。官方按自然日统计，按月在次月出账。付费通话包采用另一套抵扣比例。 |
| 单路限制 | 业务状态和官方客户端只授权并订阅一路共享。公开 Token 发布权限覆盖音频、视频和数据。`BanUserStream` 可封禁目标用户的视频发布，官方文档未说明分别限制摄像头和屏幕的能力。 |
| 传输安全 | 官方集成指南说明媒体使用 SRTP，通常经 UDP 传输，信令交互使用 SDP。MathMeeting 正式站点使用 HTTPS。这些机制只说明各段传输的保护，参会者之间的端到端加密尚无依据。 |
| 其他服务 | 基础语音和屏幕发布可通过 RTC 通话完成。云录制、转推、白板、AI 和媒体处理有各自的开通与计费规则，本项目的会议功能无需开通它们。 |

## 共享档位和浏览器

官方屏幕共享文档的基础参数为 1920×1080、15 FPS、3000 Kbps，静态文档建议 5 FPS、2000 Kbps，动态内容建议 30 FPS、4000 Kbps。提高采集参数时需要停止并重新采集。清晰度优先的 `contentHint: 'detail'` 取决于浏览器支持。2K 和 4K 属于实验档位，设置成功后还需要核对实际采集、发送和接收尺寸。

使用近期版本的桌面 Chrome 与 Edge 作为首选验证环境。官方兼容表列出两者支持整屏、窗口和标签页。Firefox 支持整屏和窗口，官方列出了帧率配置限制。Safari 的官方兼容表仅列出整屏。移动端首轮验证入会、观看和语音。 [火山引擎 Web SDK 浏览器兼容性](https://docs.volcengine.com/docs/6348/2120886)

## 实测清单

在所有者批准测试预算并配置 RTC 应用后，按以下顺序验收。

1. 先用两台设备验证双向语音与共享。记录浏览器与操作系统、共享来源、配置尺寸、实际采集及接收尺寸、帧率、码率、RTT、丢包率和小字号数学文档清晰度。
2. 观察短周期 Token 的更新与失效。停止续期后记录断开时刻，确认旧 Token 无法重新入房，并将离房事件和房间查询结果与本地日志对照。
3. 验证主持人移除成员及结束会议时，官方 API 能停止正在进行的媒体。检查禁止重新进房的时长，记录供应商在线成员查询、延迟用量与出账资料。
4. 在单独获批的多人测试里验证 15 人连续 150 分钟、移动端入会和中国大陆无代理访问。按使用账户核对额度及费用，记录实际端到端质量和自建服务资源占用。

## 官方资料

- [官方会议示例](https://github.com/volcengine/RTC_Meeting_Demo/tree/d7ff3269c07583f414fc81de53a2b9b2e12a604e) · [Web 依赖](https://github.com/volcengine/RTC_Meeting_Demo/blob/d7ff3269c07583f414fc81de53a2b9b2e12a604e/Web/package.json)
- [SDK 下载](https://docs.volcengine.com/docs/real-time-communication/rtc-get-sdk) · [npm 包](https://www.npmjs.com/package/@volcengine/rtc/v/4.69.6)
- [Web API](https://docs.volcengine.com/docs/real-time-communication/rtc-web-api-details) · [屏幕共享](https://docs.volcengine.com/docs/real-time-communication/web-screen-sharing) · [Web SDK 集成及网络要求](https://docs.volcengine.com/docs/6348/106914)
- [Token 鉴权](https://docs.volcengine.com/docs/real-time-communication/token-authentication) · [Token 常见问题](https://docs.volcengine.com/docs/6348/1157360) · [RTC 服务端事件](https://docs.volcengine.com/docs/6348/75125)
- [服务端 API 列表](https://docs.volcengine.com/docs/real-time-communication/rtc-api-list) · [房间封禁](https://docs.volcengine.com/docs/real-time-communication/ban-room-user) · [房间在线用户](https://docs.volcengine.com/docs/real-time-communication/get-room-online-users) · [ListUsages](https://docs.volcengine.com/docs/6348/1601605)
- [资源包](https://docs.volcengine.com/docs/real-time-communication/resource-package) · [音视频通话计费](https://docs.volcengine.com/docs/real-time-communication/audio-video-call-billing)
