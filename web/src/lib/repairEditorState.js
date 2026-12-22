// 字库修复编辑器状态辅助（纯函数，便于单测）
// floatStep 是 ref，activeToolPane 是由它派生的 computed；模式切换只能写 floatStep。
export function repairEditModeState(mode, tool) {
  if (mode === 'vector') return { tool: 'curve', floatStep: 'curve' }
  return { tool: tool === 'curve' ? 'brush' : tool, floatStep: '' }
}

export function capturePreviewUi(vectorMode, tool, floatStep) {
  return {
    vectorMode: vectorMode === 'vector' ? 'vector' : 'raster',
    tool: tool || 'brush',
    floatStep: floatStep || '',
  }
}

export function previewUiOnRevert(snap) {
  return capturePreviewUi(snap?.vectorMode, snap?.tool, snap?.floatStep)
}

// 曲线几何版本号更新时，只有尚未重新序列化 SVG 才标记为过期。
// 自动生成曲线会先序列化再 bump，必须显式保留新鲜状态。
export function shouldMarkVectorStale(opts = {}) {
  return opts?.keepVectorFresh !== true
}

// 修复库是从已有修复版本的图片派生出来的；基础库图片不能被误判为修复库条目。
export function isRepairLibraryItem(item) {
  if (!item) return false
  return !!(item.repaired || item.hasVector || item.repair_vector_name || item.repair_file_name)
}

// 位图转矢量的固定七步。顺序与编辑器工具 chip 的编号一致，第 5 步是唯一矢量阶段。
export const REPAIR_FLOW_STEPS = [
  { key: 'grayscale', phase: 'raster', name: '灰度', desc: '统一明暗、去掉颜色干扰，让笔画只靠亮度区分。' },
  { key: 'invert', phase: 'raster', name: '反相', desc: '黑底翻成白底黑字，保证后续描摹始终提取黑色笔画。' },
  { key: 'background', phase: 'raster', name: '去背景杂点', desc: '按纸面底色清除背景与孤立噪点，只留下干净轮廓。' },
  { key: 'upscale', phase: 'raster', name: '放大', desc: '提高像素采样密度；锚点才贴边、不会放大后膨胀。' },
  { key: 'curve', phase: 'vector', name: '生成曲线', desc: '自动描出锚点与贝塞尔曲线，再微调尖尾、方折与鼓腹。' },
  { key: 'fill', phase: 'raster', name: '补笔', desc: '切回位图编辑，补上断笔与内部空洞，保持笔画连续。' },
  { key: 'erase', phase: 'raster', name: '擦除', desc: '擦掉多余墨点与毛刺，完成后导出 SVG 矢量文件。' },
]

// 流程条只读：状态来自 stepDone 与当前工具面板，不改变任何编辑行为。
export function repairFlowState({ stepDone = {}, currentKey = '', selected = false } = {}) {
  const steps = REPAIR_FLOW_STEPS.map((s, i) => ({
    ...s,
    order: i + 1,
    done: !!(selected && stepDone[s.key]),
    current: !!(selected && s.key === currentKey),
  }))
  const currentIndex = steps.findIndex(s => s.current)
  const next = steps.slice(currentIndex < 0 ? 0 : currentIndex + 1).find(s => !s.done) || null
  return { steps, currentIndex, next, selected: !!selected }
}


// 锚点精简用：计算两条同向采样折线的最大单向偏差（点到折线线段的真实距离）。
// 用于判断“删掉某个锚点后，渲染曲线是否仍在容差内”，避免删点改变字形。
function distToSegment2(p, a, b) {
  const vx = b[0] - a[0], vy = b[1] - a[1]
  const wx = p[0] - a[0], wy = p[1] - a[1]
  const len2 = vx * vx + vy * vy
  let t = len2 > 0 ? (wx * vx + wy * vy) / len2 : 0
  t = t < 0 ? 0 : t > 1 ? 1 : t
  const dx = wx - vx * t, dy = wy - vy * t
  return dx * dx + dy * dy
}
export function maxPolylineDeviation(a = [], b = []) {
  if (!Array.isArray(a) || !Array.isArray(b) || !a.length || !b.length) return Infinity
  let maxD2 = 0
  for (const p of a) {
    if (!p) continue
    let best = Infinity
    for (let i = 0; i + 1 < b.length; i++) {
      if (!b[i] || !b[i + 1]) continue
      const d2 = distToSegment2(p, b[i], b[i + 1])
      if (d2 < best) best = d2
    }
    if (best !== Infinity && best > maxD2) maxD2 = best
  }
  return Math.sqrt(maxD2)
}

// 统计当前笔画（或全部笔画）的锚点数，供编辑器状态条显示，帮助控制毛笔字的锚点密度。
export function countCurveAnchors(strokes) {
  let outer = 0, holes = 0
  for (const s of strokes || []) {
    outer += s?.outer?.length || 0
    for (const h of s?.holes || []) holes += h?.length || 0
  }
  return { outer, holes, total: outer + holes }
}
