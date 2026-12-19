// המשימות של המנהל: חישובים טהורים (בלי ממשק ובלי מסד), כדי שאפשר יהיה לבדוק אותם.
// משימה: { id, title, prio: 'high'|'mid'|'low', type: 'check'|'up'|'down', target, unit, repeat: 'none'|'week'|'month', offices: [מזהי משרדים], order, notes, deleted }
//   check = סימון "בוצע"; up = ספירה למעלה (יותר זה טוב); down = כמות שצריכה לרדת (פחות זה טוב).
// רישום: { id, task_id, at, day, op: 'add'|'set'|'done'|'reopen', qty, value, office, done (השלים את המשימה), deleted }
import { weekStart, monthLabel, dayLabel } from './logic.js';

export const PRIO = [
  { id: 'high', label: 'דחוף', cls: 'p-high' },
  { id: 'mid', label: 'בינוני', cls: 'p-mid' },
  { id: 'low', label: 'לא דחוף', cls: 'p-low' },
];
export const TYPES = [
  { id: 'check', label: 'סימון "בוצע"', hint: 'משימה שעושים ומסמנים' },
  { id: 'up', label: 'ספירה: יותר זה טוב', hint: 'למשל: ישבתי אחד על אחד עם 3 חדשות' },
  { id: 'down', label: 'כמות שצריכה לרדת', hint: 'למשל: דוחות לשחרר. מעדכנים כמה נשאר' },
];
export const REPEAT = [
  { id: 'none', label: 'חד-פעמית' },
  { id: 'week', label: 'כל שבוע' },
  { id: 'month', label: 'כל חודש' },
];

/** תחילת התקופה של המשימה ביום מסוים (null = כל הזמן). שבוע מתחיל ביום ראשון. */
export function periodStart(task, day) {
  if (task.repeat === 'week') return weekStart(day);
  if (task.repeat === 'month') return day.slice(0, 7) + '-01';
  return null;
}
export function periodLabel(task, day) {
  const p = periodStart(task, day);
  if (!p) return '';
  return task.repeat === 'week' ? `השבוע (מ-${dayLabel(p)})` : monthLabel(p.slice(0, 7));
}

const live = logs => logs.filter(l => !l.deleted).sort((a, b) => a.at.localeCompare(b.at));

/**
 * מצב המשימה ביום today (ולפי הרישומים עד אליו).
 * משימה לפי משרדים (task.offices): לכל משרד כמות משלו, והמשימה מציגה את הסכום.
 * מחזיר { period, done, doneAt, progress (up), value / prev / start (down), byOffice: Map משרד → { progress | value | done }, last, count }
 */
export function taskStatus(task, logs, today) {
  const offs = task.offices?.length ? task.offices.map(String) : null;
  const keyOf = l => (offs ? String(l.office ?? '') : '');
  const keys = offs || [''];
  const mine = live(logs.filter(l => l.task_id === task.id && l.day <= today && (!offs || keys.includes(keyOf(l)))));
  const ps = periodStart(task, today);
  const inP = ps ? mine.filter(l => l.day >= ps) : mine;
  const st = { period: ps, done: false, doneAt: null, progress: null, value: null, prev: null, start: null, last: mine.at(-1) || null, count: inP.length, byOffice: new Map() };
  const markAll = l => { if (l.op === 'done' && !offs) { st.done = true; st.doneAt = l.at; } };
  if (task.type === 'check') {
    const d = new Map(keys.map(k => [k, null]));
    for (const l of inP) { if (l.op === 'done') d.set(keyOf(l), l.at); else if (l.op === 'reopen') d.set(keyOf(l), null); }
    for (const k of keys) st.byOffice.set(k, { done: !!d.get(k) });
    st.progress = [...d.values()].filter(Boolean).length;
    if ([...d.values()].every(Boolean)) { st.done = true; st.doneAt = [...d.values()].sort().at(-1); }
  } else if (task.type === 'up') {
    const sum = new Map(keys.map(k => [k, 0]));
    for (const l of inP) if (l.op === 'add') sum.set(keyOf(l), sum.get(keyOf(l)) + (Number(l.qty) || 0));
    for (const k of keys) st.byOffice.set(k, { progress: sum.get(k) });
    st.progress = [...sum.values()].reduce((a, b) => a + b, 0);
    if (task.target > 0 && st.progress >= task.target) { st.done = true; st.doneAt = inP.filter(l => l.op === 'add').at(-1)?.at || null; }
    inP.forEach(markAll);
  } else {
    // מריצים את העדכונים לפי הסדר: הכמות של כל משרד היא העדכון האחרון שלו, והסכום הוא של כולם
    const cur = new Map();
    const total = () => (cur.size ? [...cur.values()].reduce((a, b) => a + b, 0) : null);
    let prevTotal = null, startTotal = null, lastSet = null;
    for (const l of mine) {
      if (l.op !== 'set') continue;
      if (ps && l.day >= ps && startTotal == null) startTotal = total();
      prevTotal = total();
      cur.set(keyOf(l), Number(l.value));
      lastSet = l;
    }
    st.value = total();
    st.prev = lastSet ? prevTotal : null;
    st.start = startTotal ?? (ps ? st.value : mine.find(l => l.op === 'set') ? (offs ? null : Number(mine.find(l => l.op === 'set').value)) : null);
    for (const k of keys) st.byOffice.set(k, { value: cur.has(k) ? cur.get(k) : null });
    const tgt = task.target == null || task.target === '' ? 0 : Number(task.target);
    if (st.value != null && st.value <= tgt) { st.done = true; st.doneAt = lastSet.at; }
    inP.forEach(markAll);
  }
  return st;
}

