# MathMeeting

**Windows 会议入口**。下载最新版并解压，双击 **开始会议.bat**。首次在本机登记火山 RTC 应用。以后双击打开启动页，点 **开始并进入会议**。每场默认 12 人（含主持人）、180 分钟，可调小。本地按实际授权记录用量，费用以火山引擎账单为准。**双击启动会议.bat** 打开手动控制台，**双击停止会议.bat** 停止服务。 [中文操作指南](docs/QUICK_START_ZH.md) · [20 人真实验收清单](docs/LIVE_ACCEPTANCE.md)

[**开始 Mock 会议**](https://rawcdn.githack.com/2022lxy/Mathmeetings/c8bfe51dbc6899553605227fd0e65a09ac8421f3/docs/mock/index.html)

打开即进入浏览器里的模拟会议，可体验聊天、举手和共享示例讲义。演示由 RawGitHack 加载此仓库的固定版本。

面向科研讨论班、学术报告和课题组交流的中文 Web 会议系统。参会者通过邀请链接、昵称和可选密码入会。会议室以单路报告屏幕为主，支持多人语音、文字聊天、举手、等候室和主持人交接。

当前版本默认使用 Mock，可在普通电脑上体验会务和费用保护。火山引擎 Web RTC 已接入，真实音视频及长会测试的状态见 [测试报告](docs/TEST_REPORT.md)。

**同学只用浏览器入会**。已有 Windows SSH 的主持人可以生成临时 HTTPS 链接，继续使用本地 Mock 会议。 [免装 VPN 的操作](docs/MOCK_LINK.md)

## 通过 Tailscale VPN 邀请同学

1. 你和同学安装并连接 Tailscale。同学需要能通过 Tailscale 访问你的电脑。可以使用同一个 Tailscale 网络，也可以在 Tailscale 控制台的 **Machines** 中将这台电脑的访问权限单独分享给同学。 [安装 Tailscale](https://tailscale.com/download) · [分享一台设备](https://tailscale.com/kb/1084/sharing)
2. 关闭原来的 Mock 启动窗口。把新版 ZIP 解压出来的项目文件复制到你原来运行会议的文件夹，选择替换同名源码文件，保留原来的 `.env.mock` 和 `data`。双击 **`Start-Mock-VPN-Windows.cmd`**。第一次运行时，按 Tailscale 的提示为该网络启用 MagicDNS 和 HTTPS。 [下载新版 ZIP](https://github.com/2022lxy/Mathmeetings/archive/refs/heads/main.zip) · [Tailscale HTTPS](https://tailscale.com/kb/1153/enabling-https)
3. 从启动窗口打开 `https://…ts.net:8443` 的主持人地址，用原来的账号密码登录。在主持人控制台选中会议，点 **复制邀请链接**，把新链接发给同学。同学连接 Tailscale 后打开链接，填写昵称和会议密码（如果设置了）。保留启动窗口，电脑和 Tailscale 都须保持在线。

该脚本使用 Tailscale Serve 的前台私有 HTTPS 代理。Mock 后端仍监听回环地址。按 Ctrl+C 停止应用及本次代理。连接校园 VPN 的同学需能经该 VPN 路由至主机。Windows 双击入口适用于 Tailscale。Mock 支持远程同学实际加入、聊天和举手，音视频为模拟。 [Tailscale Serve](https://tailscale.com/kb/1242/tailscale-serve)

## Windows 双击启动 Mock

1. 安装 [Node.js LTS](https://nodejs.org/zh-cn/download)（22.18 或更高）。
2. [下载项目 ZIP](https://github.com/2022lxy/Mathmeetings/archive/refs/heads/main.zip)，全部解压，进入解压后的项目文件夹。
3. 双击 `Start-Mock-Windows.cmd`。首次运行需要联网下载依赖，网站启动后会打开主持人登录页。如果浏览器没有自动打开，把启动窗口显示的网址复制到浏览器。
4. 右键点击项目文件夹里的 `.env.mock`，选择 **打开方式 → 记事本**。用 `ADMIN_USERNAME`（默认 `admin`）和 `ADMIN_PASSWORD` 等号右边的值登录。填写会议名称（例如「测试会议」），依次点击 **创建会议 → 开始会议 → 进入会议**。保持启动窗口打开，按 Ctrl+C 可停止。

练习邀请时，在主持人控制台点 **复制邀请链接**，在同一电脑的浏览器无痕窗口粘贴链接，填写昵称即可。Mock 模式模拟麦克风和共享状态，无需火山引擎账号。配置和会议记录保存在该文件夹的 `.env.mock` 与 `data/mock.sqlite`。

## 命令行启动

安装 Node.js 22.18 或更高版本，在 Git Bash、PowerShell 或 Linux shell 中运行：

```sh
git clone https://github.com/2022lxy/Mathmeetings.git
cd Mathmeetings
npm ci
node scripts/init.mjs
npm run build
npm start
```

打开 [http://localhost:3000](http://localhost:3000)，使用 `.env` 中生成的管理员账号和密码登录主持人控制台。创建并开始会议，再用无痕窗口打开邀请链接。Mock 会模拟入会和共享状态，麦克风与屏幕画面需要 RTC 模式。

首次启动时写入管理员账号。后续更改 `ADMIN_PASSWORD` 环境变量不会重置已有账号。保留 `MASTER_KEY`，它是解密 SQLite 中 RTC 密钥的必要配置。

## 开发与测试

- `npm run check` 检查 TypeScript。
- `npm test` 运行单元和接口测试。
- `npx playwright install chromium` 安装测试浏览器，随后运行 `npm run build` 和 `npm run test:e2e`。
- 使用 Vite 热更新时，把 `.env` 的 `APP_ORIGIN` 临时设为 `http://localhost:5173`，分别启动 `npm run dev:server` 和 `npm run dev`。以端口 3000 提供构建产物时恢复原值。

## 部署与维护

| 文档 | 内容 |
| --- | --- |
| [架构](docs/ARCHITECTURE.md) | Web、会务、媒体、预算和管理模块 |
| [RTC 配置](docs/RTC_SETUP.md) | 火山引擎应用、权限和试运行 |
| [RTC 可行性](docs/RTC_FEASIBILITY.md) | 官方接口、计费和实测边界 |
| [部署](docs/DEPLOYMENT.md) | Docker Compose、HTTPS 和已有反向代理 |
| [计费](docs/BILLING.md) | 用量估算、月度预算和强制停止 |
| [安全](SECURITY.md) | 凭证、会话和权限边界 |
| [运维](docs/OPERATIONS.md) | 更新、备份、恢复和交接 |
| [测试报告](docs/TEST_REPORT.md) | 测试环境、结果和待验收项目 |
| [下一阶段](NEXT_TASK.md) | 正式上线前需要完成的工作 |

默认预计 15 人、150 分钟，管理员可调整最长时长及应用预算。正式部署需要 HTTPS，费用保护和国内网络验收需要使用实际部署与获批测试资源。
