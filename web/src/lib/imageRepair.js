// 字迹图片修复工具（纯前端、无第三方依赖）
// 直接原地修改 ImageData.data 字节，供管理后台「图片修复」使用。
//
// 底色模式 mode：
//   - 'transparent' 透明底（PNG，背景 alpha≈0，笔画为前景）
//   - 'light'       白纸黑字（浅底、暗笔画）
//   - 'dark'        黑纸白字（暗底、亮笔画）
//
// autoFillHoles(img, { maxHoleArea }) -> { filledHoles, filledPixels, whitePixels }
//   填充被笔画包围、且面积不大于 maxHoleArea 的「空洞」（背景色连通块，且不接触图片边缘）。
//   filledHoles = 面积>1 的空洞个数；whitePixels = 面积=1 的孤立点个数；
//   filledPixels = 被填像素总数。
//
// removeSpecks(img, { maxArea }) -> { removed, removedPixels }
//   去除面积不大于 maxArea 的孤立前景连通块（杂点），以背景色覆盖。

const ALPHA_BG = 16 // alpha 低于该值视为透明背景
const WHITE_TH = 232 // 近白阈值（白纸底）
const BLACK_TH = 28 // 近黑阈值（黑纸底）

function luma(r, g, b) {
  return 0.299 * r + 0.587 * g + 0.114 * b
}

/**
 * 识别图片底色模式。
 * @param {ImageData} imageData
 * @returns {'transparent'|'light'|'dark'}
 */
export function detectMode(imageData) {
  if (!imageData || !imageData.data || !imageData.width || !imageData.height) {
    return 'transparent'
  }
  const { data, width, height } = imageData
  const total = width * height
  const step = Math.max(1, Math.floor(total / 8000)) // 最多采样约 8000 点
  let sampled = 0
  let transparent = 0
  let opaque = 0
  let sumLuma = 0

  for (let p = 0; p < total; p += step) {
    const i = p * 4
    sampled++
    if (data[i + 3] < ALPHA_BG) {
      transparent++
      continue
    }
    opaque++
    sumLuma += luma(data[i], data[i + 1], data[i + 2])
  }

  if (!sampled) return 'transparent'
  // 透明区域占比明显，则按透明底处理（透明底优先，避免把透明当黑底）
  if (transparent / sampled > 0.15) return 'transparent'
  if (opaque > 0) {
    const avg = sumLuma / opaque
    return avg >= 128 ? 'light' : 'dark'
  }
  return 'transparent'
}

/**
 * 根据模式生成背景判定函数与默认背景色。
 * @param {'transparent'|'light'|'dark'} mode
 * @param {Uint8ClampedArray} data
 */
function makeClassifiers(mode, data) {
  if (mode === 'transparent') {
    return {
      isBg: (i) => data[i + 3] < ALPHA_BG,
      bgColor: [0, 0, 0, 0],
    }
  }
  if (mode === 'light') {
    return {
      isBg: (i) =>
        data[i + 3] >= ALPHA_BG &&
        data[i] >= WHITE_TH &&
        data[i + 1] >= WHITE_TH &&
        data[i + 2] >= WHITE_TH,
      bgColor: [255, 255, 255, 255],
    }
  }
  // dark
  return {
    isBg: (i) =>
      data[i + 3] >= ALPHA_BG &&
      data[i] <= BLACK_TH &&
      data[i + 1] <= BLACK_TH &&
      data[i + 2] <= BLACK_TH,
    bgColor: [0, 0, 0, 255],
  }
}

/**
 * 采样空洞四周的前景（墨色）平均颜色，作为透明底补洞的填充色。
 */
function sampleInkAround(data, width, height, region) {
  let r = 0
  let g = 0
  let b = 0
  let n = 0
  const seen = new Set()
  for (let k = 0; k < region.length; k++) {
    const p = region[k]
    const x = p % width
    const y = (p - x) / width
    if (x > 0) collect(p - 1)
    if (x < width - 1) collect(p + 1)
    if (y > 0) collect(p - width)
    if (y < height - 1) collect(p + width)
  }
  function collect(q) {
    if (seen.has(q)) return
    seen.add(q)
    const i = q * 4
    if (data[i + 3] >= ALPHA_BG) {
      r += data[i]
      g += data[i + 1]
      b += data[i + 2]
      n++
    }
  }
  if (!n) return [0, 0, 0, 255]
  return [Math.round(r / n), Math.round(g / n), Math.round(b / n), 255]
}

/**
 * 智能补洞：填充被包围的小面积背景空洞。
 * @param {ImageData} imageData
 * @param {{maxHoleArea?: number}} [opts]
 * @returns {{filledHoles:number, filledPixels:number, whitePixels:number}}
 */
export function autoFillHoles(imageData, { maxHoleArea = 64 } = {}) {
  const res = { filledHoles: 0, filledPixels: 0, whitePixels: 0 }
  if (!imageData || !imageData.data) return res
  const { data, width, height } = imageData
  if (!width || !height) return res
  const total = width * height

  const mode = detectMode(imageData)
  const { isBg } = makeClassifiers(mode, data)

  const bg = new Uint8Array(total)
  for (let p = 0; p < total; p++) {
    if (isBg(p * 4)) bg[p] = 1
  }

  const visited = new Uint8Array(total)
  const stack = new Int32Array(total)
  const region = []

  for (let start = 0; start < total; start++) {
    if (!bg[start] || visited[start]) continue

    region.length = 0
    let sp = 0
    stack[sp++] = start
    visited[start] = 1
    let touchesBorder = false

    while (sp > 0) {
      const p = stack[--sp]
      region.push(p)
      const x = p % width
      const y = (p - x) / width
      if (x === 0 || y === 0 || x === width - 1 || y === height - 1) touchesBorder = true

      if (x > 0) {
        const q = p - 1
        if (bg[q] && !visited[q]) {
          visited[q] = 1
          stack[sp++] = q
        }
      }
      if (x < width - 1) {
        const q = p + 1
        if (bg[q] && !visited[q]) {
          visited[q] = 1
          stack[sp++] = q
        }
      }
      if (y > 0) {
        const q = p - width
        if (bg[q] && !visited[q]) {
          visited[q] = 1
          stack[sp++] = q
        }
      }
      if (y < height - 1) {
        const q = p + width
        if (bg[q] && !visited[q]) {
          visited[q] = 1
          stack[sp++] = q
        }
      }
    }

    // 接触边缘 = 外部背景，不修补
    if (touchesBorder) continue
    const area = region.length
    if (area > maxHoleArea) continue

    let fill
    if (mode === 'transparent') fill = sampleInkAround(data, width, height, region)
    else if (mode === 'light') fill = [0, 0, 0, 255]
    else fill = [255, 255, 255, 255]

    for (let k = 0; k < region.length; k++) {
      const i = region[k] * 4
      data[i] = fill[0]
      data[i + 1] = fill[1]
      data[i + 2] = fill[2]
      data[i + 3] = fill[3]
    }

    if (area <= 1) res.whitePixels += area
    else res.filledHoles += 1
    res.filledPixels += area
  }

  return res
}

