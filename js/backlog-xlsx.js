// קריאת עדכון עומס מאקסל: טבלה מסוכמת של משרד × חודש כניסה → מספר דוחות.
// גמיש: משרדים בשורות או בעמודות, חודשים בכל צורה נפוצה, כמה טבלאות (במאגר / בטיפול) בגיליון או בגיליונות נפרדים.
// לא שומר כלום: מחזיר את מה שנמצא, והמסך מציג תצוגה מקדימה וממלא את טופס העדכון.

const HE_MONTHS = [
  ['ינואר', 'ינו'], ['פברואר', 'פבר'], ['מרץ', 'מרס'], ['אפריל', 'אפר'], ['מאי'], ['יוני'],
  ['יולי'], ['אוגוסט', 'אוג'], ['ספטמבר', 'ספט'], ['אוקטובר', 'אוק'], ['נובמבר', 'נוב'], ['דצמבר', 'דצמ'],
];
const norm = s => String(s ?? '').replace(/[׳'`’]/g, '׳').replace(/[״"”]/g, '״').replace(/\s+/g, ' ').trim();
const z = n => String(n).padStart(2, '0');
const OLDER = /ישן|ישנים|קודם|לפני|ומטה|מוקדם/;
const TOTAL = /^סה.?כ|^סך|^total/i;

/** תווית חודש → 'YYYY-MM', או 'older' לעמודת „ישן יותר", או null. today: 'YYYY-MM-DD'. */
export function parseMonthLabel(v, today, cellDay) {
  if (v == null || v === '') return null;
  if (typeof v === 'number') { const d = v > 20000 && v < 80000 ? cellDay(v) : null; return d ? d.slice(0, 7) : null; }
  const s = norm(v);
  if (!s || TOTAL.test(s)) return null;
  if (OLDER.test(s)) return 'older';
  let m = s.match(/^(\d{4})[-/.](\d{1,2})(?:[-/.]\d{1,2})?$/);
  if (m && +m[2] >= 1 && +m[2] <= 12) return `${m[1]}-${z(m[2])}`;
  const full = cellDay(s);
  if (full) return full.slice(0, 7);
  m = s.match(/^(\d{1,2})[/.](\d{2}|\d{4})$/);
  if (m && +m[1] >= 1 && +m[1] <= 12) return `${m[2].length === 2 ? '20' + m[2] : m[2]}-${z(m[1])}`;
  const cur = today.slice(0, 7);
  for (const [i, names] of HE_MONTHS.entries()) {
    const hit = names.some(n => s === n || s.startsWith(n + ' ') || s.startsWith(n + '׳') || s.startsWith(n + "'") || s.startsWith(n + '-'));
    if (!hit) continue;
    const y = s.match(/(\d{4})|׳?(\d{2})\s*$/);
    let year = y ? (y[1] ? +y[1] : 2000 + +y[2]) : null;
    if (!year) { year = +cur.slice(0, 4); if (`${year}-${z(i + 1)}` > cur) year--; }
    return `${year}-${z(i + 1)}`;
  }
  return null;
}

/** מתאים תווית שורה למשרד: שם זהה, תחילת שם, או ראשי תיבות (פ״ת). 'inq' = פניות. */
export function matchOffice(label, offices) {
  const s = norm(label).replace(/[-–(].*?(בטיפול|במאגר|טיפול|מאגר).*$/, '').replace(/\b(בטיפול|במאגר)\b/g, '').replace(/\s*[-–]\s*\d+\s*$/, '').trim();
  if (!s) return null;
  if (/^פניות/.test(s)) return 'inq';
  const strip = x => x.replace(/[׳״'"\s-]/g, '');
  for (const o of offices) if (norm(o.name) === s) return o.id;
  for (const o of offices) { const n = norm(o.name); if (n.length > 1 && (n.startsWith(s) || s.startsWith(n))) return o.id; }
  if (/[׳״'"]/.test(s)) {
    const ab = strip(s);
    for (const o of offices) { const ini = norm(o.name).split(/[\s-]+/).map(w => w[0]).join(''); if (ini.length > 1 && ini === ab) return o.id; }
  }
  return null;
}

const kindOf = s => (/טיפול/.test(s) ? 'treat' : /מאגר/.test(s) ? 'pool' : null);
const transpose = rows => { const w = Math.max(0, ...rows.map(r => (r || []).length)); return Array.from({ length: w }, (_, c) => rows.map(r => (r || [])[c])); };

/** טבלאות בגיליון כשהחודשים בשורת כותרת (משרדים בשורות). */
function tablesIn(rows, sheetName, offices, today, cellDay) {
  const out = [];
  for (let r = 0; r < rows.length; r++) {
    const row = rows[r] || [];
    const mcols = new Map();
    row.forEach((v, c) => { const m = parseMonthLabel(v, today, cellDay); if (m) mcols.set(c, m); });
    if ([...mcols.values()].filter(m => m !== 'older').length < 2) continue;
    // עמודת התוויות: זו שבה הכי הרבה שורות מתאימות למשרד
    const data = [];
    for (let i = r + 1; i < rows.length; i++) {
      const x = rows[i] || [];
      const isHeader = x.filter(v => { const m = parseMonthLabel(v, today, cellDay); return m && m !== 'older'; }).length >= 2;
      if (isHeader) break;
      if (x.every(v => v == null || v === '')) { if (data.length) break; continue; }
      data.push(x);
    }
    if (!data.length) continue;
    let labelCol = -1, best = -1;
    const w = Math.max(...data.map(x => x.length));
    for (let c = 0; c < w; c++) {
      if (mcols.has(c)) continue;
      const n = data.filter(x => typeof x[c] === 'string' && matchOffice(x[c], offices)).length;
      const t = data.filter(x => typeof x[c] === 'string' && norm(x[c])).length;
      const score = n * 10 + t;
      if (score > best) { best = score; labelCol = c; }
    }
    if (labelCol < 0 || best <= 0) continue;
    // סוג הטבלה: כותרת מעליה (עד 3 שורות), תא הפינה, או שם הגיליון
    let kind = null, why = '';
    for (let i = r; i >= Math.max(0, r - 3) && !kind; i--) for (const v of rows[i] || []) { if (typeof v === 'string' && !parseMonthLabel(v, today, cellDay)) { const k = kindOf(norm(v)); if (k) { kind = k; why = `לפי „${norm(v)}"`; break; } } }
    if (!kind) { const k = kindOf(norm(sheetName)); if (k) { kind = k; why = `לפי שם הגיליון`; } }
    const items = [];
    for (const x of data) {
      const label = norm(x[labelCol]);
      if (!label || TOTAL.test(label)) continue;
      const months = {};
      let older = 0, any = false;
      for (const [c, m] of mcols) {
        const v = x[c];
        const n = typeof v === 'number' ? v : Number(String(v ?? '').replace(/[,\s]/g, ''));
        if (v == null || v === '' || !isFinite(n)) continue;
        any = true;
        if (n <= 0) continue;
        if (m === 'older') older += Math.round(n); else months[m] = (months[m] || 0) + Math.round(n);
      }
      if (!any) continue;
      items.push({ label, office: matchOffice(label, offices), rowKind: kindOf(label), months, older });
    }
    if (items.length) out.push({ sheet: sheetName, kind, why, items, months: [...new Set(mcols.values())].filter(m => m !== 'older').sort() });
    r += data.length;
  }
  return out;
}

/** כל הטבלאות בקובץ. מנסה גם בכיוון ההפוך (משרדים בעמודות, חודשים בשורות). */
export function parseBacklogSheets(sheets, offices, today, cellDay) {
  const tables = [];
  for (const sh of sheets) {
    const a = tablesIn(sh.rows, sh.name, offices, today, cellDay);
    const b = tablesIn(transpose(sh.rows), sh.name, offices, today, cellDay);
    const score = t => t.reduce((s, x) => s + x.items.filter(i => i.office).length, 0);
    tables.push(...(score(b) > score(a) ? b : a));
  }
  return tables;
}
