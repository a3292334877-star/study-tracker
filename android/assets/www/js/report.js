/* 周报：文字总结 + Canvas 海报卡片导出 */
import { getState, getSubject, dateKey, addDays, startOfWeek, parseKey, planWeek } from './store.js';
import { fmtMinShort, fmtMin } from './util.js';

const POSTER_FONT = '"PingFang SC","Microsoft YaHei",sans-serif';
const POSTER_WIDTH = 750;
const POSTER_SCALE = 2;
const POSTER_CARD_X = 40;
const POSTER_CARD_WIDTH = POSTER_WIDTH - 80;
const POSTER_INNER_X = POSTER_CARD_X + 40;
const POSTER_INNER_WIDTH = POSTER_CARD_WIDTH - 80;
const POSTER_CARD_Y = 210;
const WATERMARK = '记录 · 坚持 · 成长 —— 来自「学习记录」';

function finiteSize(value, fallback = 0) {
  const size = Number(value);
  return Number.isFinite(size) && size > 0 ? size : fallback;
}

function beginPoster(canvas, height, title, subtitle) {
  if (!canvas || typeof canvas.getContext !== 'function') return null;
  const safeHeight = finiteSize(height, POSTER_CARD_Y + 120);
  let ctx;
  try {
    canvas.width = Math.max(1, Math.round(POSTER_WIDTH * POSTER_SCALE));
    canvas.height = Math.max(1, Math.round(safeHeight * POSTER_SCALE));
    ctx = canvas.getContext('2d');
  } catch (_) {
    return null;
  }
  if (!ctx) return null;
  ctx.save();
  ctx.scale(POSTER_SCALE, POSTER_SCALE);
  ctx.textBaseline = 'alphabetic';

  const bg = ctx.createLinearGradient(0, 0, 0, safeHeight);
  bg.addColorStop(0, '#4f6df5');
  bg.addColorStop(0.55, '#7d5cff');
  bg.addColorStop(1, '#5b4bd8');
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, POSTER_WIDTH, safeHeight);

  ctx.globalAlpha = 0.12;
  ctx.fillStyle = '#ffffff';
  ctx.beginPath(); ctx.arc(660, 96, 170, 0, Math.PI * 2); ctx.fill();
  ctx.beginPath(); ctx.arc(60, safeHeight - 130, 150, 0, Math.PI * 2); ctx.fill();
  ctx.globalAlpha = 1;

  drawText(ctx, title, POSTER_WIDTH / 2, 78, {
    font: `500 26px ${POSTER_FONT}`, color: 'rgba(255,255,255,0.92)', align: 'center', maxWidth: POSTER_WIDTH - 80,
  });
  drawText(ctx, subtitle, POSTER_WIDTH / 2, 140, {
    font: `700 40px ${POSTER_FONT}`, color: '#ffffff', align: 'center', maxWidth: POSTER_WIDTH - 80,
  });
  return ctx;
}

function finishPoster(ctx, height) {
  const safeHeight = finiteSize(height, POSTER_CARD_Y + 120);
  drawText(ctx, WATERMARK, POSTER_WIDTH / 2, safeHeight - 52, {
    font: `500 24px ${POSTER_FONT}`, color: 'rgba(255,255,255,0.85)', align: 'center', maxWidth: POSTER_WIDTH - 40,
  });
  ctx.restore();
}

function drawPosterCard(ctx, height) {
  fillRoundRect(ctx, POSTER_CARD_X, POSTER_CARD_Y, POSTER_CARD_WIDTH, finiteSize(height), 32, 'rgba(255,255,255,0.96)');
}

function truncateText(ctx, value, maxWidth) {
  const text = String(value ?? '');
  const width = finiteSize(maxWidth);
  if (!text || width <= 0) return '';
  if (ctx.measureText(text).width <= width) return text;
  const chars = Array.from(text);
  const ellipsis = '…';
  if (ctx.measureText(ellipsis).width > width) return '';
  let low = 0;
  let high = chars.length;
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    if (ctx.measureText(chars.slice(0, mid).join('') + ellipsis).width <= width) low = mid;
    else high = mid - 1;
  }
  return chars.slice(0, low).join('') + ellipsis;
}

function drawText(ctx, value, x, y, options = {}) {
  ctx.font = options.font || `400 26px ${POSTER_FONT}`;
  ctx.fillStyle = options.color || '#1a1d2e';
  ctx.textAlign = options.align || 'left';
  const text = options.maxWidth == null
    ? String(value ?? '')
    : truncateText(ctx, value, options.maxWidth);
  if (text) ctx.fillText(text, x, y);
  return text;
}

function wrapText(ctx, value, maxWidth, maxLines = Infinity) {
  const text = String(value ?? '');
  if (!text || finiteSize(maxWidth) <= 0 || maxLines < 1) return [];
  const lines = [];
  let line = '';
  Array.from(text).forEach((char) => {
    const candidate = line + char;
    if (line && ctx.measureText(candidate).width > maxWidth) {
      lines.push(line);
      line = char === ' ' ? '' : char;
    } else {
      line = candidate;
    }
  });
  if (line) lines.push(line);
  if (lines.length <= maxLines) return lines;
  const result = lines.slice(0, maxLines);
  const last = maxLines - 1;
  result[last] = truncateText(ctx, lines.slice(last).join(''), maxWidth);
  return result;
}

