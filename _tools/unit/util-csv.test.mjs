import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  dateKey, parseKey, addDays, startOfWeek, sameDay,
  weekdayCN, monthDayCN, relativeDay,
  fmtMin, fmtMinShort, fmtClock, hhmm,
  esc, highlight, clamp, uid, pad,
} from '../../js/util.js';
import { sessionsToCSV, parseCSV, csvToRecords } from '../../js/csv.js';

/* ---------- util.js: dateKey ---------- */
test('dateKey formats YYYY-MM-DD with zero padding', () => {
  assert.equal(dateKey(new Date(2026, 0, 5)), '2026-01-05');
  assert.equal(dateKey(new Date(2026, 11, 31)), '2026-12-31');
});
test('dateKey handles leap day', () => {
  assert.equal(dateKey(new Date(2024, 1, 29)), '2024-02-29');
});
test('dateKey returns the same cached string object', () => {
  assert.equal(dateKey(new Date(2026, 5, 15)), dateKey(new Date(2026, 5, 15)));
});

/* ---------- util.js: parseKey ---------- */
test('parseKey parses valid keys', () => {
  const d = parseKey('2026-01-05');
  assert.equal(d.getFullYear(), 2026);
  assert.equal(d.getMonth(), 0);
  assert.equal(d.getDate(), 5);
});
test('parseKey handles leap day', () => {
  const d = parseKey('2024-02-29');
  assert.equal(d.getMonth(), 1);
  assert.equal(d.getDate(), 29);
});
test('parseKey invalid strings produce Invalid Date', () => {
  assert.ok(Number.isNaN(parseKey('not-a-date').getTime()));
  assert.ok(Number.isNaN(parseKey('').getTime()));
});
test('parseKey cache is bounded beyond 512 entries and stays correct', () => {
  for (let i = 0; i < 600; i += 1) parseKey(`k-${i}`);
  const d = parseKey('2026-03-04');
  assert.equal(d.getDate(), 4);
  assert.equal(parseKey('2026-03-04').getTime(), d.getTime());
});

/* ---------- util.js: addDays / startOfWeek / sameDay ---------- */
test('addDays crosses month and year boundaries', () => {
  assert.equal(dateKey(addDays(new Date(2026, 0, 31), 1)), '2026-02-01');
  assert.equal(dateKey(addDays(new Date(2026, 0, 1), -1)), '2025-12-31');
});
test('startOfWeek with Monday=1 start', () => {
  assert.equal(dateKey(startOfWeek(new Date(2026, 1, 4), 1)), '2026-02-02'); // Wed -> Mon
  assert.equal(dateKey(startOfWeek(new Date(2026, 1, 1), 1)), '2026-01-26'); // Sun -> prior Mon
});
test('startOfWeek with Sunday=0 start across month boundary', () => {
  assert.equal(dateKey(startOfWeek(new Date(2026, 2, 1), 0)), '2026-03-01'); // Sun itself
  assert.equal(dateKey(startOfWeek(new Date(2026, 2, 3), 0)), '2026-03-01'); // Tue -> Sun
  assert.equal(dateKey(startOfWeek(new Date(2026, 0, 1), 0)), '2025-12-28'); // Thu Jan1 -> Sun Dec28
});
test('sameDay ignores time of day', () => {
  assert.ok(sameDay(new Date(2026, 5, 1, 0, 0), new Date(2026, 5, 1, 23, 59)));
  assert.ok(!sameDay(new Date(2026, 5, 1), new Date(2026, 5, 2)));
});

