<script setup>
import { ref, computed, onMounted, onUnmounted, nextTick, watch } from 'vue'
import WorldMap from '../components/WorldMap.vue'
import { adminApi, getAdminToken, setAdminToken, clearAdminToken } from '../api'
import { autoFillHoles, removeSpecks, smoothEdges, detectMode, extractStrokeCurves, pointInPolygon, runRepairPipeline, runRepairStep, effectiveScale, recommendedScale } from '../lib/imageRepair'
import { toImageData } from '../lib/repairWorkerCore'
import {
  segModeAt, curvAt, arcSideAt, curveSegmentControls, strokesToSvg, svgToStrokes,
  imageStrokesToBoard, boardStrokesToImage, vectorOverlayRect,
} from '../lib/curveGeometry'
import {
  repairEditModeState, capturePreviewUi, previewUiOnRevert, shouldMarkVectorStale,
  isRepairLibraryItem, repairFlowState, maxPolylineDeviation, countCurveAnchors,
} from '../lib/repairEditorState'

const PAGE_META = {
  overview: { title: '数据总览', sub: '字库、选票与客户端运行的实时观测', crumb: '总览' },
  analytics: { title: '统计分析', sub: '覆盖、趋势、画像、质量与长尾的全量分析', crumb: '统计分析' },
  repair: { title: '字库修复', sub: '基础字库与修复库：逐字检查字迹，一键七步修复后另存版本', crumb: '字库修复' },
  good: { title: '好字库', sub: '用户选出的好字，按当前修复版本展示', crumb: '好字库' },
  selections: { title: '选票明细', sub: '按字、书体与人群筛选真实选票记录', crumb: '选票明细' },
  users: { title: '用户管理', sub: '真实注册用户与行为统计', crumb: '用户' },
  audits: { title: '审计日志', sub: '管理员操作记录，只读留存', crumb: '审计日志' },
  settings: { title: '设置', sub: '账号安全、数据概览与导出', crumb: '设置' },
}