function drawSectionHeading(ctx, title, y, trailing = '') {
  ctx.font = `600 30px ${POSTER_FONT}`;
  const trailingWidth = trailing ? ctx.measureText(trailing).width : 0;
  drawText(ctx, title, POSTER_INNER_X, y + 30, {
    font: `600 30px ${POSTER_FONT}`, maxWidth: POSTER_INNER_WIDTH - trailingWidth - (trailing ? 20 : 0),
  });
  if (trailing) {
    drawText(ctx, trailing, POSTER_INNER_X + POSTER_INNER_WIDTH, y + 30, {
      font: `700 30px ${POSTER_FONT}`, color: '#4f6df5', align: 'right', maxWidth: POSTER_INNER_WIDTH / 2,
    });
  }
}

function drawStatCards(ctx, stats, y, options = {}) {
  const items = Array.isArray(stats) ? stats.filter(Boolean) : [];
  if (!items.length) return;
  const gap = finiteSize(options.gap, 12);
  const height = finiteSize(options.height, 118);
  const width = (POSTER_INNER_WIDTH - gap * (items.length - 1)) / items.length;
  if (width <= 0) return;
  items.forEach(([value, label], index) => {
    const x = POSTER_INNER_X + index * (width + gap);
    fillRoundRect(ctx, x, y, width, height, 22, '#f4f6fb');
    drawText(ctx, value, x + width / 2, y + finiteSize(options.valueY, 56), {
      font: options.valueFont || `700 36px ${POSTER_FONT}`, align: 'center', maxWidth: width - 16,
    });
    drawText(ctx, label, x + width / 2, y + finiteSize(options.labelY, 94), {
      font: options.labelFont || `400 22px ${POSTER_FONT}`, color: '#6b7280', align: 'center', maxWidth: width - 16,
    });
  });
}

function drawHeroMetric(ctx, value, unit, y, options = {}) {
  const valueFont = options.valueFont || `800 88px ${POSTER_FONT}`;
  const unitFont = options.unitFont || `500 34px ${POSTER_FONT}`;
  const gap = options.gap ?? 10;
  const maxWidth = finiteSize(options.maxWidth, POSTER_INNER_WIDTH);
  ctx.font = valueFont;
  const rawValue = String(value ?? '');
  const rawUnit = String(unit ?? '');
  ctx.font = unitFont;
  const rawUnitWidth = ctx.measureText(rawUnit).width;
  const unitSpace = rawUnit ? Math.min(maxWidth, rawUnitWidth + gap) : 0;
  ctx.font = valueFont;
  const renderedValue = truncateText(ctx, rawValue, Math.max(0, maxWidth - unitSpace));
  const valueWidth = ctx.measureText(renderedValue).width;
  ctx.font = unitFont;
  const renderedUnit = rawUnit ? truncateText(ctx, rawUnit, Math.max(0, maxWidth - valueWidth - gap)) : '';
  const unitWidth = ctx.measureText(renderedUnit).width;
  const totalWidth = valueWidth + (renderedUnit ? gap + unitWidth : 0);
  const left = POSTER_WIDTH / 2 - totalWidth / 2;
  drawText(ctx, renderedValue, left, y, { font: valueFont });
  if (renderedUnit) drawText(ctx, renderedUnit, left + valueWidth + gap, y, { font: unitFont, color: '#6b7280' });
}

function drawTagPills(ctx, tags, y) {
  const names = (Array.isArray(tags) ? tags : []).slice(0, 6);
  if (!names.length) return;
  ctx.font = `400 26px ${POSTER_FONT}`;
  const gap = 12;
  const padding = 28;
  const pills = names.map((tag) => {
    const label = '#' + String(tag?.name ?? tag ?? '');
    return { label, width: Math.ceil(ctx.measureText(label).width) + padding };
  });
  const desiredWidth = pills.reduce((sum, pill) => sum + pill.width, 0);
  const availableWidth = POSTER_INNER_WIDTH - gap * (pills.length - 1);
  if (desiredWidth > availableWidth) {
    const ratio = availableWidth / desiredWidth;
    pills.forEach((pill) => { pill.width = Math.max(1, Math.floor(pill.width * ratio)); });
  }
  let x = POSTER_INNER_X;
  const lineY = y + 44;
  pills.forEach((pill) => {
    fillRoundRect(ctx, x, lineY, pill.width, 36, 18, '#f4f6fb');
    const label = wrapText(ctx, pill.label, Math.max(0, pill.width - 20), 1)[0] || '';
    drawText(ctx, label, x + pill.width / 2, lineY + 26, {
      font: `400 26px ${POSTER_FONT}`, color: '#6b7280', align: 'center',
    });
    x += pill.width + gap;
  });
}

