#!/usr/bin/env bash
set -euo pipefail

# 代号：交叉火力 2v2 —— 云服务器一键拉取、安装环境与全自动部署脚本（支持 Ubuntu 22.04 / 24.04）
#
# 全新服务器一行命令部署示例：
#   curl -fsSL https://raw.githubusercontent.com/<你的用户名>/<仓库名>/main/scripts/deploy.sh | sudo bash -s -- https://github.com/<你的用户名>/<仓库名>.git
#
# 自定义端口（例如大陆未备案机房先用 8888 测试）或绑定域名：
#   curl -fsSL https://raw.githubusercontent.com/<你的用户名>/<仓库名>/main/scripts/deploy.sh | sudo PORT_HTTP=8888 DOMAIN=game.example.com bash -s -- https://github.com/<你的用户名>/<仓库名>.git
#
# 已克隆在本地后的热更新：
#   cd /opt/tactical-2v2 && sudo bash scripts/deploy.sh

REPO_URL="${1:-${REPO_URL:-}}"
APP_DIR="${APP_DIR:-/opt/tactical-2v2}"
BRANCH="${BRANCH:-}"
DOMAIN="${DOMAIN:-_}"
PORT_HTTP="${PORT_HTTP:-80}"
SERVER_PORT="${SERVER_PORT:-8080}"
NGINX_CONF="/etc/nginx/sites-available/tactical-2v2.conf"

if [[ "$(id -u)" -ne 0 ]]; then
  echo "[错误] 请使用 root 或 sudo 运行此部署脚本！"
  exit 1
fi

echo "=== [1/6] 检查系统内存与 Swap（低配 2G 机型自动保护构建）==="
TOTAL_MEM_MB=$(awk '/MemTotal/ {printf "%d", $2/1024}' /proc/meminfo)
if [[ "${TOTAL_MEM_MB}" -lt 2600 ]] && ! swapon --show | grep -q '/swapfile'; then
  if [[ ! -f /swapfile ]]; then
    echo "检测到物理内存 ${TOTAL_MEM_MB}MB，正在创建 2G /swapfile..."
    fallocate -l 2G /swapfile || dd if=/dev/zero of=/swapfile bs=1M count=2048
    chmod 600 /swapfile
    mkswap /swapfile
  fi
  swapon /swapfile || true
  grep -q '/swapfile' /etc/fstab || echo '/swapfile none swap sw 0 0' >> /etc/fstab
fi

echo "=== [2/6] 安装基础依赖（Git / Nginx / Node.js 22 / PM2）==="
export DEBIAN_FRONTEND=noninteractive
apt-get update -qq
apt-get install -y -qq curl git nginx ca-certificates

NEED_NODE=0
if ! command -v node >/dev/null 2>&1; then
  NEED_NODE=1
else
  NODE_MAJOR=$(node -v | sed 's/^v\([0-9]*\).*/\1/')
  if [[ "${NODE_MAJOR}" -lt 20 ]]; then
    NEED_NODE=1
  fi
fi

if [[ "${NEED_NODE}" -eq 1 ]]; then
  echo "正在安装 Node.js 22 LTS..."
  curl -fsSL https://deb.nodesource.com/setup_22.x | bash -
  apt-get install -y -qq nodejs
fi

if ! command -v pm2 >/dev/null 2>&1; then
  echo "正在全局安装 PM2..."
  npm install -g pm2
fi

echo "=== [3/6] 拉取或更新源码 (${APP_DIR}) ==="
if [[ -d "${APP_DIR}/.git" ]]; then
  cd "${APP_DIR}"
  if [[ -n "${BRANCH}" ]]; then
    git fetch origin "${BRANCH}"
    git checkout "${BRANCH}"
    git pull --ff-only origin "${BRANCH}"
  else
    git pull --ff-only
  fi
