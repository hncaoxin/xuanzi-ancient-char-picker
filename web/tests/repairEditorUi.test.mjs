import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { vectorOverlayRect } from '../src/lib/curveGeometry.js'
import { repairEditModeState, capturePreviewUi, previewUiOnRevert, shouldMarkVectorStale, isRepairLibraryItem, REPAIR_FLOW_STEPS, repairFlowState } from '../src/lib/repairEditorState.js'

test('矢量编辑层矩形按工作板裁剪偏移和缩放定位，不使用魔数 -10', () => {
  const rect = vectorOverlayRect({ x: 50, y: 25 }, { w: 400, h: 200 }, 2)
  assert.deepEqual(rect, { left: 100, top: 50, width: 800, height: 400 })
})

test('矢量切回位图时给出合法的 floatStep，避免写入只读 computed', () => {
  assert.deepEqual(repairEditModeState('raster', 'curve'), { tool: 'brush', floatStep: '' })
  assert.deepEqual(repairEditModeState('raster', 'eraser'), { tool: 'eraser', floatStep: '' })
  assert.deepEqual(repairEditModeState('vector', 'brush'), { tool: 'curve', floatStep: 'curve' })
})

test('预览还原时恢复进入预览前的编辑模式与工具', () => {
  const before = capturePreviewUi('raster', 'brush', '')
  assert.deepEqual(previewUiOnRevert(before), { vectorMode: 'raster', tool: 'brush', floatStep: '' })
})

test('原图对比在最底层，画布与矢量/曲线层依次在上', () => {
  const css = readFileSync(new URL('../src/views/admin.css', import.meta.url), 'utf8')
  const original = css.match(/\.repair-original\s*\{([^}]*)\}/)?.[1] || ''
  const canvas = css.match(/\.repair-canvas-wrap canvas:not\(\.repair-curve-layer\)\s*\{([^}]*)\}/)?.[1] || ''
  const vector = css.match(/\.repair-vector-layer\s*\{([^}]*)\}/)?.[1] || ''
  const curve = css.match(/\.repair-canvas-wrap canvas\.repair-curve-layer\s*\{([^}]*)\}/)?.[1] || ''
  assert.match(original, /z-index:\s*0/, '原图对比必须在最底层')
  assert.match(canvas, /position:\s*relative/, '位图画布需要定位才能应用 z-index')
  assert.match(canvas, /z-index:\s*1/, '位图画布在原图之上')
  assert.match(vector, /z-index:\s*2/, '矢量层在画布之上')
  assert.match(curve, /position:\s*absolute/, '曲线层必须脱离文档流，通用 canvas 规则不得覆盖它')
  assert.match(curve, /z-index:\s*3/, '曲线锚点必须在矢量层之上才可编辑')
  assert.doesNotMatch(css, /\.repair-canvas-wrap canvas\s*\{[^}]*z-index:/, '通用 canvas 规则会把曲线层拉回相对定位')
})

test('原图对比与矢量层共用同一工作板矩形，不再自行贴左上角', () => {
  const vue = readFileSync(new URL('../src/views/Admin.vue', import.meta.url), 'utf8')
  const original = vue.match(/<img v-if="repair\.showOriginal"[\s\S]*?\/>/)?.[0] || ''
  assert.match(original, /:style="vectorOverlayStyle"/, '原图对比应按裁剪偏移与缩放定位')
})

test('放大预览自动进入矢量时同步 floatStep，避免曲线面板隐藏', () => {
  const vue = readFileSync(new URL('../src/views/Admin.vue', import.meta.url), 'utf8')
  const apply = vue.match(/async function applyRepairStepResult[\s\S]*?\r?\n}\r?\n/)?.[0] || ''
  assert.match(apply, /repairEditModeState\('vector'/, '放大预览进入矢量必须写 floatStep 的来源')
})

test('自动生成曲线并序列化后保留矢量新鲜状态', () => {
  assert.equal(shouldMarkVectorStale(), true)
  assert.equal(shouldMarkVectorStale({ keepVectorFresh: true }), false)
  const vue = readFileSync(new URL('../src/views/Admin.vue', import.meta.url), 'utf8')
  const adopt = vue.match(/function adoptGeneratedCurves[\s\S]*?\r?\n}\r?\n/)?.[0] || ''
  const bump = vue.match(/function bumpCurveVersion[\s\S]*?\r?\n}\r?\n/)?.[0] || ''
  assert.match(adopt, /bumpCurveVersion\(\{\s*keepVectorFresh:\s*true\s*\}\)/, '自动生成后不能立刻把 SVG 标记为过期')
  assert.match(bump, /shouldMarkVectorStale\(opts\)/, '过期判断必须走可测辅助函数')
})

