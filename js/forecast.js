// קיבולת ותחזית: מי עובד בכל יום, כמה הוא מוציא, ואיך העומס בכל משרד יורד ("ישן קודם").
// פונקציות טהורות. מקבלות את נתוני האתר (אינדקס מ-site.js), את צילומי העומס ואת התוכנית.
import * as L from './logic.js';
import * as SITE from './site.js';

export const HORIZON_WEEKS = 16;
const addDays = (day, n) => { const d = L.parseDay(day); d.setDate(d.getDate() + n); return L.todayStr(d); };
const weekday = day => L.parseDay(day).getDay();
const weekStart = day => addDays(day, -weekday(day));

/** ימי העבודה מ-from (כולל), בלי חגים, עד n ימים או עד תאריך. */
export function workdays(from, { count = null, until = null, workDays = [0, 1, 2, 3, 4], blocked = new Set() } = {}) {
  const out = [];
  for (let d = from, guard = 0; guard < 800; d = addDays(d, 1), guard++) {
    if (until && d > until) break;
    if (workDays.includes(weekday(d)) && !blocked.has(d)) out.push(d);
    if (count && out.length >= count) break;
  }
  return out;
}

const median = a => { if (!a.length) return null; const s = [...a].sort((x, y) => x - y); const m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };

const WEIGHT = (age, th) => age > th.red ? 3 : age > th.orange ? 2 : 1;

/**
 * בונה את המודל: יעדים (משרדים + פניות) עם העומס הנוכחי, ולכל עובד: מסלול (פניות/דוחות), שני המשרדים שלו מהאתר,
 * שיבוץ ברירת מחדל, קצב לכל יעד, אחוז הגעה וימי עבודה.
 * prefs: הגדרות עובד מקומיות ({id, track}) — מסלול שנקבע ידנית.
 */
