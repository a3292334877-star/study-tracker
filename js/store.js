/* 数据层：本地持久化 + 状态订阅 */
import { uid, dateKey, addDays, parseKey } from './util.js';

// 便捷转发：视图与 report.js 统一从 store 取日期工具
import { startOfWeek } from './util.js';
export { uid, dateKey, addDays, parseKey, startOfWeek };

const KEY = 'study-tracker/v1';
const TIMER_KEY = 'study-tracker/timer';
const BACKUP_KEY = 'study-tracker/backup-latest';      // v1.3 单份快照（只用于迁移）
const BACKUPS_KEY = 'study-tracker/backups/v1';        // v1.4 多份快照
const BACKUPS_MAX = 7;
const TAGS_MAX = 6;
const CORRUPT_KEY_PREFIX = 'study-tracker/corrupt/';   // v1.6：读不动的原始数据留档，不静默丢弃
const TRASH_KEY = 'study-tracker/trash/v1';             // v1.27：记录回收站（独立于主数据，误删可找回）
const TRASH_MAX_BATCHES = 20;
const TRASH_MAX_SESSIONS = 200;
const TRASH_TTL = 30 * 24 * 60 * 60 * 1000;
export const STORAGE_ERROR_EVENT = 'study-tracker:storage-error';  // 写盘失败广播（UI 收一次）
export const STORAGE_RECOVERED_EVENT = 'study-tracker:storage-recovered';  // 从失败恢复后广播一次，UI 收起提示条

export const COLORS = ['#4f6df5', '#7d5cff', '#12b76a', '#f79009', '#f04438', '#06aed4', '#e5489e', '#8b6b4a'];
export const EMOJIS = ['📐', '📘', '🧪', '🖥️', '🗣️', '🎨', '🎵', '📊', '⚖️', '🧠', '🔬', '📝', '🌏', '💡'];

/* 标签规范化：去 # 前缀、限长 12、去重、最多 6 个（旧数据无 tags 字段也能用） */
export function normTags(input) {
  const list = Array.isArray(input) ? input : String(input || '').split(/[,，、\s]+/);
  const out = [];
  list.forEach((t) => {
    const v = String(t || '').trim().replace(/^#/, '').slice(0, 12);
    if (v && !out.includes(v)) out.push(v);
  });
  return out.slice(0, TAGS_MAX);
}

const defaultState = () => ({
  v: 1,
  settings: {
    theme: 'auto',
    dailyGoalMin: 120,
    weeklyGoalMin: 600,
    monthlyGoalMin: 2400,
    weekStart: 1,
    pomodoroMin: 25,
    pomodoroCycle: false,
    pomodoroShortMin: 5,
    pomodoroLongMin: 15,
    pomodoroRounds: 4,
    autoBackup: true,
    lastBackupDate: '',
  },
  subjects: [],
  sessions: [],
  templates: [],
  todos: [],
  planTemplates: [],
  reviews: {},
  memory: {},
  demo: false,
  seeded: false,
  createdAt: Date.now(),
});

let state = defaultState();
const listeners = new Set();

/* v1.6 可靠性：读取恢复 / 写盘失败都留痕，由 UI 提示一次，不再只写 console */
let loadNotice = null;
let saveErrorNotified = false;
export function getLoadNotice() { const n = loadNotice; loadNotice = null; return n; }

/* v1.5 性能：聚合结果按「数据版本」缓存，写入时失效、读取时重算一次。
   记录页分页、统计页热力图（56 天）、连续天数等原本每次都全表扫描。 */
let aggregateCache = null;

function invalidateAggregates() {
  aggregateCache = null;
}

function sessionMinutes(value) {
  const minutes = Number(value);
  return Number.isFinite(minutes) ? minutes : 0;
}

function boundedMinutes(value, max = Infinity) {
  const minutes = Number(value);
  return Math.max(0, Math.min(max, Number.isFinite(minutes) ? Math.round(minutes) : 0));
}

function roundedMinutes(value) {
  const minutes = Number(value);
  return Number.isFinite(minutes) ? Math.round(minutes) : 0;
}

function timestamp(value, fallback) {
  const ts = Number(value);
  return Number.isFinite(ts) && ts > 0 ? ts : fallback;
}

function safeDateKey(value) {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : dateKey(date);
}

function cloneJSON(value) {
  return JSON.parse(JSON.stringify(value));
}

/* 一次 O(n) 建好所有派生索引；任何 commit/load/reset 都统一失效。 */
function aggregates() {
  if (aggregateCache) return aggregateCache;
  const days = new Map();
  const sortedDays = new Map();
  const sessionsById = new Map();
  const subjectsById = new Map();
  const tags = new Map();
  state.sessions.forEach((s) => {
    const minutes = sessionMinutes(s.minutes);
    sessionsById.set(s.id, s);
    (Array.isArray(s.tags) ? s.tags : []).forEach((tag) => {
      const row = tags.get(tag) || { tag, count: 0, minutes: 0 };
      row.count += 1;
      row.minutes += minutes;
      tags.set(tag, row);
    });
    const end = Number(s.end);
    if (!Number.isFinite(end)) return;
    const key = safeDateKey(end);
    if (!key) return;
    let bucket = days.get(key);
    if (!bucket) {
      bucket = { minutes: 0, count: 0, sessions: [] };
      days.set(key, bucket);
    }
    bucket.minutes += minutes;
    bucket.count += 1;
    bucket.sessions.push(s);
    const day = sortedDays.get(key) || { start: Infinity, end: -Infinity };
    if (end < day.start) day.start = end;
    if (end > day.end) day.end = end;
    sortedDays.set(key, day);
  });
  const sorted = [...state.sessions].sort((a, b) => b.end - a.end);
  days.forEach((bucket) => bucket.sessions.sort((a, b) => b.end - a.end));
  state.subjects.forEach((subject) => subjectsById.set(subject.id, subject));
  aggregateCache = {
    sorted,
    days,
    sortedDays: [...sortedDays.entries()].sort((a, b) => (a[0] < b[0] ? -1 : 1)),
    sessionsById,
    subjectsById,
    tags: [...tags.values()],
  };
  return aggregateCache;
}

function dayBuckets() { return aggregates().days; }

function rangeBounds(fromKey, toKey) {
  const from = isDateKey(fromKey) ? parseKey(fromKey).getTime() : null;
  const to = isDateKey(toKey) ? parseKey(toKey).getTime() + 86399999 : null;
  return from === null || to === null || from > to ? null : { from, to };
}

/* 日期间按桶累加，跨日时退到时间戳过滤，保留跨午夜记录的旧口径。 */
function sessionsBetween(fromKey, toKey) {
  const bounds = rangeBounds(fromKey, toKey);
  if (!bounds) return [];
  if (addDays(parseKey(fromKey), 1).getTime() === parseKey(toKey).getTime()) {
    return aggregates().sorted.filter((s) => s.end >= bounds.from && s.end <= bounds.to);
  }
  const hits = [];
  aggregates().sortedDays.forEach(([key, day]) => {
    if (key < fromKey || key > toKey) return;
    if (day.start >= bounds.from && day.end <= bounds.to) hits.push(...dayBuckets().get(key).sessions);
    else hits.push(...dayBuckets().get(key).sessions.filter((s) => s.end >= bounds.from && s.end <= bounds.to));
  });
  return hits;
}

function normalizeSession(s) {
  const minutes = roundedMinutes(s.minutes);
  const end = timestamp(s.end, Date.now());
  const start = timestamp(s.start, end - minutes * 60000);
  return { ...s, minutes, end, start, tags: normTags(s.tags) };
}

const isPlainObject = (x) => Boolean(x) && typeof x === 'object' && !Array.isArray(x);
function normalize(raw) {
  const base = defaultState();
  if (!raw || typeof raw !== 'object') return base;
  const subjects = (Array.isArray(raw.subjects) ? raw.subjects : [])
    .filter(isPlainObject)
    .map((s) => ({
      goalMinWeek: 0,
      archived: false,
      ...s,
    }));
  return {
    ...base,
    ...raw,
    settings: { ...base.settings, ...(isPlainObject(raw.settings) ? raw.settings : {}) },
    subjects,
    /* v1.30：旧备份 / CSV 里可能混进 null、字符串分钟、坏时间戳。
       这里把「结构性坏值」修成安全数字，但保留 -1 / 2000 这类越界数字，
       让数据体检还能把它们报出来并让用户决定怎么修。 */
    sessions: (Array.isArray(raw.sessions) ? raw.sessions : [])
      .filter(isPlainObject)
      .map(normalizeSession),
    templates: (Array.isArray(raw.templates) ? raw.templates : []).filter(isPlainObject),
    todos: (Array.isArray(raw.todos) ? raw.todos : [])
      .filter(isPlainObject)
      .map((t) => ({
        ...t,
        date: todoDate(t),
        repeat: normRepeat(t.repeat),
        subjectId: t.subjectId ? String(t.subjectId) : null,
        doneDates: Array.isArray(t.doneDates) ? t.doneDates.filter(isDateKey) : [],
        skipDates: Array.isArray(t.skipDates) ? t.skipDates.filter(isDateKey) : [],
        minutes: Math.max(0, Math.min(1440, Math.round(Number(t.minutes) || 0))),
      })),
    /* v1.33：计划模板只保存「相对周内第几天 + 任务文本 / 科目 / 预计时长」，
       不绑定具体日期，套用到任意一周都能用。 */
    planTemplates: (Array.isArray(raw.planTemplates) ? raw.planTemplates : [])
      .filter(isPlainObject)
      .map((t) => ({
        ...t,
        name: String(t.name || '未命名模板').trim().slice(0, 20) || '未命名模板',
        tasks: normPlanTasks(t.tasks),
      }))
      .filter((t) => t.tasks.length)
      .slice(0, 10),
    reviews: isPlainObject(raw.reviews) ? raw.reviews : {},
    memory: isPlainObject(raw.memory) ? raw.memory : {},
  };
}

/* 损坏数据留档：键名带时间戳，方便用户自己捞回来。留档只保留最近 CORRUPT_MAX 份、
   30 天过期，否则这些「救生圈」自己就会把配额吃满（v1.7） */
const CORRUPT_MAX = 3;
const CORRUPT_TTL = 30 * 24 * 60 * 60 * 1000;

export function listCorrupt() {
  const out = [];
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (!key || key.indexOf(CORRUPT_KEY_PREFIX) !== 0) continue;
      const at = Number(key.slice(CORRUPT_KEY_PREFIX.length));
      out.push({
        key,
        at: Number.isFinite(at) ? at : 0,
        size: (localStorage.getItem(key) || '').length,
      });
    }
  } catch (_) { /* 隐私模式下读不到就算了 */ }
  return out.sort((a, b) => b.at - a.at);
}

function pruneCorrupt() {
  const all = listCorrupt();
  const now = Date.now();
  let removed = 0;
  for (const item of all) {
    if (item.at < now - CORRUPT_TTL) {
      try { localStorage.removeItem(item.key); removed++; } catch (_) {}
    }
  }
  for (const item of all.filter((x) => x.at >= now - CORRUPT_TTL).slice(CORRUPT_MAX)) {
    try { localStorage.removeItem(item.key); removed++; } catch (_) {}
  }
  return removed;
}

function keepCorrupt(raw) {
  pruneCorrupt();   // 写新留档前先腾位置，避免旧留档占满配额
  try {
    const key = CORRUPT_KEY_PREFIX + Date.now();
    localStorage.setItem(key, raw);
    pruneCorrupt();
    return key;
  } catch (_) { return null; }
}

export function clearCorrupt() {
  let removed = 0;
  for (const item of listCorrupt()) {
    try { localStorage.removeItem(item.key); removed++; } catch (_) {}
  }
  return removed;
}

/* v1.7：粗算本项目在 localStorage 里占用的字节数（实时数据 + 快照 + 损坏留档），
   navigator.storage.estimate() 给不出 per-key 明细，这里自己量 */
export function estimateStorageBytes() {
  let total = 0;
  const add = (k) => {
    try {
      const v = localStorage.getItem(k);
      if (v) total += k.length + v.length;
    } catch (_) {}
  };
  add(KEY);
  add(BACKUPS_KEY);
  add(TRASH_KEY);   // v1.30：回收站也占空间，不能漏算
  for (const item of listCorrupt()) total += item.key.length + item.size;
  return total;
}
/* 用最近一份可用快照拼回状态（不碰 localStorage，交给调用方决定是否落盘） */
function recoverFromBackup() {
  try {
    const hit = listBackups().find((b) => b && b.state && Array.isArray(b.state.sessions));
    if (!hit) return null;
    const next = normalize(hit.state);
    next.seeded = true;
    return next;
  } catch (_) { return null; }
}

export function load() {
  let raw = null;
  try {
    raw = localStorage.getItem(KEY);
  } catch (err) {
    console.warn('[store] 读取失败', err);
    loadNotice = { kind: 'read-error', message: '本地数据读取失败，本次从空数据开始' };
  }
  if (raw) {
    try {
      state = normalize(JSON.parse(raw));
    } catch (err) {
      // v1.6：以前这里直接换空数据，下一次保存就把用户的数据覆盖掉了
      console.warn('[store] 数据损坏，尝试用备份恢复', err);
      const keptAt = keepCorrupt(raw);
      const recovered = recoverFromBackup();
      if (recovered) {
        state = recovered;
        save();
        loadNotice = { kind: 'recovered', keptAt, message: '数据文件损坏，已用最近一份备份恢复（原始内容已另存留档）' };
      } else {
        state = defaultState();
        loadNotice = { kind: 'corrupt', keptAt, message: '数据文件损坏且没有可用备份，已从空数据开始（原始内容已另存留档）' };
      }
    }
  } else {
    state = defaultState();
  }
  invalidateAggregates();
  if (!state.seeded && !state.subjects.length) {
    seedDemo();
    state.seeded = true;
    save();
  }
  checkAutoBackup();
  return state;
}

