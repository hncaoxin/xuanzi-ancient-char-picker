import test from 'node:test'
import assert from 'node:assert/strict'
import {
  detectMode,
  toGrayscale,
  normalizeInk,
  removeBackgroundAndSpecks,
} from '../src/lib/imageRepair.js'

// 夹具：fn 返回 true 的像素为前景；opaque=true 时全图不透明；invert=true 翻转 RGB；
// inkColor 可给前景指定非灰颜色，用来验证透明底确实跳过灰度。
function makeImage(w, h, fn, opts = {}) {
  const { opaque = false, invert = false, inkColor = null } = opts
  const data = new Uint8ClampedArray(w * h * 4)
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const ink = fn(x + 0.5, y + 0.5)
      const c = ink && inkColor ? inkColor : [ink ? 0 : 255, ink ? 0 : 255, ink ? 0 : 255]
      const p = (y * w + x) * 4
      data[p] = c[0]; data[p + 1] = c[1]; data[p + 2] = c[2]
      data[p + 3] = opaque ? 255 : (ink ? 255 : 0)
    }
  }
  if (invert) {
    for (let p = 0; p < w * h; p++) {
      data[p * 4] = 255 - data[p * 4]
      data[p * 4 + 1] = 255 - data[p * 4 + 1]
      data[p * 4 + 2] = 255 - data[p * 4 + 2]
    }
  }
  return { data, width: w, height: h }
}
const inBox = (x0, y0, x1, y1) => (x, y) => x >= x0 && x <= x1 && y >= y0 && y <= y1

test('transparent 输入跳过灰度与反相', () => {
  const img = makeImage(20, 20, inBox(5, 5, 15, 15), { inkColor: [200, 100, 50] })
  assert.equal(detectMode(img), 'transparent')
  toGrayscale(img)
  const i = (10 * 20 + 10) * 4
  assert.deepEqual([img.data[i], img.data[i + 1], img.data[i + 2]], [200, 100, 50])
  assert.equal(img.data[i + 3], 255)
  const res = normalizeInk(img)
  assert.deepEqual(res, { mode: 'transparent', inverted: false })
  assert.deepEqual([img.data[i], img.data[i + 1], img.data[i + 2]], [200, 100, 50])
})

test('dark 输入反相后变成 light', () => {
  const img = makeImage(20, 20, inBox(5, 5, 15, 15), { opaque: true, invert: true })
  assert.equal(detectMode(img), 'dark')
  toGrayscale(img)
  const textI = (10 * 20 + 10) * 4
  const bgI = (0 * 20 + 0) * 4
  assert.ok(img.data[textI] >= 200, '原白字仍亮')
  assert.ok(img.data[bgI] <= 55, '原黑底仍暗')
  const res = normalizeInk(img)
  assert.equal(res.inverted, true)
  assert.equal(res.mode, 'light')
  assert.ok(img.data[textI] <= 55, '白字反相成黑字')
  assert.ok(img.data[bgI] >= 200, '黑底反相成白底')
})

test('removeBackgroundAndSpecks 清理非透明底小杂点并保留主体', () => {
  const img = makeImage(30, 30, () => false, { opaque: true })
  for (let y = 10; y < 16; y++) {
    for (let x = 10; x < 16; x++) {
      const i = (y * 30 + x) * 4
      img.data[i] = 0; img.data[i + 1] = 0; img.data[i + 2] = 0
    }
  }
  for (let y = 2; y < 4; y++) {
    for (let x = 2; x < 4; x++) {
      const i = (y * 30 + x) * 4
      img.data[i] = 0; img.data[i + 1] = 0; img.data[i + 2] = 0
    }
  }
  const res = removeBackgroundAndSpecks(img, { maxSpeckArea: 4 })
  assert.ok(res.removed >= 1)
  const speckI = (2 * 30 + 2) * 4
  assert.equal(img.data[speckI], 255, '2×2 孤立杂点被清成白底')
  const bodyI = (12 * 30 + 12) * 4
  assert.equal(img.data[bodyI], 0, '主体黑块保留')
})

