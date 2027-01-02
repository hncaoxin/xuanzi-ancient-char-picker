<template>
  <div class="wm" :class="{ 'is-full': full }">
    <div class="wm-map-wrap">
      <div class="wm-map" ref="mapEl" role="region" aria-label="客户端分布地图" tabindex="0"></div>
      <div class="wm-overlay">
        <div class="wm-tabs" role="group" aria-label="地图筛选与视角">
          <button type="button" class="wm-tab" :class="{on: modelValue==='all'}" :aria-pressed="modelValue==='all'" @click="$emit('update:modelValue','all')">全部 <b>{{ total }}</b></button>
          <button type="button" class="wm-tab" :class="{on: modelValue==='online'}" :aria-pressed="modelValue==='online'" @click="$emit('update:modelValue','online')">在线 <b>{{ onlineCount }}</b></button>
          <button type="button" class="wm-tab wm-reset" @click="showChina">中国全图</button>
          <button type="button" class="wm-tab wm-far" title="缩放到已定位点位范围" aria-label="定位到已标记客户端" @click="fitMapped">定位点位</button>
          <button type="button" class="wm-tab wm-far" title="缩放到最小比例 0.1×" aria-label="缩放到 0.1 倍全局视图" @click="showScale(0.1)">0.1×</button>
          <button type="button" class="wm-tab wm-full" :aria-pressed="String(full)" :title="full ? '退出全屏 (Esc)' : '全屏查看地图'" @click="toggleFull">{{ full ? '退出全屏' : '全屏' }}</button>
        </div>
      </div>
      <div v-if="!mapped" class="wm-empty" aria-live="polite">暂无可定位的客户端（等待上报公网 IP/心跳）</div>
    </div>
    <div class="wm-legend">
      <span><i class="dot on"></i>在线 {{ onlineCount }}</span>
      <span><i class="dot off"></i>离线 {{ Math.max(0, total - onlineCount) }}</span>
      <span class="wm-meta">已定位 {{ mapped }} / 总记录 {{ total }} · 坐标为 IP 城市级参考</span>
    </div>
  </div>
</template>

<script setup>
import { ref, computed, onMounted, onBeforeUnmount, watch, nextTick } from 'vue'
import L from 'leaflet'
import 'leaflet/dist/leaflet.css'
import markerIcon2x from 'leaflet/dist/images/marker-icon-2x.png'
import markerIcon from 'leaflet/dist/images/marker-icon.png'
import markerShadow from 'leaflet/dist/images/marker-shadow.png'

delete L.Icon.Default.prototype._getIconUrl
L.Icon.Default.mergeOptions({ iconRetinaUrl: markerIcon2x, iconUrl: markerIcon, shadowUrl: markerShadow })

const props = defineProps({
  points: { type: Array, default: () => [] },
  total: { type: Number, default: 0 },
  mapped: { type: Number, default: 0 },
  modelValue: { type: String, default: 'all' },
})
defineEmits(['update:modelValue'])

const mapEl = ref(null)
const full = ref(false)
let map = null
let layer = null
let ro = null

// 最小缩放比例 0.1×（相对 1× 世界图），对应 Leaflet zoom = log2(0.1) ≈ -3.322
const MIN_SCALE = 0.1
const MIN_ZOOM = Math.log2(MIN_SCALE)
// 中国区域全图范围（含南海/港澳台周边留白），默认视角
const CHINA_BOUNDS = L.latLngBounds([17.5, 73], [54, 135])
function showChina() {
  if (map) map.fitBounds(CHINA_BOUNDS, { padding: [20, 20], maxZoom: 5, animate: false })
}
function showScale(scale) {
  if (map) map.setZoom(Math.log2(scale), { animate: false })
}
function fitMapped() {
  if (!map || !layer) return
  const bounds = []
  layer.eachLayer((l) => { if (l && typeof l.getLatLng === 'function') bounds.push(l.getLatLng()) })
  if (!bounds.length) { showChina(); return }
  if (bounds.length === 1) { map.setView(bounds[0], 6, { animate: false }); return }
  map.fitBounds(L.latLngBounds(bounds), { padding: [36, 36], maxZoom: 7, animate: false })
}
function toggleFull() {
  full.value = !full.value
  setTimeout(() => { if (map) map.invalidateSize() }, 80)
}
function onKeyMap(e) {
  if (e.key === 'Escape' && full.value) { full.value = false; setTimeout(() => { if (map) map.invalidateSize() }, 80) }
}