export function buildModel({ offices, backlog, siteData, ix, settings, intake = [], prefs = [], today = null }) {
  ix = ix || SITE.indexSite(siteData);
  const th = settings.age_thresholds;
  const workDays = settings.work_days || [0, 1, 2, 3, 4];
  today = today || siteData.today;
  const active = offices.filter(o => o.active && !o.deleted);
  const officeBySite = new Map(active.filter(o => o.site_id != null).map(o => [o.site_id, o]));
  const keyOfTask = t => t.kind === 'inquiries' ? 'inquiries' : (officeBySite.get(t.city)?.id ?? null);

  // יעדים: הצילום האחרון, מתוקן לפי מה שבוצע מאז (מהאתר)
  const g = L.groupSnapshots(backlog);
  const targets = [...active.map(o => ({ key: o.id, name: o.name, kind: 'reports' })), { key: 'inquiries', name: 'פניות', kind: 'inquiries' }]
    .map(t => {
      const list = g.get(L.backlogKey(t.kind, t.kind === 'inquiries' ? null : t.key)) || [];
      return { ...t, snap: list[0] || null, prevSnap: list[1] || null };
    });

  // תפוקה בפועל לכל יעד לפי יום (מהאתר)
  const doneByKeyDay = new Map();
  for (const [day, , kind, city, qty] of siteData.tasks || []) {
    if (qty == null || (kind !== 'reports' && kind !== 'inquiries')) continue;
    const k = keyOfTask({ kind, city });
    if (!k) continue;
    const m = doneByKeyDay.get(k) || new Map();
    m.set(day, (m.get(day) || 0) + qty);
    doneByKeyDay.set(k, m);
  }
  const doneBetween = (k, from, to) => { let s = 0; for (const [d, q] of doneByKeyDay.get(k) || []) if (d > from && d <= to) s += q; return s; };
  const siteFrom = siteData.range?.from || '0000';

  const intakeManual = new Map(intake.filter(x => !x.deleted).map(x => [x.id, x.per_week]));
  for (const t of targets) {
    // כניסה שבועית: ידנית, או משוערת מההפרש בין שני הצילומים האחרונים + מה שטופל ביניהם
    t.intakeEst = null;
    if (t.snap && t.prevSnap && t.prevSnap.date >= siteFrom) {
      const days = (L.parseDay(t.snap.date) - L.parseDay(t.prevSnap.date)) / L.DAY;
      if (days > 0) t.intakeEst = Math.max(0, Math.round((L.snapTotal(t.snap) - L.snapTotal(t.prevSnap) + doneBetween(t.key, t.prevSnap.date, t.snap.date)) / days * 7));
    }
    t.intakeManual = intakeManual.has(t.key) && intakeManual.get(t.key) != null ? Number(intakeManual.get(t.key)) : null;
    t.intakeWeek = t.intakeManual ?? t.intakeEst ?? 0;
    const sum = o => Object.values(o || {}).reduce((a, b) => a + (Number(b) || 0), 0);
    t.pool = sum(t.snap?.months); t.treat = sum(t.snap?.treat);

    // התור ההתחלתי (ישן קודם), אחרי הורדת מה שטופל מאז הצילום ועד אתמול
    const months = Object.entries(L.snapMonths(t.snap)).sort(([a], [b]) => a.localeCompare(b)).map(([ym, n]) => ({ ym, n: Number(n) }));
    let since = t.snap ? doneBetween(t.key, t.snap.date, addDays(today, -1)) : 0;
    t.doneSinceSnap = since;
    for (const m of months) { const x = Math.min(m.n, since); m.n -= x; since -= x; }
    if (t.snap && t.snap.date < today) {
      // כניסה משוערת בין הצילום להיום נכנסת לחודש הנוכחי
      const add = Math.round(t.intakeWeek * ((L.parseDay(today) - L.parseDay(t.snap.date)) / L.DAY) / 7);
      if (add > 0) { const ym = today.slice(0, 7); const b = months.find(m => m.ym === ym); if (b) b.n += add; else months.push({ ym, n: add }); }
    }
    t.queue = months.filter(m => m.n > 0);
    t.start = t.queue.reduce((a, m) => a + m.n, 0);
    t.th = L.thFor(th, t.key);
    t.oldStart = t.queue.filter(m => L.monthAgeDays(m.ym, today) > t.th.orange).reduce((a, m) => a + m.n, 0);
  }

  // עובדים
  const prefOf = new Map(prefs.filter(p => !p.deleted).map(p => [String(p.id), p]));
  const allAvgs = { reports: [], inquiries: [] };
  const emps = siteData.employees.filter(e => e.active).map(e => {
    const avgs = SITE.outputAverages(ix, e.id);
    const rate = {};
    let repSum = 0, repDays = 0;
    for (const [k, v] of Object.entries(avgs)) {
      const [kind, city] = k.split('|');
      const key = kind === 'inquiries' ? 'inquiries' : officeBySite.get(Number(city))?.id;
      if (!key) continue;
      rate[key] = v;
      if (kind === 'reports') { repSum += v.avg * v.days; repDays += v.days; }
      allAvgs[kind].push(v.avg);
    }
    const cities = [...(ix.citiesOf.get(e.id) || [])].sort((a, b) => Number(b.is_default) - Number(a.is_default));
    const myOffices = cities.map(c => officeBySite.get(c.city_id)?.id).filter(Boolean);
    // מסלול אוטומטי: מה הוא עשה ברוב הימים בחודשיים האחרונים
    const from60 = addDays(today, -60);
    let inqDays = 0, repDays60 = 0;
    for (const [k, list] of ix.tasksByDayEmp) {
      const [day, eid] = k.split('|');
      if (Number(eid) !== e.id || day < from60 || day >= today) continue;
      if (list.some(t => t.kind === 'inquiries')) inqDays++; else if (list.some(t => t.kind === 'reports')) repDays60++;
    }
    const trackAuto = inqDays > repDays60 ? 'inquiries' : 'reports';
    const pref = prefOf.get(String(e.id));
    const track = pref?.track === 'inquiries' || pref?.track === 'reports' ? pref.track : trackAuto;
    let officeKey = myOffices[0] || null;
    if (!officeKey) { // בלי משרד באתר: המשרד שהוא עבד עליו הכי הרבה
      const best = Object.entries(rate).filter(([k]) => k !== 'inquiries').sort((a, b) => b[1].days - a[1].days)[0];
      officeKey = best ? best[0] : null;
    }
    const defaultKey = track === 'inquiries' ? 'inquiries' : (officeKey || 'inquiries');
    const arr = SITE.arrivalRate(ix, e.id);
    const m = ix.entries.get(e.id) || new Map();
    let lastFilled = null;
    for (const d of m.keys()) if (!lastFilled || d > lastFilled) lastFilled = d;
    const winEnd = lastFilled && lastFilled > today ? lastFilled : today;
    const win = workdays(addDays(winEnd, -27), { until: winEnd, workDays, blocked: ix.blocked });
    const worked = win.filter(d => m.get(d)?.c === ix.cat.work).length;
    const groups = ix.groupsOf.get(e.id) || [];
    return {
      id: e.id, name: e.name, defaultKey, track, trackAuto, trackManual: !!pref?.track, inqDays, repDays: repDays60,
      myOffices, rate, repAvg: repDays ? repSum / repDays : null,
      arrival: arr ? arr.rate : 1, lastFilled, workShare: win.length ? worked / win.length : 0,
      entries: m, isNew: groups.some(x => x.includes('חדש')),
      targetReports: e.target_reports, targetInquiries: e.target_inquiries,
    };
  });
  const fallback = {
    reports: median(allAvgs.reports) ?? siteData.targets?.reports ?? 15,
    inquiries: median(allAvgs.inquiries) ?? siteData.targets?.inquiries ?? 15,
  };
  for (const e of emps) {
    e.rateFor = key => {
      if (key === 'other' || !key) return 0;
      if (e.rate[key]?.days >= 3) return e.rate[key].avg;
      if (key === 'inquiries') return e.rate.inquiries?.avg ?? e.targetInquiries ?? siteData.targets?.inquiries ?? fallback.inquiries;
      return e.rate[key]?.avg ?? e.repAvg ?? e.targetReports ?? siteData.targets?.reports ?? fallback.reports;
    };
    e.rateSource = key => (e.rate[key]?.days >= 3 ? 'personal' : (key !== 'inquiries' && e.repAvg) ? 'personal-other' : 'default');
  }
  const start = workdays(today, { count: 1, workDays, blocked: ix.blocked })[0];
  const horizon = workdays(start, { until: addDays(start, HORIZON_WEEKS * 7 - 1), workDays, blocked: ix.blocked });
  const knownUntil = siteData.range?.to;
  return { targets, emps, empById: new Map(emps.map(e => [e.id, e])), today, start, horizon, knownUntil, th, settings, fallback, workDays, ix };
}

