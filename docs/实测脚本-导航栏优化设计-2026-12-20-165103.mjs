// 管理后台导航栏优化设计端到端实测（CDP）
// 前置：本地服务 PORT=3101 NODE_ENV=test node server/src/index.js；Chrome --remote-debugging-port=9333
import process from 'node:process';

const CDP = 'http://127.0.0.1:9333';
const BASE = 'http://127.0.0.1:3101';
const results = [];
function check(name, cond, extra = '') {
  const ok = !!cond;
  results.push({ name, ok, extra });
  console.log(`${ok ? 'PASS' : 'FAIL'} | ${name}${extra ? ' | ' + extra : ''}`);
  return ok;
}

const version = await (await fetch(CDP + '/json/version')).json();
const targets = await (await fetch(CDP + '/json/list')).json();
const page = targets.find(t => t.type === 'page');
if (!page) throw new Error('未找到 CDP page target');
const ws = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject; });

let seq = 0;
const pending = new Map();
ws.onmessage = (evt) => {
  const msg = JSON.parse(evt.data);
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
async function waitFor(expression, timeout = 8000) {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    if (await evaluate(expression)) return true;
    await new Promise(r => setTimeout(r, 100));
  }
  return false;
}
const sleep = ms => new Promise(r => setTimeout(r, ms));

await send('Page.enable');
await send('Network.enable');
await send('Network.setCacheDisabled', { cacheDisabled: true });
await send('Runtime.enable');
await send('Emulation.setDeviceMetricsOverride', { width: 1366, height: 900, deviceScaleFactor: 1, mobile: false });
await send('Page.navigate', { url: BASE + '/admin/' });
check('后台页面加载', await waitFor("document.readyState === 'complete' && (!!document.querySelector('.login-card') || !!document.querySelector('.shell .rail'))"));

// 登录（NODE_ENV=test 下未加载 server/.env，使用默认管理员口令 admin123456）；已保留会话则跳过
if (await evaluate("!!document.querySelector('.login-card')")) {
  await evaluate(`(() => {
    const set = (sel, value) => { const el = document.querySelector(sel); const d = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value'); d.set.call(el, value); el.dispatchEvent(new Event('input', { bubbles: true })); };
    set('input[name="username"]', 'admin');
    set('input[name="password"]', 'admin123456');
    document.querySelector('form.login-card button[type="submit"]').click();
  })()`);
}
check('管理员登录成功', await waitFor("!!document.querySelector('.shell .rail')", 12000));
if (await evaluate("document.querySelector('.shell').classList.contains('rail-collapsed')")) {
  await evaluate("document.querySelector('.rail-collapse').click()");
  await sleep(250);
}

// ---- 桌面展开态 ----
const expanded = await evaluate(`(() => {
  const rail = document.querySelector('.rail');
  const shell = document.querySelector('.shell');
  const cs = getComputedStyle(rail);
  const root = getComputedStyle(document.querySelector('.admin-root'));
  const item = document.querySelector('.nav-item');
  const navList = document.querySelector('.nav-list');
  const group = document.querySelector('.group-toggle');
  const note = document.querySelector('.group-note');
  const active = document.querySelector('.nav-item.is-active');
  return {
    railWidth: cs.width,
    grid: getComputedStyle(shell).gridTemplateColumns,
    railVar: root.getPropertyValue('--rail-w').trim(),
    collapsedVar: root.getPropertyValue('--rail-w-collapsed').trim(),
    itemPadding: getComputedStyle(item).padding,
    itemRadius: getComputedStyle(item).borderRadius,
    navGap: getComputedStyle(navList).gap,
    groupFont: getComputedStyle(group).fontSize,
    groupColor: getComputedStyle(group).color,
    noteColor: getComputedStyle(note).color,
    activeBg: getComputedStyle(active).backgroundColor,
    activeWeight: getComputedStyle(active).fontWeight,
    fabShown: getComputedStyle(document.querySelector('.rail-fab')).display,
  };
})()`);
check('展开态 rail=256px', expanded.railWidth === '256px', expanded.railWidth);
check('展开态栅格 256px 起始', expanded.grid.startsWith('256px'), expanded.grid);
check('标尺变量 256/72', expanded.railVar === '256px' && expanded.collapsedVar === '72px', `${expanded.railVar}/${expanded.collapsedVar}`);
check('导航条目间距 4px 与半径 8px', expanded.navGap === '4px' && expanded.itemRadius === '8px', `${expanded.navGap}/${expanded.itemRadius}`);
check('分组标题 12px 且颜色提升为 ink-2', expanded.groupFont === '12px' && expanded.groupColor === expanded.noteColor, `${expanded.groupFont}/${expanded.groupColor}`);
check('激活态使用 accent-soft 背景', expanded.activeBg.includes('244, 232, 227'), expanded.activeBg);
check('桌面无浮动导航按钮', expanded.fabShown === 'none', expanded.fabShown);

