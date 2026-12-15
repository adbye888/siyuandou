# 敬杰振林抖音直播中控辅助助手 · Linux 宝塔服务器部署指南

云端后端 (`@douyin-assistant/cloud-server`) **纯 Node.js + `ws` 实现，不依赖任何 C++ 原生编译包（无 SQLite/gyp 依赖）**，在 Linux 宝塔面板上传即可稳定运行。

---

## 一、环境要求

- 服务器系统：CentOS / Ubuntu / Debian（Linux 宝塔面板 7.x / 8.x / 9.x）
- Node.js：**Node 18 / 20 / 22**（推荐宝塔「软件商店 -> Node版本管理器」安装 Node 22 + pnpm）
- 放行端口：默认 `3900`（如果使用 Nginx 绑定域名反代并开启 HTTPS，外部只需 80/443，内部走 `127.0.0.1:3900`）

---

## 二、方式 A：宝塔「Node 项目管理器」部署（最推荐）

1. 在宝塔 SSH 终端中从 GitHub 仓库拉取项目代码到站点根目录，例如 `/www/wwwroot/siyuandou`：
   ```bash
   cd /www/wwwroot
   git clone https://github.com/adbye888/siyuandou.git
   cd /www/wwwroot/siyuandou
   ```
2. 确认已通过宝塔 Node 版本管理器安装 Node 20/22，然后安装 `pnpm` 并构建云端服务与后台：
   ```bash
   npm install -g pnpm
   pnpm install --frozen-lockfile || pnpm install
   pnpm build:shared && pnpm build:cloud-admin && pnpm build:cloud-server
   ```
   > 也可以直接运行一键脚本：`bash deploy/baota/start-cloud.sh`
3. 在宝塔面板左侧进入 **网站 -> Node项目 -> 添加Node项目**：
   - **项目目录**：`/www/wwwroot/siyuandou`
   - **启动选项**：自定义启动命令 -> `node apps/cloud-server/dist/index.js`
   - **项目端口**：`3900`
   - **环境变量**（可选，推荐设置）：
     - `HOST=0.0.0.0`
     - `PORT=3900`
     - `CLOUD_DATA_DIR=/www/wwwroot/siyuandou/cloud-data`
     - `ADMIN_PASSWORD=你设置的强密码`（仅首次生成管理员账号时生效）
4. 到宝塔「安全 -> 防火墙」及云服务器厂商安全组放行 `3900` 端口（若使用域名反代则放行 `80/443`）。

---

## 三、方式 B：宝塔绑定域名 + HTTPS + WebSocket 反向代理（强烈推荐）

绑定域名后员工端可使用 `https://你的域名`（WebSocket 自动走 `wss://`），并方便管理员在手机/电脑随时打开老板后台：

1. 在宝塔创建站点或直接为上述 Node 项目绑定域名（如 `zk.yourdomain.com`）。
2. 在站点设置中申请 **Let's Encrypt 免费 SSL 证书** 并开启强制 HTTPS。
3. 修改站点的 **配置文件 / 反向代理**，确保包含 `/ws/` 的 `Upgrade` 升级头与 `3600s` 超时（参考 `deploy/baota/nginx-vhost.conf.example`）：
   ```nginx
   location /ws/ {
       proxy_pass http://127.0.0.1:3900;
       proxy_http_version 1.1;
       proxy_set_header Upgrade $http_upgrade;
       proxy_set_header Connection "upgrade";
       proxy_set_header Host $host;
       proxy_read_timeout 3600s;
       proxy_send_timeout 3600s;
   }
   ```

---

## 四、首次登录与团队初始化步骤

1. 浏览器访问 `http://你的服务器IP:3900` 或 `https://你的域名`。
2. 使用默认老板账号登录：
   - 账号：`admin`
   - 初始密码：`jjzl123456`
   - 登录后弹窗会提示立即修改管理员密码。
3. 在 **员工账号管理** 页为每位中控新建账号，绑定**员工真实姓名**（如：`小李`、`小王`）与默认店铺。
4. 在 **远程配置与提示词下发** 页配置好 AI 平台接口 / Key / 提示词 / 话术库，点击 **保存并立即远程下发**。
5. **员工端打开即自动登录**：
   - 员工在本地工作台「设置 -> 团队云端与登录」或 Chrome 扩展侧边栏/悬浮窗填入云端地址（`https://你的域名` 或 `http://IP:3900`）与员工账号密码登录一次（勾选「自动登录」）。
   - 之后每次打开插件/工作台都会自动免密验证登录、自动拉取最新远程配置，并把每场直播的暖场/答疑数量、响应速度实时上报给老板后台！

---

## 五、数据持久化与备份

所有云端数据均保存在 `CLOUD_DATA_DIR`（默认 `cloud-data/`）下，定期备份该目录即可完整迁移：
- `users.json`：员工与管理员账号（密码采用 `scrypt` 随机盐哈希存储）
- `team-config.json`：团队全局提示词、AI 接口、话术/知识库/多店档案与考核阈值
- `user-overrides.json`：针对单个员工的独立远程配置覆盖
- `events/events-YYYY-MM-DD.jsonl`：按天归档的中控操作与考核明细流水

---

## 六、方式 C：宝塔 Docker 部署（备选）

如果服务器安装了宝塔 Docker 管理器，进入 `deploy/baota/` 直接执行：
```bash
docker compose up -d --build
```
即可在 `3900` 端口运行并将数据持久化到 `../../cloud-data`。

---

## 七、后续代码拉取与升级更新

当 GitHub 仓库有新版本提交时，在服务器 SSH 中执行以下命令即可更新（`cloud-data/` 已加入 `.gitignore`，员工账号、团队配置与考核流水数据会自动保留，不会被覆盖）：

```bash
cd /www/wwwroot/siyuandou
git pull origin main
pnpm install --frozen-lockfile || pnpm install
pnpm build:shared && pnpm build:cloud-admin && pnpm build:cloud-server
```

构建完成后，在宝塔 **网站 -> Node项目** 中点击该项目右侧的 **重启**（或执行 `pm2 restart jjzl-douyin-cloud`）即可生效。
