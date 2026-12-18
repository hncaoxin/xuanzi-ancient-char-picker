import test from 'node:test'
import assert from 'node:assert/strict'
import { toImageData, handleRepairRequest } from '../src/lib/repairWorkerCore.js'

function makeImage(w, h, fn) {
  const data = new Uint8ClampedArray(w * h * 4)
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = (y * w + x) * 4
    const ink = fn(x + 0.5, y + 0.5)
    const v = ink ? 0 : 255
    data[i] = v; data[i + 1] = v; data[i + 2] = v
    data[i + 3] = ink ? 255 : 0
  }
  return { data, width: w, height: h }
}

test('Worker 消息协议：七步顺序、请求 id 与结果结构一致', () => {
  const img = makeImage(60, 60, (x, y) => x >= 12 && x <= 48 && y >= 12 && y <= 48)
  const msgs = []
  handleRepairRequest({
    id: 7,
    image: img,
    options: { requestedScale: 2, maxHoleArea: 64, maxSpeckArea: 8 },
  }, m => msgs.push(m))

  assert.deepEqual(msgs.filter(m => m.type === 'step').map(m => m.name),
    ['grayscale', 'invert', 'background', 'upscale', 'curve', 'fill', 'erase'])
  assert.ok(msgs.every(m => m.id === 7), '所有消息携带同一个请求 id')
  const done = msgs.find(m => m.type === 'done')
  assert.ok(done)
  assert.equal(done.result.scale, 2)
  assert.ok(done.result.strokes.length >= 1)
  const out = done.result.imageData
  assert.equal(out.data.length, out.width * out.height * 4)
  assert.equal(out.width, 120)
  assert.equal(out.height, 120)
})

test('toImageData 把普通对象包装为 ImageData，且幂等', () => {
  class FakeImageData {
    constructor(data, width, height) { this.data = data; this.width = width; this.height = height }
  }
  const plain = { data: new Uint8ClampedArray(16), width: 2, height: 2 }
  const wrapped = toImageData(plain, FakeImageData)
  assert.ok(wrapped instanceof FakeImageData)
  assert.equal(wrapped.data, plain.data)
  assert.equal(wrapped.width, 2)
  assert.equal(wrapped.height, 2)
  assert.equal(toImageData(wrapped, FakeImageData), wrapped, '已是 ImageData 时不再包装')
  assert.equal(toImageData(plain, undefined), plain, '没有构造器时原样返回')
})

test('handleRepairRequest 捕获异常并回传 error 消息', () => {
  const bad = { get data() { throw new Error('boom') }, width: 1, height: 1 }
  const msgs = []
  handleRepairRequest({ id: 9, image: bad, options: {} }, m => msgs.push(m))
  assert.deepEqual(msgs, [{ id: 9, type: 'error', message: 'boom' }])
})
