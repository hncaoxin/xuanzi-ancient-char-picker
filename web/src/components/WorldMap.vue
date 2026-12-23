<template>
  <div class="wm">
    <div class="wm-head">
      <div>
        <div class="wm-title">客户端地理位置</div>
        <div class="wm-sub">按上报/来源 IP 定位（仅显示可定位点）</div>
      </div>
      <div class="wm-tabs">
        <button type="button" class="wm-tab" :class="{on: modelValue==='all'}" @click="$emit('update:modelValue','all')">全部 <b>{{ total }}</b></button>
        <button type="button" class="wm-tab" :class="{on: modelValue==='online'}" @click="$emit('update:modelValue','online')">在线 <b>{{ onlineCount }}</b></button>
      </div>
    </div>
    <div class="wm-map" ref="wrap">
      <svg :viewBox="`0 0 ${W} ${H}`" class="wm-svg" role="img" aria-label="客户端位置地图">
        <defs>
          <radialGradient id="wmGlow" cx="50%" cy="40%" r="60%">
            <stop offset="0%" stop-color="#2a6f6a" stop-opacity="0.18"/>
            <stop offset="100%" stop-color="#2a6f6a" stop-opacity="0"/>
          </radialGradient>
        </defs>
        <rect x="0" y="0" :width="W" :height="H" rx="10" fill="#f7f4ee"/>
        <rect x="0" y="0" :width="W" :height="H" rx="10" fill="url(#wmGlow)"/>
        <g class="wm-graticule">
          <line v-for="x in vLines" :key="'v'+x" :x1="x" y1="0" :x2="x" :y2="H" />
          <line v-for="y in hLines" :key="'h'+y" x1="0" :y1="y" :x2="W" :y2="y" />
        </g>
        <!-- simplified world land (equirectangular, coarse) -->
        <g class="wm-land" fill="#ddd6c8" stroke="#cfc6b5" stroke-width="0.6">
          <path v-for="(d,i) in landPaths" :key="i" :d="d"/>
        </g>
        <g class="wm-points">
          <g v-for="p in plotted" :key="p.id">
            <circle :cx="p.x" :cy="p.y" :r="p.r+3" :fill="p.color" fill-opacity="0.12" />
            <circle :cx="p.x" :cy="p.y" :r="p.r" :fill="p.color" stroke="#fff" stroke-width="1">
              <title>{{ p.title }}</title>
            </circle>
          </g>
        </g>
      </svg>
      <div v-if="!plotted.length" class="wm-empty">暂无可定位的客户端（等待上报外网 IP/心跳）</div>
    </div>
    <div class="wm-legend">
      <span><i class="dot on"></i>在线 {{ onlineCount }}</span>
      <span><i class="dot off"></i>离线 {{ Math.max(0, total - onlineCount) }}</span>
      <span class="wm-meta">已定位 {{ mapped }} / 总记录 {{ total }}</span>
    </div>
  </div>
</template>

<script setup>
import { computed } from 'vue'
const props = defineProps({
  points: { type: Array, default: () => [] },
  total: { type: Number, default: 0 },
  mapped: { type: Number, default: 0 },
  modelValue: { type: String, default: 'all' },
})
defineEmits(['update:modelValue'])
const W = 1000
const H = 500
function project(lat, lon) {
  const x = ((Number(lon) + 180) / 360) * W
  const y = ((90 - Number(lat)) / 180) * H
  return [x, y]
}
const vLines = computed(() => [-120,-60,0,60,120].map(l => ((l+180)/360)*W))
const hLines = computed(() => [-60,-30,0,30,60].map(l => ((90-l)/180)*H))
const onlineCount = computed(() => (props.points || []).filter(p => p.status === 'online').length)
const plotted = computed(() => {
  const pts = (props.points || []).filter(p => Number.isFinite(Number(p.lat)) && Number.isFinite(Number(p.lon)))
  // aggregate by rounded location to avoid overplot
  const map = new Map()
  for (const p of pts) {
    const key = `${Number(p.lat).toFixed(2)},${Number(p.lon).toFixed(2)},${p.status}`
    const [x,y] = project(p.lat, p.lon)
    if (!map.has(key)) map.set(key, { id:key, x, y, count:0, status:p.status, items:[] })
    const g = map.get(key)
    g.count++
    if (g.items.length < 5) g.items.push(p)
  }
  return [...map.values()].map(g => {
    const color = g.status === 'online' ? '#1f8f6a' : '#b08a5a'
    const r = Math.max(3.5, Math.min(8, 3 + Math.log2(g.count + 1)))
    const names = g.items.map(p => `${p.nickname || '用户'} ${p.app_name || ''} ${p.app_version || ''} ${p.location || ''}`.trim()).join('\n')
    return { ...g, r, color, title: `${g.status === 'online' ? '在线' : '离线'} ${g.count} 个客户端\n${names}` }
  })
})

