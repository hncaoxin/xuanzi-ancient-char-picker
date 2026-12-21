# 设计文档：字库修复全面矢量化（放大/一键修复即转矢量，修复库只存矢量）

日期：2026-12-20
状态：待用户批准

## 1. 意图与原因

当前「字库修复」是「位图为主 + 可选矢量轮廓」的双轨制：放大只改像素且会让旧曲线失效，一键修复虽生成曲线但底层仍是位图 canvas，保存时先写 PNG 再附带写 SVG，选字端展示 PNG 修复图。

用户要求把工作流彻底改为**矢量单一轨制**：放大与一键修复后直接进入矢量编辑，后续只做矢量编辑，修复库只存矢量 SVG，选字端也展示 SVG。基础库原始字迹图片不作任何修改。

## 2. 已由用户拍板的决策（不再自行更改）

| 编号 | 决策 |
|---|---|
| D1 | 推翻「放大不自动生成曲线」：放大后自动生成曲线并进入矢量编辑模式 |
| D2 | 保留「放大」「一键修复」作为矢量生成入口；生成完成后仅开放曲线编辑，位图微调工具禁用/隐藏 |
| D3 | 新保存只写 SVG，不写 PNG；删除已有 398 个修复 PNG，**不备份** |
| D4 | 选字端 / 好字库展示改用 SVG，接受纯黑剪影（失去墨色浓淡与笔锋灰度） |

## 3. 目标

1. 执行「放大」后：自动从当前像素提取曲线，切换曲线工具，进入矢量编辑；不再需要手动点「生成曲线」。
2. 执行「一键修复」后：沿用已有自动曲线生成，并同样进入矢量编辑模式。
3. 矢量化后：灰度 / 反相 / 去背景 / 补笔 / 擦除 / 补洞 / 去杂等位图工具禁用或隐藏；「放大」「一键修复」「曲线」保留。
4. 保存：只向 `POST /api/admin/images/:id/vector` 写 SVG，不再向 `/repair` 写 PNG。
5. 展示：`/api/img/:id` 在存在矢量时返回 SVG；选字端 / 好字库无需改 URL 逻辑即可看到矢量结果。
6. 数据清理：清空全部 398 条 `repair_file_name` 等 PNG 字段，删除 `repair-*.png` 文件。
7. 基础库原图（`file_name`、`rel_path`、原始图片目录）绝不改动。

## 4. 非目标 / 反目标（做了即视为失败）

- 不修改基础库原图文件、不改动 `images.file_name` / `rel_path`、不触碰原始图片目录。
- 不引入任何 SVG 外部引用或脚本（保持 `repairVector.js` 白名单校验强度）。
- 不破坏现有登录、token、签名图片 URL、风控与审计机制。
- 不做「留着 PNG 当缓存」的折中——用户明确要单一矢量轨制。

## 5. 约束

- SVG 由本系统序列化器生成：仅 `<svg>` + `<path>`、`fill="#000"`、`fill-rule=evenodd`、`viewBox="0 0 W H"`，W/H 为修复后图像像素尺寸。
- 签名出图 URL 与风控保留；仅按 `repair_vector_name` 是否存在切换返回内容。
- 删除 398 个 PNG 不可逆，须在实测记录中留存前后计数与文件清单证据。

## 6. 技术实现要点

### 6.1 前端 `web/src/views/Admin.vue`

- `applyRepairStepResult` 的 `upscale` 分支：由 `invalidateCurves()` 改为基于放大后像素自动生成曲线（复用 `regenerateCurvesFromPixels` / 曲线提取），设置 `tool='curve'`、`vectorMode='vector'`，提示「放大完成，已生成矢量曲线，可直接编辑」。
- `runOneClickRepair`：在 `adoptGeneratedCurves` 后同样切到矢量编辑（`tool='curve'`、`vectorMode='vector'`）。
- `bitmapEditingDisabled`：改为「已矢量化（存在曲线笔划或矢量文本）时为 true」，使位图工具禁用；放大 / 一键修复 / 曲线仍可用。注意该 computed 目前恒为 `false`（约 640 行），是历史占位。
- `saveRepair`：移除 `adminApi.saveImageRepair(...)` PNG 调用；只调用 `adminApi.saveImageVector(...)`；状态提示改为「矢量已保存」；无曲线/矢量时给出「请先生成曲线」提示而不是写 PNG。
- `cancelCurves`：清理后应回到可重新生成状态；位图工具随之恢复可用。
- **撤销 / 重做（遗漏点）**：`captureRepairSnapshot()`（`Admin.vue:1127`）只存位图 image/crop/size/scale，**不含 vectorText / curves / vectorMode**；矢量态另有独立的 `vectorUndo` / `vectorRedo`（`captureVectorSnapshot`，`Admin.vue:1286` 附近）。纯矢量模式下撤销要覆盖「锚点调整 / 生成 / 取消 / 放大重建」，需明确两套撤销栈如何统一：建议保留两套并在 UI 上让「撤销」优先消费矢量栈，位图栈仅用于放大重建前的回退，避免撤销后出现位图与矢量不一致。此项是实现者需在编码时验证的交互细节。

