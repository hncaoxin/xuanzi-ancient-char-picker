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
 * 按「覆盖率」重算主体轮廓边界像素，消除硬边锯齿（1px 抗锯齿）。
 * - 只改轮廓 1px 范围：主体内部与背景保持原样，不做高斯模糊，不会柔化笔画。
 * - 透明底：边界像素按覆盖率写 alpha，RGB 取邻近墨色，避免黑边/白边。
 * - 浅底/暗底：边界像素按覆盖率在「局部墨色 ↔ 底色」之间插值。
 * @param {ImageData} imageData
 * @returns {{pixels:number}}
 */
export function smoothEdges(imageData) {
  const res = { pixels: 0 }
  if (!imageData || !imageData.data) return res
  const { data, width, height } = imageData
  if (!width || !height) return res
  const total = width * height

  const mode = detectMode(imageData)
  // 核心主体遮罩：只取“确定是笔画”的像素，边界过渡交给覆盖率计算
  const core = new Uint8Array(total)
  for (let p = 0; p < total; p++) {
    const i = p * 4
    if (data[i + 3] < 16) { core[p] = 0; continue }
    if (mode === 'transparent') core[p] = data[i + 3] >= 160 ? 1 : 0
    else if (mode === 'light') core[p] = luma(data[i], data[i + 1], data[i + 2]) < 128 ? 1 : 0
    else core[p] = luma(data[i], data[i + 1], data[i + 2]) >= 128 ? 1 : 0
  }

  // 覆盖率：对二值遮罩做双线性重建后，统计每个像素框内的平均覆盖率。
  // 45° 锯齿会得到两侧各约 0.5 的过渡（真正平滑的对角线），
  // 而水平/垂直的直边是“本来就直”的边，直接跳过，避免整条边被加一层灰（柔化）。
  const S = total > 1500000 ? 2 : 4
  const sub = []
  for (let s = 0; s < S; s++) sub.push((s + 0.5) / S - 0.5)
  const cov = new Uint8Array(total)
  for (let y = 0; y < height; y++) {
    const row = y * width
    for (let x = 0; x < width; x++) {
      const p = row + x
      const v = core[p]
      const l = p > 0 ? core[p - 1] : v
      const r = p + 1 < total ? core[p + 1] : v
      const u = y > 0 ? core[p - width] : v
      const d = y < height - 1 ? core[p + width] : v
      const lOut = l !== v, rOut = r !== v, uOut = u !== v, dOut = d !== v
      if (!lOut && !rOut && !uOut && !dOut) continue // 内部或背景
      // 只在左右或只在上下存在差异 → 轴对齐直边，不处理
      if ((!uOut && !dOut) || (!lOut && !rOut)) continue
      let acc = 0
      for (let sy = 0; sy < S; sy++) {
        const fy = y + sub[sy]
        let y0 = Math.floor(fy)
        let ty = fy - y0
        if (y0 < 0) { y0 = 0; ty = 0 }
        else if (y0 > height - 2) { y0 = Math.max(0, height - 2); ty = 1 }
        const r0 = y0 * width
        const r1 = Math.min(height - 1, y0 + 1) * width
        for (let sx = 0; sx < S; sx++) {
          const fx = x + sub[sx]
          let x0 = Math.floor(fx)
          let tx = fx - x0
          if (x0 < 0) { x0 = 0; tx = 0 }
          else if (x0 > width - 2) { x0 = Math.max(0, width - 2); tx = 1 }
          const x1 = Math.min(width - 1, x0 + 1)
          acc +=
            core[r0 + x0] * (1 - tx) * (1 - ty) +
            core[r0 + x1] * tx * (1 - ty) +
            core[r1 + x0] * (1 - tx) * ty +
            core[r1 + x1] * tx * ty
        }
      }
      cov[p] = Math.round((acc / (S * S)) * 255)
    }
  }
  const inv = 1 / 255

  // 邻近墨色（核心遮罩内像素的平均 RGB），给新增的半透明像素上色
  function inkNear(x, y) {
    let r = 0, g = 0, b = 0, n = 0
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

  for (let y = 0; y < height; y++) {
    const row = y * width
    for (let x = 0; x < width; x++) {
      const p = row + x
      const c = cov[p] * inv
      // 只处理边界像素：完全在内 / 完全在外都保持原样
      if (c <= 0.06 || c >= 0.94) continue
      const i = p * 4
      if (mode === 'transparent') {
        const ink = inkNear(x, y)
        if (!ink) continue
        const a = Math.round(c * 255)
        if (a === data[i + 3] && data[i] === Math.round(ink[0]) && data[i + 1] === Math.round(ink[1]) && data[i + 2] === Math.round(ink[2])) continue
        data[i + 3] = a
        data[i] = Math.round(ink[0])
        data[i + 1] = Math.round(ink[1])
        data[i + 2] = Math.round(ink[2])
      } else {
        const ink = inkNear(x, y)
        if (!ink) continue
        data[i] = Math.round(ink[0] * c + bg[0] * (1 - c))
        data[i + 1] = Math.round(ink[1] * c + bg[1] * (1 - c))
        data[i + 2] = Math.round(ink[2] * c + bg[2] * (1 - c))
        data[i + 3] = 255
      }
      res.pixels++
    }
  }

  return res
}
