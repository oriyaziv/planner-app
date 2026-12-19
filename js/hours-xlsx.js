// קריאת קובץ שעות מאקסל: שורה לכל עובד, ולכל חודש קבוצת עמודות „בפועל | חופש | מחלה".
// שורת כותרת עם שמות חודשים (לרוב תא ממוזג מעל שלוש עמודות), ומתחתיה שורת כותרות משנה.
// לא שומר כלום: מחזיר את מה שנמצא, והמסך מציג תצוגה מקדימה.
import { parseMonthLabel } from './backlog-xlsx.js';

const norm = s => String(s ?? '').replace(/[׳'`’]/g, '׳').replace(/[״"”]/g, '״').replace(/\s+/g, ' ').trim();
const TOTAL = /^סה.?כ|^סך|^total|^ממוצע/i;
const FIELD = [['vacation', /חופש/], ['sick', /מחלה/], ['hours', /בפועל|עבודה|שעות|נוכחות/]];

/** יום ייחוס מתוך שם הקובץ (למשל „שעות 31.10.2026.xlsx") – כדי לדעת לאיזו שנה שייכים החודשים. */
export function refDayFromName(name) {
  const m = String(name || '').match(/(\d{1,2})[._-](\d{1,2})[._-](\d{4}|\d{2})(?!\d)/);
  if (!m || +m[2] < 1 || +m[2] > 12 || +m[1] < 1 || +m[1] > 31) return null;
  const y = m[3].length === 2 ? '20' + m[3] : m[3];
  return `${y}-${String(m[2]).padStart(2, '0')}-${String(m[1]).padStart(2, '0')}`;
}

/** מתאים שם מהקובץ לעובד באתר: זהה, תחילת מילים („דנה א" ← „דנה א׳"), או ראשי תיבות („דנה כהן" ← „דנה כ׳"). */
export function matchHoursName(name, employees) {
  const n = norm(name);
  if (!n) return null;
  const exact = employees.filter(e => norm(e.name) === n);
  if (exact.length) return exact.find(e => e.active) || exact[0];
  const flat = x => norm(x).replace(/[\s.׳״\-]/g, ''); // „נועה ב ע" = „נועה ב.ע"
  const same = employees.filter(e => flat(e.name) === flat(n));
  if (same.length === 1) return same[0];
  const words = n.split(' ');
  const fit = (x, w) => w && (w === x || w.startsWith(x) || (w.endsWith('׳') && x.startsWith(w.slice(0, -1))));
  const hits = employees.filter(e => { const w = norm(e.name).split(' '); return w.length === words.length && words.every((x, i) => fit(x, w[i])); });
  if (hits.length === 1) return hits[0];
  const act = hits.filter(e => e.active);
  if (act.length === 1) return act[0];
  // שם פרטי בלבד בקובץ, ויש עובד אחד בדיוק שזה שמו הפרטי
  if (words.length === 1) { const one = employees.filter(e => e.active && norm(e.name).split(' ')[0] === n); if (one.length === 1) return one[0]; }
  return null;
}

/**
 * sheets: [{name, rows}] · employees: עובדי האתר · nameMap: {שם בקובץ: מזהה עובד, או '-' לדילוג}
 * מחזיר { sheet, months: ['YYYY-MM'], people: [{name, emp, by: Map ym → {hours, vacation, sick}}], fields: Set } או null.
 */
export function parseHoursSheets(sheets, employees = [], nameMap = {}, refDay, cellDay = () => null) {
  for (const sh of sheets) {
    const R = sh.rows || [];
    for (let r = 0; r < Math.min(15, R.length - 1); r++) {
      const row = R[r] || [];
      const starts = [];
      row.forEach((v, i) => { const ym = parseMonthLabel(v, refDay, cellDay); if (ym && ym !== 'older') starts.push([i, ym]); });
      if (starts.length < 2 && !(starts.length === 1 && /חופש|מחלה|בפועל/.test((R[r + 1] || []).map(norm).join(' ')))) continue;
      const sub = (R[r + 1] || []).map(norm);
      const hasSub = sub.some(s => FIELD.some(([, re]) => re.test(s)));
      const cols = []; // [col, ym, field]
      for (const [j, [i0, ym]] of starts.entries()) {
        const end = starts[j + 1]?.[0] ?? Math.max(row.length, sub.length);
        if (!hasSub) { cols.push([i0, ym, 'hours']); continue; }
        for (let c = i0; c < end; c++) {
          const f = FIELD.find(([, re]) => re.test(sub[c] || ''))?.[0];
          if (f && !cols.some(x => x[1] === ym && x[2] === f)) cols.push([c, ym, f]);
          if (!f && c > i0 && sub[c]) break; // כותרת אחרת: סוף הקבוצה
        }
      }
      if (!cols.length) continue;
      const nameCol = starts[0][0] - 1;
      if (nameCol < 0) continue;
      const people = [], fields = new Set(), months = new Set();
      for (let k = r + (hasSub ? 2 : 1); k < R.length; k++) {
        const x = R[k] || [];
        const name = norm(x[nameCol]);
        if (!name || TOTAL.test(name) || /^\d+([.,]\d+)?$/.test(name)) continue;
        const by = new Map();
        for (const [c, ym, f] of cols) {
          const v = x[c];
          if (v == null || v === '') continue;
          const n = typeof v === 'number' ? v : Number(String(v).replace(',', '.').trim());
          if (!isFinite(n) || n < 0) continue;
          if (!by.has(ym)) by.set(ym, {});
          by.get(ym)[f] = Math.round(n * 100) / 100;
          fields.add(f); months.add(ym);
        }
        const map = nameMap[name];
        const e = map === '-' ? null : map ? employees.find(e => String(e.id) === String(map)) : matchHoursName(name, employees);
        people.push({ name, emp: e ? String(e.id) : null, empName: e?.name || null, skip: map === '-', mapped: !!map && map !== '-', by });
      }
      if (!people.length) continue;
      return { sheet: sh.name, months: [...months].sort(), people, fields };
    }
  }
  return null;
}

/** האם הגיליון נראה כמו קובץ שעות (כדי שכפתור „טעינת קובץ" הכללי ידע לאן לשלוח). */
export function looksLikeHours(sheets) {
  return sheets.some(sh => (sh.rows || []).slice(0, 15).some(r => { const t = (r || []).map(norm).join('|'); return /חופש/.test(t) && /מחלה/.test(t); }));
}
