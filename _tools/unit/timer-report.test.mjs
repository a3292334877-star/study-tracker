import test from 'node:test';
import assert from 'node:assert/strict';

/* ------------------------------------------------------------------ *
 * Environment mocks (installed before the app modules are imported)  *
 * ------------------------------------------------------------------ */

const TIMER_KEY = 'study-tracker/timer';
const STATE_KEY = 'study-tracker/v1';
const BASE_CLOCK = 1_700_000_000_000;
let clock = BASE_CLOCK;

class LocalStorageMock {
  constructor() {
    this.data = new Map();
  }
  get length() { return this.data.size; }
  key(index) { return [...this.data.keys()][index] ?? null; }
  getItem(key) { return this.data.has(String(key)) ? this.data.get(String(key)) : null; }
  setItem(key, value) { this.data.set(String(key), String(value)); }
  removeItem(key) { this.data.delete(String(key)); }
  clear() { this.data.clear(); }
}

const storage = new LocalStorageMock();

function makeEventTarget() {
  const listeners = new Map();
  return {
    addEventListener(type, fn) {
      if (typeof fn !== 'function') return;
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    removeEventListener(type, fn) {
      const arr = listeners.get(type);
      if (!arr) return;
      const i = arr.indexOf(fn);
      if (i >= 0) arr.splice(i, 1);
    },
    dispatch(type, event = {}) {
      const arr = listeners.get(type);
      if (!arr) return;
      for (const fn of arr.slice()) fn({ type, ...event });
    },
    _listeners: listeners,
  };
}

function createRecordingContext() {
  const calls = [];
  const texts = [];
  const method = (name) => (...args) => { calls.push({ name, args }); };
  const ctx = {
    font: '',
    fillStyle: '',
    strokeStyle: '',
    textAlign: '',
    textBaseline: '',
    lineWidth: 1,
    globalAlpha: 1,
    save: method('save'),
    restore: method('restore'),
    scale: method('scale'),
    translate: method('translate'),
    fillRect: method('fillRect'),
    strokeRect: method('strokeRect'),
    clearRect: method('clearRect'),
    beginPath: method('beginPath'),
    closePath: method('closePath'),
    moveTo: method('moveTo'),
    lineTo: method('lineTo'),
    arc: method('arc'),
    arcTo: method('arcTo'),
    rect: method('rect'),
    roundRect: method('roundRect'),
    fill: method('fill'),
    stroke: method('stroke'),
    fillText(text, x, y) {
      calls.push({ name: 'fillText', args: [text, x, y] });
      texts.push(String(text));
    },
    measureText(text) {
      calls.push({ name: 'measureText', args: [text] });
      return { width: Array.from(String(text)).length * 10 };
    },
    createLinearGradient(...args) {
      calls.push({ name: 'createLinearGradient', args });
      return { addColorStop: method('addColorStop') };
    },
  };
  Object.defineProperty(ctx, '_calls', { value: calls });
  Object.defineProperty(ctx, '_texts', { value: texts });
  return ctx;
}

function createCanvas(options = {}) {
  const ctx = options.nullContext ? null : createRecordingContext();
  const canvas = {
    width: 0,
    height: 0,
    getContext() { return ctx; },
    toBlob(cb, type) {
      if (typeof options.toBlob === 'function') return options.toBlob.call(canvas, cb, type);
      cb(options.blob === undefined ? { size: 321, type } : options.blob);
    },
    toDataURL(type) {
      if (typeof options.toDataURL === 'function') return options.toDataURL.call(canvas, type);
      return 'data:image/png;base64,AAAA';
    },
  };
  Object.defineProperty(canvas, '_ctx', { value: ctx });
  return canvas;
}

function canvasWithoutGetContext() {
  return {
    width: 0,
    height: 0,
    toBlob(cb) { cb({ size: 1 }); },
    toDataURL() { return 'data:,x'; },
  };
}

const windowMock = makeEventTarget();
windowMock.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });

const documentMock = makeEventTarget();
Object.assign(documentMock, {
  hidden: false,
  activeElement: null,
  documentElement: { dataset: {} },
  body: { contains: () => true },
  querySelector: () => null,
  querySelectorAll: () => [],
  createElement(tag) {
    if (tag === 'canvas') return createCanvas();
    return { style: {}, setAttribute() {}, appendChild() {}, addEventListener() {}, removeEventListener() {} };
  },
});

globalThis.localStorage = storage;
globalThis.window = windowMock;
globalThis.document = documentMock;
globalThis.Date.now = () => clock;

const store = await import('../../js/store.js');
const timer = await import('../../js/timer.js');
const report = await import('../../js/report.js');

/* ------------------------------------------------------------------ *
 * Shared helpers                                                     *
 * ------------------------------------------------------------------ */

function baseSettings(extra = {}) {
  return {
    theme: 'auto',
    dailyGoalMin: 0,
    weeklyGoalMin: 0,
    monthlyGoalMin: 0,
    weekStart: 1,
    pomodoroMin: 25,
    pomodoroCycle: false,
    pomodoroShortMin: 5,
    pomodoroLongMin: 15,
    pomodoroRounds: 4,
    autoBackup: false,
    lastBackupDate: '',
    ...extra,
  };
}

function resetStore({ sessions = [], subjects = [], settings = {} } = {}) {
  const state = store.getState();
  state.sessions = sessions;
  state.subjects = subjects;
  state.settings = baseSettings(settings);
  state.templates = [];
  state.todos = [];
  state.planTemplates = [];
  state.reviews = {};
  state.memory = {};
  state.demo = false;
  state.seeded = true;
  store.emit();
}

function installTimerStub() {
  const stub = { cbs: new Map(), nextId: 1, started: 0, cleared: 0 };
  globalThis.setInterval = (fn, ms) => {
    const id = stub.nextId++;
    stub.cbs.set(id, { fn, ms });
    stub.started += 1;
    return id;
  };
  globalThis.clearInterval = (id) => {
    if (stub.cbs.delete(id)) stub.cleared += 1;
  };
  stub.latest = () => {
    const entries = [...stub.cbs.values()];
    return entries.length ? entries[entries.length - 1].fn : null;
  };
  return stub;
}

