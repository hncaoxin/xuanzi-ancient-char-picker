# UI 审计 - refactoring-ui - 导航栏折叠态重新设计 - 2026-12-20-171624

## 审计对象与方法
`web/src/views/admin.css` 折叠态区块（`.shell.rail-collapsed ...`）与 `Admin.vue` 导航模板。
方法：`refactoring-ui` 全书九章清单 + `references/diagnose.md` 症状表逐项核对；先灰度后着色，采用高杠杆修复，不重造 shell、不改业务绑定。

## 九章核对与设计决策
| 章节 | 折叠态现状问题 | 重新设计决策 |
|---|---|---|
| 01 从零开始 | 既有界面优化，从"折叠态图标无法辨认"这一真实问题出发 | 只改 CSS；用模板已有的 `data-tip` 生成标签，不引入新组件 |
| 02 层级就是一切 | 图标等权，激活态仅浅底 + 3px 内嵌左条，在 72px 栏里几乎不可见 | 满宽药丸背景 + 阴影；竖条移到栏左边缘；图标 accent；非激活图标降到 ink-3 并降透明度（靠弱化而非放大来强调） |
| 03 布局与间距 | head 纵向约 124px + foot 约 180px 挤压导航区；组间距≈组内间距 | head min-height 96px、brand-mark 44px、折叠按钮 28px；rail-nav padding 12→8px；组间距 sp-5 且去掉重复 border-top |
| 04 文字设计 | `data-tip` 属性已存在但无样式，标签完全依赖原生 title（延迟 1 秒、样式不可控） | `[data-tip]::after` + `attr(data-tip)`，11px/500、深色底浅字、hover/focus-visible 显示 |
| 05 色彩运用 | 徽标 `--surface-3` 底 + 细边框，对比弱；激活图标与非激活图标色差不足 | 徽标改 accent 底白字 + surface 描边；激活图标 accent、非激活 ink-3@.75 |
| 06 营造层次感 | 折叠态完全平面，激活态无深度 cue | 激活药丸加 `0 1px 3px` 轻阴影（抬升一级）；tooltip 用 `--shadow-menu`（弹出层） |
| 07 图片运用 | 图标 18px 在 48px 命中区，比例合适；brand-mark 48px 偏大 | 图标保持 18px 不缩放；brand-mark 48→44px，仍在字标目标尺寸 |
| 08 收尾打磨 | 分组退化为 24×2「神秘横线」，点击无可见效果，原型感强 | 线改 40×1px `--line-strong`，光标 default 弱化假交互；徽标与图标错位避免重叠 |
| 09 持续进阶 | 发现两处结构性问题 | 见下方"实测中修复" |

## 症状表核对
| 症状 | 是否存在 | 机械修复 |
|---|---|---|
| #16 一团嘈杂、无东西吸引眼球 | 是 | 激活态四级强化 + 非激活弱化，建立唯一焦点 |
| #18 局促、幽闭 | 是 | 头部/底部收紧，导航区获得约 28px 额外高度 |
| #19 分组模糊 | 是 | 40px 分隔线 + 组间距 sp-5，去掉重复 border-top |
| #21 彩色面板上灰字 | 潜在风险 | tooltip 用深色底 + 白字；徽标用深朱砂底 + 白字，均非灰字 |
| #42 原型感 | 是 | 自定义 tooltip 替代浏览器默认 title |

## 实测中修复
1. **tooltip 被 overflow 裁剪**：`.rail-scroll/.rail-nav` 原 `overflow-x:hidden`，折叠态改为 `overflow:visible`；移动端抽屉用媒体查询恢复滚动，tooltip 规则限定 `@media (min-width:1025px)`。
2. **徽标与图标重叠**：56px 宽按钮 + 徽标 top/right 2px、14×14px，图标 18px 居中，留出边距。
3. **分组线首轮实测 39px**：rail 右边框 1px 压缩内容区，折叠分组按钮原 8px 内边距使 40px 伪元素缩为 39px；改按钮 `padding: 0` 后复测为 40×1px。

## 约束保持
- `--rail-w-collapsed: 72px` 不变；flyout/导出菜单 JS 定位不变；`max-width:1024px` 移动端抽屉覆盖不变。
- `Admin.vue` 未修改；路由、权限、Vue 绑定、键盘无障碍（`aria-*`、`focus-visible`）不变。

## 结论
按九章 + 症状表完成折叠态重新设计：层级、分组、标签、紧凑布局四项高杠杆修复，纯 CSS 实现，零业务逻辑改动。
