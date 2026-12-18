import test from 'node:test'
import assert from 'node:assert/strict'
import { adminApi, setAdminToken } from '../src/api.js'

function stubFetch() {
  const calls = []
  globalThis.fetch = async (url, opts) => {
    calls.push({ url, opts })
    return { ok: true, json: async () => ({ ok: true }) }
  }
  globalThis.localStorage = {
    getItem: () => 'test-token',
    setItem: () => {},
    removeItem: () => {},
  }
  setAdminToken('test-token')
  return calls
}

test('保存修复时携带放大倍数请求头', async () => {
  const calls = stubFetch()
  const blob = new Blob(['png'], { type: 'image/png' })
  await adminApi.saveImageRepair(7, blob, 10)
  assert.equal(calls.length, 1)
  assert.equal(calls[0].url, '/api/admin/images/7/repair')
  assert.equal(calls[0].opts.method, 'POST')
  assert.equal(calls[0].opts.headers['Content-Type'], 'image/png')
  assert.equal(calls[0].opts.headers['X-Repair-Scale'], '10')
  assert.equal(calls[0].opts.headers.Authorization, 'Bearer test-token')
})

test('未传倍数时按 1 倍上报', async () => {
  const calls = stubFetch()
  await adminApi.saveImageRepair(7, new Blob(['png']))
  assert.equal(calls[0].opts.headers['X-Repair-Scale'], '1')
})

test('好字库接口按筛选条件分页查询', async () => {
  const calls = stubFetch()
  await adminApi.goodLibrary({ page: 2, pageSize: 12, char: '永', style: '行书', userId: 3 })
  assert.ok(calls[0].url.startsWith('/api/admin/good-library?'))
  const q = new URLSearchParams(calls[0].url.split('?')[1])
  assert.equal(q.get('page'), '2')
  assert.equal(q.get('pageSize'), '12')
  assert.equal(q.get('char'), '永')
  assert.equal(q.get('style'), '行书')
  assert.equal(q.get('userId'), '3')
})