function beginTimerTest() {
  clock = BASE_CLOCK;
  documentMock.hidden = false;
  return installTimerStub();
}

function primeTimer(overrides = {}) {
  timer.reset({ silent: true });
  Object.assign(timer.getTimer(), {
    mode: 'focus',
    style: 'up',
    status: 'idle',
    targetMs: 25 * 60000,
    accumulatedMs: 0,
    startedAt: 0,
    subjectId: null,
    startedAtWall: 0,
    sessionId: null,
    targetReached: false,
    cycleRound: 1,
  }, overrides);
}

function setStoredTimer(value) {
  if (value === undefined) storage.removeItem(TIMER_KEY);
  else storage.setItem(TIMER_KEY, typeof value === 'string' ? value : JSON.stringify(value));
}

/* ------------------------------------------------------------------ *
 * timer.js                                                           *
 * ------------------------------------------------------------------ */

test('timer: initial state matches documented defaults', () => {
  const state = timer.getTimer();
  assert.equal(state.mode, 'focus');
  assert.equal(state.style, 'up');
  assert.equal(state.status, 'idle');
  assert.equal(state.targetMs, 25 * 60000);
  assert.equal(state.accumulatedMs, 0);
  assert.equal(state.startedAt, 0);
  assert.equal(state.subjectId, null);
  assert.equal(state.startedAtWall, 0);
  assert.equal(state.sessionId, null);
  assert.equal(state.targetReached, false);
  assert.equal(state.cycleRound, 1);
  assert.equal(timer.elapsedMs(), 0);
  assert.equal(timer.remainingMs(), 25 * 60000);
  assert.equal(timer.progress(), 0);
  assert.equal(timer.displayMs(), 0);
  assert.equal(timer.isActive(), false);
});

test('timer: MODES exposes the three labels', () => {
  assert.deepEqual(Object.keys(timer.MODES).sort(), ['focus', 'long', 'short']);
  assert.equal(timer.MODES.focus.label, '专注');
  assert.equal(timer.MODES.short.label, '短休息');
  assert.equal(timer.MODES.long.label, '长休息');
});

test('timer: configure applies mode, style, target and subject', () => {
  beginTimerTest();
  primeTimer();
  assert.equal(timer.configure({ mode: 'short' }), true);
  let state = timer.getTimer();
  assert.equal(state.mode, 'short');
  assert.equal(state.style, 'down');
  assert.equal(state.targetMs, 5 * 60000);
  assert.equal(state.status, 'idle');
  assert.equal(timer.elapsedMs(), 0);

  timer.configure({ mode: 'long' });
  state = timer.getTimer();
  assert.equal(state.mode, 'long');
  assert.equal(state.targetMs, 15 * 60000);

  timer.configure({ mode: 'focus', style: 'down', targetMin: '2', subjectId: 'sub-1' });
  state = timer.getTimer();
  assert.equal(state.mode, 'focus');
  assert.equal(state.style, 'down');
  assert.equal(state.targetMs, 2 * 60000);
  assert.equal(state.subjectId, 'sub-1');
});

test('timer: non-focus modes force countdown style even when up requested', () => {
  beginTimerTest();
  primeTimer();
  timer.configure({ mode: 'short', style: 'up' });
  assert.equal(timer.getTimer().style, 'down');
});

test('timer: configure ignores unknown mode/style but still resets', () => {
  beginTimerTest();
  primeTimer({ mode: 'focus', style: 'up', targetMs: 90000 });
  const result = timer.configure({ mode: 'bogus', style: 'sideways' });
  assert.equal(result, true);
  const state = timer.getTimer();
  assert.equal(state.mode, 'focus');
  assert.equal(state.style, 'up');
  assert.equal(state.targetMs, 90000);
  assert.equal(state.status, 'idle');
  assert.equal(state.accumulatedMs, 0);
});

test('timer: configure sanitizes targetMin values', () => {
  beginTimerTest();
  primeTimer();
  timer.configure({ targetMin: 0 });
  assert.equal(timer.getTimer().targetMs, 25 * 60000);
  timer.configure({ targetMin: -5 });
  assert.equal(timer.getTimer().targetMs, 25 * 60000);
  timer.configure({ targetMin: '12.6' });
  assert.equal(timer.getTimer().targetMs, 13 * 60000);
  timer.configure({ mode: 'short', targetMin: '0' });
  assert.equal(timer.getTimer().targetMs, 5 * 60000);
});

test('timer: configure refuses while running and keeps target', () => {
  beginTimerTest();
  primeTimer();
  timer.start();
  const before = timer.getTimer().targetMs;
  assert.equal(timer.configure({ targetMin: 5 }), false);
  assert.equal(timer.getTimer().targetMs, before);
  assert.equal(timer.getTimer().status, 'running');
});

test('timer: stopwatch display tracks elapsed time', () => {
  beginTimerTest();
  primeTimer();
  timer.configure({ style: 'up', targetMin: 50 });
  timer.start();
  clock += 90 * 1000;
  assert.equal(timer.elapsedMs(), 90 * 1000);
  assert.equal(timer.displayMs(), 90 * 1000);
  assert.equal(timer.remainingMs(), 50 * 60000 - 90 * 1000);
  assert.ok(Math.abs(timer.progress() - (90 * 1000) / (50 * 60000)) < 1e-9);
});

test('timer: countdown display tracks remaining time', () => {
  beginTimerTest();
  primeTimer();
  timer.configure({ style: 'down', targetMin: 2 });
  timer.start();
  clock += 30 * 1000;
  assert.equal(timer.elapsedMs(), 30 * 1000);
  assert.equal(timer.remainingMs(), 2 * 60000 - 30 * 1000);
  assert.equal(timer.displayMs(), 2 * 60000 - 30 * 1000);
  assert.equal(timer.progress(), 0.25);
});

test('timer: progress clamps and guards zero target', () => {
  beginTimerTest();
  primeTimer({ accumulatedMs: 120000, targetMs: 60000 });
  assert.equal(timer.progress(), 1);
  assert.equal(timer.remainingMs(), 0);
  timer.getTimer().targetMs = 0;
  assert.equal(timer.progress(), 0);
  assert.equal(timer.remainingMs(), 0);
});

