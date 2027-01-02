<script setup>
import { ref, computed, watch, onMounted, onUnmounted, nextTick } from 'vue'
import { useRouter } from 'vue-router'
import { api, clientApi, CLIENT_APP } from '../api'
import { useAuth } from '../store'

const auth = useAuth()
const router = useRouter()

const TYPE_LABEL = ['简繁同形', '繁体', '简体']
const TYPE_TAG = ['', '繁', '简']
const STATUS_LABEL = { pending: '未选', done: '已选', skip: '无好看' }
const STYLE_ORDER = ['行书', '楷书', '隶书', '篆书', '草书']
const SCRIPT_FILTERS = [
  { value: 'all', label: '全部' },
  { value: 'trad', label: '繁体' },
  { value: 'simp', label: '简体' },
]
const STATUS_FILTERS = [
  { value: 'all', label: '全部' },
  { value: 'pending', label: '未选' },
  { value: 'done', label: '已选' },
  { value: 'skip', label: '无好看' },
]
const DENSITIES = [
  { value: 'compact', label: '密' },
  { value: 'standard', label: '标准' },
  { value: 'large', label: '大图' },
]
const LS_PREF = 'pick-pref-v1'

// ---------- state ----------
const chars = ref([])
const progress = ref(null)
const data = ref(null)
const selectedIds = ref([])

const scriptFilter = ref('all')
const statusFilter = ref('all')
const query = ref('')
const tab = ref('all')
const onlySel = ref(false)

const density = ref('standard')
const theme = ref('night')
const railOpen = ref(false)

const finished = ref(false)
const rovingId = ref(null)
const saveState = ref('idle')
const toastMsg = ref('')
const liveMsg = ref('')

const previewId = ref(null)
const previewOpen = ref(false)
const keysOpen = ref(false)
const logoutOpen = ref(false)
const undoStack = ref([])

const searchInput = ref(null)
const stageEl = ref(null)
const tilegridRef = ref(null)
const previewDialog = ref(null)
const keysDialog = ref(null)
const logoutDialog = ref(null)
const feedbackDialog = ref(null)

const updateInfo = ref(null)
const updateDismissed = ref(false)
const feedbackOpen = ref(false)
const feedbackSubmitting = ref(false)
const feedbackForm = ref({ type:'bug', title:'', content:'', contact:'' })
const myFeedback = ref({ items: [], loading:false, error:'' })

let saveTimer = null
let saveStateTimer = null
let toastTimer = null
let loadSeq = 0
let charOpenedAt = Date.now()

// ---------- helpers ----------
function msg(e) { return e?.response?.data?.error || e?.message || '操作失败' }
function typeOf(c) { return c && c.type != null ? c.type : 0 }
function styleKey(s) { if (!s) return ''; return s.endsWith('书') ? s : s + '书' }
function styleRank(s) { const i = STYLE_ORDER.indexOf(styleKey(s)); return i === -1 ? 99 : i }
function statusOf(c) {
  if (!c) return 'pending'
  if (c.status === 'skipped_none') return 'skip'
  if (c.status === 'done' && Number(c.selected_count || 0) > 0) return 'done'
  return 'pending'
}
function sortImages(list) {
  return list.slice().sort((a, b) =>
    styleRank(a.style) - styleRank(b.style) ||
    String(a.author || '').localeCompare(String(b.author || ''), 'zh-Hans-CN') ||
    String(a.id).localeCompare(String(b.id)))
}
function announce(m) { liveMsg.value = m }
function showToast(m) {
  toastMsg.value = m
  if (toastTimer) clearTimeout(toastTimer)
  toastTimer = setTimeout(() => { toastMsg.value = '' }, 2200)
}

function dismissUpdate() {
  if (!updateInfo.value?.latest?.version) { updateDismissed.value = true; return }
  try { localStorage.setItem('pick-dismiss-update', String(updateInfo.value.latest.version)) } catch {}
  updateDismissed.value = true
}
async function checkForUpdate() {
  try {
    const r = await clientApi.latestVersion({ app_name: CLIENT_APP.name, platform: CLIENT_APP.platform, current: CLIENT_APP.version })
    const latestVer = r?.latest?.version || ''
    let dismissed = ''
    try { dismissed = localStorage.getItem('pick-dismiss-update') || '' } catch {}
    updateDismissed.value = !!latestVer && dismissed === latestVer && !r?.forceUpdate
    updateInfo.value = r
  } catch (e) {
    // silent: update check should not block picking
    console.warn('update check failed', e)
  }
}
async function openFeedback() {
  feedbackOpen.value = true
  myFeedback.value.error = ''
  nextTick(() => { const d = feedbackDialog.value; if (d && !d.open) d.showModal() })
  myFeedback.value.loading = true
  try {
    const d = await clientApi.myFeedback({ page: 1, pageSize: 10 })
    myFeedback.value.items = d.items || []
  } catch (e) {
    myFeedback.value.error = msg(e)
  } finally {
    myFeedback.value.loading = false
  }
}
function closeFeedback() {
  const d = feedbackDialog.value
  if (d && d.open) d.close()
  feedbackOpen.value = false
}
async function submitFeedback() {
  const content = (feedbackForm.value.content || '').trim()
  if (!content) { showToast('请填写反馈内容'); return }
  feedbackSubmitting.value = true
  try {
    await clientApi.submitFeedback({
      type: feedbackForm.value.type,
      title: (feedbackForm.value.title || '').trim(),
      content,
      contact: (feedbackForm.value.contact || '').trim(),
    })
    feedbackForm.value = { type:'bug', title:'', content:'', contact: feedbackForm.value.contact || '' }
    showToast('反馈已提交，感谢你')
    const d = await clientApi.myFeedback({ page: 1, pageSize: 10 })
    myFeedback.value.items = d.items || []
  } catch (e) {
    showToast(msg(e))
  } finally {
    feedbackSubmitting.value = false
  }
}

// ---------- computed ----------
const currentChar = computed(() => (data.value && data.value.char) ? data.value.char : null)
const currentImages = computed(() => (data.value && data.value.images) ? data.value.images : [])
const totalCount = computed(() => chars.value.length)

function cellCount(c) {
  if (currentChar.value && c.id === currentChar.value.id) return selectedIds.value.length
  return Number(c.selected_count || 0)
}

const filteredChars = computed(() => {
  let items = chars.value
  if (scriptFilter.value !== 'all') {
    const t = scriptFilter.value === 'trad' ? 1 : (scriptFilter.value === 'simp' ? 2 : 0)
    items = items.filter(c => typeOf(c) === t)
  }
  if (statusFilter.value !== 'all') {
    items = items.filter(c => statusOf(c) === statusFilter.value)
  }
  const q = query.value.trim()
  if (q) items = items.filter(c => c.char.includes(q) || (c.variants || []).some(v => v.includes(q)))
  return items
})

const railCountText = computed(() => {
  const n = filteredChars.value.length
  return n === totalCount.value ? totalCount.value + ' 字' : n + ' / ' + totalCount.value + ' 字'
})

const doneCharCount = computed(() => chars.value.filter(c => statusOf(c) === 'done').length)
const skipCharCount = computed(() => chars.value.filter(c => statusOf(c) === 'skip').length)
const resolvedCount = computed(() => chars.value.filter(c => statusOf(c) !== 'pending').length)
const meterWidth = computed(() => {
  const t = totalCount.value
  if (!t) return '0%'
  return Math.min(100, (resolvedCount.value / t) * 100).toFixed(2) + '%'
})
const currentIndex = computed(() => {
  if (!currentChar.value) return 0
  return chars.value.findIndex(c => c.id === currentChar.value.id) + 1
})
const headerVariants = computed(() => (currentChar.value && currentChar.value.variants) ? currentChar.value.variants : [])

const styleGroups = computed(() => {
  const m = new Map()
  for (const img of currentImages.value) {
    const k = styleKey(img.style)
    if (!m.has(k)) m.set(k, 0)
    m.set(k, m.get(k) + 1)
  }
  return [...m.entries()]
    .sort((a, b) => styleRank(a[0]) - styleRank(b[0]) || a[0].localeCompare(b[0], 'zh-Hans-CN'))
    .map(([value, count]) => ({ value, label: value, count }))
})
const styleTabs = computed(() => {
  const arr = [{ value: 'all', label: '全部', count: currentImages.value.length }]
  return arr.concat(styleGroups.value)
})

const tabImages = computed(() => {
  if (tab.value === 'all') return currentImages.value.slice()
  return currentImages.value.filter(i => styleKey(i.style) === tab.value)
})
const tileList = computed(() => {
  let list = tabImages.value
  if (onlySel.value) list = list.filter(i => selectedIds.value.includes(i.id))
  return sortImages(list)
})

const stageItems = computed(() => {
  const tiles = tileList.value
  if (!tiles.length) return []
  const counts = {}
  tiles.forEach(t => { const k = styleKey(t.style); counts[k] = (counts[k] || 0) + 1 })
  const showHeads = tab.value === 'all' && Object.keys(counts).length > 1
  const items = []
  let last = null
  for (const img of tiles) {
    const k = styleKey(img.style)
    if (showHeads && k !== last) {
      last = k
      items.push({ type: 'head', key: 'h-' + k, style: k, count: counts[k] })
    }
    items.push({ type: 'tile', key: 't-' + img.id, img })
  }
  return items
})

const selectedCount = computed(() => selectedIds.value.length)
function selOrder(id) { return selectedIds.value.indexOf(id) }
function isSel(id) { return selectedIds.value.includes(id) }

const previewList = computed(() => {
  if (previewId.value != null && tileList.value.some(i => i.id === previewId.value)) return tileList.value
  return sortImages(currentImages.value)
})
const previewImg = computed(() => {
  if (previewId.value == null) return null
  return previewList.value.find(i => i.id === previewId.value) || null
})
const previewIdx = computed(() => {
  if (!previewImg.value) return 0
  return previewList.value.findIndex(i => i.id === previewId.value) + 1
})
const previewSel = computed(() => previewId.value != null && isSel(previewId.value))
const previewKicker = computed(() => {
  const img = previewImg.value
  const c = currentChar.value
  if (!img || !c) return ''
  return c.char + ' · ' + styleKey(img.style) + ' · ' + TYPE_LABEL[typeOf(c)] + ' · ' + previewIdx.value + ' / ' + previewList.value.length
})

