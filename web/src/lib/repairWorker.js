// 修复专用 Worker：一键七步与单步微调都在后台线程执行，主线程保持可交互。
import { handleRepairMessage } from './repairWorkerCore.js'

self.onmessage = (e) => {
  handleRepairMessage(e.data, (msg, transfer) => self.postMessage(msg, transfer))
}