else
  if [[ -z "${REPO_URL}" ]]; then
    SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
    MAYBE_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"
    if [[ -f "${MAYBE_ROOT}/package.json" ]]; then
      APP_DIR="${MAYBE_ROOT}"
      cd "${APP_DIR}"
    else
      echo "[错误] 首次全新部署必须传入 GitHub 仓库地址！例如："
      echo "  sudo bash deploy.sh https://github.com/<你的用户名>/<仓库名>.git"
      exit 1
    fi
  else
    mkdir -p "$(dirname "${APP_DIR}")"
    if [[ -n "${BRANCH}" ]]; then
      git clone -b "${BRANCH}" "${REPO_URL}" "${APP_DIR}"
    else
      git clone "${REPO_URL}" "${APP_DIR}"
    fi
    cd "${APP_DIR}"
  fi
fi

echo "=== [4/6] 安装依赖并全量构建前后端与静态资源 ==="
npm install
npm run build

echo "=== [5/6] 启动 PM2 单进程权威游戏服务 (PORT=${SERVER_PORT}) ==="
PORT="${SERVER_PORT}" pm2 startOrRestart "${APP_DIR}/ecosystem.config.cjs" --update-env
pm2 save
pm2 startup systemd -u root --hp /root >/dev/null 2>&1 || true

echo "=== [6/6] 配置并重载 Nginx（静态托管 + /ws + /api/ + /health）==="
if [[ -f "${NGINX_CONF}" ]] && grep -q "ssl_certificate" "${NGINX_CONF}"; then
  echo "检测到已配置 HTTPS/SSL 证书，保留现有 ${NGINX_CONF} 并仅刷新文件缓存..."
else
  cat > "${NGINX_CONF}" <<EOF
map \$http_upgrade \$connection_upgrade {
    default upgrade;
    ''      close;
}

server {
    listen ${PORT_HTTP};
    server_name ${DOMAIN};

    root ${APP_DIR}/packages/client/dist;
    index index.html;

    gzip on;
    gzip_vary on;
    gzip_min_length 1024;
    gzip_types
        text/plain
        text/css
        application/javascript
        application/json
        image/svg+xml
        model/gltf-binary
        application/octet-stream;

    location /ws {
        proxy_pass http://127.0.0.1:${SERVER_PORT};
        proxy_http_version 1.1;
        proxy_set_header Upgrade \$http_upgrade;
        proxy_set_header Connection \$connection_upgrade;
        proxy_set_header Host \$host;
        proxy_set_header X-Real-IP \$remote_addr;
        proxy_set_header X-Forwarded-For \$proxy_add_x_forwarded_for;
        proxy_read_timeout 3600s;
        proxy_send_timeout 3600s;
    }

    location /api/ {
        proxy_pass http://127.0.0.1:${SERVER_PORT};
        proxy_set_header Host \$host;
        proxy_set_header X-Real-IP \$remote_addr;
        proxy_set_header X-Forwarded-For \$proxy_add_x_forwarded_for;
    }

    location = /health {
        proxy_pass http://127.0.0.1:${SERVER_PORT}/health;
        proxy_set_header Host \$host;
    }

    location = /metrics {
        allow 127.0.0.1;
        deny all;
        proxy_pass http://127.0.0.1:${SERVER_PORT}/metrics;
    }

    location /assets/ {
        expires 7d;
        add_header Cache-Control "public, max-age=604800";
        try_files \$uri =404;
    }

    location / {
        try_files \$uri \$uri/ /index.html;
    }
}
EOF
fi

ln -sf "${NGINX_CONF}" /etc/nginx/sites-enabled/tactical-2v2.conf
rm -f /etc/nginx/sites-enabled/default
nginx -t
systemctl enable nginx >/dev/null 2>&1 || true
systemctl reload nginx

sleep 1
echo "=== 部署校验结果 ==="
curl -fsS "http://127.0.0.1:${SERVER_PORT}/health"
echo ""
PUBLIC_IP=$(curl -fsS --max-time 3 https://checkip.amazonaws.com 2>/dev/null || echo "<服务器公网IP>")
if [[ "${PORT_HTTP}" == "80" ]]; then
  echo "🎉 部署完成！请打开浏览器访问: http://${PUBLIC_IP}/"
else
  echo "🎉 部署完成！请打开浏览器访问: http://${PUBLIC_IP}:${PORT_HTTP}/"
fi
echo "提示：如已绑定域名，可执行 sudo certbot --nginx -d <你的域名> 一键开启 HTTPS + WSS。"
