import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { maxPolylineDeviation, countCurveAnchors } from '../src/lib/repairEditorState.js'

const vue = readFileSync(new URL('../src/views/Admin.vue', import.meta.url), 'utf8')

test('锚点精简的形状偏差计算：重合为 0，平移即偏差，空折线视为无穷大', () => {
  const a = [[0, 0], [5, 0], [10, 0]]
  assert.equal(maxPolylineDeviation(a, a), 0)
  assert.equal(maxPolylineDeviation(a, [[3, 0], [8, 0], [13, 0]]), 3)
  assert.equal(maxPolylineDeviation(a, []), Infinity)
  // 双向取最大值：短折线新增的拐点也不能被漏掉
  const b = [[0, 0], [5, 4], [10, 0]]
  assert.equal(Math.max(maxPolylineDeviation(a, b), maxPolylineDeviation(b, a)), 4)
})

test('锚点统计包含外轮廓与全部内孔', () => {
  assert.deepEqual(countCurveAnchors(null), { outer: 0, holes: 0, total: 0 })
  assert.deepEqual(
    countCurveAnchors([{ outer: [[0, 0], [1, 0], [0, 1]], holes: [[[0, 0], [1, 1]], [[2, 2], [3, 3], [4, 4]]] }]),
    { outer: 3, holes: 5, total: 8 },
  )
})

test('曲线段默认拖动即直接改形，Shift 才调曲率', () => {
  const down = vue.match(/if \(segHit\) \{[\s\S]*?\r?\n  \}/)?.[0] || ''
  assert.match(down, /!ev\.shiftKey/, '默认（不按 Shift）走直接改形分支')
  assert.match(down, /kind: 'segmentShape'/, '默认拖动应移动两端手柄')
  assert.doesNotMatch(down, /ev\.altKey &&/, '不再要求 Alt 才能直接改形')
})

test('平滑锚点联动时保持另一侧手柄长度，只锁共线方向', () => {
  const move = vue.match(/function onRepairPointerMove[\s\S]*?\r?\n}/)?.[0] || ''
  assert.match(move, /otherLen/, '应读取另一侧手柄原长度')
  assert.match(move, /-ux \* keep/, '只翻转方向，长度用 keep 而非等长镜像')
})

test('位图修补/擦除后标记像素过期，保存时按当前像素重建矢量', () => {
  assert.match(vue, /repair\.value\.pixelsStale = true/, '落笔画布时必须标记像素已改')
  const save = vue.match(/async function saveRepair[\s\S]*?\r?\n}/)?.[0] || ''
  assert.match(save, /if \(repair\.value\.pixelsStale\)/, '保存时必须先判断像素过期')
  assert.match(save, /regenerateCurvesFromPixels\(\{ silent: true \}\)/, '像素过期后必须重建曲线再落库')
  assert.match(vue, /@click\.stop="rebuildCurvesFromPixels"/, '补笔/擦除面板要能一键重建曲线')
})

test('矢量补笔/挖孔/加点后立即重建 SVG，避免编辑成果因过期标记丢失', () => {
  const sync = vue.match(/function syncVectorFromCurveEdit[\s\S]*?\r?\n}/)?.[0] || ''
  assert.match(sync, /serializeRepairVectorFromCurves\(\)/, '矢量编辑后必须按当前曲线重建 SVG')
  assert.match(sync, /keepVectorFresh: true/, '重建后必须复位矢量过期标记')
  const commit = vue.match(/function commitCurveDraft[\s\S]*?\r?\n}/)?.[0] || ''
  assert.match(commit, /s\.holes\.push\(pts\)/, '挖孔闭合后写入当前笔画的 holes')
  assert.match(commit, /strokes\.push\(stroke\)/, '补笔闭合后追加外轮廓笔画')
  assert.match(commit, /syncVectorFromCurveEdit\(\)/, '补笔/挖孔提交后立即同步 SVG')
  const up = vue.match(/function onRepairPointerUp[\s\S]*?\r?\n}/)?.[0] || ''
  assert.match(up, /if \(dragEnd\.dirtied\) \{ syncVectorFromCurveEdit\(\);/, '拖动锚点/手柄结束后立即同步 SVG')
  assert.doesNotMatch(up, /if \(dragEnd\.dirtied\) \{[^}]*scheduleRepairVectorSync/, '不得只调度同步：过期标记会挡住调度')
})
