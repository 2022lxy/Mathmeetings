# 运维与交接

## 日常检查

- 查看管理后台的当前会议、估算用量、预留预算、历史记录和审计事件。每个 RTC 应用单独与火山引擎控制台和最终账单对账。
- 查看容器状态用 `docker compose ps`，查看近期服务日志用 `docker compose logs --tail=100 app`。使用独立 Caddy 时另行查看 `docker compose logs --tail=100 caddy`。
- 在会议前核对可用额度、邀请链接、HTTPS、麦克风授权，保留一台接收端检查共享画面。监测 VPS 应用内存和 CPU 可从 `docker stats --no-stream` 开始。
- 初始管理员已写入数据库后，可以从部署环境清空 `ADMIN_PASSWORD`。登录密码由数据库存储，恢复到空数据库时需要重新提供初始密码。
- 保存部署版本、非敏感配置和数据库备份。容器数据保存在 Compose 的 `meeting-data` 卷中。使用 `docker compose down` 停止服务可保留卷，带 `-v` 会删除卷。

## 数据库备份与恢复

以下脚本操作 Compose 持久化卷。备份通过 SQLite Backup API 生成一致快照，可在应用运行时进行。保存路径默认在仓库的 `backups/` 下，可明确指定一个新文件名。备份含账号和会议相关数据，限制目录权限并加密保存外部副本。备份数据库和 `MASTER_KEY` 分别保管，记录主密钥对应的备份版本。

| 操作 | Linux Bash | Windows PowerShell |
| --- | --- | --- |
| 启动本地源码 | `bash scripts/mathmeeting.sh start` | `powershell -File scripts/mathmeeting.ps1 start` |
| 构建部署 | `bash scripts/mathmeeting.sh deploy` | `powershell -File scripts/mathmeeting.ps1 deploy` |
| 更新当前检出版本 | `bash scripts/mathmeeting.sh update` | `powershell -File scripts/mathmeeting.ps1 update` |
| 生成备份 | `bash scripts/mathmeeting.sh backup` | `powershell -File scripts/mathmeeting.ps1 backup` |
| 恢复指定备份 | `bash scripts/mathmeeting.sh restore backups/selected.sqlite` | `powershell -File scripts/mathmeeting.ps1 restore backups/selected.sqlite` |
| 回滚镜像并恢复数据库 | `bash scripts/mathmeeting.sh rollback backups/pre-update-selected.sqlite` | `powershell -File scripts/mathmeeting.ps1 rollback backups/pre-update-selected.sqlite` |

备份路径以仓库根目录为基准。恢复会停止应用，检查 SQLite 文件后替换当前数据库，再启动应用并等待健康检查。恢复会丢弃备份时点之后的变动，先约定维护窗口并单独备份当前状态。首次迁移到新主机时，先配置原主密钥并构建应用，再执行恢复。验证用量、会议信息和加密应用配置后通过 HTTPS 重新接入。

仅安装 Docker 的 Linux 主机可直接执行下列步骤。使用新文件路径保存备份。

```bash
umask 077
mkdir -p backups
set -o noclobber
docker compose exec -T app node deploy/database.mjs backup > backups/manual.sqlite
```

Docker-only 恢复需要已构建镜像和目标配置。

```bash
docker compose stop app
docker compose run --rm --no-deps -T app node deploy/database.mjs restore < backups/manual.sqlite
docker compose up -d --no-build --wait app
```

如果数据库来自 Windows 或 Linux 上直接运行的 Node 进程，使用相同主密钥，并在本机运行 `node deploy/database.mjs backup` 或 `node deploy/database.mjs restore`。通过 `DATABASE_PATH` 指定目标数据库，二进制备份经标准输出或输入传递。Windows 使用支持原样二进制重定向的终端，例如 cmd；PowerShell 5.1 的普通重定向会转码。执行恢复前停止所有指向该数据库的应用进程。

## 更新与回滚

1. 选择并检出审核过的 Git 版本，阅读变更和迁移要求。
2. 在维护窗口运行 `update`。脚本保存 `pre-update-*.sqlite`，为更新前的镜像设置 `mathmeeting-<Compose 项目名>:rollback` 标签，再用当前检出的源代码构建启动。启用独立 Caddy 的部署可加 `--caddy`。
3. 记录更新前快照路径及部署版本。在 HTTPS 域名验证健康、登录、会议、WebSocket 和用量记录。
4. 若需回滚，选择此次更新生成的备份并运行 `rollback`。回滚恢复数据库、重新标记旧镜像并用该镜像启动。之后检出对应的 Git 版本，避免下一次构建带回故障版本。再次更新会替换回滚镜像标签，保留历史版本需另外存档相应镜像和数据库。

## RTC 账号更换和负责人交接

1. 由新的火山引擎应用所有人确认使用授权、额度和潜在费用，管理员在后台添加应用和对应 AppKey，核对每月免费额度、预警阈值及安全预算。
2. 为新负责人开设主持人账号并授予应用使用权限。先用小规模已授权会议验证，再把新应用设为默认并用于后续会议。
3. 进行中的会议继续绑定创建时的应用及其密钥版本。旧会议结束后停用不再使用的应用，清理旧主持人权限，并由应用所有人在云端撤销不再需要的凭证。
4. 交接部署记录、受控的管理员访问权限、受保护的备份和主密钥。主密钥用于解密已存储的 RTC 密钥，直接替换环境变量会使旧数据无法解密。

服务端和供应商能力的验证状态见 [RTC 可行性报告](RTC_FEASIBILITY.md)，计费估算与授权边界见 [计费说明](BILLING.md)。
