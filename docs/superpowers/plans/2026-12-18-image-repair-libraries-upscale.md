# 字库分层、高清放大与一键修复 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 在原图修复流程中落地固定七步、一键执行、10 倍高清放大，并把基础字库/修复库/好字库作为清晰数据视图呈现。

**Architecture:** 先在 `web/src/lib/imageRepair.js` 增加可测试的纯图像函数与流水线编排；再把修复元数据与尺寸校验收敛到 `server/src/repairUpload.js`，由 `server/src/db.js` 和 `server/src/index.js` 接入；最后在 `Admin.vue`/`api.js` 接 UI，并用服务端好字库只读接口把 `selections` 暴露成策展视图。原始数据不迁移成新表，一图仍只保留一个最新修复版本。

**Tech Stack:** Node 24、Vue 3、Vite、原生 `node:test`、Canvas `ImageData`、Node `node:sqlite`、Express 5；无新增第三方图像/AI 依赖。

**Spec:** `docs/superpowers/specs/2026-12-18-image-repair-libraries-upscale-design.md`

## Global Constraints

- 修复顺序固定：灰度 → 反相 → 去背景杂点 → 放大 10 倍 → 曲线生成与调整 → 补笔 → 擦除。
- 灰度、反相、去背景杂点只在非透明底执行；透明底跳过这三项。
- 放大倍数整数 1–100，默认 10，水平垂直等比。
- 输出上限：宽/高各 ≤8192，总像素 ≤16,000,000；请求体上限 64mb。
- 曲线参数不变：`tolCurve=0.8`、`tolCover=1.4`；锚点仍只取真实像素边缘顶点、整数坐标、严格贴边。
- 不改现有曲线交互：单段曲率/翻弧、`Space/F` 切弧向、`L` 切直/曲、增删锚点只影响相邻段、1.25 留白、缩放平移、`zoom>=1` 原图像素化、工具隔离/主体保护、PS 对齐、专用弃改弹窗。
- 不新建基础/修复/好字表；一图一个最新修复版本；好字库是 `selections` 的联合查询视图。
- 不提交、不推送、不上生产，除非用户明确确认；`web/package-lock.json` 不提交。
- 凭据不得写入仓库、测试日志或审计日志。
- 所有测试中的 `ImageData` 可用 `{ data: Uint8ClampedArray, width, height }` 夹具，不依赖 DOM。

## Review Focus

- 透明底 PNG：必须跳过灰度/反相、保留 alpha，仅按 alpha 去杂点；由 Task 1 的 `transparent 输入跳过灰度与反相` 测试固定。
- 黑底白字/灰墨：必须反相并收敛成黑字白底；由 Task 1 的 `dark 输入反相后变成 light` 测试固定。
- 10 倍放大后的方折、尖锋、内部孔洞：不得磨圆、钝化或填死；由 Task 2 的 `10 倍放大保持方折尖锋与孔洞` 测试固定。
- 用户请求 100 倍但输出超限：前端必须给出有效倍数，服务端必须拒绝尺寸不符的保存；由 Task 2 的 `超过输出上限时返回有效倍数` 与 Task 4 的 `validateRepairUpload 拒绝尺寸不匹配` 测试固定。
- 一键执行后曲线被清理步骤清空、放大后撤销无法恢复尺寸：最终必须留下可微调曲线且撤销恢复原尺寸；由 Task 3 的 `流水线最终返回曲线` 与 Task 5 的手动核对步骤固定。

---

## File Structure

