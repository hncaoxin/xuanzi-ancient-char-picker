// 字库修复编辑区八项修复：本地端到端 CDP 实测
// 运行：ADMIN_TOKEN=<token> BASE_URL=http://127.0.0.1:3101 node docs/实测脚本-字库修复编辑区八项修复-2026-12-20-205158.mjs
import process from 'node:process';

const CDP = 'http://127.0.0.1:9333';
const BASE = process.env.BASE_URL || 'http://127.0.0.1:3101';
const TOKEN = process.env.ADMIN_TOKEN;
if (!TOKEN) throw new Error('缺少 ADMIN_TOKEN 环境变量');

const results = [];
const pageErrors = [];
const resourceErrors = [];
function check(name, cond, extra = '') {
  const ok = !!cond;
  results.push({ name, ok, extra });
  console.log(`${ok ? 'PASS' : 'FAIL'} | ${name}${extra ? ' | ' + extra : ''}`);
  return ok;
}

const targets = await (await fetch(CDP + '/json/list')).json();
const page = targets.find(t => t.type === 'page');
if (!page) throw new Error('未找到 CDP page target');
const ws = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject; });

let seq = 0;
const pending = new Map();
ws.onmessage = (evt) => {
  const msg = JSON.parse(evt.data);
  if (msg.method === 'Runtime.exceptionThrown') {
    pageErrors.push(msg.params.exceptionDetails?.exception?.description || msg.params.exceptionDetails?.text || 'Runtime.exceptionThrown');
  }
  if (msg.method === 'Log.entryAdded' && msg.params.entry.level === 'error') {
    resourceErrors.push(msg.params.entry.text);
  }
  if (msg.id && pending.has(msg.id)) {
    const { resolve, reject } = pending.get(msg.id);
    pending.delete(msg.id);
    msg.error ? reject(new Error(JSON.stringify(msg.error))) : resolve(msg.result);
  }
};
function send(method, params = {}) {
  const id = ++seq;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    ws.send(JSON.stringify({ id, method, params }));
  });
}
async function evaluate(expression) {
  const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.text + ' ' + JSON.stringify(r.exceptionDetails.exception?.description || ''));
  return r.result.value;
}
async function waitFor(expression, timeout = 15000) {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    if (await evaluate(expression)) return true;
    await new Promise(r => setTimeout(r, 150));
  }
  return false;
}
const sleep = ms => new Promise(r => setTimeout(r, ms));
const visible = selector => `!!document.querySelector('${selector}') && getComputedStyle(document.querySelector('${selector}')).display !== 'none'`;
const hidden = selector => `!(${visible(selector)})`;
async function clickChip(label) {
  return evaluate(`(() => {
    const b = [...document.querySelectorAll('.rtp-chip')].find(x => x.textContent.includes(${JSON.stringify(label)}));
    if (!b) return false;
    b.click();
    return true;
  })()`);
}
async function clickPaneButton(tool, label) {
  return evaluate(`(() => {
    const pane = document.querySelector('.rtp-pane[data-tool="${tool}"]');
    const b = pane && [...pane.querySelectorAll('button')].find(x => x.textContent.includes(${JSON.stringify(label)}));
    if (!b) return false;
    b.click();
    return true;
  })()`);
}
async function pixelAt(x, y) {
  const raw = await evaluate(`JSON.stringify((() => {
    const c = document.querySelector('canvas');
    const d = c.getContext('2d').getImageData(${x}, ${y}, 1, 1).data;
    return [d[0], d[1], d[2], d[3]];
  })())`);
  return JSON.parse(raw);
}
async function findPixel(predicate) {
  const raw = await evaluate(`JSON.stringify((() => {
    const c = document.querySelector('canvas');
    const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
    for (let y = 6; y < c.height - 6; y++) {
      for (let x = 6; x < c.width - 6; x++) {
        const i = (y * c.width + x) * 4;
        const a = d[i + 3], r = d[i], g = d[i + 1], b = d[i + 2];
        if (${predicate}) return [x, y, r, g, b, a];
      }
    }
    return null;
  })())`);
  return JSON.parse(raw);
}
async function paintAt(x, y) {
  await evaluate(`(() => {
    const c = document.querySelector('canvas');
    const rect = c.getBoundingClientRect();
    const clientX = rect.left + (${x} + 0.5) / c.width * rect.width;
    const clientY = rect.top + (${y} + 0.5) / c.height * rect.height;
    const fire = (type, buttons) => c.dispatchEvent(new PointerEvent(type, {
      bubbles: true, cancelable: true, clientX, clientY, button: 0, buttons,
      pointerId: 1, pointerType: 'mouse', detail: 1,
    }));
    fire('pointerdown', 1);
    fire('pointermove', 1);
    fire('pointerup', 0);
    return true;
  })()`);
  await sleep(120);
}

