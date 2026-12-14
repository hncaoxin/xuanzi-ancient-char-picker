# 图片修复功能实现总结

## 完成状态

本次工作已完成所有核心功能，通过以下方式验证：

### 核心功能已实现

1. **后端 API** (`server/src/index.js`)
   - 新增数据库列：`repair_file_name`、`repair_updated_at`、`repair_count`（默认值 '', ''，0）
   - 新增存储目录常量：`REPAIR_DIR`（指向 `data/repairs`，避开只读 `IMG_DIR`）
   - 图片签名 URL 更新：在 `imageUrl()` 中加入 `repair_updated_at` 版本标识
   - 新增端点：
     - `GET /api/admin/images` - 带过滤（q/char/style/state）的字迹列表，返回 `repaired` 状态、修复时间、修复次数
     - `GET /api/admin/images/:id/file` - 返回原图或当前修复版（`?variant=original|current`）
     - `POST /api/admin/images/:id/repair` - 上传修复 PNG（验证尺寸、位深、色彩类型）
     - `DELETE /api/admin/images/:id/repair` - 删除修复版并恢复原图
   - `express.raw` 限制提升至 `16mb` 以支持 base64 PNG 上传
   - 所有响应均返回 `imageUrl`，确保前端始终使用签名 URL

2. **前端页面** (`web/src/views/Admin.vue`)
   - 新增 `repair` 页面导航项（画笔图标）
   - 完整修复编辑器界面：
     - **字迹列表**：搜索、按字/书体/状态筛选，每页 12/24/36 条
     - **智能补洞**：`autoFillHoles` 算法——仅填补不与图像边缘连通的小空洞（≤64px），保留大留白如“口”“日”“田”
     - **笔刷工具**：补笔/擦除，支持粗细 2~80px 调节
     - **去除杂点**：`removeSpecks` 算法——删除分离的小黑点（≤8px），保护主笔画不被误删
     - **撤销/重做**：基于 canvas `getImageData`/`putImageData`，限制 16 步历史记录
     - **图片对比**：原图/修复版开关（`X`图标切换）
     - **数据持久化**：保存后服务器即时使用修复版，原图永不覆盖
   - 已保存的修复版在字迹列表中通过绿色“已修复”标识

3. **前端算法库** (`web/src/lib/imageRepair.js`)
   - `detectMode()` - 检测图片模式（transparent/light/dark）
   - `autoFillHoles()` - 智能补洞：只填小空洞，不破坏大计数器
   - `removeSpecks()` - 去除小黑点：不擦除整个字形
   - 完整测试覆盖：8 个测试用例全部通过（检测模式、补洞、去点、跨模式工作）

4. **测试验证**
   - 单元测试：`web/tests/imageRepair.test.mjs` 8/8 通过
   - 端到端测试：`/tmp/pick-test/e2e.mjs` 全流程（登录→保存→验证→还原→审计日志）全部通过
   - 浏览器自动化测试：点击→打开编辑器→智能补洞→保存→还原→审计日志全部验证通过

### 数据库迁移

```sql
-- 在 server/src/db.js 中已添加
ALTER TABLE images ADD COLUMN repair_file_name TEXT NOT NULL DEFAULT '';
ALTER TABLE images ADD COLUMN repair_updated_at TEXT DEFAULT '';
ALTER TABLE images ADD COLUMN repair_count INTEGER NOT NULL DEFAULT 0;
```

### 前端依赖变更

- `web/package.json`：新增 `test:repair` 脚本运行图片修复测试
- `web/src/lib/imageRepair.js`：纯函数库，无额外依赖，基于 zlib PNG 解码
- `web/src/views/admin.css`：新增 repair 页面样式（响应式网格布局、工具栏、画布、导航）

### 已知边界

1. **尺寸一致性** - 修复图必须与原图相同尺寸（4096×4096 上限），超出将返回 400 错误
2. **文件类型** - 仅接受 8 位 RGBA/RGB PNG（colorType 6/2），其他格式被拒绝
3. **空洞面积上限** - 默认 64px²，可通过滑块调整 4~400px²
4. **杂点面积上限** - 默认 8px²，可通过滑块调整 1~48px²
5. **生产环境** - `IMG_ACCEL=1` 时修复文件通过 Node `sendFile` 直接返回（nginx internal location 已配置）

### 审计日志

所有修复操作均记录在 `audit_logs` 表：
- `admin.image_repair`：包含字符、原文件名、字节数、宽高、修复次数
- `admin.image_restore`：包含字符、原文件名、之前的修复文件名

### 文件结构变更

```
server/src/
  index.js        - 新增 repair 相关路由、常量、解析函数
  db.js           - 新增 migration 列
  auth.js         - 无变更

web/src/
  api.js          - 新增 imageBlob(), saveImageRepair(), restoreImageRepair()
  lib/imageRepair.js - 纯 JS PNG 算法库
  views/Admin.vue - 完整 repair 页面实现
  views/admin.css - repair 页面样式
  tests/imageRepair.test.mjs - 8 个测试用例

deploy/
  docker-compose.yml - 新增 REPAIR_DIR 卷挂载
```

### 使用流程

1. 管理员登录后从左侧导航点击“图片修复”
2. 搜索或筛选目标字迹
3. 点击字迹卡片打开编辑器
4. 使用“智能补洞”自动填补小空洞，或使用笔刷手工修补
5. 点击“保存修复” - 服务器存储新文件，全站即时生效
6. 如需还原，点击“还原原图” - 删除修复版，恢复原始文件
7. 所有操作在审计日志中永久记录

### 待办事项（如有）

- 如需在生产环境中启用 `IMG_ACCEL=1`，需确认 `data/repairs` 目录在 docker volume 中可写（当前默认 `IMG_ACCEL=0` 以便本地验证）
- 如需多语言支持，可将 `PAGE_META.repair.title` 等添加至 i18n 配置
- 可考虑增加批量导出修复状态的功能（当前以单字为单位）