export function weekData(weekStart = 1, ref = new Date()) {
  const state = getState();
  const start = startOfWeek(ref, weekStart);
  const keys = Array.from({ length: 7 }, (_, i) => dateKey(addDays(start, i)));
  const keySet = new Set(keys);
  const inRange = state.sessions.filter((s) => keySet.has(dateKey(new Date(s.end))));
  const totalMin = inRange.reduce((sum, s) => sum + s.minutes, 0);
  const activeDays = new Set(inRange.map((s) => dateKey(new Date(s.end)))).size;

  const bySubject = new Map();
  inRange.forEach((s) => {
    const id = s.subjectId || '__none';
    bySubject.set(id, (bySubject.get(id) || 0) + s.minutes);
  });
  const subjects = [...bySubject.entries()]
    .map(([id, min]) => {
      const sub = getSubject(id);
      return {
        id,
        name: sub?.name || '未分类',
        emoji: sub?.emoji || '📘',
        color: sub?.color || '#98a0b3',
        min,
        goalMinWeek: sub?.goalMinWeek || 0,
      };
    })
    .sort((a, b) => b.min - a.min);

  /* 学了什么：取本周记录里最常出现的内容标题，去重取前 6 */
  const titleCount = new Map();
  inRange.forEach((s) => {
    const t = (s.title || '').trim();
    if (!t) return;
    titleCount.set(t, (titleCount.get(t) || 0) + 1);
  });
  const highlights = [...titleCount.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 6)
    .map(([t]) => t);

  /* v1.29：按天、标签、时段补齐周报需要的数据；都从同一批 inRange 记录算，口径一致 */
  const settings = state.settings || {};
  const dailyGoal = Math.max(0, Math.round(Number(settings.dailyGoalMin) || 0));
  const weeklyGoal = Math.max(0, Math.round(Number(settings.weeklyGoalMin) || 0));
  const todayKey = dateKey(new Date());
  const dayMap = new Map();
  inRange.forEach((s) => {
    const k = dateKey(new Date(s.end));
    const row = dayMap.get(k) || { minutes: 0, count: 0 };
    row.minutes += Number(s.minutes) || 0;
    row.count += 1;
    dayMap.set(k, row);
  });
  const daily = keys.map((key) => {
    const date = parseKey(key);
    const row = dayMap.get(key) || { minutes: 0, count: 0 };
    return {
      key,
      day: date.getDate(),
      month: date.getMonth() + 1,
      label: `${date.getMonth() + 1}/${date.getDate()}`,
      minutes: row.minutes,
      count: row.count,
      goalMet: dailyGoal > 0 && row.minutes >= dailyGoal,
      isToday: key === todayKey,
      future: key > todayKey,
    };
  });
  let bestDay = null;
  daily.forEach((x) => {
    if (x.minutes <= 0) return;
    if (!bestDay || x.minutes > bestDay.minutes || (x.minutes === bestDay.minutes && x.count > bestDay.count)) {
      bestDay = { key: x.key, minutes: x.minutes, count: x.count };
    }
  });

  const tagMap = new Map();
  inRange.forEach((s) => {
    (Array.isArray(s.tags) ? s.tags : []).forEach((tag) => {
      const row = tagMap.get(tag) || { name: tag, count: 0, minutes: 0 };
      row.count += 1;
      row.minutes += Number(s.minutes) || 0;
      tagMap.set(tag, row);
    });
  });
  const tags = [...tagMap.values()]
    .sort((a, b) => b.count - a.count || b.minutes - a.minutes || (a.name < b.name ? -1 : 1))
    .slice(0, 8);

  const hourMin = Array.from({ length: 24 }, () => 0);
  inRange.forEach((s) => { hourMin[new Date(s.start).getHours()] += Number(s.minutes) || 0; });
  let peakHour = -1;
  hourMin.forEach((m, h) => { if (m > 0 && (peakHour < 0 || m > hourMin[peakHour])) peakHour = h; });

  const first = parseKey(keys[0]);
  const last = parseKey(keys[6]);
  const pw = planWeek(keys[0]) || {};
  const rangeText = first.getFullYear() === last.getFullYear()
    ? `${first.getMonth() + 1}月${first.getDate()}日 - ${last.getMonth() + 1}月${last.getDate()}日`
    : `${first.getFullYear()}年${first.getMonth() + 1}月${first.getDate()}日 - ${last.getFullYear()}年${last.getMonth() + 1}月${last.getDate()}日`;
  return {
    start,
    end: last,
    rangeText,
    totalMin,
    count: inRange.length,
    activeDays,
    avg: activeDays ? Math.round(totalMin / activeDays) : 0,
    subjects,
    highlights,
    goalMet: subjects.filter((s) => s.goalMinWeek > 0 && s.min >= s.goalMinWeek).length,
    goalTotal: subjects.filter((s) => s.goalMinWeek > 0).length,
    /* 以下为 v1.29 周报页面新增字段 */
    daily,
    dailyGoal,
    weeklyGoal,
    goalPct: weeklyGoal > 0 ? Math.min(100, Math.round((totalMin / weeklyGoal) * 100)) : 0,
    bestDay,
    peakHour,
    tags,
    plan: {
      total: pw.total || 0,
      done: pw.done || 0,
      pct: pw.pct || 0,
      estMin: pw.planned || pw.totalMin || 0,
      actualMin: totalMin,
      diffMin: totalMin - (pw.planned || pw.totalMin || 0),
    },
  };
}

