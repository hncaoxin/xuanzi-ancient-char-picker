# 设计文档：管理后台总览「一屏统览」改造

日期：2027-01-01
状态：设计已确认（2027-01-01 用户选择框确认 5 项决策，待进入实施）
适用页面：管理后台 `/admin/` → 数据总览（`Admin.vue` `page === 'overview'`）
配套调研：`docs/调研-总览一屏统览-优秀实践-2027-01-01.md`
配套设计稿（Pencil / pen.dev，主稿）：
- `docs/设计稿-Pencil-总览一屏统览-2027-01-01.pen`（可编辑源文件，含两屏：`总览 · 一屏统览 1440×900`、`总览 · 更多数据抽屉 1440×900`）
- `docs/设计稿-Pencil-总览一屏统览-2027-01-01.png`（主屏 1440×900 导出）
- `docs/设计稿-Pencil-总览一屏统览-更多数据抽屉-2027-01-01.png`（抽屉态导出）

参考稿（静态 HTML，仅作对照）：`docs/设计稿-总览一屏统览-2027-01-01.html` / `.png` / `-更多数据抽屉-...png` / `-1366x768-...png`

---

## 1. 意图与原因

「数据总览」是管理员打开后台的第一屏。当前实现信息齐全，但需要纵向滚动才能看全（标题 → 碑卡+地图 → 10 列登录流水表格+最近入选 → 折叠的更多数据），且「每 15 秒自动刷新」只刷新了日志与地图、KPI 数字是静态的，缺少「是否正常 / 有无待办 / 数据新鲜度」这类一眼结论。

本次改造目标：**一屏之内（桌面 1440×900 与 1366×768 无页面滚动）看清「系统是否正常、客户端是否在线、业务规模有多大」，并且一眼能找到要处理的事**。保留现有「墨/朱/纸 + 衬线标题」的视觉气质，重排信息层级与密度，不推倒重来。

## 2. 目标

1. **一屏无页滚动**：桌面 ≥1200px 时总览页固定为一屏网格（`100dvh`），所有面板各自在内部滚动；≤1199px 自动降级为自然滚动布局。
2. **5 个核心 KPI 置顶，每个都有上下文**：在线客户端 → 注册用户 → 有效选票 → 字迹图片 → 字库字数；**5 张统一白卡**（不设深色碑卡）；每个带 1 行解释（在线率/分母、待激活、7 天活跃、已修复/好字、字均图片）。
3. **一条清晰阅读路径**：顶部 KPI 带 → 中部「客户端位置分布（主视觉）」+「登录与上线流水」→ 底部「最近入选字迹 | 热门字迹 | 书体分布」。
4. **数据真实新鲜**：15 秒轮询覆盖 overview + 地图 + 流水；顶栏显示「● 每 15 秒自动刷新 · 上次更新 HH:mm:ss」；隐藏标签页暂停、回到前台立刻补一次；失败态可见可重试。
5. **次级内容渐进披露**：完整朝代分布、完整书体分布与数据说明移入「更多数据」抽屉，不占用首屏高度；热门字迹以紧凑 2×4 形式置于底部细带。
6. **可访问、可响应**：状态不只靠颜色；键盘可达；对比度达标；`prefers-reduced-motion` 降级；窄屏单列无横向溢出。
7. **不破坏既有接口契约**：沿用 `/api/admin/overview`、`/api/admin/stats`、`/api/admin/client-map`、`/api/admin/login-logs`、`/api/admin/selections`；`/api/admin/overview` 增加 1 个字段 `activeUsers7d`（已确认，见 §6.3）。

## 3. 非目标 / 反目标

- 不做新的大屏/投屏模式、不做暗色主题。
- 不做告警阈值/推送、AI 摘要、定时邮件（无对应设施，超出范围）。
- 不改变任何接口鉴权、风控、审计与图片输出逻辑。
- 不改动其他页面（统计分析、字库修复、用户、选票等）的布局与逻辑；仅复用其入口。
- 不是把现有卡片简单缩小塞进一屏——不允许出现「肉眼需要放大镜」的密度；字号下限 11px（说明类）。
- 不以牺牲「上次更新 / 空态 / 错误态」为代价换取满屏。

## 4. 约束