/**
 * 去除孤立杂点（小面积前景连通块）。
 * @param {ImageData} imageData
 * @param {{maxArea?: number}} [opts]
 * @returns {{removed:number, removedPixels:number}}
 */
export function removeSpecks(imageData, { maxArea = 8 } = {}) {
  const res = { removed: 0, removedPixels: 0 }
  if (!imageData || !imageData.data) return res
  const { data, width, height } = imageData
  if (!width || !height) return res
  const total = width * height

  const mode = detectMode(imageData)
  const { isBg, bgColor } = makeClassifiers(mode, data)

  const fg = new Uint8Array(total)
  for (let p = 0; p < total; p++) {
    if (!isBg(p * 4)) fg[p] = 1
  }

  const visited = new Uint8Array(total)
  const stack = new Int32Array(total)
  const region = []

  for (let start = 0; start < total; start++) {
    if (!fg[start] || visited[start]) continue

    region.length = 0
    let sp = 0
    stack[sp++] = start
    visited[start] = 1

    while (sp > 0) {
      const p = stack[--sp]
      region.push(p)
      const x = p % width
      const y = (p - x) / width

      if (x > 0) {
        const q = p - 1
        if (fg[q] && !visited[q]) {
          visited[q] = 1
          stack[sp++] = q
        }
      }
      if (x < width - 1) {
        const q = p + 1
        if (fg[q] && !visited[q]) {
          visited[q] = 1
          stack[sp++] = q
        }
      }
      if (y > 0) {
        const q = p - width
        if (fg[q] && !visited[q]) {
          visited[q] = 1
          stack[sp++] = q
        }
      }
      if (y < height - 1) {
        const q = p + width
        if (fg[q] && !visited[q]) {
          visited[q] = 1
          stack[sp++] = q
        }
      }
    }

    if (region.length <= maxArea) {
      for (let k = 0; k < region.length; k++) {
        const i = region[k] * 4
        data[i] = bgColor[0]
        data[i + 1] = bgColor[1]
        data[i + 2] = bgColor[2]
        data[i + 3] = bgColor[3]
      }
      res.removed += 1
      res.removedPixels += region.length
    }
  }

  return res
}

/**
 * 平滑主体边缘（消锯齿 / 消坑洼）：按「轮廓几何」重建亚像素覆盖率，而不是模糊图像。
 *
 * 依据书法轮廓矢量化的通行做法（取轮廓折线 → 在平滑后的曲率函数上找特征点，
 * 也就是笔锋、顿笔、转折 → 特征点之间再沿轮廓弧长平滑）：
 * 1. 沿像素边界取出闭合折线；扫描/二值化造成的「台阶」就是这条折线上的等距锯齿。
 * 2. 用 ±4 点的带符号转角 + 两轮平滑求曲率，曲率局部极大且超过约 40° 判为角点。
 *    锯齿的转角左右交替、净转角接近 0，因此不会被误判为角点。
 * 3. 角点固定不动，角点之间只沿轮廓方向做高斯平滑：
 *    直边被平滑后仍是同一条直线（不会被推歪），1px 台阶与 2~3px 坑洼被抹平，
 *    而笔锋棱角原地保留 —— 这就是「平滑但不柔化」。
 * 4. 覆盖率 = clamp(0.5 - 有符号距离)，即像素中心到平滑后轮廓的几何距离，
 *    是严格的面积覆盖率（45° 边缘处正好 0.5），只写入轮廓两侧约 1.5px。
 * 主体内部与远处背景一个字节都不改；过小的闭合环（飞白、墨点）整体跳过。
 * @param {ImageData} imageData
 * @param {{sigma?:number, cornerTurn?:number, minLoopPoints?:number}} [options]
 * @returns {{pixels:number, loops:number}}
 */
