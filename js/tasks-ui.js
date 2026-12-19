// מסך "המשימות שלי": רשימת משימות לפי דחיפות, כמויות (גם לפי משרד), והיסטוריה של מה שהושלם.
import * as TK from './tasks.js';
import { todayStr, dayLabel } from './logic.js';

const WD = ['ראשון', 'שני', 'שלישי', 'רביעי', 'חמישי', 'שישי', 'שבת'];

export function makeTasksUI(ctx) {
  const { S, esc, fmt, db } = ctx;
  const today = () => todayStr();
  const offName = id => ctx.officeName(id);
  const liveTasks = () => S.tasks.filter(t => !t.deleted);
  const statusOf = (() => { let memo = null; return t => { const k = S.taskLogs.length + '|' + today() + '|' + (S.tasksVer || 0); if (memo?.k !== k) memo = { k, m: new Map() }; if (!memo.m.has(t.id)) memo.m.set(t.id, TK.taskStatus(t, S.taskLogs, today())); return memo.m.get(t.id); }; })();
  const bump = () => { S.tasksVer = (S.tasksVer || 0) + 1; };
  const time = iso => { const d = new Date(iso); const z = n => String(n).padStart(2, '0'); return `${z(d.getHours())}:${z(d.getMinutes())}`; };
  const when = iso => { const d = new Date(iso); const day = todayStr(d); return day === today() ? 'היום ' + time(iso) : dayLabel(day) + ' ' + time(iso); };
  const unit = t => (t.unit ? ' ' + esc(t.unit) : '');
  const repTag = t => t.repeat === 'none' ? '' : `<span class="tag">${t.repeat === 'week' ? '↻ כל שבוע' : '↻ כל חודש'}</span>`;

  /* ---------- כרטיס משימה ---------- */
  function deltaChip(now, before) {
    if (now == null || before == null || now === before) return '';
    const d = now - before;
    return `<span class="t-delta ${d < 0 ? 'good' : 'bad'}">${d < 0 ? '▼' : '▲'} ${fmt(Math.abs(d))}</span>`;
  }
  function officeRows(t, st) {
    return `<table class="t-offs">${t.offices.map(o => {
      const k = String(o), b = st.byOffice.get(k) || {};
      const cell = t.type === 'check' ? (b.done ? '<span class="good">✓ בוצע</span>' : '<span class="muted">—</span>')
        : t.type === 'up' ? `<b>${fmt(b.progress || 0)}</b>` : (b.value == null ? '<span class="muted">לא עודכן</span>' : `<b>${fmt(b.value)}</b>`);
      const btn = t.type === 'check' ? `<button class="btn sm" data-act="${b.done ? 'task-reopen' : 'task-done'}" data-id="${t.id}" data-off="${esc(k)}">${b.done ? 'ביטול' : '✓'}</button>`
        : t.type === 'up' ? `<button class="btn sm" data-act="task-add1" data-id="${t.id}" data-off="${esc(k)}">+1</button><button class="btn sm" data-act="task-add" data-id="${t.id}" data-off="${esc(k)}">+…</button>`
        : `<button class="btn sm" data-act="task-set" data-id="${t.id}" data-off="${esc(k)}">עדכון</button>`;
      return `<tr><th>${esc(offName(o))}</th><td>${cell}</td><td class="t-btns">${btn}</td></tr>`;
    }).join('')}</table>`;
  }
  function body(t, st) {
    const per = t.offices?.length;
    if (t.type === 'check') {
      if (per) return `<div class="t-line">${st.progress} מתוך ${t.offices.length} משרדים</div>${officeRows(t, st)}`;
      return st.done ? `<div class="t-line"><span class="good">✓ בוצע ${when(st.doneAt)}</span> <button class="btn sm ghost" data-act="task-reopen" data-id="${t.id}">ביטול</button></div>`
        : `<div class="t-line"><button class="btn sm primary" data-act="task-done" data-id="${t.id}">✓ בוצע</button></div>`;
    }
    if (t.type === 'up') {
      const tg = Number(t.target) || 0, pc = tg ? Math.min(100, Math.round(st.progress / tg * 100)) : null;
      return `<div class="t-line"><b class="t-big">${fmt(st.progress)}</b>${tg ? ` מתוך ${fmt(tg)}` : ''}${unit(t)}${t.repeat !== 'none' ? ` <span class="muted small">${t.repeat === 'week' ? 'השבוע' : 'החודש'}</span>` : ''}</div>
        ${pc != null ? `<div class="t-bar"><i style="width:${pc}%"></i></div>` : ''}
        ${per ? officeRows(t, st) : `<div class="t-line"><button class="btn sm primary" data-act="task-add1" data-id="${t.id}">+1</button> <button class="btn sm" data-act="task-add" data-id="${t.id}">+ כמות…</button></div>`}`;
    }
    const tg = Number(t.target) || 0;
    return `<div class="t-line">${st.value == null ? '<span class="muted">עוד לא הוזנה כמות</span>' : `<b class="t-big">${fmt(st.value)}</b>${unit(t)} נשארו ${deltaChip(st.value, st.prev)}`}${tg ? ` <span class="muted small">· יעד: ${fmt(tg)}</span>` : ''}</div>
      ${t.repeat !== 'none' && st.start != null && st.value != null && st.start !== st.value ? `<div class="muted small">${t.repeat === 'week' ? 'מתחילת השבוע' : 'מתחילת החודש'}: ${deltaChip(st.value, st.start)}</div>` : ''}
      ${per ? officeRows(t, st) : `<div class="t-line"><button class="btn sm primary" data-act="task-set" data-id="${t.id}">עדכון כמות</button></div>`}`;
  }
  function card(t, i, list) {
    const st = statusOf(t);
    const p = TK.PRIO.find(x => x.id === t.prio) || TK.PRIO[1];
    const same = list.filter(x => x.prio === t.prio);
    const j = same.indexOf(t);
    return `<div class="tcard ${p.cls} ${st.done ? 'done' : ''}" data-task="${t.id}">
      <div class="t-top"><div class="t-title">${st.done && t.repeat !== 'none' ? '✅ ' : ''}<b>${esc(t.title)}</b> ${repTag(t)}</div>
        <div class="t-tools">${j > 0 ? `<button class="icon-sm" data-act="task-move" data-id="${t.id}" data-dir="-1" title="למעלה">▲</button>` : ''}${j < same.length - 1 ? `<button class="icon-sm" data-act="task-move" data-id="${t.id}" data-dir="1" title="למטה">▼</button>` : ''}<button class="icon-sm" data-act="task-edit" data-id="${t.id}" title="עריכה">✎</button></div></div>
      ${t.notes ? `<div class="muted small">${esc(t.notes)}</div>` : ''}
      ${body(t, st)}
      ${st.last ? `<div class="muted small t-last">עדכון אחרון: ${when(st.last.at)}</div>` : ''}
    </div>`;
  }

  /* ---------- המסך ---------- */
  /** סינון המשימות: משרד, סוג, דחיפות (הבחירה נשמרת במכשיר) */
  function filterBar(live) {
    const P = S.viewPrefs || {};
    const offs = [...new Set(live.flatMap(t => t.offices || []))].map(String);
    if (live.length < 4 && !P.taskOff && !P.taskType && !P.taskPrio) return '';
    const o = (v, l, cur) => `<option value="${v}" ${cur === v ? 'selected' : ''}>${l}</option>`;
    const n = [P.taskOff, P.taskType, P.taskPrio].filter(Boolean).length;
    return `<div class="sort-bar filter-bar t-filter">
      ${offs.length ? `<label>משרד: <select data-pref="taskOff">${o('', 'הכול', P.taskOff || '')}${offs.map(id => o(id, esc(offName(id)), P.taskOff)).join('')}</select></label>` : ''}
      <label>סוג: <select data-pref="taskType">${o('', 'הכול', P.taskType || '')}${o('check', 'סימון „בוצע"', P.taskType)}${o('qty', 'כמותיות', P.taskType)}${o('up', 'יותר זה טוב', P.taskType)}${o('down', 'צריך לרדת', P.taskType)}</select></label>
      <label>דחיפות: <select data-pref="taskPrio">${o('', 'הכול', P.taskPrio || '')}${TK.PRIO.map(p => o(p.id, p.label, P.taskPrio)).join('')}</select></label>
      ${n ? '<button class="btn sm ghost" data-act="task-filt-clear">✕ ניקוי סינון</button>' : ''}</div>`;
  }
  function passes(t) {
    const P = S.viewPrefs || {};
    if (P.taskOff && !(t.offices || []).map(String).includes(P.taskOff)) return false;
    if (P.taskType && (P.taskType === 'qty' ? t.type === 'check' : t.type !== P.taskType)) return false;
    if (P.taskPrio && t.prio !== P.taskPrio) return false;
    return true;
  }
  function listView() {
    const live = liveTasks(), all = live.filter(passes);
    const open = TK.sortTasks(all.filter(t => !TK.isClosed(t, statusOf(t))), statusOf);
    const closed = all.filter(t => TK.isClosed(t, statusOf(t))).sort((a, b) => (statusOf(b).doneAt || '').localeCompare(statusOf(a).doneAt || ''));
    const wk = TK.doneCount(S.taskLogs, TK.periodStart({ repeat: 'week' }, today()));
    const groups = TK.PRIO.map(p => {
      const g = open.filter(t => t.prio === p.id);
      return g.length ? `<h3 class="t-group ${p.cls}">${p.label} <span class="muted small">${g.length}</span></h3><div class="t-cards">${g.map((t, i) => card(t, i, open)).join('')}</div>` : '';
    }).join('');
    return `<div class="section-head"><h2>המשימות שלי</h2>
        <div class="btn-row"><button class="btn sm" data-act="task-hist">🕓 מה השלמתי</button><button class="btn sm primary" data-act="task-new">＋ משימה</button></div></div>
      ${wk ? `<div class="out-cov">✅ השבוע הושלמו <b>${wk}</b></div>` : ''}
      ${filterBar(live)}${all.length !== live.length ? `<div class="muted small">מוצגות ${all.length} מתוך ${live.length} משימות</div>` : ''}
      ${groups || (all.length !== live.length ? '<p class="muted">אין משימות שמתאימות לסינון.</p>' : '') || `<div class="empty-state"><p>עוד אין משימות. לוחצים „＋ משימה" ומוסיפים, למשל: אחד על אחד עם החדשות, הערכות עובדים, שחרור דוחות לפי משרד.</p></div>`}
      ${closed.length ? `<details class="t-closed"><summary>הושלמו (${closed.length})</summary>${closed.map(t => `<div class="t-closed-row"><span>✅ ${esc(t.title)}</span><span class="muted small">${when(statusOf(t).doneAt)}</span><button class="btn sm ghost" data-act="task-edit" data-id="${t.id}">✎</button></div>`).join('')}</details>` : ''}`;
  }
  function histView() {
    const onlyDone = S.taskHistDone;
    const days = TK.historyByDay(S.tasks, S.taskLogs, { onlyDone });
    const ms = today().slice(0, 7) + '-01';
    return `<div class="section-head"><h2>🕓 מה השלמתי</h2><button class="btn sm" data-act="task-hist">→ חזרה למשימות</button></div>
      <div class="out-cov">✅ השבוע: <b>${TK.doneCount(S.taskLogs, TK.periodStart({ repeat: 'week' }, today()))}</b> הושלמו · החודש: <b>${TK.doneCount(S.taskLogs, ms)}</b></div>
      <div class="chips"><button class="chip ${onlyDone ? '' : 'on'}" data-act="task-hist-f" data-v="0">כל העדכונים</button><button class="chip ${onlyDone ? 'on' : ''}" data-act="task-hist-f" data-v="1">רק מה שהושלם</button></div>
      ${days.length ? days.map(({ day, items }) => `<h3 class="t-day">${WD[new Date(day + 'T12:00').getDay()]} ${dayLabel(day)}</h3>
        <ul class="t-hist">${items.map(({ log: l, task: t }) => `<li class="${l.done ? 'is-done' : ''}"><span class="muted small">${time(l.at)}</span>
          <span><b>${esc(t?.title || 'משימה שנמחקה')}</b>${l.done ? ' <span class="tag">הושלמה ✅</span>' : ''}<br><span class="small">${esc(TK.describeLog(t, l, S.taskLogs, offName))}</span></span>
          <button class="icon-sm" data-act="task-log-del" data-id="${l.id}" title="מחיקת העדכון (טעות)">✕</button></li>`).join('')}</ul>`).join('')
        : '<p class="muted">עוד אין עדכונים.</p>'}`;
  }
  const view = () => (S.taskHist ? histView() : listView());

  /* ---------- שמירה ---------- */
  async function addLog(t, opts) {
    const rec = TK.makeLog(t, S.taskLogs, opts);
    await db.put('task_log', rec, true);
    S.taskLogs.push(rec); bump();
    if (rec.done) ctx.toast(`✅ הושלם: ${t.title}`, 'ok');
    ctx.render();
  }
  async function saveTask(t) {
    await db.put('tasks', t);
    const i = S.tasks.findIndex(x => x.id === t.id);
    if (i >= 0) S.tasks[i] = t; else S.tasks.push(t);
    bump(); ctx.render();
  }

  function numberDialog(title, label, init = '') {
    return new Promise(res => {
      const dlg = ctx.openDialog(`<h2>${esc(title)}</h2><label class="t-field">${esc(label)}<input type="number" inputmode="numeric" min="0" step="1" value="${esc(String(init))}" data-n></label>
        <div class="btn-row end"><button class="btn primary" data-ok>שמירה</button><button class="btn ghost" data-cancel>ביטול</button></div>`);
      const inp = dlg.querySelector('[data-n]');
      setTimeout(() => { inp.focus(); inp.select(); }, 30);
      let out = null;
      const ok = () => { const v = inp.value.trim(); if (v === '' || !(Number(v) >= 0)) { inp.focus(); return; } out = Number(v); dlg.close(); };
      dlg.querySelector('[data-ok]').onclick = ok;
      inp.addEventListener('keydown', e => { if (e.key === 'Enter') ok(); });
      dlg.querySelector('[data-cancel]').onclick = () => dlg.close();
      dlg.addEventListener('close', () => res(out));
    });
  }

  function editDialog(t) {
    const isNew = !t;
    const offices = ctx.activeOffices();
    const cur = t || { prio: 'mid', type: 'check', repeat: 'none', offices: [] };
    const radios = (name, list, val) => `<div class="chips">${list.map(x => `<label class="chip ${x.id === val ? 'on' : ''}"><input type="radio" name="${name}" value="${x.id}" ${x.id === val ? 'checked' : ''} hidden>${esc(x.label)}</label>`).join('')}</div>`;
    const dlg = ctx.openDialog(`<h2>${isNew ? '＋ משימה חדשה' : '✎ עריכת משימה'}</h2>
      <div class="dlg-scroll t-form">
      <label class="t-field">שם המשימה<input data-f="title" value="${esc(cur.title || '')}" placeholder="למשל: אחד על אחד עם החדשות" maxlength="120"></label>
      <div class="t-field">דחיפות${radios('prio', TK.PRIO, cur.prio)}</div>
      <div class="t-field">סוג${radios('type', TK.TYPES, cur.type)}<div class="muted small" data-hint>${esc(TK.TYPES.find(x => x.id === cur.type).hint)}</div></div>
      <div class="t-field" data-tgt><span data-tl></span><input type="number" min="0" data-f="target" value="${cur.target ?? ''}"></div>
      <label class="t-field" data-unitw>יחידה (לא חובה)<input data-f="unit" value="${esc(cur.unit || '')}" placeholder="למשל: שיחות, דוחות"></label>
      <div class="t-field"><label class="t-check"><input type="checkbox" data-f="per" ${cur.offices?.length ? 'checked' : ''}> לפי משרד: כמות נפרדת לכל משרד</label>
        <div class="t-offpick" ${cur.offices?.length ? '' : 'hidden'}>${offices.map(o => `<label class="t-check"><input type="checkbox" data-off value="${esc(String(o.id))}" ${!cur.offices?.length || cur.offices.map(String).includes(String(o.id)) ? 'checked' : ''}> ${esc(o.name)}</label>`).join('')}</div></div>
      <div class="t-field">חזרה${radios('repeat', TK.REPEAT, cur.repeat)}<div class="muted small">משימה חוזרת מתאפסת בתחילת כל שבוע (יום ראשון) או חודש, וההיסטוריה נשמרת.</div></div>
      <label class="t-field">הערה (לא חובה)<input data-f="notes" value="${esc(cur.notes || '')}"></label>
      </div>
      <div class="btn-row end"><button class="btn primary" data-ok>שמירה</button><button class="btn ghost" data-cancel>ביטול</button>${isNew ? '' : '<button class="btn ghost danger" data-del>🗑 מחיקה</button>'}</div>`, { wide: true });
    const f = k => dlg.querySelector(`[data-f="${k}"]`);
    const val = n => dlg.querySelector(`input[name="${n}"]:checked`)?.value;
    const sync = () => {
      dlg.querySelectorAll('.chips label').forEach(l => l.classList.toggle('on', l.querySelector('input').checked));
      const ty = val('type');
      dlg.querySelector('[data-hint]').textContent = TK.TYPES.find(x => x.id === ty).hint;
      dlg.querySelector('[data-tgt]').hidden = ty === 'check';
      dlg.querySelector('[data-unitw]').hidden = ty === 'check';
      dlg.querySelector('[data-tl]').textContent = ty === 'up' ? 'יעד (לא חובה): כשמגיעים אליו המשימה הושלמה' : 'הושלמה כשהכמות יורדת עד (ברירת מחדל: 0)';
      dlg.querySelector('.t-offpick').hidden = !f('per').checked;
    };
    dlg.addEventListener('change', sync); sync();
    setTimeout(() => f('title').focus(), 30);
    dlg.querySelector('[data-cancel]').onclick = () => dlg.close();
    if (!isNew) dlg.querySelector('[data-del]').onclick = async () => {
      if (!confirm(`למחוק את המשימה „${t.title}"? ההיסטוריה שלה נשארת.`)) return;
      dlg.close(); await saveTask({ ...t, deleted: true }); ctx.toast('המשימה נמחקה');
    };
    dlg.querySelector('[data-ok]').onclick = async () => {
      const title = f('title').value.trim();
      if (!title) { f('title').focus(); return ctx.toast('צריך שם למשימה', 'err'); }
      const offs = f('per').checked ? [...dlg.querySelectorAll('[data-off]:checked')].map(x => x.value) : [];
      if (f('per').checked && !offs.length) return ctx.toast('בוחרים לפחות משרד אחד', 'err');
      const ty = val('type'), tg = f('target').value.trim();
      const now = new Date().toISOString();
      const same = liveTasks().filter(x => x.prio === val('prio'));
      const rec = { ...(t || { id: 'task-' + now + '-' + Math.random().toString(36).slice(2, 6), created_at: now, order: same.length ? Math.max(...same.map(x => x.order ?? 0)) + 1 : 0 }),
        title, prio: val('prio'), type: ty, repeat: val('repeat'), offices: offs, target: ty === 'check' || tg === '' ? null : Number(tg),
        unit: ty === 'check' ? '' : f('unit').value.trim(), notes: f('notes').value.trim() };
      if (t && t.prio !== rec.prio) rec.order = same.length ? Math.max(...same.map(x => x.order ?? 0)) + 1 : 0;
      dlg.close();
      await saveTask(rec);
      ctx.toast(isNew ? 'המשימה נוספה' : 'נשמר', 'ok');
    };
  }

  async function onAct(act, el) {
    if (!act.startsWith('task-')) return false;
    const t = el?.dataset.id ? S.tasks.find(x => x.id === el.dataset.id) : null;
    const office = el?.dataset.off ?? null;
    const where = office != null ? ` · ${offName(office)}` : '';
    switch (act) {
      case 'task-new': editDialog(null); break;
      case 'task-filt-clear': ['taskOff', 'taskType', 'taskPrio'].forEach(k => delete S.viewPrefs[k]); localStorage.setItem('planner.view_prefs', JSON.stringify(S.viewPrefs)); ctx.render(); break;
      case 'task-edit': editDialog(t); break;
      case 'task-done': await addLog(t, { op: 'done', office }); break;
      case 'task-reopen': await addLog(t, { op: 'reopen', office }); break;
      case 'task-add1': await addLog(t, { op: 'add', qty: 1, office }); break;
      case 'task-add': { const n = await numberDialog(t.title + where, 'כמה להוסיף?', 1); if (n) await addLog(t, { op: 'add', qty: n, office }); break; }
      case 'task-set': {
        const b = statusOf(t).byOffice.get(String(office ?? ''));
        const n = await numberDialog(t.title + where, `כמה${t.unit ? ' ' + t.unit : ''} נשארו עכשיו?`, b?.value ?? '');
        if (n != null) await addLog(t, { op: 'set', value: n, office });
        break;
      }
      case 'task-move': {
        const list = TK.sortTasks(liveTasks().filter(x => !TK.isClosed(x, statusOf(x)) && x.prio === t.prio), statusOf);
        const i = list.indexOf(t), j = i + Number(el.dataset.dir);
        if (j < 0 || j >= list.length) break;
        [list[i], list[j]] = [list[j], list[i]];
        for (let k = 0; k < list.length; k++) if (list[k].order !== k) { list[k] = { ...list[k], order: k }; await db.put('tasks', list[k]); const x = S.tasks.findIndex(y => y.id === list[k].id); S.tasks[x] = list[k]; }
        bump(); ctx.render(); break;
      }
      case 'task-hist': S.taskHist = !S.taskHist; ctx.render(); window.scrollTo(0, 0); break;
      case 'task-hist-f': S.taskHistDone = el.dataset.v === '1'; ctx.render(); break;
      case 'task-log-del': {
        const l = S.taskLogs.find(x => x.id === el.dataset.id);
        if (!l || !confirm('למחוק את העדכון הזה?')) break;
        const rec = { ...l, deleted: true };
        await db.put('task_log', rec);
        S.taskLogs[S.taskLogs.indexOf(l)] = rec; bump();
        ctx.toastAction('העדכון נמחק', 'ביטול', async () => { await db.put('task_log', { ...rec, deleted: false }); S.taskLogs[S.taskLogs.findIndex(x => x.id === rec.id)] = { ...rec, deleted: false }; bump(); ctx.render(); });
        ctx.render(); break;
      }
      default: return false;
    }
    return true;
  }
  return { view, onAct };
}