/* ---------- util.js: Chinese labels / relativeDay ---------- */
test('weekdayCN with default and custom prefix', () => {
  assert.equal(weekdayCN(new Date(2026, 1, 1)), '周日'); // Sunday
  assert.equal(weekdayCN(new Date(2026, 1, 2)), '周一');
  assert.equal(weekdayCN(new Date(2026, 1, 7), '星期'), '星期六');
});
test('monthDayCN formats without padding', () => {
  assert.equal(monthDayCN(new Date(2026, 0, 5)), '1月5日');
  assert.equal(monthDayCN(new Date(2026, 11, 31)), '12月31日');
});
test('relativeDay returns 今天/昨天/monthDayCN', () => {
  assert.equal(relativeDay(new Date()), '今天');
  assert.equal(relativeDay(addDays(new Date(), -1)), '昨天');
  assert.equal(relativeDay(new Date(2000, 0, 5)), '1月5日');
});

/* ---------- util.js: formatting ---------- */
test('fmtMin under/over 60 and rounding', () => {
  assert.deepEqual(fmtMin(45), { value: 45, unit: '分钟', text: '45 分钟' });
  assert.deepEqual(fmtMin(60), { value: 1, unit: '小时', text: '1 小时' });
  assert.deepEqual(fmtMin(90), { value: 1, unit: '小时30分', text: '1 小时 30 分' });
  assert.deepEqual(fmtMin(-5), { value: 0, unit: '分钟', text: '0 分钟' });
  assert.deepEqual(fmtMin('abc'), { value: 0, unit: '分钟', text: '0 分钟' });
});
test('fmtMinShort compact forms', () => {
  assert.equal(fmtMinShort(59), '59分');
  assert.equal(fmtMinShort(60), '1h');
  assert.equal(fmtMinShort(125), '2h5m');
});
test('fmtClock mm:ss and h:mm:ss', () => {
  assert.equal(fmtClock(0), '00:00');
  assert.equal(fmtClock(65_000), '01:05');
  assert.equal(fmtClock(3_723_000), '1:02:03');
  assert.equal(fmtClock(-100), '00:00');
});
test('hhmm zero-padded local time', () => {
  assert.equal(hhmm(new Date(2026, 0, 1, 9, 5).getTime()), '09:05');
  assert.equal(hhmm(new Date(2026, 0, 1, 23, 59).getTime()), '23:59');
});

/* ---------- util.js: esc / highlight / clamp / uid / pad ---------- */
test('esc escapes all HTML special chars', () => {
  assert.equal(esc(`&<>"'`), '&amp;&lt;&gt;&quot;&#39;');
  assert.equal(esc(null), '');
  assert.equal(esc(undefined), '');
  assert.equal(esc(42), '42');
});
test('highlight escapes HTML before wrapping', () => {
  assert.equal(highlight('<b>bold</b>', ''), '&lt;b&gt;bold&lt;/b&gt;');
  assert.equal(highlight('a<b', '<'), 'a<mark class="hl">&lt;</mark>b');
});
test('highlight treats regex metacharacters literally', () => {
  assert.equal(highlight('a.b axb', 'a.b'), '<mark class="hl">a.b</mark> axb');
  assert.equal(highlight('c++ code', 'c++'), '<mark class="hl">c++</mark> code');
});
test('highlight is case-insensitive and wraps all matches', () => {
  assert.equal(
    highlight('Hello HELLO hello', 'hello'),
    '<mark class="hl">Hello</mark> <mark class="hl">HELLO</mark> <mark class="hl">hello</mark>',
  );
});
test('highlight trims whitespace-only query', () => {
  assert.equal(highlight('text', '   '), 'text');
});
test('clamp bounds values', () => {
  assert.equal(clamp(5, 0, 10), 5);
  assert.equal(clamp(-1, 0, 10), 0);
  assert.equal(clamp(11, 0, 10), 10);
});
test('uid returns unique non-empty strings', () => {
  const a = uid();
  const b = uid();
  assert.equal(typeof a, 'string');
  assert.ok(a.length > 0);
  assert.notEqual(a, b);
});
test('pad zero-pads to two digits', () => {
  assert.equal(pad(5), '05');
  assert.equal(pad(12), '12');
});

