# 古字真迹审美调研平台（pick-platform）

基于 `E:\software development\pick\app\cache\img` 已下载的 5 万+ 古字真迹图片构建的调研平台。  
技术栈：**Electron + Vue 3 + Vite + Node(Express) + SQLite(node:sqlite，单文件零依赖)**。支持 Web/桌面 Electron/手机端（响应式+PWA，可再用 Capacitor 打包 APK）。**未包含任何服务器密码/密钥。**

## 已实现（M1-M3 本地可运行）
- 注册/登录：姓名、昵称（唯一登录）、密码、年龄（自动派生年龄段）、人群类型；JWT 鉴权。
- 选字调研：按字展示候选真迹图（书体/作者/朝代/来源），单击选择/取消；**不做最低张数限制**，可点“本字没有好看的/跳过”并计入有效作答；断点续选（下次从未完成字继续）。
- 快捷操作：单击选图、Enter 确认下一字、N 跳过本字、数字键 1-9 快选、书体筛选、双击/点开大图预览、进度条、移动端大按钮与响应式布局。
- 管理后台 `/admin`：总览、用户列表、选票明细筛选、书体/朝代/人群×书体/年龄段×书体统计、Top 图片、CSV 导出。
- 图片服务：直接静态服务现有 `app/cache/img`（不复制），导入脚本解析文件名 `{字}-{书体}-{作者}-{朝代}-{来源}.png` 入库。
- 部署模板：`deploy/docker-compose.yml` + `deploy/nginx.conf` + `server/Dockerfile`（稍后部署用）。

## 目录
```
platform/
  server/         Node API + 导入脚本 + SQLite(./data/app.db)
  web/            Vue3 前端（/ 选字端，/admin 管理后台）
  electron/       Electron 桌面壳
  deploy/         docker-compose / nginx / .env.example
```

## 本地运行（Windows）
1. 安装依赖（已装过可跳过）：
   - `cd platform/server && npm install`
   - `cd platform/web && npm install`
2. 配置环境：复制 `deploy/.env.example` 为 `server/.env`，按需修改（默认可直接跑）。
3. 导入图片元数据（首次/图片更新时执行）：
   - `cd platform/server && npm run import`
   - 默认读取 `../../app/cache/img`（即现有 pick 项目图片），生成 `server/data/app.db`。
4. 构建前端：`cd platform/web && npm run build`
5. 启动服务：`cd platform/server && npm start`  → 打开 http://localhost:3000
   - 开发模式：`npm run dev`（server）+ `npm run dev`（web，5173 代理到 3000）
6. 管理后台：http://localhost:3000/admin  （默认 admin / admin123456，见 `.env`，上线务必修改）

## Electron（桌面）
- 开发：先启动 web dev（5173），再 `npm run electron:dev`（需本机安装 electron：`npm i -D electron` 在 platform 或 electron 目录）。
- 生产：先 `npm run build:web`，再用 electron-builder 打包（后续按需补充）。

## 手机端 / APK
- PWA：Web 端响应式 + `manifest.webmanifest`，手机浏览器可“添加到主屏幕”。
- 安卓 APK：建议使用 Capacitor 包装 `web/dist`（后续执行：`npm i -D @capacitor/core @capacitor/cli @capacitor/android && npx cap init && npx cap add android && npx cap copy`），本仓库已按同源 API 结构预留。

## 远程部署（稍后）
- 目标机安装 docker + docker-compose；同步 `platform/` 与 `app/cache/img/`；配置 `.env`（强随机 JWT_SECRET、管理员密码、Postgres 密码）。
- `cd platform/deploy && docker compose up -d --build`。
- **安全**：不要在仓库提交任何密码；部署后立即改服 务器密码并改 SSH 密钥登录、禁用密码登录；管理员密码/JWT 必须修改。

## 数据说明
- 默认字库范围：当前有图片覆盖的 **1503** 字、**50303** 张图（以导入结果为准）。
- 选图规则：不强制最少张数；“本字没有好看的”会记录为 `skipped_none`（有效作答），与未作答区分。
- 导出：后台可导出 CSV（含用户分群字段与图片元信息）。
