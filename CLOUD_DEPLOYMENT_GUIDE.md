# 云服务器部署、服务启停与操作指南（代号：交叉火力 2v2）

本文档详细介绍如何将本 **2v2 战术俯视角射击游戏**（Monorepo 架构：前端 Vite + Three.js，后端 Node.js 20Hz 权威 WebSocket 服务）完整部署至 Linux 云服务器，包括**环境准备、全量构建、后台进程守护、Nginx 静态托管与 WebSocket (`ws://` / `wss://`) 反向代理、日常启停运维及联机操作指南**。

---

## 零、 GitHub 一行命令全自动部署（推荐方式）

仓库内已内置 `.gitignore`、`ecosystem.config.cjs`、一键部署脚本 [`scripts/deploy.sh`](scripts/deploy.sh) 与 GitHub Actions 自动发布模板 [`.github/workflows/deploy.yml`](.github/workflows/deploy.yml)。把代码推到你自己的 GitHub 仓库后，在一台全新的 Ubuntu 云服务器上**只需执行一条命令**即可自动安装 Node 22 + Nginx + PM2 + Swap 并完成拉取、编译、上线：

```bash
curl -fsSL https://raw.githubusercontent.com/<你的用户名>/<仓库名>/main/scripts/deploy.sh | sudo bash -s -- https://github.com/<你的用户名>/<仓库名>.git
```

- 之后更新代码，直接在服务器执行 `cd /opt/tactical-2v2 && sudo bash scripts/deploy.sh` 即可（脚本会自动保留已有的 HTTPS 证书配置）。
- 若在 GitHub 仓库 Secrets 中配置了 `SSH_HOST`、`SSH_USER`、`SSH_KEY`，并在 Variables 中开启 `ENABLE_AUTO_DEPLOY=true`，每次 `git push` 到 `main` 分支都会自动触发服务器更新上线。

---

## 一、 系统架构与端口规划

| 模块 | 构建产物 / 源码位置 | 监听端口 | 说明 |
| :--- | :--- | :--- | :--- |
| `@tactical/shared` | `packages/shared/dist/` | 无 | 前后端共享 2D 防穿模碰撞、视野剔除、战绩统计与网络协议 |
| `@tactical/server` | `packages/server/dist/index.js` | `127.0.0.1:8080` | 纯 2D 逻辑权威服务器（无 Three.js），提供 WebSocket、`/api/rooms` 大厅列表、`/health` 与 `/metrics` |
| `@tactical/client` | `packages/client/dist/` | `80` / `443` (由 Nginx 托管) | 含 Vite 分包 JS/CSS 以及 `public/assets/` 下 GLB 模型、贴图、漫画 UI 图标与真实 CC0 MP3 音效包 |

> **关键设计与较此前部署的差异对比**：
> - **不变部分**：部署拓扑仍为「Nginx (80/443) + PM2/systemd 单进程 Node (`127.0.0.1:8080`, `instances: 1` 严禁多核 cluster)」，浏览器仍通过 `ws(s)://<域名>/ws` 自动建连，外网无需开放 `8080`。
> - **新增变化（升级部署必看）**：
>   1. **Nginx 必须新增 `location /api/` 反代**：开始菜单已新增「公开房间列表」与「快速匹配空位」，客户端会请求 `/api/rooms`。若沿用旧版 Nginx 配置未转发 `/api/`，页面仍可进单机训练场或手填房号联机，但房间大厅列表会显示离线。
>   2. **新增 `dist/assets/audio/*.mp3` 实录音效包**：构建产物新增 18 个 CC0 MP3 音效文件（合计不足 100 KB），首屏并发预加载。需确认 Nginx `location /assets/` 正常代理并返回 `200`/`206`。
>   3. **新增 `/metrics` 观测接口**：除 `/health`（新增 `players` 在线人数返回）外，后端提供 Prometheus 格式的 `/metrics` 指标，建议在 Nginx 中限制仅本机/内网监测段访问。

