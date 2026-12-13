<script setup>
import { ref, computed, onMounted, onUnmounted } from 'vue'
import { useRouter } from 'vue-router'
import { api } from '../api'
import { useAuth } from '../store'

const auth = useAuth()
const router = useRouter()

const TYPE_LABEL = ['简繁同形', '繁体', '简体']
const TYPE_TAG = ['', '繁', '简']
const STATUS_LABEL = { pending: '未选', done: '已选', skip: '无好看' }
const SCRIPT_FILTERS = [
  { value: 'all', label: '全部' },
  { value: 'trad', label: '繁体' },
  { value: 'simp', label: '简体' },
  { value: 'common', label: '通用' },
]
const STYLE_ORDER = ['行书', '楷书', '隶书', '篆书', '草书']

const chars = ref([])
const progress = ref(null)
const data = ref(null)
const currentChar = ref(null)
const selectedIds = ref([])
const scriptFilter = ref('all')
const query = ref('')
const tab = ref('all')
const focusMode = ref(false)
const railOpen = ref(false)
const previewOpen = ref(false)
const keysOpen = ref(false)
const logoutOpen = ref(false)
const previewId = ref(null)
const toastMsg = ref('')
const rovingId = ref(null)

let saveTimer = null
let loadSeq = 0
let charOpenedAt = Date.now()
let toastTimer = null
const searchInput = ref(null)
const tilegridRef = ref(null)
const previewDialog = ref(null)
const keysDialog = ref(null)
const logoutDialog = ref(null)

// ---------- helpers ----------
function msg(e) { return e?.response?.data?.error || e?.message || '操作失败' }
function typeOf(c) { return (c && c.type != null) ? c.type : 0 }
function styleKey(s) { if (!s) return ''; return s.endsWith('书') ? s : s + '书' }
function styleShort(s) { return styleKey(s).replace(/书$/, '') }
function styleRank(s) { const k = styleKey(s); const i = STYLE_ORDER.indexOf(k); return i === -1 ? 99 : i }
function statusOf(c) {
  if (!c) return 'pending'
  if (c.status === 'skipped_none') return 'skip'
  if (c.status === 'done' && Number(c.selected_count || 0) > 0) return 'done'
  return 'pending'
}
function cellLabel(c) { return c.char + '，' + TYPE_LABEL[typeOf(c)] + '，' + STATUS_LABEL[statusOf(c)] }
function hasChar(ch) { return chars.value.some(c => c.char === ch) }
function isSel(id) { return selectedIds.value.includes(id) }
function imgById(id) {
  if (!data.value || !data.value.images) return null
  return data.value.images.find(i => i.id === id) || null
}
function showToast(m) {
  toastMsg.value = m
  if (toastTimer) clearTimeout(toastTimer)
  toastTimer = setTimeout(() => { toastMsg.value = '' }, 2400)
}

// ---------- computed ----------
const filteredChars = computed(() => {
  let items = chars.value
  if (scriptFilter.value !== 'all') {
    const t = scriptFilter.value === 'trad' ? 1 : (scriptFilter.value === 'simp' ? 2 : 0)
    items = items.filter(c => typeOf(c) === t)
  }
  const q = query.value.trim()
  if (q) items = items.filter(c => c.char.includes(q) || (c.variants || []).some(v => v.includes(q)))
  return items
})

const currentImages = computed(() => (data.value && data.value.images) ? data.value.images : [])
const styleGroups = computed(() => {
  const m = new Map()
  for (const img of currentImages.value) {
    const k = styleKey(img.style)
    if (!m.has(k)) m.set(k, [])
    m.get(k).push(img)
  }
  return [...m.entries()].sort((a, b) => styleRank(a[0]) - styleRank(b[0]) || a[0].localeCompare(b[0]))
})
const tabImages = computed(() => {
  if (tab.value === 'all') return currentImages.value.slice()
  return currentImages.value.filter(i => styleKey(i.style) === tab.value)
})
const tileList = computed(() => {
  return [...tabImages.value].sort((a, b) =>
    styleRank(a.style) - styleRank(b.style) ||
    (a.author || '').localeCompare(b.author || 'zh-Hans-CN') ||
    String(a.id).localeCompare(String(b.id)))
})
const currentIndex = computed(() => {
  if (!currentChar.value) return 0
  return chars.value.findIndex(c => c.id === currentChar.value.id) + 1
})
const headerVariants = computed(() => {
  if (!currentChar.value) return []
  return currentChar.value.variants || []
})
const doneCount = computed(() => chars.value.filter(c => statusOf(c) !== 'pending').length)
const selectedCharCount = computed(() => chars.value.filter(c => statusOf(c) === 'done').length)
const totalCount = computed(() => chars.value.length)
const railCountText = computed(() => {
  const n = filteredChars.value.length
  if (n === totalCount.value) return totalCount.value + ' 字'
  return n + ' / ' + totalCount.value + ' 字'
})
const selectedCount = computed(() => selectedIds.value.length)

// preview derived
const previewImg = computed(() => {
  if (previewId.value == null) return null
  return tileList.value.find(i => i.id === previewId.value) || null
})
const previewIdx = computed(() => {
  if (previewId.value == null) return 0
  const i = tileList.value.findIndex(i => i.id === previewId.value)
  return i < 0 ? 0 : i + 1
})
const previewSel = computed(() => (previewId.value != null && isSel(previewId.value)))

const meterWidth = computed(() => {
  const t = totalCount.value
  if (!t) return '0%'
  return Math.min(100, (doneCount.value / t) * 100).toFixed(2) + '%'
})
const styleTabs = computed(() => {
  const arr = [{ value: 'all', label: '全部', count: currentImages.value.length }]
  for (const [k, imgs] of styleGroups.value) arr.push({ value: k, label: styleShort(k), count: imgs.length })
  return arr
})
const previewKickerText = computed(() => {
  const img = previewImg.value
  if (!img) return ''
  const t = currentChar.value ? TYPE_LABEL[typeOf(currentChar.value)] : ''
  return img.char + ' · ' + (img.style || '') + ' · ' + t
})

// ---------- data flow ----------
async function boot() {
  try {
    const { data: d } = await api.get('/api/task/chars')
    chars.value = d.items || []
    progress.value = d.progress || null
    const nextId = (d.progress && d.progress.nextCharId) || ((d.items && d.items[0] && d.items[0].id))
    if (nextId) await loadChar(nextId)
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
    currentChar.value = chars.value.find(c => c.id === id) || null
    selectedIds.value = d.selectedIds || []
    charOpenedAt = Date.now()
  } catch (e) {
    showToast(msg(e))
  }
}

async function flushSave() {
  if (saveTimer) {
    clearTimeout(saveTimer)
    saveTimer = null
    await doSave()
  }
}

function scheduleSave() {
  if (!data.value || !data.value.char) return
  if (saveTimer) clearTimeout(saveTimer)
  saveTimer = setTimeout(() => { saveTimer = null; doSave() }, 500)
}

