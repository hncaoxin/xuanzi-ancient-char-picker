<script setup>
import { ref, computed, onMounted, onUnmounted, nextTick } from 'vue'
import { adminApi, getAdminToken, setAdminToken, clearAdminToken } from '../api'
import { autoFillHoles, removeSpecks, smoothEdges, detectMode, extractStrokeCurves, pointInPolygon } from '../lib/imageRepair'

const PAGE_META = {
  overview: { title: '数据总览', sub: '字库、选票、用户与审计的实时概览', crumb: '总览' },
  analytics: { title: '统计分析', sub: '覆盖、趋势、画像、质量与长尾的全量分析', crumb: '统计分析' },
  repair: { title: '图片修复', sub: '逐字检查字迹，智能补洞与笔刷修补后另存修复版本', crumb: '图片修复' },
  selections: { title: '选票明细', sub: '按字、书体与人群筛选真实选票记录', crumb: '选票明细' },
  users: { title: '用户管理', sub: '真实注册用户与行为统计', crumb: '用户' },
  audits: { title: '审计日志', sub: '管理员操作记录，只读留存', crumb: '审计日志' },
  settings: { title: '设置', sub: '账号安全、数据概览与导出', crumb: '设置' },
}

const ACTION_LABELS = {
  'admin.login': '管理员登录',
  'admin.change_password': '修改管理员密码',
  'admin.reset_user_password': '重置用户密码',
  'admin.disable_user': '禁用用户',
  'admin.enable_user': '启用用户',
  'admin.delete_user': '删除用户',
  'admin.export_csv': '导出CSV',
  'admin.image_repair': '修复图片',
  'admin.image_restore': '还原图片',
  'user.register': '用户注册',
  'user.change_password': '用户修改密码',
}
const AUDIT_ACTIONS = Object.keys(ACTION_LABELS)

function readAdminToken() {
  try {
    const t = getAdminToken()
    if (!t) return null
    return JSON.parse(atob(t.split('.')[1]))
  } catch { return null }
}

const authed = ref(!!getAdminToken())
const me = ref(readAdminToken())
const booting = ref(true)

const loginForm = ref({ username: 'admin', password: '' })
const showLoginPw = ref(false)
const loginErr = ref('')
const loginLoading = ref(false)

const page = ref('overview')
const railOpen = ref(false)
const exportOpen = ref(false)
const exportWrap = ref(null)

const overview = ref(null)
const stats = ref(null)
const analytics = ref(null)
const analyticsLoading = ref(false)
const recent = ref([])
const filterOptions = ref({ styles: [], chars: [], userTypes: [], ageGroups: [] })

const users = ref({ items: [], total: 0, page: 1, pageSize: 20, q: '', userType: '', status: '' })
const sels = ref({ items: [], total: 0, page: 1, pageSize: 25, q: '', char: '', style: '', user_type: '', age_group: '', user_id: 0, user_label: '' })
const audits = ref({ items: [], total: 0, page: 1, pageSize: 20, q: '', action: '' })
const repair = ref({
  items: [], total: 0, page: 1, pageSize: 24, q: '', char: '', style: '', state: '',
  loading: false, loadingImage: false, saving: false,
  activeId: 0, active: null, mode: 'transparent',
  dirty: false, tool: 'brush', size: 16,
  // 边缘曲线：外曲线逐笔画，内曲线为笔画内空白；activeStroke 为当前选中笔画下标
  curves: { strokes: [], dragging: null, selectedAnchor: null, version: 0 },
  activeStroke: 0, showCurves: false, curveSmooth: 2, curveAddMode: false, hideImageForCurve: false,
  maxHoleArea: 64, maxSpeckArea: 8,
  zoom: 1, fit: true, showOriginal: false,
  status: '从左侧选择一张字迹开始修复',
})
const repairCanvasEl = ref(null)
const repairCurveEl = ref(null)
const repairStageEl = ref(null)
const repairMenuOpen = ref(false)
const spaceHeld = ref(false)
const panning = ref(false)
let panStart = null
const repairHist = ref({ undo: 0, redo: 0 })
const repairCanvasSize = ref({ w: 0, h: 0 })
// 原图在工作板内的偏移；工作板按原图 1.25 倍留白，保存时裁掉留白
const repairCrop = ref({ x: 0, y: 0 })
const repairCursor = ref({ show: false, x: 0, y: 0, d: 0 })
const repairOriginalUrl = ref('')
let repairCanvas = null
let repairCtx = null
let repairCurveCanvas = null
let repairCurveCtx = null
let repairUndo = []
let repairRedo = []
let painting = false
let lastPaintPt = null
let originalObjectUrl = ''
let repairTimer = null
let repairRO = null
let repairFitRaf = 0

const userDrawerEl = ref(null)
const auditDrawerEl = ref(null)
const imgDlgEl = ref(null)
const confirmDlgEl = ref(null)

const activeUser = ref(null)
const userRecent = ref([])
const activeAudit = ref(null)
const confirmState = ref(null)
const imageList = ref([])
const imageIndex = ref(0)

const toasts = ref([])
let toastSeq = 0
let userTimer = null
let selTimer = null
let auditTimer = null

const pwForm = ref({ oldPassword: '', newPassword: '', confirm: '' })
const pwErr = ref('')
const pwLoading = ref(false)

/* ---------- helpers ---------- */
const fmt = (n) => Number(n || 0).toLocaleString('zh-CN')
function fmtSec(ms) {
  const s = Math.round(Number(ms || 0) / 1000)
  if (s >= 60) return (s / 60).toFixed(1) + ' 分'
  return s + ' 秒'
}
function heatBg(v, max) {
  const ratio = v ? Math.min(1, v / Math.max(1, max)) : 0
  return `rgba(163,58,38,${(0.05 + ratio * 0.5).toFixed(2)})`
}

function parseTs(s) {
  const m = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?/.exec(String(s || ''))
  if (!m) return NaN
  return Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +(m[6] || 0))
}
const pad2 = (n) => String(n).padStart(2, '0')

function fullTime(s) {
  const t = parseTs(s)
  if (!t) return '—'
  const d = new Date(t)
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`
}
function relTime(s) {
  const t = parseTs(s)
  if (!t) return '—'
  const diff = Math.max(0, Date.now() - t)
  const min = 60000, hr = 3600000, day = 86400000
  if (diff < 45 * min) return Math.max(1, Math.round(diff / min)) + ' 分钟前'
  if (diff < 36 * hr) return Math.max(1, Math.round(diff / hr)) + ' 小时前'
  if (diff < 14 * day) return Math.max(1, Math.round(diff / day)) + ' 天前'
  const d = new Date(t)
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`
}
function displayName(u) { return (u && (u.nickname || u.name)) || ('用户' + (u?.id ?? '')) }
function initials(name) { const s = String(name || '').trim(); return s ? s.slice(0, 1) : '?' }
function avatarTone(name) {
  let sum = 0
  const s = String(name || '')
  for (let i = 0; i < s.length; i++) sum += s.charCodeAt(i)
  return 't' + ((sum % 4) + 1)
}
function imgSrc(item) {
  if (!item) return ''
  // 图片一律走签名 URL（服务端下发），不再拼接可枚举的 /images/ 静态路径
  return item.url || ''
}
function actionLabel(a) { return ACTION_LABELS[a] || a || '—' }
function actionTone(a) {
  if (/disable|delete/i.test(String(a))) return 'danger'
  if (/enable|login/i.test(String(a))) return 'ok'
  return ''
}
function metaPreview(meta) {
  if (!meta) return '—'
  let s = String(meta)
  try { s = JSON.stringify(JSON.parse(s)) } catch { /* keep raw */ }
  return s.length > 80 ? s.slice(0, 80) + '…' : s
}
function prettyMeta(meta) {
  if (!meta) return '—'
  try { return JSON.stringify(JSON.parse(meta), null, 2) } catch { return String(meta) }
}
function toast(msg) {
  const id = ++toastSeq
  toasts.value.push({ id, msg })
  setTimeout(() => { toasts.value = toasts.value.filter(t => t.id !== id) }, 2400)
}

/* ---------- derived ---------- */
const userPages = computed(() => Math.max(1, Math.ceil((users.value.total || 0) / (users.value.pageSize || 1))))
const selPages = computed(() => Math.max(1, Math.ceil((sels.value.total || 0) / (sels.value.pageSize || 1))))
const auditPages = computed(() => Math.max(1, Math.ceil((audits.value.total || 0) / (audits.value.pageSize || 1))))
const repairPages = computed(() => Math.max(1, Math.ceil((repair.value.total || 0) / (repair.value.pageSize || 1))))
const topImages = computed(() => (stats.value?.topImages || []).slice(0, 8))
const styleDist = computed(() => (stats.value?.byStyle || []).filter(x => x.votes > 0))
const styleMax = computed(() => Math.max(1, ...styleDist.value.map(x => x.votes || 0)))
const dynastyDist = computed(() => (stats.value?.byDynasty || []).filter(x => x.votes > 0).slice(0, 8))
const dynastyMax = computed(() => Math.max(1, ...dynastyDist.value.map(x => x.votes || 0)))
const avgPerChar = computed(() => {
  const c = overview.value?.chars || 0
  return c ? ((overview.value?.images || 0) / c).toFixed(1) : '0'
})

/* ---------- analytics ---------- */
const anaKpi = computed(() => analytics.value?.kpi || {})
const completionRate = computed(() => {
  const k = anaKpi.value
  const total = (k.doneChars || 0) + (k.skipped || 0)
  return total ? Math.round(((k.doneChars || 0) * 1000) / total) / 10 : 0
})
const anaTrend = computed(() => analytics.value?.trend || [])
const trendMax = computed(() => Math.max(1, ...anaTrend.value.map(x => x.selections || 0)))
const trendTotal = computed(() => anaTrend.value.reduce((s, x) => s + (x.selections || 0), 0))
const anaDau = computed(() => analytics.value?.dau || [])
const dauMax = computed(() => Math.max(1, ...anaDau.value.map(x => x.users || 0)))
const anaProfile = computed(() => analytics.value?.profile || { byUserType: [], byAgeGroup: [], byStudyYears: [], byLevel: [] })
const profileUserMax = computed(() => Math.max(1, ...anaProfile.value.byUserType.map(x => x.count || 0)))
const profileAgeMax = computed(() => Math.max(1, ...anaProfile.value.byAgeGroup.map(x => x.count || 0)))
const anaStyle = computed(() => (analytics.value?.styleDist || []).filter(x => x.votes > 0))
const anaStyleMax = computed(() => Math.max(1, ...anaStyle.value.map(x => x.votes || 0)))
const anaDynasty = computed(() => (analytics.value?.dynastyDist || []).filter(x => x.votes > 0).slice(0, 8))
const anaDynastyMax = computed(() => Math.max(1, ...anaDynasty.value.map(x => x.votes || 0)))
const matrixStyles = computed(() => {
  const list = anaStyle.value.map(x => x.style).filter(Boolean)
  return list.length ? list : [...new Set((analytics.value?.typeStyle || []).map(x => x.style))]
})
function buildMatrix(rows, key, cols) {
  const map = new Map()
  let max = 1
  for (const r of rows || []) {
    const name = r[key] || '未知'
    if (!map.has(name)) map.set(name, { name, total: 0, cells: {} })
    const item = map.get(name)
    const style = r.style || '未知'
    item.cells[style] = (item.cells[style] || 0) + (r.votes || 0)
    item.total += r.votes || 0
    if ((r.votes || 0) > max) max = r.votes
  }
  const styles = cols.length ? cols : [...new Set((rows || []).map(r => r.style || '未知'))]
  return { list: [...map.values()].sort((a, b) => b.total - a.total), styles, max }
}
const typeMatrix = computed(() => buildMatrix(analytics.value?.typeStyle || [], 'user_type', matrixStyles.value))
const ageMatrix = computed(() => buildMatrix(analytics.value?.ageStyle || [], 'age_group', matrixStyles.value))
const anaConsistency = computed(() => analytics.value?.consistency || { controversial: [], consistent: [], chars: 0, avgTopShare: 0 })
const anaDuration = computed(() => analytics.value?.duration || { buckets: [], avgMs: 0, medianMs: 0, fastCount: 0, missing: 0, total: 0 })
const durationMax = computed(() => Math.max(1, ...anaDuration.value.buckets.map(x => x.count || 0)))
const anaRetention = computed(() => analytics.value?.retention || { cohorts: [], d1Rate: 0, d7Rate: 0, cohortUsers: 0 })
const anaLongTail = computed(() => analytics.value?.longTail || { histogram: [], votedImages: 0, zeroVoteImages: 0, top1Share: 0, top10Share: 0 })
const tailMax = computed(() => Math.max(1, ...anaLongTail.value.histogram.map(x => x.count || 0)))
const anaCoverage = computed(() => analytics.value?.coverage || { total: 0, covered: 0, rate: 0, topChars: [] })
const anaSkipReasons = computed(() => analytics.value?.skipReasons || [])
const qualityItems = computed(() => {
  const q = analytics.value?.quality
  if (!q) return []
  return [
    { k: '无图的字', v: fmt(q.charsWithoutImages) + ' 个' },
    { k: '仅 1 张图的字', v: fmt(q.charsWithLt2Images) + ' 个' },
    { k: '每字图片最少 / 最多', v: q.minImagesPerChar + ' / ' + q.maxImagesPerChar + ' 张' },
    { k: '缺失书体 / 朝代', v: fmt(q.missingStyle) + ' / ' + fmt(q.missingDynasty) + ' 张' },
    { k: '缺失作者 / 来源', v: fmt(q.missingAuthor) + ' / ' + fmt(q.missingSource) + ' 张' },
    { k: '选票缺失时长', v: fmt(q.missingDuration) + ' 条' },
    { k: '跳过未填原因', v: fmt(q.skippedNoReason) + ' 条' },
    { k: '完成但无选票', v: fmt(q.doneWithoutSelection) + ' 条' },
  ]
})
const navSelCount = computed(() => fmt(overview.value?.selections ?? sels.value.total))
const navUserCount = computed(() => fmt(overview.value?.users ?? users.value.total))
const navAuditCount = computed(() => audits.value.total ? fmt(audits.value.total) : '—')
const selChips = computed(() => {
  const s = sels.value
  const out = []
  if (s.q) out.push({ key: 'q', label: '搜索：' + s.q })
  if (s.char) out.push({ key: 'char', label: '字：' + s.char })
  if (s.style) out.push({ key: 'style', label: '书体：' + s.style })
  if (s.user_type) out.push({ key: 'user_type', label: '类型：' + s.user_type })
  if (s.age_group) out.push({ key: 'age_group', label: '年龄：' + s.age_group })
  if (s.user_id) out.push({ key: 'user_id', label: '用户：' + (s.user_label || '#' + s.user_id) })
  return out
})
const imageCurrent = computed(() => imageList.value[imageIndex.value] || null)
const canUndo = computed(() => repairHist.value.undo > 0)
const canRedo = computed(() => repairHist.value.redo > 0)
const brushCursorStyle = computed(() => {
  const c = repairCursor.value
  if (!c.show) return { display: 'none' }
  return {
    left: c.x + 'px',
    top: c.y + 'px',
    width: c.d + 'px',
    height: c.d + 'px',
    borderColor: repair.value.tool === 'eraser' ? '#A33A26' : '#1D1B18',
  }
})
const activeCurve = computed(() => {
  const s = repair.value.curves.strokes
  return s.length ? s[Math.min(repair.value.activeStroke, s.length - 1)] : null
})
// 曲线只在“曲线”工具下可编辑；补笔/擦除时曲线仅作为参考显示，不响应锚点/加点操作。
const curveEditable = computed(() => repair.value.tool === 'curve')
const curveSummary = computed(() => {
  const n = repair.value.curves.strokes.length
  if (!n) return '无曲线'
  const s = activeCurve.value
  return `第 ${repair.value.activeStroke + 1}/${n} 笔 · 内曲线 ${s ? s.holes.length : 0}`
})
const pwScore = computed(() => {
  const v = pwForm.value.newPassword
  if (!v) return 0
  let s = 0
  if (v.length >= 6) s++
  if (v.length >= 10) s++
  if (/[a-z]/.test(v) && /[A-Z]/.test(v)) s++
  if (/\d/.test(v)) s++
  if (/[^A-Za-z0-9]/.test(v)) s++
  return Math.min(4, s)
})
const pwScoreText = computed(() => ['', '很弱', '弱', '一般', '较强', '强'][pwScore.value] || '')
const pwScoreLabel = computed(() => {
  if (!pwForm.value.newPassword) return '至少 6 位，含字母与数字'
  return '密码强度：' + (pwScoreText.value || '很弱')
})

/* ---------- auth ---------- */
function closeAllOverlays() {
  ;[userDrawerEl, auditDrawerEl, imgDlgEl, confirmDlgEl].forEach(r => { if (r.value?.open) r.value.close() })
  confirmState.value = null
  activeUser.value = null
  activeAudit.value = null
  userRecent.value = []
  imageList.value = []
  imageIndex.value = 0
  exportOpen.value = false
  railOpen.value = false
}
function handleUnauthorized(e) {
  if (e?.response?.status === 401) {
    clearAdminToken()
    authed.value = false
    me.value = null
    loginErr.value = '登录已失效，请重新登录'
    closeAllOverlays()
    return true
  }
  return false
}
async function doLogin() {
  loginErr.value = ''
  const username = loginForm.value.username.trim()
  if (!username || !loginForm.value.password) { loginErr.value = '请输入账号和密码。'; return }
  loginLoading.value = true
  try {
    const data = await adminApi.login({ username, password: loginForm.value.password })
    setAdminToken(data.token)
    me.value = data.admin || { username }
    authed.value = true
    loginForm.value.password = ''
    await afterAuth()
    toast('欢迎回来，' + (me.value?.username || '管理员'))
  } catch (e) {
    loginErr.value = e.message || '登录失败，请检查账号密码。'
  } finally {
    loginLoading.value = false
  }
}
async function afterAuth() {
  page.value = 'overview'
  await Promise.all([loadFilters(), loadOverview()])
}
async function logout() {
  const ok = await askConfirm({ title: '退出登录', text: '确认退出管理后台？', okLabel: '退出登录' })
  if (!ok) return
  clearAdminToken()
  authed.value = false
  me.value = null
  loginErr.value = ''
  page.value = 'overview'
  closeAllOverlays()
  toast('已退出登录')
}

/* ---------- loaders ---------- */
async function loadFilters() {
  try {
    const d = await adminApi.filters()
    filterOptions.value = {
      styles: d.styles || [],
      chars: d.chars || [],
      userTypes: (d.userTypes && d.userTypes.length ? d.userTypes : d.allUserTypes) || [],
      ageGroups: (d.ageGroups && d.ageGroups.length ? d.ageGroups : d.allAgeGroups) || [],
    }
  } catch (e) {
    if (!handleUnauthorized(e)) { /* filters are optional */ }
  }
}
async function loadOverview() {
  try {
    const [o, s, r, a] = await Promise.all([
      adminApi.overview(),
      adminApi.stats(),
      adminApi.selections('page=1&pageSize=6'),
      adminApi.audits('page=1&pageSize=1'),
    ])
    overview.value = o || {}
    stats.value = s || {}
    recent.value = r.items || []
    if (!audits.value.items.length) audits.value.total = a.total || 0
  } catch (e) {
    if (handleUnauthorized(e)) return
    toast('加载总览失败：' + e.message)
  }
}
async function ensureOverview() { if (!overview.value) await loadOverview() }