// Coarse simplified world land polygons (equirectangular projected coords), simplified Natural Earth-like shapes.
// Kept compact; sufficient as background context.
const landPaths = [
  // North America
  'M 120 120 L 170 95 L 230 80 L 280 90 L 300 130 L 285 150 L 300 170 L 270 200 L 250 235 L 220 240 L 200 210 L 170 210 L 150 190 L 130 170 Z',
  // South America
  'M 250 260 L 290 250 L 330 270 L 340 320 L 320 380 L 290 430 L 270 420 L 260 360 L 245 320 Z',
  // Europe
  'M 470 110 L 510 95 L 560 100 L 560 140 L 530 150 L 500 165 L 470 150 Z',
  // Africa
  'M 440 180 L 500 170 L 560 190 L 580 250 L 560 320 L 520 360 L 470 340 L 440 280 L 430 230 Z',
  // Middle East
  'M 560 170 L 610 160 L 640 190 L 610 230 L 570 220 Z',
  // Russia/North Asia
  'M 560 70 L 700 60 L 820 70 L 860 110 L 800 140 L 700 150 L 620 150 L 560 130 Z',
  // South Asia
  'M 640 200 L 700 190 L 730 240 L 700 280 L 660 260 Z',
  // East Asia
  'M 700 150 L 780 140 L 820 170 L 800 230 L 760 250 L 720 220 Z',
  // Southeast Asia
  'M 740 250 L 800 250 L 830 290 L 800 310 L 760 290 Z',
  // Australia
  'M 780 330 L 860 320 L 900 360 L 880 410 L 820 410 L 780 370 Z',
  // Greenland
  'M 330 60 L 390 50 L 410 80 L 380 110 L 330 100 Z',
  // Antarctica (hint)
  'M 120 460 L 880 460 L 860 490 L 140 490 Z',
  // UK/Ireland hint
  'M 455 115 L 470 110 L 470 135 L 455 135 Z',
  // Japan
  'M 820 170 L 845 160 L 845 200 L 820 210 Z',
  // Indonesia
  'M 760 300 L 840 300 L 850 325 L 770 330 Z',
  // Madagascar
  'M 585 330 L 605 320 L 610 360 L 590 370 Z',
  // New Zealand
  'M 920 390 L 940 380 L 945 420 L 925 430 Z',
]
</script>

<style scoped>
.wm{background:linear-gradient(180deg,#fcfaf6,#f6f2ea);border:1px solid #e7e0d2;border-radius:16px;padding:14px 14px 10px;box-shadow:0 6px 18px rgba(60,40,10,.04)}
.wm-head{display:flex;align-items:flex-start;justify-content:space-between;gap:12px;margin-bottom:10px}
.wm-title{font-size:15px;font-weight:700;color:#2f2a22}
.wm-sub{font-size:12px;color:#7a7266;margin-top:2px}
.wm-tabs{display:flex;gap:8px}
.wm-tab{border:1px solid #d8cfbf;background:#fff;color:#5a5348;border-radius:999px;padding:6px 12px;font-size:12px;cursor:pointer}
.wm-tab b{margin-left:4px;color:#2f2a22}
.wm-tab.on{background:#2f6f67;color:#fff;border-color:#2f6f67}
.wm-tab.on b{color:#fff}
.wm-map{position:relative;border-radius:12px;overflow:hidden;border:1px solid #e5ddd0;background:#f7f4ee}
.wm-svg{display:block;width:100%;height:auto}
.wm-graticule line{stroke:#d9d2c6;stroke-width:.6;stroke-dasharray:3 4}
.wm-empty{position:absolute;inset:0;display:flex;align-items:center;justify-content:center;color:#8a8276;font-size:13px;pointer-events:none}
.wm-legend{display:flex;gap:14px;align-items:center;margin-top:8px;font-size:12px;color:#6f675c;flex-wrap:wrap}
.dot{display:inline-block;width:9px;height:9px;border-radius:50%;margin-right:5px;vertical-align:middle}
.dot.on{background:#1f8f6a}.dot.off{background:#b08a5a}
.wm-meta{margin-left:auto;color:#8a8276}
</style>