async function doSave(opts = {}) {
  const c = data.value && data.value.char
  if (!c) return
  const valid = new Set((data.value.images || []).map(i => i.id))
  const ids = selectedIds.value.filter(id => valid.has(id))
  const skipNone = opts.skipNone === true && ids.length === 0
  try {
    const durationMs = Math.max(0, Date.now() - charOpenedAt)
    const { data: d } = await api.post(`/api/task/char/${c.id}/submit`, { selectedIds: ids, skipNone, durationMs })
    if (d && d.progress) progress.value = d.progress
    patchChar(c.id, skipNone ? 'skipped_none' : (ids.length ? 'done' : 'pending'), ids.length)
    showToast('已自动保存')
  } catch (e) {
    showToast(msg(e))
  }
}

function patchChar(id, status, count) {
  const it = chars.value.find(c => c.id === id)
  if (it) {
    it.status = status
    it.selected_count = count
  }
}

function toggle(id) {
  if (!data.value || !data.value.char) return
  const i = selectedIds.value.indexOf(id)
  if (i >= 0) selectedIds.value.splice(i, 1)
  else selectedIds.value.push(id)
  scheduleSave()
}

async function markNone() {
  if (!data.value || !data.value.char) return
  selectedIds.value = []
  if (saveTimer) { clearTimeout(saveTimer); saveTimer = null }
  await doSave({ skipNone: true })
  goNext()
}

async function confirmAndNext() {
  await flushSave()
  goNext()
}

function goNext() {
  const list = chars.value
  if (!list.length) return
  const cur = data.value && data.value.char ? data.value.char.id : null
  const idx = list.findIndex(c => c.id === cur)
  const after = list.slice(idx + 1).find(c => statusOf(c) === 'pending')
  if (after) { loadChar(after.id); return }
  const firstPending = list.find(c => statusOf(c) === 'pending')
  if (firstPending) { loadChar(firstPending.id); return }
  data.value = { done: true, char: null, images: [], selectedIds: [] }
}

// ---------- navigation / UI actions ----------
async function go(c) {
  if (!c) return
  query.value = ''
  tab.value = 'all'
  const item = chars.value.find(x => x.char === c)
  if (item) await loadChar(item.id)
}

function toggleTile(img) {
  rovingId.value = img.id
  toggle(img.id)
}

function openPreview(id) {
  const list = tileList.value
  if (!list.some(i => i.id === id)) return
  previewId.value = id
  previewOpen.value = true
  const dlg = previewDialog.value
  if (dlg && !dlg.open) dlg.showModal()
}

function stepPreview(d) {
  const list = tileList.value
  if (!list.length) return
  let i = list.findIndex(i => i.id === previewId.value)
  if (i < 0) i = 0
  i = (i + d + list.length) % list.length
  previewId.value = list[i].id
}

function togglePreviewSelection() {
  if (previewId.value == null) return
  toggle(previewId.value)
}

function openKeys() {
  keysOpen.value = true
  const dlg = keysDialog.value
  if (dlg && !dlg.open) dlg.showModal()
}

function closePreview() {
  previewOpen.value = false
  const dlg = previewDialog.value
  if (dlg && dlg.open) dlg.close()
}

// logout
function openLogout() {
  logoutOpen.value = true
  const dlg = logoutDialog.value
  if (dlg && !dlg.open) dlg.showModal()
}

function closeLogout() {
  logoutOpen.value = false
  const dlg = logoutDialog.value
  if (dlg && dlg.open) dlg.close()
}

async function confirmLogout() {
  await flushSave()
  closeLogout()
  auth.logout()
  router.push('/login')
}

// rail toggle / focus mode
function isMobile() {
  return typeof window !== 'undefined' && window.matchMedia && window.matchMedia('(max-width:1024px)').matches
}
function toggleRail() {
  if (isMobile()) {
    railOpen.value = !railOpen.value
    return
  }
  focusMode.value = !focusMode.value
  showToast(focusMode.value ? '专注模式 · 按 F 恢复字表' : '字表已展开')
}
function openRailForSearch() {
  if (isMobile()) { railOpen.value = true; return }
  focusMode.value = false
}

// roving tile focus (arrow keys)
function tileSelectBtns() {
  if (!tilegridRef.value) return []
  return Array.from(tilegridRef.value.querySelectorAll('.tile-select'))
}
function columns() {
  const btns = tileSelectBtns()
  if (!btns.length) return 1
  const top = btns[0].getBoundingClientRect().top
  let n = 1
  for (let i = 1; i < btns.length; i++) {
    if (Math.abs(btns[i].getBoundingClientRect().top - top) < 2) n++
    else break
  }
  return n
}
function moveTileFocus(delta, vertical) {
  const btns = tileSelectBtns()
  if (!btns.length) return
  let cur = null
  if (document.activeElement && document.activeElement.closest) {
    cur = document.activeElement.closest('.tile-select')
  }
  let i = cur ? btns.indexOf(cur) : -1
  if (i < 0) {
    i = 0
  } else if (vertical) {
    i = Math.max(0, Math.min(btns.length - 1, i + delta * columns()))
  } else {
    i = Math.max(0, Math.min(btns.length - 1, i + delta))
  }
  btns.forEach(b => { b.tabIndex = -1 })
  btns[i].tabIndex = 0
  btns[i].focus()
  btns[i].scrollIntoView({ block: 'nearest' })
  const tile = btns[i].closest('.tile')
  if (tile) rovingId.value = tile.dataset.id
}

function tileLabel(img) {
  const base = (img.char || '') + ' ' + (img.style || '') + ' ' + (img.author || '')
  if (isSel(img.id)) return base + '，已选第 ' + (selectedIds.value.indexOf(img.id) + 1) + ' 张'
  return base
}

// keyboard
function onSearchKeydown(e) {
  if (e.key === 'Escape' && e.target === searchInput.value) {
    query.value = ''
  }
}
function onKeydown(e) {
  if (e.defaultPrevented) return
  const t = e.target
  const typing = t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)
  if (typing) return
  if (previewOpen.value || keysOpen.value || logoutOpen.value) return
  const inButton = t && t.closest ? t.closest('button, a, [role="button"]') : null
  const onTile = t && t.closest ? t.closest('.tile-select') : null
  if (e.key === '/') {
    e.preventDefault()
    openRailForSearch()
    if (searchInput.value) searchInput.value.focus()
    return
  }
  if (e.key === 'f' || e.key === 'F') {
    e.preventDefault()
    toggleRail()
    return
  }
  if (e.key === 'n' || e.key === 'N') {
    e.preventDefault()
    markNone()
    return
  }
  if (e.key === 'z' || e.key === 'Z') {
    if (onTile) {
      e.preventDefault()
      const tile = onTile.closest('.tile')
      if (tile && tile.dataset.id) openPreview(tile.dataset.id)
    }
    return
  }
  if (e.key === 'Enter') {
    if (inButton && !onTile) return
    e.preventDefault()
    confirmAndNext()
    return
  }
  if (e.key === 'ArrowLeft' || e.key === 'ArrowRight' || e.key === 'ArrowUp' || e.key === 'ArrowDown') {
    if (inButton && !onTile) return
    if (e.altKey || e.ctrlKey || e.metaKey) return
    e.preventDefault()
    const vertical = e.key === 'ArrowUp' || e.key === 'ArrowDown'
    moveTileFocus((e.key === 'ArrowLeft' || e.key === 'ArrowUp') ? -1 : 1, vertical)
  }
}