async function loadAnalytics() {
  analyticsLoading.value = true
  try {
    analytics.value = await adminApi.analytics()
  } catch (e) {
    if (handleUnauthorized(e)) return
    toast('加载统计失败：' + e.message)
  } finally {
    analyticsLoading.value = false
  }
}

function usersQuery() {
  const p = new URLSearchParams()
  p.set('page', users.value.page)
  p.set('pageSize', users.value.pageSize)
  if (users.value.q) p.set('q', users.value.q)
  if (users.value.userType) p.set('user_type', users.value.userType)
  if (users.value.status) p.set('status', users.value.status)
  return p.toString()
}
async function loadUsers(p) {
  if (p) users.value.page = p
  try {
    const d = await adminApi.users(usersQuery())
    users.value.items = d.items || []
    users.value.total = d.total || 0
    users.value.page = d.page || 1
    users.value.pageSize = d.pageSize || users.value.pageSize
  } catch (e) {
    if (handleUnauthorized(e)) return
    toast('加载用户失败：' + e.message)
  }
}
function selsQuery() {
  const p = new URLSearchParams()
  p.set('page', sels.value.page)
  p.set('pageSize', sels.value.pageSize)
  for (const k of ['q', 'char', 'style', 'user_type', 'age_group']) if (sels.value[k]) p.set(k, sels.value[k])
  if (sels.value.user_id) p.set('user_id', sels.value.user_id)
  return p.toString()
}
async function loadSelections(p) {
  if (p) sels.value.page = p
  try {
    const d = await adminApi.selections(selsQuery())
    sels.value.items = d.items || []
    sels.value.total = d.total || 0
    sels.value.page = d.page || 1
    sels.value.pageSize = d.pageSize || sels.value.pageSize
  } catch (e) {
    if (handleUnauthorized(e)) return
    toast('加载选票失败：' + e.message)
  }
}
function auditsQuery() {
  const p = new URLSearchParams()
  p.set('page', audits.value.page)
  p.set('pageSize', audits.value.pageSize)
  if (audits.value.q) p.set('q', audits.value.q)
  if (audits.value.action) p.set('action', audits.value.action)
  return p.toString()
}
async function loadAudits(p) {
  if (p) audits.value.page = p
  try {
    const d = await adminApi.audits(auditsQuery())
    audits.value.items = d.items || []
    audits.value.total = d.total || 0
    audits.value.page = d.page || 1
    audits.value.pageSize = d.pageSize || audits.value.pageSize
  } catch (e) {
    if (handleUnauthorized(e)) return
    toast('加载审计失败：' + e.message)
  }
}

/* ---------- navigation ---------- */
function goPage(p) {
  if (!PAGE_META[p]) p = 'overview'
  page.value = p
  railOpen.value = false
  exportOpen.value = false
  if (p === 'overview') loadOverview()
  else if (p === 'analytics') loadAnalytics()
  else if (p === 'repair') { loadRepairImages(repair.value.page); nextTick(() => requestAnimationFrame(() => { if (repair.value.fit) fitRepair() })) }
  else if (p === 'users') loadUsers(1)
  else if (p === 'selections') loadSelections(1)
  else if (p === 'audits') loadAudits(1)
  else if (p === 'settings') ensureOverview()
}
function refreshPage() {
  if (page.value === 'overview') loadOverview()
  else if (page.value === 'analytics') loadAnalytics()
  else if (page.value === 'repair') loadRepairImages(repair.value.page)
  else if (page.value === 'users') loadUsers(users.value.page)
  else if (page.value === 'selections') loadSelections(sels.value.page)
  else if (page.value === 'audits') loadAudits(audits.value.page)
  else { loadOverview(); toast('已刷新') }
}

/* ---------- filters ---------- */
function onUserSearch() { clearTimeout(userTimer); userTimer = setTimeout(() => { users.value.page = 1; loadUsers() }, 320) }
function onSelSearch() { clearTimeout(selTimer); selTimer = setTimeout(() => { sels.value.page = 1; loadSelections() }, 320) }
function onAuditSearch() { clearTimeout(auditTimer); auditTimer = setTimeout(() => { audits.value.page = 1; loadAudits() }, 320) }
function applyUserFilter() { users.value.page = 1; loadUsers() }
function applySelFilter() { sels.value.page = 1; loadSelections() }
function applyAuditFilter() { audits.value.page = 1; loadAudits() }
function clearSelFilter(key) {
  sels.value[key] = key === 'user_id' ? 0 : ''
  if (key === 'user_id') sels.value.user_label = ''
  sels.value.page = 1
  loadSelections()
}
function clearSelFilters() {
  Object.assign(sels.value, { q: '', char: '', style: '', user_type: '', age_group: '', user_id: 0, user_label: '', page: 1 })
  loadSelections()
}
function changePageSize(which) {
  if (which === 'users') { users.value.page = 1; loadUsers() }
  else if (which === 'sels') { sels.value.page = 1; loadSelections() }
  else if (which === 'audits') { audits.value.page = 1; loadAudits() }
}

/* ---------- users ---------- */
function showDialog(el) { if (el && !el.open) el.showModal() }
async function openUser(u) {
  activeUser.value = u
  userRecent.value = []
  showDialog(userDrawerEl.value)
  try {
    const d = await adminApi.selections('page=1&pageSize=5&user_id=' + u.id)
    userRecent.value = d.items || []
  } catch (e) {
    if (!handleUnauthorized(e)) userRecent.value = []
  }
}
function closeUser() { if (userDrawerEl.value?.open) userDrawerEl.value.close() }
function onUserClose() { activeUser.value = null; userRecent.value = [] }
async function toggleUser(u) {
  if (!u) return
  const act = u.disabled ? '启用' : '禁用'
  const ok = await askConfirm({ title: act + '账号', text: `确认${act}用户「${displayName(u)}」？`, okLabel: act })
  if (!ok) return
  try {
    const r = await adminApi.toggleUserDisabled(u.id)
    u.disabled = r.disabled ? 1 : 0
    if (activeUser.value?.id === u.id) activeUser.value.disabled = u.disabled
    toast('已' + act)
    if (users.value.status) await loadUsers(users.value.page)
    loadOverview()
  } catch (e) {
    if (handleUnauthorized(e)) return
    toast(act + '失败：' + e.message)
  }
}
async function resetUserPassword(u) {
  const np = window.prompt(`为用户「${displayName(u)}」设置新密码（至少 6 位）：`)
  if (np === null) return
  if (!np || np.length < 6) { toast('密码至少 6 位'); return }
  try {
    await adminApi.resetUserPassword(u.id, { newPassword: np })
    toast('密码已重置')
  } catch (e) {
    if (handleUnauthorized(e)) return
    toast('重置失败：' + e.message)
  }
}
async function deleteUser(u) {
  if (!u) return
  const ok = await askConfirm({
    title: '删除用户',
    text: `确认删除用户「${displayName(u)}」及其全部选票与进度？此操作不可恢复。`,
    okLabel: '删除用户',
  })
  if (!ok) return
  try {
    await adminApi.deleteUser(u.id)
    if (activeUser.value?.id === u.id) closeUser()
    toast('已删除用户')
    await loadUsers(1)
    loadOverview()
  } catch (e) {
    if (handleUnauthorized(e)) return
    toast('删除失败：' + e.message)
  }
}
function viewUserSelections() {
  const u = activeUser.value
  if (!u) return
  closeUser()
  Object.assign(sels.value, { q: '', char: '', style: '', user_type: '', age_group: '', user_id: u.id, user_label: displayName(u), page: 1 })
  goPage('selections')
}

/* ---------- image dialog ---------- */
function openImage(item, list) {
  if (!item) return
  const arr = (list && list.length ? list : [item]).filter(x => x && x.file_name)
  let idx = arr.indexOf(item)
  if (idx < 0) idx = arr.findIndex(x => x.file_name === item.file_name && x.char === item.char)
  imageList.value = arr
  imageIndex.value = Math.max(0, idx)
  showDialog(imgDlgEl.value)
}
function imagePrev() { if (imageIndex.value > 0) imageIndex.value-- }
function imageNext() { if (imageIndex.value < imageList.value.length - 1) imageIndex.value++ }
function closeImage() { if (imgDlgEl.value?.open) imgDlgEl.value.close() }
function onImageClose() { imageList.value = []; imageIndex.value = 0 }

/* ---------- image repair ---------- */
function repairQuery() {
  const p = new URLSearchParams()
  p.set('page', repair.value.page)
  p.set('pageSize', repair.value.pageSize)
  for (const k of ['q', 'char', 'style', 'state']) if (repair.value[k]) p.set(k, repair.value[k])
  return p.toString()
}
function onRepairSearch() {
  clearTimeout(repairTimer)
  repairTimer = setTimeout(() => { repair.value.page = 1; loadRepairImages() }, 320)
}
function applyRepairFilter() { repair.value.page = 1; loadRepairImages() }
function changeRepairPageSize() { repair.value.page = 1; loadRepairImages() }
async function loadRepairImages(p) {
  if (p) repair.value.page = p
  repair.value.loading = true
  try {
    const d = await adminApi.images(repairQuery())
    repair.value.items = d.items || []
    repair.value.total = d.total || 0
    repair.value.page = d.page || repair.value.page
    repair.value.pageSize = d.pageSize || repair.value.pageSize
  } catch (e) {
    if (!handleUnauthorized(e)) toast('加载字迹失败：' + e.message)
  } finally {
    repair.value.loading = false
  }
}
function findRepairItem(id) {
  return repair.value.items.find(x => x.id === id) || null
}
function releaseOriginalUrl() {
  if (originalObjectUrl) { URL.revokeObjectURL(originalObjectUrl); originalObjectUrl = '' }
  repairOriginalUrl.value = ''
}
function updateRepairHist() {
  repairHist.value = { undo: repairUndo.length, redo: repairRedo.length }
}
function snapshotRepair() {
  if (!repairCtx || !repairCanvas) return false
  try {
    repairUndo.push(repairCtx.getImageData(0, 0, repairCanvas.width, repairCanvas.height))
    if (repairUndo.length > 16) repairUndo.shift()
    repairRedo = []
    updateRepairHist()
    return true
  } catch { return false }
}
function invalidateCurves(message) {
  if (!repair.value.curves.strokes.length) return
  repair.value.curves.strokes = []
  repair.value.curves.dragging = null
  repair.value.curves.selectedAnchor = null
  repair.value.activeStroke = 0
  repair.value.showCurves = false
  drawRepairCurves()
  if (message) repair.value.status = message
}
function undoRepair() {
  if (!repairCtx || !repairUndo.length) return
  repairRedo.push(repairCtx.getImageData(0, 0, repairCanvas.width, repairCanvas.height))
  repairCtx.putImageData(repairUndo.pop(), 0, 0)
  repair.value.dirty = true
  repair.value.status = '已撤销上一步修改'
  invalidateCurves('已撤销上一步修改，曲线已清除，请按需重新生成')
  updateRepairHist()
}
function redoRepair() {
  if (!repairCtx || !repairRedo.length) return
  repairUndo.push(repairCtx.getImageData(0, 0, repairCanvas.width, repairCanvas.height))
  repairCtx.putImageData(repairRedo.pop(), 0, 0)
  repair.value.dirty = true
  repair.value.status = '已重做修改'
  invalidateCurves('已重做修改，曲线已清除，请按需重新生成')
  updateRepairHist()
}
function applyRepairZoom() {
  if (!repairCanvas) return
  const w = Math.max(1, Math.round(repairCanvas.width * repair.value.zoom)) + 'px'
  const h = Math.max(1, Math.round(repairCanvas.height * repair.value.zoom)) + 'px'
  repairCanvas.style.width = w
  repairCanvas.style.height = h
  if (repairCurveEl.value) {
    syncCurveCanvas()
    drawRepairCurves()
  }
}
function fitRepair() {
  if (!repairCanvas) return
  // 规则：画布显示尺寸 = 图片原始尺寸的 1.25 倍（水平/垂直各 1.25）
  repair.value.fit = false
  const z = 1.25
  repair.value.zoom = z
  repair.value.pan = { x: 0, y: 0 }
  applyRepairZoom()
}

function setRepairZoom(z, anchor) {
  if (!repairCanvas || !repairStageEl.value) return
  const stage = repairStageEl.value
  const next = Math.max(0.05, Math.min(16, z))
  if (Math.abs(next - repair.value.zoom) < 1e-4) return
  const stageRect = stage.getBoundingClientRect()
  const before = repairCanvas.getBoundingClientRect()
  const a = anchor || {
    cx: Math.min(1, Math.max(0, (stageRect.left + stage.clientWidth / 2 - before.left) / Math.max(1, before.width))),
    cy: Math.min(1, Math.max(0, (stageRect.top + stage.clientHeight / 2 - before.top) / Math.max(1, before.height))),
    clientX: stageRect.left + stage.clientWidth / 2,
    clientY: stageRect.top + stage.clientHeight / 2,
  }
  repair.value.zoom = next
  repair.value.fit = false
  applyRepairZoom()
  const after = repairCanvas.getBoundingClientRect()
  // 画布内容区在滚动容器内的偏移
  const contentLeft = after.left - stageRect.left + stage.scrollLeft
  const contentTop = after.top - stageRect.top + stage.scrollTop
  stage.scrollLeft = contentLeft + a.cx * after.width - (a.clientX - stageRect.left)
  stage.scrollTop = contentTop + a.cy * after.height - (a.clientY - stageRect.top)
}
function zoomRepair(dir) {
  if (!repairCanvas) return
  setRepairZoom(repair.value.zoom * (dir > 0 ? 1.25 : 0.8))
}
function onRepairWheel(ev) {
  if (!repair.value.activeId || !repairCanvas || !repairStageEl.value) return
  const stage = repairStageEl.value
  // 不同设备 deltaMode 的行/页单位换算成像素
  const unit = ev.deltaMode === 1 ? 16 : ev.deltaMode === 2 ? Math.max(120, stage.clientHeight) : 1
  // Shift + 滚轮：横向平移；Alt + 滚轮：纵向平移（不想缩放时用）
  if ((ev.shiftKey || ev.altKey) && !(ev.ctrlKey || ev.metaKey)) {
    ev.preventDefault()
    if (ev.shiftKey) stage.scrollLeft += (ev.deltaY || ev.deltaX) * unit
    else stage.scrollTop += ev.deltaY * unit
    return
  }
  // 普通滚轮 / Ctrl / ⌘ / 触控板捏合：以光标为锚点缩放
  ev.preventDefault()
  const rect = repairCanvas.getBoundingClientRect()
  const cx = (ev.clientX - rect.left) / Math.max(1, rect.width)
  const cy = (ev.clientY - rect.top) / Math.max(1, rect.height)
  setRepairZoom(repair.value.zoom * (ev.deltaY < 0 ? 1.15 : 1 / 1.15), {
    cx: Math.min(1, Math.max(0, cx)),
    cy: Math.min(1, Math.max(0, cy)),
    clientX: ev.clientX,
    clientY: ev.clientY,
  })
}
// 平移：空格 + 左键拖动、或中键拖动；不干扰补笔/擦除
function stagePanStart(ev) {
  if (!repair.value.activeId || !repairStageEl.value) return false
  const middle = ev.button === 1
  const spaceLeft = ev.button === 0 && spaceHeld.value
  if (!middle && !spaceLeft) return false
  ev.preventDefault()
  panning.value = true
  panStart = {
    x: ev.clientX,
    y: ev.clientY,
    sl: repairStageEl.value.scrollLeft,
    st: repairStageEl.value.scrollTop,
    id: ev.pointerId,
  }
  try { repairStageEl.value.setPointerCapture?.(ev.pointerId) } catch { /* ignore */ }
  return true
}
function onStagePointerDown(ev) { stagePanStart(ev) }
function onStagePointerMove(ev) {
  if (!panning.value || !panStart || !repairStageEl.value) return
  ev.preventDefault()
  repairStageEl.value.scrollLeft = panStart.sl - (ev.clientX - panStart.x)
  repairStageEl.value.scrollTop = panStart.st - (ev.clientY - panStart.y)
}
function onStagePointerUp(ev) {
  if (!panning.value) return
  panning.value = false
  const id = panStart?.id
  panStart = null
  if (id != null) {
    try { repairStageEl.value?.releasePointerCapture?.(id) } catch { /* ignore */ }
  }
}
// 中键在部分浏览器会触发自动滚动，这里连同 auxclick 一起拦掉
function onStageMouseDown(ev) {
  if (ev.button === 1 || (ev.button === 0 && spaceHeld.value)) ev.preventDefault()
}
async function openRepair(item, { force = false } = {}) {
  if (!item?.id) return
  if (!force && repair.value.activeId === item.id) return
  if (!force && repair.value.dirty) {
    const ok = await askConfirm({ title: '放弃未保存修改', text: '当前字迹的修改尚未保存，切换后修改将丢失。', okLabel: '放弃修改' })
    if (!ok) return
  }
  repair.value.loadingImage = true
  repair.value.showOriginal = false
  releaseOriginalUrl()
  try {
    const blob = await adminApi.imageBlob(item.id, 'current')
    const bmp = await createImageBitmap(blob)
    const bw = bmp.width, bh = bmp.height
    const canvas = repairCanvasEl.value
    if (!canvas) throw new Error('编辑器尚未就绪')
    // 工作板 = 原图尺寸 × 1.25：原图居中，四周各留 12.5% 空白。
    // 笔画原本紧贴图边，留白后才能把笔刷移动到笔画外侧；保存时裁回原图尺寸。
    const padX = Math.round(bw * 0.125)
    const padY = Math.round(bh * 0.125)
    const boardW = bw + padX * 2
    const boardH = bh + padY * 2
    canvas.width = boardW
    canvas.height = boardH
    const ctx = canvas.getContext('2d', { willReadFrequently: true })
    ctx.clearRect(0, 0, boardW, boardH)
    ctx.drawImage(bmp, padX, padY)
    let mode = 'transparent'
    try { mode = detectMode(ctx.getImageData(padX, padY, bw, bh)) } catch { /* 保持透明底 */ }
    // 留白底色与原图一致，保证 detectMode / 修复算法仍按正确底色工作
    if (mode !== 'transparent') {
      const bg = mode === 'light' ? '#ffffff' : '#000000'
      ctx.fillStyle = bg
      ctx.fillRect(0, 0, boardW, padY)
      ctx.fillRect(0, boardH - padY, boardW, padY)
      ctx.fillRect(0, padY, padX, bh)
      ctx.fillRect(boardW - padX, padY, padX, bh)
    }
    if (bmp.close) bmp.close()
    repairCanvas = canvas
    repairCtx = ctx
    repairCrop.value = { x: padX, y: padY }
    repair.value.mode = mode
    repair.value.curves.strokes = []
    repair.value.curves.dragging = null
    repair.value.curves.selectedAnchor = null
    repair.value.activeStroke = 0
    repair.value.showCurves = false
    repairUndo = []
    repairRedo = []
    updateRepairHist()
    repairCanvasSize.value = { w: bw, h: bh }
    const fresh = findRepairItem(item.id) || item
    repair.value.activeId = item.id
    repair.value.active = { ...fresh }
    repair.value.dirty = false
    repair.value.fit = true
    repair.value.zoom = 1
    repair.value.status = `已载入 ${bw}×${bh}，可使用「智能补洞」或笔刷`
    await nextTick()
    syncCurveCanvas()
    fitRepair()
    // 图片切换后布局/滚动条可能还在收敛，下一帧再按整图适配一次
    requestAnimationFrame(() => { if (repair.value.activeId && repair.value.fit) fitRepair() })
  } catch (e) {
    if (!handleUnauthorized(e)) toast('载入失败：' + e.message)
  } finally {
    repair.value.loadingImage = false
  }
}
function canvasPoint(ev) {
  const rect = repairCanvas.getBoundingClientRect()
  return {
    x: (ev.clientX - rect.left) * repairCanvas.width / Math.max(1, rect.width),
    y: (ev.clientY - rect.top) * repairCanvas.height / Math.max(1, rect.height),
  }
}
// ---- 边缘曲线：外曲线逐笔画，内曲线为笔画内空白（飞白/留白） ----
function curveOverlayMetrics() {
  if (!repairCanvas) return null
  const z = repair.value.zoom || 1
  const dpr = window.devicePixelRatio || 1
  const cssW = Math.max(1, Math.round(repairCanvas.width * z))
  const cssH = Math.max(1, Math.round(repairCanvas.height * z))
  const pxW = Math.max(1, Math.round(cssW * dpr))
  const pxH = Math.max(1, Math.round(cssH * dpr))
  return { z, dpr, cssW, cssH, pxW, pxH }
}
function syncCurveCanvas() {
  const overlay = repairCurveEl.value
  if (!overlay || !repairCanvas) return
  const m = curveOverlayMetrics()
  if (!m) return
  overlay.width = m.pxW
  overlay.height = m.pxH
  overlay.style.width = m.cssW + 'px'
  overlay.style.height = m.cssH + 'px'
  repairCurveCanvas = overlay
  repairCurveCtx = overlay.getContext('2d')
}
// 每段曲线是两个相邻锚点之间的三次贝塞尔：端点就是锚点，相邻段共享同一锚点切线，保证过点且无折角。
function curveSegmentControls(pts, i, smooth) {
  const n = pts.length
  // 不再提供“直线”档：即使滑到最小也保持正常曲率。1→0.16，4→0.37。
  const v = Math.max(0, Math.min(4, smooth ?? 0))
  const k = 0.16 + Math.max(0, v - 1) * 0.07
  // 基础切线：相邻单位方向之和决定方向，长度受较短边限制；角点取角平分线，避免过冲。
  const T = []
  for (let a = 0; a < n; a++) {
    const prev = pts[(a - 1 + n) % n], cur = pts[a], next = pts[(a + 1) % n]
    const ax = cur[0] - prev[0], ay = cur[1] - prev[1]
    const bx = next[0] - cur[0], by = next[1] - cur[1]
    const la = Math.hypot(ax, ay), lb = Math.hypot(bx, by)
    const ma = la || 1, mb = lb || 1
    let dx = ax / ma + bx / mb
    let dy = ay / ma + by / mb
    let dl = Math.hypot(dx, dy)
    if (dl < 1e-9) { dx = bx / mb; dy = by / mb; dl = 1 }
    const len = Math.min(la || lb || 1, lb || la || 1)
    T.push([(dx / dl) * len * k, (dy / dl) * len * k])
  }
  // 逐段校正：让一段的两个控制点落在弦的同侧且垂直分量达到下限。
  // 校正写回锚点切线，因此相邻段共享结果，仍保持 C1 连续；迭代收敛避免互相破坏。
  for (let pass = 0; pass < 4; pass++) {
    for (let s = 0; s < n; s++) {
      const j = (s + 1) % n
      const a = pts[s], b = pts[j]
      const cx = b[0] - a[0], cy = b[1] - a[1]
      const cl = Math.hypot(cx, cy) || 1
      const px = -cy / cl, py = cx / cl
      const c1 = T[s][0] * px + T[s][1] * py
      const c2 = -(T[j][0] * px + T[j][1] * py)
      const prevLen = Math.hypot(a[0] - pts[(s - 1 + n) % n][0], a[1] - pts[(s - 1 + n) % n][1]) || cl
      const h = Math.max(1.5, 0.08 * Math.min(prevLen, cl))
      // 固定交替符号，避免近共线抖动时正负来回震荡；相邻段自然形成圆润波浪而非直线。
      const sign = s % 2 === 0 ? 1 : -1
      const target = sign * h
      T[s][0] += px * (target - c1)
      T[s][1] += py * (target - c1)
      // c2 = -dot(T[j], perp)，要让 c2=target，需 dot(T[j],perp)=-target。
      const t2perp = -c2
      T[j][0] += px * (-target - t2perp)
      T[j][1] += py * (-target - t2perp)
    }
  }
  const p1 = pts[i], p2 = pts[(i + 1) % n]
  return [
    p1,
    [p1[0] + T[i][0], p1[1] + T[i][1]],
    [p2[0] - T[(i + 1) % n][0], p2[1] - T[(i + 1) % n][1]],
    p2,
  ]
}
function bezierPoint(b, t) {
  const mt = 1 - t
  const a = mt * mt * mt
  const c = 3 * mt * mt * t
  const d = 3 * mt * t * t
  const e = t * t * t
  return [a * b[0][0] + c * b[1][0] + d * b[2][0] + e * b[3][0], a * b[0][1] + c * b[1][1] + d * b[2][1] + e * b[3][1]]
}
function curveRenderPts(pts, smooth) {
  if (!pts || pts.length < 2) return pts || []
  if (pts.length < 3) return pts.map(p => [p[0], p[1]])
  const out = []
  const segs = 10
  for (let i = 0; i < pts.length; i++) {
    const b = curveSegmentControls(pts, i, smooth)
    for (let j = 0; j < segs; j++) out.push(bezierPoint(b, j / segs))
  }
  return out
}
function drawCurvePath(ctx, pts) {
  if (!pts || pts.length < 3) return
  ctx.moveTo(pts[0][0], pts[0][1])
  for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i][0], pts[i][1])
  ctx.closePath()
}
function drawSmoothCurvePath(ctx, pts) {
  if (!pts || pts.length < 3) return
  ctx.moveTo(pts[0][0], pts[0][1])
  for (let i = 0; i < pts.length; i++) {
    const b = curveSegmentControls(pts, i, repair.value.curveSmooth)
    ctx.bezierCurveTo(b[1][0], b[1][1], b[2][0], b[2][1], b[3][0], b[3][1])
  }
  ctx.closePath()
}

