/* 应用入口：路由 + 渲染 */
import { load, subscribe, getState, setSetting, getLoadNotice, STORAGE_ERROR_EVENT, STORAGE_RECOVERED_EVENT, minutesOfDay, streak } from './store.js';
import { applyTheme, isSheetOpen, closeSheet, toast, dateKey } from './util.js';
import { restore as restoreTimer } from './timer.js';

import { renderHome } from './views/home.js';
import { renderLog } from './views/log.js';
import { renderSubjects } from './views/subjects.js';
import { renderTimer } from './views/timer.js';
import { renderStats } from './views/stats.js';
import { renderReview } from './views/review.js';
import { renderAchievements } from './views/achievements.js';
import { renderCalendar } from './views/calendar.js';
import { renderPlan } from './views/plan.js';
import { renderMemory } from './views/memory.js';
import { renderGoals } from './views/goals.js';
import { renderMonthly } from './views/monthly.js';
import { renderInsights } from './views/insights.js';
import { renderWeekly } from './views/weekly.js';
import { renderTemplates } from './views/templates.js';
import { renderTodos } from './views/todos.js';
import { renderMe } from './views/me.js';
import { openRecordSheet } from './sheets.js';

const ROUTES = {
  home: renderHome,
  log: renderLog,
  subjects: renderSubjects,
  timer: renderTimer,
  stats: renderStats,
  review: renderReview,
  achievements: renderAchievements,
  calendar: renderCalendar,
  plan: renderPlan,
  memory: renderMemory,
  goals: renderGoals,
  monthly: renderMonthly,
  insights: renderInsights,
  weekly: renderWeekly,
  templates: renderTemplates,
  todos: renderTodos,
  me: renderMe,
};

const view = document.getElementById('view');
const titleEl = document.getElementById('page-title');
const subEl = document.getElementById('page-sub');
const tabbar = document.getElementById('tabbar');

let currentCleanup = null;
let currentPage = null;      // 当前渲染出来的页面对象（可能带局部刷新 refresh()）
let currentRoute = '';
let storageWarnBound = false;
let pendingFocus = null;

/* 同一个任务（一次点击/一次弹层回调）里只重建一次页面：
   store 订阅已经重绘过，视图随后再调 ctx.refresh() 就跳过（v1.5 去掉重复渲染） */
let didRenderThisTask = false;
function markRendered() {
  if (didRenderThisTask) return;
  didRenderThisTask = true;
  queueMicrotask(() => { didRenderThisTask = false; });
}