const onlineCount = computed(() => (props.points || []).filter(p => p.status === 'online').length)

function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, c => ({ '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;' }[c]))
}

function makeIcon(status) {
  const color = status === 'online' ? '#197A62' : '#9A9384'
  return L.divIcon({
    className: 'wm-dot-icon',
    html: `<span class="wm-dot" style="background:${color}"></span>`,
    iconSize: [16, 16],
    iconAnchor: [8, 8],
    popupAnchor: [0, -9],
  })
}

function renderMarkers() {
  if (!map) return
  if (!layer) { layer = L.layerGroup().addTo(map) }
  layer.clearLayers()
  const pts = (props.points || []).filter(p => Number.isFinite(Number(p.lat)) && Number.isFinite(Number(p.lon)))
  for (const p of pts) {
    const m = L.marker([Number(p.lat), Number(p.lon)], { icon: makeIcon(p.status) })
    const loc = p.location || [p.country, p.region, p.city].filter(Boolean).join(' ') || '未知位置'
    const name = p.nickname || p.username || '用户'
    const app = [p.app_name, p.app_version].filter(Boolean).join(' ')
    const status = p.status === 'online' ? '在线' : '离线'
    const ip = p.ip || '—'
    const seen = p.last_seen_at || '—'
    m.bindPopup(
      `<div class="wm-pop">`
      + `<div class="wm-pop-title"><b>${esc(name)}</b><span class="wm-pop-status ${p.status === 'online' ? 'on' : 'off'}">${esc(status)}</span></div>`
      + `<div>位置：${esc(loc)}</div>`
      + `<div>客户端：${esc(app || '—')}</div>`
      + `<div>IP：${esc(ip)}</div>`
      + `<div>最近上报：${esc(seen)}</div>`
      + `</div>`
    )
    m.addTo(layer)
  }
  // 仅渲染点位，不改动视角：避免 15 秒轮询或切换筛选时把地图拉走
  setTimeout(() => { if (map) map.invalidateSize() }, 60)
}

