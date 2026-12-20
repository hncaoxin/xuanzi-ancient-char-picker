// 管理后台导航栏折叠态重新设计——端到端实测（CDP）
// 前置：PORT=3101 NODE_ENV=test node server/src/index.js；Chrome --remote-debugging-port=9333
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
await send('DOM.enable');
await send('CSS.enable');
await send('Emulation.setDeviceMetricsOverride', { width: 1366, height: 900, deviceScaleFactor: 1, mobile: false });
await send('Emulation.setTouchEmulationEnabled', { enabled: false });
await send('Page.navigate', { url: BASE + '/admin/' });
check('后台页面加载', await waitFor("document.readyState === 'complete' && (!!document.querySelector('.login-card') || !!document.querySelector('.shell .rail'))"));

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

// ---- 展开态不回归 ----
const expanded = await evaluate(`(() => {
  const rail = document.querySelector('.rail');
  const shell = document.querySelector('.shell');
  const item = document.querySelector('.nav-item');
  const group = document.querySelector('.group-toggle');
  return { railWidth: getComputedStyle(rail).width, grid: getComputedStyle(shell).gridTemplateColumns, itemRadius: getComputedStyle(item).borderRadius, groupFont: getComputedStyle(group).fontSize, fab: getComputedStyle(document.querySelector('.rail-fab')).display };
})()`);
check('展开态 rail=256px 未回归', expanded.railWidth === '256px' && expanded.grid.startsWith('256px'), JSON.stringify(expanded));
check('展开态条目圆角 8px / 分组 12px 未回归', expanded.itemRadius === '8px' && expanded.groupFont === '12px', `${expanded.itemRadius}/${expanded.groupFont}`);
check('桌面无浮动导航按钮', expanded.fab === 'none', expanded.fab);
check('桌面 hover 媒体查询生效', await evaluate("matchMedia('(min-width:1025px) and (hover: hover)').matches"));

// ---- 折叠态重新设计 ----
await evaluate("document.querySelector('.rail-collapse').click()");
await sleep(300);
const collapsed = await evaluate(`(() => {
  const shell = document.querySelector('.shell');
  const rail = document.querySelector('.rail');
  const head = document.querySelector('.rail-head');
  const mark = document.querySelector('.brand-mark');
  const collapse = document.querySelector('.rail-collapse');
  const nav = document.querySelector('.rail-nav');
  const item = document.querySelector('.rail-nav .nav-item');
  const group = document.querySelector('.group-toggle');
  const groupBefore = getComputedStyle(group, '::before');
  const active = document.querySelector('.rail-nav .nav-item.is-active');
  const activeBefore = getComputedStyle(active, '::before');
  const inactive = [...document.querySelectorAll('.rail-nav .nav-item')].find(b => !b.classList.contains('is-active') && !b.classList.contains('on'));
  const badge = document.querySelector('.rail-nav .nav-item .nav-count:not(.nav-count-soft)');
  const foot = document.querySelector('.rail-foot');
  return {
    collapsed: shell.classList.contains('rail-collapsed'),
    railWidth: getComputedStyle(rail).width,
    headMinHeight: getComputedStyle(head).minHeight,
    markW: getComputedStyle(mark).width, markH: getComputedStyle(mark).height,
    collapseW: getComputedStyle(collapse).width,
    navOverflow: getComputedStyle(nav).overflowY,
    itemW: getComputedStyle(item).width, itemH: getComputedStyle(item).minHeight, itemRadius: getComputedStyle(item).borderRadius,
    groupLineW: groupBefore.width, groupLineH: groupBefore.height, groupCursor: getComputedStyle(group).cursor,
    activeBg: getComputedStyle(active).backgroundColor, activeShadow: getComputedStyle(active).boxShadow, activeBarLeft: activeBefore.left, activeBarW: activeBefore.width,
    activeIcon: getComputedStyle(active.querySelector('.i')).color,
    inactiveIconOpacity: getComputedStyle(inactive.querySelector('.i')).opacity,
    badgeBg: getComputedStyle(badge).backgroundColor, badgeColor: getComputedStyle(badge).color, badgeFont: getComputedStyle(badge).fontSize,
    footHeight: Math.round(foot.getBoundingClientRect().height),
    textHidden: getComputedStyle(document.querySelector('.nav-text')).display,
  };
})()`);
check('折叠 rail=72px', collapsed.collapsed && collapsed.railWidth === '72px', collapsed.railWidth);
check('头部紧凑：min-height 96px / 字标 44px / 折叠按钮 28px', collapsed.headMinHeight === '96px' && collapsed.markW === '44px' && collapsed.markH === '44px' && collapsed.collapseW === '28px', JSON.stringify({ h: collapsed.headMinHeight, mark: collapsed.markW, collapse: collapsed.collapseW }));
check('导航区 overflow visible（允许 tooltip 溢出）', collapsed.navOverflow === 'visible', collapsed.navOverflow);
check('命中区 56×48 / 圆角 12px', collapsed.itemW === '56px' && collapsed.itemH === '48px' && collapsed.itemRadius === '12px', `${collapsed.itemW}/${collapsed.itemH}/${collapsed.itemRadius}`);
check('分组线 40×1px 且光标 default', collapsed.groupLineW === '40px' && collapsed.groupLineH === '1px' && collapsed.groupCursor === 'default', `${collapsed.groupLineW}/${collapsed.groupLineH}/${collapsed.groupCursor}`);
check('激活药丸 accent-soft 底 + 阴影 + 贴栏竖条', collapsed.activeBg === 'rgb(244, 232, 227)' && collapsed.activeShadow !== 'none' && collapsed.activeBarLeft === '-8px' && collapsed.activeBarW === '3px', JSON.stringify({ bg: collapsed.activeBg, shadow: collapsed.activeShadow, left: collapsed.activeBarLeft, w: collapsed.activeBarW }));
check('激活图标 accent / 非激活图标弱化', collapsed.activeIcon === 'rgb(163, 58, 38)' && parseFloat(collapsed.inactiveIconOpacity) < 1, `${collapsed.activeIcon}/${collapsed.inactiveIconOpacity}`);
check('徽标 accent 底白字 10px', collapsed.badgeBg === 'rgb(163, 58, 38)' && collapsed.badgeColor === 'rgb(255, 255, 255)' && collapsed.badgeFont === '10px', `${collapsed.badgeBg}/${collapsed.badgeColor}/${collapsed.badgeFont}`);
check('折叠文案隐藏 / 底部高度收紧 ≤190px', collapsed.textHidden === 'none' && collapsed.footHeight <= 190, `${collapsed.textHidden}/${collapsed.footHeight}px`);

