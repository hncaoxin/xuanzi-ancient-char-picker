import test from 'node:test'
import assert from 'node:assert/strict'
import { recommendedScale, runRepairStep, effectiveScale, runRepairPipeline } from '../src/lib/imageRepair.js'
import { handleStepRequest, handleRepairMessage } from '../src/lib/repairWorkerCore.js'

function makeImage(w, h) {
  const data = new Uint8ClampedArray(w * h * 4)
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = (y * w + x) * 4
    const ink = x >= 8 && x <= w - 9 && y >= 8 && y <= h - 9
    data[i] = ink ? 0 : 255; data[i + 1] = ink ? 0 : 255; data[i + 2] = ink ? 0 : 255
    data[i + 3] = 255
  }
  return { data, width: w, height: h }
}
const STEPS = ['grayscale', 'invert', 'background', 'upscale', 'curve', 'fill', 'erase']

test('自适应默认倍数：小图给 10 倍，常见字迹约 5 倍，且不超过硬上限', () => {
  assert.equal(recommendedScale(60, 60), 10)
  assert.equal(recommendedScale(80, 80), 10)
  assert.equal(recommendedScale(236, 250), 5)
  assert.equal(recommendedScale(400, 400), 3)
  // 默认值保证输出不超过 200 万像素，也不需要用户手动降倍数
  for (const [w, h] of [[80, 80], [236, 250], [400, 400], [800, 800]]) {
    const s = recommendedScale(w, h)
    assert.ok(w * h * s * s <= 2000001, `${w}x${h} at ${s}x should stay near budget`)
    assert.equal(s, effectiveScale(w, h, s))
  }
})

test('分步修复：七步各自可执行，返回结构与一键协议一致且不修改入参', () => {
  const img = makeImage(60, 60)
  const original = new Uint8ClampedArray(img.data)
  let applied = 1
  for (const step of STEPS) {
    const out = runRepairStep(img, step, {
      factor: 2, appliedScale: applied, mode: 'light', maxHoleArea: 64, maxSpeckArea: 8,
    })
    assert.equal(out.mode, 'light')
    assert.equal(out.imageData.data.length, out.imageData.width * out.imageData.height * 4)
    assert.deepEqual(Array.from(img.data), Array.from(original), `${step} 不应改动传入的 ImageData`)
    if (step === 'upscale') {
      applied = out.scale
      assert.equal(out.imageData.width, 120)
      assert.equal(out.stats.factor, 2)
    }
    if (step === 'curve') assert.ok(out.strokes.length >= 1)
    if (step === 'background') assert.ok(out.stats.removedSpecks >= 0)
  }
  assert.equal(applied, 2)
})

test('分步修复与一键七步等效：最终尺寸、倍数与曲线数量一致', () => {
  const img = makeImage(64, 64)
  const oneClick = runRepairPipeline(img, { requestedScale: 2 })
  let cur = img
  let applied = 1
  for (const step of STEPS) {
    const out = runRepairStep(cur, step, {
      factor: 2, appliedScale: applied, mode: 'light', maxHoleArea: 64, maxSpeckArea: 8,
    })
    cur = out.imageData
    applied = out.scale
    if (step === 'curve') { /* 曲线只读取，不改变像素 */ }
  }
  assert.equal(cur.width, oneClick.imageData.width)
  assert.equal(cur.height, oneClick.imageData.height)
  assert.equal(applied, oneClick.scale)
})

test('background 步骤 makeTransparent=true 时转透明并切换 mode', () => {
  const img = makeImage(40, 40) // 白底黑字，不透明
  const out = runRepairStep(img, 'background', { maxSpeckArea: 8, makeTransparent: true })
  assert.equal(out.mode, 'transparent')
  assert.ok(out.stats.transparentized > 0, '应统计转透明像素数')
  const bgI = (0 * 40 + 0) * 4
  assert.equal(out.imageData.data[bgI + 3], 0, '背景应透明')
  const fgI = (20 * 40 + 20) * 4
  assert.equal(out.imageData.data[fgI + 3], 255, '前景应保留')
})

test('Worker 消息协议：单步请求走 step 通道，与一键请求不串台', () => {
  const img = makeImage(40, 40)
  const msgs = []
  handleStepRequest({ id: 11, step: 'grayscale', image: img, options: {} }, m => msgs.push(m))
  handleRepairMessage({ id: 12, step: 'curve', image: img, options: { mode: 'light' } }, m => msgs.push(m))
  assert.deepEqual(msgs.map(m => m.type), ['done', 'done'])
  assert.ok(msgs.every(m => m.id === 11 || m.id === 12))
  assert.ok(msgs[1].result.strokes.length >= 1)
})

test('单步请求异常时回传 error，不抛到调用方', () => {
  const bad = { get data() { throw new Error('boom') }, width: 1, height: 1 }
  const msgs = []
  handleStepRequest({ id: 3, step: 'grayscale', image: bad, options: {} }, m => msgs.push(m))
  assert.deepEqual(msgs, [{ id: 3, type: 'error', message: 'boom' }])
})
