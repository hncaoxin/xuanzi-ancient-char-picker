// 字库修复编辑器状态辅助（纯函数，便于单测）
// floatStep 是 ref，activeToolPane 是由它派生的 computed；模式切换只能写 floatStep。
export function repairEditModeState(mode, tool) {
  if (mode === 'vector') return { tool: 'curve', floatStep: 'curve' }
  return { tool: tool === 'curve' ? 'brush' : tool, floatStep: '' }
}

export function capturePreviewUi(vectorMode, tool, floatStep) {
  return {
    vectorMode: vectorMode === 'vector' ? 'vector' : 'raster',
    tool: tool || 'brush',
    floatStep: floatStep || '',
  }
}

export function previewUiOnRevert(snap) {
  return capturePreviewUi(snap?.vectorMode, snap?.tool, snap?.floatStep)
}

// 曲线几何版本号更新时，只有尚未重新序列化 SVG 才标记为过期。
// 自动生成曲线会先序列化再 bump，必须显式保留新鲜状态。
export function shouldMarkVectorStale(opts = {}) {
  return opts?.keepVectorFresh !== true
}

// 修复库是从已有修复版本的图片派生出来的；基础库图片不能被误判为修复库条目。
export function isRepairLibraryItem(item) {
  if (!item) return false
  return !!(item.repaired || item.hasVector || item.repair_vector_name || item.repair_file_name)
}
