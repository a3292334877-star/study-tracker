/* 计时视图：专注=正计时，休息=倒计时。计时是「记一笔」的辅助工具 */
import {
  MODES, subscribeTimer, getTimer, elapsedMs, displayMs, progress,
  start, pause, reset, finish, configure, setSubject, requestNotifyPermission,
  getCycle, restartCycle,
} from '../timer.js';
import { getSubject, activeSubjects, setSetting } from '../store.js';
import { esc, fmtClock, fmtMinShort, openSheet, closeSheet, isSheetOpen, toast, haptic, confirmSheet } from '../util.js';
import { openRecordSheet } from '../sheets.js';

const R = 112;
const C = 2 * Math.PI * R;
const PRESETS = [15, 25, 45, 60];

export function renderTimer(ctx) {
  const html = `
    <div class="timer-wrap fade-in">
      <div class="chips" id="mode-chips" style="margin-bottom:10px">
        ${Object.entries(MODES).map(([k, v]) => `<button class="chip" type="button" data-mode="${k}">${v.label}</button>`).join('')}
      </div>

      <button class="cycle-row" type="button" id="cycle-toggle" aria-pressed="false">
        <span class="cycle-emoji">🍅</span>
        <span class="cycle-main">
          <span class="cycle-title">番茄循环</span>
          <span class="cycle-sub" id="cycle-sub"></span>
        </span>
        <span class="cycle-switch" aria-hidden="true"></span>
      </button>

      <div class="ring">
        <svg viewBox="0 0 260 260">
          <defs>
            <linearGradient id="ringGrad" x1="0" y1="0" x2="1" y2="1">
              <stop offset="0%" stop-color="#4f6df5"/>
              <stop offset="100%" stop-color="#7d5cff"/>
            </linearGradient>
          </defs>
          <circle class="track" cx="130" cy="130" r="${R}"/>
          <circle class="prog" id="ring-prog" cx="130" cy="130" r="${R}"
            stroke-dasharray="${C.toFixed(1)}" stroke-dashoffset="${C.toFixed(1)}"/>
        </svg>
        <div class="ring-center">
          <div class="ring-time" id="ring-time">00:00</div>
          <div class="ring-state" id="ring-state">准备开始</div>
        </div>
      </div>

      <div class="seg seg-sm" id="style-seg">
        <button type="button" data-style="up">正计时</button>
        <button type="button" data-style="down">倒计时</button>
      </div>

      <button class="timer-subject" type="button" id="subject-pick">
        <span class="dot" id="subject-dot" style="background:#4f6df5"></span>
        <span id="subject-name">选择科目</span>
        <svg class="i" viewBox="0 0 24 24" style="width:14px;height:14px;color:var(--text-3)"><path d="m9 6 6 6-6 6"/></svg>
      </button>

      <div class="timer-actions">
        <button class="btn-round" type="button" id="btn-reset" aria-label="结束">↺</button>
        <button class="btn primary" type="button" id="btn-main">开始</button>
        <button class="btn-round" type="button" id="btn-more" aria-label="更多">⋯</button>
      </div>

      <div class="chips" id="preset-chips" style="margin-top:20px">
        ${PRESETS.map((m) => `<button class="chip" type="button" data-preset="${m}">${m} 分钟</button>`).join('')}
      </div>
      <p class="hint" id="timer-hint" style="text-align:center;margin-top:14px"></p>
    </div>

    <section class="card fade-in mt16">
      <div class="card-title"><h3>只想记一笔？</h3></div>
      <p class="hint">不用计时也能记：写下学了什么就行，时长可以留空。</p>
      <button class="btn block mt16" type="button" id="btn-manual">+ 记一笔学习</button>
    </section>
  `;

  let unsub = null;
  let lastSig = '';
  let timerEls = null;
  let onKeydown = null;
  let lastTitle = '';

  function syncTitle(t) {
    const title = t.status === 'running'
      ? `⏱ ${fmtClock(displayMs())} · 学习记录`
      : '学习记录';
    if (title !== lastTitle) {
      document.title = title;
      lastTitle = title;
    }
  }

  function toggleTimer() {
    const t = getTimer();
    if (t.status === 'running') { pause(); return; }
    requestNotifyPermission();
    if (!t.subjectId && activeSubjects().length) setSubject(activeSubjects()[0].id);
    start();
  }

  function collectEls(root) {
    timerEls = {
      root,
      time: root.querySelector('#ring-time'),
      state: root.querySelector('#ring-state'),
      prog: root.querySelector('#ring-prog'),
      mainBtn: root.querySelector('#btn-main'),
      subName: root.querySelector('#subject-name'),
      subDot: root.querySelector('#subject-dot'),
      hint: root.querySelector('#timer-hint'),
      seg: root.querySelector('#style-seg'),
      cycleBtn: root.querySelector('#cycle-toggle'),
      cycleSub: root.querySelector('#cycle-sub'),
      presetWrap: root.querySelector('#preset-chips'),
      modeBtns: Array.from(root.querySelectorAll('[data-mode]')),
      presetBtns: Array.from(root.querySelectorAll('[data-preset]')),
    };
  }

  function paint() {
    const t = getTimer();
    if (!timerEls || !timerEls.time || !timerEls.root.isConnected) return;
    const root = timerEls.root;

    /* 心跳每 500ms 触发一次，但「看见的东西」往往没变（正计时时秒数一秒
       才跳一次，环形进度几乎不动）——签名没变就跳过整块 DOM 重排（v1.5） */
    const cyc = getCycle();
    const sig = [
      t.mode, t.style, t.status, t.targetMs, t.subjectId || '',
      Math.floor(displayMs() / 1000),
      Math.round(progress() * 1000),
      activeSubjects().length,
      cyc.enabled, cyc.round, cyc.focusMin, cyc.shortMin, cyc.longMin, cyc.roundsPerLong,
    ].join('|');
    syncTitle(t);
    if (sig === lastSig) return;
    lastSig = sig;
    const { state: stateEl, prog: progEl, mainBtn, subName, subDot, hint: hintEl,
      seg: segEl, cycleBtn: cycEl, cycleSub: cycSub, presetWrap,
      modeBtns, presetBtns } = timerEls;

    timerEls.time.textContent = fmtClock(displayMs());
    const roundTag = cyc.enabled ? ` · 第 ${cyc.round}/${cyc.roundsPerLong} 轮` : '';
    stateEl.textContent =
      t.status === 'running' ? (t.mode === 'focus' ? '专注中' : '休息中') + roundTag
        : t.status === 'paused' ? '已暂停' + roundTag
          : t.mode === 'focus' ? '准备开始' + roundTag : '准备休息' + roundTag;

    if (cycEl) {
      cycEl.setAttribute('aria-pressed', cyc.enabled ? 'true' : 'false');
      cycSub.textContent = `专注 ${cyc.focusMin} · 短休 ${cyc.shortMin} · 长休 ${cyc.longMin} · 每 ${cyc.roundsPerLong} 轮长休`;
    }

    progEl.setAttribute('stroke-dashoffset', (C * (1 - progress())).toFixed(1));
    mainBtn.textContent = t.status === 'running' ? '暂停' : t.status === 'paused' ? '继续' : '开始';

    modeBtns.forEach((b) => b.classList.toggle('on', b.dataset.mode === t.mode));
    presetBtns.forEach((b) => {
      const selected = Number(b.dataset.preset) * 60000 === t.targetMs && t.mode === 'focus' && t.style === 'down';
      b.classList.toggle('on', selected);
      b.setAttribute('aria-pressed', selected ? 'true' : 'false');
    });
    root.querySelectorAll('[data-style]').forEach((b) => {
      const selected = b.dataset.style === t.style;
      b.classList.toggle('on', selected);
      b.setAttribute('aria-pressed', selected ? 'true' : 'false');
    });

    segEl.style.display = t.mode === 'focus' && !cyc.enabled ? '' : 'none';
    segEl.querySelectorAll('[data-style]').forEach((b) => {
      const disabled = t.status === 'running';
      b.disabled = disabled;
      b.style.opacity = disabled ? '.45' : '';
    });

    presetWrap.style.display = t.mode === 'focus' && t.style === 'down' && !cyc.enabled ? '' : 'none';

    hintEl.textContent = cyc.enabled
      ? (t.mode === 'focus'
        ? `番茄循环：第 ${cyc.round}/${cyc.roundsPerLong} 轮专注 · ${Math.round(t.targetMs / 60000)} 分钟`
        : `休息 ${Math.round(t.targetMs / 60000)} 分钟，结束后自动进入下一轮专注`)
      : t.mode === 'focus'
        ? (t.style === 'up' ? '正计时：记录真实专注时长，可随时结束' : `倒计时：${Math.round(t.targetMs / 60000)} 分钟后自动结束并记录`)
        : `休息 ${Math.round(t.targetMs / 60000)} 分钟，结束后不会记入学习时长`;

    const subject = getSubject(t.subjectId) || activeSubjects()[0] || null;
    if (subject) {
      subName.textContent = subject.name;
      subDot.style.background = subject.color;
    } else {
      subName.textContent = '未选择科目';
      subDot.style.background = 'var(--text-3)';
    }
  }

  /* 计时结束后立刻让用户补「学了什么」——这才是记录的核心 */
  function askWhatStudied(result) {
    if (!result || !result.sessionId) return;
    openRecordSheet({
      id: result.sessionId,
      heading: '这次学了什么？',
      desc: `已记 ${fmtMinShort(result.minutes)}，补一句内容就完整了。`,
      onChange: () => ctx.refresh(),
    });
  }

  function stopAndLog(early) {
    const res = finish({ early });
    if (res.ok) {
      toast(`已记 ${fmtMinShort(res.minutes)}`);
      askWhatStudied(res);
    } else {
      toast('已重置');
    }
    ctx.refresh();
    return res;
  }

  function mount(root) {
    collectEls(root);
    paint();
    unsub = subscribeTimer((t, meta) => {
      paint();
      if (meta && meta.completed) {
        if (meta.result && meta.result.ok) {
          toast(`专注完成 · ${fmtMinShort(meta.result.minutes)}`);
          askWhatStudied(meta.result);
        } else {
          toast('休息结束');
        }
        ctx.refresh();
      }
    });
    if (unsub) ctx.onLeave(unsub);

    root.querySelector('#btn-main').addEventListener('click', () => {
      haptic();
      toggleTimer();
    });

    onKeydown = (event) => {
      if (event.code !== 'Space' || event.repeat || event.altKey || event.ctrlKey || event.metaKey || isSheetOpen()) return;
      const target = event.target;
      if (target && (target.closest('input, textarea, select, button, [contenteditable="true"]') || target.isContentEditable)) return;
      event.preventDefault();
      haptic();
      toggleTimer();
    };
    document.addEventListener('keydown', onKeydown);

    root.querySelector('#btn-reset').addEventListener('click', async () => {
      const t = getTimer();
      const used = elapsedMs();
      if (t.status === 'idle' && used === 0) return;
      if (t.mode === 'focus' && used >= 60000) {
        const ok = await confirmSheet({
          title: '结束本次专注？',
          desc: `已专注 ${Math.round(used / 60000)} 分钟，结束后会记入今天。`,
          okText: '结束并记录',
        });
        if (ok) stopAndLog(true);
        return;
      }
      reset();
      toast('已重置');
      ctx.refresh();
    });

    root.querySelector('#btn-more').addEventListener('click', () => {
      const t = getTimer();
      const cyc = getCycle();
      openSheet(`
        <h2 class="sheet-title">更多选项</h2>
        <p class="sheet-desc">调整专注目标时长；番茄循环的休息时长也在这里改。</p>
        <div class="field">
          <label>专注时长（分钟）</label>
          <input class="input" id="dur-input" type="number" min="1" max="180" value="${Math.round(t.targetMs / 60000)}" />
        </div>
        <div class="field">
          <label>短休息（分钟）</label>
          <input class="input" id="short-input" type="number" min="1" max="60" value="${cyc.shortMin}" />
        </div>
        <div class="field">
          <label>长休息（分钟）</label>
          <input class="input" id="long-input" type="number" min="1" max="120" value="${cyc.longMin}" />
        </div>
        <div class="field">
          <label>每几轮长休息</label>
          <input class="input" id="rounds-input" type="number" min="1" max="12" value="${cyc.roundsPerLong}" />
        </div>
        <div class="sheet-actions">
          <button class="btn" type="button" data-act="close">取消</button>
          <button class="btn primary" type="button" data-act="ok">确定</button>
        </div>
      `, (sheet) => {
        sheet.querySelector('[data-act="close"]').addEventListener('click', closeSheet);
        sheet.querySelector('[data-act="ok"]').addEventListener('click', () => {
          const v = Number(sheet.querySelector('#dur-input').value);
          const sm = Number(sheet.querySelector('#short-input').value);
          const lm = Number(sheet.querySelector('#long-input').value);
          const rd = Number(sheet.querySelector('#rounds-input').value);
          if (!v || v < 1 || !sm || sm < 1 || !lm || lm < 1 || !rd || rd < 1) { toast('请输入有效时长'); return; }
          if (getTimer().status === 'running') { toast('请先暂停当前计时'); return; }
          setSetting('pomodoroMin', v);
          setSetting('pomodoroShortMin', Math.round(sm));
          setSetting('pomodoroLongMin', Math.round(lm));
          setSetting('pomodoroRounds', Math.round(rd));
          configure({ mode: 'focus', targetMin: v });
          closeSheet();
          paint();
        });
      });
    });

    root.querySelector('#cycle-toggle').addEventListener('click', () => {
      haptic();
      const t = getTimer();
      if (t.status === 'running') { toast('请先暂停当前计时'); return; }
      const cyc = getCycle();
      const on = !cyc.enabled;
      setSetting('pomodoroCycle', on);
      restartCycle();
      if (on) {
        configure({ mode: 'focus', style: 'down', targetMin: cyc.focusMin });
        toast('番茄循环已开启');
      } else {
        configure({ mode: 'focus' });
        toast('番茄循环已关闭');
      }
      paint();
    });

    root.querySelectorAll('[data-mode]').forEach((b) => {
      b.addEventListener('click', () => {
        haptic();
        const mode = b.dataset.mode;
        if (getTimer().status === 'running') { toast('请先暂停当前计时'); return; }
        if (getCycle().enabled) setSetting('pomodoroCycle', false);
        if (mode === getTimer().mode && getTimer().accumulatedMs === 0) return;
        configure({ mode });
        paint();
      });
    });

    root.querySelectorAll('[data-style]').forEach((b) => {
      b.addEventListener('click', () => {
        if (getTimer().status === 'running') { toast('请先暂停当前计时'); return; }
        if (getCycle().enabled) setSetting('pomodoroCycle', false);
        configure({ style: b.dataset.style });
        paint();
      });
    });

    root.querySelectorAll('[data-preset]').forEach((b) => {
      b.addEventListener('click', () => {
        if (getTimer().status === 'running') { toast('请先暂停当前计时'); return; }
        if (getCycle().enabled) setSetting('pomodoroCycle', false);
        configure({ mode: 'focus', style: 'down', targetMin: Number(b.dataset.preset) });
        paint();
      });
    });

    root.querySelector('#subject-pick').addEventListener('click', () => {
      const subjects = activeSubjects();
      if (!subjects.length) { location.hash = '#/subjects'; return; }
      openSheet(`
        <h2 class="sheet-title">选择科目</h2>
        <p class="sheet-desc">本次专注会记到这个科目下。</p>
        <div class="list">
          ${subjects.map((s) => `<button class="row" type="button" data-sid="${s.id}">
            <div class="row-ic" style="background:${s.color}18;color:${s.color}">${s.emoji}</div>
            <div class="row-main"><div class="row-title">${esc(s.name)}</div></div>
            <div class="row-chev">›</div>
          </button>`).join('')}
        </div>
      `, (sheet) => {
        sheet.querySelectorAll('[data-sid]').forEach((b) => {
          b.addEventListener('click', () => {
            setSubject(b.dataset.sid);
            closeSheet();
            paint();
          });
        });
      });
    });

    root.querySelector('#btn-manual').addEventListener('click', () => {
      openRecordSheet({ onChange: () => ctx.refresh() });
    });
  }

  return {
    title: '计时',
    sub: '专注时顺手记下学了什么',
    html,
    mount,
    cleanup: () => {
      if (unsub) { unsub(); unsub = null; }
      if (onKeydown) { document.removeEventListener('keydown', onKeydown); onKeydown = null; }
      document.title = '学习记录';
      lastTitle = '';
      timerEls = null;
    },
  };
}