- 沿用 `.admin-root` 设计变量（`--bg/#F6F5F2`、`--surface`、`--ink/#1D1B18`、`--accent/#A33A26`、`--serif/--sans` 等）与 `.ov` 色板（`--ov-paper/#FDFDFB`、`--ov-ink/#1A211F`、`--ov-ink-2/#56605C`、`--ov-ink-3/#848E89`、`--ov-line/#DDE1DC`、`--ov-seal/#A83628`、`--ov-online/#197A62`）。
- 仅桌面 Chrome/Edge（Vue 3 + Vite 应用）与移动端浏览器；需兼容 100%/125%/150% 缩放。
- 17 号字以下不承担关键信息；数字使用 `font-variant-numeric: tabular-nums`。
- 不新增第三方依赖（地图仍用现有 `WorldMap.vue` + `leaflet`）。
- 既有 15s 轮询定时器（`loginLogTimer`）与页面切换生命周期继续沿用，不引入新的全局轮询框架。

## 5. 设计总览

### 5.1 三区结构（阅读路径）

```
┌──────────────────────────────────────────────────────────────────────────────────────────────────────┐
│ 数据总览 · 字库、选票与客户端运行的实时观测     ● 每 15 秒自动刷新 · 上次更新 23:08:12  [刷新] [更多数据] │  44px
├───────────────┬──────────────┬──────────────┬──────────────┬─────────────────────────────────────────┤
│ 在线客户端      │ 注册用户      │ 有效选票      │ 字迹图片      │ 字库字数                                 │  ~96px
│ 3 / 5 台       │ 4            │ 152          │ 568,573      │ 5,542                                   │
│ ▓▓▓▓░░ 在线率60%│ 待激活 1 ●   │ 近7天活跃 3   │ 已修复 0·好字152│ 字均 102.6 张                          │
├───────────────┴──────────────┴──────────────┴──────────────┴─────────────────────────────────────────┤
│ 客户端位置分布    [全部 12 | 在线 3] [中国全图][定位点位][0.1×]      │ 登录与上线流水   共 37 条       │
│                                                                      │ 01-01 15:11  ● 登录  管理员 admin│
│                        地图（自适应填满，min 280px）                   │ 01-01 06:41  ● 登录  用户 hncaoxin│
│                                                                      │ …（面板内部滚动）                │
│ ● 在线 3  ○ 离线 9     已定位 12 / 12 · IP 城市级参考                   │ ‹ 第 1/2 页 ›                   │
├───────────────────────────────┬──────────────────────────┬───────────┴─────────────────────────────┤
│ 最近入选字迹          选票明细 │ 书体分布      共 152 票   │ 热门字迹                按选票数     │  ~204px
│ [字] 丁 行·苏轼        2 分钟前 │ 行 ▓▓▓▓▓▓▓▓ 60          │ 一 12票  丁 9票  七 8票  万 7票         │
│ [字] 丁 楷·黄庭坚      5 分钟前 │ 楷 ▓▓▓▓▓▓ 54             │ 三 6票   上 5票  不 4票  与 3票         │
│ …（4 行）                     │ 草 ▓▓▓▓ 38               │ （2×4 紧凑字迹格）                      │
└───────────────────────────────┴──────────────────────────┴─────────────────────────────────────────┘
```

- **Zone 1（头条）**：标题栏 + 5 KPI 带。
- **Zone 2（解释）**：左「客户端位置分布」地图（主视区，~62% 宽）；右「登录与上线流水」（~38% 宽，面板内滚动）。
- **Zone 3（细分）**：左「最近入选字迹」（4 行紧凑列表，可点开大图）；中「书体分布」（TOP 4–5，紧凑横条）；右「热门字迹」（2×4 紧凑字迹格，按选票数，可点击查看大图）。
- **更多数据**：点击顶栏「更多数据」打开抽屉（右侧 560px），内含 热门字迹 8 宫格（大字视图）、完整书体分布（全部）、完整朝代分布（TOP 8）与数据说明。

### 5.2 高度预算（一屏核算）

桌面锁定布局（`.shell.fit-overview`，`.content` 高度 100dvh，内边距 14px 24px 14px）：

