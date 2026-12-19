// אחסון מקומי ב-IndexedDB. שום נתון לא יוצא מהמכשיר.
// כל רשומה נושאת updated_at, כדי שמיזוג גיבויים יבחר את הגרסה החדשה יותר.

const DB_NAME = 'planner';
const DB_VERSION = 4;
export const STORES = ['offices', 'backlog', 'intake', 'office_skills', 'emp_prefs', 'output_import', 'site_snapshot', 'plans', 'settings', 'activity', 'emp_hours', 'tasks', 'task_log'];
// מאגרים מקומיים בלבד, שלא נכנסים לקובץ הגיבוי: גיבויים אוטומטיים במכשיר והגדרות המכשיר (כמו תיקיית הגיבוי)
export const LOCAL_STORES = ['auto_backups', 'meta'];
const KEYS = {
  offices: 'id', backlog: 'id', intake: 'id', office_skills: 'id', emp_prefs: 'id', output_import: 'id',
  site_snapshot: 'id', plans: 'id', settings: 'id', activity: 'id', emp_hours: 'id', tasks: 'id', task_log: 'id', auto_backups: 'id', meta: 'id',
};

const SIDE_NAME = 'planner-extra';
const ALL_STORES = [...STORES, ...LOCAL_STORES];
const W = typeof window !== 'undefined' ? window : {};
const createMissing = db => { for (const s of ALL_STORES) if (!db.objectStoreNames.contains(s)) db.createObjectStore(s, { keyPath: KEYS[s] }); };

// פתיחה עם מגבלת זמן, כדי שהאפליקציה לעולם לא תיתקע על „טוען…"
function rawOpen(name, version, onUpgrade) {
  return new Promise((resolve, reject) => {
    let late = false;
    const req = version ? indexedDB.open(name, version) : indexedDB.open(name);
    const timer = setTimeout(() => { late = true; reject(new Error('db-timeout ' + name + (version ? ' v' + version : '') + (W.__plannerBlocked ? ' (blocked)' : ''))); }, 6000);
    req.onupgradeneeded = () => onUpgrade && onUpgrade(req.result);
    req.onsuccess = () => {
      clearTimeout(timer);
      const db = req.result;
      if (late) { db.close(); return; }
      // גרסה חדשה של האפליקציה נפתחה בלשונית אחרת: משחררים את הנתונים כדי לא לחסום אותה
      db.onversionchange = () => { db.close(); dbp = null; if (typeof location !== 'undefined') location.reload(); };
      resolve(db);
    };
    req.onerror = () => { clearTimeout(timer); reject(req.error); };
    req.onblocked = () => { W.__plannerBlocked = true; };
  });
}

// המאגר הראשי נפתח בגרסה שכבר קיימת במכשיר, בלי לבקש שדרוג.
// שדרוג נחסם כשלשונית ישנה של האפליקציה פתוחה, ולכן מאגרים חדשים שחסרים בו
// נשמרים במסד נלווה נפרד (planner-extra), שאף לשונית ישנה לא מחזיקה.
let dbp = null;
function open() {
  if (dbp) return dbp;
  dbp = (async () => {
    W.__plannerDbStep = 'open-main';
    let main;
    try { main = await rawOpen(DB_NAME); } catch (e) {
      // בודקים אם כל האחסון של הדפדפן תקוע, או רק מסד התכנון
      W.__plannerProbe = await new Promise(res => {
        const t = setTimeout(() => res('stuck'), 3000);
        try { const r = indexedDB.open('planner-probe'); r.onsuccess = () => { clearTimeout(t); r.result.close(); res('ok'); }; r.onerror = () => { clearTimeout(t); res('error'); }; } catch { clearTimeout(t); res('error'); }
      });
      throw e;
    }
    if (main.objectStoreNames.length === 0) {
      // מכשיר חדש: יוצרים את כל המאגרים
      const v = Math.max(main.version + 1, DB_VERSION);
      main.close();
      W.__plannerDbStep = 'create-main';
      main = await rawOpen(DB_NAME, v, createMissing);
    }
    W.__plannerDbVersion = main.version;
    let side = null;
    const miss = ALL_STORES.filter(s => !main.objectStoreNames.contains(s));
    if (miss.length) {
      W.__plannerDbStep = 'open-side';
      side = await rawOpen(SIDE_NAME);
      if (miss.some(s => !side.objectStoreNames.contains(s))) {
        const v = side.version + 1;
        side.close();
        side = await rawOpen(SIDE_NAME, v, createMissing);
      }
      W.__plannerSide = miss.join(',');
    }
    W.__plannerDbStep = 'db-ready';
    return store => (main.objectStoreNames.contains(store) ? main : side);
  })();
  dbp.catch(() => { dbp = null; });
  return dbp;
}

function tx(store, mode, fn) {
  return open().then(pick => new Promise((resolve, reject) => {
    const t = pick(store).transaction(store, mode);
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