/* 文字版总结：适合复制到微信群 / 笔记 */
export function weeklyText(d) {
  const lines = [];
  lines.push('📚 我的学习周报');
  lines.push(`📅 ${d.rangeText}`);
  lines.push('');
  lines.push(`⏱ 累计学习 ${fmtMinShort(d.totalMin)} · ${d.count} 条记录 · 学习 ${d.activeDays} 天`);
  if (d.weeklyGoal > 0) lines.push(`🎯 周总目标 ${fmtMinShort(d.totalMin)} / ${fmtMinShort(d.weeklyGoal)}（${d.goalPct}%）`);
  if (d.plan && d.plan.total > 0) {
    lines.push(d.plan.estMin > 0
      ? `本周计划：完成 ${d.plan.done}/${d.plan.total} 项（${d.plan.pct}%） · 预计 ${fmtMinShort(d.plan.estMin)} / 实际 ${fmtMinShort(d.plan.actualMin)}`
      : `本周计划：完成 ${d.plan.done}/${d.plan.total} 项（${d.plan.pct}%）`);
  }
  if (d.goalTotal > 0) lines.push(`🎯 周目标达成 ${d.goalMet}/${d.goalTotal} 个科目`);
  if (d.subjects.length) {
    lines.push('');
    lines.push('📖 科目分布：');
    d.subjects.slice(0, 5).forEach((s, i) => {
      lines.push(`  ${i + 1}. ${s.emoji} ${s.name}：${fmtMinShort(s.min)}`);
    });
  }
  if (d.highlights.length) {
    lines.push('');
    lines.push('✏️ 本周学了：');
    d.highlights.forEach((t) => lines.push(`  · ${t}`));
  }
  lines.push('');
  lines.push('—— 来自「学习记录」App');
  return lines.join('\n');
}

/* Canvas 海报：2x 高清竖版卡片，高度按内容自适应，不重叠 */
export function drawWeeklyPoster(canvas, d) {
  const F = POSTER_FONT;
  const W = POSTER_WIDTH;
  const IN_X = POSTER_INNER_X;
  const IN_W = POSTER_INNER_WIDTH;
  const CARD_Y = POSTER_CARD_Y;
  const SEC_HEAD = 46;
  const ROW_H = 72;
  const HL_H = 42;

  const goals = d.goalTotal > 0 ? d.subjects.filter((s) => s.goalMinWeek > 0) : [];
  const dist = d.subjects.slice(0, 5);
  const highlights = d.highlights.slice(0, 5);

  /* 先按内容算高度，再定画布与卡片尺寸 */
  const sections = [];
  sections.push({ kind: 'hero', h: 200 });
  sections.push({ kind: 'stats', h: 168 });
  if (goals.length) sections.push({ kind: 'goal', h: SEC_HEAD + goals.length * ROW_H + 16 });
  if (dist.length) sections.push({ kind: 'dist', h: SEC_HEAD + dist.length * ROW_H + 8 });
  if (highlights.length) sections.push({ kind: 'hl', h: SEC_HEAD + highlights.length * HL_H + 12 });

  const contentH = sections.reduce((sum, s) => sum + s.h, 0);
  const CARD_H = 34 + contentH + 30;
  const H = CARD_Y + CARD_H + 120;

  const ctx = beginPoster(canvas, H, '我 的 学 习 周 报', d.rangeText);
  if (!ctx) return canvas;
  drawPosterCard(ctx, CARD_H);

  let y = CARD_Y + 34;

  sections.forEach((sec) => {
    if (sec.kind === 'hero') {
      const t = fmtMin(d.totalMin);
      drawText(ctx, '累计学习', W / 2, y + 28, {
        font: `500 24px ${F}`, color: '#9aa1b2', align: 'center', maxWidth: IN_W,
      });

      drawHeroMetric(ctx, t.value, t.unit, y + 150, {
        valueFont: `800 92px ${F}`, unitFont: `500 34px ${F}`, gap: 12,
      });
    } else if (sec.kind === 'stats') {
      const stats = [
        [String(d.count), '学习记录'],
        [String(d.activeDays), '学习天数'],
        [fmtMinShort(d.avg), '日均时长'],
      ];
      drawStatCards(ctx, stats, y, {
        gap: 14, height: 128, valueY: 62, labelY: 102,
        valueFont: `700 44px ${F}`, labelFont: `400 24px ${F}`,
      });
    } else if (sec.kind === 'goal') {
      drawSectionHeading(ctx, '🎯 周目标达成', y, `${d.goalMet}/${d.goalTotal} 个科目`);

      let r = y + SEC_HEAD;
      goals.forEach((s) => {
        const pct = Math.min(100, Math.round((s.min / s.goalMinWeek) * 100));
        ctx.font = `500 26px ${F}`;
        const value = `${fmtMinShort(s.min)} · ${pct}%`;
        const valueWidth = ctx.measureText(value).width;
        drawText(ctx, `${s.emoji} ${s.name}`, IN_X, r + 28, {
          font: `500 26px ${F}`, color: '#374151', maxWidth: IN_W - valueWidth - 20,
        });
        drawText(ctx, value, IN_X + IN_W, r + 28, {
          font: `500 26px ${F}`, color: pct >= 100 ? '#12b76a' : '#6b7280', align: 'right', maxWidth: IN_W / 2,
        });
        drawBar(ctx, IN_X, r + 42, IN_W, 12, pct / 100, pct >= 100 ? '#12b76a' : s.color);
        r += ROW_H;
      });
    } else if (sec.kind === 'dist') {
      drawSectionHeading(ctx, '📚 科目分布', y);

      const maxMin = Math.max(1, ...dist.map((s) => s.min));
      let r = y + SEC_HEAD;
      dist.forEach((s) => {
        ctx.font = `500 26px ${F}`;
        const value = fmtMinShort(s.min);
        const valueWidth = ctx.measureText(value).width;
        drawText(ctx, `${s.emoji} ${s.name}`, IN_X, r + 28, {
          font: `500 26px ${F}`, color: '#374151', maxWidth: IN_W - valueWidth - 20,
        });
        drawText(ctx, value, IN_X + IN_W, r + 28, {
          font: `500 26px ${F}`, color: '#6b7280', align: 'right', maxWidth: IN_W / 2,
        });
        drawBar(ctx, IN_X, r + 42, IN_W, 12, s.min / maxMin, s.color);
        r += ROW_H;
      });
    } else if (sec.kind === 'hl') {
      drawSectionHeading(ctx, '✏️ 本周学了', y);

      let r = y + SEC_HEAD;
      highlights.forEach((hl) => {
        drawText(ctx, '· ' + hl, IN_X + 4, r + 30, {
          font: `400 26px ${F}`, color: '#4b5563', maxWidth: IN_W - 4,
        });
        r += HL_H;
      });
    }
    y += sec.h;
  });

  finishPoster(ctx, H);
  return canvas;
}

