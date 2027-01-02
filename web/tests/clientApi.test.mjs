import test from 'node:test'
import assert from 'node:assert/strict'

function createStorage() {
  const data = new Map()
  return {
    getItem(key) { return data.has(key) ? data.get(key) : null },
    setItem(key, value) { data.set(key, String(value)) },
    removeItem(key) { data.delete(key) },
  }
}

function setNavigator(value) {
  try {
    Object.defineProperty(globalThis, 'navigator', { value, configurable: true, writable: true })
  } catch {
    // ignore if environment disallows
  }
}

test('clientApi.latestVersion 请求版本检查接口并带上客户端参数', async () => {
  const calls = []
  globalThis.localStorage = createStorage()
  setNavigator({ platform: 'Win32', userAgentData: { platform: 'Windows' } })
  globalThis.fetch = async (url, options = {}) => {
    calls.push({ url: String(url), method: options.method || 'GET', body: options.body })
    return new Response(JSON.stringify({ ok: true, updateAvailable: true, current: '1.0.0', latest: { version: '1.1.0' } }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    })
  }

  const { clientApi } = await import('../src/api.js?client-version-test')
  const data = await clientApi.latestVersion({ app_name: 'XuanziWeb', platform: 'web', current: '1.0.0' })

  assert.equal(data.updateAvailable, true)
  assert.equal(calls.length, 1)
  assert.match(calls[0].url, /\/api\/client\/version\/latest\?/)
  assert.match(calls[0].url, /app_name=XuanziWeb/)
  assert.match(calls[0].url, /platform=web/)
  assert.match(calls[0].url, /current=1\.0\.0/)
})

test('clientApi.submitFeedback 提交反馈并附带客户端标识', async () => {
  const calls = []
  const storage = createStorage()
  storage.setItem('pick_token', 'user-token')
  storage.setItem('pick_client_id', 'cid-1')
  globalThis.localStorage = storage
  setNavigator({ platform: 'Win32', userAgentData: { platform: 'Windows' } })
  globalThis.fetch = async (url, options = {}) => {
    calls.push({ url: String(url), method: options.method || 'GET', body: options.body, headers: options.headers || {} })
    return new Response(JSON.stringify({ ok: true, item: { id: 9, status: 'open' } }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    })
  }

  const { clientApi, CLIENT_APP } = await import('../src/api.js?client-feedback-test')
  const res = await clientApi.submitFeedback({ type: 'bug', title: 't', content: 'detail', contact: 'u@example.com' })

  assert.equal(res.item.id, 9)
  assert.equal(calls[0].url, '/api/client/feedback')
  assert.equal(calls[0].method, 'POST')
  const body = JSON.parse(calls[0].body)
  assert.equal(body.client_id, 'cid-1')
  assert.equal(body.app_name, CLIENT_APP.name)
  assert.equal(body.app_version, CLIENT_APP.version)
  assert.equal(body.type, 'bug')
  assert.equal(body.content, 'detail')
  assert.equal(body.contact, 'u@example.com')
})