// ---- 桌面折叠态 ----
await evaluate("document.querySelector('.rail-collapse').click()");
await sleep(300);
const collapsed = await evaluate(`(() => {
  const shell = document.querySelector('.shell');
  const cs = getComputedStyle(document.querySelector('.rail'));
  const item = document.querySelector('.nav-item');
  const actions = document.querySelector('.rail-actions');
  const menu = document.querySelector('.menu.rail-menu-inline');
  return {
    collapsed: shell.classList.contains('rail-collapsed'),
    railWidth: cs.width,
    itemWidth: getComputedStyle(item).width,
    itemHeight: getComputedStyle(item).minHeight,
    navTextDisplay: getComputedStyle(document.querySelector('.nav-text')).display,
    actionsDirection: getComputedStyle(actions).flexDirection,
    headPadding: getComputedStyle(document.querySelector('.rail-head')).padding,
  };
})()`);
check('折叠态 class 生效', collapsed.collapsed);
check('折叠态 rail=72px', collapsed.railWidth === '72px', collapsed.railWidth);
check('折叠态图标命中区 48px', collapsed.itemWidth === '48px' && collapsed.itemHeight === '48px', `${collapsed.itemWidth}/${collapsed.itemHeight}`);
check('折叠态文案隐藏', collapsed.navTextDisplay === 'none', collapsed.navTextDisplay);
check('折叠态快捷操作纵向排列', collapsed.actionsDirection === 'column', collapsed.actionsDirection);

// 字库 flyout
await evaluate("document.querySelector('.nav-parent-main').click()");
check('折叠态字库 flyout 弹出', await waitFor("!!document.querySelector('#library-flyout') && getComputedStyle(document.querySelector('#library-flyout')).display !== 'none'"));
const flyout = await evaluate(`(() => {
  const f = document.querySelector('#library-flyout');
  const t = document.querySelector('.library-flyout-title');
  const item = f.querySelector('.nav-item');
  return { radius: getComputedStyle(f).borderRadius, titleFont: getComputedStyle(t).fontSize, itemHeight: getComputedStyle(item).minHeight, bg: getComputedStyle(f).backgroundColor };
})()`);
check('flyout 圆角 12px / 标题 12px / 条目 40px', flyout.radius === '12px' && flyout.titleFont === '12px' && flyout.itemHeight === '40px', JSON.stringify(flyout));
await evaluate(`[...document.querySelectorAll('#library-flyout .nav-item')].find(b => b.textContent.includes('字库修复')).click()`);
check('flyout 跳转字库修复并关闭', await waitFor("[...document.querySelectorAll('.nav-item.is-active')].some(b => b.textContent.includes('字库修复')) && !document.querySelector('#library-flyout')"));

