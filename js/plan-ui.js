// מסכי שלב 3: תחזית, לוח תכנון ו"מה אם". מקבל ctx עם המצב והעזרים מ-app.js.
import * as L from './logic.js';
import * as F from './forecast.js';

const BOARD_DAYS = 10;

export function makePlanUI(ctx) {
  const { S, esc, fmt, db } = ctx;

  const nameOf = k => k === 'inquiries' ? 'פניות' : k === 'other' ? 'אחר' : (S.offices.find(o => o.id === k)?.name ?? '?');
  const activePlan = () => S.plans.find(p => p.id === S.planId && !p.deleted) || null;
  const livePlans = () => S.plans.filter(p => !p.deleted).sort((a, b) => a.created_at.localeCompare(b.created_at));

  let cache = null;
  function model() {
    const key = [S.site?.imported_at, S.backlog.length, S.backlog.reduce((m, r) => r.updated_at > m ? r.updated_at : m, ''),
      JSON.stringify(S.prefs.map(p => [p.id, p.track])), JSON.stringify(S.intake.map(x => [x.id, x.per_week])),
      S.settings.inquiry_mode, S.settings.inquiry_target_days, S.settings.inquiry_people,
      S.offices.map(o => o.id + o.active + o.site_id).join(), JSON.stringify(S.settings.age_thresholds), JSON.stringify(S.settings.thresholds_by || {})].join('|');
    if (cache?.key !== key) {
      const m = F.buildModel({ offices: S.offices, backlog: S.backlog, siteData: S.site.data, ix: S.siteIx, prefs: S.prefs, settings: { ...S.settings, age_thresholds: { ...S.settings.age_thresholds, by: S.settings.thresholds_by || {} } }, intake: S.intake });
      cache = { key, m, base: F.simulate(m, null), sims: new Map() };
    }
    return cache;
  }
  function simFor(plan) {
    const c = model();
    if (!plan) return c.base;
    const k = plan.id + '|' + plan.updated_at;
    if (!c.sims.has(k)) c.sims.set(k, F.simulate(c.m, plan));
    return c.sims.get(k);
  }
  const boardDays = () => model().m.horizon.slice(0, BOARD_DAYS);

  const needSite = what => !S.site ? `<div class="soon"><h2>${what}</h2><p>צריך קודם לטעון את קובץ »ייצוא לתכנון« מאתר הנוכחות (לשונית „עוד").</p></div>` : null;

  const shortDay = d => { const x = L.parseDay(d); return `${['א׳', 'ב׳', 'ג׳', 'ד׳', 'ה׳', 'ו׳', 'ש׳'][x.getDay()]} ${x.getDate()}.${x.getMonth() + 1}`; };
  const emptyText = (m, r) => {
    if (!r.start && !r.intakeWeek) return 'אין ממתינים';
    if (!r.emptyDay) return `לא יתרוקן עד ${L.dayLabel(m.horizon.at(-1))}`;
    const w = F.weeksUntil(m, r.emptyDay);
    return `${L.dayLabel(r.emptyDay)} <span class="muted">(${w < 1 ? 'השבוע' : `בעוד ${String(w).replace(/\.0$/, '')} שבועות`})</span>`;
  };
  const oldText = (m, r) => !r.oldStart ? `אין ישנים מעל ${r.th.orange} יום` : r.oldDoneDay ? `הישנים (${fmt(r.oldStart)}) ייגמרו ב-${L.dayLabel(r.oldDoneDay)}` : `${fmt(r.oldStart)} ישנים לא ייגמרו באופק`;

  /** גרף ירידת עומס: סדרה אחת (התוכנית), וקו בסיס מקווקו כשיש תוכנית פעילה. */
  function chart(r, baseR) {
    const pts = r.points, W = 300, H = 92, P = { l: 6, r: 34, t: 8, b: 16 };
    const max = Math.max(1, ...pts.map(p => p.remaining), ...(baseR ? baseR.points.map(p => p.remaining) : []));
    const x = i => P.l + i * (W - P.l - P.r) / Math.max(1, pts.length - 1);
    const y = v => P.t + (1 - v / max) * (H - P.t - P.b);
    const line = ps => ps.map((p, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(p.remaining).toFixed(1)}`).join('');
    const last = pts.at(-1);
    const area = `${line(pts)}L${x(pts.length - 1)},${y(0)}L${x(0)},${y(0)}Z`;
    return `<svg class="fchart" viewBox="0 0 ${W} ${H}" role="img" aria-label="ירידת העומס ב${esc(r.name)} לאורך ${pts.length - 1} שבועות">
      <line x1="${P.l}" x2="${W - P.r}" y1="${y(0)}" y2="${y(0)}" class="axis"/>
      ${baseR ? `<path d="${line(baseR.points)}" class="base"/>` : ''}
      <path d="${area}" class="wash"/><path d="${line(pts)}" class="ln"/>
      ${pts.map((p, i) => `<circle cx="${x(i)}" cy="${y(p.remaining)}" r="6" class="hit"><title>${L.dayLabel(p.day)}: ${fmt(p.remaining)} ממתינים</title></circle>`).join('')}
      <circle cx="${x(pts.length - 1)}" cy="${y(last.remaining)}" r="4" class="end"/>
      <text x="${x(pts.length - 1) + 6}" y="${y(last.remaining) + 4}" class="lbl">${fmt(last.remaining)}</text>
      <text x="${P.l}" y="${H - 3}" class="tick">${shortDay(pts[0].day)}</text>
      <text x="${W - P.r}" y="${H - 3}" class="tick" text-anchor="end">${shortDay(last.day)}</text>
    </svg>`;
  }

  function planBar() {
    const ps = livePlans();
    return `<div class="planbar">
      <label class="small muted">תוכנית
        <select id="plan-sel"><option value="">ברירת מחדל (מסלול + משרד ★)</option>${ps.map(p => `<option value="${esc(p.id)}" ${p.id === S.planId ? 'selected' : ''}>${esc(p.name)}</option>`).join('')}</select></label>
      <button class="btn sm primary" data-act="plan-suggest" title="שיבוץ מוצע ל-${BOARD_DAYS} ימי העבודה הקרובים, עם הסבר לכל עובד">✨ הצעת שיבוץ</button>
      <button class="btn sm" data-act="plan-new" title="תוכנית חדשה, מועתקת מהתוכנית הנוכחית">＋ חדשה</button>
      ${activePlan() ? '<button class="btn sm ghost" data-act="plan-rename">שינוי שם</button><button class="btn sm ghost" data-act="plan-reset">איפוס</button><button class="btn sm ghost" data-act="plan-delete">מחיקה</button>' : ''}
    </div>`;
  }

  function assumptions(m) {
    const est = m.emps.some(e => !e.lastFilled || e.lastFilled < m.horizon.at(-1));
    return `<p class="muted small">מבוסס על: העומס מ-${L.dayLabel(L.groupSnapshots(S.backlog).values().next().value?.[0]?.date ?? m.today)}, השיבוץ מהאתר, התפוקה האישית של כל עובד ואחוז ההגעה שלו. ${est ? 'אחרי התאריך שכל עובד מילא באתר — לפי ההרגל שלו (הערכה).' : ''}</p>`;
  }

  /* ---------- תחזית ---------- */
  function forecastView({ wide = false } = {}) {
    const need = needSite('תחזית'); if (need) return need;
    const { m } = model();
    const plan = activePlan();
    const sim = simFor(plan), base = model().base;
    const rows = [...sim.byKey.values()].filter(r => r.start || r.intakeWeek || r.perWeek)
      .sort((a, b) => (a.emptyDay ?? '9999').localeCompare(b.emptyDay ?? '9999') * -1 || b.start - a.start);
    const tgt = key => m.targets.find(t => t.key === key);
    const wd = m.workDays.length || 5;
    const intakeInput = r => {
      const t = tgt(r.key);
      if (r.kind === 'inquiries') {
        const d = v => v == null ? '' : Math.round(v / wd * 10) / 10;
        return `<label class="intake">נכנסות ביום <input type="number" min="0" step="any" inputmode="decimal" data-intake="${esc(r.key)}" data-per="day" value="${d(t.intakeManual)}" placeholder="${d(t.intakeEst) || '0'}"></label>`;
      }
      return `<label class="intake">כניסה בשבוע <input type="number" min="0" inputmode="numeric" data-intake="${esc(r.key)}" value="${t.intakeManual ?? ''}" placeholder="${t.intakeEst ?? '0'}"></label>`;
    };
    const inqBox = r => {
      const need = F.inquiryNeed(m, r.start, r.intakeWeek);
      const wait = F.waitDays(m, r.start, r.perDay);
      const avgRate = (() => { const a = m.emps.filter(e => e.track === 'inquiries'); return a.length ? a.reduce((x, e) => x + e.arrival * e.rateFor('inquiries'), 0) / a.length : m.fallback.inquiries; })();
      const needPeople = need.mode === 'fixed' ? need.people : Math.ceil(need.cap / Math.max(1, avgRate));
      const ok = need.mode === 'fixed' ? r.avgPeople >= need.people : wait != null && wait <= need.targetDays;
      return `<div class="inq-box ${ok ? 'ok' : 'bad'}">
        <div>נכנסות <b>~${fmt(Math.round(need.intakeDay))}</b> ביום · יורדות <b>~${fmt(Math.round(r.perDay))}</b> ביום (${r.avgPeople} עובדים)</div>
        <div>פנייה שנוצרת היום תטופל בעוד <b>${wait == null ? '—' : `~${fmt(wait)} ימים`}</b>${need.mode === 'target' ? ` · היעד: ${need.targetDays} ימים` : ''}</div>
        <div class="small">${need.mode === 'target' ? `כדי לעמוד ביעד צריך ~${needPeople} עובדים בפניות ביום` : `נקבע: ${need.people} עובדים בפניות ביום`}${ok ? ' ✓' : ''}</div>
      </div>`;
    };
    const cards = rows.map(r => {
      const b = base.byKey.get(r.key);
      const changed = plan && b.emptyDay !== r.emptyDay;
      return `<article class="fcard ${r.emptyDay ? '' : 'noempty'}">
        <div class="fc-head"><h3>${esc(r.name)}</h3><span class="muted small">${fmt(r.start)} ממתינים${r.kind === 'reports' && tgt(r.key).treat ? ` (${fmt(tgt(r.key).pool)} במאגר · ${fmt(tgt(r.key).treat)} בטיפול)` : ''}</span></div>
        <div class="fc-main">יתרוקן: <b>${emptyText(m, r)}</b>${changed ? `<div class="small was">בלי התוכנית: ${b.emptyDay ? L.dayLabel(b.emptyDay) : 'לא מתרוקן'}</div>` : ''}</div>
        <div class="small">${oldText(m, r)}</div>
        ${r.kind === 'inquiries' ? inqBox(r) : ''}
        ${chart(r, plan ? b : null)}
        <div class="small muted">קצב ~${fmt(r.perWeek)} בשבוע · ${r.avgPeople} עובדים ביום בממוצע</div>
        ${intakeInput(r)}
      </article>`;
    }).join('');
    const ps = livePlans();
    const compare = ps.length ? `
      <div class="compare"><h3>השוואת תוכניות: מתי כל משרד יתרוקן</h3><div class="team-table-wrap"><table class="team-table">
        <thead><tr><th>משרד</th><th>ברירת מחדל</th>${ps.map(p => `<th>${esc(p.name)}</th>`).join('')}</tr></thead>
        <tbody>${rows.map(r => `<tr><th>${esc(r.name)}</th><td>${base.byKey.get(r.key).emptyDay ? L.dayLabel(base.byKey.get(r.key).emptyDay) : '—'}</td>${ps.map(p => { const x = simFor(p).byKey.get(r.key); return `<td>${x?.emptyDay ? L.dayLabel(x.emptyDay) : '—'}</td>`; }).join('')}</tr>`).join('')}</tbody></table></div></div>` : '';
    const W = wide ? 6 : 4;
    const weeks = (rows[0]?.weeks || []).slice(0, W);
    const weekly = weeks.length ? `<div class="weekly"><h3>תכנון שבועי: כמה יטופלו ומה יישאר</h3><div class="team-table-wrap"><table class="team-table wk">
      <thead><tr><th></th>${weeks.map(w => `<th>שבוע ${esc(shortDay(w.start).split(' ')[1])}</th>`).join('')}</tr></thead>
      <tbody>${rows.map(r => `<tr><th>${esc(r.name)}</th>${r.weeks.slice(0, W).map(w => `<td title="${w.people} עובדים ביום · נכנסו ~${fmt(w.intake)}"><b>${fmt(w.done)}</b><span class="muted"> / ${fmt(w.remaining)}</span></td>`).join('')}</tr>`).join('')}</tbody>
      </table></div><p class="muted small">בכל שבוע: <b>יטופלו</b> / יישארו בסוף השבוע. מעבר עם העכבר מראה כמה עובדים וכמה נכנסו.</p></div>` : '';
    return `${wide ? '<div class="section-head"><h2>תחזית: מתי כל משרד יתרוקן</h2></div>' : ''}
      ${planBar()}${assumptions(m)}
      <div class="fgrid">${cards || '<p class="muted">אין עומס להציג. מזינים עומס בלשונית „עומס".</p>'}</div>
      <p class="muted small">„כניסה": כמה חדשים נכנסים. ריק = הערכה מההפרש בין שני העדכונים האחרונים ומהתפוקה באתר (המספר האפור).</p>
      ${weekly}${compare}`;
  }

  /* ---------- לוח תכנון ---------- */
  function optionsFor(e, cur) {
    const keys = [cur, e.defaultKey, ...e.myOffices, 'inquiries'];
    const seen = new Set(), out = [];
    for (const k of keys) if (k && !seen.has(k) && (k === 'inquiries' || k === 'other' || S.offices.some(o => o.id === k && o.active))) { seen.add(k); out.push(k); }
    return out;
  }
  const noteOf = (plan, d, e) => plan?.notes?.[d]?.[e.id] || '';
  const mine = (e, k) => k === 'inquiries' || k === 'other' || e.myOffices.includes(k);
  const allKeys = () => [...S.offices.filter(o => o.active && !o.deleted).sort((a, b) => (a.sort ?? 100) - (b.sort ?? 100)).map(o => o.id), 'inquiries', 'other'];

  function staffRow(m, plan, day) {
    const st = F.dayStaffing(m, plan, day);
    const comp = S.settings.computers;
    return { st, over: comp && st.total > comp };
  }

  function changesSummary(m, plan) {
    if (!plan) return '<span class="muted">עורכים שיבוץ כדי לראות את ההשפעה על התחזית.</span>';
    const base = model().base, sim = simFor(plan);
    const diffs = [...sim.byKey.values()].map(r => ({ r, b: base.byKey.get(r.key) })).filter(x => x.b.emptyDay !== x.r.emptyDay);
    if (!diffs.length) return '<span class="muted">אין שינוי בתאריכי ההתרוקנות.</span>';
    return diffs.map(({ r, b }) => {
      const better = (r.emptyDay ?? '9999') < (b.emptyDay ?? '9999');
      return `<span class="chg ${better ? 'good' : 'bad'}">${esc(r.name)}: ${b.emptyDay ? L.dayLabel(b.emptyDay) : '—'} ← ${r.emptyDay ? L.dayLabel(r.emptyDay) : 'לא מתרוקן'}</span>`;
    }).join('');
  }

  function boardView() {
    const need = needSite('לוח תכנון'); if (need) return need;
    const { m } = model();
    const plan = activePlan();
    const days = boardDays();
    const emps = m.emps.filter(e => days.some(d => F.workingWeight(m, e, d) === 1)).sort((a, b) => a.name.localeCompare(b.name, 'he', { numeric: true }));
    const keys = allKeys();
    const cell = (e, d) => {
      if (F.workingWeight(m, e, d) !== 1) return '<td class="off"></td>';
      const cur = F.assignmentOf(m, plan, e, d);
      const ovr = plan?.days?.[d]?.[e.id] != null;
      const note = noteOf(plan, d, e);
      const ks = [...keys.filter(k => mine(e, k)), ...keys.filter(k => !mine(e, k))];
      return `<td class="${ovr ? 'ovr' : ''} ${mine(e, cur) ? '' : 'unq'}" ${note ? `title="${esc(note)}"` : ''}><select data-assign="${d}|${e.id}" aria-label="${esc(e.name)} ${d}">${ks.map(k => `<option value="${esc(k)}" ${k === cur ? 'selected' : ''}>${esc(nameOf(k))}${k === e.defaultKey ? ' ★' : ''}${mine(e, k) ? '' : ' (לא שלו)'}</option>`).join('')}</select></td>`;
    };
    const trk = e => e.track === 'inquiries' ? '<span class="tag inq">פניות</span>' : '';
    const staff = days.map(d => staffRow(m, plan, d));
    return `
      <div class="section-head"><h2>לוח תכנון: ${BOARD_DAYS} ימי העבודה הקרובים</h2>
        <div class="btn-row"><button class="btn sm" data-act="plan-wa">📋 שיבוץ ${S.planDay && days.includes(S.planDay) ? shortDay(S.planDay) : shortDay(days[0])} לוואטסאפ</button><button class="btn sm" data-act="plan-csv">⬇ אקסל</button></div></div>
      ${planBar()}
      <div class="changes">${changesSummary(m, plan)}</div>
      <div class="board-wrap"><table class="board">
        <thead><tr><th class="sticky">עובד</th>${days.map((d, i) => `<th class="dayh ${staff[i].over ? 'over' : ''} ${d === S.planDay ? 'sel' : ''}" data-day="${d}" title="בחירת היום לשליחה בוואטסאפ">${shortDay(d)}</th>`).join('')}<th class="exp" title="כמות צפויה ב-${BOARD_DAYS} הימים, לפי השיבוץ, הקצב האישי ואחוז ההגעה">צפי</th></tr></thead>
        <tbody>${emps.map(e => `<tr><th class="sticky">${esc(e.name)} ${trk(e)}</th>${days.map(d => cell(e, d)).join('')}<td class="exp">${fmt(F.expectedOutput(m, plan, e, days))}</td></tr>`).join('')}</tbody>
        <tfoot>
          ${keys.filter(k => k !== 'other').map(k => `<tr><th class="sticky">${esc(nameOf(k))}</th>${staff.map(s => `<td>${s.st.by[k]?.length || ''}</td>`).join('')}<td></td></tr>`).join('')}
          <tr class="tot"><th class="sticky">סה״כ עובדים${S.settings.computers ? ` (${S.settings.computers} מחשבים)` : ''}</th>${staff.map(s => `<td class="${s.over ? 'over' : ''}">${s.st.total}${s.over ? ' ⚠' : ''}</td>`).join('')}<td></td></tr>
        </tfoot></table></div>
      <p class="muted small">★ ברירת המחדל של העובד (מסלול + המשרד הראשי שלו באתר) · משבצת מודגשת = שונתה בתוכנית · בהצעת שיבוץ: מעבר עם העכבר על משבצת מראה למה · כתום = משרד שאינו אחד משני המשרדים שלו · „צפי" = כמה הוא צפוי להוציא ב-${BOARD_DAYS} הימים.</p>`;
  }

  function phonePlanView() {
    const need = needSite('תכנון'); if (need) return need;
    const { m } = model();
    const plan = activePlan();
    const days = boardDays();
    if (!days.includes(S.planDay)) S.planDay = days[0];
    const d = S.planDay;
    const { st, over } = staffRow(m, plan, d);
    const emps = m.emps.filter(e => F.workingWeight(m, e, d) === 1).sort((a, b) => a.name.localeCompare(b.name, 'he', { numeric: true }));
    const keys = allKeys();
    return `${planBar()}
      <div class="daychips">${days.map(x => `<button class="dchip ${x === d ? 'on' : ''}" data-day="${x}">${shortDay(x)}</button>`).join('')}</div>
      <div class="daysum ${over ? 'warn' : ''}"><b>${st.total}</b> עובדים${S.settings.computers ? ` · ${S.settings.computers} מחשבים${over ? ' ⚠ יותר עובדים ממחשבים' : ''}` : ''}
        <div class="small muted">${Object.entries(st.by).map(([k, l]) => `${esc(nameOf(k))} ${l.length}`).join(' · ')}</div></div>
      <div class="emp-list">${emps.map(e => {
        const cur = F.assignmentOf(m, plan, e, d);
        const opts = optionsFor(e, cur);
        const note = noteOf(plan, d, e);
        return `<div class="emp-row"><div class="en">${esc(e.name)} ${e.track === 'inquiries' ? '<span class="tag inq">פניות</span>' : ''}</div>
          ${note ? `<div class="why-line">💡 ${esc(note)}</div>` : ''}
          <div class="opts">${opts.map(k => `<button class="ochip ${k === cur ? 'on' : ''} ${mine(e, k) ? '' : 'unq'}" data-assign-btn="${d}|${e.id}|${esc(k)}">${esc(nameOf(k))}${k === e.defaultKey ? ' ★' : ''}</button>`).join('')}
            <select class="more-sel" data-assign="${d}|${e.id}" aria-label="משרד אחר"><option value="">עוד…</option>${keys.filter(k => !opts.includes(k)).map(k => `<option value="${esc(k)}">${esc(nameOf(k))}</option>`).join('')}</select></div></div>`;
      }).join('') || '<p class="muted">אף עובד לא מתוכנן ליום הזה.</p>'}</div>
      <div class="btn-row"><button class="btn" data-act="plan-wa">📋 שיבוץ ${shortDay(d)} לוואטסאפ</button><button class="btn" data-act="plan-csv">⬇ אקסל</button></div>
      <div class="sticky-sum">${changesSummary(m, plan)}</div>`;
  }

  /* ---------- פעולות ---------- */
  async function ensurePlan() {
    let p = activePlan();
    if (p) return p;
    const n = livePlans().length + 1;
    p = { id: 'plan-' + Date.now().toString(36), name: `תוכנית ${['א׳', 'ב׳', 'ג׳', 'ד׳', 'ה׳', 'ו׳'][n - 1] || n}`, created_at: db.nowIso(), days: {} };
    S.planId = p.id; localStorage.setItem('planner.plan', p.id);
    return p;
  }

  async function setAssign(day, empId, key) {
    const { m } = model();
    const e = m.empById.get(Number(empId));
    if (!e || !key) return;
    const p = await ensurePlan();
    const days = { ...p.days, [day]: { ...(p.days[day] || {}) } };
    if (key === e.defaultKey) delete days[day][e.id]; else days[day][e.id] = key;
    if (!Object.keys(days[day]).length) delete days[day];
    let notes = p.notes;
    if (notes?.[day]?.[e.id]) { notes = { ...notes, [day]: { ...notes[day] } }; notes[day][e.id] = 'שונה ידנית'; }
    const saved = await db.put('plans', { ...p, days, ...(notes ? { notes } : {}) });
    S.plans = [...S.plans.filter(x => x.id !== saved.id), saved];
    ctx.render();
  }

  async function onAct(act, el) {
    const p = activePlan();
    switch (act) {
      case 'plan-new': {
        const n = livePlans().length + 1;
        const name = prompt('שם התוכנית', `תוכנית ${['א׳', 'ב׳', 'ג׳', 'ד׳', 'ה׳', 'ו׳'][n - 1] || n}`);
        if (!name) return true;
        const np = await db.put('plans', { id: 'plan-' + Date.now().toString(36), name: name.trim(), created_at: db.nowIso(), days: JSON.parse(JSON.stringify(p?.days || {})), notes: JSON.parse(JSON.stringify(p?.notes || {})) });
        S.plans.push(np); S.planId = np.id; localStorage.setItem('planner.plan', np.id); ctx.render(); return true;
      }
      case 'plan-suggest': {
        const { m } = model();
        const days = boardDays();
        const sp = F.suggest(m, days, nameOf);
        const d0 = L.dayLabel(days[0]).slice(0, -3);
        const np = await db.put('plans', { id: 'plan-' + Date.now().toString(36), name: `הצעה ${d0}`, created_at: db.nowIso(), suggested: true, days: sp.days, notes: sp.notes });
        S.plans.push(np); S.planId = np.id; localStorage.setItem('planner.plan', np.id);
        ctx.toast('נוצרה הצעת שיבוץ. אפשר לשנות כל משבצת', 'ok'); ctx.render(); return true;
      }
      case 'plan-rename': {
        const name = prompt('שם חדש', p.name); if (!name) return true;
        const np = await db.put('plans', { ...p, name: name.trim() }); S.plans = [...S.plans.filter(x => x.id !== np.id), np]; ctx.render(); return true;
      }
      case 'plan-reset': {
        if (!confirm(`לבטל את כל השינויים ב„${p.name}" ולחזור לברירת המחדל?`)) return true;
        const np = await db.put('plans', { ...p, days: {}, notes: {} }); S.plans = [...S.plans.filter(x => x.id !== np.id), np]; ctx.render(); return true;
      }
      case 'plan-delete': {
        if (!confirm(`למחוק את „${p.name}"?`)) return true;
        const np = await db.put('plans', { ...p, deleted: true }); S.plans = [...S.plans.filter(x => x.id !== np.id), np];
        S.planId = null; localStorage.removeItem('planner.plan'); ctx.render(); return true;
      }
      case 'plan-wa': {
        const { m } = model();
        const day = isFinite(Date.parse(S.planDay)) && boardDays().includes(S.planDay) ? S.planDay : boardDays()[0];
        const text = F.whatsappText(m, p, day, nameOf);
        if (navigator.share) { try { await navigator.share({ text }); return true; } catch (e) { if (e?.name === 'AbortError') return true; } }
        try { await navigator.clipboard.writeText(text); ctx.toast('השיבוץ הועתק. מדביקים בוואטסאפ', 'ok'); } catch { prompt('העתקה:', text); }
        return true;
      }
      case 'plan-csv': {
        const { m } = model();
        await ctx.shareOrDownload(`plan_${boardDays()[0]}.csv`, F.planCsv(m, p, boardDays(), nameOf), 'text/csv');
        return true;
      }
    }
    return false;
  }

  function bind() {
    document.addEventListener('change', async e => {
      const t = e.target;
      if (t.id === 'plan-sel') { S.planId = t.value || null; t.value ? localStorage.setItem('planner.plan', t.value) : localStorage.removeItem('planner.plan'); ctx.render(); }
      else if (t.dataset.assign && t.value) { const [d, id] = t.dataset.assign.split('|'); await setAssign(d, id, t.value); }
      else if (t.dataset.track !== undefined) {
        const rec = await db.put('emp_prefs', { id: String(t.dataset.track), track: t.value || null });
        S.prefs = [...S.prefs.filter(x => x.id !== rec.id), rec];
        ctx.toast('המסלול נשמר', 'ok'); ctx.render();
      }
      else if (t.dataset.intake !== undefined) {
        let v = t.value === '' ? null : Math.max(0, Number(t.value));
        if (v !== null && t.dataset.per === 'day') v = Math.round(v * (S.settings.work_days?.length || 5));
        const rec = await db.put('intake', { id: t.dataset.intake, per_week: v, deleted: v === null });
        S.intake = [...S.intake.filter(x => x.id !== rec.id), rec].filter(x => !x.deleted);
        ctx.render();
      }
    });
    document.addEventListener('click', async e => {
      const b = e.target.closest('[data-assign-btn]');
      if (b) { const [d, id, k] = b.dataset.assignBtn.split('|'); await setAssign(d, id, k); return; }
      const c = e.target.closest('[data-day]');
      if (c) { S.planDay = c.dataset.day; ctx.render(); }
    });
  }

  const modelOrNull = () => S.site ? model().m : null;
  return { forecastView, boardView, phonePlanView, onAct, bind, nameOf, modelOrNull };
}