export function smoothEdges(imageData, options) {
  const opt = options || {}
  const res = { pixels: 0, loops: 0, corners: 0, points: 0 }
  if (!imageData || !imageData.data) return res
  const { data, width, height } = imageData
  if (!width || !height) return res
  const total = width * height
  const sigma = opt.sigma == null ? 2 : opt.sigma
  const cornerTurn = opt.cornerTurn == null ? 0.7 : opt.cornerTurn
  const minLoopPoints = opt.minLoopPoints == null ? 10 : opt.minLoopPoints
  const minCornerRise = opt.minCornerRise == null ? 2.2 : opt.minCornerRise

  const mode = detectMode(imageData)
  // 核心主体遮罩：只取“确定是笔画”的像素，边界过渡交给覆盖率计算。
  // 阈值取 0.5（alpha 128 / 亮度 128）而不是更高：重建后的 alpha 在轮廓处正好是 128，
  // 所以再次执行时取到的仍是同一条轮廓 —— 反复点击不会让边缘一点点爬动。
  const core = new Uint8Array(total)
  for (let p = 0; p < total; p++) {
    const i = p * 4
    if (data[i + 3] < 16) { core[p] = 0; continue }
    if (mode === 'transparent') core[p] = data[i + 3] >= 128 ? 1 : 0
    else if (mode === 'light') core[p] = luma(data[i], data[i + 1], data[i + 2]) < 128 ? 1 : 0
    else core[p] = luma(data[i], data[i + 1], data[i + 2]) >= 128 ? 1 : 0
  }
  const at = (x, y) => (x < 0 || y < 0 || x >= width || y >= height) ? 0 : core[y * width + x]

  // ---- 1) 轮廓折线：沿像素边界走，内部始终在左侧
  const W2 = width + 2
  const keyOf = (x, y) => y * W2 + x
  const keyX = (k) => k % W2
  const keyY = (k) => (k - (k % W2)) / W2
  const eA = []
  const eB = []
  const outAt = new Map()
  const addEdge = (x1, y1, x2, y2) => {
    const a = keyOf(x1, y1)
    const id = eA.length
    eA.push(a)
    eB.push(keyOf(x2, y2))
    const list = outAt.get(a)
    if (list) list.push(id)
    else outAt.set(a, [id])
  }
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (!core[y * width + x]) continue
      if (!at(x, y - 1)) addEdge(x, y, x + 1, y)
      if (!at(x + 1, y)) addEdge(x + 1, y, x + 1, y + 1)
      if (!at(x, y + 1)) addEdge(x + 1, y + 1, x, y + 1)
      if (!at(x - 1, y)) addEdge(x, y + 1, x, y)
    }
  }
  if (!eA.length) return res

  // ---- 2) 串成闭合环（对角相接处取转角最大的出边，保持两环分离）
  const used = new Uint8Array(eA.length)
  const loops = []
  for (let s = 0; s < eA.length; s++) {
    if (used[s]) continue
    const pts = []
    let cur = s
    while (cur >= 0 && !used[cur]) {
      used[cur] = 1
      const a = eA[cur]
      const b = eB[cur]
      pts.push(keyX(a), keyY(a))
      let next = -1
      const cands = outAt.get(b)
      if (cands) {
        const dx = keyX(b) - keyX(a)
        const dy = keyY(b) - keyY(a)
        let best = -Math.PI * 2
        for (let q = 0; q < cands.length; q++) {
          const id = cands[q]
          if (used[id]) continue
          const cx = keyX(eB[id]) - keyX(b)
          const cy = keyY(eB[id]) - keyY(b)
          const t = Math.atan2(dx * cy - dy * cx, dx * cx + dy * cy)
          if (t > best) { best = t; next = id }
        }
      }
      cur = next
    }
    if (pts.length >= 8) loops.push(pts)
  }
  if (!loops.length) return res

  // ---- 3) 角点检测 + 沿弧长高斯平滑
  const radius = Math.max(1, Math.round(sigma * 2.5))
  const gw = new Float64Array(radius * 2 + 1)
  let gsum = 0
  for (let d = -radius; d <= radius; d++) {
    const v = Math.exp(-(d * d) / (2 * sigma * sigma))
    gw[d + radius] = v
    gsum += v
  }
  for (let d = 0; d < gw.length; d++) gw[d] /= gsum

  const smoothLoops = []
  const toLoop = (flat) => {
    const n = flat.length / 2
    const x = new Float64Array(n)
    const y = new Float64Array(n)
    for (let i = 0; i < n; i++) {
      x[i] = flat[i * 2]
      y[i] = flat[i * 2 + 1]
    }
    return { x, y, n }
  }

  for (let li = 0; li < loops.length; li++) {
    const src = loops[li]
    const n = src.length / 2
    if (n < minLoopPoints) { smoothLoops.push(toLoop(src)); continue }
    // 带符号转角（±4 点，正好覆盖一整个锯齿周期），再平滑两轮压掉锯齿
    let k = new Float64Array(n)
    const w = 4
    for (let i = 0; i < n; i++) {
      const i0 = (i - w + n) % n
      const i1 = (i + w) % n
      const ax = src[i0 * 2]
      const ay = src[i0 * 2 + 1]
      const bx = src[i * 2]
      const by = src[i * 2 + 1]
      const cx = src[i1 * 2]
      const cy = src[i1 * 2 + 1]
      const v1x = bx - ax
      const v1y = by - ay
      const v2x = cx - bx
      const v2y = cy - by
      k[i] = Math.atan2(v1x * v2y - v1y * v2x, v1x * v2x + v1y * v2y)
    }
    for (let r = 0; r < 2; r++) {
      const o = new Float64Array(n)
      for (let i = 0; i < n; i++) o[i] = (k[(i - 1 + n) % n] + 2 * k[i] + k[(i + 1) % n]) / 4
      k = o
    }
    // 环的朝向：外轮廓为正、孔洞为负，孔洞里“墨的凸角”转向符号相反
    let area2 = 0
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n
      area2 += src[i * 2] * src[j * 2 + 1] - src[j * 2] * src[i * 2 + 1]
    }
    const flip = area2 < 0 ? -1 : 1
    const cand = []
    for (let i = 0; i < n; i++) {
      const v = k[i] * flip
      // 只把“墨凸出去”的角当笔锋（顿笔、转折、出锋）；凹口（纸纤维、洇墨坑洼）按坑洼抹平
      if (v < cornerTurn) continue
      if (v < Math.abs(k[(i - 1 + n) % n])) continue
      if (v < Math.abs(k[(i + 1) % n])) continue
      cand.push(i)
    }
    // 伪角点过滤（两个尺度）：真正的笔锋要“凸出得够高”且“周围没有别的角”，
    // 1~2px 的毛刺、凹坑、波浪既凸不出 2px，也会和相邻的角成对出现。
    const cornerIdx = []
    for (let i = 0; i < cand.length; i++) {
      const c = cand[i]
      const cx = src[c * 2]
      const cy = src[c * 2 + 1]
      let near = false
      for (let j = 0; j < cand.length && !near; j++) {
        if (j === i) continue
        const dx = src[cand[j] * 2] - cx
        const dy = src[cand[j] * 2 + 1] - cy
        if (dx * dx + dy * dy < 36) near = true
      }
      if (near) continue
      // 角点相对 ±4 点弦的高度（像素），低于阈值视为轮廓噪声
      const a1 = (c - 4 + n) % n
      const a2 = (c + 4) % n
      const ax = src[a1 * 2]
      const ay = src[a1 * 2 + 1]
      const ex = src[a2 * 2] - ax
      const ey = src[a2 * 2 + 1] - ay
      const len = Math.hypot(ex, ey) || 1
      const rise = Math.abs((cx - ax) * ey - (cy - ay) * ex) / len
      if (rise < minCornerRise) continue
      cornerIdx.push(c)
    }
    res.corners += cornerIdx.length
    res.points += n

    const outX = new Float64Array(n)
    const outY = new Float64Array(n)
    for (let i = 0; i < n; i++) {
      outX[i] = src[i * 2]
      outY[i] = src[i * 2 + 1]
    }
    // 角点（含首尾）原地不动，中间点沿弧长做 Taubin 平滑：
    // 先正向高斯去掉像素台阶/锯齿，再微反向恢复被磨掉的弧线饱满度。
    // 毛笔边缘特征：弧线要圆润饱满（不是瘪掉的直线），角点/笔锋要硬。
    // 端点按段内镜像取样，不把角点拖进弧线。
    const laplaceSeg = (ax, ay, start, span, sign) => {
      if (span < 3) return
      const bx = new Float64Array(span + 1)
      const by = new Float64Array(span + 1)
      for (let t = 0; t <= span; t++) {
        const idx = (start + t) % n
        bx[t] = ax[idx]
        by[t] = ay[idx]
      }
      for (let t = 1; t < span; t++) {
        let sx = 0
        let sy = 0
        let sw = 0
        for (let d = -radius; d <= radius; d++) {
          let u = t + d
          if (u < 0) u = -u
          if (u > span) u = span - (u - span)
          if (u < 0) u = 0
          if (u > span) u = span
          const wgt = gw[d + radius]
          sx += bx[u] * wgt
          sy += by[u] * wgt
          sw += wgt
        }
        sx /= sw
        sy /= sw
        // sign=+1 正向平滑，sign<0 反向（Taubin 去收缩），恢复弧线体量
        const idx = (start + t) % n
        ax[idx] = bx[t] + sign * (sx - bx[t])
        ay[idx] = by[t] + sign * (sy - by[t])
      }
    }
    const smoothSeg = (start, span) => {
      if (span < 3) return
      laplaceSeg(outX, outY, start, span, 1)
      // 反向量略小于正向，去掉高斯收缩但不制造新锯齿
      laplaceSeg(outX, outY, start, span, -0.35)
    }
    const m = cornerIdx.length
    if (m === 0) {
      smoothSeg(0, n)
    } else if (m === 1) {
      smoothSeg(cornerIdx[0], n)
    } else {
      for (let j = 0; j < m; j++) {
        const a = cornerIdx[j]
        const b = cornerIdx[(j + 1) % m]
        const span = (b - a + n) % n
        if (span >= 3) smoothSeg(a, span)
      }
    }
    smoothLoops.push({ x: outX, y: outY, n })
  }

  // ---- 4) 覆盖率 = clamp(0.5 - 有符号距离)，只在轮廓附近写入
  const CELL = 4
  const nbx = Math.ceil((width + 1) / CELL) + 1
  const nby = Math.ceil((height + 1) / CELL) + 1
  const buckets = new Array(nbx * nby)
  const sx1 = []
  const sy1 = []
  const sx2 = []
  const sy2 = []
  const band = new Uint8Array(total)
  const pushSeg = (x1, y1, x2, y2) => {
    const id = sx1.length
    sx1.push(x1)
    sy1.push(y1)
    sx2.push(x2)
    sy2.push(y2)
    const lox = Math.min(x1, x2)
    const hix = Math.max(x1, x2)
    const loy = Math.min(y1, y2)
    const hiy = Math.max(y1, y2)
    let cx0 = Math.floor(lox / CELL)
    let cx1 = Math.floor(hix / CELL)
    let cy0 = Math.floor(loy / CELL)
    let cy1 = Math.floor(hiy / CELL)
    if (cx0 < 0) cx0 = 0
    if (cy0 < 0) cy0 = 0
    if (cx1 > nbx - 1) cx1 = nbx - 1
    if (cy1 > nby - 1) cy1 = nby - 1
    for (let by = cy0; by <= cy1; by++) {
      for (let bx = cx0; bx <= cx1; bx++) {
        const bi = by * nbx + bx
        if (buckets[bi]) buckets[bi].push(id)
        else buckets[bi] = [id]
      }
    }
    // 标记写入带：线段外扩 2px
    let px0 = Math.floor(lox) - 2
    let px1 = Math.floor(hix) + 2
    let py0 = Math.floor(loy) - 2
    let py1 = Math.floor(hiy) + 2
    if (px0 < 0) px0 = 0
    if (py0 < 0) py0 = 0
    if (px1 > width - 1) px1 = width - 1
    if (py1 > height - 1) py1 = height - 1
    for (let y = py0; y <= py1; y++) {
      const row = y * width
      for (let x = px0; x <= px1; x++) band[row + x] = 1
    }
  }
  for (let li = 0; li < smoothLoops.length; li++) {
    const lp = smoothLoops[li]
    for (let i = 0; i < lp.n; i++) {
      const j = i + 1 === lp.n ? 0 : i + 1
      pushSeg(lp.x[i], lp.y[i], lp.x[j], lp.y[j])
    }
  }
  res.loops = smoothLoops.length

  // 邻近墨色（核心遮罩内像素的平均 RGB），给新增的半透明像素上色
  function inkNear(x, y) {
    let r = 0
    let g = 0
    let b = 0
    let n = 0
    for (let dy = -1; dy <= 1; dy++) {
      const yy = y + dy
      if (yy < 0 || yy >= height) continue
      for (let dx = -1; dx <= 1; dx++) {
        const xx = x + dx
        if (xx < 0 || xx >= width) continue
        const q = yy * width + xx
        if (!core[q]) continue
        const i = q * 4
        r += data[i]
        g += data[i + 1]
        b += data[i + 2]
        n++
      }
    }
    if (!n) return null
    return [r / n, g / n, b / n]
  }

  const bg = mode === 'light' ? [255, 255, 255] : mode === 'dark' ? [0, 0, 0] : null
  const searchR = 1
  for (let y = 0; y < height; y++) {
    const row = y * width
    for (let x = 0; x < width; x++) {
      const p = row + x
      if (!band[p]) continue
      const cx = x + 0.5
      const cy = y + 0.5
      let best = Infinity
      const bx0 = Math.max(0, Math.floor(cx / CELL) - searchR)
      const bx1 = Math.min(nbx - 1, Math.floor(cx / CELL) + searchR)
      const by0 = Math.max(0, Math.floor(cy / CELL) - searchR)
      const by1 = Math.min(nby - 1, Math.floor(cy / CELL) + searchR)
      for (let by = by0; by <= by1; by++) {
        for (let bx = bx0; bx <= bx1; bx++) {
          const list = buckets[by * nbx + bx]
          if (!list) continue
          for (let q = 0; q < list.length; q++) {
            const id = list[q]
            const ax = sx1[id]
            const ay = sy1[id]
            const ex = sx2[id] - ax
            const ey = sy2[id] - ay
            const len2 = ex * ex + ey * ey
            let t = len2 > 0 ? ((cx - ax) * ex + (cy - ay) * ey) / len2 : 0
            if (t < 0) t = 0
            else if (t > 1) t = 1
            const dx = cx - (ax + ex * t)
            const dy = cy - (ay + ey * t)
            const d2 = dx * dx + dy * dy
            if (d2 < best) best = d2
          }
        }
      }
      if (best === Infinity) continue
      const dist = Math.sqrt(best)
      let c = 0.5 + (core[p] ? dist : -dist)
      if (c < 0) c = 0
      else if (c > 1) c = 1
      const a = Math.round(c * 255)
      const i = p * 4
      if (mode === 'transparent') {
        if (a === data[i + 3]) continue
        if (a === 0) {
          data[i + 3] = 0
          res.pixels++
          continue
        }
        const ink = inkNear(x, y)
        if (!ink) continue
        data[i] = Math.round(ink[0])
        data[i + 1] = Math.round(ink[1])
        data[i + 2] = Math.round(ink[2])
        data[i + 3] = a
        res.pixels++
      } else {
        if (c >= 0.998) {
          const ink = inkNear(x, y)
          if (!ink) continue
          const r = Math.round(ink[0])
          const g = Math.round(ink[1])
          const b = Math.round(ink[2])
          if (data[i] === r && data[i + 1] === g && data[i + 2] === b && data[i + 3] === 255) continue
          data[i] = r
          data[i + 1] = g
          data[i + 2] = b
          data[i + 3] = 255
          res.pixels++
          continue
        }
        if (c <= 0.002) {
          if (data[i] === bg[0] && data[i + 1] === bg[1] && data[i + 2] === bg[2] && data[i + 3] === 255) continue
          data[i] = bg[0]
          data[i + 1] = bg[1]
          data[i + 2] = bg[2]
          data[i + 3] = 255
          res.pixels++
          continue
        }
        const ink = inkNear(x, y)
        if (!ink) continue
        const r = Math.round(ink[0] * c + bg[0] * (1 - c))
        const g = Math.round(ink[1] * c + bg[1] * (1 - c))
        const b = Math.round(ink[2] * c + bg[2] * (1 - c))
        if (data[i] === r && data[i + 1] === g && data[i + 2] === b && data[i + 3] === 255) continue
        data[i] = r
        data[i + 1] = g
        data[i + 2] = b
        data[i + 3] = 255
        res.pixels++
      }
    }
  }

  return res
}

