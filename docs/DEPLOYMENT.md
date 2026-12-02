# 部署 MathMeeting

## Windows 本地

安装 Node.js 22.18 或更新的 22.x LTS 版本。从项目根目录运行以下 PowerShell 命令。

```powershell
npm.cmd ci
node scripts/init.mjs
powershell -File scripts/mathmeeting.ps1 start
```

初始化脚本生成 `MASTER_KEY` 和 `ADMIN_PASSWORD`，保留已有 `.env`。本地从 `http://localhost:3000` 进入，保留 `APP_ORIGIN=http://localhost:3000` 和 `RTC_MODE=mock`，在 `.env` 查阅初始登录信息。Linux 上运行 `npm ci` 和同一初始化脚本，再用 `bash scripts/mathmeeting.sh start` 启动。

使用 Vite 热更新时，将本地 `APP_ORIGIN` 改为 `http://localhost:5173`，分别运行 `npm run dev:server` 和 `npm run dev`，从 5173 访问。

## Linux Docker Compose

在 Debian 或 Ubuntu 上安装 Docker Engine 和 Compose v2。项目使用 Node.js Debian 镜像。基础镜像为 AMD64 和 ARM64 提供对应架构，部署主机自动选择镜像平台。可用 Windows Docker Desktop 的 Linux 容器模式进行本地演练。

先在目标服务器上运行只读检查，保存端口、容器、代理与可读取的防火墙规则，确认目标监听端口与接入方式。

```bash
umask 077
mkdir -p backups
bash deploy/preflight.sh | tee backups/preflight.txt
```

应用容器采用项目专用网络和持久化卷，容器内监听 3000，宿主机端口默认绑定 `127.0.0.1:8080`。已使用 8080 时修改 `APP_BIND_PORT`。只有显式指定 Caddy 配置时才会监听公网端口。预检报告可能含服务器网络细节，限制其访问权限。

1. 运行 `node scripts/init.mjs` 生成 `.env`，或以 `.env.example` 创建并填写 32 字节随机 `MASTER_KEY` 和至少 12 位的强随机初始管理员密码。Linux 上运行 `chmod 600 .env`。
2. 按浏览器访问地址设置 `APP_ORIGIN`。正式接入用完整 HTTPS 源，例如 `https://meet.example.com`。Docker 本地演练可设置 `APP_ORIGIN=http://localhost:8080`。
3. 如需可信的单层代理提供客户端 IP，设置 `TRUST_PROXY=1`，并让该代理覆盖上游转发头。保留 `TRUST_PROXY=0` 即按直接接入连接限流。
4. 用下列命令构建并启动应用。脚本需要宿主机有 Node.js 22.18+，仅安装 Docker 的主机可直接执行 Compose 命令。

```bash
bash scripts/mathmeeting.sh deploy
# Docker-only equivalent.
docker compose up -d --build --wait app
curl -fsS "http://127.0.0.1:${APP_BIND_PORT:-8080}/api/health"
```

最后一条是宿主机回环检查。如果端口仅配置在 `.env` 中，直接在 URL 填写配置值。容器也会检查同一健康端点。应用与可选 Caddy 日志均启用滚动写入。部署单个应用实例以共享 SQLite 和同一份实时会议状态。

## HTTPS 接入

**已有公网 VPS 和反向代理。** 在现有反向代理新增站点配置，转发至 MathMeeting 的回环端口。路由使用站点根路径，保留 Host、WebSocket Upgrade 和正确的访问协议。仓库提供 [nginx 虚拟主机示例](../deploy/nginx.conf.example)。当前服务器使用 Realm 或 sing-box 时，先由服务器所有者核对现有 443 路由、代理方式和防火墙，确认后再改配置。MathMeeting 的默认 Compose 部署仅占用所配置的回环端口。

**独立服务器上的可选 Caddy。** 在 `.env` 设置 `CADDY_DOMAIN` 为已配置 DNS 的实际域名，并设置一致的 `APP_ORIGIN`。确认公网 TCP 80、TCP 443 和可选的 HTTP/3 UDP 443 可用，再执行以下命令。公网 ACME 验证需要标准端口可达，修改宿主机映射时由边缘设备处理对应的公网端口。

```bash
bash scripts/mathmeeting.sh deploy --caddy
# Docker-only equivalent.
docker compose --profile caddy up -d --build --wait app caddy
```

**本地与 HTTPS 隧道。** 在同机的隧道客户端把一个公开 HTTPS 主机名映射到 MathMeeting 回环地址，让访客使用这个 HTTPS 地址。确认隧道支持 WebSocket，并将 `APP_ORIGIN` 配置为该主机名。如果隧道或代理链的信任边界不清楚，按默认值保留 `TRUST_PROXY=0`。

**其他云托管。** 使用支持 HTTPS、WebSocket 和持久磁盘的服务，部署 `Dockerfile`，将持久磁盘挂到 `/app/data` 并允许容器用户 UID 1000 读写。将平台健康检查配置为 `/api/health`。

## 验证

在公开域名检查站点证书、`/api/health`、登录、邀请链接和 WebSocket。使用摄像头、麦克风和屏幕采集的浏览器需要安全上下文，通常为 HTTPS 或开发机回环地址。

国内用户通过无代理的实际网络检查网页、WebSocket 和 RTC 媒体可达性。用真实 RTC 凭证、大人数或长时长验证前由项目所有者确认用量和费用范围。运行 [计费保护和实际音视频验收](../NEXT_TASK.md) 对应验证后再安排长期正式会议。1 vCPU、512 MB 可作为压测起点，实际资源占用以目标机器测试为准。

备份、恢复、更新与账号交接见 [运维手册](OPERATIONS.md)。