/** האם העובד עובד ביום הזה: 1/0 לפי השיבוץ באתר, ואחרי התאריך האחרון שמילא — חלק יחסי לפי הרגלו. */
export function workingWeight(model, e, day) {
  if (e.lastFilled && day <= e.lastFilled) return e.entries.get(day)?.c === model.ix.cat.work ? 1 : 0;
  return e.workShare;
}

/** השיבוץ של עובד ביום: מהתוכנית, אחרת ברירת המחדל (לפי המסלול שלו). */
export function assignmentOf(model, plan, e, day) {
  return plan?.days?.[day]?.[e.id] ?? e.defaultKey;
}

/** קיבולת ביום לכל יעד: סכום (משקל עבודה × אחוז הגעה × קצב אישי). */
export function dayCaps(model, plan, day) {
  const caps = {};
  for (const e of model.emps) {
    const w = workingWeight(model, e, day);
    if (!w) continue;
    const k = assignmentOf(model, plan, e, day);
    const c = (caps[k] ||= { cap: 0, people: 0 });
    c.cap += w * e.arrival * e.rateFor(k);
    c.people += w;
  }
  return caps;
}

/** מצב התחלתי של הסימולציה. */
function initState(model) {
  const res = new Map();
  for (const t of model.targets) {
    res.set(t.key, {
      key: t.key, name: t.name, kind: t.kind, th: t.th, start: t.start, oldStart: t.oldStart, intakeWeek: t.intakeWeek,
      queue: t.queue.map(m => ({ ...m })), remaining: t.start, processed: 0, emptyDay: t.start === 0 ? model.start : null,
      oldDoneDay: t.oldStart === 0 ? model.start : null, points: [{ day: model.start, remaining: t.start }], capSum: 0, days: 0, people: 0,
      weeks: [], wk: null,
    });
  }
  return res;
}