// ---------------------------------------------------------------------------
// 边缘曲线：外曲线 = 每个连通笔画的外轮廓；内曲线 = 笔画内部被围住的空白区域。
// 坐标统一为输入 ImageData 的像素角点坐标（与画布 backing store 一致），
// 便于叠加显示、拖动锚点、做点在多边形内的绘制拦截。
// ---------------------------------------------------------------------------

/** 与 smoothEdges 一致的核心前景遮罩：只取确定是笔画的像素。 */
function buildCurveCore(data, width, height, mode) {
  const core = new Uint8Array(width * height)
  for (let p = 0; p < core.length; p++) {
    const i = p * 4
    if (data[i + 3] < 16) continue
    if (mode === 'transparent') core[p] = data[i + 3] >= 128 ? 1 : 0
    else if (mode === 'light') core[p] = luma(data[i], data[i + 1], data[i + 2]) < 128 ? 1 : 0
    else core[p] = luma(data[i], data[i + 1], data[i + 2]) >= 128 ? 1 : 0
  }
  return core
}

/** 8 邻域连通域标记，返回 labels 与每个连通域的像素数、bbox。 */
function labelCurveComponents(core, width, height) {
  const total = width * height
  const labels = new Int32Array(total).fill(-1)
  const comps = []
  const stack = new Int32Array(total)
  for (let s = 0; s < total; s++) {
    if (!core[s] || labels[s] >= 0) continue
    const id = comps.length
    let sp = 0
    stack[sp++] = s
    labels[s] = id
    let count = 0
    let x0 = width, y0 = height, x1 = -1, y1 = -1
    while (sp > 0) {
      const p = stack[--sp]
      count++
      const x = p % width
      const y = (p - x) / width
      if (x < x0) x0 = x
      if (x > x1) x1 = x
      if (y < y0) y0 = y
      if (y > y1) y1 = y
      for (let dy = -1; dy <= 1; dy++) {
        const yy = y + dy
        if (yy < 0 || yy >= height) continue
        for (let dx = -1; dx <= 1; dx++) {
          if (!dx && !dy) continue
          const xx = x + dx
          if (xx < 0 || xx >= width) continue
          const q = yy * width + xx
          if (core[q] && labels[q] < 0) {
            labels[q] = id
            stack[sp++] = q
          }
        }
      }
    }
    comps.push({ id, count, bbox: { x0, y0, x1, y1 } })
  }
  return { labels, comps }
}

