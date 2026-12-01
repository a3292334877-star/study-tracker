/* 统计视图：学了多久、学了什么、坚持了几天 */
import { getState, getSubject, lastNDays } from '../store.js';
import {
  esc, fmtMin, fmtMinShort, dateKey, addDays, startOfWeek, parseKey, monthDayCN,
  openSheet, closeSheet, toast, haptic,
} from '../util.js';
import { openDaySheet, openRecordSheet } from '../sheets.js';
import { recordItem } from './log.js';
import {
  weekData, weeklyText, drawWeeklyPoster, posterFilename, drawStreakCard, streakFilename,
} from '../report.js';

const RANGES = [
  { key: 'week', label: '本周' },
  { key: 'month', label: '本月' },
  { key: 'all', label: '全部' },
  { key: 'custom', label: '自定义' },
];
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

/* v1.37：从 URL 读出自定义区间，格式不对或起止颠倒就退回默认视图 */
function readCustom(query) {
  const from = query.from || '';
  const to = query.to || '';
  if (!DAY_RE.test(from) || !DAY_RE.test(to) || from > to) return null;
  return { from, to, fromD: parseKey(from), toD: parseKey(to) };
}

function daysIn(fromD, toD) {
  return Math.max(1, Math.round((toD - fromD) / 86400000) + 1);
}

function rangeLabelText(range, custom) {
  if (range === 'custom' && custom) {
    const sameYear = custom.fromD.getFullYear() === custom.toD.getFullYear();
    const f = sameYear ? monthDayCN(custom.fromD) : `${custom.fromD.getFullYear()}年${monthDayCN(custom.fromD)}`;
    return `${f} – ${monthDayCN(custom.toD)}`;
  }
  return RANGES.find((r) => r.key === range)?.label || '本周';
}

/* v1.7：把小时数归到口语化的时段 */
function hourBandText(h) {
  if (h < 5) return '凌晨';
  if (h < 9) return '清晨';
  if (h < 12) return '上午';
  if (h < 14) return '中午';
  if (h < 18) return '下午';
  return '晚上';
}

function rangeKeys(range, weekStart, custom) {
  const now = new Date();
  if (range === 'custom' && custom) {
    return Array.from({ length: daysIn(custom.fromD, custom.toD) }, (_, i) => dateKey(addDays(custom.fromD, i)));
  }
  if (range === 'week') {
    const start = startOfWeek(now, weekStart);
    return Array.from({ length: 7 }, (_, i) => dateKey(addDays(start, i)));
  }
  if (range === 'month') {
    const start = new Date(now.getFullYear(), now.getMonth(), 1);
    const days = new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate();
    return Array.from({ length: days }, (_, i) => dateKey(addDays(start, i)));
  }
  const sessions = getState().sessions;
  if (!sessions.length) return [dateKey(now)];
  const first = new Date(Math.min(...sessions.map((s) => s.start)));
  const total = Math.min(120, Math.max(1, Math.ceil((now - first) / 86400000) + 1));
  return Array.from({ length: total }, (_, i) => dateKey(addDays(first, i)));
}

function recentDayList(count, dayTotals, endDate = new Date()) {
  const days = [];
  for (let i = count - 1; i >= 0; i -= 1) {
    const date = addDays(endDate, -i);
    const key = dateKey(date);
    days.push({ date, key, minutes: dayTotals.get(key)?.minutes || 0 });
  }
  return days;
}

function addRecentSession(list, session) {
  if (list.length < 5) {
    list.push(session);
    list.sort((a, b) => b.end - a.end);
    return;
  }
  const last = list[list.length - 1];
  if (session.end < last.end) return;
  let index = list.length;
  while (index > 0 && list[index - 1].end < session.end) index -= 1;
  list.splice(index, 0, session);
  list.pop();
}

function aggregateSessions(sessions, {
  rangeSet,
  comparison,
  trendStart,
  goalIndexByKey,
}) {
  const dayTotals = new Map();
  const bySubject = new Map();
  const tagMap = new Map();
  const trendBySubject = new Map();
  const trendTotals = new Map();
  const goalTotals = goalIndexByKey ? Array.from({ length: 8 }, () => new Map()) : [];
  const hourBars = Array.from({ length: 24 }, () => 0);
  const rangeDays = new Set();
  const recent = [];

  let totalMin = 0;
  let allMin = 0;
  let rangeCount = 0;
  let compareCur = 0;
  let comparePrev = 0;

  sessions.forEach((session) => {
    const key = dateKey(new Date(session.end));
    let day = dayTotals.get(key);
    if (!day) {
      day = { minutes: 0, count: 0 };
      dayTotals.set(key, day);
    }
    day.minutes += session.minutes;
    day.count += 1;
    allMin += session.minutes;

    if (key >= comparison.currentFromKey && key <= comparison.currentToKey) compareCur += session.minutes;
    if (key >= comparison.prevFromKey && key <= comparison.prevToKey) comparePrev += session.minutes;

    if (key >= trendStart) {
      const subjectId = session.subjectId || '__none';
      let dayMap = trendBySubject.get(subjectId);
      if (!dayMap) {
        dayMap = new Map();
        trendBySubject.set(subjectId, dayMap);
        trendTotals.set(subjectId, 0);
      }
      dayMap.set(key, (dayMap.get(key) || 0) + session.minutes);
      trendTotals.set(subjectId, trendTotals.get(subjectId) + session.minutes);
    }

    if (goalIndexByKey) {
      const weekIndex = goalIndexByKey.get(key);
      if (weekIndex !== undefined) {
        const subjectId = session.subjectId || '__none';
        const totals = goalTotals[weekIndex];
        totals.set(subjectId, (totals.get(subjectId) || 0) + session.minutes);
      }
    }

    if (!rangeSet.has(key)) return;
    rangeCount += 1;
    totalMin += session.minutes;
    rangeDays.add(key);
    addRecentSession(recent, session);
    hourBars[new Date(session.start).getHours()] += session.minutes;

    const subjectId = session.subjectId || '__none';
    const subject = bySubject.get(subjectId) || { min: 0, count: 0 };
    subject.min += session.minutes;
    subject.count += 1;
    bySubject.set(subjectId, subject);

    const tags = Array.isArray(session.tags) ? session.tags : [];
    for (const tag of tags) {
      let row = tagMap.get(tag);
      if (!row) {
        row = { tag, count: 0, minutes: 0 };
        tagMap.set(tag, row);
      }
      row.count += 1;
      row.minutes += session.minutes || 0;
    }
  });

  return {
    dayTotals,
    bySubject,
    tagMap,
    trendBySubject,
    trendTotals,
    goalTotals,
    hourBars,
    recent,
    rangeDays,
    totalMin,
    allMin,
    rangeCount,
    compareCur,
    comparePrev,
  };
}