await send('Page.enable');
await send('Runtime.enable');
await send('Log.enable');
await send('Network.enable');
await send('Security.setIgnoreCertificateErrors', { ignore: true });
await send('Network.setUserAgentOverride', { userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/139.0.0.0 Safari/537.36' });
await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 960, deviceScaleFactor: 1, mobile: false });
await send('Page.navigate', { url: BASE + '/admin/' });
check('本地管理页加载', await waitFor("document.readyState === 'complete' && !!(document.querySelector('.login-card') || document.querySelector('.shell .rail'))", 20000));
await evaluate(`localStorage.setItem('pick_admin_token', ${JSON.stringify(TOKEN)})`);
await send('Page.reload', { ignoreCache: true });
check('登录后后台框架就绪', await waitFor("!!document.querySelector('.shell .rail')", 20000));

await evaluate(`(() => {
  const candidates = [...document.querySelectorAll('.nav-item, .nav-parent-main')].filter(b => b.textContent.includes('字库'));
  const target = candidates.find(b => b.textContent.includes('字库修复')) || candidates[0];
  if (target) target.click();
})()`);
await sleep(200);
await evaluate(`(() => {
  const b = [...document.querySelectorAll('#library-flyout .nav-item')].find(x => x.textContent.includes('字库修复'));
  if (b) b.click();
})()`);
check('进入字库修复页', await waitFor(`${visible('.repair-view')}`, 15000));
check('默认显示编辑修复面板', await evaluate(`${visible('#repair-panel-edit')} && ${hidden('#repair-panel-select')}`));
await evaluate(`document.querySelector('#repair-tabbtn-select').click()`);
await sleep(200);
check('文字选择列表已加载', await waitFor("document.querySelectorAll('.repair-select-panel .glyph-item').length > 0", 20000));
await evaluate(`document.querySelector('.repair-select-panel .glyph-item').click()`);
check('选字后工具面板就绪', await waitFor("!!document.querySelector('.repair-tool-panel') && !!document.querySelector('canvas')", 15000));

// 1. 状态行与 TAB 同一行、行高压缩
const tabRow = JSON.parse(await evaluate(`JSON.stringify((() => {
  const a = document.querySelector('.repair-main-tabs .tabs')?.getBoundingClientRect();
  const b = document.querySelector('.repair-main-tabs .tabs-right')?.getBoundingClientRect();
  const row = document.querySelector('.repair-main-tabs')?.getBoundingClientRect();
  return a && b && row ? { dy: Math.abs(a.top - b.top), rowH: row.height, text: document.querySelector('.tabs-right')?.textContent.trim() } : null;
})())`));
check('修复1 状态与TAB同一行且压缩', !!tabRow && tabRow.dy <= 10 && tabRow.rowH <= 40 && /已同步/.test(tabRow.text || ''), JSON.stringify(tabRow));

