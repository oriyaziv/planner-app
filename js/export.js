// ייצוא נתונים להכנת מצגת בכלי חיצוני (אקסל, PowerPoint, Gamma, Claude...).
// פונקציות טהורות: בונות את התוכן בלבד. ההורדה או השיתוף נעשים רק בלחיצה של המשתמש.
import * as L from './logic.js';

/** אוסף את כל מה שמייצאים: מצב נוכחי, שינוי, היסטוריה ופירוט לפי חודש. */
export function buildReport(offices, backlog, th) {
  const rows = L.loadRows(offices, backlog, th).filter(r => r.cur);
  const live = backlog.filter(r => !r.deleted);
  const date = live.reduce((m, r) => (r.date > m ? r.date : m), '');
  const months = [...new Set(rows.flatMap(r => r.months.map(m => m.ym)))].sort();

  // היסטוריה: לכל תאריך צילום, סך הדוחות וסך הפניות
  const byDate = new Map();
  for (const r of live) {
    const t = byDate.get(r.date) || { date: r.date, reports: 0, inquiries: 0, overRed: 0 };
    const s = L.summarize(r, L.thFor(th, r.office_id ?? 'inquiries'));
    t[r.kind] += s.total;
    t.overRed += s.overRed;
    byDate.set(r.date, t);
  }
  const history = [...byDate.values()].sort((a, b) => a.date.localeCompare(b.date));

  const sum = (k, f) => rows.filter(r => r.kind === k).reduce((a, r) => a + f(r), 0);
  const totals = {
    reports: sum('reports', r => r.total), inquiries: sum('inquiries', r => r.total),
    reportsOverOrange: sum('reports', r => r.overOrange), reportsOverRed: sum('reports', r => r.overRed),
    inquiriesOverOrange: sum('inquiries', r => r.overOrange), inquiriesOverRed: sum('inquiries', r => r.overRed),
  };
  const prev = history.length > 1 ? history[history.length - 2] : null;
  return { date, thresholds: { orange: th.orange, red: th.red }, totals, prev, months, rows, history };
}