// ---------- lifecycle ----------
onMounted(() => {
  window.addEventListener('keydown', onKeydown)
  boot()
})
onUnmounted(() => {
  window.removeEventListener('keydown', onKeydown)
  if (saveTimer) { clearTimeout(saveTimer); saveTimer = null }
})
</script>

<template>
<div class="app" id="app" :data-rail="railOpen ? 'open' : 'closed'">
  <header class="topbar">
    <div class="brand">
      <span class="brand-mark" aria-hidden="true">字</span>
      <div class="brand-text">
        <span class="brand-name">古字真迹 · 审美调研</span>
        <span class="brand-sub">选 字 端</span>
      </div>
    </div>

    <button class="rail-toggle" id="railToggle" :aria-expanded="focusMode ? 'false' : 'true'" title="展开／收起字表（F）" @click="toggleRail()">
      <svg width="15" height="15" viewBox="0 0 16 16" fill="none" aria-hidden="true">
        <rect x="1.5" y="2.5" width="13" height="11" rx="1.5" stroke="currentColor" stroke-width="1.2"/>
        <path d="M6 2.5v11" stroke="currentColor" stroke-width="1.2"/>
      </svg>
      字表
    </button>

    <div v-if="currentChar" class="topbar-current" aria-live="polite">
      <h1 class="topbar-glyph">{{ currentChar.char }}</h1>
      <div class="topbar-meta">
        <span class="topbar-line"><b>{{ currentIndex }}</b> / {{ totalCount }} 字 · 候选 <b>{{ currentImages.length }}</b> 张</span>
        <span class="topbar-sub">
          <span class="type-pill">{{ TYPE_LABEL[typeOf(currentChar)] }}</span>
          <span v-if="headerVariants.length" class="variant-sep" aria-hidden="true">→</span>
          <template v-for="v in headerVariants" :key="v">
            <button v-if="hasChar(v)" type="button" class="variant-jump" :data-variant="v" :title="'查看「' + v + '」'" @click="go(v)">{{ v }}</button>
            <span v-else class="variant-missing" :title="'字表未收录「' + v + '」'">{{ v }}</span>
          </template>
        </span>
      </div>
    </div>

    <div class="topbar-progress">
      <div class="meter" aria-hidden="true"><span :style="{ width: meterWidth + '%' }"></span></div>
      <span class="meter-text">已完成 <b>{{ doneCount }}</b> / <span>{{ totalCount }}</span></span>
    </div>

    <div class="topbar-right">
      <button class="ghost-btn" id="keysBtn" @click="openKeys()">键位 <kbd>?</kbd></button>
      <div class="user">
        <span class="avatar" aria-hidden="true">我</span>
        <span class="user-name">{{ auth.user?.nickname || '游客' }}</span>
        <button type="button" class="logout-btn" title="退出登录" aria-label="退出登录" @click="openLogout()">
          <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
            <path d="M6.5 2.5h-3a1 1 0 0 0-1 1v9a1 1 0 0 0 1 1h3M10.5 11l3-3-3-3M13.5 8H6.5" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"/>
          </svg>
          <span class="logout-text">退出</span>
        </button>
      </div>
    </div>
  </header>

  <div class="workspace" :data-focus="focusMode ? 'true' : 'false'">
    <aside class="rail" aria-label="字表">
      <div class="rail-head">
        <div class="rail-title">
          <h2>选 字</h2>
          <span>{{ railCountText }}</span>
        </div>
        <div class="search">
          <input ref="searchInput" id="search" v-model="query" type="search" placeholder="搜索字…" autocomplete="off" spellcheck="false" aria-label="搜索字，可输入简体或繁体" @keydown="onSearchKeydown">
          <kbd>/</kbd>
        </div>
        <div class="filters" role="group" aria-label="按字形筛选">
          <button v-for="f in SCRIPT_FILTERS" :key="f.value" type="button" class="filter" :data-script="f.value" :aria-pressed="scriptFilter === f.value" :title="'只看' + f.label" @click="scriptFilter = f.value">{{ f.label }}</button>
        </div>
      </div>
      <div class="rail-scroll">
        <div class="chargrid" role="listbox" aria-label="字表列表">
          <template v-if="filteredChars.length">
            <button v-for="c in filteredChars" :key="c.id" type="button" class="cell" role="option" :data-char="c.char" :data-status="statusOf(c)" :aria-selected="currentChar?.id === c.id" :aria-current="currentChar?.id === c.id ? 'true' : 'false'" :aria-label="cellLabel(c)" @click="go(c.char)">
              <span v-if="TYPE_TAG[typeOf(c)]" class="cell-tag" aria-hidden="true">{{ TYPE_TAG[typeOf(c)] }}</span>{{ c.char }}
            </button>
          </template>
          <p v-else class="picked-empty">没有匹配的字</p>
        </div>
      </div>
      <div class="rail-legend">
        <span><i class="sw done" aria-hidden="true"></i>已选</span>
        <span><i class="sw skip" aria-hidden="true"></i>无好看</span>
        <span><i class="sw pending" aria-hidden="true"></i>未选</span>
        <span class="rail-done" title="已选字数" aria-label="已选字数">已选 <b>{{ selectedCharCount }}</b> 字</span>
      </div>
    </aside>

    <main class="main">
      <div class="tabsbar">
        <div class="segmented" role="group" aria-label="按书体筛选">
          <button v-for="g in styleTabs" :key="g.value" type="button" class="seg" :data-tab="g.value" :aria-pressed="tab === g.value" @click="tab = g.value">{{ g.label }}<span class="seg-n">{{ g.count }}</span></button>
        </div>
      </div>

      <div class="tilegrid" id="grid" ref="tilegrid" role="group" aria-label="候选字图">
        <template v-if="tileList.length">
          <article v-for="img in tileList" :key="img.id" class="tile" :data-id="img.id" :data-selected="isSel(img.id)">
            <button type="button" class="tile-select" :tabindex="rovingId === img.id ? 0 : -1" :aria-pressed="isSel(img.id)" :aria-label="tileLabel(img)" @click="toggleTile(img)">
              <span class="tile-media"><img :src="img.url" :alt="img.author" loading="lazy" decoding="async"></span>
              <span class="tile-cap"><span class="s">{{ styleShort(img.style) }}</span><span class="a">{{ img.author }}{{ img.dynasty ? ' · ' + img.dynasty : '' }}</span></span>
            </button>
            <span v-if="isSel(img.id)" class="tile-badge">{{ selectedIds.indexOf(img.id) + 1 }}</span>
            <button type="button" class="tile-zoom" tabindex="-1" :aria-label="'放大查看这张'" @click="openPreview(img.id)">
              <svg width="13" height="13" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                <path d="M6 2.5H2.5V6M10 13.5h3.5V10M13.5 6V2.5H10M2.5 10v3.5H6" stroke="currentColor" stroke-width="1.3"/>
              </svg>
            </button>
          </article>
        </template>
      </div>
      <div v-if="!currentImages.length" id="emptyWrap">
        <div class="empty">
          <div class="empty-mark" aria-hidden="true">{{ currentChar?.char || '—' }}</div>
          <h2>本字暂无候选图片</h2>
          <p>该字在字表里存在，但这次没有接入候选图。</p>
        </div>
      </div>
    </main>
  </div>

  <footer class="bottombar">
    <div class="picked">
      <span class="picked-label">本字已选 <b>{{ selectedCount }}</b> 张</span>
      <div class="picked-list">
        <span v-if="!selectedIds.length" class="picked-empty">点击图卡选择，可多选</span>
        <div v-for="(id, i) in selectedIds" :key="id" class="pick">
          <button type="button" class="pick-open" data-zoom="id" :aria-label="'查看第 ' + (i + 1) + ' 张，' + ((imgById(id) || {}).author || '')" @click="openPreview(id)">
            <img :src="(imgById(id) || {}).url" alt="">
          </button>
          <span class="pick-n" aria-hidden="true">{{ i + 1 }}</span>
          <button type="button" class="pick-x" data-remove="id" :aria-label="'移除第 ' + (i + 1) + ' 张'" @click="toggle(id)">×</button>
        </div>
      </div>
    </div>
    <div class="bar-actions">
      <p class="bar-hint">空格选／取消</p>
      <button type="button" class="btn btn-quiet" id="noneBtn" @click="markNone()">本字没有好看的 <kbd>N</kbd></button>
      <button type="button" class="btn btn-primary" id="nextBtn" @click="confirmAndNext()">确认并下一字 <kbd>↵</kbd></button>
    </div>
  </footer>
