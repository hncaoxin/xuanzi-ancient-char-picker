<template>
  <div class="wm">
    <div class="wm-map-wrap">
      <div class="wm-map" ref="mapEl"></div>
      <div class="wm-overlay">
        <div class="wm-tabs">
          <button type="button" class="wm-tab" :class="{on: modelValue==='all'}" @click="$emit('update:modelValue','all')">全部 <b>{{ total }}</b></button>
          <button type="button" class="wm-tab" :class="{on: modelValue==='online'}" @click="$emit('update:modelValue','online')">在线 <b>{{ onlineCount }}</b></button>
        </div>
      </div>
      <div v-if="!mapped" class="wm-empty">暂无可定位的客户端（等待上报公网 IP/心跳）</div>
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
let map = null
let layer = null
let ro = null

const onlineCount = computed(() => (props.points || []).filter(p => p.status === 'online').length)

function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, c => ({ '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;' }[c]))
}

function makeIcon(status) {
  const color = status === 'online' ? '#1f8f6a' : '#b08a5a'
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
  const bounds = []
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
    bounds.push([Number(p.lat), Number(p.lon)])
  }
  if (bounds.length === 1) {
    map.setView(bounds[0], 10, { animate: false })
  } else if (bounds.length > 1) {
    map.fitBounds(bounds, { padding: [28, 28], maxZoom: 10 })
  } else {
    map.setView([35.5, 105], 4, { animate: false })
  }
  setTimeout(() => { if (map) map.invalidateSize() }, 60)
}

onMounted(async () => {
  await nextTick()
  if (!mapEl.value) return
  map = L.map(mapEl.value, {
    zoomControl: true,
    attributionControl: true,
    preferCanvas: true,
    // 整数缩放 + 关闭缩放动画：彻底避免缩放时 transform scale 造成瓦片缝隙
    zoomSnap: 1,
    zoomDelta: 1,
    wheelPxPerZoomLevel: 120,
    zoomAnimation: false,
    fadeAnimation: false,
    markerZoomAnimation: false,
  })
  // 本地中国区瓦片（z3-9 已下载到服务器）；缺失/高层级回退高德在线瓦片；中文地名
  const SUBS = ['1','2','3','4']
  const amapUrl = (s, x, y, z) => `https://webrd0${s}.is.autonavi.com/appmaptile?lang=zh_cn&size=1&scale=1&style=8&x=${x}&y=${y}&z=${z}`
  const remote = L.tileLayer('https://webrd0{s}.is.autonavi.com/appmaptile?lang=zh_cn&size=1&scale=1&style=8&x={x}&y={y}&z={z}', {
    subdomains: SUBS,
    maxZoom: 18,
    minZoom: 11, // z<=10 由本地层提供（含缺失回退）
    tileSize: 256,
    detectRetina: false,
    className: 'amap-tile',
    updateWhenIdle: false,
    updateWhenZooming: false,
    keepBuffer: 3,
    attribution: '&copy; 高德地图 | 坐标为IP城市级参考'
  })
  const local = L.tileLayer('/map-tiles/amap/{z}/{x}/{y}.png', {
    maxZoom: 10,
    minZoom: 2,
    tileSize: 256,
    detectRetina: false,
    className: 'amap-tile',
    updateWhenIdle: false,
    updateWhenZooming: false,
    keepBuffer: 3,
    attribution: '&copy; 高德地图 | 坐标为IP城市级参考'
  })
  // 本地缺瓦片（中国 bbox 外 / 未下载范围）时回退到在线瓦片
  local.on('tileerror', (e) => {
    if (!e || !e.tile || !e.coords) return
    if (e.tile._fellback) return
    e.tile._fellback = true
    const s = SUBS[(e.coords.x + e.coords.y) % 4]
    e.tile.src = amapUrl(s, e.coords.x, e.coords.y, e.coords.z)
  })
  local.addTo(map)
  remote.addTo(map)
  map.setView([35.5, 105], 4)
  renderMarkers()
  // container may be revealed by v-show; observe size
  if (typeof ResizeObserver !== 'undefined') {
    ro = new ResizeObserver(() => { if (map) map.invalidateSize() })
    ro.observe(mapEl.value)
  }
  setTimeout(() => { if (map) map.invalidateSize() }, 120)
})