/* 打卡分享卡：构图沿用周报海报（先按内容算高度、圆角白卡、渐变底、固定安全边距）
   data: { streak, longest, totalMin, days:[{key,date,minutes}] } */
export function drawStreakCard(canvas, d) {
  const F = POSTER_FONT;
  const W = POSTER_WIDTH;
  const IN_X = POSTER_INNER_X;
  const IN_W = POSTER_INNER_WIDTH;
  const CARD_Y = POSTER_CARD_Y;
  const SEC_HEAD = 46;
  const CHART_H = 200;
  const WEEK_CN = ['日', '一', '二', '三', '四', '五', '六'];

  const days = (Array.isArray(d.days) ? d.days : []).slice(-7);
  const streakDays = Math.max(0, Math.round(Number(d.streak) || 0));
  const longest = Math.max(streakDays, Math.round(Number(d.longest) || 0));
  const totalMin = Math.max(0, Math.round(Number(d.totalMin) || 0));

  /* 先按内容算高度，再定画布与卡片尺寸 */
  const sections = [];
  sections.push({ kind: 'hero', h: 210 });
  sections.push({ kind: 'stats', h: 168 });
  if (days.length) sections.push({ kind: 'week', h: SEC_HEAD + CHART_H + 10 });

  const contentH = sections.reduce((sum, s) => sum + s.h, 0);
  const CARD_H = 34 + contentH + 30;
  const H = CARD_Y + CARD_H + 120;

  const ctx = beginPoster(canvas, H, '我 的 连 续 打 卡', '每天一点点，也算数');
  if (!ctx) return canvas;
  drawPosterCard(ctx, CARD_H);

  let y = CARD_Y + 34;

  sections.forEach((sec) => {
    if (sec.kind === 'hero') {
      drawText(ctx, '连续打卡', W / 2, y + 28, {
        font: `500 24px ${F}`, color: '#9aa1b2', align: 'center', maxWidth: IN_W,
      });

      /* 大数字 + 单位（量宽后居中，和海报里的时长排版一致） */
      drawHeroMetric(ctx, streakDays, '天', y + 150, {
        valueFont: `800 92px ${F}`, unitFont: `500 34px ${F}`, gap: 12,
      });
    } else if (sec.kind === 'stats') {
      const stats = [
        [`${longest} 天`, '最长连续'],
        [fmtMinShort(totalMin), '累计学习'],
      ];
      drawStatCards(ctx, stats, y, {
        gap: 14, height: 128, valueY: 62, labelY: 102,
        valueFont: `700 44px ${F}`, labelFont: `400 24px ${F}`,
      });
    } else if (sec.kind === 'week') {
      /* 最近 7 天迷你柱状 */
      drawSectionHeading(ctx, '最近 7 天', y);

      const n = days.length;
      const gapB = 12;
      const bw = (IN_W - gapB * (n - 1)) / n;
      const baseY = y + SEC_HEAD + 150;
      const maxMin = Math.max(1, ...days.map((x) => Number(x.minutes) || 0));
      days.forEach((day, i) => {
        const min = Math.max(0, Math.round(Number(day.minutes) || 0));
        const bh = min > 0 ? Math.max(12, Math.round((min / maxMin) * 96)) : 6;
        const bx = IN_X + i * (bw + gapB);
        const dt = day.date ? new Date(day.date) : parseKey(day.key);
        fillRoundRect(ctx, bx, baseY - bh, bw, bh, Math.min(10, bw / 2), min > 0 ? '#4f6df5' : '#eef0f7');
        drawText(ctx, WEEK_CN[dt.getDay()], bx + bw / 2, baseY + 34, {
          font: `500 24px ${F}`, color: min > 0 ? '#6b7280' : '#c2c8d6', align: 'center', maxWidth: bw,
        });
        if (min > 0) {
          /* 数值标签贴在柱顶上方 14px，柱高上限 96 保证不会顶到小标题 */
          drawText(ctx, fmtMinShort(min), bx + bw / 2, baseY - bh - 14, {
            font: `500 20px ${F}`, color: '#9aa1b2', align: 'center', maxWidth: bw + gapB,
          });
        }
      });
    }
    y += sec.h;
  });

  finishPoster(ctx, H);
  return canvas;
}

/* 打卡卡文件名：打卡卡-连续N天.png */
export function streakFilename(d) {
  const n = Math.max(0, Math.round(Number(d && d.streak) || 0));
  return `打卡卡-连续${n}天.png`;
}