/** 追踪单个连通域的边界环；内部在左侧，外环与洞环方向相反。 */
function traceCurveLoops(core, labels, width, height, compId) {
  const W2 = width + 2
  const keyOf = (x, y) => y * W2 + x
  const keyX = (k) => k % W2
  const keyY = (k) => (k - (k % W2)) / W2
  const eA = []
  const eB = []
  const outAt = new Map()
  const addEdge = (x1, y1, x2, y2) => {
    const a = keyOf(x1, y1)
    const id = eA.length
    eA.push(a)
    eB.push(keyOf(x2, y2))
    const list = outAt.get(a)
    if (list) list.push(id)
    else outAt.set(a, [id])
  }
  const owned = (x, y) => x >= 0 && y >= 0 && x < width && y < height && labels[y * width + x] === compId
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (labels[y * width + x] !== compId) continue
      if (!owned(x, y - 1)) addEdge(x, y, x + 1, y)
      if (!owned(x + 1, y)) addEdge(x + 1, y, x + 1, y + 1)
      if (!owned(x, y + 1)) addEdge(x + 1, y + 1, x, y + 1)
      if (!owned(x - 1, y)) addEdge(x, y + 1, x, y)
    }
  }
  if (!eA.length) return []
  const used = new Uint8Array(eA.length)
  const loops = []
  for (let s = 0; s < eA.length; s++) {
    if (used[s]) continue
    const flat = []
    let cur = s
    while (cur >= 0 && !used[cur]) {
      used[cur] = 1
      const a = eA[cur]
      const b = eB[cur]
      flat.push(keyX(a), keyY(a))
      let next = -1
      const cands = outAt.get(b)
      if (cands) {
        const dx = keyX(b) - keyX(a)
        const dy = keyY(b) - keyY(a)
        let best = -Math.PI * 2
        for (let q = 0; q < cands.length; q++) {
          const id = cands[q]
          if (used[id]) continue
          const cx = keyX(eB[id]) - keyX(b)
          const cy = keyY(eB[id]) - keyY(b)
          const t = Math.atan2(dx * cy - dy * cx, dx * cx + dy * cy)
          if (t > best) { best = t; next = id }
        }
      }
      cur = next
    }
    if (flat.length >= 8) loops.push(flat)
  }
  return loops
}

