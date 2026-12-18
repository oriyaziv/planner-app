// ייצוא העומס לאקסל: מצב נוכחי, לפי חודש כניסה (מאגר / בטיפול), היסטוריית עדכונים ומגמה לאורך זמן.
import * as L from './logic.js';
import { STYLE as S, colName } from './xlsx-write.js';

/**
 * offices: כל המשרדים; backlog: צילומי העומס; th: ספי הגיל. מחזיר גיליונות ל-writeXlsx, או null אם עוד לא הוזן עומס.
 */
export function buildBacklogSheets(offices, backlog, th, today = L.todayStr()) {
  const rows = L.loadRows(offices, backlog, th).filter(r => r.cur);
  if (!rows.length) return null;
  const isInq = r => r.kind === 'inquiries';
  const int = v => ({ v: v || v === 0 ? v : null, s: S.int });
  const txt = v => ({ v, s: S.cell }), sgn = v => ({ v, s: S.signed });
  const tInt = v => ({ v, s: S.totalInt }), tLbl = v => ({ v, s: S.total });
  const head = (title, note, cols) => [[{ v: title, s: S.title }], [{ v: note, s: S.note }], [], cols.map(c => ({ v: c, s: S.head }))];
  const base = { freeze: { row: 4, col: 1 }, heights: { 3: 32 } };
  const filt = (n, ncol) => `A4:${colName(ncol - 1)}${n}`;
  const latest = rows.reduce((m, r) => (r.cur.date > m ? r.cur.date : m), '');
  const sheets = [];

  /* 1. מצב נוכחי */
  {
    const cols = ['דירוג', 'משרד', 'תאריך עדכון', 'ממתינים', 'במאגר', 'בטיפול', 'שינוי מהעדכון הקודם', 'הישן ביותר (חודש כניסה)', 'גיל הישן ביותר (ימים)', 'המתנה ממוצעת (ימים)', 'ישנים', 'ישנים מאוד', 'סף ישן / ישן מאוד'];
    const out = head('מצב נוכחי', `העדכון האחרון של כל משרד · מסודר לפי עדיפות · הופק ב-${L.dayLabel(today)}`, cols);
    rows.forEach((r, i) => out.push([txt(i + 1), { v: r.name, s: S.bold }, txt(L.dayLabel(r.cur.date)), int(r.total), isInq(r) ? null : int(r.pool), isInq(r) ? null : int(r.treat),
      r.delta == null ? txt('') : sgn(r.delta), txt(r.oldestMonth ? L.monthLabel(r.oldestMonth) : ''), int(r.oldestMonth ? r.oldestAge : null), int(r.total ? r.avgAge : null),
      int(r.overOrange), int(r.overRed), txt(`${r.th.orange} / ${r.th.red}`)]));
    const rep = rows.filter(r => !isInq(r)), sum = (a, k) => a.reduce((s, r) => s + (r[k] || 0), 0);
    out.push([tLbl(''), tLbl('סה״כ דוחות'), tLbl(''), tInt(sum(rep, 'total')), tInt(sum(rep, 'pool')), tInt(sum(rep, 'treat')), tLbl(''), tLbl(''), tLbl(''), tLbl(''), tInt(sum(rep, 'overOrange')), tInt(sum(rep, 'overRed')), tLbl('')]);
    sheets.push({ name: 'מצב נוכחי', rows: out, cols: [7, 16, 11, 11, 10, 10, 13, 15, 13, 13, 9, 10, 12], ...base, freeze: { row: 4, col: 2 } });
  }

  /* 2. לפי חודש כניסה: מאגר / בטיפול / סה״כ לכל משרד */
  {
    const months = [...new Set(rows.flatMap(r => Object.keys(L.snapMonths(r.cur))))].sort();
    const cols = ['משרד', 'סוג', ...months.map(m => L.monthLabel(m)), 'סה״כ'];
    const out = head('לפי חודש כניסה', 'כמה ממתינים מכל חודש כניסה, לפי העדכון האחרון של כל משרד · אפשר לסנן לפי "סוג"', cols);
    const line = (name, kind, obj, bold) => {
      const vals = months.map(m => Number(obj?.[m]) || 0), tot = vals.reduce((a, b) => a + b, 0);
      out.push([{ v: name, s: S.bold }, bold ? { v: kind, s: S.bold } : txt(kind), ...vals.map(v => ({ v: v || null, s: bold ? S.bold : S.int })), { v: tot, s: S.bold }]);
    };
    for (const r of rows) {
      if (isInq(r)) { line(r.name, 'סה״כ', L.snapMonths(r.cur), true); continue; }
      line(r.name, 'במאגר', r.cur.months); line(r.name, 'בטיפול', r.cur.treat); line(r.name, 'סה״כ', L.snapMonths(r.cur), true);
    }
    const n = out.length;
    sheets.push({ name: 'לפי חודש כניסה', rows: out, cols: [16, 9, ...months.map(() => 11), 10], ...base, freeze: { row: 4, col: 2 }, filter: filt(n, cols.length) });
  }

  /* 3. היסטוריית עדכונים */
  const hist = rows.map(r => ({ r, h: L.officeHistory(backlog, r.kind, r.office?.id ?? null, r.th).slice().reverse() }));
  {
    const cols = ['תאריך', 'משרד', 'ממתינים', 'במאגר', 'בטיפול', 'שינוי', 'הישן ביותר (ימים)', 'המתנה ממוצעת (ימים)', 'ישנים', 'ישנים מאוד'];
    const out = head('היסטוריית עדכונים', 'כל עדכון שבו המספרים של המשרד השתנו · אפשר לסנן לפי משרד', cols);
    const all = hist.flatMap(({ r, h }) => h.map(x => ({ r, x }))).sort((a, b) => a.x.date.localeCompare(b.x.date) || a.r.name.localeCompare(b.r.name, 'he'));
    for (const { r, x } of all) out.push([txt(x.date), txt(r.name), int(x.total), isInq(r) ? null : int(x.pool), isInq(r) ? null : int(x.treat),
      x.delta == null ? txt('ראשון') : sgn(x.delta), int(x.oldestMonth ? x.oldestAge : null), int(x.total ? x.avgAge : null), int(x.overOrange), int(x.overRed)]);
    sheets.push({ name: 'היסטוריה', rows: out, cols: [12, 16, 11, 10, 10, 9, 14, 14, 9, 10], ...base, filter: filt(out.length, cols.length) });
  }

  /* 4–5. לאורך זמן: תאריך × משרד (הערך האחרון הידוע עד אותו תאריך) */
  const dates = [...new Set(hist.flatMap(({ h }) => h.map(x => x.date)))].sort();
  const pivot = (name, note, pick, only) => {
    const list = hist.filter(({ r }) => !only || only(r));
    const cols = ['תאריך', ...list.map(({ r }) => r.name), ...(list.length > 1 ? ['סה״כ'] : [])];
    const out = head(name, note, cols);
    for (const d of dates) {
      const vals = list.map(({ h }) => { let v = null; for (const x of h) { if (x.date > d) break; v = pick(x); } return v; });
      const known = vals.filter(v => v != null);
      out.push([txt(d), ...vals.map(int), ...(list.length > 1 ? [{ v: known.reduce((a, b) => a + b, 0), s: S.bold }] : [])]);
    }
    sheets.push({ name, rows: out, cols: [12, ...list.map(() => 12), 11], ...base });
  };
  pivot('ממתינים לאורך זמן', 'סה״כ ממתינים בכל משרד בכל תאריך עדכון. משרד שלא עודכן באותו יום מופיע עם המספר האחרון שלו.', x => x.total);
  pivot('בטיפול לאורך זמן', 'כמה דוחות בטיפול בכל משרד בכל תאריך עדכון. משרד שלא עודכן באותו יום מופיע עם המספר האחרון שלו.', x => x.treat, r => !isInq(r));

  sheets.push({
    name: 'הערות', cols: [100], rows: [
      [{ v: 'על הקובץ', s: S.title }], [],
      [`הופק מאפליקציית תכנון המחלקה ב-${L.dayLabel(today)}. העדכון האחרון: ${L.dayLabel(latest)}.`],
      ['"במאגר" ו"בטיפול" הם שני חלקי הממתינים. בפניות אין חלוקה כזו.'],
      [`"ישנים" = נכנסו לפני יותר מ-${th.orange} יום. "ישנים מאוד" = לפני יותר מ-${th.red} יום (או לפי הסף של המשרד).`],
      ['המתנה ממוצעת: לפי אמצע חודש הכניסה של כל דוח.'],
    ],
  });
  return sheets;
}
