import semver from 'semver';

export function normalizeVersion(v) {
  const raw = String(v ?? '').trim();
  if (!raw) return '';
  const cleaned = semver.clean(raw, { loose: true }) || (semver.valid(raw, { loose: true }) ? raw : '');
  return cleaned ? semver.valid(cleaned, { loose: true }) || '' : '';
}

export function isPrerelease(v) {
  const n = normalizeVersion(v) || String(v ?? '').trim();
  const p = semver.prerelease(n, { loose: true });
  return Array.isArray(p) && p.length > 0;
}

export function cmpVersion(a, b) {
  const aa = normalizeVersion(a);
  const bb = normalizeVersion(b);
  if (aa && bb) return semver.compare(aa, bb);
  // Fallback for legacy non-semver values: numeric-aware compare, build metadata ignored.
  const norm = (v) => String(v ?? '').trim().replace(/^v/i, '').split('+')[0];
  const pa = norm(a).split(/[.-]/).filter(Boolean);
  const pb = norm(b).split(/[.-]/).filter(Boolean);
  const n = Math.max(pa.length, pb.length);
  for (let i = 0; i < n; i++) {
    const xa = pa[i]; const xb = pb[i];
    if (xa === undefined) return -1;
    if (xb === undefined) return 1;
    const na = /^\d+$/.test(xa) ? Number(xa) : NaN;
    const nb = /^\d+$/.test(xb) ? Number(xb) : NaN;
    if (Number.isFinite(na) && Number.isFinite(nb)) { if (na !== nb) return na > nb ? 1 : -1; continue; }
    if (xa !== xb) return xa > xb ? 1 : -1;
  }
  return 0;
}
