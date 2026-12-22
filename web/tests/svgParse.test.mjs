import test from 'node:test'
import assert from 'node:assert/strict'
import { strokesToSvg, svgToStrokes } from '../src/lib/curveGeometry.js'

test('svgToStrokes parses system-generated SVG back into editable strokes', () => {
  const strokes = [{
    outer: [[0,0],[10,0],[10,10],[0,10]],
    holes: [[[2,2],[2,8],[8,8],[8,2]]],
    arcs: { outer: [1,-1,1,1], holes: [[1,1,1,1]] },
    segModes: { outer: ['curve','line','curve','curve'], holes: [['line','line','line','line']] },
    segCurv: { outer: [1.2,1,1,1], holes: [[1,1,1,1]] },
    handles: { outer: [{in:null,out:{x:2,y:-1},mode:'corner'}, {in:null,out:null,mode:'corner'}, {in:null,out:null,mode:'corner'}, {in:null,out:null,mode:'corner'}], holes: [[{in:null,out:null,mode:'corner'},{in:null,out:null,mode:'corner'},{in:null,out:null,mode:'corner'},{in:null,out:null,mode:'corner'}]] },
  }]
  const svg = strokesToSvg(strokes, { width: 10, height: 10, smooth: 2 })
  const parsed = svgToStrokes(svg)
  assert.equal(parsed.length, 1)
  assert.deepEqual(parsed[0].outer, strokes[0].outer)
  assert.equal(parsed[0].holes.length, 1)
  assert.deepEqual(parsed[0].holes[0], strokes[0].holes[0])
  assert.deepEqual(parsed[0].segModes.outer, ['curve','line','curve','curve'])
  assert.deepEqual(parsed[0].segModes.holes[0], ['line','line','line','line'])
  assert.ok(parsed[0].handles.outer[0].out)
  assert.equal(Math.round(parsed[0].handles.outer[0].out.x), 2)
})