test('timer: isActive reflects running state or accumulated time', () => {
  beginTimerTest();
  primeTimer();
  assert.equal(timer.isActive(), false);
  primeTimer({ status: 'paused', accumulatedMs: 1000 });
  assert.equal(timer.isActive(), true);
  primeTimer({ status: 'running' });
  assert.equal(timer.isActive(), true);
});

test('timer: start initializes session ids and a ticker once', () => {
  const stub = beginTimerTest();
  primeTimer();
  timer.start();
  const state = timer.getTimer();
  assert.equal(state.status, 'running');
  assert.equal(state.startedAt, clock);
  assert.equal(state.startedAtWall, clock);
  assert.ok(state.sessionId);
  assert.equal(stub.started, 1);
  timer.start();
  assert.equal(stub.started, 1);
});

test('timer: pause/resume accumulates time and clears ticker', () => {
  const stub = beginTimerTest();
  primeTimer();
  timer.start();
  clock += 60 * 1000;
  timer.pause();
  assert.equal(timer.getTimer().status, 'paused');
  assert.equal(timer.getTimer().accumulatedMs, 60 * 1000);
  assert.equal(timer.getTimer().startedAt, 0);
  assert.equal(timer.elapsedMs(), 60 * 1000);
  assert.ok(stub.cleared >= 1);

  clock += 30 * 1000;
  timer.start();
  assert.equal(timer.getTimer().status, 'running');
  assert.equal(timer.getTimer().startedAt, clock);
  clock += 30 * 1000;
  assert.equal(timer.elapsedMs(), 90 * 1000);
});

test('timer: pause is a no-op when not running', () => {
  beginTimerTest();
  primeTimer();
  const before = JSON.stringify(timer.getTimer());
  timer.pause();
  assert.equal(JSON.stringify(timer.getTimer()), before);
});

test('timer: toggle starts and pauses', () => {
  beginTimerTest();
  primeTimer();
  timer.toggle();
  assert.equal(timer.getTimer().status, 'running');
  timer.toggle();
  assert.equal(timer.getTimer().status, 'paused');
});

test('timer: reset clears progress and issues a new session id', () => {
  beginTimerTest();
  primeTimer({ status: 'paused', accumulatedMs: 1234, targetReached: true, cycleRound: 4 });
  timer.reset();
  const state = timer.getTimer();
  assert.equal(state.status, 'idle');
  assert.equal(state.accumulatedMs, 0);
  assert.equal(state.startedAt, 0);
  assert.equal(state.startedAtWall, 0);
  assert.equal(state.targetReached, false);
  assert.ok(state.sessionId);
});

test('timer: finish logs a focus session of at least one minute', () => {
  beginTimerTest();
  resetStore();
  primeTimer({ accumulatedMs: 25 * 60000, subjectId: 'm1', startedAtWall: clock - 25 * 60000 });
  const before = store.getState().sessions.length;
  const result = timer.finish();
  assert.equal(result.ok, true);
  assert.equal(result.minutes, 25);
  assert.equal(result.wasFocus, true);
  assert.ok(result.sessionId);
  const sessions = store.getState().sessions;
  assert.equal(sessions.length, before + 1);
  const last = sessions[sessions.length - 1];
  assert.equal(last.minutes, 25);
  assert.equal(last.subjectId, 'm1');
  assert.notEqual(timer.getTimer().sessionId, result.sessionId);
  assert.equal(timer.getTimer().status, 'idle');
  assert.equal(timer.getTimer().accumulatedMs, 0);
});

test('timer: finish skips logging when under a minute', () => {
  beginTimerTest();
  resetStore();
  primeTimer({ accumulatedMs: 20 * 1000 });
  const before = store.getState().sessions.length;
  const result = timer.finish();
  assert.equal(result.ok, false);
  assert.equal(result.minutes, 0);
  assert.equal(result.wasFocus, true);
  assert.equal(store.getState().sessions.length, before);
});

test('timer: finish never logs non-focus modes', () => {
  beginTimerTest();
  resetStore();
  primeTimer({ mode: 'short', style: 'down', accumulatedMs: 10 * 60000 });
  const before = store.getState().sessions.length;
  const result = timer.finish();
  assert.equal(result.ok, false);
  assert.equal(result.wasFocus, false);
  assert.equal(store.getState().sessions.length, before);
});

test('timer: finish clears the targetReached flag', () => {
  beginTimerTest();
  resetStore();
  primeTimer({ accumulatedMs: 5 * 60000, targetReached: true });
  timer.finish();
  assert.equal(timer.getTimer().targetReached, false);
});

test('timer: stopwatch target crossing sets targetReached once', () => {
  const stub = beginTimerTest();
  resetStore();
  primeTimer({ style: 'up', targetMs: 60 * 60000 });
  const before = store.getState().sessions.length;
  timer.start();
  clock += 61 * 60000;
  const cb = stub.latest();
  assert.equal(typeof cb, 'function');
  cb();
  assert.equal(timer.getTimer().targetReached, true);
  assert.equal(store.getState().sessions.length, before);
  cb();
  assert.equal(timer.getTimer().targetReached, true);
  assert.equal(store.getState().sessions.length, before);
});

test('timer: countdown completes exactly once even if tick repeats', () => {
  const stub = beginTimerTest();
  resetStore();
  primeTimer({ style: 'down', targetMs: 60 * 60000, accumulatedMs: 60 * 60000 });
  const before = store.getState().sessions.length;
  let completed = 0;
  const unsubscribe = timer.subscribeTimer((_state, extra) => {
    if (extra && extra.completed) completed += 1;
  });
  timer.start();
  const cb = stub.latest();
  cb();
  assert.equal(completed, 1);
  assert.equal(store.getState().sessions.length, before + 1);
  assert.equal(timer.getTimer().status, 'idle');
  cb();
  assert.equal(completed, 1);
  assert.equal(store.getState().sessions.length, before + 1);
  unsubscribe();
});

test('timer: ticker stops when the document becomes hidden', () => {
  const stub = beginTimerTest();
  primeTimer({ style: 'down', targetMs: 60 * 60000 });
  timer.start();
  assert.ok(stub.started >= 1);
  documentMock.hidden = true;
  const cb = stub.latest();
  cb();
  assert.equal(stub.cbs.size, 0);
});