> **关键设计**：客户端已内置 `resolveDefaultWsUrl()`（见 `packages/client/src/net/NetworkSession.ts`）：
> - 通过 `http://<公网IP>` 访问时，自动连接 `ws://<公网IP>/ws`
> - 通过 `https://<域名>` 访问时，自动连接 `wss://<域名>/ws`
> - 通过本地 Vite 开发服务器 (`:5173`) 访问时，自动连接 `ws://<主机名>:8080`
> 
> 因此在云服务器上配合 Nginx `/ws` 反向代理后，**无需对外网开放 `8080` 端口**，玩家点击「联机对战」即可直接加入，也不会触发浏览器的 HTTPS Mixed Content 拦截。

---

## 二、 云服务器硬件建议与防火墙设置

### 1. 服务器选型
- **最低配置**：`1 核 CPU / 1 GB 内存`（已通过 20 场并发 2v2 + 视野裁剪单核压测：均值 Tick 约 `1.54 ms`，单核 50ms 预算仅占 `3.08%`，Node RSS 约 `68.5 MB`）。
- **推荐系统**：`Ubuntu 22.04 LTS` / `Ubuntu 24.04 LTS` 或 `Debian 12`。
- **磁盘空间**：`20 GB` 以上（项目源码 + 依赖 + 静态资源合计约 200~300 MB）。

### 2. 云控制台安全组 & 系统防火墙
在阿里云 / 腾讯云 / AWS / 华为云控制台 **安全组规则** 中放行以下入站端口：
- **`22 / TCP`**：SSH 远程管理
- **`80 / TCP`**：HTTP 游戏网页与 `ws://` 入口
- **`443 / TCP`**：HTTPS 网页与 `wss://` 加密联机入口（强烈推荐配合域名使用，小游戏与移动端强制要求）

如服务器开启了 `ufw` 防火墙，执行：
```bash
sudo ufw allow 22/tcp
sudo ufw allow 80/tcp
sudo ufw allow 443/tcp
sudo ufw enable
sudo ufw status
```

---

## 三、 基础运行环境安装（Ubuntu / Debian）

登录云服务器后依次安装 **Node.js 22 LTS**、**Nginx**、**PM2**：

```bash
# 1. 更新软件包索引与基础工具
sudo apt update && sudo apt install -y curl git nginx

# 2. 安装 Node.js 22 LTS（也可使用 nvm）
curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
sudo apt install -y nodejs

# 验证版本（要求 Node >= 20）
node -v
npm -v

# 3. 全局安装 PM2 进程管理器（用于守护权威后端服务）
sudo npm install -g pm2
```

---

## 四、 上传源码并执行全量生产构建

### 1. 放置项目代码
推荐放置在 `/opt/tactical-2v2`（或 `/var/www/tactical-2v2`）：

```bash
# 若使用 Git 仓库部署：
sudo mkdir -p /opt/tactical-2v2
sudo chown -R $USER:$USER /opt/tactical-2v2
cd /opt/tactical-2v2
git clone <你的仓库地址> .

# 若使用本地 scp / rsync 上传（注意排除 node_modules 与 dist）：
# 在本地执行: scp -r ./tactical-2v2 root@<服务器IP>:/opt/tactical-2v2
```

### 2. 安装依赖与编译打包
```bash
cd /opt/tactical-2v2

# 安装 Monorepo 全部 workspace 依赖
npm install

# 全量编译 shared -> server -> client（会同时把 public/assets 拷贝至 packages/client/dist/assets）
npm run build

# 可选：运行类型检查、全量测试与 20 场单核性能压测确认环境健康
npm run typecheck
npm test
npm run bench
```

构建完成后检查关键产物是否存在：
- `packages/server/dist/index.js`（服务端启动入口）
- `packages/client/dist/index.html` 与 `packages/client/dist/assets/`（前端静态包及 `.glb`、`.jpg`、`.svg` 资源）

---

## 五、 开启并守护后端权威服务

> ⚠️ **重要架构约束（必须单进程模式）**：
> 当前版本房间状态与玩家坐标保存在内存 `RoomManager` 中。使用 PM2 启动时**必须使用 `fork` 单实例模式（`instances: 1`）**，严禁开启多核 `cluster` 模式，否则不同玩家的 WebSocket 会被分流到不同内存进程导致无法进入同一房间。

