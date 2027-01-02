const TOKEN_KEY = 'pick_token';
const ADMIN_TOKEN_KEY = 'pick_admin_token';

export function getToken() { return localStorage.getItem(TOKEN_KEY); }
export function setToken(t) { if (t) localStorage.setItem(TOKEN_KEY, t); else localStorage.removeItem(TOKEN_KEY); }
export function clearToken() { localStorage.removeItem(TOKEN_KEY); }
export function loadToken() { return getToken(); }
export function getAdminToken() { return localStorage.getItem(ADMIN_TOKEN_KEY); }
export function setAdminToken(t) { if (t) localStorage.setItem(ADMIN_TOKEN_KEY, t); else localStorage.removeItem(ADMIN_TOKEN_KEY); }
export function clearAdminToken() { localStorage.removeItem(ADMIN_TOKEN_KEY); }

function handleSessionReplaced(admin, data) {
  const code = data?.code || '';
  if (code !== 'SESSION_REPLACED') return;
  if (admin) {
    clearAdminToken();
    if (location.pathname.startsWith('/admin')) location.reload();
  } else {
    clearToken();
    try { localStorage.removeItem('pick_user'); } catch {}
    if (location.pathname !== '/login') location.assign('/login');
  }
}

async function request(path, { method='GET', body, admin=false, headers:extra } = {}) {
  const token = admin ? getAdminToken() : getToken();
  const headers = { ...(extra||{}) };
  if (body !== undefined) headers['Content-Type'] = headers['Content-Type'] || 'application/json';
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(path, { method, headers, body, cache: 'no-store' });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    handleSessionReplaced(admin, data);
    const err = new Error(data.error || `请求失败(${res.status})`);
    err.response = { status: res.status, data };
    err.code = data?.code;
    throw err;
  }
  return data;
}

// Axios-like shim for existing views/store
function makeClient(admin=false) {
  return {
    get: (path, opts={}) => {
      const q = opts.params ? ('?' + new URLSearchParams(Object.entries(opts.params).filter(([,v])=>v!==''&&v!=null)).toString()) : '';
      return request(path + q, { method:'GET', admin }).then(data => ({ data }));
    },
    post: (path, body) => request(path, { method:'POST', body: JSON.stringify(body ?? {}), admin }).then(data => ({ data })),
    delete: (path) => request(path, { method:'DELETE', admin }).then(data => ({ data })),
  };
}

export const api = makeClient(false);
export const adminClient = makeClient(true);

