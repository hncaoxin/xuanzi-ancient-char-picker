import test from 'node:test'
import assert from 'node:assert/strict'
import { effectiveScale, upscaleHighQuality, extractStrokeCurves } from '../src/lib/imageRepair.js'

function makeTransparent(w, h, fn) {
  const data = new Uint8ClampedArray(w * h * 4)
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const ink = fn(x + 0.5, y + 0.5)
      const p = (y * w + x) * 4
      data[p] = 0; data[p + 1] = 0; data[p + 2] = 0
      data[p + 3] = ink ? 255 : 0
    }
  }
  return { data, width: w, height: h }
}
function onEdge(pts, core, w, h) {
  const at = (x, y) => x >= 0 && y >= 0 && x < w && y < h && core[y * w + x] === 1
  return pts.every(([x, y]) => {
    if (!Number.isInteger(x) || !Number.isInteger(y)) return false
    let inside = false, outside = false
    for (const [px, py] of [[x - 1, y - 1], [x, y - 1], [x - 1, y], [x, y]]) {
      if (at(px, py)) inside = true; else outside = true
    }
    return inside && outside
  })
}

test('10 倍输出尺寸正确', () => {
  const img = makeTransparent(40, 30, (x, y) => x >= 10 && x <= 30 && y >= 8 && y <= 22)
  assert.equal(effectiveScale(40, 30, 10), 10)
  const out = upscaleHighQuality(img, { factor: 10 })
  assert.equal(out.width, 400)
  assert.equal(out.height, 300)
  assert.equal(out.data.length, 400 * 300 * 4)
})

test('10 倍放大保持方折尖锋与孔洞', () => {
  const inInk = (x, y) => {
    const block = x >= 5 && x <= 35 && y >= 5 && y <= 35
    const notch = x >= 30 && x <= 35 && y >= 5 && y <= 10
    const hole = x >= 15 && x <= 20 && y >= 15 && y <= 20
    const tail = x >= 36 && x <= 39 && y >= 20 && y < 21
    return (block && !notch && !hole) || tail
  }
  const img = makeTransparent(40, 40, inInk)
  const out = upscaleHighQuality(img, { factor: 10 })
  const alpha = (x, y) => out.data[(y * out.width + x) * 4 + 3]
  assert.equal(alpha(175, 175), 0, '6×6 内孔保持透明')
  assert.equal(alpha(70, 70), 255, '方折角仍为前景')
  assert.equal(alpha(325, 75), 0, '直角缺口保持空白')
  assert.ok(alpha(385, 205) >= 128, '1px 尖锋保留')
  const curves = extractStrokeCurves(out, { mode: 'transparent', epsilon: 1.0, minHoleArea: 16, smooth: 2 })
  assert.ok(curves.strokes.length >= 1)
  assert.ok(curves.strokes[0].holes.length >= 1, '孔洞仍在曲线中')
  const core = new Uint8Array(out.width * out.height)
  for (let p = 0; p < core.length; p++) core[p] = out.data[p * 4 + 3] >= 128 ? 1 : 0
  assert.ok(onEdge(curves.strokes[0].outer, core, out.width, out.height))
})

test('同一输入重复放大结果一致', () => {
  const img = makeTransparent(32, 32, (x, y) => {
    const r = Math.hypot(x - 16, y - 16)
    return r <= 12 && r >= 6
  })
  const a = upscaleHighQuality(img, { factor: 3 })
  const b = upscaleHighQuality(img, { factor: 3 })
  assert.deepEqual(a.data, b.data)
})

test('超过输出上限时返回有效倍数', () => {
  assert.equal(effectiveScale(8200, 1, 100), 1, '原图已超宽，仍返回 1')
  assert.equal(effectiveScale(40, 40, 100), 100, '40×40×100² 正好 1600 万像素')
  assert.equal(effectiveScale(100, 100, 100), 40, '像素上限收敛到 40')
  assert.equal(effectiveScale(200, 200, 100), 20, '像素上限收敛到 20')
  const s = effectiveScale(2000, 2000, 100)
  assert.ok(2000 * s <= 8192)
  assert.ok(4000000 * s * s <= 16000000)
})