// 导出菜单
await evaluate(`[...document.querySelectorAll('.nav-item')].find(b => b.textContent.includes('导出选票')).click()`);
check('折叠态导出菜单可见', await waitFor("!!document.querySelector('.menu.rail-menu-inline') && [...document.querySelectorAll('.menu.rail-menu-inline button')].length === 2"));
const exportMenu = await evaluate("(() => { const m = document.querySelector('.menu.rail-menu-inline'); return { radius: getComputedStyle(m).borderRadius, left: getComputedStyle(m).left, shadow: getComputedStyle(m).boxShadow }; })()");
check('导出菜单圆角 12px 且位于 rail 右侧', exportMenu.radius === '12px' && exportMenu.left === '64px', JSON.stringify(exportMenu));
await evaluate(`[...document.querySelectorAll('.nav-item')].find(b => b.textContent.includes('导出选票')).click()`);

// 恢复展开态并切换页面
await evaluate("document.querySelector('.rail-collapse').click()");
await sleep(250);
check('恢复展开态', await evaluate("!document.querySelector('.shell').classList.contains('rail-collapsed') && getComputedStyle(document.querySelector('.rail')).width === '256px'"));
await evaluate(`[...document.querySelectorAll('.nav-item')].find(b => b.textContent.includes('统计分析')).click()`);
check('展开态切换到统计分析', await waitFor("document.querySelector('.nav-item.is-active')?.textContent.includes('统计分析')"));
await evaluate(`[...document.querySelectorAll('.nav-item')].find(b => b.textContent.includes('设置')).click()`);
check('展开态切换到设置', await waitFor("document.querySelector('.nav-item.is-active')?.textContent.includes('设置')"));

// ---- 移动端抽屉 ----
await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 800, deviceScaleFactor: 1, mobile: true });
await send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 1 });
await send('Page.reload', { ignoreCache: true });
check('移动端页面重载', await waitFor("!!document.querySelector('.shell')", 12000));
const mobileClosed = await evaluate(`(() => { const r = document.querySelector('.rail'); const f = document.querySelector('.rail-fab'); return { left: Math.round(r.getBoundingClientRect().left), width: getComputedStyle(r).width, fab: getComputedStyle(f).display, fabSize: getComputedStyle(f).width, scrimOpacity: getComputedStyle(document.querySelector('.scrim')).opacity }; })()`);
check('移动端初始抽屉隐藏', mobileClosed.left < 0 && mobileClosed.scrimOpacity === '0', JSON.stringify(mobileClosed));
check('移动端抽屉宽度 256px', mobileClosed.width === '256px', mobileClosed.width);
check('浮动按钮 48px 命中区', mobileClosed.fab !== 'none' && mobileClosed.fabSize === '48px', `${mobileClosed.fab}/${mobileClosed.fabSize}`);
await evaluate("document.querySelector('.rail-fab').click()");
await sleep(300);
const mobileOpen = await evaluate(`(() => { const r = document.querySelector('.rail'); return { left: Math.round(r.getBoundingClientRect().left), opacity: getComputedStyle(document.querySelector('.scrim')).opacity, text: getComputedStyle(document.querySelector('.nav-text')).display, fabWidth: getComputedStyle(document.querySelector('.rail')).width }; })()`);
check('抽屉打开且遮罩显示', mobileOpen.left === 0 && mobileOpen.opacity === '1', JSON.stringify(mobileOpen));
check('抽屉内文案恢复可见', mobileOpen.text !== 'none', mobileOpen.text);
await evaluate("document.querySelector('.scrim').click()");
await sleep(300);
check('点击遮罩关闭抽屉', await evaluate("Math.round(document.querySelector('.rail').getBoundingClientRect().left) < 0"));
await evaluate("document.querySelector('.rail-fab').click()");
await sleep(300);
await evaluate(`[...document.querySelectorAll('.nav-item')].find(b => b.textContent.includes('统计分析')).click()`);
await sleep(300);
check('抽屉内导航后自动收起且激活', await evaluate("Math.round(document.querySelector('.rail').getBoundingClientRect().left) < 0 && document.querySelector('.nav-item.is-active')?.textContent.includes('统计分析')"));

ws.close();
const failed = results.filter(r => !r.ok);
console.log(`\n合计：${results.length} 项，通过 ${results.length - failed.length}，失败 ${failed.length}`);
process.exit(failed.length ? 1 : 0);
