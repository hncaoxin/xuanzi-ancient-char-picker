import test from 'node:test'
import assert from 'node:assert/strict'
import { parseSvgInfo, validateRepairVector, VECTOR_MAX_BYTES } from '../src/repairVector.js'

const good = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 40 40" fill="#000">\n  <path fill-rule="evenodd" d="M0 0C10 -2 20 3 40 0L40 40L0 40Z"/>\n</svg>'

test('parseSvgInfo 接受系统生成的 SVG', () => {
  const info = parseSvgInfo(good)
  assert.deepEqual(info, { width: 40, height: 40, pathCount: 1, bytes: Buffer.byteLength(good) })
})

test('validateRepairVector 校验 viewBox 与 PNG 尺寸一致', () => {
  assert.equal(validateRepairVector({ text: good, width: 40, height: 40 }).ok, true)
  const bad = validateRepairVector({ text: good, width: 80, height: 40 })
  assert.equal(bad.ok, false)
  assert.match(bad.error, /尺寸与图片不一致/)
})

test('拒绝脚本/事件/外部引用/DOCTYPE/未知标签', () => {
  const cases = [
    good.replace('<path', '<script>alert(1)</script><path'),
    good.replace('<path', '<foreignObject><path'),
    good.replace('<path', '<path onclick="x()"'),
    good.replace(' fill="#000"', ' href="http://evil" fill="#000"'),
    '<!DOCTYPE svg>' + good,
    good.replace('<path', '<use href="#x"/><path'),
    good.replace('d="M0 0', 'd="javascript:alert(1);M0 0'),
  ]
  for (const svg of cases) assert.equal(parseSvgInfo(svg), null)
})

test('拒绝缺少 evenodd、非法 d 字符、空 path 与超限体积', () => {
  assert.equal(parseSvgInfo(good.replace('fill-rule="evenodd" ', '')), null)
  assert.equal(parseSvgInfo(good.replace('M0 0', 'Q0 0')), null)
  assert.equal(parseSvgInfo('<svg viewBox="0 0 40 40"><path fill-rule="evenodd" d=""/></svg>'), null)
  assert.equal(parseSvgInfo('x'.repeat(VECTOR_MAX_BYTES + 1)), null)
})