export function save() {
  invalidateAggregates();   // 兼容调用方保存前直接改 state 的旧用法
  try {
    localStorage.setItem(KEY, JSON.stringify(state));
    if (saveErrorNotified) {
      saveErrorNotified = false;
      try { window.dispatchEvent(new CustomEvent(STORAGE_RECOVERED_EVENT)); } catch (_) {}
    }
  } catch (err) {
    console.warn('[store] 保存失败', err);
    // v1.6：写不进去必须让用户看见，否则关掉页面数据就没了
    if (!saveErrorNotified) {
      saveErrorNotified = true;
      try {
        window.dispatchEvent(new CustomEvent(STORAGE_ERROR_EVENT, {
          detail: { name: (err && err.name) || 'Error', message: (err && err.message) || '' },
        }));
      } catch (_) {}
    }
  }
}

export function getState() { return state; }

export function subscribe(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}
export function emit() {
  invalidateAggregates();
  save();
  listeners.forEach((fn) => { try { fn(state); } catch (err) { console.error(err); } });
}
function commit() { emit(); }

/* ---------- 科目 ---------- */
export function addSubject({ name, emoji, color, goalMinWeek = 0, archived = false }) {
  const subject = {
    id: uid(),
    name: String(name || '').trim() || '未命名科目',
    emoji: emoji || '📘',
    color: color || COLORS[0],
    goalMinWeek: Math.max(0, Math.round(Number(goalMinWeek) || 0)),
    archived: Boolean(archived),
    createdAt: Date.now(),
  };
  state.subjects.push(subject);
  commit();
  return subject;
}
export function updateSubject(id, patch) {
  const s = state.subjects.find((x) => x.id === id);
  if (!s) return null;
  const next = { ...patch };
  if (next.goalMinWeek !== undefined) {
    next.goalMinWeek = Math.max(0, Math.round(Number(next.goalMinWeek) || 0));
  }
  if (next.archived !== undefined) {
    next.archived = Boolean(next.archived);
  }
  Object.assign(s, next);
  commit();
  return { ...s };
}
export function archiveSubject(id, archived = true) {
  updateSubject(id, { archived: Boolean(archived) });
}
export function removeSubject(id) {
  const subject = state.subjects.find((s) => s.id === id);
  if (!subject) return { removed: 0, subject: null };
  const removedSessions = state.sessions.filter((s) => s.subjectId === id);
  // v1.30：删科目前先留保护快照，记录放进回收站（30 天内可连同科目一起恢复）
  saveBackupSnapshot('pre-subject-delete');
  if (removedSessions.length) {
    pushTrash(removedSessions, 'subject-delete', { subject: cloneJSON(subject) });
  }
  state.subjects = state.subjects.filter((s) => s.id !== id);
  state.sessions = state.sessions.filter((s) => s.subjectId !== id);
  removedSessions.forEach((s) => { delete state.memory[s.id]; });
  // 任务 / 模板不跟着消失，归到「未分类」，避免留下指向已删科目的悬空引用
  state.todos.forEach((t) => { if (t.subjectId === id) t.subjectId = null; });
  state.templates.forEach((t) => { if (t.subjectId === id) t.subjectId = null; });
  commit();
  return { removed: removedSessions.length, subject };
}

/* v1.30：把源科目合并进目标科目：记录、任务、模板一起改挂到目标科目，
   源科目删除。合并前留保护快照，误合并可以从备份里找回。 */
export function mergeSubjects(sourceId, targetId) {
  if (!sourceId || !targetId || sourceId === targetId) {
    return { moved: 0, todos: 0, templates: 0, error: 'invalid' };
  }
  const source = state.subjects.find((s) => s.id === sourceId);
  const target = state.subjects.find((s) => s.id === targetId);
  if (!source || !target) return { moved: 0, todos: 0, templates: 0, error: 'not-found' };
  saveBackupSnapshot('pre-subject-merge');
  let moved = 0;
  let todos = 0;
  let templates = 0;
  state.sessions.forEach((s) => { if (s.subjectId === sourceId) { s.subjectId = targetId; moved += 1; } });
  state.todos.forEach((t) => { if (t.subjectId === sourceId) { t.subjectId = targetId; todos += 1; } });
  state.templates.forEach((t) => { if (t.subjectId === sourceId) { t.subjectId = targetId; templates += 1; } });
  // 目标没设周目标时，把源科目的目标带过去，避免合并后目标悄悄丢失
  if (!(Number(target.goalMinWeek) > 0) && Number(source.goalMinWeek) > 0) {
    target.goalMinWeek = Number(source.goalMinWeek);
  }
  state.subjects = state.subjects.filter((s) => s.id !== sourceId);
  commit();
  return { moved, todos, templates, source: source.name, target: target.name };
}
export function getSubject(id) {
  return aggregates().subjectsById.get(id) || null;
}
export function activeSubjects() {
  return state.subjects.filter((s) => !s.archived);
}
export function archivedSubjects() {
  return state.subjects.filter((s) => Boolean(s.archived));
}

/* ---------- 记录 ----------
   一条记录 = 学了什么（title）+ 多久（minutes）+ 心得笔记（note）
   minutes 允许为 0：只记内容、不记时长的学习也算一条记录 */
export function addSession({
  subjectId, start, end, minutes, title = '', note = '', demo = false, tags = [],
}) {
  const m = boundedMinutes(minutes);
  const endTs = timestamp(end, Date.now());
  const session = {
    id: uid(),
    subjectId: subjectId || null,
    start: timestamp(start, endTs - m * 60000),
    end: endTs,
    minutes: m,
    title: String(title || '').trim(),
    note: String(note || ''),
    demo: Boolean(demo),
    tags: normTags(tags),
  };
  state.sessions.push(session);
  commit();
  checkAutoBackup();
  return session;
}
export function updateSession(id, patch) {
  const s = state.sessions.find((x) => x.id === id);
  if (!s) return null;
  const next = { ...patch };
  if (next.title !== undefined) next.title = String(next.title || '').trim();
  if (next.tags !== undefined) next.tags = normTags(next.tags);
  if (next.end !== undefined) next.end = timestamp(next.end, s.end);
  if (next.start !== undefined) next.start = timestamp(next.start, s.start);
  if (next.minutes !== undefined) {
    next.minutes = boundedMinutes(next.minutes);
    const end = timestamp(next.end, s.end);
    next.end = end;
    next.start = end - next.minutes * 60000;
  }
  Object.assign(s, next);
  commit();
  return s;
}
export function getSession(id) {
  return aggregates().sessionsById.get(id) || null;
}
export function removeSession(id) {
  const idx = state.sessions.findIndex((s) => s.id === id);
  if (idx < 0) return null;
  const [removed] = state.sessions.splice(idx, 1);
  pushTrash([removed], 'delete');   // v1.27：删除前先放进回收站，误删也能找回
  delete state.memory[id];
  commit();
  return removed;
}
/* v1.7 批量删除：一次移除多条只 commit 一次（避免逐条删除反复写盘）；
   动手前先留一份「删除前保护」快照，误删多条也能整体找回 */
export function removeSessions(ids) {
  const set = new Set(ids);
  const removed = state.sessions.filter((s) => set.has(s.id));
  if (!removed.length) return [];
  saveBackupSnapshot('pre-batch');
  pushTrash(removed, 'batch-delete');   // v1.27：批量删除也进回收站
  state.sessions = state.sessions.filter((s) => !set.has(s.id));
  ids.forEach((id) => { delete state.memory[id]; });
  commit();
  return removed;
}
/* 撤销删除：原样放回（保留 id 与时间，避免重复插入） */
export function restoreSession(session) {
  if (!session || !session.id) return null;
  dropTrashSessions([session.id]);   // 撤销删除时，把回收站里的同一份一并拿走，避免重复出现
  if (state.sessions.some((s) => s.id === session.id)) return session;
  const restored = normalizeSession(session);
  state.sessions.push(restored);
  commit();
  return restored;
}

export function allSessions() {
  return aggregates().sorted.slice();
}
export function sessionsOfDay(key = dateKey()) {
  const bucket = dayBuckets().get(key);
  return bucket ? bucket.sessions.slice() : [];
}
/* 记录查询（v1.4）：分页 + 科目/标签/时间段筛选
   opts: { q, subjectId, tag, fromKey, toKey, offset, limit }；limit<=0 表示不分页
   返回 { items, total, totalMin, hasMore }，total/totalMin 始终是全量口径 */
export function querySessions({
  q = '', subjectId = null, tag = null, fromKey = null, toKey = null, hasNote = false, offset = 0, limit = 0,
} = {}) {
  const kw = String(q || '').trim().toLowerCase();
  const tagKey = tag ? String(tag).trim() : '';
  const bounds = fromKey || toKey ? rangeBounds(fromKey || '1000-01-01', toKey || '9999-12-31') : null;
  if ((fromKey || toKey) && !bounds) return { items: [], total: 0, totalMin: 0, hasMore: false };
  const from = bounds ? bounds.from : null;
  const to = bounds ? bounds.to : null;
  /* 科目名查一次就够（原先每条命中都 find 一遍） */
  const subjectName = aggregates().subjectsById;
  const hits = allSessions().filter((s) => {
    if (subjectId && s.subjectId !== subjectId) return false;
    if (tagKey && !(Array.isArray(s.tags) && s.tags.includes(tagKey))) return false;
    if (hasNote && !hasReviewNote(s)) return false;
    if (from !== null && s.end < from) return false;
    if (to !== null && s.end > to) return false;
    if (!kw) return true;
    const tagText = Array.isArray(s.tags) ? s.tags.join(' ') : '';
    const hay = `${s.title || ''} ${s.note || ''} ${tagText} ${subjectName.get(s.subjectId)?.name || ''}`.toLowerCase();
    return hay.includes(kw);
  });
  const totalMin = hits.reduce((sum, s) => sum + s.minutes, 0);
  const start = Math.max(0, Number(offset) || 0);
  const size = Number(limit) > 0 ? Number(limit) : 0;
  const items = size ? hits.slice(start, start + size) : hits.slice(start);
  return {
    items,
    total: hits.length,
    totalMin,
    hasMore: size ? start + items.length < hits.length : false,
  };
}
/* 兼容旧签名：不传 limit 时返回全部命中（不再有 200 条上限） */
export function searchSessions(q, { subjectId = null, limit = 0 } = {}) {
  return querySessions({ q, subjectId, limit }).items;
}
/* 全部标签及出现次数，按次数降序 */
export function allTags() {
  return aggregates().tags
    .map(({ tag, count }) => ({ tag, count }))
    .sort((a, b) => b.count - a.count || (a.tag < b.tag ? -1 : 1));
}
/* v1.10：标签使用统计（出现次数 + 累计分钟），次数降序 */
export function tagStats() {
  return aggregates().tags.map((row) => ({ ...row }))
    .sort((a, b) => b.count - a.count || b.minutes - a.minutes || (a.tag < b.tag ? -1 : 1));
}

export function batchAddTag(ids, tag) {
  const nextTag = normTags([tag])[0];
  if (!nextTag) return 0;
  const set = new Set((Array.isArray(ids) ? ids : [ids])
    .filter((id) => id !== null && id !== undefined)
    .map(String));
  if (!set.size) return 0;
  const changes = [];
  state.sessions.forEach((s) => {
    if (!set.has(String(s.id))) return;
    const cur = normTags(s.tags || []);
    const next = normTags([...(s.tags || []), nextTag]);
    if (!cur.includes(nextTag) && next.includes(nextTag)) changes.push({ session: s, next });
  });
  if (!changes.length) return 0;
  saveBackupSnapshot('pre-batch');
  changes.forEach(({ session, next }) => { session.tags = next; });
  commit();
  return changes.length;
}

/* v1.10：把标签 from 改为 to（to 已存在即合并）。记录与模板一起改，返回受影响记录数 */
export function renameTag(from, to) {
  const src = normTags([from])[0];
  const dst = normTags([to])[0];
  if (!src || !dst || src === dst) return 0;
  const has = state.sessions.some((s) => Array.isArray(s.tags) && s.tags.includes(src))
    || state.templates.some((t) => Array.isArray(t.tags) && t.tags.includes(src));
  if (!has) return 0;
  saveBackupSnapshot('pre-tag');
  let n = 0;
  const swap = (tags) => {
    const arr = Array.isArray(tags) ? tags : [];
    if (!arr.includes(src)) return null;
    const next = [];
    arr.forEach((t) => {
      const v = t === src ? dst : t;
      if (!next.includes(v)) next.push(v);
    });
    return next.slice(0, TAGS_MAX);
  };
  state.sessions.forEach((s) => {
    const next = swap(s.tags);
    if (next) { s.tags = next; n += 1; }
  });
  state.templates.forEach((t) => {
    const next = swap(t.tags);
    if (next) t.tags = next;
  });
  if (n) commit();
  return n;
}

/* v1.10：从所有记录与模板上删除标签，返回受影响记录数 */
export function removeTag(tag) {
  const src = normTags([tag])[0];
  if (!src) return 0;
  const has = state.sessions.some((s) => Array.isArray(s.tags) && s.tags.includes(src))
    || state.templates.some((t) => Array.isArray(t.tags) && t.tags.includes(src));
  if (!has) return 0;
  saveBackupSnapshot('pre-tag');
  let n = 0;
  const strip = (tags) => {
    const arr = Array.isArray(tags) ? tags : [];
    return arr.includes(src) ? arr.filter((t) => t !== src) : null;
  };
  state.sessions.forEach((s) => {
    const next = strip(s.tags);
    if (next) { s.tags = next; n += 1; }
  });
  state.templates.forEach((t) => {
    const next = strip(t.tags);
    if (next) t.tags = next;
  });
  if (n) commit();
  return n;
}

/* 按天分组（用于时间线）：返回 [{key, date, sessions, minutes}]，新到旧 */
export function groupByDay(sessions) {
  const map = new Map();
  sessions.forEach((s) => {
    const key = dateKey(new Date(s.end));
    if (!map.has(key)) map.set(key, []);
    map.get(key).push(s);
  });
  return [...map.entries()]
    .map(([key, list]) => ({
      key,
      date: parseKey(key),
      sessions: list.sort((a, b) => b.end - a.end),
      minutes: list.reduce((sum, s) => sum + s.minutes, 0),
    }))
    .sort((a, b) => (a.key < b.key ? 1 : -1));
}
export function minutesOfDay(key = dateKey()) {
  const bucket = dayBuckets().get(key);
  return bucket ? bucket.minutes : 0;
}
export function minutesBetween(fromKey, toKey) {
  return sessionsBetween(fromKey, toKey).reduce((sum, s) => sum + sessionMinutes(s.minutes), 0);
}
export function lastNDays(n, endDate = new Date()) {
  const days = [];
  for (let i = n - 1; i >= 0; i -= 1) {
    const d = addDays(endDate, -i);
    const key = dateKey(d);
    days.push({ date: d, key, minutes: minutesOfDay(key) });
  }
  return days;
}
/* v1.30：一条记录只要存在就算「这天学过」，不要求 minutes > 0。
   产品允许多条 0 分钟的记录（只记内容不记时长），连续天数应按记录算。 */