// 曲线约束在补笔/擦除时是逐像素调用：采样多边形必须缓存，不能在热路径里反复重建。
const curvePolyCache = new WeakMap()
function bumpCurveVersion() {
  repair.value.curves.version = (repair.value.curves.version || 0) + 1
}
function polyBBox(pts) {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity
  for (const p of pts) {
    if (p[0] < minX) minX = p[0]
    if (p[1] < minY) minY = p[1]
    if (p[0] > maxX) maxX = p[0]
    if (p[1] > maxY) maxY = p[1]
  }
  return [minX, minY, maxX, maxY]
}
function inPolyBBox(p, box) {
  return box && p.x >= box[0] && p.x <= box[2] && p.y >= box[1] && p.y <= box[3]
}
function cachedCurvePolys(s) {
  const sm = repair.value.curveSmooth
  const ver = repair.value.curves.version || 0
  const hit = curvePolyCache.get(s)
  if (hit && hit.sm === sm && hit.ver === ver) return hit.data
  const outer = curveRenderPts(s.outer, sm)
  const holes = s.holes.map(h => curveRenderPts(h, sm))
  const data = {
    outer, holes,
    outerBox: polyBBox(outer),
    holeBoxes: holes.map(polyBBox),
  }
  curvePolyCache.set(s, { sm, ver, data })
  return data
}
function drawRepairCurves() {
  const ctx = repairCurveCtx
  if (!ctx || !repairCurveCanvas) return
  const m = curveOverlayMetrics()
  if (!m) return
  // 确保 overlay 分辨率匹配当前缩放/DPR，避免马赛克
  if (repairCurveCanvas.width !== m.pxW || repairCurveCanvas.height !== m.pxH) {
    repairCurveCanvas.width = m.pxW
    repairCurveCanvas.height = m.pxH
    repairCurveCanvas.style.width = m.cssW + 'px'
    repairCurveCanvas.style.height = m.cssH + 'px'
  }
  const scale = m.dpr * m.z
  ctx.setTransform(scale, 0, 0, scale, 0, 0)
  ctx.clearRect(0, 0, repairCanvas.width, repairCanvas.height)
  if (!repair.value.showCurves) { ctx.setTransform(1, 0, 0, 1, 0, 0); return }
  const strokes = repair.value.curves.strokes
  const sel = repair.value.curves.selectedAnchor
  strokes.forEach((s, idx) => {
    const active = idx === repair.value.activeStroke
    ctx.save()
    ctx.lineJoin = 'round'
    ctx.lineCap = 'round'
    ctx.lineWidth = 2.2 / scale
    ctx.setLineDash([])
    // 外曲线：品红（黑/白字上都清晰）；内曲线：青绿，实线显示
    ctx.strokeStyle = active ? '#E23B7A' : 'rgba(226,59,122,.55)'
    ctx.beginPath(); drawSmoothCurvePath(ctx, s.outer); ctx.stroke()
    ctx.strokeStyle = active ? '#14A37A' : 'rgba(20,163,122,.5)'
    for (const h of s.holes) { ctx.beginPath(); drawSmoothCurvePath(ctx, h); ctx.stroke() }
    if (active && curveEditable.value) {
      const rr = 5.2 / scale
      const drawPt = (pt, color, key) => {
        const selected = sel && sel.stroke === idx && sel.key === key
        // 锚点中心使用锚点坐标本身（曲线经过锚点）
        ctx.beginPath(); ctx.arc(pt[0], pt[1], selected ? rr * 1.5 : rr, 0, Math.PI * 2)
        ctx.fillStyle = color
        ctx.fill()
        ctx.strokeStyle = selected ? '#111' : 'rgba(255,255,255,.96)'
        ctx.lineWidth = 1.6 / scale
        ctx.stroke()
      }
      for (let i = 0; i < s.outer.length; i++) drawPt(s.outer[i], '#E23B7A', `o-${i}`)
      for (let hi = 0; hi < s.holes.length; hi++) {
        const h = s.holes[hi]
        for (let i = 0; i < h.length; i++) drawPt(h[i], '#14A37A', `h-${hi}-${i}`)
      }
    }
    ctx.restore()
  })
  ctx.setTransform(1, 0, 0, 1, 0, 0)
}
// 角点附近自动补锚点：锐角处两侧各插入一个近邻锚点，让圆角半径更小、更贴合原笔画。
// 插入点仍落在原边缘上，且曲线经过所有锚点；手动“加点”继续可用于局部微调。
function densifyCorners(strokes) {
  const SHARP = 110
  const RATIO = 0.22
  function densify(pts) {
    if (!pts || pts.length < 3) return pts
    const out = []
    for (let i = 0; i < pts.length; i++) {
      const prev = pts[(i - 1 + pts.length) % pts.length]
      const cur = pts[i]
      const next = pts[(i + 1) % pts.length]
      const ax = cur[0] - prev[0], ay = cur[1] - prev[1]
      const bx = next[0] - cur[0], by = next[1] - cur[1]
      const la = Math.hypot(ax, ay), lb = Math.hypot(bx, by)
      const cos = la && lb ? (ax * bx + ay * by) / (la * lb) : 1
      const angle = Math.acos(Math.max(-1, Math.min(1, cos))) * 180 / Math.PI
      if (angle > 1 && angle < SHARP && la > 8 && lb > 8) {
        out.push([prev[0] + ax * (1 - RATIO), prev[1] + ay * (1 - RATIO)])
        out.push(cur)
        out.push([cur[0] + bx * RATIO, cur[1] + by * RATIO])
      } else {
        out.push(cur)
      }
    }
    return out
  }
  return (strokes || []).map(s => ({ ...s, outer: densify(s.outer), holes: s.holes.map(densify) }))
}
function generateCurves() {
  if (!curveEditable.value) { toast('请先切换到“曲线”工具再生成曲线'); return 0 }
  if (!repairCtx || !repairCanvas) return 0
  const img = repairCtx.getImageData(0, 0, repairCanvas.width, repairCanvas.height)
  const data = extractStrokeCurves(img, { mode: repair.value.mode, epsilon: 2.8, minHoleArea: 16 })
  const strokes = densifyCorners(data.strokes)
  repair.value.curves.strokes = strokes
  bumpCurveVersion()
  repair.value.curves.dragging = null
  repair.value.curves.selectedAnchor = null
  repair.value.activeStroke = 0
  repair.value.showCurves = strokes.length > 0
  syncCurveCanvas()
  applyRepairZoom()
  drawRepairCurves()
  const holes = strokes.reduce((n, s) => n + s.holes.length, 0)
  repair.value.status = strokes.length
    ? `已生成 ${strokes.length} 条外曲线 / ${holes} 条内曲线，可拖动锚点调整`
    : '未识别到可圈选的笔画'
  toast(repair.value.status)
  return data.strokes.length
}
function selectTool(tool) {
  repair.value.tool = tool
  painting = false
  lastPaintPt = null
  if (tool === 'curve') {
    if (repair.value.curves.strokes.length && !repair.value.showCurves) repair.value.showCurves = true
    repair.value.status = repair.value.curves.strokes.length
      ? '曲线编辑：拖动锚点调形，加点模式可新增锚点'
      : '曲线编辑：可先点击“生成曲线”'
  } else {
    // 切到补笔/擦除时，曲线操作全部锁定，避免误选锚点。
    repair.value.curveAddMode = false
    repair.value.hideImageForCurve = false
    repair.value.curves.dragging = null
    repair.value.curves.selectedAnchor = null
    repair.value.status = tool === 'eraser' ? '擦除中：曲线已锁定为参考' : '补笔中：曲线已锁定为参考'
  }
  drawRepairCurves()
}
function toggleCurveDisplay() {
  if (!repair.value.curves.strokes.length) return
  repair.value.showCurves = !repair.value.showCurves
  drawRepairCurves()
}
function switchStroke(delta) {
  const n = repair.value.curves.strokes.length
  if (!n) return
  repair.value.activeStroke = (repair.value.activeStroke + delta + n) % n
  repair.value.curves.selectedAnchor = null
  drawRepairCurves()
  repair.value.status = `已切换到第 ${repair.value.activeStroke + 1}/${n} 笔`
}
function pointInStrokeBody(p, s) {
  if (!s) return true
  const poly = cachedCurvePolys(s)
  if (!inPolyBBox(p, poly.outerBox)) return false
  if (!pointInPolygon(p.x, p.y, poly.outer)) return false
  for (let i = 0; i < poly.holes.length; i++) {
    if (inPolyBBox(p, poly.holeBoxes[i]) && pointInPolygon(p.x, p.y, poly.holes[i])) return false
  }
  return true
}
// 补笔：只在曲线主体内、且不进入内曲线；无曲线时不受限
function brushAllowed(p) {
  const strokes = repair.value.curves.strokes
  if (!strokes.length) return true
  return strokes.some(s => pointInStrokeBody(p, s))
}
// 擦除：有曲线时自动保护当前笔画主体，其他不相连笔画由操作者自行注意
function eraserAllowed(p) {
  const s = activeCurve.value
  if (!s) return true
  return !pointInStrokeBody(p, s)
}
function hitCurveAnchor(p) {
  const s = activeCurve.value
  if (!s || !repair.value.showCurves || !curveEditable.value) return null
  const tol = Math.max(10, 18 / (repair.value.zoom || 1))
  const lists = [{ pts: s.outer, type: 'outer', i: -1, keyPrefix: 'o' }, ...s.holes.map((h, hi) => ({ pts: h, type: 'hole', i: hi, keyPrefix: `h-${hi}` }))]
  let best = null
  for (const list of lists) {
    for (let i = 0; i < list.pts.length; i++) {
      const d = Math.hypot(list.pts[i][0] - p.x, list.pts[i][1] - p.y)
      if (d <= tol && (!best || d < best.d)) best = { ...list, anchor: i, d, key: `${list.keyPrefix}-${i}` }
    }
  }
  return best
}

function sampleCurveSegment(pts, i, smooth) {
  if (!pts || pts.length < 2) return []
  const b = curveSegmentControls(pts, i, smooth)
  const out = []
  const segs = 12
  for (let j = 0; j <= segs; j++) out.push(bezierPoint(b, j / segs))
  return out
}

function hitCurveSegment(p) {
  const s = activeCurve.value
  if (!s || !repair.value.showCurves || !curveEditable.value) return null
  // 命中容差加大，方便新增锚点
  const tol = Math.max(12, 22 / (repair.value.zoom || 1))
  const lists = [{ pts: s.outer, type: 'outer', i: -1 }, ...s.holes.map((h, hi) => ({ pts: h, type: 'hole', i: hi }))]
  let best = null
  for (const list of lists) {
    const pts = list.pts
    if (!pts || pts.length < 2) continue
    const sm = repair.value.curveSmooth
    for (let i = 0; i < pts.length; i++) {
      const b = curveSegmentControls(pts, i, sm)
      const seg = sampleCurveSegment(pts, i, sm)
      for (let j = 0; j < seg.length - 1; j++) {
        const a = seg[j], b2 = seg[j + 1]
        const dx = b2[0] - a[0], dy = b2[1] - a[1]
        const len2 = dx * dx + dy * dy || 1
        let t = ((p.x - a[0]) * dx + (p.y - a[1]) * dy) / len2
        t = Math.max(0, Math.min(1, t))
        const u = (j + t) / (seg.length - 1)
        // 新增点取贝塞尔曲线上的精确位置，保证“锚点中心在曲线上”
        const point = bezierPoint(b, u)
        const d = Math.hypot(p.x - point[0], p.y - point[1])
        if (d <= tol && (!best || d < best.d)) {
          best = { ...list, insertAt: i + 1, point, d }
        }
      }
    }
  }
  return best
}

function addCurveAnchor(hit) {
  if (!hit) return
  const s = activeCurve.value
  if (!s) return
  const pts = hit.type === 'outer' ? s.outer : s.holes[hit.i]
  if (!pts) return
  pts.splice(hit.insertAt, 0, hit.point)
  bumpCurveVersion()
  const keyPrefix = hit.type === 'outer' ? 'o' : `h-${hit.i}`
  repair.value.curves.selectedAnchor = { stroke: repair.value.activeStroke, key: `${keyPrefix}-${hit.insertAt}` }
  drawRepairCurves()
  repair.value.status = '已新增锚点（可拖动调整弧度）'
}

function deleteSelectedAnchor() {
  const sel = repair.value.curves.selectedAnchor
  const s = activeCurve.value
  if (!sel || !s || sel.stroke !== repair.value.activeStroke) { toast('请先点击选择一个锚点'); return }
  const [kind, idxStr, subStr] = String(sel.key).split('-')
  if (kind === 'o') {
    const idx = Number(idxStr)
    if (s.outer.length <= 4) { toast('外曲线至少保留 4 个锚点'); return }
    s.outer.splice(idx, 1)
  } else if (kind === 'h') {
    const hi = Number(idxStr)
    const idx = Number(subStr)
    const hole = s.holes[hi]
    if (!hole) return
    if (hole.length <= 3) { toast('内曲线至少保留 3 个锚点'); return }
    hole.splice(idx, 1)
  } else return
  bumpCurveVersion()
  repair.value.curves.selectedAnchor = null
  drawRepairCurves()
  repair.value.status = '已删除锚点'
}

