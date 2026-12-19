// לוגיקה טהורה (בלי DOM ובלי אחסון), כדי שגם הפריסה לטלפון וגם הפריסה למחשב ישתמשו בה ושאפשר יהיה לבדוק אותה.

export const DAY = 86400000;

export function todayStr(d = new Date()) {
  const z = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${z(d.getMonth() + 1)}-${z(d.getDate())}`;
}
export function parseDay(s) { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); }
export function monthStr(d) { return todayStr(d).slice(0, 7); }
export function addMonths(ym, n) {
  const [y, m] = ym.split('-').map(Number);
  const d = new Date(y, m - 1 + n, 1);
  return monthStr(d);
}

const HEB_MONTHS = ['ינואר', 'פברואר', 'מרץ', 'אפריל', 'מאי', 'יוני', 'יולי', 'אוגוסט', 'ספטמבר', 'אוקטובר', 'נובמבר', 'דצמבר'];
export function monthLabel(ym, short = false) {
  const [y, m] = ym.split('-').map(Number);
  const name = HEB_MONTHS[m - 1];
  return short ? `${name.slice(0, 3)}׳ ${String(y).slice(2)}` : `${name} ${y}`;
}
export function dayLabel(s) {
  const d = parseDay(s);
  return `${d.getDate()}.${d.getMonth() + 1}.${String(d.getFullYear()).slice(2)}`;
}

/** גיל ממוצע משוער של דוחות מחודש כניסה ym: לפי אמצע החלק של החודש שכבר עבר עד refDay. */
export function monthMidAge(ym, refDay) {
  const start = monthAgeDays(ym, refDay);
  const [y, m] = ym.split('-').map(Number);
  const len = new Date(y, m, 0).getDate();
  const end = Math.max(0, start - len);
  return Math.round((start + end) / 2);
}

/** גיל בימים של דוח שנכנס בחודש ym, לפי תחילת החודש (הערכה שמרנית: הגיל המקסימלי). */
export function monthAgeDays(ym, refDay) {
  const [y, m] = ym.split('-').map(Number);
  return Math.max(0, Math.round((parseDay(refDay) - new Date(y, m - 1, 1)) / DAY));
}

export function backlogKey(kind, officeId) { return `${kind}|${officeId ?? 'all'}`; }
export function backlogId(kind, officeId, date) { return `${backlogKey(kind, officeId)}|${date}`; }

/** מקבץ צילומי מצב לפי (סוג, משרד) וממיין מהחדש לישן. */
export function groupSnapshots(backlog) {
  const g = new Map();
  for (const r of backlog) {
    if (r.deleted) continue;
    const k = backlogKey(r.kind, r.office_id);
    if (!g.has(k)) g.set(k, []);
    g.get(k).push(r);
  }
  for (const list of g.values()) list.sort((a, b) => b.date.localeCompare(a.date));
  return g;
}

/**
 * הסף של יעד מסוים: th הוא {orange, red, by: {<מזהה משרד>|'inquiries': {orange, red}}}.
 * יעד בלי סף משלו מקבל את ברירת המחדל.
 */
export function thFor(th, key) {
  const o = th?.by?.[key];
  return o && o.orange > 0 && o.red > o.orange ? { orange: Number(o.orange), red: Number(o.red), own: true } : { orange: th.orange, red: th.red, own: false };
}

export function levelFor(ageDays, th) {
  if (ageDays > th.red) return 'red';
  if (ageDays > th.orange) return 'orange';
  return 'green';
}

/**
 * סיכום של צילום מצב אחד.
 * עדיפות = סכום, על כל חודש שעבר את הסף הכתום, של כמות × גיל בחודשים.
 * כך 100 דוחות בני 4 חודשים שווים 400 נקודות, ו-100 דוחות בני חודשיים (מתחת לסף) שווים 0.
 */
/** דוחות לפי חודש כניסה: במאגר (months) + בטיפול (treat). */
export function snapMonths(snap) {
  const out = {};
  for (const src of [snap?.months, snap?.treat]) for (const [ym, n] of Object.entries(src || {})) if (Number(n) > 0) out[ym] = (out[ym] || 0) + Number(n);
  return out;
}
const sumOf = o => Object.values(o || {}).reduce((a, b) => a + (Number(b) || 0), 0);
export function snapTotal(snap) { return sumOf(snap?.months) + sumOf(snap?.treat); }

export function summarize(snap, th) {
  const empty = { total: 0, pool: 0, treat: 0, oldestMonth: null, oldestAge: 0, avgAge: 0, overOrange: 0, overRed: 0, level: 'green', score: 0, months: [] };
  if (!snap) return empty;
  const ref = snap.date;
  const months = Object.entries(snapMonths(snap))
    .filter(([, n]) => Number(n) > 0)
    .map(([ym, n]) => ({ ym, n: Number(n), age: monthAgeDays(ym, ref) }))
    .sort((a, b) => a.ym.localeCompare(b.ym));
  if (!months.length) return empty;
  let total = 0, overOrange = 0, overRed = 0, score = 0, ageSum = 0;
  for (const m of months) {
    total += m.n;
    ageSum += m.n * monthMidAge(m.ym, ref);
    if (m.age > th.orange) { overOrange += m.n; score += m.n * (m.age / 30); }
    if (m.age > th.red) overRed += m.n;
  }
  const oldest = months[0];
  return {
    total, pool: sumOf(snap.months), treat: sumOf(snap.treat), oldestMonth: oldest.ym, oldestAge: oldest.age, avgAge: Math.round(ageSum / total), overOrange, overRed,
    level: levelFor(oldest.age, th), score: Math.round(score), months,
  };
}

/**
 * שורות למסך העומס: לכל משרד פעיל ולפניות, הצילום האחרון, הקודם, והשינוי.
 * ממוין לפי עדיפות (הגבוהה קודם).
 */
export function loadRows(offices, backlog, th) {
  const g = groupSnapshots(backlog);
  const targets = [
    ...offices.filter(o => o.active && !o.deleted).map(o => ({ kind: 'reports', office: o, name: o.name })),
    { kind: 'inquiries', office: null, name: 'פניות' },
  ];
  const rows = targets.map(t => {
    const list = g.get(backlogKey(t.kind, t.office?.id ?? null)) || [];
    const cur = list[0] || null, prev = list[1] || null;
    const tt = thFor(th, t.office?.id ?? 'inquiries');
    const s = summarize(cur, tt), p = prev ? summarize(prev, tt) : null;
    return {
      ...t, th: tt, cur, prev, ...s,
      delta: p ? s.total - p.total : null,
      prevDate: prev?.date ?? null,
    };
  });
  rows.sort((a, b) => b.score - a.score || b.oldestAge - a.oldestAge || b.total - a.total);
  return rows;
}

/** הסבר קצר במילים למדד העדיפות. */
export function explainRow(r, th) {
  th = r.th || th;
  if (!r.cur) return 'עוד לא הוזן עומס';
  if (!r.total) return 'אין ממתינים';
  const parts = [];
  if (r.overRed) parts.push(`${r.overRed} מעל ${th.red} יום`);
  if (r.overOrange - r.overRed) parts.push(`${r.overOrange - r.overRed} בין ${th.orange} ל-${th.red} יום`);
  if (!parts.length) parts.push(`הכול מתחת ל-${th.orange} יום`);
  return parts.join(' · ');
}

/** החודשים שיוצגו כעמודות בטבלת ההזנה: מהישן ביותר שיש בו ממתינים ועד החודש הנוכחי. */
export function monthColumns(backlog, refDay, minMonths = 4) {
  const cur = refDay.slice(0, 7);
  let first = addMonths(cur, -(minMonths - 1));
  const g = groupSnapshots(backlog);
  for (const list of g.values()) {
    const snap = list[0];
    for (const [ym, n] of Object.entries(snapMonths(snap))) if (Number(n) > 0 && ym < first) first = ym;
  }
  const out = [];
  for (let ym = first; ym <= cur; ym = addMonths(ym, 1)) out.push(ym);
  return out;
}

/* ---------- גיבוי ומיזוג ---------- */

/**
 * מתכנן מיזוג של קובץ גיבוי אל הנתונים המקומיים, רשומה-רשומה, לפי updated_at.
 * מחזיר מה יתווסף, מה יעודכן, ומה נשאר כי המקומי חדש יותר. לא נוגע באחסון.
 */
export function planMerge(local, incoming, stores) {
  const plan = { add: [], update: [], keepLocal: [], same: 0 };
  for (const s of stores) {
    if (s === 'site_snapshot') continue; // נתוני האתר: לפי תאריך ייבוא, ראו למטה
    const loc = new Map((local[s] || []).map(r => [r.id, r]));
    for (const r of incoming[s] || []) {
      const l = loc.get(r.id);
      if (!l) plan.add.push({ store: s, rec: r });
      else if ((r.updated_at || '') > (l.updated_at || '')) plan.update.push({ store: s, rec: r, old: l });
      else if ((r.updated_at || '') < (l.updated_at || '')) plan.keepLocal.push({ store: s, rec: l });
      else plan.same++;
    }
  }
  const ls = (local.site_snapshot || [])[0], is = (incoming.site_snapshot || [])[0];
  if (is && (!ls || (is.imported_at || '') > (ls.imported_at || ''))) plan.update.push({ store: 'site_snapshot', rec: is, old: ls || null });
  return plan;
}

export const STORE_LABELS = {
  offices: 'משרדים', backlog: 'צילומי עומס', intake: 'הערכות כניסה', office_skills: 'מיפוי משרד↔נושא', emp_prefs: 'הגדרות עובדים', output_import: 'תפוקה מאקסל',
  site_snapshot: 'נתוני אתר', plans: 'תוכניות', settings: 'הגדרות', activity: 'יומן פעולות', emp_hours: 'שעות עבודה', tasks: 'משימות', task_log: 'עדכוני משימות',
};

export function describeMerge(plan) {
  const count = list => {
    const m = {};
    for (const x of list) m[x.store] = (m[x.store] || 0) + 1;
    return Object.entries(m).map(([s, n]) => `${STORE_LABELS[s] || s}: ${n}`).join(', ');
  };
  return {
    add: count(plan.add), update: count(plan.update), keepLocal: count(plan.keepLocal),
    nAdd: plan.add.length, nUpdate: plan.update.length, nKeep: plan.keepLocal.length, nSame: plan.same,
  };
}

export function daysSince(iso, now = new Date()) {
  if (!iso) return null;
  return Math.floor((now - new Date(iso)) / DAY);
}

/**
 * היסטוריית עדכונים של משרד (או פניות): רק תאריכים שבהם המספרים השתנו מהעדכון הקודם,
 * מהחדש לישן, עם סיכום ושינוי בסה״כ לעומת העדכון הקודם.
 */
export function officeHistory(backlog, kind, officeId, th) {
  const list = (groupSnapshots(backlog).get(backlogKey(kind, officeId)) || []).slice().reverse();
  const sig = s => JSON.stringify([Object.entries(s.months || {}).filter(([, n]) => Number(n) > 0).sort(), Object.entries(s.treat || {}).filter(([, n]) => Number(n) > 0).sort()]);
  const out = [];
  let prevSig = null, prev = null;
  for (const snap of list) {
    const g = sig(snap);
    if (g === prevSig) continue;
    const s = summarize(snap, th);
    out.push({ snap, date: snap.date, ...s, delta: prev ? s.total - prev.total : null });
    prevSig = g; prev = s;
  }
  return out.reverse();
}

/** ימי עבודה בטווח (from, to] — לא כולל את יום ההתחלה, כולל את יום הסיום. */
export function workdaysIn(from, to, workDays = [0, 1, 2, 3, 4]) {
  let n = 0;
  const d = parseDay(from);
  for (let g = 0; g < 2000; g++) {
    d.setDate(d.getDate() + 1);
    if (todayStr(d) > to) break;
    if (workDays.includes(d.getDay())) n++;
  }
  return n;
}

/**
 * כמה נכנס וכמה טופל בין כל שני עדכוני עומס רצופים של כל משרד (ושל הפניות).
 * outputOf(key, from, to): כמה טופל לפי התפוקה שנטענה (ימים from < day <= to), או null אם אין תפוקה לתקופה.
 * עם תפוקה: טופלו = התפוקה, נכנסו = טופלו + השינוי במלאי.
 * בלי תפוקה: הערכה מהמלאי בלבד — ירידות בחודשי כניסה = טופלו, עליות = נכנסו (שניהם „לפחות", כי
 * תיקים שנכנסו וטופלו באותו חודש כניסה מקזזים זה את זה).
 * מעבר ממאגר לטיפול לא משנה את סך החודש ולכן לא נספר.
 */
export function progressIntervals(backlog, outputOf = null) {
  const out = [];
  for (const [key, list] of groupSnapshots(backlog)) {
    const asc = list.slice().reverse();
    for (let i = 1; i < asc.length; i++) {
      const a = snapMonths(asc[i - 1]), b = snapMonths(asc[i]);
      let low = 0, lowAdded = 0;
      for (const ym of new Set([...Object.keys(a), ...Object.keys(b)])) {
        const d = (b[ym] || 0) - (a[ym] || 0);
        if (d < 0) low -= d; else lowAdded += d;
      }
      const from = asc[i - 1].date, to = asc[i].date;
      const stock = lowAdded - low;
      const q = outputOf ? outputOf(key, from, to) : null;
      const src = q == null ? 'stock' : 'output';
      const done = q == null ? low : Math.max(q, low);
      out.push({ key, kind: asc[i].kind, office_id: asc[i].office_id, from, to, done, added: done + stock, stock, src, low });
    }
  }
  return out;
}

/** סיכום ביצוע מתאריך since (עדכונים שהסתיימו אחריו): לפי משרד ולפי תאריך עדכון. */
export function progressSummary(intervals, since, workDays, until = null) {
  const iv = intervals.filter(x => (!since || x.to > since) && (!until || x.from < until));
  const byKey = new Map(), byDate = new Map();
  for (const x of iv) {
    const k = byKey.get(x.key) || { key: x.key, kind: x.kind, office_id: x.office_id, done: 0, added: 0, stock: 0, est: false, from: x.from, to: x.to };
    k.done += x.done; k.added += x.added; k.stock += x.stock; if (x.src === 'stock') k.est = true; if (x.from < k.from) k.from = x.from; if (x.to > k.to) k.to = x.to;
    byKey.set(x.key, k);
    const d = byDate.get(x.to) || { to: x.to, from: x.from, rep: 0, repAdded: 0, inq: 0, inqAdded: 0, est: false, items: [] };
    if (x.src === 'stock') d.est = true;
    if (x.from < d.from) d.from = x.from;
    if (x.kind === 'inquiries') { d.inq += x.done; d.inqAdded += x.added; } else { d.rep += x.done; d.repAdded += x.added; }
    d.items.push(x);
    byDate.set(x.to, d);
  }
  for (const k of byKey.values()) { k.wd = workdaysIn(k.from, k.to, workDays); k.perDay = k.wd ? k.done / k.wd : null; }
  for (const d of byDate.values()) { d.wd = workdaysIn(d.from, d.to, workDays); }
  const dates = [...byDate.values()].sort((a, b) => b.to.localeCompare(a.to));
  const from = iv.length ? iv.reduce((m, x) => (x.from < m ? x.from : m), iv[0].from) : null;
  const to = iv.length ? iv.reduce((m, x) => (x.to > m ? x.to : m), iv[0].to) : null;
  const tot = kind => { const ks = [...byKey.values()].filter(k => (kind === 'inquiries') === (k.kind === 'inquiries')); return { done: ks.reduce((a, k) => a + k.done, 0), added: ks.reduce((a, k) => a + k.added, 0), stock: ks.reduce((a, k) => a + k.stock, 0), est: ks.some(k => k.est) }; };
  const wd = from ? workdaysIn(from, to, workDays) : 0;
  return { byKey, dates, from, to, wd, reports: tot('reports'), inquiries: tot('inquiries') };
}

/** תפוקה לפי משרד ויום מנתוני האתר: מפתח backlogKey → [[day, qty], ...]; ועד איזה יום הנתונים מלאים. */
export function outputIndex(siteData, offices) {
  if (!siteData) return null;
  const bySite = new Map(offices.filter(o => o.site_id != null).map(o => [Number(o.site_id), o.id]));
  const m = new Map();
  const linked = new Set([backlogKey('inquiries', null), ...[...bySite.values()].map(id => backlogKey('reports', id))]);
  for (const [day, , kind, city, qty] of siteData.tasks || []) {
    if (qty == null || (kind !== 'reports' && kind !== 'inquiries')) continue;
    const oid = kind === 'inquiries' ? null : bySite.get(Number(city));
    if (kind === 'reports' && !oid) continue;
    const k = backlogKey(kind, oid);
    if (!m.has(k)) m.set(k, new Map());
    const dm = m.get(k); dm.set(day, (dm.get(day) || 0) + Number(qty));
  }
  const from = siteData.range?.from || null;
  const until = (siteData.today || siteData.generated_at || '').slice(0, 10) || null;
  return {
    from, until,
    outputOf(key, a, b) {
      if (!linked.has(key) || !from || !until || a < addDaysStr(from, -1) || b > until) return null;
      const dm = m.get(key); if (!dm) return 0;
      let n = 0; for (const [day, q] of dm) if (day > a && day <= b) n += q;
      return n;
    },
  };
}
export function addDaysStr(s, n) { const d = parseDay(s); d.setDate(d.getDate() + n); return todayStr(d); }

/**
 * מה עשה כל עובד בתקופה (since < day <= until), מנתוני התפוקה.
 * מחזיר שורה לכל עובד: דוחות, פניות, ימים, ממוצעים ליום, פירוט לפי משרד ולפי שבוע.
 */
export function employeeWork(siteData, offices, since, until) {
  if (!siteData) return [];
  const bySite = new Map(offices.filter(o => o.site_id != null).map(o => [Number(o.site_id), o]));
  const cityName = new Map((siteData.cities || []).map(c => [Number(c.id), c.name]));
  const typeName = new Map((siteData.task_types || []).map(t => [t.id, t.name]));
  const names = new Map((siteData.employees || []).map(e => [e.id, e.name]));
  const W = new Map();
  for (const [day, e, kind, city, qty, type] of siteData.tasks || []) {
    if ((since && day <= since) || (until && day > until)) continue;
    if (!W.has(e)) W.set(e, { emp: e, name: names.get(e) || ('עובד ' + e), reports: 0, inquiries: 0, days: new Set(), repDays: new Set(), inqDays: new Set(), byOffice: new Map(), other: new Map(), weeks: new Map() });
    const w = W.get(e);
    w.days.add(day);
    const wk = weekStart(day);
    if (!w.weeks.has(wk)) w.weeks.set(wk, { week: wk, reports: 0, inquiries: 0, days: new Set() });
    const ww = w.weeks.get(wk); ww.days.add(day);
    const q = Number(qty) || 0;
    if (kind === 'reports') {
      w.reports += q; w.repDays.add(day); ww.reports += q;
      const o = bySite.get(Number(city));
      const k = o ? o.id : 'site-' + city;
      const cur = w.byOffice.get(k) || { name: o?.name || cityName.get(Number(city)) || 'משרד לא ידוע', qty: 0, days: new Set() };
      cur.qty += q; cur.days.add(day); w.byOffice.set(k, cur);
    } else if (kind === 'inquiries') {
      w.inquiries += q; w.inqDays.add(day); ww.inquiries += q;
    } else {
      const n = typeName.get(type) || 'פעילות אחרת';
      w.other.set(n, (w.other.get(n) || 0) + 1);
    }
  }
  const r1 = x => Math.round(x * 10) / 10;
  return [...W.values()].map(w => ({
    emp: w.emp, name: w.name, reports: w.reports, inquiries: w.inquiries, days: w.days.size,
    repDays: w.repDays.size, inqDays: w.inqDays.size,
    // דוחות ופניות יחד („יחידות"): הקצב אמור להיות שווה, אז סופרים אותם כאחד
    units: w.reports + w.inquiries, unitDays: new Set([...w.repDays, ...w.inqDays]).size,
    perDay: (w.repDays.size || w.inqDays.size) ? r1((w.reports + w.inquiries) / new Set([...w.repDays, ...w.inqDays]).size) : null,
    repPerDay: w.repDays.size ? r1(w.reports / w.repDays.size) : null,
    inqPerDay: w.inqDays.size ? r1(w.inquiries / w.inqDays.size) : null,
    byOffice: [...w.byOffice.values()].map(o => ({ name: o.name, qty: o.qty, days: o.days.size, perDay: r1(o.qty / o.days.size) })).sort((a, b) => b.qty - a.qty),
    other: [...w.other].map(([name, days]) => ({ name, days })),
    weeks: [...w.weeks.values()].map(x => ({ week: x.week, reports: x.reports, inquiries: x.inquiries, days: x.days.size })).sort((a, b) => b.week.localeCompare(a.week)),
  })).sort((a, b) => (b.reports + b.inquiries) - (a.reports + a.inquiries));
}

/** יום ראשון של השבוע שבו נמצא day. */
export function weekStart(day) { const d = parseDay(day); d.setDate(d.getDate() - d.getDay()); return todayStr(d); }

/**
 * המשרד לאורך זמן: צילום הבסיס (האחרון עד since, או הראשון אחריו) ועד העכשווי,
 * כל צילום עם ממתינים, המתנה ממוצעת, הישן ביותר וישנים.
 */
export function officeTimeline(backlog, kind, officeId, th, since, until = null) {
  let hist = officeHistory(backlog, kind, officeId, th).slice().reverse(); // מהישן לחדש
  if (until) hist = hist.filter(h => h.date <= until);
  if (!hist.length) return null;
  let start = 0;
  if (since) { const i = hist.findLastIndex(h => h.date <= since); start = i >= 0 ? i : 0; }
  const series = hist.slice(start);
  return { first: series[0], last: series[series.length - 1], series: series.slice().reverse() };
}

/* ---------- דחיפות לפי הנתונים ---------- */

/**
 * ספים מהנתונים: התפלגות הגיל של כל הדוחות בכל המשרדים (העדכון האחרון של כל משרד).
 * אדום = 20% הוותיקים ביותר במחלקה; כתום = הוותיקים מהחציון. הגיל לפי תחילת חודש הכניסה.
 * מחזיר גם את ההמתנה הממוצעת במחלקה. בלי מספיק נתונים: null.
 */
export function autoThresholds(backlog, offices, { redShare = 0.2, orangeShare = 0.5, floor = 7 } = {}) {
  const g = groupSnapshots(backlog);
  const items = []; // [age, n]
  let n = 0, ageSum = 0;
  for (const o of offices.filter(o => o.active && !o.deleted)) {
    const snap = (g.get(backlogKey('reports', o.id)) || [])[0];
    if (!snap) continue;
    for (const [ym, c] of Object.entries(snapMonths(snap))) {
      items.push([monthAgeDays(ym, snap.date), c]);
      n += c; ageSum += c * monthMidAge(ym, snap.date);
    }
  }
  if (!n) return null;
  items.sort((a, b) => b[0] - a[0]); // מהוותיק לחדש
  // הנתונים לפי חודש כניסה, אז הגבול נקבע בין חודשים: הגבול שבו החלק הוותיק הכי קרוב לחלק המבוקש.
  // הסף = הגיל של החודש הראשון שמתחת לגבול (levelFor בודק "גדול מ").
  const merged = [];
  for (const [age, c] of items) { const last = merged[merged.length - 1]; if (last && last[0] === age) last[1] += c; else merged.push([age, c]); }
  const cut = share => {
    let acc = 0, best = null;
    for (let i = 0; i < merged.length; i++) {
      acc += merged[i][1];
      const d = Math.abs(acc / n - share);
      if (!best || d < best.d) best = { d, th: i + 1 < merged.length ? merged[i + 1][0] : 0 };
    }
    return best.th;
  };
  const red = Math.max(floor, cut(redShare));
  const orange = Math.min(red - 1, Math.max(floor - 1, cut(orangeShare)));
  return { orange: Math.max(1, orange), red, deptAvg: Math.round(ageSum / n), total: n };
}

/**
 * דחיפות משרד לפי שלושה דברים: דוחות ותיקים (מול כל המחלקה), המתנה ממוצעת מול שאר המשרדים, ומגמה.
 * row: שורה מ-loadRows (עם th = הספים מהנתונים). prevSnaps: הצילומים של המשרד מהחדש לישן.
 */
export function officeUrgency(row, deptAvg, prevSnaps = []) {
  if (!row.cur || !row.total) return { level: 'none', score: 0, reasons: [], avg: 0, rel: null, trend: null };
  const s = summarize(row.cur, row.th);
  const avg = s.avgAge;
  const rel = deptAvg ? avg / deptAvg : 1;
  // מגמה: שינוי בהמתנה הממוצעת לשבוע, מול העדכון שהיה לפני 5 ימים לפחות (עד 45 יום אחורה)
  let trend = null, since = null;
  for (const p of prevSnaps.slice(1)) {
    const days = (parseDay(row.cur.date) - parseDay(p.date)) / DAY;
    if (days < 5) continue;
    if (days > 45) break;
    trend = (avg - summarize(p, row.th).avgAge) / days * 7; since = p.date;
    break;
  }
  const red = s.overRed, orange = s.overOrange - s.overRed;
  const base = red * 2 + orange;
  const tf = trend == null ? 1 : 1 + Math.max(-0.5, Math.min(1, trend / 7));
  const score = Math.round(base * rel * tf);
  const up = trend != null && trend >= 1, down = trend != null && trend <= -1;
  let level;
  if ((red > 0 && (rel >= 1 || up)) || rel >= 1.3 || (up && rel >= 1 && orange > 0)) level = 'red';
  else if (!s.overOrange && rel < 1 && !up) level = 'green';
  else level = 'orange';
  const reasons = [];
  if (red) reasons.push(`${red} מה-20% הוותיקים במחלקה`);
  if (orange) reasons.push(`${orange} ותיקים מהחציון`);
  reasons.push(`המתנה ממוצעת ${avg} יום (${rel >= 1.05 ? `פי ${(Math.round(rel * 10) / 10)} מהממוצע` : rel <= 0.95 ? 'מתחת לממוצע' : 'כמו הממוצע'} במחלקה, ${deptAvg})`);
  if (up) reasons.push(`ההמתנה עולה: +${Math.round(trend)} יום לשבוע`);
  else if (down) reasons.push(`ההמתנה יורדת: ${Math.round(trend)} יום לשבוע`);
  return { level, score, reasons, avg, rel, trend, trendSince: since };
}

/* ---------- תפוקת עובדים: תקופה ומגמה ---------- */

/**
 * תקופה לתצוגה: { since (לא כולל), until (כולל), from (כולל) }.
 * p: { mode: 'days', days } | { mode: 'month', ym } | { mode: 'range', from, to }.
 */
export function periodRange(p, today = todayStr()) {
  if (p.mode === 'month' && p.ym) {
    const first = p.ym + '-01';
    const [y, m] = p.ym.split('-').map(Number);
    const last = todayStr(new Date(y, m, 0));
    return { since: addDaysStr(first, -1), from: first, until: last < today ? last : today };
  }
  if (p.mode === 'range' && (p.from || p.to)) {
    const to = p.to && p.to < today ? p.to : today;
    return { since: p.from ? addDaysStr(p.from, -1) : null, from: p.from || null, until: to };
  }
  if (!p.days) return { since: null, from: null, until: today };
  const d = parseDay(today); d.setDate(d.getDate() - p.days);
  const since = todayStr(d);
  return { since, from: addDaysStr(since, 1), until: today };
}

/** ממוצע המחלקה ליום: סך כל הדוחות / סך ימי הדוחות של כל העובדים (וכך לפניות). */
export function deptPerDay(rows) {
  const r = rows.reduce((a, e) => ({ rep: a.rep + e.reports, repD: a.repD + e.repDays, inq: a.inq + e.inquiries, inqD: a.inqD + e.inqDays, u: a.u + (e.units || 0), uD: a.uD + (e.unitDays || 0) }), { rep: 0, repD: 0, inq: 0, inqD: 0, u: 0, uD: 0 });
  const r1 = x => Math.round(x * 10) / 10;
  return { rep: r.repD ? r1(r.rep / r.repD) : null, inq: r.inqD ? r1(r.inq / r.inqD) : null, all: r.uD ? r1(r.u / r.uD) : null };
}

/**
 * מגמה: התקופה [from, until] מחולקת לשבועות (עד 62 יום) או לחודשים, עד 12 האחרונים.
 * לכל חלק: ממוצע המחלקה ליום, ולכל עובד מ-ids: דוחות/פניות, ימים וממוצע ליום.
 */
export function employeeTrend(siteData, offices, from, until, ids) {
  if (!siteData || !from || !until || from > until) return null;
  const span = (parseDay(until) - parseDay(from)) / 864e5 + 1;
  const unit = span <= 62 ? 'week' : 'month';
  const buckets = [];
  let cur = unit === 'week' ? weekStart(from) : from.slice(0, 7) + '-01';
  while (cur <= until) {
    let next;
    if (unit === 'week') next = addDaysStr(cur, 7);
    else { const [y, m] = cur.split('-').map(Number); next = todayStr(new Date(y, m, 1)); }
    const bFrom = cur < from ? from : cur, bLast = addDaysStr(next, -1), bUntil = bLast > until ? until : bLast;
    buckets.push({ key: cur, from: bFrom, until: bUntil, partial: bFrom !== cur || bUntil !== bLast });
    cur = next;
  }
  const want = new Set(ids.map(String));
  const out = buckets.slice(-12).map(b => {
    const rows = employeeWork(siteData, offices, addDaysStr(b.from, -1), b.until);
    const by = new Map(rows.filter(r => want.has(String(r.emp))).map(r => [String(r.emp), r]));
    return { ...b, dept: deptPerDay(rows), by };
  });
  return { unit, buckets: out };
}

/* ---------- שעות עבודה בפועל (מוזנות ידנית, לעובד ולחודש) ---------- */

/**
 * תפוקה לשעה בתקופה (since < day <= until). hours: [{ emp, ym, hours }].
 * השעות של חודש מתחלקות בין ימי העבודה של העובד באותו חודש (ימים עם תפוקה כלשהי),
 * ויום שבו היו כמה סוגי עבודה מתחלק ביניהם שווה בשווה. חודש בלי שעות לא נכנס לחישוב (ומדווח ב-missing).
 * מחזיר Map emp → { hours, repHours, inqHours, reports, inquiries, repPerHour, inqPerHour, missing: [ym] }.
 */
export function employeeHourly(siteData, hours, since, until) {
  const out = new Map();
  if (!siteData) return out;
  const H = new Map((hours || []).filter(h => h.hours > 0 && !h.deleted).map(h => [String(h.emp) + '|' + h.ym, Number(h.hours)]));
  const fromYm = since ? addDaysStr(since, 1).slice(0, 7) : null, toYm = until ? until.slice(0, 7) : null;
  const M = new Map(); // emp|ym → { days: Map day → Set kinds, qty: {reports, inquiries} בתקופה, inDays: Set }
  for (const [day, e, kind, , qty] of siteData.tasks || []) {
    const ym = day.slice(0, 7);
    if ((fromYm && ym < fromYm) || (toYm && ym > toYm)) continue;
    const key = String(e) + '|' + ym;
    if (!M.has(key)) M.set(key, { emp: String(e), ym, days: new Map(), qty: { reports: 0, inquiries: 0 }, inDays: new Set() });
    const m = M.get(key);
    if (!m.days.has(day)) m.days.set(day, new Set());
    m.days.get(day).add(kind === 'reports' || kind === 'inquiries' ? kind : 'other');
    if ((!since || day > since) && (!until || day <= until)) {
      m.inDays.add(day);
      if (kind === 'reports' || kind === 'inquiries') m.qty[kind] += Number(qty) || 0;
    }
  }
  for (const m of M.values()) {
    if (!m.inDays.size) continue;
    const o = out.get(m.emp) || { hours: 0, workHours: 0, repHours: 0, inqHours: 0, reports: 0, inquiries: 0, missing: [] };
    const h = H.get(m.emp + '|' + m.ym);
    if (h == null) { if (m.qty.reports || m.qty.inquiries) o.missing.push(m.ym); out.set(m.emp, o); continue; }
    const perDay = h / m.days.size;
    for (const d of m.inDays) {
      const ks = m.days.get(d);
      o.hours += perDay;
      if (ks.has('reports') || ks.has('inquiries')) o.workHours += perDay; // יום עם דוחות/פניות נספר כולו
      if (ks.has('reports')) o.repHours += perDay / ks.size;
      if (ks.has('inquiries')) o.inqHours += perDay / ks.size;
    }
    o.reports += m.qty.reports; o.inquiries += m.qty.inquiries;
    out.set(m.emp, o);
  }
  const r2 = x => Math.round(x * 100) / 100;
  for (const o of out.values()) {
    o.repPerHour = o.repHours ? r2(o.reports / o.repHours) : null;
    o.inqPerHour = o.inqHours ? r2(o.inquiries / o.inqHours) : null;
    o.units = o.reports + o.inquiries;
    o.perHour = o.workHours ? r2(o.units / o.workHours) : null;
    o.missing.sort();
  }
  return out;
}

/** ממוצע המחלקה לשעה: רק מעובדים וחודשים שהוזנו להם שעות. */
export function deptPerHour(hourly) {
  let rep = 0, repH = 0, inq = 0, inqH = 0, u = 0, uH = 0;
  for (const o of hourly.values()) { if (o.repHours) { rep += o.reports; repH += o.repHours; } if (o.inqHours) { inq += o.inquiries; inqH += o.inqHours; } if (o.workHours) { u += o.units; uH += o.workHours; } }
  const r2 = x => Math.round(x * 100) / 100;
  return { rep: repH ? r2(rep / repH) : null, inq: inqH ? r2(inq / inqH) : null, all: uH ? r2(u / uH) : null };
}
