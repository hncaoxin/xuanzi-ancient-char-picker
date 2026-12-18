import test from 'node:test'
import assert from 'node:assert/strict'
import zlib from 'node:zlib'
import { parsePngInfo, validateRepairUpload } from '../src/repairUpload.js'

function crc32(buf) {
  let c = 0xffffffff
  for (const b of buf) {
    c ^= b
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1))
  }
  return (c ^ 0xffffffff) >>> 0
}
function chunk(type, data) {
  const len = Buffer.alloc(4)
  len.writeUInt32BE(data.length, 0)
  const t = Buffer.from(type, 'latin1')
  const crc = Buffer.alloc(4)
  crc.writeUInt32BE(crc32(Buffer.concat([t, data])), 0)
  return Buffer.concat([len, t, data, crc])
}
function makePng(w, h) {
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(w, 0)
  ihdr.writeUInt32BE(h, 4)
  ihdr[8] = 8; ihdr[9] = 6 // 8-bit RGBA
  const raw = Buffer.alloc(h * (1 + w * 4))
  return Buffer.concat([sig, chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))])
}

test('validateRepairUpload 接受合法 10 倍尺寸', () => {
  const res = validateRepairUpload({ original: { width: 100, height: 80 }, png: { width: 1000, height: 800 }, scale: 10 })
  assert.equal(res.ok, true)
  assert.equal(parsePngInfo(makePng(1000, 800))?.width, 1000)
})

test('validateRepairUpload 拒绝尺寸不匹配', () => {
  const res = validateRepairUpload({ original: { width: 100, height: 80 }, png: { width: 900, height: 800 }, scale: 10 })
  assert.equal(res.ok, false)
  assert.match(res.error, /尺寸/)
})

test('validateRepairUpload 拒绝倍数越界与超大尺寸', () => {
  for (const scale of [0, 101, 1.5]) {
    const res = validateRepairUpload({ original: { width: 100, height: 80 }, png: { width: 100, height: 80 }, scale })
    assert.equal(res.ok, false, `scale=${scale} 应被拒绝`)
    assert.match(res.error, /倍数|尺寸/)
  }
  const huge = validateRepairUpload({ original: { width: 200, height: 200 }, png: { width: 20000, height: 20000 }, scale: 100 })
  assert.equal(huge.ok, false)
  assert.match(huge.error, /尺寸|像素/)
})

test('parsePngInfo 接受最小合法 PNG 并拒绝截断 PNG', () => {
  const png = makePng(1, 1)
  assert.deepEqual(parsePngInfo(png), { width: 1, height: 1, bitDepth: 8, colorType: 6 })
  assert.equal(parsePngInfo(png.subarray(0, png.length - 8)), null)
})