function loopSignedArea(pts) {
  let a = 0
  for (let i = 0; i < pts.length; i += 2) {
    const j = (i + 2) % pts.length
    a += pts[i] * pts[j + 1] - pts[j] * pts[i + 1]
  }
  return a / 2
}

/** 边界环平铺数组 → 顶点列（去掉相邻重复点与闭合重复点），顶点全部落在真实像素边缘上。 */
function loopToPoints(flat) {
  const pts = []
  const n = flat.length / 2
  for (let i = 0; i < n; i++) {
    const x = flat[i * 2], y = flat[i * 2 + 1]
    const last = pts[pts.length - 1]
    if (last && last[0] === x && last[1] === y) continue
    pts.push([x, y])
  }
  if (pts.length > 1) {
    const a = pts[0], b = pts[pts.length - 1]
    if (a[0] === b[0] && a[1] === b[1]) pts.pop()
  }
  return pts
}

/** RDP，按索引保留原始边界顶点（不新造点、不平移点）。 */
function rdpOpenIndices(pts, a, b, eps) {
  if (b <= a) return b === a ? [a] : []
  const keep = new Uint8Array(b - a + 1)
  keep[0] = 1
  keep[b - a] = 1
  const stack = [[a, b]]
  while (stack.length) {
    const [s, e] = stack.pop()
    const ax = pts[s][0], ay = pts[s][1]
    const dx = pts[e][0] - ax, dy = pts[e][1] - ay
    const len2 = dx * dx + dy * dy
    let maxD = -1, idx = -1
    for (let i = s + 1; i < e; i++) {
      const px = pts[i][0] - ax, py = pts[i][1] - ay
      const d = len2 ? Math.abs(px * dy - py * dx) / Math.sqrt(len2) : Math.hypot(px, py)
      if (d > maxD) { maxD = d; idx = i }
    }
    if (maxD > eps && idx > s) {
      keep[idx - a] = 1
      stack.push([s, idx], [idx, e])
    }
  }
  const out = []
  for (let i = a; i <= b; i++) if (keep[i - a]) out.push(i)
  return out
}

/** 闭合轮廓 RDP：返回原始顶点索引（沿环正向升序排列，从 0 开始）。极细轮廓（如 1px 笔画）按容差会退化，逐步收紧容差直到保留足够锚点。 */
function simplifyClosedLoopIndices(pts, eps) {
  const n = pts.length
  if (n < 4) return pts.map((_, i) => i)
  let far = 1, max = -1
  for (let i = 1; i < n; i++) {
    const d = (pts[i][0] - pts[0][0]) ** 2 + (pts[i][1] - pts[0][1]) ** 2
    if (d > max) { max = d; far = i }
  }
  let curEps = eps
  for (let attempt = 0; attempt < 10; attempt++) {
    const head = rdpOpenIndices(pts, 0, far, curEps)
    const tailPts = pts.slice(far).concat([pts[0]])
    const tail = rdpOpenIndices(tailPts, 0, tailPts.length - 1, curEps)
    const out = head.slice()
    for (let q = 1; q < tail.length - 1; q++) out.push(far + tail[q])
    if (out.length >= 4) return out
    curEps *= 0.5
  }
  return pts.map((_, i) => i)
}

