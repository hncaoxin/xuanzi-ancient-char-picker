// SVG 矢量修复结果的纯校验模块（无 express / 文件系统依赖，便于单测）。
// 前端生成的是本系统自己的 SVG（只有 <svg> 与 <path>），因此采用白名单校验：
// 任何脚本、外部引用、事件属性、DOCTYPE/实体、未知标签一律拒绝。

export const VECTOR_MAX_BYTES = 2 * 1024 * 1024

const FORBIDDEN = [
  /<!doctype/i,
  /<!entity/i,
  /<!\[/,
  /<\?/,
  /<script\b/i,
  /<foreignObject\b/i,
  /<use\b/i,
  /<image\b/i,
  /<iframe\b/i,
  /<object\b/i,
  /<embed\b/i,
  /<style\b/i,
  /<animate\b/i,
  /\son[a-z]+\s*=/i,
  /\b(?:xlink:)?href\s*=/i,
  /javascript:/i,
  /url\s*\(/i,
]

/** 解析系统生成的 SVG，返回 {width,height,pathCount,bytes} 或 null。 */
export function parseSvgInfo(text) {
  if (typeof text !== 'string') return null
  const bytes = Buffer.byteLength(text, 'utf8')
  if (!bytes || bytes > VECTOR_MAX_BYTES) return null
  const svg = text.trim()
  if (!/^<svg[\s>]/.test(svg) || !/<\/svg>\s*$/.test(svg)) return null
  if (FORBIDDEN.some(re => re.test(svg))) return null

  // 只允许 <svg> 与 <path>，标签名白名单
  const tags = svg.match(/<\/?[a-zA-Z][\w:-]*/g) || []
  for (const t of tags) {
    const name = t.replace(/^<\/?/, '').toLowerCase()
    if (name !== 'svg' && name !== 'path') return null
  }
  const paths = svg.match(/<path\b[^>]*>/g) || []
  if (!paths.length) return null

  const vb = svg.match(/viewBox\s*=\s*["']([^"']+)["']/)
  if (!vb) return null
  const nums = vb[1].trim().split(/[\s,]+/).map(Number)
  if (nums.length !== 4 || nums.some(n => !Number.isFinite(n))) return null
  const [x0, y0, w, h] = nums
  if (x0 !== 0 || y0 !== 0 || w <= 0 || h <= 0) return null

  // d 只允许系统序列化器使用的指令与数字，杜绝任何注入残留
  for (const p of paths) {
    if (!/fill-rule\s*=\s*["']evenodd["']/.test(p)) return null
    const d = p.match(/\bd\s*=\s*["']([^"']*)["']/)
    if (!d || !d[1].trim()) return null
    if (!/^[0-9eE+\-.,\sMLCZ]+$/.test(d[1])) return null
  }
  return { width: w, height: h, pathCount: paths.length, bytes }
}

/**
 * 校验矢量与本次 PNG 是否匹配：viewBox 宽高必须等于 PNG 宽高。
 * @returns {{ok:true, info:object}|{ok:false, error:string}}
 */
export function validateRepairVector({ text, width, height }) {
  const info = parseSvgInfo(text)
  if (!info) return { ok: false, error: `矢量内容非法或超过 ${Math.round(VECTOR_MAX_BYTES / 1024 / 1024)}MB` }
  const w = Number(width), h = Number(height)
  if (!Number.isFinite(w) || !Number.isFinite(h) || w <= 0 || h <= 0) return { ok: false, error: '矢量尺寸参数无效' }
  if (info.width !== w || info.height !== h) {
    return { ok: false, error: `矢量尺寸与图片不一致（${info.width}×${info.height} ≠ ${w}×${h}）` }
  }
  return { ok: true, info }
}
