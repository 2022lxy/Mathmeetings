# MathMeeting 中文操作指南

## 第一次准备

在主持人的 Windows 电脑安装 Node.js LTS 22.18 或更高版本，并启用 Windows 的 OpenSSH 客户端。学生使用浏览器入会。把整个项目解压到一个文件夹。更新旧版时保留原有的 `.env.mock`、`.env` 和 `data`，解压后将源码复制回原目录。 [下载新版 ZIP](https://github.com/2022lxy/Mathmeetings/archive/refs/heads/main.zip) · [Node.js 下载](https://nodejs.org/zh-cn/download) · [Windows OpenSSH](https://learn.microsoft.com/zh-cn/windows-server/administration/openssh/openssh_install_firstuse)

## 主持人开会

1. 关闭旧的启动窗口，双击 **双击启动会议.bat**。首次会安装项目依赖和构建网页。启动器自动建立 localhost.run SSH 隧道、读取临时 HTTPS 地址，如果 SSH 超时或网址打不开，窗口会显示“正在自动切换到 Cloudflare 备用线路”。首次切换会自动下载并校验 Cloudflare 官方工具。保持窗口打开即可，学生只需浏览器。启动器确认公网能访问本次会议后会打开主持人页面。
2. 用原主持人账号登录。首次体验使用文件夹中 `.env.mock` 的 `ADMIN_USERNAME` 和 `ADMIN_PASSWORD`。这两个值可以用记事本查看。
3. 创建会议时填写主题、人数、时长和会议密码。点 **开始会议**，再点 **复制 HTTPS 邀请链接**，把链接和会议密码发给学生。
4. 学生在浏览器打开链接填昵称和密码。已有真实 RTC 配置时，浏览器会按功能提示申请麦克风或屏幕共享权限。

临时地址是公网入口，访问者可以打开入会页面。用会议密码限制入会。电脑、网络和启动窗口须保持在线。重开临时地址后重新复制邀请链接。SSH 连接须能访问 localhost.run 的 22 端口，免费临时隧道的域名和带宽受服务方限制。 [临时域名与带宽](https://localhost.run/docs/free-tier) · [SSH 公钥指纹](https://localhost.run/docs/security)

若看到“备用线路失败”，请保留从“正在申请临时 HTTPS 地址”到窗口底部的文字。备用线路需要访问 GitHub 下载、Cloudflare 的 HTTPS 服务和出站 TCP 7844。免费临时线路适合短期试用，Cloudflare Quick Tunnel 没有可用性保证。 [Cloudflare 临时隧道说明](https://developers.cloudflare.com/tunnel/get-started/quick-tunnels/)

## 停止

正常结束时先在主持人页面点击 **结束会议**。再双击 **双击停止会议.bat**，结束这个文件夹里启动的会议服务和临时隧道。同一个项目可以再次双击启动。真实 RTC 的强制停会以供应商回执为准。

## 真实语音、屏幕共享与固定网址

首次由项目管理员在项目的 `.env` 里配置 `RTC_MODE=volcengine`，然后通过 HTTPS 打开 **管理后台**，录入已授权火山引擎应用及管理凭证。验证供应商停会能力前，真实媒体授权默认关闭。获得预算批准后才开启试验开关。实际会议信息和密钥按设置的 SQLite 数据目录保存，请在服务器上保管配置。 [真实 RTC 配置](RTC_SETUP.md)

长期使用由服务器管理员配置受控域名和 HTTPS 反向代理，再部署 MathMeeting。服务器版的 `APP_ORIGIN` 填受控域名。若保留 Windows 启动器并使用已经配置好的固定反向代理，在真实版的 `.env` 或 Mock 版的 `.env.mock` 中，把 `MEETING_FIXED_HTTPS_ORIGIN` 填成完整 HTTPS 地址。代理转发 HTTP 和 WebSocket 到启动器的本机端口。固定代理生效后，启动器会直接打开该域名。 [部署步骤](DEPLOYMENT.md)

20 人长会安排、估算方式和验收条件见 [真实验收清单](LIVE_ACCEPTANCE.md)。

## 双击直接开始真实会议

在自己的 Windows 电脑解压项目，双击 **开始会议.bat**。第一次会先打开本机设置页。去[火山引擎 RTC 应用管理](https://console.volcengine.com/rtc/listRTC)登录，在专用应用中复制 AppID 和 RTC AppKey，填进本机设置页。已有相同 AppID 的登记会沿用原有密钥和预算限制。填写每场人数、时长和经费用负责人确认的月度人分钟预算，读完费用提示后点 **保存设置并返回启动页**。这一步会启用当前版本的真实 RTC 试验开关。

以后在同一文件夹双击 **开始会议.bat**，打开本机主持人启动页。先看本月本地预算和线路状态，按需要调整本场人数、分钟，点击 **确认按上述设置创建会议**。预算不足时可以留在页面修改本场计划或打开管理后台核对历史用量。若本地可用 6 人分钟，2 人、2 分钟的同日短会预计预留 6 人分钟。两条公网线路都失败时，点 **重新连接公网隧道**。点 **进入本次会议** 后即可主持。若没有弹出浏览器，把黑色窗口里“主持人本机启动页”的地址复制到本机浏览器。同一场运行期间，再双击同一个文件可以重开该页。看到“主持人已进入，可以邀请同学”后，点击 **复制邀请链接** 发给学生，学生进入等候室后由主持人准入。浏览器会在使用麦克风或共享屏幕时要求本人选择设备或窗口。会后点 **结束会议**，双击 **双击停止会议.bat**。该入口使用本机登记的管理员账号建会，浏览器取得的主持权限仅限当次会议。

设置和数据库保存在主持人电脑。搬动或更新项目时须一起保留原来的 `.env` 与 `data`。要停止真实试验，结束会议并关闭服务，在 `.env` 将 `RTC_ALLOW_UNVERIFIED_HARD_STOP` 改回 `false`。使用独立 IAM 凭证配置供应商强制停会与账单核对的步骤见[配置指南](RTC_SETUP.md)。
