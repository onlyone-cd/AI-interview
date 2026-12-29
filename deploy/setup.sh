#!/usr/bin/env bash
# 一次性把机器配好：Node 服务 + Nginx 反代 + 自签证书。
# 跑之前确认：/opt/ai-interview 下已有代码，/etc/ai-interview.env 里已写好 Key 与 ADMIN_PASSWORD。
set -e

export DEBIAN_FRONTEND=noninteractive
apt-get update -qq
apt-get install -y nginx >/dev/null

mkdir -p /etc/nginx/certs
if [ ! -f /etc/nginx/certs/ai.crt ]; then
  openssl req -x509 -newkey rsa:2048 -nodes \
    -keyout /etc/nginx/certs/ai.key -out /etc/nginx/certs/ai.crt \
    -days 825 -subj "/CN=120.24.172.139" \
    -addext "subjectAltName=IP:120.24.172.139" >/dev/null 2>&1
fi
chmod 600 /etc/nginx/certs/ai.key

if [ ! -f /etc/ai-interview.env ]; then
  echo "缺少 /etc/ai-interview.env，先按 .env.example 写好再跑本脚本"
  exit 1
fi
if ! grep -q '^ADMIN_PASSWORD=' /etc/ai-interview.env; then
  echo "警告：/etc/ai-interview.env 没有 ADMIN_PASSWORD，将使用默认初始口令，上线前必须改"
fi
chmod 600 /etc/ai-interview.env
chown root:root /etc/ai-interview.env

install -m 644 /opt/ai-interview/ai-interview.service /etc/systemd/system/ai-interview.service
systemctl daemon-reload
systemctl enable ai-interview >/dev/null 2>&1
systemctl restart ai-interview
sleep 2
echo "服务状态: $(systemctl is-active ai-interview)"

install -m 644 /opt/ai-interview/nginx-ai-interview.conf /etc/nginx/sites-available/ai-interview
# 已签发的公网 IP 证书优先，重复运行初始化脚本时保留自动续期所用的证书路径。
if [ -s /etc/letsencrypt/live/ai-interview-ip/fullchain.pem ] && [ -s /etc/letsencrypt/live/ai-interview-ip/privkey.pem ]; then
  sed -i 's|/etc/nginx/certs/ai.crt|/etc/letsencrypt/live/ai-interview-ip/fullchain.pem|;s|/etc/nginx/certs/ai.key|/etc/letsencrypt/live/ai-interview-ip/privkey.pem|' /etc/nginx/sites-available/ai-interview
fi
ln -sf /etc/nginx/sites-available/ai-interview /etc/nginx/sites-enabled/ai-interview
rm -f /etc/nginx/sites-enabled/default
nginx -t 2>&1 | tail -2
systemctl reload nginx

echo "=== 本机自检 ==="
curl -s -m 5 -o /dev/null -w "后端直连  /                  -> %{http_code}（200 为正常）\n" http://127.0.0.1:3000/
curl -sk -m 5 -o /dev/null -w "HTTPS      /admin            -> %{http_code}（200 为正常）\n" https://127.0.0.1/admin
curl -sk -m 5 -o /dev/null -w "HTTPS      /candidate        -> %{http_code}（200 为正常）\n" https://127.0.0.1/candidate
curl -sk -m 5 -o /dev/null -w "HTTPS      /api/capabilities -> %{http_code}（200 为正常）\n" https://127.0.0.1/api/capabilities
curl -sk -m 5 -o /dev/null -w "HTTPS      未登录访问后台接口 -> %{http_code}（401 为正常）\n" https://127.0.0.1/api/admin/jobs
echo "=== 监听端口 ==="
ss -lntp | grep -E ':(80|443|3000) ' | awk '{print $4, $6}'