// ---- Tooltip（CDP 强制 hover 读取伪元素）----
const doc = await send('DOM.getDocument');
const node = await send('DOM.querySelector', { nodeId: doc.root.nodeId, selector: '.rail-nav .nav-item[data-tip]' });
const beforeHover = await evaluate(`getComputedStyle(document.querySelector('.rail-nav .nav-item[data-tip]'), '::after').content`);
check('tooltip 未 hover 时无内容', beforeHover === 'none' || beforeHover === 'normal', beforeHover);
await send('CSS.forcePseudoState', { nodeId: node.nodeId, forcedPseudoClasses: ['hover'] });
await sleep(120);
const tooltip = await evaluate(`(() => {
  const el = document.querySelector('.rail-nav .nav-item[data-tip]');
  const s = getComputedStyle(el, '::after');
  return { content: s.content, position: s.position, left: s.left, bg: s.backgroundColor, color: s.color, font: s.fontSize, shadow: s.boxShadow };
})()`);
check('tooltip hover 显示 data-tip 文案', tooltip.content.replace(/^"|"$/g, '') === '总览', tooltip.content);
check('tooltip 右侧浮层 + 深色底浅字', tooltip.position === 'absolute' && parseFloat(tooltip.left) > 0 && tooltip.bg === 'rgb(29, 27, 24)' && tooltip.color === 'rgb(255, 255, 255)', JSON.stringify(tooltip));
await send('CSS.forcePseudoState', { nodeId: node.nodeId, forcedPseudoClasses: [] });

const footNode = await send('DOM.querySelector', { nodeId: doc.root.nodeId, selector: '.rail-icon-btn[title]' });
await send('CSS.forcePseudoState', { nodeId: footNode.nodeId, forcedPseudoClasses: ['hover'] });
await sleep(120);
const footTip = await evaluate(`getComputedStyle(document.querySelector('.rail-icon-btn[title]'), '::after').content`);
check('底部操作用 title 生成 tooltip', footTip.replace(/^"|"$/g, '') === '刷新数据', footTip);
await send('CSS.forcePseudoState', { nodeId: footNode.nodeId, forcedPseudoClasses: [] });