export function hasRecordOn(key) {
  const bucket = dayBuckets().get(key);
  return Boolean(bucket && bucket.count > 0);
}
export function streak() {
  let n = 0;
  let cursor = new Date();
  if (!hasRecordOn(dateKey(cursor))) cursor = addDays(cursor, -1);
  while (hasRecordOn(dateKey(cursor))) {
    n += 1;
    cursor = addDays(cursor, -1);
  }
  return n;
}

/* ---------- 统计辅助（v1.4） ---------- */
/* 每天分钟数 Map：key -> minutes（只含有记录的日期） */
export function dayMinutesMap() {
  const map = new Map();
  dayBuckets().forEach((b, k) => map.set(k, b.minutes > 0 ? b.minutes : 0));
  return map;
}
/* 区间合计 { minutes, count, days } */
export function rangeSummary(fromKey, toKey) {
  const list = sessionsBetween(fromKey, toKey);
  const days = new Set(list.map((s) => safeDateKey(s.end)));
  return {
    minutes: list.reduce((sum, s) => sum + sessionMinutes(s.minutes), 0),
    count: list.length,
    days: days.size,
  };
}
/* ---------- 学习洞察（v1.28） ----------
   把任意一段时间的记录聚合成「节奏 / 时段 / 星期 / 科目 / 标签」画像，
   并和紧邻的同样长度周期对比；只读，不改任何记录。 */
export function insightsSummary(days = 30, now = new Date()) {
  const n = Math.max(1, Math.min(3660, Math.floor(Number(days) || 30)));
  const endDate = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const startDate = addDays(endDate, -(n - 1));
  const startKey = dateKey(startDate);
  const endKey = dateKey(endDate);
  const prevEndDate = addDays(startDate, -1);
  const prevStartDate = addDays(prevEndDate, -(n - 1));
  const prevStartKey = dateKey(prevStartDate);
  const prevEndKey = dateKey(prevEndDate);
  const list = sessionsBetween(startKey, endKey);
  const prevList = sessionsBetween(prevStartKey, prevEndKey);
  const sumOf = (arr) => arr.reduce((sum, s) => sum + sessionMinutes(s.minutes), 0);
  const minutes = sumOf(list);
  const prevMinutes = sumOf(prevList);
  const count = list.length;
  const prevCount = prevList.length;

  /* 每天：时长 + 条数（用于活跃率、最佳单日、最长连续） */
  const dayMap = new Map();
  list.forEach((s) => {
    const key = dateKey(new Date(s.end));
    const bucket = dayMap.get(key) || { minutes: 0, count: 0 };
    bucket.minutes += Number(s.minutes) || 0;
    bucket.count += 1;
    dayMap.set(key, bucket);
  });
  const activeDays = dayMap.size;
  const activeRate = Math.round((activeDays / n) * 100);
  const avgSession = count ? Math.round(minutes / count) : 0;
  const avgActiveDay = activeDays ? Math.round(minutes / activeDays) : 0;

  let bestDay = null;
  dayMap.forEach((v, key) => {
    if (!bestDay || v.minutes > bestDay.minutes || (v.minutes === bestDay.minutes && v.count > bestDay.count)) {
      bestDay = { key, minutes: v.minutes, count: v.count };
    }
  });
  let bestStreak = 0;
  let run = 0;
  for (let i = 0; i < n; i += 1) {
    const key = dateKey(addDays(startDate, i));
    if (dayMap.has(key)) {
      run += 1;
      if (run > bestStreak) bestStreak = run;
    } else {
      run = 0;
    }
  }

  /* 24 小时 / 7 天分布：按记录开始时间 */
  const hourBars = Array.from({ length: 24 }, () => 0);
  const weekdayBars = Array.from({ length: 7 }, () => 0);
  list.forEach((s) => {
    const d = new Date(s.start);
    hourBars[d.getHours()] += Number(s.minutes) || 0;
    weekdayBars[(d.getDay() + 6) % 7] += Number(s.minutes) || 0; // 0 = 周一
  });
  let peakHour = -1;
  hourBars.forEach((m, h) => { if (m > 0 && (peakHour < 0 || m > hourBars[peakHour])) peakHour = h; });
  let peakWeekday = -1;
  weekdayBars.forEach((m, w) => { if (m > 0 && (peakWeekday < 0 || m > weekdayBars[peakWeekday])) peakWeekday = w; });

  /* 科目结构 */
  const subjMap = new Map();
  list.forEach((s) => {
    const key = s.subjectId || '__none__';
    const row = subjMap.get(key) || { minutes: 0, count: 0 };
    row.minutes += Number(s.minutes) || 0;
    row.count += 1;
    subjMap.set(key, row);
  });
  const subjects = [...subjMap.entries()].map(([id, v]) => {
    const sub = getSubject(id);
    return {
      id,
      name: sub ? sub.name : '未分类',
      emoji: sub ? sub.emoji : '📝',
      color: sub ? sub.color : '#98a0b3',
      minutes: v.minutes,
      count: v.count,
      pct: minutes > 0 ? Math.round((v.minutes / minutes) * 100) : 0,
    };
  }).sort((a, b) => b.minutes - a.minutes || b.count - a.count);

  /* 标签：出现次数 + 时长 */
  const tagMap = new Map();
  list.forEach((s) => {
    (s.tags || []).forEach((tag) => {
      const row = tagMap.get(tag) || { tag, count: 0, minutes: 0 };
      row.count += 1;
      row.minutes += Number(s.minutes) || 0;
      tagMap.set(tag, row);
    });
  });
  const tags = [...tagMap.values()].sort((a, b) => b.count - a.count || b.minutes - a.minutes);

  const deltaPct = prevMinutes > 0 ? Math.round(((minutes - prevMinutes) / prevMinutes) * 100) : null;
  return {
    days: n,
    startKey,
    endKey,
    prevStartKey,
    prevEndKey,
    minutes,
    count,
    prevMinutes,
    prevCount,
    deltaPct,
    activeDays,
    activeRate,
    avgSession,
    avgActiveDay,
    bestDay,
    bestStreak,
    hourBars,
    weekdayBars,
    peakHour,
    peakWeekday,
    subjects,
    tags,
  };
}
/* 最佳单日 { key, minutes, count } | null */
/* ---------- 学习目标（v1.22） ----------
   每日目标原先只在首页显示；这里补上「每周 / 每月总目标」与达标历史，
   只读 settings，不改动任何记录。 */
export const GOAL_LIMITS = {
  dailyGoalMin: [10, 720],
  weeklyGoalMin: [0, 10080],
  monthlyGoalMin: [0, 44640],
};

export function goalTargets() {
  const s = state.settings;
  return {
    daily: Math.max(10, Math.round(Number(s.dailyGoalMin) || 120)),
    weekly: Math.max(0, Math.round(Number(s.weeklyGoalMin) || 0)),
    monthly: Math.max(0, Math.round(Number(s.monthlyGoalMin) || 0)),
  };
}

export function setGoal(key, value) {
  const bounds = GOAL_LIMITS[key];
  if (!bounds) return null;
  const n = Math.round(Number(value));
  if (!Number.isFinite(n)) return null;
  const next = Math.max(bounds[0], Math.min(bounds[1], n));
  state.settings[key] = next;
  commit();
  return next;
}

function goalMetric(actual, target, elapsedDays, totalDays) {
  const a = Math.max(0, Math.round(Number(actual) || 0));
  const t = Math.max(0, Math.round(Number(target) || 0));
  const pct = t > 0 ? Math.min(100, Math.round((a / t) * 100)) : 0;
  const elapsed = Math.max(0, Math.min(totalDays, Math.round(Number(elapsedDays) || 0)));
  return {
    actual: a,
    target: t,
    pct,
    met: t > 0 && a >= t,
    remaining: Math.max(0, t - a),
    elapsedDays: elapsed,
    totalDays,
    expected: t > 0 ? Math.round(t * (elapsed / totalDays)) : 0,
  };
}

/* 今日 / 本周 / 本月目标进度；周起始日跟随设置 */
export function goalOverview(now = new Date()) {
  const targets = goalTargets();
  const ws = state.settings.weekStart === 0 ? 0 : 1;
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const weekStart = startOfWeek(today, ws);
  const weekEnd = addDays(weekStart, 6);
  const monthStart = new Date(today.getFullYear(), today.getMonth(), 1);
  const monthEnd = new Date(today.getFullYear(), today.getMonth() + 1, 0);
  const elapsedWeek = Math.round((today - weekStart) / 86400000) + 1;
  const elapsedMonth = today.getDate();

  const todayKey = dateKey(today);
  const weekStartKey = dateKey(weekStart);
  const weekEndKey = dateKey(weekEnd);
  const monthStartKey = dateKey(monthStart);
  const monthEndKey = dateKey(monthEnd);

  const daily = goalMetric(rangeSummary(todayKey, todayKey).minutes, targets.daily, 1, 1);
  const weekly = goalMetric(rangeSummary(weekStartKey, weekEndKey).minutes, targets.weekly, elapsedWeek, 7);
  const monthly = goalMetric(rangeSummary(monthStartKey, monthEndKey).minutes, targets.monthly, elapsedMonth, monthEnd.getDate());

  weekly.startKey = weekStartKey;
  weekly.endKey = weekEndKey;
  weekly.daysLeft = Math.max(1, 7 - elapsedWeek + 1);
  monthly.startKey = monthStartKey;
  monthly.endKey = monthEndKey;
  monthly.daysLeft = Math.max(1, monthEnd.getDate() - elapsedMonth + 1);
  daily.dateKey = todayKey;
  daily.daysLeft = 1;

  // v1.23 目标助手：用最近 7 天的日均节奏估算整段可完成量，
  // 再换算出「每天还需多少」和预计缺口；纯派生数据，不落盘。
  const recent7 = rangeSummary(dateKey(addDays(today, -6)), todayKey).minutes;
  const pace = recent7 / 7;
  const withForecast = (m) => {
    m.needPerDay = m.remaining > 0 ? Math.ceil(m.remaining / Math.max(1, m.daysLeft || 1)) : 0;
    m.projected = Math.max(m.actual, Math.round(pace * m.totalDays));
    m.forecastGap = Math.max(0, m.target - m.projected);
    m.onTrack = m.target > 0 && m.projected >= m.target;
    return m;
  };
  withForecast(daily);
  withForecast(weekly);
  withForecast(monthly);
  return { daily, weekly, monthly, targets, pace: Math.round(pace * 10) / 10 };
}

/* v1.23 科目周目标总览：本周每个未归档科目的时长 / 条数 / 周目标进度。
   目标值来自 subject.goalMinWeek，与「科目」页共用同一份数据。 */
export function subjectGoalOverview(now = new Date()) {
  const ws = state.settings.weekStart === 0 ? 0 : 1;
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const weekStart = startOfWeek(today, ws);
  const weekEnd = addDays(weekStart, 6);
  const startKey = dateKey(weekStart);
  const endKey = dateKey(weekEnd);
  const bySubject = new Map();
  sessionsBetween(startKey, endKey).forEach((s) => {
    const row = bySubject.get(s.subjectId) || { min: 0, count: 0 };
    row.min += sessionMinutes(s.minutes);
    row.count += 1;
    bySubject.set(s.subjectId, row);
  });

  const rows = state.subjects
    .filter((s) => !s.archived)
    .map((s) => {
      const aggregate = bySubject.get(s.id) || { min: 0, count: 0 };
      const min = aggregate.min;
      const goal = Math.max(0, Math.round(Number(s.goalMinWeek) || 0));
      const pct = goal > 0 ? Math.min(100, Math.round((min / goal) * 100)) : 0;
      return {
        id: s.id,
        name: s.name,
        emoji: s.emoji || '📘',
        color: s.color || COLORS[0],
        min,
        count: aggregate.count,
        goal,
        pct,
        met: goal > 0 && min >= goal,
      };
    })
    .sort((a, b) => {
      const ga = a.goal > 0 ? 1 : 0;
      const gb = b.goal > 0 ? 1 : 0;
      if (ga !== gb) return gb - ga;
      if (ga && gb && b.pct !== a.pct) return b.pct - a.pct;
      return b.min - a.min || String(a.name).localeCompare(String(b.name));
    });

  return {
    rows,
    met: rows.filter((r) => r.met).length,
    set: rows.filter((r) => r.goal > 0).length,
    startKey,
    endKey,
  };
}

/* v1.24 目标补齐计划：按本周各科目标剩余量，均摊到今天到周日，生成每日任务建议。
   只做派生计算、不落盘；applyGoalPlan 才真正写入 todos。 */
export function goalPlanTasks(now = new Date()) {
  const ws = state.settings.weekStart === 0 ? 0 : 1;
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const weekStart = startOfWeek(today, ws);
  const weekEnd = addDays(weekStart, 6);
  const elapsed = Math.max(1, Math.min(7, Math.round((today - weekStart) / 86400000) + 1));
  const daysLeft = 7 - elapsed + 1;
  const dates = Array.from({ length: daysLeft }, (_, i) => dateKey(addDays(today, i)));
  const sub = subjectGoalOverview(now);
  const subjects = sub.rows
    .map((r) => ({
      id: r.id,
      name: r.name,
      emoji: r.emoji,
      color: r.color,
      goal: Math.max(0, Number(r.goal) || 0),
      min: Math.max(0, Number(r.min) || 0),
      remaining: Math.max(0, Math.round(Number(r.goal) || 0) - Math.round(Number(r.min) || 0)),
    }))
    .filter((r) => r.goal > 0 && r.remaining > 0);
  const tasks = [];
  subjects.forEach((s) => {
    const base = Math.floor(s.remaining / daysLeft);
    const extra = s.remaining - base * daysLeft;
    dates.forEach((d, i) => {
      const minutes = base + (i < extra ? 1 : 0);
      if (minutes <= 0) return;
      tasks.push({
        date: d,
        subjectId: s.id,
        subjectName: s.name,
        minutes,
        text: s.name + ' · ' + minutes + ' 分钟',
      });
    });
  });
  return {
    startKey: dateKey(weekStart),
    endKey: dateKey(weekEnd),
    daysLeft,
    dates,
    subjects,
    tasks,
    total: tasks.reduce((sum, t) => sum + t.minutes, 0),
  };
}

