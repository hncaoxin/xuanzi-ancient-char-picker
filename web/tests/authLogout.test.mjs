import test from 'node:test'
import assert from 'node:assert/strict'
import { createPinia, setActivePinia } from 'pinia'

test('登出时先上报 offline，再失效服务端会话，最后清理本地状态', async () => {
  const calls = []
  const store = new Map([['pick_token', 'test-token']])
  globalThis.localStorage = {
    getItem: k => store.get(k) ?? null,
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: k => store.delete(k),
  }
  Object.defineProperty(globalThis, 'navigator', { value: { platform: 'Linux' }, configurable: true })
  globalThis.fetch = async (url, opts) => {
    calls.push({ url, method: opts?.method, auth: opts?.headers?.Authorization })
    return { ok: true, json: async () => ({ ok: true }) }
  }

  setActivePinia(createPinia())
  const { useAuth } = await import('../src/store.js')
  const auth = useAuth()
  auth.token = 'test-token'
  auth.user = { id: 7, nickname: 'tester' }

  await auth.logout()

  assert.deepEqual(calls.map(c => c.url), ['/api/client/offline', '/api/auth/logout'])
  // offline 必须在令牌仍有效时发出
  assert.equal(calls[0].auth, 'Bearer test-token')
  assert.equal(auth.user, null)
  assert.equal(auth.token, null)
  assert.equal(store.has('pick_token'), false)
})
