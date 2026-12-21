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
//
// 一键/分步结果附带 vector（SVG 字符串）：由 curveGeometry 复用同一份曲线几何序列化，
// 矢量与界面微调后的曲线严格一致，且放大不经过重采样。

import { strokesToSvg } from './curveGeometry.js'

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
 * 灰度化：非透明底把每个不透明像素的 RGB 统一为亮度值。
 * 透明底整体跳过（灰度/反相/去背景只在非透明底执行）。
 */
export function toGrayscale(imageData) {
  if (!imageData || !imageData.data) return imageData
  if (detectMode(imageData) === 'transparent') return imageData
  const { data } = imageData
  for (let i = 0; i < data.length; i += 4) {
    if (data[i + 3] < ALPHA_BG) continue
    const v = Math.round(luma(data[i], data[i + 1], data[i + 2]))
    data[i] = v
    data[i + 1] = v
    data[i + 2] = v
  }
  return imageData
}

/**
 * 反相归一化：黑底（主体非黑）整图反相为白底黑字；透明底跳过。
 * @returns {{mode:'transparent'|'light', inverted:boolean}}
 */
export function normalizeInk(imageData) {
  if (!imageData || !imageData.data) return { mode: 'transparent', inverted: false }
  let mode = detectMode(imageData)
  if (mode === 'transparent') return { mode: 'transparent', inverted: false }
  let inverted = false
  if (mode === 'dark') {
    const { data } = imageData
    for (let i = 0; i < data.length; i += 4) {
      data[i] = 255 - data[i]
      data[i + 1] = 255 - data[i + 1]
      data[i + 2] = 255 - data[i + 2]
    }
    inverted = true
    mode = 'light'
  }
  return { mode, inverted }
}

/**
 * 从图片边缘采样底色亮度。固定黑白阈值无法覆盖灰纸/扫描件，按边缘实际底色判定更稳。
 */
function sampleBorderLuma(imageData, mode) {
  const { data, width, height } = imageData
  const samples = []
  const push = (x, y) => {
    const i = (y * width + x) * 4
    if (data[i + 3] >= ALPHA_BG) samples.push(luma(data[i], data[i + 1], data[i + 2]))
  }
  for (let x = 0; x < width; x++) { push(x, 0); push(x, height - 1) }
  for (let y = 1; y < height - 1; y++) { push(0, y); push(width - 1, y) }
  if (!samples.length) return mode === 'dark' ? 0 : 255
  samples.sort((a, b) => a - b)
  return samples[Math.floor(samples.length / 2)]
}

/**
 * 去背景与杂点：非透明底把近白收敛为白、近黑收敛为黑，再清理小连通杂点；
 * 透明底默认只按 alpha 清理杂点，不改颜色。
 * makeTransparent=true 且为非透明底时，把判定为背景的像素 alpha 置 0（转透明）。
 * 背景以图片边缘实际底色为准（兼容灰纸），pureBlackInk=true 时把前景收敛为纯黑。
 */