/** יום אחד: כניסה חדשה לסוף התור, ואז טיפול לפי "ישן קודם". */
function stepDay(model, res, day, caps) {
  const perWeekDays = model.workDays.length || 5;
  for (const r of res.values()) {
    const cap = caps[r.key]?.cap || 0;
    r.capSum += cap; r.days++; r.people += caps[r.key]?.people || 0;
    const inc = r.intakeWeek / perWeekDays;
    if (inc > 0) { const ym = day.slice(0, 7); const last = r.queue[r.queue.length - 1]; if (last && last.ym === ym) last.n += inc; else r.queue.push({ ym, n: inc }); }
    let left = cap, done = 0;
    while (left > 0 && r.queue.length) {
      const x = Math.min(left, r.queue[0].n);
      r.queue[0].n -= x; left -= x; r.processed += x; done += x;
      if (r.queue[0].n <= 1e-6) r.queue.shift();
    }
    r.remaining = r.queue.reduce((a, m) => a + m.n, 0);
    const ws = weekStart(day);
    if (!r.wk || r.wk.start !== ws) { r.wk = { start: ws, done: 0, intake: 0, people: 0, days: 0 }; r.weeks.push(r.wk); }
    r.wk.done += done; r.wk.intake += inc; r.wk.people += caps[r.key]?.people || 0; r.wk.days++; r.wk.remaining = r.remaining;
    if (r.emptyDay === null && r.remaining < 0.5) r.emptyDay = day;
    if (r.oldDoneDay === null && r.processed >= r.oldStart - 0.5) r.oldDoneDay = day;
  }
}

/**
 * סימולציה: עובר יום-יום על האופק, מחשב קיבולת לכל יעד ומוריד מהתור לפי "ישן קודם".
 * מחזיר לכל יעד: נקודות שבועיות, סיכום לכל שבוע, תאריך התרוקנות, תאריך סיום הישנים, קצב ממוצע.
 */
export function simulate(model, plan = null) {
  const res = initState(model);
  const perWeekDays = model.workDays.length || 5;
  const daily = new Map();
  model.horizon.forEach((day, i) => {
    const caps = dayCaps(model, plan, day);
    daily.set(day, caps);
    stepDay(model, res, day, caps);
    const next = model.horizon[i + 1];
    if (!next || weekStart(next) !== weekStart(day)) for (const r of res.values()) r.points.push({ day, remaining: Math.round(r.remaining) });
  });
  for (const r of res.values()) {
    r.remaining = Math.round(r.remaining);
    r.perWeek = r.days ? Math.round(r.capSum / r.days * perWeekDays) : 0;
    r.perDay = r.days ? r.capSum / r.days : 0;
    r.avgPeople = r.days ? Math.round(r.people / r.days * 10) / 10 : 0;
    r.estimated = model.knownUntil && r.emptyDay && r.emptyDay > model.knownUntil;
    r.weeks = r.weeks.map(w => ({ start: w.start, done: Math.round(w.done), intake: Math.round(w.intake), remaining: Math.round(w.remaining), people: Math.round(w.people / Math.max(1, w.days) * 10) / 10 }));
    delete r.wk;
  }
  return { byKey: res, daily };
}

/**
 * כמה פניות צריך לטפל ביום. mode 'target': כדי שפנייה תטופל תוך targetDays ימים מיום יצירתה
 * (התור חלקי ימי העבודה ביעד, ולא פחות מהכניסה היומית). mode 'fixed': מספר עובדים קבוע.
 */
export function inquiryNeed(model, remaining, intakeWeek) {
  const s = model.settings;
  const perWeekDays = model.workDays.length || 5;
  const intakeDay = intakeWeek / perWeekDays;
  const targetDays = Math.max(1, Number(s.inquiry_target_days) || 14);
  const targetWD = Math.max(1, Math.round(targetDays * perWeekDays / 7));
  return { mode: s.inquiry_mode === 'fixed' ? 'fixed' : 'target', people: Math.max(0, Number(s.inquiry_people) || 0), cap: Math.max(intakeDay, remaining / targetWD), targetDays, intakeDay };
}