const _appVersion = (() => {
  try { return (import.meta && import.meta.env && import.meta.env.VITE_APP_VERSION) || (typeof window !== 'undefined' && window.__PICK_APP_VERSION__) || 'web' } catch { return (typeof window !== 'undefined' && window.__PICK_APP_VERSION__) || 'web' }
})()
export const CLIENT_APP = {
  name: 'XuanziWeb',
  version: String(_appVersion).slice(0, 40),
  platform: (() => {
    try { return (navigator.platform || navigator.userAgentData?.platform || 'web').toString().slice(0, 40) } catch { return 'web' }
  })(),
};
function getOrCreateClientId() {
  const k = 'pick_client_id';
  let v = '';
  try { v = localStorage.getItem(k) || ''; } catch {}
  if (!v) {
    v = (globalThis.crypto?.randomUUID ? globalThis.crypto.randomUUID() : ('web-' + Math.random().toString(36).slice(2) + Date.now().toString(36)));
    try { localStorage.setItem(k, v); } catch {}
  }
  return v;
}
async function reportClientPresence(event, { keepalive = false } = {}) {
  const token = getToken();
  if (!token) return;
  const body = JSON.stringify({
    client_id: getOrCreateClientId(),
    app_name: CLIENT_APP.name,
    app_version: CLIENT_APP.version,
    platform: (navigator.platform || navigator.userAgentData?.platform || 'web').toString().slice(0, 40),
    detail: { source: 'web' },
  });
  try {
    await fetch(`/api/client/${event}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body,
      keepalive,
      cache: 'no-store',
    });
  } catch {}
}

let _presenceTimer = null;
let _presenceHandlersBound = false;
let _presenceLast = 0;
function _presenceBoundHeartbeat() {
  const now = Date.now();
  if (now - _presenceLast < 10000) return; // de-dupe
  _presenceLast = now;
  reportClientPresence('heartbeat');
}
function _onPresenceVisibility() {
  if (document.visibilityState === 'hidden') reportClientPresence('heartbeat', { keepalive: true });
  else _presenceBoundHeartbeat();
}
function _onPresencePageHide() {
  reportClientPresence('offline', { keepalive: true });
}

export const clientPresence = {
  start() {
    this.stop();
    reportClientPresence('online');
    _presenceTimer = setInterval(() => {
      if (document.visibilityState === 'hidden') return;
      reportClientPresence('heartbeat');
    }, 45000);
    if (!_presenceHandlersBound) {
      document.addEventListener('visibilitychange', _onPresenceVisibility);
      window.addEventListener('pagehide', _onPresencePageHide);
      _presenceHandlersBound = true;
    }
  },
  stop() {
    if (_presenceTimer) { clearInterval(_presenceTimer); _presenceTimer = null; }
    if (_presenceHandlersBound) {
      document.removeEventListener('visibilitychange', _onPresenceVisibility);
      window.removeEventListener('pagehide', _onPresencePageHide);
      _presenceHandlersBound = false;
    }
  },
  async offline() {
    this.stop();
    await reportClientPresence('offline', { keepalive: true });
  },
};

export const clientApi = {
  latestVersion: async ({ app_name = CLIENT_APP.name, platform = CLIENT_APP.platform, current = CLIENT_APP.version } = {}) => {
    const q = new URLSearchParams({
      app_name: String(app_name || ''),
      platform: String(platform || ''),
      current: String(current || ''),
      client_id: getOrCreateClientId(),
    });
    return request('/api/client/version/latest?' + q.toString(), { method: 'GET', admin: false });
  },
  submitFeedback: async ({ type='feedback', title='', content='', contact='' } = {}) => {
    return request('/api/client/feedback', {
      method: 'POST',
      admin: false,
      body: JSON.stringify({
        client_id: getOrCreateClientId(),
        app_name: CLIENT_APP.name,
        app_version: CLIENT_APP.version,
        platform: CLIENT_APP.platform,
        type, title, content, contact,
      }),
    });
  },
  myFeedback: async ({ page=1, pageSize=20 } = {}) => {
    const q = new URLSearchParams({ page: String(page), pageSize: String(pageSize) });
    return request('/api/client/feedback?' + q.toString(), { method: 'GET', admin: false });
  },
};

export const adminApi = {
  login: (d) => request('/api/admin/login', { method:'POST', body: JSON.stringify(d), admin:false }),
  imgSession: () => request('/api/admin/img-session', { method:'POST', body: JSON.stringify({}), admin:true }),
  filters: () => request('/api/admin/filters', { admin:true }),
  overview: () => request('/api/admin/overview', { admin:true }),
  users: (q='') => request('/api/admin/users' + (q?`?${q}`:''), { admin:true }),
  resetUserPassword: (id, d) => request(`/api/admin/users/${id}/reset-password`, { method:'POST', body: JSON.stringify(d), admin:true }),
  toggleUserDisabled: (id) => request(`/api/admin/users/${id}/toggle-disabled`, { method:'POST', admin:true }),
  activateUser: (id, d={}) => request(`/api/admin/users/${id}/activate`, { method:'POST', body: JSON.stringify(d), admin:true }),
  deleteUser: (id) => request(`/api/admin/users/${id}`, { method:'DELETE', admin:true }),
  selections: (q='') => request('/api/admin/selections' + (q?`?${q}`:''), { admin:true }),
  stats: () => request('/api/admin/stats', { admin:true }),
  analytics: () => request('/api/admin/analytics', { admin:true }),
  quality: (days=30) => request('/api/admin/quality?days=' + encodeURIComponent(days), { admin:true }),
  getConfig: () => request('/api/admin/config', { admin:true }),
  saveConfig: (d) => request('/api/admin/config', { method:'POST', body: JSON.stringify(d), admin:true }),
  audits: (q='') => request('/api/admin/audits' + (q?`?${q}`:''), { admin:true }),
  loginLogs: (q='') => request('/api/admin/login-logs' + (q?`?${q}`:''), { admin:true }),
  clientMap: (mode='all') => request('/api/admin/client-map?mode=' + encodeURIComponent(mode), { admin:true }),
  clientPresence: (q='') => request('/api/admin/client-presence' + (q?`?${q}`:''), { admin:true }),
  exportUrl: (mode='masked') => `/api/admin/export.csv?mode=${encodeURIComponent(mode)}`,
  createExportJob: (d) => request('/api/admin/export-jobs', { method:'POST', body: JSON.stringify(d||{}), admin:true }),
  exportJobs: (q='') => request('/api/admin/export-jobs' + (q?`?${q}`:''), { admin:true }),
  exportJobDownloadUrl: (id) => `/api/admin/export-jobs/${encodeURIComponent(id)}/download`,
  changePassword: (d) => request('/api/admin/change-password', { method:'POST', body: JSON.stringify(d), admin:true }),

  // 图片修复
  images: (q='') => request('/api/admin/images' + (q?`?${q}`:''), { admin:true }),
  imageBlob: async (id, variant='current') => {
    const token = getAdminToken();
    const res = await fetch(`/api/admin/images/${id}/file?variant=${encodeURIComponent(variant)}`, {
      headers: token ? { Authorization: `Bearer ${token}` } : {},
      cache: 'no-store',
    });
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      const err = new Error(data.error || `图片加载失败(${res.status})`);
      err.response = { status: res.status, data };
      throw err;
    }
    return res.blob();
  },
  saveImageRepair: async (id, blob, scale = 1) => {
    const token = getAdminToken();
    const res = await fetch(`/api/admin/images/${id}/repair`, {
      method: 'POST',
      headers: {
        'Content-Type': 'image/png',
        'X-Repair-Scale': String(scale),
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: blob,
      cache: 'no-store',
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const err = new Error(data.error || `保存失败(${res.status})`);
      err.response = { status: res.status, data };
      throw err;
    }
    return data;
  },
  // 矢量修复：SVG 文本与 PNG 分开保存，校验失败只影响矢量，不阻断 PNG 主链路
  saveImageVector: async (id, text, width, height) => {
    const token = getAdminToken();
    const res = await fetch(`/api/admin/images/${id}/vector`, {
      method: 'POST',
      headers: {
        'Content-Type': 'image/svg+xml; charset=utf-8',
        'X-Repair-Width': String(width),
        'X-Repair-Height': String(height),
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: text,
      cache: 'no-store',
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const err = new Error(data.error || `矢量保存失败(${res.status})`);
      err.response = { status: res.status, data };
      throw err;
    }
    return data;
  },
  imageVectorText: async (id) => {
    const token = getAdminToken();
    const res = await fetch(`/api/admin/images/${id}/vector`, {
      headers: token ? { Authorization: `Bearer ${token}` } : {},
      cache: 'no-store',
    });
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      const err = new Error(data.error || `矢量加载失败(${res.status})`);
      err.response = { status: res.status, data };
      throw err;
    }
    return res.text();
  },
  imageVectorUrl: (id) => `/api/admin/images/${id}/vector`,
  restoreImageRepair: (id) => request(`/api/admin/images/${id}/repair`, { method:'DELETE', admin:true }),
  goodLibrary: (q='') => {
    const s = typeof q === 'string' ? q.replace(/^\?/, '') : new URLSearchParams(Object.entries(q).filter(([,v])=>v!==''&&v!=null)).toString();
    return request('/api/admin/good-library' + (s?`?${s}`:''), { admin:true });
  },
  deleteImage: (id) => request(`/api/admin/images/${id}`, { method:'DELETE', admin:true }),
  enableImage: (id) => request(`/api/admin/images/${id}/enable`, { method:'POST', admin:true }),
  logout: () => request('/api/admin/logout', { method:'POST', admin:true }),
  clientReleases: (q='') => request('/api/admin/client-releases' + (q?`?${q}`:''), { admin:true }),
  createClientRelease: (d) => request('/api/admin/client-releases', { method:'POST', body: JSON.stringify(d), admin:true }),
  toggleClientRelease: (id) => request(`/api/admin/client-releases/${id}/toggle`, { method:'POST', admin:true }),
  clientFeedback: (q='') => request('/api/admin/client-feedback' + (q?`?${q}`:''), { admin:true }),
  updateClientFeedbackStatus: (id, d) => request(`/api/admin/client-feedback/${id}/status`, { method:'POST', body: JSON.stringify(d), admin:true }),
};