### 6.2 服务端 `server/src/index.js`

- `POST /api/admin/images/:id/vector`：删除 `if (!row.repair_file_name) return bad('请先保存修复图片，再保存矢量图')` 前置约束，允许无 PNG 直接写 SVG。同时在该接口 `UPDATE images SET repair_updated_at=datetime('now')`，作为 `imageUrl` 的缓存版本号 `v`，确保选字端及时看到新矢量（否则浏览器缓存 300 秒旧图）。
- `GET /api/img/:id`：签名 / 风控 / 会话校验保留；出图逻辑改为当 `repair_vector_name` 存在时返回对应 SVG（`Content-Type: image/svg+xml`），否则回退原图。这样 `imageUrl()` 生成的 URL 不变，选字端 / 好字库 / 后台缩略图统一展示 SVG。
- **修复状态改造（关键，遗漏点）**：`index.js:615-616` 的 repaired / pending 筛选、`index.js:634` 与 `index.js:670` 的 `repaired` 字段，全部由 `repair_file_name` 改为 `repair_vector_name`。否则清理 PNG 后所有字迹永远显示「未修复」。
- **缩略图 MIME**：`index.js:339` 当前用 `IMG_MIME[ext]` 设 Content-Type，SVG 分支需显式设为 `image/svg+xml`。
- `POST /repair` 与 `DELETE /repair`：前端不再调用；服务端保留接口但不再写 PNG（按用户「只存矢量」语义停用 PNG 写入），DELETE 仍用于清空矢量。具体见「留给实现者的判断」。
- `validateRepairVector` 的宽高来源为请求头，与 PNG 无关，保持现状即可。

### 6.3 数据清理（生产，一次性）

- 对 398 条 `repair_file_name<>''` 记录：`UPDATE images SET repair_file_name='', repair_updated_at='', repair_count=0, repair_scale=1, repair_width=0, repair_height=0 WHERE repair_file_name<>''`。
- 删除 `REPAIR_DIR` 下 `repair-*.png`（398 个）。
- 基础库原图不动。此操作不可逆，用户已确认不备份。

### 6.4 前端展示 `web/src/views/Pick.vue` / `Admin.vue`

- 展示 URL 逻辑（`item.url = /api/img/:id`）不变，改动集中在服务端出图，前端基本无需改。

## 7. 验证要点

- 本地：`npm run build`、`npm run test:repair`、`server npm test` 全绿。
- 新增 / 更新 CDP 端到端脚本：放大后自动出矢量并进入矢量编辑；位图工具禁用；保存只产生 SVG 无 PNG；选字端 / 好字库出图为 SVG；基础库原图 MD5 不变。
- **既有脚本断言冲突（必改）**：`docs/实测脚本-字库修复编辑区八项修复-2026-12-20-205158.mjs` 中「修复5 放大不自动生成曲线」「修复6 补笔独立落笔」「修复7 擦除独立落笔」「修复3 背景转透明」等断言与新行为相反，须改写为新语义，否则必然失败。
- **SVG 展示尺寸**：`strokesToSvg` 只写 viewBox 不写 width/height（`curveGeometry.js:163-187`），作为 `<img>` 展示时浏览器默认按 300×150 或需 CSS 指定。选字端 `.plate img` 与后台 `.thumb` 需确认 SVG 能按容器正确显示（可能需要 CSS 补 `width:100%;height:100%` 或给 SVG 加 width/height 属性，但后者会破坏「放大不重采样」的语义需权衡）。
- 生产：部署后服务 active、探针 200、生产 CDP 通过；数据证据：PNG 计数 398→0、SVG 计数 0→新增；原图计数与 MD5 不变。
- 不执行「保存修复结果」对既有基础数据的写入；生产清理仅针对 PNG 修复字段与文件。

## 8. 风险

- **不可逆**：398 个 PNG 修复图永久删除，回退基线只能靠 git 代码版本，不能靠数据。用户已知悉并选择不备份。
- **观感**：SVG 为纯黑剪影，选字端失去墨色 / 笔锋灰度，风格辨识度下降。用户已接受。
- **存量不一致**：清理后未矢量化的字迹在选字端回退原图；因为当前 SVG 数为 0，清理瞬间所有字迹都回退原图，直到重新矢量化保存。

## 9. 留给实现者的判断（我做的默认选择，可在审阅时调整）

- `POST /repair` 服务端接口**保留但不使用**：最小改动、避免破坏既有 API 契约；前端不再调用即不会写入新 PNG。若用户要求连接口也移除，再单独处理。
- 「位图工具隐藏」采用 `disabled + CSS 降级` 而非删除 DOM，保留回退能力。
- 放大自动生成曲线复用现有 `regenerateCurvesFromPixels`，不新写曲线提取算法。
- 数据清理脚本单独归档在 `docs/`，不写入仓库代码；SSH 凭据仅环境变量注入。
