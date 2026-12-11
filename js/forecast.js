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

/**
 * בונה את המודל: יעדים (משרדים + פניות) עם העומס הנוכחי, ולכל עובד: שיבוץ ברירת מחדל, קצב לכל יעד, אחוז הגעה, ימי עבודה.
 */
export function buildModel({ offices, backlog, siteData, ix, skills = [], settings, intake = [], today = null }) {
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
      const cur = list[0] || null, prev = list[1] || null;
      return { ...t, snap: cur, prevSnap: prev };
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
      const tot = s => Object.values(s.months || {}).reduce((a, b) => a + Number(b || 0), 0);
      const days = (L.parseDay(t.snap.date) - L.parseDay(t.prevSnap.date)) / L.DAY;
      if (days > 0) t.intakeEst = Math.max(0, Math.round((tot(t.snap) - tot(t.prevSnap) + doneBetween(t.key, t.prevSnap.date, t.snap.date)) / days * 7));
    }
    t.intakeManual = intakeManual.has(t.key) ? Number(intakeManual.get(t.key)) : null;
    t.intakeWeek = t.intakeManual ?? t.intakeEst ?? 0;

    // התור ההתחלתי (ישן קודם), אחרי הורדת מה שטופל מאז הצילום ועד אתמול
    const months = Object.entries(t.snap?.months || {}).filter(([, n]) => Number(n) > 0).sort(([a], [b]) => a.localeCompare(b)).map(([ym, n]) => ({ ym, n: Number(n) }));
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
    t.oldStart = t.queue.filter(m => L.monthAgeDays(m.ym, today) > th.orange).reduce((a, m) => a + m.n, 0);
  }

  // עובדים
  const known = new Set(skills.flatMap(s => s.topic_ids || []));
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
    const cities = (ix.citiesOf.get(e.id) || []);
    const def = cities.find(c => c.is_default);
    let defaultKey = def ? officeBySite.get(def.city_id)?.id ?? null : null;
    // מי שרוב הימים בארבעת השבועות האחרונים עבד על פניות — ברירת המחדל שלו היא פניות
    const from28 = addDays(today, -28);
    let inqDays = 0, repDays28 = 0;
    for (const [k, list] of ix.tasksByDayEmp) {
      const [day, eid] = k.split('|');
      if (Number(eid) !== e.id || day < from28 || day >= today) continue;
      if (list.some(t => t.kind === 'inquiries')) inqDays++; else if (list.some(t => t.kind === 'reports')) repDays28++;
    }
    if (inqDays > repDays28) defaultKey = 'inquiries';
    if (!defaultKey) { // בלי משרד קבוע: מה שהוא עשה הכי הרבה
      const best = Object.entries(rate).sort((a, b) => b[1].days - a[1].days)[0];
      defaultKey = best ? best[0] : 'other';
    }
    const arr = SITE.arrivalRate(ix, e.id);
    // ימי עבודה ידועים, ומה קורה אחרי התאריך האחרון שהעובד מילא
    const m = ix.entries.get(e.id) || new Map();
    let lastFilled = null;
    for (const d of m.keys()) if (!lastFilled || d > lastFilled) lastFilled = d;
    const winEnd = lastFilled && lastFilled > today ? lastFilled : today;
    const win = workdays(addDays(winEnd, -27), { until: winEnd, workDays, blocked: ix.blocked });
    const worked = win.filter(d => m.get(d)?.c === ix.cat.work).length;
    const myTopics = new Set((ix.topicsOf.get(e.id) || []).map(t => t.topic_id));
    const canWork = new Set(skills.filter(s => s.topic_ids?.length && s.topic_ids.every(t => myTopics.has(t))).map(s => s.id));
    const myOffices = new Set(cities.map(c => officeBySite.get(c.city_id)?.id).filter(Boolean));
    const groups = ix.groupsOf.get(e.id) || [];
    return {
      id: e.id, name: e.name, defaultKey, rate, repAvg: repDays ? repSum / repDays : null,
      arrival: arr ? arr.rate : 1, lastFilled, workShare: win.length ? worked / win.length : 0,
      entries: m, canWork, myOffices, isNew: groups.some(x => x.includes('חדש')),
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

/** השיבוץ של עובד ביום: מהתוכנית, אחרת משרד ברירת המחדל. */
export function assignmentOf(model, plan, e, day) {
  return plan?.days?.[day]?.[e.id] ?? e.defaultKey;
}

/**
 * סימולציה: עובר יום-יום על האופק, מחשב קיבולת לכל יעד ומוריד מהתור לפי "ישן קודם".
 * מחזיר לכל יעד: נקודות שבועיות, תאריך התרוקנות, תאריך סיום הישנים, קצב ממוצע.
 */
export function simulate(model, plan = null) {
  const res = new Map();
  for (const t of model.targets) {
    res.set(t.key, {
      key: t.key, name: t.name, kind: t.kind, start: t.start, oldStart: t.oldStart, intakeWeek: t.intakeWeek,
      queue: t.queue.map(m => ({ ...m })), remaining: t.start, processed: 0, emptyDay: t.start === 0 ? model.start : null,
      oldDoneDay: t.oldStart === 0 ? model.start : null, points: [{ day: model.start, remaining: t.start }], capSum: 0, days: 0, people: 0,
    });
  }
  const perWeekDays = model.workDays.length || 5;
  const daily = new Map(); // day -> key -> {cap, people}
  model.horizon.forEach((day, i) => {
    const caps = {};
    for (const e of model.emps) {
      const w = workingWeight(model, e, day);
      if (!w) continue;
      const k = assignmentOf(model, plan, e, day);
      if (!res.has(k)) continue;
      const c = (caps[k] ||= { cap: 0, people: 0 });
      c.cap += w * e.arrival * e.rateFor(k);
      c.people += w;
    }
    daily.set(day, caps);
    for (const r of res.values()) {
      const cap = caps[r.key]?.cap || 0;
      r.capSum += cap; r.days++; r.people += caps[r.key]?.people || 0;
      // כניסה חדשה נכנסת לסוף התור
      const inc = r.intakeWeek / perWeekDays;
      if (inc > 0) { const ym = day.slice(0, 7); const last = r.queue[r.queue.length - 1]; if (last && last.ym === ym) last.n += inc; else r.queue.push({ ym, n: inc }); }
      let left = cap;
      while (left > 0 && r.queue.length) {
        const x = Math.min(left, r.queue[0].n);
        r.queue[0].n -= x; left -= x; r.processed += x;
        if (r.queue[0].n <= 1e-6) r.queue.shift();
      }
      r.remaining = r.queue.reduce((a, m) => a + m.n, 0);
      if (r.emptyDay === null && r.remaining < 0.5) r.emptyDay = day;
      if (r.oldDoneDay === null && r.processed >= r.oldStart - 0.5) r.oldDoneDay = day;
    }
    const next = model.horizon[i + 1];
    if (!next || weekStart(next) !== weekStart(day)) for (const r of res.values()) r.points.push({ day, remaining: Math.round(r.remaining) });
  });
  for (const r of res.values()) {
    r.remaining = Math.round(r.remaining);
    r.perWeek = r.days ? Math.round(r.capSum / r.days * perWeekDays) : 0;
    r.avgPeople = r.days ? Math.round(r.people / r.days * 10) / 10 : 0;
    r.estimated = model.knownUntil && r.emptyDay && r.emptyDay > model.knownUntil;
  }
  return { byKey: res, daily };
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
