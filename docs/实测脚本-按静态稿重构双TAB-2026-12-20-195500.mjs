// 按静态稿重构字库修复双 TAB：本地端到端 CDP 实测
// 运行：ADMIN_TOKEN=<token> node docs/实测脚本-按静态稿重构双TAB-2026-12-20-195500.mjs
import process from 'node:process';

const CDP = 'http://127.0.0.1:9333';
const BASE = process.env.BASE_URL || 'http://127.0.0.1:3100';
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
check('进入字库修复页', await waitFor("!!document.querySelector('.repair-view') && getComputedStyle(document.querySelector('.repair-view')).display !== 'none'", 15000));

const tabTexts = await evaluate(`JSON.stringify([...document.querySelectorAll('.repair-main-tabs .tab-btn')].map(b => b.textContent.replace(/\\s+/g, ' ').trim()))`);
check('顶层双 TAB 文案', /文字选择/.test(tabTexts) && /编辑修复/.test(tabTexts), tabTexts);
check('默认激活编辑修复', await evaluate(`document.querySelector('#repair-tabbtn-edit')?.classList.contains('is-active') === true`));
check('默认显示编辑面板', await evaluate(`${visible('#repair-panel-edit')} && ${hidden('#repair-panel-select')}`));

await evaluate(`document.querySelector('#repair-tabbtn-select').click()`);
await sleep(250);
check('切换到文字选择 TAB', await evaluate(`${visible('#repair-panel-select')} && ${hidden('#repair-panel-edit')}`));
const filterLabels = await evaluate(`JSON.stringify([...document.querySelectorAll('.repair-select-panel .filter-label')].map(x => x.textContent.trim()))`);
check('筛选区含范围/状态/检索/书体', ['范围', '状态', '检索', '书体'].every(x => filterLabels.includes(x)), filterLabels);
check('文字选择列表已加载', await waitFor("document.querySelectorAll('.repair-select-panel .glyph-item').length > 0", 20000));
const listInfo = await evaluate(`JSON.stringify({
  first: document.querySelector('.repair-select-panel .glyph-item')?.textContent.replace(/\\s+/g, ' ').trim().slice(0, 80) || '',
  pager: document.querySelector('.repair-select-panel .pager-num')?.textContent.trim() || '',
  stats: document.querySelector('.repair-select-panel .filter-stats')?.textContent.replace(/\\s+/g, ' ').trim() || ''
})`);
check('列表/分页/统计可见', JSON.parse(listInfo).first.length > 0 && JSON.parse(listInfo).pager.includes('/') && /当前筛选/.test(JSON.parse(listInfo).stats), listInfo);

await evaluate(`(() => {
  const b = [...document.querySelectorAll('.repair-select-panel .seg-btn')].find(x => x.textContent.trim() === '待修复');
  if (b) b.click();
})()`);
check('状态筛选按钮生效', await waitFor(`[...document.querySelectorAll('.repair-select-panel .seg-btn')].some(b => b.textContent.trim() === '待修复' && b.classList.contains('is-active'))`, 12000));
await sleep(300);

await evaluate(`document.querySelector('.repair-select-panel .glyph-item').click()`);
check('选字后自动进入编辑修复 TAB', await waitFor(`${visible('#repair-panel-edit')} && ${hidden('#repair-panel-select')}`, 15000));
check('修复工具面板就绪', await waitFor("!!document.querySelector('.repair-tool-panel')", 12000));
const chips = await evaluate(`JSON.stringify([...document.querySelectorAll('.rtp-chip')].map(b => b.textContent.replace(/\\s+/g, ' ').trim()))`);
check('七个工具芯片完整', ['灰度', '反相', '去背景杂点', '放大', '曲线', '补笔', '擦除'].every(x => /[^0-9]*/.test(chips) && chips.includes(x)), chips);
const stageTabs = await evaluate(`JSON.stringify([...document.querySelectorAll('.repair-stage-tab')].map(b => b.textContent.trim()))`);
check('编辑舞台三个视图入口', ['位图编辑', '矢量叠加', '原图对比'].every(x => stageTabs.includes(x)), stageTabs);
check('底部信息栏存在', await evaluate(`${visible('.repair-foot')}`));
check('导出矢量SVG入口存在', await evaluate(`[...document.querySelectorAll('.repair-foot-actions button')].some(b => b.textContent.includes('导出矢量SVG'))`));

await evaluate(`document.querySelector('.rtp-toggle').click()`);
await sleep(200);
check('工具面板可收起', await evaluate(`document.querySelector('.repair-tool-panel')?.classList.contains('is-collapsed') === true`));
await evaluate(`document.querySelector('.rtp-toggle').click()`);
await sleep(200);
check('工具面板可展开', await evaluate(`document.querySelector('.repair-tool-panel')?.classList.contains('is-collapsed') === false`));
await evaluate(`document.querySelector('[aria-label="放大"]').click()`);
await sleep(200);
check('缩放按钮可用', await evaluate(`!!document.querySelector('.repair-zoom-val')`));

const desktopOverflow = await evaluate(`document.documentElement.scrollWidth - document.documentElement.clientWidth`);
check('桌面无横向溢出', desktopOverflow <= 1, `overflow=${desktopOverflow}`);

await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
await sleep(400);
check('移动端双 TAB 仍可见', await evaluate(`${visible('.repair-main-tabs .tabs')}`));
const mobileOverflow = await evaluate(`document.documentElement.scrollWidth - document.documentElement.clientWidth`);
check('移动端无横向溢出', mobileOverflow <= 1, `overflow=${mobileOverflow}`);

check('无致命运行时错误', pageErrors.length === 0, `${pageErrors.slice(0, 3).join(' | ')}（本地区图片资源 404=${resourceErrors.length}，不计入致命错误）`);

const failed = results.filter(r => !r.ok);
console.log(`RESULT | pass=${results.length - failed.length} fail=${failed.length}`);
ws.close();
process.exit(failed.length ? 1 : 0);