function imgById(id) {
  return currentImages.value.find(i => i.id === id) || null
}
function hasChar(ch) { return chars.value.some(c => c.char === ch) }

// ---------- 图片保护 ----------
// 大图水印：昵称 + 用户ID，泄露后可定位来源
const watermarkText = computed(() => {
  const u = auth.user
  if (!u) return ''
  return (u.nickname || u.name || '用户') + ' #' + (u.id ?? '')
})
// 图片签名有效期结束后会返回 403：静默重载当前字，换取一批新签名（节流避免循环）
let imgRetryAt = 0
function onImgError() {
  if (Date.now() - imgRetryAt < 8000) return
  imgRetryAt = Date.now()
  const c = currentChar.value
  if (c) loadChar(c.id)
}

// ---------- persistence ----------
function scheduleSave() {
  if (!currentChar.value) return
  saveState.value = 'saving'
  if (saveStateTimer) { clearTimeout(saveStateTimer); saveStateTimer = null }
  if (saveTimer) clearTimeout(saveTimer)
  saveTimer = setTimeout(() => { saveTimer = null; doSave() }, 450)
}

function flushSave() {
  if (saveTimer) {
    clearTimeout(saveTimer)
    saveTimer = null
    return doSave()
  }
  return Promise.resolve()
}

async function doSave(opts = {}) {
  const c = currentChar.value
  if (!c) return
  const valid = new Set(currentImages.value.map(i => i.id))
  const ids = selectedIds.value.filter(id => valid.has(id))
  const skipNone = opts.skipNone === true && ids.length === 0
  try {
    const durationMs = Math.max(0, Date.now() - charOpenedAt)
    const { data: d } = await api.post(`/api/task/char/${c.id}/submit`, { selectedIds: ids, skipNone, durationMs })
    if (d && d.progress) progress.value = d.progress
    patchChar(c.id, skipNone ? 'skipped_none' : (ids.length ? 'done' : 'pending'), ids.length)
    saveState.value = 'saving'
    if (saveStateTimer) clearTimeout(saveStateTimer)
    saveStateTimer = setTimeout(() => { saveState.value = 'idle' }, 620)
  } catch (e) {
    saveState.value = 'idle'
    showToast(msg(e))
  }
}

function patchChar(id, status, count) {
  const it = chars.value.find(c => c.id === id)
  if (it) { it.status = status; it.selected_count = count }
}

function loadPref() {
  try {
    const p = JSON.parse(localStorage.getItem(LS_PREF) || '{}')
    if (p.theme === 'paper' || p.theme === 'night') theme.value = p.theme
    if (['compact', 'standard', 'large'].includes(p.density)) density.value = p.density
  } catch (e) { /* ignore */ }
}
function savePref() {
  try { localStorage.setItem(LS_PREF, JSON.stringify({ theme: theme.value, density: density.value })) } catch (e) { /* ignore */ }
}

// ---------- data flow ----------
async function boot() {
  try {
    const { data: d } = await api.get('/api/task/chars')
    chars.value = d.items || []
    progress.value = d.progress || null
    if (!chars.value.length) { finished.value = true; return }
    const firstWithImage = chars.value.find(c => statusOf(c) === 'pending' && Number(c.image_count || 0) > 0)
    if (firstWithImage) await loadChar(firstWithImage.id)
    else { data.value = { done: true, char: null, images: [], selectedIds: [] }; selectedIds.value = []; finished.value = true }
  } catch (e) {
    showToast(msg(e))
  }
}

async function loadChar(id) {
  if (!id) return
  await flushSave()
  const seq = ++loadSeq
  try {
    const { data: d } = await api.get('/api/task/char/' + id)
    if (seq !== loadSeq) return
    data.value = d
    selectedIds.value = d.selectedIds || []
    finished.value = false
    rovingId.value = null
    charOpenedAt = Date.now()
    const styles = new Set((d.images || []).map(i => styleKey(i.style)))
    if (tab.value !== 'all' && !styles.has(tab.value)) tab.value = 'all'
    if (stageEl.value) stageEl.value.scrollTop = 0
    const c = chars.value.find(x => x.id === id)
    if (c) announce('当前字「' + c.char + '」，候选 ' + (d.images || []).length + ' 张')
  } catch (e) {
    showToast(msg(e))
  }
}

function goChar(c) {
  if (!c) return
  loadChar(c.id)
  toggleRail(false)
}
function revisit() {
  finished.value = false
  if (!chars.value.length) return
  const first = chars.value.find(c => statusOf(c) === 'pending' && Number(c.image_count || 0) > 0) || chars.value[0]
  loadChar(first.id)
}
function goVariant(ch) {
  const hit = chars.value.find(c => c.char === ch)
  if (hit) goChar(hit)
}

// ---------- selection ----------
function pushUndo() {
  const c = currentChar.value
  if (!c) return
  const item = chars.value.find(x => x.id === c.id)
  undoStack.value.push({ id: c.id, ids: selectedIds.value.slice(), status: item ? item.status : 'pending' })
  if (undoStack.value.length > 60) undoStack.value.shift()
}

function toggle(id) {
  if (!currentChar.value) return
  pushUndo()
  const i = selectedIds.value.indexOf(id)
  if (i >= 0) selectedIds.value.splice(i, 1)
  else selectedIds.value.push(id)
  rovingId.value = id
  const n = selectedIds.value.length
  patchChar(currentChar.value.id, n ? 'done' : 'pending', n)
  scheduleSave()
  announce(selectedIds.value.includes(id) ? '已选第 ' + (selectedIds.value.indexOf(id) + 1) + ' 张' : '已取消选择')
}

async function undo() {
  const last = undoStack.value.pop()
  if (!last) return
  if (!currentChar.value || currentChar.value.id !== last.id) {
    await loadChar(last.id)
  }
  selectedIds.value = last.ids.slice()
  const n = selectedIds.value.length
  const keepSkip = n === 0 && last.status === 'skipped_none'
  patchChar(last.id, keepSkip ? 'skipped_none' : (n ? 'done' : 'pending'), n)
  if (saveTimer) { clearTimeout(saveTimer); saveTimer = null }
  await doSave({ skipNone: keepSkip })
  showToast('已撤销上一步')
}

function nextPending(fromId) {
  const list = chars.value
  if (!list.length) return null
  const start = list.findIndex(c => c.id === fromId)
  const n = list.length
  for (let k = 1; k <= n; k++) {
    const c = list[(start + k) % n]
    if (statusOf(c) === 'pending' && Number(c.image_count || 0) > 0) return c
  }
  return null
}

function goNext() {
  const nx = nextPending(currentChar.value ? currentChar.value.id : null)
  if (nx) { loadChar(nx.id); return }
  data.value = { done: true, char: null, images: [], selectedIds: [] }
  selectedIds.value = []
  finished.value = true
  announce('这批字都过了一遍')
}

async function confirmAndNext() {
  const c = currentChar.value
  if (!c) return
  if (!currentImages.value.length) { await markNone(); return }
  await flushSave()
  const item = chars.value.find(x => x.id === c.id)
  if (selectedIds.value.length) patchChar(c.id, 'done', selectedIds.value.length)
  else if (statusOf(item) !== 'skip') { showToast('还没有选，先点一张，或点「本字无好看」'); return }
  goNext()
}

async function markNone() {
  const c = currentChar.value
  if (!c) return
  pushUndo()
  selectedIds.value = []
  if (saveTimer) { clearTimeout(saveTimer); saveTimer = null }
  patchChar(c.id, 'skipped_none', 0)
  await doSave({ skipNone: true })
  onlySel.value = false
  goNext()
}

function jumpNext() {
  const nx = nextPending(currentChar.value ? currentChar.value.id : null)
  if (nx) loadChar(nx.id)
  else { data.value = { done: true, char: null, images: [], selectedIds: [] }; selectedIds.value = []; finished.value = true }
}

function stepChar(dir) {
  const c = currentChar.value
  if (!c) return
  const i = chars.value.findIndex(x => x.id === c.id)
  const j = (i + dir + chars.value.length) % chars.value.length
  loadChar(chars.value[j].id)
}

// ---------- rail / theme / density ----------
function toggleRail(force) {
  railOpen.value = force != null ? force : !railOpen.value
}
function toggleTheme() {
  theme.value = theme.value === 'night' ? 'paper' : 'night'
  savePref()
}
function setDensity(v) {
  density.value = v
  savePref()
}
function clearQuery() { query.value = '' }

// ---------- preview ----------
function openPreview(id) {
  if (!imgById(id)) return
  previewId.value = id
  previewOpen.value = true
  nextTick(() => {
    const dlg = previewDialog.value
    if (dlg && !dlg.open) dlg.showModal()
  })
}
function closePreview() {
  const dlg = previewDialog.value
  if (dlg && dlg.open) dlg.close()
  previewOpen.value = false
}
function stepPreview(d) {
  const list = previewList.value
  if (!list.length) return
  let i = list.findIndex(t => t.id === previewId.value)
  if (i < 0) i = 0
  i = (i + d + list.length) % list.length
  previewId.value = list[i].id
}
function togglePreviewSelection() {
  if (previewId.value == null) return
  toggle(previewId.value)
}

// ---------- dialogs ----------
function openKeys() {
  keysOpen.value = true
  nextTick(() => { const d = keysDialog.value; if (d && !d.open) d.showModal() })
}
function closeKeys() {
  const d = keysDialog.value
  if (d && d.open) d.close()
  keysOpen.value = false
}
function openLogout() {
  logoutOpen.value = true
  nextTick(() => { const d = logoutDialog.value; if (d && !d.open) d.showModal() })
}
function closeLogout() {
  const d = logoutDialog.value
  if (d && d.open) d.close()
  logoutOpen.value = false
}
async function confirmLogout() {
  await flushSave()
  closeLogout()
  await auth.logout()
  router.push('/login')
}