</div>

<div class="rail-scrim" :hidden="!railOpen" @click="railOpen = false"></div>

  <dialog ref="previewDialog" class="preview" :open="previewOpen" @close="previewOpen = false" aria-label="查看大图">
    <div class="preview-head">
      <div>
        <p class="preview-kicker">{{ previewKickerText }}</p>
        <h2 class="preview-title">{{ previewImg?.author || '—' }}<span v-if="previewImg?.dynasty">{{ previewImg.dynasty }}</span></h2>
      </div>
      <button type="button" class="icon-btn" aria-label="关闭大图" @click="closePreview()">✕</button>
    </div>
    <div class="preview-body">
      <button type="button" class="pv-nav" aria-label="上一张" @click="stepPreview(-1)">‹</button>
      <div class="preview-stage"><img :src="previewImg?.url" :alt="previewImg?.author || ''"></div>
      <button type="button" class="pv-nav" aria-label="下一张" @click="stepPreview(1)">›</button>
    </div>
    <div class="preview-foot">
      <dl class="pv-meta">
        <div><dt>字名</dt><dd>{{ previewImg?.char || '—' }}</dd></div>
        <div><dt>人名</dt><dd>{{ previewImg?.author || '—' }}</dd></div>
        <div><dt>朝代</dt><dd>{{ previewImg?.dynasty || '不详' }}</dd></div>
        <div><dt>出处</dt><dd class="src" :title="previewImg?.source_title">{{ previewImg?.source_title || '—' }}</dd></div>
      </dl>
      <button type="button" class="btn btn-quiet pv-toggle" :aria-pressed="previewSel" @click="togglePreviewSelection()">{{ previewSel ? '已选第 ' + previewIdx + ' 张 · 取消' : '选中这张' }}</button>
    </div>
  </dialog>

  <dialog ref="keysDialog" class="keys" :open="keysOpen" @close="keysOpen = false" aria-label="键盘快捷键">
    <div class="keys-head">
      <h2>键盘操作</h2>
      <button type="button" class="icon-btn" aria-label="关闭" @click="keysOpen = false">✕</button>
    </div>
    <div class="keys-body">
      <div class="keyrow"><span>在图卡间移动</span><span><kbd>←</kbd><kbd>→</kbd><kbd>↑</kbd><kbd>↓</kbd></span></div>
      <div class="keyrow"><span>选中／取消</span><span><kbd>Space</kbd></span></div>
      <div class="keyrow"><span>确认并下一字</span><span><kbd>Enter</kbd></span></div>
      <div class="keyrow"><span>本字没有好看的</span><span><kbd>N</kbd></span></div>
      <div class="keyrow"><span>放大当前图卡</span><span><kbd>Z</kbd></span></div>
      <div class="keyrow"><span>收起／展开字表</span><span><kbd>F</kbd></span></div>
      <div class="keyrow"><span>搜索字</span><span><kbd>/</kbd></span></div>
      <div class="keyrow"><span>大图里上一张／下一张</span><span><kbd>←</kbd><kbd>→</kbd></span></div>
      <div class="keyrow"><span>关闭大图</span><span><kbd>Esc</kbd></span></div>
    </div>
  </dialog>

  <dialog ref="logoutDialog" class="confirm" :open="logoutOpen" @close="logoutOpen = false" aria-labelledby="logoutTitle">
    <div class="confirm-body">
      <h2 id="logoutTitle">退出登录</h2>
      <p>退出后需要重新输入昵称和密码，当前选择会自动保存。</p>
    </div>
    <div class="confirm-foot">
      <button type="button" class="btn btn-quiet" @click="closeLogout()">取消</button>
      <button type="button" class="btn btn-primary" @click="confirmLogout()">退出登录</button>
    </div>
  </dialog>

  <div class="toast" id="toast" role="status" aria-live="polite" :data-show="toastMsg ? 'true' : 'false'">{{ toastMsg }}</div>
</template>

<style>
/* ============ tokens ============ */
:root{
  --bg:#F6F5F2;
  --surface:#FFFFFF;
  --surface-2:#FAF9F6;
  --ink:#1D1B18;
  --ink-2:#6B665D;
  --ink-3:#756E62;
  --line:#E5E0D7;
  --line-strong:#CEC7BA;
  --accent:#A33A26;
  --accent-deep:#8C2F1D;
  --accent-soft:#F4E8E3;
  --ok:#3E6B4F;
  --r-sm:4px;
  --r-md:8px;
  --r-lg:12px;
  --topbar-h:60px;
  --rail-w:272px;
  --tile-min:160px;
  --gap:20px;
  --pad-x:28px;
  --sans:"Noto Sans SC","PingFang SC","Microsoft YaHei",system-ui,-apple-system,sans-serif;
  --serif:"Noto Serif SC","Songti SC","SimSun",serif;
}