| 项 | 高度 |
|---|---|
| 内容区上下内边距 | 14 + 14 |
| 页头（单行） | 44 |
| 间隙 ×3 | 12×3 = 36 |
| KPI 带 | 96（`@media (max-height: 760px)` 收至 84） |
| 底部细带 | 204（`@media (max-height: 760px)` 收至 176，行数由内部滚动承接） |
| 中部主视区 | 剩余（900 − 14×2 − 44 − 36 − 96 − 204 = **492**；768 屏时 ≈ **360**） |

- 中部主视区 `min-height: 280px`；地图在卡片内 `height: 100%` 自适应（**需改 `WorldMap.vue`**：`.wm-map` 由 `height: min(58vh,600px); min-height: 420px` 改为 `height: 100%; min-height: 280px`，父级提供确定高度）。
- 任何面板内容超出其容器时在**面板内部滚动**（`overflow:auto`），不产生页面级滚动条。
- 用 `height: 100dvh` + `display:flex/grid` 实现，不用固定像素 100vh 计算（避免移动端地址栏问题）。

### 5.3 各区块规格

#### 5.3.1 页头 `ov-head`（44px）
- 左：`h2.ov-title`「数据总览」（20px，衬线 600）+ 同行副文案 `.ov-desc`「字库、选票与客户端运行的实时观测」（12px，`--ov-ink-3`；<1100px 隐藏）。
- 右：状态组（单行，12px）：
  - `.ov-sync`：圆点（在线绿/灰）+ 文案 `每 15 秒自动刷新`；
  - `.ov-updated`：`· 上次更新 HH:mm:ss`（等宽数字；`aria-live="polite"`，仅文本变化时播报）；
  - `.ov-refreshing`（可选）：刷新中显示 `更新中…`；
  - `.ov-refresh` 按钮「刷新」（下划线文字按钮；`disabled` while loading）；
  - `.ov-more-btn` 按钮「更多数据」（带 `+`/格子图标），打开抽屉。
- 轮询失败时状态圆点变琥珀色并在 `.ov-updated` 显示 `更新失败 · 上次成功 HH:mm:ss`（文字+颜色双编码）。

#### 5.3.2 KPI 带 `ov-kpis`（5 列，`repeat(5, minmax(0,1fr))`，gap 12）
每卡结构：`label`（12px，`--ov-ink-3`，含可选 badge）→ `value`（30px 衬线 600，tabular-nums；数字过大时按容器缩放/换行策略：`font-size: clamp(22px, 2.4vw, 30px)`）→ `sub`（12px，`--ov-ink-2`）→ 可选 4px 进度条。

| # | 卡片 | 主值 | 上下文（sub） | 状态/交互 |
|---|---|---|---|---|
| 1 | **在线客户端**（统一白卡，左上第一位；在线率 4px 绿色进度条承担状态强调） | `clientsOnline` `<b>3</b>` `/ {clientsActive} 台活跃` | `在线率 60% · 7 天活跃 5 台 · 累计接入 12 台`；4px 进度条=在线率；分母为 0 时显示「暂无近 7 天活跃设备」 | 点击：地图切到「在线」筛选（无在线时按钮不强调） |
| 2 | 注册用户 | `users` | `待激活 {pendingUsers} 人`（>0 时以朱色小圆点+文字提示，可点击直达 用户管理 → 待激活筛选）；=0 时「全部已激活」 | 点击 → 用户管理 |
| 3 | 有效选票 | `selections` | `近 7 天活跃 {activeUsers7d} 人`（`/api/admin/overview` 已确认新增字段，参与 15s 轮询） | 点击 → 选票明细 |
| 4 | 字迹图片 | `images` | `已修复 {repairedImages} · 好字 {goodImages}` | 点击 → 字库修复 |
| 5 | 字库字数 | `chars` | `字均 {images/chars 保留 1 位} 张` | 点击 → 统计分析 |

- 5 卡统一：`background: var(--ov-paper); border:1px solid var(--ov-line); border-radius:10px; padding:11px 14px 10px`；无深色碑卡。在线率进度条轨道 `--track`，填充 `--ov-online`。
- 数字格式化沿用 `fmt()`（千分位）。
- 每张卡为 `<button type="button">`（整卡可点，hover 边框变 `--line-strong`、`cursor:pointer`）；`aria-label` 读完整句（如「在线客户端 3 台，近 7 天活跃 5 台，累计接入 12 台」）。
- 加载态：数字位与 sub 位显示灰条骨架（`.ov-sk`），不显示 `—` 半秒闪动。

