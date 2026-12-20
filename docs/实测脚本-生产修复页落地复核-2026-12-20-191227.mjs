// 生产字库修复静态页落地复核（CDP）
// 运行：node docs\实测脚本-生产修复页落地复核-2026-12-20-191227.mjs
import process from 'node:process';

const CDP = 'http://127.0.0.1:9333';
const BASE = 'https://113.250.185.135:3000';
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
  if (msg.method === 'Log.entryAdded' && msg.params.entry.level === 'error') {
    pageErrors.push(msg.params.entry.text);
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

async function gotoRepair() {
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
  return waitFor("!!document.querySelector('.repair-view') && getComputedStyle(document.querySelector('.repair-view')).display !== 'none'");
}
async function openFirstGlyph() {
  check('字迹列表已加载', await waitFor("document.querySelectorAll('.repair-item').length > 0", 20000));
  await evaluate("document.querySelector('.repair-item').click()");
  await waitFor("!!document.querySelector('.repair-tool-panel')", 12000);
  await sleep(300);
}

await send('Page.enable');
await send('Network.enable');
await send('Network.setCacheDisabled', { cacheDisabled: true });
await send('Network.setUserAgentOverride', { userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/139.0.0.0 Safari/537.36' });
await send('Security.enable');
await send('Security.setIgnoreCertificateErrors', { ignore: true });
await send('Runtime.enable');
await send('Log.enable');
await send('DOM.enable');
await send('CSS.enable');
await send('Emulation.setDeviceMetricsOverride', { width: 1366, height: 900, deviceScaleFactor: 1, mobile: false });
await send('Emulation.setTouchEmulationEnabled', { enabled: false });
await send('Page.navigate', { url: BASE + '/admin/' });
check('后台页面加载', await waitFor("document.readyState === 'complete' && (!!document.querySelector('.login-card') || !!document.querySelector('.shell .rail'))"));

const needLogin = await evaluate("!!document.querySelector('.login-card')");
if (needLogin) {
  await evaluate(`(() => { localStorage.setItem('pick_admin_token', ${JSON.stringify(TOKEN)}); })()`);
  await send('Page.reload', { ignoreCache: true });
}
check('管理员会话进入后台', await waitFor("!!document.querySelector('.shell .rail')", 20000));
check('跳转字库修复页', await gotoRepair());
await openFirstGlyph();

const desktop = await evaluate(`(() => {
  const panel = document.querySelector('.repair-tool-panel');
  const stage = document.querySelector('.repair-stage');
  const top = document.querySelector('.repair-stage-top');
  const foot = document.querySelector('.repair-foot');
  const tabs = document.querySelector('.repair-stage-tabs');
  const controls = document.querySelector('.repair-stage-controls');
  const pr = panel.getBoundingClientRect(), sr = stage.getBoundingClientRect();
  const tr = tabs.getBoundingClientRect(), cr = controls.getBoundingClientRect();
  const chips = [...document.querySelectorAll('.rtp-chip')];
  const visiblePanes = [...document.querySelectorAll('.rtp-pane')].filter(p => getComputedStyle(p).display !== 'none');
  return {
    panelWidth: Math.round(pr.width), panelPosition: getComputedStyle(panel).position,
    panelInStage: pr.left >= sr.left - 1 && pr.right <= sr.right + 1 && pr.top >= sr.top - 1 && pr.bottom <= sr.bottom + 1,
    chipCount: chips.length, paneCount: document.querySelectorAll('.rtp-pane').length, visiblePanes: visiblePanes.length,
    paneName: visiblePanes[0]?.dataset.tool || '',
    topHeight: Math.round(top.getBoundingClientRect().height), topOverflowX: getComputedStyle(top).overflowX,
    tabsControlsSameRow: Math.abs(tr.top - cr.top) < 24,
    footHeight: Math.round(foot.getBoundingClientRect().height), footOverflowX: getComputedStyle(foot).overflowX,
    footText: foot.textContent.replace(/\s+/g, ' ').trim().slice(0, 160),
    saveBtn: !!foot.querySelector('.btn-primary'),
    svgBtn: !!foot.querySelector('.btn-quiet'),
    pageOverflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
  };
})()`);
check('工具面板桌面宽度 228px', desktop.panelWidth === 228, String(desktop.panelWidth));
check('工具面板绝对定位且在画布舞台内', desktop.panelPosition === 'absolute' && desktop.panelInStage, JSON.stringify(desktop));
check('7 工具芯片与 7 详情区完整', desktop.chipCount === 7 && desktop.paneCount === 7, `${desktop.chipCount}/${desktop.paneCount}`);
check('默认仅显示 1 个详情区', desktop.visiblePanes === 1, desktop.paneName);
check('顶部控制同行且允许横向滚动', desktop.tabsControlsSameRow && desktop.topHeight >= 48 && desktop.topHeight <= 64 && desktop.topOverflowX === 'auto', JSON.stringify({ h: desktop.topHeight, o: desktop.topOverflowX }));
check('底部信息栏单行且含保存/SVG', desktop.footHeight === 48 && desktop.footOverflowX === 'auto' && desktop.saveBtn && desktop.svgBtn, JSON.stringify({ h: desktop.footHeight, o: desktop.footOverflowX }));
check('桌面页面无横向溢出', desktop.pageOverflow <= 1, String(desktop.pageOverflow));

for (const [label, key] of [['灰度','grayscale'],['反相','invert'],['去背景杂点','background'],['放大','upscale'],['曲线','curve'],['补笔','fill'],['擦除','erase']]) {
  await evaluate(`(() => { const chip=[...document.querySelectorAll('.rtp-chip')].find(b=>b.textContent.includes(${JSON.stringify(label)})); if(chip) chip.click(); })()`);
  await sleep(120);
  const ok = await evaluate(`(() => { const chip=[...document.querySelectorAll('.rtp-chip')].find(b=>b.textContent.includes(${JSON.stringify(label)})); const visible=[...document.querySelectorAll('.rtp-pane')].filter(p=>getComputedStyle(p).display!=='none'); return !!chip && chip.classList.contains('on') && visible.length===1 && visible[0].dataset.tool===${JSON.stringify(key)}; })()`);
  check(`切换到${label}详情区`, ok, key);
}

await evaluate("document.querySelector('.rtp-toggle').click()"); await sleep(100);
check('工具面板可折叠', await evaluate("getComputedStyle(document.querySelector('.rtp-body')).display === 'none' && document.querySelector('.rtp-toggle').getAttribute('aria-expanded') === 'false'"));
await evaluate("document.querySelector('.rtp-toggle').click()"); await sleep(100);
check('工具面板可展开', await evaluate("getComputedStyle(document.querySelector('.rtp-body')).display !== 'none' && document.querySelector('.rtp-toggle').getAttribute('aria-expanded') === 'true'"));

const dragBefore = await evaluate(`(() => { const head=document.querySelector('.rtp-head'); const r=head.getBoundingClientRect(); window.__rtpDrag={x:r.left+r.width/2,y:r.top+r.height/2}; const b=document.querySelector('.repair-tool-panel').getBoundingClientRect(); return {left:b.left,top:b.top}; })()`);
for (const [type, dx, dy] of [['pointerdown',0,0],['pointermove',-40,24],['pointerup',-40,24]]) {
  await evaluate(`(() => { const head=document.querySelector('.rtp-head'); const d=window.__rtpDrag; head.dispatchEvent(new PointerEvent(${JSON.stringify(type)}, {bubbles:true,button:0,pointerId:1,clientX:d.x+${dx},clientY:d.y+${dy}})); })()`);
  await sleep(80);
}
const dragged = await evaluate(`(() => { const panel=document.querySelector('.repair-tool-panel'); const b=panel.getBoundingClientRect(); return {leftStyle:panel.style.left, dx:Math.round(b.left-${dragBefore.left}), dy:Math.round(b.top-${dragBefore.top})}; })()`);
check('工具面板可拖动', dragged.dx <= -30 && dragged.dy >= 15 && dragged.leftStyle.endsWith('px'), JSON.stringify(dragged));

const controlsOk = await evaluate(`(() => { const text=t=>[...document.querySelectorAll('.repair-stage-controls button')].find(b=>b.textContent.includes(t)||b.getAttribute('aria-label')?.includes(t)||b.title.includes(t)); const zoomVal=document.querySelector('.repair-zoom-val'); const before=zoomVal.textContent; [...document.querySelectorAll('.repair-stage-controls button')].find(b=>b.getAttribute('aria-label')==='放大').click(); return {hasOneClick:!!text('一键'),hasCompare:!!text('对比原图'),hasReload:!!text('重载图片'),hasUndo:!!text('撤销'),hasRedo:!!text('重做'),hasSvg:!!text('导出'),before,zoomChanged:zoomVal.textContent!==before}; })()`);
await sleep(150);
const zoomAfter = await evaluate("document.querySelector('.repair-zoom-val')?.textContent || ''");
check('一键/对比/重载/撤销/重做/SVG入口保留', controlsOk.hasOneClick && controlsOk.hasCompare && controlsOk.hasReload && controlsOk.hasUndo && controlsOk.hasRedo && controlsOk.hasSvg, JSON.stringify(controlsOk));
check('缩放控制生效', controlsOk.zoomChanged || (zoomAfter && zoomAfter !== controlsOk.before), `${controlsOk.before} -> ${zoomAfter}`);

await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
await send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 1 });
await send('Page.reload', { ignoreCache: true });
check('移动端页面重载', await waitFor("!!document.querySelector('.shell')", 20000));
check('移动端跳转字库修复页', await gotoRepair());
await openFirstGlyph();
const mobile = await evaluate(`(() => { const panel=document.querySelector('.repair-tool-panel'); const stage=document.querySelector('.repair-stage'); const top=document.querySelector('.repair-stage-top'); const foot=document.querySelector('.repair-foot'); const pr=panel.getBoundingClientRect(), sr=stage.getBoundingClientRect(); return {panelWidth:Math.round(pr.width),stageWidth:Math.round(sr.width),panelBottom:Math.round(sr.bottom-pr.bottom),panelLeft:Math.round(pr.left-sr.left),panelRight:Math.round(sr.right-pr.right),panelInStageBottom:pr.bottom<=sr.bottom+2&&pr.top>sr.top,chipCount:document.querySelectorAll('.rtp-chip').length,topOverflowX:getComputedStyle(top).overflowX,footOverflowX:getComputedStyle(foot).overflowX,pageOverflow:document.documentElement.scrollWidth-document.documentElement.clientWidth}; })()`);
check('移动端面板底部全宽', mobile.panelWidth >= mobile.stageWidth - 32 && mobile.panelBottom <= 14 && mobile.panelInStageBottom, JSON.stringify(mobile));
check('移动端 7 工具完整', mobile.chipCount === 7, String(mobile.chipCount));
check('移动端顶部/底部仅内部滚动', mobile.topOverflowX === 'auto' && mobile.footOverflowX === 'auto', `${mobile.topOverflowX}/${mobile.footOverflowX}`);
check('移动端页面无横向溢出', mobile.pageOverflow <= 1, String(mobile.pageOverflow));

const fatalErrors = pageErrors.filter(e => !String(e).includes('favicon.ico') && !String(e).includes('Password forms should have'));
check('页面无致命运行时错误', fatalErrors.length === 0, fatalErrors.slice(0, 3).join(' | ') || (pageErrors.length ? '仅 favicon/可访问性建议' : ''));
ws.close();
const failed = results.filter(r => !r.ok);
console.log(`\n合计：${results.length} 项，通过 ${results.length - failed.length}，失败 ${failed.length}`);
process.exit(failed.length ? 1 : 0);