/* 把目标补齐计划的每日任务写入计划；同一天同名任务自动跳过，避免重复点按钮 */
export function applyGoalPlan(now = new Date()) {
  const plan = goalPlanTasks(now);
  const seen = new Set(state.todos.map((t) => todoDate(t) + '|' + String(t.text || '').trim()));
  const added = [];
  plan.tasks.forEach((task) => {
    const key = task.date + '|' + task.text;
    if (seen.has(key)) return;
    seen.add(key);
    const todo = {
      id: uid(),
      text: task.text,
      done: false,
      createdAt: Date.now(),
      date: task.date,
      repeat: 'none',
      subjectId: task.subjectId,
    };
    state.todos.push(todo);
    added.push(todo);
  });
  if (added.length) commit();
  return { added: added.length, skipped: plan.tasks.length - added.length, total: plan.tasks.length };
}

/* 最近 N 周的整体周目标达成情况（旧到新） */
export function goalHistory(weeks = 12) {
  const target = goalTargets().weekly;
  const ws = state.settings.weekStart === 0 ? 0 : 1;
  const thisStart = startOfWeek(new Date(), ws);
  const fromKey = dateKey(addDays(thisStart, -7 * (weeks - 1)));
  const toKey = dateKey(addDays(thisStart, 6));
  const weekTotals = new Map();
  sessionsBetween(fromKey, toKey).forEach((s) => {
    const start = startOfWeek(new Date(s.end), ws);
    const key = dateKey(start);
    weekTotals.set(key, (weekTotals.get(key) || 0) + sessionMinutes(s.minutes));
  });
  const rows = [];
  for (let i = weeks - 1; i >= 0; i -= 1) {
    const start = addDays(thisStart, -7 * i);
    const end = addDays(start, 6);
    const actual = weekTotals.get(dateKey(start)) || 0;
    const pct = target > 0 ? Math.min(100, Math.round((actual / target) * 100)) : 0;
    rows.push({
      startKey: dateKey(start),
      endKey: dateKey(end),
      label: (start.getMonth() + 1) + '/' + start.getDate(),
      actual,
      target,
      pct,
      met: target > 0 && actual >= target,
      current: i === 0,
    });
  }
  return rows;
}

/* 每日目标达标热力：从 N 周前的周首日到今天，返回 weeks*7 格 */
export function dailyGoalHistory(weeks = 12) {
  const target = goalTargets().daily;
  const ws = state.settings.weekStart === 0 ? 0 : 1;
  const start = addDays(startOfWeek(new Date(), ws), -7 * (weeks - 1));
  const todayKey = dateKey(new Date());
  const cells = [];
  let hits = 0;
  for (let i = 0; i < weeks * 7; i += 1) {
    const d = addDays(start, i);
    const key = dateKey(d);
    const minutes = minutesOfDay(key);
    const future = key > todayKey;
    let level = 0;
    if (!future && minutes > 0) {
      if (minutes >= target) { level = 3; hits += 1; }
      else if (minutes >= target * 0.5) level = 2;
      else level = 1;
    }
    cells.push({ key, minutes, future, level, met: !future && target > 0 && minutes >= target });
  }
  return { target, cells, hits, weeks };
}
export function bestDay() {
  let best = null;
  dayMinutesMap().forEach((minutes, key) => {
    if (minutes > 0 && (!best || minutes > best.minutes)) best = { key, minutes };
  });
  if (!best) return null;
  best.count = dayBuckets().get(best.key) ? dayBuckets().get(best.key).count : 0;
  return best;
}
/* 历史最长连续记录天数 */
export function longestStreak() {
  const keys = [...dayBuckets().keys()].sort();
  let best = 0;
  let run = 0;
  let prev = null;
  keys.forEach((k) => {
    run = prev && dateKey(addDays(parseKey(prev), 1)) === k ? run + 1 : 1;
    prev = k;
    if (run > best) best = run;
  });
  return best;
}

/* ---------- 年度回顾（v1.14） ----------
   按记录结束时间归年（与统计/日志口径一致），返回一年内的总量、12 个月、
   科目/标签排行、最长连续、最佳单日、最活跃月份与最常开始学习的时段。 */
export function yearSummary(year) {
  const y = Number(year) || new Date().getFullYear();
  const from = new Date(y, 0, 1).getTime();
  const to = new Date(y + 1, 0, 1).getTime();
  const list = state.sessions.filter((s) => s.end >= from && s.end < to);
  const byMonth = Array.from({ length: 12 }, () => ({ min: 0, count: 0 }));
  const subMap = new Map();
  const tagMap = new Map();
  const hourMap = new Array(24).fill(0);
  const dayMap = new Map();
  list.forEach((s) => {
    const d = new Date(s.end);
    const mi = d.getMonth();
    byMonth[mi].min += s.minutes || 0;
    byMonth[mi].count += 1;
    const id = s.subjectId || '__none';
    subMap.set(id, (subMap.get(id) || 0) + (s.minutes || 0));
    (Array.isArray(s.tags) ? s.tags : []).forEach((t) => tagMap.set(t, (tagMap.get(t) || 0) + 1));
    hourMap[new Date(s.start).getHours()] += 1;
    const k = dateKey(d);
    dayMap.set(k, (dayMap.get(k) || 0) + (s.minutes || 0));
  });
  const subjects = [...subMap.entries()]
    .map(([id, min]) => {
      const sub = getSubject(id);
      return { id, name: sub?.name || '未分类', emoji: sub?.emoji || '📘', color: sub?.color || '#98a0b3', min };
    })
    .sort((a, b) => b.min - a.min);
  const tags = [...tagMap.entries()]
    .map(([name, count]) => ({ name, count }))
    .sort((a, b) => b.count - a.count || (a.name < b.name ? -1 : 1))
    .slice(0, 8);
  const keys = [...dayMap.keys()].sort();
  let longest = 0;
  let run = 0;
  let prev = null;
  keys.forEach((k) => {
    run = prev && dateKey(addDays(parseKey(prev), 1)) === k ? run + 1 : 1;
    if (run > longest) longest = run;
    prev = k;
  });
  const best = [...dayMap.entries()].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))[0] || null;
  let bestMonth = -1;
  byMonth.forEach((m, i) => { if (m.min > 0 && (bestMonth < 0 || m.min > byMonth[bestMonth].min)) bestMonth = i; });
  let peakHour = -1;
  let peakCount = 0;
  hourMap.forEach((c, h) => { if (c > peakCount) { peakCount = c; peakHour = h; } });
  return {
    year: y,
    totalMin: list.reduce((sum, s) => sum + (s.minutes || 0), 0),
    count: list.length,
    activeDays: dayMap.size,
    byMonth,
    subjects,
    tags,
    longest,
    bestDay: best ? { key: best[0], min: best[1] } : null,
    bestMonth,
    peakHour,
    firstKey: keys[0] || null,
    lastKey: keys[keys.length - 1] || null,
  };
}

/* ---------- 月度报告（v1.26） ----------
   与年度回顾同一口径（按记录结束时间归月）。除了总量，还给出：
   上月对比、当月每日热力、每日目标达标天数、月度目标进度、科目/标签排行。
   数据全量现算，不额外存状态。 */
export function monthSummary(year, month) {
  const now = new Date();
  const y = Number(year) || now.getFullYear();
  let m = Number(month);
  if (!Number.isFinite(m)) m = now.getMonth();
  m = Math.max(0, Math.min(11, Math.round(m)));
  const from = new Date(y, m, 1).getTime();
  const to = new Date(y, m + 1, 1).getTime();
  const prevFrom = new Date(y, m - 1, 1).getTime();
  const list = state.sessions.filter((s) => s.end >= from && s.end < to);
  const prevList = state.sessions.filter((s) => s.end >= prevFrom && s.end < from);
  const dailyGoal = Math.max(0, Math.round(Number(state.settings.dailyGoalMin) || 0));
  const monthlyGoal = Math.max(0, Math.round(Number(state.settings.monthlyGoalMin) || 0));
  const todayKey = dateKey(now);
  const dim = new Date(y, m + 1, 0).getDate();

  const dayMap = new Map();
  const subMap = new Map();
  const tagMap = new Map();
  const hourMap = new Array(24).fill(0);
  list.forEach((s) => {
    const d = new Date(s.end);
    const key = dateKey(d);
    const bucket = dayMap.get(key) || { min: 0, count: 0 };
    bucket.min += s.minutes || 0;
    bucket.count += 1;
    dayMap.set(key, bucket);
    const id = s.subjectId || '__none';
    const sub = subMap.get(id) || { min: 0, count: 0 };
    sub.min += s.minutes || 0;
    sub.count += 1;
    subMap.set(id, sub);
    (Array.isArray(s.tags) ? s.tags : []).forEach((t) => tagMap.set(t, (tagMap.get(t) || 0) + 1));
    hourMap[new Date(s.start).getHours()] += 1;
  });

  const byDay = [];
  for (let day = 1; day <= dim; day += 1) {
    const key = dateKey(new Date(y, m, day));
    const bucket = dayMap.get(key) || { min: 0, count: 0 };
    byDay.push({
      key,
      day,
      minutes: bucket.min,
      count: bucket.count,
      level: 0,
      goalMet: dailyGoal > 0 && bucket.min >= dailyGoal && key <= todayKey,
      future: key > todayKey,
    });
  }
  const maxDayMin = Math.max(30, ...byDay.map((d) => d.minutes));
  byDay.forEach((d) => {
    d.level = d.minutes === 0 ? 0 : Math.min(4, Math.ceil((d.minutes / maxDayMin) * 4));
  });

  const subjects = [...subMap.entries()]
    .map(([id, v]) => {
      const sub = getSubject(id);
      return {
        id,
        name: sub?.name || '未分类',
        emoji: sub?.emoji || '📘',
        color: sub?.color || '#98a0b3',
        min: v.min,
        count: v.count,
      };
    })
    .sort((a, b) => b.min - a.min || b.count - a.count);
  const tags = [...tagMap.entries()]
    .map(([name, count]) => ({ name, count }))
    .sort((a, b) => b.count - a.count || (a.name < b.name ? -1 : 1))
    .slice(0, 8);

  const keys = [...dayMap.keys()].sort();
  let longest = 0;
  let run = 0;
  let prev = null;
  keys.forEach((k) => {
    run = prev && dateKey(addDays(parseKey(prev), 1)) === k ? run + 1 : 1;
    if (run > longest) longest = run;
    prev = k;
  });

  const best = byDay.filter((d) => d.minutes > 0)
    .sort((a, b) => b.minutes - a.minutes || a.day - b.day)[0] || null;
  let peakHour = -1;
  let peakCount = 0;
  hourMap.forEach((c, h) => { if (c > peakCount) { peakCount = c; peakHour = h; } });

  const totalMin = list.reduce((sum, s) => sum + (s.minutes || 0), 0);
  const prevMin = prevList.reduce((sum, s) => sum + (s.minutes || 0), 0);
  const activeDays = dayMap.size;
  const prevActiveDays = new Set(prevList.map((s) => dateKey(new Date(s.end)))).size;
  const goalMetDays = byDay.filter((d) => d.goalMet).length;
  return {
    year: y,
    month: m,
    label: y + '年' + (m + 1) + '月',
    shortLabel: (m + 1) + '月',
    dim,
    weekStart: Number(state.settings.weekStart) === 0 ? 0 : 1,
    totalMin,
    count: list.length,
    activeDays,
    avgPerActive: activeDays ? Math.round(totalMin / activeDays) : 0,
    dailyGoal,
    monthlyGoal,
    monthGoalPct: monthlyGoal > 0 ? Math.min(100, Math.round((totalMin / monthlyGoal) * 100)) : 0,
    monthGoalLeft: Math.max(0, monthlyGoal - totalMin),
    goalMetDays,
    byDay,
    maxDayMin,
    subjects,
    tags,
    longest,
    bestDay: best ? { key: best.key, day: best.day, min: best.minutes, count: best.count } : null,
    peakHour,
    prevMin,
    prevActiveDays,
    prevDeltaPct: prevMin > 0 ? Math.round(((totalMin - prevMin) / prevMin) * 100) : null,
    isCurrent: y === now.getFullYear() && m === now.getMonth(),
  };
}

/* ---------- 学习日历（v1.16） ----------
   把一年铺成 12 个月的日历：每天的学习分钟数按记录结束时间归日，
   和统计 / 日志 / 年度回顾口径一致。返回的数据只用于展示，不额外存状态。 */
export function calendarYear(year) {
  const y = Number(year) || new Date().getFullYear();
  const goalMin = Math.max(0, Math.round(Number(state.settings.dailyGoalMin) || 0));
  const from = new Date(y, 0, 1).getTime();
  const to = new Date(y + 1, 0, 1).getTime();
  const list = state.sessions.filter((s) => s.end >= from && s.end < to);
  const dayMap = new Map();
  list.forEach((s) => {
    const key = dateKey(new Date(s.end));
    const cur = dayMap.get(key) || { min: 0, count: 0 };
    cur.min += s.minutes || 0;
    cur.count += 1;
    dayMap.set(key, cur);
  });

  const months = Array.from({ length: 12 }, (_, i) => ({
    month: i + 1,
    label: (i + 1) + '月',
    totalMin: 0,
    count: 0,
    days: [],
  }));
  months.forEach((m) => {
    const dim = new Date(y, m.month, 0).getDate();
    for (let d = 1; d <= dim; d++) {
      const key = dateKey(new Date(y, m.month - 1, d));
      const bucket = dayMap.get(key) || { min: 0, count: 0 };
      m.days.push({
        key, day: d, minutes: bucket.min, count: bucket.count, level: 0,
        goalMet: goalMin > 0 && bucket.min >= goalMin,
      });
      m.totalMin += bucket.min;
      m.count += bucket.count;
    }
  });

  const maxDayMin = Math.max(30, ...[...dayMap.values()].map((v) => v.min));
  months.forEach((m) => m.days.forEach((d) => {
    d.level = d.minutes === 0 ? 0 : Math.min(4, Math.ceil((d.minutes / maxDayMin) * 4));
  }));
  let goalMetDays = 0;
  months.forEach((m) => {
    m.metDays = m.days.filter((d) => d.goalMet).length;
    goalMetDays += m.metDays;
  });

  const keys = [...dayMap.keys()].sort();
  let longest = 0;
  let run = 0;
  let prev = null;
  keys.forEach((k) => {
    run = prev && dateKey(addDays(parseKey(prev), 1)) === k ? run + 1 : 1;
    if (run > longest) longest = run;
    prev = k;
  });
  const best = [...dayMap.entries()]
    .filter(([, v]) => v.min > 0)
    .sort((a, b) => b[1].min - a[1].min || (a[0] < b[0] ? -1 : 1))[0] || null;
  let bestMonth = -1;
  months.forEach((m, i) => { if (m.totalMin > 0 && (bestMonth < 0 || m.totalMin > months[bestMonth].totalMin)) bestMonth = i; });

  return {
    year: y,
    totalMin: list.reduce((sum, s) => sum + (s.minutes || 0), 0),
    count: list.length,
    activeDays: dayMap.size,
    longest,
    bestDay: best ? { key: best[0], min: best[1].min } : null,
    bestMonth,
    maxDayMin,
    goalMin,
    goalMetDays,
    months,
  };
}