- `web/src/lib/imageRepair.js`：新增预处理、放大、流水线纯函数；复用现有轮廓/角点/覆盖率逻辑，不改已验证曲线参数。
- `web/tests/imagePreprocess.test.mjs`：预处理纯函数测试。
- `web/tests/imageUpscale.test.mjs`：有效倍数与轮廓引导放大测试。
- `web/tests/repairPipeline.test.mjs`：七步顺序、面积换算、最终曲线测试。
- `web/tests/repairApi.test.mjs`：`saveImageRepair` 倍数 header 测试。
- `web/package.json`：把 `test:repair` 指向 `node --test tests`。
- `server/src/repairUpload.js`：PNG 结构解析、尺寸/倍数校验、上限常量；从 `index.js` 抽出，便于纯测试。
- `server/src/db.js`：新增三个 `images` 迁移列。
- `server/src/index.js`：接入新校验、保存元数据、放宽限制、新增好字库接口、overview 计数。
- `server/tests/repairUpload.test.mjs`：服务端上传校验测试。
- `server/package.json`：新增 `test` 脚本。
- `web/src/api.js`：倍数参数与好字库接口。
- `web/src/views/Admin.vue`：一键按钮、倍数控件、画布尺寸/快照/保存/库视图接入。

---

### Task 1: 纯预处理函数

**Files:**
- Modify: `web/src/lib/imageRepair.js`（在 `detectMode()` 后、`autoFillHoles()` 前新增）
- Create: `web/tests/imagePreprocess.test.mjs`
- Modify: `web/package.json`（`scripts.test:repair`）

**Interfaces:**
- Consumes: `detectMode(imageData)`、`removeSpecks(imageData, { maxArea })`（均来自同文件）。
- Produces:
  - `toGrayscale(imageData: ImageData): ImageData`
  - `normalizeInk(imageData: ImageData): { mode: 'transparent'|'light', inverted: boolean }`
  - `removeBackgroundAndSpecks(imageData: ImageData, { maxSpeckArea = 8 } = {}): { removed: number, removedPixels: number }`

- [ ] **Step 1: 写失败测试**

在 `web/tests/imagePreprocess.test.mjs` 新建 `makeImage(w,h,fn,{opaque,invert})` 夹具，并写三个测试：
  - `transparent 输入跳过灰度与反相`：透明底输入 RGB 保持原值，alpha 不变；`normalizeInk` 返回 `{ mode:'transparent', inverted:false }`。
  - `dark 输入反相后变成 light`：黑底白字不透明输入调用 `toGrayscale` 后 `normalizeInk`，断言 `inverted===true`、`mode==='light'`，且原白字像素变暗、原黑底像素变亮。
  - `removeBackgroundAndSpecks 清理非透明底小杂点并保留主体`：白底黑字 + 1 个 2×2 孤立黑点，`maxSpeckArea=4`，断言杂点被清成白、主体仍黑。

- [ ] **Step 2: 确认测试失败**

Run: `cd "E:\software development\pick\platform\web"; node --test tests/imagePreprocess.test.mjs`  
Expected: FAIL，提示 `toGrayscale is not a function` 等同名导出缺失。

- [ ] **Step 3: 实现三个函数**

在 `web/src/lib/imageRepair.js` 追加导出：
  - `toGrayscale`：对每个 alpha≥16 的像素写 `r=g=b=round(luma)`，透明像素不动，返回同一对象。
  - `normalizeInk`：透明底直接返回 `{mode:'transparent', inverted:false}`；非透明底若 `detectMode()==='dark'`，整图 RGB 反相并返回 `{mode:'light', inverted:true}`，否则返回 `{mode:'light', inverted:false}`。
  - `removeBackgroundAndSpecks`：非透明底先把近白像素收敛为 `[255,255,255,255]`、近黑像素收敛为 `[0,0,0,255]` 再调用 `removeSpecks(..., {maxArea:maxSpeckArea})`；透明底直接调用 `removeSpecks(..., {maxArea:maxSpeckArea})`。

- [ ] **Step 4: 更新测试脚本并确认通过**

Run: `cd "E:\software development\pick\platform\web"; node --test tests/imagePreprocess.test.mjs`  
Expected: PASS，3 个测试全绿。随后把 `web/package.json` 的 `test:repair` 改为 `node --test tests`。

- [ ] **Step 5: 记录改动范围，不提交**

Run: `cd "E:\software development\pick\platform"; git status --short`  
Expected: 只出现 `web/src/lib/imageRepair.js`、`web/tests/imagePreprocess.test.mjs`、`web/package.json`；若出现 `web/package-lock.json` 变更则不暂存、不提交。

---

### Task 2: 轮廓引导高清放大

