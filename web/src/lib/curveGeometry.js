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


function parsePathD(d) {
  const tokens = String(d || '').match(/[MLCZ]|-?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?/gi) || []
  const nums = []
  const cmds = []
  for (const t of tokens) {
    if (/^[MLCZ]$/i.test(t)) cmds.push({ c: t.toUpperCase(), i: nums.length })
    else nums.push(Number(t))
  }
  const out = []
  let cur = null
  let startPt = null
  const readPair = () => {
    if (i + 2 > nums.length) return null
    const p = [nums[i], nums[i + 1]]
    i += 2
    if (!p.every(Number.isFinite)) return null
    return p
  }
  const samePt = (a, b) => !!a && !!b && Math.abs(a[0] - b[0]) < 0.01 && Math.abs(a[1] - b[1]) < 0.01
  let i = 0
  for (const cmd of cmds) {
    i = cmd.i
    if (cmd.c === 'M') {
      const p = readPair(); if (!p) break
      cur = p; startPt = p
      out.push({ points: [p], modes: [], handles: [{ in: null, out: null, mode: 'corner' }], closed: false })
    } else if (cmd.c === 'L') {
      const p = readPair(); if (!p || !out.length) break
      const contour = out[out.length - 1]
      if (startPt && samePt(p, startPt) && contour.points.length >= 2) {
        contour.modes.push('line'); contour.closed = true; cur = startPt; continue
      }
      contour.points.push(p)
      contour.modes.push('line')
      contour.handles.push({ in: null, out: null, mode: 'corner' })
      cur = p
    } else if (cmd.c === 'C') {
      const c1 = readPair(); const c2 = readPair(); const p = readPair()
      if (!c1 || !c2 || !p || !out.length) break
      const contour = out[out.length - 1]
      const prev = contour.points[contour.points.length - 1] || cur
      const idxPrev = contour.points.length - 1
      const inRel = { x: c2[0] - p[0], y: c2[1] - p[1] }
      const outRel = { x: c1[0] - prev[0], y: c1[1] - prev[1] }
      const prevH = contour.handles[idxPrev] || { in: null, out: null, mode: 'corner' }
      contour.handles[idxPrev] = { ...prevH, out: outRel, mode: smoothHandleMode(prevH.in, outRel, prevH.mode) }
      if (startPt && samePt(p, startPt) && contour.points.length >= 2) {
        contour.modes.push('curve')
        const h0 = contour.handles[0] || { in: null, out: null, mode: 'corner' }
        contour.handles[0] = { ...h0, in: inRel, mode: smoothHandleMode(inRel, h0.out, h0.mode) }
        contour.closed = true; cur = startPt; continue
      }
      contour.points.push(p)
      contour.modes.push('curve')
      contour.handles.push({ in: inRel, out: null, mode: 'corner' })
      cur = p
    } else if (cmd.c === 'Z') {
      const contour = out[out.length - 1]
      if (contour) contour.closed = true
      cur = startPt
    }
  }
  for (const contour of out) {
    contour.handles = (contour.handles || []).map(h => {
      if (!h) return { in: null, out: null, mode: 'corner' }
      const mode = (h.in && h.out) ? smoothHandleMode(h.in, h.out, h.mode) : (h.mode || 'corner')
      return { in: h.in || null, out: h.out || null, mode }
    })
    const n = contour.points.length
    // Missing closing segment (implicit Z) defaults to line for polygons / curve otherwise.
    while (contour.modes.length < n) contour.modes.push(contour.closed ? 'line' : 'curve')
    if (contour.modes.length > n) contour.modes.length = n
    while (contour.handles.length < n) contour.handles.push({ in: null, out: null, mode: 'corner' })
    if (contour.handles.length > n) contour.handles.length = n
  }
  return out.filter(c => Array.isArray(c.points) && c.points.length >= 2)
}

function smoothHandleMode(inH, outH, fallback = 'smooth') {
  if (!inH || !outH) return fallback || 'corner'
  const il = Math.hypot(inH.x, inH.y)
  const ol = Math.hypot(outH.x, outH.y)
  if (il < 1e-3 || ol < 1e-3) return 'corner'
  const ix = inH.x / il, iy = inH.y / il
  const ox = outH.x / ol, oy = outH.y / ol
  const cross = Math.abs(ix * oy - iy * ox)
  const dot = ix * ox + iy * oy
  if (dot < -0.985 && cross < 0.08) return 'smooth'
  return 'corner'
}

function contourArea(pts) {
  let a = 0
  for (let i = 0; i < pts.length; i++) {
    const j = (i + 1) % pts.length
    a += pts[i][0] * pts[j][1] - pts[j][0] * pts[i][1]
  }
  return a / 2
}

function pointInSimplePoly(x, y, pts) {
  let inside = false
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const xi = pts[i][0], yi = pts[i][1]
    const xj = pts[j][0], yj = pts[j][1]
    const hit = ((yi > y) !== (yj > y)) && (x < (xj - xi) * (y - yi) / ((yj - yi) || 1e-9) + xi)
    if (hit) inside = !inside
  }
  return inside
}

/**
 * Parse SVG produced by strokesToSvg() back into editable stroke objects.
 * Returns [] when SVG is not in the expected simple format.
 */
export function svgToStrokes(svgText) {
  const svg = String(svgText || '')
  if (!svg.includes('<svg') || !svg.includes('<path')) return []
  const pathRe = /<path\b([^>]*)>/gi
  const strokes = []
  let m
  while ((m = pathRe.exec(svg))) {
    const attrs = m[1] || ''
    const dMatch = attrs.match(/\bd\s*=\s*["']([^"']*)["']/i)
    if (!dMatch) continue
    const contours = parsePathD(dMatch[1])
    if (!contours.length) continue
    const outerC = contours[0]
    const holeCs = contours.slice(1)
    const mk = (c) => {
      const n = c.points.length
      const segModes = Array.from({ length: n }, (_, i) => c.modes[i] ?? 'curve')
      const handles = c.handles.slice(0, n).map(h => ({ in: h?.in ? { ...h.in } : null, out: h?.out ? { ...h.out } : null, mode: h?.mode || 'corner' }))
      while (handles.length < n) handles.push({ in: null, out: null, mode: 'corner' })
      return {
        outer: c.points.map(p => [p[0], p[1]]),
        holes: [],
        arcs: { outer: Array(n).fill(1), holes: [] },
        segModes: { outer: segModes, holes: [] },
        segCurv: { outer: Array(n).fill(1), holes: [] },
        handles: { outer: handles, holes: [] },
      }
    }
    const stroke = mk(outerC)
    for (const hc of holeCs) {
      const h = mk(hc)
      stroke.holes.push(h.outer)
      stroke.arcs.holes.push(h.arcs.outer)
      stroke.segModes.holes.push(h.segModes.outer)
      stroke.segCurv.holes.push(h.segCurv.outer)
      stroke.handles.holes.push(h.handles.outer)
    }
    strokes.push(stroke)
  }
  return strokes
}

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