test('更多菜单使用已定义的 repairMenuOpen，避免 Vue 未定义属性警告', () => {
  const vue = readFileSync(new URL('../src/views/Admin.vue', import.meta.url), 'utf8')
  assert.doesNotMatch(vue, /\bmoreMenuOpen\b/, '模板不得引用未定义的 moreMenuOpen')
  assert.match(vue, /const repairMenuOpen = ref\(false\)/, '必须存在已定义的菜单状态')
  assert.match(vue, /v-if="repairMenuOpen"/, '更多菜单必须绑定已定义状态')
})

test('位图转矢量流程固定七步，且只有生成曲线属于矢量阶段', () => {
  assert.deepEqual(REPAIR_FLOW_STEPS.map(s => s.key), ['grayscale', 'invert', 'background', 'upscale', 'curve', 'fill', 'erase'])
  assert.deepEqual(REPAIR_FLOW_STEPS.map(s => s.name), ['灰度', '反相', '去背景杂点', '放大', '生成曲线', '补笔', '擦除'])
  assert.deepEqual(REPAIR_FLOW_STEPS.filter(s => s.phase === 'vector').map(s => s.key), ['curve'])
  assert.ok(REPAIR_FLOW_STEPS.every(s => s.desc && s.desc.length >= 10), '每一步都要有一眼看懂的说明')
})

test('流程引导按当前步骤与已完成状态给出下一步，不改变编辑行为', () => {
  const idle = repairFlowState()
  assert.equal(idle.selected, false)
  assert.equal(idle.next.key, 'grayscale')
  assert.ok(idle.steps.every(s => !s.done && !s.current))

  const active = repairFlowState({
    stepDone: { grayscale: true, invert: true, background: true },
    currentKey: 'background', selected: true,
  })
  assert.equal(active.currentIndex, 2)
  assert.equal(active.steps[2].current, true)
  assert.equal(active.steps[2].done, true)
  assert.equal(active.next.key, 'upscale')

  const done = repairFlowState({
    stepDone: Object.fromEntries(REPAIR_FLOW_STEPS.map(s => [s.key, true])),
    currentKey: 'erase', selected: true,
  })
  assert.equal(done.next, null)
})

test('修复编辑器常驻流程引导条，网格为顶栏+引导+画布+底栏四行', () => {
  const vue = readFileSync(new URL('../src/views/Admin.vue', import.meta.url), 'utf8')
  const css = readFileSync(new URL('../src/views/admin.css', import.meta.url), 'utf8')
  assert.match(vue, /<div class="repair-flow" aria-label="位图转矢量流程引导">/, '流程引导条必须常驻')
  assert.match(vue, /v-for="\(s, i\) in repairFlow\.steps"/, '引导条必须渲染七步流程')
  assert.match(vue, /repairFlow\.next/, '引导条必须显示下一步提示')
  assert.match(css, /grid-template-rows:\s*auto auto minmax\(0,\s*1fr\) auto/, '编辑器网格必须为引导条留出独立一行')
  assert.match(css, /grid-template-columns:\s*minmax\(0,\s*1fr\)/, '网格列必须可收缩，窄屏才能横向滚动流程条')
  assert.match(css, /\.rf-step\.current/, '当前步骤必须有可辨识状态')
})

test('修复库判定只认已生成修复版本的条目', () => {
  assert.equal(isRepairLibraryItem(null), false)
  assert.equal(isRepairLibraryItem({ id: 1 }), false)
  assert.equal(isRepairLibraryItem({ id: 1, repaired: true }), true)
  assert.equal(isRepairLibraryItem({ id: 1, hasVector: true }), true)
  assert.equal(isRepairLibraryItem({ id: 1, repair_vector_name: 'a.svg' }), true)
  assert.equal(isRepairLibraryItem({ id: 1, repair_file_name: 'a.png' }), true)
})

test('更多菜单三个动作都绑定已存在的实现且不误删基础库', () => {
  const vue = readFileSync(new URL('../src/views/Admin.vue', import.meta.url), 'utf8')
  const menu = vue.match(/<div v-if="repairMenuOpen"[\s\S]*?<\/div>/)?.[0] || ''
  assert.match(menu, /exportRepairPng\(\)/, '导出 PNG 必须有实现')
  assert.match(menu, /clearRepairResult\(\)/, '清除当前编辑结果必须调用已定义实现')
  assert.match(menu, /restoreRepair\(\)/, '移出修复库应复用已有的还原实现')
  assert.doesNotMatch(menu, /deleteRepairImage\(\)/, '移出修复库不得触发整张图片软删除')
  assert.match(vue, /function exportRepairPng\(/, '导出 PNG 函数必须定义')
  assert.match(vue, /function clearRepairResult\(/, '清除编辑结果函数必须定义')
  assert.match(vue, /const selectedIsRepairItem = computed\(/, '选中项是否修复库必须由 computed 定义')
  assert.match(vue, /isRepairLibraryItem\(repair\.value\.active\)/, '修复库判定必须走可测辅助函数')
})
