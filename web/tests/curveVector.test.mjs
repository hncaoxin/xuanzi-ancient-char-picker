import test from 'node:test'
import assert from 'node:assert/strict'
import {
  strokesToSvg, curveSegmentControls, segModeAt, arcSideAt, curvAt,
  imageStrokesToBoard, boardStrokesToImage,
} from '../src/lib/curveGeometry.js'
import { runRepairPipeline, runRepairStep } from '../src/lib/imageRepair.js'

const square = [[0, 0], [40, 0], [40, 40], [0, 40]]
const hole = [[10, 10], [10, 30], [30, 30], [30, 10]]

function makeImage(w, h) {
  const data = new Uint8ClampedArray(w * h * 4)
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = (y * w + x) * 4
    const ink = x >= 6 && x <= w - 7 && y >= 6 && y <= h - 7
    data[i] = ink ? 0 : 255; data[i + 1] = ink ? 0 : 255; data[i + 2] = ink ? 0 : 255; data[i + 3] = 255
  }
  return { data, width: w, height: h }
}

test('曲线几何纯函数：段模式/弧向/曲率默认值与限幅', () => {
  assert.equal(segModeAt(null, 0), 'curve')
  assert.equal(segModeAt(['line'], 0), 'line')
  assert.equal(arcSideAt([-1], 0), -1)
  assert.equal(arcSideAt(null, 0), 1)
  assert.equal(curvAt(null, 0), 1)
  assert.equal(curvAt([9], 0), 3)
  assert.equal(curvAt([-1], 0), 0.2)
})

test('直线段序列化为 L，曲线段序列化为 C，控制点与编辑器共用同一函数', () => {
  const b = curveSegmentControls(square, 0, 2, null, ['line'], 1, 1, null)
  assert.deepEqual(b[1], [40 / 3, 0])
  const svg = strokesToSvg([{ outer: square, segModes: { outer: ['line', 'curve', 'curve', 'curve'] } }], { width: 40, height: 40 })
  assert.match(svg, /<path fill-rule="evenodd" d="M0 0L40 0C/)
  assert.match(svg, /viewBox="0 0 40 40"/)
})

test('内曲线使用 evenodd 合并进同一 path，并保留用户控制柄覆盖', () => {
  const stroke = {
    outer: square,
    holes: [hole],
    arcs: { outer: [1, -1, 1, 1], holes: [[1, 1, 1, 1]] },
    segModes: { outer: ['curve', 'curve', 'curve', 'curve'], holes: [['curve', 'curve', 'curve', 'curve']] },
    segCurv: { outer: [1.5, 1, 1, 1] },
    handles: { outer: [{ out: { x: 10, y: -5 } }], holes: [[]] },
  }
  const svg = strokesToSvg([stroke], { width: 40, height: 40 })
  assert.equal((svg.match(/<path/g) || []).length, 1)
  assert.equal((svg.match(/fill-rule="evenodd"/g) || []).length, 1)
  assert.ok(svg.includes('C10 -5'), '显式 out 控制柄写入 SVG')
  // 内曲线起点 10,10 也应出现在 path 中
  assert.ok(svg.includes('M10 10'))
  assert.ok(svg.endsWith('</svg>'))
})

test('空笔画与无笔画返回合法空 SVG；尺寸至少为 1', () => {
  const svg = strokesToSvg([], { width: 0, height: 0 })
  assert.match(svg, /viewBox="0 0 1 1"/)
  assert.ok(!svg.includes('<path'))
})

test('图像坐标曲线写入工作板时只平移绝对锚点，导出时可逆回图像坐标', () => {
  const stroke = {
    outer: [[5, 7], [35, 7], [35, 37], [5, 37]],
    holes: [[[12, 14], [12, 26], [26, 26], [26, 14]]],
    arcs: { outer: [1, -1, 1, 1], holes: [[1, 1, 1, 1]] },
    segModes: { outer: ['curve', 'line', 'curve', 'curve'], holes: [['curve', 'curve', 'curve', 'curve']] },
    segCurv: { outer: [1.5, 1, 1, 1] },
    handles: { outer: [{ out: { x: 3, y: -2 } }], holes: [[]] },
  }
  const crop = { x: 125, y: 150 }
  const board = imageStrokesToBoard([stroke], crop)
  assert.deepEqual(board[0].outer, [[130, 157], [160, 157], [160, 187], [130, 187]])
  assert.deepEqual(board[0].holes, [[[137, 164], [137, 176], [151, 176], [151, 164]]])
  // 控制柄是相对锚点的偏移，跨坐标系不能平移，否则曲线形状会变。
  assert.deepEqual(board[0].handles.outer[0].out, { x: 3, y: -2 })
  assert.equal(board[0].arcs.outer[1], -1)
  assert.equal(board[0].segModes.outer[1], 'line')
  assert.equal(board[0].segCurv.outer[0], 1.5)

  const svg = strokesToSvg(boardStrokesToImage(board, crop), { width: 1000, height: 1200 })
  assert.match(svg, /M5 7/)
  assert.ok(svg.includes('C8 5'), '可逆回图像坐标，控制柄保持相对偏移')
  assert.match(svg, /viewBox="0 0 1000 1200"/)
  assert.deepEqual(boardStrokesToImage(board, crop), [stroke])
})

test('一键与分步生成的曲线结果自动附带合法 SVG', () => {
  const img = makeImage(60, 60)
  const one = runRepairPipeline(img, { requestedScale: 2 })
  assert.ok(one.vector.startsWith('<svg'))
  assert.match(one.vector, new RegExp(`viewBox="0 0 ${one.imageData.width} ${one.imageData.height}"`))
  const step = runRepairStep(img, 'curve', { mode: 'light' })
  assert.ok(step.vector.startsWith('<svg'))
  assert.ok(step.strokes.length >= 1)
  const other = runRepairStep(img, 'grayscale', { mode: 'light' })
  assert.equal(other.vector, '')
})