**Files:**
- Modify: `web/src/lib/imageRepair.js`（复用 `smoothEdges()` 内部轮廓追踪/角点保留逻辑，必要时抽取同文件内私有 helper）
- Create: `web/tests/imageUpscale.test.mjs`

**Interfaces:**
- Consumes: Task 1 的纯函数约定；同文件 `detectMode()`、`smoothEdges()` 中的角点/覆盖率思路。
- Produces:
  - `effectiveScale(width:number, height:number, requested:number): number`
  - `upscaleHighQuality(imageData: ImageData, { factor = 10 } = {}): ImageData`

- [ ] **Step 1: 写失败测试**

在 `web/tests/imageUpscale.test.mjs` 写三个测试：
  - `10 倍输出尺寸正确`：40×30 输入，`effectiveScale(40,30,10)===10`，`upscaleHighQuality(img,{factor:10})` 返回 400×300。
  - `10 倍放大保持方折尖锋与孔洞`：构造一个带直角缺口和 6×6 内部方孔的透明底墨块；放大后取中心点仍为背景、四角仍为前景，且轮廓最外侧锚点坐标仍为整数边缘点。
  - `超过输出上限时返回有效倍数`：8200×1 输入请求 100，`effectiveScale(8200,1,100)===1`；200×200 请求 100，`effectiveScale(200,200,100)===100`；100×100 请求 100，`effectiveScale(100,100,100)===100`；`2000×2000 请求 100` 时返回值满足 `2000*s<=8192` 且 `4000000*s*s<=16000000`。

- [ ] **Step 2: 确认测试失败**

Run: `cd "E:\software development\pick\platform\web"; node --test tests/imageUpscale.test.mjs`  
Expected: FAIL，提示两个新函数未定义。

- [ ] **Step 3: 实现 `effectiveScale`**

规则：`s = clamp(Math.trunc(requested)||1, 1, 100)`；在 `s>1` 时逐步递减直到 `width*s<=8192 && height*s<=8192 && width*height*s*s<=16000000`；返回最终整数。不要把上限裁剪写进 UI 之外的任何路径。

- [ ] **Step 4: 实现 `upscaleHighQuality`**

做法：按现有阈值从 alpha/luma 构造二值核心遮罩；在原始像素尺度复用轮廓追踪与角点保留平滑；把平滑轮廓乘 `factor` 后在输出尺寸计算覆盖率，只在轮廓带写像素；透明底写 `alpha=coverage` 并保留最近原始墨色，非透明底写黑墨/白底线性混合。不得新增连通块、不得填孔洞、不得对整张输出做全局逐段距离计算。

- [ ] **Step 5: 确认通过**

Run: `cd "E:\software development\pick\platform\web"; node --test tests/imageUpscale.test.mjs`  
Expected: PASS，3 个测试全绿。

- [ ] **Step 6: 记录改动范围，不提交**

Run: `cd "E:\software development\pick\platform"; git status --short`  
Expected: 仅新增/修改 `web/src/lib/imageRepair.js`、`web/tests/imageUpscale.test.mjs` 与上一任务文件。

---

### Task 3: 七步流水线纯编排

**Files:**
- Modify: `web/src/lib/imageRepair.js`（追加导出）
- Create: `web/tests/repairPipeline.test.mjs`

**Interfaces:**
- Consumes: Task 1 的 `toGrayscale/normalizeInk/removeBackgroundAndSpecks`，Task 2 的 `effectiveScale/upscaleHighQuality`，现有 `autoFillHoles/removeSpecks/smoothEdges/extractStrokeCurves`。
- Produces:
  - `runRepairPipeline(imageData: ImageData, { requestedScale = 10, maxHoleArea = 64, maxSpeckArea = 8, onStep = () => {} } = {}): { imageData: ImageData, scale: number, mode: 'transparent'|'light', strokes: unknown[], stats: object }`
  - `stats` 至少含 `grayscale`、`inverted`、`removedSpecksBefore`、`filledHoles`、`removedSpecksAfter`、`smoothedPixels`。

- [ ] **Step 1: 写失败测试**

