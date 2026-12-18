// נתוני אתר הנוכחות (קובץ »ייצוא לתכנון«): בדיקה, התאמת משרדים, וחישובים על העובדים.
// פונקציות טהורות בלבד.
import * as L from './logic.js';

export const SITE_APP = 'attendance-planning-export';

export function isSiteExport(x) { return x && x.app === SITE_APP && x.ok !== false && Array.isArray(x.employees); }

/** סיכום להצגה לפני הטעינה. */
export function describeSite(d) {
  const act = d.employees.filter(e => e.active);
  return {
    generated: d.generated_at, today: d.today, from: d.range?.from, to: d.range?.to,
    employees: d.employees.length, active: act.length,
    cities: (d.cities || []).filter(c => c.active).length, topics: (d.topics || []).filter(t => t.active).length,
    entries: (d.entries || []).length, tasks: (d.tasks || []).length,
  };
}

/**
 * התאמת המשרדים המקומיים לערים מהאתר: לפי site_id, אחרת לפי שם.
 * משרד מקומי שהותאם שומר על המזהה שלו (כדי שצילומי העומס יישארו מחוברים).
 * מחזיר את הרשומות לשמירה ואת השמות החדשים.
 */
export function syncOffices(local, cities) {
  const out = [], added = [];
  const byId = new Map(local.filter(o => o.site_id != null).map(o => [o.site_id, o]));
  const byName = new Map(local.filter(o => !o.deleted).map(o => [o.name.trim(), o]));
  for (const c of cities) {
    const o = byId.get(c.id) || byName.get(c.name.trim());
    if (o) {
      const upd = { ...o, site_id: c.id, name: c.name.trim(), source: 'site', active: c.active, sort: c.sort ?? o.sort };
      if (JSON.stringify(upd) !== JSON.stringify(o)) out.push(upd);
    } else {
      out.push({ id: 'site-' + c.id, site_id: c.id, name: c.name.trim(), source: 'site', active: c.active, sort: c.sort ?? 100 });
      added.push(c.name.trim());
    }
  }
  return { records: out, added };
}

/** אינדקס נוח לחישובים. */
export function indexSite(d) {
  const cat = name => (d.categories || []).find(c => c.name.trim() === name)?.id ?? null;
  const ix = {
    d, today: d.today,
    emp: new Map(d.employees.map(e => [e.id, e])),
    topic: new Map((d.topics || []).map(t => [t.id, t])),
    city: new Map((d.cities || []).map(c => [c.id, c])),
    cat: { work: cat('עובד'), off: cat('לא עובד'), can: cat('יכול לעבוד'), cannot: cat('לא יכול לעבוד') },
    blocked: new Set((d.blocked || []).map(b => b.day)),
    rollDays: new Set((d.roll_calls || []).map(r => r.day)),
    entries: new Map(), tasksByDayEmp: new Map(), groupsOf: new Map(), topicsOf: new Map(), citiesOf: new Map(),
  };
  for (const [e, day, c, note] of d.entries || []) {
    if (!ix.entries.has(e)) ix.entries.set(e, new Map());
    ix.entries.get(e).set(day, { c, note });
  }
  for (const [day, e, kind, city, qty, type] of d.tasks || []) {
    const k = day + '|' + e;
    if (!ix.tasksByDayEmp.has(k)) ix.tasksByDayEmp.set(k, []);
    ix.tasksByDayEmp.get(k).push({ day, e, kind, city, qty, type });
  }
  for (const g of d.groups || []) for (const e of g.employee_ids) {
    if (!ix.groupsOf.has(e)) ix.groupsOf.set(e, []);
    ix.groupsOf.get(e).push(g.name);
  }
  for (const t of d.employee_topics || []) {
    if (!ix.topicsOf.has(t.employee_id)) ix.topicsOf.set(t.employee_id, []);
    ix.topicsOf.get(t.employee_id).push(t);
  }
  for (const c of d.employee_cities || []) {
    if (!ix.citiesOf.has(c.employee_id)) ix.citiesOf.set(c.employee_id, []);
    ix.citiesOf.get(c.employee_id).push(c);
  }
  return ix;
}

function addDays(day, n) { const d = L.parseDay(day); d.setDate(d.getDate() + n); return L.todayStr(d); }

