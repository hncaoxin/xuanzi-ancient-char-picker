// 出图选择：矢量优先，回退 PNG（兼容旧数据），再回退基础库原图。
// 纯模块，无 express / 文件系统依赖，便于单测。
// mime=null 表示交给调用方按文件扩展名判定。
export function selectServingFile(row, resolve) {
  if (row.repair_vector_name) {
    const p = resolve.vector(row.repair_vector_name)
    if (p) return { path: p, mime: 'image/svg+xml' }
  }
  if (row.repair_file_name) {
    const p = resolve.repair(row.repair_file_name)
    if (p) return { path: p, mime: 'image/png' }
  }
  const p = resolve.original(row.file_name)
  if (p) return { path: p, mime: null }
  return null
}