在 `web/tests/repairPipeline.test.mjs` 写两个测试：
  - `流水线按七步产生最终曲线`：白底黑字带一个 4×4 空洞和 1 个孤立小黑点，调用 `runRepairPipeline(img,{requestedScale:10,onStep})`，断言 `onStep` 记录顺序为 `['grayscale','invert','background','upscale','curve','fill','erase']`，`scale===10`，`strokes.length>=1`，且结果图尺寸为原尺寸×10。
  - `流水线最终返回曲线`：同输入断言 `stats.filledHoles>=1`、`stats.removedSpecksAfter>=1`、`stats.smoothedPixels>=0`，且 `strokes` 非空，证明清理后没有留下空曲线状态。

- [ ] **Step 2: 确认测试失败**

Run: `cd "E:\software development\pick\platform\web"; node --test tests/repairPipeline.test.mjs`  
Expected: FAIL，提示 `runRepairPipeline is not a function`。

- [ ] **Step 3: 实现流水线**

严格按顺序调用：
  1. `toGrayscale`（透明底内部跳过）；
  2. `normalizeInk`，保存 `inverted`；
  3. `removeBackgroundAndSpecks`；
  4. `effectiveScale` + `upscaleHighQuality`；
  5. 第一次 `extractStrokeCurves`（仅用于 `onStep('curve')`，结果可丢弃）；
  6. `autoFillHoles(..., { maxHoleArea: maxHoleArea*scale*scale })`；
  7. `removeSpecks(..., { maxArea: maxSpeckArea*scale*scale })` + `smoothEdges()`；
  8. 再次 `extractStrokeCurves(..., { mode, epsilon:1.0, minHoleArea:16*scale*scale, smooth:2 })` 作为最终 `strokes` 返回。

注意：`onStep` 只记录七步名，不把第 8 步暴露成第八步；这是清理后的最终曲线重算。

- [ ] **Step 4: 确认通过**

Run: `cd "E:\software development\pick\platform\web"; npm run test:repair`  
Expected: PASS，包含原有 7 个曲线测试与新增全部预处理/放大/流水线测试。

- [ ] **Step 5: 记录改动范围，不提交**

Run: `cd "E:\software development\pick\platform"; git status --short`  
Expected: 仅 `web/src/lib/imageRepair.js`、`web/tests/*`、`web/package.json` 有变更。

---

### Task 4: 服务端修复元数据与校验

**Files:**
- Create: `server/src/repairUpload.js`
- Create: `server/tests/repairUpload.test.mjs`
- Modify: `server/package.json`
- Modify: `server/src/db.js:101-114`
- Modify: `server/src/index.js:135-145`, `server/src/index.js:628-663`, `server/src/index.js:682-739`

**Interfaces:**
- Consumes: 现有 `PNG_MAGIC`、PNG 逐块校验思路、Express `express.raw`。
- Produces:
  - `MAX_PNG_DIMENSION = 8192`
  - `MAX_PNG_PIXELS = 16000000`
  - `MAX_REPAIR_SCALE = 100`
  - `parsePngInfo(buf: Buffer): {width,height,bitDepth,colorType}|null`
  - `validateRepairUpload({ original: {width,height}, png: {width,height}, scale:number }): {ok:true}|{ok:false,error:string}`

- [ ] **Step 1: 写失败测试**

在 `server/tests/repairUpload.test.mjs` 写四个测试：
  - `validateRepairUpload 接受合法 10 倍尺寸`：原图 100×80，修复 1000×800，`scale=10`，`ok===true`。
  - `validateRepairUpload 拒绝尺寸不匹配`：原图 100×80，修复 900×800，`scale=10`，`ok===false` 且 `error` 含“尺寸”。
  - `validateRepairUpload 拒绝倍数越界与超大尺寸`：`scale=0/101/1.5` 均被拒；原图 200×200、`scale=100` 被拒，因为 400,000,000>16,000,000。
  - `parsePngInfo 接受最小合法 PNG 并拒绝截断 PNG`：夹具用已知 1×1 PNG 字节；截断后返回 `null`。

- [ ] **Step 2: 确认测试失败**