function comparisonPeriod(range, weekStart, custom) {
  const now = new Date();
  let curLabel = '本周';
  let prevLabel = '上周';
  let curFrom;
  let curTo;
  let prevFrom;
  let prevTo;

  if (range === 'custom' && custom) {
    curLabel = '当前区间';
    prevLabel = '上一周期';
    const len = daysIn(custom.fromD, custom.toD);
    curFrom = custom.fromD;
    curTo = custom.toD;
    prevFrom = addDays(custom.fromD, -len);
    prevTo = addDays(custom.fromD, -1);
  } else if (range === 'month') {
    curLabel = '本月';
    prevLabel = '上月';
    curFrom = new Date(now.getFullYear(), now.getMonth(), 1);
    curTo = new Date(now.getFullYear(), now.getMonth() + 1, 0);
    prevFrom = new Date(now.getFullYear(), now.getMonth() - 1, 1);
    prevTo = new Date(now.getFullYear(), now.getMonth(), 0);
  } else if (range === 'all') {
    curLabel = '最近 30 天';
    prevLabel = '此前 30 天';
    curFrom = addDays(now, -29);
    curTo = now;
    prevFrom = addDays(now, -59);
    prevTo = addDays(now, -30);
  } else {
    const start = startOfWeek(now, weekStart);
    curFrom = start;
    curTo = addDays(start, 6);
    prevFrom = addDays(start, -7);
    prevTo = addDays(start, -1);
  }

  return {
    curLabel,
    prevLabel,
    currentFromKey: dateKey(curFrom),
    currentToKey: dateKey(curTo),
    prevFromKey: dateKey(prevFrom),
    prevToKey: dateKey(prevTo),
  };
}

function comparisonResult(period, cur, prev) {
  const prevText = prev > 0 ? fmtMinShort(prev) : '无记录';
  const showDelta = prev > 0;
  let deltaText = '';
  let deltaKind = 'flat';
  if (showDelta) {
    const pct = Math.round(((cur - prev) / prev) * 100);
    if (pct === 0) {
      deltaText = `与${period.prevLabel}持平`;
    } else if (pct > 0) {
      deltaText = `↑ ${pct}%`;
      deltaKind = 'up';
    } else {
      deltaText = `↓ ${Math.abs(pct)}%`;
      deltaKind = 'down';
    }
  }
  return {
    curLabel: period.curLabel,
    prevLabel: period.prevLabel,
    cur,
    prev,
    prevText,
    showDelta,
    deltaText,
    deltaKind,
  };
}

function subjectRowsFrom(bySubject) {
  const rows = [];
  bySubject.forEach((value, id) => {
    const subject = getSubject(id);
    rows.push({
      id,
      name: subject?.name || '未分类',
      color: subject?.color || '#98a0b3',
      emoji: subject?.emoji || '📘',
      min: value.min,
      count: value.count,
    });
  });
  rows.sort((a, b) => b.min - a.min || b.count - a.count);
  return rows;
}

function tagRowsFrom(tagMap) {
  const rows = [...tagMap.values()];
  rows.sort((a, b) => b.minutes - a.minutes || b.count - a.count || (a.tag < b.tag ? -1 : 1));
  return rows.slice(0, 8);
}

function streakFromDays(dayTotals, todayKey) {
  let cursor = todayKey;
  if (!dayTotals.get(cursor)?.count) cursor = dateKey(addDays(parseKey(cursor), -1));
  let days = 0;
  while (dayTotals.get(cursor)?.count) {
    days += 1;
    cursor = dateKey(addDays(parseKey(cursor), -1));
  }
  return days;
}

function longestStreakFromDays(dayTotals) {
  const keys = [...dayTotals.keys()].sort();
  let best = 0;
  let run = 0;
  let prev = null;
  keys.forEach((key) => {
    if (!dayTotals.get(key)?.count) return;
    run = prev && dateKey(addDays(parseKey(prev), 1)) === key ? run + 1 : 1;
    prev = key;
    if (run > best) best = run;
  });
  return best;
}

function bestDayFromDays(dayTotals) {
  let best = null;
  dayTotals.forEach((day, key) => {
    if (day.minutes > 0 && (!best || day.minutes > best.minutes)) {
      best = { key, minutes: day.minutes, count: day.count };
    }
  });
  return best;
}

