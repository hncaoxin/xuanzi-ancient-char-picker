// 修复 Worker 侧纯逻辑：与界面解耦，便于在 Node 测试里验证消息协议与步骤顺序。
import { runRepairPipeline, runRepairStep } from './imageRepair.js'

/**
 * 把流水线返回的普通 {data,width,height} 包装成画布 API 要求的 ImageData。
 * 传入构造器便于测试；浏览器里直接用全局 ImageData。
 */
export function toImageData(value, Ctor = globalThis.ImageData) {
  if (!value || !Ctor || value instanceof Ctor) return value
  // Some runtimes expect (data,width,height), others (data,width,height,{})
  return new Ctor(value.data, value.width, value.height)
}

function collectTransfer(result) {
  const t = []
  const d = result?.imageData?.data
  if (d && (d.buffer instanceof ArrayBuffer) && d.byteLength > 0) t.push(d.buffer)
  return t
}

/** 一键修复消息处理：回传每一步进度，最后回传结果或错误。 */
export function handleRepairRequest({ id, image, options }, post) {
  try {
    const result = runRepairPipeline(image, {
      ...options,
      onStep: name => post({ id, type: 'step', name }),
    })
    post({ id, type: 'done', result }, collectTransfer(result))
  } catch (e) {
    post({ id, type: 'error', message: e && e.message ? e.message : String(e) })
  }
}

/** 分步修复消息处理：只执行指定步骤，结果与一键协议一致，便于前端复用消息通道。 */
export function handleStepRequest({ id, step, image, options }, post) {
  try {
    const result = runRepairStep(image, step, options || {})
    post({ id, type: 'done', result }, collectTransfer(result))
  } catch (e) {
    post({ id, type: 'error', message: e && e.message ? e.message : String(e) })
  }
}

/** 统一入口：带 step 字段走单步，否则走一键七步。 */
export function handleRepairMessage(data, post) {
  if (!data) return
  if (data.step) handleStepRequest(data, post)
  else handleRepairRequest(data, post)
}