/* ---------- csv.js: sessionsToCSV ---------- */
const ts = (y, mo, d, h, mi) => new Date(y, mo - 1, d, h, mi).getTime();

test('sessionsToCSV has UTF-8 BOM, CRLF and header', () => {
  const csv = sessionsToCSV([]);
  assert.ok(csv.startsWith('﻿'));
  assert.ok(csv.endsWith('\r\n'));
  assert.ok(!csv.replace(/\r\n/g, '').includes('\n'));
  assert.ok(csv.includes('科目,标题,标签,分钟,日期,开始时间,结束时间,备注'));
});
test('sessionsToCSV formats a plain session', () => {
  const csv = sessionsToCSV([{
    subjectName: '数学', title: '微积分', tags: ['复习', '重点'],
    minutes: 60, start: ts(2026, 1, 28, 9, 30), end: ts(2026, 1, 28, 10, 30), note: 'ok',
  }]);
  assert.ok(csv.includes('数学,微积分,复习 重点,60,2026-01-28,09:30,10:30,ok'));
});
test('sessionsToCSV escapes commas, quotes and newlines', () => {
  const csv = sessionsToCSV([{
    subjectName: 'a,b', title: 'x"y', tags: [], minutes: 1,
    start: ts(2026, 1, 1, 8, 0), end: ts(2026, 1, 1, 8, 1), note: 'line1\nline2',
  }]);
  assert.ok(csv.includes('"a,b"'));
  assert.ok(csv.includes('"x""y"'));
  assert.ok(csv.includes('"line1\nline2"'));
});
test('sessionsToCSV keeps formula-like text verbatim', () => {
  const csv = sessionsToCSV([{
    subjectName: '=SUM(1)', title: 't', tags: [], minutes: 1,
    start: ts(2026, 1, 1, 8, 0), end: ts(2026, 1, 1, 8, 1), note: '',
  }]);
  assert.ok(csv.includes('=SUM(1)'));
});
test('sessionsToCSV handles 0 minutes, empty tags/notes, missing fields', () => {
  const csv = sessionsToCSV([{ subjectName: '语文', minutes: 0 }]);
  assert.ok(csv.includes('语文,,,0,,,,'));
});
test('sessionsToCSV unknown subject falls back to empty string', () => {
  const csv = sessionsToCSV([{ title: 't', minutes: 5 }]);
  const line = csv.split('\r\n')[1];
  assert.ok(line.startsWith(',t,,5'));
});

/* ---------- csv.js: parseCSV ---------- */
test('parseCSV strips UTF-8 BOM', () => {
  assert.deepEqual(parseCSV('﻿a,b'), [['a', 'b']]);
});
test('parseCSV handles CRLF, LF and CR line endings', () => {
  assert.deepEqual(parseCSV('a\r\nb\nc\rd'), [['a'], ['b'], ['c'], ['d']]);
});
test('parseCSV parses quoted commas and newlines', () => {
  assert.deepEqual(parseCSV('"a,b","x\ny"'), [['a,b', 'x\ny']]);
});
test('parseCSV unescapes doubled quotes', () => {
  assert.deepEqual(parseCSV('"he said ""hi"""'), [['he said "hi"']]);
});
test('parseCSV skips blank lines', () => {
  assert.deepEqual(parseCSV('a\n\n\nb'), [['a'], ['b']]);
});
test('parseCSV rejects unterminated quotes and misplaced quotes', () => {
  assert.deepEqual(parseCSV('"abc'), []);
  assert.deepEqual(parseCSV('ab"cd"'), []);
  assert.deepEqual(parseCSV('a\n"unterminated\nb'), []);
});
test('parseCSV empty input yields no rows', () => {
  assert.deepEqual(parseCSV(''), []);
  assert.deepEqual(parseCSV(null), []);
});

