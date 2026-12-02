# 配置火山引擎 RTC

MathMeeting 默认以 `RTC_MODE=mock` 启动。此模式可以检查入会、聊天、主持人操作和预算规则，真实麦克风与屏幕流需要配置火山引擎 RTC。参与会议的人只需要 MathMeeting 邀请和自己的浏览器。

## 1. 由 RTC 应用所有者开通服务

1. 有权承担费用的应用所有者登录火山引擎账号，完成实名认证，然后在「实时音视频」控制台开通服务。先确认账号当前额度及测试预算。 [开通服务](https://docs.volcengine.com/docs/6348/69865)
2. 在「RTC 控制台 → 应用管理」选定本项目专用应用，取得 AppID 和 AppKey。AppID 标识应用，AppKey 是给指定房间和用户签发短期 Token 的服务端密钥。 [应用管理](https://console.volcengine.com/rtc/listRTC) · [Token 鉴权](https://docs.volcengine.com/docs/real-time-communication/token-authentication)
3. 若您希望 RTC 服务端执行文档所述的发布与订阅权限校验，为该应用开启「连麦鉴权」。发布权限的公开配置涵盖音视频，MathMeeting 的报告人授权和单路订阅由平台业务规则控制。 [连麦鉴权](https://console.volcengine.com/rtc/cloudRTC?tab=streamAccessControl)
4. 审查该应用已开通的功能。MathMeeting 的基础语音和屏幕共享只需要 RTC 通话。云录制、转推、互动白板和 AI 服务涉及各自的开通与计费。 [资源包](https://docs.volcengine.com/docs/real-time-communication/resource-package)

## 2. 在 MathMeeting 管理后台登记

1. 参考部署文档启动 MathMeeting。在服务器配置 `RTC_MODE=volcengine` 并重新启动进程，随后用管理员账号从 HTTPS 站点进入管理后台。本机开发可以使用回环地址。 [部署](DEPLOYMENT.md)
2. 在 RTC 应用管理中新建应用，输入显示名称、获得授权的负责人、AppID 与 AppKey。设置启用状态，并按需要将它设为默认应用。更新同一 AppID 的名称、预算等信息时可以留空 AppKey 保留原值。
3. 按账号控制台所显示的实际额度配置参考免费分钟。项目默认免费额度 10,000 分钟、预警 7,000 分钟、安全预算 8,000 分钟，默认禁止超出免费额度。调整额度上限或放宽预算需要确认并产生审计记录。 [计费](BILLING.md)
4. 创建主持人账号，将主持人加入此应用的授权列表，再用该账号核对可选的 RTC 应用。邀请参与者使用入会页面的昵称和会议密码。

服务器加密保存 AppKey 和可选的管理凭证。只在有权操作的管理后台中输入这些值，并把服务器加密主密钥与数据库备份分开保管。浏览器会收到由服务端为本场会议和该成员签发的短期 RTC Token。请勿将 AppKey、管理凭证或完整 Token 放入 Git、消息或测试报告。

## 3. 配置供应商侧结束会议与用量对账

由 RTC 应用所有者创建单独的 IAM 身份和访问凭证，按实际需要授权该应用的 `BanRoomUser` 与 `ListUsages`。通过测试应用确认凭证权限和资源范围。MathMeeting 接受 Access Key ID、Secret Access Key 和可选的临时会话 Token。管理 API 的 AK/SK 与签发房间 Token 的 AppKey 用途不同。 [访问控制](https://docs.volcengine.com/docs/real-time-communication/access-control) · [OpenAPI 签名](https://docs.volcengine.com/docs/real-time-communication/signature-method)

服务端管理接口使用 `https://rtc.volcengineapi.com`，部署时需允许服务器出站访问。登记凭证后需要在隔离的测试应用上确认成员移除与房间结束都能停止媒体并阻止旧 Token 重入。用量接口提供按日聚合并有延迟的数据，费用中心的账单用于月末核对。 [BanRoomUser](https://docs.volcengine.com/docs/real-time-communication/ban-room-user) · [ListUsages](https://docs.volcengine.com/docs/6348/1601605) · [账单和用量](https://docs.volcengine.com/docs/real-time-communication/view-billing-and-usage)

`RTC_ALLOW_UNVERIFIED_HARD_STOP` 默认为 `false`。当前版本通过这个开关限制真实 RTC 试验。所有者批准测试预算后，在测试实例临时设为 `true`，然后按可行性报告依次验证 Token 到期、移除、强制结束和用量对账。登记凭证只表明配置已保存。没有可用管理凭证时，服务端能停止发放和续期 Token，供应商侧即时强制结束能力有限。测试完成后恢复该开关并停止试验。 [验证步骤](RTC_FEASIBILITY.md)

## 4. 更换应用、AppKey 或负责人

- 更换 AppID 或迁移到新账号时，在后台新建应用配置，登记新所有者、分配主持人并重新核对额度、管理凭证及可用性。可将新应用设为默认，待旧会议和对账完成后再停用旧配置。已经创建的会议绑定当时的应用版本。
- 轮换同一 AppID 的 AppKey 时，先在火山引擎激活副 AppKey，让两把密钥在过渡期同时有效。将新密钥保存到 MathMeeting 后，新建会议使用新版本。待旧版本会议结束、其 Token 全部到期后停用旧 AppKey。若旧密钥泄露，先控制受影响的会议和费用，再按事件响应要求撤销凭证。 [AppKey 轮换](https://docs.volcengine.com/docs/6348/128824)
- 负责人交接时更新后台授权、预算联系人和 IAM 凭证保管人，并复查已离任人员的访问权限。更改后台应用配置即时生效，无需重建镜像。
