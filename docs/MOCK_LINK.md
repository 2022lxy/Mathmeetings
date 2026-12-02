# 用临时链接邀请同学

已能在 Windows 上开本地 Mock 会议，而且 Windows 自带的 `ssh` 可用时，直接使用现有文件即可。主持人生成临时 HTTPS 地址，同学用浏览器打开邀请链接。

1. 关闭原来的 Mock 启动窗口。打开原来运行会议的项目文件夹，在文件资源管理器地址栏输入 `powershell`，按回车。
2. 点击代码块右上角的复制按钮，把整段粘贴进 PowerShell，按回车。会另开一个 SSH 窗口。看到 `https://…lhr.life` 后，把完整网址粘贴回原窗口。

```powershell
& {
    if (!(Test-Path .env.mock) -or !(Test-Path apps/web/dist/index.html)) {
        throw '请在已经成功启动过 Mock 会议的项目文件夹中运行。'
    }
    if (Get-NetTCPConnection -LocalPort 3000 -State Listen -ErrorAction SilentlyContinue) {
        throw '3000 端口正在使用。关闭原来的 Mock 启动窗口后重试。'
    }
    $tunnel = Start-Process ssh.exe -ArgumentList '-o','HostKeyAlgorithms=ssh-ed25519','-o','ExitOnForwardFailure=yes','-o','ServerAliveInterval=30','-R','80:127.0.0.1:3000','nokey@localhost.run' -PassThru -ErrorAction Stop
    try {
        $link = [Uri](Read-Host '粘贴 SSH 窗口显示的 HTTPS 地址')
        if (!$link.IsAbsoluteUri -or $link.Scheme -ne 'https' -or $link.UserInfo) {
            throw '请输入 SSH 窗口显示的完整 HTTPS 地址。'
        }
        $env:APP_ORIGIN = $link.GetLeftPart([System.UriPartial]::Authority)
        $env:HOST = '127.0.0.1'
        $env:PORT = '3000'
        $env:DATABASE_PATH = 'data/mock.sqlite'
        $env:RTC_MODE = 'mock'
        $env:TRUST_PROXY = '0'
        node --env-file=.env.mock --import tsx apps/server/src/index.ts
    } finally {
        if (!$tunnel.HasExited) {
            Stop-Process -InputObject $tunnel -ErrorAction SilentlyContinue
        }
    }
}
```

首次使用可能出现 SSH 主机确认。在提示中核对 ED25519 指纹 `SHA256:pG6qrBxubYfWa1Zadu/V0NUgjEDiBds/7e2xzte/QNM`，一致后输入 `yes`。 [localhost.run 官方指纹](https://localhost.run/docs/security)

3. 浏览器打开这个 HTTPS 地址，用原账号登录 **主持人控制台**。选择仍在有效期内的原会议，点 **复制邀请链接**，把它发给同学。他们打开后填昵称即可，设有会议密码时一并填写。你这边保留两个窗口。

这是临时公网试用地址。知道链接的人可以打开页面，给会议设密码可以限制入会。结束后在 PowerShell 按 Ctrl+C，再次开启时从主持人控制台重新复制链接。原会议记录仍在 `data/mock.sqlite`，语音与屏幕共享保持为 Mock 模拟。 [临时链接说明](https://localhost.run/docs/free-tier)