export function removeBackgroundAndSpecks(imageData, { maxSpeckArea = 8, makeTransparent = false, pureBlackInk = false, mode: modeOverride = null } = {}) {
  if (!imageData || !imageData.data) return { removed: 0, removedPixels: 0, transparentized: 0, blackened: 0 }
  const mode = modeOverride || detectMode(imageData)
  let transparentized = 0
  let blackened = 0
  const { data } = imageData
  if (mode === 'transparent') {
    // 透明底输入：默认只清理杂点；要求纯黑主体时把所有不透明像素收敛为黑色。
    if (pureBlackInk) {
      for (let i = 0; i < data.length; i += 4) {
        if (data[i + 3] < ALPHA_BG) continue
        if (data[i] === 0 && data[i + 1] === 0 && data[i + 2] === 0) continue
        data[i] = 0; data[i + 1] = 0; data[i + 2] = 0
        blackened++
      }
    }
  } else {
    const bgLuma = sampleBorderLuma(imageData, mode)
    const BG_TOLERANCE = 48
    const isBgPixel = (i) => data[i + 3] >= ALPHA_BG
      && Math.abs(luma(data[i], data[i + 1], data[i + 2]) - bgLuma) <= BG_TOLERANCE
    for (let i = 0; i < data.length; i += 4) {
      if (data[i + 3] < ALPHA_BG) continue
      const l = luma(data[i], data[i + 1], data[i + 2])
      if (l >= WHITE_TH) {
        data[i] = 255; data[i + 1] = 255; data[i + 2] = 255
      } else if (l <= BLACK_TH) {
        data[i] = 0; data[i + 1] = 0; data[i + 2] = 0
      }
      const bg = isBgPixel(i)
      if (makeTransparent && bg) {
        data[i + 3] = 0
        transparentized++
      } else if (pureBlackInk && !bg) {
        if (data[i] !== 0 || data[i + 1] !== 0 || data[i + 2] !== 0) blackened++
        data[i] = 0; data[i + 1] = 0; data[i + 2] = 0
      }
    }
  }
  const specks = removeSpecks(imageData, { maxArea: maxSpeckArea })
  return { ...specks, transparentized, blackened }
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
// 高清放大：轮廓引导的抗锯齿重采样。
// 在原始像素尺度追踪并平滑墨迹轮廓，再按倍数放大轮廓、按覆盖率重算输出像素；
// 只补边缘的新像素，不新增连通块、不填孔洞、不改拓扑。
// ---------------------------------------------------------------------------

const UPSCALE_MAX_SCALE = 100
const UPSCALE_MAX_DIM = 8192
const UPSCALE_MAX_PIXELS = 16000000
// 默认放大预算：10 倍会让像素数变成 100 倍，放大后的每一道清理/曲线步骤都要全图扫描，
// 在普通机器上会明显卡顿。默认倍数按“输出总像素不超过该预算”反推，保证交互流畅；
// 用户仍可在界面上手动选择更高倍数（仍受 8192/1600 万像素硬上限约束）。
const UPSCALE_SMOOTH_PIXELS = 2000000

/**
 * 自适应默认放大倍数：在原图上取不超过 10 倍、且放大后总像素 ≤ 200 万的最大整数倍。
 * 小图仍可拿到 10 倍，常见 236×250 字迹约 5 倍；避免默认配置就把 CPU/内存打满。
 */
export function recommendedScale(width, height) {
  const w = Math.max(0, Math.floor(Number(width)) || 0)
  const h = Math.max(0, Math.floor(Number(height)) || 0)
  if (!w || !h) return 1
  const raw = Math.floor(Math.sqrt(UPSCALE_SMOOTH_PIXELS / (w * h)))
  const capped = Math.max(1, Math.min(10, Number.isFinite(raw) ? raw : 1))
  return effectiveScale(w, h, capped)
}

/** 把请求的倍数收敛到 1–100，并保证输出宽/高与总像素不超上限。 */
export function effectiveScale(width, height, requested) {
  let s = Math.trunc(Number(requested))
  if (!Number.isFinite(s) || s < 1) s = 1
  if (s > UPSCALE_MAX_SCALE) s = UPSCALE_MAX_SCALE
  const w = Math.max(0, Math.floor(Number(width)) || 0)
  const h = Math.max(0, Math.floor(Number(height)) || 0)
  while (s > 1 && (w * s > UPSCALE_MAX_DIM || h * s > UPSCALE_MAX_DIM || w * h * s * s > UPSCALE_MAX_PIXELS)) s--
  return s
}

/** 二值核心遮罩的边界折线（沿像素边界走，内部始终在左侧）。 */
function traceBinaryLoops(core, width, height) {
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
  const at = (x, y) => (x < 0 || y < 0 || x >= width || y >= height) ? 0 : core[y * width + x]
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (!core[y * width + x]) continue
      if (!at(x, y - 1)) addEdge(x, y, x + 1, y)
      if (!at(x + 1, y)) addEdge(x + 1, y, x + 1, y + 1)
      if (!at(x, y + 1)) addEdge(x + 1, y + 1, x, y + 1)
      if (!at(x - 1, y)) addEdge(x, y + 1, x, y)
    }
  }
  if (!eA.length) return []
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
  return loops
}