*{box-sizing:border-box}
html,body{height:100%}
html{-webkit-text-size-adjust:100%}
body{
  margin:0;
  background:var(--bg);
  color:var(--ink);
  font-family:var(--sans);
  font-size:15px;
  line-height:1.55;
  -webkit-font-smoothing:antialiased;
  text-rendering:optimizeLegibility;
}
h1,h2,h3,p,dl,dd{margin:0}
button{font:inherit;color:inherit;background:none;border:0;padding:0;cursor:pointer}
img{max-width:100%}
kbd{
  font-family:var(--sans);
  font-size:11px;
  line-height:1;
  padding:2px 5px;
  border:1px solid currentColor;
  border-radius:4px;
  opacity:.55;
  font-variant-numeric:tabular-nums;
}
:focus-visible{outline:2px solid var(--accent);outline-offset:2px;border-radius:2px}
.sr-only{
  position:absolute;width:1px;height:1px;padding:0;margin:-1px;
  overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap;border:0;
}

/* ============ app shell ============ */
.app{
  display:grid;
  grid-template-rows:auto minmax(0,1fr) auto;
  height:100vh;
  height:100dvh;
}
.workspace{
  display:grid;
  grid-template-columns:var(--rail-w) minmax(0,1fr);
  min-height:0;
  min-width:0;
}
.workspace[data-focus="true"]{grid-template-columns:minmax(0,1fr)}
.workspace[data-focus="true"] .rail{display:none}

/* ============ top bar ============ */
.topbar{
  position:relative;
  z-index:40;
  display:flex;
  align-items:center;
  gap:16px;
  height:var(--topbar-h);
  padding:0 20px;
  background:var(--surface);
  border-bottom:1px solid var(--line);
}
.brand{display:flex;align-items:center;gap:10px;min-width:0}
.brand-mark{
  width:32px;height:32px;flex:none;
  display:grid;place-items:center;
  font-family:var(--serif);font-size:18px;line-height:1;
  color:var(--accent);
  border:1px solid var(--line-strong);
  border-radius:50%;
  background:var(--surface-2);
}
.brand-text{display:grid;gap:0;min-width:0}
.brand-name{
  font-size:13.5px;font-weight:600;letter-spacing:.02em;
  white-space:nowrap;overflow:hidden;text-overflow:ellipsis;
}
.brand-sub{font-size:11.5px;color:var(--ink-3);letter-spacing:.08em}
.rail-toggle{
  display:inline-flex;align-items:center;gap:6px;
  height:32px;padding:0 10px;flex:none;
  border:1px solid var(--line);border-radius:var(--r-md);
  font-size:12.5px;color:var(--ink-2);
  transition:background .15s,border-color .15s,color .15s;
}
.rail-toggle:hover{background:var(--surface-2);border-color:var(--line-strong);color:var(--ink)}
.rail-toggle svg{display:block}
.topbar-current{
  display:flex;align-items:center;gap:9px;min-width:0;
  height:38px;padding-left:14px;
  border-left:1px solid var(--line);
}
.topbar-glyph{
  flex:none;margin:0;
  font-family:var(--serif);font-size:30px;line-height:1;
  font-weight:500;letter-spacing:.02em;color:var(--ink);
}
.topbar-meta{display:grid;gap:1px;min-width:0}
.topbar-line{
  font-size:11.5px;color:var(--ink-3);
  white-space:nowrap;font-variant-numeric:tabular-nums;
}
.topbar-line b{font-weight:600;color:var(--ink-2)}
.topbar-sub{
  display:flex;align-items:center;gap:4px;min-width:0;
  font-size:10.5px;color:var(--ink-3);white-space:nowrap;
}
.topbar-current .type-pill{height:17px;padding:0 6px;font-size:9.5px}
.topbar-current .variant-jump,
.topbar-current .variant-missing{font-size:10.5px;line-height:1.2}
.topbar-progress{display:flex;align-items:center;gap:10px;margin-left:auto;min-width:0}
.meter{
  width:132px;height:4px;border-radius:2px;overflow:hidden;
  background:var(--line);flex:none;
}
.meter > span{display:block;height:100%;width:0;background:var(--accent);border-radius:2px;transition:width .35s ease}
.meter-text{
  font-size:12px;color:var(--ink-2);white-space:nowrap;
  font-variant-numeric:tabular-nums;
}
.meter-text b{font-weight:600;color:var(--ink)}
.topbar-right{display:flex;align-items:center;gap:8px;flex:none}
.ghost-btn{
  height:32px;padding:0 10px;
  display:inline-flex;align-items:center;gap:6px;
  font-size:12.5px;color:var(--ink-2);
  border-radius:var(--r-md);border:1px solid transparent;
  transition:background .15s,color .15s;
}
.ghost-btn:hover{background:var(--surface-2);color:var(--ink)}
.ghost-btn kbd{opacity:.45}
.user{display:flex;align-items:center;gap:8px;padding-left:4px}
.avatar{
  width:30px;height:30px;flex:none;
  display:grid;place-items:center;
  border-radius:50%;
  background:var(--accent-soft);
  color:var(--accent-deep);
  font-size:13px;font-weight:600;
}
.user-name{font-size:12.5px;color:var(--ink-2);white-space:nowrap}
.logout-btn{
  display:inline-flex;align-items:center;gap:4px;
  height:28px;padding:0 8px;margin-left:2px;flex:none;
  border:1px solid var(--line);border-radius:var(--r-md);
  background:var(--surface);
  font-size:12px;color:var(--ink-2);
  transition:background .15s,border-color .15s,color .15s;
}
.logout-btn:hover{background:var(--surface-2);border-color:var(--accent);color:var(--accent)}
.logout-btn svg{display:block;flex:none}