function peakHourOf(hourBars) {
  let peakHour = -1;
  hourBars.forEach((minutes, hour) => {
    if (minutes > 0 && (peakHour < 0 || minutes > hourBars[peakHour])) peakHour = hour;
  });
  return peakHour;
}

/* 对比口径：本周 vs 上周（按 weekStart）、本月 vs 上月、全部 vs 最近 30 天 / 此前 30 天 */
function compareOf(period, aggregates) {
  return comparisonResult(period, aggregates.compareCur, aggregates.comparePrev);
}

export function renderStats(ctx) {
  const state = getState();
  const controller = new AbortController();
  const now = new Date();
  const todayKey = dateKey(now);
  const custom = readCustom(ctx.query);
  let range = RANGES.some((r) => r.key === ctx.query.range) ? ctx.query.range : 'week';
  if (range === 'custom' && !custom) range = 'week';
  const weekStart = state.settings.weekStart ?? 1;
  const keys = rangeKeys(range, weekStart, custom);
  const keySet = new Set(keys);
  const rangeLabel = rangeLabelText(range, custom);

  const TREND_N = 28;
  const comparison = comparisonPeriod(range, weekStart, custom);
  const goalSubjects = state.subjects.filter((s) => (s.goalMinWeek || 0) > 0);
  const goalIndexByKey = goalSubjects.length ? new Map() : null;
  if (goalIndexByKey) {
    const currentWeekStart = startOfWeek(now, weekStart);
    for (let index = 0; index < 8; index += 1) {
      const weekStartDay = addDays(currentWeekStart, -7 * (7 - index));
      for (let day = 0; day < 7; day += 1) {
        goalIndexByKey.set(dateKey(addDays(weekStartDay, day)), index);
      }
    }
  }

  const aggregates = aggregateSessions(state.sessions, {
    rangeSet: keySet,
    comparison,
    trendStart: dateKey(addDays(now, -(TREND_N - 1))),
    goalIndexByKey,
  });
  const totalMin = aggregates.totalMin;
  const activeDays = aggregates.rangeDays.size;
  const avg = activeDays ? Math.round(totalMin / activeDays) : 0;
  const streakDays = streakFromDays(aggregates.dayTotals, todayKey);
  const perDay = activeDays ? (aggregates.rangeCount / activeDays) : 0;

  /* 按科目聚合：时长 + 记录条数 */
  const subjectRows = subjectRowsFrom(aggregates.bySubject);
  const maxSubject = Math.max(1, ...subjectRows.map((r) => r.min));

  /* v1.10：标签分布（跟随当前筛选范围，按累计时长排序，最多 8 个） */
  const tagRows = tagRowsFrom(aggregates.tagMap);
  const tagMax = Math.max(1, ...tagRows.map((r) => r.minutes || r.count));

  /* 本周目标进度（仅周视图展示） */
  const weekInfo = weekData(weekStart);
  const weekGoalRows = weekInfo.subjects
    .filter((s) => s.goalMinWeek > 0)
    .map((s) => ({
      ...s,
      pct: Math.min(100, Math.round((s.min / s.goalMinWeek) * 100)),
    }));
  const weekGoalDone = weekGoalRows.filter((g) => g.min >= g.goalMinWeek).length;

  /* 图表：本周按「本周一到周日」，其余按最近若干天 */
  /* v1.37：自定义区间内天数不多时逐日画；区间太长就只画最近 31 天，避免柱子挤出屏幕 */
  let chartDays;
  let chartNote;
  const chartMinutes = (key) => aggregates.dayTotals.get(key)?.minutes || 0;
  if (range === 'week') {
    chartDays = keys.map((k) => ({ key: k, date: parseKey(k), minutes: chartMinutes(k) }));
    chartNote = '本周';
  } else if (range === 'custom' && custom) {
    const all = keys.map((k) => ({ key: k, date: parseKey(k), minutes: chartMinutes(k) }));
    chartDays = all.length <= 31 ? all : all.slice(-31);
    chartNote = all.length <= 31 ? `区间 ${all.length} 天` : `区间最近 31 天`;
  } else {
    chartDays = recentDayList(14, aggregates.dayTotals);   // 月/全部：只画最近 14 天，避免 28 根柱在 390px 下横向溢出
    chartNote = `最近 ${chartDays.length} 天`;
  }
  const maxChart = Math.max(30, ...chartDays.map((d) => d.minutes));

  const total = fmtMin(totalMin);
  const recent = aggregates.recent;

  /* v1.4：周/月/全部 的环比对比（口径见 compareOf） */
  const cmp = compareOf(comparison, aggregates);

  /* v1.4：历史最好成绩（与当前时间段无关） */
  const longestDays = longestStreakFromDays(aggregates.dayTotals);
  const bestInfo = bestDayFromDays(aggregates.dayTotals);
  const bestDateText = bestInfo ? monthDayCN(parseKey(bestInfo.key)) : '—';
  const bestMinText = bestInfo ? fmtMinShort(bestInfo.minutes) : '';
  const allMin = aggregates.allMin;

  /* v1.7：最近 28 天科目趋势（折线取最活跃的 4 个科目） */
  const trendDays = recentDayList(TREND_N, aggregates.dayTotals);
  const trendSeries = [...aggregates.trendTotals.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 4)
    .map(([id]) => {
      const subject = getSubject(id);
      const dayMap = aggregates.trendBySubject.get(id);
      return {
        name: subject?.name || '未分类',
        color: subject?.color || '#98a0b3',
        emoji: subject?.emoji || '📘',
        points: trendDays.map((d) => dayMap.get(d.key) || 0),
      };
    });
  const trendDayTotals = trendDays.map((d) => aggregates.dayTotals.get(d.key)?.minutes || 0);
  const trendMaxDay = Math.max(30, ...trendDayTotals);
  const trendChart = { days: trendDays, max: trendMaxDay, series: trendSeries };

  /* v1.7：学习时段分布（按记录开始时间，跟随当前筛选范围） */
  const hourBars = aggregates.hourBars;
  const hourMax = Math.max(30, ...hourBars);
  const peakHour = peakHourOf(hourBars);

  /* v1.7：周目标达成历史（最近 8 周，每周达成目标的科目占比） */
  const currentWeekStart = startOfWeek(now, weekStart);
  const goalHistory = goalSubjects.length ? Array.from({ length: 8 }, (_, index) => {
    const ws = addDays(currentWeekStart, -7 * (7 - index));
    const from = dateKey(ws);
    const to = dateKey(addDays(ws, 6));
    const per = aggregates.goalTotals[index];
    const met = goalSubjects.filter((g) => (per.get(g.id) || 0) >= g.goalMinWeek).length;
    return { from, met, total: goalSubjects.length, pct: Math.round((met / goalSubjects.length) * 100), isNow: index === 7 };
  }) : [];

  const heat = heatmap(weekStart);
  const html = `
    <div class="seg fade-in" id="range-seg">
      ${RANGES.map((r) => `<button type="button" data-range="${r.key}" class="${r.key === range ? 'on' : ''}" aria-pressed="${r.key === range ? 'true' : 'false'}">${r.label}</button>`).join('')}
    </div>

    <section class="hero fade-in" style="margin-top:12px">
      <div class="hero-label">${rangeLabel}学习</div>
      <div class="hero-value" aria-live="polite"><b>${total.value}</b><span>${total.unit}</span></div>
      <div class="hero-sub">${aggregates.rangeCount} 条记录 · ${activeDays} 天 · 平均每学 ${fmtMinShort(avg)}</div>
    </section>

    <div class="stats-cmp fade-in" role="group" aria-label="${cmp.curLabel}与${cmp.prevLabel}对比">
      <p class="stats-cmp-line" aria-live="polite">
        <span class="stats-cmp-item"><span class="stats-cmp-k">${cmp.curLabel}</span><b class="stats-cmp-v">${fmtMinShort(cmp.cur)}</b></span>
        <span class="stats-cmp-dot" aria-hidden="true">·</span>
        <span class="stats-cmp-item"><span class="stats-cmp-k">${cmp.prevLabel}</span><b class="stats-cmp-v${cmp.showDelta ? '' : ' stats-cmp-v-muted'}">${cmp.prevText}</b></span>
        ${cmp.showDelta ? `<span class="stats-cmp-dot" aria-hidden="true">·</span><span class="stats-cmp-delta stats-cmp-${cmp.deltaKind}">${cmp.deltaText}</span>` : ''}
      </p>
    </div>

    <div class="stat-grid fade-in">
      <div class="stat"><b>${streakDays}<small>天</small></b><span>连续记录</span></div>
      <div class="stat"><b>${aggregates.rangeCount}<small>条</small></b><span>学习记录</span></div>
      <div class="stat"><b>${activeDays}<small>天</small></b><span>学习天数</span></div>
    </div>

    <div class="stat-grid stats-grid-2 fade-in">
      <div class="stat"><b>${longestDays}<small>天</small></b><span>最长连续</span></div>
      <div class="stat"><b>${bestDateText}</b><span>最佳单日${bestMinText ? ' · ' + bestMinText : ''}</span></div>
    </div>

    <section class="card fade-in">
      <div class="card-title"><h3>每日趋势</h3><span class="more">${chartNote} · 点柱看当天</span></div>
      <div class="chart">
        ${chartDays.map((d) => {
          const h = Math.max(4, Math.round((d.minutes / maxChart) * 100));
          const isToday = d.key === todayKey;
          return `<button class="chart-col" type="button" data-day="${d.key}" title="${d.key} · ${fmtMinShort(d.minutes)}">
            <div class="chart-bar${d.minutes ? ' has' : ''}${isToday ? ' today' : ''}" style="height:${h}%"></div>
            <div class="chart-lbl${isToday ? ' on' : ''}">${d.date.getDate()}</div>
          </button>`;
        }).join('')}
      </div>
    </section>

    <section class="card fade-in">
      <div class="card-title"><h3>科目分布</h3><span class="more">点击科目看明细</span></div>
      ${subjectRows.length ? `<div class="bars">
        ${subjectRows.map((r) => `<div class="bar-line"${r.id !== '__none' ? ` data-drill-subject="${esc(r.id)}" style="cursor:pointer" title="查看 ${esc(r.name)} 的学习记录"` : ''}>
          <span class="name"><span style="opacity:.85">${r.emoji}</span> ${esc(r.name)}</span>
          <div class="bar-track"><div class="bar-fill" style="width:${Math.max(4, Math.round((r.min / maxSubject) * 100))}%;background:${r.color}"></div></div>
          <span class="bar-val">${r.min ? fmtMinShort(r.min) : `${r.count} 条`}</span>
        </div>`).join('')}
      </div>` : `<div class="empty"><span class="em">📊</span><p>这个时间段还没有记录</p></div>`}
    </section>

    <section class="card fade-in">
      <div class="card-title"><h3>标签分布</h3><span class="more">点击标签看明细</span></div>
      ${tagRows.length ? `<div class="bars">
        ${tagRows.map((r) => `<div class="bar-line" data-drill-tag="${esc(r.tag)}" style="cursor:pointer" title="查看 #${esc(r.tag)} 的学习记录">
          <span class="name">#${esc(r.tag)}</span>
          <div class="bar-track"><div class="bar-fill" style="width:${Math.max(4, Math.round(((r.minutes || r.count) / tagMax) * 100))}%;background:#7d5cff"></div></div>
          <span class="bar-val">${r.minutes ? fmtMinShort(r.minutes) : r.count + ' 条'}</span>
        </div>`).join('')}
      </div>` : `<div class="empty"><span class="em">🏷️</span><p>这个时间段还没有用过标签</p></div>`}
    </section>

    <section class="card fade-in">
      <div class="card-title"><h3>科目趋势</h3><span class="more">最近 ${TREND_N} 天</span></div>
      ${trendSeries.length ? `
      <canvas id="trend-canvas" style="width:100%;height:190px;display:block" role="img" aria-label="最近 28 天各科目每日学习时长折线图"></canvas>
      <div class="trend-legend">${trendSeries.map((sr) => `<span class="trend-legend-item"><span class="trend-dot" style="background:${sr.color}"></span>${sr.emoji} ${esc(sr.name)}</span>`).join('')}</div>
      <p class="hint mt12">只画最近 ${TREND_N} 天最活跃的 ${trendSeries.length} 个科目 · 纵轴是当天总时长</p>`
      : `<div class="empty"><span class="em">📉</span><p>最近 ${TREND_N} 天还没有记录</p></div>`}
    </section>

    <section class="card fade-in">
      <div class="card-title"><h3>时段分布</h3><span class="more">${rangeLabel} · 按开始时间</span></div>
      ${aggregates.rangeCount ? `
      <div class="chart chart-hours">
        ${hourBars.map((m, h) => {
          const pct = Math.max(m ? 4 : 2, Math.round((m / hourMax) * 100));
          const lbl = [0, 6, 12, 18, 23].includes(h) ? String(h) : '';
          return `<div class="chart-col" title="${h} 点 · ${fmtMinShort(m)}">
            <div class="chart-bar${m ? ' has' : ''}" style="height:${pct}%"></div>
            <div class="chart-lbl${h === peakHour ? ' on' : ''}">${lbl}</div>
          </div>`;
        }).join('')}
      </div>
      <p class="hint mt12">${peakHour >= 0 ? `最常开始学习的时段：${hourBandText(peakHour)}（${peakHour} 点前后）` : '还没有可分析的记录'}</p>`
      : `<div class="empty"><span class="em">🕒</span><p>这个时间段还没有记录</p></div>`}
    </section>

    ${range === 'week' && weekGoalRows.length ? `
    <section class="card fade-in">
      <div class="card-title"><h3>本周目标</h3><span class="more">${weekGoalDone}/${weekGoalRows.length} 达成</span></div>
      <div class="bars">
        ${weekGoalRows.map((g) => `<div class="bar-line" data-goal="${g.id}" style="cursor:pointer">
          <span class="name"><span style="opacity:.85">${g.emoji}</span> ${esc(g.name)}</span>
          <div class="bar-track"><div class="bar-fill" style="width:${Math.max(2, g.pct)}%;background:${g.pct >= 100 ? 'var(--success, #12b76a)' : g.color}"></div></div>
          <span class="bar-val" style="color:${g.pct >= 100 ? 'var(--success, #12b76a)' : 'var(--text-3)'}">${g.pct}%</span>
        </div>`).join('')}
      </div>
      <p class="hint mt12">本周学习 / 每周目标（在科目编辑里设置）· 点击科目可调整</p>
    </section>` : ''}

    ${goalHistory.length ? `
    <section class="card fade-in">
      <div class="card-title"><h3>周目标达成</h3><span class="more">最近 8 周 · ${goalSubjects.length} 个科目有目标</span></div>
      <div class="chart chart-goalhist">
        ${goalHistory.map((w) => `<div class="chart-col" title="${w.from} 那周 · 达成 ${w.met}/${w.total}">
          <div class="chart-bar${w.pct >= 100 ? ' has' : ''}${w.isNow ? ' today' : ''}" style="height:${Math.max(3, w.pct)}%"></div>
          <div class="chart-lbl${w.isNow ? ' on' : ''}">${w.isNow ? '本周' : parseKey(w.from).getDate()}</div>
        </div>`).join('')}
      </div>
      <p class="hint mt12">每周达成周目标的科目占比 · 目标在科目编辑里设置</p>
    </section>` : ''}

    ${range === 'week' ? `
    <section class="card fade-in" id="report-card">
      <div class="card-title"><h3>学习周报</h3><span class="more">${weekInfo.rangeText}</span></div>
      <p class="hint" style="margin:0 0 14px">把这一周的坚持变成一张可以分享的卡片。</p>
      <div style="display:flex;gap:10px;margin-bottom:10px">
        <button class="btn primary" type="button" data-act="report-poster" style="flex:1">🖼️ 生成海报</button>
        <button class="btn" type="button" data-act="report-text" style="flex:1">📋 复制文字</button>
      </div>
      <button class="btn block" type="button" data-act="weekly-report">📅 查看完整周报</button>
    </section>` : ''}

    <section class="card fade-in" id="streak-card-card">
      <div class="card-title"><h3>连续打卡</h3><span class="more">${streakDays} 天</span></div>
      <p class="hint" style="margin:0 0 14px">把连续坚持的天数做成一张卡片，发给未来的自己。</p>
      <button class="btn primary block" type="button" data-act="streak-card" aria-label="生成连续打卡分享卡">🎴 打卡卡</button>
    </section>

    <section class="card fade-in" id="insights-card">
      <div class="card-title"><h3>学习洞察</h3><span class="more">节奏 · 时段 · 科目</span></div>
      <p class="hint" style="margin:0 0 14px">把昼夜节律、一周状态、科目结构与自动观察整理成一份画像，帮你看清自己的学习方式。</p>
      <button class="btn block" type="button" data-act="insights">🧭 打开学习洞察</button>
    </section>

    <section class="card fade-in" id="month-report-card">
      <div class="card-title"><h3>月度报告</h3><span class="more">这个月走了多远</span></div>
      <p class="hint" style="margin:0 0 14px">日历、科目、标签与目标达成，把这个月叠成一份总结，还能存成海报。</p>
      <button class="btn block" type="button" data-act="month-report">📊 查看月度报告</button>
    </section>

    <section class="card fade-in" id="calendar-card">
      <div class="card-title"><h3>学习日历</h3><span class="more">按天回看</span></div>
      <p class="hint" style="margin:0 0 14px">把一年的每一天铺成一张日历，回看和补记都更方便。</p>
      <button class="btn block" type="button" data-act="calendar">📅 打开学习日历</button>
    </section>

    <section class="card fade-in" id="year-review-card">
      <div class="card-title"><h3>年度回顾</h3><span class="more">${new Date().getFullYear()} 年</span></div>
      <p class="hint" style="margin:0 0 14px">把一整年的学习叠成一份总结，还能存成年度海报。</p>
      <button class="btn block" type="button" data-act="year-review">🗓️ 查看年度回顾</button>
    </section>

    <section class="card fade-in">
      <div class="card-title"><h3>最近记录</h3><span class="more">${activeDays ? `平均每学 ${perDay.toFixed(1)} 条` : ''}</span></div>
      ${recent.length ? recent.map((s) => recordItem(s, { showDate: true })).join('') : `<div class="empty"><span class="em">📖</span><p>还没有学习记录</p></div>`}
    </section>

    <section class="card fade-in">
      <div class="card-title"><h3>记录热力</h3><span class="more">最近 8 周</span></div>
      ${heat}
    </section>
  `;

  /* v1.37：统计页自定义时间范围（与记录页同一套交互） */
  function openCustomRange() {
    const now = new Date();
    const today = dateKey(now);
    const defFrom = custom ? custom.from : dateKey(new Date(now.getFullYear(), now.getMonth(), 1));
    const defTo = custom ? custom.to : today;
    openSheet(`
      <h2 class="sheet-title">自定义时间范围</h2>
      <p class="sheet-desc">统计开始到结束日期之间的学习情况，结束日期当天也算在内。</p>
      <div class="chips range-quick" id="range-quick">
        <button class="chip chip-sm" type="button" data-preset="d30">近 30 天</button>
        <button class="chip chip-sm" type="button" data-preset="lastMonth">上月</button>
        <button class="chip chip-sm" type="button" data-preset="year">今年</button>
      </div>
      <div class="range-fields">
        <div class="field"><label for="stats-range-from">开始日期</label><input class="input" id="stats-range-from" type="date" max="${today}" value="${defFrom}" /></div>
        <div class="field"><label for="stats-range-to">结束日期</label><input class="input" id="stats-range-to" type="date" max="${today}" value="${defTo}" /></div>
      </div>
      <div class="sheet-actions">
        <button class="btn" type="button" data-act="cancel">取消</button>
        <button class="btn primary" type="button" data-act="apply">应用</button>
      </div>
    `, (sheet) => {
      const fromEl = sheet.querySelector('#stats-range-from');
      const toEl = sheet.querySelector('#stats-range-to');
      const presetEls = Array.from(sheet.querySelectorAll('[data-preset]'));
      const clearPreset = () => presetEls.forEach((b) => b.classList.remove('on'));
      function applyPreset(kind) {
        const n = new Date();
        let f; let t;
        if (kind === 'd30') {
          f = dateKey(addDays(n, -29)); t = dateKey(n);
        } else if (kind === 'lastMonth') {
          f = dateKey(new Date(n.getFullYear(), n.getMonth() - 1, 1));
          t = dateKey(new Date(n.getFullYear(), n.getMonth(), 0));
        } else {
          f = dateKey(new Date(n.getFullYear(), 0, 1)); t = dateKey(n);
        }
        fromEl.value = f;
        toEl.value = t;
        presetEls.forEach((b) => b.classList.toggle('on', b.dataset.preset === kind));
      }
      presetEls.forEach((b) => b.addEventListener('click', () => applyPreset(b.dataset.preset)));
      [fromEl, toEl].forEach((el) => el.addEventListener('input', clearPreset));
      sheet.querySelector('[data-act="cancel"]').addEventListener('click', closeSheet);
      sheet.querySelector('[data-act="apply"]').addEventListener('click', () => {
        const f = fromEl.value;
        const t = toEl.value;
        if (!f || !t) { toast('请选择开始和结束日期'); return; }
        if (f > t) { toast('开始日期不能晚于结束日期'); return; }
        closeSheet();
        haptic();
        toast(`已筛选 ${f} 至 ${t}`);
        ctx.go(`#/stats?range=custom&from=${f}&to=${t}`);
      });
    });
  }

  /* v1.38：科目 / 标签分布点击下钻到记录页，并带上当前统计区间，明细口径与统计一致 */
  function drillHref(extra) {
    const from = keys[0];
    const to = keys[keys.length - 1];
    const qs = new URLSearchParams({ range: 'custom', from, to, ...extra });
    return '#/log?' + qs.toString();
  }

  function mount(root) {
    root.addEventListener('click', (event) => {
      const target = event.target instanceof Element ? event.target : null;
      if (!target) return;

      const drillSubject = target.closest('[data-drill-subject]');
      if (drillSubject) {
        haptic();
        ctx.go(drillHref({ subject: drillSubject.dataset.drillSubject }));
        return;
      }

      const drillTag = target.closest('[data-drill-tag]');
      if (drillTag) {
        haptic();
        ctx.go(drillHref({ tag: drillTag.dataset.drillTag }));
        return;
      }

      const rangeButton = target.closest('[data-range]');
      if (rangeButton) {
        if (rangeButton.dataset.range === 'custom') openCustomRange();
        else ctx.go('#/stats?range=' + rangeButton.dataset.range);
        return;
      }

      const dayButton = target.closest('[data-day]');
      if (dayButton) {
        openDaySheet(dayButton.dataset.day, () => ctx.refresh());
        return;
      }

      const sessionRow = target.closest('[data-session]');
      if (sessionRow) {
        openRecordSheet({ id: sessionRow.dataset.session, onChange: () => ctx.refresh() });
        return;
      }

      const goalRow = target.closest('[data-goal]');
      if (goalRow) {
        if (getSubject(goalRow.dataset.goal)) location.hash = '#/subjects';
        return;
      }

      const actionButton = target.closest('[data-act]');
      if (!actionButton) return;
      switch (actionButton.dataset.act) {
        case 'report-poster': openPosterSheet(); break;
        case 'report-text': copyWeeklyText(); break;
        case 'weekly-report': ctx.go('#/weekly'); break;
        case 'streak-card': openStreakCard(); break;
        case 'year-review': ctx.go('#/review?year=' + now.getFullYear()); break;
        case 'calendar': ctx.go('#/calendar?year=' + now.getFullYear()); break;
        case 'insights': ctx.go('#/insights?range=30'); break;
        case 'month-report':
          ctx.go('#/monthly?year=' + now.getFullYear() + '&month=' + (now.getMonth() + 1));
          break;
        default: break;
      }
    }, { signal: controller.signal });
    const trendCanvas = root.querySelector('#trend-canvas');
    if (trendCanvas && trendSeries.length) drawTrendChart(trendCanvas, trendChart);
  }

  /* ---------- v1.7：科目趋势折线（跟随主题色的 Canvas） ---------- */
  function drawTrendChart(canvas, chart) {
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const cssW = canvas.clientWidth || 320;
    const cssH = 190;
    canvas.width = Math.round(cssW * dpr);
    canvas.height = Math.round(cssH * dpr);
    const g = canvas.getContext('2d');
    if (!g) return;
    g.scale(dpr, dpr);
    const css = getComputedStyle(document.documentElement);
    const cvar = (name, fb) => (css.getPropertyValue(name) || '').trim() || fb;
    const gridColor = cvar('--border', '#e2e6f0');
    const textColor = cvar('--text-3', '#98a0b3');
    const PAD_L = 42; const PAD_R = 10; const PAD_T = 10; const PAD_B = 20;
    const plotW = cssW - PAD_L - PAD_R;
    const plotH = cssH - PAD_T - PAD_B;
    const n = chart.days.length;
    const xAt = (i) => PAD_L + (n <= 1 ? plotW / 2 : (i / (n - 1)) * plotW);
    const yAt = (m) => PAD_T + plotH - (m / chart.max) * plotH;
    g.clearRect(0, 0, cssW, cssH);
    g.strokeStyle = gridColor;
    g.lineWidth = 1;
    [1, 0.5, 0].forEach((t) => {
      const y = Math.round(PAD_T + plotH - t * plotH) + 0.5;
      g.beginPath(); g.moveTo(PAD_L, y); g.lineTo(cssW - PAD_R, y); g.stroke();
      g.fillStyle = textColor; g.font = '10px sans-serif'; g.textAlign = 'right'; g.textBaseline = 'middle';
      g.fillText(fmtMinShort(Math.round(chart.max * t)), PAD_L - 6, y);
    });
    g.fillStyle = textColor; g.font = '10px sans-serif'; g.textAlign = 'center'; g.textBaseline = 'top';
    chart.days.forEach((d, i) => {
      if (i % 7 === 0 || i === n - 1) g.fillText(String(d.date.getDate()), xAt(i), PAD_T + plotH + 5);
    });
    chart.series.forEach((sr) => {
      g.strokeStyle = sr.color; g.lineWidth = 2; g.lineJoin = 'round'; g.lineCap = 'round';
      g.beginPath();
      sr.points.forEach((m, i) => {
        const x = xAt(i); const y = yAt(m);
        if (i === 0) g.moveTo(x, y); else g.lineTo(x, y);
      });
      g.stroke();
      g.fillStyle = sr.color;
      sr.points.forEach((m, i) => {
        if (m > 0) { g.beginPath(); g.arc(xAt(i), yAt(m), 2.2, 0, Math.PI * 2); g.fill(); }
      });
    });
  }

  /* ---------- 周报：海报 + 文字 ---------- */
  function copyWeeklyText() {
    const text = weeklyText(weekInfo);
    const done = () => toast('周报已复制，去粘贴吧');
    haptic();
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(done).catch(() => fallbackCopy(text, done));
    } else fallbackCopy(text, done);
  }

  function fallbackCopy(text, done) {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.cssText = 'position:fixed;opacity:0;top:0';
    document.body.appendChild(ta);
    ta.select();
    try { document.execCommand('copy'); done(); } catch (_) { toast('复制失败，请手动选择文字'); }
    ta.remove();
  }

  function openPosterSheet() {
    haptic();
    openSheet(`
      <h2 class="sheet-title">学习周报海报</h2>
      <p class="sheet-desc">${weekInfo.rangeText} · 长按或保存下面的图片即可分享。</p>
      <div style="display:flex;justify-content:center">
        <canvas id="report-canvas" style="width:100%;max-width:300px;height:auto;border-radius:16px;box-shadow:0 8px 28px rgba(0,0,0,.18)"></canvas>
      </div>
      <div class="sheet-actions">
        <button class="btn" type="button" data-act="cancel">关闭</button>
        <button class="btn primary" type="button" data-act="save-img">保存图片</button>
      </div>
    `, (sheet) => {
      const canvas = sheet.querySelector('#report-canvas');
      drawWeeklyPoster(canvas, weekInfo);
      sheet.querySelector('[data-act="cancel"]').addEventListener('click', closeSheet);
      sheet.querySelector('[data-act="save-img"]').addEventListener('click', () => {
        try {
          const dataUrl = canvas.toDataURL('image/png');
          const name = posterFilename(weekInfo);
          if (window.AndroidApp && window.AndroidApp.saveImage) {
            const ok = window.AndroidApp.saveImage(name, dataUrl);
            toast(ok ? '海报已保存到相册' : '保存失败，请重试');
            if (ok) closeSheet();
            return;
          }
          const a = document.createElement('a');
          a.href = dataUrl;
          a.download = name;
          document.body.appendChild(a);
          a.click();
          a.remove();
          toast('海报已保存');
        } catch (err) {
          console.error(err);
          toast('保存失败');
        }
      });
    });
  }

  /* ---------- 连续打卡分享卡 ---------- */
  function openStreakCard() {
    haptic();
    const data = {
      streak: streakDays,
      longest: longestDays,
      totalMin: allMin,
      days: lastNDays(7),
    };
    openSheet(`
      <h2 class="sheet-title">连续打卡卡</h2>
      <p class="sheet-desc">已连续 ${streakDays} 天 · 最长 ${longestDays} 天 · 累计 ${fmtMinShort(allMin)}</p>
      <div class="stats-canvas-wrap">
        <canvas id="streak-canvas" class="stats-canvas"></canvas>
      </div>
      <div class="sheet-actions">
        <button class="btn" type="button" data-act="cancel">关闭</button>
        <button class="btn primary" type="button" data-act="save-img">保存图片</button>
      </div>
    `, (sheet) => {
      const canvas = sheet.querySelector('#streak-canvas');
      drawStreakCard(canvas, data);
      sheet.querySelector('[data-act="cancel"]').addEventListener('click', closeSheet);
      sheet.querySelector('[data-act="save-img"]').addEventListener('click', () => {
        try {
          const dataUrl = canvas.toDataURL('image/png');
          const name = streakFilename(data);
          if (window.AndroidApp && window.AndroidApp.saveImage) {
            const ok = window.AndroidApp.saveImage(name, dataUrl);
            toast(ok ? '打卡卡已保存到相册' : '保存失败，请重试');
            if (ok) closeSheet();
            return;
          }
          const a = document.createElement('a');
          a.href = dataUrl;
          a.download = name;
          document.body.appendChild(a);
          a.click();
          a.remove();
          toast('打卡卡已保存');
          closeSheet();
        } catch (err) {
          console.error(err);
          toast('保存失败');
        }
      });
    });
  }

  return {
    title: '统计',
    sub: '看见自己的积累',
    html,
    mount,
    cleanup: () => controller.abort(),
  };
}