/* ---------- 成就徽章（v1.15） ----------
   把「已经坚持了多久、学了多少、用过多少科目/标签」折算成一组成就，
   数据只来自本地记录，不需要联网，也不额外存状态：每次渲染实时算，
   解锁过的徽章不会因为后来删记录而重新上锁（判据是累计量，删掉会退，
   这是刻意的简单口径：勋章代表当前数据，不是永久奖杯）。 */
export function achievementStats() {
  const sessions = state.sessions;
  const totalMin = sessions.reduce((sum, s) => sum + (s.minutes || 0), 0);
  const count = sessions.length;
  const dayMap = new Map();
  const subSet = new Set();
  const tagSet = new Set();
  let morning = false;
  let night = false;
  let pomoCount = 0;
  sessions.forEach((s) => {
    const d = new Date(s.end);
    const key = dateKey(d);
    dayMap.set(key, (dayMap.get(key) || 0) + (s.minutes || 0));
    if (s.subjectId) subSet.add(s.subjectId);
    (Array.isArray(s.tags) ? s.tags : []).forEach((t) => tagSet.add(t));
    const h = new Date(s.start).getHours();
    if (h < 6) morning = true;
    if (h >= 23 || h < 5) night = true;
    if ((s.minutes || 0) === 25) pomoCount += 1;
  });
  const activeDays = dayMap.size;
  const bestDayMin = dayMap.size ? Math.max(...dayMap.values()) : 0;
  const longest = longestStreak();
  const subjectsUsed = subSet.size;
  const tagsUsed = tagSet.size;

  const defs = [
    { id: 'first', group: '入门', icon: '🌱', title: '开张', desc: '记下第一条学习记录', target: 1, value: count, unit: '条' },
    { id: 'hours10', group: '入门', icon: '⏱️', title: '十小时', desc: '累计学习满 10 小时', target: 600, value: totalMin, unit: '分钟' },
    { id: 'records50', group: '入门', icon: '📚', title: '记录 50 条', desc: '留下 50 条学习记录', target: 50, value: count, unit: '条' },
    { id: 'hours100', group: '入门', icon: '🏔️', title: '百小时', desc: '累计学习满 100 小时', target: 6000, value: totalMin, unit: '分钟' },
    { id: 'streak3', group: '坚持', icon: '🔥', title: '三日不辍', desc: '连续 3 天有学习记录', target: 3, value: longest, unit: '天' },
    { id: 'streak7', group: '坚持', icon: '🗓️', title: '一周不断', desc: '连续 7 天有学习记录', target: 7, value: longest, unit: '天' },
    { id: 'streak30', group: '坚持', icon: '🏅', title: '月度坚持', desc: '连续 30 天有学习记录', target: 30, value: longest, unit: '天' },
    { id: 'days60', group: '坚持', icon: '🌈', title: '学习 60 天', desc: '累计 60 天有学习记录', target: 60, value: activeDays, unit: '天' },
    { id: 'subjects3', group: '多元', icon: '🎯', title: '三线并进', desc: '在 3 个不同科目上留下记录', target: 3, value: subjectsUsed, unit: '个' },
    { id: 'tags5', group: '多元', icon: '🏷️', title: '标签玩家', desc: '用过 5 个不同的标签', target: 5, value: tagsUsed, unit: '个' },
    { id: 'morning', group: '多元', icon: '🌅', title: '早起鸟', desc: '在早上 6 点前开始学习', target: 1, value: morning ? 1 : 0, unit: '' },
    { id: 'night', group: '多元', icon: '🌙', title: '深夜书房', desc: '在晚上 11 点后还在学习', target: 1, value: night ? 1 : 0, unit: '' },
    { id: 'bestday4h', group: '多元', icon: '⚡', title: '单日爆发', desc: '某一天学习满 4 小时', target: 240, value: bestDayMin, unit: '分钟' },
    { id: 'pomodoro10', group: '专注', icon: '🍅', title: '番茄农夫', desc: '完成 10 次 25 分钟专注', target: 10, value: pomoCount, unit: '次' },
  ];

  const items = defs.map((d) => {
    const value = Math.max(0, Math.round(Number(d.value) || 0));
    const pct = d.target > 0 ? Math.min(100, Math.round((value / d.target) * 100)) : 0;
    return { ...d, value, pct, unlocked: value >= d.target };
  });
  const unlocked = items.filter((x) => x.unlocked).length;
  return { items, unlocked, total: items.length, percent: Math.round((unlocked / items.length) * 100) };
}

/* ---------- 记一笔模板（v1.4） ---------- */
export function getTemplates() {
  return [...state.templates].sort(
    (a, b) => (b.usedAt || 0) - (a.usedAt || 0) || (b.createdAt || 0) - (a.createdAt || 0),
  );
}
export function addTemplate({ subjectId = null, title = '', minutes = 0, tags = [] }) {
  const tpl = {
    id: uid(),
    subjectId: subjectId || null,
    title: String(title || '').trim().slice(0, 40),
    minutes: boundedMinutes(minutes),
    tags: normTags(tags),
    createdAt: Date.now(),
    usedAt: 0,
  };
  if (!tpl.title) return null;
  state.templates.push(tpl);
  if (state.templates.length > 20) state.templates = getTemplates().slice(0, 20);
  commit();
  return tpl;
}
export function touchTemplate(id) {
  const t = state.templates.find((x) => x.id === id);
  if (!t) return;
  t.usedAt = Date.now();
  commit();
}
export function removeTemplate(id) {
  state.templates = state.templates.filter((t) => t.id !== id);
  commit();
}
/* v1.31：模板管理页用，改科目 / 标题 / 时长 / 标签 */
export function updateTemplate(id, { subjectId = null, title = '', minutes = 0, tags = [] } = {}) {
  const t = state.templates.find((x) => x.id === id);
  if (!t) return null;
  const nextTitle = String(title || '').trim().slice(0, 40);
  if (!nextTitle) return null;
  t.subjectId = subjectId || null;
  t.title = nextTitle;
  t.minutes = boundedMinutes(minutes);
  t.tags = normTags(tags);
  commit();
  return t;
}
/* v1.31：清空全部模板，返回清掉的条数 */
export function clearTemplates() {
  const n = state.templates.length;
  state.templates = [];
  if (n) commit();
  return n;
}

/* ---------- 今日任务 / 学习计划（v1.17） / 重复任务（v1.18） ---------- */
const REPEAT_TYPES = ['none', 'daily', 'weekdays', 'weekly'];
function isDateKey(v) {
  const text = String(v || '');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) return false;
  const [year, month, day] = text.split('-').map(Number);
  const date = parseKey(text);
  return !Number.isNaN(date.getTime())
    && date.getFullYear() === year && date.getMonth() === month - 1 && date.getDate() === day;
}
function todoDate(t) {
  if (t && isDateKey(t.date)) return t.date;
  const ts = Number(t && t.createdAt) || Date.now();
  return dateKey(new Date(ts));
}
export function normRepeat(v) {
  return REPEAT_TYPES.includes(String(v || '')) ? String(v) : 'none';
}
export function repeatLabel(v) {
  return ({ none: '', daily: '每天', weekdays: '工作日', weekly: '每周' })[normRepeat(v)];
}
/* 重复规则从任务起始日算起：daily 每天、weekdays 周一至周五、weekly 每周同一天 */
function repeatMatches(t, key) {
  const start = todoDate(t);
  if (key < start) return false;
  if (isDateKey(t.repeatEnd) && key > t.repeatEnd) return false;
  const d = parseKey(key);
  const rep = normRepeat(t.repeat);
  if (rep === 'daily') return true;
  if (rep === 'weekdays') return d.getDay() >= 1 && d.getDay() <= 5;
  if (rep === 'weekly') return d.getDay() === parseKey(start).getDay();
  return key === start;
}
function repeatDone(t, key) {
  return Array.isArray(t.doneDates) && t.doneDates.includes(key);
}
function repeatSkipped(t, key) {
  return Array.isArray(t.skipDates) && t.skipDates.includes(key);
}
/* 返回某天的任务。重复任务不复制实体，按日期投影成「当天的一份」；
   done 也按天记录，所以在任意一天勾选不会影响其他天。 */
export function todosOfDay(key) {
  const out = [];
  state.todos.forEach((t) => {
    const rep = normRepeat(t.repeat);
    if (rep === 'none') {
      if (todoDate(t) === key) out.push({ ...t, occurrence: key, done: Boolean(t.done) });
      return;
    }
    if (!repeatMatches(t, key) || repeatSkipped(t, key)) return;
    out.push({ ...t, occurrence: key, done: repeatDone(t, key) });
  });
  return out;
}
/* 一周计划：按当前「每周起始日」把任务和学习时长摊到 7 天 */
export function planWeek(anchorKey) {
  const anchor = isDateKey(anchorKey) ? parseKey(anchorKey) : new Date();
  const ws = startOfWeek(anchor, state.settings.weekStart === 0 ? 0 : 1);
  const today = dateKey(new Date());
  const days = Array.from({ length: 7 }, (_, i) => {
    const d = addDays(ws, i);
    const key = dateKey(d);
    const todos = todosOfDay(key);
    const done = todos.filter((t) => t.done).length;
    const planned = todos.reduce((s, t) => s + Math.max(0, Number(t.minutes) || 0), 0);
    return {
      key,
      date: d,
      weekday: d.getDay(),
      isToday: key === today,
      minutes: minutesOfDay(key),
      count: sessionsOfDay(key).length,
      todos,
      total: todos.length,
      done,
      planned,
      pct: todos.length ? Math.round((done / todos.length) * 100) : 0,
    };
  });
  const total = days.reduce((s, d) => s + d.total, 0);
  const done = days.reduce((s, d) => s + d.done, 0);
  return {
    startKey: days[0].key,
    endKey: days[6].key,
    days,
    total,
    done,
    pending: total - done,
    pct: total ? Math.round((done / total) * 100) : 0,
    minutes: days.reduce((s, d) => s + d.minutes, 0),
    planned: days.reduce((s, d) => s + d.planned, 0),
  };
}
export function addTodo(text, date, repeat = 'none', subjectId = null) {
  const rep = normRepeat(repeat);
  const todo = {
    id: uid(),
    text: String(text || '').trim(),
    done: false,
    createdAt: Date.now(),
    date: isDateKey(date) ? date : dateKey(new Date()),
    repeat: rep,
    subjectId: subjectId || null,
  };
  if (rep !== 'none') {
    todo.doneDates = [];
    todo.skipDates = [];
  }
  if (!todo.text) return null;
  state.todos.push(todo);
  commit();
  return todo;
}
/* v1.33：给任务设置预计时长（分钟，0–1440），0 表示不预估 */
export function setTodoMinutes(id, minutes) {
  const t = state.todos.find((x) => x.id === id);
  if (!t) return null;
  const m = boundedMinutes(minutes, 1440);
  t.minutes = m;
  commit();
  return m;
}
/* 普通任务切换 done；重复任务切换指定日期的 doneDates（不传日期默认起始日） */
export function toggleTodo(id, date) {
  const t = state.todos.find((x) => x.id === id);
  if (!t) return;
  if (normRepeat(t.repeat) === 'none') {
    t.done = !t.done;
    commit();
    return;
  }
  const key = isDateKey(date) ? date : todoDate(t);
  if (!Array.isArray(t.doneDates)) t.doneDates = [];
  const idx = t.doneDates.indexOf(key);
  if (idx >= 0) t.doneDates.splice(idx, 1);
  else t.doneDates.push(key);
  commit();
}
/* 删除普通任务；重复任务传日期时只跳过这一天，系列本身保留（全部删除见 removeTodoSeries） */
/* 把任务直接设为完成/未完成（不切换），供「记一笔后自动完成」使用 */
export function setTodoDone(id, date, done = true) {
  const t = state.todos.find((x) => x.id === id);
  if (!t) return;
  const flag = Boolean(done);
  if (normRepeat(t.repeat) === 'none') {
    t.done = flag;
    commit();
    return;
  }
  const key = isDateKey(date) ? date : todoDate(t);
  if (!Array.isArray(t.doneDates)) t.doneDates = [];
  const idx = t.doneDates.indexOf(key);
  if (flag && idx < 0) t.doneDates.push(key);
  if (!flag && idx >= 0) t.doneDates.splice(idx, 1);
  commit();
}
export function removeTodo(id, date) {
  const t = state.todos.find((x) => x.id === id);
  if (!t) return;
  if (normRepeat(t.repeat) === 'none') {
    state.todos = state.todos.filter((x) => x.id !== id);
    commit();
    return;
  }
  const key = isDateKey(date) ? date : todoDate(t);
  if (!Array.isArray(t.skipDates)) t.skipDates = [];
  if (!t.skipDates.includes(key)) t.skipDates.push(key);
  commit();
}
export function removeTodoSeries(id) {
  state.todos = state.todos.filter((x) => x.id !== id);
  commit();
}
/* 把上一周（fromAnchor 所在周）的普通任务按星期几复制到目标周；
   重复任务本来就会自动出现，不再复制；同一天同名的任务不重复添加。 */