// ---- flyout / 导出菜单 / 页面切换 ----
await evaluate("document.querySelector('.nav-parent-main').click()");
check('折叠态字库 flyout 弹出', await waitFor("!!document.querySelector('#library-flyout') && getComputedStyle(document.querySelector('#library-flyout')).display !== 'none'"));
const flyout = await evaluate(`(() => { const f = document.querySelector('#library-flyout'); return { radius: getComputedStyle(f).borderRadius, bg: getComputedStyle(f).backgroundColor }; })()`);
check('flyout 12px 圆角未回归', flyout.radius === '12px' && flyout.bg === 'rgb(255, 255, 255)', JSON.stringify(flyout));
await evaluate(`[...document.querySelectorAll('#library-flyout .nav-item')].find(b => b.textContent.includes('字库修复')).click()`);
check('flyout 跳转字库修复并关闭', await waitFor("[...document.querySelectorAll('.nav-item.is-active')].some(b => b.textContent.includes('字库修复')) && !document.querySelector('#library-flyout')"));
await evaluate(`[...document.querySelectorAll('.rail-nav .nav-item')].find(b => b.textContent.includes('导出选票')).click()`);
check('折叠态导出菜单可见', await waitFor("!!document.querySelector('.menu.rail-menu-inline') && [...document.querySelectorAll('.menu.rail-menu-inline button')].length === 2"));
const menu = await evaluate("(() => { const m = document.querySelector('.menu.rail-menu-inline'); return { radius: getComputedStyle(m).borderRadius, left: getComputedStyle(m).left }; })()");
check('导出菜单 12px 圆角 / left 64px', menu.radius === '12px' && menu.left === '64px', JSON.stringify(menu));
await evaluate(`[...document.querySelectorAll('.rail-nav .nav-item')].find(b => b.textContent.includes('导出选票')).click()`);
await evaluate(`[...document.querySelectorAll('.rail-nav .nav-item')].find(b => b.textContent.includes('用户')).click()`);
check('折叠态页面切换生效', await waitFor("[...document.querySelectorAll('.nav-item.is-active')].some(b => b.textContent.includes('用户'))"));

// 恢复展开态
await evaluate("document.querySelector('.rail-collapse').click()");
await sleep(250);
check('恢复展开态 rail=256px', await evaluate("!document.querySelector('.shell').classList.contains('rail-collapsed') && getComputedStyle(document.querySelector('.rail')).width === '256px'"));
await evaluate(`[...document.querySelectorAll('.nav-item')].find(b => b.textContent.includes('统计分析')).click()`);
check('展开态页面切换生效', await waitFor("[...document.querySelectorAll('.nav-item.is-active')].some(b => b.textContent.includes('统计分析'))"));

// ---- 移动端抽屉不回归 ----
await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 800, deviceScaleFactor: 1, mobile: true });
await send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 1 });
await send('Page.reload', { ignoreCache: true });
check('移动端页面重载', await waitFor("!!document.querySelector('.shell')", 12000));
const mobileClosed = await evaluate(`(() => { const r = document.querySelector('.rail'); const f = document.querySelector('.rail-fab'); return { left: Math.round(r.getBoundingClientRect().left), width: getComputedStyle(r).width, fab: getComputedStyle(f).display, fabSize: getComputedStyle(f).width, scrim: getComputedStyle(document.querySelector('.scrim')).opacity, overflow: getComputedStyle(document.querySelector('.rail-nav')).overflowY }; })()`);
check('移动端抽屉隐藏 + 256px + FAB 48px', mobileClosed.left < 0 && mobileClosed.width === '256px' && mobileClosed.fab !== 'none' && mobileClosed.fabSize === '48px' && mobileClosed.scrim === '0', JSON.stringify(mobileClosed));
check('移动端导航区恢复可滚动', mobileClosed.overflow === 'auto', mobileClosed.overflow);
await evaluate("document.querySelector('.rail-fab').click()");
await sleep(300);
const mobileOpen = await evaluate(`(() => { const r = document.querySelector('.rail'); return { left: Math.round(r.getBoundingClientRect().left), scrim: getComputedStyle(document.querySelector('.scrim')).opacity, text: getComputedStyle(document.querySelector('.nav-text')).display }; })()`);
check('抽屉打开 + 遮罩 + 文案可见', mobileOpen.left === 0 && mobileOpen.scrim === '1' && mobileOpen.text !== 'none', JSON.stringify(mobileOpen));
await evaluate("document.querySelector('.scrim').click()");
await sleep(300);
check('点击遮罩关闭抽屉', await evaluate("Math.round(document.querySelector('.rail').getBoundingClientRect().left) < 0"));
await evaluate("document.querySelector('.rail-fab').click()");
await sleep(300);
await evaluate(`[...document.querySelectorAll('.nav-item')].find(b => b.textContent.includes('设置')).click()`);
await sleep(300);
check('抽屉内导航自动收起', await evaluate("Math.round(document.querySelector('.rail').getBoundingClientRect().left) < 0 && [...document.querySelectorAll('.nav-item.is-active')].some(b => b.textContent.includes('设置'))"));

ws.close();
const failed = results.filter(r => !r.ok);
console.log(`\n合计：${results.length} 项，通过 ${results.length - failed.length}，失败 ${failed.length}`);
process.exit(failed.length ? 1 : 0);