// ---------- roving tile focus ----------
function tileBtns() {
  if (!tilegridRef.value) return []
  return Array.from(tilegridRef.value.querySelectorAll('.tile-hit'))
}
function columns() {
  const btns = tileBtns()
  if (!btns.length) return 1
  const top = btns[0].getBoundingClientRect().top
  let n = 1
  for (let i = 1; i < btns.length; i++) {
    if (Math.abs(btns[i].getBoundingClientRect().top - top) < 2) n++
    else break
  }
  return n
}
function focusTile(id) {
  const el = tilegridRef.value && tilegridRef.value.querySelector('.tile-hit[data-id="' + id + '"]')
  if (!el) return
  tileBtns().forEach(b => { b.tabIndex = -1 })
  el.tabIndex = 0
  el.focus({ preventScroll: true })
  el.scrollIntoView({ block: 'nearest' })
  rovingId.value = id
}
function moveFocus(delta, vertical) {
  const list = tileBtns()
  if (!list.length) return
  const active = document.activeElement && document.activeElement.closest ? document.activeElement.closest('.tile-hit') : null
  let i = active ? list.indexOf(active) : -1
  if (i < 0) i = 0
  else if (vertical) i = Math.max(0, Math.min(list.length - 1, i + delta * columns()))
  else i = Math.max(0, Math.min(list.length - 1, i + delta))
  focusTile(list[i].dataset.id)
}

// keep roving target valid whenever the visible tile set changes
watch(tileList, (list) => {
  if (!list.length) { rovingId.value = null; return }
  if (!list.some(i => i.id === rovingId.value)) rovingId.value = list[0].id
})

// ---------- keyboard ----------
function onKeydown(e) {
  const t = e.target
  const typing = t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)

  if (previewOpen.value) {
    if (e.key === 'ArrowLeft') { e.preventDefault(); stepPreview(-1) }
    else if (e.key === 'ArrowRight') { e.preventDefault(); stepPreview(1) }
    else if (e.key === ' ' || e.key === 'Spacebar') { e.preventDefault(); if (previewId.value != null) toggle(previewId.value) }
    else if (e.key === 'Escape') { e.preventDefault(); closePreview() }
    return
  }
  if (feedbackOpen.value || keysOpen.value || logoutOpen.value) return

  if (typing) {
    if (e.key === 'Escape' && t === searchInput.value) { query.value = '' }
    return
  }
  if (e.metaKey || e.ctrlKey) {
    if ((e.key === 'z' || e.key === 'Z') && !e.shiftKey) { e.preventDefault(); undo() }
    return
  }

  const inButton = t && t.closest ? t.closest('button, a, [role="button"]') : null
  const onTile = t && t.closest ? t.closest('.tile-hit') : null

  if (e.key === '/') { e.preventDefault(); if (window.innerWidth <= 1024) railOpen.value = true; if (searchInput.value) { searchInput.value.focus(); searchInput.value.select() } return }
  if (e.key === '?') { e.preventDefault(); openKeys(); return }
  if (e.key === 'f' || e.key === 'F') { e.preventDefault(); toggleRail(); return }
  if (e.key === 'n' || e.key === 'N') { e.preventDefault(); markNone(); return }
  if (e.key === 'z' || e.key === 'Z') {
    if (rovingId.value) { e.preventDefault(); openPreview(rovingId.value) }
    return
  }
  if (e.key === 'Enter') {
    if (inButton && !onTile) return
    e.preventDefault()
    confirmAndNext()
    return
  }
  if (e.key === ' ' || e.key === 'Spacebar') {
    if (onTile) { e.preventDefault(); toggle(onTile.dataset.id); focusTile(onTile.dataset.id) }
    return
  }
  if (e.key === 'ArrowLeft' || e.key === 'ArrowRight' || e.key === 'ArrowUp' || e.key === 'ArrowDown') {
    if (inButton && !onTile) return
    if (e.altKey) return
    if (!tileBtns().length) return
    e.preventDefault()
    const vertical = e.key === 'ArrowUp' || e.key === 'ArrowDown'
    moveFocus((e.key === 'ArrowLeft' || e.key === 'ArrowUp') ? -1 : 1, vertical)
  }
}

// ---------- lifecycle ----------
onMounted(() => {
  loadPref()
  window.addEventListener('keydown', onKeydown)
  boot()
  checkForUpdate()
})
onUnmounted(() => {
  window.removeEventListener('keydown', onKeydown)
  if (saveTimer) { clearTimeout(saveTimer); saveTimer = null }
  if (saveStateTimer) clearTimeout(saveStateTimer)
  if (toastTimer) clearTimeout(toastTimer)
})
</script>

