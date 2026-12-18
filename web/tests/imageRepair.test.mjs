import test from 'node:test'
import assert from 'node:assert/strict'
import { extractStrokeCurves, pointInPolygon } from '../src/lib/imageRepair.js'

// 透明模式：alpha 通道表示笔画；RGB 也涂黑以便同一夹具可测 light/dark 模式。
function makeImage(w, h, fn, { opaque = false, invert = false } = {}) {
  const data = new Uint8ClampedArray(w * h * 4)
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const ink = fn(x + 0.5, y + 0.5)
      const p = (y * w + x) * 4
      const v = ink ? 0 : 255
      data[p] = v; data[p + 1] = v; data[p + 2] = v
      data[p + 3] = opaque ? 255 : (ink ? 255 : 0)
    }
  }
  if (invert) for (let p = 0; p < w * h; p++) data[p * 4] = 255 - data[p * 4], data[p * 4 + 1] = 255 - data[p * 4 + 1], data[p * 4 + 2] = 255 - data[p * 4 + 2]
  return { data, width: w, height: h }
}
const OPT = { mode: 'transparent', epsilon: 1.0, minHoleArea: 16, smooth: 2 }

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
function coreOf(img) {
  const core = new Uint8Array(img.width * img.height)
  for (let p = 0; p < core.length; p++) core[p] = img.data[p * 4 + 3] >= 128 ? 1 : 0
  return core
}

test('单笔画：1 条外曲线、无内曲线、锚点在真实边缘且为整数', () => {
  const img = makeImage(60, 60, (x, y) => x >= 12 && x <= 48 && y >= 12 && y <= 48)
  const res = extractStrokeCurves(img, OPT)
  assert.equal(res.strokes.length, 1)
  assert.equal(res.strokes[0].holes.length, 0)
  assert.ok(res.strokes[0].outer.length >= 4)
  assert.ok(onEdge(res.strokes[0].outer, coreOf(img), 60, 60))
})

test('口字：外曲线包围外沿，内曲线包围内部空白', () => {
  const img = makeImage(80, 80, (x, y) => {
    const outside = x < 10 || x > 70 || y < 10 || y > 70
    const inside = x > 28 && x < 52 && y > 28 && y < 52
    return !outside && !inside
  })
  const res = extractStrokeCurves(img, OPT)
  assert.equal(res.strokes.length, 1)
  assert.equal(res.strokes[0].holes.length, 1)
  assert.ok(pointInPolygon(15, 15, res.strokes[0].outer))
  assert.ok(!pointInPolygon(15, 15, res.strokes[0].holes[0]))
  assert.ok(pointInPolygon(40, 40, res.strokes[0].outer))
  assert.ok(pointInPolygon(40, 40, res.strokes[0].holes[0]))
})

test('两笔画：2 条外曲线', () => {
  const img = makeImage(80, 60, (x, y) =>
    (x >= 8 && x <= 30 && y >= 8 && y <= 50) || (x >= 46 && x <= 68 && y >= 8 && y <= 50))
  const res = extractStrokeCurves(img, OPT)
  assert.equal(res.strokes.length, 2)
})

test('白底黑字与黑底白字均提取 1 条外曲线', () => {
  const f = (x, y) => x >= 12 && x <= 48 && y >= 12 && y <= 48
  assert.equal(extractStrokeCurves(makeImage(60, 60, f, { opaque: true }), { ...OPT, mode: 'light' }).strokes.length, 1)
  assert.equal(extractStrokeCurves(makeImage(60, 60, f, { opaque: true, invert: true }), { ...OPT, mode: 'dark' }).strokes.length, 1)
})

test('空白图：0 条曲线', () => {
  const img = makeImage(40, 40, () => false)
  assert.equal(extractStrokeCurves(img, OPT).strokes.length, 0)
})

test('行草连笔：细牵丝与主笔画相连时仍为 1 条外曲线，锚点贴边', () => {
  const img = makeImage(90, 90, (x, y) => {
    const main = x >= 10 && x <= 45 && y >= 12 && y <= 70
    const link = x >= 40 && x <= 78 && Math.abs(y - (45 + (x - 40) * 0.35)) <= 1.6
    const tail = x >= 76 && x <= 82 && y >= 52 && y <= 76
    return main || link || tail
  })
  const res = extractStrokeCurves(img, OPT)
  assert.equal(res.strokes.length, 1)
  assert.ok(res.strokes[0].outer.length >= 8)
  assert.ok(onEdge(res.strokes[0].outer, coreOf(img), 90, 90))
})

test('草书环转：闭环保留内孔且不吞掉细尾', () => {
  const img = makeImage(100, 100, (x, y) => {
    const r = Math.hypot(x - 42, y - 45)
    const ring = r <= 26 && r >= 17
    const tail = x >= 64 && x <= 88 && Math.abs(y - (58 + (x - 64) * 0.5)) <= 2
    return ring || tail
  })
  const res = extractStrokeCurves(img, OPT)
  assert.equal(res.strokes.length, 1)
  assert.equal(res.strokes[0].holes.length, 1)
  assert.ok(onEdge(res.strokes[0].outer, coreOf(img), 100, 100))
  assert.ok(onEdge(res.strokes[0].holes[0], coreOf(img), 100, 100))
})

test('精修确定性：同一输入两次提取完全一致，且所有外/内曲线锚点贴边', () => {
  const img = makeImage(100, 100, (x, y) => {
    const r = Math.hypot(x - 45, y - 45)
    const ring = r <= 26 && r >= 17
    const tail = x >= 64 && x <= 88 && Math.abs(y - (58 + (x - 64) * 0.5)) <= 2
    return ring || tail
  })
  const first = extractStrokeCurves(img, OPT)
  const second = extractStrokeCurves(img, OPT)
  assert.deepEqual(first, second, '缓存精修不得引入非确定性')
  const core = coreOf(img)
  for (const s of first.strokes) {
    assert.ok(onEdge(s.outer, core, 100, 100))
    for (const h of s.holes) assert.ok(onEdge(h, core, 100, 100))
  }
})