/* 年度海报（v1.14）：2x 竖版长图，月度柱 + 科目排行 + 年度标签 */
export function drawYearPoster(canvas, d) {
  const F = POSTER_FONT;
  const W = POSTER_WIDTH;
  const IN_X = POSTER_INNER_X;
  const IN_W = POSTER_INNER_WIDTH;
  const CARD_Y = POSTER_CARD_Y;
  const SEC_HEAD = 46;
  const ROW_H = 64;

  const subs = d.subjects.slice(0, 4);
  const sections = [];
  sections.push({ kind: 'hero', h: 190 });
  sections.push({ kind: 'stats', h: 150 });
  sections.push({ kind: 'month', h: SEC_HEAD + 170 });
  if (subs.length) sections.push({ kind: 'subs', h: SEC_HEAD + subs.length * ROW_H + 8 });
  if (d.tags.length) sections.push({ kind: 'tags', h: SEC_HEAD + 46 });

  const contentH = sections.reduce((sum, s) => sum + s.h, 0);
  const CARD_H = 34 + contentH + 30;
  const H = CARD_Y + CARD_H + 120;

  const ctx = beginPoster(canvas, H, '我 的 年 度 回 顾', d.year + ' 年');
  if (!ctx) return canvas;
  drawPosterCard(ctx, CARD_H);

  let y = CARD_Y + 34;

  sections.forEach((sec) => {
    if (sec.kind === 'hero') {
      const t = fmtMin(d.totalMin);
      drawText(ctx, '年 度 累 计 学 习', W / 2, y + 34, {
        font: `500 26px ${F}`, color: '#9aa1b2', align: 'center', maxWidth: IN_W,
      });
      drawHeroMetric(ctx, t.value, t.unit, y + 140);
      drawText(ctx, d.count + ' 条记录 · 学习 ' + d.activeDays + ' 天', W / 2, y + 178, {
        font: `400 24px ${F}`, color: '#9aa1b2', align: 'center', maxWidth: IN_W,
      });
    } else if (sec.kind === 'stats') {
      const cells = [
        [d.activeDays + ' 天', '学习天数'],
        [d.longest + ' 天', '最长连续'],
        [fmtMinShort(d.bestDay ? d.bestDay.min : 0), '最佳单日'],
      ];
      drawStatCards(ctx, cells, y);
    } else if (sec.kind === 'month') {
      drawSectionHeading(ctx, '月度节奏', y);
      const n = 12;
      const gapB = 10;
      const bw = (IN_W - gapB * (n - 1)) / n;
      const baseY = y + SEC_HEAD + 132;
      const maxMin = Math.max(1, ...d.byMonth.map((m) => m.min));
      d.byMonth.forEach((m, i) => {
        const bh = m.min > 0 ? Math.max(14, Math.round((m.min / maxMin) * 104)) : 6;
        const bx = IN_X + i * (bw + gapB);
        fillRoundRect(ctx, bx, baseY - bh, bw, bh, Math.min(8, bw / 2), m.min > 0 ? '#4f6df5' : '#eef0f7');
        drawText(ctx, i + 1, bx + bw / 2, baseY + 26, {
          font: `500 20px ${F}`, color: m.min > 0 ? '#6b7280' : '#c2c8d6', align: 'center', maxWidth: bw,
        });
      });
    } else if (sec.kind === 'subs') {
      drawSectionHeading(ctx, '科目排行', y);
      const maxSub = Math.max(1, ...subs.map((s) => s.min));
      subs.forEach((s, i) => {
        const ry = y + SEC_HEAD + i * ROW_H;
        ctx.font = `500 26px ${F}`;
        const value = fmtMinShort(s.min);
        const valueWidth = ctx.measureText(value).width;
        drawText(ctx, (s.emoji || '📘') + ' ' + s.name, IN_X, ry + 30, {
          font: `500 26px ${F}`, maxWidth: IN_W - valueWidth - 20,
        });
        drawText(ctx, value, IN_X + IN_W, ry + 30, {
          font: `500 24px ${F}`, color: '#6b7280', align: 'right', maxWidth: IN_W / 2,
        });
        drawBar(ctx, IN_X, ry + 42, IN_W, 12, s.min / maxSub, s.color || '#4f6df5');
      });
    } else if (sec.kind === 'tags') {
      drawSectionHeading(ctx, '常用标签', y);
      drawTagPills(ctx, d.tags, y);
    }
    y += sec.h;
  });

  finishPoster(ctx, H);
  return canvas;
}

