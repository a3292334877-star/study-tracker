import { beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';

class LocalStorageMock {
  constructor() {
    this.data = new Map();
    this.failMainWrites = 0;
  }

  get length() { return this.data.size; }
  key(index) { return [...this.data.keys()][index] ?? null; }
  getItem(key) { return this.data.has(String(key)) ? this.data.get(String(key)) : null; }
  removeItem(key) { this.data.delete(String(key)); }
  setItem(key, value) {
    key = String(key);
    if (key === 'study-tracker/v1' && this.failMainWrites > 0) {
      this.failMainWrites -= 1;
      const error = new Error('Storage quota exceeded');
      error.name = 'QuotaExceededError';
      throw error;
    }
    this.data.set(key, String(value));
  }
}

const browserEvents = [];
const storage = new LocalStorageMock();
globalThis.localStorage = storage;
globalThis.window = {
  dispatchEvent(event) {
    browserEvents.push({ type: event.type, detail: event.detail });
    return true;
  },
};
globalThis.CustomEvent = class CustomEvent {
  constructor(type, options = {}) {
    this.type = type;
    this.detail = options.detail;
  }
};
globalThis.document = {
  querySelector() { return null; },
  querySelectorAll() { return []; },
};

const store = await import('../../js/store.js');

function emptyState() {
  return {
    subjects: [], sessions: [], templates: [], todos: [], planTemplates: [],
    reviews: {}, memory: {}, demo: false, seeded: true,
    settings: { autoBackup: false, dailyGoalMin: 120, weeklyGoalMin: 600, monthlyGoalMin: 2400, weekStart: 1 },
  };
}

function timestamp(key, hour = 12) {
  const [year, month, day] = key.split('-').map(Number);
  return new Date(year, month - 1, day, hour).getTime();
}

function fixture(key, minutes = 30, extra = {}) {
  const end = timestamp(key);
  return {
    id: extra.id || `${key}-${minutes}-${Math.random()}`,
    subjectId: null, title: 'Study', note: '', tags: [],
    start: end - minutes * 60000, end, minutes, ...extra,
  };
}

function addAt(key, minutes = 30, extra = {}) {
  return store.addSession({ minutes, end: timestamp(key), ...extra });
}

function subject(id, name, goalMinWeek = 0) {
  return { id, name, goalMinWeek, archived: false };
}

function todo(id, text, date, repeat = 'none') {
  return {
    id, text, date, repeat, done: false, createdAt: timestamp(date),
    doneDates: [], skipDates: [],
  };
}

function planOccurrences(id, from, to) {
  return store.taskOccurrences(from, to).filter((task) => task.id === id);
}

beforeEach(() => {
  storage.data.clear();
  storage.failMainWrites = 0;
  browserEvents.length = 0;
  store.importJSON(JSON.stringify(emptyState()));
  storage.data.clear();
});

test('subjects normalize, update, archive and restore', () => {
  const created = store.addSubject({ name: '  Mathematics  ', goalMinWeek: 20.6 });
  assert.equal(created.name, 'Mathematics');
  assert.equal(created.goalMinWeek, 21);
  assert.deepEqual(store.activeSubjects().map((item) => item.id), [created.id]);
  assert.equal(store.updateSubject(created.id, { name: 'Maths', goalMinWeek: -5 }).goalMinWeek, 0);
  assert.equal(store.updateSubject('missing', { name: 'None' }), null);
  store.archiveSubject(created.id);
  assert.equal(store.activeSubjects().length, 0);
  assert.deepEqual(store.archivedSubjects().map((item) => item.id), [created.id]);
  store.archiveSubject(created.id, false);
  assert.equal(store.archivedSubjects().length, 0);
  assert.equal(store.getSubject(created.id).name, 'Maths');
});

test('merging subjects moves sessions, tasks, templates and weekly goals', () => {
  const source = store.addSubject({ name: 'Source', goalMinWeek: 90 });
  const target = store.addSubject({ name: 'Target' });
  const session = addAt('2026-01-05', 30, { subjectId: source.id });
  const task = store.addTodo('Practice', '2026-01-05', 'none', source.id);
  const template = store.addTemplate({ subjectId: source.id, title: 'Practice', minutes: 30 });
  assert.deepEqual(store.mergeSubjects(source.id, target.id), {
    moved: 1, todos: 1, templates: 1, source: 'Source', target: 'Target',
  });
  assert.equal(store.getSession(session.id).subjectId, target.id);
  assert.equal(store.getTodo(task.id).subjectId, target.id);
  assert.equal(store.getTemplates()[0].subjectId, target.id);
  assert.equal(store.getSubject(target.id).goalMinWeek, 90);
  assert.equal(store.getSubject(source.id), null);
  assert.equal(store.mergeSubjects(target.id, target.id).error, 'invalid');
  assert.equal(template.title, 'Practice');
});

test('normTags strips prefixes, caps lengths and count, and deduplicates', () => {
  assert.deepEqual(
    store.normTags(' #alpha, beta，#alpha、 gamma delta   epsilon '),
    ['alpha', 'beta', 'gamma', 'delta', 'epsilon'],
  );
  assert.deepEqual(store.normTags(['#abcdefghijklmnop', 'a', 'b', 'c', 'd', 'e', 'f']), [
    'abcdefghijkl', 'a', 'b', 'c', 'd', 'e',
  ]);
  assert.deepEqual(store.normTags(['', null, '#same', 'same']), ['same']);
});

test('sessions sanitize timestamps and minutes and remain editable', () => {
  const created = store.addSession({
    start: -50, end: 'invalid', minutes: -12.6, title: '  Algebra  ', tags: ['#focus'],
  });
  assert.ok(created.end > 0);
  assert.equal(created.start, created.end);
  assert.equal(created.minutes, 0);
  assert.equal(created.title, 'Algebra');
  assert.deepEqual(created.tags, ['focus']);
  const end = timestamp('2026-02-03');
  const updated = store.updateSession(created.id, {
    end, minutes: '20.6', title: ' Updated ', tags: 'one two one',
  });
  assert.equal(updated.end, end);
  assert.equal(updated.minutes, 21);
  assert.equal(updated.start, end - 21 * 60000);
  assert.deepEqual(updated.tags, ['one', 'two']);
  store.updateSession(created.id, { end: NaN, start: -10 });
  assert.equal(store.getSession(created.id).end, end);
  assert.equal(store.getSession(created.id).start, end - 21 * 60000);
  store.updateSession(created.id, { minutes: 2000 });
  assert.equal(store.getSession(created.id).minutes, 2000);
  assert.equal(store.updateSession('missing', { minutes: 1 }), null);
  assert.equal(store.removeSession(created.id).id, created.id);
  assert.equal(store.getSession(created.id), null);
});

test('renaming and removing tags updates sessions and templates and refreshes stats', () => {
  addAt('2026-03-01', 20, { tags: ['old', 'other'] });
  addAt('2026-03-02', 40, { tags: ['#old', 'new'] });
  const template = store.addTemplate({ title: 'Tag template', tags: ['old', 'new'] });
  assert.equal(store.renameTag('#old', '#new'), 2);
  assert.deepEqual(store.getState().sessions[0].tags, ['new', 'other']);
  assert.deepEqual(store.getState().sessions[1].tags, ['new']);
  assert.deepEqual(template.tags, ['new']);
  assert.deepEqual(store.tagStats(), [
    { tag: 'new', count: 2, minutes: 60 }, { tag: 'other', count: 1, minutes: 20 },
  ]);
  assert.equal(store.removeTag('new'), 2);
  assert.deepEqual(store.allTags(), [{ tag: 'other', count: 1 }]);
  assert.deepEqual(template.tags, []);
  assert.equal(store.removeTag('new'), 0);
});

test('day, range, insight, calendar and streak aggregates invalidate on mutations', () => {
  store.setGoal('dailyGoalMin', 60);
  addAt('2026-01-05', 20, { tags: ['alpha'], subjectId: null });
  assert.equal(store.dayMinutesMap().get('2026-01-05'), 20);
  assert.deepEqual(store.rangeSummary('2026-01-01', '2026-01-07'), { minutes: 20, count: 1, days: 1 });
  addAt('2026-01-06', 40, { tags: ['beta'] });
  assert.equal(store.dayMinutesMap().get('2026-01-06'), 40);
  assert.deepEqual(store.bestDay(), { key: '2026-01-06', minutes: 40, count: 1 });
  assert.equal(store.longestStreak(), 2);
  let summary = store.insightsSummary(7, new Date('2026-01-07T12:00:00'));
  assert.equal(summary.minutes, 60);
  assert.equal(summary.activeDays, 2);
  assert.equal(summary.bestStreak, 2);
  assert.equal(summary.peakHour, 11);
  assert.deepEqual(summary.tags.map((item) => item.tag), ['beta', 'alpha']);
  const year = store.calendarYear(2026);
  assert.equal(year.totalMin, 60);
  assert.equal(year.activeDays, 2);
  assert.equal(year.longest, 2);
  assert.equal(year.months[0].metDays, 0);
  const first = store.getState().sessions[0];
  store.updateSession(first.id, { minutes: 60 });
  assert.deepEqual(store.rangeSummary('2026-01-01', '2026-01-07'), { minutes: 100, count: 2, days: 2 });
  assert.equal(store.calendarYear(2026).goalMetDays, 1);
  summary = store.insightsSummary(7, new Date('2026-01-07T12:00:00'));
  assert.equal(summary.minutes, 100);
  assert.equal(summary.bestDay.minutes, 60);
  store.removeSession(store.getState().sessions[1].id);
  assert.equal(store.dayMinutesMap().has('2026-01-06'), false);
  assert.equal(store.longestStreak(), 1);
  assert.equal(store.streak(), 0);
});

test('resetAll and importJSON clear every cached aggregation', () => {
  const now = new Date();
  const today = store.dateKey(now);
  const yesterday = store.dateKey(store.addDays(now, -1));
  addAt(yesterday, 25);
  addAt(today, 35);
  assert.equal(store.streak(), 2);
  store.setGoal('weeklyGoalMin', 100);
  assert.equal(store.goalHistory(1)[0].actual, 60);
  store.resetAll();
  assert.equal(store.streak(), 0);
  assert.equal(store.dayMinutesMap().size, 0);
  assert.equal(store.calendarYear(now.getFullYear()).count, 0);
  assert.equal(store.goalHistory(1)[0].actual, 0);
  store.importJSON(JSON.stringify({ ...emptyState(), sessions: [fixture(today, 45)] }));
  assert.equal(store.streak(), 1);
  assert.equal(store.dayMinutesMap().get(today), 45);
  assert.equal(store.rangeSummary(today, today).minutes, 45);
  assert.equal(store.goalHistory(1)[0].actual, 45);
  assert.equal(store.insightsSummary(1, now).minutes, 45);
});

test('daily, weekday and weekly tasks project from their start dates', () => {
  store.importJSON(JSON.stringify({
    ...emptyState(),
    todos: [
      todo('daily', 'Daily', '2026-06-01', 'daily'),
      todo('weekdays', 'Weekday', '2026-06-01', 'weekdays'),
      todo('weekly', 'Weekly', '2026-06-03', 'weekly'),
    ],
  }));
  assert.equal(planOccurrences('daily', '2026-05-31', '2026-06-03').length, 3);
  assert.deepEqual(planOccurrences('weekdays', '2026-06-01', '2026-06-07').map((item) => item.occurrence), [
    '2026-06-01', '2026-06-02', '2026-06-03', '2026-06-04', '2026-06-05',
  ]);
  assert.deepEqual(planOccurrences('weekly', '2026-06-01', '2026-06-17').map((item) => item.occurrence), [
    '2026-06-03', '2026-06-10', '2026-06-17',
  ]);
  assert.equal(store.normRepeat('not-real'), 'none');
});

test('task occurrences toggle, skip and reschedule without changing other repetitions', () => {
  const task = store.addTodo('Review', '2026-06-01', 'daily');
  store.toggleTodo(task.id, '2026-06-01');
  assert.equal(store.todosOfDay('2026-06-01')[0].done, true);
  assert.equal(store.todosOfDay('2026-06-02')[0].done, false);
  store.toggleTodo(task.id, '2026-06-01');
  assert.equal(store.todosOfDay('2026-06-01')[0].done, false);
  store.removeTodo(task.id, '2026-06-02');
  assert.equal(store.todosOfDay('2026-06-02').length, 0);
  assert.equal(store.todosOfDay('2026-06-03').length, 1);
  const moved = store.rescheduleTodoOccurrence(task.id, '2026-06-03', '2026-06-05');
  assert.equal(moved.movedFrom, task.id);
  assert.equal(store.todosOfDay('2026-06-03').length, 0);
  assert.equal(store.todosOfDay('2026-06-05').find((item) => item.id === moved.id).repeat, 'none');
  assert.equal(store.rescheduleTodoOccurrence(task.id, '2026-06-03', '2026-06-06'), false);
});

test('ordinary overdue tasks can be rescheduled; completed tasks are excluded', () => {
  const yesterday = store.dateKey(store.addDays(new Date(), -1));
  const tomorrow = store.dateKey(store.addDays(new Date(), 1));
  const first = store.addTodo('First', yesterday);
  store.addTodo('Future', tomorrow);
  store.addTodo('Done', yesterday).done = true;
  store.addTodo('Repeat', yesterday, 'daily');
  assert.deepEqual(store.overdueTodos().map((item) => item.id), [first.id]);
  assert.equal(store.rescheduleTodo(first.id, tomorrow), true);
  assert.equal(store.overdueTodos().length, 0);
  assert.equal(store.getTodo(first.id).date, tomorrow);
});

test('plan templates save a week and apply relative tasks without duplicates', () => {
  store.addTodo('Monday practice', '2026-06-01');
  store.addTodo('Tuesday practice', '2026-06-02');
  store.addTodo('Wednesday practice', '2026-06-03');
  store.addTodo('Thursday practice', '2026-06-04');
  store.addTodo('Friday practice', '2026-06-05');
  store.addTodo('Repeated', '2026-06-02', 'daily');
  const saved = store.savePlanTemplate('Study week', '2026-06-01');
  assert.equal(saved.tasks.length, 11);
  assert.equal(saved.tasks[0].dayOffset, 0);
  assert.equal(saved.tasks[1].dayOffset, 1);
  assert.equal(store.applyPlanTemplate(saved.id, '2026-06-08'), 11);
  assert.equal(store.applyPlanTemplate(saved.id, '2026-06-08'), 0);
  assert.equal(store.todosOfDay('2026-06-08').filter((item) => item.text === 'Monday practice').length, 1);
  assert.equal(store.todosOfDay('2026-06-09').filter((item) => item.text === 'Tuesday practice').length, 1);
});

test('review queue advances through intervals after markReviewed', () => {
  const session = addAt('2026-01-01', 30, { note: 'Important insight' });
  addAt('2026-01-01', 30, { note: '' });
  const firstReview = timestamp('2026-01-02');
  assert.equal(store.reviewQueue(firstReview).length, 1);
  const reviewed = store.markReviewed(session.id, firstReview);
  assert.equal(reviewed.count, 1);
  assert.equal(reviewed.intervalDays, 3);
  assert.equal(reviewed.dueAt, timestamp('2026-01-05'));
  assert.equal(store.reviewQueue(firstReview).length, 0);
  assert.equal(store.reviewQueue(timestamp('2026-01-05')).length, 1);
  assert.deepEqual(store.getState().memory[session.id], { count: 1, lastAt: firstReview });
  assert.equal(store.markReviewed('missing', firstReview), null);
});

test('templates retain twenty most-recently-used items', () => {
  const originalNow = Date.now;
  let clock = timestamp('2026-01-01');
  Date.now = () => clock;
  try {
    const templates = [];
    for (let index = 0; index < 20; index += 1) {
      templates.push(store.addTemplate({ title: `Template ${index}`, minutes: index }));
      clock += 1000;
    }
    store.touchTemplate(templates[0].id);
    clock += 1000;
    const newest = store.addTemplate({ title: 'Template 20' });
    const remaining = store.getTemplates();
    assert.equal(remaining.length, 20);
    assert.ok(remaining.some((item) => item.id === templates[0].id));
    assert.ok(remaining.some((item) => item.id === newest.id));
    assert.equal(remaining.some((item) => item.id === templates[1].id), false);
  } finally {
    Date.now = originalNow;
  }
});

test('trash restores sessions once and safely skips duplicate ids', () => {
  const session = addAt('2026-01-01', 25, { title: 'Restore me' });
  store.removeSession(session.id);
  const batch = store.listTrash()[0];
  assert.equal(batch.count, 1);
  assert.equal(batch.totalMin, 25);
  const duplicateBatch = store.pushTrash([{ ...session, title: 'Another copy' }]);
  const result = store.restoreTrash(batch.id);
  assert.equal(result.restored, 1);
  assert.equal(store.getSession(session.id).title, 'Restore me');
  assert.equal(store.listTrash().length, 1);
  assert.equal(store.restoreTrash(duplicateBatch.id).skipped, 1);
  assert.equal(store.getState().sessions.length, 1);
  assert.equal(store.listTrash().length, 0);
  assert.deepEqual(store.restoreTrash(batch.id), { restored: 0, skipped: 0 });
});

test('backup snapshots restore state and retain only the latest seven', () => {
  const created = store.addSubject({ name: 'Before' });
  const snapshot = store.saveBackupSnapshot('manual', 'Known good');
  store.updateSubject(created.id, { name: 'After' });
  store.addSubject({ name: 'Extra' });
  store.restoreBackup(snapshot.id);
  assert.deepEqual(store.getState().subjects.map((item) => item.name), ['Before']);
  for (let index = 0; index < 10; index += 1) store.saveBackupSnapshot('manual', `Snapshot ${index}`);
  assert.equal(store.listBackups().length, 7);
  assert.equal(store.listBackups()[0].name, 'Snapshot 9');
  assert.equal(store.listBackups().at(-1).name, 'Snapshot 3');
  assert.throws(() => store.restoreBackup('missing'), /没有可用的备份快照/);
});

test('JSON import supports replacement and id/name-aware merges', () => {
  store.importJSON(JSON.stringify({
    ...emptyState(), subjects: [subject('same', 'Math'), subject('local', 'Local')],
    sessions: [fixture('2026-01-01', 20, { id: 'existing', subjectId: 'same' })],
    todos: [todo('task', 'Shared task', '2026-01-01')],
  }));
  const result = store.importJSON(JSON.stringify({
    ...emptyState(), subjects: [subject('incoming', 'Math'), subject('new', 'Science')],
    sessions: [
      fixture('2026-01-02', 30, { id: 'existing', subjectId: 'incoming' }),
      fixture('2026-01-03', 40, { id: 'added', subjectId: 'incoming' }),
      fixture('2026-01-04', 50, { id: 'science', subjectId: 'new', tags: ['#lab'] }),
    ],
    todos: [todo('task2', 'Shared task', '2026-01-02'), todo('task3', 'New task', '2026-01-03')],
  }), { mode: 'merge' });
  assert.deepEqual(result, { mode: 'merge', addedSessions: 2, addedSubjects: 1 });
  assert.equal(store.getState().subjects.length, 3);
  assert.equal(store.getSession('added').subjectId, 'same');
  assert.equal(store.getSession('science').subjectId, 'new');
  assert.deepEqual(store.getSession('science').tags, ['lab']);
  assert.equal(store.getState().todos.length, 2);
  assert.throws(() => store.importJSON('{"foo":true}'), /不是有效的备份文件/);
});

test('session imports create subjects, sanitize fields and deduplicate', () => {
  const existing = store.addSubject({ name: 'Math' });
  const end = timestamp('2026-01-01');
  const first = store.importSessions([
    { subjectName: 'Math', title: '  Existing ', minutes: 25, start: end - 25 * 60000, end },
    { subjectName: 'Science', title: 'Lab', minutes: -5, tags: '#lab #lab', note: 'Note' },
  ]);
  assert.deepEqual(first, { added: 2, duplicates: 0, createdSubjects: 1 });
  assert.equal(store.getState().sessions[0].subjectId, existing.id);
  assert.equal(store.getState().sessions[0].title, 'Existing');
  assert.equal(store.getState().sessions[1].minutes, 0);
  assert.deepEqual(store.getState().sessions[1].tags, ['lab']);
  const again = store.importSessions([
    { subjectName: 'Math', title: 'Existing', minutes: 25, start: end - 25 * 60000, end },
  ]);
  assert.deepEqual(again, { added: 0, duplicates: 1, createdSubjects: 0 });
  assert.deepEqual(store.importSessions([]), { added: 0, duplicates: 0, createdSubjects: 0 });
});

test('audit reports and repairs duplicates, orphans and abnormal minutes', () => {
  const duplicateOld = fixture('2026-01-01', 25, {
    id: 'keep', subjectId: 'known', title: 'Duplicate', end: timestamp('2026-01-01', 10),
  });
  duplicateOld.start = duplicateOld.end - 25 * 60000;
  const duplicateNew = { ...duplicateOld, id: 'drop', note: 'Useful note', tags: ['#extra'] };
  store.importJSON(JSON.stringify({
    ...emptyState(), subjects: [subject('known', 'Known')],
    sessions: [
      duplicateOld, duplicateNew,
      fixture('2026-01-02', 30, { id: 'orphan', subjectId: 'gone' }),
      fixture('2026-01-03', -10, { id: 'negative', subjectId: 'known' }),
      fixture('2026-01-04', 2000, { id: 'huge', subjectId: 'known' }),
    ],
  }));
  const audit = store.auditData();
  assert.equal(audit.duplicateCount, 1);
  assert.equal(audit.duplicates[0].keepId, 'keep');
  assert.deepEqual(audit.orphan.map((item) => item.id), ['orphan']);
  assert.deepEqual(audit.abnormal.map((item) => item.id), ['negative', 'huge']);
  assert.equal(audit.total, 4);
  assert.deepEqual(store.dedupeSessions(), { groups: 1, removed: 1 });
  assert.equal(store.getSession('drop'), null);
  assert.equal(store.getSession('keep').note, 'Useful note');
  assert.deepEqual(store.getSession('keep').tags, ['extra']);
  const reassigned = store.reassignOrphanSessions();
  assert.equal(reassigned.moved, 1);
  assert.equal(store.getSession('orphan').subjectId, reassigned.subject.id);
  assert.equal(store.fixAbnormalMinutes(), 2);
  assert.equal(store.getSession('negative').minutes, 0);
  assert.equal(store.getSession('negative').start, store.getSession('negative').end);
  assert.equal(store.getSession('huge').minutes, 1440);
  assert.equal(store.getSession('huge').start, store.getSession('huge').end - 1440 * 60000);
  assert.deepEqual(store.auditData(), { duplicates: [], duplicateCount: 0, orphan: [], abnormal: [], total: 0 });
});

test('QuotaExceededError dispatches once and recovery dispatches after a successful save', () => {
  const warnings = [];
  const originalWarn = console.warn;
  console.warn = (...args) => warnings.push(args);
  try {
    storage.failMainWrites = 2;
    const created = store.addSubject({ name: 'In memory only' });
    store.addSubject({ name: 'Second write' });
    assert.equal(browserEvents.filter((event) => event.type === store.STORAGE_ERROR_EVENT).length, 1);
    assert.equal(browserEvents[0].detail.name, 'QuotaExceededError');
    assert.equal(storage.getItem('study-tracker/v1'), null);
    assert.equal(store.getSubject(created.id).name, 'In memory only');
    store.save();
    assert.equal(browserEvents.filter((event) => event.type === store.STORAGE_RECOVERED_EVENT).length, 1);
    assert.equal(JSON.parse(storage.getItem('study-tracker/v1')).subjects.length, 2);
    store.save();
    assert.equal(browserEvents.filter((event) => event.type === store.STORAGE_RECOVERED_EVENT).length, 1);
    assert.ok(warnings.some((args) => String(args[1]).includes('QuotaExceededError')));
  } finally {
    console.warn = originalWarn;
  }
});

test('querySessions hasNote keeps non-blank notes and composes with other filters', () => {
  const math = store.addSubject({ name: 'Mathematics' });
  const physics = store.addSubject({ name: 'Physics' });
  const notedMath = addAt('2026-04-01', 30, {
    subjectId: math.id, note: '  Integral trick  ', tags: ['focus'], title: 'Calculus',
  });
  const notedPhysics = addAt('2026-04-03', 40, {
    subjectId: physics.id, note: 'Momentum review', tags: ['review'], title: 'Mechanics',
  });
  addAt('2026-04-01', 20, {
    subjectId: math.id, note: '   ', tags: ['focus'], title: 'Whitespace note',
  });
  addAt('2026-04-02', 10, {
    subjectId: math.id, note: '', tags: ['focus'], title: 'Empty note',
  });

  const allNoted = store.querySessions({ hasNote: true });
  assert.equal(allNoted.total, 2);
  assert.equal(allNoted.totalMin, 70);
  assert.deepEqual(allNoted.items.map((item) => item.id).sort(), [notedMath.id, notedPhysics.id].sort());

  assert.deepEqual(
    store.querySessions({ hasNote: true, subjectId: math.id }).items.map((item) => item.id),
    [notedMath.id],
  );
  assert.deepEqual(
    store.querySessions({ hasNote: true, tag: 'review' }).items.map((item) => item.id),
    [notedPhysics.id],
  );
  assert.deepEqual(
    store.querySessions({ hasNote: true, q: 'momentum' }).items.map((item) => item.id),
    [notedPhysics.id],
  );
  assert.deepEqual(
    store.querySessions({ hasNote: true, q: 'integral' }).items.map((item) => item.id),
    [notedMath.id],
  );
  assert.equal(store.querySessions({ hasNote: true, q: 'whitespace' }).total, 0);
});

test('batchAddTag normalizes, deduplicates and only snapshots actual changes', () => {
  const ready = addAt('2026-04-01', 20, { tags: ['math'] });
  const alreadyTagged = addAt('2026-04-02', 20, { tags: ['#focus'] });
  const full = addAt('2026-04-03', 20, { tags: ['a', 'b', 'c', 'd', 'e', 'f'] });
  const empty = addAt('2026-04-04', 20, { tags: [] });

  assert.equal(store.listBackups().length, 0);
  assert.equal(store.batchAddTag([], 'focus'), 0);
  assert.equal(store.batchAddTag([ready.id], '  #  '), 0);
  assert.equal(store.batchAddTag([alreadyTagged.id, full.id], '#focus'), 0);
  assert.equal(store.listBackups().length, 0);

  const modified = store.batchAddTag(
    [ready.id, ready.id, empty.id, alreadyTagged.id, full.id],
    '#focus',
  );
  assert.equal(modified, 2);
  assert.deepEqual(store.getSession(ready.id).tags, ['math', 'focus']);
  assert.deepEqual(store.getSession(empty.id).tags, ['focus']);
  assert.deepEqual(store.getSession(alreadyTagged.id).tags, ['focus']);
  assert.deepEqual(store.getSession(full.id).tags, ['a', 'b', 'c', 'd', 'e', 'f']);

  const backups = store.listBackups();
  assert.equal(backups.length, 1);
  assert.equal(backups[0].reason, 'pre-batch');
  assert.equal(backups[0].name, '删除前保护');

  assert.equal(
    store.batchAddTag([ready.id, empty.id, alreadyTagged.id, full.id], '#focus'),
    0,
  );
  assert.equal(store.listBackups().length, 1);
});

test('snoozeReview defers the queue, preserves count and markReviewed clears the snooze', () => {
  const session = addAt('2026-01-01', 30, { note: 'Key idea' });
  const noteless = addAt('2026-01-01', 30, { note: '' });
  const dayMs = 24 * 60 * 60 * 1000;
  const reviewedAt = timestamp('2026-01-01', 13);

  const first = store.markReviewed(session.id, reviewedAt);
  assert.equal(first.count, 1);
  assert.equal(first.dueAt, timestamp('2026-01-04', 13));

  const dueNow = timestamp('2026-01-04', 14);
  assert.equal(store.reviewQueue(dueNow).length, 1);
  const snoozed = store.snoozeReview(session.id, 2, dueNow);
  assert.equal(snoozed.count, 1);
  assert.equal(snoozed.lastAt, reviewedAt);
  assert.equal(snoozed.dueAt, dueNow + 2 * dayMs);
  assert.equal(store.getState().memory[session.id].count, 1);
  assert.equal(store.getState().memory[session.id].lastAt, reviewedAt);
  assert.equal(store.reviewQueue(dueNow).length, 0);
  assert.equal(store.reviewQueue(dueNow + 2 * dayMs - 1).length, 0);
  assert.equal(store.reviewQueue(dueNow + 2 * dayMs).length, 1);

  const clearedAt = dueNow + 2 * dayMs;
  const cleared = store.markReviewed(session.id, clearedAt);
  assert.equal(cleared.count, 2);
  assert.equal(store.getState().memory[session.id].snoozeUntil, undefined);
  assert.equal(store.reviewQueue(clearedAt).length, 0);

  assert.equal(store.snoozeReview('missing', 2, dueNow), null);
  assert.equal(store.snoozeReview(noteless.id, 2, dueNow), null);
  assert.equal(store.getState().memory[noteless.id], undefined);
});
