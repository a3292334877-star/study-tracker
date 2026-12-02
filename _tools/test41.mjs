/* test41：v1.39 记录笔记筛选 / 批量标签 / 回顾延期 / 周报计划对照
   静态：store API、记录 / 回顾 / 周报视图与版本一致性
   界面：仅看有心得与 URL 直达、批量加标签、明天再看、编辑心得、周报计划对照
   用法：node _tools/test41.mjs <ROOT> <OUT> <EDGE>   （可选 ST_PORT / ST_DBG，默认 8167 / 9408） */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { fileURLToPath } from 'node:url';

const ROOT = process.argv[2];
const OUT = process.argv[3] || path.join(ROOT, '_shots');
const EDGE = process.argv[4];
const PORT = Number(process.env.ST_PORT || 8167);
const DBG = Number(process.env.ST_DBG || 9408);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
fs.mkdirSync(OUT, { recursive: true });

const results = [];
function check(name, ok, detail) { results.push({ name, ok: Boolean(ok), detail }); }
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');
const storeSrc = read('js/store.js');
const logSrc = read('js/views/log.js');
const memorySrc = read('js/views/memory.js');
const weeklySrc = read('js/views/weekly.js');
const meSrc = read('js/views/me.js');
const swSrc = read('sw.js');
const manifestXml = read('android/AndroidManifest.xml');

check('store 提供批量标签与回顾 API',
  storeSrc.includes('export function batchAddTag')
    && storeSrc.includes('export function snoozeReview')
    && storeSrc.includes('hasNote = false'), true);
check('记录页有心得筛选与批量加标签',
  logSrc.includes('id="log-has-note"') && logSrc.includes('id="batch-tag"'), true);
check('回顾页支持明天再看与编辑心得',
  memorySrc.includes('data-snooze') && memorySrc.includes('data-edit-note'), true);
check('周报页有计划对照卡',
  weeklySrc.includes('week-plan-card') && weeklySrc.includes('本周计划对照'), true);
check('版本：sw v45 / manifest 39-1.39 / 页脚 v1.39',
  swSrc.includes("const CACHE = 'study-tracker-v45';")
    && manifestXml.includes('android:versionCode="39"')
    && manifestXml.includes('android:versionName="1.39"')
    && meSrc.includes('学习记录 v1.39'), true);

const dirname = path.dirname(fileURLToPath(import.meta.url));
const server = spawn(process.execPath, [path.join(dirname, 'server.mjs'), ROOT, String(PORT)], { stdio: 'ignore' });
await sleep(600);
const userDir = path.join(OUT, '_profile41-' + PORT);
fs.rmSync(userDir, { recursive: true, force: true });
const edge = spawn(EDGE, ['--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
  '--window-size=390,844', '--user-data-dir=' + userDir, '--remote-debugging-port=' + DBG, 'about:blank'], { stdio: 'ignore' });
let wsUrl = null;
for (let i = 0; i < 60; i++) {
  try {
    const l = JSON.parse(await new Promise((res, rej) => { http.get('http://127.0.0.1:' + DBG + '/json/list', (r) => { let d = ''; r.on('data', (c) => d += c); r.on('end', () => res(d)); }).on('error', rej); }));
    const p = l.find((t) => t.type === 'page');
    if (p) { wsUrl = p.webSocketDebuggerUrl; break; }
  } catch (_) {}
  await sleep(250);
}
if (!wsUrl) {
  check('Edge 启动', false, 'debug port never opened');
  fs.writeFileSync(path.join(OUT, 'result41.json'), JSON.stringify({ results }, null, 2));
  console.log(JSON.stringify(results, null, 2));
  server.kill(); edge.kill();
  process.exit(1);
}
const ws = new WebSocket(wsUrl);
await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
let id = 0; const pend = new Map(); const logs = [];
ws.onmessage = (e) => {
  const m = JSON.parse(e.data);
  if (m.id && pend.has(m.id)) { const p = pend.get(m.id); pend.delete(m.id); m.error ? p.reject(new Error(JSON.stringify(m.error))) : p.resolve(m.result); return; }
  if (m.method === 'Runtime.exceptionThrown') logs.push('EXC ' + (m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text));
  if (m.method === 'Log.entryAdded' && m.params.entry.level === 'error') logs.push('LOG ' + m.params.entry.text);
  if (m.method === 'Runtime.consoleAPICalled' && ['error', 'assert'].includes(m.params.type)) logs.push('CON ' + (m.params.args || []).map((a) => a.value || a.description).join(' '));
};
const send = (method, params = {}) => { const i = ++id; ws.send(JSON.stringify({ id: i, method, params })); return new Promise((res, rej) => pend.set(i, { resolve: res, reject: rej })); };
const evaluate = async (expr, aw = false) => { const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: aw, userGesture: true }); if (r.exceptionDetails) return { __error: r.exceptionDetails.exception?.description }; return r.result.value; };
await send('Page.enable'); await send('Runtime.enable'); await send('Log.enable');
await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
await send('Page.navigate', { url: 'http://127.0.0.1:' + PORT + '/index.html' });
await sleep(1200);
await evaluate('localStorage.clear(); location.reload(); "ok"');
await sleep(1800);