/** 角点原地保留，角点之间沿弧长做 Taubin 平滑；返回同尺寸浮点轮廓。 */
function smoothBinaryLoops(loops, options = {}) {
  const sigma = options.sigma == null ? 2 : options.sigma
  const cornerTurn = options.cornerTurn == null ? 0.7 : options.cornerTurn
  const minLoopPoints = options.minLoopPoints == null ? 10 : options.minLoopPoints
  const minCornerRise = options.minCornerRise == null ? 2.2 : options.minCornerRise
  const radius = Math.max(1, Math.round(sigma * 2.5))
  const gw = new Float64Array(radius * 2 + 1)
  let gsum = 0
  for (let d = -radius; d <= radius; d++) {
    const v = Math.exp(-(d * d) / (2 * sigma * sigma))
    gw[d + radius] = v
    gsum += v
  }
  for (let d = 0; d < gw.length; d++) gw[d] /= gsum

  const out = []
  for (let li = 0; li < loops.length; li++) {
    const flat = loops[li]
    const n = flat.length / 2
    const x = new Float64Array(n)
    const y = new Float64Array(n)
    for (let i = 0; i < n; i++) { x[i] = flat[i * 2]; y[i] = flat[i * 2 + 1] }
    if (n < minLoopPoints) { out.push({ x, y, n }); continue }

    let k = new Float64Array(n)
    const w = 4
    for (let i = 0; i < n; i++) {
      const i0 = (i - w + n) % n
      const i1 = (i + w) % n
      const ax = flat[i0 * 2], ay = flat[i0 * 2 + 1]
      const bx = flat[i * 2], by = flat[i * 2 + 1]
      const cx = flat[i1 * 2], cy = flat[i1 * 2 + 1]
      const v1x = bx - ax, v1y = by - ay
      const v2x = cx - bx, v2y = cy - by
      k[i] = Math.atan2(v1x * v2y - v1y * v2x, v1x * v2x + v1y * v2y)
    }
    for (let r = 0; r < 2; r++) {
      const o = new Float64Array(n)
      for (let i = 0; i < n; i++) o[i] = (k[(i - 1 + n) % n] + 2 * k[i] + k[(i + 1) % n]) / 4
      k = o
    }
    let area2 = 0
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n
      area2 += flat[i * 2] * flat[j * 2 + 1] - flat[j * 2] * flat[i * 2 + 1]
    }
    const flip = area2 < 0 ? -1 : 1
    const cand = []
    for (let i = 0; i < n; i++) {
      const v = k[i] * flip
      if (v < cornerTurn) continue
      if (v < Math.abs(k[(i - 1 + n) % n])) continue
      if (v < Math.abs(k[(i + 1) % n])) continue
      cand.push(i)
    }
    const cornerIdx = []
    for (let i = 0; i < cand.length; i++) {
      const c = cand[i]
      const cx = flat[c * 2], cy = flat[c * 2 + 1]
      let near = false
      for (let j = 0; j < cand.length && !near; j++) {
        if (j === i) continue
        const dx = flat[cand[j] * 2] - cx
        const dy = flat[cand[j] * 2 + 1] - cy
        if (dx * dx + dy * dy < 36) near = true
      }
      if (near) continue
      const a1 = (c - 4 + n) % n
      const a2 = (c + 4) % n
      const ax = flat[a1 * 2], ay = flat[a1 * 2 + 1]
      const ex = flat[a2 * 2] - ax, ey = flat[a2 * 2 + 1] - ay
      const len = Math.hypot(ex, ey) || 1
      const rise = Math.abs((cx - ax) * ey - (cy - ay) * ex) / len
      if (rise < minCornerRise) continue
      cornerIdx.push(c)
    }
    const laplaceSeg = (ax, ay, start, span, sign) => {
      if (span < 3) return
      const bx = new Float64Array(span + 1)
      const by = new Float64Array(span + 1)
      for (let t = 0; t <= span; t++) {
        const idx = (start + t) % n
        bx[t] = ax[idx]; by[t] = ay[idx]
      }
      for (let t = 1; t < span; t++) {
        let sx = 0, sy = 0, sw = 0
        for (let d = -radius; d <= radius; d++) {
          let u = t + d
          if (u < 0) u = -u
          if (u > span) u = span - (u - span)
          if (u < 0) u = 0
          if (u > span) u = span
          const wgt = gw[d + radius]
          sx += bx[u] * wgt; sy += by[u] * wgt; sw += wgt
        }
        sx /= sw; sy /= sw
        const idx = (start + t) % n
        ax[idx] = bx[t] + sign * (sx - bx[t])
        ay[idx] = by[t] + sign * (sy - by[t])
      }
    }
    const smoothSeg = (start, span) => {
      if (span < 3) return
      laplaceSeg(x, y, start, span, 1)
      laplaceSeg(x, y, start, span, -0.35)
    }
    const m = cornerIdx.length
    if (m === 0) smoothSeg(0, n)
    else if (m === 1) smoothSeg(cornerIdx[0], n)
    else {
      for (let j = 0; j < m; j++) {
        const a = cornerIdx[j]
        const b = cornerIdx[(j + 1) % m]
        const span = (b - a + n) % n
        if (span >= 3) smoothSeg(a, span)
      }
    }
    out.push({ x, y, n })
  }
  return out
}