onMounted(async () => {
  window.addEventListener('keydown', onKeyMap)
  await nextTick()
  if (!mapEl.value) return
  map = L.map(mapEl.value, {
    zoomControl: true,
    attributionControl: true,
    preferCanvas: true,
    // 允许 0.1 级精细缩放并下探到 0.1× 比例；canvas 边缘 bleed 保证分数级 transform 无缝
    minZoom: MIN_ZOOM,
    zoomSnap: 0.1,
    zoomDelta: 1,
    wheelPxPerZoomLevel: 120,
    // 动画缩放会在中间态暴露瓦片网格；默认关闭以确保无缝（缩放仍即时可用）
    zoomAnimation: false,
    fadeAnimation: false,
    markerZoomAnimation: false,
  })
  // 本地中国区瓦片（z3-10），仅使用本地 /map-tiles，不回退第三方外链（避免泄露访问者 IP）。
  const TILE = 256
  // 用 canvas 绘制瓦片并向右/下各延伸 1 CSS 像素的边缘像素（bleed）：
  // 非整数 DPR（如 125%/150% 缩放）时，相邻 <img> 瓦片的边缘落在分数设备像素上，
  // Chromium 会各自做抗锯齿，露出浅色 1px 缝；Leaflet 的 plus-lighter 更把它叠成白线。
  // canvas 按设备像素分辨率 1:1 绘制瓦片内容（不缩放），再用复制的边缘像素覆盖接缝。
  const BleedGrid = L.GridLayer.extend({
    // Leaflet 原生在 mapZoom < minNativeZoom 时会按极小 scale 反算可见像素范围，
    // 导致 0.1× 远景生成上千块重复瓦片；这里把计算范围收敛到 minNativeZoom，
    // 只加载以中心为基准的少量 z3 瓦片，再由 _setZoomTransform 整体缩放到 0.1×。
    _getTiledPixelBounds(center) {
      const map = this._map
      const z = Math.max(
        map._animatingZoom ? Math.max(map._animateToZoom, map.getZoom()) : map.getZoom(),
        this.options.minNativeZoom ?? -Infinity)
      const scale = map.getZoomScale(z, this._tileZoom)
      const pixelCenter = map.project(center, this._tileZoom).floor()
      const halfSize = map.getSize().divideBy(scale * 2)
      return new L.Bounds(pixelCenter.subtract(halfSize), pixelCenter.add(halfSize))
    },
    // 保持 Leaflet 的 256px 栅格定位（tileSize），但不要让 _initTile 把 canvas CSS 强制回 256px；
    // createTile 会按 DPR 设置精确的 cssW（含 bleed），覆盖成 256px 会导致 bitmap/css 比例失配而模糊。
    _initTile(tile) {
      L.DomUtil.addClass(tile, 'leaflet-tile')
      if (!tile.style.width) {
        const tileSize = this.getTileSize()
        tile.style.width = tileSize.x + 'px'
        tile.style.height = tileSize.y + 'px'
      }
      tile.onselectstart = L.Util.falseFn
      tile.onmousemove = L.Util.falseFn
    },
    createTile(coords, done) {
      const canvas = document.createElement('canvas')
      const dpr = Math.min(Math.max(window.devicePixelRatio || 1, 1), 3)
      // 内容区按设备像素绘制（256 源像素 -> S 设备像素），再向右/下复制边缘 1 源像素并拉伸 B 设备像素做 bleed。
      // CSS 尺寸必须与位图严格同一比例（S+B）/dpr，避免整数 CSS 尺寸与位图不匹配造成二次重采样（蒙雾）。
      const S = Math.round(TILE * dpr)
      const B = Math.max(1, Math.ceil(dpr))
      canvas.width = S + B
      canvas.height = S + B
      const cssW = (S + B) / dpr
      canvas.style.width = cssW + 'px'
      canvas.style.height = cssW + 'px'
      const ctx = canvas.getContext('2d')
      // 整数倍缩放用最近邻保持清晰；非整数倍（如 1.5x）用高质量插值，避免模糊
      const integerScale = Math.abs(S / TILE - Math.round(S / TILE)) < 0.001
      ctx.imageSmoothingEnabled = !integerScale
      if (!integerScale && 'imageSmoothingQuality' in ctx) ctx.imageSmoothingQuality = 'high'
      const img = new Image()
      const draw = () => {
        // 主体：256 源像素 -> S 设备像素（唯一一次缩放）
        ctx.drawImage(img, 0, 0, TILE, TILE, 0, 0, S, S)
        // bleed：复制源图最右/最下 1px 边缘，填充 B 设备像素接缝带（坐标全用设备像素）
        ctx.drawImage(img, TILE - 1, 0, 1, TILE, S, 0, B, S)
        ctx.drawImage(img, 0, TILE - 1, TILE, 1, 0, S, S, B)
        ctx.drawImage(img, TILE - 1, TILE - 1, 1, 1, S, S, B, B)
        done(null, canvas)
      }
      img.onload = draw
      img.onerror = () => {
        console.warn('[WorldMap] local map tile missing:', img.src)
        done(new Error('local tile missing'), canvas)
      }
      img.src = `/map-tiles/amap/${coords.z}/${coords.x}/${coords.y}.png`
      return canvas
    }
  })
  new BleedGrid({
    minZoom: MIN_ZOOM,
    minNativeZoom: 3, // 低于 z3 时复用本地 z3 瓦片并整体缩放，避免负 zoom 请求
    maxZoom: 18,
    tileSize: TILE,
    className: 'amap-tile',
    updateWhenIdle: false,
    updateWhenZooming: false,
    keepBuffer: 3,
    attribution: '本地离线底图 | 坐标为IP城市级参考'
  }).addTo(map)
  showChina()
  renderMarkers()
  // container may be revealed by v-show; observe size
  if (typeof ResizeObserver !== 'undefined') {
    ro = new ResizeObserver(() => { if (map) map.invalidateSize() })
    ro.observe(mapEl.value)
  }
  setTimeout(() => { if (map) map.invalidateSize() }, 120)
})

watch(() => props.points, () => { renderMarkers() }, { deep: true })
watch(() => props.modelValue, () => { setTimeout(() => { if (map) map.invalidateSize() }, 50) })

onBeforeUnmount(() => {
  window.removeEventListener('keydown', onKeyMap)
  if (ro && mapEl.value) { try { ro.unobserve(mapEl.value) } catch {} ro = null }
  if (map) { map.remove(); map = null; layer = null }
})
</script>