const seed = await evaluate(
  '(async () => {'
  + ' const st = await import("./js/store.js"); st.resetAll();'
  + ' const s = st.addSubject({ name: "数学", emoji: "📐" });'
  + ' const weekStart = st.startOfWeek(new Date(), st.getState().settings.weekStart);'
  + ' const todayKey = st.dateKey(new Date());'
  + ' const t1 = st.addTodo("完成函数练习", todayKey);'
  + ' const t2 = st.addTodo("整理错题", st.dateKey(st.addDays(weekStart, 2)));'
  + ' st.setTodoMinutes(t1.id, 60); st.setTodoMinutes(t2.id, 30); st.setTodoDone(t1.id);'
  + ' const noted1 = st.addSession({ subjectId: s.id, title: "函数笔记", minutes: 30, end: Date.now(), note: "错题要复盘" });'
  + ' const noted2 = st.addSession({ subjectId: s.id, title: "错题复盘", minutes: 20, end: Date.now() - 86400000, note: "第二天再回顾" });'
  + ' const unnoted = st.addSession({ subjectId: s.id, title: "无笔记记录", minutes: 10, end: Date.now() });'
  + ' return { subject: s.id, noted1: noted1.id, noted2: noted2.id, unnoted: unnoted.id };'
  + '})()',
  true
);
check('种子：2 条有心得 / 1 条无心得 / 2 个计划任务', seed && seed.subject && seed.noted1 && seed.noted2 && seed.unnoted, seed);

await evaluate('location.hash = "#/log"; "ok"');
await sleep(1000);
await evaluate('document.querySelector("#log-has-note").click(); "ok"');
await sleep(800);
const noteFilter = await evaluate('(function(){ return { pressed: document.querySelector("#log-has-note").getAttribute("aria-pressed"), count: document.querySelector("#log-count").textContent.trim(), body: document.querySelector("#log-body").textContent }; })()');
check('仅看有心得：只显示 2 条带心得记录',
  noteFilter && noteFilter.pressed === 'true' && noteFilter.count === '找到 2 条 · 合计 50分'
    && noteFilter.body.indexOf('函数笔记') >= 0 && noteFilter.body.indexOf('错题复盘') >= 0
    && noteFilter.body.indexOf('无笔记记录') < 0, noteFilter);

await evaluate('location.hash = "#/home"; "ok"');
await sleep(300);
await evaluate('location.hash = "#/log?hasNote=1"; "ok"');
await sleep(1000);
const noteUrl = await evaluate('(function(){ return { pressed: document.querySelector("#log-has-note").getAttribute("aria-pressed"), count: document.querySelector("#log-count").textContent.trim(), body: document.querySelector("#log-body").textContent }; })()');
check('URL hasNote=1 初始即筛选有心得记录',
  noteUrl && noteUrl.pressed === 'true' && noteUrl.count === '找到 2 条 · 合计 50分' && noteUrl.body.indexOf('无笔记记录') < 0, noteUrl);