<template>
<div class="pick-root" :data-theme="theme" :data-density="density">
  <div class="app" id="app" :data-rail="railOpen ? 'open' : 'closed'">

    <header class="bar">
      <div class="bar-main">
        <div class="brand">
          <span class="brand-mark" aria-hidden="true">字</span>
          <span class="brand-name">古字真迹</span>
        </div>

        <button class="rail-toggle" type="button" data-act="toggle-rail" aria-controls="rail" :aria-expanded="railOpen ? 'true' : 'false'" title="展开／收起字表（F）" @click="toggleRail()">
          <svg class="od-icon" viewBox="0 0 16 16" fill="none" aria-hidden="true">
            <rect x="1.6" y="2.6" width="12.8" height="10.8" rx="1.4" stroke="currentColor" stroke-width="1.2"/>
            <path d="M6 2.6v10.8" stroke="currentColor" stroke-width="1.2"/>
          </svg>
          <span class="rt-label">字表</span>
        </button>

        <div class="current" aria-live="polite">
          <span class="current-glyph">{{ currentChar ? currentChar.char : '—' }}</span>
          <span class="current-meta">
            <span class="current-line" v-if="currentChar">第 <b>{{ currentIndex }}</b> / {{ totalCount }} 字<span v-if="selectedCount"> · 已选 <b class="acc">{{ selectedCount }}</b></span></span>
            <span class="current-line" v-else>字表为空</span>
            <span class="current-sub" v-if="currentChar">
              <span class="pill">{{ TYPE_LABEL[typeOf(currentChar)] }}</span>
              <template v-if="headerVariants.length">
                <span class="vsep" aria-hidden="true">→</span>
                <template v-for="v in headerVariants" :key="v">
                  <button v-if="hasChar(v)" class="vjump" type="button" :title="'查看「' + v + '」'" @click="goVariant(v)">{{ v }}</button>
                  <span v-else class="vmissing" :title="'字表未收录「' + v + '」'">{{ v }}</span>
                </template>
              </template>
            </span>
          </span>
        </div>

        <div class="progress" title="本批字帖完成进度">
          <span class="meter" aria-hidden="true"><span :style="{ width: meterWidth }"></span></span>
          <span class="meter-text"><span class="mtl">已完成 </span><b>{{ resolvedCount }}</b> / {{ totalCount }}</span>
        </div>

        <div class="bar-right">
          <span class="save" :data-state="saveState" title="改动会自动保存"><i aria-hidden="true"></i><span>{{ saveState === 'saving' ? '保存中' : '已保存' }}</span></span>
          <div class="tools" role="group" aria-label="界面选项">
            <button class="icon-btn" type="button" :aria-pressed="theme === 'paper'" :title="theme === 'night' ? '切换到纸白（浅色）' : '切换到灯下（深色）'" :aria-label="theme === 'night' ? '切换到纸白（浅色）' : '切换到灯下（深色）'" @click="toggleTheme()">
              <svg v-if="theme === 'night'" class="od-icon" viewBox="0 0 16 16" fill="none" aria-hidden="true"><circle cx="8" cy="8" r="3.1" stroke="currentColor" stroke-width="1.2"/><path d="M8 1.6v1.3M8 13.1v1.3M1.6 8h1.3M13.1 8h1.3M3.5 3.5l.9.9M11.6 11.6l.9.9M12.5 3.5l-.9.9M4.4 11.6l-.9.9" stroke="currentColor" stroke-width="1.2" stroke-linecap="round"/></svg>
              <svg v-else class="od-icon" viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M13.2 9.6A5.6 5.6 0 0 1 6.4 2.8a5.6 5.6 0 1 0 6.8 6.8Z" stroke="currentColor" stroke-width="1.2" stroke-linejoin="round"/></svg>
            </button>
            <button class="icon-btn" type="button" data-act="keys" title="键盘操作（?）" aria-label="键盘操作" @click="openKeys()">
              <svg class="od-icon" viewBox="0 0 16 16" fill="none" aria-hidden="true"><rect x="1.4" y="4.4" width="13.2" height="7.2" rx="1.6" stroke="currentColor" stroke-width="1.2"/><path d="M4.4 6.9h.01M6.8 6.9h.01M9.2 6.9h.01M11.6 6.9h.01M5.2 9.2h5.6" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/></svg>
            </button>
          </div>
          <div class="user">
            <span class="avatar" aria-hidden="true">我</span>
            <span class="user-name">{{ auth.user?.nickname || '游客' }}</span>
            <button class="logout" type="button" data-act="logout" title="退出登录" @click="openLogout()">
              <svg class="od-icon" viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M6.6 2.6H3.9a1 1 0 0 0-1 1v8.8a1 1 0 0 0 1 1h2.7M10.4 11l3-3-3-3M13.4 8H6.4" stroke="currentColor" stroke-width="1.25" stroke-linecap="round" stroke-linejoin="round"/></svg>
              <span class="lo-label">退出</span>
            </button>
          </div>
        </div>
      </div>

      <div class="bar-sub">
        <div class="sub-scroll">
          <div class="seg" id="styleTabs" role="group" aria-label="按书体筛选候选">
            <button v-for="t in styleTabs" :key="t.value" type="button" :aria-pressed="tab === t.value" @click="tab = t.value; onlySel = false">{{ t.label }}<span class="n">{{ t.count }}</span></button>
          </div>
        </div>
        <div class="sub-right">
          <button class="sub-btn" type="button" :aria-pressed="onlySel" @click="onlySel = !onlySel">只看已选</button>
          <button class="sub-btn" type="button" :disabled="undoStack.length === 0" title="撤销上一步（Ctrl+Z）" @click="undo()">撤销</button>
          <span class="sub-sep" aria-hidden="true"></span>
          <div class="seg" role="group" aria-label="候选图卡大小">
            <button v-for="d in DENSITIES" :key="d.value" type="button" :aria-pressed="density === d.value" @click="setDensity(d.value)">{{ d.label }}</button>
          </div>
        </div>
      </div>
    </header>

    <div v-if="updateInfo && updateInfo.updateAvailable && !updateDismissed" class="update-banner" role="status" aria-live="polite">
      <div class="update-banner-main">
        <b>发现新版本 {{ updateInfo.latest?.version }}</b>
        <span class="muted">当前 {{ updateInfo.current || CLIENT_APP.version }}<template v-if="updateInfo.latest?.channel && updateInfo.latest.channel !== 'stable'"> · {{ updateInfo.latest.channel }}</template></span>
        <span v-if="updateInfo.forceUpdate" class="pill warn">建议立即更新</span>
      </div>
      <div class="update-banner-actions">
        <a v-if="updateInfo.latest?.download_url" class="btn btn-primary btn-sm" :href="updateInfo.latest.download_url" target="_blank" rel="noopener noreferrer">立即更新</a>
        <button v-if="!updateInfo.forceUpdate" class="btn btn-ghost btn-sm" type="button" @click="dismissUpdate">稍后</button>
      </div>
    </div>

    <div class="work">
      <aside class="rail" id="rail" aria-label="字表">
        <div class="rail-head">
          <div class="rail-title">
            <h2>字 表</h2>
            <span>{{ railCountText }}</span>
          </div>
          <div class="search">
            <input ref="searchInput" id="search" v-model="query" type="search" placeholder="搜索字…" autocomplete="off" spellcheck="false" aria-label="搜索字，可输入简体或繁体">
            <kbd>/</kbd>
          </div>
          <div class="chips" role="group" aria-label="按字形筛选">
            <button v-for="f in SCRIPT_FILTERS" :key="f.value" class="chip" type="button" :aria-pressed="scriptFilter === f.value" @click="scriptFilter = f.value">{{ f.label }}</button>
          </div>
          <div class="chips" role="group" aria-label="按选择状态筛选">
            <button v-for="f in STATUS_FILTERS" :key="f.value" class="chip" type="button" :aria-pressed="statusFilter === f.value" @click="statusFilter = f.value">{{ f.label }}</button>
          </div>
        </div>
        <div class="rail-scroll">
          <div class="chargrid" role="listbox" aria-label="字表列表">
            <button v-for="c in filteredChars" :key="c.id" type="button" class="cell" role="option" :data-id="c.id" :data-status="statusOf(c)" :aria-selected="currentChar?.id === c.id" :aria-current="currentChar?.id === c.id ? 'true' : 'false'" :aria-label="c.char + '，' + TYPE_LABEL[typeOf(c)] + '，' + (cellCount(c) ? '已选 ' + cellCount(c) + ' 张' : STATUS_LABEL[statusOf(c)])" @click="goChar(c)">
              <span v-if="TYPE_TAG[typeOf(c)]" class="sr-only">{{ TYPE_TAG[typeOf(c)] }}</span>{{ c.char }}
              <b v-if="cellCount(c)" class="cell-n" aria-hidden="true">{{ cellCount(c) }}</b>
              <i v-else aria-hidden="true"></i>
            </button>
            <p v-if="!filteredChars.length" class="rail-empty">没有匹配的字。<br>试试清空搜索或换一个筛选条件。</p>
          </div>
        </div>
        <div class="legend">
          <span><b class="legend-n" aria-hidden="true">3</b>已选张数</span>
          <span><i class="skip" aria-hidden="true"></i>无好看</span>
          <span><i aria-hidden="true"></i>未选</span>
          <span class="legend-count">已选 <b>{{ doneCharCount }}</b> 字</span>
        </div>
      </aside>

      <main class="stage" id="stage" ref="stageEl">
        <!-- 完成态 -->
        <div v-if="finished" class="state">
          <div class="state-mark" aria-hidden="true">完</div>
          <h2>这批字都过了一遍</h2>
          <p>字表共 {{ totalCount }} 字。想复核可以在字表里点回任意一个字，已选结果都还在。</p>
          <div class="state-stats">
            <div><b>{{ doneCharCount }}</b><span>已选字</span></div>
            <div><b>{{ skipCharCount }}</b><span>无好看</span></div>
            <div><b>{{ totalCount }}</b><span>字表总数</span></div>
          </div>
          <div class="state-actions">
            <button class="btn btn-primary" type="button" @click="revisit()">回到第一个字</button>
            <button class="btn btn-ghost" type="button" @click="toggleRail(true)">打开字表</button>
          </div>
        </div>

        <!-- 无候选 -->
        <div v-else-if="!currentChar || !currentImages.length" class="state">
          <div class="state-mark" aria-hidden="true">{{ currentChar ? currentChar.char : '—' }}</div>
          <h2>本字暂无候选图片</h2>
          <p>{{ currentChar ? '字表里有「' + currentChar.char + '」，但这一批调研还没有接入它的候选字帖。' : '字表是空的，没有可挑选的字。' }}</p>
          <div class="state-actions">
            <button class="btn btn-primary" type="button" @click="jumpNext()">跳到下一个未选字</button>
            <button class="btn btn-ghost" type="button" @click="toggleRail(true)">打开字表</button>
          </div>
        </div>

        <!-- 筛选后为空 -->
        <div v-else-if="!tileList.length" class="state">
          <div class="state-mark" aria-hidden="true">{{ currentChar.char }}</div>
          <h2>{{ onlySel ? '这个字还没选' : '该筛选下没有候选' }}</h2>
          <p v-if="onlySel">「{{ currentChar.char }}」目前一张都没选，取消「只看已选」就能看到全部 {{ currentImages.length }} 张候选。</p>
          <p v-else>换一个书体标签，或回到「全部」看看。</p>
          <div class="state-actions">
            <button v-if="onlySel" class="btn btn-primary" type="button" @click="onlySel = false">取消只看已选</button>
            <button v-else class="btn btn-primary" type="button" @click="tab = 'all'">回到全部</button>
          </div>
        </div>

        <!-- 候选网格 -->
        <div v-else class="grid" id="grid" ref="tilegridRef" role="group" aria-label="候选字帖">
          <template v-for="item in stageItems" :key="item.key">
            <div v-if="item.type === 'head'" class="sechead" aria-hidden="true"><b>{{ item.style }}</b><span class="n">{{ item.count }} 张</span></div>
            <article v-else class="tile" :data-id="item.img.id" :data-selected="isSel(item.img.id) ? 'true' : 'false'">
              <button class="tile-hit" type="button" :data-id="item.img.id" :tabindex="rovingId === item.img.id ? 0 : -1" :aria-pressed="isSel(item.img.id) ? 'true' : 'false'" :aria-label="currentChar.char + ' ' + styleKey(item.img.style) + ' ' + item.img.author + ' ' + (item.img.dynasty || '') + '，' + (isSel(item.img.id) ? '已选第 ' + (selOrder(item.img.id) + 1) + ' 张' : '未选')" @click="toggle(item.img.id)">
                <span class="plate"><img :src="item.img.url" :alt="currentChar.char + ' · ' + styleKey(item.img.style) + ' · ' + item.img.author" loading="lazy" decoding="async" draggable="false" @error="onImgError"></span>
                <span class="tmeta"><span class="tname">{{ item.img.author }}</span><span class="tsub">{{ styleKey(item.img.style) }} · {{ item.img.dynasty || '不详' }}</span></span>
              </button>
              <span v-if="isSel(item.img.id)" class="order" aria-hidden="true">{{ selOrder(item.img.id) + 1 }}</span>
              <button class="tzoom" type="button" tabindex="-1" :aria-label="'放大查看这张'" @click.stop="openPreview(item.img.id)">
                <svg class="od-icon" viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M6 2.6H2.6V6M10 13.4h3.4V10M13.4 6V2.6H10M2.6 10v3.4H6" stroke="currentColor" stroke-width="1.3"/></svg>
              </button>
            </article>
          </template>
        </div>
      </main>
    </div>

    <footer class="dock">
      <div class="picks">
        <span class="picks-label">本字已选 <b>{{ selectedCount }}</b> 张</span>
        <router-link class="legal-link" to="/terms" target="_blank" rel="noopener" title="版权声明与使用条款">版权条款</router-link>
        <div class="picks-list">
          <span v-if="!selectedIds.length" class="picks-empty">{{ currentChar && currentImages.length ? '点图卡选择，可多选' : '这个字没有候选' }}</span>
          <span v-for="(id, i) in selectedIds" :key="id" class="pick">
            <button class="pick-open" type="button" :aria-label="'查看第 ' + (i + 1) + ' 张，' + ((imgById(id) || {}).author || '')" @click="openPreview(id)">
              <img :src="(imgById(id) || {}).url" alt="" draggable="false" @error="onImgError">
            </button>
            <span class="pick-n" aria-hidden="true">{{ i + 1 }}</span>
            <button class="pick-x" type="button" :aria-label="'移除第 ' + (i + 1) + ' 张'" @click="toggle(id)">×</button>
          </span>
        </div>
      </div>
      <div class="dock-actions">
        <button class="btn btn-ghost optional" type="button" title="上一个字" @click="stepChar(-1)">上一字</button>
        <button class="btn btn-ghost optional" type="button" title="下一个字" @click="stepChar(1)">下一字</button>
        <button class="btn btn-quiet" type="button" :disabled="finished || !currentChar" @click="markNone()">本字无好看 <kbd>N</kbd></button>
        <button class="btn btn-primary" type="button" :disabled="finished || !currentChar" @click="confirmAndNext()">确认并下一字 <kbd>↵</kbd></button>
      </div>
    </footer>
  </div>

  <div class="scrim" :hidden="!railOpen" @click="toggleRail(false)"></div>

  <dialog class="pv" ref="previewDialog" aria-label="查看大图" @close="previewOpen = false" @cancel.prevent="closePreview()">
    <div class="pv-head">
      <div>
        <p class="pv-kicker">{{ previewKicker }}</p>
        <h2 class="pv-title">{{ previewImg?.author || '—' }}<span v-if="previewImg?.dynasty">{{ previewImg.dynasty }}</span></h2>
      </div>
      <button class="icon-btn" type="button" aria-label="关闭大图" @click="closePreview()">✕</button>
    </div>
    <div class="pv-body">
      <button class="pv-nav" type="button" aria-label="上一张" @click="stepPreview(-1)">‹</button>
      <div class="pv-stage" @contextmenu.prevent>
        <img :src="previewImg?.url" :alt="previewImg?.author || ''" draggable="false" @error="onImgError">
        <div v-if="watermarkText" class="pv-wm" aria-hidden="true">
          <span v-for="n in 80" :key="n">{{ watermarkText }}</span>
        </div>
      </div>
      <button class="pv-nav" type="button" aria-label="下一张" @click="stepPreview(1)">›</button>
    </div>
    <div class="pv-foot">
      <dl class="pv-meta">
        <div><dt>字名</dt><dd>{{ currentChar?.char || '—' }}</dd></div>
        <div><dt>人名</dt><dd>{{ previewImg?.author || '—' }}</dd></div>
        <div><dt>朝代</dt><dd>{{ previewImg?.dynasty || '不详' }}</dd></div>
        <div><dt>出处</dt><dd class="src" :title="previewImg?.source_title">{{ previewImg?.source_title || '—' }}</dd></div>
      </dl>
      <button class="btn btn-quiet pv-toggle" type="button" :aria-pressed="previewSel" @click="togglePreviewSelection()">{{ previewSel ? '已选第 ' + previewIdx + ' 张 · 取消' : '选中这张' }}</button>
    </div>
  </dialog>

  <dialog class="keys" ref="keysDialog" aria-label="键盘操作" @close="keysOpen = false" @cancel.prevent="closeKeys()">
    <div class="dlg-head">
      <h2>键盘操作</h2>
      <button class="icon-btn" type="button" aria-label="关闭" @click="closeKeys()">✕</button>
    </div>
    <div class="keys-body">
      <div class="keyrow"><span>在图卡间移动</span><span><kbd>←</kbd><kbd>→</kbd><kbd>↑</kbd><kbd>↓</kbd></span></div>
      <div class="keyrow"><span>选中／取消</span><span><kbd>Space</kbd></span></div>
      <div class="keyrow"><span>确认并下一字</span><span><kbd>Enter</kbd></span></div>
      <div class="keyrow"><span>本字无好看</span><span><kbd>N</kbd></span></div>
      <div class="keyrow"><span>放大当前图卡</span><span><kbd>Z</kbd></span></div>
      <div class="keyrow"><span>撤销上一步</span><span><kbd>Ctrl</kbd><kbd>Z</kbd></span></div>
      <div class="keyrow"><span>搜索字</span><span><kbd>/</kbd></span></div>
      <div class="keyrow"><span>收起／展开字表</span><span><kbd>F</kbd></span></div>
      <div class="keyrow"><span>大图里上一张／下一张</span><span><kbd>←</kbd><kbd>→</kbd></span></div>
      <div class="keyrow"><span>关闭弹层</span><span><kbd>Esc</kbd></span></div>
    </div>
  </dialog>

  <dialog class="confirm" ref="logoutDialog" aria-labelledby="logoutTitle" @close="logoutOpen = false" @cancel.prevent="closeLogout()">
    <div class="confirm-body">
      <h2 id="logoutTitle">退出登录</h2>
      <p>退出后需要重新输入昵称和密码，当前选择会自动保存。</p>
    </div>
    <div class="confirm-foot">
      <button class="btn btn-quiet" type="button" @click="closeLogout()">取消</button>
      <button class="btn btn-primary" type="button" @click="confirmLogout()">退出登录</button>
    </div>
  </dialog>

  <dialog class="dlg" ref="feedbackDialog" aria-labelledby="feedbackTitle" @close="feedbackOpen=false" @cancel.prevent="closeFeedback()">
    <div class="dlg-head">
      <div>
        <p class="dlg-kicker">反馈</p>
        <h2 class="dlg-title" id="feedbackTitle">问题反馈 / 建议</h2>
      </div>
      <button class="close" type="button" aria-label="关闭" @click="closeFeedback()">
        <svg class="od-icon" viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M4 4l8 8M12 4 4 12" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/></svg>
      </button>
    </div>
    <div class="dlg-body">
      <div class="feedback-form">
        <label class="field"><span>类型</span>
          <select v-model="feedbackForm.type">
            <option value="bug">问题/故障</option>
            <option value="suggestion">建议</option>
            <option value="content">内容/字库</option>
            <option value="other">其他</option>
          </select>
        </label>
        <label class="field"><span>标题（可选）</span><input v-model="feedbackForm.title" maxlength="120" placeholder="一句话概括"></label>
        <label class="field"><span>详细描述</span><textarea v-model="feedbackForm.content" rows="4" maxlength="4000" placeholder="请描述遇到的问题、操作步骤或建议"></textarea></label>
        <label class="field"><span>联系方式（可选）</span><input v-model="feedbackForm.contact" maxlength="120" placeholder="邮箱/微信/手机号，便于回复"></label>
        <div class="feedback-actions">
          <span class="muted">版本 {{ CLIENT_APP.version }}</span>
          <button class="btn btn-primary" type="button" :disabled="feedbackSubmitting" @click="submitFeedback">{{ feedbackSubmitting ? '提交中…' : '提交反馈' }}</button>
        </div>
      </div>
      <div class="feedback-history">
        <div class="feedback-history-head"><b>我的反馈</b><span class="muted" v-if="myFeedback.loading">加载中…</span></div>
        <p v-if="myFeedback.error" class="muted">{{ myFeedback.error }}</p>
        <p v-else-if="!myFeedback.loading && !myFeedback.items.length" class="muted">暂无反馈记录。</p>
        <div v-for="f in myFeedback.items" :key="f.id" class="feedback-item">
          <div class="feedback-item-head">
            <span class="pill">{{ f.status || 'open' }}</span>
            <span class="muted">{{ (f.created_at || '').replace('T',' ').slice(0,16) }}</span>
          </div>
          <div class="feedback-item-title">{{ f.title || (f.type || '反馈') }}</div>
          <div class="feedback-item-content">{{ f.content }}</div>
          <div v-if="f.admin_reply" class="feedback-reply"><b>管理员回复：</b>{{ f.admin_reply }}</div>
        </div>
      </div>
    </div>
  </dialog>

  <div class="toast" role="status" aria-live="polite" :data-show="toastMsg ? 'true' : 'false'">{{ toastMsg }}</div>
  <p class="sr-only" role="status" aria-live="polite">{{ liveMsg }}</p>