### 方式 A：使用 PM2 守护进程（推荐）

在 `/opt/tactical-2v2/` 下创建配置文件 `ecosystem.config.cjs`：

```bash
cat <<'EOF' > /opt/tactical-2v2/ecosystem.config.cjs
module.exports = {
  apps: [
    {
      name: 'tactical-server',
      cwd: '/opt/tactical-2v2',
      script: 'packages/server/dist/index.js',
      instances: 1,
      exec_mode: 'fork',
      autorestart: true,
      watch: false,
      max_memory_restart: '512M',
      env: {
        NODE_ENV: 'production',
        PORT: '8080',
      },
      out_file: '/var/log/tactical-server-out.log',
      error_file: '/var/log/tactical-server-err.log',
      time: true,
    },
  ],
};
EOF
```

启动并设置开机自启：
```bash
# 若写入 /var/log 需要权限，可先创建日志文件并赋权
sudo touch /var/log/tactical-server-out.log /var/log/tactical-server-err.log
sudo chown $USER:$USER /var/log/tactical-server-*.log

# 启动服务
cd /opt/tactical-2v2
pm2 start ecosystem.config.cjs

# 保存当前进程列表并生成系统开机自启脚本（按终端提示复制执行一条 sudo 命令）
pm2 save
pm2 startup
```

验证后端是否正常监听：
```bash
curl http://127.0.0.1:8080/health
# 正常返回: {"status":"ok","tickRate":20,"rooms":0}
```

### 方式 B：使用 Linux `systemd` 原生守护（无 PM2 依赖）

```bash
sudo tee /etc/systemd/system/tactical-server.service > /dev/null <<'EOF'
[Unit]
Description=Tactical 2v2 Authoritative Game Server
After=network.target

[Service]
Type=simple
User=www-data
WorkingDirectory=/opt/tactical-2v2
ExecStart=/usr/bin/node /opt/tactical-2v2/packages/server/dist/index.js
Restart=always
RestartSec=3
Environment=NODE_ENV=production
Environment=PORT=8080

[Install]
WantedBy=multi-user.target
EOF

sudo systemctl daemon-reload
sudo systemctl enable --now tactical-server
sudo systemctl status tactical-server
```

---

## 六、 配置 Nginx 静态托管、WebSocket 反代与 HTTPS/WSS

### 1. 编写 Nginx 站点配置

创建 `/etc/nginx/sites-available/tactical-2v2.conf`：

```nginx
map $http_upgrade $connection_upgrade {
    default upgrade;
    ''      close;
}

server {
    listen 80;
    server_name your-domain.com; # 若暂无域名可先填公网 IP 或 _

    root /opt/tactical-2v2/packages/client/dist;
    index index.html;

    # 开启文本、SVG 与 GLB 传输压缩（显著加快初次加载 3D 模型速度）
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

    # 1. WebSocket 反向代理入口（对应客户端默认 ws://<host>/ws 或 wss://<host>/ws）
    location /ws {
        proxy_pass http://127.0.0.1:8080;
        proxy_http_version 1.1;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection $connection_upgrade;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;

        # 延长长连接超时时间，避免对局中静默断开
        proxy_read_timeout 3600s;
        proxy_send_timeout 3600s;
    }

    # 2. 联机大厅 API 反向代理（新增：供开始菜单房间列表与快速匹配空位使用）
    location /api/ {
        proxy_pass http://127.0.0.1:8080;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    }

    # 3. 服务端健康探针与监控指标代理（/metrics 建议生产环境仅限内网 IP 访问）
    location = /health {
        proxy_pass http://127.0.0.1:8080/health;
        proxy_set_header Host $host;
    }

    location = /metrics {
        allow 127.0.0.1;
        deny all;
        proxy_pass http://127.0.0.1:8080/metrics;
    }

    # 4. Vite 哈希静态包、3D 模型/贴图与 MP3 音效强缓存
    location /assets/ {
        expires 7d;
        add_header Cache-Control "public, max-age=604800";
        try_files $uri =404;
    }

    # 5. 单页应用路由兜底
    location / {
        try_files $uri $uri/ /index.html;
    }
}
```