test('timer: pomodoro cycle auto-advances focus -> short rest -> focus', () => {
  const stub = beginTimerTest();
  resetStore({ settings: { pomodoroCycle: true, pomodoroMin: 25, pomodoroShortMin: 5, pomodoroLongMin: 15, pomodoroRounds: 4 } });
  primeTimer({ style: 'down', targetMs: 25 * 60000, accumulatedMs: 25 * 60000, cycleRound: 1 });
  const before = store.getState().sessions.length;
  const completed = [];
  const unsubscribe = timer.subscribeTimer((_state, extra) => {
    if (extra && extra.completed) completed.push(extra);
  });
  timer.start();
  stub.latest()();
  let state = timer.getTimer();
  assert.equal(state.mode, 'short');
  assert.equal(state.status, 'running');
  assert.equal(state.targetMs, 5 * 60000);
  assert.equal(state.cycleRound, 1);
  assert.equal(store.getState().sessions.length, before + 1);
  assert.equal(completed.length, 1);
  assert.equal(completed[0].cycle.mode, 'short');

  state.accumulatedMs = 5 * 60000;
  stub.latest()();
  state = timer.getTimer();
  assert.equal(state.mode, 'focus');
  assert.equal(state.status, 'running');
  assert.equal(state.targetMs, 25 * 60000);
  assert.equal(state.cycleRound, 2);
  assert.equal(store.getState().sessions.length, before + 1);
  assert.equal(completed.length, 2);
  assert.equal(completed[1].cycle.mode, 'focus');
  unsubscribe();
});

test('timer: getCycle reads settings and current round', () => {
  beginTimerTest();
  resetStore({ settings: { pomodoroCycle: true, pomodoroMin: 30, pomodoroShortMin: 7, pomodoroLongMin: 20, pomodoroRounds: 3 } });
  primeTimer({ cycleRound: 2 });
  assert.deepEqual(timer.getCycle(), {
    enabled: true, focusMin: 30, shortMin: 7, longMin: 20, roundsPerLong: 3, round: 2,
  });
});

test('timer: planNextPhase covers focus and rest transitions', () => {
  assert.deepEqual(
    timer.planNextPhase({ mode: 'focus', round: 1, roundsPerLong: 4, focusMin: 25, shortMin: 5, longMin: 15 }),
    { mode: 'short', targetMin: 5, round: 1 },
  );
  assert.deepEqual(
    timer.planNextPhase({ mode: 'focus', round: 4, roundsPerLong: 4, focusMin: 25, shortMin: 5, longMin: 15 }),
    { mode: 'long', targetMin: 15, round: 4 },
  );
  assert.deepEqual(
    timer.planNextPhase({ mode: 'short', round: 1, roundsPerLong: 4, focusMin: 25, shortMin: 5, longMin: 15 }),
    { mode: 'focus', targetMin: 25, round: 2 },
  );
  assert.deepEqual(
    timer.planNextPhase({ mode: 'long', round: 3, roundsPerLong: 4, focusMin: 25, shortMin: 5, longMin: 15 }),
    { mode: 'focus', targetMin: 25, round: 4 },
  );
  assert.deepEqual(
    timer.planNextPhase({ mode: 'short', round: 4, roundsPerLong: 4, focusMin: 25, shortMin: 5, longMin: 15 }),
    { mode: 'focus', targetMin: 25, round: 1 },
  );
  assert.deepEqual(timer.planNextPhase({ mode: 'focus' }), { mode: 'short', targetMin: 5, round: 1 });
});

test('timer: restartCycle resets round to one', () => {
  beginTimerTest();
  primeTimer({ cycleRound: 5 });
  timer.restartCycle();
  assert.equal(timer.getTimer().cycleRound, 1);
});

test('timer: setSubject updates and persists the subject', () => {
  beginTimerTest();
  primeTimer();
  timer.setSubject('subject-9');
  assert.equal(timer.getTimer().subjectId, 'subject-9');
  const raw = storage.getItem(TIMER_KEY);
  assert.ok(raw);
  assert.equal(JSON.parse(raw).subjectId, 'subject-9');
});

test('timer: subscribeTimer returns a working unsubscribe', () => {
  beginTimerTest();
  primeTimer();
  let calls = 0;
  const unsubscribe = timer.subscribeTimer(() => { calls += 1; });
  timer.setSubject('a');
  assert.equal(calls, 1);
  unsubscribe();
  timer.setSubject('b');
  assert.equal(calls, 1);
});

test('timer: notify is safe without Notification support', () => {
  delete windowMock.Notification;
  delete globalThis.Notification;
  assert.doesNotThrow(() => timer.notify('title', 'body'));
  assert.doesNotThrow(() => timer.requestNotifyPermission());
});

test('timer: notify dispatches when permission is granted', () => {
  const seen = [];
  function FakeNotification(title, options) { seen.push({ title, options }); }
  FakeNotification.permission = 'granted';
  windowMock.Notification = FakeNotification;
  globalThis.Notification = FakeNotification;
  timer.notify('完成', '好的');
  assert.equal(seen.length, 1);
  assert.equal(seen[0].title, '完成');
  assert.equal(seen[0].options.body, '好的');
  delete windowMock.Notification;
  delete globalThis.Notification;
});

/* ---------------------- restore / loadTimer ----------------------- */

test('timer: restore falls back to defaults when nothing is stored', () => {
  beginTimerTest();
  resetStore();
  primeTimer();
  setStoredTimer(undefined);
  timer.restore();
  assert.equal(timer.getTimer().targetMs, 25 * 60000);
  assert.ok(timer.getTimer().sessionId);
});

test('timer: restore tolerates corrupt JSON', () => {
  beginTimerTest();
  resetStore();
  primeTimer();
  setStoredTimer('{not valid json');
  assert.doesNotThrow(() => timer.restore());
  assert.equal(timer.getTimer().targetMs, 25 * 60000);
});