Run: `cd "E:\software development\pick\platform\server"; node --test tests/repairUpload.test.mjs`  
Expected: FAIL，提示模块不存在。

- [ ] **Step 3: 创建 `repairUpload.js` 并把 `server/package.json` 的 `test` 改为 `node --test tests`**

从 `index.js` 搬移 `pngStructureOk()` 与 `parsePngInfo()`；新常量与校验函数按接口实现。`index.js` 改为 import，不再保留重复定义。错误消息使用中文，不写任何凭据。

- [ ] **Step 4: 迁移数据库列**

在 `server/src/db.js` 的轻量迁移列表追加：
  - `ALTER TABLE images ADD COLUMN repair_scale INTEGER NOT NULL DEFAULT 1`
  - `ALTER TABLE images ADD COLUMN repair_width INTEGER NOT NULL DEFAULT 0`
  - `ALTER TABLE images ADD COLUMN repair_height INTEGER NOT NULL DEFAULT 0`

`initDb()` 保持不变，失败迁移继续静默忽略以兼容旧库。

- [ ] **Step 5: 接入 `index.js`**

在 `POST /api/admin/images/:id/repair`：
  - `express.raw` 上限改为 `64mb`；
  - 从 `req.headers['x-repair-scale'] || req.query.scale` 读整数倍数，缺省 1；
  - 读原图尺寸，调用 `validateRepairUpload`，失败返回 400；
  - `UPDATE images SET repair_file_name=?, repair_updated_at=datetime('now'), repair_count=repair_count+1, repair_scale=?, repair_width=?, repair_height=? WHERE id=?`；
  - 审计 `meta` 增加 `scale/width/height`，不记录二进制。

在 `DELETE .../repair` 还原时同时清空 `repair_scale=1, repair_width=0, repair_height=0`。  
在 `GET /api/admin/images` 的 SELECT 增加新三列。  
在 `GET /api/admin/overview` 增加 `baseImages`、`repairedImages`、`goodSelections` 计数。

- [ ] **Step 6: 新增好字库接口**

新增 `GET /api/admin/good-library`，`adminRequired`，分页参数 `page/pageSize`，过滤器 `char/style/userId`：
  - `JOIN selections s → images i → users u`，并 SELECT `i.repair_updated_at` 供 `imageUrl()` 生成缓存版本；
  - 返回 `id/user_id/user_label/char/style/author/image_id/repaired/scale/created_at/url`；
  - `url` 必须用现有 `imageUrl({id, repair_updated_at}, req)` 生成，自动优先修复图，无修复回退原图。

- [ ] **Step 7: 确认测试通过**

Run: `cd "E:\software development\pick\platform\server"; npm test`  
Expected: PASS，4 个测试全绿。

- [ ] **Step 8: 记录改动范围，不提交**

Run: `cd "E:\software development\pick\platform"; git status --short`  
Expected: 仅 `server/src/*`、`server/tests/*`、`server/package.json` 与本任务相关文件。

---

### Task 5: 管理后台一键修复接入

**Files:**
- Modify: `web/src/api.js:74-93`
- Create: `web/tests/repairApi.test.mjs`
- Modify: `web/src/views/Admin.vue:63-90`, `web/src/views/Admin.vue:680-718`, `web/src/views/Admin.vue:829-900`, `web/src/views/Admin.vue:1643-1668`, `web/src/views/Admin.vue:2566-2594`, `web/src/views/Admin.vue:3450-3510`

**Interfaces:**
- Consumes: Task 3 的 `runRepairPipeline(imageData, opts)`；Task 4 的 repair POST 倍数 header；现有 `snapshotRepair/generateCurves/saveRepair/openRepair`。
- Produces:
  - `adminApi.saveImageRepair(id:number, blob:Blob, scale:number)`
  - `repairOneClick(): Promise<void>`（Admin.vue 内部函数）
  - `repairSnapshot: { imageData: ImageData, width:number, height:number }[]`（替换现有 `repairUndo` 的元素结构）

- [ ] **Step 1: 写前端接口失败测试或静态断言**