export function copyWeekTodos(fromAnchor, toAnchor) {
  const weekStart = state.settings.weekStart === 0 ? 0 : 1;
  const from = startOfWeek(isDateKey(fromAnchor) ? parseKey(fromAnchor) : new Date(), weekStart);
  const to = startOfWeek(isDateKey(toAnchor) ? parseKey(toAnchor) : new Date(), weekStart);
  if (dateKey(from) === dateKey(to)) return 0;
  const existing = new Set(
    state.todos
      .filter((t) => normRepeat(t.repeat) === 'none')
      .map((t) => todoDate(t) + '|' + String(t.text || '').trim()),
  );
  let added = 0;
  for (let i = 0; i < 7; i++) {
    const srcKey = dateKey(addDays(from, i));
    const dstKey = dateKey(addDays(to, i));
    state.todos
      .filter((t) => normRepeat(t.repeat) === 'none' && todoDate(t) === srcKey)
      .forEach((t) => {
        const text = String(t.text || '').trim();
        const sig = dstKey + '|' + text;
        if (!text || existing.has(sig)) return;
        state.todos.push({ id: uid(), text, done: false, createdAt: Date.now(), date: dstKey, repeat: 'none', subjectId: t.subjectId || null, copiedFrom: t.id });
        existing.add(sig);
        added += 1;
      });
  }
  if (added) commit();
  return added;
}

/* ---------- 计划模板（v1.33）：把一周的安排存下来，套用到任意一周 ---------- */
const PLAN_TPL_MAX = 10;
function normPlanTasks(tasks) {
  return (Array.isArray(tasks) ? tasks : [])
    .filter(isPlainObject)
    .map((x) => ({
      dayOffset: Math.max(0, Math.min(6, Math.round(Number(x.dayOffset) || 0))),
      text: String(x.text || '').trim().slice(0, 40),
      subjectId: x.subjectId ? String(x.subjectId) : null,
      minutes: boundedMinutes(x.minutes, 1440),
    }))
    .filter((x) => x.text);
}
/* 只读副本，避免视图层直接改到 state */
export function getPlanTemplates() {
  return state.planTemplates.map((t) => ({ ...t, tasks: t.tasks.map((x) => ({ ...x })) }));
}
/* 把 anchorKey 所在周的任务存成模板；同名模板直接覆盖，最多保留 10 条 */
export function savePlanTemplate(name, anchorKey) {
  const clean = String(name || '').trim().slice(0, 20);
  if (!clean) return null;
  const wk = planWeek(anchorKey);
  const tasks = [];
  wk.days.forEach((day, i) => {
    day.todos.forEach((t) => {
      const text = String(t.text || '').trim();
      if (text) tasks.push({ dayOffset: i, text, subjectId: t.subjectId || null, minutes: Math.max(0, Number(t.minutes) || 0) });
    });
  });
  if (!tasks.length) return null;
  const existing = state.planTemplates.find((t) => t.name === clean);
  if (existing) {
    existing.tasks = normPlanTasks(tasks);
    existing.createdAt = Date.now();
    commit();
    return existing;
  }
  const tpl = { id: uid(), name: clean, tasks: normPlanTasks(tasks), createdAt: Date.now() };
  state.planTemplates.unshift(tpl);
  if (state.planTemplates.length > PLAN_TPL_MAX) state.planTemplates.length = PLAN_TPL_MAX;
  commit();
  return tpl;
}
/* 套用到 anchorKey 所在周：按 dayOffset 落成普通任务，同一天同名任务自动跳过 */
export function applyPlanTemplate(id, anchorKey) {
  const tpl = state.planTemplates.find((x) => x.id === id);
  if (!tpl) return 0;
  const wk = planWeek(anchorKey);
  const existing = new Set(
    state.todos
      .filter((t) => normRepeat(t.repeat) === 'none')
      .map((t) => todoDate(t) + '|' + String(t.text || '').trim()),
  );
  let added = 0;
  tpl.tasks.forEach((x) => {
    const day = wk.days[x.dayOffset];
    if (!day) return;
    const text = String(x.text || '').trim();
    const sig = day.key + '|' + text;
    if (!text || existing.has(sig)) return;
    state.todos.push({
      id: uid(),
      text,
      done: false,
      createdAt: Date.now(),
      date: day.key,
      repeat: 'none',
      subjectId: x.subjectId || null,
      minutes: boundedMinutes(x.minutes, 1440),
      fromPlanTemplate: tpl.id,
    });
    existing.add(sig);
    added += 1;
  });
  if (added) commit();
  return added;
}
/* 删除单条模板 / 清空全部模板 */
export function removePlanTemplate(id) {
  const before = state.planTemplates.length;
  state.planTemplates = state.planTemplates.filter((x) => x.id !== id);
  if (state.planTemplates.length !== before) commit();
  return state.planTemplates.length !== before;
}
export function clearPlanTemplates() {
  const n = state.planTemplates.length;
  state.planTemplates = [];
  if (n) commit();
  return n;
}

/* ---------- 任务中心（v1.32）：跨天查看全部任务 ---------- */
/* 把一个日期区间内每天的任务摊平成「某天的一条」，供任务中心列表使用。
   重复任务按天投影，未跨出 repeatEnd。区间最多展开 400 天，避免误传日期卡死。 */
export function taskOccurrences(fromKey, toKey) {
  const out = [];
  if (!isDateKey(fromKey) || !isDateKey(toKey)) return out;
  const end = parseKey(toKey);
  let d = parseKey(fromKey);
  for (let guard = 0; d <= end && guard < 400; guard += 1, d = addDays(d, 1)) {
    const key = dateKey(d);
    todosOfDay(key).forEach((t) => out.push({ ...t, occurrence: key }));
  }
  return out;
}
/* 逾期任务：只看不重复的任务（重复任务每天都会出现，逐日算逾期会淹没列表），
   默认回看 180 天，按日期从早到晚。 */
export function overdueTodos(maxDays = 180) {
  const today = dateKey(new Date());
  const days = Math.max(1, Math.round(Number(maxDays) || 180));
  const start = dateKey(addDays(new Date(), -days));
  return state.todos
    .filter((t) => normRepeat(t.repeat) === 'none' && !t.done)
    .map((t) => ({ ...t, occurrence: todoDate(t), done: false }))
    .filter((t) => t.occurrence < today && t.occurrence >= start)
    .sort((a, b) => (a.occurrence < b.occurrence ? -1 : a.occurrence > b.occurrence ? 1 : 0));
}
/* 重复任务在任务中心只展示「下一次还没做的那天」，避免每天投影出几十条 */
export function nextTodoOccurrences(fromKey, maxDays = 60) {
  const out = [];
  const start = isDateKey(fromKey) ? fromKey : dateKey(new Date());
  const days = Math.max(1, Math.round(Number(maxDays) || 60));
  state.todos.forEach((t) => {
    if (normRepeat(t.repeat) === 'none') return;
    let d = parseKey(start);
    for (let i = 0; i <= days; i += 1, d = addDays(d, 1)) {
      const key = dateKey(d);
      const occ = todosOfDay(key).find((x) => x.id === t.id);
      if (occ && !occ.done) {
        out.push(occ);
        break;
      }
    }
  });
  return out;
}
/* 把一条不重复的任务顺延到指定日期（逾期任务顺延到今天用） */
export function rescheduleTodo(id, toKey) {
  const t = state.todos.find((x) => x.id === id);
  if (!t || normRepeat(t.repeat) !== 'none' || !isDateKey(toKey)) return false;
  t.date = toKey;
  t.done = false;
  commit();
  return true;
}
/* v1.34：任务编辑用，读取一条任务的原始数据（浅拷贝，避免视图直接改 state） */
export function getTodo(id) {
  const t = state.todos.find((x) => x.id === id);
  if (!t) return null;
  const copy = { ...t };
  if (Array.isArray(t.doneDates)) copy.doneDates = t.doneDates.slice();
  if (Array.isArray(t.skipDates)) copy.skipDates = t.skipDates.slice();
  return copy;
}
/* v1.34：编辑任务内容 / 科目 / 预计时长；返回更新后的任务，校验失败返回 null */
export function updateTodo(id, { text, subjectId, minutes } = {}) {
  const t = state.todos.find((x) => x.id === id);
  if (!t) return null;
  if (text !== undefined) {
    const next = String(text || '').trim().slice(0, 40);
    if (!next) return null;
    t.text = next;
  }
  if (subjectId !== undefined) t.subjectId = subjectId || null;
  if (minutes !== undefined) t.minutes = boundedMinutes(minutes, 1440);
  commit();
  return { ...t };
}
/* v1.34：把某一天的 occurrence 改到另一天。
   普通任务直接改 date；重复任务只调整这一次：跳过原日期，并在目标日期新建一条普通任务。 */
export function rescheduleTodoOccurrence(id, fromKey, toKey) {
  const t = state.todos.find((x) => x.id === id);
  if (!t || !isDateKey(fromKey) || !isDateKey(toKey) || fromKey === toKey) return false;
  if (normRepeat(t.repeat) === 'none') {
    if (todoDate(t) !== fromKey) return false;
    t.date = toKey;
    t.done = false;
    commit();
    return true;
  }
  if (!repeatMatches(t, fromKey) || repeatSkipped(t, fromKey)) return false;
  if (!Array.isArray(t.skipDates)) t.skipDates = [];
  if (!t.skipDates.includes(fromKey)) t.skipDates.push(fromKey);
  if (Array.isArray(t.doneDates)) t.doneDates = t.doneDates.filter((k) => k !== fromKey);
  const moved = {
    id: uid(),
    text: t.text,
    done: false,
    createdAt: Date.now(),
    date: toKey,
    repeat: 'none',
    subjectId: t.subjectId || null,
    minutes: boundedMinutes(t.minutes, 1440),
    movedFrom: t.id,
  };
  state.todos.push(moved);
  commit();
  return { ...moved };
}
/* v1.35：任务中心批量处理。items = [{ id, date }]，一次 commit，避免批量操作触发多次重绘。
   普通任务直接改 done；重复任务把对应日期写入 doneDates。返回实际处理条数。 */
export function completeTodoOccurrences(items) {
  const list = Array.isArray(items) ? items : [];
  let n = 0;
  for (const it of list) {
    const t = state.todos.find((x) => x.id === it.id);
    if (!t) continue;
    if (normRepeat(t.repeat) === 'none') {
      if (!t.done) { t.done = true; n += 1; }
    } else {
      const key = isDateKey(it.date) ? it.date : todoDate(t);
      if (!Array.isArray(t.doneDates)) t.doneDates = [];
      if (!t.doneDates.includes(key)) { t.doneDates.push(key); n += 1; }
    }
  }
  if (n) commit();
  return n;
}
/* v1.35：批量顺延到指定日期。普通任务改 date；重复任务跳过原日期并在目标日新建普通任务。
   返回实际顺延条数（目标日与今天相同或重复任务日期不匹配时跳过）。 */
export function rescheduleTodoOccurrences(items, toKey) {
  if (!isDateKey(toKey)) return 0;
  const list = Array.isArray(items) ? items : [];
  let n = 0;
  for (const it of list) {
    const t = state.todos.find((x) => x.id === it.id);
    if (!t) continue;
    if (normRepeat(t.repeat) === 'none') {
      if (todoDate(t) === toKey) continue;
      t.date = toKey;
      t.done = false;
      n += 1;
    } else {
      const fromKey = isDateKey(it.date) ? it.date : todoDate(t);
      if (fromKey === toKey || !repeatMatches(t, fromKey) || repeatSkipped(t, fromKey)) continue;
      if (!Array.isArray(t.skipDates)) t.skipDates = [];
      if (!t.skipDates.includes(fromKey)) t.skipDates.push(fromKey);
      if (Array.isArray(t.doneDates)) t.doneDates = t.doneDates.filter((k) => k !== fromKey);
      state.todos.push({
        id: uid(),
        text: t.text,
        done: false,
        createdAt: Date.now(),
        date: toKey,
        repeat: 'none',
        subjectId: t.subjectId || null,
        minutes: boundedMinutes(t.minutes, 1440),
        movedFrom: t.id,
      });
      n += 1;
    }
  }
  if (n) commit();
  return n;
}
/* v1.35：批量删除选中的任务日期。普通任务直接删除；重复任务只跳过当天。返回处理条数。 */
export function removeTodoOccurrences(items) {
  const list = Array.isArray(items) ? items : [];
  let n = 0;
  for (const it of list) {
    const t = state.todos.find((x) => x.id === it.id);
    if (!t) continue;
    if (normRepeat(t.repeat) === 'none') {
      state.todos = state.todos.filter((x) => x.id !== t.id);
      n += 1;
    } else {
      const key = isDateKey(it.date) ? it.date : todoDate(t);
      if (!Array.isArray(t.skipDates)) t.skipDates = [];
      if (!t.skipDates.includes(key)) { t.skipDates.push(key); n += 1; }
    }
  }
  if (n) commit();
  return n;
}
/* 任务中心概览：今日待办、逾期条数、未来一周待办，供首页入口显示 */
export function todoOverview() {
  const today = dateKey(new Date());
  const weekEnd = dateKey(addDays(new Date(), 7));
  const todayPending = todosOfDay(today).filter((t) => !t.done).length;
  const overdue = overdueTodos(180).length;
  const upcoming = taskOccurrences(dateKey(addDays(new Date(), 1)), weekEnd)
    .filter((t) => !t.done && normRepeat(t.repeat) === 'none').length
    + nextTodoOccurrences(dateKey(addDays(new Date(), 1)), 7).filter((t) => t.occurrence <= weekEnd).length;
  return { todayPending, overdue, upcoming, total: todayPending + overdue + upcoming };
}

/* ---------- 设置 / 复盘 ---------- */
export function setSetting(key, value) {
  state.settings[key] = value;
  commit();
}
export function setReview(key, patch) {
  state.reviews[key] = { ...(state.reviews[key] || {}), ...patch };
  commit();
}
export function getReview(key) {
  return state.reviews[key] || {};
}

/* ---------- 笔记回顾（v1.21） ----------
   把写过心得的记录按间隔重复出现：首次 1 天后，之后 3 / 7 / 15 / 30 / 60 / 120 / 240 天。
   只读 state.memory 里的 { count, lastAt }，不改动记录本身。 */