<style scoped>
.wm{background:transparent;border:0;padding:0;box-shadow:none;display:flex;flex-direction:column;min-height:0;height:100%}
.wm-map-wrap{position:relative;border-radius:6px;overflow:hidden;border:1px solid var(--ov-line,#DDE1DC);background:#EEF3F7;flex:1;min-height:0;display:flex}
.wm-map{width:100%;height:100%;min-height:280px;flex:1;background:#EEF3F7}
.wm.is-full{position:fixed;inset:16px;z-index:1200;background:var(--ov-paper,#FDFDFB);padding:12px;border:1px solid var(--ov-line,#DDE1DC);border-radius:10px;box-shadow:0 18px 48px rgba(29,27,24,.22)}
.wm.is-full .wm-map-wrap{min-height:0}
.wm.is-full .wm-map{min-height:0}
.wm-full{color:var(--ov-ink,#1A211F);font-weight:500}
:deep(.leaflet-container){background:#eef3f7}
/* canvas 瓦片：尺寸由 JS 按 (S+B)/dpr 精确设置（含 1 源像素 bleed），
   不在 CSS 里写死 257px，否则 DPR≠1 时 bitmap/CSS 比例失配会产生二次重采样模糊。 */
:deep(.wm-map canvas.leaflet-tile){
  max-width:none !important;max-height:none !important;
  padding:0 !important;margin:0 !important;border:0 !important;
  box-shadow:none !important;
  mix-blend-mode:normal !important;
  image-rendering:auto;
}
:deep(.leaflet-tile-container){overflow:visible}
.wm-overlay{position:absolute;top:12px;right:12px;z-index:500}
.wm-tabs{display:flex;border:1px solid rgba(26,33,31,.16);background:rgba(253,253,251,.96)}
.wm-tab{border:0;border-right:1px solid rgba(26,33,31,.14);background:transparent;color:#56605C;border-radius:0;padding:7px 13px;font-size:12px;cursor:pointer;touch-action:manipulation}
.wm-tab:hover{color:var(--ov-ink,#1A211F);background:rgba(26,33,31,.04)}
.wm-tab:focus-visible{outline:2px solid var(--ov-ink,#1A211F);outline-offset:-2px}
.wm-tab:last-child{border-right:0}
.wm-tab b{margin-left:6px;color:#1A211F;font-variant-numeric:tabular-nums}
.wm-tab.on{background:#1A211F;color:#FDFDFB}
.wm-tab.on b{color:#FDFDFB}
.wm-reset{border-left:1px solid rgba(26,33,31,.16);color:var(--ov-ink-3)}
.wm-reset:hover,.wm-far:hover{color:var(--ov-seal)}
.wm-far{color:var(--ov-ink-3);font-variant-numeric:tabular-nums}
.wm-empty{position:absolute;inset:0;display:flex;align-items:center;justify-content:center;color:#6F7A86;font-size:13px;pointer-events:none;background:rgba(238,243,247,.35)}
.wm-legend{display:flex;gap:16px;align-items:center;margin-top:10px;padding-top:9px;border-top:1px solid var(--ov-line,#DDE1DC);font-size:11.5px;color:#56605C;flex-wrap:wrap}
.dot{display:inline-block;width:7px;height:7px;border-radius:0;margin-right:6px;vertical-align:middle}
.dot.on{background:#197A62}.dot.off{background:#9A9384}
.wm-meta{margin-left:auto;color:#848E89}
:deep(.wm-dot-icon){background:transparent;border:0}
:deep(.wm-dot){display:block;width:14px;height:14px;border-radius:50%;border:2px solid #fff;box-shadow:0 1px 4px rgba(0,0,0,.3);box-sizing:border-box}
:deep(.wm-pop){font-size:12px;line-height:1.7;color:#333;min-width:160px}
:deep(.wm-pop-title){display:flex;align-items:center;gap:8px;margin-bottom:4px}
:deep(.wm-pop-status){font-size:11px;padding:1px 6px;border:1px solid #DDE1DC;border-radius:2px;background:#FDFDFB;color:#56605C}
:deep(.wm-pop-status.on){border-color:#B9DDD2;background:#EDF6F2;color:#197A62}
:deep(.wm-pop-status.off){border-color:#E2DFD9;background:#F5F4F1;color:#7A7365}
</style>