const csvCell = v => {
  const s = String(v ?? '');
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
const csvLine = a => a.map(csvCell).join(',');

/** CSV לאקסל או ל-Google Sheets: שלוש טבלאות זו מתחת לזו. מתחיל ב-BOM כדי שהעברית תוצג נכון. */
export function toCsv(rep) {
  const t = rep.thresholds;
  const out = [];
  out.push(csvLine([`עומס נכון ל-${L.dayLabel(rep.date)}`]));
  out.push(csvLine(['דירוג', 'משרד', 'סוג', 'ממתינים', 'במאגר', 'בטיפול', 'שינוי מהעדכון הקודם', 'חודש הכניסה הישן ביותר', 'גיל הישן ביותר (ימים)', 'סף ישן (ימים)', 'סף ישן מאוד (ימים)', 'ישנים', 'ישנים מאוד', 'מדד עדיפות']));
  rep.rows.forEach((r, i) => out.push(csvLine([
    i + 1, r.name, r.kind === 'inquiries' ? 'פניות' : 'דוחות', r.total, r.kind === 'inquiries' ? '' : r.pool, r.kind === 'inquiries' ? '' : r.treat, r.delta ?? '',
    r.oldestMonth ? L.monthLabel(r.oldestMonth) : '', r.oldestAge, r.th.orange, r.th.red, r.overOrange, r.overRed, r.score,
  ])));
  out.push('');
  out.push(csvLine(['ממתינים לפי חודש כניסה']));
  out.push(csvLine(['משרד', ...rep.months.map(ym => L.monthLabel(ym)), 'סה״כ']));
  for (const r of rep.rows) {
    const m = Object.fromEntries(r.months.map(x => [x.ym, x.n]));
    out.push(csvLine([r.name, ...rep.months.map(ym => m[ym] ?? 0), r.total]));
  }
  out.push('');
  out.push(csvLine(['מגמה לאורך זמן']));
  out.push(csvLine(['תאריך', 'דוחות ממתינים', 'פניות ממתינות', 'ישנים מאוד']));
  for (const h of rep.history) out.push(csvLine([L.dayLabel(h.date), h.reports, h.inquiries, h.overRed]));
  return '﻿' + out.join('\r\n') + '\r\n';
}

const signed = n => (n > 0 ? `+${n}` : String(n));

/** סיכום טקסט (Markdown) להדבקה בכלי מצגות או בצ'אט בינה מלאכותית. */
export function toMarkdown(rep) {
  const t = rep.thresholds, T = rep.totals;
  const L1 = [];
  L1.push(`# מצב העומס במחלקה: ${L.dayLabel(rep.date)}`, '');
  L1.push('## תמונת מצב');
  L1.push(`- דוחות ממתינים: ${T.reports} (ישנים: ${T.reportsOverOrange}, ישנים מאוד: ${T.reportsOverRed})`);
  L1.push(`- פניות ממתינות: ${T.inquiries} (ישנות: ${T.inquiriesOverOrange}, ישנות מאוד: ${T.inquiriesOverRed})`);
  if (rep.prev) {
    const cur = rep.history[rep.history.length - 1];
    L1.push(`- שינוי מאז ${L.dayLabel(rep.prev.date)}: דוחות ${signed(cur.reports - rep.prev.reports)}, פניות ${signed(cur.inquiries - rep.prev.inquiries)}`);
  }
  L1.push('', '## במה לטפל קודם');
  L1.push('| # | משרד | ממתינים | במאגר / בטיפול | שינוי | הישן ביותר | סף ישן / ישן מאוד (ימים) | ישנים | ישנים מאוד |');
  L1.push('|---|---|---|---|---|---|---|---|---|');
  rep.rows.forEach((r, i) => L1.push(`| ${i + 1} | ${r.name} | ${r.total} | ${r.kind === 'inquiries' ? '' : `${r.pool} / ${r.treat}`} | ${r.delta == null ? '' : signed(r.delta)} | ${r.oldestMonth ? `${L.monthLabel(r.oldestMonth)} (${r.oldestAge} יום)` : ''} | ${r.th.orange} / ${r.th.red} | ${r.overOrange} | ${r.overRed} |`));
  L1.push('', '## ממתינים לפי חודש כניסה');
  L1.push(`| משרד | ${rep.months.map(ym => L.monthLabel(ym, true)).join(' | ')} | סה״כ |`);
  L1.push(`|---|${rep.months.map(() => '---').join('|')}|---|`);
  for (const r of rep.rows) {
    const m = Object.fromEntries(r.months.map(x => [x.ym, x.n]));
    L1.push(`| ${r.name} | ${rep.months.map(ym => m[ym] ?? 0).join(' | ')} | ${r.total} |`);
  }
  if (rep.history.length > 1) {
    L1.push('', '## מגמה לאורך זמן');
    L1.push('| תאריך | דוחות | פניות | ישנים מאוד |', '|---|---|---|---|');
    for (const h of rep.history) L1.push(`| ${L.dayLabel(h.date)} | ${h.reports} | ${h.inquiries} | ${h.overRed} |`);
  }
  L1.push('', '_ישן / ישן מאוד: לפי הסף של כל משרד (בעמודת הסף). מדד העדיפות: כמות הישנים × הגיל שלהם בחודשים._');
  return L1.join('\n') + '\n';
}

export function toJson(rep) {
  return JSON.stringify({
    date: rep.date, thresholds: rep.thresholds, totals: rep.totals,
    offices: rep.rows.map((r, i) => ({
      rank: i + 1, name: r.name, kind: r.kind, total: r.total, in_pool: r.pool, in_treatment: r.treat, change: r.delta,
      oldest_month: r.oldestMonth, oldest_age_days: r.oldestAge,
      threshold_old_days: r.th.orange, threshold_very_old_days: r.th.red,
      over_orange: r.overOrange, over_red: r.overRed, priority: r.score,
      by_entry_month: Object.fromEntries(r.months.map(m => [m.ym, m.n])),
    })),
    history: rep.history,
  }, null, 2);
}