export const REVIEW_INTERVALS = [1, 3, 7, 15, 30, 60, 120, 240];
const REVIEW_DAY_MS = 24 * 60 * 60 * 1000;

export function hasReviewNote(session) {
  return Boolean(session && String(session.note || '').trim());
}

function reviewEntry(id) {
  const m = state.memory[id];
  return m && typeof m === 'object' ? m : null;
}

/* 一条记录当前处于第几次回顾、下次什么时候到期 */
export function reviewInfo(session, now = Date.now()) {
  if (!session) return null;
  const mem = reviewEntry(session.id) || {};
  const count = Math.max(0, Math.round(Number(mem.count) || 0));
  const lastAt = Number(mem.lastAt) || 0;
  const snoozeUntil = Number(mem.snoozeUntil) || 0;
  const anchor = lastAt || Number(session.end) || now;
  const intervalDays = REVIEW_INTERVALS[Math.min(count, REVIEW_INTERVALS.length - 1)];
  const baseDueAt = anchor + intervalDays * REVIEW_DAY_MS;
  const dueAt = Math.max(baseDueAt, snoozeUntil);
  return { count, lastAt, intervalDays, dueAt, due: now >= dueAt };
}

/* 今天该回顾的记录，按到期时间从早到晚 */
export function reviewQueue(now = Date.now()) {
  return state.sessions
    .filter(hasReviewNote)
    .map((session) => ({ session, info: reviewInfo(session, now) }))
    .filter((x) => x.info && x.info.due)
    .sort((a, b) => a.info.dueAt - b.info.dueAt || a.session.end - b.session.end);
}

/* 全部带心得的笔记（含未到期），用于「全部笔记」列表 */
export function reviewNoteList(now = Date.now()) {
  return state.sessions
    .filter(hasReviewNote)
    .map((session) => ({ session, info: reviewInfo(session, now) }))
    .sort((a, b) => a.info.dueAt - b.info.dueAt || a.session.end - b.session.end);
}

export function reviewStats(now = Date.now()) {
  const noted = state.sessions.filter(hasReviewNote);
  const today = dateKey(new Date(now));
  let reviewedTotal = 0;
  let reviewedToday = 0;
  let upcoming = 0;
  noted.forEach((s) => {
    const info = reviewInfo(s, now);
    const mem = reviewEntry(s.id);
    if (mem) {
      reviewedTotal += Math.max(0, Math.round(Number(mem.count) || 0));
      if (Number(mem.lastAt) && dateKey(new Date(Number(mem.lastAt))) === today) reviewedToday += 1;
    }
    if (info && !info.due) upcoming += 1;
  });
  return {
    totalNotes: noted.length,
    due: reviewQueue(now).length,
    reviewedTotal,
    reviewedToday,
    upcoming,
  };
}

/* 标记一次回顾完成：次数 +1，下一次按新的间隔顺延 */
export function markReviewed(id, now = Date.now()) {
  const session = getSession(id);
  if (!session) return null;
  const mem = reviewEntry(id) || { count: 0, lastAt: 0 };
  state.memory[id] = {
    count: Math.max(0, Math.round(Number(mem.count) || 0)) + 1,
    lastAt: now,
  };
  commit();
  return reviewInfo(session, now);
}

export function snoozeReview(id, days = 1, now = Date.now()) {
  const session = getSession(id);
  if (!session || !hasReviewNote(session)) return null;
  const stepDays = Math.max(1, Math.round(Number(days) || 1));
  const snoozeUntil = now + stepDays * REVIEW_DAY_MS;
  const mem = reviewEntry(id) || { count: 0, lastAt: 0 };
  state.memory[id] = {
    count: Math.max(0, Math.round(Number(mem.count) || 0)),
    lastAt: Number(mem.lastAt) || 0,
    snoozeUntil,
  };
  commit();
  return reviewInfo(session, now);
}

/* ---------- 计时器持久化 ---------- */
export function loadTimer() {
  try {
    const raw = localStorage.getItem(TIMER_KEY);
    if (!raw) return null;
    return JSON.parse(raw);
  } catch (_) { return null; }
}
export function saveTimer(t) {
  try {
    if (!t) localStorage.removeItem(TIMER_KEY);
    else localStorage.setItem(TIMER_KEY, JSON.stringify(t));
  } catch (_) {}
}

/* ---------- 示例数据 ---------- */
function seedDemo() {
  const plan = [
    { name: '高等数学', emoji: '📐', color: COLORS[0], w: 1.2 },
    { name: '数据结构', emoji: '🖥️', color: COLORS[1], w: 1.0 },
    { name: '英语', emoji: '🗣️', color: COLORS[2], w: 0.8 },
    { name: '算法竞赛', emoji: '🧠', color: COLORS[3], w: 0.7 },
  ];
  plan.forEach((p) => {
    state.subjects.push({
      id: uid(), name: p.name, emoji: p.emoji, color: p.color,
      goalMinWeek: [300, 240, 180, 120][state.subjects.length % 4] || 180,
      archived: false,
      createdAt: Date.now(),
    });
  });
  /* 示例记录：重点是「学了什么」，所以每条都写具体内容 */
  const library = {
    '高等数学': [
      ['极限的定义与性质', 'ε-δ 语言还是有点绕，明天再看一遍课本 2.1'],
      ['第三章 导数计算', '复合函数求导链式法则做了 12 题，错了 2 题'],
      ['泰勒展开', '记住 e^x、sin x、ln(1+x) 三个展开式'],
      ['定积分换元法', ''],
      ['中值定理三个条件', '罗尔 / 拉格朗日 / 柯西的区别抄了一页'],
      ['级数收敛判别', '比值判别法和根值判别法各做了 5 题'],
      ['二重积分极坐标', '雅可比行列式那块再算一遍'],
      ['多元函数偏导', '隐函数求导公式背下来了'],
    ],
    '数据结构': [
      ['二叉树遍历', '前中后序 + 层序都手写了一遍'],
      ['红黑树插入调整', '旋转那部分没完全懂，只记了结论'],
      ['哈希表冲突处理', '开放定址 vs 链地址法对比整理成表格'],
      ['堆排序实现', '建堆 O(n)、排序 O(n log n) 推导看懂了'],
      ['并查集路径压缩', '按秩合并和路径压缩一起写了个模板'],
      ['图的邻接表存储', 'DFS / BFS 都跑通了'],
      ['栈与队列应用题', '括号匹配、滑动窗口最大值'],
      ['Trie 前缀树', '实现 insert / search / startsWith 三个方法'],
    ],
    '英语': [
      ['背单词 Unit 7', '新词 30 个，复习 60 个，错 8 个'],
      ['精读经济学人一篇', '讲 remote work 的，整理了 12 个表达'],
      ['听力 Section 3', '对话题，正确率 8/10'],
      ['写作 Task 2 练习', '教育类话题，写了 280 词'],
      ['口语 Part 2 录音', '描述一次旅行，卡了两次'],
      ['语法：虚拟语气', 'if 从句三种时态对照整理'],
    ],
    '算法竞赛': [
      ['背包问题九讲', '01 背包、完全背包状态转移都推了一遍'],
      ['Codeforces 补题', 'C 题卡在贪心证明，看了题解'],
      ['图论：最短路', 'Dijkstra 堆优化模板默写'],
      ['树形 DP 入门', '没有上司的舞会那道题想通了'],
      ['数论：快速幂', '矩阵快速幂求斐波那契'],
      ['区间 DP', '石子合并，三重循环的枚举顺序是关键'],
      ['二分答案', '最大值最小化类问题套路总结'],
    ],
  };
  const now = new Date();
  // 每个科目的内容按顺序轮着取，避免示例数据里同一标题反复出现
  const cursor = {};
  for (let i = 27; i >= 0; i -= 1) {
    const day = addDays(now, -i);
    // 今天一定有记录，保证首次打开时「今日」页不是空的
    if (i > 0 && Math.random() < 0.16) continue;
    const count = i === 0 ? 2 : 1 + Math.floor(Math.random() * 3);
    for (let j = 0; j < count; j += 1) {
      const subject = state.subjects[Math.floor(Math.random() * state.subjects.length)];
      const pool = library[subject.name] || [['学习记录', '']];
      const at = cursor[subject.name] || 0;
      cursor[subject.name] = at + 1;
      const [title, note] = pool[at % pool.length];
      const minutes = [25, 30, 45, 50, 60, 90][Math.floor(Math.random() * 6)];
      const hour = 9 + Math.floor(Math.random() * 11);
      let end = new Date(day.getFullYear(), day.getMonth(), day.getDate(), hour, 30).getTime();
      // 今天的记录不能落在未来
      if (end > Date.now()) end = Date.now() - (j + 1) * 3600000;
      if (end > Date.now()) continue;
      state.sessions.push({
        id: uid(), subjectId: subject.id, start: end - minutes * 60000, end,
        minutes, title, note, demo: true, tags: [],
      });
    }
  }
  state.todos = [
    { id: uid(), text: '数学：第三章习题 1-10', done: false, createdAt: Date.now(), date: dateKey(new Date()), demo: true },
    { id: uid(), text: '英语：背 30 个单词', done: true, createdAt: Date.now(), date: dateKey(new Date()), demo: true },
  ];
  state.demo = true;
  state.seeded = true;
  save();
}

/* 移除示例数据：只删带 demo 标记的记录与任务，用户自己加的统统保留 */
export function clearDemo() {
  const removed = state.sessions.filter((s) => s.demo).length;
  state.sessions.filter((s) => s.demo).forEach((s) => { delete state.memory[s.id]; });
  state.sessions = state.sessions.filter((s) => !s.demo);
  state.todos = state.todos.filter((t) => !t.demo);
  state.demo = false;
  commit();
  return removed;
}
export function hasDemoData() {
  return Boolean(state.demo)
    || state.sessions.some((s) => s.demo)
    || state.todos.some((t) => t.demo);
}
export function resetAll() {
  saveBackupSnapshot('pre-clear');   // v1.6：清空前先留一份，别让「不可恢复」变成真的
  clearTrash();                      // v1.27：清空所有数据也包括回收站里的旧副本
  clearCorrupt();                    // v1.30：损坏留档也属于旧数据，一起清掉
  state = defaultState();
  state.seeded = true;   // 用户主动清空后，不再自动灌入示例数据
  invalidateAggregates();             // v1.30：清空后缓存必须失效，否则统计/记录还显示旧数据
  save();
  listeners.forEach((fn) => { try { fn(state); } catch (err) { console.error(err); } });
}

export function exportJSON() {
  return JSON.stringify({ exportedAt: new Date().toISOString(), ...state }, null, 2);
}
/* 导入：mode='replace' 覆盖（默认，兼容旧调用）；mode='merge' 合并（科目同名复用、记录按 id 去重） */
export function importJSON(text, { mode = 'replace' } = {}) {
  const raw = JSON.parse(text);
  if (!raw || typeof raw !== 'object' || (!Array.isArray(raw.subjects) && !Array.isArray(raw.sessions))) {
    throw new Error('不是有效的备份文件');
  }
  const incoming = normalize(raw);
  saveBackupSnapshot('pre-import');   // 合并与覆盖都先留一份，误点也能回去
  if (mode === 'merge') return mergeState(incoming);
  state = incoming;
  state.seeded = true;   // 导入即视为已初始化，不再追加示例数据
  commit();
  return { mode: 'replace', addedSessions: incoming.sessions.length, addedSubjects: incoming.subjects.length };
}
function mergeState(incoming) {
  const beforeSessions = state.sessions.length;
  const byName = new Map(state.subjects.map((s) => [s.name, s]));
  const idMap = new Map();
  let addedSubjects = 0;
  incoming.subjects.forEach((s) => {
    const hit = byName.get(s.name);
    if (hit) { idMap.set(s.id, hit.id); return; }
    const copy = { ...s, id: s.id || uid() };
    state.subjects.push(copy);
    byName.set(copy.name, copy);
    idMap.set(s.id, copy.id);
    addedSubjects += 1;
  });
  const seen = new Set(state.sessions.map((s) => s.id));
  incoming.sessions.forEach((s) => {
    if (!s.id || seen.has(s.id)) return;
    state.sessions.push({
      ...s,
      subjectId: s.subjectId ? (idMap.get(s.subjectId) || s.subjectId) : null,
      tags: normTags(s.tags),
    });
    seen.add(s.id);
  });
  const todoTexts = new Set(state.todos.map((t) => t.text));
  incoming.todos.forEach((t) => {
    if (todoTexts.has(t.text)) return;
    state.todos.push({ ...t, id: t.id || uid() });
    todoTexts.add(t.text);
  });
  state.reviews = { ...incoming.reviews, ...state.reviews };
  state.memory = { ...incoming.memory, ...state.memory };
  state.seeded = true;
  commit();
  return {
    mode: 'merge',
    addedSessions: state.sessions.length - beforeSessions,
    addedSubjects,
  };
}

/* ---------- CSV 导入（v1.11） ----------
   records 来自 csv.js 的 csvToRecords()：{ subjectName,title,tags,minutes,note,start,end }
   科目按名字复用，名字不存在时自动新建（autoCreateSubjects）；
   dedupe 时按「科目 + 标题 + 开始时间 + 分钟」判重，重复的不再插入。
   整批只提交一次，导入前先存一份「导入前保护」快照。 */