#### 5.3.3 中部左：客户端位置分布 `ov-map`（flex 1，min-width 0）
- 卡片：`--ov-paper` 背景 + `--ov-line` 边框 + 圆角 10。
- 头：`h3`「客户端位置分布」（13–14px 600）+ 右侧小字「点击点位查看详情」（11.5px，`--ov-ink-3`）。
- 地图：复用 `WorldMap.vue`（props 不变：points/total/mapped/modelValue）；控件浮层（全部/在线/中国全图/定位点位/0.1×）保持现状。
- 图例（`wm-legend`）保留在卡片底部（在线/离线圆点+数字 + 「已定位 x/y · IP 城市级参考」）。
- 空态：已有「暂无可定位的客户端（等待上报公网 IP/心跳）」。

#### 5.3.4 中部右：登录与上线流水 `ov-log`（宽 340–400px，`minmax(320px, 1fr)`）
- 头：`h2`「登录与上线流水」+ `共 {total} 条`；右侧可放 `‹ ›` 页码（使用既有 `loginLogPages`，1/2 形式）或保留空。
- 正文：**紧凑两行列表**（非 10 列表格），面板内部滚动（`overflow:auto`）：
  - 行主行：`时间`（MM-DD HH:mm，等宽）+ `事件 chip`（`登录` / `上线` / `下线`；圆点+文字）+ `角色`（管理员/用户）+ `用户名`。
  - 行次行：`客户端 app_name app_version` · `IP` · `城市`（缺省省略）。
  - 行 `title` / 展开详情（可选）保留：运行时间 `duration_ms`、登录次数 `login_count`、完整国家/省市。
  - 列表按 `id` 倒序（接口已如此），保持 15s 轮询刷新当前页。
- 分页：底部细条 `‹ 第 x / y 页 ›`（调用 `loadLoginLogs(p)`；pageSize 保持 20，列表内滚动即可看当前页全部）；页切换不改变页面滚动位置。
- 空态：`暂无登录日志`。
- 移动端（≤1199 或 ≤900）可把该卡放到地图下方，或保留同列单列堆叠。

#### 5.3.5 底部细带 `ov-ribbon`（3 列：453 | 329.5 | 329.5，即约 1.35fr | 1fr | 1fr，gap 12，高 204）
- **最近入选字迹**（`ov-recent`）：头 `最近入选字迹` + `选票明细` 链接（`goPage('selections')`）；正文 4 行紧凑行：
  - 每行：`[32px 缩略图]` + `char`（衬线 16px）+ `style · author`（11.5px 截断）+ 右侧相对时间（如 `2 分钟前`）。
  - 点击行 → `openImage(...)` 大图（保持现有交互）。
  - 数据来源：`adminApi.selections('page=1&pageSize=4')`（现有 pageSize=6 可改 4；若保持 6 则内部滚动）。
- **书体分布**（`ov-style`）：头 `书体分布` + `共 N 票`；TOP 4–5 行横向条（名称 + 4px 条 + 值，不显示说明脚注）。
- **热门字迹**（`ov-hot`）：头 `热门字迹` + `按选票数`；2×4 紧凑字迹格（每格：衬线单字 20px + 票数 10px，点击可查看大图）；数据 `/api/admin/stats` `topImages` 前 8。
- 朝代分布与脚注（「按入选字迹所属书体统计」等）移入「更多数据」抽屉。

#### 5.3.6 「更多数据」抽屉（新）
- 触发：顶栏「更多数据」按钮（或原 `<details>` 位置取消）。
- 形式：右侧抽屉（宽 `min(560px, 92vw)`，`role="dialog" aria-modal="true"`，带遮罩）；Esc / 点遮罩 / 关闭按钮关闭；打开时焦点移入、关闭后焦点回触发按钮。
- 内容（复用现有 DOM/样式）：热门字迹 8 宫格大字视图（点击查看大图）、完整书体分布（全部）、完整朝代分布（TOP 8）、数据说明 `.source-note`。
- 关闭后不改变页面滚动位置（页面本身无滚动）。

## 6. 数据与行为

### 6.1 数据映射（全部来自现有接口）