/* ============ character rail ============ */
.rail{
  display:grid;
  grid-template-rows:auto minmax(0,1fr) auto;
  min-height:0;
  background:var(--surface);
  border-right:1px solid var(--line);
}
.rail-head{padding:13px 12px 9px;display:grid;gap:8px}
.rail-title{display:flex;align-items:baseline;justify-content:space-between;gap:8px}
.rail-title h2{font-size:12.5px;font-weight:600;letter-spacing:.08em;color:var(--ink)}
.rail-title span{font-size:11px;color:var(--ink-3);font-variant-numeric:tabular-nums}
.search{position:relative}
.search input{
  width:100%;height:36px;
  padding:0 30px 0 11px;
  border:1px solid var(--line);
  border-radius:var(--r-md);
  background:var(--surface-2);
  font-size:13px;
  transition:border-color .15s,background .15s,box-shadow .15s;
}
.search input::placeholder{color:var(--ink-3)}
.search input:focus{outline:none;border-color:var(--accent);background:#fff;box-shadow:0 0 0 3px rgba(163,58,38,.08)}
.search kbd{position:absolute;right:8px;top:50%;transform:translateY(-50%);pointer-events:none}
.filters{display:flex;gap:4px;min-width:0}
.filter{
  flex:1 1 0;
  height:25px;padding:0 6px;
  border-radius:var(--r-sm);
  font-size:11.5px;color:var(--ink-2);
  border:1px solid transparent;
  white-space:nowrap;
  transition:background .15s,color .15s;
}
.filter:hover{background:var(--surface-2);color:var(--ink)}
.filter[aria-pressed="true"]{background:var(--ink);color:#fff}
.rail-scroll{overflow:auto;overscroll-behavior:contain;padding:2px 10px 12px;scrollbar-width:thin}
.chargrid{display:grid;grid-template-columns:repeat(5,minmax(0,1fr));gap:3px}
.chargrid .picked-empty{grid-column:1 / -1;padding:12px 4px;font-size:12px;color:var(--ink-3)}
.cell{
  position:relative;
  aspect-ratio:1;
  display:grid;place-items:center;
  font-family:var(--serif);
  font-size:21px;line-height:1;
  color:var(--ink);
  background:var(--surface);
  border:1px solid transparent;
  border-radius:var(--r-sm);
  transition:background-color .12s,color .12s,box-shadow .12s,filter .12s;
}
.cell:hover{filter:brightness(.97)}
.cell[data-status="done"]{background:#F3E4DC;color:#6E2B1B}
.cell[data-status="skip"]{
  background:repeating-linear-gradient(135deg,#F5F2EC 0 5px,#EDE9E1 5px 10px);
  color:var(--ink-2);
}
.cell[aria-current="true"]{
  z-index:1;
  color:var(--accent-deep);
  font-weight:600;
  box-shadow:inset 0 0 0 2px var(--accent);
}
.cell-tag{
  position:absolute;
  top:3px;right:4px;
  font-family:var(--sans);
  font-size:8.5px;
  line-height:1;
  font-weight:500;
  letter-spacing:0;
  color:var(--ink-3);
  opacity:.8;
  pointer-events:none;
}
.cell[data-status="done"] .cell-tag{color:#7E4A3D}
.cell[data-status="skip"] .cell-tag{color:var(--ink-2)}
.cell[aria-current="true"] .cell-tag{color:var(--accent);opacity:1}
.rail-legend{
  display:flex;align-items:center;gap:12px;
  padding:8px 12px 9px;
  border-top:1px solid var(--line);
  font-size:10.5px;color:var(--ink-3);
}
.rail-legend span{display:inline-flex;align-items:center;gap:5px}
.rail-legend .rail-done{
  margin-left:auto;
  gap:3px;
  color:var(--ink-2);
  white-space:nowrap;
  font-variant-numeric:tabular-nums;
}
.rail-done b{font-weight:600;color:var(--accent)}
.sw{width:10px;height:10px;border-radius:2px;border:1px solid rgba(29,27,24,.08)}
.sw.done{background:#F3E4DC}
.sw.skip{background:repeating-linear-gradient(135deg,#F5F2EC 0 3px,#EDE9E1 3px 6px)}
.sw.pending{background:var(--surface)}

/* ============ main stage ============ */
.main{
  min-width:0;
  min-height:0;
  overflow:auto;
  overscroll-behavior:contain;
  scrollbar-width:thin;
  background:var(--bg);
}
.type-pill{
  display:inline-flex;align-items:center;
  height:19px;padding:0 7px;
  border:1px solid var(--line-strong);
  border-radius:999px;
  background:var(--surface-2);
  font-size:10.5px;line-height:1;
  color:var(--ink-2);
  letter-spacing:.04em;
}
.variant-jump{
  color:var(--accent-deep);
  border-bottom:1px solid rgba(163,58,38,.35);
  line-height:1.35;
  transition:border-color .15s,color .15s;
}
.variant-jump:hover{border-bottom-color:var(--accent);color:var(--accent)}
.variant-missing{color:var(--ink-3);cursor:default}
.variant-sep{color:var(--line-strong)}

/* sticky filter bar */
.tabsbar{
  position:sticky;
  top:0;
  z-index:20;
  display:flex;
  align-items:center;
  padding:7px var(--pad-x);
  background:var(--bg);
  border-bottom:1px solid var(--line);
}
.segmented{
  display:inline-flex;
  align-items:center;
  gap:2px;
  padding:2px;
  border:1px solid var(--line);
  border-radius:999px;
  background:var(--surface-2);
  max-width:100%;
}
.seg{
  height:28px;
  padding:0 12px;
  display:inline-flex;align-items:center;gap:6px;
  border-radius:999px;
  font-size:12.5px;color:var(--ink-2);
  white-space:nowrap;
  transition:background .15s,color .15s,box-shadow .15s;
}
.seg:hover{color:var(--ink)}
.seg-n{
  font-size:11px;
  color:var(--ink-3);
  font-variant-numeric:tabular-nums;
}
.seg[aria-pressed="true"]{
  background:var(--surface);
  color:var(--ink);
  font-weight:500;
  box-shadow:0 1px 2px rgba(29,27,24,.08);
}
.seg[aria-pressed="true"] .seg-n{color:var(--accent)}

/* ============ tile grid ============ */
.tilegrid{
  display:grid;
  grid-template-columns:repeat(auto-fill,minmax(var(--tile-min),1fr));
  gap:var(--gap);
  padding:12px var(--pad-x) 30px;
  max-width:1280px;
}
.tile{
  position:relative;
  min-width:0;
  background:var(--surface);
  border:1px solid var(--line);
  border-radius:var(--r-md);
  transition:border-color .15s,box-shadow .15s;
}
.tile:hover{border-color:var(--line-strong)}
.tile[data-selected="true"]{
  border-color:var(--accent);
  box-shadow:inset 0 0 0 1px var(--accent);
}
.tile-select{
  position:relative;
  display:block;
  width:100%;
  text-align:left;
  border-radius:calc(var(--r-md) - 1px);
}
.tile-media{
  display:block;
  position:relative;
  aspect-ratio:1;
  padding:12px;
  background:#FCFAF7;
  border-radius:calc(var(--r-md) - 1px);
}
.tile-media img{
  display:block;
  width:100%;
  height:100%;
  object-fit:contain;
}
.tile-cap{
  position:absolute;
  left:0;right:0;bottom:0;
  display:flex;
  align-items:baseline;
  gap:6px;
  padding:22px 42px 8px 10px;
  background:linear-gradient(to top,rgba(255,255,255,.97) 0%,rgba(255,255,255,.88) 55%,rgba(255,255,255,0) 100%);
  font-size:10.5px;
  color:var(--ink-3);
  min-width:0;
  opacity:0;
  transition:opacity .15s ease;
  pointer-events:none;
}
.tile:hover .tile-cap,
.tile:focus-within .tile-cap{opacity:1}
.tile-cap .s{
  flex:none;
  color:var(--ink-2);
  font-weight:500;
  letter-spacing:.04em;
}
.tile-cap .a{
  min-width:0;
  overflow:hidden;
  white-space:nowrap;
  text-overflow:ellipsis;
}
.tile-badge{
  position:absolute;
  top:8px;left:8px;
  z-index:2;
  min-width:22px;height:22px;
  padding:0 5px;
  display:grid;place-items:center;
  border-radius:11px;
  background:var(--accent);
  color:#fff;
  font-size:11.5px;font-weight:600;
  font-variant-numeric:tabular-nums;
  box-shadow:0 0 0 3px var(--surface);
}
.tile-zoom{
  position:absolute;
  bottom:6px;right:6px;
  z-index:2;
  width:28px;height:28px;
  display:grid;place-items:center;
  border-radius:var(--r-sm);
  color:var(--ink-2);
  background:rgba(255,255,255,.86);
  border:1px solid var(--line);
  opacity:0;
  transition:opacity .12s,color .12s,border-color .12s;
}
.tile:hover .tile-zoom,
.tile-zoom:focus-visible{opacity:1}
.tile-zoom:hover{color:var(--accent);border-color:var(--accent)}
.tile-zoom svg{display:block}
@media (hover:none){
  .tile-zoom{opacity:1}
  .tile-cap{opacity:1}
}

/* empty state */
.empty{
  width:100%;
  max-width:560px;
  margin:8vh auto 0;
  padding:0 var(--pad-x);
  text-align:left;
}
.empty-mark{
  width:64px;height:64px;
  display:grid;place-items:center;
  font-family:var(--serif);font-size:30px;color:var(--ink-3);
  border:1px solid var(--line);
  border-radius:50%;
  background:var(--surface);
  margin-bottom:20px;
}
.empty h2{font-family:var(--serif);font-size:22px;font-weight:500;margin-bottom:8px}
.empty p{color:var(--ink-2);font-size:14px;margin-bottom:10px}
.empty .fine{font-size:12.5px;color:var(--ink-3);line-height:1.7}
.empty-actions{display:flex;flex-wrap:wrap;gap:10px;margin-top:20px}

/* ============ bottom action bar ============ */
.bottombar{
  position:relative;
  z-index:30;
  display:flex;
  align-items:center;
  gap:20px;
  padding:12px var(--pad-x);
  background:var(--surface);
  border-top:1px solid var(--line);
}
.picked{
  display:flex;
  align-items:center;
  gap:14px;
  min-width:0;
  flex:1 1 auto;
}
.picked-label{
  flex:none;
  font-size:12.5px;color:var(--ink-2);
  white-space:nowrap;
  font-variant-numeric:tabular-nums;
}
.picked-label b{color:var(--accent);font-weight:600}
.picked-list{
  display:flex;
  align-items:center;
  gap:8px;
  min-width:0;
  overflow-x:auto;
  padding:4px 4px 3px;
  scrollbar-width:none;
}
.picked-list::-webkit-scrollbar{display:none}
.picked-empty{font-size:12.5px;color:var(--ink-3)}
.pick{position:relative;flex:none;width:44px;height:44px}
.pick-open{
  display:block;width:100%;height:100%;
  padding:3px;
  border:1px solid var(--line);
  border-radius:var(--r-sm);
  background:var(--surface);
  transition:border-color .15s;
}
.pick-open:hover{border-color:var(--line-strong)}
.pick-open img{display:block;width:100%;height:100%;object-fit:contain}
.pick-n{
  position:absolute;left:1px;top:1px;
  min-width:14px;height:14px;
  padding:0 3px;
  display:grid;place-items:center;
  border-radius:7px;
  background:var(--accent);color:#fff;
  font-size:9.5px;font-weight:600;
  font-variant-numeric:tabular-nums;
}
.pick-x{
  position:absolute;right:-4px;top:-4px;
  width:16px;height:16px;
  display:grid;place-items:center;
  border-radius:50%;
  background:var(--ink);color:#fff;
  font-size:11px;line-height:1;
  opacity:0;
  transition:opacity .12s;
}
.pick:hover .pick-x,.pick-x:focus-visible{opacity:1}
.bar-actions{display:flex;align-items:center;gap:10px;flex:none}
.bar-hint{
  font-size:11.5px;color:var(--ink-3);
  white-space:nowrap;margin-right:4px;
}
.btn{
  height:40px;
  padding:0 16px;
  display:inline-flex;align-items:center;justify-content:center;gap:8px;
  border-radius:var(--r-md);
  border:1px solid transparent;
  font-size:13.5px;font-weight:500;
  white-space:nowrap;
  transition:background .15s,border-color .15s,color .15s;
}
.btn-primary{background:var(--accent);color:#fff}
.btn-primary:hover{background:var(--accent-deep)}
.btn-primary:disabled{background:var(--line-strong);cursor:not-allowed}
.btn-quiet{border-color:var(--line-strong);color:var(--ink-2);background:var(--surface)}
.btn-quiet:hover{background:var(--surface-2);color:var(--ink)}
.btn-quiet kbd{opacity:.4}
.btn-primary kbd{opacity:.7}

/* ============ preview dialog ============ */
dialog{
  color:var(--ink);
  font-family:var(--sans);
}
dialog.preview{
  width:min(960px,94vw);
  padding:0;
  border:1px solid var(--line);
  border-radius:var(--r-lg);
  background:var(--surface);
  box-shadow:0 24px 64px rgba(29,27,24,.2);
  overflow:hidden;
}
dialog::backdrop{background:rgba(29,27,24,.44)}
.preview-head{
  display:flex;align-items:flex-start;justify-content:space-between;gap:16px;
  padding:16px 18px 14px;
  border-bottom:1px solid var(--line);
}
.preview-kicker{
  font-size:12px;color:var(--ink-3);
  font-variant-numeric:tabular-nums;
  display:flex;align-items:center;gap:8px;
  margin-bottom:2px;
}
.preview-kicker .dot{width:3px;height:3px;border-radius:50%;background:var(--line-strong)}
.preview-title{
  font-family:var(--serif);
  font-size:19px;font-weight:500;
  display:flex;align-items:baseline;gap:8px;
}
.preview-title span{
  font-family:var(--sans);
  font-size:12.5px;font-weight:400;color:var(--ink-3);
}
.icon-btn{
  width:32px;height:32px;flex:none;
  display:grid;place-items:center;
  border-radius:var(--r-md);
  border:1px solid transparent;
  color:var(--ink-2);
  transition:background .15s,color .15s;
}
.icon-btn:hover{background:var(--surface-2);color:var(--ink)}
.preview-body{
  display:grid;
  grid-template-columns:44px minmax(0,1fr) 44px;
  align-items:center;
  gap:8px;
  padding:16px;
  background:var(--surface-2);
}
.preview-stage{
  display:grid;place-items:center;
  height:min(60vh,520px);
  padding:20px;
  background:var(--surface);
  border:1px solid var(--line);
  border-radius:var(--r-md);
}
.preview-stage img{max-width:100%;max-height:100%;min-width:0;min-height:0;object-fit:contain}
.pv-nav{
  width:44px;height:44px;
  display:grid;place-items:center;
  border-radius:50%;
  border:1px solid var(--line);
  background:var(--surface);
  color:var(--ink-2);
  font-size:20px;line-height:1;
  transition:border-color .15s,color .15s;
}
.pv-nav:hover{border-color:var(--accent);color:var(--accent)}
.preview-foot{
  display:flex;align-items:center;justify-content:space-between;gap:16px;
  padding:12px 18px;
  border-top:1px solid var(--line);
}
.pv-meta{
  display:flex;flex-wrap:wrap;gap:6px 20px;
  font-size:12.5px;color:var(--ink-3);
}
.pv-meta div{display:flex;gap:6px}
.pv-meta dt{color:var(--ink-3)}
.pv-meta dd{color:var(--ink-2)}
.pv-meta .src{max-width:36ch;overflow:hidden;white-space:nowrap;text-overflow:ellipsis}
.pv-toggle[aria-pressed="true"]{background:var(--accent-soft);border-color:var(--accent);color:var(--accent-deep)}

/* keys dialog */
dialog.keys{
  width:min(420px,92vw);
  padding:0;
  border:1px solid var(--line);
  border-radius:var(--r-lg);
  background:var(--surface);
  box-shadow:0 24px 64px rgba(29,27,24,.2);
}
.keys-head{
  display:flex;align-items:center;justify-content:space-between;
  padding:16px 18px;
  border-bottom:1px solid var(--line);
}
.keys-head h2{font-size:15px;font-weight:600}
.keys-body{padding:8px 18px 16px;display:grid;gap:0}
.keyrow{
  display:flex;align-items:center;justify-content:space-between;gap:16px;
  padding:9px 0;
  font-size:13px;color:var(--ink-2);
  border-bottom:1px solid var(--line);
}
.keyrow:last-child{border-bottom:0}
.keyrow span{display:flex;gap:4px}
.keyrow kbd{opacity:.6;font-size:11.5px;padding:3px 6px}

/* confirm dialog */
dialog.confirm{
  width:min(360px,90vw);
  padding:0;
  border:1px solid var(--line);
  border-radius:var(--r-lg);
  background:var(--surface);
  box-shadow:0 24px 64px rgba(29,27,24,.2);
}
.confirm-body{padding:20px 20px 8px}
.confirm-body h2{font-size:16px;font-weight:600}
.confirm-body p{margin-top:6px;font-size:13px;color:var(--ink-2);line-height:1.6}
.confirm-foot{display:flex;justify-content:flex-end;gap:8px;padding:14px 20px 18px}

/* toast */
.toast{
  position:fixed;
  left:50%;bottom:96px;
  z-index:60;
  transform:translate(-50%,10px);
  padding:9px 16px;
  border-radius:999px;
  background:var(--ink);
  color:#fff;
  font-size:13px;
  opacity:0;
  pointer-events:none;
  transition:opacity .18s,transform .18s;
  max-width:calc(100vw - 32px);
  text-align:center;
}
.toast[data-show="true"]{opacity:1;transform:translate(-50%,0)}
/* ============ responsive ============ */
.rail-scrim{
  position:fixed;
  inset:0;
  z-index:35;
  background:rgba(29,27,24,.36);
}

@media (max-width:1180px){
  :root{--pad-x:22px;--gap:16px}
  .bar-hint{display:none}
  .brand-sub{display:none}
}

@media (max-width:1024px){
  .workspace{grid-template-columns:minmax(0,1fr)}
  .rail{
    position:fixed;
    top:var(--topbar-h);
    bottom:0;
    left:0;
    width:min(300px,86vw);
    z-index:38;
    transform:translateX(-100%);
    visibility:hidden;
    transition:transform .22s ease,visibility .22s;
    box-shadow:0 12px 40px rgba(29,27,24,.14);
  }
  .app[data-rail="open"] .rail{transform:translateX(0);visibility:visible}
  .topbar-progress{margin-left:auto}
  .tilegrid{max-width:none}
}

@media (max-width:900px){
  .ghost-btn{display:none}
  .topbar-right .user-name{display:none}
  .meter{width:96px}
}

@media (max-width:768px){
  :root{--pad-x:16px;--gap:12px;--tile-min:142px;--topbar-h:56px}
  .topbar{padding:0 12px;gap:10px}
  .brand-text{display:none}
  .topbar-current{padding-left:10px;gap:7px}
  .topbar-glyph{font-size:24px}
  .topbar-line{font-size:10.5px}
  .topbar-sub{font-size:10px}
  .topbar-right .user-name{display:none}
  .ghost-btn{display:none}
  .meter{width:84px}
  .meter-text{font-size:11px}
  .tabsbar{padding:7px 16px}
  .segmented{overflow-x:auto;scrollbar-width:none}
  .segmented::-webkit-scrollbar{display:none}
  .seg{height:28px;padding:0 10px;font-size:12.5px}
  .bottombar{flex-wrap:wrap;gap:10px;padding:10px 16px}
  .picked{flex:1 1 100%;gap:10px}
  .picked-label{font-size:11.5px}
  .bar-actions{width:100%;gap:8px}
  .bar-actions .btn{flex:1 1 0;padding:0 10px}
  .btn{height:40px;font-size:13px}
  .toast{bottom:132px}
  .preview-body{grid-template-columns:34px minmax(0,1fr) 34px;padding:10px;gap:4px}
  .preview-stage{height:48vh;padding:10px}
  .pv-nav{width:34px;height:34px;font-size:17px}
  .preview-foot{flex-wrap:wrap;gap:10px;padding:10px 14px}
  .pv-meta{font-size:11.5px;gap:4px 14px}
  .pv-toggle{flex:1 1 100%}
  .preview-head{padding:12px 14px}
}

@media (max-width:520px){
  .brand{display:none}
  .logout-text{display:none}
  .logout-btn{padding:0 7px}
  .meter{display:none}
  .meter-text{display:none}
  .topbar-progress{gap:0}
  .topbar-current{padding-left:0;border-left:0;gap:6px}
  .topbar-glyph{font-size:22px}
  .topbar-line{font-size:10px}
  .topbar-current .type-pill{display:none}
  .tilegrid{grid-template-columns:repeat(2,minmax(0,1fr));padding:10px 12px 28px;gap:10px}
  .tile-media{padding:10px}
  .tile-cap{padding:16px 34px 6px 8px;font-size:10px;gap:5px}
  .tile-badge{top:5px;left:5px;min-width:20px;height:20px;border-radius:10px;font-size:10.5px}
  .tile-zoom{opacity:1;width:24px;height:24px;bottom:4px;right:4px}
  .tabsbar{padding:6px 12px}
  .bottombar{padding:8px 12px 10px}
  .bar-actions .btn kbd{display:none}
  .picked-list{gap:6px}
  .pick{width:40px;height:40px}
  .empty{margin-top:4vh}
  .empty h2{font-size:19px}
  .keys-body{padding:4px 14px 12px}
}

@media (prefers-reduced-motion:reduce){
  *,*::before,*::after{
    transition-duration:.01ms !important;
    animation-duration:.01ms !important;
    scroll-behavior:auto !important;
  }
}

.rail-scrim[hidden]{display:none}
</style>
