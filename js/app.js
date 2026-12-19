import * as db from './db.js';
import * as L from './logic.js';
import * as X from './export.js';
import * as SITE from './site.js';
import * as AB from './autobackup.js';
import * as XL from './xlsx.js';
import * as BX from './backlog-xlsx.js';
import * as HX from './hours-xlsx.js';
import { writeXlsx } from './xlsx-write.js';
import { buildOutputSheets } from './output-export.js';
import { buildBacklogSheets } from './backlog-export.js';
import { makePlanUI } from './plan-ui.js';
import { makeTasksUI } from './tasks-ui.js';

const APP_VERSION = '0.9.20';
const DEFAULT_SETTINGS = {
  id: 'main',
  age_thresholds: { orange: 60, red: 90 },
  urgency_mode: 'auto', // auto = לפי הנתונים; manual = ספים קבועים בימים
  work_days: [0, 1, 2, 3, 4], // א׳–ה׳
  computers: null, // מגיע מקובץ הפתיחה או מנתוני האתר
  backup_reminder_days: 1,
  daily_download: true,          // קובץ גיבוי יומי לתיקיית ההורדות
  inquiry_mode: 'target',        // 'target' = יעד ימים לפנייה, 'fixed' = מספר עובדים קבוע
  inquiry_target_days: 14,       // פנייה מטופלת תוך X ימים מיום יצירתה
  inquiry_people: 3,
};
const TABS = [
  { id: 'tasks', label: 'משימות', icon: '✅' },
  { id: 'load', label: 'עומס', icon: '📊' },
  { id: 'done', label: 'היסטוריה', icon: '🕓' },
  { id: 'plan', label: 'תכנון', icon: '🗓' },
  { id: 'forecast', label: 'תחזית', icon: '📉' },
  { id: 'team', label: 'צוות', icon: '👥' },
  { id: 'more', label: 'עוד', icon: '☰' },
];

/* ---------- מצב ---------- */
const S = {
  progPer: { mode: 'days', days: 30 }, progUnit: 'total', progOpen: new Set(), progQ: '',
  // בחירות תצוגה (מיון/סינון) שנשמרות במכשיר
  viewPrefs: (() => { try { return JSON.parse(localStorage.getItem('planner.view_prefs')) || {}; } catch { return {}; } })(),
  empSort: (() => { try { return JSON.parse(localStorage.getItem('planner.emp_sort')) || { k: 'units', dir: 'desc' }; } catch { return { k: 'units', dir: 'desc' }; } })(),
  progEmps: new Set((() => { try { return JSON.parse(localStorage.getItem('planner.prog_emps') || '[]').map(String); } catch { return []; } })()),
  openCards: new Set(), activity: [], actShow: 30, openHist: new Set(), histAll: new Set(),
  hours: [], offices: [], backlog: [], settings: { ...DEFAULT_SETTINGS }, site: null, siteIx: null, prefs: [], outputs: [], plans: [], intake: [], teamQuery: '',
  planId: localStorage.getItem('planner.plan') || null, planDay: null, folder: null, folderPerm: null, folderLast: null, snapshots: [],
  tab: 'tasks', // האפליקציה תמיד נפתחת על המשימות
  tasks: [], taskLogs: [], taskHist: false, taskHistDone: false,
  cumEntry: localStorage.getItem('planner.entry_cum') !== '0', // ברירת מחדל למשרד שלא נבחר לו אופן הזנה
  cumBy: (() => { try { return JSON.parse(localStorage.getItem('planner.entry_cum_by') || '{}'); } catch { return {}; } })(),
  layoutPref: localStorage.getItem('planner.layout') || 'auto',
  themePref: localStorage.getItem('planner.theme') || 'auto',
  persisted: false,
  draft: null,     // טיוטת הזנת עומס
  entryOpen: false,
};
const pref = (k, v) => localStorage.setItem('planner.' + k, v);
const lastBackup = () => localStorage.getItem('planner.last_backup_at');

const $ = (sel, root = document) => root.querySelector(sel);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmt = n => (n ?? 0).toLocaleString('he-IL');
// סף ברירת המחדל + ספים לכל משרד ולפניות (L.thFor בוחר את המתאים)
const manualTh = () => ({ ...S.settings.age_thresholds, by: S.settings.thresholds_by || {} });
const isAuto = () => S.settings.urgency_mode !== 'manual';
let autoCache = null;
/** הספים בפועל. במצב אוטומטי: משרדים לפי כל הנתונים במחלקה; פניות תמיד עם הסף שלהן. */
function th() {
  const m = manualTh();
  if (!isAuto()) return m;
  const key = S.backlog.length + '|' + S.backlog.reduce((x, r) => (r.updated_at > x ? r.updated_at : x), '') + '|' + S.offices.map(o => o.id + o.active + o.deleted).join();
  if (autoCache?.key !== key) autoCache = { key, a: L.autoThresholds(S.backlog, S.offices) };
  const a = autoCache.a;
  if (!a) return m;
  const inq = L.thFor(m, 'inquiries');
  return { orange: a.orange, red: a.red, by: { inquiries: { orange: inq.orange, red: inq.red } }, auto: true, deptAvg: a.deptAvg };
}
const activeOffices = () => S.offices.filter(o => o.active && !o.deleted).sort((a, b) => (a.sort ?? 100) - (b.sort ?? 100) || a.name.localeCompare(b.name, 'he'));

async function loadAll() {
  [S.offices, S.backlog, S.plans] = await Promise.all([db.all('offices'), db.all('backlog'), db.all('plans')]);
  const st = await db.get('settings', 'main');
  S.settings = { ...DEFAULT_SETTINGS, ...(st || {}), age_thresholds: { ...DEFAULT_SETTINGS.age_thresholds, ...(st?.age_thresholds || {}) } };
  S.outputs = (await db.all('output_import')).filter(x => !x.deleted);
  const rawSite = (await db.all('site_snapshot'))[0] || null;
  // נתוני האתר + קובצי תפוקה מאקסל (הקובץ מחליף את אותו עובד ויום, כדי שלא ייספר פעמיים)
  S.site = rawSite?.data ? { ...rawSite, data: SITE.mergeOutput(rawSite.data, S.outputs) } : rawSite;
  S.siteIx = S.site?.data ? SITE.indexSite(S.site.data) : null;
  S.prefs = (await db.all('emp_prefs')).filter(x => !x.deleted);
  S.intake = (await db.all('intake')).filter(x => !x.deleted);
  S.activity = (await db.all('activity')).sort((a, b) => b.at.localeCompare(a.at));
  S.hours = (await db.all('emp_hours')).filter(x => !x.deleted && (x.hours > 0 || x.vacation > 0 || x.sick > 0));
  S.tasks = await db.all('tasks');
  S.taskLogs = await db.all('task_log');
  S.tasksVer = (S.tasksVer || 0) + 1;
}

/* ---------- עזרי ממשק ---------- */
function toast(msg, kind = '') {
  document.querySelectorAll('.toast').forEach(x => x.remove());
  const t = document.createElement('div');
  t.className = 'toast ' + kind;
  t.textContent = msg;
  document.body.appendChild(t);
  requestAnimationFrame(() => t.classList.add('show'));
  setTimeout(() => { t.classList.remove('show'); setTimeout(() => t.remove(), 300); }, 2600);
}

/** הודעה עם כפתור (למשל „ביטול"), לכמה שניות. */
function toastAction(msg, label, fn, ms = 8000) {
  document.querySelectorAll('.toast').forEach(x => x.remove());
  const t = document.createElement('div');
  t.className = 'toast ok has-act';
  t.innerHTML = `<span>${esc(msg)}</span><button class="toast-btn">${esc(label)}</button>`;
  document.body.appendChild(t);
  requestAnimationFrame(() => t.classList.add('show'));
  const close = () => { t.classList.remove('show'); setTimeout(() => t.remove(), 300); };
  t.querySelector('button').onclick = async () => { close(); await fn(); };
  setTimeout(close, ms);
}

/* ---------- יומן פעולות ---------- */
const ACT_KEEP = 400;
const ACT_ICON = { hours: '⏱', save: '💾', delete: '🗑', restore: '↩', site: '⬆', output: '📊', merge: '🔀', backup_restore: '⏪', settings: '⚙' };
/** רושם פעולה ביומן. prev = רשומות שהוחלפו או נמחקו, כדי שאפשר יהיה להחזיר אותן. */
async function logAct(kind, text, { details = [], prev = null } = {}) {
  const now = db.nowIso();
  const rec = { id: now + '-' + Math.random().toString(36).slice(2, 7), at: now, kind, text, details, prev, updated_at: now };
  try {
    await db.put('activity', rec, true);
    S.activity.unshift(rec);
    if (S.activity.length > ACT_KEEP) for (const old of S.activity.splice(ACT_KEEP)) await db.del('activity', old.id);
  } catch (e) { console.warn('activity log', e); }
  return rec;
}
const timeLabel = iso => { const d = new Date(iso); const z = n => String(n).padStart(2, '0'); return `${d.getDate()}.${d.getMonth() + 1}.${String(d.getFullYear()).slice(2)} ${z(d.getHours())}:${z(d.getMinutes())}`; };
const officeName = id => id == null ? 'פניות' : (S.offices.find(o => o.id === id)?.name || 'משרד שנמחק');

/** מחזיר צילומי עומס שהוחלפו או נמחקו (מתוך היומן). מה שיוחלף עכשיו נשמר ביומן, כך שאפשר לחזור שוב. */
async function restoreRecords(recs, label) {
  const now = db.nowIso();
  const cur = recs.map(r => S.backlog.find(x => x.id === r.id)).filter(Boolean);
  await db.putMany('backlog', recs.map(r => { const x = { ...r, updated_at: now }; delete x.deleted; return x; }));
  S.backlog = await db.all('backlog');
  await logAct('restore', label, { prev: cur.length ? cur : null, details: recs.map(r => `${officeName(r.office_id)}: ${fmt(L.snapTotal(r))}`) });
  S.draft = null;
}

function openDialog(html, { wide = false } = {}) {
  const d = document.createElement('dialog');
  d.className = 'dlg' + (wide ? ' wide' : '');
  d.innerHTML = html;
  document.body.appendChild(d);
  d.addEventListener('close', () => d.remove());
  d.addEventListener('click', e => { if (e.target === d) d.close(); });
  d.showModal();
  return d;
}

function isDesktop() {
  if (S.layoutPref === 'phone') return false;
  if (S.layoutPref === 'desktop') return true;
  return window.matchMedia('(min-width: 900px)').matches;
}