watch(() => props.points, () => { renderMarkers() }, { deep: true })
watch(() => props.modelValue, () => { setTimeout(() => { if (map) { map.invalidateSize(); renderMarkers() } }, 50) })

onBeforeUnmount(() => {
  if (ro && mapEl.value) { try { ro.unobserve(mapEl.value) } catch {} ro = null }
  if (map) { map.remove(); map = null; layer = null }
})
</script>

<style scoped>
.wm{background:transparent;border:0;padding:0;box-shadow:none}
.wm-map-wrap{position:relative;border-radius:14px;overflow:hidden;border:1px solid #dbe3ea;background:#eef3f7}
.wm-map{width:100%;height:min(62vh,680px);min-height:460px;background:#eef3f7}
:deep(.leaflet-container){background:#eef3f7}
/* 防止全局 img 样式把 256px 瓦片撑出缝隙；并消除瓦片拼接细线 */
:deep(.leaflet-tile-pane img),
:deep(.leaflet-pane img),
:deep(.leaflet-tile){
  max-width:none !important;max-height:none !important;
  padding:0 !important;margin:0 !important;border:0 !important;
  box-shadow:none !important;
  /* 关键：禁用边缘抗锯齿导致的瓦片接缝线 */
  outline:1px solid transparent;
  image-rendering:pixelated;
  image-rendering:crisp-edges;
  backface-visibility:hidden;
}
:deep(.leaflet-tile-container){overflow:visible}
/* 257px 重叠 1px，覆盖缩放/取整产生的缝隙 */
:deep(img.leaflet-tile.amap-tile){width:257px !important;height:257px !important;margin:-1px 0 0 -1px !important;}
.wm-overlay{position:absolute;top:14px;right:14px;z-index:500}
.wm-tabs{display:flex;gap:8px;flex-wrap:wrap}
.wm-tab{border:1px solid rgba(47,42,34,.12);background:rgba(255,255,255,.94);color:#5a5348;border-radius:999px;padding:7px 14px;font-size:12px;cursor:pointer;box-shadow:0 4px 12px rgba(30,40,50,.08);backdrop-filter:blur(4px)}
.wm-tab b{margin-left:4px;color:#2f2a22}
.wm-tab.on{background:#1f6f63;color:#fff;border-color:#1f6f63}
.wm-tab.on b{color:#fff}
.wm-empty{position:absolute;inset:0;display:flex;align-items:center;justify-content:center;color:#6f7a86;font-size:14px;pointer-events:none;background:rgba(238,243,247,.35)}
.wm-legend{display:flex;gap:14px;align-items:center;margin-top:10px;font-size:12px;color:#6f675c;flex-wrap:wrap}
.dot{display:inline-block;width:9px;height:9px;border-radius:50%;margin-right:5px;vertical-align:middle}
.dot.on{background:#1f8f6a}.dot.off{background:#b08a5a}
.wm-meta{margin-left:auto;color:#8a8276}
:deep(.wm-dot-icon){background:transparent;border:0}
:deep(.wm-dot){display:block;width:16px;height:16px;border-radius:50%;border:2px solid #fff;box-shadow:0 1px 4px rgba(0,0,0,.35);box-sizing:border-box}
:deep(.wm-pop){font-size:12px;line-height:1.7;color:#333;min-width:160px}
:deep(.wm-pop-title){display:flex;align-items:center;gap:8px;margin-bottom:4px}
:deep(.wm-pop-status){font-size:11px;padding:1px 6px;border-radius:999px;background:#eee}
:deep(.wm-pop-status.on){background:#e7f5ef;color:#1f8f6a}
:deep(.wm-pop-status.off){background:#f7f0e6;color:#a06a2b}
</style>
