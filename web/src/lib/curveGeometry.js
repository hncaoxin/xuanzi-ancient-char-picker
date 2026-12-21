// 曲线几何的唯一真源：编辑器绘制与 SVG 导出共用同一套控制点计算，
// 保证“用户微调看到的曲线”和“导出的矢量轮廓”逐点一致。
// 纯函数，无 Vue/浏览器依赖，可在 Node 测试中直接验证。

/** 段模式：'curve'（默认平滑曲线）| 'line'（直线/方折/尖锋）。 */
export function segModeAt(modes, i) { return modes && modes[i] === 'line' ? 'line' : 'curve' }

/** 段弧向：+1 自然平滑，-1 翻弧。 */
export function arcSideAt(arcs, i) {
  const v = arcs && arcs[i]
  return v === -1 ? -1 : 1
}

/** 段曲率：限幅 [0.2, 3]，缺省 1。 */
export function curvAt(list, i) {
  const v = list && list[i]
  const n = typeof v === 'number' && Number.isFinite(v) ? v : 1
  return Math.max(0.2, Math.min(3, n))
}

/**
 * 两个相邻锚点之间的三次贝塞尔控制点。
 * 切线只取该锚点的前后邻居（局部），增删锚点只影响相邻段。
 * side=-1 把该段翻到弦的另一侧；mode='line' 退化为共线控制点。
 * handles[i].out / handles[i+1].in 为 Photoshop 式显式覆盖（相对锚点）。
 */
export function curveSegmentControls(pts, i, smooth, arcs, modes, bodySide, curv, handles) {
  const n = pts.length
  const p1 = pts[i]
  const p2 = pts[(i + 1) % n]
  if (segModeAt(modes, i) === 'line') {
    const dx = p2[0] - p1[0], dy = p2[1] - p1[1]
    return [p1, [p1[0] + dx / 3, p1[1] + dy / 3], [p1[0] + dx * 2 / 3, p1[1] + dy * 2 / 3], p2]
  }
  const v = Math.max(0, Math.min(4, smooth ?? 0))
  const kBase = 0.22 + Math.max(0, v - 1) * 0.05
  const curvMul = (typeof curv === 'number' && Number.isFinite(curv)) ? Math.max(0.2, Math.min(3, curv)) : 1
  const k = kBase * curvMul
  const p0 = pts[(i - 1 + n) % n]
  const p3 = pts[(i + 2) % n]
  const side = arcSideAt(arcs, i)

  function tan(prev, cur, next) {
    const ax = cur[0] - prev[0], ay = cur[1] - prev[1]
    const bx = next[0] - cur[0], by = next[1] - cur[1]
    const la = Math.hypot(ax, ay) || 1, lb = Math.hypot(bx, by) || 1
    let tx = ax / la + bx / lb, ty = ay / la + by / lb
    const tl = Math.hypot(tx, ty)
    if (tl < 1e-6) { tx = bx / lb; ty = by / lb } else { tx /= tl; ty /= tl }
    const len = Math.min(la, lb) * k
    return { tx, ty, len }
  }
  const t1 = tan(p0, p1, p2)
  const t2 = tan(p1, p2, p3)

  let c1x = p1[0] + t1.tx * t1.len
  let c1y = p1[1] + t1.ty * t1.len
  let c2x = p2[0] - t2.tx * t2.len
  let c2y = p2[1] - t2.ty * t2.len

  if (side === -1) {
    const dx = p2[0] - p1[0], dy = p2[1] - p1[1]
    const cl = Math.hypot(dx, dy) || 1
    const nx = -dy / cl, ny = dx / cl
    const b1 = (c1x - p1[0]) * nx + (c1y - p1[1]) * ny
    const b2 = (c2x - p2[0]) * nx + (c2y - p2[1]) * ny
    let area = 0
    for (let j = 0; j < n; j++) { const k2 = (j + 1) % n; area += pts[j][0] * pts[k2][1] - pts[k2][0] * pts[j][1] }
    const areaSign = area === 0 ? 1 : Math.sign(area)
    const body = bodySide === -1 ? -1 : 1
    const prefer = areaSign * body
    const minPerp = Math.max(1.5, cl * 0.1)
    const cap = Math.max(minPerp, cl * 0.45)
    const sum = b1 + b2
    const natural = Math.abs(sum) >= minPerp * 0.5
      ? Math.sign(sum)
      : (Math.abs(b1) >= minPerp * 0.5 ? Math.sign(b1) : (Math.abs(b2) >= minPerp * 0.5 ? Math.sign(b2) : prefer))
    const wantSide = -natural
    const mag1 = Math.min(cap, Math.max(Math.abs(b1), minPerp))
    const mag2 = Math.min(cap, Math.max(Math.abs(b2), minPerp))
    const want1 = wantSide * mag1
    const want2 = wantSide * mag2
    c1x += nx * (want1 - b1); c1y += ny * (want1 - b1)
    c2x += nx * (want2 - b2); c2y += ny * (want2 - b2)
  }

  const h1 = handles && handles[i]
  const h2 = handles && handles[(i + 1) % n]
  if (h1 && h1.out && Number.isFinite(h1.out.x) && Number.isFinite(h1.out.y)) {
    c1x = p1[0] + h1.out.x
    c1y = p1[1] + h1.out.y
  }
  if (h2 && h2.in && Number.isFinite(h2.in.x) && Number.isFinite(h2.in.y)) {
    c2x = p2[0] + h2.in.x
    c2y = p2[1] + h2.in.y
  }
  return [p1, [c1x, c1y], [c2x, c2y], p2]
}

