const DATABASE_NAME = "MySpotifyDatabase";
const DATABASE_VERSION = 3;

let databasePromise;
let database;

export function openDatabase() {
  if (databasePromise) return databasePromise;

  databasePromise = new Promise((resolve, reject) => {
    const request = indexedDB.open(DATABASE_NAME, DATABASE_VERSION);

    request.onupgradeneeded = event => {
      const db = event.target.result;
      if (!db.objectStoreNames.contains("songs")) {
        const songs = db.createObjectStore("songs", {keyPath: "id", autoIncrement: true});
        songs.createIndex("driveFileId", "driveFileId", {unique: false});
        songs.createIndex("addedAt", "addedAt", {unique: false});
      } else {
        const songs = request.transaction.objectStore("songs");
        if (!songs.indexNames.contains("driveFileId")) songs.createIndex("driveFileId", "driveFileId", {unique: false});
        if (!songs.indexNames.contains("addedAt")) songs.createIndex("addedAt", "addedAt", {unique: false});
      }
      if (!db.objectStoreNames.contains("settings")) {
        db.createObjectStore("settings", {keyPath: "key"});
      }
    };

    request.onsuccess = () => {
      database = request.result;
      database.onversionchange = () => {
        database.close();
        database = null;
        databasePromise = null;
      };
      resolve(database);
    };
    request.onerror = () => {
      databasePromise = null;
      database = null;
      reject(request.error || new Error("Die lokale Datenbank konnte nicht geöffnet werden."));
    };
    request.onblocked = () => console.warn("Das Datenbank-Update wartet auf einen anderen geöffneten MySpotify-Tab.");
  });

  return databasePromise;
}

export async function dbRequest(storeName, mode, action) {
  if (!database || database.closed) await openDatabase();

  return new Promise((resolve, reject) => {
    let result;
    let settled = false;
    let tx;

    const fail = error => {
      if (settled) return;
      settled = true;
      reject(error || new Error("Datenbanktransaktion fehlgeschlagen."));
    };

    try {
      if (!database) throw new Error("Die lokale Datenbank ist nicht verfügbar.");
      tx = database.transaction([storeName], mode);
      const request = action(tx.objectStore(storeName));
      request.onsuccess = () => { result = request.result; };
      request.onerror = () => fail(request.error);
      tx.oncomplete = () => {
        if (settled) return;
        settled = true;
        resolve(result);
      };
      tx.onerror = () => fail(tx.error);
      tx.onabort = () => fail(tx.error || new Error("Datenbanktransaktion wurde abgebrochen."));
    } catch (error) {
      fail(error);
    }
  });
}

export const getSongs = () => dbRequest("songs", "readonly", store => store.getAll());
export const addSong = song => dbRequest("songs", "readwrite", store => store.add(song));
export const putSong = song => dbRequest("songs", "readwrite", store => store.put(song));
export const removeSong = id => dbRequest("songs", "readwrite", store => store.delete(id));
export const getSetting = key => dbRequest("settings", "readonly", store => store.get(key));
export const putSetting = (key, value) => dbRequest("settings", "readwrite", store => store.put({key, value}));

export async function getOrCreateDeviceId() {
  const record = await getSetting("device-id");
  if (record?.value) return record.value;
  const id = globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random().toString(16).slice(2)}`;
  await putSetting("device-id", id);
  return id;
}
