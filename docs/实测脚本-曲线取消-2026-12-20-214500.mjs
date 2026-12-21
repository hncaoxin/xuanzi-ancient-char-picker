// 曲线取消：本地/生产端到端 CDP 实测
// 运行：ADMIN_TOKEN=<token> BASE_URL=http://127.0.0.1:3101 node docs/实测脚本-曲线取消-2026-12-20-214500.mjs
import process from 'node:process';

const CDP = 'http://127.0.0.1:9333';
const BASE = process.env.BASE_URL || 'http://127.0.0.1:3101';
const TOKEN = process.env.ADMIN_TOKEN;
if (!TOKEN) throw new Error('缺少 ADMIN_TOKEN 环境变量');

const results = [];
const pageErrors = [];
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
async function clickChip(label) {
  return evaluate(`(() => {
    const b = [...document.querySelectorAll('.rtp-chip')].find(x => x.textContent.includes(${JSON.stringify(label)}));
    if (!b) return false;
    b.click();
    return true;
  })()`);
}
async function clickCurveButton(label) {
  return evaluate(`(() => {
    const pane = document.querySelector('.rtp-pane[data-tool="curve"]');
    const b = pane && [...pane.querySelectorAll('button')].find(x => x.textContent.includes(${JSON.stringify(label)}));
    if (!b) return false;
    b.click();
    return true;
  })()`);
}
async function curveState() {
  const raw = await evaluate(`JSON.stringify((() => {
    const pane = document.querySelector('.rtp-pane[data-tool="curve"]');
    const exportBtn = [...document.querySelectorAll('.repair-foot-actions button')].find(x => x.textContent.includes('导出矢量SVG'));
    const vectorTab = [...document.querySelectorAll('.repair-stage-tab')].find(x => x.textContent.includes('矢量编辑'));
    const buttons = pane ? [...pane.querySelectorAll('button')].map(b => b.textContent.trim()) : [];
    return {
      summary: pane?.querySelector('.rtp-info')?.textContent.trim(),
      status: document.querySelector('.repair-status-text')?.textContent.trim(),
      exportDisabled: exportBtn?.disabled,
      vectorTabDisabled: vectorTab?.disabled,
      buttons,
    };
  })())`);
  return JSON.parse(raw);
}
async function startDraft() {
  return evaluate(`(() => {
    const c = document.querySelector('canvas');
    const rect = c.getBoundingClientRect();
    const clientX = rect.left + rect.width * 0.5;
    const clientY = rect.top + rect.height * 0.5;
    const fire = (type, buttons) => c.dispatchEvent(new PointerEvent(type, {
      bubbles: true, cancelable: true, clientX, clientY, button: 0, buttons,
      pointerId: 1, pointerType: 'mouse', detail: 1,
    }));
    fire('pointerdown', 1);
    fire('pointermove', 1);
    fire('pointerup', 0);
    return true;
  })()`);
}

await send('Page.enable');
await send('Runtime.enable');
await send('Security.setIgnoreCertificateErrors', { ignore: true });
await send('Network.setUserAgentOverride', { userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/139.0.0.0 Safari/537.36' });
await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 960, deviceScaleFactor: 1, mobile: false });
await send('Page.navigate', { url: BASE + '/admin/' });
check('管理页加载', await waitFor("document.readyState === 'complete' && !!(document.querySelector('.login-card') || document.querySelector('.shell .rail'))", 20000));
await evaluate(`localStorage.setItem('pick_admin_token', ${JSON.stringify(TOKEN)})`);
await send('Page.reload', { ignoreCache: true });
check('后台框架就绪', await waitFor("!!document.querySelector('.shell .rail')", 20000));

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
await evaluate(`document.querySelector('#repair-tabbtn-select').click()`);
check('文字选择列表加载', await waitFor("document.querySelectorAll('.repair-select-panel .glyph-item').length > 0", 20000));
await evaluate(`document.querySelector('.repair-select-panel .glyph-item').click()`);
check('曲线工具就绪', await waitFor("!!document.querySelector('.repair-tool-panel') && !!document.querySelector('canvas')", 15000));
await clickChip('曲线');
await sleep(150);

check('生成曲线', await clickCurveButton('生成曲线'));
check('生成后 SVG 可用', await waitFor(`(() => { const b = [...document.querySelectorAll('.repair-foot-actions button')].find(x => x.textContent.includes('导出矢量SVG')); return !!b && !b.disabled; })()`, 15000));

const before = await curveState();
check('发现“取消曲线”入口', !!before.buttons.find(b => b.includes('取消曲线')), JSON.stringify(before));
check('点击“取消曲线”', await clickCurveButton('取消曲线'));
const after = await waitFor(`(document.querySelector('.repair-status-text')?.textContent || '').includes('已取消曲线')`, 8000);
const state = await curveState();
check('取消后状态提示', after, state.status);
check('取消后无曲线', state.summary === '无曲线', state.summary);
check('取消后 SVG 导出禁用', state.exportDisabled === true, `disabled=${state.exportDisabled}`);
check('取消后矢量视图禁用', state.vectorTabDisabled === true, `disabled=${state.vectorTabDisabled}`);
check('取消后退出画线/加点模式', state.buttons.some(b => b === '手动画线') && state.buttons.some(b => b === '加点'), JSON.stringify(state.buttons));

// 再验证：未提交的手动画线草稿也能取消
check('重新生成曲线', await clickCurveButton('生成曲线'));
await clickCurveButton('手动画线');
await startDraft();
const draftBefore = await curveState();
check('进入手动画线模式', draftBefore.buttons.some(b => b.includes('画线中')), JSON.stringify(draftBefore.buttons));
check('取消手动画线', await clickCurveButton('取消曲线'));
const draftAfter = await curveState();
check('取消后退出画线模式', draftAfter.buttons.some(b => b === '手动画线'), JSON.stringify(draftAfter.buttons));
check('取消后无曲线（草稿）', draftAfter.summary === '无曲线', draftAfter.summary);
check('无致命运行时错误', pageErrors.length === 0, `${pageErrors.slice(0, 3).join(' | ')}`);

const failed = results.filter(r => !r.ok);
console.log(`RESULT | pass=${results.length - failed.length} fail=${failed.length}`);
ws.close();
process.exit(failed.length ? 1 : 0);