</div>
</template>

<style scoped>
/* update banner + feedback (minimal, inherits existing tokens) */
.update-banner{display:flex;align-items:center;justify-content:space-between;gap:12px;margin:10px 16px 0;padding:10px 14px;border:1px solid var(--line,#d9d2c6);background:var(--paper,#f7f3ea);border-radius:10px;color:var(--ink,#2a2520);flex-wrap:wrap}
.update-banner-main{display:flex;align-items:center;gap:10px;flex-wrap:wrap}
.update-banner-actions{display:flex;gap:8px;align-items:center}
.feedback-form{display:grid;gap:10px;margin-bottom:14px}
.feedback-form .field{display:grid;gap:4px}
.feedback-form input,.feedback-form select,.feedback-form textarea{width:100%;padding:8px 10px;border:1px solid var(--line,#d9d2c6);border-radius:8px;background:transparent;color:inherit;font:inherit}
.feedback-actions{display:flex;justify-content:space-between;align-items:center;gap:10px}
.feedback-history{border-top:1px solid var(--line,#d9d2c6);padding-top:10px;display:grid;gap:8px;max-height:260px;overflow:auto}
.feedback-history-head{display:flex;justify-content:space-between;align-items:center}
.feedback-item{padding:8px 0;border-bottom:1px dashed var(--line,#d9d2c6)}
.feedback-item:last-child{border-bottom:none}
.feedback-item-head{display:flex;gap:8px;align-items:center;font-size:12px}
.feedback-item-title{font-weight:600;margin:4px 0}
.feedback-item-content{font-size:13px;white-space:pre-wrap}
.feedback-reply{margin-top:6px;font-size:12px;padding:6px 8px;border-left:2px solid #b85c3c;background:rgba(184,92,60,.06)}

/* ============================================================
   选字端 · 灯下帖
   深色工作壳 + 中性纸色字帖 + 单一朱砂强调色
   ============================================================ */
.pick-root {
  color-scheme: dark;
  --bg: #131216;
  --panel: #1a191e;
  --panel-2: #211f26;
  --plate: #d8d1c1;
  --line: #2e2b34;
  --line-2: #3d3945;
  --ink: #ebe5d9;
  --ink-2: #ada69a;
  --ink-3: #8b8478;
  --accent: #e08063;
  --accent-ink: #ef9c83;
  --accent-soft: rgba(224, 128, 99, .14);
  --on-accent: #1c1410;
  --shadow: 0 18px 48px rgba(0, 0, 0, .55);

  --sans: "Noto Sans SC", "Source Han Sans SC", "PingFang SC", "Microsoft YaHei", system-ui, -apple-system, sans-serif;
  --serif: "Noto Serif SC", "Source Han Serif SC", "Songti SC", "STSong", "SimSun", serif;
  --r: 6px;
  --r-sm: 4px;
  --tile-min: 200px;
  --pad-x: 22px;
  --rail-w: 268px;
  --bar-h: 58px;
  --sub-h: 46px;
  --dock-h: 71px;
  --plate-h: .75;

  display: block;
  height: 100vh;
  height: 100dvh;
  overflow: hidden;
  background: var(--bg);
  color: var(--ink);
  font-family: var(--sans);
  font-size: 15px;
  line-height: 1.55;
  -webkit-font-smoothing: antialiased;
  text-rendering: optimizeLegibility;
}
.pick-root[data-theme="paper"] {
  color-scheme: light;
  --bg: #e6e3dc;
  --panel: #fbfaf7;
  --panel-2: #f1eee7;
  --plate: #f7f4ec;
  --line: #d9d4c9;
  --line-2: #bdb6a8;
  --ink: #221f1a;
  --ink-2: #565046;
  --ink-3: #756e5e;
  --accent: #9c3a26;
  --accent-ink: #7e2c1b;
  --accent-soft: rgba(156, 58, 38, .10);
  --on-accent: #fff6f0;
  --shadow: 0 18px 44px rgba(49, 38, 22, .18);
}
.pick-root[data-density="compact"] { --tile-min: 152px; }
.pick-root[data-density="standard"] { --tile-min: 200px; }
.pick-root[data-density="large"] { --tile-min: 258px; }

.pick-root :where(h1, h2, h3, p, dl, dd, dt) { margin: 0; }
.pick-root :where(button) { font: inherit; color: inherit; background: none; border: 0; padding: 0; cursor: pointer; }
.pick-root :where(button:disabled) { cursor: default; }
.pick-root img { max-width: 100%; }
/* 图片保护（心理威慑层）：不可拖拽、不可长按保存、不可选中 */
.pick-root img {
  -webkit-user-drag: none;
  user-select: none;
  -webkit-user-select: none;
  -webkit-touch-callout: none;
  pointer-events: none;
}
.pick-root kbd {
  font-family: var(--sans);
  font-size: 11px;
  line-height: 1;
  padding: 3px 5px;
  border: 1px solid currentColor;
  border-radius: 3px;
  opacity: .5;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
.pick-root :focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; border-radius: 2px; }
.pick-root .sr-only {
  position: absolute; width: 1px; height: 1px; padding: 0; margin: -1px;
  overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; border: 0;
}
.pick-root .od-icon { display: inline-block; width: var(--od-icon-size, 1em); height: var(--od-icon-size, 1em); flex: none; vertical-align: middle; }

/* ============ shell ============ */
.app {
  display: grid;
  grid-template-rows: auto minmax(0, 1fr) auto;
  height: 100vh;
  height: 100dvh;
  background: var(--bg);
}

/* ============ top bar ============ */
.bar {
  position: relative;
  z-index: 30;
  display: grid;
  grid-template-rows: var(--bar-h) var(--sub-h);
  background: var(--panel);
  border-bottom: 1px solid var(--line);
  padding-top: env(safe-area-inset-top, 0px);
}
.bar-main {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 0 var(--pad-x);
  min-width: 0;
}
.brand { display: flex; align-items: center; gap: 8px; flex: none; }
.brand-mark {
  width: 30px; height: 30px;
  display: grid; place-items: center;
  font-family: var(--serif);
  font-size: 17px; line-height: 1;
  color: var(--accent);
  border: 1px solid var(--line-2);
  border-radius: 50%;
}
.brand-name { font-family: var(--sans); font-size: 13.5px; font-weight: 600; letter-spacing: .06em; white-space: nowrap; color: var(--ink-2); }

.rail-toggle {
  display: none;
  align-items: center;
  gap: 6px;
  height: 32px; padding: 0 9px;
  border: 1px solid transparent;
  border-radius: var(--r);
  font-size: 12.5px; color: var(--ink-2);
  flex: none;
}
.rail-toggle:hover { color: var(--ink); background: var(--panel-2); }
.rail-toggle .od-icon { --od-icon-size: 15px; }

.current {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
  padding-left: 12px;
  border-left: 1px solid var(--line);
  height: 40px;
}
.current-glyph {
  font-family: var(--serif);
  font-size: 31px;
  line-height: 1;
  font-weight: 500;
  white-space: nowrap;
}
.current-meta { display: grid; gap: 2px; min-width: 0; overflow: hidden; }
.current-line {
  font-size: 12px;
  color: var(--ink-3);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  font-variant-numeric: tabular-nums;
}
.current-line b { font-weight: 600; color: var(--ink-2); }
.current-line b.acc { color: var(--accent-ink); }
.current-sub { display: flex; align-items: center; gap: 5px; font-size: 12px; color: var(--ink-3); white-space: nowrap; overflow: hidden; }
.pill {
  display: inline-flex; align-items: center;
  height: 18px; padding: 0 6px;
  background: none;
  border: 1px solid var(--line-2);
  border-radius: 3px;
  font-size: 11px;
  color: var(--ink-2);
  letter-spacing: .04em;
}
.vjump {
  font-size: 13px;
  color: var(--accent-ink);
  border-bottom: 1px solid currentColor;
  line-height: 1.3;
}
.vjump:hover { color: var(--accent); }
.vmissing { color: var(--ink-3); }
.vsep { color: var(--line-2); }

.progress { display: flex; align-items: center; gap: 8px; flex: none; }
.meter {
  width: 96px; height: 3px;
  background: var(--line);
  border-radius: 2px;
  overflow: hidden;
}
.meter > span { display: block; height: 100%; width: 0; background: var(--accent); border-radius: 2px; transition: width .3s ease; }
.meter-text { font-size: 12px; color: var(--ink-3); white-space: nowrap; font-variant-numeric: tabular-nums; }
.meter-text b { color: var(--ink-2); font-weight: 600; }

.bar-right { display: flex; align-items: center; gap: 8px; margin-left: auto; flex: none; }
.save {
  display: inline-flex; align-items: center; gap: 6px;
  font-size: 12px; color: var(--ink-3);
  padding-right: 2px;
  white-space: nowrap;
}
.save i {
  width: 5px; height: 5px; border-radius: 50%;
  background: var(--ink-3);
  display: block;
  transition: background-color .2s, box-shadow .2s;
}
.save[data-state="saving"] i { background: var(--accent); box-shadow: 0 0 0 3px var(--accent-soft); }

.tools {
  display: flex; align-items: center; gap: 2px;
  padding: 2px;
  border: 1px solid var(--line);
  border-radius: var(--r);
  background: var(--panel-2);
  flex: none;
}
.tools .icon-btn { width: 32px; height: 28px; border-radius: var(--r-sm); border: 0; }
.tools .icon-btn:hover { background: var(--line); color: var(--ink); }
.tools .icon-btn[aria-pressed="true"]:hover { background: var(--accent-soft); color: var(--accent-ink); }

.icon-btn {
  width: 34px; height: 34px;
  display: grid; place-items: center;
  border-radius: var(--r);
  color: var(--ink-2);
  border: 1px solid transparent;
  font-size: 13px;
  transition: background-color .15s, color .15s, border-color .15s;
}
.icon-btn:hover { background: var(--panel-2); color: var(--ink); }
.icon-btn[aria-pressed="true"] { background: var(--accent-soft); color: var(--accent-ink); }
.icon-btn .od-icon { --od-icon-size: 16px; }

.user {
  display: flex; align-items: center; gap: 7px;
  padding-left: 10px; margin-left: 0;
  border-left: 1px solid var(--line);
  flex: none;
}
.avatar {
  width: 28px; height: 28px;
  display: grid; place-items: center;
  border-radius: 50%;
  background: var(--accent-soft);
  color: var(--accent-ink);
  font-size: 12.5px; font-weight: 600;
}
.user-name { font-size: 13px; color: var(--ink-2); white-space: nowrap; }
.logout {
  height: 28px; padding: 0 8px;
  display: inline-flex; align-items: center; gap: 5px;
  border: 1px solid var(--line-2);
  border-radius: var(--r-sm);
  font-size: 12.5px; color: var(--ink-2);
}
.logout:hover { border-color: var(--accent); color: var(--accent-ink); }
.logout .od-icon { --od-icon-size: 13px; }

/* --- sub bar --- */
.bar-sub {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 0 var(--pad-x);
  border-top: 1px solid var(--line);
  overflow: hidden;
}
.sub-scroll {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
  overflow-x: auto;
  scrollbar-width: none;
}
.sub-scroll::-webkit-scrollbar { display: none; }
.seg {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  padding: 2px;
  border: 1px solid var(--line);
  border-radius: var(--r);
  background: var(--panel-2);
  flex: none;
}
.seg button {
  height: 28px;
  padding: 0 11px;
  display: inline-flex; align-items: center; gap: 6px;
  border-radius: var(--r-sm);
  font-size: 13px;
  color: var(--ink-2);
  white-space: nowrap;
  transition: background-color .15s, color .15s;
}
.seg button:hover { color: var(--ink); }
.seg button[aria-pressed="true"] { background: var(--panel); color: var(--ink); box-shadow: 0 1px 2px rgba(0, 0, 0, .18); }
.seg .n { font-size: 11.5px; color: var(--ink-3); font-variant-numeric: tabular-nums; }
.seg button[aria-pressed="true"] .n { color: var(--accent-ink); }
.sub-right {
  display: flex; align-items: center; gap: 6px;
  margin-left: auto; flex: none;
  padding-left: 10px;
  background: var(--panel);
  box-shadow: -9px 0 10px -9px var(--panel);
}
.sub-btn {
  height: 30px; padding: 0 10px;
  display: inline-flex; align-items: center; gap: 6px;
  border: 1px solid transparent;
  border-radius: var(--r-sm);
  font-size: 13px; color: var(--ink-2);
  white-space: nowrap;
}
.sub-btn:hover { background: var(--panel-2); color: var(--ink); }
.sub-btn[aria-pressed="true"] { background: var(--accent-soft); color: var(--accent-ink); }
.sub-btn:disabled { color: var(--ink-3); opacity: .5; }
.sub-sep { width: 1px; height: 18px; background: var(--line); flex: none; }

/* ============ workspace ============ */
.work {
  display: grid;
  grid-template-columns: var(--rail-w) minmax(0, 1fr);
  min-height: 0;
}

/* --- rail --- */
.rail {
  display: grid;
  grid-template-rows: auto minmax(0, 1fr) auto;
  min-height: 0;
  background: var(--panel);
  border-right: 1px solid var(--line);
}
.rail-head { display: grid; gap: 8px; padding: 12px 12px 10px; }
.rail-title { display: flex; align-items: baseline; justify-content: space-between; gap: 8px; }
.rail-title h2 { font-size: 13px; font-weight: 600; letter-spacing: .12em; }
.rail-title span { font-size: 12px; color: var(--ink-3); font-variant-numeric: tabular-nums; }
.search { position: relative; }
.search input {
  width: 100%; height: 34px;
  padding: 0 28px 0 10px;
  border: 1px solid var(--line-2);
  border-radius: var(--r-sm);
  background: var(--panel-2);
  color: var(--ink);
  font: inherit;
  font-size: 13px;
  transition: border-color .15s, background-color .15s;
}
.search input::placeholder { color: var(--ink-3); }
.search input:focus { outline: none; border-color: var(--accent); background: var(--panel); }
.search kbd { position: absolute; right: 7px; top: 50%; transform: translateY(-50%); pointer-events: none; }
.chips { display: flex; gap: 3px; flex-wrap: wrap; }
.chip {
  height: 26px;
  padding: 0 9px;
  border: 1px solid transparent;
  border-radius: var(--r-sm);
  font-size: 12.5px;
  color: var(--ink-2);
  white-space: nowrap;
}
.chip:hover { background: var(--panel-2); color: var(--ink); }
.chip[aria-pressed="true"] { background: var(--ink); color: var(--panel); border-color: var(--ink); }
.rail-scroll { overflow-y: auto; overscroll-behavior: contain; padding: 2px 10px 12px; scrollbar-width: thin; }
.chargrid { display: grid; grid-template-columns: repeat(5, minmax(0, 1fr)); gap: 4px; }
.cell {
  position: relative;
  aspect-ratio: 1;
  display: grid;
  place-items: center;
  font-family: var(--serif);
  font-size: 21px;
  line-height: 1;
  color: var(--ink);
  background: var(--panel-2);
  border: 1px solid var(--line-2);
  border-radius: var(--r-sm);
  transition: background-color .12s, border-color .12s, color .12s;
}
.cell:hover { border-color: var(--ink-3); }
.cell[data-status="done"] { color: var(--accent-ink); }
.cell[data-status="skip"] { color: var(--ink-3); }
.cell[aria-current="true"] { border-color: var(--accent); background: var(--accent-soft); color: var(--ink); }
.cell i {
  position: absolute;
  right: 4px; bottom: 4px;
  width: 5px; height: 5px;
  border-radius: 50%;
  display: block;
}
.cell[data-status="done"] i { background: var(--accent); }
.cell[data-status="skip"] i { border: 1px solid var(--ink-3); background: transparent; }
.cell[data-status="pending"] i { display: none; }
.cell[aria-current="true"] i { background: var(--accent); }
.cell-n {
  position: absolute;
  right: 3px;
  bottom: 2px;
  font-family: var(--sans);
  font-size: 11px;
  font-weight: 600;
  line-height: 1;
  font-variant-numeric: tabular-nums;
  color: var(--accent-ink);
  pointer-events: none;
}
.rail-empty { padding: 14px 4px; font-size: 12.5px; color: var(--ink-3); line-height: 1.6; }
.legend {
  display: flex; align-items: center; gap: 11px;
  padding: 9px 12px;
  border-top: 1px solid var(--line);
  font-size: 11.5px;
  color: var(--ink-3);
}
.legend span { display: inline-flex; align-items: center; gap: 5px; white-space: nowrap; }
.legend i { width: 5px; height: 5px; border-radius: 50%; background: var(--ink-3); display: block; }
.legend i.skip { border: 1px solid var(--ink-3); background: transparent; }
.legend .legend-n { font-family: var(--sans); font-size: 11px; font-weight: 600; line-height: 1; color: var(--accent-ink); font-variant-numeric: tabular-nums; }
.legend .legend-count { margin-left: auto; color: var(--ink-2); font-variant-numeric: tabular-nums; }
.legend .legend-count b { color: var(--accent-ink); font-weight: 600; }

/* --- stage --- */
.stage { min-width: 0; min-height: 0; overflow-y: auto; overscroll-behavior: contain; scrollbar-width: thin; }
.grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(var(--tile-min), 1fr));
  gap: 14px;
  padding: 18px var(--pad-x) 28px;
  max-width: 1500px;
}
.tile { position: relative; min-width: 0; container-type: inline-size; }
.tile-hit {
  position: relative;
  display: grid;
  width: 100%;
  text-align: left;
  background: var(--panel);
  border: 1px solid var(--line);
  border-radius: var(--r);
  --ring-r: calc(var(--r) - 1px);
  overflow: hidden;
  transition: border-color .15s;
}
.tile-hit:hover { border-color: var(--line-2); }
.tile-hit::after {
  content: '';
  position: absolute;
  inset: 0;
  border: 2px solid var(--accent);
  border-radius: var(--ring-r);
  opacity: 0;
  pointer-events: none;
  transition: opacity .15s;
}
.tile[data-selected="true"] .tile-hit::after { opacity: 1; }
.plate {
  display: block;
  aspect-ratio: 4 / 3;
  padding: 22px;
  background: var(--plate);
}
.plate img { display: block; width: 100%; height: 100%; object-fit: contain; }
.tmeta { display: grid; gap: 1px; padding: 8px 11px 10px; border-top: 1px solid var(--line); }
.tname { font-size: 14px; font-weight: 500; color: var(--ink); }
.tsub { font-size: 12.5px; color: var(--ink-3); }

.sechead {
  grid-column: 1 / -1;
  display: flex;
  align-items: center;
  gap: 9px;
  margin: 10px 0 -2px;
  font-size: 13px;
  color: var(--ink-3);
}
.sechead:first-child { margin-top: 0; }
.sechead::before {
  content: '';
  width: 3px;
  height: 12px;
  border-radius: 1px;
  background: var(--accent);
}
.sechead b { font-weight: 600; letter-spacing: .04em; color: var(--ink-2); }
.sechead .n { font-variant-numeric: tabular-nums; }
.sechead::after {
  content: '';
  flex: 1;
  height: 1px;
  background: var(--line);
}
.order {
  position: absolute;
  top: 8px; left: 8px;
  min-width: 22px; height: 22px;
  padding: 0 5px;
  display: grid; place-items: center;
  border-radius: 11px;
  background: var(--accent);
  color: var(--on-accent);
  font-size: 12px; font-weight: 600;
  font-variant-numeric: tabular-nums;
  box-shadow: 0 0 0 2px var(--panel);
  pointer-events: none;
}
.tzoom {
  position: absolute;
  top: 7px; right: 8px;
  top: calc(var(--plate-h) * 100cqw - 34px);
  width: 26px; height: 26px;
  display: grid; place-items: center;
  border-radius: var(--r-sm);
  background: rgba(250, 247, 239, .82);
  border: 1px solid rgba(58, 48, 34, .16);
  color: #3a3227;
  opacity: 0;
  pointer-events: none;
  transform: translateY(3px);
  transition: opacity .15s, transform .15s, background-color .15s;
}
.tile:hover .tzoom,
.tile:has(.tile-hit:focus-visible) .tzoom {
  opacity: .7;
  pointer-events: auto;
  transform: none;
}
.tzoom:hover, .tzoom:focus-visible { opacity: 1; background: #fdfbf6; }
@media (hover: none) {
  .tzoom { opacity: .7; pointer-events: auto; transform: none; }
}
.tzoom .od-icon { --od-icon-size: 13px; }

/* --- stage states --- */
.state {
  max-width: 520px;
  margin: clamp(24px, 9vh, 96px) auto 0;
  padding: 0 var(--pad-x) 40px;
}
.state-mark {
  width: 62px; height: 62px;
  display: grid; place-items: center;
  font-family: var(--serif);
  font-size: 28px;
  color: var(--ink-3);
  border: 1px solid var(--line-2);
  border-radius: 50%;
  margin-bottom: 18px;
}
.state h2 { font-family: var(--serif); font-size: 21px; font-weight: 500; margin-bottom: 7px; }
.state p { font-size: 14px; color: var(--ink-2); line-height: 1.65; max-width: 42ch; }
.state-stats { display: flex; gap: 26px; margin: 20px 0 4px; }
.state-stats div { display: grid; gap: 1px; }
.state-stats b { font-size: 21px; font-weight: 600; font-variant-numeric: tabular-nums; }
.state-stats span { font-size: 12.5px; color: var(--ink-3); }
.state-actions { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 22px; }

/* ============ dock ============ */
.dock {
  position: relative;
  z-index: 20;
  display: flex;
  align-items: center;
  gap: 16px;
  min-height: calc(var(--dock-h) + env(safe-area-inset-bottom, 0px));
  padding: 10px var(--pad-x);
  padding-bottom: calc(10px + env(safe-area-inset-bottom, 0px));
  background: var(--panel);
  border-top: 1px solid var(--line);
}
.picks { display: flex; align-items: center; gap: 12px; min-width: 0; flex: 1 1 auto; }
.picks-label { font-size: 12.5px; color: var(--ink-2); white-space: nowrap; flex: none; font-variant-numeric: tabular-nums; }
.picks-label b { color: var(--accent-ink); font-weight: 600; }
.legal-link {
  flex: none;
  font-size: 12px;
  color: var(--ink-3);
  text-decoration: none;
  white-space: nowrap;
  border-bottom: 1px dotted transparent;
}
.legal-link:hover { color: var(--ink-2); border-bottom-color: currentColor; }
.picks-list { display: flex; align-items: center; gap: 7px; min-width: 0; overflow-x: auto; padding: 2px; scrollbar-width: none; }
.picks-list::-webkit-scrollbar { display: none; }
.picks-empty { font-size: 12.5px; color: var(--ink-3); white-space: nowrap; }
.pick { position: relative; flex: none; width: 46px; height: 46px; }
.pick-open {
  display: block; width: 100%; height: 100%;
  padding: 3px;
  border: 1px solid var(--line-2);
  border-radius: var(--r-sm);
  background: var(--plate);
}
.pick-open:hover { border-color: var(--accent); }
.pick-open img { display: block; width: 100%; height: 100%; object-fit: contain; }
.pick-n {
  position: absolute; left: 0; top: 0;
  min-width: 14px; height: 14px;
  padding: 0 3px;
  display: grid; place-items: center;
  border-radius: 7px;
  background: var(--accent);
  color: var(--on-accent);
  font-size: 10px; font-weight: 600;
  font-variant-numeric: tabular-nums;
}
.pick-x {
  position: absolute; right: -5px; top: -5px;
  width: 17px; height: 17px;
  display: grid; place-items: center;
  border-radius: 50%;
  background: var(--ink);
  color: var(--panel);
  font-size: 11px; line-height: 1;
  opacity: 0;
  transition: opacity .12s;
}
.pick:hover .pick-x, .pick-x:focus-visible { opacity: 1; }
@media (hover: none) { .pick-x { opacity: 1; } }

.dock-actions { display: flex; align-items: center; gap: 8px; flex: none; }
.btn {
  height: 40px;
  padding: 0 15px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 7px;
  border-radius: var(--r);
  border: 1px solid transparent;
  font-size: 13.5px;
  font-weight: 500;
  white-space: nowrap;
  transition: background-color .15s, border-color .15s, color .15s;
}
.btn-quiet { border-color: var(--line-2); color: var(--ink-2); }
.btn-quiet:hover { color: var(--ink); border-color: var(--ink-3); }
.btn-primary { background: var(--accent); color: var(--on-accent); }
.btn-primary:hover { background: var(--accent-ink); }
.btn-ghost { border-color: var(--line-2); color: var(--ink-2); }
.btn-ghost:hover { color: var(--ink); border-color: var(--ink-3); }
.btn kbd { opacity: .55; }
.btn:disabled { opacity: .42; }

/* ============ dialogs ============ */
.pv-dialog, dialog { color: var(--ink); font-family: var(--sans); }
dialog {
  border: 1px solid var(--line-2);
  border-radius: var(--r);
  background: var(--panel);
  padding: 0;
  box-shadow: var(--shadow);
  max-height: 92vh;
}
dialog::backdrop { background: rgba(8, 7, 10, .62); }
dialog.pv { width: min(980px, 94vw); }
.pv-head {
  display: flex; align-items: flex-start; justify-content: space-between; gap: 14px;
  padding: 14px 16px 12px;
  border-bottom: 1px solid var(--line);
}
.pv-kicker { font-size: 12px; color: var(--ink-3); font-variant-numeric: tabular-nums; }
.pv-title { font-family: var(--serif); font-size: 18px; font-weight: 500; display: flex; align-items: baseline; gap: 8px; }
.pv-title span { font-family: var(--sans); font-size: 12.5px; color: var(--ink-3); }
.pv-body {
  display: grid;
  grid-template-columns: 44px minmax(0, 1fr) 44px;
  align-items: center;
  gap: 8px;
  padding: 14px;
}
.pv-stage {
  position: relative;
  display: grid; place-items: center;
  height: min(56vh, 480px);
  padding: 22px;
  background: var(--plate);
  border-radius: var(--r-sm);
  overflow: hidden;
}
.pv-stage img { position: relative; z-index: 1; max-width: 100%; max-height: 100%; object-fit: contain; }
.pv-wm {
  position: absolute;
  inset: 0;
  z-index: 2;
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(210px, 1fr));
  grid-auto-rows: 136px;
  place-items: center;
  overflow: hidden;
  pointer-events: none;
  user-select: none;
  opacity: .6;
}
.pv-wm span {
  /* 原 11px 的三倍，密铺覆盖主体 */
  font-size: 33px;
  line-height: 1;
  letter-spacing: .06em;
  white-space: nowrap;
  color: rgba(118, 118, 118, .55);
  transform: rotate(-24deg);
}
.pv-nav {
  width: 44px; height: 44px;
  display: grid; place-items: center;
  border-radius: 50%;
  border: 1px solid var(--line-2);
  color: var(--ink-2);
  font-size: 18px;
}
.pv-nav:hover { border-color: var(--accent); color: var(--accent-ink); }
.pv-foot {
  display: flex; align-items: center; justify-content: space-between; gap: 14px;
  padding: 12px 16px;
  border-top: 1px solid var(--line);
}
.pv-meta { display: flex; flex-wrap: wrap; gap: 4px 18px; font-size: 12.5px; }
.pv-meta div { display: flex; gap: 6px; min-width: 0; }
.pv-meta dt { color: var(--ink-3); }
.pv-meta dd { color: var(--ink-2); }
.pv-meta dd.src { max-width: 30ch; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }

dialog.keys { width: min(400px, 92vw); }
.dlg-head {
  display: flex; align-items: center; justify-content: space-between;
  padding: 14px 16px;
  border-bottom: 1px solid var(--line);
}
.dlg-head h2 { font-size: 15px; font-weight: 600; }
.keys-body { padding: 6px 16px 14px; }
.keyrow {
  display: flex; align-items: center; justify-content: space-between; gap: 16px;
  padding: 9px 0;
  font-size: 13px; color: var(--ink-2);
  border-bottom: 1px solid var(--line);
}
.keyrow:last-child { border-bottom: 0; }
.keyrow span:last-child { display: flex; gap: 4px; }

dialog.confirm { width: min(350px, 92vw); }
.confirm-body { padding: 18px 18px 6px; }
.confirm-body h2 { font-size: 16px; font-weight: 600; }
.confirm-body p { margin-top: 6px; font-size: 13.5px; color: var(--ink-2); line-height: 1.6; }
.confirm-foot { display: flex; justify-content: flex-end; gap: 8px; padding: 12px 18px 16px; }

/* ============ toast ============ */
.toast {
  position: fixed;
  left: 50%;
  bottom: calc(var(--dock-h) + 22px);
  z-index: 60;
  transform: translate(-50%, 8px);
  padding: 8px 15px;
  border-radius: 999px;
  background: var(--ink);
  color: var(--panel);
  font-size: 13px;
  opacity: 0;
  pointer-events: none;
  transition: opacity .18s, transform .18s;
  max-width: calc(100vw - 28px);
  text-align: center;
}
.toast[data-show="true"] { opacity: 1; transform: translate(-50%, 0); }

.scrim { position: fixed; inset: 0; z-index: 25; background: rgba(8, 7, 10, .5); display: none; }
.scrim[hidden] { display: none !important; }
@media (max-width: 1024px) { .scrim:not([hidden]) { display: block; } }

/* ============ responsive ============ */
@media (max-width: 1280px) {
  .pick-root { --rail-w: 236px; --pad-x: 18px; }
  .brand-mark { display: none; }
  .meter { width: 84px; }
}
@media (max-width: 1100px) {
  .user-name { display: none; }
  .meter { width: 64px; }
  .mtl {
    position: absolute; width: 1px; height: 1px;
    padding: 0; margin: -1px; border: 0;
    overflow: hidden; clip-path: inset(50%); white-space: nowrap;
  }
}
@media (max-width: 1024px) {
  .work { grid-template-columns: minmax(0, 1fr); }
  .rail {
    position: fixed;
    top: calc(var(--bar-h) + var(--sub-h));
    bottom: 0;
    left: 0;
    width: min(300px, 86vw);
    z-index: 26;
    transform: translateX(-100%);
    visibility: hidden;
    transition: transform .2s ease, visibility .2s;
    box-shadow: 0 14px 44px rgba(0, 0, 0, .45);
  }
  .app[data-rail="open"] .rail { transform: translateX(0); visibility: visible; }
  .rail-toggle { display: inline-flex; }
  .grid { max-width: none; }
}
@media (min-width: 1025px) {
  .rail-toggle { display: inline-flex; }
  .app[data-rail="closed"] .rail { display: none; }
  .app[data-rail="closed"] .work { grid-template-columns: minmax(0, 1fr); }
}
@media (max-width: 880px) {
  .pick-root { --bar-h: 54px; --sub-h: 44px; --dock-h: 67px; --pad-x: 12px; }
  .bar-main { gap: 10px; }
  .current { padding-left: 10px; gap: 8px; }
  .current-glyph { font-size: 27px; }
  .grid { gap: 11px; padding: 14px var(--pad-x) 22px; }
  .dock { gap: 10px; padding: 8px var(--pad-x); }
  .picks { gap: 9px; }
  .dock-actions { gap: 6px; }
  .btn { height: 38px; padding: 0 11px; font-size: 13px; }
  .btn kbd { display: none; }
  .tools .icon-btn { width: 38px; height: 34px; }
  .rail-toggle { border-color: var(--line); }
  .logout { min-height: 34px; }
  .sub-btn { height: 34px; }
  .tile-hit { border-radius: var(--r-sm); --ring-r: calc(var(--r-sm) - 1px); }
  .state { margin-top: 18px; }
  .state h2 { font-size: 18px; }
}
@media (max-width: 760px) {
  .pick-root { --dock-h: 67px; }
  .current-line { font-size: 11.5px; }
  .current-sub { font-size: 11.5px; }
  .grid { gap: 9px; padding: 12px 10px 18px; }
  .tname { font-size: 13px; }
  .tsub { font-size: 11.5px; }
  .tmeta { padding: 6px 9px 8px; }
  .plate { padding: 16px; }
  .picks-label { display: none; }
  .legal-link { display: none; }
  .dock .btn.optional { display: none; }
  .pv-body { grid-template-columns: 34px minmax(0, 1fr) 34px; padding: 8px; gap: 4px; }
  .pv-stage { height: 46vh; padding: 10px; }
  .pv-nav { width: 34px; height: 34px; font-size: 15px; }
  .pv-foot { flex-wrap: wrap; gap: 8px; padding: 10px 12px; }
  .pv-toggle { flex: 1 1 100%; }
}
@media (max-width: 680px) {
  .brand { display: none; }
  .rt-label { display: none; }
  .rail-toggle { padding: 0 8px; }
  .save span { display: none; }
}
@media (max-width: 520px) {
  .grid { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .current { border-left: 0; padding-left: 0; gap: 7px; }
  .current-glyph { font-size: 25px; }
  .meter { display: none; }
  .tools .icon-btn[data-act="keys"] { display: none; }
  .user { gap: 5px; padding-left: 8px; }
  .lo-label { display: none; }
  .logout { padding: 0 7px; }
  .sub-btn { padding: 0 7px; font-size: 12.5px; }
  .state-stats { gap: 18px; }
}

@media (max-height: 540px) and (orientation: landscape) {
  .bar { --bar-h: 50px; --sub-h: 42px; }
  .pick-root { --tile-min: 188px; --dock-h: 59px; --plate-h: .625; }
  .plate { aspect-ratio: 16 / 10; padding: 16px; }
  .tmeta { padding: 5px 9px 7px; }
  .grid { padding: 12px 14px 18px; gap: 10px; }
  .dock { padding: 7px 14px; padding-bottom: calc(7px + env(safe-area-inset-bottom, 0px)); }
  .btn { height: 36px; }
  .pick { width: 40px; height: 40px; }
}

@media (prefers-reduced-motion: reduce) {
  .pick-root *, .pick-root *::before, .pick-root *::after {
    transition-duration: .01ms !important;
    animation-duration: .01ms !important;
    scroll-behavior: auto !important;
  }
}
</style>