// 补笔与擦除都必须是「硬边」，不能留抗锯齿的半透明过渡。
// canvas 的路径填充/描边天然带 AA，所以两者都直接改 ImageData：
// 以笔刷半径做硬判定（像素中心在半径内 = 完全写入），不产生任何柔化像素。
function brushFill() {
  const mode = repair.value.mode || 'transparent'
  if (repair.value.tool === 'eraser') {
    // 透明底直接抹成透明；白纸/黑纸没有透明通道，用底色覆盖
    return mode === 'light' ? [255, 255, 255, 255] : mode === 'dark' ? [0, 0, 0, 255] : [0, 0, 0, 0]
  }
  // 补笔：透明底/白底写黑，黑底写白
  return mode === 'dark' ? [255, 255, 255, 255] : [0, 0, 0, 255]
}
function hardPaint(a, b, fill, allowed) {
  const ctx = repairCtx
  if (!ctx) return
  const r = Math.max(0.5, repair.value.size / 2)
  const W = repairCanvas.width
  const H = repairCanvas.height
  const x0 = Math.max(0, Math.floor(Math.min(a.x, b.x) - r - 1))
  const y0 = Math.max(0, Math.floor(Math.min(a.y, b.y) - r - 1))
  const x1 = Math.min(W, Math.ceil(Math.max(a.x, b.x) + r + 1))
  const y1 = Math.min(H, Math.ceil(Math.max(a.y, b.y) + r + 1))
  const w = x1 - x0
  const h = y1 - y0
  if (w <= 0 || h <= 0) return
  const img = ctx.getImageData(x0, y0, w, h)
  const data = img.data
  const dx = b.x - a.x
  const dy = b.y - a.y
  const len2 = dx * dx + dy * dy
  const r2 = r * r
  for (let y = 0; y < h; y++) {
    const py = y0 + y + 0.5
    for (let x = 0; x < w; x++) {
      const px = x0 + x + 0.5
      let t = len2 > 0 ? ((px - a.x) * dx + (py - a.y) * dy) / len2 : 0
      t = t < 0 ? 0 : t > 1 ? 1 : t
      const cx = a.x + t * dx - px
      const cy = a.y + t * dy - py
      if (cx * cx + cy * cy > r2) continue
      // 曲线约束：补笔/擦除只在允许的区域内落笔，保护主体与内曲线留白
      if (allowed && !allowed({ x: px, y: py })) continue
      const i = (y * w + x) * 4
      data[i] = fill[0]
      data[i + 1] = fill[1]
      data[i + 2] = fill[2]
      data[i + 3] = fill[3]
    }
  }
  ctx.putImageData(img, x0, y0)
}
function paintAllowed() {
  return repair.value.tool === 'eraser' ? eraserAllowed : brushAllowed
}
function paintDot(p) { hardPaint(p, p, brushFill(), paintAllowed()) }
function paintLine(a, b) { hardPaint(a, b, brushFill(), paintAllowed()) }
function onRepairPointerDown(ev) {
  if (spaceHeld.value) return
  if (!repairCtx || !repair.value.activeId || ev.button !== 0) return
  if (repair.value.active && repair.value.active.enabled === 0) { toast('该图片已移出选字库，恢复后才能编辑'); return }
  const p = canvasPoint(ev)
  // 曲线锚点拖动优先于绘制；不改动像素，不进入撤销栈
  const anchor = hitCurveAnchor(p)
  if (anchor) {
    // 加点模式下：点击锚点视为选中，不拖拽
    if (repair.value.curveAddMode) {
      ev.preventDefault()
      repair.value.curves.selectedAnchor = { stroke: repair.value.activeStroke, key: anchor.key }
      drawRepairCurves()
      return
    }
    ev.preventDefault()
    repair.value.curves.dragging = anchor
    repair.value.curves.selectedAnchor = { stroke: repair.value.activeStroke, key: anchor.key }
    drawRepairCurves()
    try { repairCanvas.setPointerCapture?.(ev.pointerId) } catch { /* ignore */ }
    return
  }
  // 新增锚点：开启“加点”后单击曲线即可插入；双击曲线也可插入（兼容）
  if (repair.value.curveAddMode || ev.detail >= 2) {
    const seg = hitCurveSegment(p)
    if (seg) {
      ev.preventDefault()
      addCurveAnchor(seg)
      return
    }
    if (repair.value.curveAddMode) {
      ev.preventDefault()
      repair.value.status = '加点模式：请单击曲线线条（不是锚点）来新增锚点'
      return
    }
  }
  // 曲线工具只负责编辑锚点，不落笔；补笔/擦除工具下前面已锁定曲线命中。
  if (curveEditable.value) { ev.preventDefault(); return }
  if (!snapshotRepair()) return
  ev.preventDefault()
  painting = true
  repair.value.dirty = true
  try { repairCanvas.setPointerCapture?.(ev.pointerId) } catch { /* ignore */ }
  lastPaintPt = p
  paintDot(p)
}
function onRepairPointerMove(ev) {
  if (!repairCtx) return
  const p = canvasPoint(ev)
  const rect = repairCanvas.getBoundingClientRect()
  const wrapRect = repairCanvas.parentElement?.getBoundingClientRect() || rect
  const scale = rect.width / Math.max(1, repairCanvas.width)
  repairCursor.value = {
    show: ev.pointerType !== 'touch' && !curveEditable.value,
    x: ev.clientX - wrapRect.left,
    y: ev.clientY - wrapRect.top,
    d: Math.max(4, repair.value.size * scale),
  }
  const drag = repair.value.curves.dragging
  if (drag) {
    ev.preventDefault()
    const s = activeCurve.value
    if (s) {
      const pts = drag.type === 'outer' ? s.outer : s.holes[drag.i]
      if (pts && pts[drag.anchor]) {
        pts[drag.anchor] = [p.x, p.y]
        bumpCurveVersion()
        drawRepairCurves()
      }
    }
    return
  }
  if (!painting) return
  ev.preventDefault()
  const coalesced = typeof ev.getCoalescedEvents === 'function' ? ev.getCoalescedEvents() : []
  const list = coalesced.length ? coalesced : [ev]
  for (const e of list) {
    const p = canvasPoint(e)
    if (lastPaintPt) paintLine(lastPaintPt, p)
    else paintDot(p)
    lastPaintPt = p
  }
}
function onRepairPointerUp(ev) {
  if (repair.value.curves.dragging) {
    repair.value.curves.dragging = null
    try { repairCanvas.releasePointerCapture?.(ev.pointerId) } catch { /* ignore */ }
    return
  }
  if (!painting) return
  painting = false
  lastPaintPt = null
  try { repairCanvas.releasePointerCapture?.(ev.pointerId) } catch { /* ignore */ }
  updateRepairHist()
}
function onRepairPointerLeave() {
  repairCursor.value.show = false
  if (repair.value.curves.dragging) repair.value.curves.dragging = null
  if (painting) {
    painting = false
    lastPaintPt = null
    updateRepairHist()
  }
}
function runAutoFill() {
  if (!repairCtx) return
  if (!snapshotRepair()) return
  const img = repairCtx.getImageData(0, 0, repairCanvas.width, repairCanvas.height)
  const stats = autoFillHoles(img, { maxHoleArea: repair.value.maxHoleArea })
  if (!stats.filledHoles && !stats.whitePixels) {
    repairUndo.pop(); updateRepairHist()
    toast('未发现可修补的小空洞')
    return
  }
  repairCtx.putImageData(img, 0, 0)
  repair.value.dirty = true
  invalidateCurves()
  repair.value.status = `已补 ${stats.filledHoles} 处空洞 / ${stats.filledPixels} 像素（曲线已清除，请按需重新生成）`
  toast(`已补 ${stats.filledHoles} 处空洞 / ${stats.filledPixels} 像素` + (stats.whitePixels ? `，另校正 ${stats.whitePixels} 个白点` : ''))
}
function runRemoveSpecks() {
  if (!repairCtx) return
  if (!snapshotRepair()) return
  const img = repairCtx.getImageData(0, 0, repairCanvas.width, repairCanvas.height)
  const stats = removeSpecks(img, { maxArea: repair.value.maxSpeckArea })
  if (!stats.removed) {
    repairUndo.pop(); updateRepairHist()
    toast('未发现可去除的小黑点')
    return
  }
  repairCtx.putImageData(img, 0, 0)
  repair.value.dirty = true
  invalidateCurves()
  repair.value.status = `已去除 ${stats.removed} 个杂点 / ${stats.removedPixels} 像素（曲线已清除，请按需重新生成）`
  toast(`已去除 ${stats.removed} 个杂点 / ${stats.removedPixels} 像素`)
}
function runSmoothEdges() {
  if (!repairCtx) return
  if (!snapshotRepair()) return
  const img = repairCtx.getImageData(0, 0, repairCanvas.width, repairCanvas.height)
  const stats = smoothEdges(img)
  if (!stats.pixels) {
    repairUndo.pop(); updateRepairHist()
    toast('边缘已经很干净，无需平滑')
    return
  }
  repairCtx.putImageData(img, 0, 0)
  repair.value.dirty = true
  invalidateCurves()
  repair.value.status = `已平滑 ${stats.pixels} 个边缘像素（仅轮廓抗锯齿，曲线已清除，请按需重新生成）`
  toast(`已平滑 ${stats.pixels} 个边缘像素（仅轮廓抗锯齿）`)
}
async function reloadRepair() {
  const item = findRepairItem(repair.value.activeId) || repair.value.active
  if (!item?.id) return
  if (repair.value.dirty) {
    const ok = await askConfirm({ title: '重置修改', text: '将丢弃当前未保存的修改，并重新载入服务器上的图片。', okLabel: '重新载入' })
    if (!ok) return
  }
  await openRepair(item, { force: true })
}
async function toggleOriginal() {
  if (!repair.value.activeId) return
  if (repair.value.showOriginal) { repair.value.showOriginal = false; return }
  if (!repairOriginalUrl.value) {
    try {
      const blob = await adminApi.imageBlob(repair.value.activeId, 'original')
      releaseOriginalUrl()
      originalObjectUrl = URL.createObjectURL(blob)
      repairOriginalUrl.value = originalObjectUrl
    } catch (e) {
      if (!handleUnauthorized(e)) toast('原图加载失败：' + e.message)
      return
    }
  }
  repair.value.showOriginal = true
}
function canvasToBlob(canvas) {
  return new Promise((resolve, reject) => {
    canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error('导出图片失败')), 'image/png')
  })
}
async function saveRepair() {
  if (!repairCtx || !repair.value.activeId || repair.value.saving) return
  repair.value.saving = true
  try {
    // 工作板带留白，导出时只裁剪原图区域，保持线上图片尺寸不变
    const crop = repairCrop.value
    const out = document.createElement('canvas')
    out.width = repairCanvasSize.value.w
    out.height = repairCanvasSize.value.h
    out.getContext('2d').drawImage(repairCanvas,
      crop.x, crop.y, out.width, out.height, 0, 0, out.width, out.height)
    const blob = await canvasToBlob(out)
    const d = await adminApi.saveImageRepair(repair.value.activeId, blob)
    repair.value.dirty = false
    if (repair.value.active) {
      repair.value.active.repaired = true
      repair.value.active.repair_updated_at = d.repairedAt || ''
      repair.value.active.repair_count = d.repairCount || 0
      if (d.url) repair.value.active.url = d.url
    }
    repair.value.status = '修复已保存；原图仍保留，可随时还原'
    toast('修复已保存')
    await loadRepairImages(repair.value.page)
    const fresh = findRepairItem(repair.value.activeId)
    if (fresh && repair.value.active) repair.value.active = { ...repair.value.active, ...fresh }
  } catch (e) {
    if (!handleUnauthorized(e)) toast('保存失败：' + e.message)
  } finally {
    repair.value.saving = false
  }
}
async function restoreRepair() {
  const id = repair.value.activeId
  if (!id || repair.value.saving) return
  const ok = await askConfirm({
    title: '还原原图',
    text: '将删除该字迹的修复版本并恢复使用原始图片；原始文件不受影响。',
    okLabel: '还原原图',
  })
  if (!ok) return
  repair.value.saving = true
  try {
    await adminApi.restoreImageRepair(id)
    toast('已还原为原图')
    await loadRepairImages(repair.value.page)
    const item = findRepairItem(id)
    if (item) await openRepair(item, { force: true })
  } catch (e) {
    if (!handleUnauthorized(e)) toast('还原失败：' + e.message)
  } finally {
    repair.value.saving = false
  }
}
async function deleteRepairImage() {
  const id = repair.value.activeId
  if (!id || repair.value.saving) return
  const it = repair.value.active || {}
  const ok = await askConfirm({
    title: '删除图片',
    text: `确认将「${it.char || '该'} · ${it.style || '书体未标注'}」移出选字库？已有选票与统计会保留，原图文件不删除，可在「已移除」筛选中恢复。`,
    okLabel: '删除图片',
  })
  if (!ok) return
  repair.value.saving = true
  try {
    await adminApi.deleteImage(id)
    repair.value.items = repair.value.items.filter(x => x.id !== id)
    repair.value.total = Math.max(0, repair.value.total - 1)
    if (repair.value.active) {
      repair.value.active.enabled = 0
      repair.value.active.removed = true
    }
    repair.value.dirty = false
    repair.value.status = '已移出选字库；可在「已移除」筛选中恢复'
    toast('图片已删除')
  } catch (e) {
    if (!handleUnauthorized(e)) toast('删除失败：' + e.message)
  } finally {
    repair.value.saving = false
  }
}
async function restoreRemovedImage() {
  const id = repair.value.activeId
  if (!id || repair.value.saving) return
  repair.value.saving = true
  try {
    await adminApi.enableImage(id)
    if (repair.value.active) {
      repair.value.active.enabled = 1
      repair.value.active.removed = false
    }
    repair.value.status = '已恢复到选字库'
    toast('图片已恢复')
    await loadRepairImages(repair.value.page)
  } catch (e) {
    if (!handleUnauthorized(e)) toast('恢复失败：' + e.message)
  } finally {
    repair.value.saving = false
  }
}
function onRepairResize() {
  if (page.value === 'repair' && repair.value.fit) fitRepair()
}

/* ---------- audits ---------- */
function openAudit(a) {
  activeAudit.value = a
  showDialog(auditDrawerEl.value)
}
function closeAudit() { if (auditDrawerEl.value?.open) auditDrawerEl.value.close() }
function onAuditClose() { activeAudit.value = null }

/* ---------- confirm ---------- */
function askConfirm({ title = '确认操作', text = '', okLabel = '确认', danger = true } = {}) {
  return new Promise(resolve => {
    confirmState.value = { title, text, okLabel, danger, resolve }
    nextTick(() => showDialog(confirmDlgEl.value))
  })
}
function answerConfirm(ok) {
  const s = confirmState.value
  if (!s) return
  confirmState.value = null
  if (confirmDlgEl.value?.open) confirmDlgEl.value.close()
  s.resolve(ok)
}
function onConfirmClose() {
  const s = confirmState.value
  if (s) { confirmState.value = null; s.resolve(false) }
}

/* ---------- export ---------- */
async function runExport(mode) {
  exportOpen.value = false
  const token = getAdminToken()
  const p = new URLSearchParams()
  p.set('mode', mode)
  for (const k of ['q', 'char', 'style', 'user_type', 'age_group']) if (sels.value[k]) p.set(k, sels.value[k])
  if (sels.value.user_id) p.set('user_id', sels.value.user_id)
  try {
    const res = await fetch('/api/admin/export.csv?' + p.toString(), { headers: { Authorization: 'Bearer ' + token }, cache: 'no-store' })
    if (res.status === 401) { handleUnauthorized({ response: { status: 401 } }); return }
    if (!res.ok) {
      const d = await res.json().catch(() => ({}))
      throw new Error(d.error || '导出失败(' + res.status + ')')
    }
    const cd = res.headers.get('content-disposition') || ''
    const m = /filename="?([^";]+)"?/.exec(cd)
    const name = m ? m[1] : `selections-${mode}.csv`
    const blob = await res.blob()
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = name
    document.body.appendChild(a)
    a.click()
    a.remove()
    setTimeout(() => URL.revokeObjectURL(url), 1000)
    toast('已导出 CSV')
  } catch (e) {
    toast('导出失败：' + e.message)
  }
}

/* ---------- password ---------- */
async function changeAdminPassword() {
  pwErr.value = ''
  const { oldPassword, newPassword, confirm } = pwForm.value
  if (!oldPassword || !newPassword) { pwErr.value = '请填写当前密码和新密码。'; return }
  if (newPassword.length < 6) { pwErr.value = '新密码长度至少 6 位。'; return }
  if (newPassword !== confirm) { pwErr.value = '两次输入的新密码不一致。'; return }
  pwLoading.value = true
  try {
    await adminApi.changePassword({ oldPassword, newPassword })
    clearAdminToken()
    authed.value = false
    me.value = null
    loginErr.value = '密码已修改，请使用新密码重新登录'
    pwForm.value = { oldPassword: '', newPassword: '', confirm: '' }
    closeAllOverlays()
  } catch (e) {
    if (handleUnauthorized(e)) return
    pwErr.value = e.message || '修改失败'
  } finally {
    pwLoading.value = false
  }
}

