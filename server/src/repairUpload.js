// 修复图上传校验：PNG 结构解析 + 尺寸/倍数一致性。
// 从 index.js 抽出为纯模块，便于用 node:test 直接验证；不含任何凭据或路径逻辑。

export const MAX_PNG_DIMENSION = 8192
export const MAX_PNG_PIXELS = 16000000
export const MAX_REPAIR_SCALE = 100

const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])

function pngStructureOk(buf) {
  // 逐块校验 PNG 结构（不校验 CRC），避免截断/伪造文件被保存后全站出图失败。
  if (buf.length < 8 + 25 + 12) return false;
  let pos = 8, sawIHDR = false, sawIDAT = false;
  while (pos + 12 <= buf.length) {
    const len = buf.readUInt32BE(pos);
    if (len > 0x7fffffff || pos + 12 + len > buf.length) return false;
    const type = buf.toString('latin1', pos + 4, pos + 8);
    if (!sawIHDR) {
      if (type !== 'IHDR' || len !== 13) return false;
      sawIHDR = true;
    } else if (type === 'IDAT') {
      sawIDAT = true;
    } else if (type === 'IEND') {
      return sawIDAT && len === 0;
    }
    pos += 12 + len;
  }
  return false;
}

export function parsePngInfo(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 33) return null;
  if (!buf.subarray(0, 8).equals(PNG_MAGIC)) return null;
  if (!pngStructureOk(buf)) return null;
  const width = buf.readUInt32BE(16);
  const height = buf.readUInt32BE(20);
  const bitDepth = buf[24];
  const colorType = buf[25];
  if (!width || !height) return null;
  if (width > MAX_PNG_DIMENSION || height > MAX_PNG_DIMENSION || width * height > MAX_PNG_PIXELS) return null;
  return { width, height, bitDepth, colorType };
}

export function validateRepairUpload({ original, png, scale }) {
  const s = Number(scale);
  if (!Number.isInteger(s) || s < 1 || s > MAX_REPAIR_SCALE) {
    return { ok: false, error: `放大倍数必须是 1–${MAX_REPAIR_SCALE} 的整数` };
  }
  if (!original || !png ||
      !Number.isInteger(original.width) || !Number.isInteger(original.height) ||
      !Number.isInteger(png.width) || !Number.isInteger(png.height)) {
    return { ok: false, error: '尺寸信息无效' };
  }
  if (png.width > MAX_PNG_DIMENSION || png.height > MAX_PNG_DIMENSION || png.width * png.height > MAX_PNG_PIXELS) {
    return { ok: false, error: `修复图尺寸超过上限：${png.width}×${png.height}` };
  }
  const expectedW = original.width * s;
  const expectedH = original.height * s;
  if (png.width !== expectedW || png.height !== expectedH) {
    return {
      ok: false,
      error: `尺寸不一致：按 ${s} 倍应为 ${expectedW}×${expectedH}，修复图为 ${png.width}×${png.height}`,
    };
  }
  return { ok: true };
}
