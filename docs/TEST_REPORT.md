# 测试报告

日期：2026-12-02。自动化测试未使用真实 RTC 凭证，也未发送真实媒体或计费请求。

| 检查 | 环境 | 结果 |
| --- | --- | --- |
| TypeScript 类型与前端生产构建 | Linux · Node.js 24.22.3 · Vite 7.3.8 | 通过。火山引擎 SDK 由按需加载的独立构建分块提供。 |
| 单元与接口测试 | Vitest 4.1.12 · SQLite | 25 项通过。覆盖跨月预算、并发预留、进程重启、会话恢复、Origin 校验、主持人交接、单路共享、安全停会、RTC Token 和管理 API 签名。 |
| 双浏览器会话端到端测试 | Chromium 156 · Mock · 桌面主持人和 390×844 访客视口 | 1 项通过。覆盖登录建会、密码入会、等候室、举手、聊天、刷新恢复、报告人授权和撤销、主持人结束会议。 |
| 管理后台与布局复核 | Chromium 156 · Mock | 管理员登录、应用列表、主持人创建及密码重置、预算修改、主题切换通过。390px 宽度下首页和管理后台无横向溢出。 |
| Mock 启动入口 | Linux · Node.js 24.22.3 · 含空格和中文的解压目录 | 从干净副本安装、构建和启动，使用生成的账号登录并开会。确认端口占用提示、重复启动时复用依赖及保留会议记录。Windows 双击和自动打开浏览器待实机验证。 |
| VPN 分享启动入口 | Linux · Tailscale CLI 测试替身与本地 HTTPS 转发 · Mock | 通过 HTTPS 登录、创建会议、访客入会、Secure Cookie、Origin 校验及 WebSocket 聊天。确认占用中的 Tailscale 端口不被改动、停止时关闭子进程。Windows 和真实 Tailscale 跨设备连接待验证。 |
| 一键网页演示 | Chromium 156 · 390×844 · 浏览器内 Mock | 托管地址的 HTML、CSS 和 JS 与 GitHub 固定提交逐字节匹配。使用同一份文件通过即时开会、聊天、举手、示例共享、结束和重新开始检查。 |
| SQLite 备份恢复与错误输入 | Linux · SQLite Backup API | 一致快照可恢复。可用有效快照恢复已损坏的数据库。错误备份被拒绝，并保留当前文件。 |
| Docker 部署与维护 | Linux AMD64 · Node.js 22.23.5 · Docker Compose v2 · Mock | 镜像构建、新数据卷初始化、非 root 启动、首页及健康检查通过。Bash 脚本完成备份、恢复、同版本重建更新和镜像回滚，每步后健康检查通过。 |
| 部署配置与架构 | Docker Compose v2 · Caddy 2.11.9 | 默认与可选 HTTPS 配置解析通过，Caddy 配置校验通过。核对了 Node 和 Caddy 基础镜像的 AMD64/ARM64 清单。ARM64 部署及 Windows PowerShell 未进行实机验证。 |

## 真实环境验收

| 验收项 | 状态与证据要求 |
| --- | --- |
| 两台设备真实 RTC | 待业主配置专用应用并批准预算。验证双向语音和实际收到的 1920×1080 共享，而非仅测编码设置。 |
| 画质与弱网 | 待实测。用小字号数学 PDF、Beamer、MATLAB 和 VS Code 比较静态与动态档位，在 1080P 和 4K 显示器上记录实际接收尺寸、码率、帧率、RTT 和丢包。1440P、2160P 为实验性。 |
| 到期、撤销及费用保护 | 待实测。确认 Token 到期后离房，成员移除与整房封禁阻断未过期 Token 重入，并通过供应商房间信息和用量记录核对。 |
| 15 人连续 150 分钟 | 待获批测试。记录掉线恢复、共享时长、服务 CPU 与内存峰值、实际计费。 |
| 生产兼容性 | 待实测。覆盖桌面 Chrome、Edge、Safari、Firefox，iPad、iPhone、Android 的入会、音频、观看和聊天，以及中国大陆无代理线路。 |
| 目标服务器 | 待只读预检和业主确认。验证现有 443、反向代理、WebSocket、防火墙及备份回滚。 |

复现本地检查用 `npm ci`、`npm run check`、`npm test`、`npm run build` 和 `npm run test:e2e`。若使用系统 Chromium，可通过 `PLAYWRIGHT_CHROMIUM_PATH` 指定可执行文件。