> 确保 `/etc/nginx/mime.types` 或站点中 Nginx 能正常提供 `.glb` / `.svg`：标准 Nginx `types` 已包含 `svg`，若未识别 `.glb` 默认作为 `application/octet-stream` 下发，`GLTFLoader` 均可正常解析。

启用站点并检查语法：
```bash
sudo ln -sf /etc/nginx/sites-available/tactical-2v2.conf /etc/nginx/sites-enabled/tactical-2v2.conf
sudo rm -f /etc/nginx/sites-enabled/default
sudo nginx -t
sudo systemctl reload nginx
```

此时用浏览器访问 `http://<你的云服务器公网IP>` 即可直接游玩和联机！

### 2. 开启 HTTPS 与 WSS 加密联机（强烈推荐，绑定域名后执行）

微信/抖音小游戏、iOS Safari 触屏及公网分享均要求 HTTPS / WSS 加密。使用 Let's Encrypt 免费证书一键配置：

```bash
# 安装 Certbot Nginx 插件
sudo apt install -y certbot python3-certbot-nginx

# 申请并自动修改 Nginx 配置启用 HTTPS (443) 与证书自动续期
sudo certbot --nginx -d your-domain.com

# 测试自动续期定时任务
sudo certbot renew --dry-run
```

完成后，用户访问 `https://your-domain.com`，客户端会自动切换为 `wss://your-domain.com/ws` 进行联机。

---

## 七、 日常运维启停与热更新操作手册

### 1. 常用运维命令速查

| 操作 | PM2 方式命令 | systemd 方式命令 |
| :--- | :--- | :--- |
| **启动后端服务** | `pm2 start /opt/tactical-2v2/ecosystem.config.cjs` | `sudo systemctl start tactical-server` |
| **停止后端服务** | `pm2 stop tactical-server` | `sudo systemctl stop tactical-server` |
| **重启后端服务** | `pm2 restart tactical-server` | `sudo systemctl restart tactical-server` |
| **查看实时日志** | `pm2 logs tactical-server --lines 100` | `sudo journalctl -u tactical-server -f` |
| **查看 CPU/内存** | `pm2 monit` | `sudo systemctl status tactical-server` |
| **重载 Nginx 配置** | `sudo nginx -t && sudo systemctl reload nginx` | `sudo nginx -t && sudo systemctl reload nginx` |
| **查看 Nginx 错误日志** | `sudo tail -f /var/log/nginx/error.log` | `sudo tail -f /var/log/nginx/error.log` |

### 2. 一键更新发布脚本 (`deploy.sh`)

后续代码迭代后，可在服务器运行以下发布脚本完成无忧更新：

```bash
#!/usr/bin/env bash
set -e

cd /opt/tactical-2v2
git pull --ff-only
npm install
npm run build

# 重启权威服务端并重载 Nginx
pm2 restart tactical-server
sudo nginx -t && sudo systemctl reload nginx

# 验证服务健康状态
sleep 1
curl -s http://127.0.0.1:8080/health
echo ""
echo "部署更新完成！"
```

---

## 八、 游戏实际操作与联机指南

### 1. 玩家访问与房间联机方式
1. **单机训练场（免连接直接试玩）**：直接打开 `https://your-domain.com/`，自带蓝方观察手 AI 与红方靶位 AI，可用于测试枪感与迫击炮+观察手协同。
2. **创建 / 加入多人联机房**：
   - **方法 1（HUD 弹窗）**：点击右上角 **「联机对战」**，默认 WebSocket 地址已自动填好（`wss://域名/ws` 或 `ws://IP/ws`），填写「房间号（如 `team-01`）」与「队员代号」后点击「连接并加入」。
   - **方法 2（URL 直连分享给好友）**：把以下链接发给队友或对手，打开即入同一房间：
     ```text
     https://your-domain.com/?mode=online&room=team-01&name=队员A&char=support&weapon=dmr
     ```
     可选 URL 参数：`char=vanguard | recon | support`，`weapon=assault_rifle | smg | dmr`。