function applyTheme() {
  const t = S.themePref === 'auto' ? (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light') : S.themePref;
  document.documentElement.dataset.theme = t;
}

/* ---------- רכיבים משותפים ---------- */

function latestLoadDate() {
  let d = null;
  for (const r of S.backlog) if (!r.deleted && (!d || r.date > d)) d = r.date;
  return d;
}

function statusLine() {
  const ld = latestLoadDate();
  const lb = lastBackup();
  const bd = L.daysSince(lb);
  return `
    <span class="stat"><span class="k">נתוני אתר</span> ${S.site ? L.dayLabel(S.site.imported_at.slice(0, 10)) : '<span class="muted">לא נטענו</span>'}</span>
    <span class="stat"><span class="k">עומס</span> ${ld ? L.dayLabel(ld) : '<span class="muted">לא הוזן</span>'}</span>
    <span class="stat ${bd === null || bd > S.settings.backup_reminder_days ? 'warn' : ''}"><span class="k">גיבוי</span> ${lb ? L.dayLabel(lb.slice(0, 10)) : 'אף פעם'}</span>`;
}

function siteBanner() {
  if (!S.site) return '';
  const d = L.daysSince(S.site.imported_at);
  if (d === null || d < 7) return '';
  return `<div class="banner warn">נתוני האתר בני ${d} ימים. כדאי לטעון קובץ »ייצוא לתכנון« חדש כדי שהשיבוץ והתחזית יהיו מעודכנים.
    <button class="btn sm" data-act="open-file">⬆ טעינה</button></div>`;
}

function backupBanner() {
  if (S.folderPerm === 'prompt') return `<div class="banner warn">הגיבוי האוטומטי לתיקייה „${esc(S.folder)}" מחכה לאישור שלך (הדפדפן מבקש אישור מחדש מדי פעם).
    <button class="btn sm" data-act="folder-allow">אישור וגיבוי</button></div>`;
  if (!S.backlog.length) return '';
  const bd = L.daysSince(lastBackup());
  if (bd !== null && bd <= S.settings.backup_reminder_days) return '';
  return `<div class="banner warn">${bd === null ? 'עוד לא נעשה גיבוי במכשיר הזה.' : `עברו ${bd} ימים מהגיבוי האחרון.`}
    <button class="btn sm" data-act="backup">⬇ גיבוי עכשיו</button></div>`;
}

/** פס גיל: כל חודש כמקטע ברוחב יחסי לכמות, בצבע לפי הגיל. */
function ageBar(r) {
  if (!r.total) return '<div class="agebar empty"></div>';
  return `<div class="agebar" role="img" aria-label="התפלגות לפי חודש כניסה">${r.months.map(m =>
    `<span class="seg ${L.levelFor(m.age, r.th || th())}" style="flex:${m.n}" title="${L.monthLabel(m.ym)}: ${m.n}"></span>`).join('')}</div>`;
}

function deltaChip(r) {
  if (r.delta === null || r.delta === undefined) return '';
  if (r.delta === 0) return `<span class="delta">ללא שינוי</span>`;
  const up = r.delta > 0;
  return `<span class="delta ${up ? 'up' : 'down'}" title="מאז ${L.dayLabel(r.prevDate)}">${up ? '▲' : '▼'} ${fmt(Math.abs(r.delta))}</span>`;
}

/** פירוט לפי חודש כניסה: במאגר / בטיפול / סה״כ, צבוע לפי גיל. */
function monthBreakdown(r) {
  if (!r.cur || !r.total) return `<div class="mbreak muted small">${r.cur ? 'אין ממתינים' : 'עוד לא הוזן עומס'}</div>`;
  const rep = r.kind === 'reports';
  const pool = r.cur.months || {}, tr = r.cur.treat || {};
  const t = r.th || th();
  const B = olderYmOf(L.todayStr());
  const oldM = r.months.filter(m => m.ym <= B), newM = r.months.filter(m => m.ym > B);
  const sumBy = (o, list) => list.reduce((a, m) => a + (Number(o[m.ym]) || 0), 0);
  const oldRow = oldM.length ? `<tr class="lvl-${L.levelFor(Math.min(...oldM.map(m => m.age)), t)}"><th>ישן יותר <span class="muted small">(עד ${L.monthLabel(B, true)})</span></th>${rep ? `<td>${fmt(sumBy(pool, oldM))}</td><td>${fmt(sumBy(tr, oldM))}</td>` : ''}<td><b>${fmt(oldM.reduce((a, m) => a + m.n, 0))}</b></td><td class="lvl-text">${Math.min(...oldM.map(m => m.age))}+ יום</td></tr>` : '';
  const rows = oldRow + newM.map(m => `<tr class="lvl-${L.levelFor(m.age, t)}"><th>${L.monthLabel(m.ym, !isDesktop())}</th>${rep ? `<td>${fmt(Number(pool[m.ym]) || 0)}</td><td>${fmt(Number(tr[m.ym]) || 0)}</td>` : ''}<td><b>${fmt(m.n)}</b></td><td class="lvl-text">${m.age} יום</td></tr>`).join('');
  return `<div class="mbreak"><table class="mb-table">
    <thead><tr><th>חודש כניסה</th>${rep ? '<th>במאגר</th><th>בטיפול</th>' : ''}<th>${rep ? 'סה״כ' : 'פתוחות'}</th><th>גיל</th></tr></thead>
    <tbody>${rows}</tbody>
    <tfoot><tr><th>סה״כ</th>${rep ? `<td>${fmt(r.pool)}</td><td>${fmt(r.treat)}</td>` : ''}<td><b>${fmt(r.total)}</b></td><td></td></tr></tfoot>
  </table><div class="muted small">נכון ל-${L.dayLabel(r.cur.date)}</div></div>`;
}
/** היסטוריית עדכונים של משרד: כל תאריך שבו המספרים השתנו. לחיצה על שורה מציגה את הפירוט של אותו יום. */
function historyBlock(r) {
  const key = cardKey(r);
  const t = r.th || th();
  const hist = L.officeHistory(S.backlog, r.kind, r.office?.id ?? null, t);
  if (!hist.length) return '';
  const all = S.histAll.has(key);
  const shown = all ? hist : hist.slice(0, 8);
  const rows = shown.map(h => {
    const hk = key + '@' + h.date;
    const open = S.openHist.has(hk);
    const d = h.delta === null ? '<span class="muted">ראשון</span>' : h.delta === 0 ? '<span class="muted">0</span>' : `<span class="delta ${h.delta > 0 ? 'up' : 'down'}">${h.delta > 0 ? '▲' : '▼'} ${fmt(Math.abs(h.delta))}</span>`;
    return `<tr class="hrow ${open ? 'open' : ''}" data-act="hist-toggle" data-key="${esc(hk)}"><th>${L.dayLabel(h.date)} <span class="muted">${open ? '▴' : '▾'}</span></th><td><b>${fmt(h.total)}</b></td><td>${d}</td><td>${fmt(h.overOrange)}</td><td>${fmt(h.overRed)}</td><td class="lvl-${h.level}"><span class="lvl-text">${h.oldestMonth ? h.oldestAge + ' יום' : '—'}</span></td></tr>
      ${open ? `<tr class="hdet"><td colspan="6">${monthBreakdown({ ...r, ...h, cur: h.snap })}</td></tr>` : ''}`;
  }).join('');
  return `<div class="mhist"><h4>היסטוריית עדכונים</h4>
    <table class="mb-table h-table">
      <thead><tr><th>תאריך</th><th>סה״כ</th><th>שינוי</th><th title="מעל ${t.orange} יום">ישנים</th><th title="מעל ${t.red} יום">ישנים מאוד</th><th>הישן ביותר</th></tr></thead>
      <tbody>${rows}</tbody>
    </table>
    ${hist.length > 8 ? `<button class="btn sm ghost" data-act="hist-all" data-key="${esc(key)}">${all ? 'הצגת פחות' : `הצגת כל ${hist.length} העדכונים`}</button>` : ''}
    <div class="muted small">מוצגים רק ימים שבהם המספרים של ${r.kind === 'inquiries' ? 'הפניות' : 'המשרד'} השתנו. לחיצה על תאריך מציגה את הפירוט לפי חודש באותו יום.</div>
  </div>`;
}
const cardKey = r => r.kind === 'inquiries' ? 'inquiries' : r.office.id;

/* ---------- מיון וסינון (בחירה נשמרת במכשיר) ---------- */
const vpref = (k, d) => S.viewPrefs[k] ?? d;
function setPref(k, v) { if (v === '' || v == null) delete S.viewPrefs[k]; else S.viewPrefs[k] = v; localStorage.setItem('planner.view_prefs', JSON.stringify(S.viewPrefs)); }
/** סרגל מיון: רשימה + כפתור כיוון. opts: [[key, label]]. */
function sortBarOf(key, opts, def, label = 'מיון') {
  const k = vpref(key + 'K', def), isName = k === 'name', dir = vpref(key + 'Dir', isName ? 'asc' : 'desc');
  return `<div class="sort-bar"><label>${label}: <select data-pref="${key}K" aria-label="${label}">${opts.map(([v, l]) => `<option value="${v}" ${k === v ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
    ${k === def && def === 'prio' ? '' : `<button class="btn sm" data-act="pref-flip" data-key="${key}Dir" title="הפיכת סדר המיון">${isName ? (dir === 'desc' ? 'א ← ת' : 'ת ← א') : dir === 'desc' ? '⬇ מהגבוה לנמוך' : '⬆ מהנמוך לגבוה'}</button>`}</div>`;
}
/** ממיין לפי ערך מספרי (חסר = בסוף) או לפי שם. */
function sortBy(list, k, dir, get, nameOf = x => x.name) {
  return [...list].sort((a, b) => {
    if (k === 'name') return (dir === 'asc' ? 1 : -1) * nameOf(a).localeCompare(nameOf(b), 'he', { numeric: true });
    const x = get(a, k), y = get(b, k);
    if (x == null && y == null) return 0;
    if (x == null) return 1; if (y == null) return -1;
    return dir === 'asc' ? x - y : y - x;
  });
}
const LOAD_SORTS = [['prio', 'דחיפות (ברירת מחדל)'], ['total', 'ממתינים'], ['pool', 'במאגר'], ['treat', 'בטיפול'], ['oldestAge', 'הישן ביותר'], ['overOrange', 'ישנים'], ['overRed', 'ישנים מאוד'], ['delta', 'שינוי מהעדכון הקודם'], ['name', 'שם המשרד']];

/** שורות העומס: הפניות לחוד, והמשרדים מדורגים לפי דחיפות (במצב „לפי הנתונים": ותיקים + המתנה מול שאר המשרדים + מגמה). */
function rankedRows() {
  const t = th();
  const rows = L.loadRows(activeOffices(), S.backlog, t);
  const inq = rows.find(r => r.kind === 'inquiries') || null;
  const offs = rows.filter(r => r.kind !== 'inquiries');
  if (t.auto) {
    const g = L.groupSnapshots(S.backlog);
    for (const r of offs) r.urg = L.officeUrgency(r, t.deptAvg, g.get(L.backlogKey('reports', r.office.id)) || []);
    const ord = { red: 0, orange: 1, green: 2, none: 3 };
    offs.sort((a, b) => ord[a.urg.level] - ord[b.urg.level] || b.urg.score - a.urg.score || b.urg.avg - a.urg.avg);
  }
  offs.forEach((r, i) => { r.rank = i + 1; }); // המקום בדירוג הדחיפות נשאר גם כשממיינים אחרת
  const k = vpref('loadK', 'prio');
  if (k !== 'prio') {
    const sorted = sortBy(offs, k, vpref('loadDir', 'desc'), (r, f) => !r.cur ? null : f === 'oldestAge' ? (r.oldestMonth ? r.oldestAge : null) : r[f]);
    offs.splice(0, offs.length, ...sorted);
  }
  return { offs, inq, any: rows.some(r => r.cur) };
}
const URG = { red: 'דחוף', orange: 'בינוני', green: 'לא דחוף' };
const urgBadge = r => r.urg && r.urg.level !== 'none' ? `<span class="urg urg-${r.urg.level}">${URG[r.urg.level]}</span>` : '';
const rowLevel = r => !r.cur ? 'none' : r.urg ? r.urg.level : r.level;

/** מתי המספרים של המשרד השתנו לאחרונה (שמירה בלי שינוי לא נחשבת עדכון). */
function lastUpdated(r) {
  const h = L.officeHistory(S.backlog, r.kind, r.office?.id ?? null, r.th || th())[0];
  if (!h) return '';
  const at = h.snap.updated_at;
  const t = at ? timeLabel(at) : L.dayLabel(h.date);
  const back = at && at.slice(0, 10) !== h.date ? ` (צילום ל-${L.dayLabel(h.date)})` : '';
  return `<div class="upd">עודכן לאחרונה ב-${t}${back}</div>`;
}

function loadCard(r, rank) {
  const oldest = r.oldestMonth ? `${L.monthLabel(r.oldestMonth)} · ${r.oldestAge} יום` : '—';
  return `
  <article class="lcard lvl-${rowLevel(r)} ${r.kind === 'inquiries' ? 'inq-card' : ''} clickable ${S.openCards.has(cardKey(r)) ? 'open' : ''}" data-act="card-toggle" data-key="${esc(cardKey(r))}" role="button" aria-expanded="${S.openCards.has(cardKey(r))}">
    <div class="lc-head">
      ${rank ? `<span class="rank">${rank}</span>` : ''}
      <h3>${esc(r.name)}${r.kind === 'inquiries' ? ' <span class="tag">כל המשרדים</span>' : ''}${lastUpdated(r)}</h3>
      ${urgBadge(r)}${deltaChip(r)}
    </div>
    <div class="lc-body">
      <div class="big"><b>${r.cur ? fmt(r.total) : '—'}</b><small>${r.kind === 'reports' && r.treat ? `${fmt(r.pool)} במאגר · ${fmt(r.treat)} בטיפול` : 'ממתינים'}</small></div>
      <div class="big"><b class="lvl-text">${r.cur ? oldest : '—'}</b><small>הישן ביותר</small></div>
    </div>
    ${ageBar(r)}
    <div class="lc-foot">${r.urg && r.urg.reasons.length ? esc(r.urg.reasons.join(' · ')) : esc(L.explainRow(r, th())) + (r.score && r.kind !== 'inquiries' ? ` · <span class="score" title="כמות מעל הסף × גיל בחודשים">עדיפות ${fmt(r.score)}</span>` : '')}<span class="lc-more">${S.openCards.has(cardKey(r)) ? 'סגירה ▴' : 'פירוט לפי חודש ▾'}</span></div>
    ${S.openCards.has(cardKey(r)) ? monthBreakdown(r) + historyBlock(r) : ''}
  </article>`;
}

function legend() {
  const t = th();
  if (t.auto) return `<div class="legend" title="לפי כל הדוחות בכל המשרדים, בעדכון האחרון"><span><i class="dot red"></i>20% הוותיקים (מעל ${t.red} יום)</span><span><i class="dot orange"></i>מעל ${t.orange} יום</span><span class="muted">ממוצע ${t.deptAvg} יום</span></div>`;
  return `<div class="legend"><span><i class="dot green"></i>עד ${t.orange} יום</span><span><i class="dot orange"></i>${t.orange + 1}–${t.red}</span><span><i class="dot red"></i>מעל ${t.red}</span></div>`;
}

/* ---------- הזנת עומס ---------- */

// בהזנת העומס: החודש הנוכחי + 4 קודמים, וכל מה שלפני כן בעמודה אחת „ישן יותר" (נשמר תחת החודש הגבולי)
const OLDER_BACK = 5;
const olderYmOf = date => L.addMonths(date.slice(0, 7), -OLDER_BACK);
/** מקפל את כל החודשים עד B (כולל) לחודש B. מחזיר את הכמויות המקופלות ואת הפירוט המקורי של הישנים. */
function foldOlder(months, B) {
  const out = {}, src = {};
  let old = 0;
  for (const [ym, n] of Object.entries(months || {})) {
    if (ym <= B) { old += Number(n) || 0; if (Number(n)) src[ym] = Number(n); } else out[ym] = n;
  }
  if (old) out[B] = old;
  return { out, src };
}
function foldDraft(d) {
  const B = d.olderYm || olderYmOf(d.date);
  d.olderYm = B;
  d.olderSrc = d.olderSrc || { cells: {}, treat: {} };
  for (const f of ['cells', 'treat']) for (const k of Object.keys(d[f] || {})) {
    const a = foldOlder(d[f][k], B); d[f][k] = a.out;
    if (!d.olderSrc[f][k] && Object.keys(a.src).length) d.olderSrc[f][k] = a.src;
    if (d.orig[f]?.[k]) d.orig[f][k] = foldOlder(d.orig[f][k], B).out;
  }
  return d;
}

function newDraft() {
  const date = L.todayStr();
  const g = L.groupSnapshots(S.backlog);
  // cells: "במאגר" (ולפניות: כל הפתוחות). treat: "בטיפול" (משרדים בלבד).
  const cells = {}, treat = {};
  const targets = [...activeOffices().map(o => ({ kind: 'reports', id: o.id })), { kind: 'inquiries', id: null }];
  for (const t of targets) {
    const k = L.backlogKey(t.kind, t.id);
    const last = (g.get(k) || [])[0];
    cells[k] = { ...(last?.months || {}) };
    if (t.kind === 'reports') treat[k] = { ...(last?.treat || {}) };
  }
  const copy = x => JSON.parse(JSON.stringify(x));
  return foldDraft({ date, cells, treat, orig: { cells: copy(cells), treat: copy(treat) }, extra: 0 });
}

function draftMonths() {
  const B = S.draft.olderYm || olderYmOf(S.draft.date);
  const cur = S.draft.date.slice(0, 7);
  const cols = [];
  for (let ym = B; ym <= cur; ym = L.addMonths(ym, 1)) cols.push(ym);
  return cols;
}

function entryTable() {
  const d = S.draft;
  const months = draftMonths();
  const rows = [
    ...activeOffices().flatMap(o => [
      { k: L.backlogKey('reports', o.id), f: 'cells', name: o.name, sub: 'במאגר', first: true },
      { k: L.backlogKey('reports', o.id), f: 'treat', name: '', sub: 'בטיפול' },
    ]),
    { k: L.backlogKey('inquiries', null), f: 'cells', name: 'פניות', sub: 'פתוחות', sep: true, first: true },
  ];
  syncCum();
  const cell = (k, f, ym) => {
    const v = d[f][k]?.[ym];
    const o = d.orig[f][k]?.[ym];
    const changed = (Number(v) || 0) !== (Number(o) || 0);
    if (!isCumRow(k)) return `<td><input class="num ${changed ? 'changed' : ''}" inputmode="numeric" pattern="[0-9]*" data-k="${k}" data-f="${f}" data-ym="${ym}" value="${v ? esc(v) : ''}" placeholder="0" aria-label="${ym}"></td>`;
    const c = d.cum[f][k]?.[ym];
    const bad = d.cumErr.has(f + '|' + k + '|' + ym);
    return `<td><input class="num ${changed ? 'changed' : ''} ${bad ? 'bad' : ''}" inputmode="numeric" pattern="[0-9]*" data-k="${k}" data-f="${f}" data-ym="${ym}" value="${c ? esc(c) : ''}" placeholder="${cumCarry(f, k, ym)}" aria-label="מ-1 ב${L.monthLabel(ym)} ואילך"><div class="cdiff" data-diff="${f}|${k}|${ym}">${cdiffText(f, k, ym)}</div></td>`;
  };
  const rowTotal = (k, f) => Object.values(d[f][k] || {}).reduce((a, b) => a + (Number(b) || 0), 0);
  return `
  <div class="entry-wrap">
    <table class="entry">
      <thead><tr><th class="sticky">משרד</th>${months.map(ym => {
        const lvl = L.levelFor(L.monthAgeDays(ym, d.date), th());
        const [yy, mm] = ym.split('-');
        if (ym === d.olderYm) return `<th class="m older lvl-${lvl}">ישן יותר<small class="from">עד סוף ${L.monthLabel(ym, true)}</small></th>`;
        return `<th class="m lvl-${lvl}">${L.monthLabel(ym, true)}<small class="from">מ-1.${Number(mm)}</small></th>`;
      }).join('')}<th class="tot">סה״כ</th></tr></thead>
      <tbody>${rows.map(r => `<tr class="${r.sep ? 'sep' : ''} ${r.first ? 'first' : 'sub'}"><th class="sticky">${r.name ? `<b>${esc(r.name)}</b> ` : ''}<span class="subl">${r.sub}</span>${r.first ? `<button class="mode-chip ${isCumRow(r.k) ? 'on' : ''}" data-act="row-cum" data-k="${esc(r.k)}" title="אופן ההזנה למשרד הזה. לחיצה מחליפה.">${isCumRow(r.k) ? 'מצטבר' : 'לפי חודש'}</button>` : ''}</th>${months.map(ym => cell(r.k, r.f, ym)).join('')}<td class="tot" data-tot="${r.f}|${r.k}">${fmt(rowTotal(r.k, r.f))}</td></tr>`).join('')}</tbody>
    </table>
  </div>
  <div class="entry-actions">
    <span class="muted small"><b>ישן יותר</b> = כל הדוחות מ-${L.monthLabel(d.olderYm)} ולפני כן, בעמודה אחת.</span>
    <span class="muted small">לכל משרד בוחרים אופן הזנה בכפתור שליד השם: <b>מצטבר</b> = רושמים כמה יש מ-1.12 ואילך, מ-1.11 ואילך וכן הלאה, והאפליקציה מחשבת את ההפרש לכל חודש (המספר הקטן מתחת). <b>לפי חודש</b> = רושמים כמה יש מכל חודש. המעבר לא מוחק נתונים.</span>
    <span class="muted small">המספרים הועתקו מהעדכון הקודם. מתקנים רק מה שהשתנה. „בטיפול" = כבר אצל עובד; „במאגר" = עוד לא נלקח.</span>
  </div>`;
}

/** כמה תאים שונו מהעדכון הקודם (עוד לא נשמרו). */
function draftChanges(d = S.draft) {
  if (!d) return 0;
  let n = 0;
  for (const f of ['cells', 'treat']) {
    const keys = new Set([...Object.keys(d[f] || {}), ...Object.keys(d.orig[f] || {})]);
    for (const k of keys) {
      const a = d[f][k] || {}, b = d.orig[f][k] || {};
      for (const ym of new Set([...Object.keys(a), ...Object.keys(b)])) if ((Number(a[ym]) || 0) !== (Number(b[ym]) || 0)) n++;
    }
  }
  return n;
}
const DRAFT_KEY = 'planner.draft';
let draftTimer = null;
/** טיוטה במכשיר: נשמרת תוך כדי הקלדה, כדי ששום דבר לא יאבד אם הדף נסגר. */
function storeDraftNow() {
  const d = S.draft;
  if (!d) return;
  if (!draftChanges(d)) { localStorage.removeItem(DRAFT_KEY); return; }
  localStorage.setItem(DRAFT_KEY, JSON.stringify({ saved_at: new Date().toISOString(), date: d.date, cells: d.cells, treat: d.treat, orig: d.orig, olderYm: d.olderYm, olderSrc: d.olderSrc }));
}
function storeDraft() { clearTimeout(draftTimer); draftTimer = setTimeout(storeDraftNow, 300); }
function dropStoredDraft() { clearTimeout(draftTimer); localStorage.removeItem(DRAFT_KEY); S.draftRestored = null; }
/** טיוטה חדשה, או זו שלא נשמרה בפעם הקודמת. */
function startDraft() {
  try {
    const x = JSON.parse(localStorage.getItem(DRAFT_KEY) || 'null');
    if (x && x.cells && x.orig) {
      const d = foldDraft({ date: x.date || L.todayStr(), cells: x.cells, treat: x.treat || {}, orig: x.orig, extra: 0, olderYm: x.olderYm, olderSrc: x.olderSrc });
      if (draftChanges(d)) { S.draftRestored = x.saved_at; return d; }
    }
  } catch { /* טיוטה פגומה: מתעלמים */ }
  localStorage.removeItem(DRAFT_KEY);
  S.draftRestored = null;
  return newDraft();
}
function dirtyText() { const n = draftChanges(); return n ? `${n} ${n === 1 ? 'שינוי' : 'שינויים'} עוד לא ${n === 1 ? 'נשמר' : 'נשמרו'}` : ''; }
function updateDirty() {
  const n = draftChanges();
  document.querySelectorAll('.entry-save').forEach(x => x.classList.toggle('dirty', n > 0));
  document.querySelectorAll('#dirty-n').forEach(x => { x.textContent = dirtyText(); });
}
/** יציאה מההזנה: אם יש שינויים שלא נשמרו, שואלים. מחזיר 'save' | 'discard' | 'stay'. */
function askUnsaved() {
  if (!draftChanges()) return Promise.resolve('discard');
  return new Promise(res => {
    const dlg = openDialog(`<h2>יש שינויים שלא נשמרו</h2><p>${esc(dirtyText())}. מה לעשות?</p>
      <div class="btn-row end"><button class="btn primary" data-r="save">💾 שמירה</button><button class="btn ghost danger" data-r="discard">יציאה בלי לשמור</button><button class="btn ghost" data-r="stay">להישאר</button></div>`);
    let done = false;
    dlg.addEventListener('click', e => { const b = e.target.closest('[data-r]'); if (b) { done = true; dlg.close(); res(b.dataset.r); } });
    dlg.addEventListener('close', () => { if (!done) res('stay'); });
  });
}

function entryForm({ inline = false } = {}) {
  if (!S.draft) S.draft = startDraft();
  return `
  <div class="entry-form ${inline ? 'inline' : ''}">
    ${S.draftRestored ? `<div class="banner warn">חזרת לטיוטה שלא נשמרה מ-${esc(timeLabel(S.draftRestored))}. <button class="btn sm ghost" data-act="draft-drop">מחיקת הטיוטה</button></div>` : ''}
    <div class="entry-top">
      <label>תאריך הצילום <input type="date" id="entry-date" value="${S.draft.date}" max="${L.todayStr()}"></label>
      <button class="btn sm" data-act="entry-xlsx" title="טבלה מסוכמת: משרד × חודש כניסה → מספר דוחות">📄 מילוי מאקסל</button>
      ${inline ? '' : legend()}
    </div>
    <div id="entry-table">${entryTable()}</div>
    <div class="entry-save ${draftChanges() ? 'dirty' : ''}">
      <button class="btn primary" data-act="entry-save">💾 שמירת צילום מצב</button>
      <span id="dirty-n" class="dirty-n">${dirtyText()}</span>
      ${inline ? '<button class="btn ghost" data-act="entry-reset">ביטול שינויים</button>' : '<button class="btn ghost" data-act="entry-close">ביטול</button>'}
    </div>
  </div>`;
}

/** מצייר מחדש את טבלת ההזנה בלי לקפוץ: שומר על מיקום הגלילה. */
function redrawEntryTable() {
  const w0 = $('#entry-table .entry-wrap');
  const pos = w0 ? [w0.scrollLeft, w0.scrollTop] : null;
  const y = window.scrollY;
  $('#entry-table').innerHTML = entryTable();
  const w = $('#entry-table .entry-wrap');
  if (w && pos) { w.scrollLeft = pos[0]; w.scrollTop = pos[1]; }
  window.scrollTo(0, y);
}
/** הטקסט הקטן מתחת לתא המצטבר: כמה מהחודש הזה, או למה זה שגוי. */
function cdiffText(f, k, ym) {
  const d = S.draft;
  if (d.cumErr.has(f + '|' + k + '|' + ym)) { const n = L.addMonths(ym, 1); return `פחות מ-1.${Number(n.slice(5))}`; }
  const v = d[f][k]?.[ym];
  return v ? `בחודש: ${fmt(v)}` : '';
}
/** הזנה מצטברת: לכל שורה, C(חודש) = כמה יש מה-1 באותו חודש ואילך. */
/** הערך המצטבר בפועל של תא (גם כשהוא ריק: כמו החודש החדש ממנו). */
function cumCarry(f, k, ym) {
  const c = S.draft.cum?.[f]?.[k] || {};
  let v = 0;
  for (const m of [...draftMonths()].reverse()) { if (c[m] != null) v = Math.max(v, c[m]); if (m === ym) return v; }
  return v;
}
function isCumRow(k) { return S.cumBy[k] ?? S.cumEntry; }
function syncCum() {
  const d = S.draft;
  if (d.cum) return;
  d.cum = { cells: {}, treat: {} };
  d.cumErr = new Set();
  for (const f of ['cells', 'treat']) for (const k of Object.keys(d[f])) buildCumRow(f, k);
}
/** בונה את הערכים המצטברים של שורה מתוך הכמויות לפי חודש. */
function buildCumRow(f, k) {
  const d = S.draft;
  const row = d[f][k] || {};
  const c = {};
  let acc = 0;
  // רק חודשים שיש בהם דוחות מקבלים ערך; חודש בלי דוחות נשאר ריק ו„הולך אחרי" החודש החדש ממנו (מוצג באפור)
  for (const ym of [...draftMonths()].reverse()) { const n = Number(row[ym]) || 0; acc += n; if (n) c[ym] = acc; }
  d.cum[f][k] = c;
}
/** מחשב מחדש את הכמות לכל חודש מתוך הערכים המצטברים של השורה. תא ריק = כמו החודש שאחריו (0 בחודש הזה). */
function recomputeCumRow(f, k) {
  const d = S.draft;
  const c = d.cum[f][k] || {};
  const row = {};
  let newer = 0;
  for (const ym of [...draftMonths()].reverse()) {
    d.cumErr.delete(f + '|' + k + '|' + ym);
    const C = c[ym] != null ? c[ym] : newer;
    const diff = C - newer;
    if (diff < 0) d.cumErr.add(f + '|' + k + '|' + ym);
    else if (diff > 0) row[ym] = diff;
    newer = Math.max(C, newer);
  }
  d[f][k] = row;
}

function bindEntry(root) {
  root.addEventListener('input', e => {
    const inp = e.target.closest('input.num');
    if (inp) {
      const v = inp.value.replace(/[^\d]/g, '');
      if (v !== inp.value) inp.value = v;
      const { k, ym, f } = inp.dataset;
      const box = S.draft[f];
      box[k] = box[k] || {};
      if (isCumRow(k)) {
        const cb = S.draft.cum[f];
        cb[k] = cb[k] || {};
        if (v === '') delete cb[k][ym]; else cb[k][ym] = Number(v);
        recomputeCumRow(f, k);
        // עדכון כל התאים בשורה: ההפרש, סימון שינוי ושגיאה
        root.querySelectorAll(`input.num[data-f="${f}"][data-k="${CSS.escape(k)}"]`).forEach(x => {
          const y = x.dataset.ym, val = S.draft[f][k][y], bad = S.draft.cumErr.has(f + '|' + k + '|' + y);
          x.classList.toggle('changed', (Number(val) || 0) !== (Number(S.draft.orig[f][k]?.[y]) || 0));
          x.classList.toggle('bad', bad);
          x.placeholder = cumCarry(f, k, y);
          const dv = x.parentElement.querySelector('.cdiff');
          if (dv) dv.textContent = cdiffText(f, k, y);
        });
      } else {
        if (v === '' || v === '0') delete box[k][ym]; else box[k][ym] = Number(v);
        if (S.draft.cum) buildCumRow(f, k);
        inp.classList.toggle('changed', (Number(v) || 0) !== (Number(S.draft.orig[f][k]?.[ym]) || 0));
      }
      const tot = root.querySelector(`[data-tot="${CSS.escape(f + '|' + k)}"]`);
      if (tot) tot.textContent = fmt(Object.values(S.draft[f][k]).reduce((a, b) => a + (Number(b) || 0), 0));
    }
    if (e.target.id === 'entry-date') S.draft.date = e.target.value || L.todayStr();
    updateDirty(); storeDraft();
  });
  root.addEventListener('focusin', e => { if (e.target.matches('input.num')) e.target.select(); });
}

async function saveDraft() {
  const d = S.draft;
  if (!d.date) return toast('צריך לבחור תאריך', 'err');
  if (d.cumErr?.size) return toast('יש חודש שבו הכמות המצטברת קטנה מהחודש שאחריו (מסומן באדום). צריך לתקן לפני שמירה.', 'err');
  const recs = [];
  const now = db.nowIso();
  for (const [k, months] of Object.entries(d.cells)) {
    const [kind, oid] = k.split('|');
    const office_id = oid === 'all' ? null : oid;
    const clean = o => { const c = {}; for (const [ym, n] of Object.entries(o || {})) if (Number(n) > 0) c[ym] = Number(n); return c; };
    // „ישן יותר" שלא השתנה: שומרים את הפירוט המקורי לפי חודש (כדי שחישוב זמן ההמתנה יישאר מדויק)
    const unfold = (f, m) => {
      const B = d.olderYm, src = d.olderSrc?.[f]?.[k];
      const c = clean(m);
      if (!B || !src) return c;
      const srcTot = Object.values(src).reduce((a, b) => a + b, 0);
      if ((c[B] || 0) !== srcTot) return c;
      delete c[B];
      return { ...src, ...c };
    };
    const rec = { id: L.backlogId(kind, office_id, d.date), date: d.date, kind, office_id, months: unfold('cells', months), updated_at: now };
    if (kind === 'reports') rec.treat = unfold('treat', d.treat[k]);
    recs.push(rec);
  }
  // מה השתנה בכל שורה, ומה מוחלף (שמירה נוספת באותו יום): הכול נרשם ביומן
  const details = [], prev = [];
  const sig = r => JSON.stringify([r?.months || {}, r?.treat || {}]);
  for (const rec of recs) {
    const old = S.backlog.find(r => r.id === rec.id && !r.deleted);
    if (old && sig(old) !== sig(rec)) prev.push(old);
    const k = L.backlogKey(rec.kind, rec.office_id);
    const before = old || (L.groupSnapshots(S.backlog).get(k) || []).find(r => r.date < rec.date);
    const a = before ? L.snapTotal(before) : 0, b = L.snapTotal(rec);
    if ((!before && b) || (before && sig(before) !== sig(rec))) details.push(`${officeName(rec.office_id)}: ${before ? `היה ${fmt(a)}, עכשיו ${fmt(b)}` : `${fmt(b)} (ראשון)`}${before && a === b ? ' (שינוי בחלוקה לחודשים)' : ''}`);
  }
  await db.putMany('backlog', recs);
  S.backlog = await db.all('backlog');
  const sameDay = prev.length ? ` · החליף שמירה קודמת מהיום (${timeLabel(prev[0].updated_at).split(' ')[1]})` : '';
  await logAct('save', `עדכון עומס ל-${L.dayLabel(d.date)}: ${details.length ? `${details.length} ${details.length === 1 ? 'שורה השתנתה' : 'שורות השתנו'}` : 'בלי שינויים'}${sameDay}`, { details, prev: prev.length ? prev : null });
  dropStoredDraft();
  S.draft = null;
  S.entryOpen = false;
  toast(`נשמר צילום מצב ל-${L.dayLabel(d.date)}`, 'ok');
  render();
}

/* ---------- טלפון ---------- */

/** מסך פתיחה: אין עדיין שום נתון במכשיר. */
function welcome() {
  return `<section class="panel welcome">
    <h2>ברוך הבא</h2>
    <p>אין עדיין נתונים במכשיר הזה. כל הנתונים נשמרים רק כאן, ומגיעים מקובץ:</p>
    <ul>
      <li><b>קובץ גיבוי</b>: האפליקציה שומרת כל יום קובץ <code>planner_backup_תאריך.json</code> בתיקיית <b>הורדות</b>. אם נמחקו נתוני הגלישה — פותחים את הקובץ עם התאריך האחרון.</li>
      <li><b>קובץ »ייצוא לתכנון«</b> מאתר הנוכחות</li>
    </ul>
    <button class="btn primary wide" data-act="restore">⬆ שחזור מקובץ</button>
    <p class="muted small">אפשר גם להוסיף משרדים ידנית בלשונית „עוד" ← משרדים.</p>
  </section>`;
}
const isEmpty = () => !S.offices.some(o => !o.deleted) && !S.backlog.length;

function phoneLoad() {
  if (isEmpty()) return welcome();
  const { offs, inq, any } = rankedRows();
  return `
    ${backupBanner()}${siteBanner()}
    <button class="btn primary huge" data-act="entry-open">✏️ עדכון עומס</button>
    ${any && inq ? `<div class="section-head"><h2>פניות</h2><span class="muted small">קטגוריה נפרדת, עם סף משלה</span></div><div class="cards">${loadCard(inq, 0)}</div>` : ''}
    ${any ? `<div class="section-head"><h2>משרדים: במה לטפל קודם</h2>${legend()}</div>` : `<div class="empty-state"><p>עוד לא הוזן עומס.</p><p class="muted">לוחצים על „עדכון עומס" ומזינים לכל משרד כמה דוחות במאגר וכמה בטיפול מכל חודש כניסה.</p></div>`}
    ${any && offs.length > 1 ? sortBarOf('load', LOAD_SORTS, 'prio') : ''}
    <div class="cards">${any ? offs.map(r => loadCard(r, r.rank)).join('') : ''}</div>`;
}

function phoneEntry() {
  return `<div class="sheet-head"><button class="icon-btn" data-act="entry-close" aria-label="חזרה">→</button><h2>עדכון עומס</h2></div>
    ${entryForm()}`;
}

function comingSoon(title, stage, what) {
  return `<div class="soon"><h2>${title}</h2><span class="stage">שלב ${stage}</span><p>${what}</p></div>`;
}


const TUI = makeTasksUI({ S, esc, fmt, db, render: () => render(), toast: (m, k) => toast(m, k), toastAction: (...a) => toastAction(...a), openDialog: (...a) => openDialog(...a), activeOffices: () => activeOffices(), officeName: id => S.offices.find(o => String(o.id) === String(id))?.name || 'משרד שנמחק' });
const PUI = makePlanUI({ S, esc, fmt, db, th: () => th(), render: () => render(), toast: (m, k) => toast(m, k), shareOrDownload: (...a) => shareOrDownload(...a) });

function exportPanel() {
  const has = S.backlog.some(r => !r.deleted);
  return `
  <section class="panel export-panel">
    <h2>ייצוא נתונים למצגת</h2>
    <p class="muted small">הנתונים העדכניים, השינוי מהעדכון הקודם והמגמה לאורך זמן. הקובץ נשמר במכשיר, ואתה בוחר לאן להעביר אותו.</p>
    <div class="export-grid">
      <button class="btn" data-act="export-xlsx" ${has ? '' : 'disabled'}><b>📊 קובץ אקסל</b><small>מצב נוכחי, מאגר ובטיפול לפי חודש, היסטוריה ומגמה</small></button>
      <button class="btn" data-act="export-md" ${has ? '' : 'disabled'}><b>📝 סיכום טקסט</b><small>להדבקה ב-Claude, ChatGPT, Gamma, Copilot</small></button>
      <button class="btn" data-act="export-json" ${has ? '' : 'disabled'}><b>{ } JSON</b><small>לכלים שקוראים נתונים מובנים</small></button>
    </div>
    ${has ? '' : '<p class="muted small">צריך קודם להזין עומס.</p>'}
  </section>`;
}

function moreView() {
  return `
  ${exportPanel()}
  <section class="panel">
    <h2>נתונים מהאתר</h2>
    ${siteSummary()}
    <button class="btn wide" data-act="open-file">⬆ טעינת נתונים מהאתר</button>
    <p class="muted small">באתר הנוכחות: הגדרות ← »⬇ ייצוא לתכנון«. שולחים את הקובץ לעצמך ופותחים אותו כאן. אפשר לטעון באותו כפתור גם קובץ תפוקה חודשי מהאתר (output_חודש.xlsx).</p>
    ${outputsList()}
  </section>
  <section class="panel">
    <h2>גיבוי והעברה בין מכשירים</h2>
    <p class="muted small">אין סנכרון אוטומטי. מורידים קובץ גיבוי, שולחים אותו לעצמך במייל ופותחים אותו במכשיר השני.</p>
    <div class="btn-row">
      <button class="btn" data-act="backup">⬇ גיבוי</button>
      ${navigator.canShare ? '<button class="btn" data-act="backup-share">✉ שליחה במייל</button>' : ''}
      <button class="btn" data-act="restore">⬆ שחזור / מיזוג</button>
    </div>
    <p class="small">גיבוי אחרון במכשיר הזה: <b>${lastBackup() ? L.dayLabel(lastBackup().slice(0, 10)) : 'אף פעם'}</b></p>
  </section>
  ${autoBackupView()}
  ${activityView()}
  ${historyView()}
  ${settingsView()}
  <section class="panel">
    <h2>על האפליקציה</h2>
    <p class="small">גרסה ${APP_VERSION}. כל הנתונים נשמרים רק במכשיר הזה. ${S.persisted ? '✅ הדפדפן התחייב לא למחוק אותם.' : '⚠️ הדפדפן עדיין לא התחייב לא למחוק את הנתונים. התקנה כאפליקציה (במסך הבית) בדרך כלל פותרת את זה.'}</p>
  </section>`;
}

function autoBackupView() {
  const snaps = S.snapshots.filter(x => x.id !== 'before-restore');
  const before = S.snapshots.find(x => x.id === 'before-restore');
  const folder = AB.folderSupported() ? `
    <h3>קובץ יומי לתיקייה במחשב</h3>
    ${S.folder ? `<p class="small">תיקייה: <b>${esc(S.folder)}</b>. ${S.folderLast ? `נכתב לאחרונה: ${L.dayLabel(S.folderLast.at.slice(0, 10))} (${esc(S.folderLast.name)})` : 'עוד לא נכתב קובץ.'}</p>
      <div class="btn-row"><button class="btn sm" data-act="folder-now">גיבוי לתיקייה עכשיו</button><button class="btn sm ghost" data-act="folder-choose">החלפת תיקייה</button><button class="btn sm ghost" data-act="folder-forget">הפסקה</button></div>`
      : `<p class="small muted">בוחרים פעם אחת תיקייה (למשל תיקייה ב-OneDrive או Google Drive במחשב), ובכל יום שפותחים את האפליקציה נשמר בה קובץ גיבוי.</p>
      <button class="btn" data-act="folder-choose">📁 בחירת תיקייה</button>`}`
    : '';
  const dl = `<h3>קובץ יומי בתיקיית ההורדות</h3>
    <p class="small">${S.settings.daily_download ? `✅ פועל: בפתיחה הראשונה בכל יום יורד קובץ <code>planner_backup_תאריך.json</code> לתיקיית <b>הורדות</b> (בטלפון: „קבצים" ← „הורדות"). הקבצים נשארים גם אחרי מחיקת נתוני גלישה.${localStorage.getItem('planner.auto_dl') ? ` אחרון: ${L.dayLabel(localStorage.getItem('planner.auto_dl'))}.` : ''}` : 'כבוי (אפשר להפעיל בהגדרות).'}</p>
    <p class="small muted">כדאי למחוק מדי פעם קבצים ישנים מתיקיית ההורדות. מספיק להשאיר את האחרונים.</p>`;
  return `<section class="panel">
    <h2>גיבוי אוטומטי</h2>
    <p class="small">בכל יום שפותחים את האפליקציה נשמר עותק בתוך המכשיר (${snaps.length} מתוך 7 שמורים). אפשר לחזור לכל אחד מהם.</p>
    <ul class="office-list">${snaps.map(x => `<li><span>${L.dayLabel(x.id)} · ${fmt(x.size)} רשומות</span><button class="btn sm ghost" data-act="snap-restore" data-id="${x.id}">חזרה לנקודה הזו</button></li>`).join('')}
      ${before ? `<li><span>לפני השחזור האחרון (${L.dayLabel(before.created_at.slice(0, 10))})</span><button class="btn sm ghost" data-act="snap-restore" data-id="before-restore">ביטול השחזור</button></li>` : ''}</ul>
    ${dl}${folder}
  </section>`;
}

function outputsList() {
  if (!S.outputs.length) return '';
  return `<h3>תפוקה שנטענה מאקסל</h3><ul class="office-list">${[...S.outputs].sort((a, b) => b.id.localeCompare(a.id)).map(o => `<li><span>${L.monthLabel(o.id)}${(() => { const ds = o.rows.map(t => t[0]).sort(); return ds.length ? ` <b>(${shortDay(ds[0])}–${shortDay(ds[ds.length - 1])})</b>` : ''; })()} · ${fmt(o.rows.length)} שורות · ${fmt(o.reports)} דוחות · ${fmt(o.inquiries)} פניות <span class="muted small">${esc(o.file || '')}</span></span>
    <button class="btn sm ghost" data-act="output-del" data-id="${esc(o.id)}">הסרה</button></li>`).join('')}</ul>`;
}

function siteSummary() {
  if (!S.site) return '<p class="small muted">עוד לא נטענו נתונים מהאתר.</p>';
  const x = SITE.describeSite(S.site.data);
  return `<p class="small">נטען קובץ מ-<b>${L.dayLabel(x.today)}</b>: ${x.active} עובדים פעילים, ${x.cities} משרדים, ${x.topics} נושאי הדרכה. עבודה עתידית עד ${L.dayLabel(x.to)}.</p>`;
}

function teamView({ wide = false } = {}) {
  if (!S.siteIx) return comingSoon('צוות', 2, 'טוענים את קובץ »ייצוא לתכנון« מאתר הנוכחות, ואז רואים כאן לכל עובד מה הוא יודע, באילו משרדים הוא עובד, כמה הוא מוציא ביום ומתי הוא עובד בשבועיים הקרובים.');
  const q = S.teamQuery.trim();
  const M = PUI.modelOrNull();
  const allCards = S.site.data.employees.filter(e => e.active).map(e => SITE.employeeCard(S.siteIx, e, S.offices));
  // סינון: קבוצה, משרד, מסלול
  const fG = vpref('teamGroup', ''), fO = vpref('teamOff', ''), fT = vpref('teamTrack', '');
  const groupsAll = [...new Set(allCards.flatMap(c => c.groups))].sort((a, b) => a.localeCompare(b, 'he'));
  const officesAll = [...new Set(allCards.flatMap(c => c.cities.map(x => x.name)))].sort((a, b) => a.localeCompare(b, 'he'));
  const trackOf = c => M?.empById.get(c.id)?.track || null;
  const filtered = allCards.filter(c => (!q || c.name.includes(q)) && (!fG || (fG === '-' ? !c.groups.length : c.groups.includes(fG))) && (!fO || c.cities.some(x => x.name === fO)) && (!fT || trackOf(c) === fT));
  // מיון
  const rate = (c, kind) => { const o = c.outputs.filter(x => x.kind === kind); const d = o.reduce((a, x) => a + x.days, 0); return d ? o.reduce((a, x) => a + x.avg * x.days, 0) / d : null; };
  const TEAM_SORTS = [['name', 'שם'], ['rep', 'דוחות ליום'], ['inq', 'פניות ליום'], ['upcoming', 'ימי עבודה ב-14 יום'], ['arrival', 'אחוז הגעה'], ['topics', 'כמה נושאים יודע']];
  const tk = vpref('teamK', 'name');
  const cards = sortBy(filtered, tk, vpref('teamDir', tk === 'name' ? 'asc' : 'desc'), (c, k) => k === 'rep' ? rate(c, 'reports') : k === 'inq' ? rate(c, 'inquiries') : k === 'upcoming' ? c.upcoming.length : k === 'arrival' ? (c.arrival ? c.arrival.rate : null) : k === 'topics' ? c.topics.length : null);
  const nFilt = [fG, fO, fT].filter(Boolean).length;
  const filterBar = `<div class="sort-bar filter-bar">
    ${groupsAll.length ? `<label>קבוצה: <select data-pref="teamGroup"><option value="">הכול</option>${groupsAll.map(g => `<option ${fG === g ? 'selected' : ''}>${esc(g)}</option>`).join('')}<option value="-" ${fG === '-' ? 'selected' : ''}>בלי קבוצה</option></select></label>` : ''}
    ${officesAll.length ? `<label>משרד: <select data-pref="teamOff"><option value="">הכול</option>${officesAll.map(o => `<option ${fO === o ? 'selected' : ''}>${esc(o)}</option>`).join('')}</select></label>` : ''}
    ${M ? `<label>מסלול: <select data-pref="teamTrack"><option value="">הכול</option><option value="reports" ${fT === 'reports' ? 'selected' : ''}>דוחות</option><option value="inquiries" ${fT === 'inquiries' ? 'selected' : ''}>פניות</option></select></label>` : ''}
    ${nFilt ? `<button class="btn sm ghost" data-act="team-filt-clear">✕ ניקוי סינון</button>` : ''}</div>
    ${sortBarOf('team', TEAM_SORTS, 'name')}`;
  const trackSel = c => {
    const e = M?.empById.get(c.id);
    if (!e) return '';
    const auto = e.trackAuto === 'inquiries' ? 'פניות' : 'דוחות';
    const v = e.trackManual ? e.track : '';
    return `<select class="track-sel" data-track="${c.id}" aria-label="מסלול של ${esc(c.name)}">
      <option value="" ${v === '' ? 'selected' : ''}>אוטומטי: ${auto}</option>
      <option value="inquiries" ${v === 'inquiries' ? 'selected' : ''}>פניות</option>
      <option value="reports" ${v === 'reports' ? 'selected' : ''}>דוחות</option></select>`;
  };
  const trackHint = c => { const e = M?.empById.get(c.id); return e ? `<span class="muted small">${e.inqDays} ימי פניות · ${e.repDays} ימי דוחות ב-60 יום</span>` : ''; };
  const rateOf = (c, kind) => { const o = c.outputs.filter(x => x.kind === kind); if (!o.length) return '—'; const d = o.reduce((a, x) => a + x.days, 0); return `<b>${Math.round(o.reduce((a, x) => a + x.avg * x.days, 0) / d * 10) / 10}</b> <span class="muted small">(${d} ימים)</span>`; };
  const offs = c => c.cities.length ? c.cities.map(x => `${x.is_default ? '★ ' : ''}${esc(x.name)}`).join(', ') : '<span class="muted">—</span>';
  const pct = a => a ? `${Math.round(a.rate * 100)}%` : '—';
  const outs = c => c.outputs.length ? c.outputs.filter(o => o.kind === 'reports').slice(0, 3).map(o => `${esc(o.name)} <b>${o.avg}</b>`).join(' · ') : '<span class="muted">אין נתוני תפוקה</span>';
  const knows = c => c.topics.length ? c.topics.map(t => `<span class="chip-s ${t.proficient ? 'pro' : ''}" title="${t.proficient ? 'שולט' : 'עבר הדרכה'}">${esc(t.name)}</span>`).join('') : '<span class="muted small">אין סימונים</span>';
  const byMonth = SITE.outputByMonth(S.site.data).filter(x => x.ym <= S.site.data.today.slice(0, 7));
  const outTable = `<details class="out-month"><summary>תפוקה שנטענה מהאתר, לפי חודש (${byMonth.length ? `${L.monthLabel(byMonth.at(-1).ym)} – ${L.monthLabel(byMonth[0].ym)}` : 'אין'})</summary>
    <p class="muted small">אמור להתאים לקובץ התפוקה החודשי של האתר (output_חודש.xlsx). חודש שחסר כאן — אפשר לטעון את קובץ האקסל שלו ב„⬆ שחזור / טעינה".</p>
    <div class="team-table-wrap"><table class="team-table"><thead><tr><th>חודש</th><th>שורות</th><th>דוחות</th><th>פניות</th></tr></thead>
    <tbody>${byMonth.map(x => `<tr><th>${L.monthLabel(x.ym)}${S.outputs.some(o => o.id === x.ym) ? ' <span class="tag">מאקסל</span>' : ''}</th><td>${fmt(x.rows)}</td><td>${fmt(x.reports)}</td><td>${fmt(x.inquiries)}</td></tr>`).join('')}</tbody></table></div></details>`;
  const search = `${outTable}${filterBar}<div class="team-search"><input type="search" id="team-q" placeholder="חיפוש עובד" value="${esc(q)}"><span class="muted small">${cards.length}${cards.length !== allCards.length ? ` מתוך ${allCards.length}` : ''} עובדים · <span class="chip-s pro">שולט</span> <span class="chip-s">עבר הדרכה</span></span></div>`;
  if (wide) return `
    <div class="section-head"><h2>צוות וידע</h2></div>${search}
    <p class="muted small">מסלול: על מה העובד עובד כברירת מחדל. „אוטומטי" = לפי מה שעשה ברוב הימים בחודשיים האחרונים. בתוך מסלול הדוחות, ההצעה היומית בוחרת בין שני המשרדים שלו מהאתר.</p>
    <div class="team-table-wrap team-main"><table class="team-table"><thead><tr><th>עובד</th><th>מסלול</th><th>משרדים (מהאתר)</th><th>פניות ליום</th><th>דוחות ליום, לפי משרד</th><th>יודע</th><th>ימי עבודה ב-14 יום</th><th>אחוז הגעה</th></tr></thead>
    <tbody>${cards.map(c => `<tr><th>${esc(c.name)}${c.groups.length ? `<div class="muted small">${esc(c.groups.join(', '))}</div>` : ''}</th>
      <td>${trackSel(c)}<div>${trackHint(c)}</div></td><td>${offs(c)}</td><td class="nowrap">${rateOf(c, 'inquiries')}</td><td>${outs(c)}</td>
      <td class="chips-cell">${knows(c)}</td><td>${c.upcoming.length}</td><td>${pct(c.arrival)}</td></tr>`).join('')}</tbody></table></div>`;
  return `${search}<div class="cards">${cards.map(c => `
    <article class="lcard team-card">
      <div class="lc-head"><h3>${esc(c.name)}</h3>${trackSel(c)}</div>
      ${c.groups.length ? `<div class="muted small">${esc(c.groups.join(', '))}</div>` : ''}
      <div class="lc-body"><div class="big"><b>${c.upcoming.length}</b><small>ימי עבודה ב-14 יום</small></div><div class="big"><b>${pct(c.arrival)}</b><small>אחוז הגעה</small></div></div>
      <div class="small">משרדים: ${offs(c)}</div>
      <div class="small">פניות ליום: ${rateOf(c, 'inquiries')}</div>
      <div class="small">דוחות ליום: ${outs(c)}</div>
      <div class="chips-cell">${knows(c)}</div>
    </article>`).join('')}</div>`;
}

function settingsView() {
  const t = manualTh();
  const offs = S.offices.filter(o => !o.deleted).sort((a, b) => (a.sort ?? 100) - (b.sort ?? 100));
  return `
  <section class="panel">
    <h2>הגדרות</h2>
    <div class="form-grid">
      <label>ישן, כתום מעל (ימים)<input type="number" min="1" id="set-orange" value="${t.orange}"></label>
      <label>ישן מאוד, אדום מעל (ימים)<input type="number" min="1" id="set-red" value="${t.red}"></label>
      <label>מחשבים<input type="number" min="1" id="set-computers" value="${S.settings.computers ?? ''}" placeholder="לא הוגדר"></label>
      <label>תזכורת גיבוי אחרי (ימים)<input type="number" min="1" id="set-backup-days" value="${S.settings.backup_reminder_days}"></label>
    </div>
    <label class="check"><input type="checkbox" id="set-daily-dl" ${S.settings.daily_download ? 'checked' : ''}> קובץ גיבוי יומי לתיקיית ההורדות (בפתיחה הראשונה בכל יום)</label>
    <h3>מה דחוף</h3>
    <label class="check"><input type="radio" name="set-urg" value="auto" ${isAuto() ? 'checked' : ''}> <span><b>לפי הנתונים (מומלץ)</b>: ותיק מאוד = 20% הדוחות הוותיקים ביותר בכל המחלקה, ותיק = ותיק מהחציון. המשרדים מדורגים גם לפי ההמתנה הממוצעת מול שאר המשרדים ולפי המגמה.</span></label>
    <label class="check"><input type="radio" name="set-urg" value="manual" ${!isAuto() ? 'checked' : ''}> <span><b>ספים קבועים בימים</b> (לפי הטבלה למטה)</span></label>
    <h3>ספים בימים: לכל משרד ולפניות</h3>
    <p class="muted small">${isAuto() ? 'במצב „לפי הנתונים" רק הסף של הפניות בשימוש. ' : ''}ריק = ברירת המחדל שלמעלה (${t.orange} / ${t.red}). משנים מתי שרוצים, והכול מחושב מחדש, גם בעדכוני עומס קודמים.</p>
    <table class="th-table"><thead><tr><th></th><th>ישן מעל (ימים)</th><th>ישן מאוד מעל (ימים)</th></tr></thead><tbody>
      ${[...activeOffices().map(o => [o.id, o.name]), ['inquiries', 'פניות']].map(([id, name]) => { const o = (S.settings.thresholds_by || {})[id] || {}; return `<tr><th>${esc(name)}</th>
        <td><input type="number" min="1" inputmode="numeric" data-th="${esc(id)}" data-th-f="orange" value="${o.orange ?? ''}" placeholder="${t.orange}"></td>
        <td><input type="number" min="1" inputmode="numeric" data-th="${esc(id)}" data-th-f="red" value="${o.red ?? ''}" placeholder="${t.red}"></td></tr>`; }).join('')}
    </tbody></table>
    <h3>חלוקה בין פניות לדוחות</h3>
    <div class="form-grid">
      <label>איך לקבוע כמה עובדים בפניות<select id="set-inq-mode">
        <option value="target" ${S.settings.inquiry_mode !== 'fixed' ? 'selected' : ''}>לפי יעד: פנייה מטופלת תוך X ימים</option>
        <option value="fixed" ${S.settings.inquiry_mode === 'fixed' ? 'selected' : ''}>מספר קבוע של עובדים בפניות</option></select></label>
      <label>יעד (ימים מיום יצירת הפנייה)<input type="number" min="1" id="set-inq-days" value="${S.settings.inquiry_target_days}"></label>
      <label>עובדים בפניות (במספר קבוע)<input type="number" min="0" id="set-inq-people" value="${S.settings.inquiry_people}"></label>
    </div>
    <p class="muted small">עובדי מסלול הפניות תמיד בפניות. אם הם לא מספיקים, ההצעה היומית מוסיפה את המהירים ביותר בפניות מבין עובדי הדוחות.</p>
    <div class="form-grid">
      <label>תצוגה<select id="set-layout">
        <option value="auto" ${S.layoutPref === 'auto' ? 'selected' : ''}>אוטומטית לפי רוחב המסך</option>
        <option value="phone" ${S.layoutPref === 'phone' ? 'selected' : ''}>טלפון</option>
        <option value="desktop" ${S.layoutPref === 'desktop' ? 'selected' : ''}>מחשב</option></select></label>
      <label>ערכת צבעים<select id="set-theme">
        <option value="auto" ${S.themePref === 'auto' ? 'selected' : ''}>לפי המכשיר</option>
        <option value="light" ${S.themePref === 'light' ? 'selected' : ''}>בהירה</option>
        <option value="dark" ${S.themePref === 'dark' ? 'selected' : ''}>כהה</option></select></label>
    </div>
    <button class="btn primary" data-act="settings-save">שמירת הגדרות</button>
  </section>
  <section class="panel">
    <h2>משרדים</h2>
    <p class="muted small">${S.site ? 'המשרדים מתעדכנים מנתוני האתר בכל טעינה.' : 'כשנתוני האתר ייטענו, המשרדים יותאמו לפי השם.'}</p>
    <ul class="office-list">${offs.map(o => `
      <li class="${o.active ? '' : 'inactive'}">
        <span>${esc(o.name)}${o.source === 'site' ? ' <span class="tag">מהאתר</span>' : ''}</span>
        <button class="btn sm ghost" data-act="office-toggle" data-id="${o.id}">${o.active ? 'השבתה' : 'הפעלה'}</button>
        ${o.source === 'site' ? '' : `<button class="btn sm ghost" data-act="office-rename" data-id="${o.id}">שינוי שם</button>`}
      </li>`).join('')}</ul>
    <div class="btn-row"><input id="new-office" placeholder="שם משרד חדש"><button class="btn" data-act="office-add">＋ הוספה</button></div>
  </section>`;
}

function activityView() {
  const list = S.activity.slice(0, S.actShow);
  return `
  <section class="panel act-panel">
    <h2>יומן פעולות</h2>
    <p class="muted small">כל שמירה, מחיקה, טעינה ושחזור, עם תאריך ושעה. „החזרה" מחזירה צילום מצב שנמחק או שהוחלף בשמירה נוספת באותו יום.</p>
    ${list.length ? `<ul class="act-list">${list.map(a => `<li class="act-${a.kind}">
      <div class="act-top"><span class="act-time">${timeLabel(a.at)}</span>${a.prev?.length ? `<button class="btn sm ghost" data-act="act-restore" data-id="${esc(a.id)}">↩ החזרה</button>` : ''}</div>
      <div>${ACT_ICON[a.kind] || '•'} ${esc(a.text)}</div>
      ${a.details?.length ? `<details><summary>פירוט</summary><ul class="act-det">${a.details.map(x => `<li>${esc(x)}</li>`).join('')}</ul></details>` : ''}
    </li>`).join('')}</ul>${S.activity.length > list.length ? '<button class="btn sm ghost" data-act="act-more">הצגת פעולות קודמות</button>' : ''}`
    : '<p class="muted">עוד אין פעולות. היומן מתחיל מעכשיו.</p>'}
  </section>`;
}

function historyView() {
  const dates = [...new Set(S.backlog.filter(r => !r.deleted).map(r => r.date))].sort().reverse();
  if (!dates.length) return '';
  return `
  <section class="panel">
    <h2>צילומי מצב שנשמרו</h2>
    <ul class="office-list">${dates.slice(0, 20).map(d => {
      const recs = S.backlog.filter(r => !r.deleted && r.date === d);
      const tot = recs.reduce((a, r) => a + L.snapTotal(r), 0);
      return `<li><span>${L.dayLabel(d)} · ${fmt(tot)} ממתינים</span><button class="btn sm ghost" data-act="snap-del" data-date="${d}">מחיקה</button></li>`;
    }).join('')}</ul>
  </section>`;
}

/* ---------- בוצע: כמה טופל לפי עדכוני העומס ---------- */
const PERIODS = [[7, 'שבוע'], [30, 'חודש'], [90, '3 חודשים'], [0, 'הכול']];
const fmt1 = n => n === null || n === undefined ? '—' : (Math.round(n * 10) / 10).toLocaleString('he-IL');

/** הזנת שעות עבודה בפועל לעובד ולחודש. */
function hoursDialog() {
  const data = S.site?.data;
  if (!data) return toast('קודם טוענים נתוני תפוקה', 'err');
  const today = L.todayStr();
  const months = [...new Set([...(data.tasks || []).map(t => t[0].slice(0, 7)), ...S.hours.map(h => h.ym)])].filter(m => m <= today.slice(0, 7)).sort().reverse().slice(0, 14);
  if (!months.length) return toast('אין עדיין חודשים עם תפוקה', 'err');
  let ym = months[0];
  const pend = new Map(); // emp|ym → הטקסט שהוקלד
  const emp = new Map(data.employees.map(e => [String(e.id), e]));
  const cur = (id, m) => S.hours.find(h => String(h.emp) === id && h.ym === m);
  const dlg = openDialog(`<h2>⏱ שעות עבודה בפועל</h2>
    <p class="small muted">כמה שעות כל עובד עבד בפועל בחודש (לפי דוח הנוכחות). מזה מחושב הממוצע לשעה. עובד בלי נתון משאירים ריק. חופש ומחלה לידיעה בלבד.</p>
    <div class="btn-row"><button class="btn sm" data-hx>📄 טעינת קובץ שעות מאקסל</button></div>
    <div class="hrs-body"></div>
    <div class="btn-row end"><button class="btn primary" data-ok>שמירה</button><button class="btn ghost" data-cancel>ביטול</button></div>`, { wide: true });
  const body = dlg.querySelector('.hrs-body');
  const draw = () => {
    const days = new Map();
    for (const [day, e] of data.tasks || []) if (day.slice(0, 7) === ym) { const k = String(e); if (!days.has(k)) days.set(k, new Set()); days.get(k).add(day); }
    const ids = new Set([...days.keys(), ...S.hours.filter(h => h.ym === ym).map(h => String(h.emp))]);
    const rows = [...ids].map(id => ({ id, name: emp.get(id)?.name || 'עובד ' + id, former: !emp.get(id)?.active, days: days.get(id)?.size || 0 }))
      .sort((a, b) => a.name.localeCompare(b.name, 'he', { numeric: true }));
    const filled = rows.filter(r => { const k = r.id + '|' + ym; const v = pend.has(k) ? pend.get(k) : cur(r.id, ym)?.hours; return v !== '' && v != null; }).length;
    body.innerHTML = `<div class="chips">${months.map(m => `<button class="chip ${m === ym ? 'on' : ''}" data-hym="${m}">${L.monthLabel(m, true)}${S.hours.some(h => h.ym === m) || [...pend.keys()].some(k => k.endsWith('|' + m)) ? ' ✓' : ''}</button>`).join('')}</div>
      <p class="small">${L.monthLabel(ym)} · הוזנו <b class="hrs-count">${filled}</b> מתוך ${rows.length} עובדים</p>
      <div class="dlg-scroll"><table class="mb-table hrs-table"><thead><tr><th>עובד</th><th>ימי עבודה</th><th>שעות בפועל</th><th>חופש</th><th>מחלה</th></tr></thead><tbody>
      ${rows.map(r => { const k = r.id + '|' + ym; const c = cur(r.id, ym); const v = pend.has(k) ? pend.get(k) : (c?.hours || ''); const inf = x => x > 0 ? fmt(x) : '<span class="muted">—</span>'; return `<tr><th>${esc(r.name)}${r.former ? ' <span class="tag">לשעבר</span>' : ''}</th><td>${r.days || '—'}</td><td><input type="number" inputmode="decimal" min="0" max="400" step="0.5" data-k="${esc(k)}" value="${esc(String(v))}" placeholder="—" aria-label="שעות של ${esc(r.name)}"></td><td>${inf(c?.vacation)}</td><td>${inf(c?.sick)}</td></tr>`; }).join('')}
      </tbody></table></div>`;
  };
  draw();
  body.addEventListener('input', e => {
    const k = e.target.dataset?.k;
    if (!k) return;
    pend.set(k, e.target.value.trim());
    const c = body.querySelector('.hrs-count');
    if (c) c.textContent = [...body.querySelectorAll('input[data-k]')].filter(i => i.value.trim() !== '').length;
  });
  body.addEventListener('click', e => { const b = e.target.closest('[data-hym]'); if (b) { ym = b.dataset.hym; draw(); } });
  dlg.querySelector('[data-cancel]').onclick = () => dlg.close();
  dlg.querySelector('[data-hx]').onclick = async () => {
    const f = await pickFile('.xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    if (!f) return;
    dlg.close();
    importHoursXlsx(f);
  };
  dlg.querySelector('[data-ok]').onclick = async () => {
    const now = db.nowIso(), recs = [], details = [];
    for (const [k, v] of pend) {
      const [id, m] = [k.slice(0, k.lastIndexOf('|')), k.slice(k.lastIndexOf('|') + 1)];
      const old = cur(id, m);
      const n = v === '' ? null : Number(v);
      if (n != null && (!isFinite(n) || n < 0 || n > 400)) return toast(`מספר שעות לא תקין: ${v}`, 'err');
      if ((old?.hours || null) === n) continue;
      const keep = old && (old.vacation > 0 || old.sick > 0);
      recs.push(n == null && !keep ? { id: k, emp: id, ym: m, hours: null, deleted: true, updated_at: now } : { ...(old || {}), id: k, emp: id, ym: m, hours: n, updated_at: now });
      details.push(`${emp.get(id)?.name || 'עובד ' + id}, ${L.monthLabel(m, true)}: ${n == null ? 'נמחק' : n + ' שעות'}${old ? ` (היה ${old.hours})` : ''}`);
    }
    if (!recs.length) { dlg.close(); return; }
    await db.putMany('emp_hours', recs);
    await loadAll();
    dlg.close();
    await logAct('hours', `עודכנו שעות עבודה: ${recs.length} ${recs.length === 1 ? 'שורה' : 'שורות'}`, { details });
    toast('השעות נשמרו', 'ok');
    render();
  };
}

function progressView() {
  const wdays = S.settings.work_days || [0, 1, 2, 3, 4];
  const today = L.todayStr();
  const t = th();
  const data = S.site?.data || null;
  const outUntil = data ? (data.today || data.generated_at || '').slice(0, 10) : null;
  const per = S.progPer;
  const { since, from, until } = L.periodRange(per, today);
  // חודשים שיש בהם תפוקה (6 האחרונים) – לבחירה מהירה
  const outMonths = data ? [...new Set((data.tasks || []).map(x => x[0].slice(0, 7)))].filter(m => m <= today.slice(0, 7)).sort().reverse().slice(0, 6) : [];
  const chips = `<div class="chips">${PERIODS.map(([d, l]) => `<button class="chip ${per.mode === 'days' && per.days === d ? 'on' : ''}" data-act="prog-period" data-days="${d}">${l}</button>`).join('')}
      <button class="chip ${per.mode === 'range' ? 'on' : ''}" data-act="prog-range">📅 מתאריך עד תאריך</button></div>
    ${outMonths.length ? `<div class="chips">${outMonths.map(m => `<button class="chip ${per.mode === 'month' && per.ym === m ? 'on' : ''}" data-act="prog-month" data-ym="${m}">${L.monthLabel(m)}</button>`).join('')}</div>` : ''}
    ${per.mode === 'range' ? `<div class="prog-range"><label>מ-<input type="date" id="prog-from" value="${esc(per.from || '')}" max="${today}"></label><label>עד <input type="date" id="prog-to" value="${esc(per.to || '')}" max="${today}"></label></div>` : ''}`;
  const head = `<div class="section-head"><h2>היסטוריה</h2></div>${chips}`;

  /* ---- העובדים ---- */
  const emps = L.employeeWork(data, S.offices, since, until);
  const dept = L.deptPerDay(emps);
  const hourly = L.employeeHourly(data, S.hours, since, until);
  const deptH = L.deptPerHour(hourly);
  const anyHours = [...hourly.values()].some(o => o.hours > 0);
  const sel = S.progEmps;
  const empName = new Map((data?.employees || []).map(e => [String(e.id), e.name]));
  const shown = sel.size ? emps.filter(e => sel.has(String(e.emp))) : emps;
  const totRep = emps.reduce((a, e) => a + e.reports, 0), totInq = emps.reduce((a, e) => a + e.inquiries, 0);
  const dayCount = new Set(); // ימים שבהם הייתה תפוקה כלשהי
  if (data) for (const [day] of data.tasks || []) if ((!since || day > since) && day <= until) dayCount.add(day);
  const nd = dayCount.size;
  // מאיזה יום ועד איזה יום יש תפוקה בנתונים שנטענו
  let outFirst = null, outLast = null;
  if (data) for (const [day] of data.tasks || []) { if (day > today) continue; if (!outFirst || day < outFirst) outFirst = day; if (!outLast || day > outLast) outLast = day; }
  const coverage = !data ? '' : !outFirst ? '<div class="out-cov warn">אין עדיין תפוקה בנתונים שנטענו.</div>'
    : `<div class="out-cov ${since && since < L.addDaysStr(outFirst, -1) ? 'warn' : ''}">📅 יש תפוקה מ-<b>${L.dayLabel(outFirst)}</b> עד <b>${L.dayLabel(outLast)}</b>${since && since < L.addDaysStr(outFirst, -1) ? ' · התקופה שנבחרה מתחילה לפני כן, אז הסכומים חלקיים. לחודשים קודמים: טוענים את אקסל התפוקה בלשונית „עוד".' : ''}</div>`;
  // מול ממוצע המחלקה ליום
  const vs = (v, avg) => { if (v == null || !avg) return ''; const pc = Math.round((v / avg - 1) * 100); return `<div class="vs ${pc >= 0 ? 'good' : 'bad'}" title="מול ממוצע המחלקה (${fmt1(avg)} ליום)"><bdi dir="ltr">${pc > 0 ? '+' : ''}${pc}%</bdi> מהממוצע</div>`; };
  const fmt2 = x => (Math.round(x * 100) / 100).toLocaleString('he-IL', { maximumFractionDigits: 2 });
  const vsH = (v, avg) => { if (v == null || !avg) return ''; const pc = Math.round((v / avg - 1) * 100); return ` <span class="vs ${pc >= 0 ? 'good' : 'bad'}" title="מול ממוצע המחלקה לשעה (${fmt2(avg)})"><bdi dir="ltr">${pc > 0 ? '+' : ''}${pc}%</bdi></span>`; };
  const cell = (n, perDay, avg, perHour = null, avgH = null) => n ? `<b>${fmt(n)}</b>${perDay != null ? `<div class="per">${fmt1(perDay)} ליום</div>` : ''}${vs(perDay, avg)}${perHour != null ? `<div class="per hr">⏱ ${fmt2(perHour)} לשעה${vsH(perHour, avgH)}</div>` : ''}` : '<span class="muted">—</span>';
  const hrsOf = id => hourly.get(String(id));
  const cnt = n => n ? `<b>${fmt(n)}</b>` : '<span class="muted">—</span>';
  const fromYm = since ? L.addDaysStr(since, 1).slice(0, 7) : '', toYm = until.slice(0, 7);
  const absOf = new Map(); // עובד → {vacation, sick} בחודשי התקופה (לידיעה)
  for (const h of S.hours) if (h.ym >= fromYm && h.ym <= toYm && (h.vacation > 0 || h.sick > 0)) { const a = absOf.get(String(h.emp)) || { vacation: 0, sick: 0 }; a.vacation += h.vacation || 0; a.sick += h.sick || 0; absOf.set(String(h.emp), a); }
  const hrsCell = e => { const o = hrsOf(e.emp), a = absOf.get(String(e.emp)); return `${o?.hours ? `<div class="per">${fmt(Math.round(o.hours))} שעות</div>` : ''}${a ? `<div class="per abs" title="שעות חופש ומחלה בחודשי התקופה (לידיעה)">${a.vacation ? `🏖 ${fmt(Math.round(a.vacation))}` : ''}${a.vacation && a.sick ? ' · ' : ''}${a.sick ? `🤒 ${fmt(Math.round(a.sick))}` : ''}</div>` : ''}`; };
  const missing = [...sel].filter(id => !emps.some(e => String(e.emp) === id));
  // מיון העובדים לפי עמודה (ערך חסר תמיד בסוף)
  const sortVal = {
    units: e => e.units, perDay: e => e.perDay, perHour: e => hrsOf(e.emp)?.perHour, reports: e => e.reports, inquiries: e => e.inquiries,
    days: e => e.days, hours: e => hrsOf(e.emp)?.hours || null, vacation: e => absOf.get(String(e.emp))?.vacation || null, sick: e => absOf.get(String(e.emp))?.sick || null,
  };
  const srt = S.empSort, sv = sortVal[srt.k];
  const sortedEmps = [...shown].sort((a, b) => {
    if (srt.k === 'name') return (srt.dir === 'asc' ? 1 : -1) * a.name.localeCompare(b.name, 'he', { numeric: true });
    const x = sv?.(a), y = sv?.(b);
    if (x == null && y == null) return a.name.localeCompare(b.name, 'he');
    if (x == null) return 1; if (y == null) return -1;
    return srt.dir === 'asc' ? x - y : y - x;
  });
  const SORTS = [['units', 'דוחות+פניות'], ['perDay', 'ממוצע ליום'], ...(anyHours ? [['perHour', 'ממוצע לשעה'], ['hours', 'שעות עבודה']] : []), ['reports', 'דוחות'], ['inquiries', 'פניות'], ['days', 'ימים'],
    ...(absOf.size ? [['vacation', 'שעות חופש'], ['sick', 'שעות מחלה']] : []), ['name', 'שם (א-ב)']];
  const sortBar = shown.length > 1 ? `<div class="sort-bar"><label>מיון: <select id="emp-sort-k" aria-label="מיון העובדים לפי">${SORTS.map(([k, l]) => `<option value="${k}" ${srt.k === k ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
    <button class="btn sm" data-act="emp-sort-dir" title="הפיכת סדר המיון">${srt.k === 'name' ? (srt.dir === 'asc' ? 'א ← ת' : 'ת ← א') : srt.dir === 'desc' ? '⬇ מהגבוה לנמוך' : '⬆ מהנמוך לגבוה'}</button></div>` : '';
  const sth = (k, label, cls = '') => `<th class="${cls} sortable ${srt.k === k ? 'sorted' : ''}" data-act="emp-sort" data-k="${k}" title="מיון לפי ${label}">${label}${srt.k === k ? (srt.dir === 'desc' ? ' ▼' : ' ▲') : ''}</th>`;
  const empRows = sortedEmps.map(e => {
    const k = 'e' + e.emp, open = S.progOpen.has(k);
    return `<tr class="hrow ${open ? 'open' : ''}" data-act="prog-toggle" data-key="${k}"><th>${esc(e.name)}${SITE.isFormer(e.emp) ? ' <span class="tag">לשעבר</span>' : ''} <span class="muted">${open ? '▴' : '▾'}</span></th><td>${e.days}${hrsCell(e)}</td><td class="rate">${cell(e.units, e.perDay, dept.all, hrsOf(e.emp)?.perHour, deptH.all)}</td><td>${cnt(e.reports)}</td><td>${cnt(e.inquiries)}</td></tr>
    ${open ? `<tr class="hdet"><td colspan="5">
      ${e.byOffice.length ? `<table class="mb-table"><thead><tr><th>משרד</th><th>דוחות</th><th>ימים</th><th>ליום</th></tr></thead><tbody>${e.byOffice.map(o => `<tr><th>${esc(o.name)}</th><td><b>${fmt(o.qty)}</b></td><td>${o.days}</td><td>${fmt1(o.perDay)}</td></tr>`).join('')}</tbody></table>` : ''}
      ${e.other.length ? `<div class="small" style="margin:.4rem 0">פעילויות אחרות: ${e.other.map(o => `${esc(o.name)} (${o.days} ${o.days === 1 ? 'יום' : 'ימים'})`).join(' · ')}</div>` : ''}
      <table class="mb-table"><thead><tr><th>שבוע</th><th>ימים</th><th>דוחות</th><th>פניות</th></tr></thead><tbody>${e.weeks.map(w => `<tr><th>${shortDay(w.week)}</th><td>${w.days}</td><td>${w.reports ? fmt(w.reports) : '—'}</td><td>${w.inquiries ? fmt(w.inquiries) : '—'}</td></tr>`).join('')}</tbody></table>
    </td></tr>` : ''}`;
  }).join('') + missing.map(id => `<tr><th>${esc(empName.get(id) || 'עובד ' + id)}</th><td colspan="4" class="muted">אין תפוקה בתקופה הזו</td></tr>`).join('');
  const selTot = L.deptPerDay(shown);
  const sumOf = (rows, k) => rows.reduce((a, e) => a + e[k], 0);
  const dH = v => v != null ? `<div class="per hr">⏱ ${fmt2(v)} לשעה</div>` : '';
  const deptRow = `<tr class="dept-row"><th>ממוצע המחלקה</th><td></td><td class="rate">${dept.all != null ? `${fmt1(dept.all)} ליום` : '—'}${dH(deptH.all)}</td><td></td><td></td></tr>`;
  // סה״כ לנבחרים לשעה
  const selH = L.deptPerHour(new Map([...hourly].filter(([id]) => !sel.size || sel.has(id))));
  const foot = sel.size
    ? `<tr><th>סה״כ לנבחרים</th><td></td><td class="rate">${cell(sumOf(shown, 'units'), selTot.all, dept.all, selH.all, deptH.all)}</td><td>${cnt(sumOf(shown, 'reports'))}</td><td>${cnt(sumOf(shown, 'inquiries'))}</td></tr>${deptRow}`
    : `<tr><th>סה״כ</th><td>${nd}</td><td class="rate"><b>${fmt(totRep + totInq)}</b></td><td><b>${fmt(totRep)}</b></td><td><b>${fmt(totInq)}</b></td></tr>${deptRow}`;

  /* ---- בחירת עובדים ---- */
  const q = S.progQ.trim();
  const matches = q ? (data?.employees || []).filter(e => e.name.includes(q) && !sel.has(String(e.id)))
    .sort((a, b) => (b.active ? 1 : 0) - (a.active ? 1 : 0) || a.name.localeCompare(b.name, 'he', { numeric: true })).slice(0, 12) : [];
  const picker = !data ? '' : `<div class="emp-pick">
    <input id="prog-q" type="search" placeholder="🔍 חיפוש עובד לסימון…" value="${esc(S.progQ)}" autocomplete="off" aria-label="חיפוש עובד">
    ${matches.length ? `<div class="chips">${matches.map(e => `<button class="chip" data-act="prog-emp" data-id="${esc(String(e.id))}">＋ ${esc(e.name)}${e.active ? '' : ` <span class="muted small">(${e.former ? 'לשעבר' : 'לא פעיל'})</span>`}</button>`).join('')}</div>` : q ? '<div class="muted small">לא נמצא עובד בשם הזה</div>' : ''}
    ${sel.size ? `<div class="chips">${[...sel].map(id => `<button class="chip on" data-act="prog-emp" data-id="${esc(id)}" title="הסרה מהבחירה">${esc(empName.get(id) || 'עובד ' + id)} ✕</button>`).join('')}<button class="chip" data-act="prog-emp-clear">כל העובדים</button></div>`
      : '<div class="muted small" style="margin-top:.3rem">מוצגים כל העובדים. מחפשים ומסמנים עובד אחד או כמה כדי לראות רק אותם, ואת המגמה שלהם לאורך זמן.</div>'}
  </div>`;

  /* ---- מגמה לאורך זמן (לנבחרים) ---- */
  let trendSection = '';
  if (data && sel.size) {
    let firstOut = null;
    for (const [day] of data.tasks || []) if (!firstOut || day < firstOut) firstOut = day;
    const tr = L.employeeTrend(data, S.offices, from && firstOut && from > firstOut ? from : firstOut, until, [...sel]);
    if (tr && tr.buckets.length) {
      const B = tr.buckets.map(b => { const h = L.employeeHourly(data, S.hours, L.addDaysStr(b.from, -1), b.until); return { ...b, hourly: h, deptH: L.deptPerHour(h) }; });
      const colHead = b => `${tr.unit === 'week' ? `שבוע ${shortDay(b.key)}` : L.monthLabel(b.key.slice(0, 7), true)}${b.partial ? '<span class="muted">*</span>' : ''}`;
      const arrowCell = (vals, i, extra = '') => {
        const v = vals[i];
        if (v == null) return `<td><span class="muted">—</span>${extra}</td>`;
        let prev = null; for (let j = i - 1; j >= 0; j--) if (vals[j] != null) { prev = vals[j]; break; }
        const d = prev == null ? 0 : Math.round((v - prev) * 10) / 10;
        return `<td><b>${fmt1(v)}</b>${d ? `<div class="per ${d > 0 ? 'good' : 'bad'}">${d > 0 ? '▲' : '▼'} ${fmt1(Math.abs(d))}</div>` : ''}${extra}</td>`;
      };
      const rows = [...sel].map(id => {
        if (!B.some(b => b.by.get(id)?.unitDays)) return `<tr><th>${esc(empName.get(id) || 'עובד ' + id)}</th><td colspan="${B.length}" class="muted">אין תפוקה</td></tr>`;
        const vals = B.map(b => b.by.get(id)?.perDay ?? null);
        return `<tr><th>${esc(empName.get(id) || 'עובד ' + id)}</th>${B.map((b, i) => arrowCell(vals, i, (() => { const r = b.by.get(id); const n = r ? r.unitDays : 0; const ph = b.hourly.get(id)?.perHour; return (ph != null ? `<div class="per hr">⏱ ${fmt2(ph)} לשעה</div>` : '') + (n ? `<div class="muted small">${n} ימים</div>` : ''); })())).join('')}</tr>`;
      }).join('');
      const dVals = B.map(b => b.dept.all);
      const deptRows = `<tr class="dept-row"><th>ממוצע המחלקה</th>${B.map((b, i) => arrowCell(dVals, i, b.deptH.all != null ? `<div class="per hr">⏱ ${fmt2(b.deptH.all)} לשעה</div>` : '')).join('')}</tr>`;
      trendSection = `<h3 class="sub-h">מגמה לאורך זמן <span class="muted small">(דוחות+פניות, ממוצע ליום, לפי ${tr.unit === 'week' ? 'שבוע' : 'חודש'})</span></h3>
        <div class="team-table-wrap"><table class="mb-table trend-table"><thead><tr><th>עובד</th>${B.map(b => `<th>${colHead(b)}</th>`).join('')}</tr></thead><tbody>${rows}${deptRows}</tbody></table></div>
        ${B.some(b => b.partial) ? '<div class="muted small">* חלק מהשבוע/החודש בלבד (קצה התקופה).</div>' : ''}`;
    }
  }
  const empSection = !data
    ? `<div class="empty-state"><p>אין עדיין נתוני תפוקה.</p><p class="muted">טוענים קובץ »ייצוא לתכנון« מאתר הנוכחות, או את אקסל התפוקה (בלשונית „עוד").</p></div>`
    : !emps.length && !missing.length ? `<p class="muted">אין תפוקה בתקופה הזו${outUntil ? ` (הנתונים שנטענו עד ${L.dayLabel(outUntil)})` : ''}.</p>`
    : `${sortBar}<div class="team-table-wrap"><table class="mb-table emp-table">
        <thead><tr>${sth('name', 'עובד')}${sth('days', 'ימים')}${sth('units', 'דוחות+פניות', 'rate')}${sth('reports', 'דוחות')}${sth('inquiries', 'פניות')}</tr></thead>
        <tbody>${empRows}</tbody>
        <tfoot>${foot}</tfoot>
      </table></div>`;

  /* ---- המשרדים לאורך זמן ---- */
  const OX = L.outputIndex(data, S.offices);
  const P = L.progressSummary(L.progressIntervals(S.backlog, OX ? OX.outputOf : null), since, wdays, until);
  const targets = [...activeOffices().map(o => ({ kind: 'reports', id: o.id, name: o.name })), { kind: 'inquiries', id: null, name: 'פניות' }];
  const ch = (now, then, unit = '') => {
    const d = now - then;
    if (!d) return '';
    return `<div class="per ${d > 0 ? 'bad' : 'good'}">${d > 0 ? '▲' : '▼'} ${fmt(Math.abs(d))}${unit}</div>`;
  };
  const lines = targets.map(x => {
    const tt = L.thFor(t, x.id ?? 'inquiries');
    const tl = L.officeTimeline(S.backlog, x.kind, x.id, tt, since, until);
    if (!tl) return null;
    const pk = P.byKey.get(L.backlogKey(x.kind, x.id));
    return { ...x, tt, tl, done: pk?.done ?? 0, est: pk ? pk.est : false };
  }).filter(Boolean).sort((a, b) => b.tl.last.avgAge - a.tl.last.avgAge);
  const offRows = lines.map(x => {
    const { first: f, last: l } = x.tl, k = 'o' + (x.id ?? 'inq'), open = S.progOpen.has(k);
    const lvl = L.levelFor(l.avgAge, x.tt);
    return `<tr class="hrow ${open ? 'open' : ''}" data-act="prog-toggle" data-key="${k}"><th>${esc(x.name)} <span class="muted">${open ? '▴' : '▾'}</span></th>
      <td class="lvl-${lvl}"><b class="lvl-text">${l.avgAge} יום</b>${ch(l.avgAge, f.avgAge, ' יום')}</td>
      <td class="lvl-${l.level}"><span class="lvl-text">${l.oldestMonth ? l.oldestAge + ' יום' : '—'}</span>${ch(l.oldestAge, f.oldestAge, ' יום')}</td>
      <td>${fmt(l.total)}${ch(l.total, f.total)}</td>
      <td>${x.est ? '<span class="est" title="הערכה מהמלאי: לפחות">≈</span>' : ''}<b>${fmt(x.done)}</b></td></tr>
    ${open ? `<tr class="hdet"><td colspan="5"><table class="mb-table"><thead><tr><th>עדכון</th><th>המתנה ממוצעת</th><th>הישן ביותר</th><th>ממתינים</th><th title="מעל ${x.tt.orange} יום">ישנים</th></tr></thead><tbody>${x.tl.series.map(h => `<tr class="lvl-${h.level}"><th>${L.dayLabel(h.date)}</th><td>${h.avgAge} יום</td><td class="lvl-text">${h.oldestMonth ? h.oldestAge + ' יום' : '—'}</td><td>${fmt(h.total)}</td><td>${fmt(h.overOrange)}</td></tr>`).join('')}</tbody></table></td></tr>` : ''}`;
  }).join('');
  const offSection = !lines.length ? '<p class="muted">עוד לא הוזן עומס.</p>'
    : `<div class="team-table-wrap"><table class="mb-table off-table">
        <thead><tr><th>משרד</th><th>המתנה ממוצעת</th><th>הישן ביותר</th><th>ממתינים</th><th>טופלו</th></tr></thead>
        <tbody>${offRows}</tbody>
      </table></div>`;

  // סיכום עליון: טופלו + המתנה ממוצעת של כל הדוחות, עכשיו מול תחילת התקופה
  const rep = lines.filter(x => x.kind === 'reports');
  const wavg = key => { const n = rep.reduce((a, x) => a + x.tl[key].total, 0); return n ? Math.round(rep.reduce((a, x) => a + x.tl[key].avgAge * x.tl[key].total, 0) / n) : null; };
  const avgNow = wavg('last'), avgThen = wavg('first');
  const repDone = data && emps.length ? totRep : P.reports.done, inqDone = data && emps.length ? totInq : P.inquiries.done;
  const tiles = `<div class="tiles">
    <div class="tile"><b>${fmt(repDone)}</b><small>דוחות טופלו</small>${nd ? `<span>${fmt1(repDone / nd)} ליום עבודה</span>` : ''}</div>
    <div class="tile"><b>${fmt(inqDone)}</b><small>פניות טופלו</small>${nd ? `<span>${fmt1(inqDone / nd)} ליום עבודה</span>` : ''}</div>
    ${avgNow != null ? `<div class="tile"><b>${avgNow} יום</b><small>המתנה ממוצעת לדוח</small>${avgThen != null && avgThen !== avgNow ? `<span class="${avgNow > avgThen ? 'bad' : 'good'}">${avgNow > avgThen ? '▲' : '▼'} ${Math.abs(avgNow - avgThen)} יום מתחילת התקופה</span>` : '<span class="muted">ללא שינוי</span>'}</div>` : ''}
  </div>`;

  return `${head}
  <div class="muted small">${from ? `מ-${L.dayLabel(from)}` : 'כל הנתונים'} עד ${until === today ? 'היום' : L.dayLabel(until)}${outUntil && outUntil < until ? ` · תפוקה נטענה עד ${L.dayLabel(outUntil)}` : ''}</div>
  ${coverage}
  ${tiles}
  <div class="sub-h-row"><h3 class="sub-h">מה עשו העובדים</h3>${data ? `<span><button class="btn sm" data-act="out-xlsx" title="התקופה והעובדים שנבחרו למעלה">⬇ ייצוא לאקסל</button> <button class="btn sm" data-act="hours-open">⏱ שעות עבודה</button></span>` : ''}</div>
  ${data && !anyHours ? '<div class="muted small">כדי לראות ממוצע לשעה: „⏱ שעות עבודה" ומזינים כמה שעות כל עובד עבד בפועל בחודש.</div>' : ''}
  ${picker}
  ${empSection}
  ${trendSection}
  <h3 class="sub-h">המשרדים לאורך זמן</h3>
  ${offSection}
  <div class="muted small how">
    <p><b>עובדים</b>: מהתפוקה שנטענה (קובץ »ייצוא לתכנון« או אקסל התפוקה). <b>יחד</b> = דוחות ופניות נספרים יחד (אותו קצב). „ליום" = ממוצע בימים שבהם העובד עשה דוחות או פניות. <b>⏱ לשעה</b>: לפי שעות העבודה בפועל שהוזנו לחודש; השעות של החודש מתחלקות שווה בין ימי העבודה של העובד, ויום שהיו בו רק פעילויות אחרות (כמו הדרכה) לא נכנס. חודש בלי שעות לא נכנס לחישוב לשעה. „מהממוצע" = מול ממוצע המחלקה באותה תקופה. לחיצה על עובד: פירוט לפי משרד ולפי שבוע. <b>מגמה</b>: מופיעה כשמסמנים עובדים; ▲/▼ = שינוי מהשבוע/החודש הקודם.</p>
    <p><b>המתנה ממוצעת</b>: כמה זמן בממוצע מחכה דוח שעוד לא טופל, לפי חודשי הכניסה בעדכון העומס האחרון. החץ = השינוי מתחילת התקופה (▲ אדום = מחכים יותר זמן). לחיצה על משרד: כל העדכונים בתקופה.</p>
    <p><b>טופלו</b> במשרד: לפי התפוקה שנטענה. <span class="est">≈</span> = אין תפוקה לתקופה, הערכה מינימלית מירידת המלאי.</p>
  </div>`;
}
const shortDay = d => { const [, m, dd] = d.split('-').map(Number); return `${dd}.${m}`; };
function netChip(n) {
  if (!n) return '<span class="muted">0</span>';
  return `<span class="delta ${n > 0 ? 'up' : 'down'}">${n > 0 ? '▲' : '▼'} ${fmt(Math.abs(n))}</span>`;
}

function renderPhone(app) {
  document.body.className = 'phone';
  if (S.entryOpen) {
    app.innerHTML = `<main class="phone-main sheet">${phoneEntry()}</main>`;
    bindEntry(app);
    // החודשים החדשים (שמשתנים הכי הרבה) בצד השמאלי; שם המשרד נשאר דבוק בגלילה.
    const w = $('.entry-wrap', app);
    if (w) w.scrollLeft = -w.scrollWidth;
    return;
  }
  const tab = TABS.find(t => t.id === S.tab) ? S.tab : 'tasks';
  const body = tab === 'tasks' ? `<section class="panel tasks-panel">${TUI.view()}</section>` : tab === 'load' ? phoneLoad() : tab === 'done' ? `<section class="panel progress">${progressView()}</section>` : tab === 'more' ? moreView() : tab === 'team' ? teamView() : tab === 'plan' ? PUI.phonePlanView() : PUI.forecastView();
  app.innerHTML = `
    <header class="phone-top"><h1>תכנון מחלקה</h1><div class="stats">${statusLine()}</div></header>
    <main class="phone-main">${body}</main>
    <nav class="tabbar">${TABS.map(t => `<button class="${t.id === tab ? 'on' : ''}" data-tab="${t.id}"><span class="i">${t.icon}</span>${t.label}</button>`).join('')}</nav>`;
}

/* ---------- מחשב ---------- */

function renderDesktop(app) {
  document.body.className = 'desktop';
  const { offs, inq, any } = rankedRows();
  const auto = th().auto;
  const lk = vpref('loadK', 'prio'), ld = vpref('loadDir', 'desc');
  const lth = (k, label, title = '') => `<th class="sortable ${lk === k ? 'sorted' : ''}" data-act="pref-sort" data-key="load" data-k="${k}" title="${title || 'מיון לפי ' + label}">${label}${lk === k && k !== 'prio' ? (ld === 'desc' ? ' ▼' : ' ▲') : ''}</th>`;
  const prow = (r, i) => `<tr class="lvl-${rowLevel(r)} ${r.kind === 'inquiries' ? 'inq-row' : ''}">
          <td>${r.kind === 'inquiries' ? '' : r.rank}</td><th><button class="linkbtn" data-act="card-toggle" data-key="${esc(cardKey(r))}" aria-expanded="${S.openCards.has(cardKey(r))}"><span class="nm">${esc(r.name)}</span> <span class="muted">${S.openCards.has(cardKey(r)) ? '▴' : '▾'}</span></button>${lastUpdated(r)}</th><td>${r.cur ? fmt(r.total) : '—'}</td><td class="muted nowrap">${r.cur && r.kind === 'reports' ? `${fmt(r.pool)} / ${fmt(r.treat)}` : ''}</td><td>${deltaChip(r)}</td>
          <td class="lvl-text nowrap" title="${r.oldestMonth ? L.monthLabel(r.oldestMonth) : ''}">${r.oldestMonth ? `${r.oldestAge} יום` : '—'}</td>
          <td title="מעל ${r.th.orange} יום">${r.cur ? fmt(r.overOrange) : ''}${r.th.own ? `<div class="muted small">מעל ${r.th.orange}</div>` : ''}</td><td title="מעל ${r.th.red} יום">${r.cur ? fmt(r.overRed) : ''}${r.th.own ? `<div class="muted small">מעל ${r.th.red}</div>` : ''}</td>
          <td title="${r.urg ? esc(r.urg.reasons.join(' · ')) : ''}">${r.urg ? `${urgBadge(r)}${r.urg.trend != null && Math.abs(r.urg.trend) >= 1 ? `<div class="small ${r.urg.trend > 0 ? 'bad' : 'good'}">${r.urg.trend > 0 ? '▲' : '▼'} ${Math.abs(Math.round(r.urg.trend))} יום/שבוע</div>` : ''}` : `<b>${r.score ? fmt(r.score) : ''}</b>`}</td></tr>
          <tr class="barrow"><td></td><td colspan="8">${ageBar(r)}${S.openCards.has(cardKey(r)) ? monthBreakdown(r) + historyBlock(r) : ''}</td></tr>`;
  app.innerHTML = `
  <header class="dtop">
    <h1>תכנון מחלקה</h1>
    <div class="stats">${statusLine()}</div>
    <div class="btn-row">
      <button class="btn" data-act="open-file">⬆ טעינה מהאתר</button>
      <button class="btn" data-act="backup">⬇ גיבוי</button>
      <button class="btn" data-act="restore">⬆ שחזור / מיזוג</button>
      <button class="btn" data-act="export-open">📤 ייצוא למצגת</button>
      <button class="btn ghost" data-act="settings-open">⚙ הגדרות</button>
    </div>
  </header>
  ${backupBanner()}${siteBanner()}
  ${isEmpty() ? `<div class="welcome-wrap">${welcome()}</div>` : ''}
  <main class="dgrid">
    <section class="panel span3 tasks-panel">${TUI.view()}</section>
    <section class="panel span2 entry-panel">
      <div class="section-head"><h2>עומס: משרד × חודש כניסה</h2>${legend()}</div>
      ${entryForm({ inline: true })}
    </section>
    <section class="panel priority">
      <div class="section-head"><h2>במה לטפל קודם</h2></div>
      ${any ? `${sortBarOf('load', LOAD_SORTS, 'prio')}<table class="prio">
        <thead><tr>${lth('prio', '#')}${lth('name', 'משרד')}${lth('total', 'ממתינים')}<th title="במאגר / בטיפול">מאגר / טיפול</th>${lth('delta', 'שינוי')}${lth('oldestAge', 'הישן ביותר')}${lth('overOrange', 'ישנים', 'מעל הסף הכתום של המשרד')}${lth('overRed', 'ישנים מאוד', 'מעל הסף האדום של המשרד')}${lth('prio', auto ? 'דחיפות' : 'עדיפות')}</tr></thead>
        ${inq ? `<tbody class="inq-body"><tr class="grp"><td></td><th colspan="8">פניות</th></tr>${prow(inq, 0)}</tbody>` : ''}
        <tbody><tr class="grp"><td></td><th colspan="8">משרדים</th></tr>${offs.map(prow).join('')}</tbody></table>
        <p class="muted small">${auto ? `הדחיפות נקבעת לפי הנתונים: ותיקים מאוד = 20% הדוחות הוותיקים בכל המחלקה (מעל ${th().red} יום), ותיקים = מעל ${th().orange} יום; ההמתנה הממוצעת במשרד מול הממוצע במחלקה (${th().deptAvg} יום); והמגמה מהעדכונים האחרונים. מעבר עם העכבר על הדחיפות מראה למה. לפניות סף משלהן.` : `ישן = מעל הסף הכתום של כל משרד (ברירת מחדל ${th().orange} יום, ישן מאוד מעל ${th().red}; משרד עם סף משלו מראה אותו מתחת למספר). עדיפות = כמות הישנים × הגיל שלהם בחודשים.`}</p>`
        : '<div class="empty-state"><p>עוד לא הוזן עומס. ממלאים את הטבלה משמאל ושומרים.</p></div>'}
    </section>
    <section class="panel span3 progress-panel">${progressView()}</section>
    <section class="panel span3 forecast-panel">${PUI.forecastView({ wide: true })}</section>
    <section class="panel span3 board-panel">${PUI.boardView()}</section>
    <section class="panel span3 team-panel">${teamView({ wide: true })}</section>
  </main>`;
  bindEntry($('.entry-panel', app));
}

/* ---------- רינדור ---------- */

let snapToday = null;
/** עותק יומי: נוצר בפתיחה, או ברגע הראשון שיש נתונים ביום שעוד אין לו עותק. */
function maybeSnapshot() {
  const t = L.todayStr();
  if (snapToday === t) return;
  setTimeout(async () => {
    try { if (await AB.dailySnapshot() || (await AB.listSnapshots()).some(x => x.id === t)) { snapToday = t; S.snapshots = await AB.listSnapshots(); await dailyDownload(); } } catch { /* */ }
  }, 50);
}

function render() {
  maybeSnapshot();
  applyTheme();
  const app = $('#app');
  const y = window.scrollY;
  if (isDesktop()) renderDesktop(app); else renderPhone(app);
  if (!S.entryOpen) window.scrollTo(0, y);
}

/* ---------- גיבוי ---------- */

async function buildBackup() {
  const data = await db.dumpAll();
  const payload = { app: 'department-planner', format: 1, version: APP_VERSION, exported_at: db.nowIso(), data };
  const name = `planner_backup_${L.todayStr()}.json`;
  return { name, blob: new Blob([JSON.stringify(payload)], { type: 'application/json' }) };
}

function download(name, text, type) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], { type }));
  a.download = name;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
}