/**
 * 尖角加密：拐角过急时，沿真实边界在角点两侧各保留一个近邻顶点（不落在弦上），
 * 让三次曲线在角点附近的圆角半径收小、贴合原边缘，同时锚点仍全部在边缘上。
 */
function densifyCornerIndices(pts, idx, near, minDeg) {
  const n = pts.length, m = idx.length
  if (m < 3) return idx.slice()
  // 沿环从 from 出发按 dir 前进，返回弧长首次 >= target 的顶点；限制在相邻锚点之前。
  const walk = (from, dir, target, limit) => {
    let dist = 0
    let prev = pts[from]
    let i = (from + dir + n) % n
    const maxSteps = dir > 0 ? (limit - from + n) % n : (from - limit + n) % n
    for (let s = 1; s < maxSteps; s++) {
      const cur = pts[i]
      dist += Math.hypot(cur[0] - prev[0], cur[1] - prev[1])
      if (dist >= target) return i
      prev = cur
      i = (i + dir + n) % n
    }
    return -1
  }
  const before = new Map()
  const after = new Map()
  for (let q = 0; q < m; q++) {
    const k = idx[q], prev = idx[(q - 1 + m) % m], next = idx[(q + 1) % m]
    const ax = pts[k][0] - pts[prev][0], ay = pts[k][1] - pts[prev][1]
    const bx = pts[next][0] - pts[k][0], by = pts[next][1] - pts[k][1]
    const la = Math.hypot(ax, ay), lb = Math.hypot(bx, by)
    if (la < 3 || lb < 3) continue
    const cos = (ax * bx + ay * by) / (la * lb)
    const turn = Math.acos(Math.max(-1, Math.min(1, cos))) * 180 / Math.PI
    if (turn < minDeg || turn > 168) continue // 缓弯不补；近 180° 回折形态保持原样
    const target = Math.min(near, Math.min(la, lb) * 0.3)
    if (target < 1.2) continue
    const bwd = walk(k, -1, target, prev)
    const fwd = walk(k, +1, target, next)
    if (bwd >= 0) before.set(q, bwd)
    if (fwd >= 0) after.set(q, fwd)
  }
  if (!before.size && !after.size) return idx.slice()
  const out = []
  for (let q = 0; q < m; q++) {
    const a = idx[q], b = idx[(q + 1) % m]
    out.push(a)
    const total = (b - a + n) % n
    const cands = []
    const af = after.get(q)
    const bf = before.get((q + 1) % m)
    if (af != null) cands.push(af)
    if (bf != null && bf !== af) cands.push(bf)
    cands.sort((u, v) => ((u - a + n) % n) - ((v - a + n) % n))
    for (const v of cands) {
      const dv = (v - a + n) % n
      if (dv > 0 && dv < total && v !== out[out.length - 1]) out.push(v)
    }
  }
  return out
}

function _segCtrlForFit(pts, i, smooth = 2) {
  const n = pts.length
  const p1 = pts[i], p2 = pts[(i + 1) % n], p0 = pts[(i - 1 + n) % n], p3 = pts[(i + 2) % n]
  const v = Math.max(0, Math.min(4, smooth))
  const k = 0.22 + Math.max(0, v - 1) * 0.05
  const tan = (prev, cur, next) => {
    const ax = cur[0] - prev[0], ay = cur[1] - prev[1]
    const bx = next[0] - cur[0], by = next[1] - cur[1]
    const la = Math.hypot(ax, ay) || 1
    const lb = Math.hypot(bx, by) || 1
    let tx = ax / la + bx / lb
    let ty = ay / la + by / lb
    const tl = Math.hypot(tx, ty)
    if (tl < 1e-6) { tx = bx / lb; ty = by / lb } else { tx /= tl; ty /= tl }
    return { tx, ty, len: Math.min(la, lb) * k }
  }
  const t1 = tan(p0, p1, p2)
  const t2 = tan(p1, p2, p3)
  return [p1, [p1[0] + t1.tx * t1.len, p1[1] + t1.ty * t1.len], [p2[0] - t2.tx * t2.len, p2[1] - t2.ty * t2.len], p2]
}
function _sampleCtrlForFit(b, steps = 8) {
  const out = []
  for (let j = 0; j <= steps; j++) {
    const t = j / steps, mt = 1 - t
    out.push([
      mt * mt * mt * b[0][0] + 3 * mt * mt * t * b[1][0] + 3 * mt * t * t * b[2][0] + t * t * t * b[3][0],
      mt * mt * mt * b[0][1] + 3 * mt * mt * t * b[1][1] + 3 * mt * t * t * b[2][1] + t * t * t * b[3][1],
    ])
  }
  return out
}
function _ptSegDistFit(px, py, ax, ay, bx, by) {
  const dx = bx - ax, dy = by - ay, l2 = dx * dx + dy * dy || 1
  let t = ((px - ax) * dx + (py - ay) * dy) / l2
  t = Math.max(0, Math.min(1, t))
  return Math.hypot(px - (ax + dx * t), py - (ay + dy * t))
}
function _distToArcPolyline(p, pts, a, b, n) {
  let best = Infinity
  let i = a
  for (let guard = 0; guard < n; guard++) {
    if (i === b) break
    const j = (i + 1) % n
    const d = _ptSegDistFit(p[0], p[1], pts[i][0], pts[i][1], pts[j][0], pts[j][1])
    if (d < best) best = d
    i = j
  }
  return best
}
/**
 * 自适应加点：从 RDP 种子开始，在渲染后的贝塞尔曲线偏离真实边界过大处，
 * 插入该弧段上最近的真实边界顶点。锚点始终只取原始像素边缘顶点。
 */