await evaluate('document.querySelector("#log-batch").click(); "ok"');
await sleep(300);
await evaluate('(function(){ const rows = document.querySelectorAll("#log-body [data-session]"); rows[0].click(); rows[1].click(); return "ok"; })()');
await sleep(300);
await evaluate('document.querySelector("#batch-tag").click(); "ok"');
await sleep(500);
await evaluate('(function(){ document.querySelector("#batch-tag-input").value = "复盘"; document.querySelector("#sheet [data-act=\\"apply\\"]").click(); return "ok"; })()');
await sleep(1000);
const batchTag = await evaluate('(async () => { const s = ' + JSON.stringify(seed) + '; const st = await import("./js/store.js"); const a = st.getSession(s.noted1); const b = st.getSession(s.noted2); return { a: a && a.tags, b: b && b.tags, body: document.querySelector("#log-body").textContent }; })()', true);
check('批量加标签：2 条记录都获得 #复盘',
  batchTag && batchTag.a && batchTag.a.includes('复盘') && batchTag.b && batchTag.b.includes('复盘')
    && (batchTag.body.match(/#复盘/g) || []).length >= 2, batchTag);

await evaluate('location.hash = "#/memory"; "ok"');
await sleep(1000);
const memory = await evaluate('(function(){ const card = document.querySelector(".memory-card"); const snooze = card && card.querySelector("[data-snooze]"); const edit = card && card.querySelector("[data-edit-note]"); return { snoozeText: snooze ? snooze.textContent.trim() : "", editText: edit ? edit.textContent.trim() : "", items: document.querySelectorAll(".memory-item").length, before: document.querySelector(".memory-hero .hero-value b").textContent.trim() }; })()');
check('笔记回顾卡有「明天再看」与「编辑心得」',
  memory && memory.snoozeText === '明天再看' && memory.editText === '编辑心得' && memory.items === 2, memory);

await evaluate('document.querySelector(".memory-card [data-snooze]").click(); "ok"');
await sleep(1000);
const snoozed = await evaluate('(function(){ const s = ' + JSON.stringify(seed) + '; const raw = JSON.parse(localStorage.getItem("study-tracker/v1")); const mem = raw.memory && raw.memory[s.noted2]; return { count: mem && mem.count, snoozeUntil: mem && mem.snoozeUntil, hero: document.querySelector(".memory-hero .hero-value b").textContent.trim(), item: !!document.querySelector(".memory-item") }; })()');
check('「明天再看」移出今日队列且 count 不变',
  snoozed && snoozed.count === 0 && snoozed.snoozeUntil > Date.now() && snoozed.hero === '0' && snoozed.item, snoozed);

await evaluate('(function(){ const item = Array.from(document.querySelectorAll(".memory-item")).find(function(x){ return x.textContent.indexOf("函数笔记") >= 0; }); item.open = true; item.querySelector("[data-edit-note]").click(); return "ok"; })()');
await sleep(700);
const editSheet = await evaluate('(function(){ const sheet = document.querySelector("#sheet"); return { open: !!sheet, title: sheet ? sheet.querySelector(".sheet-title").textContent.trim() : "", note: sheet ? sheet.querySelector("#r-note").value : "", save: !!(sheet && sheet.querySelector("[data-act=\\"save\\"]")) }; })()');
check('全部笔记的「编辑心得」打开记录编辑弹层',
  editSheet && editSheet.open && editSheet.title === '编辑记录' && editSheet.note.indexOf('错题要复盘') >= 0 && editSheet.save, editSheet);
await evaluate('(function(){ const b = document.querySelector("#sheet [data-act=\\"cancel\\"]"); if (b) b.click(); return "ok"; })()');
await sleep(300);

await evaluate('location.hash = "#/weekly"; "ok"');
await sleep(1000);
const weekly = await evaluate('(function(){ const card = document.querySelector(".week-plan-card"); return { card: !!card, title: card ? card.querySelector("h3").textContent.trim() : "", more: card ? card.querySelector(".more").textContent.trim() : "", labels: card ? Array.from(card.querySelectorAll(".week-plan-cell span:first-child")).map(function(x){ return x.textContent.trim(); }) : [], values: card ? Array.from(card.querySelectorAll(".week-plan-cell b")).map(function(x){ return x.textContent.trim(); }) : [] }; })()');
const expectedActual = new Date(Date.now() - 86400000).getDay() === 0 ? '40分' : '1h';
check('周报计划对照卡显示完成率与预计 / 实际',
  weekly && weekly.card && weekly.title === '本周计划对照' && weekly.more === '完成 1/2 项（50%）'
    && weekly.labels.includes('预计投入') && weekly.labels.includes('实际学习')
    && weekly.values.includes('1h30m') && weekly.values.includes(expectedActual), weekly);

check('无未捕获异常与页面错误', logs.length === 0, logs.slice(0, 5));
fs.writeFileSync(path.join(OUT, 'result41.json'), JSON.stringify({ results }, null, 2));
console.log(JSON.stringify(results, null, 2));
const failed = results.filter((r) => !r.ok);
console.log('\n' + (results.length - failed.length) + '/' + results.length + ' passed');
try { ws.close(); } catch (_) {}
server.kill(); edge.kill();
process.exit(failed.length ? 1 : 0);