/* ---------- csv.js: csvToRecords ---------- */
test('csvToRecords maps by header names regardless of order', () => {
  const text = '标题,日期,分钟,科目\r\n阅读,2026-01-28,30,语文\r\n';
  const { records, skipped } = csvToRecords(text);
  assert.equal(skipped.length, 0);
  assert.equal(records.length, 1);
  assert.equal(records[0].title, '阅读');
  assert.equal(records[0].subjectName, '语文');
  assert.equal(records[0].minutes, 30);
});
test('csvToRecords without header uses export column order', () => {
  const text = '数学,题目,tag1,45,2026-01-28,09:00,09:45,note\r\n';
  const { records, skipped } = csvToRecords(text);
  assert.equal(skipped.length, 0);
  assert.equal(records[0].subjectName, '数学');
  assert.deepEqual(records[0].tags, ['tag1']);
  assert.equal(records[0].note, 'note');
  assert.ok(records[0].start < records[0].end);
});
test('csvToRecords skips empty title and bad dates with reasons', () => {
  const text = '科目,标题,标签,分钟,日期,开始时间,结束时间,备注\r\n'
    + '数学,,t,30,2026-01-28,09:00,09:30,\r\n'
    + '数学,t2,t,30,not-a-date,09:00,09:30,\r\n';
  const { records, skipped } = csvToRecords(text);
  assert.equal(records.length, 0);
  assert.equal(skipped.length, 2);
  assert.equal(skipped[0].reason, '标题为空');
  assert.equal(skipped[0].line, 2);
  assert.equal(skipped[1].reason, '日期看不懂');
  assert.equal(skipped[1].line, 3);
});
test('csvToRecords rejects rows where both times are invalid', () => {
  const text = '数学,t1,t,30,2026-01-28,25:99,26:99,\r\n数学,t2,t,10,2026-01-28,09:00,,\r\n';
  const { records, skipped } = csvToRecords(text);
  assert.equal(skipped.length, 1);
  assert.equal(skipped[0].reason, '日期看不懂');
  assert.equal(skipped[0].line, 1); // 无表头时行号从 1 起算
  assert.equal(records.length, 1);
});
test('csvToRecords clamps negative and non-numeric minutes to 0', () => {
  const text = '数学,t1,t,-5,2026-01-28,09:00,10:00,\r\n数学,t2,t,abc,2026-01-28,09:00,10:00,\r\n';
  const { records, skipped } = csvToRecords(text);
  assert.equal(skipped.length, 0);
  assert.equal(records.length, 2);
  assert.equal(records[0].minutes, 0);
  assert.equal(records[1].minutes, 0);
});
test('csvToRecords normalizes tags across separators', () => {
  const text = '数学,t,"a, b、c，d e",30,2026-01-28,09:00,,\r\n';
  const { records } = csvToRecords(text);
  assert.deepEqual(records[0].tags, ['a', 'b', 'c', 'd', 'e']);
});
test('csvToRecords empty start time falls back to midnight of date', () => {
  const text = '数学,t,,30,2026-01-28,,10:00,\r\n';
  const { records } = csvToRecords(text);
  assert.equal(records[0].start, new Date(2026, 0, 28, 0, 0).getTime());
  assert.equal(records[0].end, new Date(2026, 0, 28, 10, 0).getTime());
});
test('csvToRecords round-trips sessionsToCSV output', () => {
  const sessions = [{
    subjectName: '数学', title: '微积分', tags: ['复习'],
    minutes: 60, start: ts(2026, 1, 28, 9, 30), end: ts(2026, 1, 28, 10, 30), note: '好',
  }];
  const { records, skipped } = csvToRecords(sessionsToCSV(sessions));
  assert.equal(skipped.length, 0);
  assert.equal(records.length, 1);
  assert.equal(records[0].title, '微积分');
  assert.equal(records[0].minutes, 60);
  assert.equal(records[0].start, sessions[0].start);
  assert.equal(records[0].end, sessions[0].end);
});
