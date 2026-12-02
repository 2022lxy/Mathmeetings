# 架构

```mermaid
flowchart LR
  Web["浏览器 · React"] -->|"HTTPS / WSS"| Service["会务与管理 API · Fastify"]
  Service --> Data["SQLite · 会话 / 会议 / 预算 / 审计"]
  Service --> Billing["预算预留与 Token 授权"]
  Service --> Signer["RTC Token 签发"]
  Service -->|"可选 IAM 管理请求"| RTC["火山引擎 RTC"]
  Web <-->|"语音与共享屏幕"| RTC
```

- **Web Client** 提供首页、主持人控制台、会议室和管理后台。React 负责界面，通过 HTTP 修改会务状态，通过 WebSocket 接收状态。重连时使用 HTTP 会话和心跳恢复。
- **Meeting Service** 提供会议排期、会话、访问控制、等候室、聊天和主持人管理。会议及成员状态持久化。先在服务端取得共享授权，才在浏览器发起共享。
- **RTC Provider** 封装 Web SDK、服务端 Token 和可选管理接口。媒体直接进入火山引擎，应用服务器不编解码、转发、混流或录制。
- **Billing Guard** 以 AppID 记录授权窗口和预算预留，按北京时间划分月份。会议开始和 Token 签发的预算检查与会务状态共用 SQLite 写事务。
- **Admin Console** 管理 RTC 应用、管理员授权的主持人、用量和审计。会议绑定创建时选定的 AppID 和密钥版本。更换应用时注册新配置，已有会议按原绑定处理。

## 部署边界

使用一个应用进程和一个持久化 SQLite 数据卷。HTTPS 由同源反向代理终止，反向代理转发 HTTP API 和 WebSocket。实时状态广播依赖单实例，跨实例部署需要另外引入共享事件总线及部署协调。