test('timer: restore sanitizes invalid and negative stored values', () => {
  beginTimerTest();
  resetStore();
  primeTimer();
  setStoredTimer({
    mode: 'weird',
    style: 'sideways',
    status: 'zombie',
    targetMs: 0,
    accumulatedMs: -500,
    startedAt: 'bad',
    startedAtWall: 'bad',
    sessionId: '',
    cycleRound: 0,
    targetReached: 'yes',
  });
  timer.restore();
  const state = timer.getTimer();
  assert.equal(state.mode, 'focus');
  assert.equal(state.style, 'down');
  assert.equal(state.status, 'idle');
  assert.equal(state.targetMs, 25 * 60000);
  assert.equal(state.accumulatedMs, 0);
  assert.equal(state.startedAt, 0);
  assert.equal(state.startedAtWall, 0);
  assert.equal(state.cycleRound, 1);
  assert.equal(state.targetReached, false);
  assert.ok(state.sessionId);
});

test('timer: restore keeps valid numeric fields', () => {
  beginTimerTest();
  resetStore();
  primeTimer();
  setStoredTimer({
    mode: 'focus',
    style: 'up',
    status: 'paused',
    targetMs: 1800000,
    accumulatedMs: 59000,
    startedAt: 0,
    startedAtWall: 12345,
    sessionId: 'saved-session',
    targetReached: true,
    cycleRound: 7,
  });
  timer.restore();
  const state = timer.getTimer();
  assert.equal(state.targetMs, 30 * 60000);
  assert.equal(state.accumulatedMs, 59000);
  assert.equal(state.startedAtWall, 12345);
  assert.equal(state.sessionId, 'saved-session');
  assert.equal(state.targetReached, true);
  assert.equal(state.cycleRound, 7);
  assert.equal(state.status, 'paused');
  assert.equal(state.style, 'up');
});

test('timer: restore falls back on non-numeric target and forces rest style', () => {
  beginTimerTest();
  resetStore();
  primeTimer();
  setStoredTimer({ mode: 'short', style: 'up', status: 'idle', targetMs: 'oops', accumulatedMs: 0, cycleRound: 1 });
  timer.restore();
  assert.equal(timer.getTimer().targetMs, 5 * 60000);
  assert.equal(timer.getTimer().style, 'down');
});

test('timer: restore restarts ticker for a running stopwatch', () => {
  const stub = beginTimerTest();
  resetStore();
  primeTimer();
  setStoredTimer({
    mode: 'focus',
    style: 'up',
    status: 'running',
    targetMs: 25 * 60000,
    accumulatedMs: 0,
    startedAt: clock,
    startedAtWall: clock,
    sessionId: 'run-up',
    targetReached: false,
    cycleRound: 1,
  });
  timer.restore();
  assert.equal(timer.getTimer().status, 'running');
  assert.ok(stub.started >= 1);
});

test('timer: restore completes an expired running countdown', () => {
  beginTimerTest();
  resetStore();
  primeTimer();
  const before = store.getState().sessions.length;
  setStoredTimer({
    mode: 'focus',
    style: 'down',
    status: 'running',
    targetMs: 60000,
    accumulatedMs: 60000,
    startedAt: clock,
    startedAtWall: clock - 60000,
    sessionId: 'run-down',
    targetReached: false,
    cycleRound: 1,
  });
  timer.restore();
  assert.equal(store.getState().sessions.length, before + 1);
  assert.equal(timer.getTimer().status, 'idle');
});

test('store: saveTimer/loadTimer round-trip and corrupt handling', () => {
  storage.removeItem(TIMER_KEY);
  assert.equal(store.loadTimer(), null);
  store.saveTimer({ status: 'paused', accumulatedMs: 42 });
  assert.deepEqual(store.loadTimer(), { status: 'paused', accumulatedMs: 42 });
  storage.setItem(TIMER_KEY, '{broken');
  assert.equal(store.loadTimer(), null);
  store.saveTimer(null);
  assert.equal(storage.getItem(TIMER_KEY), null);
});

/* -------------------- pagehide / visibility ---------------------- */

test('timer: pagehide persists the current state', () => {
  beginTimerTest();
  resetStore();
  primeTimer();
  storage.removeItem(TIMER_KEY);
  const state = timer.getTimer();
  state.sessionId = 'pagehide-test';
  state.status = 'paused';
  state.accumulatedMs = 1234;
  state.mode = 'focus';
  state.cycleRound = 2;
  windowMock.dispatch('pagehide');
  const raw = storage.getItem(TIMER_KEY);
  assert.ok(raw);
  const saved = JSON.parse(raw);
  assert.equal(saved.sessionId, 'pagehide-test');
  assert.equal(saved.accumulatedMs, 1234);
  assert.equal(saved.cycleRound, 2);
});

test('timer: visibilitychange hidden stops the ticker', () => {
  const stub = beginTimerTest();
  resetStore();
  primeTimer({ style: 'down', targetMs: 60000 });
  timer.start();
  assert.ok(stub.started >= 1);
  documentMock.hidden = true;
  documentMock.dispatch('visibilitychange');
  assert.equal(stub.cleared, 1);
  documentMock.hidden = false;
});

test('timer: visibilitychange visible resumes the ticker', () => {
  const stub = beginTimerTest();
  resetStore();
  primeTimer({ style: 'down', targetMs: 60000 });
  documentMock.hidden = true;
  timer.start();
  assert.equal(stub.started, 0);
  documentMock.hidden = false;
  documentMock.dispatch('visibilitychange');
  assert.ok(stub.started >= 1);
  assert.equal(timer.getTimer().status, 'running');
});

test('timer: visibilitychange visible completes an expired countdown', () => {
  beginTimerTest();
  resetStore();
  primeTimer({ style: 'down', targetMs: 60000, accumulatedMs: 60000 });
  documentMock.hidden = true;
  timer.start();
  const before = store.getState().sessions.length;
  documentMock.hidden = false;
  documentMock.dispatch('visibilitychange');
  assert.equal(store.getState().sessions.length, before + 1);
  assert.equal(timer.getTimer().status, 'idle');
});

/* ------------------------------------------------------------------ *
 * report.js fixtures                                                 *
 * ------------------------------------------------------------------ */

function ts(year, month, day, hour = 12) {
  return new Date(year, month - 1, day, hour).getTime();
}

function makeSubject(id, name, extra = {}) {
  return { id, name, emoji: '📘', color: '#4f6df5', goalMinWeek: 0, archived: false, ...extra };
}