| UI | 字段 | 接口 |
|---|---|---|
| KPI 在线 | `clientsOnline` / `clientsActive` / `clientsTotal` | `/api/admin/overview` |
| KPI 用户 | `users` / `pendingUsers` | 同上 |
| KPI 选票 | `selections` + `activeUsers7d`（新增） | `/api/admin/overview` |
| KPI 字迹图片 | `images` / `repairedImages` / `goodImages` | overview |
| KPI 字库字数 | `chars` + `images/chars` | overview |
| 地图 | `points/total/mapped/mode` | `/api/admin/client-map?mode=all\|online` |
| 流水 | `items/total/page/pageSize` | `/api/admin/login-logs?page&pageSize=20` |
| 最近入选 | 前 4 条（`char/style/author/nickname/created_at/url`） | `/api/admin/selections?page=1&pageSize=4` |
| 书体/朝代 | `byStyle` / `byDynasty`（书体在首屏、朝代在抽屉） | `/api/admin/stats` |
| 热门字迹 | `topImages`（8 条；首屏 2×4 紧凑格 + 抽屉大格） | `/api/admin/stats` |

> 现有 `loadOverview()` 已并行请求 overview / stats / selections / audits 再拉 map+logs；新设计保持同样请求集合（selections pageSize 从 6 → 4；stats 仍只在初次与手动刷新时请求）。

### 6.2 轮询与新鲜度（修复现状「文案与行为不一致」）

- 轮询函数 `pollOverview()` 每 15s（`setInterval`）在 `page === 'overview'` 且 `document.visibilityState !== 'hidden'` 时执行：
  `Promise.allSettled([adminApi.overview(), adminApi.clientMap(clientMapMode), adminApi.loginLogs(currentPage)])`
  - 成功则 `lastUpdatedAt = new Date()`；任一失败 → 状态标记 `pollFailed`（不清空旧数据，不打断用户操作）。
- 「上次更新 HH:mm:ss」由 `lastUpdatedAt` 格式化；页面切回前台（`visibilitychange`）立即补一次。
- 手动「刷新」按钮：执行完整 `loadOverview()`（含 stats/selections/audits），按钮 loading 态；成功后 `lastUpdatedAt` 更新。
- 首次进入：`loading` 骨架；`loadOverview` 失败：页头下方出现一条内联错误条 `数据加载失败：{msg}  [重试]`（`role="alert"`），不再只用 toast。
- 连续 4 次轮询失败或 `lastUpdatedAt` 超过 60s → 状态文字变为 `数据可能已过期 · 上次更新 HH:mm:ss`（琥珀色圆点+文字）。

### 6.3 服务端小增量（用户已确认接受，实施批必做）
- `/api/admin/overview` 返回中增加 `activeUsers7d`（`SELECT COUNT(DISTINCT user_id) FROM selections WHERE created_at >= datetime('now','-7 days')`），使 15s 轮询能更新 KPI 3 的上下文，前端不必为它轮询整个 `/stats`。
- 补 1 条服务端单测；其余接口契约不变。

## 7. 视觉规范

- 色：沿用 §4 色板。语义固定：绿色 `--ov-online` = 在线/健康/成功；朱色 `--ov-seal` = 强调/可操作/待办提示；琥珀（新增 `#B07A1F` 仅用于「数据过期/轮询失败」警告，文字必伴随）；灰 = 离线/禁用。
- 字：标题 `--serif` 600（页头 20–24px、KPI 值 30px、字迹单字 17–19px）；正文/标签 `--sans`（12–14px）；所有数字 `tabular-nums`；说明性文本 ≥11px、`--ov-ink-3`。
- 间距：4 的倍数（4/8/12/16/20）；卡片内边距 12–14px；区块 gap 12px；KPI 卡列 gap 12px。
- 圆角/边：卡片圆角 10px；1px `--ov-line`；不使用重阴影（仅抽屉/弹窗用 `--shadow-menu`）。
- 动效：进度条宽度 0.3s ease；数值变化不做跳动/闪烁动画（除 `prefers-reduced-motion: no-preference` 下可选轻微短闪，默认不做）；抽屉 0.15s 滑入。
- 密度：单行行高 ≥28px；可点击目标 ≥28px（移动端 ≥40px）。

## 8. 响应式

