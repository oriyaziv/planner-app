// ייצוא תפוקת העובדים לאקסל: סיכום חודשי, עובדים, עובד × חודש, משרד × חודש, שעות, פירוט יומי.
// הכול מחושב מהנתונים שבמכשיר (קובץ האתר + אקסלים שנטענו + שעות שהוזנו).
import * as L from './logic.js';
import { isFormer } from './site.js';
import { STYLE as S, colName } from './xlsx-write.js';

const KIND = { reports: 'דוחות', inquiries: 'פניות', custom: 'משימה', manager: 'משימת מנהל' };
const r1 = x => Math.round(x * 10) / 10;
const r2 = x => Math.round(x * 100) / 100;
const WORK = k => k === 'reports' || k === 'inquiries';

/**
 * opts: { siteData, offices, hours, since, until, ids (Set של מזהי עובדים, ריק = כולם), periodLabel, today }
 * מחזיר מערך גיליונות ל-writeXlsx, או null אם אין תפוקה בתקופה.
 */
export function buildOutputSheets({ siteData, offices = [], hours = [], since = null, until, ids = new Set(), periodLabel = '', today = L.todayStr() }) {
  if (!siteData) return null;
  const want = e => !ids.size || ids.has(String(e));
  const tasks = (siteData.tasks || []).filter(([day, e]) => (!since || day > since) && (!until || day <= until) && want(e))
    .sort((a, b) => a[0].localeCompare(b[0]) || String(a[1]).localeCompare(String(b[1])));
  if (!tasks.length) return null;
  const names = new Map((siteData.employees || []).map(e => [String(e.id), e.name]));
  const nameOf = e => names.get(String(e)) || 'עובד ' + e;
  const bySite = new Map(offices.filter(o => o.site_id != null).map(o => [Number(o.site_id), o.name]));
  const cities = new Map((siteData.cities || []).map(c => [Number(c.id), c.name]));
  const officeOf = c => c == null || c === '' ? '' : bySite.get(Number(c)) || cities.get(Number(c)) || 'משרד ' + c;
  const typeName = new Map((siteData.task_types || []).map(t => [t.id, t.name]));
  const status = e => isFormer(e) ? 'עזב/ה' : 'פעיל/ה';

  const months = [...new Set(tasks.map(t => t[0].slice(0, 7)))].sort();
  const first = tasks[0][0], last = tasks[tasks.length - 1][0];
  const hrs = (hours || []).filter(h => !h.deleted && h.hours > 0 && want(h.emp));

  /* ---- חודשים ---- */
  const mon = new Map(months.map(m => [m, { rep: 0, inq: 0, days: new Set(), emps: new Set(), ed: new Set() }]));
  const E = new Map();
  const O = new Map();
  for (const [day, e, kind, city, qty] of tasks) {
    const m = mon.get(day.slice(0, 7)), q = Number(qty) || 0, k = String(e);
    if (!E.has(k)) E.set(k, { emp: k, rep: 0, inq: 0, days: new Set(), first: day, last: day, m: new Map() });
    const w = E.get(k); w.last = day;
    if (!WORK(kind)) continue;
    m[kind === 'reports' ? 'rep' : 'inq'] += q; m.days.add(day); m.emps.add(k); m.ed.add(k + '|' + day);
    w[kind === 'reports' ? 'rep' : 'inq'] += q; w.days.add(day); w.m.set(day.slice(0, 7), (w.m.get(day.slice(0, 7)) || 0) + q);
    if (kind === 'reports') {
      const o = officeOf(city) || 'לא ידוע';
      if (!O.has(o)) O.set(o, new Map());
      O.get(o).set(day.slice(0, 7), (O.get(o).get(day.slice(0, 7)) || 0) + q);
    }
  }
  // שעות לכל חודש ולכל עובד בתקופה
  const hourly = L.employeeHourly(siteData, hrs, since, until);
  const monthHours = new Map(months.map(m => {
    const [y, mm] = m.split('-').map(Number);
    const ms = L.addDaysStr(m + '-01', -1), mEnd = L.todayStr(new Date(y, mm, 0));
    const h = L.employeeHourly(siteData, hrs, since && since > ms ? since : ms, until && until < mEnd ? until : mEnd);
    let wh = 0, u = 0; for (const [id, o] of h) if (want(id) && o.workHours) { wh += o.workHours; u += o.units; }
    return [m, { wh, u }];
  }));
  const anyHours = hrs.length > 0;
  const allHrs = (hours || []).filter(h => !h.deleted && (h.hours > 0 || h.vacation > 0 || h.sick > 0) && want(h.emp));

  const head = (title, note, cols) => [[{ v: title, s: S.title }], [{ v: note, s: S.note }], [], cols.map(c => ({ v: c, s: S.head }))];
  const int = v => ({ v: v || null, s: S.int }), dec = v => ({ v: v == null ? null : v, s: S.dec });
  const tInt = v => ({ v, s: S.totalInt }), tDec = v => ({ v: v == null ? null : v, s: S.totalDec }), tLbl = v => ({ v, s: S.total });
  const base = { freeze: { row: 4, col: 1 }, heights: { 3: 32 } };
  const filt = (rows, ncol) => `A4:${colName(ncol - 1)}${rows}`;
  const scope = `${periodLabel ? periodLabel + ' · ' : ''}${L.dayLabel(first)} עד ${L.dayLabel(last)}${ids.size ? ` · ${ids.size} עובדים נבחרים` : ''}`;
  const sheets = [];

  /* 1. סיכום חודשי */
  {
    const cols = ['חודש', 'דוחות', 'פניות', 'דוחות+פניות', 'ימי עבודה', 'עובדים', 'ימי-עובד', 'ממוצע ליום-עובד', ...(anyHours ? ['שעות עבודה', 'ממוצע לשעה'] : [])];
    const rows = head('סיכום חודשי', scope, cols);
    let T = { rep: 0, inq: 0, ed: 0, wh: 0, u: 0 }; const allDays = new Set(), allEmps = new Set();
    for (const m of months) {
      const v = mon.get(m), mh = monthHours.get(m);
      T.rep += v.rep; T.inq += v.inq; T.ed += v.ed.size; T.wh += mh.wh; T.u += mh.u;
      v.days.forEach(d => allDays.add(d)); v.emps.forEach(e => allEmps.add(e));
      rows.push([L.monthLabel(m), int(v.rep), int(v.inq), int(v.rep + v.inq), int(v.days.size), int(v.emps.size), int(v.ed.size), dec(v.ed.size ? r1((v.rep + v.inq) / v.ed.size) : null),
        ...(anyHours ? [int(Math.round(mh.wh)), dec(mh.wh ? r2(mh.u / mh.wh) : null)] : [])]);
    }
    rows.push([tLbl('סה"כ'), tInt(T.rep), tInt(T.inq), tInt(T.rep + T.inq), tInt(allDays.size), tInt(allEmps.size), tInt(T.ed), tDec(T.ed ? r1((T.rep + T.inq) / T.ed) : null),
      ...(anyHours ? [tInt(Math.round(T.wh)), tDec(T.wh ? r2(T.u / T.wh) : null)] : [])]);
    sheets.push({ name: 'סיכום חודשי', rows, cols: [16, 11, 11, 13, 11, 10, 11, 15, 12, 12], ...base });
  }

  /* 2. עובדים */
  const list = [...E.values()].filter(w => w.days.size).sort((a, b) => (b.rep + b.inq) - (a.rep + a.inq));
  {
    const totU = list.reduce((a, w) => a + w.rep + w.inq, 0), totD = list.reduce((a, w) => a + w.days.size, 0);
    const avg = totD ? (totU / totD) : null;
    let tH = 0, tWH = 0, tHU = 0;
    const cols = ['עובד', 'סטטוס', 'דוחות', 'פניות', 'דוחות+פניות', 'ימים עם תפוקה', 'ממוצע ליום', 'מול ממוצע המחלקה', ...(anyHours ? ['שעות עבודה', 'ממוצע לשעה'] : []), 'יום ראשון', 'יום אחרון'];
    const rows = head('עובדים', scope + ' · ממוצע = (דוחות+פניות) ÷ ימים עם דוחות או פניות', cols);
    for (const w of list) {
      const u = w.rep + w.inq, pd = u / w.days.size, h = hourly.get(w.emp);
      if (h) { tH += h.hours; tWH += h.workHours; tHU += h.workHours ? h.units : 0; }
      rows.push([{ v: nameOf(w.emp), s: S.bold }, status(w.emp), int(w.rep), int(w.inq), int(u), int(w.days.size), dec(r1(pd)), { v: avg ? `${pd >= avg ? '+' : ''}${Math.round((pd / avg - 1) * 100)}%` : '' },
        ...(anyHours ? [int(h?.hours ? Math.round(h.hours) : null), dec(h?.perHour ?? null)] : []), L.dayLabel(w.first), L.dayLabel(w.last)]);
    }
    const n = rows.length;
    rows.push([tLbl('סה"כ / ממוצע'), tLbl(`${list.length} עובדים`), tInt(list.reduce((a, w) => a + w.rep, 0)), tInt(list.reduce((a, w) => a + w.inq, 0)), tInt(totU), tInt(totD), tDec(avg == null ? null : r1(avg)), tLbl(''),
      ...(anyHours ? [tInt(Math.round(tH) || null), tDec(tWH ? r2(tHU / tWH) : null)] : []), tLbl(''), tLbl('')]);
    sheets.push({ name: 'עובדים', rows, cols: [16, 9, 10, 10, 13, 13, 11, 14, ...(anyHours ? [12, 12] : []), 12, 12], ...base, filter: filt(n, cols.length) });
  }

  /* 3. עובד × חודש */
  {
    const cols = ['עובד', ...months.map(m => L.monthLabel(m)), 'סה"כ'];
    const rows = head('עובד × חודש', 'דוחות+פניות לכל עובד בכל חודש · ' + scope, cols);
    for (const w of list) rows.push([{ v: nameOf(w.emp) + (isFormer(w.emp) ? ' (עזב/ה)' : ''), s: S.bold }, ...months.map(m => int(w.m.get(m))), { v: w.rep + w.inq, s: S.bold }]);
    rows.push([tLbl('סה"כ'), ...months.map(m => tInt(mon.get(m).rep + mon.get(m).inq)), tInt(list.reduce((a, w) => a + w.rep + w.inq, 0))]);
    sheets.push({ name: 'עובד × חודש', rows, cols: [18, ...months.map(() => 12), 11], ...base });
  }

  /* 4. משרד × חודש */
  if (O.size) {
    const offs = [...O].map(([n, m]) => [n, m, [...m.values()].reduce((a, b) => a + b, 0)]).sort((a, b) => b[2] - a[2]);
    const cols = ['משרד', ...months.map(m => L.monthLabel(m)), 'סה"כ'];
    const rows = head('משרד × חודש', 'דוחות ששודרו לפי משרד (פניות אינן משויכות למשרד) · ' + scope, cols);
    for (const [n, m, t] of offs) rows.push([{ v: n, s: S.bold }, ...months.map(x => int(m.get(x))), { v: t, s: S.bold }]);
    rows.push([tLbl('סה"כ'), ...months.map(m => tInt(mon.get(m).rep)), tInt(offs.reduce((a, o) => a + o[2], 0))]);
    sheets.push({ name: 'משרד × חודש', rows, cols: [16, ...months.map(() => 12), 11], ...base });
  }

  /* 5. שעות */
  const inRangeH = allHrs.filter(h => months.includes(h.ym));
  if (inRangeH.length) {
    const inRange = inRangeH.sort((a, b) => a.ym.localeCompare(b.ym) || nameOf(a.emp).localeCompare(nameOf(b.emp), 'he'));
    const cols = ['עובד', 'חודש', 'שעות בפועל', 'שעות חופש', 'שעות מחלה'];
    const rows = head('שעות עבודה', 'כפי שהוזנו באפליקציה · חופש ומחלה לידיעה בלבד, לא נכנסים לחישוב לשעה', cols);
    for (const h of inRange) rows.push([nameOf(h.emp), L.monthLabel(h.ym), int(Number(h.hours) || null), int(Number(h.vacation) || null), int(Number(h.sick) || null)]);
    sheets.push({ name: 'שעות', rows, cols: [18, 16, 12, 12, 12], ...base, filter: filt(rows.length, 5) });
  }

  /* 6. פירוט יומי */
  {
    const cols = ['תאריך', 'עובד', 'סטטוס', 'סוג', 'משרד', 'פעילות', 'כמות'];
    const rows = head('פירוט יומי', scope + ' · אפשר לסנן לפי כל עמודה', cols);
    for (const [day, e, kind, city, qty, type] of tasks) {
      rows.push([day, nameOf(e), status(e), KIND[kind] || kind, kind === 'reports' ? officeOf(city) : '', WORK(kind) ? '' : (typeName.get(type) || ''), int(Number(qty) || null)]);
    }
    sheets.push({ name: 'פירוט יומי', rows, cols: [12, 16, 9, 12, 14, 18, 9], ...base, filter: filt(rows.length, cols.length) });
  }

  /* 7. הערות */
  sheets.push({
    name: 'הערות', cols: [100], rows: [
      [{ v: 'על הקובץ', s: S.title }], [],
      [`הופק מאפליקציית תכנון המחלקה ב-${L.dayLabel(today)}, מהנתונים שבמכשיר.`],
      [`תקופה: ${scope}.`],
      ['ממוצע ליום = (דוחות + פניות) ÷ ימים שבהם לעובד היו דוחות או פניות. דוחות ופניות נספרים יחד.'],
      [anyHours ? 'ממוצע לשעה = (דוחות + פניות) ÷ שעות הימים שבהם היו דוחות או פניות. שעות החודש מתחלקות שווה בין ימי העבודה של העובד. חודש בלי שעות לא נכנס לחישוב.' : 'לא הוזנו שעות עבודה לתקופה הזו, לכן אין ממוצע לשעה.'],
      ['"עזב/ה" = עובד שמופיע באקסלים הישנים ולא באתר.'],
    ],
  });
  return sheets;
}