function refineAnchorsByRenderError(pts, idx, tolCurve, tolCover, smooth, maxExtra = 400) {
  const n = pts.length
  let out = [...new Set(idx)].sort((a, b) => a - b)
  if (out.length < 4) return out
  const arcInterior = (a, b) => {
    const arr = []
    let j = (a + 1) % n
    while (j !== b) { arr.push(j); j = (j + 1) % n; if (j === a) break }
    return arr
  }
  let extra = 0
  while (extra < maxExtra) {
    const m = out.length
    const aps = out.map(i => pts[i])
    let worst = { violation: 0 }
    for (let q = 0; q < m; q++) {
      const a = out[q], b = out[(q + 1) % m]
      const interior = arcInterior(a, b)
      if (!interior.length) continue
      const cs = _sampleCtrlForFit(_segCtrlForFit(aps, q, smooth), 8)
      // 曲线 -> 真实边界弧：防止切角/飘离
      for (let s = 1; s < cs.length; s++) {
        const p = cs[s]
        const d = _distToArcPolyline(p, pts, a, b, n)
        const violation = d / tolCurve
        if (violation > worst.violation) {
          let chosen = interior[0], cd = Infinity
          for (const j of interior) {
            const dd = Math.hypot(p[0] - pts[j][0], p[1] - pts[j][1])
            if (dd < cd) { cd = dd; chosen = j }
          }
          worst = { violation, raw: chosen }
        }
      }
      // 真实边界弧 -> 曲线：防止遗漏凸起/细节
      if (tolCover > 0) {
        for (let t = 1; t < interior.length; t++) {
          const j = interior[t], p = pts[j]
          let dmin = Infinity
          for (let s = 0; s + 1 < cs.length; s++) {
            const d = _ptSegDistFit(p[0], p[1], cs[s][0], cs[s][1], cs[s + 1][0], cs[s + 1][1])
            if (d < dmin) dmin = d
          }
          const violation = dmin / tolCover
          if (violation > worst.violation) worst = { violation, raw: j }
        }
      }
    }
    if (worst.violation <= 1 || out.includes(worst.raw)) break
    out.push(worst.raw)
    out.sort((x, y) => x - y)
    extra++
  }
  return out
}

/** 边界环 → 锚点：锚点只取原始像素边缘顶点。RDP 给出稀疏种子，再按渲染偏差自适应补点，兼顾贴边与锚点数量。 */
function anchorsFromLoop(flat, eps, cornerNear, cornerDeg, smooth = 2) {
  const pts = loopToPoints(flat)
  if (pts.length < 4) return pts
  const seedEps = Math.max(eps, 2.0)
  const idx = simplifyClosedLoopIndices(pts, seedEps)
  // 仅对较尖的真实转角补近邻点（保住直角/尖角），再按渲染偏差补点捕获弧线误差
  const dense = densifyCornerIndices(pts, idx, Math.min(cornerNear, 3), Math.max(cornerDeg, 50))
  const tolCurve = 0.72
  const tolCover = 1.15
  return refineAnchorsByRenderError(pts, dense, tolCurve, tolCover, smooth, 500).map(i => [pts[i][0], pts[i][1]])
}

/**
 * 从图片提取边缘曲线：外曲线逐笔画，内曲线为笔画内部空白。
 * @param {ImageData} imageData 工作板图像（含留白）
 * @param {{mode?:string, minStrokeArea?:number, minHoleArea?:number, epsilon?:number, cornerNear?:number, cornerDeg?:number}} [options]
 * @returns {{mode:string, strokes:Array<{id:number,area:number,bbox:object,outer:Array,holes:Array}>}}
 */
export function extractStrokeCurves(imageData, options) {
  const opt = options || {}
  const res = { mode: 'transparent', strokes: [] }
  if (!imageData || !imageData.data || !imageData.width || !imageData.height) return res
  const { data, width, height } = imageData
  const mode = opt.mode || detectMode(imageData)
  res.mode = mode
  const minStrokeArea = opt.minStrokeArea == null ? 8 : opt.minStrokeArea
  const minHoleArea = opt.minHoleArea == null ? 12 : opt.minHoleArea
  const epsilon = opt.epsilon == null ? 1.4 : opt.epsilon
  const cornerNear = opt.cornerNear == null ? 4 : opt.cornerNear
  const cornerDeg = opt.cornerDeg == null ? 35 : opt.cornerDeg
  const smooth = opt.smooth == null ? 2 : opt.smooth

  const core = buildCurveCore(data, width, height, mode)
  const { labels, comps } = labelCurveComponents(core, width, height)
  for (const comp of comps) {
    if (comp.count < minStrokeArea) continue
    const loops = traceCurveLoops(core, labels, width, height, comp.id)
    if (!loops.length) continue
    let outerIdx = 0
    let outerArea = -Infinity
    for (let i = 0; i < loops.length; i++) {
      const a = Math.abs(loopSignedArea(loops[i]))
      if (a > outerArea) { outerArea = a; outerIdx = i }
    }
    const outer = anchorsFromLoop(loops[outerIdx], epsilon, cornerNear, cornerDeg, smooth)
    const holes = []
    for (let i = 0; i < loops.length; i++) {
      if (i === outerIdx) continue
      const a = Math.abs(loopSignedArea(loops[i]))
      if (a < minHoleArea) continue
      holes.push(anchorsFromLoop(loops[i], epsilon, cornerNear, cornerDeg, smooth))
    }
    res.strokes.push({ id: comp.id, area: comp.count, bbox: comp.bbox, outer, holes })
  }
  return res
}

/** 点是否在多边形内（射线法），pts 为 [[x,y],...] 或扁平 [x,y,...]。 */
export function pointInPolygon(x, y, pts) {
  if (!pts || pts.length < 3) return false
  const nested = Array.isArray(pts[0])
  const n = nested ? pts.length : pts.length / 2
  const get = (i) => nested ? pts[i] : [pts[i * 2], pts[i * 2 + 1]]
  let inside = false
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const a = get(i)
    const b = get(j)
    if ((a[1] > y) !== (b[1] > y) &&
        x < (b[0] - a[0]) * (y - a[1]) / (b[1] - a[1]) + a[0]) inside = !inside
  }
  return inside
}