/** 轮廓引导的高清放大：确定性、纯函数，不依赖 DOM 或第三方库。 */
export function upscaleHighQuality(imageData, { factor = 10 } = {}) {
  if (!imageData || !imageData.data || !imageData.width || !imageData.height) {
    return { data: new Uint8ClampedArray(0), width: 0, height: 0 }
  }
  const s = effectiveScale(imageData.width, imageData.height, factor)
  const sw = imageData.width, sh = imageData.height
  const dw = sw * s, dh = sh * s
  const src = imageData.data
  const out = { data: new Uint8ClampedArray(dw * dh * 4), width: dw, height: dh }
  const mode = detectMode(imageData)
  const bg = mode === 'transparent' ? [0, 0, 0, 0] : mode === 'dark' ? [0, 0, 0, 255] : [255, 255, 255, 255]
  for (let p = 0; p < dw * dh; p++) {
    const i = p * 4
    out.data[i] = bg[0]; out.data[i + 1] = bg[1]; out.data[i + 2] = bg[2]; out.data[i + 3] = bg[3]
  }

  const total = sw * sh
  const core = new Uint8Array(total)
  let ir = 0, ig = 0, ib = 0, inn = 0
  for (let p = 0; p < total; p++) {
    const i = p * 4
    if (src[i + 3] < ALPHA_BG) continue
    const l = luma(src[i], src[i + 1], src[i + 2])
    const isInk = mode === 'transparent' ? src[i + 3] >= 128 : mode === 'light' ? l < 128 : l >= 128
    if (!isInk) continue
    core[p] = 1
    ir += src[i]; ig += src[i + 1]; ib += src[i + 2]; inn++
  }
  const ink = inn ? [ir / inn, ig / inn, ib / inn] : [0, 0, 0]

  // 近邻填充保证拓扑正确；边界带稍后按覆盖率重算，消除阶梯。
  for (let oy = 0; oy < dh; oy++) {
    const sy = Math.min(sh - 1, Math.floor((oy + 0.5) / s))
    for (let ox = 0; ox < dw; ox++) {
      const sx = Math.min(sw - 1, Math.floor((ox + 0.5) / s))
      if (!core[sy * sw + sx]) continue
      const i = (oy * dw + ox) * 4
      out.data[i] = Math.round(ink[0]); out.data[i + 1] = Math.round(ink[1]); out.data[i + 2] = Math.round(ink[2])
      out.data[i + 3] = 255
    }
  }

  const loops = smoothBinaryLoops(traceBinaryLoops(core, sw, sh))
  if (!loops.length) return out
  const polys = []
  for (const lp of loops) {
    const poly = []
    for (let i = 0; i < lp.n; i++) poly.push([lp.x[i] * s, lp.y[i] * s])
    polys.push(poly)
  }

  // 空间桶 + 写入带：只在轮廓附近做线段距离查询，不全图逐段扫描。
  const CELL = Math.max(4, s)
  const nbx = Math.ceil(dw / CELL) + 1
  const nby = Math.ceil(dh / CELL) + 1
  const buckets = new Array(nbx * nby)
  const band = new Uint8Array(dw * dh)
  const bandRows = new Uint8Array(dh)
  const sx1 = [], sy1 = [], sx2 = [], sy2 = []
  const bandW = 2 * s + 2
  const pushSeg = (x1, y1, x2, y2) => {
    const id = sx1.length
    sx1.push(x1); sy1.push(y1); sx2.push(x2); sy2.push(y2)
    const lox = Math.min(x1, x2), hix = Math.max(x1, x2)
    const loy = Math.min(y1, y2), hiy = Math.max(y1, y2)
    const cx0 = Math.max(0, Math.floor(lox / CELL))
    const cx1 = Math.min(nbx - 1, Math.floor(hix / CELL))
    const cy0 = Math.max(0, Math.floor(loy / CELL))
    const cy1 = Math.min(nby - 1, Math.floor(hiy / CELL))
    for (let by = cy0; by <= cy1; by++) {
      for (let bx = cx0; bx <= cx1; bx++) {
        const bi = by * nbx + bx
        if (buckets[bi]) buckets[bi].push(id)
        else buckets[bi] = [id]
      }
    }
    const px0 = Math.max(0, Math.floor(lox - bandW))
    const px1 = Math.min(dw - 1, Math.floor(hix + bandW))
    const py0 = Math.max(0, Math.floor(loy - bandW))
    const py1 = Math.min(dh - 1, Math.floor(hiy + bandW))
    for (let y = py0; y <= py1; y++) {
      const row = y * dw
      bandRows[y] = 1
      for (let x = px0; x <= px1; x++) band[row + x] = 1
    }
  }
  for (const poly of polys) {
    for (let i = 0; i < poly.length; i++) {
      const j = i + 1 === poly.length ? 0 : i + 1
      pushSeg(poly[i][0], poly[i][1], poly[j][0], poly[j][1])
    }
  }

  // 按扫描线预计算轮廓与水平线的交点：用偶奇规则替代逐像素遍历整条多边形。
  // 多轮廓（外轮廓 + 孔洞）同样适用偶奇规则；线段可能落入多个桶，用行戳去重。
  const rowCross = new Array(dh)
  const segStamp = new Int32Array(sx1.length)
  segStamp.fill(-1)
  for (let y = 0; y < dh; y++) {
    if (!bandRows[y]) continue
    const cy = y + 0.5
    const by = Math.min(nby - 1, Math.floor(cy / CELL))
    const xs = []
    for (let bx = 0; bx < nbx; bx++) {
      const list = buckets[by * nbx + bx]
      if (!list) continue
      for (let q = 0; q < list.length; q++) {
        const id = list[q]
        if (segStamp[id] === y) continue
        segStamp[id] = y
        const y1 = sy1[id], y2 = sy2[id]
        if (y1 === y2) continue
        if ((y1 <= cy && cy < y2) || (y2 <= cy && cy < y1)) {
          xs.push(sx1[id] + (sx2[id] - sx1[id]) * ((cy - y1) / (y2 - y1)))
        }
      }
    }
    xs.sort((a, b) => a - b)
    rowCross[y] = xs
  }
  const insideAt = (px, y) => {
    const xs = rowCross[y]
    if (!xs || !xs.length) return false
    let lo = 0, hi = xs.length
    while (lo < hi) {
      const mid = (lo + hi) >> 1
      if (xs[mid] <= px) lo = mid + 1
      else hi = mid
    }
    return ((xs.length - lo) & 1) === 1
  }

  for (let oy = 0; oy < dh; oy++) {
    const row = oy * dw
    for (let ox = 0; ox < dw; ox++) {
      const p = row + ox
      if (!band[p]) continue
      const cx = ox + 0.5, cy = oy + 0.5
      let best = Infinity
      const bx0 = Math.max(0, Math.floor(cx / CELL) - 1)
      const bx1 = Math.min(nbx - 1, Math.floor(cx / CELL) + 1)
      const by0 = Math.max(0, Math.floor(cy / CELL) - 1)
      const by1 = Math.min(nby - 1, Math.floor(cy / CELL) + 1)
      for (let by = by0; by <= by1; by++) {
        for (let bx = bx0; bx <= bx1; bx++) {
          const list = buckets[by * nbx + bx]
          if (!list) continue
          for (let q = 0; q < list.length; q++) {
            const id = list[q]
            const ax = sx1[id], ay = sy1[id]
            const ex = sx2[id] - ax, ey = sy2[id] - ay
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
      const cov = insideAt(cx, oy) ? Math.min(1, 0.5 + dist) : Math.max(0, 0.5 - dist)
      const i = p * 4
      if (mode === 'transparent') {
        out.data[i] = Math.round(ink[0]); out.data[i + 1] = Math.round(ink[1]); out.data[i + 2] = Math.round(ink[2])
        out.data[i + 3] = Math.round(cov * 255)
      } else {
        out.data[i] = Math.round(ink[0] * cov + bg[0] * (1 - cov))
        out.data[i + 1] = Math.round(ink[1] * cov + bg[1] * (1 - cov))
        out.data[i + 2] = Math.round(ink[2] * cov + bg[2] * (1 - cov))
        out.data[i + 3] = 255
      }
    }
  }
  return out
}

/**
 * 固定七步修复流水线：灰度 → 反相 → 去背景杂点 → 放大 → 曲线 → 补笔 → 擦除。
 * 前三步由各纯函数自行判断底 mode（透明底自动跳过）；第 5 步只发事件，
 * 清理完成后再重新生成最终曲线，保证 UI 拿到与最终像素一致、可直接微调的曲线。
 */
export function runRepairPipeline(imageData, {
  requestedScale = 10,
  maxHoleArea = 64,
  maxSpeckArea = 8,
  onStep = () => {},
} = {}) {
  const stats = {
    grayscale: 0,
    inverted: false,
    removedSpecksBefore: 0,
    filledHoles: 0,
    removedSpecksAfter: 0,
    smoothedPixels: 0,
  }
  if (!imageData || !imageData.data || !imageData.width || !imageData.height) {
    return { imageData, scale: 1, mode: 'transparent', strokes: [], stats, vector: '' }
  }
  // 不改动调用方传入的 ImageData。
  let img = {
    data: new Uint8ClampedArray(imageData.data),
    width: imageData.width,
    height: imageData.height,
  }

  const beforeGray = detectMode(img) !== 'transparent' ? img.data.slice() : null
  toGrayscale(img)
  if (beforeGray) {
    for (let i = 0; i < beforeGray.length; i += 4) {
      if (beforeGray[i] !== img.data[i] || beforeGray[i + 1] !== img.data[i + 1] || beforeGray[i + 2] !== img.data[i + 2]) stats.grayscale++
    }
  }
  onStep('grayscale')

  const norm = normalizeInk(img)
  stats.inverted = norm.inverted
  let mode = norm.mode
  onStep('invert')

  const before = removeBackgroundAndSpecks(img, { maxSpeckArea, makeTransparent: true, pureBlackInk: true })
  stats.removedSpecksBefore = before.removed
  stats.transparentized = before.transparentized || 0
  if (stats.transparentized > 0) mode = 'transparent'
  onStep('background')

  const scale = effectiveScale(img.width, img.height, requestedScale)
  img = upscaleHighQuality(img, { factor: scale })
  onStep('upscale')

  // 第 5 步：只发曲线事件；补笔/擦除会改变像素，最终曲线在末尾统一生成，避免重复计算。
  onStep('curve')

  const holes = autoFillHoles(img, { maxHoleArea: maxHoleArea * scale * scale })
  stats.filledHoles = holes.filledHoles
  onStep('fill')

  const specks = removeSpecks(img, { maxArea: maxSpeckArea * scale * scale })
  stats.removedSpecksAfter = specks.removed
  const smoothed = smoothEdges(img)
  stats.smoothedPixels = smoothed.pixels
  onStep('erase')

  // 清理完成后按当前（已放大）像素生成最终曲线/矢量，避免放大前曲线错位。
  const final = extractStrokeCurves(img, {
    mode,
    epsilon: 1.0,
    minHoleArea: 16 * scale * scale,
    smooth: 3,
    scale,
  })
  return {
    imageData: img,
    scale,
    mode,
    strokes: final.strokes,
    stats,
    vector: strokesToSvg(final.strokes, { width: img.width, height: img.height, smooth: 3 }),
  }
}

/**
 * 分步修复：只执行七步中的一步，供人工逐步微调使用。
 * 每一步都接收当前画布图像，返回该步处理后的图像/模式/累计倍数/曲线/统计；
 * 不修改调用方传入的 ImageData。步骤名与一键流水线的 onStep 事件保持一致。
 */
export function runRepairStep(imageData, step, options = {}) {
  const applied = Math.max(1, Number(options.appliedScale) || 1)
  const modeIn = options.mode || detectMode(imageData)
  const base = { imageData, mode: modeIn, scale: applied, strokes: [], stats: {}, vector: '' }
  if (!imageData || !imageData.data || !imageData.width || !imageData.height) return base
  const img = {
    data: new Uint8ClampedArray(imageData.data),
    width: imageData.width,
    height: imageData.height,
  }
  const stats = {}

  if (step === 'grayscale') {
    const before = modeIn !== 'transparent' ? img.data.slice() : null
    toGrayscale(img)
    let changed = 0
    if (before) {
      for (let i = 0; i < before.length; i += 4) {
        if (before[i] !== img.data[i] || before[i + 1] !== img.data[i + 1] || before[i + 2] !== img.data[i + 2]) changed++
      }
    }
    stats.grayscale = changed
    return { imageData: img, mode: modeIn, scale: applied, strokes: [], stats, vector: '' }
  }
  if (step === 'invert') {
    const norm = normalizeInk(img)
    stats.inverted = norm.inverted
    return { imageData: img, mode: norm.mode, scale: applied, strokes: [], stats, vector: '' }
  }
  if (step === 'background') {
    const makeTransparent = !!options.makeTransparent
    const r = removeBackgroundAndSpecks(img, {
      maxSpeckArea: options.maxSpeckArea == null ? 8 : options.maxSpeckArea,
      makeTransparent,
      pureBlackInk: options.pureBlackInk === true,
      mode: modeIn,
    })
    stats.removedSpecks = r.removed
    stats.removedPixels = r.removedPixels
    stats.transparentized = r.transparentized || 0
    stats.blackened = r.blackened || 0
    const modeOut = makeTransparent && modeIn !== 'transparent' && stats.transparentized > 0 ? 'transparent' : modeIn
    return { imageData: img, mode: modeOut, scale: applied, strokes: [], stats, vector: '' }
  }
  if (step === 'upscale') {
    const factor = effectiveScale(img.width, img.height, options.factor == null ? recommendedScale(img.width, img.height) : options.factor)
    const out = upscaleHighQuality(img, { factor })
    stats.factor = factor
    stats.from = [img.width, img.height]
    stats.to = [out.width, out.height]
    return { imageData: out, mode: modeIn, scale: applied * factor, strokes: [], stats, vector: '' }
  }
  if (step === 'curve') {
    const s = extractStrokeCurves(img, {
      mode: modeIn,
      epsilon: options.epsilon == null ? 1.0 : options.epsilon,
      minHoleArea: (options.minHoleArea == null ? 16 : options.minHoleArea) * applied * applied,
      smooth: options.smooth == null ? 3 : options.smooth,
      scale: applied,
    })
    stats.strokes = s.strokes.length
    return {
      imageData: img,
      mode: modeIn,
      scale: applied,
      strokes: s.strokes,
      stats,
      vector: strokesToSvg(s.strokes, { width: img.width, height: img.height, smooth: options.smooth == null ? 3 : options.smooth }),
    }
  }
  if (step === 'fill') {
    const r = autoFillHoles(img, { maxHoleArea: options.maxHoleArea == null ? 64 : options.maxHoleArea })
    stats.filledHoles = r.filledHoles
    stats.filledPixels = r.filledPixels
    stats.whitePixels = r.whitePixels
    return { imageData: img, mode: modeIn, scale: applied, strokes: [], stats, vector: '' }
  }
  if (step === 'erase') {
    const a = removeSpecks(img, { maxArea: options.maxSpeckArea == null ? 8 : options.maxSpeckArea })
    const b = smoothEdges(img)
    stats.removedSpecks = a.removed
    stats.removedPixels = a.removedPixels
    stats.smoothedPixels = b.pixels
    return { imageData: img, mode: modeIn, scale: applied, strokes: [], stats, vector: '' }
  }
  return base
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

/** 笔画像素到最近背景的 chamfer 距离（内部像素为 1），用于估计局部笔宽。 */
function buildInkDistance(core, width, height) {
  const inf = 1e6
  const dist = new Float32Array(core.length).fill(inf)
  for (let p = 0; p < core.length; p++) if (core[p]) dist[p] = 1
  const relax = (p, q, cost) => { if (core[q] && dist[q] + cost < dist[p]) dist[p] = dist[q] + cost }
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const p = y * width + x
      if (!core[p]) continue
      if (x > 0) relax(p, p - 1, 1)
      if (y > 0) relax(p, p - width, 1)
      if (x > 0 && y > 0) relax(p, p - width - 1, 1.4142)
      if (x < width - 1 && y > 0) relax(p, p - width + 1, 1.4142)
    }
  }
  for (let y = height - 1; y >= 0; y--) {
    for (let x = width - 1; x >= 0; x--) {
      const p = y * width + x
      if (!core[p]) continue
      if (x < width - 1) relax(p, p + 1, 1)
      if (y < height - 1) relax(p, p + width, 1)
      if (x < width - 1 && y < height - 1) relax(p, p + width + 1, 1.4142)
      if (x > 0 && y < height - 1) relax(p, p + width - 1, 1.4142)
    }
  }
  return dist
}

/** 边界顶点的局部半宽：取该顶点相邻内部像素的最大墨迹距离；锚点仍只用原始顶点。 */
function widthsAlongLoop(pts, core, dist, width, height) {
  return pts.map(([x, y]) => {
    let mx = 0
    for (const [px, py] of [[x - 1, y - 1], [x, y - 1], [x - 1, y], [x, y]]) {
      if (px < 0 || py < 0 || px >= width || py >= height) continue
      const q = py * width + px
      if (core[q] && dist[q] < 1e5) mx = Math.max(mx, dist[q])
    }
    return mx
  })
}

/**
 * 尖角加密：拐角过急时，沿真实边界在角点两侧各保留一个近邻顶点（不落在弦上），
 * 让三次曲线在角点附近的圆角半径收小、贴合原边缘，同时锚点仍全部在边缘上。
 * 传入 widths 时按毛笔笔法区分：方折/出锋仍加密，宽笔画的圆转交给渲染误差细化，避免碎点。
 */
function densifyCornerIndices(pts, idx, near, minDeg, widths) {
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
    if (widths) {
      // 毛笔语义：折/顿/出锋保留近邻锚点；宽笔画的圆转不预加密，交给渲染误差按需补点。
      const wd = widths[k] || 0
      const brushCorner = turn >= 90 || (turn >= 60 && wd <= 3) || (turn >= 150 && wd <= 6)
      if (!brushCorner) continue
    }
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
// 返回平方距离：这里只比较大小、不累加，避免热循环里的 Math.hypot（V8 中明显慢于手写距离）。
function _ptSegDistFitSq(px, py, ax, ay, bx, by) {
  const dx = bx - ax, dy = by - ay, l2 = dx * dx + dy * dy || 1
  let t = ((px - ax) * dx + (py - ay) * dy) / l2
  t = Math.max(0, Math.min(1, t))
  const ex = px - (ax + dx * t), ey = py - (ay + dy * t)
  return ex * ex + ey * ey
}
function _distToArcPolylineSq(p, pts, a, b, n) {
  let best = Infinity
  let i = a
  for (let guard = 0; guard < n; guard++) {
    if (i === b) break
    const j = (i + 1) % n
    const d = _ptSegDistFitSq(p[0], p[1], pts[i][0], pts[i][1], pts[j][0], pts[j][1])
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
  const out = [...new Set(idx)].sort((a, b) => a - b)
  if (out.length < 4) return out
  const tolCurveSq = tolCurve * tolCurve
  const tolCoverSq = tolCover * tolCover
  let aps = out.map(i => pts[i])

  // 计算单条弧的最大渲染偏差与应插入的真实顶点。全部在“平方距离 / 平方容差”空间比较，
  // 与原 d/tol 单调等价；遍历顺序与严格 > 的取等规则也与原实现一致。
  const evalArc = (q) => {
    const m = out.length
    const a = out[q], b = out[(q + 1) % m]
    const interior = []
    let j = (a + 1) % n
    while (j !== b) { interior.push(j); j = (j + 1) % n; if (j === a) break }
    if (!interior.length) return { violation: 0, raw: -1 }
    const cs = _sampleCtrlForFit(_segCtrlForFit(aps, q, smooth), 8)
    let worst = { violation: 0, raw: -1 }
    // 曲线 -> 真实边界弧：防止切角/飘离
    for (let s = 1; s < cs.length; s++) {
      const p = cs[s]
      const d2 = _distToArcPolylineSq(p, pts, a, b, n)
      const violation = d2 / tolCurveSq
      if (violation > worst.violation) {
        let chosen = interior[0], cd2 = Infinity
        for (const j of interior) {
          const ex = p[0] - pts[j][0], ey = p[1] - pts[j][1]
          const dd2 = ex * ex + ey * ey
          if (dd2 < cd2) { cd2 = dd2; chosen = j }
        }
        worst = { violation, raw: chosen }
      }
    }
    // 真实边界弧 -> 曲线：防止遗漏凸起/细节
    if (tolCover > 0) {
      for (let t = 1; t < interior.length; t++) {
        const j = interior[t], p = pts[j]
        let d2min = Infinity
        for (let s = 0; s + 1 < cs.length; s++) {
          const d2 = _ptSegDistFitSq(p[0], p[1], cs[s][0], cs[s][1], cs[s + 1][0], cs[s + 1][1])
          if (d2 < d2min) d2min = d2
        }
        const violation = d2min / tolCoverSq
        if (violation > worst.violation) worst = { violation, raw: j }
      }
    }
    return worst
  }

  let evals = out.map((_, q) => evalArc(q))
  let extra = 0
  while (extra < maxExtra) {
    let worst = { violation: 0, raw: -1 }
    for (let q = 0; q < evals.length; q++) {
      if (evals[q].violation > worst.violation) worst = evals[q]
    }
    if (worst.violation <= 1 || worst.raw < 0 || out.includes(worst.raw)) break

    // 插入一个新锚点后，只有被拆分的弧及其相邻两条（切线控制点变化）需要重算：
    // 新弧索引 r ∈ {k-2, k-1, k, k+1}；其余弧沿用缓存，仅做索引平移。
    const raw = worst.raw
    let k = 0
    while (k < out.length && out[k] < raw) k++
    out.splice(k, 0, raw)
    aps = out.map(i => pts[i])
    const newM = out.length
    const affected = new Set([k - 2, k - 1, k, k + 1].map(r => (r + newM) % newM))
    const next = new Array(newM)
    for (let r = 0; r < newM; r++) {
      next[r] = affected.has(r) ? evalArc(r) : evals[r < k ? r : r - 1]
    }
    evals = next
    extra++
  }
  return out
}

/**
 * 边界环 → 锚点：锚点只取原始像素边缘顶点。RDP 给出稀疏种子，按笔法语义保折/锋，再按渲染偏差自适应补点。
 * scale 为相对 1× 的放大倍数：种子步长与渲染容差按倍数同步放大，避免高清图因绝对像素容差不变而补出大量碎锚点、产生过多波峰波谷。
 * 基准容差仍是 tolCurve=0.8 / tolCover=1.4，仅按分辨率换算成等效像素。
 */
function anchorsFromLoop(flat, eps, cornerNear, cornerDeg, smooth, core, dist, width, height, scale = 1) {
  const pts = loopToPoints(flat)
  if (pts.length < 4) return pts
  const s = Number.isFinite(scale) && scale > 1 ? scale : 1
  // 种子更稀疏可减少波峰波谷；后续 refineAnchorsByRenderError 会在真实偏差超限处按需补点。
  // 随放大倍数放大步长，使同一笔形在 1×/10× 下得到数量相当的锚点。
  const seedEps = Math.max(eps, 2.6) * s
  const idx = simplifyClosedLoopIndices(pts, seedEps)
  const widths = widthsAlongLoop(pts, core, dist, width, height)
  // 方折/出锋补近邻点保住笔形；宽笔画圆转不补，交给渲染偏差按需补点，减少碎锚点。
  const dense = densifyCornerIndices(pts, idx, Math.min(cornerNear, 3), Math.max(cornerDeg, 50), widths)
  const tolCurve = 0.8 * s
  const tolCover = 1.4 * s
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
  // scale：图片相对原始尺寸被放大的倍数。放大后按倍数放宽种子步长与渲染容差，
  // 使波峰波谷数量与未放大时一致，而不是随像素数膨胀。
  const scale = opt.scale == null ? 1 : opt.scale

  const core = buildCurveCore(data, width, height, mode)
  const inkDist = buildInkDistance(core, width, height)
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
    const outer = anchorsFromLoop(loops[outerIdx], epsilon, cornerNear, cornerDeg, smooth, core, inkDist, width, height, scale)
    const holes = []
    for (let i = 0; i < loops.length; i++) {
      if (i === outerIdx) continue
      const a = Math.abs(loopSignedArea(loops[i]))
      if (a < minHoleArea) continue
      holes.push(anchorsFromLoop(loops[i], epsilon, cornerNear, cornerDeg, smooth, core, inkDist, width, height, scale))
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