function makeSession(id, subjectId, year, month, day, hour, minutes, title = '', tags = []) {
  const end = ts(year, month, day, hour);
  return {
    id,
    subjectId,
    start: end - minutes * 60000,
    end,
    minutes,
    title,
    note: '',
    tags,
    demo: false,
  };
}

const WEEK_REF = new Date(2026, 4, 15, 12, 0);

function richWeek() {
  resetStore({
    subjects: [
      makeSubject('m1', '高等数学', { emoji: '📐', color: '#4f6df5', goalMinWeek: 300 }),
      makeSubject('p2', '物理', { emoji: '🧪', color: '#12b76a' }),
    ],
    sessions: [
      makeSession('s1', 'm1', 2026, 5, 11, 10, 60, '微积分基础', ['数学', '计算']),
      makeSession('s2', 'm1', 2026, 5, 12, 15, 60, '微积分基础', ['数学']),
      makeSession('s3', 'p2', 2026, 5, 13, 9, 30, '力学复习', ['物理']),
      makeSession('s4', null, 2026, 5, 15, 20, 15, '', []),
      makeSession('s5', 'm1', 2026, 5, 20, 10, 99, '周外记录', ['数学']),
    ],
    settings: { dailyGoalMin: 45, weeklyGoalMin: 600 },
  });
  return report.weekData(1, WEEK_REF);
}

function emptyWeek() {
  resetStore({ sessions: [], subjects: [], settings: {} });
  return report.weekData(1, WEEK_REF);
}

function yearRich() {
  return {
    year: 2026,
    totalMin: 12345,
    count: 120,
    activeDays: 200,
    longest: 30,
    bestDay: { min: 480 },
    subjects: [
      { emoji: '📐', name: '高等数学', min: 5000, color: '#4f6df5' },
      { emoji: '🗣️', name: '英语', min: 3200, color: '#12b76a' },
      { emoji: '🧪', name: '物理', min: 2500, color: '#f79009' },
      { emoji: '🔬', name: '化学', min: 1600, color: '#f04438' },
    ],
    tags: ['微积分', '线性代数', '量子力学', '有机化学', '词汇', '长难句'].map((name) => ({ name })),
    byMonth: Array.from({ length: 12 }, (_, i) => ({ min: i * 300 })),
  };
}

function yearEmpty() {
  return {
    year: 2026,
    totalMin: 0,
    count: 0,
    activeDays: 0,
    longest: 0,
    bestDay: null,
    subjects: [],
    tags: [],
    byMonth: Array.from({ length: 12 }, () => ({ min: 0 })),
  };
}

function monthRich() {
  return {
    year: 2026,
    month: 5,
    dim: 31,
    label: '2026年5月',
    totalMin: 5000,
    count: 40,
    activeDays: 20,
    avgPerActive: 250,
    goalMetDays: 12,
    longest: 15,
    weekStart: 1,
    subjects: [
      { emoji: '📐', name: '高等数学', min: 2000, color: '#4f6df5' },
      { emoji: '🗣️', name: '英语', min: 1500, color: '#12b76a' },
      { emoji: '🧪', name: '物理', min: 1000, color: '#f79009' },
      { emoji: '🔬', name: '化学', min: 500, color: '#f04438' },
    ],
    tags: ['微积分', '线性代数', '量子力学', '有机化学', '词汇', '长难句'].map((name) => ({ name })),
    byDay: Array.from({ length: 31 }, (_, i) => ({
      day: i + 1,
      level: i % 5,
      goalMet: i % 3 === 0,
      minutes: (i % 5) * 30,
    })),
  };
}

function monthEmpty() {
  return {
    year: 2026,
    month: 5,
    dim: 31,
    label: '2026年5月',
    totalMin: 0,
    count: 0,
    activeDays: 0,
    avgPerActive: 0,
    goalMetDays: 0,
    longest: 0,
    weekStart: 1,
    subjects: [],
    tags: [],
    byDay: Array.from({ length: 31 }, (_, i) => ({ day: i + 1, level: 0, goalMet: false, minutes: 0 })),
  };
}

function streakRich() {
  return {
    streak: 12,
    longest: 20,
    totalMin: 900,
    days: Array.from({ length: 7 }, (_, i) => ({
      key: `2026-05-${10 + i}`,
      date: new Date(2026, 4, 10 + i),
      minutes: i === 2 ? 0 : i * 20,
    })),
  };
}

function streakEmpty() {
  return { streak: 0, longest: 0, totalMin: 0, days: [] };
}

function achievementsRich() {
  return {
    unlocked: 8,
    total: 20,
    items: Array.from({ length: 10 }, (_, i) => ({
      icon: '🏆',
      title: `成就${i + 1}`,
      desc: i % 2 === 0 ? '完成第一阶段挑战' : '连续坚持很多天',
      unlocked: i < 8,
    })),
  };
}

function achievementsEmpty() {
  return { unlocked: 0, total: 0, items: [] };
}

function assertPosterRendered(canvas, expectedTexts = []) {
  assert.equal(canvas.width, 750 * 2);
  assert.ok(Number.isFinite(canvas.height) && canvas.height > 0);
  const ctx = canvas._ctx;
  assert.ok(ctx._calls.some((c) => c.name === 'save'));
  assert.ok(ctx._calls.some((c) => c.name === 'restore'));
  assert.ok(ctx._calls.some((c) => c.name === 'createLinearGradient'));
  assert.ok(ctx._calls.some((c) => c.name === 'fillRect'));
  assert.ok(ctx._calls.some((c) => c.name === 'fillText'));
  for (const expected of expectedTexts) {
    assert.ok(ctx._texts.some((t) => t.includes(expected)), `expected drawing to include "${expected}"`);
  }
}

/* ------------------------------------------------------------------ *
 * report.js — weekData / weeklyText                                  *
 * ------------------------------------------------------------------ */

test('report: weekData aggregates an empty week safely', () => {
  const data = emptyWeek();
  assert.equal(data.totalMin, 0);
  assert.equal(data.count, 0);
  assert.equal(data.activeDays, 0);
  assert.equal(data.avg, 0);
  assert.deepEqual(data.subjects, []);
  assert.deepEqual(data.highlights, []);
  assert.equal(data.daily.length, 7);
  assert.ok(data.daily.every((d) => d.minutes === 0 && d.count === 0 && d.goalMet === false));
  assert.equal(data.goalPct, 0);
  assert.equal(data.bestDay, null);
  assert.equal(data.peakHour, -1);
  assert.deepEqual(data.tags, []);
  assert.equal(data.goalTotal, 0);
  assert.equal(data.goalMet, 0);
});