// ---------------------------------------------------------------------------
// 坐标系转换
// ---------------------------------------------------------------------------

/**
 * 平移笔画的绝对锚点；handles/arcs/segModes/segCurv 都是相对信息，必须原样保留。
 * 编辑器工作板把导出图放在 (crop.x, crop.y) 偏移处：
 * - 曲线提取器返回图像坐标 → imageStrokesToBoard 加偏移后才能叠加到画布；
 * - SVG 导出 / 矢量编辑层使用图像坐标 → boardStrokesToImage 减偏移。
 */
export function offsetStrokePoints(strokes, dx = 0, dy = 0) {
  const ox = Number(dx) || 0
  const oy = Number(dy) || 0
  const shift = pts => (pts || []).map(p => [p[0] + ox, p[1] + oy])
  return (strokes || []).map(s => ({
    ...s,
    outer: shift(s.outer),
    holes: (s.holes || []).map(shift),
  }))
}

/** 图像坐标（导出图像素角点）→ 工作板坐标（含 1.25 留白偏移）。 */
export function imageStrokesToBoard(strokes, crop = {}) {
  return offsetStrokePoints(strokes, crop.x || 0, crop.y || 0)
}

// 矢量编辑层在 DOM 中的矩形；放在此处与坐标换算共用同一真源。
// SVG 的 viewBox 是导出图坐标，因此必须落在工作板里的 (crop.x, crop.y) 处，
// 尺寸也必须与当前导出图 × zoom 一致；此前写死 -10/+20 会整体错位一个留白边距。
export function vectorOverlayRect(crop, size, zoom = 1) {
  const z = Number.isFinite(zoom) && zoom > 0 ? zoom : 1
  const left = (Number(crop?.x) || 0) * z
  const top = (Number(crop?.y) || 0) * z
  const width = Math.max(1, (Number(size?.w) || 0) * z)
  const height = Math.max(1, (Number(size?.h) || 0) * z)
  return { left, top, width, height }
}

/** 工作板坐标 → 图像坐标，供 SVG 序列化与矢量编辑层使用。 */
export function boardStrokesToImage(strokes, crop = {}) {
  return offsetStrokePoints(strokes, -(crop.x || 0), -(crop.y || 0))
}

// ---------------------------------------------------------------------------
// SVG 序列化
// ---------------------------------------------------------------------------

const fmt = (n) => {
  const v = Math.round((Number(n) || 0) * 100) / 100
  return Object.is(v, -0) ? '0' : String(v)
}

function arcToPath(pts, smooth, arcs, modes, curvs, handles, bodySide) {
  const n = pts.length
  if (!n) return ''
  if (n === 1) return `M${fmt(pts[0][0])} ${fmt(pts[0][1])}Z`
  if (n === 2) {
    return `M${fmt(pts[0][0])} ${fmt(pts[0][1])}L${fmt(pts[1][0])} ${fmt(pts[1][1])}Z`
  }
  let d = `M${fmt(pts[0][0])} ${fmt(pts[0][1])}`
  for (let i = 0; i < n; i++) {
    if (segModeAt(modes, i) === 'line') {
      const z = pts[(i + 1) % n]
      d += `L${fmt(z[0])} ${fmt(z[1])}`
    } else {
      const b = curveSegmentControls(pts, i, smooth, arcs, modes, bodySide, curvAt(curvs, i), handles)
      d += `C${fmt(b[1][0])} ${fmt(b[1][1])} ${fmt(b[2][0])} ${fmt(b[2][1])} ${fmt(b[3][0])} ${fmt(b[3][1])}`
    }
  }
  return d + 'Z'
}

/**
 * 把一批笔画序列化为 SVG 文档字符串。
 * 每条笔画一个 <path>，外轮廓与内部空白拼进同一 d，用 evenodd 挖孔。
 * viewBox 使用图像像素坐标，不写死 width/height —— 显示尺寸交给容器，
 * 因此放大不经过重采样，边缘始终锐利。
 */
export function strokesToSvg(strokes, options = {}) {
  const w = Math.max(1, Math.round(Number(options.width) || 1))
  const h = Math.max(1, Math.round(Number(options.height) || 1))
  const smooth = Number.isFinite(options.smooth) ? options.smooth : 2
  const paths = []
  for (const s of strokes || []) {
    if (!s) continue
    let d = arcToPath(
      s.outer || [], smooth, s.arcs?.outer, s.segModes?.outer,
      s.segCurv?.outer, s.handles?.outer, 1)
    if (!d) continue
    const holes = s.holes || []
    for (let hi = 0; hi < holes.length; hi++) {
      const hpath = arcToPath(
        holes[hi] || [], smooth, s.arcs?.holes?.[hi], s.segModes?.holes?.[hi],
        s.segCurv?.holes?.[hi], s.handles?.holes?.[hi], -1)
      if (hpath) d += hpath
    }
    paths.push(`<path fill-rule="evenodd" d="${d}"/>`)
  }
  const body = paths.join('\n  ')
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}" fill="#000">\n  ${body}\n</svg>`
}
