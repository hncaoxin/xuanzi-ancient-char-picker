import test from 'node:test'
import assert from 'node:assert/strict'
import { runRepairPipeline } from '../src/lib/imageRepair.js'

function makeFixture() {
  const w = 60, h = 60
  const data = new Uint8ClampedArray(w * h * 4)
  for (let p = 0; p < w * h; p++) {
    data[p * 4] = 255; data[p * 4 + 1] = 255; data[p * 4 + 2] = 255; data[p * 4 + 3] = 255
  }
  const put = (x, y, v) => {
    const i = (y * w + x) * 4
    data[i] = v; data[i + 1] = v; data[i + 2] = v
  }
  for (let y = 8; y <= 48; y++) for (let x = 8; x <= 48; x++) put(x, y, 0)
  for (let y = 20; y <= 23; y++) for (let x = 20; x <= 23; x++) put(x, y, 255) // 4×4 内孔
  for (let y = 2; y <= 3; y++) for (let x = 2; x <= 3; x++) put(x, y, 0) // 2×2 孤立杂点
  return { data, width: w, height: h }
}

test('流水线按七步产生最终曲线', () => {
  const steps = []
  const out = runRepairPipeline(makeFixture(), {
    requestedScale: 10,
    onStep: (name) => steps.push(name),
  })
  assert.deepEqual(steps, ['grayscale', 'invert', 'background', 'upscale', 'curve', 'fill', 'erase'])
  assert.equal(out.scale, 10)
  assert.equal(out.imageData.width, 600)
  assert.equal(out.imageData.height, 600)
  assert.ok(out.strokes.length >= 1)
})

test('流水线最终返回曲线', () => {
  const out = runRepairPipeline(makeFixture(), { requestedScale: 10 })
  assert.ok(out.stats.filledHoles >= 1, '放大后的 4×4 内孔被补上')
  assert.ok(out.stats.removedSpecksBefore >= 1, '前置去背景清掉 2×2 孤立点')
  assert.ok(out.stats.removedSpecksAfter >= 0, '后置去杂点正常执行')
  assert.ok(out.stats.smoothedPixels >= 0, '消锯齿正常执行')
  assert.ok(out.strokes.length >= 1, '清理后仍留下可微调曲线')
})

test('透明底输入跳过前三步但保持七步事件顺序', () => {
  const w = 40, h = 40
  const data = new Uint8ClampedArray(w * h * 4)
  for (let y = 8; y <= 30; y++) {
    for (let x = 8; x <= 30; x++) {
      const i = (y * w + x) * 4
      data[i + 3] = 255
    }
  }
  const steps = []
  const out = runRepairPipeline({ data, width: w, height: h }, {
    requestedScale: 2,
    onStep: (name) => steps.push(name),
  })
  assert.deepEqual(steps, ['grayscale', 'invert', 'background', 'upscale', 'curve', 'fill', 'erase'])
  assert.equal(out.scale, 2)
  assert.equal(out.mode, 'transparent')
  assert.ok(out.strokes.length >= 1)
})

test('非透明输入经 pipeline 后背景转透明且 mode 为 transparent', () => {
  const out = runRepairPipeline(makeFixture(), { requestedScale: 2 })
  assert.equal(out.mode, 'transparent')
  assert.ok(out.stats.transparentized > 0, '应统计转透明像素数')
  // 左上角背景应为透明
  const bgI = 0
  assert.equal(out.imageData.data[bgI + 3], 0, '背景像素应透明')
  // 主体区域应保留不透明（取中心黑块区域）
  const w = out.imageData.width
  const fgI = (30 * 2 * w + 30 * 2) * 4
  assert.equal(out.imageData.data[fgI + 3], 255, '主体前景应不透明')
})
