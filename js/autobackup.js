// גיבוי אוטומטי יומי. רץ כשהאפליקציה נפתחת (אפליקציית דפדפן לא רצה ברקע כשהיא סגורה).
//  1. בכל מכשיר: עותק יומי בתוך המכשיר עצמו (7 האחרונים), כדי שאפשר יהיה לחזור אחורה.
//  2. במחשב (Chrome / Edge): אם נבחרה תיקייה — קובץ גיבוי יומי נכתב אליה אוטומטית.
import * as db from './db.js';
import * as L from './logic.js';

const KEEP = 7;
export const folderSupported = () => typeof window !== 'undefined' && 'showDirectoryPicker' in window;

export async function payload() {
  return { app: 'department-planner', format: 1, exported_at: db.nowIso(), data: await db.dumpAll() };
}

/** עותק יומי בתוך המכשיר. מחזיר true אם נוצר עותק חדש. */
export async function dailySnapshot(force = false) {
  const today = L.todayStr();
  const list = await db.all('auto_backups');
  if (!force && list.some(b => b.id === today)) return false;
  const p = await payload();
  const hasData = Object.values(p.data).some(a => a.length);
  if (!hasData) return false;
  await db.putRaw('auto_backups', { id: today, created_at: p.exported_at, payload: p });
  const old = list.filter(b => b.id !== today).sort((a, b) => b.id.localeCompare(a.id)).slice(KEEP - 1);
  for (const b of old) await db.del('auto_backups', b.id);
  return true;
}

export async function listSnapshots() {
  return (await db.all('auto_backups')).sort((a, b) => b.id.localeCompare(a.id))
    .map(b => ({ id: b.id, created_at: b.created_at, size: Object.values(b.payload.data).reduce((n, a) => n + a.length, 0) }));
}

/** חזרה לעותק: לפני כן שומר את המצב הנוכחי כעותק "לפני שחזור", ואז מחליף את כל הנתונים. */
export async function restoreSnapshot(id) {
  const snap = await db.get('auto_backups', id);
  if (!snap) throw new Error('העותק לא נמצא');
  const cur = await payload();
  await db.putRaw('auto_backups', { id: 'before-restore', created_at: cur.exported_at, payload: cur });
  for (const s of db.STORES) {
    if (s === 'activity') { await db.putMany(s, snap.payload.data[s] || []); continue; } // היומן לא חוזר אחורה: רק מתמזג
    await db.clear(s); await db.putMany(s, snap.payload.data[s] || []);
  }
}

/* ---------- תיקייה במחשב ---------- */
export async function getFolder() { return (await db.get('meta', 'backup_dir'))?.handle || null; }

export async function chooseFolder() {
  const handle = await window.showDirectoryPicker({ id: 'planner-backup', mode: 'readwrite' });
  await db.putRaw('meta', { id: 'backup_dir', handle, name: handle.name });
  return handle;
}
export async function forgetFolder() { await db.del('meta', 'backup_dir'); }

/** 'granted' | 'prompt' | 'denied' | null (אין תיקייה). */
export async function folderPermission(request = false) {
  const h = await getFolder();
  if (!h) return null;
  const opts = { mode: 'readwrite' };
  let st = await h.queryPermission(opts);
  if (st === 'prompt' && request) st = await h.requestPermission(opts);
  return st;
}

/** כותב את קובץ הגיבוי של היום לתיקייה. מחזיר שם הקובץ, או null אם אין הרשאה. */
export async function writeToFolder() {
  const h = await getFolder();
  if (!h || (await h.queryPermission({ mode: 'readwrite' })) !== 'granted') return null;
  const name = `planner_backup_${L.todayStr()}.json`;
  const f = await h.getFileHandle(name, { create: true });
  const w = await f.createWritable();
  await w.write(JSON.stringify(await payload()));
  await w.close();
  await db.putRaw('meta', { id: 'folder_last', at: db.nowIso(), name });
  return name;
}

export async function folderLast() { return (await db.get('meta', 'folder_last')) || null; }
