# Phase 0 可行性与风险

核对日期：2026-12-02。

| 项目 | 核对结果 |
| --- | --- |
| 官方示例 | `volcengine/RTC_Meeting_Demo` 的 `master` 快照 `d7ff326` 包含各端会议示例。GitHub 未识别仓库级许可证。项目使用独立实现，未复制 Demo。 |
| SDK | npm 的稳定标签为 `@volcengine/rtc@4.69.6`，包声明 BSD-3-Clause。官网 SDK 概览列出的版本为 4.69.5。以锁定版本的 `index.d.ts` 核对调用。 |
| 实时音视频 | SDK 提供 `joinRoom`、`publishStream`、`subscribeStream`、`updateToken`。网页和自建服务只交换会务消息与授权。 |
| 屏幕共享 | SDK 定义 `setScreenEncoderConfig`、`setVideoSourceType`、`setCustomVideoTrack`、`publishScreen`、`subscribeScreen` 和本地/远程流统计。1080P 是目标，1440P/2160P 保留为实验选项。系统和浏览器决定能否选择整屏、窗口或标签页。 |
| Token | 官方 Token SDK 使用 `001` 格式与 HMAC-SHA256。房间权限失效时，文档说明用户会被踢出，SDK 提前约 30 秒通知续期。真实入房、到期、重放和续期行为仍须验收。 |
| 供应商强制结束 | `BanRoomUser`（2023-11-01）可移除并短期禁止指定用户或房间用户重新进入。 `KickUser` 与 `DismissRoom` 已弃用。管理接口使用独立 IAM 凭证，`GetRoomOnlineUsers` 可用于验收结果。 |
| 供应商用量 | `ListUsages`（2024-03-01）提供北京时间日维度通话用量，约延迟 8 小时，最多查询近 30 天。API 统计和最终账单可能存在差异。 |
| 免费资源 | 官方文档当前说明每 AppID 每月 10,000 分钟，音频和各档视频以 1:1 抵扣免费包。房间内至少产生一路音频时长，多路接收视频可累加，视频与音频重叠时按视频计。同月用量在次月结算。 |
| 单路限制 | 业务状态和接收端只授权一路共享。公开 Token 发布权限包含音视频，供应商级按摄像头与屏幕分开限制的能力仍待验证。 |
| 其他服务 | 基础语音和屏幕发布走 RTC 通话。云录制、转推、白板、AI 和媒体处理不在本版调用范围。 |

## 实测清单

在业主批准测试预算并配置独立应用后，先用两台设备做最小测试。检查实际收到的 1920×1080 画面、双向语音、Token 到期下线、移除后重放阻断、后台强制结束、供应商房间与用量记录。再验证 15 人连续 150 分钟、桌面与移动端兼容性和中国大陆无代理可达性。按使用账户核实限制、费用和结算规则。

## 官方资料

- [官方会议示例](https://github.com/volcengine/RTC_Meeting_Demo/tree/d7ff326)
- [SDK 下载](https://docs.volcengine.com/docs/real-time-communication/rtc-get-sdk) · [npm 包](https://www.npmjs.com/package/@volcengine/rtc/v/4.69.6)
- [Web API](https://docs.volcengine.com/docs/real-time-communication/rtc-web-api-details) · [屏幕共享](https://docs.volcengine.com/docs/real-time-communication/web-screen-sharing)
- [Token 鉴权](https://docs.volcengine.com/docs/real-time-communication/token-authentication)
- [服务端 API 列表](https://docs.volcengine.com/docs/real-time-communication/rtc-api-list) · [房间封禁](https://docs.volcengine.com/docs/real-time-communication/ban-room-user) · [ListUsages](https://docs.volcengine.com/docs/6348/1601605)
- [资源包](https://docs.volcengine.com/docs/real-time-communication/resource-package) · [音视频通话计费](https://docs.volcengine.com/docs/real-time-communication/audio-video-call-billing)