// 2. 工具面板脱离可滚动舞台，固定在编辑器内
const panelInfo = JSON.parse(await evaluate(`JSON.stringify((() => {
  const p = document.querySelector('.repair-tool-panel');
  const r = p?.getBoundingClientRect();
  return { outsideStage: !p?.closest('.repair-stage'), inEditor: !!p?.closest('.repair-editor'), top: r?.top || 0, left: r?.left || 0 };
})())`));
await evaluate(`document.querySelector('[aria-label="放大"]').click(); const s = document.querySelector('.repair-stage'); s.scrollTop = 80; s.scrollLeft = 60;`);
await sleep(250);
const panelAfter = JSON.parse(await evaluate(`JSON.stringify((() => {
  const r = document.querySelector('.repair-tool-panel')?.getBoundingClientRect();
  return { top: r?.top || 0, left: r?.left || 0 };
})())`));
const panelDelta = Math.max(Math.abs(panelInfo.top - panelAfter.top), Math.abs(panelInfo.left - panelAfter.left));
check('修复2 工具面板固定不随缩放/滚动移动', panelInfo.outsideStage && panelInfo.inEditor && panelDelta <= 2, `delta=${panelDelta.toFixed(1)}`);

// 7. 七个工具都具备独立入口（可直接操作，不依赖其他工具）
const toolReady = JSON.parse(await evaluate(`JSON.stringify((() => {
  const tools = ['grayscale', 'invert', 'background', 'upscale', 'curve', 'fill', 'erase'];
  const chips = [...document.querySelectorAll('.rtp-chip')];
  return {
    chips: chips.length,
    enabled: chips.every(b => !b.disabled),
    panes: tools.every(t => !!document.querySelector('.rtp-pane[data-tool="' + t + '"]')),
    actions: tools.every(t => !!document.querySelector('.rtp-pane[data-tool="' + t + '"] button')),
  };
})())`));
check('修复7 七工具入口与执行按钮均独立可用', toolReady.chips === 7 && toolReady.enabled && toolReady.panes && toolReady.actions, JSON.stringify(toolReady));

// 3/4. 去背景：透明棋盘 + 主体纯黑
await clickChip('去背景杂点');
await evaluate(`(() => {
  if (!window.__origWorkerPost) window.__origWorkerPost = Worker.prototype.postMessage;
  Worker.prototype.postMessage = function (msg) { window.__lastWorkerPost = msg; return window.__origWorkerPost.call(this, msg); };
  if (!window.__origWorkerAdd) window.__origWorkerAdd = Worker.prototype.addEventListener;
  Worker.prototype.addEventListener = function (type, fn, opts) {
    if (type === 'message') {
      return window.__origWorkerAdd.call(this, type, function (e) {
        window.__lastWorkerResult = e.data;
        return fn.call(this, e);
      }, opts);
    }
    return window.__origWorkerAdd.call(this, type, fn, opts);
  };
  return true;
})()`);
const preBg = await evaluate(`JSON.stringify((() => {
  const wrap = document.querySelector('.repair-canvas-wrap');
  const c = document.querySelector('canvas');
  const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
  let a0 = 0, black = 0, near = 0, bright = 0, other = 0;
  for (let i = 0; i < d.length; i += 4) {
    if (d[i + 3] < 16) { a0++; continue; }
    const l = (d[i] + d[i + 1] + d[i + 2]) / 3;
    if (d[i] === 0 && d[i + 1] === 0 && d[i + 2] === 0) black++;
    else if (l <= 28) near++;
    else if (d[i] >= 232 && d[i + 1] >= 232 && d[i + 2] >= 232) bright++;
    else other++;
  }
  return { cls: wrap?.className, mode: wrap?.dataset.mode, corner: [...d.slice(0, 4)], a0, black, near, bright, other };
})())`);
const bgClick = await clickPaneButton('background', '执行去背景');
const workerPost = await evaluate(`JSON.stringify({ step: window.__lastWorkerPost?.step, options: window.__lastWorkerPost?.options })`);
check('执行去背景步骤', bgClick, `${preBg} post=${workerPost}`);
const bgStatusOk = await waitFor("/纯黑\\s+\\d+\\s+像素/.test(document.querySelector('.repair-status-text')?.textContent || '')", 20000);
const bgStatusText = await evaluate(`document.querySelector('.repair-status-text')?.textContent || ''`);
const workerResult = await evaluate(`JSON.stringify((() => {
  const r = window.__lastWorkerResult;
  if (!r || !r.result || !r.result.imageData) return null;
  const d = r.result.imageData.data;
  let transparent = 0;
  for (let i = 0; i < d.length; i += 4) if (d[i + 3] < 16) transparent++;
  return { type: r.type, stats: r.result.stats, mode: r.result.mode, transparent };
})())`);
check('去背景状态提示', bgStatusOk, `${bgStatusText} result=${workerResult}`);
const bgAudit = JSON.parse(await evaluate(`JSON.stringify((() => {
  const wrap = document.querySelector('.repair-canvas-wrap');
  const c = document.querySelector('canvas');
  const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
  let opaque = 0, transparent = 0, impure = 0;
  for (let i = 0; i < d.length; i += 4) {
    if (d[i + 3] < 8) { transparent++; continue; }
    opaque++;
    if (d[i] !== 0 || d[i + 1] !== 0 || d[i + 2] !== 0) impure++;
  }
  return {
    checker: wrap?.classList.contains('transparent-bg') === true,
    image: getComputedStyle(wrap).backgroundImage,
    opaque, transparent, impure,
  };
})())`));
check('修复3 背景转透明且主体纯黑', bgAudit.transparent > 0 && bgAudit.opaque > 0 && bgAudit.impure === 0, JSON.stringify({ opaque: bgAudit.opaque, transparent: bgAudit.transparent, impure: bgAudit.impure }));
check('修复4 透明底显示棋盘格', bgAudit.checker && bgAudit.image.includes('linear-gradient'), bgAudit.image.slice(0, 60));