| 断点 | 行为 |
|---|---|
| ≥1200px 且 视口高 ≥700px | 启用 `.shell.fit-overview` 一屏网格（无页面滚动）；KPI 5 列；中部 `1.65fr / 1fr`；底部 3 列 |
| 900–1199px | 取消锁高（页面允许纵向滚动）；KPI 3 列（2 行）；中部地图全宽 + 流水全宽（地图高 360px、流水 max-height 360 内滚）；底部 recent 全宽 + 分布两列 |
| <900px | 单列；KPI 2 列；地图高 300px；流水/最近入选/分布依次堆叠；底部 1 列 |
| <520px | KPI 2 列（紧凑：值 22px、sub 可截断）；隐藏副标题与部分注释；按钮文字可缩为图标 |
| 高度 ≤760px（桌面） | KPI 带 84px、底部带 148px；`ov-desc` 隐藏 |

`overflow-x: hidden` 不用于掩盖问题——用 CDP 断言 `scrollWidth <= clientWidth` 验证（390×844 / 768×1024 / 1440×900 / 1366×768）。

## 9. 状态设计

| 状态 | 表现 |
|---|---|
| 初次加载 | KPI 值/sub 为骨架条；地图显示「正在加载…」overlay；流水/最近入选显示 3 行骨架 |
| 空数据 | KPI `—` + sub「暂无数据」；地图保留现有空态文案；流水「暂无登录日志」；近期「暂无选票」；分布「暂无数据」 |
| 小数据/零客户端 | 在线卡显示 `0 / 0` 时 sub 用「暂无近 7 天活跃设备」（不显示无意义的 0%）；地图空态浮层 |
| 轮询失败 | 轻量提示（状态行变警告文字+琥珀点），保留旧数据；不弹 toast（避免 15s 一次打扰） |
| 首次加载失败 | 页头下内联错误条 + 「重试」按钮，`role="alert"` |
| 手动刷新中 | 刷新按钮 disabled + 文案「更新中…」；不阻塞其它操作 |
| 页面隐藏 | 暂停轮询；回到前台立即补一次并重置计时 |

## 10. 交互

- KPI 2 点击 → `goPage('users')`；点击「待激活 N 人」→ 先设 `users.activation='pending'` 再 `loadUsers(1)` + `goPage('users')`。
- KPI 3 → `goPage('selections')`；KPI 4 → `goPage('repair')`；KPI 5 → `goPage('analytics')`。
- KPI 1 → 把地图模式切 `online`（并高亮地图卡）或保持状态展示；无在线时不做强交互（`aria-disabled` 不做按钮 hover）。
- 流水行 hover 高亮；`title` 展示运行时间/登录次数；分页 `‹ ›` 调 `loadLoginLogs(p)`。
- 最近入选行点击 → 现有 `openImage(r, recent)`。
- 分布条 hover：`title` 显示「书体 行：60 票（39.5%）」。
- 「更多数据」抽屉打开：焦点移入抽屉内关闭按钮；Tab 循环在抽屉内；Esc 关闭；关闭后焦点回到触发按钮。
- 地图：保持现有交互（点位弹窗、tab 切换、中国全图/定位点位/0.1×）。

## 11. 可访问性

- 每个卡片区域 `<section aria-labelledby>`；KPI 用 `<ul>` + `<li>`（或 `<dl>`），每卡 `<button>` 有完整 `aria-label` 句子。
- 状态点（在线/离线/警告）始终伴随文字；进度条 `role="progressbar"`（或 `aria-label` 文本），不单靠颜色。
- 「上次更新」文本 `aria-live="polite"`，只在文本变化时被读屏播报。
- 抽屉 `role="dialog" aria-modal="true"` + 焦点管理（进入/循环/恢复）与 Esc 关闭。
- 焦点环沿用 `.admin-root :focus-visible`（朱色 2px）；键盘可完成全部交互（Tab/Enter/Space/Esc/方向键翻页可选）。
- `prefers-reduced-motion: reduce` 时关闭进度条过渡与抽屉滑入（`transition:none`）。
- 对比度：正文字色 `#1D1B18`/`#56605C` 于 `#FDFDFB` ≥ 4.5:1；弱说明 `#848E89` 仅用于 ≥11px 非关键说明（需实测 ≥4.5:1，不达标则加深到 `#6F7A74`）。

## 12. 页面结构与样式改动点（给实现者）