/** בטלפון: חלון השיתוף של המכשיר (מייל, וואטסאפ, Drive...). אחרת: הורדה. */
async function shareOrDownload(name, text, type) {
  const file = new File([text], name, { type });
  if (navigator.canShare?.({ files: [file] })) {
    try { await navigator.share({ files: [file], title: name }); return; } catch (e) { if (e?.name === 'AbortError') return; }
  }
  download(name, text, type);
  toast('הקובץ ירד', 'ok');
}

/** ייצוא התפוקה לאקסל: התקופה והעובדים שנבחרו בלשונית ההיסטוריה. */
async function exportOutputXlsx() {
  const data = S.site?.data;
  if (!data) return toast('עדיין לא נטען קובץ מהאתר', 'err');
  const per = S.progPer, today = L.todayStr();
  const { since, until } = L.periodRange(per, today);
  const periodLabel = per.mode === 'month' ? L.monthLabel(per.ym) : per.mode === 'range' ? 'טווח תאריכים' : (PERIODS.find(p => p[0] === per.days)?.[1] || '');
  const sheets = buildOutputSheets({ siteData: data, offices: S.offices, hours: S.hours, since, until, ids: S.progEmps, periodLabel, today });
  if (!sheets) return toast('אין תפוקה בתקופה שנבחרה', 'err');
  try {
    const bytes = await writeXlsx(sheets);
    const name = `planner_output_${since ? L.addDaysStr(since, 1) : 'all'}_${until}.xlsx`;
    await shareOrDownload(name, new Blob([bytes]), 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  } catch (e) { console.error(e); toast('הייצוא נכשל', 'err'); }
}

const report = () => X.buildReport(activeOffices(), S.backlog, th());
const exportName = ext => `planner_export_${latestLoadDate() || L.todayStr()}.${ext}`;

function showMarkdown() {
  const md = X.toMarkdown(report());
  const dlg = openDialog(`
    <h2>סיכום טקסט למצגת</h2>
    <p class="muted small">מעתיקים ומדביקים בכלי המצגות או בצ'אט, למשל: „הכן מצגת של 5 שקפים מהנתונים האלה".</p>
    <textarea class="md-preview" readonly dir="rtl">${esc(md)}</textarea>
    <div class="btn-row end">
      <button class="btn primary" data-copy>📋 העתקה</button>
      <button class="btn" data-file>⬇ כקובץ</button>
      <button class="btn ghost" data-cancel>סגירה</button>
    </div>`, { wide: true });
  dlg.querySelector('[data-cancel]').onclick = () => dlg.close();
  dlg.querySelector('[data-file]').onclick = () => shareOrDownload(exportName('md'), md, 'text/markdown');
  dlg.querySelector('[data-copy]').onclick = async () => {
    try { await navigator.clipboard.writeText(md); toast('הועתק', 'ok'); }
    catch { const ta = dlg.querySelector('textarea'); ta.select(); document.execCommand('copy'); toast('הועתק', 'ok'); }
  };
}

/**
 * קובץ גיבוי יומי לתיקיית ההורדות, בפתיחה הראשונה בכל יום (כשאין תיקיית גיבוי במחשב).
 * קבצים בתיקיית ההורדות נשארים גם אחרי מחיקת נתוני הגלישה.
 */
async function dailyDownload() {
  if (!S.settings.daily_download || S.folderPerm === 'granted' || isEmpty()) return;
  const t = L.todayStr();
  if (localStorage.getItem('planner.auto_dl') === t) return;
  localStorage.setItem('planner.auto_dl', t);
  const { name, blob } = await buildBackup();
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
  markBackedUp();
  toast(`הגיבוי היומי נשמר בהורדות: ${name}`, 'ok');
  render();
}

function markBackedUp() { localStorage.setItem('planner.last_backup_at', db.nowIso()); }

async function doBackup() {
  const { name, blob } = await buildBackup();
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
  markBackedUp();
  toast('קובץ הגיבוי ירד', 'ok');
  render();
}

async function doShareBackup() {
  const { name, blob } = await buildBackup();
  const file = new File([blob], name, { type: 'application/json' });
  if (!navigator.canShare?.({ files: [file] })) return doBackup();
  try {
    await navigator.share({ files: [file], title: name, text: 'גיבוי אפליקציית התכנון' });
    markBackedUp();
    render();
  } catch { /* המשתמש ביטל */ }
}

function pickFile(accept) {
  return new Promise(resolve => {
    const inp = document.createElement('input');
    inp.type = 'file';
    inp.accept = accept;
    inp.onchange = () => resolve(inp.files[0] || null);
    inp.click();
  });
}

async function importSite(d, fileName) {
  const x = SITE.describeSite(d);
  const sync = SITE.syncOffices(S.offices, d.cities || []);
  const older = S.site && (S.site.imported_at || '') > (d.generated_at || '');
  const prevRaw = (await db.all('site_snapshot'))[0]?.data || null;
  const merged = SITE.mergeSiteHistory(prevRaw, d);
  const firstDay = t => (t || []).reduce((m, x) => (x[0] < m ? x[0] : m), '9999');
  const gained = prevRaw && firstDay(merged.tasks) < firstDay(d.tasks) ? firstDay(merged.tasks) : null;
  const dlg = openDialog(`
    <h2>טעינת נתונים מהאתר</h2>
    <p class="small">${esc(fileName)}</p>
    <ul class="merge-sum">
      <li>${x.active} עובדים פעילים (${x.employees} בסך הכול)</li>
      <li>עבודה מתוכננת מ-${L.dayLabel(x.today)} עד ${L.dayLabel(x.to)}; תפוקה ונוכחות מ-${L.dayLabel(x.from)}</li>
      <li>${x.cities} משרדים, ${x.topics} נושאי הדרכה${d.computers ? `, ${d.computers} מחשבים` : ''}</li>
      ${sync.added.length ? `<li class="add">משרדים חדשים: ${esc(sync.added.join(', '))}</li>` : ''}
    </ul>
    ${older ? '<p class="banner warn">הקובץ הזה ישן יותר מהנתונים שכבר נטענו: ממנו יילקחו רק ימי תפוקה ישנים שחסרים. שאר הנתונים נשארים מהקובץ החדש.</p>' : ''}
    ${gained ? `<p class="small">✅ תפוקה תישמר מ-<b>${L.dayLabel(gained)}</b> (האתר מייצא רק 180 יום אחורה, והימים הישנים יותר נשמרים מהקובץ הקודם).</p>` : ''}
    <p class="small muted">נתוני האתר מתעדכנים לפי הקובץ. ימי תפוקה ישנים שכבר נטענו לא נמחקים. העומס, התוכניות וההגדרות שלך לא משתנים.</p>
    <div class="btn-row end"><button class="btn primary" data-ok>טעינה</button><button class="btn ghost" data-cancel>ביטול</button></div>`);
  dlg.querySelector('[data-cancel]').onclick = () => dlg.close();
  dlg.querySelector('[data-ok]').onclick = async () => {
    for (const r of await db.all('site_snapshot')) await db.del('site_snapshot', r.id);
    await db.put('site_snapshot', { id: 'site', imported_at: older ? S.site.imported_at : d.generated_at, data: merged });
    const now = db.nowIso();
    await db.putMany('offices', sync.records.map(r => ({ ...r, updated_at: now })));
    if (d.computers && d.computers !== S.settings.computers) await db.put('settings', { ...S.settings, computers: d.computers });
    await loadAll();
    S.draft = null;
    dlg.close();
    await logAct('site', `נטענו נתוני אתר: ${x.active} עובדים פעילים, קובץ מ-${L.dayLabel(d.generated_at.slice(0, 10))}${sync.added.length ? ` · משרדים חדשים: ${sync.added.join(', ')}` : ''}`);
    toast(`נטענו ${x.active} עובדים`, 'ok');
    render();
  };
}

/** עדכון עומס מקובץ אקסל: תצוגה מקדימה, ואז מילוי טופס העדכון (השמירה כרגיל, אחרי בדיקה). */
async function backlogFromXlsx() {
  const f = await pickFile('.xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  if (!f) return;
  if (!S.draft) S.draft = startDraft();
  const offs = activeOffices();
  let tables;
  try { tables = BX.parseBacklogSheets(await XL.readXlsx(await f.arrayBuffer()), offs, S.draft.date || L.todayStr(), XL.cellDay); }
  catch (e) { console.warn(e); return toast('לא הצלחתי לקרוא את קובץ האקסל', 'err'); }
  if (!tables.length) return toast('לא מצאתי טבלה של משרד × חודש. צריך שורת כותרת עם חודשים (למשל „נובמבר 2026", „11/2026" או „ישן יותר") ועמודה עם שמות המשרדים.', 'err');
  const unclear = tables.filter(t => !t.kind).length > 1;
  const sumItem = i => Object.values(i.months).reduce((a, b) => a + b, 0) + i.older;
  const offOpts = sel => `<option value="">לא לטעון</option>${offs.map(o => `<option value="${esc(o.id)}" ${sel === o.id ? 'selected' : ''}>${esc(o.name)}</option>`).join('')}<option value="inq" ${sel === 'inq' ? 'selected' : ''}>פניות</option>`;
  const dlg = openDialog(`<h2>📄 עדכון עומס מאקסל</h2>
    <p class="small">${esc(f.name)} · נמצאו ${tables.length} ${tables.length === 1 ? 'טבלה' : 'טבלאות'}</p>
    <div class="dlg-scroll">${tables.map((t, ti) => `<section class="bx-table">
      <div class="bx-head"><b>${esc(t.sheet)}</b> <span class="muted small">${t.months.length ? `${L.monthLabel(t.months[0], true)}–${L.monthLabel(t.months[t.months.length - 1], true)}` : ''}</span>
        <label class="bx-kind ${!t.kind ? 'ask' : ''}">זה: <select data-tkind="${ti}">${!t.kind && unclear ? '<option value="">— לבחור —</option>' : ''}<option value="pool" ${t.kind === 'pool' || (!t.kind && !unclear) ? 'selected' : ''}>במאגר</option><option value="treat" ${t.kind === 'treat' ? 'selected' : ''}>בטיפול</option><option value="skip">לא לטעון</option></select></label>
        <span class="muted small">${t.kind ? esc(t.why) : unclear ? 'לא ברור מהקובץ – צריך לבחור' : 'לא כתוב בקובץ, הנחתי „במאגר"'}</span></div>
      <table class="mb-table"><thead><tr><th>בקובץ</th><th>משרד</th><th>סה״כ</th></tr></thead><tbody>${t.items.map((i, ii) => `<tr><th>${esc(i.label)}${i.rowKind ? ` <span class="tag">${i.rowKind === 'treat' ? 'בטיפול' : 'במאגר'}</span>` : ''}</th><td>${i.office ? esc(i.office === 'inq' ? 'פניות' : offs.find(o => o.id === i.office)?.name || '') : `<select data-imap="${ti}|${ii}">${offOpts('')}</select>`}</td><td>${fmt(sumItem(i))}</td></tr>`).join('')}</tbody></table>
    </section>`).join('')}</div>
    <p class="small muted">הקובץ ממלא את טופס העדכון (משרד שמופיע בקובץ מקבל את המספרים מהקובץ; משרד שלא מופיע נשאר כמו שהיה). בודקים ולוחצים „שמירה" כרגיל.</p>
    <div class="btn-row end"><button class="btn primary" data-ok>מילוי הטופס</button><button class="btn ghost" data-cancel>ביטול</button></div>`, { wide: true });
  dlg.querySelector('[data-cancel]').onclick = () => dlg.close();
  dlg.querySelector('[data-ok]').onclick = () => {
    const kinds = tables.map((t, ti) => dlg.querySelector(`[data-tkind="${ti}"]`).value);
    if (kinds.some(k => !k)) return toast('צריך לבחור לכל טבלה אם היא „במאגר" או „בטיפול"', 'err');
    for (const x of dlg.querySelectorAll('[data-imap]')) { const [ti, ii] = x.dataset.imap.split('|').map(Number); tables[ti].items[ii].office = x.value || null; }
    const d = S.draft, B = d.olderYm;
    let n = 0;
    for (const [ti, t] of tables.entries()) {
      if (kinds[ti] === 'skip') continue;
      for (const i of t.items) {
        if (!i.office) continue;
        const f2 = (i.rowKind || kinds[ti]) === 'treat' ? 'treat' : 'cells';
        if (i.office === 'inq' && f2 === 'treat') continue; // לפניות אין „בטיפול"
        const k = i.office === 'inq' ? L.backlogKey('inquiries', null) : L.backlogKey('reports', i.office);
        const src = {}; let old = i.older;
        const row = {};
        for (const [ym, v] of Object.entries(i.months)) { if (ym <= B) { old += v; src[ym] = (src[ym] || 0) + v; } else row[ym] = v; }
        if (old) row[B] = old;
        d[f2][k] = row;
        d.olderSrc = d.olderSrc || { cells: {}, treat: {} };
        d.olderSrc[f2] = d.olderSrc[f2] || {};
        if (Object.keys(src).length && !i.older) d.olderSrc[f2][k] = src; else delete d.olderSrc[f2][k];
        n++;
      }
    }
    d.cum = null;
    dlg.close();
    S.entryOpen = true;
    render();
    storeDraft();
    toast(n ? `מולאו ${n} שורות מהקובץ. בודקים ולוחצים „שמירה"` : 'לא מולא כלום', n ? 'ok' : 'err');
  };
}

/** שמות מקוצרים מטבלת המעקב שהמשתמש התאים ידנית לעובד באתר (נשמר במכשיר). */
const nameMap = () => { try { return JSON.parse(localStorage.getItem('planner.name_map') || '{}'); } catch { return {}; } };

/** קובץ שעות (שורה לעובד, לכל חודש: בפועל | חופש | מחלה): תצוגה מקדימה, התאמת שמות ושמירה. */
async function importHoursXlsx(f, sheets) {
  const data = S.site?.data;
  if (!data) return toast('קודם טוענים את קובץ »ייצוא לתכנון« מהאתר: ממנו האפליקציה יודעת מי העובדים', 'err');
  let p;
  try {
    sheets = sheets || await XL.readXlsx(await f.arrayBuffer());
    p = HX.parseHoursSheets(sheets, data.employees, nameMap(), HX.refDayFromName(f.name) || L.todayStr(), XL.cellDay);
  } catch (e) { console.warn(e); return toast('לא הצלחתי לקרוא את קובץ האקסל', 'err'); }
  if (!p || !p.months.length) return toast('לא זיהיתי קובץ שעות. המבנה הצפוי: שורה לכל עובד, שמות החודשים בשורה העליונה, ומתחת לכל חודש עמודות „בפועל", „חופש", „מחלה".', 'err');
  const people = p.people.filter(x => x.by.size);
  const sum = (x, f) => [...x.by.values()].reduce((a, v) => a + (v[f] || 0), 0);
  const cur = (id, m) => S.hours.find(h => String(h.emp) === String(id) && h.ym === m);
  const opts = [...data.employees].filter(e => !e.former).sort((a, b) => (b.active ? 1 : 0) - (a.active ? 1 : 0) || a.name.localeCompare(b.name, 'he'));
  const sel = x => { const w = x.name.split(' ')[0]; const o = [...opts].sort((a, b) => (b.name.startsWith(w) ? 1 : 0) - (a.name.startsWith(w) ? 1 : 0)); return `<select data-map="${esc(x.name)}"><option value="">עובד לשעבר / לא באתר</option><option value="-" ${x.skip ? 'selected' : ''}>לא לטעון</option>${o.map(e => `<option value="${esc(String(e.id))}" ${x.mapped && x.emp === String(e.id) ? 'selected' : ''}>${esc(e.name)}${e.active ? '' : ' (לא פעיל)'}</option>`).join('')}</select>`; };
  const unk = people.filter(x => !x.emp || x.mapped || x.skip);
  const fr = p.months[0], to = p.months[p.months.length - 1];
  const T = f => fmt(Math.round(people.reduce((a, x) => a + sum(x, f), 0)));
  const dlg = openDialog(`<h2>📄 טעינת שעות מאקסל</h2>
    <p class="small">${esc(f.name)} · גיליון „${esc(p.sheet)}" · <b>${L.monthLabel(fr)}${fr !== to ? ' – ' + L.monthLabel(to) : ''}</b> · ${people.length} עובדים</p>
    <p class="small muted">שעות בפועל ← לחישוב דוחות ופניות לשעה. חופש ומחלה נשמרים לידיעה בלבד.</p>
    ${unk.length ? `<div class="banner small"><div><b>שמות שלא זוהו באתר (${unk.length})</b>: בוחרים מי זה. „עובד לשעבר" שומר את השעות לפי השם שבקובץ (יתחברו לתפוקה של עובד לשעבר באותו שם). הבחירה נשמרת לקבצים הבאים.
      <table class="map-table">${unk.map(x => `<tr><th>${esc(x.name)}</th><td>${sel(x)}</td></tr>`).join('')}</table></div></div>` : '<p class="small">✅ כל השמות זוהו כעובדים באתר.</p>'}
    <div class="dlg-scroll"><table class="mb-table hrs-table"><thead><tr><th>עובד</th><th>חודשים</th><th>בפועל</th><th>חופש</th><th>מחלה</th></tr></thead><tbody>
    ${people.map(x => `<tr><th>${esc(x.name)}${x.emp && !x.mapped ? (x.empName !== x.name ? `<div class="per">← ${esc(x.empName)}</div>` : '') : `<div class="per">${x.skip ? 'לא ייטען' : x.mapped ? '← ' + esc(x.empName) : 'לא באתר'}</div>`}</th><td>${x.by.size}</td><td><b>${fmt(Math.round(sum(x, 'hours')))}</b></td><td>${sum(x, 'vacation') ? fmt(Math.round(sum(x, 'vacation'))) : '—'}</td><td>${sum(x, 'sick') ? fmt(Math.round(sum(x, 'sick'))) : '—'}</td></tr>`).join('')}
    <tr class="tot"><th>סה״כ</th><td></td><td><b>${T('hours')}</b></td><td>${T('vacation')}</td><td>${T('sick')}</td></tr>
    </tbody></table></div>
    <p class="small muted hx-old"></p>
    <div class="btn-row end"><button class="btn primary" data-ok>טעינה</button><button class="btn ghost" data-cancel>ביטול</button></div>`);
  const target = x => { const s = dlg.querySelector(`select[data-map="${CSS.escape(x.name)}"]`); if (!s) return x.emp; return s.value === '-' ? null : s.value || SITE.FORMER + x.name; };
  const old = () => { let n = 0; for (const x of people) { const id = target(x); if (id) for (const m of x.by.keys()) if (cur(id, m)) n++; } return n; };
  const showOld = () => { const n = old(); dlg.querySelector('.hx-old').textContent = n ? `${n === 1 ? 'לעובד אחד בחודש אחד' : `ל-${n} צירופים של עובד × חודש`} כבר יש שעות באפליקציה: הנתונים מהקובץ יחליפו אותן.` : ''; };
  showOld();
  dlg.addEventListener('change', showOld);
  dlg.querySelector('[data-cancel]').onclick = () => dlg.close();
  dlg.querySelector('[data-ok]').onclick = async () => {
    const nm = nameMap();
    for (const s of dlg.querySelectorAll('select[data-map]')) { if (s.value) nm[s.dataset.map] = s.value; else delete nm[s.dataset.map]; }
    localStorage.setItem('planner.name_map', JSON.stringify(nm));
    const now = db.nowIso(), recs = [];
    let skipped = 0;
    for (const x of people) {
      const id = target(x);
      if (!id) { skipped++; continue; }
      for (const [m, v] of x.by) {
        const o = cur(id, m);
        const rec = { ...(o || {}), id: id + '|' + m, emp: id, ym: m, hours: v.hours ?? o?.hours ?? null, vacation: v.vacation ?? o?.vacation ?? 0, sick: v.sick ?? o?.sick ?? 0, deleted: false, updated_at: now };
        if (!(rec.hours > 0 || rec.vacation > 0 || rec.sick > 0)) { if (o) recs.push({ ...o, deleted: true, updated_at: now }); continue; }
        if (o && o.hours === rec.hours && (o.vacation || 0) === rec.vacation && (o.sick || 0) === rec.sick) continue;
        recs.push(rec);
      }
    }
    if (recs.length) await db.putMany('emp_hours', recs);
    await loadAll();
    dlg.close();
    const months = `${L.monthLabel(fr, true)}${fr !== to ? '–' + L.monthLabel(to, true) : ''}`;
    await logAct('hours', `נטען קובץ שעות (${f.name}): ${months}, ${people.length - skipped} עובדים`, { details: people.map(x => `${x.name}: ${fmt(Math.round(sum(x, 'hours')))} בפועל, ${fmt(Math.round(sum(x, 'vacation')))} חופש, ${fmt(Math.round(sum(x, 'sick')))} מחלה`) });
    toast(recs.length ? `נשמרו שעות: ${recs.length} שורות (${months})` : 'אין שינוי: כל השעות כבר היו מעודכנות', 'ok');
    render();
  };
}

/** קובץ התפוקה החודשי של האתר (output_YYYY-MM.xlsx): תצוגה מקדימה ושמירה. */
async function importOutputXlsx(f) {
  if (!S.site) return toast('קודם טוענים את קובץ »ייצוא לתכנון« מהאתר: ממנו האפליקציה יודעת מי העובדים והמשרדים', 'err');
  let parsed;
  try {
    const sheets = await XL.readXlsx(await f.arrayBuffer());
    if (HX.looksLikeHours(sheets)) return importHoursXlsx(f, sheets);
    parsed = SITE.parseOutputSheets(sheets, S.site.data, XL.cellDay);
    if (!parsed || !parsed.months.length) parsed = SITE.parseGridSheets(sheets, S.site.data, XL.cellDay, nameMap()) || parsed;
  }
  catch (e) { console.warn(e); return toast('לא הצלחתי לקרוא את קובץ האקסל', 'err'); }
  if (!parsed || !parsed.months.length) return toast('לא זיהיתי את מבנה הקובץ. אפשר לטעון את קובץ התפוקה החודשי מהאתר (output_חודש.xlsx), או טבלת מעקב: שורה לכל עובד, תאריכים בשורה העליונה, ומתחת לכל תאריך עמודה לכל משרד.', 'err');
  const exists = parsed.months.filter(m => S.outputs.some(o => o.id === m.ym));
  const bad = parsed.badCities.map(([n, c]) => `עיר „${n}" (${c} שורות)`);
  const former = parsed.formerNames;
  const dlg = openDialog(`
    <h2>טעינת תפוקה מאקסל</h2>
    <p class="small">${esc(f.name)} · גיליון „${esc(parsed.sheet)}" · ${fmt(parsed.rowsRead)} שורות${parsed.grid ? ' · <b>טבלת מעקב</b> (דוחות בלבד)' : ''}</p>
    ${parsed.matched?.length ? `<details class="small"><summary>${parsed.matched.length} שמות מקוצרים הותאמו לעובדים באתר – כדאי לעבור</summary>${parsed.matched.map(([a, b]) => `${esc(a)} ← ${esc(b)}`).join('<br>')}</details>` : ''}
    <table class="team-table"><thead><tr><th>חודש</th><th>ימים</th><th>דוחות</th><th>פניות</th></tr></thead>
      <tbody>${parsed.months.map(m => `<tr><th>${L.monthLabel(m.ym)}<div class="muted small">${(() => { const ds = m.rows.map(t => t[0]).sort(); return ds.length ? `${shortDay(ds[0])}–${shortDay(ds[ds.length - 1])}` : ''; })()}</div></th><td>${m.days}</td><td>${fmt(m.reports)}</td><td>${fmt(m.inquiries)}</td></tr>`).join('')}</tbody></table>
    ${former.length && parsed.grid ? `<div class="banner small"><div><b>שמות שלא זוהו (${former.length})</b>: בוחרים מי זה, או משאירים „עובד לשעבר" (נספר בסיכומים ובממוצעים, לא בשיבוץ). הבחירה נשמרת לקבצים הבאים.
      <table class="map-table">${former.map(([n, c]) => { const w = n.split(' ')[0]; const emps = [...S.site.data.employees].filter(e => !e.former).sort((a, b) => (b.name.startsWith(w) ? 1 : 0) - (a.name.startsWith(w) ? 1 : 0) || a.name.localeCompare(b.name, 'he')); return `<tr><th>${esc(n)} <span class="muted">(${c})</span></th><td><select data-map="${esc(n)}"><option value="">עובד לשעבר</option>${emps.map(e => `<option value="${esc(String(e.id))}">${esc(e.name)}${e.active ? '' : ' (לא פעיל)'}</option>`).join('')}</select></td></tr>`; }).join('')}</table></div></div>`
    : former.length ? `<div class="banner small"><div><b>עובדים שלא נמצאו באתר (${former.length})</b> – כנראה עזבו. התפוקה שלהם תיטען כ„עובד לשעבר": נספרת בסיכומים ובממוצעים, ולא נכנסת לשיבוץ ולתחזית. אם זה עובד נוכחי ששמו כתוב אחרת, כדאי לתקן את השם באקסל.<br><b>${former.map(([n, c]) => `${esc(n)} <span class="muted">(${c} שורות)</span>`).join(' · ')}</b></div></div>` : ''}
    ${bad.length ? `<p class="banner warn small">משרדים שלא הותאמו לנתוני האתר, והשורות שלהם לא ייטענו: ${esc(bad.join(' · '))}</p>` : ''}
    ${!former.length && !bad.length ? '<p class="small">✅ כל העובדים והמשרדים הותאמו לנתוני האתר.</p>' : ''}
    ${exists.length ? `<p class="small muted">${esc(exists.map(m => L.monthLabel(m.ym)).join(', '))}: חלק כבר נטען מקובץ קודם. הימים שבקובץ הזה יוחלפו, ושאר הימים של החודש יישמרו.</p>` : ''}
    <p class="small muted">${parsed.grid ? 'לכל עובד ויום שבטבלה, הדוחות מהטבלה מחליפים את הדוחות שהגיעו מהאתר (פניות ופעילויות אחרות מהאתר נשמרות), כך ששום דוח לא נספר פעמיים.' : 'לכל עובד ויום שבקובץ, הנתונים מהקובץ מחליפים את מה שהגיע מהאתר, כך ששום יום לא נספר פעמיים.'} ימים שלא בקובץ נשארים מהאתר. אפשר להסיר את הקובץ אחר כך ב„עוד".</p>
    <div class="btn-row end"><button class="btn primary" data-ok>טעינה</button><button class="btn ghost" data-cancel>ביטול</button></div>`);
  dlg.querySelector('[data-cancel]').onclick = () => dlg.close();
  dlg.querySelector('[data-ok]').onclick = async () => {
    // שמות שהותאמו ידנית: מחליפים את המזהה בשורות ושומרים את ההתאמה לפעם הבאה
    const picks = [...dlg.querySelectorAll('select[data-map]')].filter(x => x.value);
    if (picks.length) {
      const nm = nameMap();
      for (const x of picks) {
        nm[x.dataset.map] = x.value;
        const from = SITE.FORMER + x.dataset.map, to = S.site.data.employees.find(e => String(e.id) === x.value)?.id ?? x.value;
        for (const m of parsed.months) for (const t of m.rows) if (t[1] === from) t[1] = to;
      }
      localStorage.setItem('planner.name_map', JSON.stringify(nm));
    }
    // חודש שכבר נטען (למשל מקובץ שמתחיל ב-21 לחודש): רק הימים שבקובץ החדש מוחלפים, שאר החודש נשמר
    await db.putMany('output_import', parsed.months.map(m => {
      const old = S.outputs.find(o => o.id === m.ym);
      const x = SITE.mergeMonthRows(old?.rows, m.rows);
      const files = [...new Set([...(old?.file ? old.file.split(' + ') : []), f.name])].join(' + ');
      return { id: m.ym, file: files, rows: x.rows, reports: x.reports, inquiries: x.inquiries, updated_at: db.nowIso() };
    }));
    await loadAll();
    dlg.close();
    await logAct('output', `נטענה תפוקה מאקסל (${f.name}): ${parsed.months.map(m => L.monthLabel(m.ym)).join(', ')}`, { details: [...parsed.months.map(m => `${L.monthLabel(m.ym)}: ${fmt(m.reports)} דוחות, ${fmt(m.inquiries)} פניות`), ...(former.length ? [`עובדים לשעבר: ${former.map(([n]) => n).join(', ')}`] : [])] });
    toast(`נטענה תפוקה: ${parsed.months.map(m => L.monthLabel(m.ym)).join(', ')}`, 'ok');
    render();
  };
}

async function doRestore() {
  const f = await pickFile('.json,application/json,.xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  if (!f) return;
  const head = new Uint8Array(await f.slice(0, 2).arrayBuffer());
  if (/\.xlsx$/i.test(f.name) || (head[0] === 0x50 && head[1] === 0x4b)) return importOutputXlsx(f);
  if (/\.xls$/i.test(f.name)) return toast('קובץ ‎.xls ישן: פותחים באקסל ושומרים בשם כ-‎.xlsx', 'err');
  let payload;
  try { payload = JSON.parse(await f.text()); } catch { return toast('הקובץ לא נקרא. האם זה הקובץ הנכון?', 'err'); }
  if (SITE.isSiteExport(payload)) return importSite(payload, f.name);
  if (payload?.app !== 'department-planner' || !payload.data) return toast('זה לא קובץ של אפליקציית התכנון או של אתר הנוכחות', 'err');
  const local = await db.dumpAll();
  const plan = L.planMerge(local, payload.data, db.STORES);
  const d = L.describeMerge(plan);
  const nothing = !d.nAdd && !d.nUpdate;
  const dlg = openDialog(`
    <h2>שחזור / מיזוג</h2>
    <p class="small">קובץ מ-${esc(L.dayLabel(payload.exported_at.slice(0, 10)))}, ${esc(f.name)}</p>
    ${nothing ? '<p>אין מה לעדכן: כל מה שבקובץ כבר נמצא כאן או ישן יותר.</p>' : `
    <ul class="merge-sum">
      ${d.nAdd ? `<li class="add">יתווספו ${d.nAdd}: ${esc(d.add)}</li>` : ''}
      ${d.nUpdate ? `<li class="upd">יעודכנו ${d.nUpdate} (הגרסה בקובץ חדשה יותר): ${esc(d.update)}</li>` : ''}
    </ul>`}
    ${d.nKeep ? `<p class="small muted">${d.nKeep} רשומות יישארו כמו שהן, כי הגרסה במכשיר הזה חדשה יותר.</p>` : ''}
    <p class="small muted">שום דבר לא נמחק מהמכשיר הזה.</p>
    <div class="btn-row end">
      ${nothing ? '' : '<button class="btn primary" data-ok>מיזוג</button>'}
      <button class="btn ghost" data-cancel>${nothing ? 'סגירה' : 'ביטול'}</button>
    </div>`);
  dlg.querySelector('[data-cancel]').onclick = () => dlg.close();
  const ok = dlg.querySelector('[data-ok]');
  if (ok) ok.onclick = async () => {
    const by = {};
    for (const x of [...plan.add, ...plan.update]) (by[x.store] ||= []).push(x.rec);
    for (const [s, recs] of Object.entries(by)) {
      if (s === 'site_snapshot') { for (const r of await db.all(s)) await db.del(s, r.id); }
      await db.putMany(s, recs);
    }
    await loadAll();
    dlg.close();
    S.draft = null;
    await logAct('merge', `שחזור / מיזוג מקובץ ${f.name}${d.nAdd ? ` · נוספו ${d.nAdd}` : ''}${d.nUpdate ? ` · עודכנו ${d.nUpdate}` : ''}`, { details: [d.add, d.update].filter(Boolean) });
    toast('המיזוג הסתיים', 'ok');
    render();
  };
}

/* ---------- אירועים ---------- */

async function refreshBackupState() {
  S.snapshots = await AB.listSnapshots();
  if (AB.folderSupported()) {
    const meta = await db.get('meta', 'backup_dir');
    S.folder = meta?.name || null;
    S.folderPerm = await AB.folderPermission();
    S.folderLast = await AB.folderLast();
  }
}

async function folderBackup(interactive) {
  if (interactive && (await AB.folderPermission(true)) !== 'granted') return toast('אין הרשאה לתיקייה', 'err');
  const name = await AB.writeToFolder();
  if (name) { markBackedUp(); if (interactive) toast(`נשמר: ${name}`, 'ok'); }
  await refreshBackupState();
}

async function onAct(act, el) {
  if (await TUI.onAct(act, el)) return;
  if (await PUI.onAct(act, el)) return;
  switch (act) {
    case 'folder-choose':
      try { await AB.chooseFolder(); await folderBackup(true); } catch (e) { if (e?.name !== 'AbortError') toast('בחירת התיקייה נכשלה', 'err'); }
      render(); break;
    case 'folder-allow': case 'folder-now': await folderBackup(true); render(); break;
    case 'folder-forget': await AB.forgetFolder(); await refreshBackupState(); render(); break;
    case 'snap-restore': {
      const id = el.dataset.id;
      if (!confirm(id === 'before-restore' ? 'לחזור למצב שלפני השחזור האחרון?' : `לחזור למצב מ-${L.dayLabel(id)}? כל מה שהשתנה מאז יוחלף (המצב הנוכחי יישמר כ„לפני השחזור").`)) return;
      await AB.restoreSnapshot(id); await loadAll(); await refreshBackupState(); S.draft = null;
      await logAct('backup_restore', id === 'before-restore' ? 'בוטל השחזור האחרון (חזרה למצב שלפניו)' : `שוחזר גיבוי אוטומטי מ-${L.dayLabel(id)}`);
      toast('הנתונים שוחזרו', 'ok'); render(); break;
    }
    case 'entry-xlsx': backlogFromXlsx(); break;
    case 'entry-open': S.draft = startDraft(); S.entryOpen = true; render(); window.scrollTo(0, 0); break;
    case 'entry-close': case 'entry-reset': {
      const r = await askUnsaved();
      if (r === 'stay') break;
      if (r === 'save') { await saveDraft(); break; }
      dropStoredDraft(); S.draft = null;
      if (act === 'entry-close') S.entryOpen = false;
      render(); break;
    }
    case 'draft-drop': {
      if (!confirm('למחוק את הטיוטה שלא נשמרה? יוצגו המספרים מהעדכון האחרון.')) break;
      dropStoredDraft(); S.draft = null; render(); break;
    }
    case 'act-more': S.actShow += 50; render(); break;
    case 'act-restore': {
      const a = S.activity.find(x => x.id === el.dataset.id);
      if (!a?.prev?.length) break;
      const dates = [...new Set(a.prev.map(r => r.date))].map(L.dayLabel).join(', ');
      if (!confirm(`להחזיר את צילום המצב מ-${dates} כפי שהיה לפני הפעולה הזו? מה שיש עכשיו באותו יום יישמר ביומן, כך שאפשר לחזור גם ממנו.`)) break;
      await restoreRecords(a.prev, `הוחזר צילום מצב מ-${dates} (מהיומן: „${a.text.slice(0, 40)}${a.text.length > 40 ? '…' : ''}")`);
      toast('הוחזר', 'ok'); render(); break;
    }
    case 'prog-unit': S.progUnit = el.dataset.unit; render(); break;
    case 'prog-period': S.progPer = { mode: 'days', days: Number(el.dataset.days) }; render(); break;
    case 'prog-month': S.progPer = { mode: 'month', ym: el.dataset.ym }; render(); break;
    case 'prog-range': { const r = L.periodRange(S.progPer); S.progPer = { mode: 'range', from: r.from || '', to: r.until }; render(); break; }
    case 'prog-emp': { const id = el.dataset.id; S.progEmps.has(id) ? S.progEmps.delete(id) : S.progEmps.add(id); S.progQ = ''; pref('prog_emps', JSON.stringify([...S.progEmps])); render(); break; }
    case 'hours-open': hoursDialog(); break;
    case 'out-xlsx': exportOutputXlsx(); break;
    case 'prog-emp-clear': S.progEmps.clear(); pref('prog_emps', '[]'); render(); break;
    case 'team-filt-clear': ['teamGroup', 'teamOff', 'teamTrack'].forEach(k => setPref(k, '')); render(); break;
    case 'pref-flip': { const kk = el.dataset.key, base = kk.slice(0, -3), def = vpref(base + 'K', base === 'team' ? 'name' : '') === 'name' ? 'asc' : 'desc'; setPref(kk, vpref(kk, def) === 'desc' ? 'asc' : 'desc'); render(); break; }
    case 'pref-sort': {
      const key = el.dataset.key, k = el.dataset.k;
      if (vpref(key + 'K', '') === k) setPref(key + 'Dir', vpref(key + 'Dir', 'desc') === 'desc' ? 'asc' : 'desc');
      else { setPref(key + 'K', k); setPref(key + 'Dir', k === 'name' ? 'asc' : 'desc'); }
      render(); break;
    }
    case 'emp-sort': {
      const k = el.dataset.k;
      S.empSort = S.empSort.k === k ? { k, dir: S.empSort.dir === 'desc' ? 'asc' : 'desc' } : { k, dir: k === 'name' ? 'asc' : 'desc' };
      localStorage.setItem('planner.emp_sort', JSON.stringify(S.empSort)); render(); break;
    }
    case 'emp-sort-dir': S.empSort = { ...S.empSort, dir: S.empSort.dir === 'desc' ? 'asc' : 'desc' }; localStorage.setItem('planner.emp_sort', JSON.stringify(S.empSort)); render(); break;
    case 'prog-toggle': { const k = el.dataset.key; S.progOpen.has(k) ? S.progOpen.delete(k) : S.progOpen.add(k); render(); break; }
    case 'hist-toggle': { const k = el.dataset.key; S.openHist.has(k) ? S.openHist.delete(k) : S.openHist.add(k); render(); break; }
    case 'hist-all': { const k = el.dataset.key; S.histAll.has(k) ? S.histAll.delete(k) : S.histAll.add(k); render(); break; }
    case 'card-toggle': { if (el.tagName === 'ARTICLE' && window.event?.target?.closest?.('.mbreak, .mhist')) break; const k = el.dataset.key; S.openCards.has(k) ? S.openCards.delete(k) : S.openCards.add(k); render(); break; }
    case 'entry-save': await saveDraft(); break;
    case 'row-cum': {
      const k = el.dataset.k;
      // שגיאות בשורות של המשרד הזה נמחקות (החודש השגוי פשוט לא נשמר); הכמויות לפי חודש נשארות כמו שהן
      if (S.draft.cumErr) for (const e of [...S.draft.cumErr]) if (e.split('|').slice(1, 3).join('|') === k) S.draft.cumErr.delete(e);
      S.cumBy[k] = !isCumRow(k); vpref('entry_cum_by', JSON.stringify(S.cumBy));
      syncCum();
      for (const f of ['cells', 'treat']) if (S.draft[f][k]) buildCumRow(f, k);
      redrawEntryTable(); break;
    }
    case 'backup': await doBackup(); break;
    case 'export-csv': await shareOrDownload(exportName('csv'), X.toCsv(report()), 'text/csv'); break;
    case 'export-xlsx': {
      const sheets = buildBacklogSheets(S.offices, S.backlog, th(), L.todayStr());
      if (!sheets) { toast('עוד לא הוזן עומס', 'err'); break; }
      await shareOrDownload(exportName('xlsx'), new Blob([await writeXlsx(sheets)]), 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
      break;
    }
    case 'export-json': await shareOrDownload(exportName('json'), X.toJson(report()), 'application/json'); break;
    case 'export-md': showMarkdown(); break;
    case 'export-open': {
      const dlg = openDialog(`${exportPanel()}<div class="btn-row end"><button class="btn ghost" data-cancel>סגירה</button></div>`);
      dlg.querySelector('[data-cancel]').onclick = () => dlg.close();
      dlg.addEventListener('click', e => { const b = e.target.closest('[data-act^="export-"]'); if (b && !b.disabled) { if (b.dataset.act === 'export-md') dlg.close(); onAct(b.dataset.act, b); } });
      break;
    }
    case 'backup-share': await doShareBackup(); break;
    case 'restore': case 'open-file': await doRestore(); break;
    case 'settings-open': {
      const dlg = openDialog(`<div class="dlg-scroll">${settingsView()}${historyView()}${activityView()}</div><div class="btn-row end"><button class="btn ghost" data-cancel>סגירה</button></div>`, { wide: true });
      dlg.querySelector('[data-cancel]').onclick = () => dlg.close();
      dlg.addEventListener('click', e => { const b = e.target.closest('[data-act]'); if (b) onAct(b.dataset.act, b).then(() => { if (dlg.open) { dlg.querySelector('.dlg-scroll').innerHTML = settingsView() + historyView() + activityView(); } }); });
      break;
    }
    case 'settings-save': {
      const root = el.closest('dialog') || document;
      const n = id => Number($(id, root).value);
      const orange = n('#set-orange'), red = n('#set-red');
      if (!(orange > 0 && red > orange)) return toast('הסף האדום צריך להיות גדול מהכתום', 'err');
      const by = {};
      root.querySelectorAll('input[data-th]').forEach(i => { if (i.value !== '') (by[i.dataset.th] ||= {})[i.dataset.thF] = Number(i.value); });
      for (const [id, x] of Object.entries(by)) {
        x.orange ??= orange; x.red ??= red;
        if (!(x.orange > 0 && x.red > x.orange)) { const nm = id === 'inquiries' ? 'פניות' : S.offices.find(o => o.id === id)?.name; return toast(`${nm}: הסף „ישן מאוד" צריך להיות גדול מ„ישן"`, 'err'); }
      }
      S.settings = await db.put('settings', { ...S.settings, age_thresholds: { orange, red }, thresholds_by: by, urgency_mode: root.querySelector('input[name="set-urg"]:checked')?.value || 'auto', computers: n('#set-computers') || null, backup_reminder_days: n('#set-backup-days') || 1,
        daily_download: $('#set-daily-dl', root).checked, inquiry_mode: $('#set-inq-mode', root).value,
        inquiry_target_days: n('#set-inq-days') || 14, inquiry_people: Math.max(0, n('#set-inq-people') || 0) });
      S.layoutPref = $('#set-layout', root).value; vpref('layout', S.layoutPref);
      S.themePref = $('#set-theme', root).value; vpref('theme', S.themePref);
      await logAct('settings', 'ההגדרות נשמרו');
      toast('ההגדרות נשמרו', 'ok');
      const dlg = el.closest('dialog');
      if (dlg) dlg.close();
      render();
      break;
    }
    case 'office-add': {
      const root = el.closest('dialog') || document;
      const name = $('#new-office', root).value.trim();
      if (!name) return;
      if (S.offices.some(o => !o.deleted && o.name === name)) return toast('יש כבר משרד בשם הזה', 'err');
      await db.put('offices', { id: 'loc-' + Date.now().toString(36), name, source: 'local', active: true, sort: 100 });
      S.offices = await db.all('offices'); S.draft = null; render();
      break;
    }
    case 'office-toggle': {
      const o = S.offices.find(x => x.id === el.dataset.id);
      await db.put('offices', { ...o, active: !o.active });
      S.offices = await db.all('offices'); S.draft = null; render();
      break;
    }
    case 'office-rename': {
      const o = S.offices.find(x => x.id === el.dataset.id);
      const name = prompt('שם חדש', o.name);
      if (!name || !name.trim()) return;
      await db.put('offices', { ...o, name: name.trim() });
      S.offices = await db.all('offices'); render();
      break;
    }
    case 'output-del': {
      const o = S.outputs.find(x => x.id === el.dataset.id);
      if (!o || !confirm(`להסיר את התפוקה של ${L.monthLabel(o.id)} שנטענה מאקסל? (נתוני האתר עצמם לא משתנים)`)) return;
      await db.put('output_import', { ...o, rows: [], deleted: true });
      await loadAll();
      await logAct('output', `הוסרה תפוקה מאקסל: ${L.monthLabel(o.id)}${o.file ? ` (${o.file})` : ''}`);
      render();
      break;
    }
    case 'snap-del': {
      const d = el.dataset.date;
      if (!confirm(`למחוק את צילום המצב מ-${L.dayLabel(d)}?`)) return;
      // מחיקה רכה: כך היא עוברת גם למכשיר השני דרך הגיבוי. הרשומות נשמרות ביומן כדי שאפשר יהיה להחזיר.
      const now = db.nowIso();
      const gone = S.backlog.filter(r => r.date === d && !r.deleted);
      await db.putMany('backlog', gone.map(r => ({ ...r, deleted: true, updated_at: now })));
      S.backlog = await db.all('backlog'); S.draft = null;
      await logAct('delete', `נמחק צילום מצב מ-${L.dayLabel(d)} (${fmt(gone.reduce((a, r) => a + L.snapTotal(r), 0))} ממתינים)`, { prev: gone, details: gone.map(r => `${officeName(r.office_id)}: ${fmt(L.snapTotal(r))}`) });
      render();
      toastAction(`נמחק צילום המצב מ-${L.dayLabel(d)}`, 'ביטול', async () => { await restoreRecords(gone, `בוטלה מחיקת צילום המצב מ-${L.dayLabel(d)}`); toast('המחיקה בוטלה', 'ok'); render(); });
      break;
    }
  }
}

function bindGlobal() {
  window.addEventListener('beforeunload', e => { if (S.draft && draftChanges()) { storeDraftNow(); e.preventDefault(); e.returnValue = ''; } });
  document.addEventListener('visibilitychange', () => { if (document.hidden && S.draft) storeDraftNow(); });
  document.addEventListener('click', e => {
    if (e.target.closest('dialog')) return; // לדיאלוגים יש מאזינים משלהם
    const tab = e.target.closest('[data-tab]');
    if (tab) { S.tab = tab.dataset.tab; vpref('tab', S.tab); render(); window.scrollTo(0, 0); return; }
    const b = e.target.closest('[data-act]');
    if (b && !b.disabled) onAct(b.dataset.act, b);
  });
  document.addEventListener('input', e => {
    const id = e.target.id;
    if (id !== 'team-q' && id !== 'prog-q') return;
    if (id === 'team-q') S.teamQuery = e.target.value; else S.progQ = e.target.value;
    render();
    const i = document.getElementById(id);
    if (i) { i.focus(); i.setSelectionRange(i.value.length, i.value.length); }
  });
  document.addEventListener('change', e => {
    const id = e.target.id;
    const pk = e.target.dataset?.pref;
    if (pk) { setPref(pk, e.target.value); if (pk.endsWith('K')) setPref(pk.slice(0, -1) + 'Dir', e.target.value === 'name' ? 'asc' : 'desc'); render(); return; }
    if (id === 'emp-sort-k') { const k = e.target.value; S.empSort = { k, dir: k === 'name' ? 'asc' : 'desc' }; localStorage.setItem('planner.emp_sort', JSON.stringify(S.empSort)); render(); return; }
    if (id !== 'prog-from' && id !== 'prog-to') return;
    S.progPer = { ...S.progPer, mode: 'range', [id === 'prog-from' ? 'from' : 'to']: e.target.value };
    render();
  });
  let wasDesktop = isDesktop();
  window.addEventListener('resize', () => { const d = isDesktop(); if (d !== wasDesktop) { wasDesktop = d; S.entryOpen = false; render(); } });
  matchMedia('(prefers-color-scheme: dark)').addEventListener?.('change', applyTheme);
}

async function main() {
  const step = x => { window.__plannerStep = x; };
  step('load');
  await loadAll();
  if (isEmpty() && !S.tasks.some(t => !t.deleted)) S.tab = 'load'; // אפליקציה חדשה: מסך הפתיחה
  step('bind');
  bindGlobal();
  PUI.bind();
  step('render');
  render();
  window.__plannerStarted = true;
  step('started');
  if ('serviceWorker' in navigator && location.protocol !== 'file:') {
    navigator.serviceWorker.register('./sw.js').catch(() => {});
  }
  // שלבים שלא חיוניים לפתיחה רצים אחרי שהמסך כבר מוצג, עם מגבלת זמן
  const within = (p, ms) => Promise.race([p, new Promise(r => setTimeout(r, ms))]);
  try { S.persisted = (await within(db.requestPersist(), 3000)) || false; } catch { /* */ }
  try {
    await within((async () => {
      await AB.dailySnapshot();
      await refreshBackupState();
      if (S.folderPerm === 'granted' && (!S.folderLast || S.folderLast.at.slice(0, 10) !== L.todayStr())) await folderBackup(false);
    })(), 15000);
  } catch (e) { console.warn('auto backup', e); }
  step('ready');
  const a = document.activeElement;
  if (!a || !/^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName)) { if (!document.querySelector('dialog[open]')) render(); }
}

main().catch(err => {
  window.__plannerStarted = true;
  const stuck = String(err?.message || '').startsWith('db-timeout');
  const help = stuck ? `<h2>הדפדפן לא משחרר את אחסון הנתונים</h2>
<p>הנתונים שלך שמורים ולא נמחקו. הדפדפן מחזיק אותם „נעולים", בדרך כלל בגלל עותק ישן של האפליקציה שמוקפא ברקע.</p>
<ol>
<li>סוגרים את כל הלשוניות של האפליקציה.</li>
<li>אם האפליקציה מותקנת במסך הבית: סוגרים גם אותה ממסך האפליקציות האחרונות (הכפתור |||).</li>
<li>סגירה מלאה של הדפדפן: הגדרות הטלפון ← אפליקציות ← Samsung Internet ← <b>עצירה בכפייה</b>. זה לא מוחק נתונים.</li>
<li>פותחים שוב את האפליקציה.</li>
</ol>
<p><b>לא</b> למחוק נתוני גלישה או נתוני אתר.</p>`
    : `<h2>שגיאה בטעינה</h2><p>נסו „רענון". הנתונים שלך לא נמחקים. אם זה חוזר, שלחו צילום מסך של המסך הזה.</p>`;
  document.getElementById('app').innerHTML = `<div class="fatal">${help}<p><button onclick="location.reload()">רענון</button></p><pre>${esc(err?.stack || err)}\n\n${esc(window.__plannerDiag ? window.__plannerDiag() : '')}</pre></div>`;
});

// חשיפה לבדיקות בלבד
window.__planner = { S, db, L, AB };
