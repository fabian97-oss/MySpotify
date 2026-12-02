const DATABASE_NAME = "MySpotifyDatabase";
const DATABASE_VERSION = 3;

let databasePromise;
let database;
let persistentStoragePromise;

export function prepareSongForStorage(song) {
  if (!song?.file || typeof song.file.slice !== "function") return {...song};
  const file = song.file;
  const blob = file.slice(0, file.size, file.type || "");
  return {
    ...song,
    file: blob,
    fileName: song.fileName || file.name || "",
    audioSizeBytes: file.size,
    audioLastModified: Number(file.lastModified) || Number(song.audioLastModified) || Number(song.addedAt) || 0
  };
}

export function requestPersistentStorage() {
  if (!persistentStoragePromise) {
    persistentStoragePromise = (async () => {
      const storage = globalThis.navigator?.storage;
      if (typeof storage?.persist !== "function") return false;
      try {
        if (typeof storage.persisted === "function" && await storage.persisted()) return true;
        return await storage.persist();
      } catch {
        return false;
      }
    })();
  }
  return persistentStoragePromise;
}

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

export async function dbRequest(storeName, mode, action, {durability} = {}) {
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
      if (durability) {
        try {
          tx = database.transaction([storeName], mode, {durability});
        } catch {
          // Older WebKit versions do not accept transaction durability options.
          tx = database.transaction([storeName], mode);
        }
      } else {
        tx = database.transaction([storeName], mode);
      }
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
export const getSong = id => dbRequest("songs", "readonly", store => store.get(id));
export async function addSong(song) {
  const record = prepareSongForStorage(song);
  const id = await dbRequest("songs", "readwrite", store => store.add(record), {durability: "strict"});
  const saved = await getSong(id);
  if (!saved?.file || saved.file.size !== record.audioSizeBytes) {
    await removeSong(id);
    throw new Error("Die Audiodatei wurde nicht vollständig im lokalen Speicher abgelegt. Prüfe den freien Gerätespeicher und importiere sie erneut.");
  }
  return id;
}
export const putSong = song => dbRequest("songs", "readwrite", store => store.put(prepareSongForStorage(song)), {durability: "strict"});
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