// 6. 补笔：独立位图笔刷，在无曲线约束时直接落笔
await clickChip('补笔');
const emptyPixel = await findPixel('a < 8');
if (emptyPixel) {
  await paintAt(emptyPixel[0], emptyPixel[1]);
  const painted = await pixelAt(emptyPixel[0], emptyPixel[1]);
  const brushState = await evaluate(`JSON.stringify({ chip: document.querySelector('.rtp-chip.on')?.textContent.trim(), cursor: document.querySelector('.repair-cursor')?.style.display, status: document.querySelector('.repair-status-text')?.textContent })`);
  check('修复6 补笔独立落笔', painted[3] > 200 && painted[0] === 0 && painted[1] === 0 && painted[2] === 0, `before=${emptyPixel.join(',')} after=${painted.join(',')} state=${brushState}`);
} else {
  check('修复6 补笔独立落笔', false, '未找到透明测试像素');
}

// 7. 擦除：独立位图橡皮，直接把墨迹抹回透明
await clickChip('擦除');
const inkPixel = await findPixel('a > 200 && r === 0 && g === 0 && b === 0');
if (inkPixel) {
  await paintAt(inkPixel[0], inkPixel[1]);
  const erased = await pixelAt(inkPixel[0], inkPixel[1]);
  const eraseState = await evaluate(`JSON.stringify({ chip: document.querySelector('.rtp-chip.on')?.textContent.trim(), cursor: document.querySelector('.repair-cursor')?.style.display, status: document.querySelector('.repair-status-text')?.textContent })`);
  check('修复7 擦除独立落笔', erased[3] < 8, `before=${inkPixel.join(',')} after=${erased.join(',')} state=${eraseState}`);
} else {
  check('修复7 擦除独立落笔', false, '未找到不透明墨迹测试像素');
}
check('补笔/擦除未进入手动画线模式', await evaluate(`!document.querySelector('.rtp-pane[data-tool="fill"] button')?.textContent.includes('画线中') && !document.querySelector('.rtp-pane[data-tool="erase"] button')?.textContent.includes('画线中')`));

  // 5. 放大后自动生成曲线并进入矢量编辑（矢量单一轨制）
  await clickChip('放大');
  const scaleSet = await evaluate(`(() => {
    const s = document.querySelector('.rtp-pane[data-tool="upscale"] select');
    if (!s) return false;
    s.value = '2';
    s.dispatchEvent(new Event('change', { bubbles: true }));
    return true;
  })()`);
  check('设置放大倍数', scaleSet);
  check('执行放大步骤', await clickPaneButton('upscale', '执行放大'));
  check('修复5 放大后自动生成曲线', await waitFor("(()=>{const t=document.querySelector('.repair-status-text')?.textContent||''; const c=document.querySelector('.rtp-info')?.textContent||''; return t.includes('矢量') && c.includes('笔');})()", 20000));
  const exportAfter = await evaluate(`JSON.stringify((() => { const b = [...document.querySelectorAll('.repair-foot-actions button')].find(x => x.textContent.includes('导出矢量SVG')); const c=document.querySelector('.rtp-info')?.textContent||''; return {disabled: !!b && b.disabled === true, curve:c, status: document.querySelector('.repair-status-text')?.textContent||''}; })())`);
  const ex = JSON.parse(exportAfter);
  check('放大后SVG导出可用(矢量已生成)', ex.disabled === false, exportAfter);
  const chipAfterUpscale = await evaluate(`document.querySelector('.rtp-chip.on')?.textContent.trim() || ''`);
  check('修复5 放大后进入矢量编辑状态', (ex.status||'').includes('已自动生成矢量曲线') && ex.disabled === false && (ex.curve||'').includes('/') && chipAfterUpscale.includes('曲线'), `${ex.status} | chip=${chipAfterUpscale} | curve=${ex.curve}`);

  // 矢量单一轨制：放大后位图微调工具禁用
  const bitmapDisabled = JSON.parse(await evaluate(`JSON.stringify((() => {
    const by = (txt) => [...document.querySelectorAll('.rtp-chip')].find(b => b.textContent.includes(txt));
    return { brush: !!by('补笔')?.disabled, eraser: !!by('擦除')?.disabled, grayscale: !!by('灰度')?.disabled, upscale: !!by('放大')?.disabled };
  })())`));
  check('矢量化后位图微调禁用/放大仍可用', bitmapDisabled.brush && bitmapDisabled.eraser && bitmapDisabled.grayscale && bitmapDisabled.upscale === false, JSON.stringify(bitmapDisabled));
