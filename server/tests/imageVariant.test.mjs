import test from 'node:test'
import assert from 'node:assert/strict'
import { selectServingFile } from '../src/imageVariant.js'

// 解析器：按名字返回绝对路径，不存在返回 null
const resolve = {
  vector: n => (n ? `/repairs/${n}` : null),
  repair: n => (n ? `/repairs/${n}` : null),
  original: n => (n ? `/img/${n}` : null),
}

test('存在矢量时优先生效，返回 SVG MIME（即使同时存在 PNG）', () => {
  const got = selectServingFile(
    { file_name: 'orig.jpg', repair_file_name: 'repair-1.png', repair_vector_name: 'repair-vector-1.svg' },
    resolve)
  assert.deepEqual(got, { path: '/repairs/repair-vector-1.svg', mime: 'image/svg+xml' })
})

test('无矢量、有 PNG 时回退 PNG（兼容旧数据）', () => {
  const got = selectServingFile(
    { file_name: 'orig.jpg', repair_file_name: 'repair-1.png', repair_vector_name: '' },
    resolve)
  assert.deepEqual(got, { path: '/repairs/repair-1.png', mime: 'image/png' })
})

test('无矢量无 PNG 时回退基础库原图，mime 由调用方按扩展名判定', () => {
  const got = selectServingFile(
    { file_name: 'orig.jpg', repair_file_name: '', repair_vector_name: '' },
    resolve)
  assert.deepEqual(got, { path: '/img/orig.jpg', mime: null })
})

test('矢量文件解析失败时跳过，不回退到残留 PNG 之外的原图', () => {
  const badResolve = { ...resolve, vector: () => null }
  const got = selectServingFile(
    { file_name: 'orig.jpg', repair_file_name: 'repair-1.png', repair_vector_name: 'missing.svg' },
    badResolve)
  assert.deepEqual(got, { path: '/repairs/repair-1.png', mime: 'image/png' })
})