在 `web/tests/repairApi.test.mjs` 写两个测试：
  - `saveImageRepair 携带 X-Repair-Scale`：mock `global.fetch`，调用 `adminApi.saveImageRepair(7, blob, 10)`，断言 URL 含 `/api/admin/images/7/repair`、header 含 `X-Repair-Scale: 10`。
  - `saveImageRepair 缺省倍数为 1`：调用时不传 `scale`，断言 header 为 `1`。

- [ ] **Step 2: 确认测试失败**

Run: `cd "E:\software development\pick\platform\web"; node --test tests/repairApi.test.mjs`  
Expected: FAIL，因为 `saveImageRepair` 尚未接收/发送倍数。

- [ ] **Step 3: 修改 api.js**

把 `saveImageRepair(id, blob, scale = 1)` 的 headers 加上 `'X-Repair-Scale': String(scale)`；其余逻辑不变。新增 `goodLibrary: (q='') => request('/api/admin/good-library' + (q?`?${q}`:''), { admin:true })`。同时在 `Admin.vue` 的 `repair` ref 中增加 `oneClickScale: 10` 与 `oneClickBusy: false`，供倍数控件和执行锁使用。

- [ ] **Step 4: 修改撤销快照结构**

把 `repairUndo`、`repairRedo` 的元素改为 `{ imageData, width, height }`。`snapshotRepair()` 同时记录 `repairCanvas.width/height`；`undoRepair()/redoRepair()` 在 `putImageData` 前先把 canvas 宽高恢复为快照值，再调用 `syncCurveCanvas()`、`applyRepairZoom()`。曲线仍按现有逻辑清空。

- [ ] **Step 5: 实现一键按钮与 `repairOneClick()`**

在工具条固定区域新增“一键修复”按钮，不受 `brush/eraser/curve` 分支限制。旁边加入 1–100 整数倍数输入，默认 10，显示 `effectiveScale` 结果。  
`repairOneClick()` 取当前画布 inner 区域 `ImageData`，调用 `runRepairPipeline`，按 `onStep` 更新 `repair.status`；成功后重置 canvas 宽高为结果尺寸+1.25 留白，写入图像，设置 `repair.value.mode`，用返回的 `strokes` 调 `ensureArcs/ensureSegModes/ensureSegCurvs/ensureHandles`，切到曲线工具并显示曲线；失败回滚快照。执行中锁定按钮与保存按钮。

注意：现有 `generateCurves()` 里的 `curveEditable` 检查不能挡住流水线；流水线直接调用纯函数并自行设置 UI 状态。

- [ ] **Step 6: 修改保存逻辑**

`saveRepair()` 从 `repair.value.oneClickScale || 1` 取倍数，调用 `adminApi.saveImageRepair(id, blob, scale)`。导出仍裁掉 1.25 留白，但输出尺寸是放大后的 `repairCanvasSize`，不再是原图尺寸。保存成功后刷新列表。

- [ ] **Step 7: 手动核对尺寸/曲线/撤销**

Run: `cd "E:\software development\pick\platform\web"; npm run build`，然后启动本地 dev server 在浏览器完成：打开一张白底黑字图 → 设倍数 10 → 点“一键修复” → 观察状态走完七步且曲线可见 → 点撤销 → 确认画布尺寸恢复为原尺寸+1.25 留白 → 再撤销/重做不报错。  
Expected: 无控制台错误；曲线可见；撤销后尺寸正确；`npm run build` PASS。

- [ ] **Step 8: 确认测试与改动范围**

Run: `cd "E:\software development\pick\platform\web"; npm run test:repair`  
Expected: PASS。  
Run: `cd "E:\software development\pick\platform"; git status --short`  
Expected: 仅本任务列出的前端文件与前面任务文件。

---

### Task 6: 三个字库视图接入

**Files:**
- Modify: `web/src/views/Admin.vue:7-12`, `web/src/views/Admin.vue:508-529`, `web/src/views/Admin.vue:2985-3015`
- Modify: `web/src/api.js`（Task 5 已加 `goodLibrary`，本任务只接 UI）
- 复用: `server/src/index.js` 的 `/api/admin/good-library`