const ACTION_LABELS = {
  'admin.login': '管理员登录',
  'admin.change_password': '修改管理员密码',
  'admin.logout': '管理员退出',
  'admin.reset_user_password': '重置用户密码',
  'admin.disable_user': '禁用用户',
  'admin.enable_user': '启用用户',
  'admin.activate_user': '激活用户',
  'admin.delete_user': '删除用户',
  'admin.export_csv': '导出CSV',
  'admin.image_repair': '修复图片',
  'admin.image_restore': '还原图片',
  'admin.client_release_create': '发布客户端版本',
  'admin.client_release_enable': '启用客户端版本',
  'admin.client_release_disable': '停用客户端版本',
  'admin.client_feedback_status': '处理客户端反馈',
  'client.feedback': '客户端反馈',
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
const RAIL_COLLAPSED_KEY = 'gz-admin-rail-collapsed'
function readRailCollapsed() { try { return localStorage.getItem(RAIL_COLLAPSED_KEY) === '1' } catch { return false } }
const railCollapsed = ref(readRailCollapsed())
const groupOpen = ref({ data: true, manage: true })
const libraryOpen = ref(true)
const libraryFlyoutOpen = ref(false)
const libraryFlyoutStyle = ref({ top: '0px', left: '0px' })
const libraryBtnRef = ref(null)
const exportOpen = ref(false)
const exportWrap = ref(null)
const exportBtnRef = ref(null)
const exportMenuStyle = ref({ top: '0px', left: '0px', minWidth: '180px' })

const overview = ref(null)
const stats = ref(null)
const analytics = ref(null)
const quality = ref(null)
const qualityLoading = ref(false)
const clientMap = ref({ mode: 'all', total: 0, mapped: 0, points: [] })
const clientMapMode = ref('all')
const loginLogs = ref({ items: [], total: 0, page: 1, pageSize: 20, q: '' })
let loginLogTimer = null
const lastUpdatedAt = ref(null)
const overviewUpdating = ref(false)
const overviewError = ref('')
const ovMoreOpen = ref(false)
const ovMoreTrigger = ref(null)
let overviewVisHandler = null
const releases = ref({ items: [], total: 0, page: 1, pageSize: 20, q: '' })
const feedbacks = ref({ items: [], total: 0, page: 1, pageSize: 20, q: '', status: '' })
const releaseForm = ref({ app_name:'XuanziDesktop', platform:'all', version:'', min_supported:'', rollout_percent:100, channel:'stable', download_url:'', sha256:'', notes:'', force_update:false, enabled:true })
const releaseSaving = ref(false)
const feedbackSavingId = ref(0)
const analyticsLoading = ref(false)
const recent = ref([])
const filterOptions = ref({ styles: [], chars: [], userTypes: [], ageGroups: [] })

const users = ref({ items: [], total: 0, page: 1, pageSize: 20, q: '', userType: '', status: '', activation: '' })
const sels = ref({ items: [], total: 0, page: 1, pageSize: 25, q: '', char: '', style: '', user_type: '', age_group: '', user_id: 0, user_label: '' })
const audits = ref({ items: [], total: 0, page: 1, pageSize: 20, q: '', action: '' })
const loginLogPages = computed(() => Math.max(1, Math.ceil((loginLogs.value.total || 0) / (loginLogs.value.pageSize || 1))))
const overviewOnlineRate = computed(() => {
  const active = overview.value?.clientsActive || 0
  if (!active) return 0
  return Math.round(((overview.value?.clientsOnline || 0) / active) * 100)
})
const overviewAvgImages = computed(() => {
  const c = overview.value?.chars || 0
  return c ? ((overview.value?.images || 0) / c).toFixed(1) : '0'
})
const overviewLastUpdatedLabel = computed(() => {
  if (!lastUpdatedAt.value) return '?'
  const d = new Date(lastUpdatedAt.value)
  return d.toLocaleTimeString('zh-CN', { hour12: false })
})
const overviewStale = computed(() => !!(lastUpdatedAt.value && (Date.now() - lastUpdatedAt.value > 60000)))
const overviewStatusText = computed(() => {
  if (overviewError.value) return `更新失败 · 上次更新 ${overviewLastUpdatedLabel.value}`
  if (overviewStale.value) return `数据可能已过期 · 上次更新 ${overviewLastUpdatedLabel.value}`
  return `上次更新 ${overviewLastUpdatedLabel.value}`
})
const good = ref({ items: [], total: 0, page: 1, pageSize: 24, char: '', style: '', userId: 0, loading: false })
const repair = ref({
  items: [], total: 0, page: 1, pageSize: 24, q: '', char: '', style: '', state: '',
  loading: false, loadingImage: false, saving: false,
  activeId: 0, active: null, mode: 'transparent',
  dirty: false, tool: 'brush', size: 16,
  // 边缘曲线：外曲线逐笔画，内曲线为笔画内空白；activeStroke 为当前选中笔画下标
  // curveSpace: 'image'=坐标相对导出图；'board'=含 1.25 留白的工作板坐标，导出需减 crop 偏移
  curves: { strokes: [], dragging: null, selectedAnchor: null, selectedAnchors: [], marquee: null, selectedSegment: null, version: 0, draft: null, curveSpace: 'image' },
  activeStroke: 0, showCurves: false, curveSmooth: 3, curveAddMode: false, curveDrawMode: false, curveDrawTarget: 'outer', hideImageForCurve: false,
  vectorTool: 'select', // vector mode: select | add-stroke | carve-hole
  simplifyTol: 2,
  // 位图（补笔/擦除/去杂）已改动但矢量尚未按新像素重建；保存时会强制重建，避免落库 SVG 与落库位图不一致。
  pixelsStale: false,
  maxHoleArea: 64, maxSpeckArea: 8,
  // 修复倍数：默认按图片尺寸自适应（避免 10 倍卡顿），用户可手动选择；
  // appliedScale 为相对原图已放大的累计倍数（保存时上报）
  requestedScale: 5, appliedScale: 1, runningAuto: false,
  // 分步修复：记录每步是否已执行，便于人工逐步微调
  runningStep: '', stepDone: {},
  // 矢量图：由曲线序列化得到，stale 表示像素已变化但矢量尚未同步
  vectorText: '', vectorMode: 'raster', vectorStale: false,
  zoom: 1, fit: true, showOriginal: false,
  status: '从左侧选择一张字迹开始修复',
})
const repairCanvasEl = ref(null)
const repairCurveEl = ref(null)
const repairStageEl = ref(null)
const repairEditorEl = ref(null)
const repairMenuOpen = ref(false)
const spaceHeld = ref(false)
const panning = ref(false)
let panStart = null
const repairHist = ref({ undo: 0, redo: 0 })
const repairCanvasSize = ref({ w: 0, h: 0 })
// 当前图在工作板内的偏移；工作板按当前图 1.25 倍留白，保存时裁掉留白
const repairCrop = ref({ x: 0, y: 0 })
const repairCursor = ref({ show: false, x: 0, y: 0, d: 0 })
const repairOriginalUrl = ref('')
const vectorDataUrl = computed(() => repair.value.vectorText
  ? `data:image/svg+xml;charset=utf-8,${encodeURIComponent(repair.value.vectorText)}`
  : '')
// SVG 使用导出图坐标，必须叠加在工作板里当前图的实际位置，不能写死 -10/+20。
const vectorOverlayStyle = computed(() => {
  const r = vectorOverlayRect(repairCrop.value, repairCanvasSize.value, repair.value.zoom)
  return { left: `${r.left}px`, top: `${r.top}px`, width: `${r.width}px`, height: `${r.height}px` }
})
const vectorStateLabel = computed(() => {
  if (!repair.value.vectorText) return '暂无矢量'
  if (repair.value.pixelsStale) return '像素已改·待重建'
  return repair.value.vectorStale ? '矢量待更新' : '矢量已就绪'
})
let vectorSyncTimer = 0
let repairCanvas = null
let repairCtx = null
let repairCurveCanvas = null
let repairCurveCtx = null
let repairUndo = []
let repairRedo = []
let vectorUndo = []
let vectorRedo = []
let painting = false
let lastPaintPt = null

/* ---------- 浮动工具条（B 版） ---------- */
const FLOAT_STEPS = [
  { key: 'grayscale', name: '灰度',       hot: false },
  { key: 'invert',    name: '反相',       hot: false },
  { key: 'background',name: '去背景杂点', hot: false },
  { key: 'upscale',   name: '放大',       hot: false },
  { key: 'curve',     name: '曲线',       hot: true  },
  { key: 'fill',      name: '补笔',       hot: true  },
  { key: 'erase',     name: '擦除',       hot: true  },
]
const floatBar = ref({ x: 16, y: 16, dragging: false, moved: false, pointerId: null, startX: 0, startY: 0, baseX: 0, baseY: 0 })
const floatStep = ref('')
const floatPanelOpen = ref(false)
const floatPreview = ref({ step: '', base: null, applied: false, running: false, timer: 0, token: 0, uiBefore: null })
const repairToolPanelCollapsed = ref(false)
const repairToolPanelDocked = ref(true)
const repairTab = ref('edit')
const floatPanelStyle = computed(() => {
  const left = Math.min(floatBar.value.x + 58, 99999)
  const top = Math.max(8, floatBar.value.y)
  return { left: left + 'px', top: top + 'px' }
})
const repairToolPanelStyle = computed(() => repairToolPanelDocked.value
  ? { right: '16px', top: '60px' }
  : { left: Math.max(0, floatBar.value.x) + 'px', top: Math.max(0, floatBar.value.y) + 'px' })
const activeToolChip = computed(() => {
  if (floatStep.value === 'fill') return 'brush'
  if (floatStep.value === 'erase') return 'eraser'
  if (floatStep.value) return floatStep.value
  if (repair.value.tool === 'brush') return 'brush'
  if (repair.value.tool === 'eraser') return 'eraser'
  return 'curve'
})
const activeToolPane = computed(() => {
  if (floatStep.value) return floatStep.value
  if (repair.value.tool === 'brush') return 'fill'
  if (repair.value.tool === 'eraser') return 'erase'
  return 'curve'
})
const activeFloatStepMeta = computed(() => FLOAT_STEPS.find(s => s.key === floatStep.value) || null)
// 七步流程引导条：只读展示固定顺序、当前位置与下一步，不改变任何编辑行为。
const repairFlow = computed(() => repairFlowState({
  stepDone: repair.value.stepDone,
  currentKey: activeToolPane.value,
  selected: !!repair.activeId,
}))

function clearFloatPreviewTimer() {
  if (floatPreview.value.timer) { clearTimeout(floatPreview.value.timer); floatPreview.value.timer = 0 }
}
function resetFloatPreviewSession() {
  clearFloatPreviewTimer()
  floatPreview.value.step = ''
  floatPreview.value.base = null
  floatPreview.value.applied = false
  floatPreview.value.running = false
  floatPreview.value.uiBefore = null
  floatPreview.value.token++
}
function applyPreviewUi(snap) {
  const ui = previewUiOnRevert(snap)
  repair.value.vectorMode = ui.vectorMode
  repair.value.tool = ui.tool
  floatStep.value = ui.floatStep
}
function commitFloatPreviewIfApplied() {
  if (floatPreview.value.applied && floatPreview.value.base) {
    repairUndo.push(floatPreview.value.base)
    if (repairUndo.length > 16) repairUndo.shift()
    repairRedo = []
    updateRepairHist()
  }
}
function openFloatStep(step) {
  if (!step) return
  if (floatStep.value === step && floatPanelOpen.value) {
    closeFloatPanel(true)
    return
  }
  if (floatPreview.value.applied && floatPreview.value.base) {
    commitFloatPreviewIfApplied()
  }
  resetFloatPreviewSession()
  floatStep.value = step
  floatPanelOpen.value = true
}
function closeFloatPanel(keepResult = true) {
  if (!keepResult) { revertFloatPreview(); return }
  if (floatPreview.value.applied && floatPreview.value.base) {
    commitFloatPreviewIfApplied()
  }
  resetFloatPreviewSession()
  floatPanelOpen.value = false
}
function beginFloatPreviewSession(step) {
  if (floatPreview.value.step !== step || !floatPreview.value.base) {
    if (floatPreview.value.applied && floatPreview.value.base) {
      commitFloatPreviewIfApplied()
      floatPreview.value.base = null
      floatPreview.value.applied = false
    }
    const base = captureRepairSnapshot()
    if (!base) return null
    floatPreview.value.step = step
    floatPreview.value.base = base
    floatPreview.value.applied = false
    floatPreview.value.uiBefore = capturePreviewUi(repair.value.vectorMode, repair.value.tool, floatStep.value)
  } else {
    restoreRepairSnapshot(floatPreview.value.base)
    floatPreview.value.applied = false
  }
  return floatPreview.value.base
}
function scheduleFloatPreview(step) {
  clearFloatPreviewTimer()
  floatPreview.value.timer = window.setTimeout(() => {
    floatPreview.value.timer = 0
    runFloatStepPreview(step)
  }, 220)
}
function buildStepOptions(step, base) {
  const opts = {
    mode: repair.value.mode,
    maxHoleArea: repair.value.maxHoleArea,
    maxSpeckArea: repair.value.maxSpeckArea,
    factor: Math.max(1, Number(repair.value.requestedScale) || 1),
    appliedScale: base?.scale || Math.max(1, Number(repair.value.appliedScale) || 1),
  }
  if (step === 'background') { opts.makeTransparent = true; opts.pureBlackInk = true }
  if (step === 'curve') {
    opts.epsilon = 1.0
    opts.minHoleArea = 16
    opts.smooth = repair.value.curveSmooth
  }
  return opts
}
function stepNoop(step, st) {
  return (step === 'grayscale' && !st.grayscale)
    || (step === 'invert' && !st.inverted)
    || (step === 'background' && !st.removedSpecks && !st.transparentized && !st.blackened)
    || (step === 'fill' && !st.filledHoles && !st.whitePixels)
    || (step === 'erase' && !st.removedSpecks && !st.smoothedPixels)
}
async function applyRepairStepResult(step, result, { preview = false } = {}) {
  const st = result.stats || {}
  putRepairStepImage(result)
  // 任一步都改写了工作板像素；后续分支若已重建曲线会清掉该标记。
  markRepairVectorStale()
  repair.value.pixelsStale = true
  if (step === 'upscale') repair.value.appliedScale = Math.max(1, result.scale)
  repair.value.mode = result.mode

  if (step === 'curve') {
    adoptGeneratedCurves(result.strokes)
    repair.value.pixelsStale = false
    // activeToolPane 由 floatStep 派生；进入矢量曲线面板必须同时写它的来源。
    const ui = repairEditModeState('vector', repair.value.tool)
    repair.value.tool = ui.tool
    repair.value.vectorMode = 'vector'
    floatStep.value = ui.floatStep
    repair.value.stepDone = { ...repair.value.stepDone, curve: true }
  } else if (step === 'upscale') {
    // 放大后立即矢量化：生成曲线并进入矢量编辑（推翻旧“放大不自动生成曲线”行为）。
    invalidateCurves()
    regenerateCurvesFromPixels({ silent: true })
    const ui = repairEditModeState('vector', repair.value.tool)
    repair.value.tool = ui.tool
    repair.value.vectorMode = 'vector'
    floatStep.value = ui.floatStep
    repair.value.stepDone = { ...repair.value.stepDone, upscale: true, curve: repair.value.curves.strokes.length > 0 }
    repair.value.status = preview
      ? '放大预览完成，已自动生成矢量曲线，可直接微调'
      : '放大完成，已自动生成矢量曲线，可直接微调'
  } else {
    const canAutoCurve = (Number(repair.value.appliedScale) || 1) > 1 || (['fill', 'erase'].includes(step) && repair.value.curves.strokes.length > 0)
    if (canAutoCurve) {
      regenerateCurvesFromPixels({ silent: true })
    } else {
      invalidateCurves()
    }
    if (step === 'fill' || step === 'erase') {
      repair.value.tool = step === 'fill' ? 'brush' : 'eraser'
      repair.value.curveDrawMode = false
      repair.value.curveAddMode = false
    }
    repair.value.stepDone = { ...repair.value.stepDone, [step]: true, curve: repair.value.curves.strokes.length > 0 }
  }
  if (step !== 'upscale') repair.value.stepDone = { ...repair.value.stepDone, [step]: true }
  repair.value.dirty = true
  await nextTick(); syncCurveCanvas(); fitRepair(); drawRepairCurves()
  return { stats: st }
}

async function runFloatStepPreview(step) {
  if (!repair.value.activeId || !repairCtx || repair.value.runningAuto || repair.value.runningStep) return
  if (!REPAIR_STEP_ORDER.includes(step)) return
  if (bitmapEditingDisabled.value && step !== 'curve') { toast('当前处于矢量编辑模式，位图编辑工具不可用，请切换到位图编辑后再操作'); return }
  const base = beginFloatPreviewSession(step)
  if (!base) return
  const token = ++floatPreview.value.token
  floatPreview.value.running = true
  repair.value.status = '预览中：' + REPAIR_STEP_LABELS[step] + '…'
  try {
    const src = repairCtx.getImageData(repairCrop.value.x, repairCrop.value.y, repairCanvasSize.value.w, repairCanvasSize.value.h)
    const result = await runRepairStepAsync(step, src, buildStepOptions(step, base))
    if (token !== floatPreview.value.token) return
    const st = result.stats || {}
    if (stepNoop(step, st)) {
      restoreRepairSnapshot(base)
      applyPreviewUi(floatPreview.value.uiBefore)
      floatPreview.value.applied = false
      repair.value.stepDone = { ...repair.value.stepDone, [step]: true }
      repair.value.status = REPAIR_STEP_LABELS[step] + '：当前图已满足要求，无需改动'
      return
    }
    await applyRepairStepResult(step, result, { preview: true })
    if (token !== floatPreview.value.token) return
    floatPreview.value.applied = true
    let msg = REPAIR_STEP_LABELS[step] + '预览'
    if (step === 'grayscale') msg += '：调整 ' + (st.grayscale || 0) + ' 个像素'
    if (step === 'invert') msg += st.inverted ? '：已反相为白底黑字' : '：已是白底黑字'
    if (step === 'background') msg += '：去 ' + (st.removedSpecks || 0) + ' 个杂点（背景转透明）'
    if (step === 'upscale') msg += '：累计 ' + repair.value.appliedScale + ' 倍'
    if (step === 'curve') msg += '：' + ((st.strokes) || 0) + ' 条曲线'
    if (step === 'fill') msg += '：补 ' + (st.filledHoles || 0) + ' 处空洞'
    if (step === 'erase') msg += '：去 ' + (st.removedSpecks || 0) + ' 个杂点 / 平滑 ' + (st.smoothedPixels || 0) + ' 像素'
    repair.value.status = msg
  } catch (e) {
    if (token !== floatPreview.value.token) return
    restoreRepairSnapshot(base)
    applyPreviewUi(floatPreview.value.uiBefore)
    floatPreview.value.applied = false
    repair.value.status = REPAIR_STEP_LABELS[step] + '预览失败：' + e.message
    toast(repair.value.status)
  } finally {
    if (token === floatPreview.value.token) floatPreview.value.running = false
  }
}
async function runFloatStepExecute(step) {
  if (!repair.value.activeId || !repairCtx || repair.value.runningAuto || repair.value.runningStep) return
  if (bitmapEditingDisabled.value && step !== 'curve' && step !== 'upscale') { toast('已进入矢量编辑，请使用曲线工具；如需重建可再次放大或一键修复'); return }
  if (floatPreview.value.step === step && floatPreview.value.applied && floatPreview.value.base) {
    commitFloatPreviewIfApplied()
    resetFloatPreviewSession()
    if (step === 'upscale') { floatStep.value = 'curve'; floatPanelOpen.value = true }
    toast(REPAIR_STEP_LABELS[step] + '已应用')
    return
  }
  clearFloatPreviewTimer()
  if (floatPreview.value.base && !floatPreview.value.applied) {
    restoreRepairSnapshot(floatPreview.value.base)
  }
  resetFloatPreviewSession()
  await runRepairStepManual(step)
}
function revertFloatPreview() {
  // 放大预览会临时进入矢量编辑；还原像素时必须同时还原预览前的模式/工具，
  // 否则会卡在矢量 TAB（矢量层已隐藏、位图工具被禁用）。
  if (floatPreview.value.base) {
    restoreRepairSnapshot(floatPreview.value.base)
    applyPreviewUi(floatPreview.value.uiBefore)
  }
  resetFloatPreviewSession()
  repair.value.status = '已还原本步预览'
  toast(repair.value.status)
}
function onFloatBarPointerDown(ev) {
  if (ev.button !== 0) return
  const handle = ev.target.closest('[data-float-handle]')
  if (!handle) return
  ev.preventDefault(); ev.stopPropagation()
  const b = floatBar.value
  if (repairToolPanelDocked.value) {
    const editor = repairEditorEl.value
    b.baseX = editor ? Math.max(8, editor.clientWidth - 244) : 16
    b.baseY = 60
    b.x = b.baseX; b.y = b.baseY
    repairToolPanelDocked.value = false
  }
  b.dragging = true; b.moved = false; b.pointerId = ev.pointerId
  b.startX = ev.clientX; b.startY = ev.clientY; b.baseX = b.x; b.baseY = b.y
  try { ev.currentTarget.setPointerCapture(ev.pointerId) } catch {}
}
function onFloatBarPointerMove(ev) {
  const b = floatBar.value
  if (!b.dragging) return
  ev.preventDefault(); ev.stopPropagation()
  const dx = ev.clientX - b.startX
  const dy = ev.clientY - b.startY
  if (Math.abs(dx) > 2 || Math.abs(dy) > 2) b.moved = true
  const editor = repairEditorEl.value
  const maxX = editor ? Math.max(8, editor.clientWidth - 236) : 2000
  const maxY = editor ? Math.max(60, editor.clientHeight - 56) : 2000
  b.x = Math.min(maxX, Math.max(0, b.baseX + dx))
  b.y = Math.min(maxY, Math.max(0, b.baseY + dy))
}
function onFloatBarPointerUp(ev) {
  const b = floatBar.value
  if (!b.dragging) return
  b.dragging = false
  try { ev.currentTarget.releasePointerCapture(ev.pointerId) } catch {}
}
function onFloatStepClick(step) {
  if (floatBar.value.moved) { floatBar.value.moved = false; return }
  openFloatStep(step)
}
function onFloatToolClick(tool, step) {
  if (floatBar.value.moved) { floatBar.value.moved = false; return }
  if (tool) selectTool(tool)
  openFloatStep(step)
}

let originalObjectUrl = ''
let repairTimer = null
let goodTimer = null
let repairRO = null
let repairFitRaf = 0
// 一键修复在 Worker 里跑，避免大图放大+曲线提取阻塞主线程。
let repairWorker = null
let repairWorkerSeq = 0

const userDrawerEl = ref(null)
const auditDrawerEl = ref(null)
const imgDlgEl = ref(null)
const confirmDlgEl = ref(null)
const discardDlgEl = ref(null)

const activeUser = ref(null)
const userRecent = ref([])
const activeAudit = ref(null)
const confirmState = ref(null)
const discardState = ref(null)
const imageList = ref([])
const imageIndex = ref(0)

const appVersionLabel = (import.meta.env.VITE_APP_VERSION || window.__PICK_APP_VERSION__ || 'web').toString().slice(0, 40)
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
function fmtDurationMs(ms) {
  const n = Number(ms)
  if (!Number.isFinite(n) || n < 0) return '—'
  const sec = Math.floor(n / 1000)
  const h = Math.floor(sec / 3600)
  const m = Math.floor((sec % 3600) / 60)
  const s2 = sec % 60
  if (h > 0) return `${h}小时${m}分`
  if (m > 0) return `${m}分${s2}秒`
  return `${s2}秒`
}
function eventLabel(ev) {
  const m = { client_online: '上线', client_offline: '下线', login: '登录', logout: '退出' }
  return m[ev] || ev || '—'
}
function logEventClass(ev) {
  if (ev === 'client_online') return 'online'
  if (ev === 'client_offline') return 'offline'
  return ['login', 'logout'].includes(ev) ? ev : 'other'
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
const repairPendingTotal = computed(() => Math.max(0, (overview.value?.images || 0) - (overview.value?.repairedImages || 0)))
const repairRepairedTotal = computed(() => overview.value?.repairedImages || 0)
const goodPages = computed(() => Math.max(1, Math.ceil((good.value.total || 0) / (good.value.pageSize || 1))))
// 一键修复实际会达到的累计倍数：按原图尺寸收敛到 1–100 与 8192/1600 万像素上限。
const plannedRepairScale = computed(() => {
  const applied = Math.max(1, Number(repair.value.appliedScale) || 1)
  const ow = Math.max(1, Math.round((repairCanvasSize.value.w || applied) / applied))
  const oh = Math.max(1, Math.round((repairCanvasSize.value.h || applied) / applied))
  const total = effectiveScale(ow, oh, applied * (Number(repair.value.requestedScale) || 1))
  return Math.max(applied, total)
})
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
const qualityRisk = computed(() => quality.value || { totals: {}, suspicious: [], lowCoverageChars: [], windowDays: 30 })
const navSelCount = computed(() => fmt(overview.value?.selections ?? sels.value.total))
const navGoodCount = computed(() => fmt(overview.value?.goodImages ?? good.value.total))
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
// 只有曲线工具才进入矢量编辑；补笔/擦除是独立位图笔刷，不能被曲线命中拦截。
const curveEditable = computed(() => repair.value.tool === 'curve')
// 七个工具彼此独立：放大后仍可执行灰度/反相/去背/补笔/擦除等位图步骤。
// 矢量单一轨制：一旦存在矢量曲线/矢量文本（或已矢量化），位图微调工具禁用；放大/一键修复/曲线仍可用。
const vectorized = computed(() => !!repair.value.curves.strokes.length || !!repair.value.vectorText)
const bitmapEditingDisabled = computed(() => repair.value.vectorMode === 'vector')
const arcToggleLabel = computed(() => {
  const sel = repair.value.curves.selectedSegment
  if (!sel) return '翻弧'
  const s = activeCurve.value
  if (!s) return '翻弧'
  if (segModeAt(curveModes(s, sel.type, sel.hi), sel.i) === 'line') return '直线段'
  return segmentArcLabel(s, sel.type, sel.hi, sel.i)
})
const anchorStats = computed(() => countCurveAnchors(repair.value.curves.strokes))
const curveSummary = computed(() => {
  const n = repair.value.curves.strokes.length
  if (!n) return '无曲线'
  const s = activeCurve.value
  const cur = countCurveAnchors(s ? [s] : [])
  return `第 ${repair.value.activeStroke + 1}/${n} 笔 · 锚点 ${cur.total}/${anchorStats.value.total} · 内曲线 ${s ? s.holes.length : 0}`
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
  // 先兑现挂起的确认 Promise，避免关闭弹窗后调用方永远等待
  if (confirmState.value) { const s = confirmState.value; confirmState.value = null; s.resolve(false) }
  if (discardState.value) { const s = discardState.value; discardState.value = null; s.resolve(false) }
  ;[userDrawerEl, auditDrawerEl, imgDlgEl, confirmDlgEl, discardDlgEl].forEach(r => { if (r.value?.open) r.value.close() })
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
  try { await adminApi.logout() } catch {}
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
async function loadClientMap(mode = clientMapMode.value) {
  clientMapMode.value = mode
  try {
    const d = await adminApi.clientMap(mode)
    clientMap.value = d || { mode, total: 0, mapped: 0, points: [] }
  } catch (e) {
    console.warn('loadClientMap failed', e)
  }
}
async function loadLoginLogs(p = loginLogs.value.page) {
  loginLogs.value.page = p
  const q = new URLSearchParams({ page: String(p), pageSize: String(loginLogs.value.pageSize), q: loginLogs.value.q || '' }).toString()
  try {
    const d = await adminApi.loginLogs(q)
    loginLogs.value = { ...loginLogs.value, ...d }
  } catch (e) {
    console.warn('loadLoginLogs failed', e)
  }
}

async function loadReleases(p = releases.value.page) {
  releases.value.page = p
  const q = new URLSearchParams({ page: String(p), pageSize: String(releases.value.pageSize), q: releases.value.q || '' }).toString()
  try { const d = await adminApi.clientReleases(q); releases.value = { ...releases.value, ...d } } catch (e) { if (!handleUnauthorized(e)) toast('加载版本失败：' + e.message) }
}
async function saveRelease() {
  if (!releaseForm.value.version.trim() || !releaseForm.value.download_url.trim()) { toast('请填写版本号和下载地址'); return }
  releaseSaving.value = true
  try {
    await adminApi.createClientRelease({ ...releaseForm.value, rollout_percent: Number(releaseForm.value.rollout_percent ?? 100) })
    toast('版本已发布')
    releaseForm.value = { ...releaseForm.value, version:'', min_supported:'', rollout_percent:100, channel: releaseForm.value.channel || 'stable', download_url:'', sha256:'', notes:'', force_update:false, enabled:true }
    await loadReleases(1)
  } catch (e) { if (!handleUnauthorized(e)) toast('发布失败：' + e.message) }
  finally { releaseSaving.value = false }
}
async function toggleRelease(r) {
  try { await adminApi.toggleClientRelease(r.id); toast(r.enabled ? '已停用版本' : '已启用版本'); await loadReleases(releases.value.page) } catch (e) { if (!handleUnauthorized(e)) toast('操作失败：' + e.message) }
}
async function loadFeedbacks(p = feedbacks.value.page) {
  feedbacks.value.page = p
  const params = new URLSearchParams({ page: String(p), pageSize: String(feedbacks.value.pageSize), q: feedbacks.value.q || '' })
  if (feedbacks.value.status) params.set('status', feedbacks.value.status)
  try { const d = await adminApi.clientFeedback(params.toString()); feedbacks.value = { ...feedbacks.value, ...d } } catch (e) { if (!handleUnauthorized(e)) toast('加载反馈失败：' + e.message) }
}
async function saveFeedback(row, patch = {}) {
  feedbackSavingId.value = row.id
  try {
    const payload = {
      status: patch.status ?? row.status ?? 'open',
      admin_note: patch.admin_note ?? row.admin_note ?? '',
      admin_reply: patch.admin_reply ?? row.admin_reply ?? '',
    }
    const res = await adminApi.updateClientFeedbackStatus(row.id, payload)
    Object.assign(row, res.item || payload)
    toast('反馈已更新')
  } catch (e) { if (!handleUnauthorized(e)) toast('更新失败：' + e.message) }
  finally { feedbackSavingId.value = 0 }
}
async function setFeedbackStatus(row, status) {
  return saveFeedback(row, { status })
}
async function pollOverview(silent = true) {
  if (document.visibilityState === 'hidden' || page.value !== 'overview') return
  overviewUpdating.value = true
  try {
    const [o, map, logs] = await Promise.all([
      adminApi.overview(),
      adminApi.clientMap(clientMapMode.value),
      adminApi.loginLogs(new URLSearchParams({ page: String(loginLogs.value.page || 1), pageSize: String(loginLogs.value.pageSize || 20), q: loginLogs.value.q || '' }).toString()),
    ])
    overview.value = o || overview.value || {}
    clientMap.value = map || { mode: clientMapMode.value, total: 0, mapped: 0, points: [] }
    loginLogs.value = { ...loginLogs.value, ...(logs || {}) }
    lastUpdatedAt.value = Date.now()
    overviewError.value = ''
  } catch (e) {
    if (handleUnauthorized(e)) return
    overviewError.value = e?.message || '更新失败'
    if (!silent) toast('加载总览失败：' + (e?.message || '未知错误'))
  } finally {
    overviewUpdating.value = false
  }
}

function startLoginLogPolling() { startOverviewPolling() }
function startOverviewPolling() {
  stopOverviewPolling()
  loginLogTimer = setInterval(() => { void pollOverview(true) }, 15000)
  if (!overviewVisHandler) {
    overviewVisHandler = () => {
      if (document.visibilityState === 'visible' && page.value === 'overview') void pollOverview(true)
    }
    document.addEventListener('visibilitychange', overviewVisHandler)
  }
}
function stopLoginLogPolling() { stopOverviewPolling() }
function stopOverviewPolling() {
  if (loginLogTimer) { clearInterval(loginLogTimer); loginLogTimer = null }
}

async function loadOverview() {
  overviewUpdating.value = true
  overviewError.value = ''
  try {
    const [o, s, r, a] = await Promise.all([
      adminApi.overview(),
      adminApi.stats(),
      adminApi.selections('page=1&pageSize=4'),
      adminApi.audits('page=1&pageSize=1'),
    ])
    overview.value = o || {}
    stats.value = s || {}
    recent.value = r.items || []
    if (!audits.value.items.length) audits.value.total = a.total || 0
    await Promise.allSettled([loadClientMap(clientMapMode.value), loadLoginLogs(1)])
    lastUpdatedAt.value = Date.now()
    startOverviewPolling()
  } catch (e) {
    if (handleUnauthorized(e)) return
    overviewError.value = e?.message || '更新失败'
    toast('加载总览失败：' + (e?.message || '未知错误'))
  } finally {
    overviewUpdating.value = false
  }
}

async function ensureOverview() { if (!overview.value) await loadOverview() }

async function loadAnalytics() {
  analyticsLoading.value = true
  try {
    const [a, q] = await Promise.all([
      adminApi.analytics(),
      adminApi.quality(30).catch(() => null),
    ])
    analytics.value = a
    quality.value = q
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
  if (users.value.activation) p.set('activation', users.value.activation)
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
const libraryPages = new Set(['repair', 'good'])
function isLibraryActive() { return libraryPages.has(page.value) }
function toggleGroup(key) { groupOpen.value[key] = !groupOpen.value[key] }
function toggleLibrary() { libraryOpen.value = !libraryOpen.value }
function openLibraryAndGo(p) { libraryOpen.value = true; groupOpen.value.data = true; goPage(p) }
function canUseRailFlyout() { return railCollapsed.value && window.innerWidth > 1024 }
function showLibraryFlyout() {
  const el = libraryBtnRef.value
  if (!el || !canUseRailFlyout()) return
  exportOpen.value = false
  const r = el.getBoundingClientRect()
  const top = Math.min(r.top, window.innerHeight - 160)
  libraryFlyoutStyle.value = { top: top + 'px', left: (r.right + 8) + 'px' }
  libraryFlyoutOpen.value = true
}
function hideLibraryFlyout() { libraryFlyoutOpen.value = false }
function toggleLibraryFlyout() { libraryFlyoutOpen.value ? hideLibraryFlyout() : showLibraryFlyout() }
function showExportMenu() {
  const el = exportBtnRef.value
  if (!el) { exportOpen.value = !exportOpen.value; return }
  const r = el.getBoundingClientRect()
  const menuW = 200
  const left = railCollapsed.value ? Math.min(r.right + 8, window.innerWidth - menuW - 8) : r.left
  const top = railCollapsed.value ? Math.min(r.top, window.innerHeight - 140) : (r.bottom + 4)
  const width = railCollapsed.value ? menuW : r.width
  exportMenuStyle.value = { top: top + 'px', left: left + 'px', width: width + 'px' }
  exportOpen.value = !exportOpen.value
}
function onLibraryParentClick() {
  if (canUseRailFlyout()) { toggleLibraryFlyout(); return }
  toggleLibrary()
}
function toggleRailCollapsed() {
  railCollapsed.value = !railCollapsed.value
  try { localStorage.setItem(RAIL_COLLAPSED_KEY, railCollapsed.value ? '1' : '0') } catch {}
  exportOpen.value = false
  hideLibraryFlyout()
}
function onDocPointerDown(e) {
  if (!libraryFlyoutOpen.value) return
  const fly = e.target.closest && e.target.closest('.library-flyout')
  const btn = e.target.closest && e.target.closest('.nav-parent-main')
  if (!fly && !btn) hideLibraryFlyout()
}
function onGlobalResize() { hideLibraryFlyout(); exportOpen.value = false }
function onDocKeydown(e) {
  if (e.key === 'Escape' && libraryFlyoutOpen.value) { hideLibraryFlyout(); libraryBtnRef.value?.focus?.(); return }
}
function openOvMore(e) {
  ovMoreTrigger.value = e?.currentTarget || null
  ovMoreOpen.value = true
  document.body.style.overflow = 'hidden'
  nextTick(() => { document.querySelector('.ov-drawer .ov-drawer-close')?.focus?.() })
}
function closeOvMore() {
  ovMoreOpen.value = false
  document.body.style.overflow = ''
  nextTick(() => { ovMoreTrigger.value?.focus?.() })
}
function gotoPendingUsers() {
  users.value.activation = 'pending'
  users.value.page = 1
  goPage('users')
  loadUsers(1)
}
function focusOnlineClients() {
  if ((overview.value?.clientsOnline || 0) <= 0) return
  loadClientMap('online')
}

function goPage(p) {
  if (!PAGE_META[p]) p = 'overview'
  page.value = p
  railOpen.value = false
  exportOpen.value = false
  hideLibraryFlyout()
  if (libraryPages.has(p)) { libraryOpen.value = true; groupOpen.value.data = true }
  if (p === 'users' || p === 'audits' || p === 'settings') groupOpen.value.manage = true
  if (p === 'overview') loadOverview()
  else { stopLoginLogPolling() }
  if (p === 'analytics') loadAnalytics()
  else if (p === 'repair') { loadRepairImages(repair.value.page); nextTick(() => requestAnimationFrame(() => { if (repair.value.fit) fitRepair() })) }
  else if (p === 'good') loadGoodLibrary(1)
  else if (p === 'users') loadUsers(1)
  else if (p === 'selections') loadSelections(1)
  else if (p === 'audits') loadAudits(1)
  else if (p === 'settings') { ensureOverview(); loadReleases(1); loadFeedbacks(1); loadExportJobs(1); }
  if (p !== 'settings') stopExportJobsPolling()
}
function refreshPage() {
  if (page.value === 'overview') loadOverview()
  else if (page.value === 'analytics') loadAnalytics()
  else if (page.value === 'repair') loadRepairImages(repair.value.page)
  else if (page.value === 'good') loadGoodLibrary(good.value.page)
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
    if (users.value.status || users.value.activation) await loadUsers(users.value.page)
    loadOverview()
  } catch (e) {
    if (handleUnauthorized(e)) return
    toast(act + '失败：' + e.message)
  }
}

async function activateUser(u) {
  if (!u || u.activated) return
  const ok = await askConfirm({ title: '激活账号', text: `确认激活用户「${displayName(u)}」？激活后该账号可使用桌面端功能。`, okLabel: '激活' })
  if (!ok) return
  try {
    await adminApi.activateUser(u.id)
    u.activated = 1
    u.activated_at = new Date().toISOString().slice(0, 19).replace('T', ' ')
    if (activeUser.value?.id === u.id) {
      activeUser.value.activated = 1
      activeUser.value.activated_at = u.activated_at
    }
    toast('已激活')
    await loadUsers(users.value.page)
    loadOverview()
  } catch (e) {
    if (handleUnauthorized(e)) return
    toast('激活失败：' + e.message)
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

/* ---------- 好字库（选字策展视图） ---------- */
function goodQuery() {
  const p = new URLSearchParams()
  p.set('page', good.value.page)
  p.set('pageSize', good.value.pageSize)
  for (const k of ['char', 'style', 'userId']) if (good.value[k]) p.set(k, good.value[k])
  return p.toString()
}
function onGoodSearch() { clearTimeout(goodTimer); goodTimer = setTimeout(() => { good.value.page = 1; loadGoodLibrary() }, 320) }
function applyGoodFilter() { good.value.page = 1; loadGoodLibrary() }
function changeGoodPageSize() { good.value.page = 1; loadGoodLibrary() }
async function loadGoodLibrary(p) {
  if (p) good.value.page = p
  good.value.loading = true
  try {
    const d = await adminApi.goodLibrary(goodQuery())
    good.value.items = d.items || []
    good.value.total = d.total || 0
    good.value.page = d.page || good.value.page
    good.value.pageSize = d.pageSize || good.value.pageSize
  } catch (e) {
    if (!handleUnauthorized(e)) toast('好字库加载失败：' + e.message)
  } finally {
    good.value.loading = false
  }
}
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
// 仅已生成修复版本的条目才可“移出修复字库”；基础库条目保持原行为。
const selectedIsRepairItem = computed(() => isRepairLibraryItem(repair.value.active))
const isAdmin = computed(() => (me.value?.role === 'admin') || (me.value?.username === 'admin'))
function releaseOriginalUrl() {
  if (originalObjectUrl) { URL.revokeObjectURL(originalObjectUrl); originalObjectUrl = '' }
  repairOriginalUrl.value = ''
}
function updateRepairHist() {
  repairHist.value = { undo: repairUndo.length + vectorUndo.length, redo: repairRedo.length + vectorRedo.length }
}
function captureVectorSnapshot() {
  return {
    strokes: JSON.parse(JSON.stringify(repair.value.curves.strokes || [])),
    selectedAnchor: repair.value.curves.selectedAnchor ? { ...repair.value.curves.selectedAnchor } : null,
    selectedAnchors: Array.isArray(repair.value.curves.selectedAnchors) ? repair.value.curves.selectedAnchors.map(a => ({ ...a })) : [],
    selectedSegment: repair.value.curves.selectedSegment ? { ...repair.value.curves.selectedSegment } : null,
    activeStroke: repair.value.activeStroke,
    curveSpace: repair.value.curves.curveSpace,
    vectorText: repair.value.vectorText,
    vectorStale: repair.value.vectorStale,
    pixelsStale: repair.value.pixelsStale,
  }
}
function restoreVectorSnapshot(snap) {
  if (!snap) return
  repair.value.curves.strokes = JSON.parse(JSON.stringify(snap.strokes || []))
  repair.value.curves.selectedAnchor = snap.selectedAnchor ? { ...snap.selectedAnchor } : null
  repair.value.curves.selectedAnchors = Array.isArray(snap.selectedAnchors) ? snap.selectedAnchors.map(a => ({ ...a })) : (snap.selectedAnchor ? [{ ...snap.selectedAnchor }] : [])
  repair.value.curves.selectedSegment = snap.selectedSegment ? { ...snap.selectedSegment } : null
  repair.value.activeStroke = snap.activeStroke || 0
  repair.value.curves.curveSpace = snap.curveSpace || 'image'
  repair.value.vectorText = snap.vectorText || ''
  repair.value.vectorStale = !!snap.vectorStale
  repair.value.pixelsStale = !!snap.pixelsStale
  repair.value.showCurves = repair.value.curves.strokes.length > 0
  bumpCurveVersion({ keepVectorFresh: !snap.vectorStale, skipVectorSync: true })
  drawRepairCurves()
}
function snapshotVector() {
  const snap = captureVectorSnapshot()
  vectorUndo.push(snap)
  if (vectorUndo.length > 30) vectorUndo.shift()
  vectorRedo = []
  updateRepairHist()
  return true
}
// 撤销快照必须包含画布宽高与裁剪偏移：一键放大会改变画布尺寸，普通 ImageData 无法还原。
function captureRepairSnapshot() {
  if (!repairCtx || !repairCanvas) return null
  try {
    return {
      image: repairCtx.getImageData(0, 0, repairCanvas.width, repairCanvas.height),
      width: repairCanvas.width,
      height: repairCanvas.height,
      crop: { ...repairCrop.value },
      size: { ...repairCanvasSize.value },
      scale: Math.max(1, Number(repair.value.appliedScale) || 1),
      pixelsStale: !!repair.value.pixelsStale,
    }
  } catch { return null }
}
function restoreRepairSnapshot(snap) {
  if (!snap || !repairCanvas || !repairCtx) return
  const changed = repairCanvas.width !== snap.width || repairCanvas.height !== snap.height
  if (changed) {
    repairCanvas.width = snap.width
    repairCanvas.height = snap.height
  }
  if (snap.image.width !== repairCanvas.width || snap.image.height !== repairCanvas.height) return
  repairCtx.putImageData(snap.image, 0, 0)
  repairCrop.value = { ...snap.crop }
  repairCanvasSize.value = { ...snap.size }
  repair.value.appliedScale = snap.scale || 1
  repair.value.pixelsStale = !!snap.pixelsStale
  try { repair.value.mode = detectMode(snap.image) || repair.value.mode } catch { /* 保留当前底色判断 */ }
  if (changed) invalidateCurves()
  syncCurveCanvas()
  applyRepairZoom()
  drawRepairCurves()
}
function snapshotRepair() {
  const snap = captureRepairSnapshot()
  if (!snap) return false
  repairUndo.push(snap)
  if (repairUndo.length > 16) repairUndo.shift()
  repairRedo = []
  updateRepairHist()
  return true
}
/* ---------- 矢量图（SVG）联动 ---------- */
function adoptRepairVector(text, { restoreStrokes = false } = {}) {
  repair.value.vectorText = typeof text === 'string' && text.trim() ? text : ''
  repair.value.vectorStale = false
  if (!repair.value.vectorText) { repair.value.vectorMode = 'raster'; return false }
  if (restoreStrokes && (!repair.value.curves?.strokes?.length)) {
    try {
      const parsed = svgToStrokes(repair.value.vectorText)
      if (parsed.length) {
        const cloned = parsed.map(st => JSON.parse(JSON.stringify(st)))
        cloned.forEach(st => { ensureArcs(st); ensureSegModes(st); ensureSegCurvs(st); ensureHandles(st) })
        const boardStrokes = imageStrokesToBoard(cloned, repairCrop.value)
        repair.value.curves.strokes = boardStrokes
        repair.value.curves.curveSpace = 'board'
        repair.value.curves.selectedAnchor = null
        repair.value.curves.selectedAnchors = []
        repair.value.curves.selectedSegment = null
        repair.value.activeStroke = 0
        repair.value.showCurves = true
        return true
      }
    } catch { /* SVG parse failed, keep preview-only */ }
  }
  return false
}
function clearRepairVector() {
  repair.value.vectorText = ''
  repair.value.vectorStale = false
  repair.value.vectorMode = 'raster'
}
function markRepairVectorStale() {
  if (repair.value.vectorText) repair.value.vectorStale = true
}
function strokesForSvg(strokes) {
  if (repair.value.curves.curveSpace !== 'board') return strokes
  return boardStrokesToImage(strokes, repairCrop.value)
}
function serializeRepairVectorFromCurves() {
  const strokes = repair.value.curves.strokes || []
  if (!strokes.length) { clearRepairVector(); return '' }
  const text = strokesToSvg(strokesForSvg(strokes), {
    width: repairCanvasSize.value.w,
    height: repairCanvasSize.value.h,
    smooth: repair.value.curveSmooth,
  })
  adoptRepairVector(text)
  return text
}
/**
 * 统一接管“提取/生成出来的曲线”：提取器返回图像坐标，编辑器按工作板坐标绘制，
 * 因此这里加裁剪偏移；SVG 导出时再由 strokesForSvg 减回去。
 * 所有生成入口（生成曲线 / 七步曲线 / 放大后自动生成 / 像素变化后重建）都必须走这里。
 */
function adoptGeneratedCurves(strokes, { preserveActiveStroke = false } = {}) {
  if (repair.value.curves.draft) cancelCurveDraft()
  const prevActive = repair.value.activeStroke
  const cloned = (strokes || []).map(s => JSON.parse(JSON.stringify(s)))
  cloned.forEach(s => { ensureArcs(s); ensureSegModes(s); ensureSegCurvs(s); ensureHandles(s) })
  const boardStrokes = imageStrokesToBoard(cloned, repairCrop.value)
  repair.value.curves.strokes = boardStrokes
  repair.value.curves.curveSpace = 'board'
  repair.value.curves.dragging = null
  repair.value.curves.selectedAnchor = null
  repair.value.curves.selectedAnchors = []
  repair.value.curves.selectedSegment = null
  repair.value.activeStroke = preserveActiveStroke
    ? Math.min(prevActive, Math.max(0, boardStrokes.length - 1)) : 0
  repair.value.showCurves = boardStrokes.length > 0
  repair.value.dirty = true
  serializeRepairVectorFromCurves()
  bumpCurveVersion({ keepVectorFresh: true })
  return boardStrokes
}
// 像素编辑后曲线会失效；保存时按当前像素重新提取，保证落库矢量与落库位图一致。
function buildRepairVectorFromPixels() {
  if (!repairCtx) return ''
  const crop = repairCrop.value || { x: 0, y: 0 }
  const w = repairCanvasSize.value.w
  const h = repairCanvasSize.value.h
  if (w <= 0 || h <= 0) return ''
  const img = repairCtx.getImageData(crop.x, crop.y, w, h)
  const data = extractStrokeCurves(img, {
    mode: repair.value.mode, epsilon: 1.0,
    minHoleArea: 16, smooth: repair.value.curveSmooth,
    scale: Math.max(1, Number(repair.value.appliedScale) || 1),
  })
  const strokes = data.strokes || []
  if (!strokes.length) { clearRepairVector(); return '' }
  for (const s of strokes) {
    ensureArcs(s); ensureSegModes(s); ensureSegCurvs(s); ensureHandles(s)
  }
  const text = strokesToSvg(strokes, { width: w, height: h, smooth: repair.value.curveSmooth })
  adoptRepairVector(text)
  return text
}
function scheduleRepairVectorSync() {
  clearTimeout(vectorSyncTimer)
  vectorSyncTimer = window.setTimeout(() => {
    vectorSyncTimer = 0
    if (!repair.value.activeId || repair.value.vectorStale) return
    serializeRepairVectorFromCurves()
  }, 300)
}
function switchRepairEditMode(mode) {
  if (mode === 'vector') {
    // 任何位图文件都可直接进入矢量编辑：若尚无矢量曲线，先从当前像素自动生成。
    if (!repair.value.vectorText || repair.value.vectorStale || !repair.value.curves.strokes.length) {
      if (!repairCtx || !repair.value.activeId) {
        toast('请先选择字迹')
        return
      }
      const n = regenerateCurvesFromPixels({ silent: true })
      if (!n && !repair.value.vectorText) {
        toast('当前图像未提取到可编辑曲线，可先调整图像后重试')
        return
      }
    }
  }
  // activeToolPane 是 computed，只能写它的来源 floatStep；直接写 .value 会静默失败。
  const next = repairEditModeState(mode, repair.value.tool)
  repair.value.vectorMode = mode === 'vector' ? 'vector' : 'raster'
  repair.value.tool = next.tool
  floatStep.value = next.floatStep
  repair.value.curves.dragging = null
  if (mode === 'vector') {
    repair.value.showCurves = true
    floatPanelOpen.value = true
  } else {
    repair.value.curves.marquee = null
  }
  drawRepairCurves()
}
function toggleRepairVectorMode() {
  switchRepairEditMode(repair.value.vectorMode === 'vector' ? 'raster' : 'vector')
}
function downloadRepairVector() {
  if (!repair.value.vectorText || repair.value.vectorStale) {
    toast(repair.value.vectorText ? '矢量待更新，请保存或重新生成曲线后再导出' : '暂无矢量，请先生成曲线')
    return
  }
  const blob = new Blob([repair.value.vectorText], { type: 'image/svg+xml;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = `repair-${repair.value.activeId || 'result'}.svg`
  document.body.appendChild(a)
  a.click()
  a.remove()
  window.setTimeout(() => URL.revokeObjectURL(url), 1000)
  toast('已导出 SVG（矢量可无限放大）')
}

function invalidateCurves(message) {
  markRepairVectorStale()
  if (!repair.value.curves.strokes.length) { if (message) repair.value.status = message; return }
  repair.value.curves.strokes = []
  repair.value.curves.dragging = null
  repair.value.curves.selectedAnchor = null
  repair.value.curves.selectedAnchors = []
  repair.value.curves.selectedSegment = null
  repair.value.activeStroke = 0
  repair.value.showCurves = false
  drawRepairCurves()
  if (message) repair.value.status = message
}
function undoRepair() {
  if (!repairCtx) return
  // 矢量编辑优先撤销矢量快照
  if (vectorUndo.length) {
    const current = captureVectorSnapshot()
    if (current) vectorRedo.push(current)
    restoreVectorSnapshot(vectorUndo.pop())
    repair.value.dirty = true
    updateRepairHist()
    repair.value.status = '已撤销矢量修改'
    return
  }
  if (!repairUndo.length) return
  const current = captureRepairSnapshot()
  if (current) repairRedo.push(current)
  restoreRepairSnapshot(repairUndo.pop())
  repair.value.dirty = true
  updateRepairHist()
  // 放大后以矢量为准：撤销位图快照后保留当前矢量（避免被像素重提取覆盖）
  if ((Number(repair.value.appliedScale) || 1) > 1 && repair.value.curves.strokes.length) {
    repair.value.status = '已撤销上一步修改（矢量曲线保持不变）'
    bumpCurveVersion({ keepVectorFresh: true, skipVectorSync: true }); drawRepairCurves()
    return
  }
  regenerateCurvesFromPixels({ statusPrefix: '已撤销上一步修改' })
}
function redoRepair() {
  if (!repairCtx) return
  if (vectorRedo.length) {
    const current = captureVectorSnapshot()
    if (current) vectorUndo.push(current)
    restoreVectorSnapshot(vectorRedo.pop())
    repair.value.dirty = true
    updateRepairHist()
    repair.value.status = '已重做矢量修改'
    return
  }
  if (!repairRedo.length) return
  const current = captureRepairSnapshot()
  if (current) repairUndo.push(current)
  restoreRepairSnapshot(repairRedo.pop())
  repair.value.dirty = true
  updateRepairHist()
  if ((Number(repair.value.appliedScale) || 1) > 1 && repair.value.curves.strokes.length) {
    repair.value.status = '已重做修改（矢量曲线保持不变）'
    bumpCurveVersion({ keepVectorFresh: true, skipVectorSync: true }); drawRepairCurves()
    return
  }
  regenerateCurvesFromPixels({ statusPrefix: '已重做修改' })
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
  // 矢量模式不经过像素重采样，最高可放大到 100×；位图模式维持 16× 上限。
  const maxZoom = repair.value.vectorMode === 'vector' && repair.value.vectorText && !repair.value.vectorStale ? 100 : 16
  const next = Math.max(0.05, Math.min(maxZoom, z))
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
  if (!force && repair.value.activeId === item.id) {
    repairTab.value = 'edit'
    return
  }
  if (!force && repair.value.dirty) {
    const ok = await askDiscardUnsaved(item)
    if (!ok) return
  }
  repairTab.value = 'edit'
  repair.value.loadingImage = true
  repair.value.showOriginal = false
  releaseOriginalUrl()
  try {
    const blob = await adminApi.imageBlob(item.id, 'current')
    const bmp = await createImageBitmap(blob)
    const bw = bmp.width, bh = bmp.height
    const canvas = repairCanvasEl.value
    if (!canvas) throw new Error('编辑器尚未就绪')
    // 工作板 = 当前图（可能是 10 倍修复图）尺寸 × 1.25：图居中，四周各留 12.5% 空白。
    // 笔画紧贴图边，留白后才能把笔刷移动到笔画外侧；保存时按当前图尺寸裁出。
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
    repair.value.curves.curveSpace = 'image'
    repair.value.curves.dragging = null
    repair.value.curves.selectedAnchor = null
    repair.value.curves.selectedSegment = null
    repair.value.activeStroke = 0
    repair.value.showCurves = false
    repairUndo = []
    repairRedo = []
    updateRepairHist()
    repairCanvasSize.value = { w: bw, h: bh }
    const fresh = findRepairItem(item.id) || item
    repair.value.activeId = item.id
    repair.value.active = { ...fresh }
    clearRepairVector()
    repair.value.pixelsStale = false
    let restoredFromVector = false
    if (fresh?.hasVector || item?.hasVector) {
      try { restoredFromVector = !!adoptRepairVector(await adminApi.imageVectorText(item.id), { restoreStrokes: true }) }
      catch { /* 矢量读取失败不影响位图编辑 */ }
    }
    repair.value.appliedScale = Math.max(1, Number(fresh?.repair_scale) || 1)
    // 默认倍数按当前图尺寸反推（输出不超过 200 万像素）；载入新图时重置，用户随后可自行调整
    repair.value.requestedScale = recommendedScale(bw, bh)
    repair.value.stepDone = {}
    repair.value.runningStep = ''
    repair.value.dirty = false
    repair.value.fit = true
    repair.value.zoom = 1
    if (restoredFromVector) {
      const ui = repairEditModeState('vector', repair.value.tool)
      repair.value.tool = ui.tool
      repair.value.vectorMode = 'vector'
      floatStep.value = ui.floatStep
      repair.value.stepDone = { ...repair.value.stepDone, curve: true }
      repair.value.status = `已载入 ${bw}×${bh}` + (repair.value.appliedScale > 1 ? `（${repair.value.appliedScale} 倍高清）` : '') + '，已恢复可编辑矢量曲线'
    } else {
      repair.value.status = `已载入 ${bw}×${bh}` + (repair.value.appliedScale > 1 ? `（${repair.value.appliedScale} 倍高清）` : '') + '，可一键修复或手动调整'
    }
    await nextTick()
    syncCurveCanvas()
    fitRepair()
    if (restoredFromVector) { bumpCurveVersion({ keepVectorFresh: true }); drawRepairCurves() }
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
// ---- edge curves overlay ----
const CURVE_OVERLAY_PAD = 10 // CSS px padding so edge anchors/handles are not clipped
const CURVE_OVERLAY_MAX_PX = 4096 // cap backing store to avoid lag at high zoom
function curveOverlayMetrics() {
  if (!repairCanvas) return null
  const z = repair.value.zoom || 1
  const dpr = window.devicePixelRatio || 1
  const cssW = Math.max(1, Math.round(repairCanvas.width * z))
  const cssH = Math.max(1, Math.round(repairCanvas.height * z))
  const pad = CURVE_OVERLAY_PAD
  let renderDpr = dpr
  const maxDim = Math.max(cssW + pad * 2, cssH + pad * 2)
  if (maxDim * renderDpr > CURVE_OVERLAY_MAX_PX) renderDpr = CURVE_OVERLAY_MAX_PX / maxDim
  const pxW = Math.max(1, Math.round((cssW + pad * 2) * renderDpr))
  const pxH = Math.max(1, Math.round((cssH + pad * 2) * renderDpr))
  return { z, dpr: renderDpr, cssW, cssH, pxW, pxH, pad }
}
function syncCurveCanvas() {
  const overlay = repairCurveEl.value
  if (!overlay || !repairCanvas) return
  const m = curveOverlayMetrics()
  if (!m) return
  overlay.width = m.pxW
  overlay.height = m.pxH
  overlay.style.width = (m.cssW + m.pad * 2) + 'px'
  overlay.style.height = (m.cssH + m.pad * 2) + 'px'
  overlay.style.left = (-m.pad) + 'px'
  overlay.style.top = (-m.pad) + 'px'
  repairCurveCanvas = overlay
  repairCurveCtx = overlay.getContext('2d')
}
// 控制点/弧向/段模式/曲率统一由 curveGeometry.js 提供，SVG 导出与绘制共用同一份几何。
function curveArcs(s, type, hi) {
  if (!s || !s.arcs) return null
  return type === 'outer' ? s.arcs.outer : s.arcs.holes?.[hi]
}

function arcPointsFor(s, type, hi) {
  if (!s) return null
  return type === 'outer' ? s.outer : s.holes?.[hi]
}

function curveHandleInfo(s, type, hi, anchorIndex) {
  // Photoshop-like handles at an anchor: left handle controls incoming segment (anchorIndex-1),
  // right handle controls outgoing segment (anchorIndex).
  const pts = arcPointsFor(s, type, hi)
  if (!pts || pts.length < 2) return null
  const n = pts.length
  const sm = repair.value.curveSmooth
  const arcs = curveArcs(s, type, hi)
  const modes = curveModes(s, type, hi)
  const curvs = curveCurvs(s, type, hi)
  const bodySide = type === 'hole' ? -1 : 1
  const anchor = pts[anchorIndex]
  if (!anchor) return null
  const outSeg = anchorIndex // segment leaving anchor
  const inSeg = (anchorIndex - 1 + n) % n // segment entering anchor
  const outMode = segModeAt(modes, outSeg)
  const inMode = segModeAt(modes, inSeg)
  const handlesArr = handleListFor(s, type, hi)
  const outB = curveSegmentControls(pts, outSeg, sm, arcs, modes, bodySide, curvAt(curvs, outSeg), handlesArr)
  const inB = curveSegmentControls(pts, inSeg, sm, arcs, modes, bodySide, curvAt(curvs, inSeg), handlesArr)
  // control point near anchor: out segment's c1 (index 1) is near p1=anchor; in segment's c2 (index2) is near p2=anchor
  const outHandle = { x: outB[1][0], y: outB[1][1], seg: outSeg, side: 'out' }
  const inHandle = { x: inB[2][0], y: inB[2][1], seg: inSeg, side: 'in' }
  const h = handlesArr?.[anchorIndex] || { in: null, out: null, mode: 'smooth' }
  // Explicit zero-length handle = retracted direction line (PS corner point) => hide + not hittable.
  const retracted = (v) => v && Math.abs(v.x) < 0.01 && Math.abs(v.y) < 0.01
  return {
    anchor: { x: anchor[0], y: anchor[1], index: anchorIndex },
    out: outMode === 'line' || retracted(h.out) ? null : { ...outHandle, hasOverride: !!(h.out) },
    in: inMode === 'line' || retracted(h.in) ? null : { ...inHandle, hasOverride: !!(h.in) },
    mode: h.mode || 'smooth',
    n,
  }
}


function anchorKey(type, hi, index) { return type === 'outer' ? `o-${index}` : `h-${hi}-${index}` }
function parseAnchorKey(key) {
  const [kind, a, b] = String(key || '').split('-')
  if (kind === 'o') return { type: 'outer', hi: -1, index: Number(a) }
  if (kind === 'h') return { type: 'hole', hi: Number(a), index: Number(b) }
  return null
}
function setSelectedAnchor(sel, { append = false } = {}) {
  if (!sel) {
    repair.value.curves.selectedAnchor = null
    repair.value.curves.selectedAnchors = []
    return
  }
  const one = { stroke: sel.stroke, key: sel.key }
  const list = Array.isArray(repair.value.curves.selectedAnchors) ? repair.value.curves.selectedAnchors.slice() : []
  if (append) {
    const idx = list.findIndex(x => x && x.stroke === one.stroke && x.key === one.key)
    if (idx >= 0) list.splice(idx, 1)
    else list.push(one)
    repair.value.curves.selectedAnchors = list
    repair.value.curves.selectedAnchor = list.length ? list[list.length - 1] : null
  } else {
    repair.value.curves.selectedAnchor = one
    repair.value.curves.selectedAnchors = [one]
  }
}
function isAnchorSelected(stroke, key) {
  const list = repair.value.curves.selectedAnchors || []
  if (list.length) return list.some(x => x && x.stroke === stroke && x.key === key)
  const sel = repair.value.curves.selectedAnchor
  return !!(sel && sel.stroke === stroke && sel.key === key)
}
function selectedAnchorsForStroke(strokeIdx) {
  const list = (repair.value.curves.selectedAnchors && repair.value.curves.selectedAnchors.length)
    ? repair.value.curves.selectedAnchors
    : (repair.value.curves.selectedAnchor ? [repair.value.curves.selectedAnchor] : [])
  return list.filter(x => x && x.stroke === strokeIdx).map(x => ({ ...x, ...parseAnchorKey(x.key) })).filter(x => x.type)
}
function hitCurveHandle(p) {
  const s = activeCurve.value
  if (!s || !repair.value.showCurves || !curveEditable.value) return null
  const sel = repair.value.curves.selectedAnchor
  if (!sel) return null
  const zoom = repair.value.zoom || 1
  const tol = Math.max(5, 8 / Math.max(0.5, Math.min(zoom, 8)))
  const type = sel.key.startsWith('o-') ? 'outer' : 'hole'
  const hi = type === 'outer' ? -1 : Number(sel.key.split('-')[1])
  const anchorIndex = type === 'outer' ? Number(sel.key.split('-')[1]) : Number(sel.key.split('-')[2])
  const info = curveHandleInfo(s, type, hi, anchorIndex)
  if (!info) return null
  const candidates = []
  if (info.in) candidates.push({ which: 'in', ...info.in })
  if (info.out) candidates.push({ which: 'out', ...info.out })
  let best = null
  for (const c of candidates) {
    const d = Math.hypot(p.x - c.x, p.y - c.y)
    if (d <= tol && (!best || d < best.d)) best = { ...c, d, type, hi, anchorIndex }
  }
  if (!best) return null
  const ax = info.anchor.x, ay = info.anchor.y
  return { kind: 'handle', type, hi, anchorIndex, which: best.which, seg: best.seg, otherSeg: best.which === 'out' ? ((anchorIndex - 1 + info.n) % info.n) : anchorIndex, ax, ay, hx: best.x, hy: best.y, mode: info.mode || 'smooth' }
}

function ensureArcs(s) {
  if (!s) return null
  if (!s.arcs || typeof s.arcs !== 'object') s.arcs = { outer: [], holes: [] }
  if (!Array.isArray(s.arcs.outer)) s.arcs.outer = []
  if (!Array.isArray(s.arcs.holes)) s.arcs.holes = []
  const fit = (arr, n) => {
    while (arr.length < n) arr.push(1) // 默认同向：生成即平滑（无锯齿状折角）；用户可对单段翻弧形成角点
    if (arr.length > n) arr.length = n
    // 固化旧状态：null/异常值归一为同向；保留已明确的 ±1，避免增删锚点导致远端弧向漂移。
    for (let i = 0; i < arr.length; i++) if (arr[i] !== -1 && arr[i] !== 1) arr[i] = 1
    return arr
  }
  fit(s.arcs.outer, s.outer?.length || 0)
  const holes = s.holes || []
  holes.forEach((h, hi) => {
    const prev = Array.isArray(s.arcs.holes[hi]) ? s.arcs.holes[hi] : []
    s.arcs.holes[hi] = fit(prev, h?.length || 0)
  })
  if (s.arcs.holes.length > holes.length) s.arcs.holes.length = holes.length
  return s.arcs
}
function curveModes(s, type, hi) {
  if (!s || !s.segModes) return null
  return type === 'outer' ? s.segModes.outer : s.segModes.holes?.[hi]
}
function ensureSegModes(s) {
  if (!s) return null
  if (!s.segModes || typeof s.segModes !== 'object') s.segModes = { outer: [], holes: [] }
  if (!Array.isArray(s.segModes.outer)) s.segModes.outer = []
  if (!Array.isArray(s.segModes.holes)) s.segModes.holes = []
  const fit = (arr, n) => {
    while (arr.length < n) arr.push('curve')
    if (arr.length > n) arr.length = n
    for (let i = 0; i < arr.length; i++) if (arr[i] !== 'line') arr[i] = 'curve'
    return arr
  }
  fit(s.segModes.outer, s.outer?.length || 0)
  const holes = s.holes || []
  holes.forEach((h, hi) => {
    const prev = Array.isArray(s.segModes.holes[hi]) ? s.segModes.holes[hi] : []
    s.segModes.holes[hi] = fit(prev, h?.length || 0)
  })
  if (s.segModes.holes.length > holes.length) s.segModes.holes.length = holes.length
  return s.segModes
}
function segModeListFor(s, type, hi) {
  ensureSegModes(s)
  return curveModes(s, type, hi)
}
function insertSegModeAt(s, type, hi, insertAt, mode) {
  if (!s) return
  if (!s.segModes) ensureSegModes(s)
  const list = curveModes(s, type, hi)
  if (!list) return
  const pts = arcPointsFor(s, type, hi) || []
  if (list.length < pts.length) {
    while (list.length < pts.length - 1) list.push('curve')
  }
  const v = mode === 'line' ? 'line' : segModeAt(list, Math.max(0, Math.min(insertAt, list.length - 1)))
  list.splice(Math.max(0, Math.min(insertAt, list.length)), 0, v)
  if (list.length > pts.length) list.length = pts.length
}
function deleteSegModeAt(s, type, hi, idx) {
  const list = curveModes(s, type, hi)
  if (!list || idx < 0 || idx >= list.length) return
  list.splice(idx, 1)
  const pts = arcPointsFor(s, type, hi) || []
  if (list.length > pts.length) list.length = pts.length
}
function toggleSegModeAt(s, type, hi, i) {
  const list = segModeListFor(s, type, hi)
  if (!list || i < 0 || i >= list.length) return null
  list[i] = segModeAt(list, i) === 'line' ? 'curve' : 'line'
  return list[i]
}
function segmentModeLabel(s, type, hi, i) {
  return segModeAt(curveModes(s, type, hi), i) === 'line' ? '直线' : '曲线'
}
function curveCurvs(s, type, hi) {
  if (!s || !s.segCurv) return null
  return type === 'outer' ? s.segCurv.outer : s.segCurv.holes?.[hi]
}
function ensureSegCurvs(s) {
  if (!s) return null
  if (!s.segCurv || typeof s.segCurv !== 'object') s.segCurv = { outer: [], holes: [] }
  if (!Array.isArray(s.segCurv.outer)) s.segCurv.outer = []
  if (!Array.isArray(s.segCurv.holes)) s.segCurv.holes = []
  const fit = (arr, n) => {
    while (arr.length < n) arr.push(1)
    if (arr.length > n) arr.length = n
    for (let i = 0; i < arr.length; i++) arr[i] = curvAt(arr, i)
    return arr
  }
  fit(s.segCurv.outer, s.outer?.length || 0)
  const holes = s.holes || []
  holes.forEach((h, hi) => {
    const prev = Array.isArray(s.segCurv.holes[hi]) ? s.segCurv.holes[hi] : []
    s.segCurv.holes[hi] = fit(prev, h?.length || 0)
  })
  if (s.segCurv.holes.length > holes.length) s.segCurv.holes.length = holes.length
  return s.segCurv
}

// Per-anchor handle overrides (Photoshop-like). Stored as relative offsets from anchor.
// shape: { outer: [ {in:{x,y}|null, out:{x,y}|null, mode:'smooth'|'corner'} , ... ], holes: [[...], ...] }
function ensureHandles(s) {
  if (!s) return null
  if (!s.handles || typeof s.handles !== 'object') s.handles = { outer: [], holes: [] }
  if (!Array.isArray(s.handles.outer)) s.handles.outer = []
  if (!Array.isArray(s.handles.holes)) s.handles.holes = []
  const norm = (v) => {
    if (!v || typeof v !== 'object') return { in: null, out: null, mode: 'smooth' }
    const inH = (v.in && Number.isFinite(v.in.x) && Number.isFinite(v.in.y)) ? { x: +v.in.x, y: +v.in.y } : null
    const outH = (v.out && Number.isFinite(v.out.x) && Number.isFinite(v.out.y)) ? { x: +v.out.x, y: +v.out.y } : null
    const mode = v.mode === 'corner' ? 'corner' : 'smooth'
    return { in: inH, out: outH, mode }
  }
  const fit = (arr, n) => {
    while (arr.length < n) arr.push({ in: null, out: null, mode: 'smooth' })
    if (arr.length > n) arr.length = n
    for (let i = 0; i < arr.length; i++) arr[i] = norm(arr[i])
    return arr
  }
  fit(s.handles.outer, s.outer?.length || 0)
  const holes = s.holes || []
  holes.forEach((h, hi) => {
    const prev = Array.isArray(s.handles.holes[hi]) ? s.handles.holes[hi] : []
    s.handles.holes[hi] = fit(prev, h?.length || 0)
  })
  if (s.handles.holes.length > holes.length) s.handles.holes.length = holes.length
  return s.handles
}
function handleListFor(s, type, hi) { ensureHandles(s); return type === 'outer' ? s.handles.outer : s.handles.holes?.[hi] }
function getHandle(s, type, hi, anchorIndex) {
  const list = handleListFor(s, type, hi)
  return list && list[anchorIndex] ? list[anchorIndex] : { in: null, out: null, mode: 'smooth' }
}
function setHandle(s, type, hi, anchorIndex, patch) {
  const list = handleListFor(s, type, hi)
  if (!list || !list[anchorIndex]) return null
  list[anchorIndex] = { ...list[anchorIndex], ...patch }
  return list[anchorIndex]
}
function materializeHandles(s, type, hi, anchorIndex) {
  // Capture current auto-computed handles into explicit overrides so mode/independent edits are stable.
  const info = curveHandleInfo(s, type, hi, anchorIndex)
  if (!info) return null
  const cur = getHandle(s, type, hi, anchorIndex)
  const patch = {}
  if (!cur.in && info.in) patch.in = { x: info.in.x - info.anchor.x, y: info.in.y - info.anchor.y }
  if (!cur.out && info.out) patch.out = { x: info.out.x - info.anchor.x, y: info.out.y - info.anchor.y }
  if (Object.keys(patch).length) setHandle(s, type, hi, anchorIndex, patch)
  return getHandle(s, type, hi, anchorIndex)
}
function setAnchorMode(s, type, hi, anchorIndex, mode) {
  materializeHandles(s, type, hi, anchorIndex)
  const h = getHandle(s, type, hi, anchorIndex)
  if (mode === 'smooth') {
    // Make collinear (opposite directions). Preserve out length if present, else in, else derive from auto.
    const ref = h.out || (h.in ? { x: -h.in.x, y: -h.in.y } : null)
    if (ref) {
      const len = Math.hypot(ref.x, ref.y) || 1
      const ux = ref.x / len, uy = ref.y / len
      const inLen = h.in ? Math.hypot(h.in.x, h.in.y) : len
      const outLen = h.out ? Math.hypot(h.out.x, h.out.y) : len
      setHandle(s, type, hi, anchorIndex, { mode: 'smooth', in: { x: -ux * inLen, y: -uy * inLen }, out: { x: ux * outLen, y: uy * outLen } })
    } else {
      setHandle(s, type, hi, anchorIndex, { mode: 'smooth' })
    }
  } else {
    setHandle(s, type, hi, anchorIndex, { mode: 'corner' })
  }
  return getHandle(s, type, hi, anchorIndex)
}
function toggleAnchorCornerSmooth(s, type, hi, anchorIndex) {
  const h = getHandle(s, type, hi, anchorIndex)
  const next = (h.mode === 'corner') ? 'smooth' : 'corner'
  setAnchorMode(s, type, hi, anchorIndex, next)
  return next
}
function clearAnchorHandles(s, type, hi, anchorIndex) {
  // PS Convert: click smooth anchor => corner with no direction lines (explicit zero-length handles)
  setHandle(s, type, hi, anchorIndex, { in: { x: 0, y: 0 }, out: { x: 0, y: 0 }, mode: 'corner' })
}
function hasVisibleHandle(h) {
  if (!h) return false
  const ok = (v) => v && Number.isFinite(v.x) && Number.isFinite(v.y) && (Math.abs(v.x) > 0.01 || Math.abs(v.y) > 0.01)
  return ok(h.in) || ok(h.out)
}
function isSmoothAnchor(s, type, hi, anchorIndex) {
  const h = getHandle(s, type, hi, anchorIndex)
  if (h.mode === 'corner') return hasVisibleHandle(h) ? false : false
  // smooth by default (including auto handles) unless explicitly retracted to zero corner
  return true
}
function clearHandlesForStroke(s) {
  if (!s) return
  s.handles = { outer: (s.outer || []).map(() => ({ in: null, out: null, mode: 'smooth' })), holes: (s.holes || []).map(h => (h || []).map(() => ({ in: null, out: null, mode: 'smooth' }))) }
}
function segCurvListFor(s, type, hi) { ensureSegCurvs(s); return curveCurvs(s, type, hi) }
function insertSegCurvAt(s, type, hi, insertAt, val) {
  if (!s) return
  if (!s.segCurv) ensureSegCurvs(s)
  const list = curveCurvs(s, type, hi)
  if (!list) return
  const pts = arcPointsFor(s, type, hi) || []
  if (list.length < pts.length) { while (list.length < pts.length - 1) list.push(1) }
  const v = typeof val === 'number' ? curvAt([val], 0) : curvAt(list, Math.max(0, Math.min(insertAt, list.length - 1)))
  list.splice(Math.max(0, Math.min(insertAt, list.length)), 0, v)
  if (list.length > pts.length) list.length = pts.length
}
function deleteSegCurvAt(s, type, hi, idx) {
  const list = curveCurvs(s, type, hi)
  if (!list || idx < 0 || idx >= list.length) return
  list.splice(idx, 1)
  const pts = arcPointsFor(s, type, hi) || []
  if (list.length > pts.length) list.length = pts.length
}
function setSegCurvAt(s, type, hi, i, val) {
  const list = segCurvListFor(s, type, hi)
  if (!list || i < 0 || i >= list.length) return null
  list[i] = curvAt([val], 0)
  return list[i]
}
function arcListFor(s, type, hi) {
  ensureArcs(s)
  return curveArcs(s, type, hi)
}
function toggleArcAt(s, type, hi, i) {
  const list = arcListFor(s, type, hi)
  if (!list || i < 0 || i >= list.length) return null
  list[i] = -arcSideAt(list, i)
  return list[i]
}
function insertHandleAt(s, type, hi, insertAt) {
  if (!s) return
  ensureHandles(s)
  const list = handleListFor(s, type, hi)
  if (!list) return
  const pts = arcPointsFor(s, type, hi) || []
  if (list.length < pts.length) { while (list.length < pts.length - 1) list.push({ in: null, out: null, mode: 'smooth' }) }
  list.splice(Math.max(0, Math.min(insertAt, list.length)), 0, { in: null, out: null, mode: 'smooth' })
  if (list.length > pts.length) list.length = pts.length
}
function deleteHandleAt(s, type, hi, idx) {
  const list = handleListFor(s, type, hi)
  if (!list || idx < 0 || idx >= list.length) return
  list.splice(idx, 1)
  const pts = arcPointsFor(s, type, hi) || []
  if (list.length > pts.length) list.length = pts.length
}
function insertArcAt(s, type, hi, insertAt, side) {
  if (!s) return
  // ensure sync based on old length; if caller already inserted point, arcs may be 1 shorter
  if (!s.arcs) ensureArcs(s)
  const list = curveArcs(s, type, hi)
  if (!list) return
  const pts = arcPointsFor(s, type, hi) || []
  if (list.length < pts.length) {
    // point inserted: fill gap before insert to keep existing sides stable
    while (list.length < pts.length - 1) list.push(list.length % 2 === 0 ? 1 : -1)
  }
  const v = side === -1 || side === 1 ? side : arcSideAt(list, Math.max(0, Math.min(insertAt, list.length - 1)))
  list.splice(Math.max(0, Math.min(insertAt, list.length)), 0, v)
  if (list.length > pts.length) list.length = pts.length
  // keep handles array in sync
  if (typeof insertHandleAt === 'function') insertHandleAt(s, type, hi, insertAt)
}
function deleteArcAt(s, type, hi, idx) {
  const list = curveArcs(s, type, hi)
  if (!list || idx < 0 || idx >= list.length) return
  list.splice(idx, 1)
  const pts = arcPointsFor(s, type, hi) || []
  if (list.length > pts.length) list.length = pts.length
  if (typeof deleteHandleAt === 'function') deleteHandleAt(s, type, hi, idx)
}
// 根据弦法线与曲线中心的关系，把 ±1 翻译成用户可理解的外弧/内弧。
function segmentArcLabel(s, type, hi, i) {
  const pts = arcPointsFor(s, type, hi)
  const side = arcSideAt(curveArcs(s, type, hi), i)
  if (!pts || pts.length < 3 || i < 0 || i >= pts.length) return side > 0 ? '内弧' : '外弧'
  const a = pts[i], b = pts[(i + 1) % pts.length]
  const cx = (b[0] - a[0]), cy = (b[1] - a[1])
  const cl = Math.hypot(cx, cy) || 1
  const px = -cy / cl, py = cx / cl
  const midX = (a[0] + b[0]) / 2, midY = (a[1] + b[1]) / 2
  let cenX = 0, cenY = 0
  for (const p of pts) { cenX += p[0]; cenY += p[1] }
  cenX /= pts.length; cenY /= pts.length
  const normalPointsInward = px * (cenX - midX) + py * (cenY - midY) >= 0
  return normalPointsInward === (side > 0) ? '内弧' : '外弧'
}
function bezierPoint(b, t) {
  const mt = 1 - t
  const a = mt * mt * mt
  const c = 3 * mt * mt * t
  const d = 3 * mt * t * t
  const e = t * t * t
  return [a * b[0][0] + c * b[1][0] + d * b[2][0] + e * b[3][0], a * b[0][1] + c * b[1][1] + d * b[2][1] + e * b[3][1]]
}
function splitBezier(b, t) {
  const lerp = (p,q,tt)=>[p[0]+(q[0]-p[0])*tt, p[1]+(q[1]-p[1])*tt]
  const p01=lerp(b[0],b[1],t), p12=lerp(b[1],b[2],t), p23=lerp(b[2],b[3],t)
  const p012=lerp(p01,p12,t), p123=lerp(p12,p23,t), p0123=lerp(p012,p123,t)
  return [[b[0],p01,p012,p0123],[p0123,p123,p23,b[3]]]
}
function curveRenderPts(pts, smooth, arcs, modes, bodySide, curvs, handles) {
  if (!pts || pts.length < 2) return pts || []
  if (pts.length < 3) return pts.map(p => [p[0], p[1]])
  const out = []
  const segs = 10
  for (let i = 0; i < pts.length; i++) {
    if (segModeAt(modes, i) === 'line') {
      const a = pts[i], z = pts[(i + 1) % pts.length]
      for (let j = 0; j < segs; j++) { const t = j / segs; out.push([a[0] + (z[0] - a[0]) * t, a[1] + (z[1] - a[1]) * t]) }
    } else {
      const b = curveSegmentControls(pts, i, smooth, arcs, modes, bodySide, curvAt(curvs, i), handles)
      for (let j = 0; j < segs; j++) out.push(bezierPoint(b, j / segs))
    }
  }
  return out
}
function drawCurvePath(ctx, pts) {
  if (!pts || pts.length < 3) return
  ctx.moveTo(pts[0][0], pts[0][1])
  for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i][0], pts[i][1])
  ctx.closePath()
}
function drawSmoothCurvePath(ctx, pts, smooth, arcs, modes, bodySide, curvs, handles) {
  if (!pts || pts.length < 3) return
  const sm = smooth ?? repair.value.curveSmooth
  ctx.moveTo(pts[0][0], pts[0][1])
  for (let i = 0; i < pts.length; i++) {
    if (segModeAt(modes, i) === 'line') {
      const z = pts[(i + 1) % pts.length]
      ctx.lineTo(z[0], z[1])
    } else {
      const b = curveSegmentControls(pts, i, sm, arcs, modes, bodySide, curvAt(curvs, i), handles)
      ctx.bezierCurveTo(b[1][0], b[1][1], b[2][0], b[2][1], b[3][0], b[3][1])
    }
  }
  ctx.closePath()
}
function drawCurveSegmentPath(ctx, pts, i, smooth, arcs, modes, bodySide, curv, handles) {
  if (!pts || pts.length < 3 || i < 0 || i >= pts.length) return
  if (segModeAt(modes, i) === 'line') {
    const a = pts[i], z = pts[(i + 1) % pts.length]
    ctx.moveTo(a[0], a[1]); ctx.lineTo(z[0], z[1]); return
  }
  const b = curveSegmentControls(pts, i, smooth, arcs, modes, bodySide, curv, handles)
  ctx.moveTo(b[0][0], b[0][1])
  ctx.bezierCurveTo(b[1][0], b[1][1], b[2][0], b[2][1], b[3][0], b[3][1])
}
function drawSelectedCurveSegment(ctx, s, sel, smooth, scale) {
  const pts = arcPointsFor(s, sel.type, sel.hi)
  if (!pts || sel.i < 0 || sel.i >= pts.length) return
  ctx.save()
  ctx.setLineDash([])
  ctx.lineJoin = 'round'
  ctx.lineCap = 'round'
  ctx.beginPath()
  drawCurveSegmentPath(ctx, pts, sel.i, smooth, curveArcs(s, sel.type, sel.hi), curveModes(s, sel.type, sel.hi), sel.type === 'hole' ? -1 : 1, curvAt(curveCurvs(s, sel.type, sel.hi), sel.i), handleListFor(s, sel.type, sel.hi))
  ctx.strokeStyle = 'rgba(255,255,255,.92)'
  ctx.lineWidth = 6 / scale
  ctx.stroke()
  ctx.strokeStyle = '#F4B740'
  ctx.lineWidth = 3 / scale
  ctx.stroke()
  ctx.restore()
}

// 曲线约束在补笔/擦除时是逐像素调用：采样多边形必须缓存，不能在热路径里反复重建。
// Curve constraint is called per-pixel in paint/erase hot path; cache sampled polygons.
const curvePolyCache = new WeakMap()
let _curveDragActive = false
let _curveDrawRaf = 0
function scheduleDrawRepairCurves() {
  if (_curveDrawRaf) return
  _curveDrawRaf = requestAnimationFrame(() => { _curveDrawRaf = 0; drawRepairCurves() })
}
function bumpCurveVersion(opts = {}) {
  repair.value.curves.version = (repair.value.curves.version || 0) + 1
  // 曲线几何变化后旧 SVG 不再代表当前矢量：默认先标记过期，隐藏旧叠加层。
  // 自动生成或矢量编辑会先重新序列化再 bump，显式保留“矢量已就绪”。
  if (shouldMarkVectorStale(opts)) markRepairVectorStale()
  if (!opts.skipVectorSync && !_curveDragActive) scheduleRepairVectorSync()
}
// 矢量编辑（加点/补笔/挖孔/拖锚点等）以曲线为最新事实：
// 立即按当前曲线重建 SVG 并复位过期标记，保证预览、导出和保存拿到同一份矢量。
function syncVectorFromCurveEdit() {
  if (repair.value.curves.strokes.length) serializeRepairVectorFromCurves()
  else clearRepairVector()
  bumpCurveVersion({ keepVectorFresh: true, skipVectorSync: true })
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
  const outer = curveRenderPts(s.outer, sm, s.arcs?.outer, s.segModes?.outer, 1, s.segCurv?.outer, s.handles?.outer)
  const holes = s.holes.map((h, hi) => curveRenderPts(h, sm, s.arcs?.holes?.[hi], s.segModes?.holes?.[hi], -1, s.segCurv?.holes?.[hi], s.handles?.holes?.[hi]))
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
  // ensure overlay resolution matches zoom/DPR; cap backing store to avoid lag at high zoom
  if (repairCurveCanvas.width !== m.pxW || repairCurveCanvas.height !== m.pxH) {
    repairCurveCanvas.width = m.pxW
    repairCurveCanvas.height = m.pxH
    repairCurveCanvas.style.width = (m.cssW + m.pad * 2) + 'px'
    repairCurveCanvas.style.height = (m.cssH + m.pad * 2) + 'px'
    repairCurveCanvas.style.left = (-m.pad) + 'px'
    repairCurveCanvas.style.top = (-m.pad) + 'px'
  }
  const scale = m.dpr * m.z
  const ox = m.pad * m.dpr
  const oy = m.pad * m.dpr
  ctx.setTransform(scale, 0, 0, scale, ox, oy)
  ctx.clearRect(-m.pad / m.z, -m.pad / m.z, (m.cssW + m.pad * 2) / m.z, (m.cssH + m.pad * 2) / m.z)
  const draft = repair.value.curves.draft
  if (!repair.value.showCurves && !draft) { ctx.setTransform(1, 0, 0, 1, 0, 0); return }
  const strokes = repair.value.curves.strokes
  const sel = repair.value.curves.selectedAnchor
  const selSeg = repair.value.curves.selectedSegment
  const sm = repair.value.curveSmooth
  const hideAnchors = !!repair.value.showOriginal
  strokes.forEach((s, idx) => {
    const active = idx === repair.value.activeStroke
    ctx.save()
    ctx.lineJoin = 'round'
    ctx.lineCap = 'round'
    ctx.lineWidth = 2.2 / scale
    ctx.setLineDash([])
    // 外曲线：品红（黑/白字上都清晰）；内曲线：青绿，实线显示
    ctx.strokeStyle = active ? '#E23B7A' : 'rgba(226,59,122,.55)'
    ctx.beginPath(); drawSmoothCurvePath(ctx, s.outer, sm, s.arcs?.outer, s.segModes?.outer, 1, s.segCurv?.outer, s.handles?.outer); ctx.stroke()
    ctx.strokeStyle = active ? '#14A37A' : 'rgba(20,163,122,.5)'
    s.holes.forEach((h, hi) => { ctx.beginPath(); drawSmoothCurvePath(ctx, h, sm, s.arcs?.holes?.[hi], s.segModes?.holes?.[hi], -1, s.segCurv?.holes?.[hi], s.handles?.holes?.[hi]); ctx.stroke() })
    if (!hideAnchors && active && curveEditable.value && selSeg && selSeg.stroke === idx) {
      drawSelectedCurveSegment(ctx, s, selSeg, sm, scale)
    }
    if (!hideAnchors && active && curveEditable.value) {
      const rr = 6.8 / scale
      const drawPt = (pt, color, key) => {
        const selected = isAnchorSelected(idx, key)
        const primary = sel && sel.stroke === idx && sel.key === key
        // anchor point sits on the curve (larger for visibility)
        ctx.beginPath(); ctx.arc(pt[0], pt[1], primary ? rr * 1.8 : (selected ? rr * 1.45 : rr * 1.2), 0, Math.PI * 2)
        ctx.fillStyle = color
        ctx.fill()
        ctx.strokeStyle = primary ? '#111' : (selected ? '#2a2a2a' : 'rgba(255,255,255,.96)')
        ctx.lineWidth = (primary ? 2.2 : 1.8) / scale
        ctx.stroke()
        // Handles shown only for primary selected anchor.
        if (primary) {
          const type = key.startsWith('o-') ? 'outer' : 'hole'
          const hi = type === 'outer' ? -1 : Number(key.split('-')[1])
          const anchorIndex = type === 'outer' ? Number(key.split('-')[1]) : Number(key.split('-')[2])
          const info = curveHandleInfo(s, type, hi, anchorIndex)
          if (info) {
            const handles = [info.in, info.out].filter(Boolean)
            ctx.save()
            ctx.setLineDash([])
            for (const h of handles) {
              ctx.beginPath()
              ctx.moveTo(info.anchor.x, info.anchor.y)
              ctx.lineTo(h.x, h.y)
              ctx.strokeStyle = 'rgba(17,17,17,.45)'
              ctx.lineWidth = 1 / scale
              ctx.stroke()
              // handle point
              ctx.beginPath()
              ctx.arc(h.x, h.y, rr * 0.95, 0, Math.PI * 2)
              ctx.fillStyle = '#fff'
              ctx.fill()
              ctx.strokeStyle = color
              ctx.lineWidth = 1.6 / scale
              ctx.stroke()
            }
            ctx.restore()
          }
        }
      }
      for (let i = 0; i < s.outer.length; i++) drawPt(s.outer[i], '#E23B7A', `o-${i}`)
      for (let hi = 0; hi < s.holes.length; hi++) {
        const h = s.holes[hi]
        for (let i = 0; i < h.length; i++) drawPt(h[i], '#14A37A', `h-${hi}-${i}`)
      }
    }
    ctx.restore()
  })

  // 手动画线草稿预览（PS Pen 风格：落点 + 橡皮筋 + 手柄）
  if (!hideAnchors && draft && draft.points.length) {
    const dpts = draft.points
    const dh = draft.handles || []
    ctx.save()
    ctx.lineWidth = 2 / scale
    ctx.strokeStyle = draft.target === 'hole' ? '#14A37A' : '#E23B7A'
    ctx.fillStyle = 'rgba(0,0,0,0)'
    ctx.beginPath()
    ctx.moveTo(dpts[0][0], dpts[0][1])
    for (let i = 0; i < dpts.length - 1; i++) {
      const p1 = dpts[i], p2 = dpts[i + 1]
      const h1 = dh[i] || {}, h2 = dh[i + 1] || {}
      const c1 = h1.out ? [p1[0] + h1.out.x, p1[1] + h1.out.y] : [p1[0], p1[1]]
      const c2 = h2.in ? [p2[0] + h2.in.x, p2[1] + h2.in.y] : [p2[0], p2[1]]
      if ((h1.out || h2.in)) ctx.bezierCurveTo(c1[0], c1[1], c2[0], c2[1], p2[0], p2[1])
      else ctx.lineTo(p2[0], p2[1])
    }
    if (draft.pointer) {
      const last = dpts[dpts.length - 1]
      const lh = dh[dpts.length - 1] || {}
      const c1 = lh.out ? [last[0] + lh.out.x, last[1] + lh.out.y] : [last[0], last[1]]
      ctx.bezierCurveTo(c1[0], c1[1], draft.pointer[0], draft.pointer[1], draft.pointer[0], draft.pointer[1])
    }
    ctx.stroke()
    ctx.strokeStyle = 'rgba(60,60,60,.55)'
    ctx.lineWidth = 1 / scale
    dpts.forEach((pt, i) => {
      const h = dh[i] || {}
      ;['in','out'].forEach((k) => {
        const hv = h[k]
        if (!hv) return
        const hx = pt[0] + hv.x, hy = pt[1] + hv.y
        ctx.beginPath(); ctx.moveTo(pt[0], pt[1]); ctx.lineTo(hx, hy); ctx.stroke()
        ctx.fillStyle = '#fff'
        ctx.beginPath(); ctx.arc(hx, hy, 3.2 / scale, 0, Math.PI * 2); ctx.fill(); ctx.stroke()
      })
    })
    dpts.forEach((pt, i) => {
      ctx.beginPath()
      ctx.fillStyle = i === 0 ? '#ffcc00' : '#fff'
      ctx.strokeStyle = draft.target === 'hole' ? '#14A37A' : '#E23B7A'
      ctx.lineWidth = 1.6 / scale
      ctx.rect(pt[0] - 4 / scale, pt[1] - 4 / scale, 8 / scale, 8 / scale)
      ctx.fill(); ctx.stroke()
    })
    if (draft.pointer && dpts.length >= 3) {
      const p0 = dpts[0]
      const near = Math.hypot(draft.pointer[0]-p0[0], draft.pointer[1]-p0[1]) <= Math.max(6, 10 / Math.max(0.5, Math.min((repair.value.zoom||1),8)))
      if (near) {
        ctx.beginPath(); ctx.strokeStyle = '#ffcc00'; ctx.lineWidth = 1.5 / scale
        ctx.arc(p0[0], p0[1], 8 / scale, 0, Math.PI*2); ctx.stroke()
      }
    }
    ctx.restore()
  }
  ctx.setTransform(1, 0, 0, 1, 0, 0)
}
// 补笔/擦除后一键回到矢量阶段：切到曲线工具并按当前像素重建曲线。
function rebuildCurvesFromPixels() {
  const ui = repairEditModeState('vector', repair.value.tool)
  repair.value.tool = ui.tool
  repair.value.vectorMode = 'vector'
  floatStep.value = ui.floatStep
  return generateCurves()
}
function generateCurves() {
  if (!curveEditable.value) { toast('请先切换到“曲线”工具再生成曲线'); return 0 }
  if (!repairCtx || !repairCanvas) return 0
  const img = repairCtx.getImageData(
    repairCrop.value.x, repairCrop.value.y,
    repairCanvasSize.value.w, repairCanvasSize.value.h)
  // 基于当前导出图像（已放大后的实际像素）生成，确保与放大结果对齐；锚点只取像素边缘顶点。
  // 传入累计放大倍数，让锚点数量/波峰波谷不随分辨率膨胀。
  const data = extractStrokeCurves(img, {
    mode: repair.value.mode,
    epsilon: 1.0,
    minHoleArea: 16,
    smooth: repair.value.curveSmooth,
    scale: Math.max(1, Number(repair.value.appliedScale) || 1),
  })
  const strokes = adoptGeneratedCurves(data.strokes)
  repair.value.pixelsStale = false
  syncCurveCanvas()
  applyRepairZoom()
  drawRepairCurves()
  const holes = strokes.reduce((n, s) => n + (s.holes?.length || 0), 0)
  repair.value.status = strokes.length
    ? `已生成 ${strokes.length} 条外曲线 / ${holes} 条内曲线（基于当前放大图），可拖动锚点调整`
    : '未识别到可圈选的笔画'
  toast(repair.value.status)
  return strokes.length
}
function setVectorTool(mode) {
  repair.value.vectorTool = mode
  repair.value.curveAddMode = false
  if (mode === 'patch') {
    repair.value.curveDrawMode = true
    repair.value.curveDrawTarget = 'outer'
    cancelCurveDraft()
    repair.value.status = '矢量补笔：在需要补墨的位置画一圈闭合形状，回车/点起点闭合后生效（新增一笔）'
  } else if (mode === 'carve') {
    repair.value.curveDrawMode = true
    repair.value.curveDrawTarget = 'hole'
    cancelCurveDraft()
    repair.value.status = '矢量挖孔：先选中目标笔画，在其“实心内部”画一圈闭合形状，回车/点起点闭合后从该笔画挖空'
  } else {
    repair.value.vectorTool = 'select'
    repair.value.curveDrawMode = false
    cancelCurveDraft()
    repair.value.status = repair.value.curves.strokes.length
      ? '曲线编辑：拖锚点/线段改形；拖手柄调弧（联动保长，Alt 单侧）；双击锚点切平滑/角点'
      : '曲线编辑：请先点击“生成曲线”'
  }
  drawRepairCurves()
}
function selectTool(tool) {
  repair.value.tool = tool
  painting = false
  lastPaintPt = null
  if (tool === 'curve') {
    repair.value.curveAddMode = false
    if (repair.value.curves.strokes.length && !repair.value.showCurves) repair.value.showCurves = true
    setVectorTool(repair.value.vectorTool === 'patch' || repair.value.vectorTool === 'carve' ? repair.value.vectorTool : 'select')
  } else if (tool === 'brush' || tool === 'eraser') {
    // 补笔/擦除是独立的位图笔刷，不再借用矢量手动画线。
    repair.value.curveAddMode = false
    repair.value.curveDrawMode = false
    repair.value.vectorTool = 'select'
    repair.value.curves.selectedAnchor = null
    repair.value.curves.selectedSegment = null
    repair.value.curves.dragging = null
    repair.value.status = tool === 'eraser'
      ? '擦除笔：在画布拖动抹去墨迹（透明底抹透明，底色纸用底色覆盖）'
      : '补笔刷：在画布拖动补上墨迹（透明底/白底写黑，黑底写白）'
  } else {
    repair.value.curveDrawMode = false
    repair.value.curveAddMode = false
    repair.value.vectorTool = 'select'
    cancelCurveDraft()
  }
  drawRepairCurves()
}
function toggleCurveDisplay() {
  if (!repair.value.curves.strokes.length) return
  repair.value.showCurves = !repair.value.showCurves
  drawRepairCurves()
}
function cancelCurves() {
  const hadAnything = repair.value.curves.strokes.length
    || !!repair.value.curves.draft
    || repair.value.curveDrawMode
    || repair.value.curveAddMode
    || !!repair.value.vectorText
  if (!hadAnything) { repair.value.status = '暂无可取消的曲线'; return }
  repair.value.curveDrawMode = false
  repair.value.curveAddMode = false
  if (repair.value.curves.draft) cancelCurveDraft()
  repair.value.hideImageForCurve = false
  repair.value.vectorTool = 'select'
  clearRepairVector()
  invalidateCurves()
  repair.value.dirty = true
  repair.value.status = '已取消曲线，可重新生成'
  drawRepairCurves()
}
function switchStroke(delta) {
  const n = repair.value.curves.strokes.length
  if (!n) return
  repair.value.activeStroke = (repair.value.activeStroke + delta + n) % n
  repair.value.curves.selectedAnchor = null
  repair.value.curves.selectedAnchors = []
  repair.value.curves.selectedSegment = null
  drawRepairCurves()
  repair.value.status = `已切换到第 ${repair.value.activeStroke + 1}/${n} 笔`
}
function cycleActiveStroke(delta) {
  const n = repair.value.curves.strokes.length
  if (!n) return
  repair.value.activeStroke = (repair.value.activeStroke + delta + n) % n
  repair.value.curves.selectedAnchor = null
  repair.value.curves.selectedAnchors = []
  repair.value.curves.selectedSegment = null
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
function strokeContainsPoint(p, s) {
  if (!s) return false
  return pointInStrokeBody(p, s)
}
function draftCentroid(pts) {
  const arr = pts || []
  if (!arr.length) return { x: 0, y: 0 }
  let x = 0, y = 0
  for (const p of arr) { x += p[0]; y += p[1] }
  return { x: x / arr.length, y: y / arr.length }
}
function resolveCarveTargetStroke(draftPts) {
  const strokes = repair.value.curves.strokes || []
  if (!strokes.length) return -1
  const c = draftCentroid(draftPts)
  const active = activeCurve.value
  // 优先：当前笔画本身包含挖孔中心（最符合用户“选中当前笔画后挖孔”的预期）
  if (active && strokeContainsPoint(c, active)) return repair.value.activeStroke
  // 否则自动命中包含中心的笔画，避免把孔挂到错误笔画上导致“像补笔一样填黑”
  for (let i = 0; i < strokes.length; i++) {
    if (strokeContainsPoint(c, strokes[i])) return i
  }
  // 兜底：选与中心最近的外轮廓（用户画在边界附近时）
  let best = -1, bestD = Infinity
  for (let i = 0; i < strokes.length; i++) {
    const poly = cachedCurvePolys(strokes[i])
    const box = poly.outerBox
    if (!box) continue
    const dx = c.x < box[0] ? box[0] - c.x : c.x > box[2] ? c.x - box[2] : 0
    const dy = c.y < box[1] ? box[1] - c.y : c.y > box[3] ? c.y - box[3] : 0
    const d = dx * dx + dy * dy
    if (d < bestD) { bestD = d; best = i }
  }
  return best >= 0 ? best : repair.value.activeStroke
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
  const zoom = repair.value.zoom || 1
  // Larger hit area to match bigger visible anchors; still limited so segments stay selectable.
  const tol = Math.max(3.5, 6.5 / Math.max(0.5, Math.min(zoom, 12)))
  const lists = [{ pts: s.outer, type: 'outer', i: -1, keyPrefix: 'o' }, ...(s.holes || []).map((h, hi) => ({ pts: h, type: 'hole', i: hi, keyPrefix: `h-${hi}` }))]
  let best = null
  for (const list of lists) {
    for (let i = 0; i < list.pts.length; i++) {
      const d = Math.hypot(list.pts[i][0] - p.x, list.pts[i][1] - p.y)
      if (d <= tol && (!best || d < best.d)) best = { ...list, anchor: i, d, key: `${list.keyPrefix}-${i}` }
    }
  }
  return best
}

function sampleCurveSegment(pts, i, smooth, arcs, modes, bodySide, curv, handles) {
  if (!pts || pts.length < 2) return []
  const b = curveSegmentControls(pts, i, smooth, arcs, modes, bodySide, curv, handles)
  const out = []
  const segs = 12
  for (let j = 0; j <= segs; j++) out.push(bezierPoint(b, j / segs))
  return out
}

function hitCurveSegment(p) {
  const s = activeCurve.value
  if (!s || !repair.value.showCurves || !curveEditable.value) return null
  // Tolerance in image coords. Generous across zoom levels (short segments must be selectable when zoomed in).
  const zoom = repair.value.zoom || 1
  const tol = Math.max(10, 22 / Math.max(0.5, Math.min(zoom, 8)))
  const lists = [
    { pts: s.outer, type: 'outer', hi: -1, arcs: s.arcs?.outer, modes: s.segModes?.outer, curvs: s.segCurv?.outer, handles: s.handles?.outer, bodySide: 1 },
    ...(s.holes || []).map((h, hi) => ({ pts: h, type: 'hole', hi, arcs: s.arcs?.holes?.[hi], modes: s.segModes?.holes?.[hi], curvs: s.segCurv?.holes?.[hi], handles: s.handles?.holes?.[hi], bodySide: -1 })),
  ]
  let best = null
  for (const list of lists) {
    const pts = list.pts
    if (!pts || pts.length < 2) continue
    const sm = repair.value.curveSmooth
    for (let i = 0; i < pts.length; i++) {
      const b = curveSegmentControls(pts, i, sm, list.arcs, list.modes, list.bodySide, curvAt(list.curvs, i), list.handles)
      const seg = sampleCurveSegment(pts, i, sm, list.arcs, list.modes, list.bodySide, curvAt(list.curvs, i), list.handles)
      for (let j = 0; j < seg.length - 1; j++) {
        const a = seg[j], b2 = seg[j + 1]
        const dx = b2[0] - a[0], dy = b2[1] - a[1]
        const len2 = dx * dx + dy * dy || 1
        let t = ((p.x - a[0]) * dx + (p.y - a[1]) * dy) / len2
        t = Math.max(0, Math.min(1, t))
        const u = (j + t) / Math.max(1, (seg.length - 1))
        const point = bezierPoint(b, Math.max(0, Math.min(1, u)))
        const d = Math.hypot(p.x - point[0], p.y - point[1])
        if (d <= tol && (!best || d < best.d)) {
          best = { ...list, i, insertAt: i + 1, point, d, u }
        }
      }
      // chord fallback for very short/degenerate segments
      const p1 = pts[i], p2 = pts[(i + 1) % pts.length]
      if (p1 && p2) {
        const dx = p2[0]-p1[0], dy = p2[1]-p1[1]
        const len2 = dx*dx+dy*dy || 1
        let t = ((p.x-p1[0])*dx + (p.y-p1[1])*dy)/len2
        t = Math.max(0, Math.min(1, t))
        const proj = [p1[0]+dx*t, p1[1]+dy*t]
        const d = Math.hypot(p.x-proj[0], p.y-proj[1])
        if (d <= tol && (!best || d < best.d)) {
          const point = bezierPoint(b, t)
          best = { ...list, i, insertAt: i + 1, point, d, u: t }
        }
      }
    }
  }
  return best
}

function addCurveAnchor(hit) {
  snapshotVector();
  if (!hit) return
  const s = activeCurve.value
  if (!s) return
  const pts = arcPointsFor(s, hit.type, hit.hi)
  if (!pts) return
  ensureHandles(s)
  const n = pts.length
  const i = hit.i
  const aIdx = i
  const bIdx = (i + 1) % n
  // PS Add Anchor: preserve segment shape exactly by splitting the actual bezier at t.
  const t = (typeof hit.u === 'number') ? Math.max(0.001, Math.min(0.999, hit.u)) : 0.5
  const sm = repair.value.curveSmooth
  const arcs = curveArcs(s, hit.type, hit.hi)
  const modes = curveModes(s, hit.type, hit.hi)
  const curvs = curveCurvs(s, hit.type, hit.hi)
  const handles = handleListFor(s, hit.type, hit.hi)
  const bodySide = hit.type === 'hole' ? -1 : 1
  const mode = segModeAt(modes, i)
  let newPoint = hit.point
  let leftB = null, rightB = null
  if (mode === 'line') {
    const p1 = pts[aIdx], p2 = pts[bIdx]
    newPoint = [p1[0] + (p2[0]-p1[0]) * t, p1[1] + (p2[1]-p1[1]) * t]
  } else {
    const b = curveSegmentControls(pts, i, sm, arcs, modes, bodySide, curvAt(curvs, i), handles)
    const parts = splitBezier(b, t)
    leftB = parts[0]; rightB = parts[1]
    newPoint = [leftB[3][0], leftB[3][1]]
  }
  // materialize endpoints so their untouched sides remain stable
  materializeHandles(s, hit.type, hit.hi, aIdx)
  materializeHandles(s, hit.type, hit.hi, bIdx)
  pts.splice(hit.insertAt, 0, newPoint)
  // insert parallel arrays (these also insert a default handle slot)
  insertArcAt(s, hit.type, hit.hi, hit.insertAt, arcSideAt(arcs, i))
  insertSegModeAt(s, hit.type, hit.hi, hit.insertAt, mode)
  insertSegCurvAt(s, hit.type, hit.hi, hit.insertAt, curvAt(curvs, i))
  // ensure handles aligned (insertArcAt does it when available)
  ensureHandles(s)
  const newIdx = hit.insertAt
  // Fix handle overrides to preserve exact shape.
  if (mode !== 'line' && leftB && rightB) {
    // aIdx unchanged ( < newIdx ). bIdx shifted by +1 if it was >= newIdx (wrap case handled by arrays)
    const bIdx2 = (bIdx >= newIdx) ? bIdx + 1 : bIdx
    // endpoint A: keep its 'in', set its 'out' to leftB[1]
    const ha = getHandle(s, hit.type, hit.hi, aIdx)
    setHandle(s, hit.type, hit.hi, aIdx, { ...ha, out: { x: leftB[1][0] - pts[aIdx][0], y: leftB[1][1] - pts[aIdx][1] } })
    // endpoint B: keep its 'out', set its 'in' to rightB[2]
    const hb = getHandle(s, hit.type, hit.hi, bIdx2)
    setHandle(s, hit.type, hit.hi, bIdx2, { ...hb, in: { x: rightB[2][0] - pts[bIdx2][0], y: rightB[2][1] - pts[bIdx2][1] } })
    // new anchor: smooth by default, handles from split
    setHandle(s, hit.type, hit.hi, newIdx, {
      mode: 'smooth',
      in: { x: leftB[2][0] - newPoint[0], y: leftB[2][1] - newPoint[1] },
      out: { x: rightB[1][0] - newPoint[0], y: rightB[1][1] - newPoint[1] },
    })
  }
  syncVectorFromCurveEdit()
  const keyPrefix = hit.type === 'outer' ? 'o' : `h-${hit.hi}`
  setSelectedAnchor({ stroke: repair.value.activeStroke, key: `${keyPrefix}-${newIdx}` })
  repair.value.curves.selectedSegment = null
  drawRepairCurves()
  repair.value.status = '已新增锚点（保持曲线形状，可拖动调整）'
}

function deleteActiveStroke() {
  const strokes = repair.value.curves.strokes || []
  const i = repair.value.activeStroke
  if (!strokes.length || i < 0 || i >= strokes.length) { toast('没有可删除的笔画'); return }
  snapshotVector()
  strokes.splice(i, 1)
  repair.value.activeStroke = Math.max(0, Math.min(i, strokes.length - 1))
  repair.value.curves.selectedAnchor = null
  repair.value.curves.selectedAnchors = []
  repair.value.curves.selectedSegment = null
  if (!strokes.length) repair.value.showCurves = false
  syncVectorFromCurveEdit(); repair.value.dirty = true
  drawRepairCurves()
  repair.value.status = strokes.length ? `已删除该笔画，剩余 ${strokes.length} 笔` : '已删除全部曲线'
}
function deleteSelectedAnchor() {
  const s = activeCurve.value
  const sels = selectedAnchorsForStroke(repair.value.activeStroke)
  if (!sels.length || !s) { toast('请先选择要删除的锚点'); return }
  snapshotVector()
  // Group by contour, delete from highest index to lowest to keep indices valid.
  const groups = new Map()
  for (const sel of sels) {
    const k = sel.type === 'outer' ? 'outer' : `hole:${sel.hi}`
    if (!groups.has(k)) groups.set(k, { type: sel.type, hi: sel.hi, idxs: [] })
    groups.get(k).idxs.push(sel.index)
  }
  let deleted = 0
  for (const g of groups.values()) {
    const idxs = Array.from(new Set(g.idxs.filter(n => Number.isFinite(n)))).sort((a,b)=>b-a)
    const pts = g.type === 'outer' ? s.outer : s.holes?.[g.hi]
    if (!pts) continue
    const minKeep = g.type === 'outer' ? 4 : 3
    for (const idx of idxs) {
      if (idx < 0 || idx >= pts.length) continue
      if (pts.length <= minKeep) continue
      materializeHandles(s, g.type, g.hi, (idx - 1 + pts.length) % pts.length)
      materializeHandles(s, g.type, g.hi, (idx + 1) % pts.length)
      pts.splice(idx, 1)
      deleteArcAt(s, g.type, g.hi, idx)
      deleteSegModeAt(s, g.type, g.hi, idx)
      deleteSegCurvAt(s, g.type, g.hi, idx)
      deleted++
    }
  }
  if (!deleted) { toast('未删除任何锚点，删除后曲线仍需保持有效'); return }
  syncVectorFromCurveEdit()
  repair.value.curves.selectedAnchor = null
  repair.value.curves.selectedAnchors = []
  repair.value.curves.selectedSegment = null
  repair.value.dirty = true
  drawRepairCurves()
  repair.value.status = deleted > 1 ? `已删除 ${deleted} 个锚点` : '已删除锚点'
}

// 形状保护的锚点精简：只有“删掉该点后渲染曲线偏差 ≤ 容差”才删除。
// 这样笔锋/方折等关键极值点会被保留，仅去掉冗余点，避免锚点过多拖慢拖拽手感。
function simplifyContour(s, type, hi, tol) {
  const pts = arcPointsFor(s, type, hi)
  const minKeep = type === 'outer' ? 4 : 3
  if (!pts || pts.length <= minKeep) return 0
  ensureArcs(s); ensureSegModes(s); ensureSegCurvs(s); ensureHandles(s)
  const arcs = curveArcs(s, type, hi)
  const modes = curveModes(s, type, hi)
  const curvs = curveCurvs(s, type, hi)
  const handles = handleListFor(s, type, hi)
  const bodySide = type === 'hole' ? -1 : 1
  const sm = repair.value.curveSmooth
  let removed = 0
  for (let guard = 0; guard < 2000 && pts.length > minKeep; guard++) {
    let best = null
    for (let i = 0; i < pts.length; i++) {
      const prev = (i - 1 + pts.length) % pts.length
      const oldPts = sampleCurveSegment(pts, prev, sm, arcs, modes, bodySide, curvAt(curvs, prev), handles)
        .concat(sampleCurveSegment(pts, i, sm, arcs, modes, bodySide, curvAt(curvs, i), handles).slice(1))
      const strip = (arr) => (arr || []).filter((_, k) => k !== i)
      const tPts = strip(pts)
      const segIdx = i > 0 ? prev : (pts.length - 2)
      const newPts = sampleCurveSegment(tPts, segIdx, sm, strip(arcs), strip(modes), bodySide, strip(curvs), strip(handles))
      const dev = Math.max(maxPolylineDeviation(oldPts, newPts), maxPolylineDeviation(newPts, oldPts))
      if (!best || dev < best.dev) best = { i, dev }
    }
    if (!best || best.dev > tol) break
    const idx = best.i
    // 与 deleteSelectedAnchor 同序：先删锚点，并行数组随后同步（deleteArcAt 会一并删手柄）。
    pts.splice(idx, 1)
    deleteArcAt(s, type, hi, idx)
    deleteSegModeAt(s, type, hi, idx)
    deleteSegCurvAt(s, type, hi, idx)
    removed++
  }
  return removed
}
function simplifyCurveAnchors() {
  if (!curveEditable.value) { toast('请先切换到“曲线”工具再精简锚点'); return }
  const s = activeCurve.value
  if (!s) { toast('请先生成曲线'); return }
  const tol = Math.max(0.5, Number(repair.value.simplifyTol) || 2)
  const before = countCurveAnchors([s]).total
  snapshotVector()
  let removed = simplifyContour(s, 'outer', -1, tol)
  ;(s.holes || []).forEach((_, hi) => { removed += simplifyContour(s, 'hole', hi, tol) })
  if (!removed) {
    vectorUndo.pop(); updateRepairHist()
    toast(`偏差均超过 ${tol}px，未删减锚点`)
    return
  }
  const after = countCurveAnchors([s]).total
  repair.value.curves.selectedAnchor = null
  repair.value.curves.selectedAnchors = []
  repair.value.curves.selectedSegment = null
  syncVectorFromCurveEdit(); repair.value.dirty = true
  drawRepairCurves()
  repair.value.status = `已精简 ${removed} 个冗余锚点（${before} → ${after}），形状偏差 ≤ ${tol}px`
  toast(repair.value.status)
}
function toggleSegmentArc() {
  if (!curveEditable.value) { toast('请先切换到“曲线”工具'); return }
  const sel = repair.value.curves.selectedSegment
  const s = activeCurve.value
  if (!sel || !s || sel.stroke !== repair.value.activeStroke) { toast('请先点击一条曲线段'); return }
  if (segModeAt(curveModes(s, sel.type, sel.hi), sel.i) === 'line') { toast('直线段无弧向，可先切换为曲线'); return }
  snapshotVector();
  const side = toggleArcAt(s, sel.type, sel.hi, sel.i)
  if (side == null) { toast('该线段已变化，请重新选择'); return }
  syncVectorFromCurveEdit()
  const label = segmentArcLabel(s, sel.type, sel.hi, sel.i)
  drawRepairCurves()
  repair.value.status = `第 ${sel.i + 1} 段已切换为${label}（仅该段）`
}

function cancelCurveDraft(msg) {
  if (!repair.value.curves.draft) return
  repair.value.curves.draft = null
  if (msg) repair.value.status = msg
  drawRepairCurves()
}
function startCurveDraft(p) {
  if (repair.value.curveDrawTarget === 'hole' && !repair.value.curves.strokes.length) {
    toast('请先生成/选择一个外轮廓，再挖孔')
    repair.value.status = '挖孔需要已有主体：请先生成曲线或选中目标笔画'
    return
  }
  const target = repair.value.curveDrawTarget === 'hole' ? 'hole' : 'outer'
  repair.value.showCurves = true
  repair.value.curves.draft = {
    target,
    points: [[p.x, p.y]],
    handles: [{ in: null, out: null, mode: 'corner' }],
    pointer: [p.x, p.y],
    dragIndex: 0,
    dragging: true,
    moved: false,
  }
  repair.value.curves.selectedAnchor = null
  repair.value.curves.selectedAnchors = []
  repair.value.curves.selectedSegment = null
  repair.value.status = target === 'hole'
    ? '矢量挖孔：在目标笔画实心内部点击落点并围成闭合圈；点起点/回车闭合后挖空，Esc 取消'
    : (repair.value.vectorTool === 'patch'
      ? '矢量补笔：画一圈闭合形状；点起点/回车闭合后新增一笔，Esc 取消'
      : '手动画线（外轮廓）：继续单击添加锚点，拖拽可拉出手柄；点起点/回车闭合，Esc 取消')
  drawRepairCurves()
}
function appendCurveDraftPoint(p) {
  const d = repair.value.curves.draft
  if (!d) return
  d.points.push([p.x, p.y])
  d.handles.push({ in: null, out: null, mode: 'corner' })
  d.dragIndex = d.points.length - 1
  d.dragging = true
  d.moved = false
  d.pointer = [p.x, p.y]
  drawRepairCurves()
}
function undoCurveDraftPoint() {
  const d = repair.value.curves.draft
  if (!d) return false
  if (d.points.length <= 1) { cancelCurveDraft('已取消手动画线'); return true }
  d.points.pop(); d.handles.pop(); d.dragIndex = -1; d.dragging = false; d.pointer = null
  repair.value.status = '已撤销上一个手动锚点'
  drawRepairCurves()
  return true
}
function commitCurveDraft() {
  const d = repair.value.curves.draft
  if (!d) return false
  if (d.points.length < 3) { toast('至少需要 3 个锚点才能闭合曲线'); return false }
  const pts = d.points.map(pt => [Math.round(pt[0]), Math.round(pt[1])])
  const handles = d.handles.map(h => ({
    in: h.in ? { x: +h.in.x, y: +h.in.y } : null,
    out: h.out ? { x: +h.out.x, y: +h.out.y } : null,
    mode: h.mode === 'corner' ? 'corner' : 'smooth',
  }))
  for (const h of handles) {
    if (h.in && Math.hypot(h.in.x, h.in.y) < 0.01) h.in = null
    if (h.out && Math.hypot(h.out.x, h.out.y) < 0.01) h.out = null
    if (!h.in && !h.out) h.mode = 'corner'
  }
  if (d.target === 'hole') {
    const targetIndex = resolveCarveTargetStroke(pts)
    const s = repair.value.curves.strokes?.[targetIndex]
    if (!s) { toast('请先选择/生成一个外轮廓，再添加内孔'); return false }
    const c = draftCentroid(pts)
    if (!strokeContainsPoint(c, s)) {
      toast('挖孔需画在主体内部：请在笔画实心区域内闭合一圈（会从该笔画挖空）')
      return false
    }
    repair.value.activeStroke = targetIndex
    ensureHandles(s); ensureArcs(s); ensureSegModes(s); ensureSegCurvs(s)
    if (!Array.isArray(s.holes)) s.holes = []
    s.holes.push(pts)
    s.arcs.holes.push(pts.map(() => 1))
    s.segModes.holes.push(pts.map(() => 'curve'))
    s.segCurv.holes.push(pts.map(() => 1))
    s.handles.holes.push(handles)
    repair.value.curves.selectedSegment = null
    setSelectedAnchor({ stroke: repair.value.activeStroke, key: `h-${s.holes.length - 1}-0` })
    repair.value.status = `已挖孔（第 ${targetIndex + 1} 笔，${pts.length} 个锚点）`
  } else {
    const stroke = { outer: pts, holes: [], arcs: { outer: pts.map(() => 1), holes: [] }, segModes: { outer: pts.map(() => 'curve'), holes: [] }, segCurv: { outer: pts.map(() => 1), holes: [] }, handles: { outer: handles, holes: [] } }
    ensureArcs(stroke); ensureSegModes(stroke); ensureSegCurvs(stroke); ensureHandles(stroke)
    repair.value.curves.strokes.push(stroke)
    repair.value.activeStroke = repair.value.curves.strokes.length - 1
    repair.value.showCurves = true
    setSelectedAnchor({ stroke: repair.value.activeStroke, key: 'o-0' })
    repair.value.curves.selectedSegment = null
    repair.value.status = `已手动创建外轮廓（${pts.length} 个锚点）`
  }
  repair.value.curves.draft = null
  // 矢量补笔/挖孔保持当前模式，便于连续操作；手动画线一次性退出。
  if (repair.value.vectorTool !== 'patch' && repair.value.vectorTool !== 'carve') {
    repair.value.curveDrawMode = false
  } else {
    repair.value.curveDrawMode = true
    repair.value.curveDrawTarget = repair.value.vectorTool === 'carve' ? 'hole' : 'outer'
  }
  syncVectorFromCurveEdit()
  repair.value.dirty = true
  drawRepairCurves()
  return true
}
function hitDraftStart(p) {
  const d = repair.value.curves.draft
  if (!d || d.points.length < 3) return false
  const zoom = repair.value.zoom || 1
  const tol = Math.max(6, 10 / Math.max(0.5, Math.min(zoom, 8)))
  const p0 = d.points[0]
  return Math.hypot(p.x - p0[0], p.y - p0[1]) <= tol
}
function toggleSegmentMode() {
  if (!curveEditable.value) { toast('请先切换到“曲线”工具'); return }
  const sel = repair.value.curves.selectedSegment
  const s = activeCurve.value
  if (!sel || !s || sel.stroke !== repair.value.activeStroke) { toast('请先点击一条曲线段'); return }
  snapshotVector();
  const mode = toggleSegModeAt(s, sel.type, sel.hi, sel.i)
  if (!mode) { toast('该线段已变化，请重新选择'); return }
  syncVectorFromCurveEdit()
  drawRepairCurves()
  repair.value.status = `第 ${sel.i + 1} 段已切换为${mode === 'line' ? '直线' : '曲线'}`
}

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
  // 手动画线：单击落点/拖拽拉手柄；点击起点闭合
  if (repair.value.curveDrawMode && curveEditable.value) {
    ev.preventDefault()
    const d = repair.value.curves.draft
    if (d && hitDraftStart(p)) { snapshotVector(); commitCurveDraft(); try { repairCanvas.releasePointerCapture?.(ev.pointerId) } catch { /* ignore */ } return }
    if (!d) startCurveDraft(p)
    else { /* adding point */ appendCurveDraftPoint(p) }
    try { repairCanvas.setPointerCapture?.(ev.pointerId) } catch { /* ignore */ }
    return
  }
  // 曲线锚点拖动优先于绘制；不改动像素，不进入撤销栈
  const handleHit = (!repair.value.showOriginal && !repair.value.curveAddMode && !repair.value.curveDrawMode && ev.detail < 2) ? hitCurveHandle(p) : null
  if (handleHit) {
    ev.preventDefault()
    const cs = activeCurve.value
    ensureHandles(cs)
    materializeHandles(cs, handleHit.type, handleHit.hi, handleHit.anchorIndex)
    const curH = getHandle(cs, handleHit.type, handleHit.hi, handleHit.anchorIndex)
    // PS: smooth point handles linked by default; Alt breaks symmetry (corner/independent). Corner stays independent unless converted.
    const linked = (curH.mode !== 'corner') && !ev.altKey
    const info = curveHandleInfo(cs, handleHit.type, handleHit.hi, handleHit.anchorIndex)
    repair.value.curves.dragging = {
      kind: 'handle', stroke: repair.value.activeStroke,
      type: handleHit.type, hi: handleHit.hi, anchorIndex: handleHit.anchorIndex,
      which: handleHit.which, seg: handleHit.seg,
      otherSeg: handleHit.otherSeg,
      ax: handleHit.ax, ay: handleHit.ay,
      startHx: handleHit.hx, startHy: handleHit.hy,
      startOther: info ? (handleHit.which === 'out' ? info.in : info.out) : null,
      linked,
      moved: false,
    }
    setHandle(cs, handleHit.type, handleHit.hi, handleHit.anchorIndex, { mode: linked ? 'smooth' : 'corner' })
    setSelectedAnchor({ stroke: repair.value.activeStroke, key: handleHit.type === 'outer' ? `o-${handleHit.anchorIndex}` : `h-${handleHit.hi}-${handleHit.anchorIndex}` })
    repair.value.curves.selectedSegment = null
    repair.value.status = linked
      ? '拖动手柄：两侧联动（平滑点），按住 Alt 可单独调整一侧'
      : '拖动手柄：仅调整这一侧（角点/独立）'
    drawRepairCurves()
    try { repairCanvas.setPointerCapture?.(ev.pointerId) } catch { /* ignore */ }
    return
  }
  const anchor = (!repair.value.showOriginal && !repair.value.curveDrawMode) ? hitCurveAnchor(p) : null
  const segHit = (!repair.value.showOriginal && curveEditable.value && !repair.value.curveAddMode && !repair.value.curveDrawMode && ev.detail < 2) ? hitCurveSegment(p) : null
  // Prefer segment selection over anchor when a segment is hit.
  const zoom = repair.value.zoom || 1
  let useAnchor = false
  if (anchor && !segHit) {
    useAnchor = true
  } else if (anchor && segHit) {
    const u = typeof segHit.u === 'number' ? segHit.u : 0.5
    const anchorPx = Math.max(3.2, 5.5 / Math.max(0.5, zoom))
    const veryCloseAnchor = anchor.d <= anchorPx
    const nearEnd = u < 0.12 || u > 0.88
    useAnchor = nearEnd && veryCloseAnchor
  }
  if (useAnchor) {
    if (repair.value.curveAddMode) {
      ev.preventDefault()
      setSelectedAnchor({ stroke: repair.value.activeStroke, key: anchor.key }, { append: !!(ev.shiftKey || ev.ctrlKey || ev.metaKey) })
      repair.value.curves.selectedSegment = null
      drawRepairCurves()
      return
    }
    ev.preventDefault()
    const cs = activeCurve.value
    ensureHandles(cs)
    if (ev.altKey) {
      materializeHandles(cs, anchor.type, anchor.i, anchor.anchor)
      const curH = getHandle(cs, anchor.type, anchor.i, anchor.anchor)
      repair.value.curves.dragging = {
        ...anchor, kind: 'anchorConvert', stroke: repair.value.activeStroke,
        startX: p.x, startY: p.y,
        ax: anchor.pts[anchor.anchor][0], ay: anchor.pts[anchor.anchor][1],
        wasSmooth: curH.mode !== 'corner' && !!(curH.in || curH.out),
        moved: false, dirtied: false,
      }
      _curveDragActive = false
      setSelectedAnchor({ stroke: repair.value.activeStroke, key: anchor.key })
      repair.value.curves.selectedSegment = null
      repair.value.status = 'Alt拖动转尖角/平滑切换，松手后按新类型生成曲线'
      try { repairCanvas.setPointerCapture?.(ev.pointerId) } catch { /* ignore */ }
      return
    }
    if (ev.detail >= 2) {
      snapshotVector();
      const mode = toggleAnchorCornerSmooth(cs, anchor.type, anchor.i, anchor.anchor)
      syncVectorFromCurveEdit(); repair.value.dirty = true
      setSelectedAnchor({ stroke: repair.value.activeStroke, key: anchor.key })
      repair.value.curves.selectedSegment = null
      drawRepairCurves()
      repair.value.status = mode === 'smooth' ? '已转换为平滑锚点' : '已转换为尖角锚点'
      return
    }
    const additive = !!(ev.shiftKey || ev.ctrlKey || ev.metaKey)
    if (additive) {
      setSelectedAnchor({ stroke: repair.value.activeStroke, key: anchor.key }, { append: true })
      repair.value.curves.selectedSegment = null
      drawRepairCurves()
      return
    }
    // keep multi-selection when dragging an already-selected anchor
    const already = isAnchorSelected(repair.value.activeStroke, anchor.key)
    if (!already) {
      setSelectedAnchor({ stroke: repair.value.activeStroke, key: anchor.key })
    } else {
      // ensure primary points to clicked one but keep list
      const list = selectedAnchorsForStroke(repair.value.activeStroke)
      repair.value.curves.selectedAnchor = { stroke: repair.value.activeStroke, key: anchor.key }
      repair.value.curves.selectedAnchors = list.map(x => ({ stroke: repair.value.activeStroke, key: anchorKey(x.type,x.hi,x.index) }))
    }
    const group = selectedAnchorsForStroke(repair.value.activeStroke).map(sel => {
      const pts = sel.type === 'outer' ? cs.outer : cs.holes?.[sel.hi]
      const pt = pts?.[sel.index]
      return pt ? { ...sel, orig: [pt[0], pt[1]], ptsRefType: sel.type, ptsRefHi: sel.hi } : null
    }).filter(Boolean)
    repair.value.curves.dragging = { ...anchor, kind: 'anchor', startX: p.x, startY: p.y, origX: anchor.pts[anchor.anchor][0], origY: anchor.pts[anchor.anchor][1], dirtied: false, moved: false, group }
    _curveDragActive = false
    repair.value.curves.selectedSegment = null
    drawRepairCurves()
    repair.value.status = group.length > 1 ? `已选中 ${group.length} 个锚点，拖动可整体移动，按 Delete 批量删除` : '单击可选中锚点，Shift/Ctrl 多选后按 Delete 删除'
    try { repairCanvas.setPointerCapture?.(ev.pointerId) } catch { /* ignore */ }
    return
  }
  // Empty area in curve edit mode: start marquee multi-select (Shift/Ctrl appends on pointer up)
  if (curveEditable.value && !repair.value.curveAddMode && !repair.value.curveDrawMode && !segHit && !anchor && !handleHit) {
    ev.preventDefault()
    repair.value.curves.dragging = { kind: 'marquee', startX: p.x, startY: p.y, additive: !!(ev.shiftKey || ev.ctrlKey || ev.metaKey), moved: false }
    repair.value.curves.marquee = { active: true, x0: p.x, y0: p.y, x1: p.x, y1: p.y }
    if (!(ev.shiftKey || ev.ctrlKey || ev.metaKey)) { repair.value.curves.selectedAnchor = null; repair.value.curves.selectedAnchors = [] }
    repair.value.curves.selectedSegment = null
    drawRepairCurves()
    try { repairCanvas.setPointerCapture?.(ev.pointerId) } catch { /* ignore */ }
    return
  }

  if (segHit) {
    const seg = segHit
    ev.preventDefault()
    const cs = activeCurve.value
    const pts = arcPointsFor(cs, seg.type, seg.hi) || []
    const n = pts.length
    const p1 = pts[seg.i]
    const p2 = pts[(seg.i + 1) % n]
    const dx = (p2?.[0] || 0) - (p1?.[0] || 0)
    const dy = (p2?.[1] || 0) - (p1?.[1] || 0)
    const len = Math.hypot(dx, dy) || 1
    const side = arcSideAt(curveArcs(cs, seg.type, seg.hi), seg.i)
    const signedDist = ((p.x - (p1?.[0]||0)) * (-dy) + (p.y - (p1?.[1]||0)) * dx) / len * side
    repair.value.curves.selectedSegment = { stroke: repair.value.activeStroke, type: seg.type, hi: seg.hi, i: seg.i }
    repair.value.curves.selectedAnchor = null
    const mode = segModeAt(curveModes(cs, seg.type, seg.hi), seg.i)
    // Default (AI-like): drag curve segment to reshape directly (moves that segment's handles, anchors fixed).
    // Shift+drag: adjust curvature scalar only (legacy/fine-tune). Line segments keep curvature n/a.
    if (mode !== 'line' && !ev.shiftKey) {
      const aIdx = seg.i
      const bIdx = (seg.i + 1) % n
      materializeHandles(cs, seg.type, seg.hi, aIdx)
      materializeHandles(cs, seg.type, seg.hi, bIdx)
      const ha = getHandle(cs, seg.type, seg.hi, aIdx)
      const hb = getHandle(cs, seg.type, seg.hi, bIdx)
      repair.value.curves.dragging = {
        kind: 'segmentShape', stroke: repair.value.activeStroke, type: seg.type, hi: seg.hi, i: seg.i, seg: seg.i,
        aIdx, bIdx, startPx: p.x, startPy: p.y,
        startAOut: ha.out ? { ...ha.out } : { x: 0, y: 0 },
        startBIn: hb.in ? { ...hb.in } : { x: 0, y: 0 },
        startAIn: ha.in ? { ...ha.in } : null,
        startBOut: hb.out ? { ...hb.out } : null,
        modeA: ha.mode || 'smooth', modeB: hb.mode || 'smooth',
        moved: false,
      }
      repair.value.status = `已选中第 ${seg.i + 1} 段：拖动可直接改形（Shift+拖动调曲率）`
    } else {
      repair.value.curves.dragging = {
        kind: 'segment', stroke: repair.value.activeStroke, type: seg.type, hi: seg.hi, i: seg.i, seg: seg.i,
        p1: { x: p1?.[0]||0, y: p1?.[1]||0 }, dx, dy, len, side,
        start: signedDist, baseCurv: curvAt(curveCurvs(cs, seg.type, seg.hi), seg.i), moved: false,
      }
      repair.value.status = mode === 'line'
        ? `已选中第 ${seg.i + 1} 段（直线）：按 L 可切回曲线`
        : `已选中第 ${seg.i + 1} 段：拖动调曲率（默认拖动为直接改形）`
    }
    drawRepairCurves()
    try { repairCanvas.setPointerCapture?.(ev.pointerId) } catch { /* ignore */ }
    return
  }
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
  // 曲线工具只负责编辑锚点，不落笔；补笔/擦除由 curveEditable 排除，直接落笔改像素。
  if (curveEditable.value) { ev.preventDefault(); return }
  if (!snapshotRepair()) return
  ev.preventDefault()
  painting = true
  repair.value.dirty = true
  // 位图改动后旧 SVG/曲线不再对应当前像素；保存时强制重建，避免“改了但矢量没变”。
  markRepairVectorStale()
  repair.value.pixelsStale = true
  repair.value.status = '位图已修改：可点“重建曲线”立即同步，保存时也会自动按当前像素重建矢量'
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
  const draft = repair.value.curves.draft
  if (draft && draft.dragging) {
    ev.preventDefault()
    const dx = p.x - draft.points[draft.dragIndex][0]
    const dy = p.y - draft.points[draft.dragIndex][1]
    if (Math.hypot(dx, dy) > 0.8) {
      draft.moved = true
      draft.handles[draft.dragIndex] = { in: { x: -dx, y: -dy }, out: { x: dx, y: dy }, mode: 'smooth' }
    }
    // 拖拽拉手柄时不更新橡皮筋终点
    drawRepairCurves()
    return
  }
  if (draft && repair.value.curveDrawMode) {
    draft.pointer = [p.x, p.y]
    scheduleDrawRepairCurves()
  }
  const drag = repair.value.curves.dragging
  if (drag) {
    ev.preventDefault()
    if (drag.kind === 'marquee') {
      repair.value.curves.marquee = { ...(repair.value.curves.marquee || {}), active: true, x0: drag.startX, y0: drag.startY, x1: p.x, y1: p.y }
      drag.moved = Math.hypot(p.x - drag.startX, p.y - drag.startY) > 2
      scheduleDrawRepairCurves()
      return
    }
    const cs = activeCurve.value
    if (cs) {
      if (drag.kind === 'handle') {
        // AI-like: smooth point = collinear handles (linked direction), but each side keeps its own length
        // for natural brush-stroke shaping. Alt => independent (corner). Shift constrains angle to 45°.
        const linked = drag.linked && !ev.altKey
        let hx = p.x - drag.ax
        let hy = p.y - drag.ay
        if (ev.shiftKey) {
          // constrain handle angle to 45° increments
          const ang = Math.atan2(hy, hx)
          const snap = Math.round(ang / (Math.PI / 4)) * (Math.PI / 4)
          const lenA = Math.hypot(hx, hy)
          hx = Math.cos(snap) * lenA
          hy = Math.sin(snap) * lenA
        }
        const len = Math.hypot(hx, hy)
        // prevent degenerate zero-length handle
        const minLen = 0.5
        const nx = len < minLen ? (drag.which === 'out' ? 1 : -1) : hx
        const ny = len < minLen ? 0 : hy
        const patch = { mode: linked ? 'smooth' : 'corner' }
        if (drag.which === 'out') patch.out = { x: nx, y: ny }
        else patch.in = { x: nx, y: ny }
        if (linked) {
          // Keep opposite side collinear (opposite direction) but PRESERVE its length (AI smooth-point feel).
          // This avoids the "equal-length mirror" stiffness that breaks brush-stroke tapers.
          const other = drag.startOther
          const curH = getHandle(cs, drag.type, drag.hi, drag.anchorIndex)
          const otherCur = drag.which === 'out' ? (other || (curH.in ? { x: curH.in.x + drag.ax, y: curH.in.y + drag.ay } : null))
                                                : (other || (curH.out ? { x: curH.out.x + drag.ax, y: curH.out.y + drag.ay } : null))
          const otherLen = otherCur ? Math.hypot(otherCur.x - drag.ax, otherCur.y - drag.ay) : Math.hypot(nx, ny)
          const nLen = Math.hypot(nx, ny) || 1
          const ux = nx / nLen, uy = ny / nLen
          const keep = Math.max(minLen, otherLen)
          const mirror = { x: -ux * keep, y: -uy * keep }
          if (drag.which === 'out') patch.in = mirror
          else patch.out = mirror
        } else {
          // corner/independent: keep the other handle where it currently is (materialize if it was auto)
          const other = drag.startOther
          const curH = getHandle(cs, drag.type, drag.hi, drag.anchorIndex)
          if (other && drag.which === 'out' && !curH.in) {
            patch.in = { x: other.x - drag.ax, y: other.y - drag.ay }
          } else if (other && drag.which === 'in' && !curH.out) {
            patch.out = { x: other.x - drag.ax, y: other.y - drag.ay }
          }
        }
        if (!drag.dirtied) { snapshotVector(); repair.value.dirty = true; drag.dirtied = true; _curveDragActive = true; }
        setHandle(cs, drag.type, drag.hi, drag.anchorIndex, patch)
        if (Math.hypot((p.x - drag.ax) - (drag.startHx - drag.ax), (p.y - drag.ay) - (drag.startHy - drag.ay)) > 0.5) drag.moved = true
        bumpCurveVersion({ skipVectorSync: true })
        scheduleDrawRepairCurves()
      } else if (drag.kind === 'anchorConvert') {
        // PS Convert Point: drag from anchor to pull out symmetric handles; Alt+click (no drag) handled on pointerup.
        const dx = p.x - drag.ax
        const dy = p.y - drag.ay
        if (Math.hypot(dx, dy) > 1.2) {
          if (!drag.dirtied) { snapshotVector(); repair.value.dirty = true; drag.dirtied = true; _curveDragActive = true; }
          drag.moved = true
          setHandle(cs, drag.type, drag.i, drag.anchor, { mode: 'smooth', in: { x: -dx, y: -dy }, out: { x: dx, y: dy } })
          bumpCurveVersion({ skipVectorSync: true }); scheduleDrawRepairCurves()
        }
      } else if (drag.kind === 'segmentShape') {
        // PS-like Direct Selection segment reshape: move the two handles of this segment only.
        const dx = p.x - drag.startPx
        const dy = p.y - drag.startPy
        if (Math.abs(dx) > 0.2 || Math.abs(dy) > 0.2) {
          if (!drag.dirtied) { snapshotVector(); repair.value.dirty = true; drag.dirtied = true; _curveDragActive = true; }
          drag.moved = true
          const aPatch = { mode: drag.modeA || 'corner', out: { x: (drag.startAOut?.x || 0) + dx, y: (drag.startAOut?.y || 0) + dy } }
          const bPatch = { mode: drag.modeB || 'corner', in: { x: (drag.startBIn?.x || 0) + dx, y: (drag.startBIn?.y || 0) + dy } }
          // keep opposite sides stable (materialized snapshot)
          if (drag.startAIn) aPatch.in = { ...drag.startAIn }
          if (drag.startBOut) bPatch.out = { ...drag.startBOut }
          setHandle(cs, drag.type, drag.hi, drag.aIdx, aPatch)
          setHandle(cs, drag.type, drag.hi, drag.bIdx, bPatch)
          bumpCurveVersion({ skipVectorSync: true }); scheduleDrawRepairCurves()
        }
      } else if (drag.kind === 'segment') {
        // signed distance from pointer to chord (positive = body/outward side)
        let signedDist
        if (drag.p1 && typeof drag.dx === 'number') {
          signedDist = ((p.x - (drag.p1.x || 0)) * (-(drag.dy || 0)) + (p.y - (drag.p1.y || 0)) * (drag.dx || 0)) / (drag.len || 1) * (drag.side || 1)
        } else {
          // legacy/fallback
          const delta = (p.x - (drag.mid?.x || 0)) * (drag.nx || 0) + (p.y - (drag.mid?.y || 0)) * (drag.ny || 0)
          signedDist = delta
        }
        const raw = (drag.baseCurv || 1) + (signedDist - (drag.start || 0)) / 40
        const next = Math.max(0.2, Math.min(3, Math.round(raw * 100) / 100))
        const prev = curvAt(curveCurvs(cs, drag.type, drag.hi), drag.seg)
        if (Math.abs(prev - next) > 0.001) {
          if (!drag.dirtied) { snapshotVector(); repair.value.dirty = true; drag.dirtied = true; _curveDragActive = true; }
          setSegCurvAt(cs, drag.type, drag.hi, drag.seg, next)
          drag.moved = true
          bumpCurveVersion({ skipVectorSync: true })
          scheduleDrawRepairCurves()
        } else if (Math.abs(signedDist - (drag.start || 0)) > 1.5) {
          drag.moved = true
        }
      } else {
        // Move selected anchor(s). Supports marquee multi-select drag.
        let nx = p.x, ny = p.y
        if (ev.shiftKey && drag.startX != null) {
          const dx = nx - drag.startX, dy = ny - drag.startY
          const ang = Math.atan2(dy, dx)
          const snap = Math.round(ang / (Math.PI / 4)) * (Math.PI / 4)
          const len = Math.hypot(dx, dy)
          nx = drag.startX + Math.cos(snap) * len
          ny = drag.startY + Math.sin(snap) * len
        }
        const dx = nx - drag.startX
        const dy = ny - drag.startY
        if (Math.abs(dx) > 0.01 || Math.abs(dy) > 0.01) {
          if (!drag.dirtied) { snapshotVector(); repair.value.dirty = true; drag.dirtied = true; _curveDragActive = true; }
          const group = (Array.isArray(drag.group) && drag.group.length) ? drag.group : [{ type: drag.type, hi: drag.i, index: drag.anchor, orig: [drag.origX, drag.origY] }]
          for (const g of group) {
            const pts = g.type === 'outer' ? cs.outer : cs.holes?.[g.hi]
            if (!pts || !pts[g.index] || !g.orig) continue
            pts[g.index] = [g.orig[0] + dx, g.orig[1] + dy]
          }
          drag.moved = true
          bumpCurveVersion({ skipVectorSync: true })
          scheduleDrawRepairCurves()
        }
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
  const draft = repair.value.curves.draft
  if (draft && draft.dragging) {
    draft.dragging = false
    // click (no drag) keeps corner point; drag already set handles
    try { repairCanvas.releasePointerCapture?.(ev.pointerId) } catch { /* ignore */ }
    drawRepairCurves()
    return
  }
  if (repair.value.curves.dragging) {
    const dragEnd = repair.value.curves.dragging
    repair.value.curves.dragging = null
    _curveDragActive = false
    try { repairCanvas.releasePointerCapture?.(ev.pointerId) } catch { /* ignore */ }
    if (dragEnd.kind === 'marquee') {
      const m = repair.value.curves.marquee
      repair.value.curves.marquee = null
      if (dragEnd.moved && m) {
        const x0 = Math.min(m.x0, m.x1), x1 = Math.max(m.x0, m.x1)
        const y0 = Math.min(m.y0, m.y1), y1 = Math.max(m.y0, m.y1)
        const s = activeCurve.value
        const picked = []
        const pushPts = (pts, type, hi) => {
          (pts || []).forEach((pt, index) => {
            if (pt[0] >= x0 && pt[0] <= x1 && pt[1] >= y0 && pt[1] <= y1) picked.push({ stroke: repair.value.activeStroke, key: anchorKey(type, hi, index) })
          })
        }
        if (s) { pushPts(s.outer, 'outer', -1); (s.holes || []).forEach((h, hi) => pushPts(h, 'hole', hi)) }
        const base = dragEnd.additive && Array.isArray(repair.value.curves.selectedAnchors) ? repair.value.curves.selectedAnchors.slice() : []
        const merged = base.slice()
        for (const it of picked) if (!merged.some(x => x.stroke===it.stroke && x.key===it.key)) merged.push(it)
        repair.value.curves.selectedAnchors = merged
        repair.value.curves.selectedAnchor = merged.length ? merged[merged.length - 1] : null
        repair.value.status = picked.length ? `已框选 ${picked.length} 个锚点，可按 Shift/Ctrl 追加` : '框选区域内没有锚点'
      } else if (!dragEnd.additive) {
        repair.value.curves.selectedAnchor = null
        repair.value.curves.selectedAnchors = []
        repair.value.curves.selectedSegment = null
        repair.value.status = '已取消选中'
      }
      drawRepairCurves()
      return
    }
    if (dragEnd.kind === 'segment') {
      if (dragEnd.moved) {
        repair.value.status = `第 ${dragEnd.seg + 1} 段曲率已调整（仅该段）`
      } else {
        repair.value.status = `已选中第 ${dragEnd.seg + 1} 段：按住拖动可调曲率，按空格/F翻弧向`
      }
    } else if (dragEnd.kind === 'handle') {
      if (dragEnd.moved) {
        repair.value.status = (dragEnd.linked && !ev.altKey) ? '已调整锚点两侧手柄（联动平滑）' : '已调整锚点单侧手柄（独立/角点）'
      } else {
        repair.value.status = '已选中手柄：拖动可调方向/曲率（默认联动；按住 Alt 拖动=仅调一侧）'
      }
    } else if (dragEnd.kind === 'anchorConvert') {
      if (!dragEnd.moved) {
        const cs = activeCurve.value
        if (cs) {
          if (dragEnd.wasSmooth) {
            clearAnchorHandles(cs, dragEnd.type, dragEnd.i, dragEnd.anchor)
            repair.value.status = '已转换为角点，两侧手柄已移除'
          } else {
            setAnchorMode(cs, dragEnd.type, dragEnd.i, dragEnd.anchor, 'smooth')
            repair.value.status = '已转为平滑锚点，已重建两侧手柄'
          }
          syncVectorFromCurveEdit(); repair.value.dirty = true
          drawRepairCurves()
        }
      } else {
        repair.value.status = '已拖动并转换为尖角/平滑锚点'
      }
    } else if (dragEnd.kind === 'segmentShape') {
      repair.value.status = dragEnd.moved ? `已调整了第 ${dragEnd.seg + 1} 段曲线的形状` : `已选中第 ${dragEnd.seg + 1} 段，拖动可改形（Shift+拖动调曲率）`
    } else if (dragEnd.kind === 'anchor') {
      repair.value.status = dragEnd.moved ? '已调整位置' : '已选中锚点，按 Delete 键可删除'
    }
    if (dragEnd.dirtied) { syncVectorFromCurveEdit(); drawRepairCurves(); }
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
  // Do NOT clear curves.dragging here: pointer capture should keep drag alive, but
  // some browsers still emit pointerleave; clearing it breaks "drag segment to adjust curvature".
  // Drag is finalized by pointerup/pointercancel.
  if (painting && !repair.value.curves.dragging) {
    painting = false
    lastPaintPt = null
    updateRepairHist()
  }
}
const REPAIR_STEP_LABELS = {
  grayscale: '灰度', invert: '反相', background: '去背景杂点', upscale: '放大',
  curve: '生成曲线', fill: '补笔', erase: '擦除',
}
const REPAIR_STEP_ORDER = ['grayscale', 'invert', 'background', 'upscale', 'curve', 'fill', 'erase']
let activeRepairJob = null // {id, reject, cleanup, timer}
function cancelRepairCompute(reason = '已取消本次修复计算') {
  const job = activeRepairJob
  if (!job) {
    if (repair.value.runningAuto || repair.value.runningStep) {
      repair.value.runningAuto = false
      repair.value.runningStep = ''
      repair.value.status = reason
    }
    return
  }
  activeRepairJob = null
  try { job.cleanup?.() } catch {}
  try { repairWorker?.terminate() } catch {}
  repairWorker = null
  repair.value.runningAuto = false
  repair.value.runningStep = ''
  repair.value.status = reason
  try { job.reject?.(new Error(reason)) } catch {}
}
function ensureRepairWorker() {
  if (repairWorker) return repairWorker
  try {
    repairWorker = new Worker(new URL('../lib/repairWorker.js', import.meta.url), { type: 'module' })
    repairWorker.onerror = () => { repairWorker?.terminate(); repairWorker = null }
  } catch {
    repairWorker = null // 环境不支持 Worker 时回退同步执行
  }
  return repairWorker
}
function runRepairJobAsync(payload) {
  const worker = ensureRepairWorker()
  const syncRun = () => payload.step
    ? runRepairStep(payload.image, payload.step, payload.options || {})
    : runRepairPipeline(payload.image, payload.options || {})
  if (!worker) return Promise.resolve(syncRun())
  const id = ++repairWorkerSeq
  return new Promise((resolve, reject) => {
    let settled = false
    const finish = (fn, val) => { if (settled) return; settled = true; if (activeRepairJob?.id === id) activeRepairJob = null; fn(val) }
    const timer = setTimeout(() => {
      cleanup()
      try { worker.terminate() } catch {}
      repairWorker = null
      finish(reject, new Error('修复计算超时，请缩小倍数或重试'))
    }, 120000)
    const onMessage = e => {
      const msg = e.data
      if (!msg || msg.id !== id) return
      if (msg.type === 'step') { payload.options?.onStep?.(msg.name); return }
      cleanup()
      if (msg.type === 'done') finish(resolve, msg.result)
      else if (msg.type === 'error') finish(reject, new Error(msg.message || '修复计算失败'))
    }
    const onError = e => {
      cleanup()
      try { worker.terminate() } catch {}
      repairWorker = null
      finish(reject, new Error(e.message || '修复线程异常'))
    }
    function cleanup() {
      clearTimeout(timer)
      worker.removeEventListener('message', onMessage)
      worker.removeEventListener('error', onError)
    }
    activeRepairJob = { id, reject: (e) => finish(reject, e), cleanup, timer }
    worker.addEventListener('message', onMessage)
    worker.addEventListener('error', onError)
    try {
      // onStep 是函数，无法结构化克隆；由 Worker 通过消息回传进度。
      const { onStep, ...options } = payload.options || {}
      const { step, image } = payload
      const data = image.data instanceof Uint8ClampedArray ? image.data : new Uint8ClampedArray(image.data)
      // 复制一份像素缓冲发给 Worker，可 transfer 零拷贝；主线程保留自己的 src 不受影响。
      const buf = data.buffer.slice(0)
      const msgImage = { data: new Uint8ClampedArray(buf), width: image.width, height: image.height }
      worker.postMessage({ id, ...(step ? { step } : {}), image: msgImage, options }, [buf])
    } catch (e) {
      cleanup()
      activeRepairJob = null
      // postMessage/transfer 失败时回退同步执行，避免功能不可用
      try { finish(resolve, syncRun()) } catch (err) { finish(reject, err) }
    }
  })
}
function imagePayload(src) {
  return { data: src.data, width: src.width, height: src.height }
}
function runRepairPipelineAsync(src, options) {
  return runRepairJobAsync({ image: imagePayload(src), options })
}
function runRepairStepAsync(step, src, options) {
  return runRepairJobAsync({ step, image: imagePayload(src), options })
}
async function runOneClickRepair() {
  if (!repair.value.activeId || !repairCtx || repair.value.runningAuto) return
  repair.value.runningAuto = true
  repair.value.status = '一键修复：准备中…'
  await nextTick()
  await new Promise(resolve => requestAnimationFrame(resolve))
  try {
    const before = captureRepairSnapshot()
    if (!before) throw new Error('编辑器尚未就绪')
    const src = repairCtx.getImageData(
      repairCrop.value.x, repairCrop.value.y,
      repairCanvasSize.value.w, repairCanvasSize.value.h)
    const step = Math.max(1, Math.floor(plannedRepairScale.value / before.scale))
    const steps = []
    const result = await runRepairPipelineAsync(src, {
      requestedScale: step,
      maxHoleArea: repair.value.maxHoleArea,
      maxSpeckArea: repair.value.maxSpeckArea,
      onStep: name => {
        steps.push(name)
        repair.value.status = `一键修复：${REPAIR_STEP_LABELS[name] || name}…`
      },
    })

    // 放大后重建 1.25 留白工作板；撤销栈保留放大前的尺寸与偏移。
    const padX = Math.round(result.imageData.width * 0.125)
    const padY = Math.round(result.imageData.height * 0.125)
    const boardW = result.imageData.width + padX * 2
    const boardH = result.imageData.height + padY * 2
    repairCanvas.width = boardW
    repairCanvas.height = boardH
    const ctx = repairCanvas.getContext('2d', { willReadFrequently: true })
    ctx.clearRect(0, 0, boardW, boardH)
    if (result.mode !== 'transparent') {
      const bg = result.mode === 'light' ? '#ffffff' : '#000000'
      ctx.fillStyle = bg
      ctx.fillRect(0, 0, boardW, padY)
      ctx.fillRect(0, boardH - padY, boardW, padY)
      ctx.fillRect(0, padY, padX, result.imageData.height)
      ctx.fillRect(boardW - padX, padY, padX, result.imageData.height)
    }
    ctx.putImageData(toImageData(result.imageData), padX, padY)
    repairCtx = ctx
    repairCrop.value = { x: padX, y: padY }
    repairCanvasSize.value = { w: result.imageData.width, h: result.imageData.height }
    repair.value.appliedScale = Math.max(1, before.scale * result.scale)
    repair.value.mode = result.mode
    repairUndo.push(before)
    if (repairUndo.length > 16) repairUndo.shift()
    repairRedo = []
    updateRepairHist()

    adoptGeneratedCurves(result.strokes)
    repair.value.tool = 'curve'
    repair.value.vectorMode = 'vector'
    repair.value.dirty = true
    // 一键修复后自动进入矢量编辑：工具面板切到「曲线」
    floatStep.value = 'curve'
    floatPanelOpen.value = true
    await nextTick()
    syncCurveCanvas()
    fitRepair()
    if (restoredFromVector) { bumpCurveVersion({ keepVectorFresh: true }); drawRepairCurves() }
    drawRepairCurves()

    const chain = steps.map(n => REPAIR_STEP_LABELS[n] || n).join(' → ')
    repair.value.stepDone = Object.fromEntries(REPAIR_STEP_ORDER.map(n => [n, true]))
    repair.value.status = `七步完成：${chain}；补 ${result.stats.filledHoles} 洞 / 去 ${result.stats.removedSpecksBefore + result.stats.removedSpecksAfter} 杂点，${repair.value.appliedScale} 倍，已进入矢量编辑`
    toast(repair.value.status)
  } catch (e) {
    toast('一键修复失败：' + e.message)
  } finally {
    repair.value.runningAuto = false
  }
}
/**
 * 把单步结果写回工作板：尺寸变化时重建 1.25 留白板并同步裁剪偏移。
 */
function putRepairStepImage(result) {
  const w = result.imageData.width
  const h = result.imageData.height
  const padX = Math.round(w * 0.125)
  const padY = Math.round(h * 0.125)
  const boardW = w + padX * 2
  const boardH = h + padY * 2
  if (repairCanvas.width !== boardW || repairCanvas.height !== boardH) {
    repairCanvas.width = boardW
    repairCanvas.height = boardH
  }
  const ctx = repairCanvas.getContext('2d', { willReadFrequently: true })
  ctx.clearRect(0, 0, boardW, boardH)
  if (result.mode !== 'transparent') {
    const bg = result.mode === 'light' ? '#ffffff' : '#000000'
    ctx.fillStyle = bg
    ctx.fillRect(0, 0, boardW, padY)
    ctx.fillRect(0, boardH - padY, boardW, padY)
    ctx.fillRect(0, padY, padX, h)
    ctx.fillRect(boardW - padX, padY, padX, h)
  }
  ctx.putImageData(toImageData(result.imageData), padX, padY)
  repairCtx = ctx
  repairCrop.value = { x: padX, y: padY }
  repairCanvasSize.value = { w, h }
}

/**
 * 人工逐步执行：每步只处理当前一步，可在两步之间手动微调曲线/补笔/擦除。
 * 单步同样在 Worker 中运行，避免放大步骤卡住主线程。
 */
async function runRepairStepManual(step) {
  if (!repair.value.activeId || !repairCtx || repair.value.runningAuto || repair.value.runningStep) return
  if (!REPAIR_STEP_ORDER.includes(step)) return
  if (bitmapEditingDisabled.value && step !== 'curve' && step !== 'upscale') { toast('已进入矢量编辑，请使用曲线工具；如需重建可再次放大或一键修复'); return }
  repair.value.runningStep = step
  repair.value.status = `正在执行：${REPAIR_STEP_LABELS[step]}…`
  await nextTick()
  await new Promise(resolve => requestAnimationFrame(resolve))
  try {
    const before = captureRepairSnapshot()
    if (!before) throw new Error('编辑器尚未就绪')
    const src = repairCtx.getImageData(
      repairCrop.value.x, repairCrop.value.y,
      repairCanvasSize.value.w, repairCanvasSize.value.h)
    const stepOptions = {
      factor: Math.max(1, Number(repair.value.requestedScale) || 1),
      appliedScale: before.scale,
      mode: repair.value.mode,
      maxHoleArea: repair.value.maxHoleArea,
      maxSpeckArea: repair.value.maxSpeckArea,
    }
    if (step === 'background') { stepOptions.makeTransparent = true; stepOptions.pureBlackInk = true }
    if (step === 'curve') { stepOptions.epsilon = 1.0; stepOptions.minHoleArea = 16; stepOptions.smooth = repair.value.curveSmooth }
    const result = await runRepairStepAsync(step, src, stepOptions)
    const st = result.stats || {}
    const noop = (step === 'grayscale' && !st.grayscale)
      || (step === 'invert' && !st.inverted)
      || (step === 'background' && !st.removedSpecks && !st.transparentized && !st.blackened)
      || (step === 'fill' && !st.filledHoles && !st.whitePixels)
      || (step === 'erase' && !st.removedSpecks && !st.smoothedPixels)
    if (noop) {
      repair.value.stepDone = { ...repair.value.stepDone, [step]: true }
      repair.value.status = `${REPAIR_STEP_LABELS[step]}：当前图已满足要求，无需改动`
      toast(repair.value.status)
      return
    }

    putRepairStepImage(result)
    if (step === 'upscale') repair.value.appliedScale = Math.max(1, result.scale)
    repair.value.mode = result.mode
    repairUndo.push(before)
    if (repairUndo.length > 16) repairUndo.shift()
    repairRedo = []

    let curveStats = null
    if (step === 'curve') {
      adoptGeneratedCurves(result.strokes)
      repair.value.tool = 'curve'
      repair.value.vectorMode = 'vector'
      repair.value.stepDone = { ...repair.value.stepDone, curve: true }
      curveStats = result.stats || {}
    } else if (step === 'upscale') {
      invalidateCurves()
      regenerateCurvesFromPixels({ silent: true })
      repair.value.tool = 'curve'
      repair.value.vectorMode = 'vector'
      repair.value.stepDone = { ...repair.value.stepDone, upscale: true, curve: repair.value.curves.strokes.length > 0 }
      // 自动进入矢量编辑：工具面板同步切到「曲线」
      floatStep.value = 'curve'
      floatPanelOpen.value = true
    } else {
      const canAutoCurve = (Number(repair.value.appliedScale) || 1) > 1 || ((step === 'fill' || step === 'erase') && repair.value.curves.strokes.length > 0)
      if (canAutoCurve) {
        regenerateCurvesFromPixels({ silent: true })
      } else {
        invalidateCurves()
      }
      if (step === 'fill' || step === 'erase') {
        repair.value.tool = step === 'fill' ? 'brush' : 'eraser'
        repair.value.curveDrawMode = false
        repair.value.curveAddMode = false
      }
      repair.value.stepDone = { ...repair.value.stepDone, [step]: true, curve: repair.value.curves.strokes.length > 0 }
    }
    if (step !== 'upscale' && step !== 'curve') repair.value.stepDone = { ...repair.value.stepDone, [step]: true }

    repair.value.dirty = true
    await nextTick()
    syncCurveCanvas()
    fitRepair()
    if (restoredFromVector) { bumpCurveVersion({ keepVectorFresh: true }); drawRepairCurves() }
    drawRepairCurves()

    let msg = `${REPAIR_STEP_LABELS[step]}完成`
    if (step === 'grayscale') msg += `：调整 ${st.grayscale || 0} 个像素`
    if (step === 'invert') msg += st.inverted ? '：已反相为白底黑字' : '：已是白底黑字，无需反相'
    if (step === 'background') msg += `：去 ${st.removedSpecks || 0} 个杂点，透明 ${st.transparentized || 0} 像素，纯黑 ${st.blackened || 0} 像素`
    if (step === 'upscale') msg += `：${st.from?.join('×')} → ${st.to?.join('×')}（累计 ${repair.value.appliedScale} 倍）；已自动生成矢量曲线，可直接微调`
    if (step === 'curve') msg += `：生成 ${(curveStats?.strokes ?? st.strokes) || 0} 条可微调曲线`
    if (step === 'fill') msg += `：补 ${st.filledHoles || 0} 处空洞`
    if (step === 'erase') msg += `：去 ${st.removedSpecks || 0} 个杂点 / 平滑 ${st.smoothedPixels || 0} 像素`
    repair.value.status = msg + (step === 'upscale' ? '' : '，可继续下一步或手动微调')
    toast(msg)
  } catch (e) {
    if (String(e?.message || e) === '已取消本次修复计算') {
      repair.value.status = '已取消本次修复计算'
    } else {
      toast(`${REPAIR_STEP_LABELS[step]}失败：${e.message}`)
    }
  } finally {
    repair.value.runningStep = ''
  }
}

function regenerateCurvesFromPixels({ silent = false, statusPrefix = '' } = {}) {
  if (!repairCtx || !repairCanvas) return 0
  const img = repairCtx.getImageData(
    repairCrop.value.x, repairCrop.value.y,
    repairCanvasSize.value.w, repairCanvasSize.value.h)
  const data = extractStrokeCurves(img, {
    mode: repair.value.mode,
    epsilon: 1.0,
    minHoleArea: 16,
    smooth: repair.value.curveSmooth,
    scale: Math.max(1, Number(repair.value.appliedScale) || 1),
  })
  const strokes = adoptGeneratedCurves(data.strokes, { preserveActiveStroke: true })
  repair.value.pixelsStale = false
  repair.value.stepDone = { ...repair.value.stepDone, curve: strokes.length > 0 }
  syncCurveCanvas()
  drawRepairCurves()
  if (!silent) {
    const holes = strokes.reduce((n, s) => n + (s.holes?.length || 0), 0)
    const msg = `${statusPrefix}${statusPrefix ? '；' : ''}矢量曲线已同步（${strokes.length} 条外曲线 / ${holes} 条内曲线）`
    repair.value.status = msg
  }
  return strokes.length
}

function runAutoFill() {
  if (!repairCtx) return
  if (bitmapEditingDisabled.value) { toast('放大后已切换为矢量编辑：请用“手动画线(内孔)”或曲线锚点修补空洞'); return }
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
  regenerateCurvesFromPixels({ statusPrefix: `已补 ${stats.filledHoles} 处空洞 / ${stats.filledPixels} 像素` })
  toast(`已补 ${stats.filledHoles} 处空洞 / ${stats.filledPixels} 像素` + (stats.whitePixels ? `，另校正 ${stats.whitePixels} 个白点` : ''))
}
function runRemoveSpecks() {
  if (!repairCtx) return
  if (bitmapEditingDisabled.value) { toast('放大后已切换为矢量编辑：请通过曲线锚点/删点调整轮廓'); return }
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
  regenerateCurvesFromPixels({ statusPrefix: `已去除 ${stats.removed} 个杂点 / ${stats.removedPixels} 像素` })
  toast(`已去除 ${stats.removed} 个杂点 / ${stats.removedPixels} 像素`)
}
function runSmoothEdges() {
  if (!repairCtx) return
  if (bitmapEditingDisabled.value) { toast('放大后已切换为矢量编辑：请调节“弧度”或拖动手柄平滑曲线'); return }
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
  regenerateCurvesFromPixels({ statusPrefix: `已平滑 ${stats.pixels} 个边缘像素（仅轮廓抗锯齿）` })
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
  if (repair.value.showOriginal) { repair.value.showOriginal = false; drawRepairCurves(); return }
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
  drawRepairCurves()
}
function canvasToBlob(canvas) {
  return new Promise((resolve, reject) => {
    canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error('导出图片失败')), 'image/png')
  })
}
async function exportRepairPng() {
  if (!repairCtx || !repair.value.activeId) { toast('请先选择字迹'); return }
  const w = Math.max(1, repairCanvasSize.value.w)
  const h = Math.max(1, repairCanvasSize.value.h)
  const crop = repairCrop.value
  const out = document.createElement('canvas')
  out.width = w
  out.height = h
  const ctx = out.getContext('2d')
  if (!ctx) { toast('导出失败：无法创建画布'); return }
  // 工作板带 1.25 留白，导出时只裁掉留白，保留当前位图修复结果。
  ctx.drawImage(repairCanvas, crop.x, crop.y, w, h, 0, 0, w, h)
  try {
    const blob = await canvasToBlob(out)
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = `repair-${repair.value.activeId || 'result'}.png`
    a.click()
    window.setTimeout(() => URL.revokeObjectURL(url), 1000)
    toast('已导出 PNG（当前工作结果）')
  } catch (e) {
    toast('导出失败：' + e.message)
  }
}
async function saveRepair() {
  if (!repairCtx || !repair.value.activeId || repair.value.saving) return
  repair.value.saving = true
  try {
    // 矢量单一轨制：只保存 SVG，不写 PNG 修复图；基础库原图不受影响。
    const out = { width: repairCanvasSize.value.w, height: repairCanvasSize.value.h }
    // 矢量保存：位图改动后 pixelsStale 强制从像素重建；否则有曲线时以曲线锚点为真源序列化（避免手调被覆盖）。
    let vectorTextToSave = ''
    if (repair.value.pixelsStale) {
      // 像素已改：丢弃旧曲线，按当前像素重建；落库 SVG 与落库位图严格一致。
      if (regenerateCurvesFromPixels({ silent: true })) vectorTextToSave = repair.value.vectorText
    } else if (repair.value.curves.strokes.length) {
      vectorTextToSave = serializeRepairVectorFromCurves()
    } else if (repair.value.vectorText) {
      vectorTextToSave = repair.value.vectorText
    }
    // 若已矢量化但尚未提取到曲线，按当前像素即时重建一次。
    if (!vectorTextToSave && vectorized.value) vectorTextToSave = buildRepairVectorFromPixels()
    if (!vectorTextToSave) {
      toast('请先生成曲线后再保存矢量')
      repair.value.status = '未保存：请先放大/一键修复或生成曲线'
      return
    }
    const d = await adminApi.saveImageVector(repair.value.activeId, vectorTextToSave, out.width, out.height)
    adoptRepairVector(vectorTextToSave)
    repair.value.dirty = false
    if (repair.value.active) {
      repair.value.active.repaired = true
      repair.value.active.hasVector = true
      repair.value.active.repair_updated_at = d.repairedAt || ''
      if (d.url) repair.value.active.url = d.url
    }
    repair.value.status = '矢量已保存；原图仍保留，可随时还原'
    toast('矢量已保存')
    await loadRepairImages(repair.value.page)
    const fresh = findRepairItem(repair.value.activeId)
    if (fresh && repair.value.active) repair.value.active = { ...repair.value.active, ...fresh }
  } catch (e) {
    if (!handleUnauthorized(e)) toast('保存失败：' + e.message)
  } finally {
    repair.value.saving = false
  }
}
async function clearRepairResult() {
  const id = repair.value.activeId
  if (!id || repair.value.saving) { toast('请先选择字迹'); return }
  if (repair.value.dirty) {
    const ok = await askConfirm({
      title: '清除当前编辑结果',
      text: '将放弃当前尚未保存的位图和曲线编辑，重新载入已保存版本。',
      okLabel: '清除',
    })
    if (!ok) return
  }
  const item = findRepairItem(id)
  if (!item) { toast('未找到该字迹'); return }
  await openRepair(item, { force: true })
  repair.value.status = '已清除未保存的修复结果，恢复为已保存版本'
}
async function confirmDeleteRepairFile(it) {
  if (!it?.id || repair.value.saving) return
  if (!isAdmin.value) { toast('只有管理员可删除修复文件'); return }
  if (!isRepairLibraryItem(it)) { toast('该项不是修复库文件'); return }
  const ok = await askConfirm({
    title: '删除修复文件',
    text: `将删除「${it.char || '该字'}」的修复版本文件（PNG/SVG）并从修复库移除，恢复使用原始图片。原始字迹不受影响。`,
    okLabel: '删除修复文件',
    danger: true,
  })
  if (!ok) return
  repair.value.saving = true
  try {
    await adminApi.restoreImageRepair(it.id)
    toast('已删除修复文件')
    // 从当前列表移除已不再属于“修复库”的条目（修复库视图），或刷新状态（其他视图）
    if (repair.value.state === 'repaired') {
      repair.value.items = repair.value.items.filter(x => x.id !== it.id)
      repair.value.total = Math.max(0, repair.value.total - 1)
      if (repair.value.activeId === it.id) {
        repair.value.activeId = 0
        repair.value.active = null
        repair.value.status = '修复文件已删除，请从左侧重新选择字迹'
      }
      if (!repair.value.items.length && repair.value.page > 1) {
        await loadRepairImages(repair.value.page - 1)
      } else {
        await loadRepairImages(repair.value.page)
      }
    } else {
      await loadRepairImages(repair.value.page)
      if (repair.value.activeId === it.id) {
        const fresh = findRepairItem(it.id)
        if (fresh) await openRepair(fresh, { force: true })
      }
    }
  } catch (e) {
    if (!handleUnauthorized(e)) toast('删除失败：' + e.message)
  } finally {
    repair.value.saving = false
  }
}

async function restoreRepair() {
  const id = repair.value.activeId
  if (!id || repair.value.saving) return
  if (!isAdmin.value) { toast('只有管理员可删除修复文件'); return }
  if (!selectedIsRepairItem.value) { toast('当前不是修复库文件'); return }
  const it = repair.value.active || {}
  const ok = await askConfirm({
    title: '删除修复文件',
    text: `将删除「${it.char || '该字'}」的修复版本文件（PNG/SVG）并从修复库移除，恢复使用原始图片。原始字迹不受影响。`,
    okLabel: '删除修复文件',
    danger: true,
  })
  if (!ok) return
  repair.value.saving = true
  try {
    await adminApi.restoreImageRepair(id)
    toast('已删除修复文件')
    // 若当前在“修复库”筛选下，删除后该条目不再属于修复库，需从列表移除
    if (repair.value.state === 'repaired') {
      repair.value.items = repair.value.items.filter(x => x.id !== id)
      repair.value.total = Math.max(0, repair.value.total - 1)
      if (repair.value.activeId === id) {
        repair.value.activeId = 0
        repair.value.active = null
        repair.value.status = '修复文件已删除，请从左侧重新选择字迹'
      }
      await loadRepairImages(repair.value.items.length ? repair.value.page : Math.max(1, repair.value.page - 1))
    } else {
      await loadRepairImages(repair.value.page)
      const item = findRepairItem(id)
      if (item) await openRepair(item, { force: true })
    }
  } catch (e) {
    if (!handleUnauthorized(e)) toast('删除失败：' + e.message)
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

/* ---------- discard unsaved dialog ---------- */
// 「放弃未保存修改」专用弹窗：附带当前工作板缩略图与目标字迹，明确即将丢失的编辑。
function askDiscardUnsaved(nextItem) {
  return new Promise(resolve => {
    const cur = repair.value.active || {}
    let preview = ''
    try {
      const canvas = repairCanvasEl.value
      if (canvas && canvas.width > 2 && canvas.height > 2) {
        const crop = repairCrop.value || { x: 0, y: 0 }
        const cw = Math.max(1, canvas.width - crop.x * 2)
        const ch = Math.max(1, canvas.height - crop.y * 2)
        const S = 128
        const out = document.createElement('canvas')
        out.width = S
        out.height = S
        const c2d = out.getContext('2d')
        if (c2d) {
          const k = Math.min(S / cw, S / ch)
          const dw = cw * k, dh = ch * k
          c2d.imageSmoothingEnabled = true
          c2d.imageSmoothingQuality = 'high'
          c2d.drawImage(canvas, crop.x, crop.y, cw, ch, (S - dw) / 2, (S - dh) / 2, dw, dh)
          preview = out.toDataURL('image/png')
        }
      }
    } catch { preview = '' }
    const target = nextItem ? [nextItem.char, nextItem.style].filter(Boolean).join(' · ') : ''
    discardState.value = {
      id: cur.id || repair.value.activeId || '—',
      char: cur.char || '字迹',
      style: cur.style || '书体未标注',
      preview,
      target,
      resolve,
    }
    nextTick(() => {
      showDialog(discardDlgEl.value)
      // 默认聚焦安全动作「继续编辑」，避免回车误放弃修改
      discardDlgEl.value?.querySelector('.discard-cancel')?.focus()
    })
  })
}
function answerDiscard(ok) {
  const s = discardState.value
  if (!s) return
  discardState.value = null
  if (discardDlgEl.value?.open) discardDlgEl.value.close()
  s.resolve(ok)
}
function onDiscardClose() {
  const s = discardState.value
  if (s) { discardState.value = null; s.resolve(false) }
}

/* ---------- export ---------- */
const exportJobs = ref({ items: [], total: 0, page: 1, pageSize: 20, loading: false, creating: false })
let exportJobsTimer = null
function stopExportJobsPolling() { if (exportJobsTimer) { clearTimeout(exportJobsTimer); exportJobsTimer = null } }
async function loadExportJobs(page = exportJobs.value.page) {
  exportJobs.value.loading = true
  try {
    const p = new URLSearchParams(); p.set('page', page); p.set('pageSize', exportJobs.value.pageSize)
    const d = await adminApi.exportJobs(p.toString())
    exportJobs.value = { ...exportJobs.value, ...(d || {}), loading: false }
  } catch (e) {
    if (handleUnauthorized(e)) return
    exportJobs.value.loading = false
    toast('加载导出任务失败：' + e.message)
  }
}
async function createExportJob(mode='masked') {
  exportJobs.value.creating = true
  try {
    const body = { mode, kind: 'selections_csv' }
    for (const k of ['q','char','style','user_type','age_group']) if (sels.value[k]) body[k] = sels.value[k]
    if (sels.value.user_id) body.user_id = sels.value.user_id
    const r = await adminApi.createExportJob(body)
    toast('已创建导出任务 #' + (r?.job?.id || ''))
    await loadExportJobs(1)
    stopExportJobsPolling()
    const tick = async () => {
      if (page.value !== 'settings') { stopExportJobsPolling(); return }
      await loadExportJobs(exportJobs.value.page).catch(()=>{})
      const hasRunning = (exportJobs.value.items || []).some(j => j.status === 'pending' || j.status === 'running')
      if (hasRunning) exportJobsTimer = setTimeout(tick, 2500)
      else stopExportJobsPolling()
    }
    exportJobsTimer = setTimeout(tick, 1200)
  } catch (e) {
    if (handleUnauthorized(e)) return
    toast('创建导出任务失败：' + e.message)
  } finally {
    exportJobs.value.creating = false
  }
}
async function downloadExportJob(job) {
  const token = getAdminToken()
  try {
    const res = await fetch(adminApi.exportJobDownloadUrl(job.id), { headers: { Authorization: 'Bearer ' + token }, cache: 'no-store' })
    if (res.status === 401) { handleUnauthorized({ response: { status: 401 } }); return }
    if (!res.ok) { const d = await res.json().catch(()=>({})); throw new Error(d.error || '下载失败(' + res.status + ')') }
    const blob = await res.blob()
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url; a.download = job.file_name || `export-${job.id}.csv`
    document.body.appendChild(a); a.click(); a.remove()
    setTimeout(() => URL.revokeObjectURL(url), 1000)
  } catch (e) { toast('下载失败：' + e.message) }
}

async function runExport(mode) {
  // Backward-compatible name: now creates an async export job (audited, downloadable from Settings).
  exportOpen.value = false
  await createExportJob(mode)
  goPage('settings')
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
    if (repair.value?.curves?.draft) { cancelCurveDraft('已取消手动画线'); e.preventDefault(); return }
    exportOpen.value = false
    repairMenuOpen.value = false
    railOpen.value = false
  }
  if (page.value !== 'repair') return
  // 弹窗打开时不处理修图快捷键
  if (document.querySelector('.admin-root dialog[open]')) return
  const t = e.target
  if (t && (t.tagName === 'INPUT' || t.tagName === 'SELECT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) return
  if (repair.value.curves?.draft) {
    if (e.key === 'Enter') { e.preventDefault(); commitCurveDraft(); return }
    if ((e.key === 'Backspace' || e.key === 'Delete')) { e.preventDefault(); undoCurveDraftPoint(); return }
  }
  // 矢量编辑：Delete/Backspace 优先删选中锚点，否则删当前笔画（纯矢量，不切位图）
  if ((e.key === 'Delete' || e.key === 'Backspace') && curveEditable.value) {
    if (repair.value.curves.selectedAnchor || (repair.value.curves.selectedAnchors && repair.value.curves.selectedAnchors.length)) {
      e.preventDefault(); deleteSelectedAnchor(); return
    }
    if (repair.value.vectorMode === 'vector' && repair.value.curves.strokes.length) {
      e.preventDefault(); deleteActiveStroke(); return
    }
  }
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
  if ((e.key === 'f' || e.key === 'F') && curveEditable.value && repair.value.curves.selectedSegment) {
    e.preventDefault()
    toggleSegmentArc()
    return
  }
  if ((e.key === 'l' || e.key === 'L') && curveEditable.value && repair.value.curves.selectedSegment) {
    e.preventDefault()
    toggleSegmentMode()
    return
  }
  // 空格：按住即进入拖拽平移（避免页面滚动与按钮被激活）
  // Space: toggle arc direction when a segment is selected; otherwise hold to pan canvas.
  if (e.code === 'Space' || e.key === ' ') {
    e.preventDefault()
    if (curveEditable.value && repair.value.curves.selectedSegment) {
      if (!e.repeat) toggleSegmentArc()
      return
    }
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
  window.addEventListener('resize', onGlobalResize)
  document.addEventListener('pointerdown', onDocPointerDown, true)
  document.addEventListener('keydown', onDocKeydown)
  booting.value = false
  if (authed.value) {
    // 服务重启会让内存里的图片会话失效，先用现有管理员 token 补发 cookie，避免缩略图 403
    void adminApi.imgSession().catch(() => {})
    void Promise.allSettled([loadFilters(), loadOverview()])
  }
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
  if (overviewVisHandler) { document.removeEventListener('visibilitychange', overviewVisHandler); overviewVisHandler = null }
  stopOverviewPolling()
  closeOvMore()
  document.removeEventListener('pointerdown', onDocPointerDown, true)
  document.removeEventListener('keydown', onDocKeydown)
  document.removeEventListener('click', onDocClick)
  window.removeEventListener('keydown', onKey)
  window.removeEventListener('keyup', onKeyUp)
  window.removeEventListener('blur', onBlurWindow)
  window.removeEventListener('resize', onRepairResize)
  window.removeEventListener('resize', onGlobalResize)
  if (repairRO) { repairRO.disconnect(); repairRO = null }
  cancelAnimationFrame(repairFitRaf)
  clearTimeout(userTimer)
  clearTimeout(selTimer)
  clearTimeout(auditTimer)
  clearTimeout(repairTimer)
  clearTimeout(vectorSyncTimer)
  stopLoginLogPolling()
  stopExportJobsPolling()
  if (repairWorker) { repairWorker.terminate(); repairWorker = null }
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
      <symbol id="i-chev-left" viewBox="0 0 24 24"><path d="m14 6-6 6 6 6"/><path d="M19 6v12"/></symbol>
      <symbol id="i-chev-right" viewBox="0 0 24 24"><path d="m10 6 6 6-6 6"/><path d="M5 6v12"/></symbol>
      <symbol id="i-folder" viewBox="0 0 24 24"><path d="M3.5 7.5a2 2 0 0 1 2-2H9l2 2h7.5a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2z"/></symbol>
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
        <div class="login-foot"><a href="/">← 返回选字端</a><span>{{ appVersionLabel }}</span></div>
      </form>
    </div>

    <template v-else>
      <div class="shell" :class="{ 'fit-repair': page === 'repair', 'fit-overview': page === 'overview', 'rail-collapsed': railCollapsed }">
                <aside class="rail" :class="{ collapsed: railCollapsed, open: railOpen }" aria-label="后台导航">
          <div class="rail-head">
            <button class="brand" type="button" @click="goPage('overview')" :title="railCollapsed ? '古字真迹' : ''" aria-label="回到数据总览" data-tip="古字真迹">
              <span class="brand-mark" aria-hidden="true">古</span>
              <span class="brand-text">
                <span class="brand-name">古字真迹</span>
                <span class="brand-sub">ADMIN CONSOLE</span>
              </span>
            </button>
            <div class="rail-head-actions head-actions">
              <button class="icon-btn rail-collapse collapse-btn" type="button" :aria-label="railCollapsed ? '展开导航' : '收起为图标栏'" :aria-expanded="String(!railCollapsed)" aria-controls="rail-nav-main" :title="railCollapsed ? '展开导航' : '收起为图标栏'" @click="toggleRailCollapsed">
                <svg class="i i-sm"><use :href="railCollapsed ? '#i-chev-right' : '#i-chev-left'"/></svg>
              </button>
              <button class="icon-btn rail-close" type="button" aria-label="收起导航" @click="railOpen = false">
                <svg class="i i-sm"><use href="#i-x"/></svg>
              </button>
            </div>
          </div>

          <nav class="rail-nav rail-scroll" id="rail-nav-main">
            <div class="nav-group" :class="{ collapsed: !groupOpen.data }" id="group-data">
              <div class="group-head">
                <button class="group-toggle nav-group-toggle" type="button" :aria-expanded="String(groupOpen.data)" aria-controls="nav-group-data" @click="toggleGroup('data')" :title="railCollapsed ? '数据' : ''">
                  <span class="group-toggle-label nav-group-label">数据</span>
                  <svg class="i i-sm chev nav-group-chev" aria-hidden="true"><use href="#i-chev"/></svg>
                </button>
                <span class="group-note nav-group-note">日常查看</span>
              </div>
              <div class="nav-list nav-group-body" id="nav-group-data" v-show="groupOpen.data || railCollapsed">
                <button class="nav-item" :class="{ 'is-active': page === 'overview', on: page === 'overview' }" type="button" :title="railCollapsed ? '总览' : ''" :aria-current="page === 'overview' ? 'page' : undefined" @click="goPage('overview')" data-tip="总览">
                  <svg class="i" aria-hidden="true"><use href="#i-grid"/></svg><span class="nav-text">总览</span>
                </button>
                <button class="nav-item" :class="{ 'is-active': page === 'analytics', on: page === 'analytics' }" type="button" :title="railCollapsed ? '统计分析' : ''" :aria-current="page === 'analytics' ? 'page' : undefined" @click="goPage('analytics')" data-tip="统计分析">
                  <svg class="i" aria-hidden="true"><use href="#i-chart"/></svg><span class="nav-text">统计分析</span>
                </button>
                <button class="nav-item" :class="{ 'is-active': page === 'selections', on: page === 'selections' }" type="button" :title="railCollapsed ? '选票明细' : ''" :aria-current="page === 'selections' ? 'page' : undefined" @click="goPage('selections')" data-tip="选票明细">
                  <svg class="i" aria-hidden="true"><use href="#i-image"/></svg><span class="nav-text">选票明细</span><span class="nav-count">{{ navSelCount }}</span>
                </button>

                <div class="nav-parent" :class="{ open: libraryOpen, 'has-active': isLibraryActive() }">
                  <div class="nav-parent-row">
                    <button ref="libraryBtnRef" class="nav-item nav-parent-main" :class="{ 'is-active': isLibraryActive(), on: isLibraryActive() }" type="button" :title="railCollapsed ? '字库' : ''" @click="onLibraryParentClick()" :aria-expanded="String(railCollapsed ? libraryFlyoutOpen : libraryOpen)" :aria-controls="railCollapsed ? 'library-flyout' : 'submenu-library'" aria-haspopup="menu" data-tip="字库">
                      <svg class="i" aria-hidden="true"><use href="#i-folder"/></svg><span class="nav-text">字库</span><span class="nav-count nav-count-soft">{{ navGoodCount }}</span>
                    </button>
                    <button class="submenu-toggle submenu-caret" type="button" :aria-label="libraryOpen ? '收起字库二级菜单' : '展开字库二级菜单'" :aria-expanded="String(libraryOpen)" aria-controls="submenu-library" @click.stop="toggleLibrary()">
                      <svg class="i i-sm chev nav-caret" aria-hidden="true"><use href="#i-chev"/></svg>
                    </button>
                  </div>
                  <div class="submenu" id="submenu-library" v-show="libraryOpen && !railCollapsed">
                    <button class="sub-item nav-item nav-sub" :class="{ 'is-active': page === 'repair', on: page === 'repair' }" type="button" :title="railCollapsed ? '字库修复' : ''" :aria-current="page === 'repair' ? 'page' : undefined" @click="goPage('repair')" data-tip="字库修复">
                      <span class="sub-dot" aria-hidden="true"></span><span class="nav-text">字库修复</span>
                    </button>
                    <button class="sub-item nav-item nav-sub" :class="{ 'is-active': page === 'good', on: page === 'good' }" type="button" :title="railCollapsed ? '好字库' : ''" :aria-current="page === 'good' ? 'page' : undefined" @click="goPage('good')" data-tip="好字库">
                      <span class="sub-dot" aria-hidden="true"></span><span class="nav-text">好字库</span><span class="nav-count">{{ navGoodCount }}</span>
                    </button>
                  </div>
                </div>
                <Teleport to=".admin-root">
                  <div v-if="libraryFlyoutOpen && railCollapsed" id="library-flyout" class="flyout library-flyout" :style="libraryFlyoutStyle" role="menu" aria-label="字库" @click.stop>
                    <div class="flyout-title library-flyout-title">字库</div>
                    <button class="sub-item nav-item nav-sub" :class="{ 'is-active': page === 'repair', on: page === 'repair' }" type="button" role="menuitem" :aria-current="page === 'repair' ? 'page' : undefined" @click="goPage('repair'); hideLibraryFlyout()">
                      <span class="sub-dot" aria-hidden="true"></span><span class="nav-text">字库修复</span>
                    </button>
                    <button class="sub-item nav-item nav-sub" :class="{ 'is-active': page === 'good', on: page === 'good' }" type="button" role="menuitem" :aria-current="page === 'good' ? 'page' : undefined" @click="goPage('good'); hideLibraryFlyout()">
                      <span class="sub-dot" aria-hidden="true"></span><span class="nav-text">好字库</span><span class="nav-count">{{ navGoodCount }}</span>
                    </button>
                  </div>
                </Teleport>
              </div>
            </div>

            <div class="nav-group" :class="{ collapsed: !groupOpen.manage }" id="group-manage">
              <div class="group-head">
                <button class="group-toggle nav-group-toggle" type="button" :aria-expanded="String(groupOpen.manage)" aria-controls="nav-group-manage" @click="toggleGroup('manage')" :title="railCollapsed ? '管理' : ''">
                  <span class="group-toggle-label nav-group-label">管理</span>
                  <svg class="i i-sm chev nav-group-chev" aria-hidden="true"><use href="#i-chev"/></svg>
                </button>
              </div>
              <div class="nav-list nav-group-body" id="nav-group-manage" v-show="groupOpen.manage || railCollapsed">
                <div class="menu-wrap nav-menu-wrap" ref="exportWrap">
                  <button class="nav-item" type="button" aria-haspopup="menu" :aria-expanded="exportOpen" :title="railCollapsed ? '导出选票' : ''" @click.stop="exportOpen = !exportOpen; hideLibraryFlyout()" data-tip="导出选票">
                    <svg class="i" aria-hidden="true"><use href="#i-download"/></svg><span class="nav-text">导出选票</span><svg class="i i-sm nav-inline-chev" :class="{ open: exportOpen }" aria-hidden="true"><use href="#i-chev"/></svg>
                  </button>
                  <div v-if="exportOpen" class="menu rail-menu rail-menu-inline" role="menu" @click.stop>
                    <button role="menuitem" type="button" @click="runExport('masked')"><b>脱敏导出</b><span>隐去账号与 IP</span></button>
                    <button role="menuitem" type="button" @click="runExport('full')"><b>完整导出</b><span>含全部字段</span></button>
                  </div>
                </div>
                <button class="nav-item" :class="{ 'is-active': page === 'users', on: page === 'users' }" type="button" :title="railCollapsed ? '用户' : ''" :aria-current="page === 'users' ? 'page' : undefined" @click="goPage('users')" data-tip="用户">
                  <svg class="i" aria-hidden="true"><use href="#i-users"/></svg><span class="nav-text">用户</span><span class="nav-count">{{ navUserCount }}</span>
                </button>
                <button class="nav-item" :class="{ 'is-active': page === 'audits', on: page === 'audits' }" type="button" :title="railCollapsed ? '审计日志' : ''" :aria-current="page === 'audits' ? 'page' : undefined" @click="goPage('audits')" data-tip="审计日志">
                  <svg class="i" aria-hidden="true"><use href="#i-log"/></svg><span class="nav-text">审计日志</span><span class="nav-count">{{ navAuditCount }}</span>
                </button>
                <button class="nav-item" :class="{ 'is-active': page === 'settings', on: page === 'settings' }" type="button" :title="railCollapsed ? '设置' : ''" :aria-current="page === 'settings' ? 'page' : undefined" @click="goPage('settings')" data-tip="设置">
                  <svg class="i" aria-hidden="true"><use href="#i-cog"/></svg><span class="nav-text">设置</span>
                </button>
              </div>
            </div>
          </nav>

          <div class="rail-foot">
            <div class="account-card admin-id" :title="(me?.username || 'admin') + ' · 管理员'">
              <span class="avatar" aria-hidden="true">{{ initials(me?.username) }}</span>
              <div class="account-meta admin-id-text">
                <strong>{{ me?.username || 'admin' }}</strong>
                <span>系统管理员</span>
              </div>
            </div>
            <div class="rail-actions" aria-label="快捷操作">
              <button class="rail-icon-btn" type="button" @click="refreshPage" title="刷新数据" aria-label="刷新数据">
                <svg class="i" aria-hidden="true"><use href="#i-refresh"/></svg>
              </button>
              <a class="rail-icon-btn" href="/" target="_blank" rel="noopener" title="查看选字页" aria-label="查看选字页">
                <svg class="i" aria-hidden="true"><use href="#i-out"/></svg>
              </a>
              <button class="rail-icon-btn danger" type="button" @click="logout" title="退出登录" aria-label="退出登录">
                <svg class="i" aria-hidden="true"><use href="#i-shield"/></svg>
              </button>
            </div>
          </div>
        </aside>
<main class="main">
          <button class="rail-fab" type="button" aria-label="展开导航" @click="railOpen = true"><svg class="i"><use href="#i-menu"/></svg></button>

          <div class="content">
            <!-- overview -->
            <section v-show="page === 'overview'" class="view ov" aria-label="数据总览">
              <header class="ov-head">
                <div class="ov-head-left">
                  <h2 class="ov-title">数据总览</h2>
                  <p class="ov-desc">字库、选票与客户端运行的实时观测</p>
                </div>
                <div class="ov-head-actions">
                  <span class="ov-sync" :class="{ live: (overview?.clientsOnline || 0) > 0, warn: !!overviewError || overviewStale }">
                    <i aria-hidden="true"></i><span>每 15 秒自动刷新</span>
                  </span>
                  <span class="ov-updated" aria-live="polite">· {{ overviewStatusText }}</span>
                  <span v-if="overviewUpdating" class="ov-updating">更新中…</span>
                  <button class="ov-refresh" type="button" :disabled="overviewUpdating" @click="loadOverview">{{ overviewUpdating ? '更新中…' : '刷新' }}</button>
                  <button class="ov-more-btn" type="button" aria-haspopup="dialog" :aria-expanded="String(ovMoreOpen)" @click="openOvMore($event)">＋ 更多数据</button>
                </div>
              </header>

              <div v-if="overviewError && !overview" class="ov-alert" role="alert">
                <span>数据加载失败：{{ overviewError }}</span>
                <button type="button" class="text-link" @click="loadOverview">重试</button>
              </div>

              <ul class="ov-kpis" aria-label="核心指标">
                <li>
                  <button class="ov-kpi" type="button" :aria-label="`在线客户端 ${overview?.clientsOnline ?? 0} 台`" @click="focusOnlineClients">
                    <span class="k-label">在线客户端</span>
                    <span class="k-value">{{ overview ? fmt(overview.clientsOnline) : '—' }}<small v-if="overview">/ {{ fmt(overview.clientsActive ?? overview.clientsTotal) }} 台活跃</small></span>
                    <span class="kbar" role="progressbar" aria-label="在线率" :aria-valuenow="overviewOnlineRate" aria-valuemin="0" aria-valuemax="100"><i :style="{ width: overviewOnlineRate + '%' }"></i></span>
                    <span class="k-sub" v-if="(overview?.clientsActive || 0) > 0">在线率 {{ overviewOnlineRate }}% · 累计接入 {{ fmt(overview?.clientsTotal || 0) }} 台</span>
                    <span class="k-sub" v-else>暂无近 7 天活跃设备 · 累计接入 {{ fmt(overview?.clientsTotal || 0) }} 台</span>
                  </button>
                </li>
                <li>
                  <div class="ov-kpi ov-kpi-static" role="button" tabindex="0" @click="goPage('users')" @keydown.enter.prevent="goPage('users')" @keydown.space.prevent="goPage('users')">
                    <span class="k-label">注册用户</span>
                    <span class="k-value">{{ overview ? fmt(overview.users) : '—' }}</span>
                    <span class="k-sub k-sub-warn" v-if="(overview?.pendingUsers || 0) > 0">
                      <button type="button" class="ov-inline-link warn" @click.stop="gotoPendingUsers()"><i class="k-dot" aria-hidden="true"></i>待激活 {{ fmt(overview?.pendingUsers || 0) }} 人</button>
                    </span>
                    <span class="k-sub" v-else>全部已激活</span>
                  </div>
                </li>
                <li>
                  <button class="ov-kpi" type="button" @click="goPage('selections')">
                    <span class="k-label">有效选票</span>
                    <span class="k-value">{{ overview ? fmt(overview.selections) : '—' }}</span>
                    <span class="k-sub">近 7 天活跃 {{ fmt(overview?.activeUsers7d || 0) }} 人</span>
                  </button>
                </li>
                <li>
                  <button class="ov-kpi" type="button" @click="goPage('repair')">
                    <span class="k-label">字迹图片</span>
                    <span class="k-value">{{ overview ? fmt(overview.images) : '—' }}</span>
                    <span class="k-sub">已修复 {{ fmt(overview?.repairedImages || 0) }} · 好字 {{ fmt(overview?.goodImages || 0) }}</span>
                  </button>
                </li>
                <li>
                  <button class="ov-kpi" type="button" @click="goPage('analytics')">
                    <span class="k-label">字库字数</span>
                    <span class="k-value">{{ overview ? fmt(overview.chars) : '—' }}</span>
                    <span class="k-sub">字均 {{ overviewAvgImages }} 张</span>
                  </button>
                </li>
              </ul>

              <div class="ov-main">
                <section class="card ov-map" aria-labelledby="h-map">
                  <div class="card-head">
                    <h3 id="h-map">客户端位置分布</h3>
                    <span class="card-note">点击点位查看详情</span>
                  </div>
                  <div class="ov-map-body">
                    <WorldMap
                      :points="clientMap.points || []"
                      :total="clientMap.total || 0"
                      :mapped="clientMap.mapped || 0"
                      :model-value="clientMapMode"
                      @update:model-value="loadClientMap($event)"
                    />
                  </div>
                </section>

                <section class="card ov-log" aria-labelledby="h-loginlog">
                  <div class="card-head">
                    <h3 id="h-loginlog">登录与上线流水</h3>
                    <span class="card-note">共 {{ fmt(loginLogs.total) }} 条</span>
                  </div>
                  <div class="ov-log-list" role="log" aria-label="登录与上线流水">
                    <article v-for="r in loginLogs.items" :key="r.id" class="log-row" :class="'ev-' + logEventClass(r.event)" :title="`运行时长 ${fmtDurationMs(r.duration_ms)} · 登录次数 ${r.login_count == null ? '—' : fmt(r.login_count)}`">
                      <span class="lr-mark" aria-hidden="true"></span>
                      <div class="log-row-top">
                        <time class="lr-time">{{ (r.created_at || '').slice(5, 16) || '—' }}</time>
                        <span class="lr-evt">{{ eventLabel(r.event) }}</span>
                        <span class="lr-name">{{ r.username || '—' }}</span>
                        <span v-if="r.actor_role === 'admin'" class="lr-role">管理员</span>
                      </div>
                      <div class="lr-sub">{{ [r.app_name || r.client_id || 'Web', r.app_version, r.ip || r.reported_ip, [r.country,r.region,r.city].filter(Boolean).join(' ')].filter(Boolean).join(' · ') || '—' }}</div>
                    </article>
                    <div v-if="!loginLogs.items.length" class="empty">暂无登录与上线记录</div>
                  </div>
                  <div class="log-pager">
                    <span class="log-pager-note">悬停查看运行时长与登录次数</span>
                    <div class="pager-btns">
                      <button type="button" aria-label="上一页" :disabled="loginLogs.page <= 1" @click="loadLoginLogs(loginLogs.page - 1)">‹</button>
                      <span>{{ loginLogs.page }} / {{ loginLogPages }}</span>
                      <button type="button" aria-label="下一页" :disabled="loginLogs.page >= loginLogPages" @click="loadLoginLogs(loginLogs.page + 1)">›</button>
                    </div>
                  </div>
                </section>
              </div>

              <div class="ov-ribbon">
                <section class="card ov-recent" aria-labelledby="h-recent">
                  <div class="card-head">
                    <h3 id="h-recent">最近入选字迹</h3>
                    <button class="text-link" type="button" @click="goPage('selections')">选票明细</button>
                  </div>
                  <div class="rb-body">
                    <button v-for="r in recent.slice(0,4)" :key="r.id" class="rec-row" type="button" @click="openImage(r, recent)">
                      <span class="rec-thumb"><img v-if="imgSrc(r)" :src="imgSrc(r)" alt="" loading="lazy"><span v-else class="rec-fallback">{{ r.char }}</span></span>
                      <span class="rec-main"><b class="rec-char">{{ r.char }}</b><span class="rec-meta">{{ r.style || '—' }} · {{ r.author || '佚名' }}</span></span>
                      <time class="rec-time">{{ relTime(r.created_at) }}</time>
                    </button>
                    <div v-if="!recent.length" class="empty">暂无选票</div>
                  </div>
                </section>

                <section class="card ov-style" aria-labelledby="h-style">
                  <div class="card-head">
                    <h3 id="h-style">书体分布</h3>
                    <span class="card-note">选票总数 {{ fmt(overview?.selections) }}</span>
                  </div>
                  <div class="rb-body">
                    <div v-for="d in styleDist.slice(0, 5)" :key="d.style || 'none'" class="dist-row" :title="`书体 ${d.style || '未知'}：${fmt(d.votes)} 票`">
                      <span class="dist-name">{{ d.style || '未知' }}</span>
                      <span class="dist-bar"><i :style="{ width: Math.round((d.votes || 0) * 100 / styleMax) + '%' }"></i></span>
                      <span class="dist-val">{{ fmt(d.votes) }}</span>
                    </div>
                    <div v-if="!styleDist.length" class="empty">暂无数据</div>
                  </div>
                </section>

                <section class="card ov-hot" aria-labelledby="h-hot">
                  <div class="card-head">
                    <h3 id="h-hot">热门字迹</h3>
                    <span class="card-note">按选票数</span>
                  </div>
                  <div class="rb-body">
                    <div class="ov-hot-mini">
                      <button v-for="x in topImages.slice(0, 8)" :key="x.id" type="button" class="hot-mini-tile" @click="openImage(x, topImages)" :title="`${x.char} ${x.votes || 0} 票`">
                        <span class="hot-mini-char">{{ x.char }}</span>
                        <span class="hot-mini-votes">{{ fmt(x.votes) }} 票</span>
                      </button>
                      <div v-if="!topImages.length" class="empty">暂无数据</div>
                    </div>
                  </div>
                </section>
              </div>

              <div v-if="ovMoreOpen" class="ov-drawer-mask" @click.self="closeOvMore">
                <aside class="ov-drawer" role="dialog" aria-modal="true" aria-labelledby="ov-more-title">
                  <div class="ov-drawer-head">
                    <h3 id="ov-more-title">更多运营数据</h3>
                    <button class="ov-drawer-close" type="button" aria-label="关闭" @click="closeOvMore">×</button>
                  </div>
                  <div class="ov-drawer-body">
                    <section class="ov-drawer-sec">
                      <h4>热门字迹（按选票数）</h4>
                      <div class="hot">
                        <button v-for="x in topImages" :key="x.id" class="hot-tile" type="button" @click="openImage(x, topImages)">
                          <img v-if="imgSrc(x)" :src="imgSrc(x)" :alt="x.char" loading="lazy">
                          <span v-else class="hot-char">{{ x.char }}</span>
                          <span class="hot-foot"><b>{{ x.char }}</b><span>{{ fmt(x.votes) }} 票</span></span>
                        </button>
                        <div v-if="!topImages.length" class="empty">暂无数据</div>
                      </div>
                    </section>
                    <section class="ov-drawer-sec">
                      <h4>书体分布（全部）</h4>
                      <div class="dist">
                        <div v-for="d in styleDist" :key="d.style || 'none'" class="dist-row">
                          <div class="dist-top"><span class="dist-name">{{ d.style || '未知' }}</span><span class="dist-val">{{ fmt(d.votes) }}</span></div>
                          <div class="bar"><i :style="{ width: Math.round((d.votes || 0) * 100 / styleMax) + '%' }"></i></div>
                        </div>
                        <div v-if="!styleDist.length" class="empty">暂无数据</div>
                      </div>
                    </section>
                    <section class="ov-drawer-sec">
                      <h4>朝代分布（TOP 8）</h4>
                      <div class="dist">
                        <div v-for="d in dynastyDist" :key="d.dynasty || 'none'" class="dist-row">
                          <div class="dist-top"><span class="dist-name">{{ d.dynasty || '未知' }}</span><span class="dist-val">{{ fmt(d.votes) }}</span></div>
                          <div class="bar"><i :style="{ width: Math.round((d.votes || 0) * 100 / dynastyMax) + '%' }"></i></div>
                        </div>
                        <div v-if="!dynastyDist.length" class="empty">暂无数据</div>
                      </div>
                    </section>
                    <p class="source-note">说明：字库规模、图片数量、选票与用户数据均取自服务器真实数据库，随页面刷新实时更新。</p>
                  </div>
                </aside>
              </div>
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

                <section class="card" aria-labelledby="h-risk">
                  <div class="card-head"><h2 id="h-risk">异常样本（{{ qualityRisk.windowDays || 30 }}天）</h2><span class="card-note">仅提示</span></div>
                  <div class="meta-grid four" style="margin-bottom:8px">
                    <div><span>活跃用户</span><b>{{ fmt(qualityRisk.totals?.active_users_window) }}</b></div>
                    <div><span>窗口选票</span><b>{{ fmt(qualityRisk.totals?.picks_window) }}</b></div>
                    <div><span>待激活用户</span><b>{{ fmt(qualityRisk.totals?.pending_users) }}</b></div>
                    <div><span>可疑用户</span><b>{{ fmt((qualityRisk.suspicious||[]).length) }}</b></div>
                  </div>
                  <div class="heat-wrap">
                    <table class="heat-table mini">
                      <thead><tr><th scope="col">用户</th><th scope="col" class="num">票数</th><th scope="col" class="num">快选率</th><th scope="col">标记</th></tr></thead>
                      <tbody>
                        <tr v-for="u in (qualityRisk.suspicious || []).slice(0,8)" :key="u.id">
                          <th scope="row">{{ u.nickname || u.name || ('#'+u.id) }}</th>
                          <td class="num">{{ fmt(u.picks) }}</td>
                          <td class="num">{{ u.fast_rate }}%</td>
                          <td class="muted" style="font-size:11px">{{ (u.flags||[]).join(', ') || '—' }}</td>
                        </tr>
                        <tr v-if="!(qualityRisk.suspicious || []).length"><td colspan="4" class="empty">未发现可疑样本</td></tr>
                      </tbody>
                    </table>
                  </div>
                  <p class="card-foot">规则仅用于人工复核（快选/集中/只跳过），不自动判定无效。</p>
                </section>
              </div>

              <div class="grid-2">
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

                <section class="card" aria-labelledby="h-lowcov">
                  <div class="card-head"><h2 id="h-lowcov">低覆盖字（待补样本）</h2><span class="card-note">按参与用户数升序</span></div>
                  <div class="heat-wrap">
                    <table class="heat-table mini">
                      <thead><tr><th scope="col">字</th><th scope="col" class="num">用户</th><th scope="col" class="num">票数</th></tr></thead>
                      <tbody>
                        <tr v-for="c in (qualityRisk.lowCoverageChars || [])" :key="c.id"><th scope="row" class="ana-char">{{ c.char }}</th><td class="num">{{ fmt(c.user_count) }}</td><td class="num">{{ fmt(c.pick_count) }}</td></tr>
                        <tr v-if="!(qualityRisk.lowCoverageChars || []).length"><td colspan="3" class="empty">暂无数据</td></tr>
                      </tbody>
                    </table>
                  </div>
                  <p class="card-foot">用于发现样本不足的字，便于安排补采。</p>
                </section>
              </div>

              <p class="source-note">说明：以上分析全部基于服务器真实数据库实时聚合，样本较小时比例仅作参考。</p>
            </section>

            <!-- repair -->
            <section v-show="page === 'repair'" class="view repair-view" aria-label="字库修复">
              <div class="tabs-bar repair-main-tabs">
                <div class="tabs" role="tablist" aria-label="字库修复标签页">
                  <button id="repair-tabbtn-select" class="tab-btn" :class="{ 'is-active': repairTab === 'select' }" type="button" role="tab" :aria-selected="repairTab === 'select'" aria-controls="repair-panel-select" @click="repairTab = 'select'">文字选择 <span class="tab-badge">{{ fmt(repair.total) }}</span></button>
                  <button id="repair-tabbtn-edit" class="tab-btn" :class="{ 'is-active': repairTab === 'edit' }" type="button" role="tab" :aria-selected="repairTab === 'edit'" aria-controls="repair-panel-edit" @click="repairTab = 'edit'">编辑修复 <span class="tab-badge">7 工具</span></button>
                </div>
                <div class="tabs-right"><span><span class="status-dot" aria-hidden="true"></span>已同步 · 实时数据</span></div>
              </div>

              <div v-show="repairTab === 'select'" id="repair-panel-select" class="tab-panel repair-select-panel" role="tabpanel" aria-labelledby="repair-tabbtn-select">
                <section class="panel filter-panel" aria-label="筛选区">
                  <div class="filter-row">
                    <div class="filter-group">
                      <span class="filter-label">范围</span>
                      <div class="seg" role="group" aria-label="字库范围">
                        <button class="seg-btn" :class="{ 'is-active': repair.state !== 'repaired' && repair.state !== 'pending' }" type="button" @click="repair.state=''; applyRepairFilter()">基础字库</button>
                        <button class="seg-btn" :class="{ 'is-active': repair.state === 'repaired' }" type="button" @click="repair.state='repaired'; applyRepairFilter()">修复库</button>
                      </div>
                    </div>
                    <div class="filter-group">
                      <span class="filter-label">状态</span>
                      <div class="seg" role="group" aria-label="修复状态">
                        <button class="seg-btn" :class="{ 'is-active': repair.state === 'pending' }" type="button" @click="repair.state='pending'; applyRepairFilter()">待修复</button>
                        <button class="seg-btn" :class="{ 'is-active': repair.state === 'repaired' }" type="button" @click="repair.state='repaired'; applyRepairFilter()">已修复</button>
                        <button class="seg-btn" :class="{ 'is-active': !repair.state }" type="button" @click="repair.state=''; applyRepairFilter()">全部</button>
                      </div>
                    </div>
                    <div class="filter-group repair-search-group">
                      <span class="filter-label">检索</span>
                      <div class="input-wrap search"><svg class="i i-sm"><use href="#i-search"/></svg><input v-model="repair.q" type="search" placeholder="搜索字、作者、出处" aria-label="搜索字迹" @input="onRepairSearch"></div>
                    </div>
                    <div class="filter-group">
                      <span class="filter-label">书体</span>
                      <div class="seg" role="group" aria-label="书体">
                        <button class="seg-btn" :class="{ 'is-active': !repair.style }" type="button" @click="repair.style=''; applyRepairFilter()">全部书体</button>
                        <button v-for="s in ['草书','行书','楷书']" :key="s" class="seg-btn" :class="{ 'is-active': repair.style === s }" type="button" @click="repair.style=s; applyRepairFilter()">{{ s }}</button>
                      </div>
                    </div>
                    <div class="filter-stats">
                      <span class="fstat"><i class="dot warn"></i>待修复 <b>{{ fmt(repairPendingTotal) }}</b></span>
                      <span class="fstat"><i class="dot ok"></i>已修复 <b>{{ fmt(repairRepairedTotal) }}</b></span>
                      <span class="fstat">当前筛选 <b>{{ fmt(repair.total) }}</b></span>
                    </div>
                  </div>
                </section>

                <section class="panel list-panel" aria-label="字迹列表">
                  <div class="panel-head">
                    <div>
                      <div class="panel-title">{{ repair.state === 'repaired' ? '已修复 · 字迹' : (repair.state === 'pending' ? '待修复 · 字迹' : '全部 · 字迹') }}</div>
                      <div class="panel-sub">点击字迹可选中并进入编辑修复</div>
                    </div>
                    <span class="panel-tag">第 {{ repair.page }} / {{ repairPages }} 页</span>
                  </div>
                  <div class="list-body">
                    <div
                      v-for="it in repair.items" :key="it.id"
                      class="glyph-item" :class="{ 'is-active': repair.activeId === it.id, removed: !it.enabled }"
                      role="button" tabindex="0"
                      :aria-current="repair.activeId === it.id ? 'true' : undefined"
                      @click="openRepair(it)"
                      @keydown.enter.prevent="openRepair(it)"
                      @keydown.space.prevent="openRepair(it)">
                      <span class="glyph-thumb"><img :src="it.url" alt="" loading="lazy" decoding="async"></span>
                      <span class="glyph-meta">
                        <span class="glyph-name">{{ it.char }} <span class="g-badge" :class="it.enabled === 0 ? 'warn' : (it.repaired ? 'ok' : 'warn')">{{ it.enabled === 0 ? '已移除' : (it.repaired ? '已修复' : '待修复') }}</span></span>
                        <span class="glyph-style">{{ it.style || '书体未标注' }} · {{ it.author || '佚名' }}</span>
                        <span class="glyph-origin">{{ it.source_title || '无出处' }}<template v-if="it.dynasty"> · {{ it.dynasty }}</template></span>
                      </span>
                      <span class="glyph-actions">
                        <button
                          v-if="isAdmin && isRepairLibraryItem(it)"
                          class="glyph-del-btn"
                          type="button"
                          title="删除修复文件"
                          aria-label="删除修复文件"
                          @click.stop="confirmDeleteRepairFile(it)">删除</button>
                        <span class="status-dot-sm" :class="it.enabled === 0 ? '' : (it.repaired ? 'ok' : 'warn')" aria-hidden="true"></span>
                      </span>
                    </div>
                    <div v-if="!repair.items.length" class="empty">{{ repair.loading ? '加载中…' : '没有匹配的字迹' }}</div>
                  </div>
                  <div class="list-foot">
                    <span>共 <b>{{ fmt(repair.total) }}</b> 条 · 每页 <select v-model.number="repair.pageSize" class="select" aria-label="每页张数" @change="changeRepairPageSize"><option :value="12">12</option><option :value="24">24</option><option :value="36">36</option></select> 张</span>
                    <div class="pager">
                      <button class="pager-btn pg" type="button" :disabled="repair.page <= 1" aria-label="上一页" @click="loadRepairImages(repair.page - 1)">‹</button>
                      <span class="pager-num">{{ repair.page }} / {{ repairPages }}</span>
                      <button class="pager-btn pg" type="button" :disabled="repair.page >= repairPages" aria-label="下一页" @click="loadRepairImages(repair.page + 1)">›</button>
                    </div>
                  </div>
                </section>
              </div>

              <div v-show="repairTab === 'edit'" id="repair-panel-edit" class="tab-panel repair-edit-panel" role="tabpanel" aria-labelledby="repair-tabbtn-edit">
                <section ref="repairEditorEl" class="card repair-editor" aria-label="修复编辑器">
                  <div class="repair-stage-top" aria-label="画布控制">
                    <div class="repair-stage-tabs" role="tablist" aria-label="编辑模式">
                      <button class="repair-stage-tab" :class="{ on: repair.vectorMode !== 'vector' }" type="button" role="tab" :aria-selected="repair.vectorMode !== 'vector'" :disabled="!repair.activeId" @click="switchRepairEditMode('raster')">位图编辑</button>
                      <button class="repair-stage-tab" :class="{ on: repair.vectorMode === 'vector' }" type="button" role="tab" :aria-selected="repair.vectorMode === 'vector'" :disabled="!repair.activeId" @click="switchRepairEditMode('vector')">矢量编辑</button>
                      <button class="repair-stage-tab" :class="{ on: repair.showOriginal }" type="button" role="tab" :aria-selected="repair.showOriginal" :disabled="!repair.activeId" @click="toggleOriginal">原图对比</button>
                    </div>
                    <div class="repair-zoom" aria-label="缩放">
                      <button class="repair-icon-btn" type="button" :disabled="!repair.activeId" aria-label="缩小" @click="zoomOut"><svg class="i i-sm"><use href="#i-zoom-out"/></svg></button>
                      <span class="repair-zoom-label" title="缩放比例">{{ Math.round(repair.zoom * 100) }}%</span>
                      <button class="repair-icon-btn" type="button" :disabled="!repair.activeId" aria-label="放大" @click="zoomIn"><svg class="i i-sm"><use href="#i-zoom-in"/></svg></button>
                      <button class="repair-text-btn" type="button" :disabled="!repair.activeId" @click="fitRepair">适配</button>
                      <button class="repair-text-btn" type="button" :disabled="!repair.activeId" @click="actualRepair">1:1</button>
                    </div>
                    <span class="repair-tool-divider" aria-hidden="true"></span>
                    <div v-if="repair.vectorMode !== 'vector'" class="repair-size" aria-label="笔刷大小">
                      <span class="repair-size-label">大小</span>
                      <input v-model.number="repair.size" class="repair-size-range" type="range" min="2" max="80" step="1" :disabled="!repair.activeId">
                      <b class="repair-size-num">{{ repair.size }}</b>
                    </div>
                    <span class="repair-spacer"></span>
                    <span class="repair-hist-label" aria-hidden="true">历史</span>
                    <button class="repair-icon-btn" type="button" :disabled="!canUndo" aria-label="撤销" title="撤销 (Ctrl+Z)" @click="undoRepair"><svg class="i i-sm"><use href="#i-undo"/></svg></button>
                    <button class="repair-icon-btn" type="button" :disabled="!canRedo" aria-label="重做" title="重做 (Ctrl+Y)" @click="redoRepair"><svg class="i i-sm"><use href="#i-redo"/></svg></button>
                    <span class="repair-tool-divider" aria-hidden="true"></span>
                    <div class="repair-menu-wrap" @keydown.escape.stop="repairMenuOpen = false">
                      <button class="repair-more" type="button" :disabled="!repair.activeId" aria-haspopup="menu" :aria-expanded="repairMenuOpen ? 'true' : 'false'" @click.stop="repairMenuOpen = !repairMenuOpen">更多<svg class="i i-sm" aria-hidden="true"><use href="#i-chevron-down"/></svg></button>
                      <div v-if="repairMenuOpen" class="repair-menu" role="menu" aria-label="更多操作" @click.stop>
                        <button type="button" role="menuitem" :disabled="!repair.active" @click="repairMenuOpen=false; exportRepairPng()">导出 PNG</button>
                        <button type="button" role="menuitem" :disabled="!repair.active" @click="repairMenuOpen=false; clearRepairResult()">清除修复结果</button>
                        <button v-if="isAdmin" type="button" role="menuitem" class="danger" :disabled="!repair.active || !selectedIsRepairItem" @click="repairMenuOpen=false; restoreRepair()">删除修复文件</button>
                      </div>
                    </div>
                  </div>

                  <div class="repair-flow" aria-label="位图转矢量流程引导">
                    <div class="rf-steps">
                      <span class="rf-caption">位图转矢量</span>
                      <template v-for="(s, i) in repairFlow.steps" :key="s.key">
                        <span v-if="i" class="rf-link" :class="{ done: repairFlow.steps[i - 1].done }" aria-hidden="true"></span>
                        <span class="rf-step" :class="{ done: s.done, current: s.current, 'is-vector': s.phase === 'vector' }" :title="s.desc">
                          <span class="rf-num">{{ s.done ? '✓' : s.order }}</span>
                          <span class="rf-name">{{ s.name }}</span>
                          <span class="rf-phase">{{ s.phase === 'vector' ? '矢量' : '位图' }}</span>
                        </span>
                      </template>
                    </div>
                    <div class="rf-explain">
                      <template v-if="repairFlow.selected && repairFlow.currentIndex >= 0">
                        <b class="rf-now">当前 {{ repairFlow.steps[repairFlow.currentIndex].order }}. {{ repairFlow.steps[repairFlow.currentIndex].name }}</b>
                        <span class="rf-desc">{{ repairFlow.steps[repairFlow.currentIndex].desc }}</span>
                      </template>
                      <template v-else>
                        <b class="rf-now">按顺序执行</b>
                        <span class="rf-desc">选中字迹后依次执行 1→7；第 5 步进入矢量编辑，6、7 切回位图编辑。</span>
                      </template>
                      <span v-if="repairFlow.next" class="rf-next">下一步 → {{ repairFlow.next.order }}. {{ repairFlow.next.name }}</span>
                    </div>
                  </div>

                  <div ref="repairStageEl" class="repair-stage"
                    :class="{ 'pan-ready': spaceHeld && repair.activeId, 'is-panning': panning, 'curve-mode': repair.tool === 'curve' }"
                    tabindex="0"
                    @wheel.prevent="onRepairWheel"
                    @pointerdown="onStagePointerDown"
                    @pointermove="onStagePointerMove"
                    @pointerup="onStagePointerUp"
                    @pointercancel="onStagePointerUp"
                    @mousedown="onStageMouseDown"
                    @auxclick.prevent>
                    <div class="repair-stage-inner">
                      <div v-show="repair.activeId" class="repair-canvas-wrap" :data-mode="repair.mode" :class="{ crisp: repair.zoom >= 1, 'hide-image': repair.hideImageForCurve, 'transparent-bg': repair.mode === 'transparent', 'vector-mode': repair.vectorMode === 'vector' && !!repair.vectorText && !repair.vectorStale }">
                        <img v-if="repair.showOriginal" class="repair-original" :src="repairOriginalUrl" alt="原图对比"
                             :style="vectorOverlayStyle" />
                        <canvas
                          ref="repairCanvasEl"
                          @pointerdown="onRepairPointerDown"
                          @pointermove="onRepairPointerMove"
                          @pointerup="onRepairPointerUp"
                          @pointercancel="onRepairPointerUp"
                          @pointerleave="onRepairPointerLeave"
                          @contextmenu.prevent></canvas>
                        <canvas ref="repairCurveEl" class="repair-curve-layer"></canvas>
                        <img v-if="repair.vectorMode === 'vector' && repair.vectorText && !repair.vectorStale"
                             class="repair-vector-layer" :src="vectorDataUrl" alt="矢量编辑"
                             :style="vectorOverlayStyle" />
                        <div v-show="repairCursor.show" class="repair-cursor" :style="{ left: repairCursor.x + 'px', top: repairCursor.y + 'px', width: repairCursor.d + 'px', height: repairCursor.d + 'px' }"></div>
                        <span v-if="repair.showOriginal" class="repair-original-tag">原图</span>
                      </div>
                    </div>
                    <span v-if="repair.activeId && !repair.loadingImage" class="repair-navhint" aria-hidden="true">滚轮缩放 · 空格/中键拖动平移</span>
                    <div v-if="repair.loadingImage" class="repair-loading">正在载入图片…</div>
                  </div>

                  <div v-if="repair.activeId" class="repair-tool-panel" :class="{ 'is-collapsed': repairToolPanelCollapsed }" :style="repairToolPanelStyle"
                    @pointerdown.stop @mousedown.stop @wheel.stop>
                    <div class="rtp-head" data-float-handle title="拖动工具面板"
                      @pointerdown="onFloatBarPointerDown" @pointermove="onFloatBarPointerMove" @pointerup="onFloatBarPointerUp" @pointercancel="onFloatBarPointerUp">
                      <span class="rtp-title">{{ repair.vectorMode === 'vector' ? '矢量编辑' : '位图编辑' }}</span>
                      <button class="rtp-toggle" type="button" :aria-expanded="!repairToolPanelCollapsed" aria-controls="repairToolPanelBody" title="收起/展开详情" @click.stop="repairToolPanelCollapsed = !repairToolPanelCollapsed">{{ repairToolPanelCollapsed ? '展开' : '收起' }}</button>
                    </div>
                    <div v-show="!repairToolPanelCollapsed" id="repairToolPanelBody" class="rtp-body">
                      <div class="rtp-groups" aria-label="工具分组">
                        <section v-if="repair.vectorMode !== 'vector'" class="rtp-group">
                          <div class="rtp-group-head">
                            <b>位图编辑</b>
                            <span>灰度到擦除</span>
                          </div>
                          <div class="rtp-chips" role="tablist" aria-label="位图工具选择">
                            <button class="rtp-chip" :class="{ on: activeToolChip === 'grayscale' }" type="button" role="tab" :aria-selected="activeToolChip === 'grayscale'" @click.stop="onFloatStepClick('grayscale')"><span>1</span>灰度</button>
                            <button class="rtp-chip" :class="{ on: activeToolChip === 'invert' }" type="button" role="tab" :aria-selected="activeToolChip === 'invert'" @click.stop="onFloatStepClick('invert')"><span>2</span>反相</button>
                            <button class="rtp-chip" :class="{ on: activeToolChip === 'background' }" type="button" role="tab" :aria-selected="activeToolChip === 'background'" @click.stop="onFloatStepClick('background')"><span>3</span>去背景杂点</button>
                            <button class="rtp-chip" :class="{ on: activeToolChip === 'upscale' }" type="button" role="tab" :aria-selected="activeToolChip === 'upscale'" :disabled="!repair.activeId" @click.stop="onFloatStepClick('upscale')"><span>4</span>放大</button>
                            <button class="rtp-chip" :class="{ on: activeToolChip === 'brush' }" type="button" role="tab" :aria-selected="activeToolChip === 'brush'" @click.stop="onFloatToolClick('brush', 'fill')"><span>6</span>补笔</button>
                            <button class="rtp-chip" :class="{ on: activeToolChip === 'eraser' }" type="button" role="tab" :aria-selected="activeToolChip === 'eraser'" @click.stop="onFloatToolClick('eraser', 'erase')"><span>7</span>擦除</button>
                          </div>
                        </section>
                        <section v-else class="rtp-group vector active">
                          <div class="rtp-group-head">
                            <b>矢量编辑</b>
                            <span>曲线与锚点</span>
                          </div>
                          <div class="rtp-chips" role="tablist" aria-label="矢量工具选择">
                            <button class="rtp-chip" :class="{ on: activeToolChip === 'curve' }" type="button" role="tab" :aria-selected="activeToolChip === 'curve'" @click.stop="onFloatToolClick('curve', 'curve')"><span>5</span>曲线</button>
                          </div>
                        </section>
                      </div>
                      <div class="rtp-detail">
                        <section v-show="repair.vectorMode !== 'vector' && activeToolPane === 'grayscale'" class="rtp-pane" data-tool="grayscale">
                          <div class="rtp-pane-head"><b>1. 灰度</b></div>
                          <div class="rtp-btn-row"><button class="rtp-btn primary" type="button" :disabled="!!repair.runningStep || repair.runningAuto" @click.stop="runFloatStepExecute('grayscale')">执行灰度</button></div>
                        </section>
                        <section v-show="repair.vectorMode !== 'vector' && activeToolPane === 'invert'" class="rtp-pane" data-tool="invert">
                          <div class="rtp-pane-head"><b>2. 反相</b></div>
                          <div class="rtp-btn-row"><button class="rtp-btn primary" type="button" :disabled="!!repair.runningStep || repair.runningAuto" @click.stop="runFloatStepExecute('invert')">执行反相</button></div>
                        </section>
                        <section v-show="repair.vectorMode !== 'vector' && activeToolPane === 'background'" class="rtp-pane" data-tool="background">
                          <div class="rtp-pane-head"><b>3. 去背景杂点</b></div>
                          <label class="rtp-field"><span>杂点上限 <b>{{ repair.maxSpeckArea }}</b></span><input v-model.number="repair.maxSpeckArea" type="range" min="1" max="48" step="1" @input="scheduleFloatPreview('background')" @change="scheduleFloatPreview('background')"></label>
                          <div class="rtp-btn-row"><button class="rtp-btn primary" type="button" :disabled="!!repair.runningStep || repair.runningAuto" @click.stop="runFloatStepExecute('background')">执行去背景</button></div>
                        </section>
                        <section v-show="repair.vectorMode !== 'vector' && activeToolPane === 'upscale'" class="rtp-pane" data-tool="upscale">
                          <div class="rtp-pane-head"><b>4. 放大</b></div>
                          <label class="rtp-field"><span>放大倍数 <b>{{ repair.requestedScale }}×</b></span><select v-model.number="repair.requestedScale" class="rtp-select" :disabled="!repair.activeId" @change="scheduleFloatPreview('upscale')"><option :value="1">1×</option><option :value="2">2×</option><option :value="4">4×</option><option :value="10">10×</option><option :value="20">20×</option><option :value="50">50×</option><option :value="100">100×</option></select></label>
                          <div class="rtp-btn-row"><button class="rtp-btn primary" type="button" :disabled="!repair.activeId || !!repair.runningStep || repair.runningAuto" @click.stop="runFloatStepExecute('upscale')">执行放大</button></div>
                        </section>
                        <section v-show="repair.vectorMode === 'vector' && activeToolPane === 'curve'" class="rtp-pane" data-tool="curve">
                          <div class="rtp-pane-head"><b>5. 曲线</b><span class="rtp-info">{{ curveSummary }}</span></div>
                          <label class="rtp-field"><span>平滑度 <b>{{ repair.curveSmooth }}</b></span><input v-model.number="repair.curveSmooth" type="range" min="1" max="4" step="1" @input="scheduleFloatPreview('curve')" @change="scheduleFloatPreview('curve')"></label>
                          <div class="rtp-btn-row">
                            <button class="rtp-btn" type="button" @click.stop="generateCurves">生成曲线</button>
                            <button class="rtp-btn" type="button" :disabled="!repair.curves.strokes.length && !repair.curves.draft && !repair.curveDrawMode && !repair.curveAddMode && !repair.vectorText" @click.stop="cancelCurves">取消曲线</button>
                            <button class="rtp-btn" type="button" :disabled="!repair.curves.strokes.length" @click.stop="toggleCurveDisplay">{{ repair.showCurves ? '隐曲线' : '显曲线' }}</button>
                          </div>
                          <div class="rtp-btn-row">
                            <button class="rtp-btn" :class="{ on: repair.vectorTool === 'select' && !repair.curveAddMode }" type="button" @click.stop="setVectorTool('select')">选点改形</button>
                            <button class="rtp-btn" :class="{ on: repair.curveAddMode }" type="button" :disabled="!activeCurve" @click.stop="repair.curveAddMode = !repair.curveAddMode; if(repair.curveAddMode){ repair.vectorTool='select'; repair.curveDrawMode=false; cancelCurveDraft(); repair.status='加点中：单击线段插入锚点' } else { repair.status='曲线编辑：拖锚点/线段改形' }">{{ repair.curveAddMode ? '加点中' : '加点' }}</button>
                          </div>
                          <div class="rtp-btn-row">
                            <button class="rtp-btn" :class="{ on: repair.vectorTool === 'patch' }" type="button" :disabled="!repair.curves.strokes.length" @click.stop="repair.vectorTool === 'patch' ? setVectorTool('select') : setVectorTool('patch')">矢量补笔</button>
                            <button class="rtp-btn" :class="{ on: repair.vectorTool === 'carve' }" type="button" :disabled="!repair.curves.strokes.length" @click.stop="repair.vectorTool === 'carve' ? setVectorTool('select') : setVectorTool('carve')">矢量挖孔</button>
                          </div>
                          <div class="rtp-btn-row">
                            <button class="rtp-btn" type="button" :disabled="!repair.curves.selectedSegment" @click.stop="toggleSegmentArc">{{ arcToggleLabel }}</button>
                            <button class="rtp-btn" type="button" :disabled="!repair.curves.selectedSegment" @click.stop="toggleSegmentMode">直线/曲线</button>
                            <button class="rtp-btn" type="button" :disabled="!repair.curves.selectedAnchor && !(repair.curves.selectedAnchors && repair.curves.selectedAnchors.length)" @click.stop="deleteSelectedAnchor">删点</button>
                          </div>
                          <div class="rtp-btn-row">
                            <button class="rtp-btn" type="button" :disabled="!repair.curves.strokes.length" @click.stop="simplifyCurveAnchors">精简锚点</button>
                            <label class="rtp-field rtp-tol"><span>容差 <b>{{ repair.simplifyTol }}px</b></span><input v-model.number="repair.simplifyTol" type="range" min="0.5" max="8" step="0.5"></label>
                          </div>
                          <div class="rtp-btn-row">
                            <button class="rtp-btn" type="button" :disabled="repair.curves.strokes.length < 2" @click.stop="cycleActiveStroke(-1)">上一笔</button>
                            <button class="rtp-btn" type="button" :disabled="repair.curves.strokes.length < 2" @click.stop="cycleActiveStroke(1)">下一笔</button>
                            <button class="rtp-btn" type="button" :disabled="!repair.curves.strokes.length" @click.stop="deleteActiveStroke">删当前笔画</button>
                          </div>
                        </section>
                        <section v-show="repair.vectorMode !== 'vector' && activeToolPane === 'fill'" class="rtp-pane" data-tool="fill">
                          <div class="rtp-pane-head"><b>6. 补笔</b></div>
                          <label class="rtp-field"><span>补洞上限 <b>{{ repair.maxHoleArea }}</b></span><input v-model.number="repair.maxHoleArea" type="range" min="4" max="400" step="4" @input="scheduleFloatPreview('fill')" @change="scheduleFloatPreview('fill')"></label>
                          <label class="rtp-field"><span>笔刷大小 <b>{{ repair.size }}</b></span><input v-model.number="repair.size" type="range" min="2" max="80" step="1"></label>
                          <div class="rtp-btn-row"><button v-for="p in [6, 16, 32]" :key="p" class="rtp-btn" :class="{ on: repair.size === p }" type="button" @click.stop="repair.size = p">{{ p }}px</button><button class="rtp-btn primary" type="button" @click.stop="runAutoFill">补洞</button></div>
                          <div class="rtp-btn-row"><button class="rtp-btn" type="button" :disabled="!repair.activeId" @click.stop="rebuildCurvesFromPixels">重建曲线</button></div>
                        </section>
                        <section v-show="repair.vectorMode !== 'vector' && activeToolPane === 'erase'" class="rtp-pane" data-tool="erase">
                          <div class="rtp-pane-head"><b>7. 擦除</b></div>
                          <label class="rtp-field"><span>去杂上限 <b>{{ repair.maxSpeckArea }}</b></span><input v-model.number="repair.maxSpeckArea" type="range" min="1" max="48" step="1" @input="scheduleFloatPreview('erase')" @change="scheduleFloatPreview('erase')"></label>
                          <label class="rtp-field"><span>笔刷大小 <b>{{ repair.size }}</b></span><input v-model.number="repair.size" type="range" min="2" max="80" step="1"></label>
                          <div class="rtp-btn-row"><button v-for="p in [6, 16, 32]" :key="p" class="rtp-btn" :class="{ on: repair.size === p }" type="button" @click.stop="repair.size = p">{{ p }}px</button><button class="rtp-btn" type="button" @click.stop="runRemoveSpecks">去杂</button><button class="rtp-btn" type="button" @click.stop="runSmoothEdges">消锯齿</button></div>
                          <div class="rtp-btn-row"><button class="rtp-btn" type="button" :disabled="!repair.activeId" @click.stop="rebuildCurvesFromPixels">重建曲线</button></div>
                        </section>
                      </div>
                      <div class="rtp-foot">
                        <button class="rtp-btn" type="button" :disabled="!repairCanvas" @click.stop="resetRepairImage">{{ repair.vectorMode === 'vector' ? '重置' : '重置图片' }}</button>
                        <button v-if="repair.vectorMode !== 'vector'" class="rtp-btn primary" type="button" :disabled="!!repair.runningStep || repair.runningAuto || floatPreview.running" @click.stop="runFloatStepExecute(activeToolPane)">{{ floatPreview.running ? '执行中…' : (floatPreview.applied && floatPreview.step === activeToolPane ? '应用本步' : '执行本步') }}</button>
                        <button v-if="repair.runningAuto || repair.runningStep" class="rtp-btn" type="button" @click.stop="cancelRepairCompute('已取消本次修复计算')">取消计算</button>
                        <span v-if="repair.vectorMode !== 'vector' && floatPreview.applied && floatPreview.step === activeToolPane" class="rtp-state">已应用</span>
                      </div>
                    </div>
                  </div>

                  <footer class="repair-foot" aria-label="当前字迹信息">
                    <span class="repair-state-dot" :class="{ dirty: repair.dirty, clean: repair.activeId && !repair.dirty }" aria-hidden="true"></span>
                    <span v-if="repair.active" class="repair-foot-glyph" aria-hidden="true">{{ repair.active.char }}</span>
                    <span class="repair-foot-title">{{ repair.active ? (repair.active.char + ' · ' + (repair.active.style || '书体未标注')) : '尚未选择字迹' }}</span>
                    <span v-if="repair.active" class="repair-foot-badge" :class="{ ok: repair.active.repaired && repair.active.enabled !== 0, warn: !repair.active.repaired, removed: repair.active.enabled === 0 }">{{ repair.active.enabled === 0 ? '已移除' : (repair.active.repaired ? '已修复' : '待修复') }}</span>
                    <span class="repair-foot-kv">字迹 <b>#{{ repair.active?.id || '—' }}</b></span>
                    <span class="repair-foot-kv">作者 <b>{{ repair.active?.author || '佚名' }}</b></span>
                    <span class="repair-foot-kv">出处 <b>{{ repair.active?.source_title || '无出处' }}</b></span>
                    <span v-if="repair.active?.repair_count" class="repair-foot-kv">修复 <b>{{ repair.active.repair_count }} 次</b></span>
                    <span v-if="repair.appliedScale > 1" class="repair-foot-kv">高清 <b>{{ repair.appliedScale }}×</b></span>
                    <span v-if="repairCanvasSize.w" class="repair-foot-kv">尺寸 <b>{{ repairCanvasSize.w }} × {{ repairCanvasSize.h }}</b></span>
                    <span v-if="repair.dirty" class="repair-unsaved">未保存</span>
                    <span v-if="repair.active && repair.vectorText" class="repair-vector-state" :class="{ stale: repair.vectorStale || repair.pixelsStale }">{{ vectorStateLabel }}</span>
                    <span class="repair-status-text" :title="repair.status">{{ repair.status }}</span>
                    <div class="repair-foot-actions">
                      <button class="btn btn-quiet btn-sm" type="button" :disabled="!repair.activeId || !repair.vectorText || repair.vectorStale" @click="downloadRepairVector">导出矢量SVG</button>
                      <button class="btn btn-primary btn-sm" type="button" :disabled="!repair.activeId || !repair.dirty || repair.saving" @click="saveRepair">{{ repair.saving ? '保存中…' : '保存修复' }}</button>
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
                <select v-model="users.activation" class="select" aria-label="激活状态" @change="applyUserFilter">
                  <option value="">全部激活状态</option><option value="pending">待激活</option><option value="activated">已激活</option>
                </select>
                <span class="tool-count">共 {{ fmt(users.total) }} 位</span>
                <span class="size">每页<select v-model.number="users.pageSize" class="select" aria-label="每页条数" @change="changePageSize('users')"><option :value="10">10</option><option :value="20">20</option><option :value="50">50</option></select></span>
              </div>
              <div class="card card-table">
                <div class="table-wrap">
                  <table class="table">
                    <thead><tr>
                      <th scope="col">用户</th><th scope="col">类型</th><th scope="col">年龄段</th><th scope="col" class="num">选票数</th><th scope="col" class="num">完成字</th><th scope="col">最近登录</th><th scope="col">激活</th><th scope="col">状态</th><th scope="col" class="col-act"><span class="sr-only">操作</span></th>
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
                        <td>
                          <span class="status" :class="u.activated ? 'ok' : 'warn'"><i></i>{{ u.activated ? '已激活' : '待激活' }}</span>
                        </td>
                        <td><span class="status" :class="u.disabled ? 'off' : 'ok'"><i></i>{{ u.disabled ? '已停用' : '正常' }}</span></td>
                        <td>
                          <div class="row-actions">
                            <button v-if="!u.activated" class="btn btn-ghost btn-sm" type="button" @click.stop="activateUser(u)">激活</button>
                            <button class="btn btn-ghost btn-sm" type="button" @click.stop="openUser(u)">详情</button>
                            <button class="btn btn-ghost btn-sm" type="button" @click.stop="toggleUser(u)">{{ u.disabled ? '启用' : '禁用' }}</button>
                          </div>
                        </td>
                      </tr>
                      <tr v-if="!users.items.length"><td colspan="9" class="empty">暂无用户数据</td></tr>
                    </tbody>
                  </table>
                </div>
                <div class="m-list">
                  <button v-for="u in users.items" :key="u.id" class="m-card" type="button" @click="openUser(u)">
                    <div class="m-card-head">
                      <span class="avatar" :class="avatarTone(displayName(u))">{{ initials(displayName(u)) }}</span>
                      <span class="m-name">{{ displayName(u) }}<span class="tag">{{ u.user_type || '—' }}</span></span>
                    </div>
                    <div class="m-meta"><span>选票 <b>{{ fmt(u.pick_count) }}</b></span><span>完成字 <b>{{ fmt(u.done_chars) }}</b></span><span>{{ u.age_group || '—' }}</span><span>{{ u.activated ? '已激活' : '待激活' }}</span><span>{{ u.disabled ? '已停用' : '正常' }}</span></div>
                    <div class="row-actions">
                      <button v-if="!u.activated" class="btn btn-ghost btn-sm" type="button" @click.stop="activateUser(u)">激活</button>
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

            <!-- good library -->
            <section v-show="page === 'good'" class="view" aria-label="好字库">
              <div class="toolbar">
                <div class="search"><svg class="i i-sm"><use href="#i-search"/></svg><input v-model.number="good.userId" type="number" min="0" placeholder="按用户 ID 筛选" aria-label="按用户 ID 筛选好字" @input="onGoodSearch"></div>
                <select v-model="good.char" class="select" aria-label="按字筛选好字" @change="applyGoodFilter">
                  <option value="">全部字</option>
                  <option v-for="c in filterOptions.chars" :key="c" :value="c">{{ c }}</option>
                </select>
                <select v-model="good.style" class="select" aria-label="按书体筛选好字" @change="applyGoodFilter">
                  <option value="">全部书体</option>
                  <option v-for="s in filterOptions.styles" :key="s" :value="s">{{ s }}</option>
                </select>
                <span class="tool-count">共 {{ fmt(good.total) }} 张</span>
                <span class="size">每页<select v-model.number="good.pageSize" class="select" aria-label="每页条数" @change="changeGoodPageSize"><option :value="12">12</option><option :value="24">24</option><option :value="36">36</option></select></span>
              </div>
              <div class="card card-table">
                <div class="table-wrap">
                  <table class="table">
                    <thead><tr>
                      <th scope="col">预览</th><th scope="col">字</th><th scope="col">书体</th><th scope="col">作者</th><th scope="col">选择用户</th><th scope="col">选择时间</th><th scope="col">当前版本</th>
                    </tr></thead>
                    <tbody>
                      <tr v-for="r in good.items" :key="r.id">
                        <td><img class="thumb" :src="r.url" :alt="`${r.char} 字迹`" loading="lazy"></td>
                        <td><b>{{ r.char }}</b></td>
                        <td>{{ r.style || '—' }}</td>
                        <td>{{ r.author || '佚名' }}</td>
                        <td>{{ r.user_label }}</td>
                        <td class="muted">{{ fullTime(r.created_at) }}</td>
                        <td><b v-if="r.repaired" :title="`已修复，修复图 ${r.scale}×`">修复 {{ r.scale }}×</b><span v-else class="muted">原图</span></td>
                      </tr>
                      <tr v-if="!good.items.length"><td colspan="7" class="empty">{{ good.loading ? '加载中…' : '暂无选字记录' }}</td></tr>
                    </tbody>
                  </table>
                </div>
                <div class="m-list">
                  <div v-for="r in good.items" :key="r.id" class="m-card">
                    <div class="m-card-head">
                      <img class="thumb" :src="r.url" :alt="`${r.char} 字迹`" loading="lazy">
                      <div style="min-width:0">
                        <div class="m-name">{{ r.char }} · {{ r.style || '—' }}</div>
                        <div class="m-meta"><span>{{ r.author || '佚名' }}</span><span>{{ r.user_label }}</span></div>
                      </div>
                    </div>
                    <div class="m-meta"><span>{{ fullTime(r.created_at) }}</span><span>{{ r.repaired ? `修复 ${r.scale}×` : '原图' }}</span></div>
                  </div>
                  <div v-if="!good.items.length" class="m-empty">暂无选字记录</div>
                </div>
                <div class="pager">
                  <span class="pager-info">共 <b>{{ fmt(good.total) }}</b> 张 · 第 {{ good.page }} / {{ goodPages }} 页</span>
                  <div class="pager-btns">
                    <button class="pg" type="button" :disabled="good.page <= 1" @click="loadGoodLibrary(good.page - 1)">上一页</button>
                    <span class="pg-cur">{{ good.page }} / {{ goodPages }}</span>
                    <button class="pg" type="button" :disabled="good.page >= goodPages" @click="loadGoodLibrary(good.page + 1)">下一页</button>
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
                    <div><span>系统版本</span><b>{{ appVersionLabel }}</b></div>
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
                  <div class="card-head"><h2 id="h-export">数据导出</h2><span class="card-note">异步任务 · CSV</span></div>
                  <div class="rows">
                    <div class="row-item">
                      <div><b>脱敏导出</b><p>隐去用户昵称与隐私字段，按当前选票筛选条件后台生成。</p></div>
                      <button class="btn btn-quiet btn-sm" type="button" :disabled="exportJobs.creating" @click="runExport('masked')">{{ exportJobs.creating ? '创建中…' : '创建任务' }}</button>
                    </div>
                    <div class="row-item">
                      <div><b>完整导出</b><p>含全部字段，仅限内部归档使用；创建与下载均记入审计日志。</p></div>
                      <button class="btn btn-danger-quiet btn-sm" type="button" :disabled="exportJobs.creating" @click="runExport('full')">{{ exportJobs.creating ? '创建中…' : '创建任务' }}</button>
                    </div>
                  </div>
                  <div class="table-wrap" style="margin-top:10px">
                    <table class="data-table mini">
                      <thead><tr><th scope="col">任务</th><th scope="col">状态</th><th scope="col" class="num">行数</th><th scope="col">时间</th><th scope="col">操作</th></tr></thead>
                      <tbody>
                        <tr v-for="j in (exportJobs.items||[]).slice(0,8)" :key="j.id">
                          <td>#{{ j.id }} <span class="muted">{{ j.kind }}</span></td>
                          <td><span class="muted">{{ j.status === 'done' ? '已完成' : j.status === 'failed' ? '失败' : j.status === 'running' ? '生成中' : '排队中' }}</span><span v-if="j.error" class="muted" :title="j.error"> · {{ j.error.slice(0,30) }}</span></td>
                          <td class="num">{{ fmt(j.row_count) }}</td>
                          <td class="muted">{{ fullTime(j.created_at) }}</td>
                          <td><button v-if="j.status==='done'" class="btn btn-ghost btn-sm" type="button" @click="downloadExportJob(j)">下载</button><span v-else class="muted">—</span></td>
                        </tr>
                        <tr v-if="!(exportJobs.items||[]).length"><td colspan="5" class="empty">暂无导出任务</td></tr>
                      </tbody>
                    </table>
                  </div>
                  <p class="card-foot">导出范围跟随「选票明细」页当前筛选条件；任务完成后可下载。</p>
                </section>

                <section class="card" aria-labelledby="h-release">
                  <div class="card-head"><h2 id="h-release">客户端版本更新</h2><span class="card-note">桌面端 / 客户端</span></div>
                  <form class="release-form" novalidate @submit.prevent="saveRelease">
                    <label class="field"><span>应用名</span><input v-model="releaseForm.app_name" type="text" placeholder="XuanziDesktop"></label>
                    <label class="field"><span>平台</span>
                      <select v-model="releaseForm.platform" class="select">
                        <option value="all">all</option><option value="win32">win32</option><option value="windows">windows</option><option value="darwin">darwin</option><option value="linux">linux</option><option value="web">web</option><option value="android">android</option><option value="ios">ios</option>
                      </select>
                    </label>
                    <label class="field"><span>版本号</span><input v-model="releaseForm.version" type="text" placeholder="如 1.2.0"></label>
                    <label class="field"><span>最低支持版本</span><input v-model="releaseForm.min_supported" type="text" placeholder="可选，如 1.0.0"></label>
                    <label class="field"><span>灰度(%)</span><input v-model.number="releaseForm.rollout_percent" type="number" min="0" max="100"></label>
                    <label class="field"><span>通道</span>
                      <select v-model="releaseForm.channel" class="select">
                        <option value="stable">stable</option><option value="beta">beta</option><option value="canary">canary</option>
                      </select>
                    </label>
                    <label class="field" style="grid-column:1/-1"><span>下载地址</span><input v-model="releaseForm.download_url" type="url" placeholder="https://..."></label>
                    <label class="field" style="grid-column:1/-1"><span>更新说明</span><input v-model="releaseForm.notes" type="text" placeholder="可选"></label>
                    <div class="form-actions" style="justify-content:flex-start;gap:12px;align-items:center">
                      <label style="font-size:12px;color:#666;display:flex;gap:6px;align-items:center"><input v-model="releaseForm.force_update" type="checkbox"> 强制更新</label>
                      <button class="btn btn-primary btn-sm" type="submit" :disabled="releaseSaving">{{ releaseSaving ? '发布中…' : '发布版本' }}</button>
                    </div>
                  </form>
                  <div class="table-wrap" style="margin-top:10px">
                    <table class="table">
                      <thead><tr><th>版本</th><th>平台</th><th>策略</th><th>状态</th><th>时间</th><th>操作</th></tr></thead>
                      <tbody>
                        <tr v-for="r in releases.items" :key="r.id">
                          <td><b>{{ r.version }}</b><div class="muted" style="font-size:11px">{{ r.app_name }} / {{ r.channel || 'stable' }}</div></td>
                          <td>{{ r.platform }}</td>
                          <td class="muted" style="font-size:11px">
                            <div>{{ r.force_update ? '强制更新' : ('灰度 ' + (r.rollout_percent ?? 100) + '%') }}</div>
                            <div v-if="r.min_supported">最低 {{ r.min_supported }}</div>
                          </td>
                          <td><span class="status" :class="r.enabled ? 'ok' : 'off'"><i></i>{{ r.enabled ? '启用' : '停用' }}</span></td>
                          <td class="muted">{{ fullTime(r.created_at) }}</td>
                          <td><button class="btn btn-ghost btn-sm" type="button" @click="toggleRelease(r)">{{ r.enabled ? '停用' : '启用' }}</button></td>
                        </tr>
                        <tr v-if="!releases.items.length"><td colspan="6" class="empty">暂无版本记录</td></tr>
                      </tbody>
                    </table>
                  </div>
                </section>

                <section class="card" aria-labelledby="h-feedback">
                  <div class="card-head">
                    <h2 id="h-feedback">客户端反馈</h2>
                    <div style="display:flex;gap:8px;align-items:center">
                      <select v-model="feedbacks.status" class="select" @change="loadFeedbacks(1)"><option value="">全部状态</option><option value="open">待处理</option><option value="in_progress">处理中</option><option value="need_info">待补充</option><option value="resolved">已解决</option><option value="closed">已关闭</option></select>
                      <span class="card-note">共 {{ fmt(feedbacks.total) }} 条</span>
                    </div>
                  </div>
                  <div class="table-wrap">
                    <table class="table">
                      <thead><tr><th>时间</th><th>用户/客户端</th><th>反馈</th><th>处理</th></tr></thead>
                      <tbody>
                        <tr v-for="f in feedbacks.items" :key="f.id">
                          <td class="muted">{{ fullTime(f.created_at) }}</td>
                          <td><div>{{ f.nickname || f.user_name || ('用户#'+f.user_id) }}</div><div class="muted" style="font-size:11px">{{ f.app_name || '—' }} {{ f.app_version || '' }}</div><div class="muted" style="font-size:11px">{{ f.contact || '—' }}</div></td>
                          <td>
                            <div><b>{{ f.title || (f.type||'反馈') }}</b> <span class="muted" style="font-size:11px">#{{ f.id }}</span></div>
                            <div style="white-space:pre-wrap;font-size:12px;color:#555;max-width:340px">{{ f.content }}</div>
                            <div v-if="f.admin_reply" class="muted" style="font-size:11px;margin-top:6px">已回复：{{ f.admin_reply }}</div>
                          </td>
                          <td style="min-width:220px">
                            <select class="select" :value="f.status" :disabled="feedbackSavingId===f.id" @change="setFeedbackStatus(f, $event.target.value)" style="margin-bottom:6px">
                              <option value="open">待处理</option><option value="in_progress">处理中</option><option value="need_info">待补充</option><option value="resolved">已解决</option><option value="closed">已关闭</option>
                            </select>
                            <textarea v-model="f.admin_reply" rows="2" placeholder="回复用户（可选）" style="width:100%;font-size:12px"></textarea>
                            <div style="display:flex;gap:6px;align-items:center;margin-top:6px">
                              <button class="btn btn-ghost btn-sm" type="button" :disabled="feedbackSavingId===f.id" @click="saveFeedback(f)">保存回复</button>
                              <span v-if="f.replied_at" class="muted" style="font-size:11px">{{ fullTime(f.replied_at) }}</span>
                            </div>
                          </td>
                        </tr>
                        <tr v-if="!feedbacks.items.length"><td colspan="4" class="empty">暂无反馈</td></tr>
                      </tbody>
                    </table>
                  </div>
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

      <dialog ref="discardDlgEl" class="discard" aria-labelledby="discardTitle" aria-describedby="discardDesc" @close="onDiscardClose">
        <template v-if="discardState">
          <div class="discard-head">
            <span class="discard-badge" aria-hidden="true"><svg class="i"><use href="#i-alert"/></svg></span>
            <div class="discard-titles">
              <span class="discard-kicker">未保存的修改</span>
              <h2 id="discardTitle">放弃当前修改？</h2>
            </div>
          </div>
          <p id="discardDesc" class="discard-desc">当前字迹的修复尚未保存，放弃后本轮编辑将无法恢复。<template v-if="discardState.target">随后将打开「{{ discardState.target }}」。</template></p>
          <div class="discard-card">
            <span class="discard-thumb" aria-hidden="true">
              <img v-if="discardState.preview" :src="discardState.preview" alt="">
              <svg v-else class="i"><use href="#i-image"/></svg>
            </span>
            <span class="discard-meta">
              <span class="discard-label">正在编辑 · #{{ discardState.id }}</span>
              <b class="discard-name">{{ discardState.char }}<i v-if="discardState.style"> · {{ discardState.style }}</i></b>
              <span class="discard-sub">放弃后恢复为服务器上的已保存版本</span>
            </span>
            <span class="discard-pill">未保存</span>
          </div>
          <div class="discard-actions">
            <button class="btn btn-quiet discard-cancel" type="button" @click="answerDiscard(false)">继续编辑</button>
            <button class="btn btn-danger discard-ok" type="button" @click="answerDiscard(true)">放弃修改</button>
          </div>
        </template>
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