/** זמן ההמתנה (בימים קלנדריים) של פנייה שנוצרת היום, לפי התור והקצב. */
export function waitDays(model, remaining, perDay) {
  if (!perDay) return null;
  const perWeekDays = model.workDays.length || 5;
  return Math.round(remaining / perDay * 7 / perWeekDays);
}

/** משקל "ישן קודם": כמות × (1 / 2 / 3 לפי גיל). */
function pressure(queue, th, today) {
  return queue.reduce((a, m) => a + m.n * WEIGHT(L.monthAgeDays(m.ym, today), th), 0);
}
function consume(queue, n) { // מוריד n מהתור (עותק)
  const q = queue.map(m => ({ ...m }));
  while (n > 0 && q.length) { const x = Math.min(n, q[0].n); q[0].n -= x; n -= x; if (q[0].n <= 1e-6) q.shift(); }
  return q;
}
const oldCount = (queue, th, today) => Math.round(queue.filter(m => L.monthAgeDays(m.ym, today) > th.orange).reduce((a, m) => a + m.n, 0));

/**
 * הצעת שיבוץ יומית לימים הנתונים, עם הסבר לכל עובד.
 * 1. פניות: עובדי מסלול הפניות. אם חסר כדי לעמוד ביעד — מוסיפים את המהירים ביותר בפניות מבין עובדי הדוחות.
 * 2. דוחות: כל עובד לאחד משני המשרדים שלו — זה שבו יותר עבודה ישנה (אחרי מי שכבר שובץ).
 * בין יום ליום התור מתעדכן לפי ההצעה עצמה.
 */
export function suggest(model, days, nameOf) {
  const res = initState(model);
  const plan = { days: {}, notes: {} };
  const fmtN = n => Math.round(n).toLocaleString('he-IL');
  for (const day of model.horizon) {
    if (day > days.at(-1)) break;
    if (!days.includes(day)) { stepDay(model, res, day, dayCaps(model, plan, day)); continue; }
    const present = model.emps.filter(e => workingWeight(model, e, day) === 1);
    const assign = {}, notes = {};
    // פניות
    const inq = res.get('inquiries');
    const need = inquiryNeed(model, inq.remaining, inq.intakeWeek);
    let cap = 0, people = 0;
    for (const e of present.filter(e => e.track === 'inquiries')) {
      assign[e.id] = 'inquiries'; cap += e.arrival * e.rateFor('inquiries'); people++;
      notes[e.id] = `מסלול פניות · ~${fmtN(e.rateFor('inquiries'))} ביום`;
    }
    const short = () => need.mode === 'fixed' ? people < need.people : cap < need.cap - 0.5;
    const pool = present.filter(e => e.track !== 'inquiries').sort((a, b) => b.rateFor('inquiries') - a.rateFor('inquiries') || (b.rate.inquiries?.days || 0) - (a.rate.inquiries?.days || 0));
    while (short() && pool.length) {
      const e = pool.shift();
      assign[e.id] = 'inquiries'; cap += e.arrival * e.rateFor('inquiries'); people++;
      notes[e.id] = need.mode === 'fixed'
        ? `נדרשים ${need.people} בפניות · מהמהירים בפניות (~${fmtN(e.rateFor('inquiries'))} ביום)`
        : `חסרים בפניות כדי לעמוד ביעד ${need.targetDays} ימים · מהמהירים בפניות (~${fmtN(e.rateFor('inquiries'))} ביום)`;
    }
    // דוחות: קודם מי שיש לו משרד אחד, אחר כך מי שיש לו שניים
    const left = new Map([...res.values()].filter(r => r.kind === 'reports').map(r => [r.key, r.queue]));
    const reps = pool.filter(e => !assign[e.id]).sort((a, b) => a.myOffices.length - b.myOffices.length || b.repAvg - a.repAvg);
    for (const e of reps) {
      const opts = e.myOffices.filter(k => left.has(k));
      if (!opts.length) { assign[e.id] = e.defaultKey; notes[e.id] = e.defaultKey === 'inquiries' ? 'אין לו משרד מוגדר באתר' : 'ברירת מחדל'; continue; }
      let best = opts[0];
      if (opts.length > 1) {
        const thK = k => res.get(k).th;
        const pr = opts.map(k => ({ k, p: pressure(left.get(k), thK(k), day) }));
        pr.sort((a, b) => b.p - a.p || e.rateFor(b.k) - e.rateFor(a.k));
        best = pr[0].k;
        const other = pr[1];
        const ob = oldCount(left.get(best), thK(best), day), oo = oldCount(left.get(other.k), thK(other.k), day);
        notes[e.id] = pr[0].p === 0 ? `אין עבודה בשני המשרדים שלו` : ob || oo
          ? `${nameOf(best)}: ${fmtN(ob)} ישנים (מעל ${thK(best).orange} יום) · ב${nameOf(other.k)}: ${fmtN(oo)} (מעל ${thK(other.k).orange})`
          : `${nameOf(best)}: ${fmtN(left.get(best).reduce((a, m) => a + m.n, 0))} ממתינים · ב${nameOf(other.k)}: ${fmtN(left.get(other.k).reduce((a, m) => a + m.n, 0))}`;
      } else notes[e.id] = `המשרד היחיד שלו באתר`;
      notes[e.id] += ` · ~${fmtN(e.rateFor(best))} ביום`;
      assign[e.id] = best;
      left.set(best, consume(left.get(best), e.arrival * e.rateFor(best)));
    }
    for (const e of present) {
      if (assign[e.id] && assign[e.id] !== e.defaultKey) (plan.days[day] ||= {})[e.id] = assign[e.id];
      (plan.notes[day] ||= {})[e.id] = notes[e.id];
    }
    stepDay(model, res, day, dayCaps(model, plan, day));
  }
  return plan;
}