**Interfaces:**
- Consumes: `adminApi.images(q)`、`adminApi.goodLibrary(q)`、Task 4 的 overview 计数。
- Produces: `page.value` 新增 `'good'`；PAGE_META 新增 `good` 条目；左侧导航新增“好字库”。

- [ ] **Step 1: 给修复列表加“基础字库/修复库”切换**

在修复页顶部增加两个按钮：`基础字库` 调 `loadRepairImages` 时不传 `state`（或传 `state=all`，后端返回全部启用原图），`修复库` 传 `state=repaired`。两者都沿用现有分页、搜索、筛选与打开修复逻辑，不改变删除/还原行为。

- [ ] **Step 2: 新增好字库页面**

在 `PAGE_META` 增加 `good: { title:'好字库', sub:'用户选出的好字，按当前修复版本展示', crumb:'好字库' }`；在 `goPage('good')` 分支调用 `adminApi.goodLibrary(...)`；表格列固定为：用户、字、书体、作者、选择时间、当前版本（原图/修复 ×N）、预览图。预览图用接口返回的 `url`。

- [ ] **Step 3: 验证接口与页面**

Run: `cd "E:\software development\pick\platform\web"; npm run build`  
Expected: PASS。手动进入后台：基础字库显示所有启用原图（含已修复项），修复库只显示已修复项，好字库能显示至少一条模拟选字记录且图片能加载。若无数据，用已有测试用户提交一次选字后刷新。

- [ ] **Step 4: 记录改动范围，不提交**

Run: `cd "E:\software development\pick\platform"; git status --short`  
Expected: 仅 `web/src/views/Admin.vue` 与前面任务文件；不出现密钥文件。

---

### Task 7: 全量回归与交付证据

**Files:**
- 无产品代码改动；只运行验证并记录结果。

**Interfaces:**
- Consumes: Task 1–6 的全部改动。
- Produces: 测试输出摘要、构建产物名、人工核对结论；不产生提交或部署。

- [ ] **Step 1: 运行仓库内测试**

Run:
```powershell
cd "E:\software development\pick\platform\web"; npm run test:repair
cd "E:\software development\pick\platform\server"; npm test
```
Expected: 两边 PASS，输出行数与测试数一致。

- [ ] **Step 2: 运行已有外部曲线回归（若文件仍在）**

Run:
```powershell
node "D:\tmp\opencode\t_curve_brush.mjs"
node "D:\tmp\opencode\t_curve_styles.mjs"
node "D:\tmp\opencode\_diag_styles_coverage.mjs"
```
Expected: 全部 PASS；锚点整数贴边、`off=0`、`kinks=0`、覆盖率与自交结论不退化。

- [ ] **Step 3: 构建**

Run: `cd "E:\software development\pick\platform\web"; npm run build`  
Expected: PASS，记录 `dist/assets/index-*.js` 与 `dist/assets/index-*.css` 文件名。

- [ ] **Step 4: 确认未提交/未推送**

Run:
```powershell
cd "E:\software development\pick\platform"; git status --short
git log -1 --oneline
```
Expected: 工作区有本计划改动；HEAD 未因本计划变化；无 `git push`。

- [ ] **Step 5: 给出交付摘要**

汇总：改动文件清单、测试命令与退出状态、构建产物、人工核对结果、未完成项（生产部署需用户确认）。不得声称“已部署”。

---

## Self-Review Checklist

- [x] **Spec coverage:** 三个字库、七步顺序、一键执行、1–100 倍默认 10、高清保存、选字回退、服务端限制、安全与验证均有任务承接。
- [x] **Step scan:** 每步只写测试、实现一个接口/文件、运行验证或记录范围；没有 TBD 式空步骤。
- [x] **Type consistency:** `toGrayscale/normalizeInk/removeBackgroundAndSpecks/effectiveScale/upscaleHighQuality/runRepairPipeline/saveImageRepair/validateRepairUpload` 名称与签名在各任务一致。
- [x] **Review Focus:** 五类高风险输入均有对应测试或手动核对步骤。
- [x] **Proportion:** 计划只固定接口、取值、测试与命令，未逐行抄写实现代码。