function heatmap(weekStart) {
  const cells = [];
  const today = new Date();
  const todayKey = dateKey(today);
  const start = startOfWeek(addDays(today, -7 * 7), weekStart);
  const dayTotals = new Map();
  getState().sessions.forEach((session) => {
    const key = dateKey(new Date(session.end));
    if (key >= todayKey) return;
    const day = dayTotals.get(key) || { minutes: 0, count: 0 };
    day.minutes += session.minutes;
    day.count += 1;
    dayTotals.set(key, day);
  });
  let maxMin = 30;
  dayTotals.forEach((day) => { if (day.minutes > maxMin) maxMin = day.minutes; });
  const order = Array.from({ length: 8 * 7 }, (_, i) => addDays(start, i));
  order.forEach((d) => {
    const key = dateKey(d);
    const min = dayTotals.get(key)?.minutes || 0;
    const level = min === 0 ? 0 : Math.min(4, Math.ceil((min / maxMin) * 4));
    const alpha = [0.06, 0.28, 0.48, 0.72, 1][level];
    const future = key > todayKey;
    cells.push(`<button type="button" data-day="${key}" title="${key} · ${fmtMinShort(min)}"${future ? ' disabled' : ''} style="aspect-ratio:1;padding:0;border:0;border-radius:5px;cursor:${future ? 'default' : 'pointer'};background:color-mix(in srgb,var(--primary) ${Math.round(alpha * 100)}%,var(--surface-2));${key === dateKey(today) ? 'outline:1.5px solid var(--primary);outline-offset:1px' : ''}${future ? ';opacity:.35' : ''}"></button>`);
  });
  return `<div class="heatmap" style="display:grid;grid-template-columns:repeat(7,1fr);gap:5px">${cells.join('')}</div>
    <div style="display:flex;align-items:center;justify-content:flex-end;gap:5px;margin-top:10px" class="hint">
      <span>少</span>
      ${[0.06, 0.28, 0.48, 0.72, 1].map((a) => `<span style="width:11px;height:11px;border-radius:3px;background:color-mix(in srgb,var(--primary) ${Math.round(a * 100)}%,var(--surface-2))"></span>`).join('')}
      <span>多</span>
    </div>`;
}