1. `web/src/views/Admin.vue`
   - 总览 `<section class="view ov">` 模板重排为 `ov-head / ov-kpis / ov-main(ov-map + ov-log) / ov-ribbon(ov-recent + ov-style + ov-hot)` + 抽屉（含 `ov-dynasty`）。
   - 现有 `<details class="ov-more">` 内容移入抽屉（可复用相同 class）。
   - 新增 computed：`onlineRate`、`kpiContext` 等；`lastUpdatedAt`、`pollFailed`、`loading` 状态。
   - 轮询：`startLoginLogPolling()` 改为 `startOverviewPolling()`（overview+map+logs），`visibilitychange` 监听补刷。
   - 流水：模板由 10 列表格换成紧凑两行列表；分页条用 `loginLogPages`。
   - 增加 `shell.fit-overview` 类（类似现有 `.shell.fit-repair`），`:class` 绑定 `page === 'overview'`。
   - 抽屉状态 `ovMoreOpen`；Esc/遮罩关闭；焦点管理。
2. `web/src/views/admin.css`
   - 重写 `.ov*` 段落；新增 `.shell.fit-overview` 布局（`height:100dvh; overflow:hidden` 等，参考 `.shell.fit-repair`）。
   - 新增 `.ov-kpis`、`.ov-kpi`（5 卡统一白底，无 `--dark` 变体）、`.ov-main`、`.ov-ribbon`、`.ov-hot`（热门字迹 2×4 格）、`.ov-drawer`、`.ov-sk`（骨架）等。
   - 适配 1200/900/520 断点与 `max-height:760px`。
3. `web/src/components/WorldMap.vue`
   - `.wm-map` 高度改 `height:100%; min-height:280px`（父容器给高度）；其余逻辑不变。
4. 测试脚本（实施批）
   - 新增 `docs/实测脚本-总览一屏统览-<日期>.mjs`：CDP 断言 1440×900 与 1366×768 无页面滚动、5 KPI 文案、上次更新时间刷新、15s 轮询行为、抽屉开合、390×844 无横向溢出、无 console 错误。
   - 现有 `docs/实测脚本-...` 回归脚本不受影响（本页不涉及修复流程）。

## 13. 验收标准

### 设计批（本次交付）
- 调研文档、设计文档、Pencil 主稿与静态 HTML 对照稿 + 截图产出，并在设计稿中**无页面级纵向滚动**。
- Pencil 主稿：`pick-overview-one-screen.pen` 两画板、`Get` 布局校验 0 problems、导出两张 1440×900 PNG（主屏 + 抽屉态）。
- 静态参考稿为自包含 HTML（无外链、无构建），已同步用户确认的 5 项决策；截图由 headless Edge 生成：
  - `docs/设计稿-总览一屏统览-2027-01-01.png`（1440×900 一屏主视图）
  - `docs/设计稿-总览一屏统览-1366x768-2027-01-01.png`（1366×768 一屏）
  - `docs/设计稿-总览一屏统览-更多数据抽屉-2027-01-01.png`（抽屉打开态；HTML 加 `#more` 锚点）
- 计划/清单/记录提交推送。

### 实施批（后续）
1. 1440×900 与 1366×768 下：`document.documentElement.scrollHeight <= window.innerHeight`（总览页无页面滚动）；各面板内部可滚。
2. 5 个统一白卡 KPI 的数值与文案与 `/api/admin/overview`（含 `activeUsers7d`）一致；`pendingUsers>0` 时显示「待激活 N 人」；`clientsActive=0` 显示空态文案而非 0%。
3. 15s 轮询后「上次更新」时间变化、KPI（含 `activeUsers7d`）/地图/流水更新；`visibilitychange` 隐藏时暂停；手动刷新后更新时间刷新。
4. 流水紧凑列表无横向滚动；分页可切换（`loginLogPages` 生效）。
5. 底部细带含「最近入选 | 热门字迹 | 书体分布」；「更多数据」抽屉：开/关、Esc、遮罩、焦点恢复；内容含热门字迹大格/完整书体/朝代分布。
6. 390×844 移动端：无横向溢出，KPI 2 列，单列排布，可正常滚动阅读。
7. 无障碍：所有状态文字非仅颜色；KPI 为可聚焦按钮并有可读 `aria-label`；无 axe 明显问题。
8. `npm run build`、`npm run test:repair`、既有服务端测试通过；无 console 错误。

