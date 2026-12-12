// אחסון מקומי ב-IndexedDB. שום נתון לא יוצא מהמכשיר.
// כל רשומה נושאת updated_at, כדי שמיזוג גיבויים יבחר את הגרסה החדשה יותר.

const DB_NAME = 'planner';
const DB_VERSION = 4;
export const STORES = ['offices', 'backlog', 'intake', 'office_skills', 'emp_prefs', 'output_import', 'site_snapshot', 'plans', 'settings'];
// מאגרים מקומיים בלבד, שלא נכנסים לקובץ הגיבוי: גיבויים אוטומטיים במכשיר והגדרות המכשיר (כמו תיקיית הגיבוי)
export const LOCAL_STORES = ['auto_backups', 'meta'];
const KEYS = {
  offices: 'id', backlog: 'id', intake: 'id', office_skills: 'id', emp_prefs: 'id', output_import: 'id',
  site_snapshot: 'id', plans: 'id', settings: 'id', auto_backups: 'id', meta: 'id',
};

let dbp = null;
function open() {
  if (dbp) return dbp;
  dbp = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      for (const s of [...STORES, ...LOCAL_STORES]) if (!db.objectStoreNames.contains(s)) db.createObjectStore(s, { keyPath: KEYS[s] });
    };
    req.onsuccess = () => {
      const db = req.result;
      // גרסה חדשה של האפליקציה נפתחה בלשונית אחרת: משחררים את הנתונים כדי לא לחסום אותה
      db.onversionchange = () => { db.close(); dbp = null; if (typeof location !== 'undefined') location.reload(); };
      resolve(db);
    };
    req.onerror = () => reject(req.error);
    // לשונית אחרת עם גרסה ישנה מחזיקה את הנתונים פתוחים: מסבירים במקום לחכות לנצח
    req.onblocked = () => { if (typeof window !== 'undefined') { window.__plannerBlocked = true; window.__plannerRescue?.('blocked'); } };
  });
  return dbp;
}

function tx(store, mode, fn) {
  return open().then(db => new Promise((resolve, reject) => {
    const t = db.transaction(store, mode);
    const st = t.objectStore(store);
    let out;
    Promise.resolve(fn(st)).then(v => { out = v; });
    t.oncomplete = () => resolve(out);
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error);
  }));
}

const reqP = r => new Promise((res, rej) => { r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });

export const nowIso = () => new Date().toISOString();

export function all(store) { return tx(store, 'readonly', st => reqP(st.getAll())); }
export function get(store, id) { return tx(store, 'readonly', st => reqP(st.get(id))); }

/** שמירה. updated_at נקבע אוטומטית אלא אם keepStamp. */
export function put(store, rec, keepStamp = false) {
  const r = keepStamp && rec.updated_at ? rec : { ...rec, updated_at: nowIso() };
  return tx(store, 'readwrite', st => reqP(st.put(r))).then(() => r);
}
export function putMany(store, recs) {
  return tx(store, 'readwrite', st => Promise.all(recs.map(r => reqP(st.put(r)))));
}
/** שמירה בלי לגעת ב-updated_at (למאגרים המקומיים). */
export function putRaw(store, rec) { return tx(store, 'readwrite', st => reqP(st.put(rec))).then(() => rec); }
export function clear(store) { return tx(store, 'readwrite', st => reqP(st.clear())); }
export function del(store, id) { return tx(store, 'readwrite', st => reqP(st.delete(id))); }

export async function dumpAll() {
  const out = {};
  for (const s of STORES) out[s] = await all(s);
  return out;
}

/** מבקש מהדפדפן לא למחוק את הנתונים (במיוחד בטלפון). */
export async function requestPersist() {
  try {
    if (navigator.storage && navigator.storage.persist) {
      if (await navigator.storage.persisted()) return true;
      return await navigator.storage.persist();
    }
  } catch { /* לא נתמך */ }
  return false;
}
