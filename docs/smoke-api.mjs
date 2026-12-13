// 端到端接口冒烟：验证选字端落地所依赖的 API 契约
const BASE = process.env.BASE || 'http://localhost:3001'

async function j(path, opts = {}) {
  const res = await fetch(BASE + path, opts)
  const data = await res.json().catch(() => ({}))
  return { status: res.status, ok: res.ok, data }
}

async function waitUp() {
  for (let i = 0; i < 30; i++) {
    try {
      const r = await j('/api/task/chars')
      if (r.status === 401) return
      if (r.ok) return
    } catch (e) { /* not up yet */ }
    await new Promise(r => setTimeout(r, 500))
  }
  throw new Error('server not reachable')
}

async function main() {
  await waitUp()
  const nick = 'smoke_' + Date.now()
  const password = 'test123456'
  let reg = await j('/api/auth/register', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: '冒烟测试', nickname: nick, password, age: 28, user_type: '业余书法爱好者', study_years: '3-5年', level: '入门' }),
  })
  let token = reg.data.token
  if (!reg.ok) {
    const login = await j('/api/auth/login', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ nickname: nick, password }),
    })
    token = login.data.token
  }
  const H = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }

  const charsRes = await j('/api/task/chars', { headers: H })
  const chars = charsRes.data.items || []
  console.log('register:', reg.status, '| chars:', chars.length, '| progress:', JSON.stringify(charsRes.data.progress))

  const target = chars.find(c => (c.status === 'pending' || c.status === 'done') && Number(c.image_count) > 0) || chars.find(c => Number(c.image_count) > 0)
  if (!target) throw new Error('no char with images')
  const detail = await j('/api/task/char/' + target.id, { headers: H })
  const images = detail.data.images || []
  console.log('char:', target.char, '| images:', images.length, '| first url:', images[0] && images[0].url)
  console.log('char type/variants:', detail.data.char.type, JSON.stringify(detail.data.char.variants))

  if (images[0]) {
    const imgRes = await fetch(BASE + images[0].url, { method: 'HEAD' })
    console.log('image HEAD:', imgRes.status, imgRes.headers.get('content-type'))
    const save = await j(`/api/task/char/${target.id}/submit`, {
      method: 'POST', headers: H,
      body: JSON.stringify({ selectedIds: [images[0].id], skipNone: false, durationMs: 1234 }),
    })
    const after = await j('/api/task/char/' + target.id, { headers: H })
    console.log('submit selection:', save.status, '| selectedIds now:', JSON.stringify(after.data.selectedIds))
    const skip = await j(`/api/task/char/${target.id}/submit`, {
      method: 'POST', headers: H,
      body: JSON.stringify({ selectedIds: [], skipNone: true, durationMs: 100 }),
    })
    console.log('submit skipNone:', skip.status)
    const charsAfter = await j('/api/task/chars', { headers: H })
    const row = (charsAfter.data.items || []).find(c => c.id === target.id)
    console.log('status after skip:', row && row.status, '| selected_count:', row && row.selected_count)
    // restore pending to avoid leaving a skip record
    const reset = await j(`/api/task/char/${target.id}/submit`, {
      method: 'POST', headers: H,
      body: JSON.stringify({ selectedIds: [], skipNone: false, durationMs: 0 }),
    })
    const charsReset = await j('/api/task/chars', { headers: H })
    const row2 = (charsReset.data.items || []).find(c => c.id === target.id)
    console.log('reset submit:', reset.status, '| status now:', row2 && row2.status)
  }

  const html = await fetch(BASE + '/')
  console.log('SPA / :', html.status, html.headers.get('content-type'))
  const text = await html.text()
  console.log('SPA has built asset:', /\/assets\/index-.*\.js/.test(text))
}

main().catch(e => { console.error('SMOKE FAIL:', e); process.exit(1) })