test('removeBackgroundAndSpecks makeTransparent 将非透明白底背景转透明并保留前景', () => {
  const img = makeImage(20, 20, inBox(6, 6, 13, 13), { opaque: true }) // 白底黑字
  const res = removeBackgroundAndSpecks(img, { makeTransparent: true })
  assert.ok(res.transparentized > 0, '应有像素被转透明')
  const bgI = (0 * 20 + 0) * 4
  assert.equal(img.data[bgI + 3], 0, '背景像素 alpha 应为 0')
  assert.equal(img.data[bgI], 255, '背景 RGB 仍收敛为白（兼容）')
  const fgI = (10 * 20 + 10) * 4
  assert.equal(img.data[fgI + 3], 255, '主体前景 alpha 应保持 255')
  assert.equal(img.data[fgI], 0, '主体前景仍为黑')
  // 透明底输入不做事
  const transparentImg = makeImage(20, 20, inBox(6, 6, 13, 13)) // 默认透明底
  const r2 = removeBackgroundAndSpecks(transparentImg, { makeTransparent: true })
  assert.equal(r2.transparentized, 0)
})

test('removeBackgroundAndSpecks pureBlackInk 让主体纯黑且背景透明', () => {
  const img = makeImage(20, 20, inBox(6, 6, 13, 13), { opaque: true, inkColor: [90, 90, 90] })
  const res = removeBackgroundAndSpecks(img, { makeTransparent: true, pureBlackInk: true })
  assert.ok(res.transparentized > 0, '背景应转为透明')
  assert.ok(res.blackened > 0, '非纯黑前景应计入 blackened')
  const bgI = (0 * 20 + 0) * 4
  assert.equal(img.data[bgI + 3], 0, '背景 alpha 为 0')
  const fgI = (10 * 20 + 10) * 4
  assert.deepEqual([img.data[fgI], img.data[fgI + 1], img.data[fgI + 2]], [0, 0, 0], '主体收敛为纯黑')
  assert.equal(img.data[fgI + 3], 255, '主体保持不透明')
  const normal = makeImage(20, 20, inBox(6, 6, 13, 13), { opaque: true, inkColor: [90, 90, 90] })
  removeBackgroundAndSpecks(normal, { makeTransparent: true })
  assert.equal(normal.data[(10 * 20 + 10) * 4], 90, '未开启 pureBlackInk 时保留原行为')
})

test('removeBackgroundAndSpecks 灰底以边缘底色为准转透明并纯黑前景', () => {
  const w = 20, h = 20
  const data = new Uint8ClampedArray(w * h * 4)
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4
      const ink = x >= 6 && x <= 13 && y >= 6 && y <= 13
      const c = ink ? 120 : 40
      data[i] = c; data[i + 1] = c; data[i + 2] = c; data[i + 3] = 255
    }
  }
  const img = { data, width: w, height: h }
  const res = removeBackgroundAndSpecks(img, { makeTransparent: true, pureBlackInk: true, mode: 'dark' })
  assert.ok(res.transparentized > 0, '灰底像素转透明')
  assert.ok(res.blackened > 0, '灰底上的前景计为纯黑化')
  const bgI = (0 * w + 0) * 4
  assert.equal(img.data[bgI + 3], 0, '边缘底色透明')
  const fgI = (10 * w + 10) * 4
  assert.deepEqual([img.data[fgI], img.data[fgI + 1], img.data[fgI + 2]], [0, 0, 0], '前景收敛纯黑')
})

test('removeBackgroundAndSpecks 默认不转透明（向后兼容）', () => {
  const img = makeImage(20, 20, inBox(6, 6, 13, 13), { opaque: true })
  const res = removeBackgroundAndSpecks(img)
  assert.equal(res.transparentized, 0)
  const bgI = (0 * 20 + 0) * 4
  assert.equal(img.data[bgI + 3], 255, '默认模式下背景 alpha 仍为 255')
  const fgI = (10 * 20 + 10) * 4
  assert.equal(img.data[fgI + 3], 255)
})