/** ימי עבודה מתוכננים (סימון "עובד") מהיום ועד n ימים קדימה. */
export function upcomingDays(ix, empId, n = 14) {
  const m = ix.entries.get(empId) || new Map();
  const out = [];
  for (let i = 0; i < n; i++) {
    const day = addDays(ix.today, i);
    if (ix.blocked.has(day)) continue;
    if (m.get(day)?.c === ix.cat.work) out.push(day);
  }
  return out;
}

/**
 * תפוקה ממוצעת ליום, רק מימים שבהם זו הייתה העבודה היחידה של העובד (משימה אחת עם כמות).
 * מחזיר { 'reports|<city_id>': {avg, days}, 'inquiries|all': {...} }.
 */
export function outputAverages(ix, empId) {
  const acc = {};
  for (const [k, list] of ix.tasksByDayEmp) {
    if (!k.endsWith('|' + empId)) continue;
    if (list.length !== 1) continue;
    const t = list[0];
    if (t.qty == null || (t.kind !== 'reports' && t.kind !== 'inquiries')) continue;
    const key = t.kind === 'reports' ? 'reports|' + t.city : 'inquiries|all';
    (acc[key] ||= { sum: 0, days: 0 });
    acc[key].sum += t.qty; acc[key].days++;
  }
  const out = {};
  for (const [k, v] of Object.entries(acc)) out[k] = { avg: Math.round(v.sum / v.days * 10) / 10, days: v.days };
  return out;
}

/** אחוז הגעה: בימים שבוצעה בהם בדיקת נוכחות, מי שתוכנן "עובד" מול מי שסומן "לא הגיע". */
export function arrivalRate(ix, empId) {
  const m = ix.entries.get(empId);
  if (!m) return null;
  let came = 0, missed = 0;
  for (const [day, x] of m) {
    if (!ix.rollDays.has(day) || day > ix.today) continue;
    if (x.c === ix.cat.work) came++;
    else if (x.c === ix.cat.off && (x.note || '').trim() === 'לא הגיע') missed++;
  }
  return came + missed ? { rate: came / (came + missed), came, missed } : null;
}

/** כרטיס עובד מלא לתצוגה. */
export function employeeCard(ix, e) {
  const topics = (ix.topicsOf.get(e.id) || []).map(t => ({ ...t, name: ix.topic.get(t.topic_id)?.name ?? '?' }))
    .sort((a, b) => Number(b.proficient) - Number(a.proficient) || a.name.localeCompare(b.name, 'he'));
  const cities = (ix.citiesOf.get(e.id) || []).map(c => ({ ...c, name: ix.city.get(c.city_id)?.name ?? '?' }))
    .sort((a, b) => Number(b.is_default) - Number(a.is_default));
  const avgs = outputAverages(ix, e.id);
  const outputs = Object.entries(avgs).map(([k, v]) => {
    const [kind, city] = k.split('|');
    return { kind, name: kind === 'inquiries' ? 'פניות' : (ix.city.get(Number(city))?.name ?? '?'), ...v };
  }).sort((a, b) => b.days - a.days);
  return {
    id: e.id, name: e.name, active: e.active, groups: ix.groupsOf.get(e.id) || [],
    topics, cities, outputs, upcoming: upcomingDays(ix, e.id), arrival: arrivalRate(ix, e.id),
    defaultOffice: cities.find(c => c.is_default)?.name ?? null,
  };
}

/** סיכום התפוקה שנטענה, לפי חודש: מספר רשומות, סה״כ דוחות וסה״כ פניות (להשוואה מול קובץ התפוקה של האתר). */
export function outputByMonth(d) {
  const m = new Map();
  for (const [day, , kind, , qty] of d.tasks || []) {
    const ym = day.slice(0, 7);
    const x = m.get(ym) || { ym, rows: 0, reports: 0, inquiries: 0 };
    x.rows++;
    if (kind === 'reports') x.reports += qty || 0; else if (kind === 'inquiries') x.inquiries += qty || 0;
    m.set(ym, x);
  }
  return [...m.values()].sort((a, b) => b.ym.localeCompare(a.ym));
}

/* ---------- קובץ התפוקה החודשי של האתר (output_YYYY-MM.xlsx, גיליון „פירוט יומי") ---------- */

export const FORMER = 'x:';
export const isFormer = id => typeof id === 'string' && id.startsWith(FORMER);

