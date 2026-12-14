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
