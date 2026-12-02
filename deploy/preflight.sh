#!/usr/bin/env bash
set -eu

printf '=== 系统与架构 ===\n'
uname -srm
if [[ -r /etc/os-release ]]; then
  awk -F= '$1 == "PRETTY_NAME" {print $2}' /etc/os-release
fi

printf '\n=== 正在监听的 TCP/UDP 端口 ===\n'
if command -v ss >/dev/null; then
  ss -H -lntup
else
  printf '找不到 ss，请手动核对监听端口。\n'
fi

printf '\n=== Docker 与运行中的容器 ===\n'
if command -v docker >/dev/null; then
  docker compose version || true
  docker ps --format 'table {{.Names}}\t{{.Ports}}' || true
fi

printf '\n=== 已知反向代理与转发服务 ===\n'
if command -v systemctl >/dev/null; then
  systemctl list-units --all --type=service 'caddy*' 'nginx*' 'apache2*' 'traefik*' 'realm*' 'sing-box*' --no-pager || true
fi

printf '\n=== 活动防火墙规则（可读取时） ===\n'
if command -v nft >/dev/null; then
  if ! nft list ruleset; then
    printf '当前权限无法读取 nftables，请管理员复核。\n'
  fi
fi
if command -v iptables >/dev/null; then
  if ! iptables -S; then
    printf '当前权限无法读取 iptables，请管理员复核。\n'
  fi
fi

printf '\n如已使用 80/443，默认只部署应用并通过现有代理接入；同时核对应用的回环端口是否空闲。\n'