test('report: weekData aggregates subjects, tags, heights and goals', () => {
  const data = richWeek();
  assert.equal(data.totalMin, 165);
  assert.equal(data.count, 4);
  assert.equal(data.activeDays, 4);
  assert.equal(data.avg, 41);
  assert.equal(data.rangeText, '5月11日 - 5月17日');
  assert.equal(data.peakHour, 9);
  assert.equal(data.bestDay.key, '2026-05-11');
  assert.equal(data.bestDay.minutes, 60);
  assert.equal(data.goalPct, 28);
  assert.equal(data.goalTotal, 1);
  assert.equal(data.goalMet, 0);

  assert.deepEqual(data.subjects.map((s) => s.name), ['高等数学', '物理', '未分类']);
  assert.deepEqual(data.subjects.map((s) => s.min), [120, 30, 15]);
  assert.equal(data.subjects[2].emoji, '📘');

  assert.deepEqual(data.highlights, ['微积分基础', '力学复习']);
  assert.deepEqual(data.tags.map((t) => t.name), ['数学', '计算', '物理']);
  assert.deepEqual(data.tags.map((t) => t.count), [2, 1, 1]);

  const monday = data.daily[0];
  assert.equal(monday.key, '2026-05-11');
  assert.equal(monday.minutes, 60);
  assert.equal(monday.count, 1);
  assert.equal(monday.goalMet, true);
  assert.equal(data.daily[4].minutes, 15);
  assert.equal(data.daily[4].goalMet, false);
});

test('report: weeklyText includes totals, subjects and highlights', () => {
  const text = report.weeklyText(richWeek());
  assert.equal(typeof text, 'string');
  assert.ok(text.includes('📚 我的学习周报'));
  assert.ok(text.includes('5月11日 - 5月17日'));
  assert.ok(text.includes('累计学习 2h45m'));
  assert.ok(text.includes('4 条记录'));
  assert.ok(text.includes('周总目标'));
  assert.ok(text.includes('周目标达成 0/1 个科目'));
  assert.ok(text.includes('📐 高等数学：2h'));
  assert.ok(text.includes('微积分基础'));
  assert.ok(text.includes('—— 来自「学习记录」App'));
});

test('report: weeklyText omits goal sections for an empty week', () => {
  const text = report.weeklyText(emptyWeek());
  assert.ok(text.includes('📚 我的学习周报'));
  assert.ok(!text.includes('周总目标'));
  assert.ok(!text.includes('周目标达成'));
  assert.ok(!text.includes('科目分布'));
  assert.ok(!text.includes('本周学了'));
});

function planWeekWithTasks() {
  resetStore({
    subjects: [makeSubject('m1', '高等数学', { goalMinWeek: 300 })],
    sessions: [
      makeSession('s1', 'm1', 2026, 5, 11, 10, 60, '微积分', ['数学']),
      makeSession('s2', 'm1', 2026, 5, 12, 15, 45, '习题', ['数学']),
    ],
  });
  const first = store.addTodo('Plan A', '2026-05-11');
  store.setTodoMinutes(first.id, 60);
  store.toggleTodo(first.id);
  const second = store.addTodo('Plan B', '2026-05-13');
  store.setTodoMinutes(second.id, 40);
  store.addTodo('Plan C', '2026-05-17');
  return report.weekData(1, WEEK_REF);
}

test('report: weekData includes accurate weekly plan stats', () => {
  const data = planWeekWithTasks();
  assert.deepEqual(data.plan, {
    total: 3,
    done: 1,
    pct: 33,
    estMin: 100,
    actualMin: 105,
    diffMin: 5,
  });
});

test('report: weeklyText includes the plan summary when a weekly plan exists', () => {
  const data = planWeekWithTasks();
  assert.ok(data.plan.total > 0);
  const text = report.weeklyText(data);
  assert.ok(text.includes('本周计划：完成 1/3 项（33%） · 预计 1h40m / 实际 1h45m'));
});

test('report: weeklyText omits the plan summary when there is no weekly plan', () => {
  const data = emptyWeek();
  assert.equal(data.plan.total, 0);
  const text = report.weeklyText(data);
  assert.ok(!text.includes('本周计划'));
});

/* ------------------------------------------------------------------ *
 * report.js — poster generators                                      *
 * ------------------------------------------------------------------ */

test('report: drawWeeklyPoster renders empty data', () => {
  const canvas = createCanvas();
  const out = report.drawWeeklyPoster(canvas, emptyWeek());
  assert.equal(out, canvas);
  assertPosterRendered(canvas, ['累计学习', '学习记录']);
});

test('report: drawWeeklyPoster renders rich data with goals and CJK text', () => {
  const canvas = createCanvas();
  const out = report.drawWeeklyPoster(canvas, richWeek());
  assert.equal(out, canvas);
  assertPosterRendered(canvas, ['累计学习', '周目标达成', '高等数学', '微积分基础']);
});

test('report: drawWeeklyPoster truncates overlong CJK highlights', () => {
  const longTitle = '深度学习中的反向传播算法与梯度下降优化方法详解'.repeat(4);
  resetStore({
    subjects: [makeSubject('m1', '高等数学', { emoji: '📐', goalMinWeek: 300 })],
    sessions: [makeSession('long', 'm1', 2026, 5, 12, 10, 90, longTitle, ['数学'])],
    settings: { dailyGoalMin: 45, weeklyGoalMin: 600 },
  });
  const canvas = createCanvas();
  report.drawWeeklyPoster(canvas, report.weekData(1, WEEK_REF));
  assert.ok(canvas._ctx._texts.some((t) => t.endsWith('…')), 'expected truncated text with ellipsis');
});