/* 月度海报（v1.26）：2x 竖版长图，本月日历 + 科目排行 + 月度目标 */
export function drawMonthPoster(canvas, d) {
  const F = POSTER_FONT;
  const W = POSTER_WIDTH;
  const IN_X = POSTER_INNER_X;
  const IN_W = POSTER_INNER_WIDTH;
  const CARD_Y = POSTER_CARD_Y;
  const SEC_HEAD = 46;
  const WEEK_CN = ['日', '一', '二', '三', '四', '五', '六'];
  const CELL_H = 46;
  const CELL_GAP = 8;
  const subs = (d.subjects || []).slice(0, 4);
  const weekStart = Number(d.weekStart) === 0 ? 0 : 1;
  const offset = (new Date(d.year, d.month, 1).getDay() - weekStart + 7) % 7;
  const weeks = Math.ceil((offset + d.dim) / 7);
  const gridH = weeks * CELL_H + (weeks - 1) * CELL_GAP;
  const calH = SEC_HEAD + 26 + gridH + 28;

  const sections = [];
  sections.push({ kind: 'hero', h: 188 });
  sections.push({ kind: 'stats', h: 142 });
  sections.push({ kind: 'calendar', h: calH });
  if (subs.length) sections.push({ kind: 'subs', h: SEC_HEAD + subs.length * 60 + 6 });
  if (d.tags && d.tags.length) sections.push({ kind: 'tags', h: 70 });

  const contentH = sections.reduce((sum, s) => sum + s.h, 0);
  const CARD_H = 34 + contentH + 30;
  const H = CARD_Y + CARD_H + 120;

  const ctx = beginPoster(canvas, H, '我 的 学 习 月 报', d.label);
  if (!ctx) return canvas;
  drawPosterCard(ctx, CARD_H);

  let y = CARD_Y + 34;

  sections.forEach((sec) => {
    if (sec.kind === 'hero') {
      const t = fmtMin(d.totalMin);
      drawText(ctx, '本 月 累 计 学 习', W / 2, y + 30, {
        font: `500 26px ${F}`, color: '#9aa1b2', align: 'center', maxWidth: IN_W,
      });
      drawHeroMetric(ctx, t.value, t.unit, y + 136);
      drawText(ctx, d.count + ' 条记录 · 学习 ' + d.activeDays + ' 天 · 平均每学 ' + fmtMinShort(d.avgPerActive), W / 2, y + 174, {
        font: `400 24px ${F}`, color: '#9aa1b2', align: 'center', maxWidth: IN_W,
      });
    } else if (sec.kind === 'stats') {
      const cells = [
        [d.activeDays + ' 天', '学习天数'],
        [d.goalMetDays + ' 天', '目标达标'],
        [d.longest + ' 天', '最长连续'],
      ];
      drawStatCards(ctx, cells, y, { height: 112, valueY: 54, labelY: 90 });
    } else if (sec.kind === 'calendar') {
      drawSectionHeading(ctx, '本月日历', y);
      drawText(ctx, d.activeDays + ' 天有记录', IN_X + IN_W, y + 30, {
        font: `400 22px ${F}`, color: '#9aa1b2', align: 'right', maxWidth: IN_W / 2,
      });

      const cellW = (IN_W - CELL_GAP * 6) / 7;
      const headY = y + SEC_HEAD + 4;
      ctx.textAlign = 'center';
      ctx.fillStyle = '#9aa1b2';
      ctx.font = `500 18px ${F}`;
      for (let i = 0; i < 7; i += 1) {
        drawText(ctx, WEEK_CN[(weekStart + i) % 7], IN_X + i * (cellW + CELL_GAP) + cellW / 2, headY + 16, {
          font: `500 18px ${F}`, color: '#9aa1b2', align: 'center', maxWidth: cellW,
        });
      }
      const colors = ['#eef0f7', '#dfe4ff', '#b9c4ff', '#8598fa', '#4f6df5'];
      const gridY = headY + 28;
      d.byDay.forEach((day, i) => {
        const pos = offset + i;
        const row = Math.floor(pos / 7);
        const col = pos % 7;
        const bx = IN_X + col * (cellW + CELL_GAP);
        const by = gridY + row * (CELL_H + CELL_GAP);
        fillRoundRect(ctx, bx, by, cellW, CELL_H, 10, colors[day.level] || colors[0]);
        if (day.goalMet) {
          ctx.strokeStyle = '#12b76a';
          ctx.lineWidth = 3;
          if (roundRect(ctx, bx + 1.5, by + 1.5, cellW - 3, CELL_H - 3, 9)) ctx.stroke();
        }
        drawText(ctx, day.day, bx + cellW / 2, by + CELL_H / 2 + 7, {
          font: `600 20px ${F}`,
          color: day.level >= 2 ? '#ffffff' : (day.minutes > 0 ? '#4f6df5' : '#c2c8d6'),
          align: 'center', maxWidth: cellW - 4,
        });
      });
    } else if (sec.kind === 'subs') {
      drawSectionHeading(ctx, '科目排行', y);
      const maxSub = Math.max(1, ...subs.map((s) => s.min));
      subs.forEach((s, i) => {
        const ry = y + SEC_HEAD + i * 60;
        ctx.font = `500 26px ${F}`;
        const value = fmtMinShort(s.min);
        const valueWidth = ctx.measureText(value).width;
        drawText(ctx, (s.emoji || '📘') + ' ' + s.name, IN_X, ry + 28, {
          font: `500 26px ${F}`, maxWidth: IN_W - valueWidth - 20,
        });
        drawText(ctx, value, IN_X + IN_W, ry + 28, {
          font: `500 24px ${F}`, color: '#6b7280', align: 'right', maxWidth: IN_W / 2,
        });
        drawBar(ctx, IN_X, ry + 40, IN_W, 12, s.min / maxSub, s.color || '#4f6df5');
      });
    } else if (sec.kind === 'tags') {
      drawSectionHeading(ctx, '常用标签', y);
      drawTagPills(ctx, d.tags, y - 8);
    }
    y += sec.h;
  });

  finishPoster(ctx, H);
  return canvas;
}