/** כמות צפויה לעובד בימים הנתונים (לפי השיבוץ, הקצב ואחוז ההגעה). */
export function expectedOutput(model, plan, e, days) {
  let n = 0;
  for (const d of days) { const w = workingWeight(model, e, d); if (w) n += w * e.arrival * e.rateFor(assignmentOf(model, plan, e, d)); }
  return Math.round(n);
}

export function weeksUntil(model, day) {
  if (!day) return null;
  return Math.max(0, Math.round((L.parseDay(day) - L.parseDay(model.start)) / L.DAY / 7 * 10) / 10);
}

/** מספר העובדים ביום (מול מספר המחשבים) ומספר העובדים לכל יעד. */
export function dayStaffing(model, plan, day) {
  const by = {};
  let total = 0;
  for (const e of model.emps) {
    if (workingWeight(model, e, day) !== 1) continue;
    total++;
    const k = assignmentOf(model, plan, e, day);
    (by[k] ||= []).push(e);
  }
  return { total, by };
}

/** טקסט לוואטסאפ ליום אחד. */
export function whatsappText(model, plan, day, nameOf) {
  const { by } = dayStaffing(model, plan, day);
  const d = L.parseDay(day);
  const wd = ['א׳', 'ב׳', 'ג׳', 'ד׳', 'ה׳', 'ו׳', 'ש׳'][d.getDay()];
  const lines = [`*שיבוץ ליום ${wd} ${L.dayLabel(day)}*`];
  const keys = Object.keys(by).sort((a, b) => (a === 'other') - (b === 'other') || nameOf(a).localeCompare(nameOf(b), 'he'));
  for (const k of keys) lines.push(`${nameOf(k)}: ${by[k].map(e => e.name).sort((a, b) => a.localeCompare(b, 'he')).join(', ')}`);
  return lines.join('\n');
}

/** CSV של התוכנית: עובדים × ימים. */
export function planCsv(model, plan, days, nameOf) {
  const cell = v => /[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v;
  const rows = [['עובד', ...days.map(L.dayLabel)].map(cell).join(',')];
  for (const e of [...model.emps].sort((a, b) => a.name.localeCompare(b.name, 'he', { numeric: true }))) {
    if (!days.some(d => workingWeight(model, e, d) === 1)) continue;
    rows.push([e.name, ...days.map(d => workingWeight(model, e, d) === 1 ? nameOf(assignmentOf(model, plan, e, d)) : '')].map(cell).join(','));
  }
  return '﻿' + rows.join('\r\n') + '\r\n';
}