// 8. 编辑区上方重复按钮已合并
const dupAudit = JSON.parse(await evaluate(`JSON.stringify((() => {
  const titles = [...document.querySelectorAll('.repair-stage-top [title]')].map(b => b.getAttribute('title'));
  const svgButtons = [...document.querySelectorAll('button')].filter(b => b.textContent.includes('导出矢量SVG'));
  return { dupTitles: titles.filter(t => /对比原图|重新载入当前图片|矢量视图|导出 SVG/.test(t)), exportCount: svgButtons.length };
})())`));
check('修复8 编辑区上方重复按钮已合并', dupAudit.dupTitles.length === 0 && dupAudit.exportCount === 1, JSON.stringify(dupAudit));

const desktopOverflow = await evaluate(`document.documentElement.scrollWidth - document.documentElement.clientWidth`);
check('桌面无横向溢出', desktopOverflow <= 1, `overflow=${desktopOverflow}`);

await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
await sleep(400);
check('移动端工具面板仍可见', await evaluate(`${visible('.repair-tool-panel')}`));
const mobileOverflow = await evaluate(`document.documentElement.scrollWidth - document.documentElement.clientWidth`);
check('移动端无横向溢出', mobileOverflow <= 1, `overflow=${mobileOverflow}`);

check('无致命运行时错误', pageErrors.length === 0, `${pageErrors.slice(0, 3).join(' | ')}（图片资源404=${resourceErrors.length}，不计入致命错误）`);

const failed = results.filter(r => !r.ok);
console.log(`RESULT | pass=${results.length - failed.length} fail=${failed.length}`);
ws.close();
process.exit(failed.length ? 1 : 0);