const norm = s => String(s ?? '').replace(/[׳'`’]/g, '׳').replace(/[״"”]/g, '״').replace(/\s+/g, ' ').trim();

/**
 * מזהה את גיליון הפירוט היומי (כותרות: תאריך, עובד, סוג, עיר, כמות) ומתאים שמות עובדים, ערים וסוגי עבודה לנתוני האתר.
 * cellDay: ממיר תא לתאריך. מחזיר לכל חודש את השורות [day, emp, kind, city, qty, type], ומה לא הותאם.
 */
export function parseOutputSheets(sheets, d, cellDay) {
  let sheet = null, col = null;
  for (const sh of sheets) {
    for (let r = 0; r < Math.min(10, sh.rows.length) && !col; r++) {
      const h = (sh.rows[r] || []).map(norm);
      const at = name => h.findIndex(x => x === name);
      if (at('תאריך') >= 0 && at('עובד') >= 0 && at('כמות') >= 0) { sheet = sh; col = { row: r, day: at('תאריך'), emp: at('עובד'), kind: at('סוג'), city: at('עיר'), qty: at('כמות') }; }
    }
    if (col) break;
  }
  if (!col) return null;
  const empBy = new Map(d.employees.map(e => [norm(e.name), e.id]));
  const cityBy = new Map((d.cities || []).map(c => [norm(c.name), c.id]));
  const typeBy = new Map((d.task_types || []).map(t => [norm(t.name), t.id]));
  const months = new Map(), formerNames = new Map(), badCities = new Map(), otherTypes = new Set();
  let rowsRead = 0;
  for (const r of sheet.rows.slice(col.row + 1)) {
    const day = cellDay(r?.[col.day]);
    const name = norm(r?.[col.emp]);
    if (!day || !name) continue;
    rowsRead++;
    // עובד שלא קיים באתר (בדרך כלל: עזב) נשמר כ„עובד לשעבר" עם מזהה לפי השם, כדי שהתפוקה שלו תיספר
    let emp = empBy.get(name);
    if (emp == null) { emp = FORMER + name; formerNames.set(name, (formerNames.get(name) || 0) + 1); }
    const k = norm(r[col.kind]);
    const kind = k === 'דוחות' ? 'reports' : k === 'פניות' ? 'inquiries' : 'custom';
    let city = null;
    if (kind === 'reports') {
      const cn = norm(r[col.city]);
      city = cityBy.get(cn) ?? null;
      if (city == null) { badCities.set(cn || '(בלי עיר)', (badCities.get(cn || '(בלי עיר)') || 0) + 1); continue; }
    }
    if (kind === 'custom') otherTypes.add(k);
    const q = r[col.qty];
    const qty = q === '' || q == null || isNaN(Number(q)) ? null : Number(q);
    const ym = day.slice(0, 7);
    if (!months.has(ym)) months.set(ym, []);
    months.get(ym).push([day, emp, kind, city, qty, kind === 'custom' ? typeBy.get(k) ?? null : null]);
  }
  const sum = (list, kind) => list.filter(t => t[2] === kind).reduce((a, t) => a + (t[4] || 0), 0);
  return {
    sheet: sheet.name, rowsRead,
    months: [...months].sort().map(([ym, rows]) => ({ ym, rows, reports: sum(rows, 'reports'), inquiries: sum(rows, 'inquiries'), days: new Set(rows.map(t => t[0])).size })),
    formerNames: [...formerNames], badCities: [...badCities], otherTypes: [...otherTypes],
  };
}

/**
 * נתוני האתר + קובצי תפוקה שנטענו: לכל עובד ויום שמופיעים בקובץ, השורות מהקובץ מחליפות את מה שבנתוני האתר
 * (כך אותו יום לא נספר פעמיים). imports: [{ id: 'YYYY-MM', rows }].
 */
export function mergeOutput(d, imports) {
  const live = (imports || []).filter(x => !x.deleted && x.rows?.length);
  if (!live.length) return d;
  const rows = live.flatMap(x => x.rows);
  // קובץ תפוקה מלא מחליף את כל מה שהעובד עשה באותו יום; טבלת מעקב (דוחות בלבד) מחליפה רק את הדוחות
  const full = new Set(rows.filter(t => t[6] !== 'g').map(t => t[0] + '|' + t[1]));
  const grid = new Set(rows.filter(t => t[6] === 'g').map(t => t[0] + '|' + t[1]));
  const drop = t => full.has(t[0] + '|' + t[1]) || (t[2] === 'reports' && grid.has(t[0] + '|' + t[1]));
  const tasks = [...(d.tasks || []).filter(t => !drop(t)), ...rows].sort((a, b) => a[0].localeCompare(b[0]) || String(a[1]).localeCompare(String(b[1]), 'en', { numeric: true }));
  const from = rows.reduce((m, t) => t[0] < m ? t[0] : m, d.range?.from || '9999');
  // עובדים לשעבר (מהאקסל בלבד): לא פעילים, כך שלא נכנסים לשיבוץ ולתחזית, אבל נספרים בתפוקה ובממוצעים
  const known = new Set(d.employees.map(e => String(e.id)));
  const former = [...new Set(rows.map(t => t[1]).filter(id => isFormer(id) && !known.has(id)))]
    .map(id => ({ id, name: id.slice(FORMER.length), active: false, former: true }));
  return { ...d, tasks, range: { ...d.range, from }, employees: former.length ? [...d.employees, ...former] : d.employees };
}

/** שורות חודש שכבר נטען + שורות מקובץ חדש: הימים שבקובץ החדש מחליפים, שאר הימים נשמרים. */
export function mergeMonthRows(oldRows, newRows) {
  const days = new Set(newRows.filter(t => t[6] !== 'g').map(t => t[0]));
  const grid = new Set(newRows.filter(t => t[6] === 'g').map(t => t[0] + '|' + t[1]));
  const rows = [...(oldRows || []).filter(t => !days.has(t[0]) && !(t[2] === 'reports' && grid.has(t[0] + '|' + t[1]))), ...newRows].sort((a, b) => a[0].localeCompare(b[0]));
  const sum = kind => rows.filter(t => t[2] === kind).reduce((a, t) => a + (t[4] || 0), 0);
  const ds = rows.map(t => t[0]);
  return { rows, reports: sum('reports'), inquiries: sum('inquiries'), first: ds[0] || null, last: ds[ds.length - 1] || null, days: new Set(ds).size };
}

/**
 * שני קובצי »ייצוא לתכנון«: האתר מייצא רק 180 יום אחורה, אז ימי תפוקה ישנים יותר מהקובץ הקודם נשמרים.
 * כל השאר (עובדים, משרדים, עבודה מתוכננת) מהקובץ החדש יותר. עובד/משרד שקיים רק בקובץ הישן נוסף כלא פעיל.
 */
export function mergeSiteHistory(a, b) {
  if (!a?.tasks) return b;
  const [older, newer] = (a.generated_at || '') <= (b.generated_at || '') ? [a, b] : [b, a];
  const nf = newer.range?.from || '9999';
  const keep = older.tasks.filter(t => t[0] < nf);
  if (!keep.length) return newer;
  const addMissing = (list, extra, map = x => x) => { const ids = new Set((list || []).map(x => String(x.id))); return [...(list || []), ...(extra || []).filter(x => !ids.has(String(x.id))).map(map)]; };
  const from = [older.range?.from, keep[0][0]].filter(Boolean).sort()[0];
  return {
    ...newer,
    tasks: [...keep, ...(newer.tasks || [])],
    range: { ...newer.range, from: from < nf ? from : nf },
    employees: addMissing(newer.employees, older.employees, e => ({ ...e, active: false })),
    cities: addMissing(newer.cities, older.cities),
    task_types: addMissing(newer.task_types, older.task_types),
  };
}

/* ---------- טבלת מעקב פנימית: שורה לכל עובד, תאריכים לרוחב, מתחת לכל תאריך עמודה לכל משרד ---------- */

/** מתאים כותרת משרד מהטבלה (למשל „ע״ג- 12" או „כפר+מושבה -34") לעיר באתר: שם מלא, תחילת שם, או ראשי תיבות. */
export function matchCityHeader(h, cities) {
  const clean = norm(h).replace(/\s*[-–]\s*\d+\s*$/, '').replace(/^\s*\d+\s*[-–]\s*/, '').trim();
  const strip = x => x.replace(/[׳״'"\s-]/g, '');
  for (const part of clean.split('+').map(x => x.trim()).filter(Boolean)) {
    for (const c of cities) if (norm(c.name) === part) return c;
    for (const c of cities) if (norm(c.name).startsWith(part) || part.startsWith(norm(c.name))) return c;
    if (/[׳״'"]/.test(part)) {
      const ab = strip(part);
      for (const c of cities) { const ini = norm(c.name).split(/[\s-]+/).map(w => w[0]).join(''); if (ini.length > 1 && ini === ab) return c; }
    }
  }
  return null;
}

/** מתאים שם מקוצר („שרה כ") לעובד באתר: שם זהה, או עובד יחיד ששמו מתחיל כך (גם לפי כל מילה). */
export function matchEmployeeName(short, employees) {
  const n = norm(short);
  if (!n) return null;
  const exact = employees.filter(e => norm(e.name) === n);
  if (exact.length === 1) return exact[0];
  const words = n.split(' ');
  const hits = employees.filter(e => { const w = norm(e.name).split(' '); return words.every((x, i) => w[i] && w[i].startsWith(x)); });
  return hits.length === 1 ? hits[0] : null;
}

export function parseGridSheets(sheets, d, cellDay, nameMap = {}) {
  for (const sh of sheets) {
    const R = sh.rows;
    for (let r = 0; r < Math.min(10, R.length - 2); r++) {
      const row = R[r] || [];
      const starts = [];
      row.forEach((v, i) => { const day = v != null && v !== '' ? cellDay(v) : null; if (day) starts.push([i, day]); });
      if (starts.length < 2) continue;
      const hdr = R[r + 1] || [];
      const nameCol = starts[0][0] - 1;
      if (nameCol < 0) continue;
      const cities = d.cities || [];
      const colCity = new Map(), badCities = new Map();
      for (const [j, [i0]] of starts.entries()) {
        const end = starts[j + 1]?.[0] ?? hdr.length;
        for (let i = i0; i < end; i++) {
          const h = norm(hdr[i]);
          if (!h || /נוכחות|שעות|הערות|סה.?כ/.test(h)) continue;
          const c = matchCityHeader(h, cities);
          if (c) colCity.set(i, c.id); else badCities.set(h, (badCities.get(h) || 0) + 1);
        }
      }
      if (!colCity.size) continue;
      const dayOf = new Map();
      for (const [j, [i0, day]] of starts.entries()) { const end = starts[j + 1]?.[0] ?? hdr.length; for (let i = i0; i < end; i++) dayOf.set(i, day); }
      const months = new Map(), formerNames = new Map(), matched = [];
      let rowsRead = 0;
      for (const row2 of R.slice(r + 2)) {
        const name = norm(row2?.[nameCol]);
        if (!name) break; // סוף הטבלה (מתחתיה יש לפעמים טבלאות עזר)
        if (/^סה.?כ/.test(name)) break;
        const mapped = nameMap[name] != null ? (d.employees || []).find(x => String(x.id) === String(nameMap[name])) : null;
        const e = mapped || matchEmployeeName(name, d.employees || []);
        let emp;
        if (e) { emp = e.id; if (norm(e.name) !== name) matched.push([name, e.name]); }
        else { emp = FORMER + name; }
        let any = false;
        for (const [i, city] of colCity) {
          const q = Number(row2[i]);
          if (!row2[i] || !isFinite(q) || q <= 0) continue;
          const day = dayOf.get(i), ym = day.slice(0, 7);
          if (!months.has(ym)) months.set(ym, []);
          months.get(ym).push([day, emp, 'reports', city, q, null, 'g']); // 'g' = מטבלת מעקב: מחליף רק דוחות
          rowsRead++; any = true;
        }
        if (!e && any) formerNames.set(name, (formerNames.get(name) || 0) + 1);
      }
      const sum = (list, kind) => list.filter(t => t[2] === kind).reduce((a, t) => a + (t[4] || 0), 0);
      return {
        sheet: sh.name, rowsRead, grid: true, matched,
        months: [...months].sort().map(([ym, rows]) => ({ ym, rows, reports: sum(rows, 'reports'), inquiries: 0, days: new Set(rows.map(t => t[0])).size })),
        formerNames: [...formerNames], badCities: [...badCities], otherTypes: [],
      };
    }
  }
  return null;
}