## 14. 实施拆分建议（确认后另起批次）

- **A. 前端结构重排（必做）**：Admin.vue 模板/脚本 + admin.css + WorldMap 高度自适应 + 轮询/上次更新 + 抽屉。
- **B. 服务端小增量（已确认，必做）**：`/api/admin/overview` 增加 `activeUsers7d`（+ 1 条单测）。
- **C. 实测与归档**：CDP 脚本（4 个视口 + 轮询/抽屉断言）+ 本地/生产部署 + 实测记录。
- 预计改动文件：`web/src/views/Admin.vue`、`web/src/views/admin.css`、`web/src/components/WorldMap.vue`、`server/src/index.js`、新增 CDP 脚本与文档；无新依赖。

## 15. 用户已确认的设计决策（2027-01-01 选择框）

| # | 决策项 | 确认结果 |
|---|---|---|
| 1 | 一屏口径 | **1440×900 与 1366×768 均一屏**（无页面级滚动） |
| 2 | 首张 KPI 样式 | **全部统一白卡**（不设深色碑卡；在线率由 4px 绿色进度条+文字承担） |
| 3 | 底部细带内容 | **最近入选字迹 \| 热门字迹 \| 书体分布**（朝代分布移入抽屉） |
| 4 | 流水区形态 | **紧凑两行列表 + 面板内滚动 + 页码**（pageSize 20） |
| 5 | 服务端小增量 | **接受**：`/api/admin/overview` 增加 `activeUsers7d`，参与 15s 轮询 |

> 上述决策已同步至 Pencil 设计稿两画板与本文档全部章节；实施批直接按此执行。

## 16. 留给出实现者的判断（我的默认）

- 骨架屏用简单灰条（不加 shimmer 动画，避免打扰）。
- KPI 整卡点击除「在线客户端」外均跳转现有页面；「在线客户端」点击=切地图到「在线」模式。
- 不新增路由/页面；「更多数据」用组件内抽屉（`<div role="dialog">`），不引入路由。
- 过渡/动画均受 `prefers-reduced-motion` 约束。
- 所有文案中文，数字千分位；时间用本地时区 `HH:mm:ss`（KPI 上次更新）与 `MM-DD HH:mm`（流水行）。

## 17. Pencil 设计稿（pen.dev，设计真源）

- 文档：`pick-overview-one-screen.pen`（仓库副本 `docs/设计稿-Pencil-总览一屏统览-2027-01-01.pen`）
- 画板 1：`总览 · 一屏统览 1440×900`
  - 结构：`侧栏`（品牌区 / 数据 / 管理 / 账户区）+ `主区` → `内容区` = 页头（44）+ `核心指标带`（5×217.6×96，**5 张统一白卡**）+ `主视区`（492：地图卡 700 + 流水卡 424）+ `底部细带`（204：最近入选 453 + 书体 329.5 + 热门字迹 329.5）；间距 12，内容内边距 14/24。
  - 变量固化：`$bg $paper $ink $ink2 $ink3 $line $accent $accentSoft $ovInk $ovInk2 $ovInk3 $ovLine $online $seal $barGreen $track $dynBar` 等；字体 `$fontSerif = Noto Serif SC`、`$fontSans = Noto Sans SC`、`$fontMono = Roboto Mono`（Pencil 中 SimSun/Consolas 不被接受，已换用可用字体）。
  - 布局校验：`Get` 遍历无 clipped / overlap（0 problems），导出尺寸 1440×900。
- 画板 2：`总览 · 更多数据抽屉 1440×900`
  - 由主屏副本 + `抽屉遮罩`（#1D1B18 32%）+ 右侧 560px `更多数据抽屉`（`抽屉头` / `热门字迹区` 8 格 / `书体分布（全部）区` / `朝代分布（TOP 8）区` / `数据说明`，带 -12px 阴影）。
- 设计稿数据为示例（与生产 2027-01-01 快照量级一致：在线 3/5、用户 4、选票 152、图片 568,573、字数 5,542）。
- HTML 参考稿（`docs/设计稿-总览一屏统览-2027-01-01.html`）保留作对照；两者信息结构、尺寸与文案一致。