export function importSessions(records, { autoCreateSubjects = true, dedupe = true } = {}) {
  if (!Array.isArray(records) || !records.length) {
    return { added: 0, duplicates: 0, createdSubjects: 0 };
  }
  saveBackupSnapshot('pre-import');
  const byName = new Map(state.subjects.map((s) => [String(s.name || '').trim(), s]));
  const keyOf = (sid, title, start, minutes) =>
    [sid || '', String(title || '').trim(), Number(start) || 0, Number(minutes) || 0].join('|');
  const seen = new Set(state.sessions.map((s) => keyOf(s.subjectId, s.title, s.start, s.minutes)));
  let added = 0;
  let duplicates = 0;
  let createdSubjects = 0;
  records.forEach((r) => {
    let subj = null;
    const name = String(r.subjectName || '').trim();
    if (name) {
      subj = byName.get(name) || null;
      if (!subj && autoCreateSubjects) {
        subj = {
          id: uid(),
          name: name.slice(0, 20) || '未命名科目',
          emoji: '📘',
          color: COLORS[state.subjects.length % COLORS.length],
          goalMinWeek: 0,
          archived: false,
          createdAt: Date.now(),
        };
        state.subjects.push(subj);
        byName.set(subj.name, subj);
        createdSubjects += 1;
      }
    }
    const minutes = boundedMinutes(r.minutes);
    const end = timestamp(r.end, Date.now());
    const start = timestamp(r.start, end - minutes * 60000);
    const key = keyOf(subj ? subj.id : null, r.title, start, minutes);
    if (dedupe && seen.has(key)) { duplicates += 1; return; }
    state.sessions.push({
      id: uid(),
      subjectId: subj ? subj.id : null,
      start,
      end,
      minutes,
      title: String(r.title || '').trim().slice(0, 40),
      note: String(r.note || '').slice(0, 500),
      demo: false,
      tags: normTags(r.tags || []),
    });
    seen.add(key);
    added += 1;
  });
  if (added || createdSubjects) {
    commit();
    checkAutoBackup();
  }
  return { added, duplicates, createdSubjects };
}

/* ---------- 数据体检（v1.12） ----------
   CSV 导入、合并备份之后，记录里可能出现：同一条被收了两遍、科目已删却还挂着的
   孤儿记录、以及明显不合理的时长。auditData() 只读；各修复函数动手前都先存一份
   「体检修复前保护」，弄错了还能从备份里找回。 */
export function auditData() {
  const groups = new Map();
  state.sessions.forEach((s) => {
    const key = [s.subjectId || '', String(s.title || ''), Number(s.start) || 0, Number(s.minutes) || 0].join('|');
    const list = groups.get(key);
    if (list) list.push(s); else groups.set(key, [s]);
  });
  const duplicates = [];
  groups.forEach((list, key) => {
    if (list.length < 2) return;
    const sorted = [...list].sort((a, b) => (Number(a.end) || 0) - (Number(b.end) || 0));
    duplicates.push({
      key,
      keepId: sorted[0].id,
      ids: sorted.map((s) => s.id),
      count: sorted.length,
      removable: sorted.length - 1,
      title: String(sorted[0].title || '').trim() || '（无标题）',
      minutes: Number(sorted[0].minutes) || 0,
    });
  });
  const subjectIds = new Set(state.subjects.map((s) => s.id));
  const orphan = state.sessions.filter((s) => !s.subjectId || !subjectIds.has(s.subjectId));
  const abnormal = state.sessions.filter((s) => {
    const m = Number(s.minutes);
    return !Number.isFinite(m) || m < 0 || m > 1440;
  });
  const duplicateCount = duplicates.reduce((n, d) => n + d.removable, 0);
  return {
    duplicates,
    duplicateCount,
    orphan,
    abnormal,
    total: duplicateCount + orphan.length + abnormal.length,
  };
}

/* 合并重复：每组保留时间最早的一条，被删记录的备注 / 标签合并过去 */
export function dedupeSessions() {
  const audit = auditData();
  if (!audit.duplicates.length) return { groups: 0, removed: 0 };
  saveBackupSnapshot('pre-audit');
  const drop = new Set();
  let removed = 0;
  audit.duplicates.forEach((g) => {
    const keep = state.sessions.find((s) => s.id === g.keepId);
    state.sessions.filter((s) => g.ids.includes(s.id) && s.id !== g.keepId).forEach((s) => {
      if (keep) {
        if (!String(keep.note || '').trim() && String(s.note || '').trim()) keep.note = s.note;
        const merged = normTags([...(keep.tags || []), ...(s.tags || [])]);
        if (merged.length > (keep.tags || []).length) keep.tags = merged;
      }
      drop.add(s.id);
      removed += 1;
    });
  });
  state.sessions = state.sessions.filter((s) => !drop.has(s.id));
  commit();
  return { groups: audit.duplicates.length, removed };
}

/* 孤儿记录归入「未分类」（没有就新建一个） */
export function reassignOrphanSessions(name = '未分类') {
  const audit = auditData();
  if (!audit.orphan.length) return { moved: 0, subject: null };
  saveBackupSnapshot('pre-audit');
  let subject = state.subjects.find((s) => s.name === name);
  if (!subject) {
    subject = {
      id: uid(),
      name,
      emoji: '📦',
      color: COLORS[state.subjects.length % COLORS.length],
      goalMinWeek: 0,
      archived: false,
      createdAt: Date.now(),
    };
    state.subjects.push(subject);
  }
  const ids = new Set(audit.orphan.map((s) => s.id));
  state.sessions.forEach((s) => { if (ids.has(s.id)) s.subjectId = subject.id; });
  commit();
  return { moved: ids.size, subject };
}

/* 异常时长：负值 / 非数字按 0 分钟，超过 24 小时按 1440 分钟 */
export function fixAbnormalMinutes() {
  const audit = auditData();
  if (!audit.abnormal.length) return 0;
  saveBackupSnapshot('pre-audit');
  let fixed = 0;
  audit.abnormal.forEach((s) => {
    const m = Number(s.minutes);
    const next = !Number.isFinite(m) || m < 0 ? 0 : 1440;
    const end = Number(s.end) || Date.now();
    s.minutes = next;
    s.end = end;
    s.start = end - next * 60000;
    fixed += 1;
  });
  commit();
  return fixed;
}

/* ---------- 自动备份与快照（v1.4 保留最近 7 份） ---------- */
function readLegacyBackup() {
  try {
    const raw = localStorage.getItem(BACKUP_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch (_) { return null; }
}
function writeBackups(list) {
  try {
    localStorage.setItem(BACKUPS_KEY, JSON.stringify(list.slice(0, BACKUPS_MAX)));
  } catch (err) {
    console.warn('[store] 快照写入失败', err);
  }
}
/* 快照列表，新到旧；首次读取时把 v1.3 的单份快照迁移过来 */
export function listBackups() {
  let list = [];
  try {
    const raw = localStorage.getItem(BACKUPS_KEY);
    list = raw ? JSON.parse(raw) : [];
    if (!Array.isArray(list)) list = [];
  } catch (_) { list = []; }
  if (!list.length) {
    const legacy = readLegacyBackup();
    if (legacy && legacy.state) {
      list = [{
        id: `legacy-${legacy.backupAt || Date.now()}`,
        name: '旧版自动备份',
        reason: legacy.reason || 'legacy',
        backupAt: legacy.backupAt || Date.now(),
        backupDate: legacy.backupDate || dateKey(new Date(legacy.backupAt || Date.now())),
        sessions: (legacy.state.sessions || []).length,
        state: legacy.state,
      }];
      writeBackups(list);
    }
  }
  return list;
}
export function getLatestBackup() {
  const list = listBackups();
  if (!list.length) return null;
  const top = list[0];
  return { backupAt: top.backupAt, backupDate: top.backupDate, reason: top.reason, state: top.state };
}
function backupLabel(reason) {
  if (reason === 'auto-daily') return '每日自动';
  if (reason === 'pre-restore') return '恢复前保护';
  if (reason === 'pre-import') return '导入前保护';
  if (reason === 'pre-clear') return '清空前保护';
  if (reason === 'pre-batch') return '删除前保护';
  if (reason === 'pre-tag') return '标签操作前保护';
  if (reason === 'pre-audit') return '体检修复前保护';
  if (reason === 'pre-subject-delete') return '删除科目保护';
  if (reason === 'pre-subject-merge') return '合并科目保护';
  return '手动备份';
}
export function saveBackupSnapshot(reason = 'manual', name = '') {
  try {
    const payload = {
      id: uid(),
      name: String(name || '').trim().slice(0, 20) || backupLabel(reason),
      reason,
      backupAt: Date.now(),
      backupDate: dateKey(),
      sessions: state.sessions.length,
      subjects: state.subjects.length,
      state: cloneJSON(state),
    };
    writeBackups([payload, ...listBackups()]);
    if (window.AndroidApp && window.AndroidApp.saveBackupQuietly) {
      window.AndroidApp.saveBackupQuietly(`study-tracker-autobackup-${dateKey()}.json`, exportJSON());
    }
    return payload;
  } catch (err) {
    console.warn('[store] 自动备份保存失败', err);
    return null;
  }
}
export function removeBackup(id) {
  writeBackups(listBackups().filter((b) => b.id !== id));
}

/* ---------- 记录回收站（v1.27） ----------
   删除的单个/批量记录先放进这里，默认保留 30 天；最多 20 批 / 200 条，
   超出时从最旧的批次开始丢，避免回收站自己把存储吃满。 */
function readTrashRaw() {
  try {
    const raw = localStorage.getItem(TRASH_KEY);
    const list = raw ? JSON.parse(raw) : [];
    return Array.isArray(list) ? list : [];
  } catch (_) { return []; }
}
function writeTrash(list) {
  try { localStorage.setItem(TRASH_KEY, JSON.stringify(list)); }
  catch (err) { console.warn('[store] 回收站写入失败', err); }
}
function pruneTrashList(input) {
  const now = Date.now();
  const list = (Array.isArray(input) ? input : [])
    .filter((item) => item && Number(item.at) >= now - TRASH_TTL && Array.isArray(item.sessions) && item.sessions.length)
    .map((item) => ({
      ...item,
      id: item.id || uid(),
      at: Number(item.at) || 0,
      reason: String(item.reason || 'delete'),
      sessions: item.sessions.filter((s) => s && s.id),
    }))
    .filter((item) => item.sessions.length)
    .sort((a, b) => b.at - a.at);
  let total = list.reduce((n, item) => n + item.sessions.length, 0);
  while (list.length > TRASH_MAX_BATCHES) {
    total -= list.pop().sessions.length;
  }
  while (total > TRASH_MAX_SESSIONS && list.length) {
    const last = list[list.length - 1];
    const over = total - TRASH_MAX_SESSIONS;
    if (last.sessions.length <= over) {
      total -= last.sessions.length;
      list.pop();
    } else {
      last.sessions = last.sessions.slice(0, last.sessions.length - over);
      total -= over;
    }
  }
  return list;
}
export function listTrash() {
  const raw = readTrashRaw();
  const list = pruneTrashList(raw);
  if (JSON.stringify(list) !== JSON.stringify(raw)) writeTrash(list);
  return list.map((item) => ({
    ...item,
    count: item.sessions.length,
    totalMin: item.sessions.reduce((sum, s) => sum + (Number(s.minutes) || 0), 0),
  }));
}
export function trashStats() {
  const list = listTrash();
  return {
    batches: list.length,
    count: list.reduce((n, item) => n + item.count, 0),
  };
}
export function trashCount() { return trashStats().count; }
export function pushTrash(sessions, reason = 'delete', extra = {}) {
  const arr = (Array.isArray(sessions) ? sessions : [])
    .filter((s) => s && s.id)
    .map((s) => cloneJSON(s));
  if (!arr.length) return null;
  const item = {
    ...(extra && typeof extra === 'object' ? extra : {}),
    id: uid(),
    at: Date.now(),
    reason: String(reason || 'delete'),
    sessions: arr,
  };
  const list = pruneTrashList([item, ...readTrashRaw()]);
  writeTrash(list);
  return item;
}
function dropTrashSessions(ids) {
  const set = new Set((Array.isArray(ids) ? ids : []).map(String));
  if (!set.size) return;
  const raw = readTrashRaw();
  let changed = false;
  const next = [];
  raw.forEach((item) => {
    if (!item || !Array.isArray(item.sessions)) return;
    const kept = item.sessions.filter((s) => !set.has(String(s && s.id)));
    if (kept.length !== item.sessions.length) changed = true;
    if (kept.length) next.push({ ...item, sessions: kept });
  });
  if (changed) writeTrash(next);
}
export function restoreTrash(id) {
  const raw = readTrashRaw();
  const idx = raw.findIndex((item) => item && item.id === id);
  if (idx < 0) return { restored: 0, skipped: 0 };
  const batch = raw[idx];
  let restored = 0;
  let skipped = 0;
  let restoredSubject = null;
  // v1.30：删除科目时回收站里存了科目本身，恢复记录前先把科目放回去
  if (batch.subject && batch.subject.id && !state.subjects.some((x) => x.id === batch.subject.id)) {
    const sub = { goalMinWeek: 0, archived: false, ...cloneJSON(batch.subject) };
    state.subjects.push(sub);
    restoredSubject = sub;
  }
  (Array.isArray(batch.sessions) ? batch.sessions : []).forEach((s) => {
    if (!s || !s.id) return;
    if (state.sessions.some((x) => x.id === s.id)) { skipped += 1; return; }
    state.sessions.push({ ...s, tags: normTags(s.tags) });
    restored += 1;
  });
  raw.splice(idx, 1);
  writeTrash(raw);
  commit();
  return { restored, skipped, subject: restoredSubject };
}
export function removeTrash(id) {
  const raw = readTrashRaw();
  const hit = raw.find((item) => item && item.id === id);
  if (!hit) return 0;
  writeTrash(raw.filter((item) => !item || item.id !== id));
  return Array.isArray(hit.sessions) ? hit.sessions.length : 0;
}
export function clearTrash() {
  const raw = readTrashRaw();
  const count = raw.reduce((n, item) => n + (Array.isArray(item && item.sessions) ? item.sessions.length : 0), 0);
  writeTrash([]);
  return count;
}

export function checkAutoBackup() {
  if (state.settings.autoBackup === false) return;
  const today = dateKey();
  if (state.settings.lastBackupDate === today) return;
  const latest = listBackups()[0];
  if (latest && latest.reason === 'auto-daily' && latest.backupDate === today) {
    state.settings.lastBackupDate = today;   // 今天已有自动快照（例如用户清空后重建），不重复写
    save();
    return;
  }
  if (state.subjects.length > 0 || state.sessions.length > 0) {
    saveBackupSnapshot('auto-daily');
    state.settings.lastBackupDate = today;
    save();
  }
}

/* 恢复指定快照（不传 id 取最新一份）；恢复前先自动存一份“恢复前保护” */
export function restoreBackup(id) {
  const list = listBackups();
  const target = id ? list.find((b) => b.id === id) : list[0];
  if (!target || !target.state) throw new Error('没有可用的备份快照');
  saveBackupSnapshot('pre-restore');
  state = normalize(target.state);
  state.seeded = true;
  commit();
  return target;
}
export function restoreLatestBackup() {
  return restoreBackup(null);
}