/* 成就卡（v1.15）：把已点亮的徽章排成一张可保存的分享卡 */
export function drawAchievementPoster(canvas, s) {
  const F = POSTER_FONT;
  const W = POSTER_WIDTH;
  const IN_X = POSTER_INNER_X;
  const IN_W = POSTER_INNER_WIDTH;
  const CARD_Y = POSTER_CARD_Y;
  const CELL_H = 138;
  const GAP = 15;

  const got = (s.items || []).filter((x) => x.unlocked).slice(0, 12);
  const rows = Math.ceil(got.length / 3);
  const sections = [];
  sections.push({ kind: 'hero', h: 170 });
  if (got.length) sections.push({ kind: 'grid', h: rows * CELL_H + (rows - 1) * GAP + 18 });
  else sections.push({ kind: 'none', h: 190 });

  const contentH = sections.reduce((sum, x) => sum + x.h, 0);
  const CARD_H = 34 + contentH + 30;
  const H = CARD_Y + CARD_H + 120;

  const ctx = beginPoster(canvas, H, '我 的 成 就 墙', '每一步，都算数');
  if (!ctx) return canvas;
  drawPosterCard(ctx, CARD_H);

  let y = CARD_Y + 34;

  sections.forEach((sec) => {
    if (sec.kind === 'hero') {
      drawText(ctx, '已 点 亮 徽 章', W / 2, y + 36, {
        font: `500 26px ${F}`, color: '#9aa1b2', align: 'center', maxWidth: IN_W,
      });
      drawHeroMetric(ctx, s.unlocked, ' / ' + s.total + ' 枚', y + 128, {
        valueFont: `800 82px ${F}`, unitFont: `500 32px ${F}`, gap: 0,
      });
    } else if (sec.kind === 'grid') {
      const cellW = (IN_W - GAP * 2) / 3;
      got.forEach((item, i) => {
        const col = i % 3;
        const row = Math.floor(i / 3);
        const bx = IN_X + col * (cellW + GAP);
        const by = y + row * (CELL_H + GAP);
        fillRoundRect(ctx, bx, by, cellW, CELL_H, 22, '#f4f6fb');
        drawText(ctx, item.icon, bx + cellW / 2, by + 52, {
          font: `42px ${F}`, align: 'center', maxWidth: cellW - 16,
        });
        drawText(ctx, item.title, bx + cellW / 2, by + 92, {
          font: `600 23px ${F}`, align: 'center', maxWidth: cellW - 16,
        });
        drawText(ctx, item.desc, bx + cellW / 2, by + 120, {
          font: `400 19px ${F}`, color: '#9aa1b2', align: 'center', maxWidth: cellW - 16,
        });
      });
    } else if (sec.kind === 'none') {
      ctx.textAlign = 'center';
      ctx.fillStyle = '#9aa1b2';
      ctx.font = `56px ${F}`;
      ctx.fillText('🌱', W / 2, y + 82);
      drawText(ctx, '还没有点亮徽章，从第一条记录开始吧', W / 2, y + 140, {
        font: `500 28px ${F}`, color: '#6b7280', align: 'center', maxWidth: IN_W,
      });
    }
    y += sec.h;
  });

  finishPoster(ctx, H);
  return canvas;
}

function drawBar(ctx, x, y, w, h, ratio, color) {
  const width = finiteSize(w);
  const height = finiteSize(h);
  if (!width || !height) return;
  fillRoundRect(ctx, x, y, width, height, height / 2, '#eef0f7');
  const r = Math.max(0, Math.min(1, ratio || 0));
  if (r > 0) {
    fillRoundRect(ctx, x, y, Math.max(height, width * r), height, height / 2, color || '#4f6df5');
  }
}

function roundRect(ctx, x, y, w, h, r) {
  const width = finiteSize(w);
  const height = finiteSize(h);
  ctx.beginPath();
  if (!width || !height) return false;
  const radius = Math.max(0, Math.min(finiteSize(r), width / 2, height / 2));
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.arcTo(x + width, y, x + width, y + height, radius);
  ctx.arcTo(x + width, y + height, x, y + height, radius);
  ctx.arcTo(x, y + height, x, y, radius);
  ctx.arcTo(x, y, x + width, y, radius);
  ctx.closePath();
  return true;
}

function fillRoundRect(ctx, x, y, w, h, r, color) {
  if (!roundRect(ctx, x, y, w, h, r)) return false;
  ctx.fillStyle = color;
  ctx.fill();
  return true;
}

export function canvasToBlob(canvas, type = 'image/png', quality) {
  return new Promise((resolve, reject) => {
    if (!canvas || typeof canvas.toBlob !== 'function') {
      reject(new Error('当前环境不支持 Blob 图片导出'));
      return;
    }
    try {
      canvas.toBlob((blob) => {
        if (blob) resolve(blob);
        else reject(new Error('图片导出失败'));
      }, type, quality);
    } catch (error) {
      reject(error instanceof Error ? error : new Error('图片导出失败'));
    }
  });
}

export function canvasToDataURL(canvas, type = 'image/png', quality) {
  if (!canvas || typeof canvas.toDataURL !== 'function') {
    throw new Error('当前环境不支持图片导出');
  }
  const dataUrl = canvas.toDataURL(type, quality);
  if (typeof dataUrl !== 'string' || !dataUrl.startsWith('data:') || dataUrl === 'data:,') {
    throw new Error('图片导出失败');
  }
  return dataUrl;
}

export function posterFilename(d) {
  return `学习周报-${d.rangeText.replace(/[\s-]/g, '')}.png`;
}