function parseHash() {
  const raw = location.hash.replace(/^#\/?/, '') || 'home';
  const queryIndex = raw.indexOf('?');
  const path = queryIndex < 0 ? raw : raw.slice(0, queryIndex);
  const search = queryIndex < 0 ? '' : raw.slice(queryIndex + 1);
  const query = {};
  new URLSearchParams(search || '').forEach((v, k) => { query[k] = v; });
  const name = Object.prototype.hasOwnProperty.call(ROUTES, path) ? path : 'home';
  return { name, query };
}

const ctx = {
  query: {},
  go(hash) { location.hash = hash; },
  refresh() { if (!didRenderThisTask) softRefresh(); },
  onLeave(fn) { currentCleanup = fn; },
};

function runCleanup() {
  const cleanup = currentCleanup;
  currentCleanup = null;
  if (typeof cleanup !== 'function') return;
  try { cleanup(); } catch (err) { console.error('[cleanup]', err); }
}

function pageError(error, title = '页面暂时无法显示') {
  console.error('[view]', error);
  currentPage = null;
  currentRoute = '';
  titleEl.textContent = title;
  subEl.textContent = '请切换到其他页面后重试，已有数据不会受影响。';
  view.innerHTML = `<section class="card"><p class="hint">页面加载失败，请稍后重试。</p><button class="btn primary" type="button" id="view-retry">重新加载</button></section>`;
  view.querySelector('#view-retry').addEventListener('click', () => render());
}

/* 数据变化后的刷新：视图自己声明了 refresh() 就让视图局部更新（记录页据此
   保住筛选条件、已加载页数与滚动位置），否则整页重建并保持滚动位置 */
function softRefresh() {
  if (isSheetOpen()) return;
  if (currentPage && typeof currentPage.refresh === 'function') {
    try {
      currentPage.refresh();
      markRendered();
      return;
    } catch (err) {
      console.error('[refresh]', err);
    }
  }
  render({ keepScroll: true });
}

function render({ keepScroll = false } = {}) {
  const { name, query } = parseHash();
  const routeChanged = name !== currentRoute;
  // 路由切换时回到顶部；仅查询参数变化（同一路由）或数据软刷新时保留滚动位置
  const preserveScroll = keepScroll || !routeChanged;
  const scrollY = preserveScroll ? window.scrollY : 0;
  runCleanup();
  currentPage = null;
  const registered = [];
  let mounted = false;
  const pageCleanup = () => {
    if (!mounted) return;
    mounted = false;
    registered.forEach((fn) => {
      try { fn(); } catch (err) { console.error('[cleanup]', err); }
    });
  };
  ctx.onLeave = (fn) => {
    if (typeof fn !== 'function') return;
    if (mounted) registered.push(fn);
    else {
      try { fn(); } catch (err) { console.error('[cleanup]', err); }
    }
  };
  ctx.query = query;

  try {
    const page = ROUTES[name](ctx);
    if (!page || typeof page.html !== 'string') throw new TypeError('Invalid view');
    titleEl.textContent = page.title;
    subEl.textContent = page.sub || '';
    view.innerHTML = page.html;
    mounted = true;
    if (registered.length) currentCleanup = pageCleanup;
    if (typeof page.mount === 'function') page.mount(view);
    if (typeof page.cleanup === 'function') registered.push(page.cleanup);
    currentCleanup = registered.length ? pageCleanup : null;
    currentPage = page;
    currentRoute = name;
    markRendered();

    tabbar.querySelectorAll('.tab').forEach((tab) => {
      const active = tab.dataset.route === name;
      tab.classList.toggle('active', active);
      if (active) tab.setAttribute('aria-current', 'page');
      else tab.removeAttribute('aria-current');
    });
    document.title = page.title ? `${page.title} · 学习记录` : '学习记录';
    // 无障碍：路由切换时给读屏播报页面名
    const srStatus = document.getElementById('sr-status');
    if (srStatus) srStatus.textContent = `${page.title}${page.sub ? `，${page.sub}` : ''}`;
    if (preserveScroll) {
      window.scrollTo({ top: scrollY, behavior: 'auto' });
    } else {
      window.scrollTo({ top: 0, behavior: 'auto' });
      if (view.scrollTop) view.scrollTop = 0;
    }

    if (routeChanged && !isSheetOpen()) {
      const active = document.activeElement;
      if (active && (active === document.body || view.contains(active))) {
        titleEl.tabIndex = -1;
        pendingFocus?.();
        pendingFocus = () => {
          pendingFocus = null;
          if (currentRoute === name && !isSheetOpen()) titleEl.focus({ preventScroll: true });
        };
        requestAnimationFrame(pendingFocus);
      }
    }
  } catch (err) {
    pageCleanup();
    ctx.onLeave = () => {};
    pageError(err);
  }
}

/* ---------- 初始化 ---------- */
/* v1.6：写盘失败不再是「静默丢失」，用常驻横幅告诉用户，并给一条去导出的路 */
function showStorageWarn() {
  const bar = document.getElementById('storage-warn');
  if (!bar) return;
  bar.hidden = false;
  if (storageWarnBound) return;
  storageWarnBound = true;
  const closeBtn = bar.querySelector('[data-close]');
  if (closeBtn) closeBtn.onclick = () => { bar.hidden = true; };
  const link = bar.querySelector('a[href^="#/me"]');
  if (link) link.onclick = () => { bar.hidden = true; };
}

function boot() {
  load();
  const notice = getLoadNotice();
  if (notice) toast(notice.message, notice.kind === 'read-error' ? 3200 : 5200);
  window.addEventListener(STORAGE_ERROR_EVENT, showStorageWarn);
  // 写入恢复正常后自己收起提示条，别让用户以为还在丢数据
  window.addEventListener(STORAGE_RECOVERED_EVENT, () => {
    const bar = document.getElementById('storage-warn');
    if (bar) bar.hidden = true;
  });
  applyTheme(getState().settings.theme);

  // 跟随系统主题
  const mq = window.matchMedia('(prefers-color-scheme: dark)');
  mq.addEventListener?.('change', () => {
    if (getState().settings.theme === 'auto') applyTheme('auto');
  });

  restoreTimer();

  window.addEventListener('hashchange', () => {
    if (isSheetOpen()) closeSheet();
    render();
  });

  // 主题按钮：浅色 / 深色 一键切换（跟随系统在「我的」里设置）
  document.getElementById('theme-btn').addEventListener('click', () => {
    const current = document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light';
    const next = current === 'dark' ? 'light' : 'dark';
    setSetting('theme', next);
    applyTheme(next);
  });

  // 中间「记一笔」按钮：任何页面都能直接记
  document.getElementById('tab-add').addEventListener('click', () => {
    openRecordSheet({ onChange: () => render() });
  });

  // 底部导航无障碍：焦点在标签栏内时，左右方向键在标签之间移动
  tabbar.addEventListener('keydown', (e) => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    const tabs = Array.from(tabbar.querySelectorAll('a.tab, button.tab'))
      .filter((el) => !el.disabled && el.getClientRects().length > 0);
    if (tabs.length < 2) return;
    const index = tabs.indexOf(document.activeElement);
    if (index < 0) return;
    e.preventDefault();
    const delta = e.key === 'ArrowRight' ? 1 : -1;
    tabs[(index + delta + tabs.length) % tabs.length].focus();
  });

  // 点击遮罩关闭弹层
  document.getElementById('sheet-backdrop').addEventListener('click', closeSheet);
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && isSheetOpen()) closeSheet();
  });
  // 待办编辑弹层（视图内联实现）也支持 Ctrl/Cmd + Enter 保存；
  // 记录弹层自带同样的快捷键，这里只兜底带 #todo-edit-text 的表单。
  document.addEventListener('keydown', (e) => {
    if (!(e.ctrlKey || e.metaKey) || (e.key !== 'Enter' && e.key !== 'NumpadEnter')) return;
    if (!isSheetOpen()) return;
    const sheet = document.getElementById('sheet');
    if (!sheet || !sheet.querySelector('#todo-edit-text')) return;
    if (!sheet.contains(document.activeElement)) return;
    const yes = sheet.querySelector('[data-act="yes"]');
    if (!yes || yes.disabled) return;
    e.preventDefault();
    yes.click();
  });
  document.addEventListener('focusin', (e) => {
    if (!isSheetOpen() || document.getElementById('sheet').contains(e.target)) return;
    e.stopPropagation();
    if (!pendingFocus) return;
    const focus = pendingFocus;
    pendingFocus = null;
    focus();
  }, true);

  // 数据变化时刷新当前页（计时页自己订阅，避免重绘打断动画）
  subscribe(() => {
    pushWidget();
    const { name } = parseHash();
    if (name === 'timer') return;
    if (isSheetOpen()) return;
    if (name !== currentRoute) { render(); return; }
    softRefresh();
  });

  if (!location.hash) location.hash = '#/home';
  render();
  pushWidget();

  // 注册 Service Worker（离线可用；Android 壳不需要）
  if (!window.AndroidApp && 'serviceWorker' in navigator && location.protocol.startsWith('http')) {
    window.addEventListener('load', () => {
      navigator.serviceWorker.register('sw.js').catch(() => {});
    });
  }

  // Android 壳的返回键：优先关弹层，再走 WebView 历史
  window.__closeSheetForBack = () => {
    if (isSheetOpen()) { closeSheet(); return true; }
    return false;
  };
}

boot();

/* v1.9：把今日进度推给 Android 桌面小组件（今日 N 分钟 · 连续 M 天）。
   只在壳里且有桥时调用；Web/PWA 里 AndroidApp 不存在，直接跳过。 */
function pushWidget() {
  try {
    const bridge = window.AndroidApp;
    if (!bridge || typeof bridge.updateWidget !== 'function') return;
    bridge.updateWidget(String(minutesOfDay(dateKey(new Date()))), String(streak()));
  } catch (e) { /* 小组件只是锦上添花，失败不影响主流程 */ }
}