3. **房主一键补齐 2v2 AI Bot**：首位进入房间的玩家为房主，右上角会出现 **「一键补齐2v2」**、`+蓝AI`、`+红AI` 按钮；若玩家中途断线，服务端自动由 AI 接管，玩家刷新重连后可无损拿回控制权。
4. **双地图切换**：房主或单机模式下可在左上角点击 **「地图: 货运枢纽」** 或 **「地图: 炼油前哨」** 实时切换对称战术地图。

### 2. PC 键鼠操作说明
- `W A S D`：八向移动
- `鼠标指针`：瞄准方向 / 迫击炮地面红圈落点指示
- `鼠标左键`：开火（迫击炮瞄准状态下点击即发射）
- `1 / 2 / 3`：切换枪械（AR-47 突击步枪 / VX-9 冲锋枪 / SR-7 精确射手步枪）
- `F1 / F2 / F3`：切换兵种（突击先锋 / 侦察观察手 / 火力支援）
- `Q`：兵种主战术技能
  - **火力支援**：在原地部署迫击炮阵地；站在操炮圈内再次按 `Q` 进入炮击选点模式（远离炮台时按 `Q` 可重部署迁移）
  - **侦察观察手**：向指定位置发射激光报点标记（锁定敌人，全队共享！）
  - **突击先锋**：投掷战术烟雾弹（阻断敌方 2D 视野射线，遮蔽掩护抢点）
- `F`：火力支援在操炮圈内时，**一键校准己方观察手报点**直接开炮越墙轰炸
- `G`：收起已部署的迫击炮阵地并缩短冷却以转移阵地
- `E`：兵种副协同技能（支援兵架设便携钢板防弹掩体 / 观察手投掷大范围扫描信标 / 突击兵前线报点）
- `R`：手动换弹 | `Space`：战术翻滚闪避（可躲避迫击炮红圈轰炸）

### 3. 手机触屏操作说明
- 游戏会自动检测触屏设备（也可在右上角点击「触屏UI」强制体验）：
  - **左半屏**：动态虚拟摇杆移动
  - **右半屏**：拖拽精准瞄射，短按快速自动锁定最近可见敌人
  - **迫击炮按钮**：点击架设阵地后，**按住按钮并拖拽屏幕上的红色准星选择落点，松手立即发射**；己方观察手报点就绪时左侧会亮起绿色「校准报点」快捷开炮键。

---

## 九、 常见故障排查

1. **WebSocket 连不上（浏览器报 502 / 1006 错误）**
   - 检查后端是否运行：`curl http://127.0.0.1:8080/health`
   - 检查端口占用：`sudo ss -tlnp | grep 8080`
   - 检查 Nginx `/ws` 是否配置了 `proxy_http_version 1.1;` 以及 `Upgrade`、`Connection` 请求头。
2. **HTTPS 页面下联机失败（Mixed Content Blocked）**
   - 确认连接框中的地址为 `wss://你的域名/ws`，而不是 `ws://你的域名:8080`；不要使用未配置 SSL 的 IP `ws://` 连入 `https://` 页面。
3. **3D 模型或贴图加载空白（报 404）**
   - 确认构建时 `npm run build` 已在根目录执行，且 `/opt/tactical-2v2/packages/client/dist/assets/models/characters/Soldier.glb` 等文件存在、Nginx `root` 路径精确指向 `packages/client/dist`。
4. **微信 / 抖音小游戏迁移提醒**
   - 在 `packages/client/src/main.ts` 将 `WebPlatformAdapter` 替换为已实现好的 [`MiniGamePlatformAdapter`](packages/client/src/platform/MiniGamePlatformAdapter.ts)，并在小游戏后台将你的 `https://your-domain.com` 与 `wss://your-domain.com` 加入合法 request / socket 域名白名单，同时把 `/assets/` 静态资源托管至同一 CDN 即可。