/** משימה חד-פעמית שהושלמה עוברת לרשימת "הושלמו". משימה חוזרת תמיד נשארת ברשימה. */
export const isClosed = (task, st) => task.repeat === 'none' && st.done;

/** סדר התצוגה: לפי דחיפות, ואז לפי הסדר שהמנהל קבע. משימות שבוצעו בתקופה יורדות לסוף הקבוצה. */
export function sortTasks(tasks, statusOf) {
  const pr = Object.fromEntries(PRIO.map((p, i) => [p.id, i]));
  return tasks.slice().sort((a, b) => (pr[a.prio] ?? 1) - (pr[b.prio] ?? 1)
    || (statusOf(a).done ? 1 : 0) - (statusOf(b).done ? 1 : 0)
    || (a.order ?? 0) - (b.order ?? 0) || a.created_at.localeCompare(b.created_at));
}

/** רישום חדש. done מסומן אם הרישום הזה השלים את המשימה (כדי שההיסטוריה תדע מה הושלם). */
export function makeLog(task, logs, { op, qty = null, value = null, note = '', office = null }, now = new Date()) {
  const iso = now.toISOString();
  const z = n => String(n).padStart(2, '0');
  const day = `${now.getFullYear()}-${z(now.getMonth() + 1)}-${z(now.getDate())}`;
  const rec = { id: iso + '-' + Math.random().toString(36).slice(2, 7), task_id: task.id, at: iso, day, op, qty, value, note, office, updated_at: iso };
  const before = taskStatus(task, logs, day).done;
  const after = taskStatus(task, [...logs, rec], day).done;
  rec.done = !before && after;
  return rec;
}

/** תיאור של רישום בהיסטוריה. officeName: מזהה משרד → שם. */
export function describeLog(task, l, logs, officeName = x => x) {
  const u = task?.unit ? ' ' + task.unit : '';
  const at = l.office != null && l.office !== '' ? `${officeName(l.office)}: ` : '';
  if (l.op === 'done') return at + '✓ סומן כבוצע';
  if (l.op === 'reopen') return at + '↺ הסימון בוטל';
  const same = x => x.task_id === l.task_id && String(x.office ?? '') === String(l.office ?? '');
  if (l.op === 'add') {
    const ps = task ? periodStart(task, l.day) : null;
    const all = live(logs.filter(x => x.task_id === l.task_id && x.op === 'add' && (!ps || x.day >= ps) && x.at <= l.at)).reduce((a, x) => a + (Number(x.qty) || 0), 0);
    return `${at}+${l.qty}${u} · ${task?.target > 0 ? `${all} מתוך ${task.target}` : `סה״כ ${all}`}`;
  }
  if (l.op === 'set') {
    const sets = live(logs.filter(x => same(x) && x.op === 'set'));
    const i = sets.findIndex(x => x.id === l.id);
    const prev = i > 0 ? Number(sets[i - 1].value) : null;
    const d = prev == null ? '' : Number(l.value) - prev;
    return `${at}נשארו ${l.value}${u}${d === '' ? ' (התחלה)' : d < 0 ? ` · ירד ב-${-d}` : d > 0 ? ` · עלה ב-${d}` : ' · ללא שינוי'}`;
  }
  return '';
}

/** היסטוריה: רישומים מקובצים לפי יום, מהחדש לישן. */
export function historyByDay(tasks, logs, { onlyDone = false } = {}) {
  const byId = new Map(tasks.map(t => [t.id, t]));
  const rows = live(logs).filter(l => !onlyDone || l.done).reverse();
  const days = new Map();
  for (const l of rows) {
    if (!days.has(l.day)) days.set(l.day, []);
    days.get(l.day).push({ log: l, task: byId.get(l.task_id) || null });
  }
  return [...days].map(([day, items]) => ({ day, items }));
}

/** כמה משימות הושלמו בכל שבוע (לסיכום בראש ההיסטוריה). */
export function doneCount(logs, sinceDay) {
  return live(logs).filter(l => l.day >= sinceDay && l.done).length;
}