/* ---------- global listeners ---------- */
function onDocClick(e) {
  if (exportOpen.value && exportWrap.value && !exportWrap.value.contains(e.target)) exportOpen.value = false
  // 更多菜单内的点击都带了 .stop，走到这里的都是外部点击
  if (repairMenuOpen.value) repairMenuOpen.value = false
}
function onKey(e) {
  if (e.key === 'Escape') {
    exportOpen.value = false
    repairMenuOpen.value = false
    railOpen.value = false
  }
  if (page.value !== 'repair') return
  const t = e.target
  if (t && (t.tagName === 'INPUT' || t.tagName === 'SELECT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) return
  if (e.ctrlKey || e.metaKey) {
    const k = e.key.toLowerCase()
    if (k === 'z' && !e.shiftKey) { e.preventDefault(); undoRepair() }
    else if (k === 'y' || (k === 'z' && e.shiftKey)) { e.preventDefault(); redoRepair() }
    else if (k === 's') { e.preventDefault(); if (repair.value.dirty && !repair.value.saving) saveRepair() }
    return
  }
  if (e.key === '[' || e.key === ']') {
    e.preventDefault()
    const next = repair.value.size + (e.key === ']' ? 4 : -4)
    repair.value.size = Math.max(2, Math.min(80, next))
    return
  }
  if ((e.key === 'Delete' || e.key === 'Backspace') && curveEditable.value && repair.value.curves.selectedAnchor) {
    e.preventDefault()
    deleteSelectedAnchor()
    return
  }
  // 空格：按住即进入拖拽平移（避免页面滚动与按钮被激活）
  if (e.code === 'Space' || e.key === ' ') {
    e.preventDefault()
    spaceHeld.value = true
  }
}
function onKeyUp(e) {
  if (e.code === 'Space' || e.key === ' ') spaceHeld.value = false
}
function onBlurWindow() {
  spaceHeld.value = false
  if (panning.value) { panning.value = false; panStart = null }
}

onMounted(async () => {
  document.addEventListener('click', onDocClick)
  window.addEventListener('keydown', onKey)
  window.addEventListener('keyup', onKeyUp)
  window.addEventListener('blur', onBlurWindow)
  window.addEventListener('resize', onRepairResize)
  if (authed.value) {
    // 服务重启会让内存里的图片会话失效，先用现有管理员 token 补发 cookie，避免缩略图 403
    await adminApi.imgSession().catch(() => {})
    await Promise.all([loadFilters(), loadOverview()])
  }
  booting.value = false
  await nextTick()
  // 舞台尺寸变化（侧栏收起、窗口缩放、分页高度变化）时保持整图完整可见
  if (repairStageEl.value && typeof ResizeObserver !== 'undefined') {
    repairRO = new ResizeObserver(() => {
      if (page.value !== 'repair' || !repair.value.activeId || !repair.value.fit) return
      cancelAnimationFrame(repairFitRaf)
      repairFitRaf = requestAnimationFrame(() => { if (repair.value.fit) fitRepair() })
    })
    repairRO.observe(repairStageEl.value)
  }
})
onUnmounted(() => {
  document.removeEventListener('click', onDocClick)
  window.removeEventListener('keydown', onKey)
  window.removeEventListener('keyup', onKeyUp)
  window.removeEventListener('blur', onBlurWindow)
  window.removeEventListener('resize', onRepairResize)
  if (repairRO) { repairRO.disconnect(); repairRO = null }
  cancelAnimationFrame(repairFitRaf)
  clearTimeout(userTimer)
  clearTimeout(selTimer)
  clearTimeout(auditTimer)
  clearTimeout(repairTimer)
  releaseOriginalUrl()
})
</script>

<template>
  <div class="admin-root" :class="{ 'rail-open': railOpen }">
    <svg class="sprite" aria-hidden="true">
      <symbol id="i-grid" viewBox="0 0 24 24"><rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/></symbol>
      <symbol id="i-chart" viewBox="0 0 24 24"><path d="M4 20V11M10 20V4M16 20v-6M22 20H2"/></symbol>
      <symbol id="i-users" viewBox="0 0 24 24"><circle cx="12" cy="8" r="3.2"/><path d="M5.5 20c.6-3.4 3.3-5.4 6.5-5.4s5.9 2 6.5 5.4"/></symbol>
      <symbol id="i-image" viewBox="0 0 24 24"><rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="8.5" cy="9.5" r="1.4"/><path d="m4 17 5.2-5.2 4.1 4.1 2.6-2.6L20 17"/></symbol>
      <symbol id="i-log" viewBox="0 0 24 24"><path d="M4 6h16M4 12h16M4 18h10"/><circle cx="19" cy="18" r="1.6"/></symbol>
      <symbol id="i-cog" viewBox="0 0 24 24"><path d="M4 7h10M18 7h2M4 12h4M12 12h8M4 17h8M16 17h4"/><circle cx="16" cy="7" r="2"/><circle cx="10" cy="12" r="2"/><circle cx="14" cy="17" r="2"/></symbol>
      <symbol id="i-brush" viewBox="0 0 24 24"><path d="m14.5 4.5 5 5L10 19H5v-5L14.5 4.5Z"/><path d="m13 6 5 5"/><path d="M5 19c-1.5.4-2.6 1-3.2 2.1 2.2 1 4.2.8 5.2-.6"/></symbol>
      <symbol id="i-curve" viewBox="0 0 24 24"><path d="M3 18c5 0 4-12 9-12s4 12 9 12"/><circle cx="3" cy="18" r="1.4"/><circle cx="12" cy="6" r="1.4"/><circle cx="21" cy="18" r="1.4"/></symbol>
      <symbol id="i-search" viewBox="0 0 24 24"><circle cx="11" cy="11" r="6.5"/><path d="m16 16 4.5 4.5"/></symbol>
      <symbol id="i-refresh" viewBox="0 0 24 24"><path d="M20 11a8 8 0 1 0-2.3 5.7"/><path d="M20 5v6h-6"/></symbol>
      <symbol id="i-download" viewBox="0 0 24 24"><path d="M12 4v11"/><path d="m7.5 10.5 4.5 4.5 4.5-4.5"/><path d="M5 20h14"/></symbol>
      <symbol id="i-chev" viewBox="0 0 24 24"><path d="m6 9 6 6 6-6"/></symbol>
      <symbol id="i-eraser" viewBox="0 0 24 24"><path d="m15.5 3.5 5 5-8.2 8.2a2.2 2.2 0 0 1-3.1 0l-3.4-3.4a2.2 2.2 0 0 1 0-3.1l9.7-6.7Z"/><path d="m8.5 6.5 9 9"/><path d="M4 21h16"/></symbol>
      <symbol id="i-undo" viewBox="0 0 24 24"><path d="M9 7 4 12l5 5"/><path d="M4 12h9a6 6 0 0 1 6 6"/></symbol>
      <symbol id="i-redo" viewBox="0 0 24 24"><path d="m15 7 5 5-5 5"/><path d="M20 12h-9a6 6 0 0 0-6 6"/></symbol>
      <symbol id="i-more" viewBox="0 0 24 24"><circle cx="12" cy="5" r="1.1" fill="currentColor" stroke="none"/><circle cx="12" cy="12" r="1.1" fill="currentColor" stroke="none"/><circle cx="12" cy="19" r="1.1" fill="currentColor" stroke="none"/></symbol>
      <symbol id="i-restore" viewBox="0 0 24 24"><path d="M4 12a8 8 0 1 0 2.4-5.7"/><path d="M4 5v6h6"/></symbol>
      <symbol id="i-trash" viewBox="0 0 24 24"><path d="M4 7h16"/><path d="M9 7V4h6v3"/><path d="M6 7l1 13h10l1-13"/><path d="M10 11v5M14 11v5"/></symbol>
      <symbol id="i-x" viewBox="0 0 24 24"><path d="M6 6l12 12M18 6 6 18"/></symbol>
      <symbol id="i-menu" viewBox="0 0 24 24"><path d="M4 7h16M4 12h16M4 17h16"/></symbol>
      <symbol id="i-alert" viewBox="0 0 24 24"><path d="M12 4 3 20h18L12 4Z"/><path d="M12 10v5"/><circle cx="12" cy="17.6" r=".6"/></symbol>
      <symbol id="i-eye" viewBox="0 0 24 24"><path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12Z"/><circle cx="12" cy="12" r="3"/></symbol>
      <symbol id="i-eye-off" viewBox="0 0 24 24"><path d="M3 3l18 18"/><path d="M10.6 6c.5-.1.9-.1 1.4-.1 6 0 9.5 6.1 9.5 6.1a17 17 0 0 1-2.6 3.4M6.2 7.6A16.6 16.6 0 0 0 2.5 12S6 18.1 12 18.1c1.5 0 2.8-.4 4-.9"/><path d="M9.9 10a3 3 0 0 0 4.2 4.2"/></symbol>
      <symbol id="i-out" viewBox="0 0 24 24"><path d="M14 4h6v6"/><path d="M20 4 11 13"/><path d="M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5"/></symbol>
      <symbol id="i-left" viewBox="0 0 24 24"><path d="m14 6-6 6 6 6"/></symbol>
      <symbol id="i-right" viewBox="0 0 24 24"><path d="m10 6 6 6-6 6"/></symbol>
      <symbol id="i-shield" viewBox="0 0 24 24"><path d="M12 3 5 6v6c0 4.2 3 7.7 7 9 4-1.3 7-4.8 7-9V6l-7-3Z"/><path d="m9 12 2 2 4-4"/></symbol>
    </svg>

    <div v-if="booting" class="boot">正在验证管理员身份…</div>

    <div v-else-if="!authed" class="login">
      <form class="login-card" novalidate @submit.prevent="doLogin">
        <div class="login-brand">
          <span class="brand-mark">古</span>
          <div><div class="login-kicker">GUZI AESTHETIC SURVEY</div><h1>管理后台</h1></div>
        </div>
        <p class="login-sub">数据整理、用户管理、导出与审计。请使用管理员账号登录。</p>
        <label class="field"><span>管理员账号</span><input v-model="loginForm.username" name="username" autocomplete="username" spellcheck="false"></label>
        <label class="field"><span>密码</span>
          <span class="pw">
            <input v-model="loginForm.password" name="password" :type="showLoginPw ? 'text' : 'password'" placeholder="请输入管理员密码" autocomplete="current-password">
            <button class="icon-btn" type="button" :aria-label="showLoginPw ? '隐藏密码' : '显示密码'" @click="showLoginPw = !showLoginPw">
              <svg class="i i-sm"><use :href="showLoginPw ? '#i-eye-off' : '#i-eye'"/></svg>
            </button>
          </span>
        </label>
        <p v-if="loginErr" class="form-err" role="alert">{{ loginErr }}</p>
        <button class="btn btn-primary btn-block" type="submit" style="margin-top:18px" :disabled="loginLoading">{{ loginLoading ? '登录中…' : '登录' }}</button>
        <div class="login-foot"><a href="/">← 返回选字端</a><span>v1.4.2</span></div>
      </form>
    </div>

    <template v-else>
      <div class="shell" :class="{ 'fit-repair': page === 'repair' }">
        <aside class="rail" aria-label="后台导航">
          <div class="rail-head">
            <button class="brand" type="button" @click="goPage('overview')">
              <span class="brand-mark">古</span>
              <span class="brand-text"><span class="brand-name">古字真迹</span><span class="brand-sub">ADMIN</span></span>
            </button>
            <button class="icon-btn rail-close" type="button" aria-label="收起导航" @click="railOpen = false">
              <svg class="i i-sm"><use href="#i-x"/></svg>
            </button>
          </div>
          <nav class="rail-nav">
            <div class="nav-group">
              <span class="nav-label">数据</span>
              <button class="nav-item" :class="{ on: page === 'overview' }" type="button" @click="goPage('overview')"><svg class="i"><use href="#i-grid"/></svg>总览</button>
              <button class="nav-item" :class="{ on: page === 'analytics' }" type="button" @click="goPage('analytics')"><svg class="i"><use href="#i-chart"/></svg>统计分析</button>
              <button class="nav-item" :class="{ on: page === 'selections' }" type="button" @click="goPage('selections')"><svg class="i"><use href="#i-image"/></svg>选票明细<span class="nav-count">{{ navSelCount }}</span></button>
              <button class="nav-item" :class="{ on: page === 'repair' }" type="button" @click="goPage('repair')"><svg class="i"><use href="#i-brush"/></svg>图片修复</button>
            </div>
            <div class="nav-group">
              <span class="nav-label">管理</span>
              <button class="nav-item" :class="{ on: page === 'users' }" type="button" @click="goPage('users')"><svg class="i"><use href="#i-users"/></svg>用户<span class="nav-count">{{ navUserCount }}</span></button>
              <button class="nav-item" :class="{ on: page === 'audits' }" type="button" @click="goPage('audits')"><svg class="i"><use href="#i-log"/></svg>审计日志<span class="nav-count">{{ navAuditCount }}</span></button>
              <button class="nav-item" :class="{ on: page === 'settings' }" type="button" @click="goPage('settings')"><svg class="i"><use href="#i-cog"/></svg>设置</button>
            </div>
          </nav>
          <div class="rail-foot">
            <div class="admin-id">
              <span class="avatar">{{ initials(me?.username) }}</span>
              <div><b>{{ me?.username || 'admin' }}</b><span>管理员</span></div>
            </div>
            <button class="rail-link" type="button" @click="refreshPage"><svg class="i i-sm"><use href="#i-refresh"/></svg>刷新数据</button>
            <div ref="exportWrap" class="menu-wrap">
              <button class="rail-link" type="button" aria-haspopup="menu" :aria-expanded="exportOpen" @click.stop="exportOpen = !exportOpen">
                <svg class="i i-sm"><use href="#i-download"/></svg>导出选票<svg class="i i-sm rail-chev"><use href="#i-chev"/></svg>
              </button>
              <div v-if="exportOpen" class="menu rail-menu" role="menu" @click.stop>
                <button role="menuitem" type="button" @click="runExport('masked')"><b>脱敏导出</b><span>隐去账号与 IP，适合对外分享</span></button>
                <button role="menuitem" type="button" @click="runExport('full')"><b>完整导出</b><span>含全部字段，仅限内部使用</span></button>
              </div>
            </div>
            <a class="rail-link" href="/" target="_blank" rel="noopener"><svg class="i i-sm"><use href="#i-out"/></svg>查看选字端</a>
            <button class="rail-link" type="button" @click="logout"><svg class="i i-sm"><use href="#i-shield"/></svg>退出登录</button>
            <div class="rail-ver">v1.4.2</div>
          </div>
        </aside>

        <main class="main">
          <button class="rail-fab" type="button" aria-label="展开导航" @click="railOpen = true"><svg class="i"><use href="#i-menu"/></svg></button>

          <div class="content">
            <!-- overview -->
            <section v-show="page === 'overview'" class="view" aria-label="数据总览">
              <div class="kpis">
                <article class="kpi"><span class="kpi-label">选字总数</span><b class="kpi-num">{{ overview ? fmt(overview.chars) : '—' }}</b><span class="kpi-sub">当前启用字库</span></article>
                <article class="kpi"><span class="kpi-label">字迹图片</span><b class="kpi-num">{{ overview ? fmt(overview.images) : '—' }}</b><span class="kpi-sub">平均每字 {{ avgPerChar }} 张</span></article>
                <article class="kpi"><span class="kpi-label">有效选票</span><b class="kpi-num">{{ overview ? fmt(overview.selections) : '—' }}</b><span class="kpi-sub">完成 {{ fmt(overview?.pickedDone) }} · 跳过 {{ fmt(overview?.skippedNone) }}</span></article>
                <article class="kpi"><span class="kpi-label">注册用户</span><b class="kpi-num">{{ overview ? fmt(overview.users) : '—' }}</b><span class="kpi-sub">近 7 天活跃 {{ fmt(stats?.quality?.activeUsers7d) }} 人</span></article>
              </div>

              <div class="grid-main">
                <section class="card" aria-labelledby="h-recent">
                  <div class="card-head"><h2 id="h-recent">最近选票</h2><button class="text-link" type="button" @click="goPage('selections')">查看全部</button></div>
                  <div class="recent">
                    <button v-for="r in recent" :key="r.id" class="recent-row" type="button" @click="openImage(r, recent)">
                      <span class="rr-thumb"><img v-if="imgSrc(r)" :src="imgSrc(r)" alt="" loading="lazy"></span>
                      <span class="rr-main"><b>{{ r.char }}</b><span>{{ r.style || '—' }} · {{ r.author || '佚名' }}{{ r.dynasty ? ' · ' + r.dynasty : '' }}</span></span>
                      <span class="rr-user">{{ r.nickname || '—' }}</span>
                      <span class="rr-time">{{ relTime(r.created_at) }}</span>
                    </button>
                    <div v-if="!recent.length" class="empty">暂无选票</div>
                  </div>
                  <p class="card-foot">展示最近 {{ recent.length }} 条记录，按提交时间倒序</p>
                </section>

                <section class="card" aria-labelledby="h-hot">
                  <div class="card-head"><h2 id="h-hot">热门字迹</h2><span class="card-note">按选票数</span></div>
                  <div class="hot">
                    <button v-for="x in topImages" :key="x.id" class="hot-tile" type="button" @click="openImage(x, topImages)">
                      <img v-if="imgSrc(x)" :src="imgSrc(x)" :alt="x.char" loading="lazy">
                      <span v-else class="hot-char">{{ x.char }}</span>
                      <span class="hot-foot"><b>{{ x.char }}</b><span>{{ fmt(x.votes) }} 票</span></span>
                    </button>
                    <div v-if="!topImages.length" class="empty">暂无数据</div>
                  </div>
                  <p class="card-foot">点击任意字迹查看大图与出处</p>
                </section>
              </div>

              <div class="grid-2">
                <section class="card" aria-labelledby="h-style">
                  <div class="card-head"><h2 id="h-style">书体分布</h2><span class="card-note">选票总数 {{ fmt(overview?.selections) }}</span></div>
                  <div class="dist">
                    <div v-for="d in styleDist" :key="d.style || 'none'" class="dist-row">
                      <div class="dist-top"><span class="dist-name">{{ d.style || '未知' }}</span><span class="dist-val">{{ fmt(d.votes) }}</span></div>
                      <div class="bar"><i :style="{ width: Math.round((d.votes || 0) * 100 / styleMax) + '%' }"></i></div>
                    </div>
                    <div v-if="!styleDist.length" class="empty">暂无数据</div>
                  </div>
                  <p class="card-foot">按入选字迹所属书体统计</p>
                </section>
                <section class="card dynasty" aria-labelledby="h-dyn">
                  <div class="card-head"><h2 id="h-dyn">朝代分布</h2><span class="card-note">TOP {{ dynastyDist.length }}</span></div>
                  <div class="dist">
                    <div v-for="d in dynastyDist" :key="d.dynasty || 'none'" class="dist-row">
                      <div class="dist-top"><span class="dist-name">{{ d.dynasty || '未知' }}</span><span class="dist-val">{{ fmt(d.votes) }}</span></div>
                      <div class="bar"><i :style="{ width: Math.round((d.votes || 0) * 100 / dynastyMax) + '%' }"></i></div>
                    </div>
                    <div v-if="!dynastyDist.length" class="empty">暂无数据</div>
                  </div>
                  <p class="card-foot">按作品所属朝代统计，无出处作品不计入</p>
                </section>
              </div>
              <p class="source-note">说明：字库规模、图片数量、选票与用户数据均取自服务器真实数据库，随页面刷新实时更新。</p>
            </section>

            <!-- analytics -->
            <section v-show="page === 'analytics'" class="view" aria-label="统计分析">
              <p v-if="analyticsLoading && !analytics" class="ana-loading">正在汇总分析数据…</p>

              <div class="kpis">
                <article class="kpi"><span class="kpi-label">字库覆盖率</span><b class="kpi-num">{{ analytics ? anaKpi.coverageRate + '%' : '—' }}</b><span class="kpi-sub">已覆盖 {{ fmt(anaKpi.coveredChars) }} / {{ fmt(anaKpi.chars) }} 字</span></article>
                <article class="kpi"><span class="kpi-label">有效选票</span><b class="kpi-num">{{ analytics ? fmt(anaKpi.selections) : '—' }}</b><span class="kpi-sub">人均 {{ anaKpi.avgPicksPerUser }} 票 · 覆盖 {{ fmt(anaKpi.pickedImages) }} 张图</span></article>
                <article class="kpi"><span class="kpi-label">活跃用户</span><b class="kpi-num">{{ analytics ? fmt(anaKpi.activeUsers) : '—' }}</b><span class="kpi-sub">注册 {{ fmt(anaKpi.users) }} 人 · 平均每字 {{ anaKpi.avgImagesPerChar }} 图</span></article>
                <article class="kpi"><span class="kpi-label">选字耗时中位数</span><b class="kpi-num">{{ analytics ? fmtSec(anaDuration.medianMs) : '—' }}</b><span class="kpi-sub">均值 {{ fmtSec(anaDuration.avgMs) }} · 缺失 {{ fmt(anaDuration.missing) }} 条</span></article>
              </div>

              <div class="grid-2">
                <section class="card" aria-labelledby="h-trend">
                  <div class="card-head"><h2 id="h-trend">选票趋势</h2><span class="card-note">近 30 天 · 共 {{ fmt(trendTotal) }} 票</span></div>
                  <div class="chart" role="img" aria-label="近 30 天每日选票量柱状图">
                    <div v-for="t in anaTrend" :key="t.date" class="chart-col" :title="t.date + '：' + t.selections + ' 票 / ' + t.users + ' 人'">
                      <span class="chart-bar" :style="{ height: Math.max(2, Math.round((t.selections || 0) * 100 / trendMax)) + '%' }"></span>
                    </div>
                  </div>
                  <div class="chart-axis"><span>{{ anaTrend[0]?.date?.slice(5) || '—' }}</span><span>今天</span></div>
                  <p class="card-foot">柱高按当日选票量，悬停查看当日票数与活跃人数。</p>
                </section>

                <section class="card" aria-labelledby="h-dau">
                  <div class="card-head"><h2 id="h-dau">每日活跃用户</h2><span class="card-note">近 14 天 · 峰值 {{ fmt(dauMax) }} 人</span></div>
                  <div class="chart" role="img" aria-label="近 14 天每日活跃用户柱状图">
                    <div v-for="d in anaDau" :key="d.date" class="chart-col" :title="d.date + '：' + d.users + ' 人'">
                      <span class="chart-bar alt" :style="{ height: Math.max(2, Math.round((d.users || 0) * 100 / dauMax)) + '%' }"></span>
                    </div>
                  </div>
                  <div class="chart-axis"><span>{{ anaDau[0]?.date?.slice(5) || '—' }}</span><span>今天</span></div>
                  <p class="card-foot">按当日产生选票的去重用户数统计。</p>
                </section>
              </div>

              <div class="grid-2">
                <section class="card" aria-labelledby="h-profile">
                  <div class="card-head"><h2 id="h-profile">用户画像</h2><span class="card-note">平均年龄 {{ anaProfile.avgAge }} 岁 · 停用 {{ fmt(anaProfile.disabled) }}</span></div>
                  <div class="ana-split">
                    <div>
                      <div class="ana-subhead">用户类型</div>
                      <div class="dist">
                        <div v-for="t in anaProfile.byUserType" :key="t.name" class="dist-row">
                          <div class="dist-top"><span class="dist-name">{{ t.name || '未知' }}</span><span class="dist-val">{{ fmt(t.count) }} 人</span></div>
                          <div class="bar"><i :style="{ width: Math.round((t.count || 0) * 100 / profileUserMax) + '%' }"></i></div>
                        </div>
                        <div v-if="!anaProfile.byUserType.length" class="empty">暂无数据</div>
                      </div>
                    </div>
                    <div>
                      <div class="ana-subhead">年龄段</div>
                      <div class="dist">
                        <div v-for="t in anaProfile.byAgeGroup" :key="t.name" class="dist-row">
                          <div class="dist-top"><span class="dist-name">{{ t.name || '未知' }}</span><span class="dist-val">{{ fmt(t.count) }} 人</span></div>
                          <div class="bar"><i :style="{ width: Math.round((t.count || 0) * 100 / profileAgeMax) + '%' }"></i></div>
                        </div>
                        <div v-if="!anaProfile.byAgeGroup.length" class="empty">暂无数据</div>
                      </div>
                    </div>
                  </div>
                  <div class="tag-row">
                    <span v-for="s in anaProfile.byStudyYears" :key="'y' + s.name" class="tag">学习年限 {{ s.name }} · {{ fmt(s.count) }}</span>
                    <span v-for="s in anaProfile.byLevel" :key="'l' + s.name" class="tag">水平 {{ s.name }} · {{ fmt(s.count) }}</span>
                  </div>
                  <p class="card-foot">学习年限与自评水平按注册资料统计，未填写单独归类。</p>
                </section>

                <section class="card" aria-labelledby="h-completion">
                  <div class="card-head"><h2 id="h-completion">完成度与跳过</h2><span class="card-note">完成率 {{ completionRate }}%</span></div>
                  <div class="ana-stats">
                    <div><span>完成字数</span><b>{{ fmt(anaKpi.doneChars) }}</b></div>
                    <div><span>跳过字数</span><b>{{ fmt(anaKpi.skipped) }}</b></div>
                    <div><span>完成率</span><b>{{ completionRate }}%</b></div>
                  </div>
                  <div class="ana-subhead">跳过原因</div>
                  <div class="dist">
                    <div v-for="r in anaSkipReasons" :key="r.reason" class="dist-row">
                      <div class="dist-top"><span class="dist-name">{{ r.reason }}</span><span class="dist-val">{{ fmt(r.c) }} 次</span></div>
                      <div class="bar"><i :style="{ width: Math.round((r.c || 0) * 100 / Math.max(1, anaSkipReasons[0]?.c || 1)) + '%' }"></i></div>
                    </div>
                    <div v-if="!anaSkipReasons.length" class="empty">暂无跳过记录</div>
                  </div>
                  <p class="card-foot">完成口径以真实选票为准，跳过后仍可从字表重新作答。</p>
                </section>
              </div>

              <div class="grid-2">
                <section class="card" aria-labelledby="h-style">
                  <div class="card-head"><h2 id="h-style">书体分布</h2><span class="card-note">{{ anaStyle.length }} 类有票</span></div>
                  <div class="dist">
                    <div v-for="d in anaStyle" :key="d.style || 'none'" class="dist-row">
                      <div class="dist-top"><span class="dist-name">{{ d.style || '未知' }}</span><span class="dist-val">{{ fmt(d.votes) }} 票 <em>· {{ fmt(d.images) }} 图</em></span></div>
                      <div class="bar"><i :style="{ width: Math.round((d.votes || 0) * 100 / anaStyleMax) + '%' }"></i></div>
                    </div>
                    <div v-if="!anaStyle.length" class="empty">暂无数据</div>
                  </div>
                  <p class="card-foot">票数按入选字迹的书体归集，图数为启用图片总量。</p>
                </section>
                <section class="card" aria-labelledby="h-dyn">
                  <div class="card-head"><h2 id="h-dyn">朝代分布</h2><span class="card-note">TOP {{ anaDynasty.length }}</span></div>
                  <div class="dist">
                    <div v-for="d in anaDynasty" :key="d.dynasty || 'none'" class="dist-row">
                      <div class="dist-top"><span class="dist-name">{{ d.dynasty || '未知' }}</span><span class="dist-val">{{ fmt(d.votes) }} 票</span></div>
                      <div class="bar"><i :style="{ width: Math.round((d.votes || 0) * 100 / anaDynastyMax) + '%' }"></i></div>
                    </div>
                    <div v-if="!anaDynasty.length" class="empty">暂无数据</div>
                  </div>
                  <p class="card-foot">按入选作品朝代统计，最多展示 8 类。</p>
                </section>
              </div>

              <div class="grid-2">
                <section class="card" aria-labelledby="h-type-style">
                  <div class="card-head"><h2 id="h-type-style">人群 × 书体</h2><span class="card-note">用户类型</span></div>
                  <div class="heat-wrap">
                    <table class="heat-table">
                      <thead><tr><th scope="col">用户类型</th><th v-for="s in typeMatrix.styles" :key="s" scope="col">{{ s }}</th><th scope="col" class="num">合计</th></tr></thead>
                      <tbody>
                        <tr v-for="row in typeMatrix.list" :key="row.name">
                          <th scope="row">{{ row.name }}</th>
                          <td v-for="s in typeMatrix.styles" :key="s"><span class="heat-cell" :style="{ background: heatBg(row.cells[s] || 0, typeMatrix.max) }">{{ row.cells[s] || '·' }}</span></td>
                          <td class="num">{{ fmt(row.total) }}</td>
                        </tr>
                        <tr v-if="!typeMatrix.list.length"><td :colspan="typeMatrix.styles.length + 2" class="empty">暂无数据</td></tr>
                      </tbody>
                    </table>
                  </div>
                  <p class="card-foot">颜色越深表示该人群选择该书的票数越多。</p>
                </section>
                <section class="card" aria-labelledby="h-age-style">
                  <div class="card-head"><h2 id="h-age-style">人群 × 书体</h2><span class="card-note">年龄段</span></div>
                  <div class="heat-wrap">
                    <table class="heat-table">
                      <thead><tr><th scope="col">年龄段</th><th v-for="s in ageMatrix.styles" :key="s" scope="col">{{ s }}</th><th scope="col" class="num">合计</th></tr></thead>
                      <tbody>
                        <tr v-for="row in ageMatrix.list" :key="row.name">
                          <th scope="row">{{ row.name }}</th>
                          <td v-for="s in ageMatrix.styles" :key="s"><span class="heat-cell" :style="{ background: heatBg(row.cells[s] || 0, ageMatrix.max) }">{{ row.cells[s] || '·' }}</span></td>
                          <td class="num">{{ fmt(row.total) }}</td>
                        </tr>
                        <tr v-if="!ageMatrix.list.length"><td :colspan="ageMatrix.styles.length + 2" class="empty">暂无数据</td></tr>
                      </tbody>
                    </table>
                  </div>
                  <p class="card-foot">同一字可被多位用户选择，票数为真实累加。</p>
                </section>
              </div>

              <div class="grid-2">
                <section class="card" aria-labelledby="h-consistency">
                  <div class="card-head"><h2 id="h-consistency">一致性 / 争议度</h2><span class="card-note">样本 {{ anaConsistency.chars }} 字 · 平均集中度 {{ anaConsistency.avgTopShare }}%</span></div>
                  <div class="dist">
                    <div v-for="c in anaConsistency.controversial" :key="c.char" class="dist-row">
                      <div class="dist-top"><span class="dist-name"><b class="ana-char">{{ c.char }}</b> <em class="ana-meta">{{ c.users }} 人 · {{ c.votes }} 票 · {{ c.imageCount }} 图</em></span><span class="dist-val">集中度 {{ c.topShare }}%</span></div>
                      <div class="bar"><i :style="{ width: Math.max(3, c.topShare) + '%' }"></i></div>
                    </div>
                    <div v-if="!anaConsistency.controversial.length" class="empty">样本不足（需至少 2 位用户对同一字投票）</div>
                  </div>
                  <p class="card-foot">集中度越低说明多人选择越分散，争议越大；仅统计至少 2 位用户的字。</p>
                </section>

                <section class="card" aria-labelledby="h-duration">
                  <div class="card-head"><h2 id="h-duration">时长质量</h2><span class="card-note">中位数 {{ fmtSec(anaDuration.medianMs) }}</span></div>
                  <div class="dist">
                    <div v-for="b in anaDuration.buckets" :key="b.label" class="dist-row">
                      <div class="dist-top"><span class="dist-name">{{ b.label }}</span><span class="dist-val">{{ fmt(b.count) }} 条</span></div>
                      <div class="bar"><i :style="{ width: Math.round((b.count || 0) * 100 / durationMax) + '%' }"></i></div>
                    </div>
                  </div>
                  <div class="meta-grid four">
                    <div><span>均值</span><b>{{ fmtSec(anaDuration.avgMs) }}</b></div>
                    <div><span>过快速 &lt;0.8s</span><b>{{ fmt(anaDuration.fastCount) }}</b></div>
                    <div><span>缺失时长</span><b>{{ fmt(anaDuration.missing) }}</b></div>
                    <div><span>选票总数</span><b>{{ fmt(anaDuration.total) }}</b></div>
                  </div>
                  <p class="card-foot">过快速选票可能代表误触或未认真比较。</p>
                </section>
              </div>

              <div class="grid-2">
                <section class="card" aria-labelledby="h-retention">
                  <div class="card-head"><h2 id="h-retention">留存</h2><span class="card-note">按首次活跃日分组</span></div>
                  <div class="ana-stats">
                    <div><span>次日留存</span><b>{{ anaRetention.d1Rate }}%</b></div>
                    <div><span>7 日留存</span><b>{{ anaRetention.d7Rate }}%</b></div>
                    <div><span>有选票用户</span><b>{{ fmt(anaRetention.cohortUsers) }}</b></div>
                  </div>
                  <div class="heat-wrap">
                    <table class="heat-table mini">
                      <thead><tr><th scope="col">首次活跃</th><th scope="col" class="num">用户</th><th scope="col" class="num">D1</th><th scope="col" class="num">D7</th></tr></thead>
                      <tbody>
                        <tr v-for="c in anaRetention.cohorts" :key="c.date"><th scope="row">{{ c.date }}</th><td class="num">{{ fmt(c.size) }}</td><td class="num">{{ c.d1 }}%</td><td class="num">{{ c.d7 }}%</td></tr>
                        <tr v-if="!anaRetention.cohorts.length"><td colspan="4" class="empty">暂无足够样本</td></tr>
                      </tbody>
                    </table>
                  </div>
                  <p class="card-foot">留存按选票活动日计算，样本较小时比例波动较大。</p>
                </section>

                <section class="card" aria-labelledby="h-tail">
                  <div class="card-head"><h2 id="h-tail">图片冷热长尾</h2><span class="card-note">有票 {{ fmt(anaLongTail.votedImages) }} 张</span></div>
                  <div class="meta-grid four">
                    <div><span>有票图片</span><b>{{ fmt(anaLongTail.votedImages) }}</b></div>
                    <div><span>零票图片</span><b>{{ fmt(anaLongTail.zeroVoteImages) }}</b></div>
                    <div><span>TOP 1% 票量</span><b>{{ anaLongTail.top1Share }}%</b></div>
                    <div><span>TOP 10% 票量</span><b>{{ anaLongTail.top10Share }}%</b></div>
                  </div>
                  <div class="dist">
                    <div v-for="b in anaLongTail.histogram" :key="b.label" class="dist-row">
                      <div class="dist-top"><span class="dist-name">{{ b.label }}</span><span class="dist-val">{{ fmt(b.count) }} 张</span></div>
                      <div class="bar"><i :style="{ width: Math.round((b.count || 0) * 100 / tailMax) + '%' }"></i></div>
                    </div>
                  </div>
                  <p class="card-foot">按每张图片获得的选票数分桶，观察头部集中与长尾规模。</p>
                </section>
              </div>

              <div class="grid-2">
                <section class="card" aria-labelledby="h-quality">
                  <div class="card-head"><h2 id="h-quality">数据质量缺口</h2><span class="card-note">只读检查</span></div>
                  <div class="q-list">
                    <div v-for="it in qualityItems" :key="it.k"><span>{{ it.k }}</span><b>{{ it.v }}</b></div>
                    <div v-if="!qualityItems.length" class="empty">暂无数据</div>
                  </div>
                  <p class="card-foot">缺口项用于提示补录与校正，不会自动修改数据。</p>
                </section>

                <section class="card" aria-labelledby="h-coverage">
                  <div class="card-head"><h2 id="h-coverage">选字覆盖 TOP</h2><span class="card-note">覆盖 {{ anaCoverage.rate }}%</span></div>
                  <div class="heat-wrap">
                    <table class="heat-table mini">
                      <thead><tr><th scope="col">字</th><th scope="col" class="num">用户</th><th scope="col" class="num">票数</th></tr></thead>
                      <tbody>
                        <tr v-for="c in anaCoverage.topChars" :key="c.char"><th scope="row" class="ana-char">{{ c.char }}</th><td class="num">{{ fmt(c.users) }}</td><td class="num">{{ fmt(c.votes) }}</td></tr>
                        <tr v-if="!anaCoverage.topChars.length"><td colspan="3" class="empty">暂无数据</td></tr>
                      </tbody>
                    </table>
                  </div>
                  <p class="card-foot">已覆盖 {{ fmt(anaCoverage.covered) }} / {{ fmt(anaCoverage.total) }} 字，按参与用户数排序。</p>
                </section>
              </div>

              <p class="source-note">说明：以上分析全部基于服务器真实数据库实时聚合，样本较小时比例仅作参考。</p>
            </section>

            <!-- repair -->
            <section v-show="page === 'repair'" class="view repair-view" aria-label="图片修复">
              <div class="toolbar repair-filterbar">
                <div class="search"><svg class="i i-sm"><use href="#i-search"/></svg><input v-model="repair.q" type="search" placeholder="搜索字、作者、朝代或来源" aria-label="搜索字迹" @input="onRepairSearch"></div>
                <div class="repair-filters">
                  <select v-model="repair.char" class="select" aria-label="按字筛选" @change="applyRepairFilter">
                    <option value="">全部字</option>
                    <option v-for="c in filterOptions.chars" :key="c" :value="c">{{ c }}</option>
                  </select>
                  <select v-model="repair.style" class="select" aria-label="按书体筛选" @change="applyRepairFilter">
                    <option value="">全部书体</option>
                    <option v-for="s in filterOptions.styles" :key="s" :value="s">{{ s }}</option>
                  </select>
                  <select v-model="repair.state" class="select" aria-label="按修复状态筛选" @change="applyRepairFilter">
                    <option value="">全部状态</option>
                    <option value="pending">未修复</option>
                    <option value="repaired">已修复</option>
                    <option value="removed">已移除</option>
                  </select>
                </div>
                <span class="tool-count">共 {{ fmt(repair.total) }} 张</span>
                <span class="size">每页<select v-model.number="repair.pageSize" class="select" aria-label="每页张数" @change="changeRepairPageSize"><option :value="12">12</option><option :value="24">24</option><option :value="36">36</option></select></span>
              </div>

              <div class="repair-layout">
                <aside class="card repair-list" aria-label="字迹列表">
                  <header class="repair-list-head">
                    <span class="repair-list-title">字迹库</span>
                  </header>
                  <div class="repair-list-scroll">
                    <button
                      v-for="it in repair.items" :key="it.id" type="button"
                      class="repair-item" :class="{ on: repair.activeId === it.id, removed: !it.enabled }"
                      :aria-current="repair.activeId === it.id ? 'true' : undefined"
                      @click="openRepair(it)">
                      <span class="repair-thumb"><img :src="it.url" alt="" loading="lazy" decoding="async"></span>
                      <span class="repair-meta">
                        <span class="repair-meta-line">
                          <b>{{ it.char }}</b>
                          <i v-if="it.style" class="repair-style">{{ it.style }}</i>
                          <i v-if="it.repaired && it.enabled" class="repair-dot" title="已有修复版本" aria-label="已修复"></i>
                        </span>
                        <span class="repair-meta-sub">{{ it.author || '佚名' }}<template v-if="it.dynasty"> · {{ it.dynasty }}</template></span>
                        <span class="repair-meta-sub is-faint">{{ it.source_title || '无出处' }}</span>
                      </span>
                      <span v-if="!it.enabled" class="repair-flag is-removed" title="已移出选字库">已移除</span>
                    </button>
                    <div v-if="!repair.items.length" class="empty">{{ repair.loading ? '加载中…' : '没有匹配的字迹' }}</div>
                  </div>
                  <div class="pager">
                    <span class="pager-info">共 <b>{{ fmt(repair.total) }}</b> 张 · 第 {{ repair.page }} / {{ repairPages }} 页</span>
                    <div class="pager-btns">
                      <button class="pg" type="button" :disabled="repair.page <= 1" @click="loadRepairImages(repair.page - 1)">上一页</button>
                      <span class="pg-cur">{{ repair.page }} / {{ repairPages }}</span>
                      <button class="pg" type="button" :disabled="repair.page >= repairPages" @click="loadRepairImages(repair.page + 1)">下一页</button>
                    </div>
                  </div>
                </aside>

                <section class="card repair-editor" aria-label="修复编辑器">
                  <header class="repair-head">
                    <div class="repair-title">
                      <div class="repair-kicker">
                        <span>字迹 #{{ repair.active?.id || '—' }}<template v-if="repair.active?.repair_count"> · 已修复 {{ repair.active.repair_count }} 次</template></span>
                        <span v-if="repair.active && repair.active.enabled === 0" class="repair-removed-tag">已移出选字库</span>
                      </div>
                      <div class="repair-title-line">
                        <span v-if="repair.active" class="repair-char" aria-hidden="true">{{ repair.active.char }}</span>
                        <div class="repair-heading">
                          <h2>{{ repair.active ? (repair.active.style || '书体未标注') : '选择一个字迹' }}</h2>
                          <p>{{ repair.active ? `${repair.active.author || '佚名'} · ${repair.active.dynasty || '—'} · ${repair.active.source_title || '无出处'}` : '从左侧字迹库选择图片，即可开始补笔或擦除' }}</p>
                        </div>
                      </div>
                    </div>
                    <div class="repair-head-actions">
                      <button class="btn btn-quiet btn-sm" type="button" :disabled="!repair.activeId" :class="{ 'is-on': repair.showOriginal }" :aria-pressed="repair.showOriginal" @click="toggleOriginal">
                        <svg class="i i-sm"><use href="#i-eye"/></svg>{{ repair.showOriginal ? '隐藏原图' : '对比原图' }}
                      </button>
                      <button class="btn btn-primary btn-sm" type="button" :disabled="!repair.activeId || !repair.dirty || repair.saving" @click="saveRepair">{{ repair.saving ? '保存中…' : '保存修复' }}</button>
                      <div class="menu-wrap">
                        <button class="btn btn-quiet btn-sm repair-more" type="button" aria-haspopup="menu" :aria-expanded="repairMenuOpen" @click.stop="repairMenuOpen = !repairMenuOpen">
                          更多<svg class="i i-sm"><use href="#i-chev"/></svg>
                        </button>
                        <div v-if="repairMenuOpen" class="menu repair-menu" role="menu" @click.stop>
                          <button role="menuitem" type="button" :disabled="!repair.activeId || repair.loadingImage" @click="repairMenuOpen = false; reloadRepair()">
                            <b>重新载入</b><span>丢弃未保存修改，重新读取服务器图片</span>
                          </button>
                          <button role="menuitem" type="button" :disabled="!repair.active?.repaired || repair.saving" @click="repairMenuOpen = false; restoreRepair()">
                            <b>还原原图</b><span>删除修复版本，恢复使用原始图片</span>
                          </button>
                          <span class="menu-sep" aria-hidden="true"></span>
                          <button v-if="!repair.active || repair.active.enabled !== 0" class="is-danger" role="menuitem" type="button" :disabled="!repair.activeId || repair.saving" @click="repairMenuOpen = false; deleteRepairImage()">
                            <b>删除图片</b><span>移出选字库，可在「已移除」中恢复</span>
                          </button>
                          <button v-else role="menuitem" type="button" :disabled="repair.saving" @click="repairMenuOpen = false; restoreRemovedImage()">
                            <b>恢复图片</b><span>重新放回选字库</span>
                          </button>
                        </div>
                      </div>
                    </div>
                  </header>

                  <div class="repair-tools">
                    <div class="tool-seg" role="group" aria-label="工具">
                      <button class="tool-btn" :class="{ on: repair.tool === 'brush' }" type="button" title="补笔（曲线锁定为参考）" @click="selectTool('brush')">
                        <svg class="i i-sm"><use href="#i-brush"/></svg><span class="rt-txt">补笔</span>
                      </button>
                      <button class="tool-btn" :class="{ on: repair.tool === 'eraser' }" type="button" title="擦除（曲线锁定为参考）" @click="selectTool('eraser')">
                        <svg class="i i-sm"><use href="#i-eraser"/></svg><span class="rt-txt">擦除</span>
                      </button>
                      <button class="tool-btn" :class="{ on: repair.tool === 'curve' }" type="button" title="曲线编辑：拖动锚点、加点、删点" @click="selectTool('curve')">
                        <svg class="i i-sm"><use href="#i-curve"/></svg><span class="rt-txt">曲线</span>
                      </button>
                    </div>

                    <template v-if="repair.tool === 'brush'">
                      <span class="rt-sep" aria-hidden="true"></span>
                      <div class="rt-group" aria-label="补笔笔刷">
                        <input v-model.number="repair.size" class="tool-range rt-range" type="range" min="2" max="80" step="1" aria-label="补笔粗细" title="补笔粗细">
                        <b class="tool-value">{{ repair.size }}</b>
                        <div class="brush-presets" role="group" aria-label="补笔预设">
                          <button v-for="p in [6, 16, 32]" :key="p" type="button" :class="{ on: repair.size === p }" :title="`${p}px`" @click="repair.size = p">{{ p }}</button>
                        </div>
                      </div>
                      <span class="rt-sep" aria-hidden="true"></span>
                      <div class="rt-group" aria-label="补洞">
                        <button class="btn btn-quiet btn-sm rt-btn" type="button" :disabled="!repair.activeId" title="智能补洞（封闭小空洞）" @click="runAutoFill">补洞</button>
                        <label class="tool-mini rt-mini" title="补洞面积上限">上限<input v-model.number="repair.maxHoleArea" type="range" min="4" max="400" step="4" aria-label="补洞面积上限"><b>{{ repair.maxHoleArea }}</b></label>
                      </div>
                    </template>

                    <template v-else-if="repair.tool === 'eraser'">
                      <span class="rt-sep" aria-hidden="true"></span>
                      <div class="rt-group" aria-label="擦除笔刷">
                        <input v-model.number="repair.size" class="tool-range rt-range" type="range" min="2" max="80" step="1" aria-label="擦除粗细" title="擦除粗细">
                        <b class="tool-value">{{ repair.size }}</b>
                        <div class="brush-presets" role="group" aria-label="擦除预设">
                          <button v-for="p in [6, 16, 32]" :key="p" type="button" :class="{ on: repair.size === p }" :title="`${p}px`" @click="repair.size = p">{{ p }}</button>
                        </div>
                      </div>
                      <span class="rt-sep" aria-hidden="true"></span>
                      <div class="rt-group" aria-label="清理">
                        <button class="btn btn-quiet btn-sm rt-btn" type="button" :disabled="!repair.activeId" title="去除杂点" @click="runRemoveSpecks">去杂</button>
                        <label class="tool-mini rt-mini" title="杂点面积上限">上限<input v-model.number="repair.maxSpeckArea" type="range" min="1" max="48" step="1" aria-label="杂点面积上限"><b>{{ repair.maxSpeckArea }}</b></label>
                        <button class="btn btn-quiet btn-sm rt-btn" type="button" :disabled="!repair.activeId" title="按覆盖率重算轮廓边界像素，消除锯齿但不模糊笔画" @click="runSmoothEdges">消锯齿</button>
                      </div>
                    </template>

                    <template v-else>
                      <span class="rt-sep" aria-hidden="true"></span>
                      <div class="rt-group rt-group-curve" aria-label="边缘曲线">
                        <button class="btn btn-quiet btn-sm rt-btn" type="button" :disabled="!repair.activeId" title="生成边缘曲线（品红=外曲线，青绿=内曲线）" @click="generateCurves">生成曲线</button>
                        <button class="btn btn-quiet btn-sm rt-btn" type="button" :disabled="!repair.curves.strokes.length" :title="repair.showCurves ? '隐藏曲线' : '显示曲线'" @click="toggleCurveDisplay">{{ repair.showCurves ? '隐曲线' : '显曲线' }}</button>
                        <button class="btn btn-quiet btn-sm rt-btn" type="button" :disabled="!repair.curves.strokes.length" :title="repair.hideImageForCurve ? '显示底图' : '隐藏底图，只显示曲线（方便看完整形态）'" @click="repair.hideImageForCurve = !repair.hideImageForCurve">
                          <svg class="i i-sm"><use :href="repair.hideImageForCurve ? '#i-eye' : '#i-eye-off'"/></svg>{{ repair.hideImageForCurve ? '显图' : '隐图' }}
                        </button>
                        <div class="curve-switch" role="group" aria-label="切换笔画">
                          <button class="pg" type="button" :disabled="repair.curves.strokes.length < 2" aria-label="上一笔" title="上一笔" @click="switchStroke(-1)">‹</button>
                          <span class="curve-switch-val" :title="curveSummary">{{ curveSummary }}</span>
                          <button class="pg" type="button" :disabled="repair.curves.strokes.length < 2" aria-label="下一笔" title="下一笔" @click="switchStroke(1)">›</button>
                        </div>
                        <label class="tool-mini rt-mini" title="弧度（越大越圆润）">弧度<input v-model.number="repair.curveSmooth" type="range" min="1" max="4" step="1" aria-label="曲线弧度" :disabled="!repair.curves.strokes.length" @input="drawRepairCurves()"><b>{{ repair.curveSmooth }}</b></label>
                        <button class="btn btn-quiet btn-sm rt-btn" type="button" :disabled="!activeCurve" :class="{ 'is-on': repair.curveAddMode }" :title="repair.curveAddMode ? '加点中：单击曲线新增锚点（再点退出）' : '加点模式：单击曲线新增锚点'" @click="repair.curveAddMode = !repair.curveAddMode">{{ repair.curveAddMode ? '加点中' : '加点' }}</button>
                        <button class="btn btn-quiet btn-sm rt-btn" type="button" :disabled="!repair.curves.selectedAnchor" title="删除选中锚点（Delete/Backspace）" @click="deleteSelectedAnchor">删点</button>
                      </div>
                    </template>

                    <div class="rt-group rt-group-right" aria-label="历史">
                      <button class="icon-btn ring rt-icon" type="button" :disabled="!canUndo" title="撤销（Ctrl+Z）" aria-label="撤销" @click="undoRepair"><svg class="i i-sm"><use href="#i-undo"/></svg></button>
                      <button class="icon-btn ring rt-icon" type="button" :disabled="!canRedo" title="重做（Ctrl+Shift+Z）" aria-label="重做" @click="redoRepair"><svg class="i i-sm"><use href="#i-redo"/></svg></button>
                    </div>
                  </div>

                  <div
                    ref="repairStageEl"
                    class="repair-stage"
                    :class="{ 'pan-ready': spaceHeld && repair.activeId, 'is-panning': panning, 'curve-mode': curveEditable }"
                    @wheel="onRepairWheel"
                    @pointerdown="onStagePointerDown"
                    @pointermove="onStagePointerMove"
                    @pointerup="onStagePointerUp"
                    @pointercancel="onStagePointerUp"
                    @mousedown="onStageMouseDown"
                    @auxclick.prevent>
                    <div class="repair-stage-inner">
                      <div v-show="repair.activeId" class="repair-canvas-wrap" :class="{ crisp: repair.zoom >= 1, 'hide-image': repair.hideImageForCurve }">
                        <canvas
                          ref="repairCanvasEl"
                          @pointerdown="onRepairPointerDown"
                          @pointermove="onRepairPointerMove"
                          @pointerup="onRepairPointerUp"
                          @pointercancel="onRepairPointerUp"
                          @pointerleave="onRepairPointerLeave"
                          @contextmenu.prevent></canvas>
                        <canvas ref="repairCurveEl" class="repair-curve-layer" aria-hidden="true"></canvas>
                        <span class="repair-cursor" :style="brushCursorStyle" aria-hidden="true"></span>
                        <img v-if="repair.showOriginal && !repair.hideImageForCurve" class="repair-original" :src="repairOriginalUrl" alt="原图对比"
                             :style="{ left: repairCrop.x * repair.zoom + 'px', top: repairCrop.y * repair.zoom + 'px', right: 'auto', bottom: 'auto', width: repairCanvasSize.w * repair.zoom + 'px', height: repairCanvasSize.h * repair.zoom + 'px' }">
                        <span v-if="repair.showOriginal && !repair.hideImageForCurve" class="repair-original-tag">原图</span>
                      </div>
                      <div v-if="!repair.activeId" class="repair-placeholder">
                        <svg class="i"><use href="#i-brush"/></svg>
                        <p>选择左侧任意字迹开始修复</p>
                        <span>透明底色可直接补笔；「智能补洞」只处理封闭小空洞，不会破坏口、日等大留白。图像默认整张完整显示：滚轮缩放，按住空格或中键拖动平移。</span>
                      </div>
                    </div>
                    <span v-if="repair.activeId && !repair.loadingImage" class="repair-navhint" aria-hidden="true">滚轮缩放 · 空格/中键拖动平移</span>
                    <div v-if="repair.loadingImage" class="repair-loading">正在载入图片…</div>
                  </div>

                  <footer class="repair-foot">
                    <span class="repair-state-dot" :class="{ dirty: repair.dirty, clean: repair.activeId && !repair.dirty }" aria-hidden="true"></span>
                    <span class="repair-status-text">{{ repair.status }}</span>
                    <span v-if="repair.dirty" class="repair-unsaved">未保存</span>
                    <span class="repair-foot-hint">原图始终保留 · 保存后全站即时生效</span>
                    <span v-if="repairCanvasSize.w" class="repair-dims">{{ repairCanvasSize.w }} × {{ repairCanvasSize.h }}</span>
                    <div v-if="repair.activeId" class="repair-zoom">
                      <button class="pg" type="button" aria-label="缩小" @click="zoomRepair(-1)">−</button>
                      <span class="repair-zoom-val">{{ Math.round(repair.zoom * 100) }}%</span>
                      <button class="pg" type="button" aria-label="放大" @click="zoomRepair(1)">+</button>
                      <button class="pg" type="button" title="整图完整显示" @click="fitRepair">适应</button>
                      <button class="pg" type="button" title="按原始像素显示" @click="setRepairZoom(1)">1:1</button>
                    </div>
                  </footer>
                </section>
              </div>
            </section>

            <!-- users -->
            <section v-show="page === 'users'" class="view" aria-label="用户管理">
              <div class="toolbar">
                <div class="search"><svg class="i i-sm"><use href="#i-search"/></svg><input v-model="users.q" type="search" placeholder="搜索昵称或账号" aria-label="搜索用户" @input="onUserSearch"></div>
                <select v-model="users.userType" class="select" aria-label="用户类型" @change="applyUserFilter">
                  <option value="">全部类型</option>
                  <option v-for="t in filterOptions.userTypes" :key="t" :value="t">{{ t }}</option>
                </select>
                <select v-model="users.status" class="select" aria-label="账号状态" @change="applyUserFilter">
                  <option value="">全部状态</option><option value="on">正常</option><option value="off">已停用</option>
                </select>
                <span class="tool-count">共 {{ fmt(users.total) }} 位</span>
                <span class="size">每页<select v-model.number="users.pageSize" class="select" aria-label="每页条数" @change="changePageSize('users')"><option :value="10">10</option><option :value="20">20</option><option :value="50">50</option></select></span>
              </div>
              <div class="card card-table">
                <div class="table-wrap">
                  <table class="table">
                    <thead><tr>
                      <th scope="col">用户</th><th scope="col">类型</th><th scope="col">年龄段</th><th scope="col" class="num">选票数</th><th scope="col" class="num">完成字</th><th scope="col">最近登录</th><th scope="col">状态</th><th scope="col" class="col-act"><span class="sr-only">操作</span></th>
                    </tr></thead>
                    <tbody>
                      <tr v-for="u in users.items" :key="u.id" @click="openUser(u)">
                        <td>
                          <div class="who">
                            <span class="avatar" :class="avatarTone(displayName(u))">{{ initials(displayName(u)) }}</span>
                            <span class="txt"><b>{{ displayName(u) }}</b><span>{{ u.name || '—' }}</span></span>
                          </div>
                        </td>
                        <td>{{ u.user_type || '—' }}</td>
                        <td>{{ u.age_group || '—' }}</td>
                        <td class="num">{{ fmt(u.pick_count) }}</td>
                        <td class="num">{{ fmt(u.done_chars) }}</td>
                        <td class="muted">{{ u.last_login_at ? fullTime(u.last_login_at) : '—' }}</td>
                        <td><span class="status" :class="u.disabled ? 'off' : 'ok'"><i></i>{{ u.disabled ? '已停用' : '正常' }}</span></td>
                        <td>
                          <div class="row-actions">
                            <button class="btn btn-ghost btn-sm" type="button" @click.stop="openUser(u)">详情</button>
                            <button class="btn btn-ghost btn-sm" type="button" @click.stop="toggleUser(u)">{{ u.disabled ? '启用' : '禁用' }}</button>
                          </div>
                        </td>
                      </tr>
                      <tr v-if="!users.items.length"><td colspan="8" class="empty">暂无用户数据</td></tr>
                    </tbody>
                  </table>
                </div>
                <div class="m-list">
                  <button v-for="u in users.items" :key="u.id" class="m-card" type="button" @click="openUser(u)">
                    <div class="m-card-head">
                      <span class="avatar" :class="avatarTone(displayName(u))">{{ initials(displayName(u)) }}</span>
                      <span class="m-name">{{ displayName(u) }}<span class="tag">{{ u.user_type || '—' }}</span></span>
                    </div>
                    <div class="m-meta"><span>选票 <b>{{ fmt(u.pick_count) }}</b></span><span>完成字 <b>{{ fmt(u.done_chars) }}</b></span><span>{{ u.age_group || '—' }}</span><span>{{ u.disabled ? '已停用' : '正常' }}</span></div>
                    <div class="row-actions">
                      <button class="btn btn-ghost btn-sm" type="button" @click.stop="toggleUser(u)">{{ u.disabled ? '启用' : '禁用' }}</button>
                      <button class="btn btn-ghost btn-sm" type="button" @click.stop="resetUserPassword(u)">重置密码</button>
                    </div>
                  </button>
                  <div v-if="!users.items.length" class="m-empty">暂无用户数据</div>
                </div>
                <div class="pager">
                  <span class="pager-info">共 <b>{{ fmt(users.total) }}</b> 位 · 第 {{ users.page }} / {{ userPages }} 页</span>
                  <div class="pager-btns">
                    <button class="pg" type="button" :disabled="users.page <= 1" @click="loadUsers(users.page - 1)">上一页</button>
                    <span class="pg-cur">{{ users.page }} / {{ userPages }}</span>
                    <button class="pg" type="button" :disabled="users.page >= userPages" @click="loadUsers(users.page + 1)">下一页</button>
                  </div>
                </div>
              </div>
            </section>

            <!-- selections -->
            <section v-show="page === 'selections'" class="view" aria-label="选票明细">
              <div class="toolbar">
                <div class="search"><svg class="i i-sm"><use href="#i-search"/></svg><input v-model="sels.q" type="search" placeholder="搜索字、作者或用户" aria-label="搜索选票" @input="onSelSearch"></div>
                <select v-model="sels.char" class="select" aria-label="按字筛选" @change="applySelFilter">
                  <option value="">全部字</option>
                  <option v-for="c in filterOptions.chars" :key="c" :value="c">{{ c }}</option>
                </select>
                <select v-model="sels.style" class="select" aria-label="按书体筛选" @change="applySelFilter">
                  <option value="">全部书体</option>
                  <option v-for="s in filterOptions.styles" :key="s" :value="s">{{ s }}</option>
                </select>
                <select v-model="sels.user_type" class="select" aria-label="按用户类型筛选" @change="applySelFilter">
                  <option value="">全部类型</option>
                  <option v-for="t in filterOptions.userTypes" :key="t" :value="t">{{ t }}</option>
                </select>
                <select v-model="sels.age_group" class="select" aria-label="按年龄段筛选" @change="applySelFilter">
                  <option value="">全部年龄</option>
                  <option v-for="a in filterOptions.ageGroups" :key="a" :value="a">{{ a }}</option>
                </select>
                <span class="tool-count">共 {{ fmt(sels.total) }} 条</span>
                <span class="size">每页<select v-model.number="sels.pageSize" class="select" aria-label="每页条数" @change="changePageSize('sels')"><option :value="15">15</option><option :value="25">25</option><option :value="50">50</option></select></span>
              </div>
              <div v-if="selChips.length" class="chips">
                <button v-for="c in selChips" :key="c.key" class="chip" type="button" :title="'清除 ' + c.label" @click="clearSelFilter(c.key)">{{ c.label }} <span aria-hidden="true">×</span></button>
                <button class="chip chip-clear" type="button" @click="clearSelFilters">清除筛选</button>
              </div>
              <div class="card card-table">
                <div class="table-wrap">
                  <table class="table">
                    <thead><tr>
                      <th scope="col">字迹</th><th scope="col">书体</th><th scope="col">作者 / 朝代</th><th scope="col">来源</th><th scope="col">选择用户</th><th scope="col">类型 / 年龄</th><th scope="col">提交时间</th><th scope="col" class="col-act"><span class="sr-only">操作</span></th>
                    </tr></thead>
                    <tbody>
                      <tr v-for="r in sels.items" :key="r.id">
                        <td>
                          <div class="char-cell">
                            <button v-if="r.file_name" class="thumb" type="button" aria-label="查看字迹" @click="openImage(r, sels.items)"><img :src="imgSrc(r)" alt="" loading="lazy"></button>
                            <b>{{ r.char }}</b>
                          </div>
                        </td>
                        <td>{{ r.style || '—' }}</td>
                        <td><div>{{ r.author || '—' }}</div><div class="muted" style="font-size:11.5px">{{ r.dynasty || '—' }}</div></td>
                        <td><span class="detail-cell" :title="r.source_title || ''">{{ r.source_title || '—' }}</span></td>
                        <td><div>{{ r.nickname || '—' }}</div><div class="muted" style="font-size:11.5px">{{ r.name || '' }}</div></td>
                        <td>{{ r.user_type || '—' }}<div class="muted" style="font-size:11.5px">{{ r.age_group || '—' }}</div></td>
                        <td class="muted">{{ fullTime(r.created_at) }}</td>
                        <td><div class="row-actions"><button class="btn btn-ghost btn-sm" type="button" @click="openImage(r, sels.items)">查看</button></div></td>
                      </tr>
                      <tr v-if="!sels.items.length"><td colspan="8" class="empty">暂无选票数据</td></tr>
                    </tbody>
                  </table>
                </div>
                <div class="m-list">
                  <div v-for="r in sels.items" :key="r.id" class="m-card" role="button" tabindex="0" @click="openImage(r, sels.items)" @keydown.enter="openImage(r, sels.items)">
                    <div class="m-card-head">
                      <img v-if="r.file_name" class="thumb" :src="imgSrc(r)" alt="" loading="lazy">
                      <div style="min-width:0">
                        <div class="m-name">{{ r.char }} · {{ r.style || '—' }}</div>
                        <div class="m-meta"><span>{{ r.author || '佚名' }}</span><span>{{ r.source_title || '—' }}</span></div>
                      </div>
                    </div>
                    <div class="m-meta"><span>{{ r.nickname || '—' }}</span><span>{{ r.user_type || '—' }}</span><span>{{ r.age_group || '—' }}</span><span>{{ fullTime(r.created_at) }}</span></div>
                  </div>
                  <div v-if="!sels.items.length" class="m-empty">暂无选票数据</div>
                </div>
                <div class="pager">
                  <span class="pager-info">共 <b>{{ fmt(sels.total) }}</b> 条 · 第 {{ sels.page }} / {{ selPages }} 页</span>
                  <div class="pager-btns">
                    <button class="pg" type="button" :disabled="sels.page <= 1" @click="loadSelections(sels.page - 1)">上一页</button>
                    <span class="pg-cur">{{ sels.page }} / {{ selPages }}</span>
                    <button class="pg" type="button" :disabled="sels.page >= selPages" @click="loadSelections(sels.page + 1)">下一页</button>
                  </div>
                </div>
              </div>
            </section>

            <!-- audits -->
            <section v-show="page === 'audits'" class="view" aria-label="审计日志">
              <div class="toolbar">
                <div class="search"><svg class="i i-sm"><use href="#i-search"/></svg><input v-model="audits.q" type="search" placeholder="搜索操作者、动作或详情" aria-label="搜索审计日志" @input="onAuditSearch"></div>
                <select v-model="audits.action" class="select" aria-label="按动作筛选" @change="applyAuditFilter">
                  <option value="">全部动作</option>
                  <option v-for="a in AUDIT_ACTIONS" :key="a" :value="a">{{ actionLabel(a) }}</option>
                </select>
                <span class="tool-count">共 {{ fmt(audits.total) }} 条</span>
                <span class="size">每页<select v-model.number="audits.pageSize" class="select" aria-label="每页条数" @change="changePageSize('audits')"><option :value="15">15</option><option :value="20">20</option><option :value="50">50</option></select></span>
              </div>
              <div class="card card-table">
                <div class="table-wrap">
                  <table class="table">
                    <thead><tr>
                      <th scope="col">时间</th><th scope="col">操作者</th><th scope="col" class="col-ip">外网IP</th><th scope="col">动作</th><th scope="col">对象</th><th scope="col">详情</th><th scope="col" class="col-act"><span class="sr-only">操作</span></th>
                    </tr></thead>
                    <tbody>
                      <tr v-for="a in audits.items" :key="a.id">
                        <td class="muted">{{ fullTime(a.created_at) }}</td>
                        <td>{{ a.actor_name || ('admin#' + (a.actor_id || '')) }}</td>
                        <td class="muted">{{ a.actor_ip || '—' }}</td>
                        <td><span class="act-pill" :class="actionTone(a.action)">{{ actionLabel(a.action) }}</span></td>
                        <td>{{ a.target || '—' }}</td>
                        <td><span class="detail-cell" :title="a.meta || ''">{{ metaPreview(a.meta) }}</span></td>
                        <td><div class="row-actions"><button class="btn btn-ghost btn-sm" type="button" @click="openAudit(a)">详情</button></div></td>
                      </tr>
                      <tr v-if="!audits.items.length"><td colspan="7" class="empty">暂无审计记录</td></tr>
                    </tbody>
                  </table>
                </div>
                <div class="m-list">
                  <button v-for="a in audits.items" :key="a.id" class="m-card" type="button" @click="openAudit(a)">
                    <div class="m-top"><span class="m-name"><span class="act-pill" :class="actionTone(a.action)">{{ actionLabel(a.action) }}</span></span><span class="m-side">{{ fullTime(a.created_at) }}</span></div>
                    <div class="m-meta"><span>操作者 <b>{{ a.actor_name || ('admin#' + (a.actor_id || '')) }}</b></span><span>IP <b>{{ a.actor_ip || '—' }}</b></span><span>对象 <b>{{ a.target || '—' }}</b></span></div>
                    <div class="m-meta"><span>{{ metaPreview(a.meta) }}</span></div>
                  </button>
                  <div v-if="!audits.items.length" class="m-empty">暂无审计记录</div>
                </div>
                <div class="pager">
                  <span class="pager-info">共 <b>{{ fmt(audits.total) }}</b> 条 · 第 {{ audits.page }} / {{ auditPages }} 页</span>
                  <div class="pager-btns">
                    <button class="pg" type="button" :disabled="audits.page <= 1" @click="loadAudits(audits.page - 1)">上一页</button>
                    <span class="pg-cur">{{ audits.page }} / {{ auditPages }}</span>
                    <button class="pg" type="button" :disabled="audits.page >= auditPages" @click="loadAudits(audits.page + 1)">下一页</button>
                  </div>
                </div>
              </div>
            </section>

            <!-- settings -->
            <section v-show="page === 'settings'" class="view" aria-label="设置">
              <div class="grid-settings">
                <section class="card" aria-labelledby="h-db">
                  <div class="card-head"><h2 id="h-db">数据概览</h2><span class="card-note">只读</span></div>
                  <dl class="kv">
                    <div><dt>选字条目</dt><dd>{{ fmt(overview?.chars) }}</dd></div>
                    <div><dt>字迹图片</dt><dd>{{ fmt(overview?.images) }}</dd></div>
                    <div><dt>有效选票</dt><dd>{{ fmt(overview?.selections) }}</dd></div>
                    <div><dt>注册用户</dt><dd>{{ fmt(overview?.users) }}</dd></div>
                    <div><dt>完成进度</dt><dd>{{ fmt(overview?.doneProgress) }}</dd></div>
                  </dl>
                  <div class="meta-grid">
                    <div><span>书体</span><b>{{ styleDist.length }} 类</b></div>
                    <div><span>每字均图</span><b>{{ avgPerChar }} 张</b></div>
                    <div><span>系统版本</span><b>v1.4.2</b></div>
                  </div>
                </section>

                <section class="card" aria-labelledby="h-pw">
                  <div class="card-head"><h2 id="h-pw">修改密码</h2><span class="card-note">当前账号 {{ me?.username || 'admin' }}</span></div>
                  <form novalidate @submit.prevent="changeAdminPassword">
                    <label class="field"><span>当前密码</span><input v-model="pwForm.oldPassword" type="password" autocomplete="current-password"></label>
                    <label class="field"><span>新密码</span><input v-model="pwForm.newPassword" type="password" autocomplete="new-password"></label>
                    <div class="strength" :data-score="pwScore"><span class="strength-bar"><i></i><i></i><i></i></span><b>{{ pwScoreLabel }}</b></div>
                    <label class="field"><span>确认新密码</span><input v-model="pwForm.confirm" type="password" autocomplete="new-password"></label>
                    <p v-if="pwErr" class="form-err" role="alert">{{ pwErr }}</p>
                    <div class="form-actions"><button class="btn btn-primary btn-sm" type="submit" :disabled="pwLoading">{{ pwLoading ? '提交中…' : '保存更改' }}</button></div>
                  </form>
                </section>

                <section class="card" aria-labelledby="h-export">
                  <div class="card-head"><h2 id="h-export">数据导出</h2><span class="card-note">CSV · UTF-8</span></div>
                  <div class="rows">
                    <div class="row-item">
                      <div><b>脱敏导出</b><p>隐去用户昵称与隐私字段，按当前选票筛选条件导出。</p></div>
                      <button class="btn btn-quiet btn-sm" type="button" @click="runExport('masked')">导出</button>
                    </div>
                    <div class="row-item">
                      <div><b>完整导出</b><p>含全部字段，仅限内部归档使用，每次导出都会记入审计日志。</p></div>
                      <button class="btn btn-danger-quiet btn-sm" type="button" @click="runExport('full')">导出</button>
                    </div>
                  </div>
                  <p class="card-foot">导出范围跟随「选票明细」页当前筛选条件。</p>
                </section>

                <section class="card" aria-labelledby="h-note">
                  <div class="card-head"><h2 id="h-note">维护说明</h2><span class="card-note">真实数据</span></div>
                  <ul class="notes">
                    <li>所有写操作均提交服务器，并写入审计日志。</li>
                    <li>停用、删除用户与退出登录均需二次确认，避免误触。</li>
                    <li>审计日志为只读记录，不提供编辑或删除入口。</li>
                    <li>表格表头吸顶、首列冻结，长列表滚动时仍可对照字段。</li>
                    <li>窄屏（≤760px）自动切换为卡片列表。</li>
                  </ul>
                  <div class="form-actions" style="justify-content:flex-start"><a class="btn btn-quiet btn-sm" href="/" target="_blank" rel="noopener"><svg class="i i-sm"><use href="#i-out"/></svg>查看选字端</a></div>
                </section>
              </div>
            </section>
          </div>
        </main>
      </div>

      <div class="scrim" @click="railOpen = false"></div>

      <dialog ref="confirmDlgEl" class="confirm" aria-labelledby="confirmTitle" @close="onConfirmClose">
        <div v-if="confirmState">
          <div class="confirm-head"><span class="badge"><svg class="i i-sm"><use href="#i-alert"/></svg></span><h2 id="confirmTitle">{{ confirmState.title }}</h2></div>
          <p>{{ confirmState.text }}</p>
          <div class="confirm-actions">
            <button class="btn btn-quiet btn-sm" type="button" @click="answerConfirm(false)">取消</button>
            <button class="btn btn-sm" :class="confirmState.danger ? 'btn-danger' : 'btn-primary'" type="button" @click="answerConfirm(true)">{{ confirmState.okLabel }}</button>
          </div>
        </div>
      </dialog>

      <dialog ref="imgDlgEl" class="imgdlg" aria-labelledby="imgTitle" @close="onImageClose">
        <template v-if="imageCurrent">
          <div class="imgdlg-head">
            <div>
              <div class="img-kicker">字迹 {{ imageIndex + 1 }} / {{ imageList.length }} · #{{ imageCurrent.id || '—' }}</div>
              <h2 id="imgTitle">{{ imageCurrent.char }} · {{ imageCurrent.style || '书体未标注' }}</h2>
              <p class="img-meta">{{ imageCurrent.author || '佚名' }}<template v-if="imageCurrent.dynasty"> · {{ imageCurrent.dynasty }}</template><template v-if="imageCurrent.source_title"> · {{ imageCurrent.source_title }}</template></p>
            </div>
            <div class="img-actions">
              <button class="icon-btn" type="button" aria-label="上一条" :disabled="imageIndex <= 0" @click="imagePrev"><svg class="i"><use href="#i-left"/></svg></button>
              <button class="icon-btn" type="button" aria-label="下一条" :disabled="imageIndex >= imageList.length - 1" @click="imageNext"><svg class="i"><use href="#i-right"/></svg></button>
              <button class="icon-btn" type="button" aria-label="关闭" @click="closeImage"><svg class="i"><use href="#i-x"/></svg></button>
            </div>
          </div>
          <div class="img-stage"><img :src="imgSrc(imageCurrent)" :alt="imageCurrent.char + ' ' + (imageCurrent.style || '')"></div>
          <div class="img-foot">
            <span>{{ imageCurrent.source_title || '来源未标注' }}</span>
            <span v-if="imageCurrent.nickname">选择用户 <b>{{ imageCurrent.nickname }}</b></span>
            <span v-else-if="imageCurrent.votes">共 <b>{{ fmt(imageCurrent.votes) }}</b> 票</span>
          </div>
        </template>
      </dialog>

      <dialog ref="userDrawerEl" class="drawer" aria-labelledby="udName" @close="onUserClose">
        <template v-if="activeUser">
          <div class="drawer-head">
            <div class="drawer-id">
              <span class="avatar lg" :class="avatarTone(displayName(activeUser))">{{ initials(displayName(activeUser)) }}</span>
              <div><h2 id="udName">{{ displayName(activeUser) }}</h2><p>@{{ activeUser.nickname || '—' }} · ID {{ activeUser.id }}</p></div>
            </div>
            <button class="icon-btn" type="button" aria-label="关闭" @click="closeUser"><svg class="i"><use href="#i-x"/></svg></button>
          </div>
          <div class="drawer-body">
            <div class="stat-row">
              <div class="stat-cell"><span>选票数</span><b>{{ fmt(activeUser.pick_count) }}</b></div>
              <div class="stat-cell"><span>完成字</span><b>{{ fmt(activeUser.done_chars) }}</b></div>
              <div class="stat-cell"><span>习字年数</span><b>{{ activeUser.study_years || '—' }}</b></div>
            </div>
            <dl class="kv">
              <div><dt>用户 ID</dt><dd>#{{ activeUser.id }}</dd></div>
              <div><dt>账号</dt><dd>{{ activeUser.name || '—' }}</dd></div>
              <div><dt>用户类型</dt><dd>{{ activeUser.user_type || '—' }}</dd></div>
              <div><dt>年龄段</dt><dd>{{ activeUser.age_group || '—' }}<template v-if="activeUser.age"> / {{ activeUser.age }} 岁</template></dd></div>
              <div><dt>水平</dt><dd>{{ activeUser.level || '—' }}</dd></div>
              <div><dt>注册时间</dt><dd>{{ fullTime(activeUser.created_at) }}</dd></div>
              <div><dt>最近登录</dt><dd>{{ activeUser.last_login_at ? fullTime(activeUser.last_login_at) : '—' }}</dd></div>
              <div><dt>账号状态</dt><dd><span class="status" :class="activeUser.disabled ? 'off' : 'ok'"><i></i>{{ activeUser.disabled ? '已停用' : '正常' }}</span></dd></div>
            </dl>
            <div class="sect-label">最近选票</div>
            <div class="mini-votes">
              <button v-for="r in userRecent" :key="r.id" class="mini-vote" type="button" @click="openImage(r, userRecent)">
                <img v-if="r.file_name" :src="imgSrc(r)" alt="" loading="lazy">
                <span class="mv-txt"><b>{{ r.char }} · {{ r.style || '—' }}</b><span>{{ r.author || '佚名' }}<template v-if="r.dynasty"> · {{ r.dynasty }}</template></span></span>
                <time>{{ relTime(r.created_at) }}</time>
              </button>
              <div v-if="!userRecent.length" class="empty" style="padding:12px 0">暂无选票记录</div>
            </div>
          </div>
          <div class="drawer-foot">
            <button class="btn btn-quiet btn-sm" type="button" @click="viewUserSelections">查看全部选票</button>
            <div style="display:flex;flex-wrap:wrap;gap:8px;justify-content:flex-end">
              <button class="btn btn-quiet btn-sm" type="button" @click="resetUserPassword(activeUser)">重置密码</button>
              <button class="btn btn-sm" :class="activeUser.disabled ? 'btn-primary' : 'btn-danger-quiet'" type="button" @click="toggleUser(activeUser)">{{ activeUser.disabled ? '启用账号' : '停用账号' }}</button>
              <button class="btn btn-danger-quiet btn-sm" type="button" @click="deleteUser(activeUser)">删除</button>
            </div>
          </div>
        </template>
      </dialog>

      <dialog ref="auditDrawerEl" class="drawer" aria-labelledby="adTitle" @close="onAuditClose">
        <template v-if="activeAudit">
          <div class="drawer-head">
            <div class="drawer-id">
              <span class="avatar lg"><svg class="i"><use href="#i-log"/></svg></span>
              <div><h2 id="adTitle">日志详情</h2><p>#{{ activeAudit.id }} · {{ fullTime(activeAudit.created_at) }}</p></div>
            </div>
            <button class="icon-btn" type="button" aria-label="关闭" @click="closeAudit"><svg class="i"><use href="#i-x"/></svg></button>
          </div>
          <div class="drawer-body">
            <dl class="kv">
              <div><dt>时间</dt><dd>{{ fullTime(activeAudit.created_at) }}</dd></div>
              <div><dt>操作者</dt><dd>{{ activeAudit.actor_name || ('admin#' + (activeAudit.actor_id || '')) }}</dd></div>
              <div><dt>角色</dt><dd>{{ activeAudit.actor_role || '—' }}</dd></div>
              <div><dt>动作</dt><dd>{{ actionLabel(activeAudit.action) }}</dd></div>
              <div><dt>动作代码</dt><dd><code>{{ activeAudit.action }}</code></dd></div>
              <div><dt>对象</dt><dd>{{ activeAudit.target || '—' }}</dd></div>
            </dl>
            <div class="sect-label">原始记录</div>
            <pre class="raw-pre">{{ prettyMeta(activeAudit.meta) }}</pre>
          </div>
          <div class="drawer-foot"><span style="font-size:11.5px;color:var(--ink-3)">审计日志不可编辑或删除</span><button class="btn btn-quiet btn-sm" type="button" @click="closeAudit">关闭</button></div>
        </template>
      </dialog>

      <div class="toast-wrap" aria-live="polite">
        <div v-for="t in toasts" :key="t.id" class="toast">{{ t.msg }}</div>
      </div>
    </template>
  </div>
</template>

<style scoped src="./admin.css"></style>