test('report: drawStreakCard renders empty and rich data', () => {
  const emptyCanvas = createCanvas();
  assert.equal(report.drawStreakCard(emptyCanvas, streakEmpty()), emptyCanvas);
  assertPosterRendered(emptyCanvas, ['连续打卡', '最长连续']);

  const richCanvas = createCanvas();
  assert.equal(report.drawStreakCard(richCanvas, streakRich()), richCanvas);
  assertPosterRendered(richCanvas, ['连续打卡', '最近 7 天', '累计学习']);
});

test('report: drawYearPoster renders empty and rich data', () => {
  const emptyCanvas = createCanvas();
  assert.equal(report.drawYearPoster(emptyCanvas, yearEmpty()), emptyCanvas);
  assertPosterRendered(emptyCanvas, ['年 度 回 顾', '月度节奏', '学习天数']);

  const richCanvas = createCanvas();
  assert.equal(report.drawYearPoster(richCanvas, yearRich()), richCanvas);
  assertPosterRendered(richCanvas, ['年 度 回 顾', '科目排行', '常用标签', '高等数学']);
});

test('report: drawMonthPoster renders empty and rich data', () => {
  const emptyCanvas = createCanvas();
  assert.equal(report.drawMonthPoster(emptyCanvas, monthEmpty()), emptyCanvas);
  assertPosterRendered(emptyCanvas, ['学 习 月 报', '本月日历', '学习天数']);

  const richCanvas = createCanvas();
  assert.equal(report.drawMonthPoster(richCanvas, monthRich()), richCanvas);
  assertPosterRendered(richCanvas, ['学 习 月 报', '本月日历', '科目排行', '常用标签']);
});

test('report: drawAchievementPoster renders empty and rich data', () => {
  const emptyCanvas = createCanvas();
  assert.equal(report.drawAchievementPoster(emptyCanvas, achievementsEmpty()), emptyCanvas);
  assert.ok(emptyCanvas._ctx._texts.includes('🌱'));
  assertPosterRendered(emptyCanvas, ['已 点 亮 徽 章']);

  const richCanvas = createCanvas();
  assert.equal(report.drawAchievementPoster(richCanvas, achievementsRich()), richCanvas);
  assertPosterRendered(richCanvas, ['成 就 墙', '成就1', '成就8']);
});

test('report: every poster generator guards a null 2d context', () => {
  const cases = [
    (canvas) => report.drawWeeklyPoster(canvas, emptyWeek()),
    (canvas) => report.drawStreakCard(canvas, streakEmpty()),
    (canvas) => report.drawYearPoster(canvas, yearEmpty()),
    (canvas) => report.drawMonthPoster(canvas, monthEmpty()),
    (canvas) => report.drawAchievementPoster(canvas, achievementsEmpty()),
  ];
  for (const run of cases) {
    const canvas = createCanvas({ nullContext: true });
    assert.equal(run(canvas), canvas);
  }
});

test('report: every poster generator guards a canvas without getContext', () => {
  const cases = [
    (canvas) => report.drawWeeklyPoster(canvas, emptyWeek()),
    (canvas) => report.drawStreakCard(canvas, streakEmpty()),
    (canvas) => report.drawYearPoster(canvas, yearEmpty()),
    (canvas) => report.drawMonthPoster(canvas, monthEmpty()),
    (canvas) => report.drawAchievementPoster(canvas, achievementsEmpty()),
  ];
  for (const run of cases) {
    const canvas = canvasWithoutGetContext();
    assert.equal(run(canvas), canvas);
    assert.equal(canvas.width, 0);
  }
});

test('report: drawWeeklyPoster returns null for a null canvas', () => {
  assert.equal(report.drawWeeklyPoster(null, emptyWeek()), null);
});

/* ------------------------------------------------------------------ *
 * report.js — export helpers                                         *
 * ------------------------------------------------------------------ */

test('report: poster and streak filenames are derived from data', () => {
  assert.equal(report.streakFilename({ streak: 5 }), '打卡卡-连续5天.png');
  assert.equal(report.streakFilename({}), '打卡卡-连续0天.png');
  assert.equal(report.streakFilename(null), '打卡卡-连续0天.png');
  assert.equal(report.posterFilename({ rangeText: '5月11日 - 5月17日' }), '学习周报-5月11日5月17日.png');
});

test('report: canvasToBlob resolves a produced blob', async () => {
  const blob = { size: 42, type: 'image/png' };
  const canvas = createCanvas({ blob });
  const result = await report.canvasToBlob(canvas);
  assert.equal(result, blob);
});

test('report: canvasToBlob rejects when the callback yields null', async () => {
  const canvas = createCanvas({ toBlob: (cb) => { cb(null); } });
  await assert.rejects(() => report.canvasToBlob(canvas), /图片导出失败/);
});

test('report: canvasToBlob rejects when toBlob throws', async () => {
  const boom = new Error('boom');
  const canvas = createCanvas({ toBlob: () => { throw boom; } });
  await assert.rejects(() => report.canvasToBlob(canvas), (error) => error === boom);
});

test('report: canvasToBlob rejects unsupported canvases', async () => {
  await assert.rejects(() => report.canvasToBlob({}), /不支持 Blob 图片导出/);
  await assert.rejects(() => report.canvasToBlob(null), /不支持 Blob 图片导出/);
});

test('report: canvasToDataURL returns a valid data url', () => {
  const canvas = createCanvas();
  assert.equal(report.canvasToDataURL(canvas), 'data:image/png;base64,AAAA');
});

test('report: canvasToDataURL rejects invalid payloads and unsupported canvases', () => {
  assert.throws(() => report.canvasToDataURL(createCanvas({ toDataURL: () => 'data:,' })), /图片导出失败/);
  assert.throws(() => report.canvasToDataURL(createCanvas({ toDataURL: () => 'nope' })), /图片导出失败/);
  assert.throws(() => report.canvasToDataURL({}), /不支持图片导出/);
  assert.throws(() => report.canvasToDataURL(null), /不支持图片导出/);
});

test('report: exported generator names exist as documented', () => {
  for (const name of [
    'weekData', 'weeklyText', 'drawWeeklyPoster', 'drawStreakCard', 'streakFilename',
    'drawYearPoster', 'drawMonthPoster', 'drawAchievementPoster',
    'canvasToBlob', 'canvasToDataURL', 'posterFilename',
  ]) {
    assert.equal(typeof report[name], 'function', `missing export: ${name}`);
  }
});
