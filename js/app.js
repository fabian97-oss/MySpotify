import {
  openDatabase, dbRequest, getSongs, addSong, putSong, removeSong,
  getOrCreateDeviceId, requestPersistentStorage
} from "./database.js?v=2.6.0";
import {
  normalizeMetadata, mergeMetadata, migrateSongMetadata,
  setFavoriteState, setCoverState
} from "./metadata.js?v=2.6.0";
import {MusicPlayer} from "./player.js?v=2.6.0";
import {createGoogleDrive} from "./google-drive.js?v=2.6.0";
import {readAudioMetadata, coverToDataUrl, cleanArtistName, needsAudioMetadataBackfill, AUDIO_METADATA_SCAN_VERSION, ARTIST_NORMALIZATION_VERSION} from "./audio-metadata.js?v=2.6.0";
import {createGenreEnricher, needsGenreLookup} from "./genre-enrichment.js?v=2.6.0";
import {createCoverEnricher} from "./cover-enrichment.js?v=2.6.0";
import {inferAudioMimeType, makePlayableAudioFile, playbackErrorMessage} from "./audio-source.js?v=2.6.0";
import {createVolumeController, clampVolume} from "./volume-controller.js?v=2.6.0";
import {buildAlbumGroups, buildArtistGroups, buildPersonalizedMix, getRecentlyPlayed, getSongArtists, getTopPlayed, matchesSongSearch, normalizeLibraryName, songHasArtist} from "./library-model.js?v=2.6.0";
import {createListeningTracker, normalizePlayHistory} from "./playback-history.js?v=2.6.0";
import {recordWrappedPlay, getWrappedYears, buildWrappedSummary} from "./wrapped.js?v=2.6.0";

const audio = document.getElementById("audio-player");
const uploadInput = document.getElementById("music-upload");
const songList = document.getElementById("song-list");
const playlistList = document.getElementById("playlist-list");
const queueList = document.getElementById("queue-list");
const statusText = document.getElementById("upload-status");
const searchInput = document.getElementById("search-input");
const sortSelect = document.getElementById("sort-select");
const playlistPickerDialog = document.getElementById("playlist-picker-dialog");
const playlistPickerGrid = document.getElementById("playlist-picker-grid");
const byId = id => document.getElementById(id);
const makeId = () => globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random().toString(16).slice(2)}`;
const isAudioFile = file => Boolean(file?.type?.startsWith("audio/") || /\.(mp3|wav|ogg|m4a|aac|flac|opus|aiff|wma)$/i.test(file?.name || ""));

let metadata = normalizeMetadata({});
let songs = [];
let deviceId = "";
// UI-Zustand muss vor dem ersten renderAll() existieren (refreshSongs läuft beim Start).
let currentView = "all";
let activePlaylistId = null;
let activeSection = "home"; // home | search | library
let activeCollectionType = null;
let activeCollectionKey = null;
let libraryTab = "playlists";
let playHistory = {events: []};
let listeningTracker;
let playlistPickerSongId = null;
let selectedPlaylistIds = new Set();
let player;
let volumeController;
let privateSession = false;
let autoplayEnabled = false;
let drive;
let appReady;
let genreEnricher;
let coverEnricher;
const objectUrls = new Map();
const objectUrlSignatures = new Map();
let collectionCache = {songs: null, artists: [], albums: []};
const DRIVE_CHOICE_KEY = "myspotify-drive-choice-v1";
const VOLUME_STORAGE_KEY = "myspotify-volume-v1";
const AUTOPLAY_STORAGE_KEY = "myspotify-autoplay-v1";
const ID3_SCAN_VERSION = AUDIO_METADATA_SCAN_VERSION;
let wrappedYear = null;
let wrappedSlideIndex = 0;
let wrappedReturnView = "all";

function getDriveChoice() {
  try {
    const value = localStorage.getItem(DRIVE_CHOICE_KEY);
    return value === "local" || value === "cloud" ? value : null;
  } catch (error) {
    console.warn("Drive-Einstellung kann nicht gelesen werden:", error);
    return null;
  }
}

function saveDriveChoice(value) {
  try { localStorage.setItem(DRIVE_CHOICE_KEY, value); }
  catch (error) { console.warn("Drive-Einstellung kann nicht gespeichert werden:", error); }
}

function readVolumePreference() {
  try {
    const saved = localStorage.getItem(VOLUME_STORAGE_KEY);
    return saved == null ? 0.7 : clampVolume(saved);
  } catch { return 0.7; }
}

function applyVolumePreference(value, {persist = true, announceFallback = false} = {}) {
  const volume = clampVolume(value);
  const result = volumeController?.setVolume(volume) || {volume, mode: "media-element"};
  const slider = byId("volume");
  slider.value = String(result.volume);
  slider.disabled = result.mode === "system";
  slider.title = result.mode === "system" ? "Die Lautstärke wird von diesem Gerät gesteuert." : "Wiedergabelautstärke";
  if (persist) {
    try { localStorage.setItem(VOLUME_STORAGE_KEY, String(result.volume)); } catch {}
  }
  if (announceFallback && result.mode === "system") {
    setStatus("Dieser Browser gibt die Lautstärke an das Gerät weiter. Bitte verwende die Lautstärketasten des Geräts.");
  }
  return result;
}

function updateDriveControls(connectionState = "idle") {
  const choice = getDriveChoice();
  const connectButton = byId("google-connect-button");
  const syncButton = byId("drive-sync-button");
  if (connectButton) connectButton.hidden = choice !== "local";
  if (syncButton) {
    syncButton.hidden = choice !== "cloud";
    syncButton.dataset.state = connectionState;
    syncButton.classList.toggle("is-connected", connectionState === "connected");
    syncButton.setAttribute("aria-label", connectionState === "connected"
      ? "Google Drive synchronisieren"
      : "Google Drive verbinden oder erneut autorisieren");
    syncButton.title = connectionState === "connected"
      ? "Google Drive ist verbunden – jetzt synchronisieren"
      : "Google Drive ist ausgewählt – tippen zum Verbinden oder Synchronisieren";
  }
}

function initializeDriveChoice() {
  const dialog = byId("drive-choice-dialog");
  const choice = getDriveChoice();
  updateDriveControls(choice === "cloud" ? "remembered" : "idle");

  if (!choice && dialog && !dialog.open) dialog.showModal();
  if (choice === "local") {
    byId("drive-status").textContent = "Du nutzt MySpotify lokal. Google Drive kannst du unten jederzeit verbinden.";
    byId("drive-status").dataset.state = "info";
  } else if (choice === "cloud") {
    byId("drive-status").textContent = "Google Drive ist ausgewählt. Tippe unten auf das Synchronisationssymbol, um die Verbindung herzustellen oder zu synchronisieren.";
    byId("drive-status").dataset.state = "info";
  }
}

function setStatus(message) {
  if (statusText) statusText.textContent = message;
}

function updateGenreStatus(progress) {
  const status = byId("genre-status");
  if (!status) return;
  if (progress.state === "running") {
    status.hidden = false;
    status.textContent = `Genres im Hintergrund geprüft: ${progress.checked} geprüft · ${progress.updated} ergänzt · ${progress.pending} warten`;
  } else if (progress.state === "error") {
    status.hidden = false;
    status.textContent = "Genre-Abfrage pausiert. MySpotify versucht es später erneut.";
  } else if (progress.state === "complete" && progress.checked) {
    status.hidden = false;
    status.textContent = `Genre-Abgleich abgeschlossen · ${progress.updated} Genre(s) ergänzt.`;
  }
}

function songKey(song) {
  return song.driveFileId || `local-${song.id}`;
}

function isFavorite(song) {
  return metadata.favorites.includes(songKey(song));
}

let searchTimer;
const searchIndex = new Map();

function getSongById(id) {
  return songs.find(song => song.id === id) || null;
}

async function loadMetadata() {
  const record = await dbRequest("settings", "readonly", store => store.get("library"));
  metadata = normalizeMetadata(record?.value || {});
}

async function loadPlayHistory() {
  const record = await dbRequest("settings", "readonly", store => store.get("play-history"));
  playHistory = normalizePlayHistory(record?.value);
}

async function persistWrappedEvent(event, update = false) {
  playHistory = recordWrappedPlay(playHistory, event, getSongById(event.songId), {update, songs});
  try {
    await dbRequest("settings", "readwrite", store => store.put({key: "play-history", value: playHistory}));
    renderHomeMusicSections();
  } catch (error) {
    console.error("Wiedergabeverlauf konnte nicht gespeichert werden:", error);
    setStatus("Der Song läuft, aber der Wiedergabeverlauf konnte nicht gespeichert werden.");
  }
}

function storePlayEvent(event) { return persistWrappedEvent(event); }
function storePlayProgress(event) { return persistWrappedEvent(event, true); }

// Wird von google-drive.js beim Sync benötigt. Die App-Initialisierung wird vor
// einem Zugriff abgewartet, damit IndexedDB garantiert geöffnet ist.
async function getStoredSongs() {
  if (appReady) await appReady;
  return getSongs();
}

async function persistMetadata(syncToCloud = true) {
  metadata.updatedAt = Date.now();
  metadata.version = 2;
  await dbRequest("settings", "readwrite", store => store.put({key: "library", value: metadata}));

  let cloudSynced = false;
  if (syncToCloud && drive?.isConnected()) {
    try {
      const synced = await drive.saveMetadata(structuredClone(metadata));
      if (synced) {
        metadata = mergeMetadata(metadata, synced);
        await dbRequest("settings", "readwrite", store => store.put({key: "library", value: metadata}));
        cloudSynced = true;
      }
    } catch (error) {
      console.error("Lokale Metadaten wurden gespeichert, Cloud-Sync fehlgeschlagen:", error);
      setStatus(`Lokal gespeichert · Cloud-Synchronisierung fehlgeschlagen: ${error.message}`);
    }
  }
  return cloudSynced;
}

async function setCloudMetadata(value, syncToCloud = false) {
  metadata = mergeMetadata(metadata, value);
  await dbRequest("settings", "readwrite", store => store.put({key: "library", value: metadata}));
  if (syncToCloud && drive?.isConnected()) await persistMetadata(true);
  renderAll();
  return metadata;
}

function formatTime(seconds) {
  if (!Number.isFinite(seconds) || seconds < 0) return "0:00";
  return `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, "0")}`;
}

function isSafeImageDataUrl(src) {
  return typeof src === "string" && src.length < 1_500_000 && /^data:image\/(?:jpeg|png|webp|gif);base64,/i.test(src);
}

function isSafeArtwork(src) {
  if (isSafeImageDataUrl(src)) return true;
  if (typeof src !== "string") return false;
  try {
    const url = new URL(src);
    return url.protocol === "https:" && (/(^|\.)archive\.org$/i.test(url.hostname) || url.hostname === "coverartarchive.org");
  } catch {
    return false;
  }
}

function makeImageElement(src, className, alt = "") {
  if (!isSafeArtwork(src)) return null;
  const image = document.createElement("img");
  image.src = src;
  image.className = className;
  image.alt = alt;
  image.loading = "lazy";
  image.addEventListener("error", () => {
    image.src = "./assets/images/icon.png";
    image.classList.add("song-placeholder");
  }, {once: true});
  return image;
}

async function imageToDataUrl(file) {
  if (!file || !file.type.startsWith("image/")) throw new Error("Bitte wähle eine Bilddatei aus.");
  if (file.size > 12 * 1024 * 1024) throw new Error("Das Bild ist zu groß (maximal 12 MB).");
  if (typeof createImageBitmap !== "function") throw new Error("Dein Browser unterstützt die Bildverarbeitung nicht.");
  const source = await createImageBitmap(file);
  try {
    const scale = Math.min(1, 600 / Math.max(source.width, source.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(source.width * scale));
    canvas.height = Math.max(1, Math.round(source.height * scale));
    const context = canvas.getContext("2d");
    if (!context) throw new Error("Das Coverbild konnte nicht verarbeitet werden.");
    context.drawImage(source, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL("image/jpeg", 0.78);
  } finally {
    source.close?.();
  }
}

function chooseImage() {
  return new Promise(resolve => {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = "image/*";
    input.onchange = async () => {
      const file = input.files?.[0];
      if (!file) return resolve(null);
      try { resolve(await imageToDataUrl(file)); }
      catch (error) { alert(error.message); resolve(null); }
    };
    input.click();
  });
}

function touchPlaylist(playlist) {
  playlist.updatedAt = Date.now();
  playlist.deviceId = deviceId;
}

async function refreshSongs() {
  const stored = await getSongs();
  const validIds = new Set(stored.map(song => song.id));
  for (const [id, url] of objectUrls) {
    if (!validIds.has(id)) {
      URL.revokeObjectURL(url);
      objectUrls.delete(id);
      objectUrlSignatures.delete(id);
    }
  }

  songs = stored.filter(song => song.file).map(song => {
    const file = makePlayableAudioFile(song.file, song.fileName || song.name, song.audioLastModified || song.addedAt);
    const storedSize = Number(song.audioSizeBytes);
    const audioStorageError = storedSize > 0 && file?.size !== storedSize
      ? `Audiodatei unvollständig gespeichert (${file?.size || 0} von ${storedSize} Bytes). Bitte importiere diese Datei erneut.`
      : "";
    const signature = [file?.size || 0, file?.type || "", file?.name || song.fileName || "", song.audioLastModified || song.addedAt || 0].join("|");
    let url = objectUrls.get(song.id);
    if (!url || objectUrlSignatures.get(song.id) !== signature) {
      if (url) {
        if (player?.currentSongId === song.id) player.stop();
        URL.revokeObjectURL(url);
      }
      url = URL.createObjectURL(file);
      objectUrls.set(song.id, url);
      objectUrlSignatures.set(song.id, signature);
    }
    return {...song, file, audioStorageError, fileName: song.fileName || song.file?.name || file?.name || "", url, cover: metadata.songCovers[song.driveFileId || `local-${song.id}`] || null};
  });
  searchIndex.clear();
  for (const song of songs) searchIndex.set(song.id, normalizeLibraryName([song.title, song.name, song.artist, song.albumArtist, song.album, song.genre, song.year].filter(Boolean).join(" ")).replace(/[;,]+/g, " "));

  if (player?.currentSongId != null && !getSongById(player.currentSongId)) {
    player.stop();
  }
  renderAll();
}

function currentSongs() {
  if (currentView === "artist-detail" || currentView === "album-detail") return currentCollection()?.songs || [];
  let list = [...songs];
  if (currentView === "favorites") list = list.filter(isFavorite);
  if (activePlaylistId) {
    const playlist = metadata.playlists.find(item => item.id === activePlaylistId);
    const ids = new Set(playlist?.songIds || []);
    list = list.filter(song => ids.has(songKey(song)));
  }
  const query = searchInput.value.trim().toLocaleLowerCase("de-DE");
  const activePlaylist = activePlaylistId
    ? metadata.playlists.find(item => item.id === activePlaylistId)
    : null;
  const querySelectsPlaylist = Boolean(activePlaylist && activePlaylist.name.toLocaleLowerCase("de-DE").includes(query));
  if (query && !querySelectsPlaylist) {
    const hasOperator = /(^|\s)(artist|album|genre|year|track):/i.test(query);
    list = hasOperator
      ? list.filter(song => matchesSongSearch(song, query))
      : list.filter(song => normalizeLibraryName(query).replace(/[;,]+/g, " ").split(/\s+/).filter(Boolean).every(term => searchIndex.get(song.id)?.includes(term)));
  }

  switch (sortSelect.value) {
    case "oldest": list.sort((a, b) => (a.addedAt || 0) - (b.addedAt || 0)); break;
    case "newest": list.sort((a, b) => (b.addedAt || 0) - (a.addedAt || 0)); break;
    default: list.sort((a, b) => a.name.localeCompare(b.name, "de", {sensitivity: "base"}));
  }
  return list;
}

function updateCollectionCache() {
  if (collectionCache.songs !== songs) {
    collectionCache = {songs, artists: buildArtistGroups(songs), albums: buildAlbumGroups(songs)};
  }
  for (const album of collectionCache.albums) {
    album.cover = album.songs.map(song => metadata.songCovers[songKey(song)] || song.cover).find(Boolean) || null;
  }
}

function artistGroups() { updateCollectionCache(); return collectionCache.artists; }
function albumGroups() { updateCollectionCache(); return collectionCache.albums; }

function currentCollection() {
  const groups = activeCollectionType === "artist" ? artistGroups() : albumGroups();
  return groups.find(group => group.key === activeCollectionKey) || null;
}

function openCollection(type, key) {
  activeCollectionType = type;
  activeCollectionKey = key;
  currentView = `${type}-detail`;
  activeSection = "library";
  libraryTab = type === "artist" ? "artists" : "albums";
  searchInput.value = "";
  renderAll();
  window.scrollTo({top: 0, behavior: "smooth"});
}

function createCollectionCard({type, key, name, subtitle, cover, count}) {
  const button = document.createElement("button");
  button.type = "button";
  button.className = `collection-card ${type}-card`;
  button.setAttribute("aria-label", `${name} öffnen`);
  const art = document.createElement("span");
  art.className = "collection-card-art";
  const image = cover ? makeImageElement(cover, "collection-cover", `${name} Cover`) : null;
  if (image) art.appendChild(image);
  else {
    const placeholder = document.createElement("span");
    placeholder.className = `collection-placeholder ${type}-placeholder`;
    placeholder.textContent = type === "artist" ? "♬" : "♫";
    art.appendChild(placeholder);
  }
  const title = document.createElement("strong");
  title.textContent = name;
  const detail = document.createElement("span");
  detail.textContent = subtitle || `${count} Songs`;
  button.append(art, title, detail);
  button.addEventListener("click", () => openCollection(type, key));
  return button;
}

function renderCollectionViews() {
  const artists = artistGroups();
  const albums = albumGroups();
  const artistList = byId("artist-list");
  const albumList = byId("album-list");
  artistList.replaceChildren(...(activeSection === "library" && libraryTab === "artists" && currentView === "artists" ? artists.map(group => createCollectionCard({type: "artist", key: group.key, name: group.name, subtitle: `${group.songs.length} Songs`, count: group.songs.length})) : []));
  albumList.replaceChildren(...(activeSection === "library" && libraryTab === "albums" && currentView === "albums" ? albums.map(group => createCollectionCard({type: "album", key: group.key, name: group.name, subtitle: `${group.artist}${group.year ? ` · ${group.year}` : ""}`, cover: group.cover, count: group.songs.length})) : []));

  const query = normalizeLibraryName(searchInput.value);
  const matchedArtists = query ? artists.filter(group => normalizeLibraryName(group.name).includes(query)).slice(0, 20) : [];
  const matchedAlbums = query ? albums.filter(group => normalizeLibraryName(`${group.name} ${group.artist}`).includes(query)).slice(0, 20) : [];
  byId("search-artist-list").replaceChildren(...matchedArtists.map(group => createCollectionCard({type: "artist", key: group.key, name: group.name, count: group.songs.length})));
  byId("search-album-list").replaceChildren(...matchedAlbums.map(group => createCollectionCard({type: "album", key: group.key, name: group.name, subtitle: group.artist, cover: group.cover, count: group.songs.length})));
  byId("search-artist-results").hidden = !matchedArtists.length;
  byId("search-album-results").hidden = !matchedAlbums.length;
  byId("search-collections").hidden = activeSection !== "search" || !query || (!matchedArtists.length && !matchedAlbums.length);

  const collection = currentCollection();
  const detail = byId("collection-detail-section");
  detail.hidden = !collection || !["artist-detail", "album-detail"].includes(currentView);
  if (!detail.hidden) {
    byId("collection-detail-title").textContent = collection.name;
    byId("collection-detail-eyebrow").textContent = activeCollectionType === "artist" ? "KÜNSTLER" : "ALBUM";
    const duration = collection.songs.every(song => Number.isFinite(song.durationSeconds) && song.durationSeconds > 0)
      ? formatTime(collection.songs.reduce((sum, song) => sum + song.durationSeconds, 0))
      : "";
    const associatedAlbums = activeCollectionType === "artist"
      ? albumGroups().filter(album => album.songs.some(song => songHasArtist(song, collection.name)))
      : [];
    byId("collection-detail-meta").textContent = activeCollectionType === "artist"
      ? `${collection.songs.length} Songs · ${associatedAlbums.length} Alben`
      : `${collection.artist}${collection.year ? ` · ${collection.year}` : ""} · ${collection.songs.length} Songs${duration ? ` · ${duration}` : ""}`;
    const art = byId("collection-detail-art");
    art.replaceChildren();
    const image = collection.cover ? makeImageElement(collection.cover, "collection-detail-cover", `${collection.name} Cover`) : null;
    if (image) art.appendChild(image);
    else {
      const placeholder = document.createElement("span");
      placeholder.className = "collection-detail-placeholder";
      placeholder.textContent = activeCollectionType === "artist" ? "♬" : "♫";
      art.appendChild(placeholder);
    }
    const artistAlbums = byId("artist-albums");
    artistAlbums.hidden = activeCollectionType !== "artist";
    artistAlbums.replaceChildren();
    if (activeCollectionType === "artist") {
      const heading = document.createElement("h3");
      heading.textContent = "Alben";
      artistAlbums.appendChild(heading);
      const grid = document.createElement("div");
      grid.className = "collection-grid compact-grid";
      for (const album of associatedAlbums) {
        grid.appendChild(createCollectionCard({type: "album", key: album.key, name: album.name, subtitle: album.year || `${album.songs.length} Songs`, cover: album.cover, count: album.songs.length}));
      }
      artistAlbums.appendChild(grid);
    }
  }
}

function renderHistoryCards(target, entries, subtitleFor) {
  target.replaceChildren();
  for (const entry of entries) {
    const song = entry.song || entry;
    const button = document.createElement("button");
    button.type = "button";
    button.className = "history-card";
    const art = document.createElement("span");
    art.className = "history-card-art";
    const cover = metadata.songCovers[songKey(song)] || song.cover;
    const image = cover ? makeImageElement(cover, "history-cover", `${song.title || song.name} Cover`) : null;
    if (image) art.appendChild(image);
    else { const placeholder = document.createElement("span"); placeholder.textContent = "♫"; art.appendChild(placeholder); }
    const title = document.createElement("strong");
    title.textContent = song.title || song.name;
    const subtitle = document.createElement("span");
    subtitle.textContent = subtitleFor(entry, song);
    button.append(art, title, subtitle);
    button.addEventListener("click", () => player.playSong(song, songs));
    target.appendChild(button);
  }
}

function renderHomeMusicSections() {
  const isHome = activeSection === "home";
  const recent = getRecentlyPlayed(playHistory.events, songs, 10);
  const top = getTopPlayed(playHistory.events, songs, 10);
  const added = [...songs].sort((a, b) => (b.addedAt || 0) - (a.addedAt || 0)).slice(0, 10);
  const wrappedYears = getWrappedYears(playHistory);
  byId("home-listening-section").hidden = !isHome || (!songs.length && !wrappedYears.length);
  byId("open-wrapped").hidden = !wrappedYears.length;
  byId("play-personalized-mix").hidden = !songs.length;
  byId("recently-played-list").parentElement.hidden = !recent.length;
  byId("most-played-list").parentElement.hidden = !top.length;
  byId("recently-added-list").parentElement.hidden = !added.length;
  renderHistoryCards(byId("recently-played-list"), recent, (entry, song) => song.artist || "Unbekannter Interpret");
  renderHistoryCards(byId("most-played-list"), top, entry => `${entry.count} ${entry.count === 1 ? "Wiedergabe" : "Wiedergaben"}`);
  renderHistoryCards(byId("recently-added-list"), added, (_entry, song) => song.artist || "Unbekannter Interpret");

  const statistics = byId("statistics-section");
  statistics.hidden = currentView !== "statistics";
  if (!statistics.hidden) {
    const ranked = getTopPlayed(playHistory.events, songs, songs.length);
    byId("statistics-summary").textContent = `${playHistory.events.length} erfolgreiche Wiedergaben · ${ranked.length} verschiedene Songs`;
    renderHistoryCards(byId("statistics-list"), ranked, entry => `${entry.count} ${entry.count === 1 ? "Wiedergabe" : "Wiedergaben"}`);
  }
  byId("wrapped-from-statistics").hidden = !wrappedYears.length;
  renderWrappedSection(wrappedYears);
}

function renderWrappedSection(availableYears = getWrappedYears(playHistory)) {
  const section = byId("wrapped-section");
  const open = activeSection === "library" && currentView === "wrapped";
  section.hidden = !open;
  if (!availableYears.length) {
    byId("wrapped-story").textContent = "Sobald deine erste Wiedergabe gezählt wurde, erscheint hier dein Musikjahr.";
    byId("wrapped-note").textContent = "";
    return;
  }

  if (!availableYears.includes(String(wrappedYear))) wrappedYear = Number(availableYears[0]);
  const yearSelect = byId("wrapped-year");
  const currentOptions = [...yearSelect.options].map(option => option.value);
  if (currentOptions.join("|") !== availableYears.join("|")) {
    yearSelect.replaceChildren(...availableYears.map(year => {
      const option = document.createElement("option");
      option.value = year;
      option.textContent = year;
      return option;
    }));
  }
  yearSelect.value = String(wrappedYear);
  const summary = buildWrappedSummary(playHistory, songs, wrappedYear);
  if (!summary) return;

  const minutes = summary.minutes < 1 && summary.listenedSeconds > 0 ? "< 1" : summary.minutes.toLocaleString("de-DE");
  const slides = [
    {label: `DEIN ${summary.year} IN MUSIK`, title: `${summary.year}\nwar dein Sound`, copy: "Das hast du mit deiner Musikbibliothek erlebt.", metrics: [[summary.plays, "gezählte Wiedergaben"], [minutes, "Minuten gehört"], [summary.uniqueArtists, "verschiedene Künstler"]]},
    {label: "DEIN KÜNSTLER DES JAHRES", title: summary.topArtist?.name || "Viele Sounds, viele Künstler", copy: summary.topArtist ? `${summary.topArtist.plays} Wiedergaben · ${Math.round(summary.topArtist.listenedSeconds / 60)} Minuten mit diesem Künstler.` : "Hör weiter, damit dein Künstler des Jahres erscheint."},
    {label: "DEINE TOP-SONGS", title: summary.topTracks[0]?.title || "Deine Songs", copy: "Diese Titel haben dich am längsten begleitet.", list: summary.topTracks.map(track => ({name: track.title, meta: [track.artist, track.album].filter(Boolean).join(" · "), count: `${track.plays}× · ${Math.round(track.listenedSeconds / 60)} Min.`}))},
    {label: "DEIN SOUND", title: summary.topGenre?.name || "Genre ohne Etikett", copy: summary.topGenre ? `Dein meistgehörtes Genre: ${summary.topGenre.name}. Es lief bei ${summary.topGenre.plays} gezählten Wiedergaben.` : "Für deine gehörten Songs waren keine Genres gespeichert."},
    {label: "DEIN ALBUM DES JAHRES", title: summary.topAlbum?.name || "Album für Album", copy: summary.topAlbum ? `${summary.topAlbum.plays} Wiedergaben aus diesem Album.` : "Sobald Albumdaten vorhanden sind, erscheint hier dein Album des Jahres."},
    {label: "DEIN MUSIK-MOMENT", title: summary.mostActiveMonth?.name || "Jeden Monat Musik", copy: summary.mostActiveMonth ? `${summary.mostActiveMonth.name} war dein aktivster Monat: ${Math.round(summary.mostActiveMonth.listenedSeconds / 60)} Minuten in ${summary.mostActiveMonth.plays} Wiedergaben.` : "Dein monatlicher Hörverlauf erscheint mit weiteren Wiedergaben."}
  ];
  wrappedSlideIndex = Math.max(0, Math.min(wrappedSlideIndex, slides.length - 1));
  const slide = slides[wrappedSlideIndex];
  const card = document.createElement("article");
  card.className = `wrapped-card wrapped-slide-${wrappedSlideIndex + 1}`;
  const label = document.createElement("p");
  label.className = "eyebrow";
  label.textContent = slide.label;
  const title = document.createElement("h3");
  title.textContent = slide.title;
  const copy = document.createElement("p");
  copy.className = "wrapped-card-copy";
  copy.textContent = slide.copy;
  card.append(label, title, copy);

  if (slide.metrics) {
    const grid = document.createElement("div");
    grid.className = "wrapped-metric-grid";
    for (const [value, caption] of slide.metrics) {
      const metric = document.createElement("div");
      metric.className = "wrapped-metric";
      const amount = document.createElement("strong");
      amount.textContent = typeof value === "number" ? value.toLocaleString("de-DE") : String(value);
      const text = document.createElement("span");
      text.textContent = caption;
      metric.append(amount, text);
      grid.appendChild(metric);
    }
    card.appendChild(grid);
  }

  if (slide.list?.length) {
    const list = document.createElement("div");
    list.className = "wrapped-rank-list";
    slide.list.forEach((item, index) => {
      const row = document.createElement("div");
      row.className = "wrapped-rank-item";
      const rank = document.createElement("span");
      rank.textContent = String(index + 1).padStart(2, "0");
      const details = document.createElement("span");
      const name = document.createElement("span");
      name.className = "wrapped-rank-name";
      name.textContent = item.name;
      const meta = document.createElement("span");
      meta.className = "wrapped-rank-meta";
      meta.textContent = item.meta;
      details.append(name, meta);
      const count = document.createElement("span");
      count.className = "wrapped-rank-count";
      count.textContent = item.count;
      row.append(rank, details, count);
      list.appendChild(row);
    });
    card.appendChild(list);
  }

  byId("wrapped-story").replaceChildren(card);
  byId("wrapped-step").textContent = `${wrappedSlideIndex + 1} / ${slides.length}`;
  byId("wrapped-previous").disabled = wrappedSlideIndex === 0;
  byId("wrapped-next").disabled = wrappedSlideIndex === slides.length - 1;
  byId("wrapped-note").textContent = summary.approximate
    ? "Bei Wiedergaben aus älteren App-Versionen ist die Hörzeit nur eine Schätzung. Neue Wiedergaben erfassen die Hörzeit fortlaufend."
    : "Wiedergaben zählen nach mindestens 30 Sekunden tatsächlicher Hörzeit; bei kürzeren Songs nach der Hälfte.";
}

function wrappedShareText() {
  const summary = buildWrappedSummary(playHistory, songs, wrappedYear);
  if (!summary) return "";
  const tracks = summary.topTracks.slice(0, 3).map((track, index) => `${index + 1}. ${track.title}${track.artist ? ` – ${track.artist}` : ""}`).join("\n");
  return `Mein MySpotify Wrapped ${summary.year}\n${summary.minutes} Minuten gehört · ${summary.plays} gezählte Wiedergaben · ${summary.uniqueArtists} Künstler\nTop-Künstler: ${summary.topArtist?.name || "–"}\nMeine Top-Songs:\n${tracks}`;
}

function makeButton(label, className, title, onClick) {
  const button = document.createElement("button");
  button.type = "button";
  button.textContent = label;
  button.className = className;
  button.title = title;
  button.addEventListener("click", onClick);
  return button;
}

function openPlaylist(playlistId) {
  activePlaylistId = playlistId;
  currentView = "all";
  libraryTab = "playlists";
  activeSection = "library";
  searchInput.value = "";
  renderAll();
  window.scrollTo({top: 0, behavior: "smooth"});
}

function openFavorites() {
  activePlaylistId = null;
  currentView = "favorites";
  libraryTab = "playlists";
  activeSection = "library";
  searchInput.value = "";
  renderAll();
  window.scrollTo({top: 0, behavior: "smooth"});
}

function createPlaylistCard({id, name, cover, favorite = false, selected = false}) {
  const card = document.createElement("article");
  card.className = `playlist-card${selected ? " selected" : ""}`;
  if (id) card.dataset.playlistId = id;

  const openButton = document.createElement("button");
  openButton.type = "button";
  openButton.className = "playlist-card-open";
  openButton.setAttribute("aria-label", `${name} öffnen`);
  openButton.title = `${name} öffnen`;

  const artwork = document.createElement("div");
  artwork.className = `playlist-card-art${favorite ? " favorite-placeholder" : ""}`;
  const image = cover ? makeImageElement(cover, "playlist-cover", `${name} Cover`) : null;
  if (image) artwork.appendChild(image);
  else {
    const placeholder = document.createElement("span");
    placeholder.className = `playlist-placeholder${favorite ? " favorite-placeholder" : ""}`;
    placeholder.textContent = favorite ? "♥" : "♫";
    artwork.appendChild(placeholder);
  }

  const details = document.createElement("span");
  details.className = "playlist-details";
  const title = document.createElement("strong");
  title.textContent = name;
  // Das Grid zeigt bewusst nur Cover und Playlistname.
  // Songanzahl und Verwaltungsaktionen erscheinen erst in der geöffneten Playlist.
  details.append(title);
  openButton.append(artwork, details);
  openButton.addEventListener("click", () => favorite ? openFavorites() : openPlaylist(id));
  card.appendChild(openButton);
  return card;
}

function renderPlaylists() {
  playlistList.replaceChildren();
  const query = activeSection === "search" ? searchInput.value.trim().toLocaleLowerCase("de-DE") : "";
  const visiblePlaylists = metadata.playlists.filter(playlist => !query || `${playlist.name} ${playlist.folder || ""}`.toLocaleLowerCase("de-DE").includes(query));
  const showFavoritesCard = !query || "meine favoriten".includes(query);

  if (showFavoritesCard) {
    playlistList.appendChild(createPlaylistCard({
      name: "Meine Favoriten",
      favorite: true,
      selected: currentView === "favorites" && activeSection === "library"
    }));
  }

  const appendPlaylist = playlist => playlistList.appendChild(createPlaylistCard({
    id: playlist.id,
    name: playlist.name,
    cover: playlist.cover,
    selected: activePlaylistId === playlist.id
  }));
  for (const playlist of visiblePlaylists.filter(item => !item.folder)) appendPlaylist(playlist);
  const folderNames = [...new Set(visiblePlaylists.map(item => item.folder).filter(Boolean))]
    .sort((a, b) => a.localeCompare(b, "de", {sensitivity: "base"}));
  for (const folder of folderNames) {
    const heading = document.createElement("h3");
    heading.className = "playlist-folder-heading";
    heading.textContent = `▸ ${folder}`;
    playlistList.appendChild(heading);
    for (const playlist of visiblePlaylists.filter(item => item.folder === folder)) appendPlaylist(playlist);
  }

  if (query && !showFavoritesCard && visiblePlaylists.length === 0) {
    const empty = document.createElement("p");
    empty.className = "playlist-search-empty";
    empty.textContent = "Keine passenden Playlists gefunden.";
    playlistList.appendChild(empty);
  }
}

async function renameActivePlaylist() {
  const playlist = metadata.playlists.find(item => item.id === activePlaylistId);
  if (!playlist) return;
  const name = prompt("Neuer Playlistname:", playlist.name);
  if (!name?.trim()) return;
  playlist.name = name.trim().slice(0, 100);
  touchPlaylist(playlist);
  try {
    await persistMetadata();
    renderAll();
    setStatus(`Playlist wurde in „${playlist.name}“ umbenannt.`);
  } catch (error) {
    console.error("Playlist konnte nicht umbenannt werden:", error);
    setStatus(`Umbenennen fehlgeschlagen: ${error.message}`);
  }
}

async function setActivePlaylistFolder() {
  const playlist = metadata.playlists.find(item => item.id === activePlaylistId);
  if (!playlist) return;
  const folder = prompt("Ordnername (leer lassen, um die Playlist in den Hauptbereich zu verschieben):", playlist.folder || "");
  if (folder === null) return;
  playlist.folder = folder.trim().slice(0, 80);
  touchPlaylist(playlist);
  try {
    await persistMetadata();
    renderAll();
    setStatus(playlist.folder ? `Playlist in den Ordner „${playlist.folder}“ verschoben.` : "Playlist in den Hauptbereich verschoben.");
  } catch (error) {
    console.error("Playlist-Ordner konnte nicht gespeichert werden:", error);
    setStatus(`Ordner konnte nicht gespeichert werden: ${error.message}`);
  }
}

async function changeActivePlaylistCover() {
  const playlist = metadata.playlists.find(item => item.id === activePlaylistId);
  if (!playlist) return;
  const coverData = await chooseImage();
  if (!coverData) return;
  playlist.cover = coverData;
  touchPlaylist(playlist);
  try {
    await persistMetadata();
    renderAll();
    setStatus(`Cover für „${playlist.name}“ wurde aktualisiert.`);
  } catch (error) {
    console.error("Playlist-Cover konnte nicht gespeichert werden:", error);
    setStatus(`Cover konnte nicht gespeichert werden: ${error.message}`);
  }
}

async function shuffleActivePlaylist() {
  const playlist = metadata.playlists.find(item => item.id === activePlaylistId);
  if (!playlist || !player) return;

  // Playlist.songIds speichert songKey()-Werte, nicht die internen DB-IDs.
  // Die Map bewahrt daher exakt die Reihenfolge der Playlist als Ausgangsbasis.
  const songsByKey = new Map(songs.map(song => [songKey(song), song]));
  const playlistSongs = playlist.songIds.map(key => songsByKey.get(key)).filter(Boolean);
  if (!playlistSongs.length) {
    setStatus(`„${playlist.name}“ enthält keine abspielbaren Songs.`);
    return;
  }

  const button = byId("playlist-shuffle-button");
  if (button) {
    button.disabled = true;
    button.setAttribute("aria-busy", "true");
  }
  try {
    const shuffledIds = await player.shufflePlaylist(playlistSongs);
    if (!shuffledIds) {
      setStatus(`„${playlist.name}“ enthält keine abspielbaren Songs.`);
      return;
    }
    setStatus(`Zufallswiedergabe für „${playlist.name}“ gestartet (${shuffledIds.length} Songs).`);
  } catch (error) {
    console.error("Playlist konnte nicht zufällig gestartet werden:", error);
    setStatus(`Shuffle fehlgeschlagen: ${error.message}`);
  } finally {
    if (button) {
      button.disabled = false;
      button.removeAttribute("aria-busy");
    }
  }
}

async function deleteActivePlaylist() {
  const playlist = metadata.playlists.find(item => item.id === activePlaylistId);
  if (!playlist) return;
  if (!confirm(`Playlist „${playlist.name}“ wirklich löschen? Die Songs bleiben in deiner Bibliothek erhalten.`)) return;
  metadata.deletedPlaylistIds[playlist.id] = {deletedAt: Date.now(), deviceId};
  metadata.playlists = metadata.playlists.filter(item => item.id !== playlist.id);
  activePlaylistId = null;
  currentView = "all";
  activeSection = "library";
  try {
    await persistMetadata();
    renderAll();
    setStatus(`Playlist „${playlist.name}“ wurde gelöscht. Die Songs bleiben erhalten.`);
  } catch (error) {
    console.error("Playlist konnte nicht gelöscht werden:", error);
    setStatus(`Löschen fehlgeschlagen: ${error.message}`);
  }
}

function closePlaylistDetail() {
  activePlaylistId = null;
  currentView = "all";
  libraryTab = "playlists";
  activeSection = "library";
  searchInput.value = "";
  renderAll();
}

function updatePlaylistPickerCount() {
  const count = selectedPlaylistIds.size;
  byId("playlist-picker-count").textContent = `${count} Playlist${count === 1 ? "" : "s"} ausgewählt`;
  byId("playlist-picker-save").textContent = count ? `Übernehmen (${count})` : "Übernehmen";
}

function openPlaylistPicker(song) {
  if (!metadata.playlists.length) {
    setStatus("Erstelle zuerst eine Playlist, damit du den Song hinzufügen kannst.");
    return;
  }

  playlistPickerSongId = song.id;
  const key = songKey(song);
  selectedPlaylistIds = new Set(metadata.playlists
    .filter(playlist => playlist.songIds.includes(key))
    .map(playlist => playlist.id));

  byId("playlist-picker-song").textContent = `„${song.name}“ – wähle alle Playlists aus, in denen der Song enthalten sein soll.`;
  playlistPickerGrid.replaceChildren();

  for (const playlist of metadata.playlists) {
    const selected = selectedPlaylistIds.has(playlist.id);
    const tile = document.createElement("button");
    tile.type = "button";
    tile.className = "playlist-picker-tile";
    tile.dataset.playlistId = playlist.id;
    tile.setAttribute("aria-pressed", String(selected));

    const art = document.createElement("span");
    art.className = "playlist-picker-art";
    const cover = playlist.cover ? makeImageElement(playlist.cover, "playlist-picker-cover", playlist.name) : null;
    if (cover) art.appendChild(cover);
    else {
      const placeholder = document.createElement("span");
      placeholder.className = "playlist-picker-placeholder";
      placeholder.textContent = "♫";
      art.appendChild(placeholder);
    }
    const check = document.createElement("span");
    check.className = "playlist-picker-check";
    check.setAttribute("aria-hidden", "true");
    check.textContent = "✓";
    art.appendChild(check);

    const name = document.createElement("strong");
    name.className = "playlist-picker-name";
    name.textContent = playlist.name;
    const count = document.createElement("span");
    count.className = "playlist-picker-song-count";
    count.textContent = `${playlist.songIds.length} Songs`;
    tile.append(art, name, count);

    tile.addEventListener("click", () => {
      if (selectedPlaylistIds.has(playlist.id)) selectedPlaylistIds.delete(playlist.id);
      else selectedPlaylistIds.add(playlist.id);
      tile.setAttribute("aria-pressed", String(selectedPlaylistIds.has(playlist.id)));
      updatePlaylistPickerCount();
    });
    playlistPickerGrid.appendChild(tile);
  }

  updatePlaylistPickerCount();
  if (!playlistPickerDialog.open) playlistPickerDialog.showModal();
}

async function savePlaylistPickerSelection() {
  const song = getSongById(playlistPickerSongId);
  if (!song) {
    playlistPickerDialog.close();
    setStatus("Der Song ist nicht mehr in deiner Bibliothek vorhanden.");
    return;
  }

  const key = songKey(song);
  let added = 0;
  let removed = 0;
  const saveButton = byId("playlist-picker-save");
  saveButton.disabled = true;

  try {
    for (const playlist of metadata.playlists) {
      const hadSong = playlist.songIds.includes(key);
      const shouldHaveSong = selectedPlaylistIds.has(playlist.id);
      if (hadSong === shouldHaveSong) continue;

      playlist.songIds = shouldHaveSong
        ? [...new Set([...playlist.songIds, key])]
        : playlist.songIds.filter(id => id !== key);
      touchPlaylist(playlist);
      if (shouldHaveSong) added += 1;
      else removed += 1;
    }

    await persistMetadata();
    playlistPickerDialog.close();
    renderAll();
    const parts = [];
    if (added) parts.push(`zu ${added} Playlist${added === 1 ? "" : "s"} hinzugefügt`);
    if (removed) parts.push(`aus ${removed} Playlist${removed === 1 ? "" : "s"} entfernt`);
    setStatus(parts.length
      ? `„${song.name}“ ${parts.join(" und ")}.`
      : `Bei „${song.name}“ wurde nichts geändert.`);
  } catch (error) {
    console.error("Playlist-Zuordnung konnte nicht gespeichert werden:", error);
    setStatus(`Playlist-Änderung fehlgeschlagen: ${error.message}`);
  } finally {
    saveButton.disabled = false;
  }
}

async function removeSongFromActivePlaylist(song) {
  const playlist = metadata.playlists.find(item => item.id === activePlaylistId);
  if (!playlist) {
    activePlaylistId = null;
    renderAll();
    return;
  }

  const key = songKey(song);
  if (!playlist.songIds.includes(key)) return;
  playlist.songIds = playlist.songIds.filter(id => id !== key);
  touchPlaylist(playlist);

  try {
    await persistMetadata();
    renderAll();
    setStatus(`„${song.name}“ wurde aus „${playlist.name}“ entfernt. Der Song bleibt in deiner Bibliothek erhalten.`);
  } catch (error) {
    console.error("Song konnte nicht aus Playlist entfernt werden:", error);
    setStatus(`Entfernen fehlgeschlagen: ${error.message}`);
  }
}

function renderSongs() {
  songList.replaceChildren();
  const list = currentSongs();
  if (!list.length) {
    const empty = document.createElement("div");
    empty.className = "empty-music";
    const icon = document.createElement("span");
    icon.textContent = "🎶";
    const heading = document.createElement("h3");
    const message = document.createElement("p");
    if (activePlaylistId) {
      heading.textContent = "Diese Playlist ist leer";
      message.textContent = "Füge über „+ Liste“ Songs hinzu oder suche weitere Titel.";
    } else if (currentView === "favorites") {
      heading.textContent = "Noch keine Favoriten";
      message.textContent = "Markiere Songs mit dem Herz, um sie hier zu sammeln.";
    } else if (songs.length) {
      heading.textContent = "Keine passenden Songs";
      message.textContent = "Ändere deine Suche oder den Filter.";
    } else {
      heading.textContent = "Noch keine Musik vorhanden";
      message.textContent = "Füge deine eigenen Songs hinzu.";
    }
    empty.append(icon, heading, message);
    songList.appendChild(empty);
    return;
  }

  for (const song of list) {
    const item = document.createElement("article");
    item.className = `song-item ${player?.currentSongId === song.id ? "active" : ""}`;
    const coverData = metadata.songCovers[songKey(song)];
    const cover = coverData ? makeImageElement(coverData, "song-cover", `${song.name} Cover`) : null;
    if (cover) item.appendChild(cover);
    else {
      const placeholder = document.createElement("img");
      placeholder.className = "song-cover song-placeholder";
      placeholder.src = "./assets/images/icon.png";
      placeholder.alt = "MySpotify";
      item.appendChild(placeholder);
    }

    const info = document.createElement("button");
    info.type = "button";
    info.className = "song-item-info song-play-trigger";
    info.title = `„${song.name}“ abspielen`;
    const name = document.createElement("strong");
    name.textContent = song.title || song.name;
    const sub = document.createElement("span");
    sub.textContent = [song.artist || "Unbekannter Interpret", song.album, song.genre].filter(Boolean).join(" · ");
    info.append(name, sub);
    info.addEventListener("click", () => player.playSong(song, list));

    const favoriteButton = makeButton(isFavorite(song) ? "♥" : "♡", `icon-action song-favorite ${isFavorite(song) ? "favorite" : ""}`, isFavorite(song) ? "Aus Favoriten entfernen" : "Zu Favoriten hinzufügen", async () => {
      metadata = setFavoriteState(metadata, songKey(song), !isFavorite(song), deviceId);
      await persistMetadata();
      renderAll();
    });
    favoriteButton.setAttribute("aria-pressed", String(isFavorite(song)));

    const actions = document.createElement("details");
    actions.className = "song-more";
    const menuButton = document.createElement("summary");
    menuButton.textContent = "⋯";
    menuButton.setAttribute("aria-label", `Aktionen für ${song.title || song.name}`);
    menuButton.title = "Weitere Songaktionen";
    const actionList = document.createElement("div");
    actionList.className = "song-actions";
    actionList.append(
      makeButton("+ Liste", "compact-action", "Zu Playlists hinzufügen oder Zuordnung ändern", () => openPlaylistPicker(song)),
      makeButton("Nächste", "compact-action", "Song als Nächstes abspielen", () => {
        const added = player.enqueueNext(song);
        setStatus(added ? `„${song.name}“ zur Wiedergabewarteschlange hinzugefügt.` : "Der Song ist bereits in der Warteschlange.");
        renderQueue();
      }),
      ...(activePlaylistId ? [makeButton("Aus Playlist entfernen", "compact-action danger-button", "Song aus dieser Playlist entfernen (bleibt in der Bibliothek)", () => removeSongFromActivePlaylist(song))] : []),
      makeButton("Löschen", "compact-action danger-button", "Song aus der gesamten Bibliothek löschen", () => deleteSong(song))
    );
    actions.append(menuButton, actionList);

    item.append(info, favoriteButton, actions);
    songList.appendChild(item);
  }
}

function renderQueue() {
  queueList.replaceChildren();
  if (!player) return;
  const upcoming = player.getUpcomingSongs(8);
  if (!upcoming.length) {
    const empty = document.createElement("p");
    empty.className = "queue-empty";
    empty.textContent = player.currentSongId ? "Keine weiteren Songs in der Warteschlange." : "Starte einen Song, um die Warteschlange zu füllen.";
    queueList.appendChild(empty);
  } else {
    upcoming.forEach((song, index) => {
      const row = document.createElement("div");
      row.className = "queue-row";
      const button = document.createElement("button");
      button.type = "button";
      button.className = "queue-item";
      button.draggable = true;
      button.title = "Zum Abspielen anklicken oder per Drag-and-drop verschieben";
      const handle = document.createElement("span");
      handle.className = "queue-drag-handle";
      handle.textContent = "⠿";
      const title = document.createElement("span");
      title.className = "queue-title";
      title.textContent = song.name;
      const play = document.createElement("span");
      play.textContent = "▶";
      button.append(handle, title, play);
      button.addEventListener("click", () => player.playQueuedId(song.id));
      button.addEventListener("dragstart", event => {
        event.dataTransfer?.setData("text/plain", String(song.id));
        if (event.dataTransfer) event.dataTransfer.effectAllowed = "move";
      });
      button.addEventListener("dragover", event => event.preventDefault());
      button.addEventListener("drop", event => {
        event.preventDefault();
        const draggedId = Number(event.dataTransfer?.getData("text/plain"));
        if (Number.isFinite(draggedId)) player.moveQueuedSong(draggedId, index);
      });
      const remove = makeButton("×", "queue-remove", `„${song.name}“ aus der Warteschlange entfernen`, () => {
        player.removeQueuedSong(song.id);
      });
      row.append(button, remove);
      queueList.appendChild(row);
    });
    queueList.ondragover = event => event.preventDefault();
    queueList.ondrop = event => {
      if (event.target !== queueList) return;
      event.preventDefault();
      const draggedId = Number(event.dataTransfer?.getData("text/plain"));
      if (Number.isFinite(draggedId)) player.moveQueuedSong(draggedId, upcoming.length);
    };
  }

  const shuffleButton = byId("shuffle-btn");
  shuffleButton.classList.toggle("active-control", player.shuffle);
  shuffleButton.setAttribute("aria-pressed", String(player.shuffle));
  shuffleButton.title = player.shuffle ? "Zufallswiedergabe ausschalten" : "Zufallswiedergabe einschalten";
  const repeatButton = byId("repeat-btn");
  repeatButton.classList.toggle("active-control", player.repeat !== "off");
  repeatButton.textContent = player.repeat === "one" ? "🔂" : "🔁";
  repeatButton.setAttribute("aria-pressed", String(player.repeat !== "off"));
  repeatButton.title = player.repeat === "off" ? "Wiederholung einschalten" : player.repeat === "all" ? "Einen Song wiederholen" : "Wiederholung ausschalten";
  const autoplayButton = byId("autoplay-btn");
  autoplayButton.classList.toggle("active-control", autoplayEnabled);
  autoplayButton.setAttribute("aria-pressed", String(autoplayEnabled));
  autoplayButton.setAttribute("aria-label", autoplayEnabled ? "Autoplay ausschalten" : "Autoplay einschalten");
  autoplayButton.title = autoplayEnabled ? "Automatische ähnliche Wiedergabe ausschalten" : "Ähnliche Songs aus deiner Bibliothek automatisch weiterspielen";
  updateNowPlaying();
}

function updatePrivateSessionButton() {
  const button = byId("private-session-btn");
  button.classList.toggle("active-control", privateSession);
  button.setAttribute("aria-pressed", String(privateSession));
  button.setAttribute("aria-label", privateSession ? "Private Hörsession ausschalten" : "Private Hörsession einschalten");
  button.title = privateSession ? "Private Hörsession ausschalten" : "Private Hörsession einschalten – Wiedergaben werden nicht gespeichert";
}

function getAutoplaySuggestions(currentSong, queuedIds = []) {
  if (!autoplayEnabled || !currentSong) return [];
  const queued = new Set(queuedIds.map(String));
  const recent = new Set(playHistory.events.slice(-20).map(event => String(event.songId)));
  const currentArtists = new Set(getSongArtists(currentSong).map(normalizeLibraryName));
  const currentGenre = normalizeLibraryName(currentSong.genre);
  const eligible = songs.filter(song => song.id !== currentSong.id && !queued.has(String(song.id)));
  let candidates = eligible.filter(song => !recent.has(String(song.id)));
  if (!candidates.length) candidates = eligible;
  return candidates.map(song => {
    const sharedArtist = getSongArtists(song).some(artist => currentArtists.has(normalizeLibraryName(artist)));
    const sharedGenre = currentGenre && normalizeLibraryName(song.genre) === currentGenre;
    return {song, score: (sharedArtist ? 4 : 0) + (sharedGenre ? 3 : 0) + (isFavorite(song) ? 1 : 0)};
  }).sort((a, b) => b.score - a.score || (b.song.addedAt || 0) - (a.song.addedAt || 0))
    .slice(0, 12).map(item => item.song);
}

function playPersonalizedMix() {
  const favoriteIds = songs.filter(isFavorite).map(song => song.id);
  const mix = buildPersonalizedMix(songs, playHistory.events, favoriteIds, Math.min(30, songs.length));
  if (!mix.length) return;
  void player.shufflePlaylist(mix);
  setStatus(`Dein lokaler Mix startet mit ${mix.length} Songs aus deiner Bibliothek.`);
}

function renderAll() {
  renderPlaylists();
  renderCollectionViews();
  renderSongs();
  renderQueue();
  renderHomeMusicSections();

  const query = searchInput.value.trim();
  const home = activeSection === "home";
  const search = activeSection === "search";
  const library = activeSection === "library";
  const activePlaylist = metadata.playlists.find(item => item.id === activePlaylistId) || null;
  const playlistDetailOpen = library && (Boolean(activePlaylist) || currentView === "favorites");
  const collectionDetailOpen = library && ["artist-detail", "album-detail"].includes(currentView);
  const statisticsOpen = library && currentView === "statistics";
  const wrappedOpen = library && currentView === "wrapped";
  const collectionOverviewOpen = library && ["artists", "albums"].includes(currentView);
  const songsVisible = search || playlistDetailOpen || collectionDetailOpen;

  byId("welcome-section").hidden = home || statisticsOpen || wrappedOpen;
  byId("library-tools").hidden = !search;
  byId("songs-section").hidden = !songsVisible;
  byId("playlist-section").hidden = statisticsOpen || wrappedOpen || (library && collectionDetailOpen) || (search && !query);
  playlistList.hidden = playlistDetailOpen || (library && libraryTab !== "playlists");
  byId("playlist-back-button").hidden = !playlistDetailOpen;
  byId("playlist-detail-actions").hidden = !library || !activePlaylist;
  byId("library-tabs").hidden = !library || playlistDetailOpen || collectionDetailOpen || statisticsOpen || wrappedOpen;
  byId("library-tab-playlists").setAttribute("aria-selected", String(libraryTab === "playlists"));
  byId("library-tab-artists").setAttribute("aria-selected", String(libraryTab === "artists"));
  byId("library-tab-albums").setAttribute("aria-selected", String(libraryTab === "albums"));
  byId("artists-section").hidden = !library || libraryTab !== "artists" || currentView !== "artists";
  byId("albums-section").hidden = !library || libraryTab !== "albums" || currentView !== "albums";
  const playlistShuffleButton = byId("playlist-shuffle-button");
  if (playlistShuffleButton) {
    const playableCount = activePlaylist
      ? activePlaylist.songIds.filter(key => songs.some(song => songKey(song) === key)).length
      : 0;
    playlistShuffleButton.disabled = playableCount === 0;
    playlistShuffleButton.title = playableCount
      ? `${playableCount} Songs in zufälliger Reihenfolge abspielen`
      : "Diese Playlist enthält keine abspielbaren Songs";
  }
  byId("create-playlist-button").hidden = !library || playlistDetailOpen || collectionOverviewOpen || collectionDetailOpen || statisticsOpen || wrappedOpen;
  byId("home-actions-section").hidden = !home;

  const welcomeTitle = byId("welcome-title");
  const welcomeCopy = byId("welcome-copy");
  if (search) {
    welcomeTitle.textContent = "Deine Songs finden";
    welcomeCopy.textContent = "Durchsuche deine Musikbibliothek oder finde eine Playlist.";
  } else if (library) {
    welcomeTitle.textContent = activePlaylist?.name || (currentView === "favorites" ? "Meine Favoriten" : currentView === "artist-detail" || currentView === "album-detail" ? currentCollection()?.name || "Deine Mediathek" : currentView === "statistics" ? "Musikstatistik" : currentView === "wrapped" ? `MySpotify Wrapped ${wrappedYear || ""}` : "Deine Mediathek");
    welcomeCopy.textContent = activePlaylist
      ? `${activePlaylist.songIds.length} Songs in dieser Playlist.`
      : currentView === "favorites" ? "Deine mit ♥ markierten Songs." : collectionDetailOpen ? "Deine Musik, übersichtlich sortiert." : currentView === "statistics" ? "Songs, die du tatsächlich angehört hast." : "Deine Playlists, Künstler und Alben an einem Ort.";
  }

  byId("section-title").textContent = activePlaylist?.name
    || (currentView === "favorites" && library ? "Meine Favoriten" : currentView === "artists" ? "Künstler" : currentView === "albums" ? "Alben" : search ? (query ? "Suchergebnisse" : "Alle Songs") : "Deine Playlists");
  byId("library-count").textContent = songsVisible
    ? `${currentSongs().length} Songs${activePlaylist ? ` in „${activePlaylist.name}“` : currentView === "favorites" ? " in deinen Favoriten" : " gefunden"}`
    : libraryTab === "artists" ? `${artistGroups().length} Künstler · ${songs.length} Songs insgesamt`
      : libraryTab === "albums" ? `${albumGroups().length} Alben · ${songs.length} Songs insgesamt`
        : `${metadata.playlists.length} Playlists · ${songs.length} Songs insgesamt`;

  const songsHeading = byId("songs-heading");
  if (songsHeading) {
    songsHeading.textContent = activePlaylist?.name
      || (currentView === "favorites" ? "Meine Favoriten" : collectionDetailOpen ? currentCollection()?.name || "Songs" : search ? (query ? "Suchergebnisse" : "Alle Songs") : "Songs");
  }

  const navItems = [
    ["nav-home", "home"],
    ["nav-search", "search"],
    ["nav-library", "library"]
  ];
  for (const [id, section] of navItems) {
    const button = byId(id);
    const active = activeSection === section;
    button.classList.toggle("active", active);
    if (active) button.setAttribute("aria-current", "page");
    else button.removeAttribute("aria-current");
  }

  byId("show-all-button").classList.toggle("active", search && currentView === "all");
  byId("show-all-button").setAttribute("aria-pressed", String(search && currentView === "all"));
  byId("show-favorites-button").classList.toggle("active", currentView === "favorites");
  byId("show-favorites-button").setAttribute("aria-pressed", String(currentView === "favorites"));
}

function updateCurrentSong(song, error = null) {
  if (song) listeningTracker?.select(song.id, song.durationSeconds || 0, 0);
  else listeningTracker?.select(null, 0, 0);
  if (!song) {
    byId("current-title").textContent = "Kein Song ausgewählt";
    byId("current-artist").textContent = "MySpotify";
    byId("player-cover").hidden = true;
    byId("player-cover-placeholder").hidden = false;
    byId("progress").value = 0;
    byId("current-time").textContent = "0:00";
    byId("duration").textContent = "0:00";
  } else {
    byId("current-title").textContent = song.title || song.name;
    byId("current-artist").textContent = [song.artist, song.album].filter(Boolean).join(" · ") || (song.driveFileId ? "Eigene Musik · Cloud" : "Eigene Musik · Lokal");
    const cover = metadata.songCovers[songKey(song)];
    const safeCover = isSafeArtwork(cover) ? cover : null;
    byId("player-cover").hidden = !safeCover;
    byId("player-cover-placeholder").hidden = Boolean(safeCover);
    if (safeCover) {
      byId("player-cover").onerror = () => {
        byId("player-cover").hidden = true;
        byId("player-cover-placeholder").hidden = false;
      };
      byId("player-cover").src = safeCover;
    }
    byId("progress").value = 0;
    byId("current-time").textContent = "0:00";
    byId("duration").textContent = "0:00";
  }
  if (error) setStatus(`Wiedergabe konnte nicht gestartet werden: ${error.message}`);
  byId("play-btn").textContent = audio.paused ? "▶" : "Ⅱ";
  updateNowPlaying();
  renderSongs();
  renderQueue();
}

function updateNowPlaying() {
  const song = player?.currentSong;
  const hasSong = Boolean(song);
  byId("now-playing-title").textContent = song?.title || song?.name || "Kein Song ausgewählt";
  byId("now-playing-artist").textContent = song?.artist || "MySpotify";
  byId("now-playing-album").textContent = song?.album || "";
  const cover = song?.cover;
  const safeCover = isSafeArtwork(cover) ? cover : null;
  byId("now-playing-cover").hidden = !safeCover;
  byId("now-playing-cover-placeholder").hidden = Boolean(safeCover);
  if (safeCover) {
    byId("now-playing-cover").onerror = () => {
      byId("now-playing-cover").hidden = true;
      byId("now-playing-cover-placeholder").hidden = false;
    };
    byId("now-playing-cover").src = safeCover;
  }
  byId("now-playing-progress").value = Number.isFinite(audio.duration) && audio.duration > 0 ? audio.currentTime / audio.duration * 100 : 0;
  byId("now-playing-time").textContent = formatTime(audio.currentTime);
  byId("now-playing-duration").textContent = formatTime(audio.duration);
  byId("now-playing-play").textContent = audio.paused ? "▶" : "Ⅱ";
  byId("now-playing-play").setAttribute("aria-label", audio.paused ? "Abspielen" : "Pause");
  const favorite = hasSong && isFavorite(song);
  byId("now-playing-favorite").textContent = favorite ? "♥" : "♡";
  byId("now-playing-favorite").setAttribute("aria-pressed", String(favorite));
  byId("now-playing-favorite").setAttribute("aria-label", favorite ? "Aus Favoriten entfernen" : "Zu Favoriten hinzufügen");
  byId("now-playing-shuffle").setAttribute("aria-pressed", String(Boolean(player?.shuffle)));
  byId("now-playing-repeat").textContent = player?.repeat === "one" ? "🔂" : "🔁";
  byId("now-playing-repeat").setAttribute("aria-pressed", String(Boolean(player?.repeat && player.repeat !== "off")));
}

async function deleteSong(song) {
  const isCloudSong = Boolean(song.driveFileId);
  const details = isCloudSong
    ? "Der Song wird aus deiner lokalen Bibliothek entfernt und in Google Drive zur Löschung markiert. Andere verbundene Geräte übernehmen die Löschung beim nächsten Sync."
    : "Der Song wird von diesem Gerät gelöscht.";
  if (!confirm(`„${song.name}“ wirklich löschen?\n\n${details}\n\nDieser Vorgang kann nicht rückgängig gemacht werden.`)) return;

  try {
    if (isCloudSong) metadata.deletedSongIds = [...new Set([...metadata.deletedSongIds, song.driveFileId])];
    metadata = setFavoriteState(metadata, songKey(song), false, deviceId);
    metadata = setCoverState(metadata, songKey(song), null, deviceId);
    metadata.playlists = metadata.playlists.map(playlist => {
      const next = {...playlist, songIds: playlist.songIds.filter(id => id !== songKey(song))};
      if (next.songIds.length !== playlist.songIds.length) touchPlaylist(next);
      return next;
    });

    // Die Löschmarkierung wird zuerst lokal und, falls verbunden, in der Cloud gesichert.
    const cloudMetadataSaved = await persistMetadata(true);
    let cloudDeletePending = isCloudSong && !cloudMetadataSaved;
    if (isCloudSong && drive?.isConnected() && cloudMetadataSaved) {
      try { await drive.deleteDriveFile(song.driveFileId); }
      catch (error) {
        cloudDeletePending = true;
        console.warn("Cloud-Datei wird bei der nächsten Synchronisierung erneut entfernt:", error);
      }
    }

    player.removeSong(song.id);
    await removeSong(song.id);
    await refreshSongs();
    setStatus(cloudDeletePending
      ? "Song lokal gelöscht. Die Cloud-Löschung wird beim nächsten Google-Drive-Sync übernommen."
      : isCloudSong ? "Song gelöscht und für alle verbundenen Geräte vorgemerkt." : "Song lokal gelöscht.");
  } catch (error) {
    console.error(error);
    setStatus(`Löschen fehlgeschlagen: ${error.message}`);
    alert(`Der Song konnte nicht vollständig gelöscht werden: ${error.message}`);
  }
}

async function handleUploads(event) {
  const files = Array.from(event.target.files || []);
  uploadInput.value = "";
  if (!files.length) return;
  setStatus("Bereite den lokalen Musikspeicher vor …");
  await requestPersistentStorage();
  let count = 0;
  let skipped = 0;
  const importFailures = [];
  const unsupportedFiles = [];
  const importedSongIds = [];
  setStatus(`Importiere 0/${files.length} Datei(en) …`);
  for (const [index, file] of files.entries()) {
    if (!isAudioFile(file)) {
      skipped += 1;
      continue;
    }
    try {
      const playableFile = makePlayableAudioFile(file);
      if (!playableFile?.size) throw new Error("Die Audiodatei ist leer oder konnte nicht gelesen werden.");
      const mimeType = inferAudioMimeType(playableFile.name, playableFile.type);
      const unsupported = typeof audio.canPlayType === "function" && !audio.canPlayType(mimeType);
      const parsed = await readAudioMetadata(playableFile);
      if (parsed.metadataReadError) console.warn(`ID3-Metadaten in „${file.name}“ konnten nicht gelesen werden; die Datei wird trotzdem importiert.`, parsed.metadataReadError);
      const cover = await coverToDataUrl(parsed.cover);
      const song = {name: parsed.title || file.name.replace(/\.[^/.]+$/, ""), title: parsed.title, artist: cleanArtistName(parsed.artist), albumArtist: cleanArtistName(parsed.albumArtist || ""), album: parsed.album, genre: parsed.genre, track: parsed.track, year: parsed.year, fileName: playableFile.name || file.name, id3ScanVersion: parsed.metadataReadError ? 0 : ID3_SCAN_VERSION, artistNormalizationVersion: ARTIST_NORMALIZATION_VERSION, embeddedCoverScanned: !parsed.metadataReadError, file: playableFile, addedAt: Date.now()};
      const id = await addSong(song);
      importedSongIds.push(id);
      if (unsupported) unsupportedFiles.push(file.name);
      if (cover) {
        metadata = setCoverState(metadata, `local-${id}`, cover, deviceId);
        await persistMetadata(false);
      }
      count += 1;
    } catch (error) {
      console.error(`Song konnte nicht gespeichert werden (${file.name}):`, error);
      importFailures.push(`${file.name}: ${error?.message || "unbekannter Speicherfehler"}`);
      skipped += 1;
    }
    setStatus(`Importiere ${index + 1}/${files.length} Datei(en) …`);
  }
  await refreshSongs();
  const failureText = importFailures.length ? ` Speicherfehler: ${importFailures.slice(0, 2).join(" · ")}${importFailures.length > 2 ? " …" : ""}.` : "";
  setStatus(`${count} Song(s) lokal gespeichert${skipped ? ` · ${skipped} Datei(en) übersprungen` : ""}.${failureText}${unsupportedFiles.length ? ` ${unsupportedFiles.length} Datei(en) bleiben gespeichert, aber dieses Gerät unterstützt das Audioformat nicht: ${unsupportedFiles.slice(0, 3).join(", ")}${unsupportedFiles.length > 3 ? " …" : ""}.` : ""}`);
  if (importedSongIds.length) void genreEnricher?.enqueue(importedSongIds);
  if (importedSongIds.length) void coverEnricher?.enqueue(importedSongIds);
  if (count && drive?.isConnected()) {
    try { await drive.synchronizeSongs(); }
    catch (error) { console.error(error); }
  }
}

async function createPlaylist() {
  const name = prompt("Wie soll deine neue Playlist heißen?");
  if (!name?.trim()) return;
  metadata.playlists.push({
    id: makeId(), name: name.trim().slice(0, 100), songIds: [], cover: null,
    updatedAt: Date.now(), deviceId
  });
  currentView = "all";
  activeSection = "library";
  libraryTab = "playlists";
  activePlaylistId = metadata.playlists.at(-1).id;
  await persistMetadata();
  renderAll();
}

function bindEvents() {
  uploadInput.addEventListener("change", handleUploads);
  byId("create-playlist-button").addEventListener("click", createPlaylist);
  byId("playlist-back-button").addEventListener("click", closePlaylistDetail);
  byId("playlist-shuffle-button").addEventListener("click", shuffleActivePlaylist);
  byId("playlist-rename-button").addEventListener("click", renameActivePlaylist);
  byId("playlist-folder-button").addEventListener("click", setActivePlaylistFolder);
  byId("playlist-cover-button").addEventListener("click", changeActivePlaylistCover);
  byId("playlist-delete-button").addEventListener("click", deleteActivePlaylist);
  byId("playlist-picker-close").addEventListener("click", () => playlistPickerDialog.close());
  byId("playlist-picker-cancel").addEventListener("click", () => playlistPickerDialog.close());
  byId("playlist-picker-save").addEventListener("click", savePlaylistPickerSelection);
  byId("library-tab-playlists").addEventListener("click", () => { libraryTab = "playlists"; currentView = "all"; activeCollectionType = null; activeCollectionKey = null; renderAll(); });
  byId("library-tab-artists").addEventListener("click", () => { libraryTab = "artists"; currentView = "artists"; activePlaylistId = null; renderAll(); });
  byId("library-tab-albums").addEventListener("click", () => { libraryTab = "albums"; currentView = "albums"; activePlaylistId = null; renderAll(); });
  byId("collection-detail-back").addEventListener("click", () => { currentView = libraryTab; activeCollectionType = null; activeCollectionKey = null; renderAll(); });
  byId("collection-play").addEventListener("click", () => {
    const list = currentCollection()?.songs || [];
    if (list.length) void player.playSong(list[0], list);
  });
  byId("collection-shuffle").addEventListener("click", () => {
    const list = currentCollection()?.songs || [];
    if (list.length) void player.shufflePlaylist(list);
  });
  byId("open-statistics").addEventListener("click", () => { activeSection = "library"; currentView = "statistics"; renderAll(); });
  byId("statistics-back").addEventListener("click", () => { activeSection = "library"; currentView = "all"; libraryTab = "playlists"; renderAll(); });
  const openWrapped = returnView => {
    wrappedReturnView = returnView;
    wrappedYear = Number(getWrappedYears(playHistory)[0] || new Date().getFullYear());
    wrappedSlideIndex = 0;
    activeSection = "library";
    currentView = "wrapped";
    renderAll();
  };
  byId("open-wrapped").addEventListener("click", () => openWrapped("all"));
  byId("wrapped-from-statistics").addEventListener("click", () => openWrapped("statistics"));
  byId("wrapped-back").addEventListener("click", () => {
    currentView = wrappedReturnView;
    if (wrappedReturnView === "all") libraryTab = "playlists";
    renderAll();
  });
  byId("wrapped-year").addEventListener("change", event => {
    wrappedYear = Number(event.target.value);
    wrappedSlideIndex = 0;
    renderWrappedSection();
  });
  byId("wrapped-previous").addEventListener("click", () => { wrappedSlideIndex -= 1; renderWrappedSection(); });
  byId("wrapped-next").addEventListener("click", () => { wrappedSlideIndex += 1; renderWrappedSection(); });
  byId("wrapped-share").addEventListener("click", async () => {
    const text = wrappedShareText();
    if (!text) return;
    try {
      if (navigator.share) await navigator.share({title: `MySpotify Wrapped ${wrappedYear}`, text});
      else if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
        setStatus("Dein Wrapped wurde in die Zwischenablage kopiert.");
      } else throw new Error("Teilen wird von diesem Browser nicht unterstützt.");
    } catch (error) {
      if (error?.name !== "AbortError") setStatus(error.message || "Wrapped konnte nicht geteilt werden.");
    }
  });
  const nowPlayingDialog = byId("now-playing-dialog");
  const openNowPlaying = () => { updateNowPlaying(); if (!nowPlayingDialog.open) nowPlayingDialog.showModal(); };
  byId("now-playing-close").addEventListener("click", () => nowPlayingDialog.close());
  byId("now-playing-queue").addEventListener("click", () => { nowPlayingDialog.close(); byId("queue-heading").scrollIntoView({behavior: "smooth", block: "center"}); });
  byId("current-title").closest(".current-song").addEventListener("click", openNowPlaying);
  byId("current-title").closest(".current-song").addEventListener("keydown", event => {
    if (event.key === "Enter" || event.key === " ") { event.preventDefault(); openNowPlaying(); }
  });
  byId("now-playing-play").addEventListener("click", () => player.togglePlay());
  byId("now-playing-previous").addEventListener("click", () => player.previous());
  byId("now-playing-next").addEventListener("click", () => player.next());
  byId("now-playing-shuffle").addEventListener("click", () => player.toggleShuffle());
  byId("now-playing-repeat").addEventListener("click", () => player.cycleRepeat());
  byId("now-playing-progress").addEventListener("input", event => {
    if (Number.isFinite(audio.duration)) audio.currentTime = Number(event.target.value) / 100 * audio.duration;
  });
  byId("now-playing-favorite").addEventListener("click", async () => {
    const song = player.currentSong;
    if (!song) return;
    metadata = setFavoriteState(metadata, songKey(song), !isFavorite(song), deviceId);
    await persistMetadata();
    renderAll();
  });
  playlistPickerDialog.addEventListener("click", event => {
    if (event.target === playlistPickerDialog) playlistPickerDialog.close();
  });

  byId("drive-choice-local").addEventListener("click", () => {
    saveDriveChoice("local");
    byId("drive-choice-dialog").close();
    updateDriveControls("idle");
    byId("drive-status").textContent = "Du nutzt MySpotify lokal. Google Drive kannst du unten jederzeit verbinden.";
    byId("drive-status").dataset.state = "info";
  });

  byId("drive-choice-connect").addEventListener("click", async () => {
    const button = byId("drive-choice-connect");
    const status = byId("drive-choice-status");
    if (!drive) {
      status.textContent = "Google Drive wird noch initialisiert. Bitte gleich erneut versuchen.";
      return;
    }
    button.disabled = true;
    button.textContent = "Google Drive wird geöffnet …";
    status.textContent = "Das Google-Anmeldefenster sollte jetzt erscheinen.";
    try {
      await drive.connect();
      if (drive.isConnected()) {
        saveDriveChoice("cloud");
        byId("drive-choice-dialog").close();
        updateDriveControls("connected");
      } else {
        status.textContent = byId("drive-status").textContent || "Die Verbindung wurde noch nicht abgeschlossen. Du kannst es erneut versuchen oder lokal bleiben.";
      }
    } catch (error) {
      status.textContent = `Google Drive konnte nicht verbunden werden: ${error.message}`;
    } finally {
      button.disabled = false;
      button.textContent = "☁ Mit Google Drive verbinden";
    }
  });

  byId("drive-choice-dialog").addEventListener("cancel", event => {
    // Escape entspricht der sicheren und eindeutigen Auswahl „Lokal bleiben“.
    event.preventDefault();
    saveDriveChoice("local");
    byId("drive-choice-dialog").close();
    updateDriveControls("idle");
    byId("drive-status").textContent = "Du nutzt MySpotify lokal. Google Drive kannst du unten jederzeit verbinden.";
    byId("drive-status").dataset.state = "info";
  });

  byId("drive-sync-button").addEventListener("click", async () => {
    const button = byId("drive-sync-button");
    if (!drive || button.dataset.busy === "true") return;
    button.dataset.busy = "true";
    button.disabled = true;
    button.setAttribute("aria-busy", "true");
    const icon = button.querySelector(".drive-sync-icon");
    if (icon) icon.textContent = "…";
    try {
      await drive.connect();
      updateDriveControls(drive.isConnected() ? "connected" : "remembered");
    } finally {
      button.dataset.busy = "false";
      button.disabled = false;
      button.removeAttribute("aria-busy");
      if (icon) icon.textContent = "↻";
    }
  });

  window.addEventListener("myspotify-drive-connected", () => {
    saveDriveChoice("cloud");
    byId("drive-choice-dialog")?.close();
    updateDriveControls("connected");
    const choiceStatus = byId("drive-choice-status");
    if (choiceStatus) choiceStatus.textContent = "Google Drive ist verbunden.";
  });

  window.addEventListener("myspotify-drive-session-expired", () => {
    if (getDriveChoice() === "cloud") updateDriveControls("remembered");
  });
  byId("show-all-button").addEventListener("click", () => {
    currentView = "all";
    activePlaylistId = null;
    activeSection = "search";
    renderAll();
  });
  byId("show-favorites-button").addEventListener("click", () => {
    currentView = "favorites";
    libraryTab = "playlists";
    activePlaylistId = null;
    activeSection = "library";
    searchInput.value = "";
    renderAll();
  });
  searchInput.addEventListener("input", () => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(renderAll, 120);
  });
  sortSelect.addEventListener("change", renderSongs);
  byId("nav-home").addEventListener("click", () => {
    activeSection = "home";
    currentView = "all";
    activePlaylistId = null;
    activeCollectionType = null;
    activeCollectionKey = null;
    searchInput.value = "";
    renderAll();
  });
  byId("nav-search").addEventListener("click", () => {
    activeSection = "search";
    currentView = "all";
    activePlaylistId = null;
    activeCollectionType = null;
    activeCollectionKey = null;
    renderAll();
    searchInput.focus();
  });
  byId("nav-library").addEventListener("click", () => {
    activeSection = "library";
    currentView = "all";
    activePlaylistId = null;
    activeCollectionType = null;
    activeCollectionKey = null;
    libraryTab = "playlists";
    searchInput.value = "";
    renderAll();
  });
  byId("play-btn").addEventListener("click", () => {
    if (!player.currentSongId && player.queueIds.length === 0) {
      const list = currentSongs();
      if (list.length) player.playSong(list[0], list);
      return;
    }
    player.togglePlay();
  });
  byId("previous-btn").addEventListener("click", () => player.previous());
  byId("next-btn").addEventListener("click", () => player.next());
  byId("shuffle-btn").addEventListener("click", () => player.toggleShuffle());
  byId("repeat-btn").addEventListener("click", () => {
    const mode = player.cycleRepeat();
    setStatus(`Wiederholung: ${mode === "off" ? "Aus" : mode === "all" ? "Ganze Warteschlange" : "Ein Song"}.`);
  });
  byId("autoplay-btn").addEventListener("click", () => {
    autoplayEnabled = !autoplayEnabled;
    try { localStorage.setItem(AUTOPLAY_STORAGE_KEY, String(autoplayEnabled)); } catch {}
    renderQueue();
    setStatus(autoplayEnabled
      ? "Autoplay ist aktiv und spielt nach Queue-Ende ähnliche Songs aus deiner Bibliothek."
      : "Autoplay ist ausgeschaltet.");
  });
  byId("private-session-btn").addEventListener("click", () => {
    privateSession = !privateSession;
    listeningTracker?.setEnabled(!privateSession);
    if (!privateSession && player.currentSong) {
      listeningTracker?.select(player.currentSong.id, player.currentSong.durationSeconds || audio.duration, audio.currentTime);
      listeningTracker?.setPlaying(!audio.paused, audio.currentTime);
    }
    updatePrivateSessionButton();
    setStatus(privateSession
      ? "Private Hörsession aktiv. Neue Wiedergaben erscheinen nicht im Verlauf oder Wrapped."
      : "Private Hörsession beendet. Neue Wiedergaben werden wieder gezählt.");
  });
  byId("play-personalized-mix").addEventListener("click", playPersonalizedMix);
  byId("progress").addEventListener("input", () => {
    if (Number.isFinite(audio.duration)) audio.currentTime = Number(byId("progress").value) / 100 * audio.duration;
  });
  byId("volume").addEventListener("input", () => applyVolumePreference(byId("volume").value, {announceFallback: true}));
  window.addEventListener("pagehide", () => listeningTracker?.flush());

  audio.addEventListener("play", () => {
    byId("play-btn").textContent = "Ⅱ";
    if (player.currentSong && !listeningTracker?.getSession()) listeningTracker?.select(player.currentSong.id, player.currentSong.durationSeconds || audio.duration, audio.currentTime);
    listeningTracker?.setPlaying(true, audio.currentTime);
    updateNowPlaying();
  });
  audio.addEventListener("pause", () => { byId("play-btn").textContent = "▶"; listeningTracker?.setPlaying(false, audio.currentTime); updateNowPlaying(); });
  audio.addEventListener("timeupdate", () => {
    listeningTracker?.sample(audio.currentTime, {duration: audio.duration, seeking: audio.seeking});
    if (Number.isFinite(audio.duration) && audio.duration > 0) {
      byId("progress").value = audio.currentTime / audio.duration * 100;
      byId("current-time").textContent = formatTime(audio.currentTime);
    }
    updateNowPlaying();
  });
  audio.addEventListener("loadedmetadata", () => {
    byId("duration").textContent = formatTime(audio.duration);
    byId("current-time").textContent = formatTime(audio.currentTime);
    byId("progress").value = 0;
    if (!Number.isFinite(audio.duration) || audio.duration <= 0) {
      setStatus("Die Datei wurde geladen, enthält aber keine lesbare Audiospur oder keine gültige Dauer. Prüfe, ob die gespeicherte Datei vollständig ist.");
    }
    const song = getSongById(player.currentSongId);
    if (song && Number.isFinite(audio.duration) && audio.duration > 0) {
      song.durationSeconds = audio.duration;
      void getSongs().then(stored => {
        const record = stored.find(item => item.id === song.id);
        if (record && (!Number.isFinite(record.durationSeconds) || Math.abs(record.durationSeconds - audio.duration) > 0.1)) {
          record.durationSeconds = audio.duration;
          return putSong(record);
        }
      }).catch(error => console.warn("Songdauer konnte nicht lokal gespeichert werden:", error));
    }
    updateNowPlaying();
  });
  audio.addEventListener("error", () => {
    if (player.currentSongId != null) setStatus(playbackErrorMessage(audio.error, player.currentSong));
  });
  audio.addEventListener("playing", () => listeningTracker?.setPlaying(true, audio.currentTime));
  audio.addEventListener("waiting", () => listeningTracker?.setPlaying(true, audio.currentTime, true));
  audio.addEventListener("seeking", () => listeningTracker?.sample(audio.currentTime, {duration: audio.duration, seeking: true}));
  audio.addEventListener("seeked", () => listeningTracker?.setPlaying(!audio.paused, audio.currentTime));
  audio.addEventListener("ended", () => listeningTracker?.setPlaying(false, audio.currentTime));

  document.addEventListener("keydown", event => {
    const target = event.target;
    const isTyping = target instanceof HTMLElement && (target.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName));
    if (isTyping || target instanceof Element && target.closest("button, a, [role='button'], dialog") || event.altKey || event.ctrlKey || event.metaKey) return;
    if (event.code === "Space") {
      event.preventDefault();
      player.togglePlay();
    } else if (event.code === "ArrowRight" && player.currentSongId) {
      audio.currentTime = Math.min(Number.isFinite(audio.duration) ? audio.duration : audio.currentTime + 5, audio.currentTime + 5);
    } else if (event.code === "ArrowLeft" && player.currentSongId) {
      audio.currentTime = Math.max(0, audio.currentTime - 5);
    } else if (event.key.toLowerCase() === "n") {
      player.next();
    }
  });
  initializeDriveChoice();
}

async function initializeApp() {
  try {
    setStatus("Gespeicherte Musik wird geladen …");
    await openDatabase();
    volumeController = createVolumeController(audio);
    applyVolumePreference(readVolumePreference(), {persist: false});
    void requestPersistentStorage();
    deviceId = await getOrCreateDeviceId();
    await loadMetadata();
    await loadPlayHistory();
    try { autoplayEnabled = localStorage.getItem(AUTOPLAY_STORAGE_KEY) === "true"; } catch {}
    await backfillSongMetadata();
    player = new MusicPlayer(audio, getSongById, updateCurrentSong, renderQueue, undefined, songId => listeningTracker?.end(songId), () => volumeController?.resume(), getAutoplaySuggestions);
    listeningTracker = createListeningTracker(storePlayEvent, undefined, storePlayProgress);
    updatePrivateSessionButton();
    await refreshSongs();
    setStatus(`${songs.length} gespeicherte Songs geladen.`);
  } catch (error) {
    console.error("Startfehler:", error);
    setStatus(`MySpotify konnte nicht gestartet werden: ${error.message}`);
    throw error;
  }
}

async function backfillSongMetadata() {
  const stored = await getSongs();
  const candidates = stored.filter(song => needsAudioMetadataBackfill(
    song,
    Boolean(metadata.songCovers[song.driveFileId || `local-${song.id}`]),
    ID3_SCAN_VERSION
  ));
  let changed = 0;
  for (const [index, song] of candidates.entries()) {
    setStatus(`Lese Musik-Infos ${index + 1}/${candidates.length} …`);
    try {
      const tags = song.file ? await readAudioMetadata(makePlayableAudioFile(song.file, song.fileName)) : null;
      const fields = tags?.metadataFields || tags?.id3Fields || [];
      const hasTag = field => fields.includes(field);
      if (tags) {
        song.title = hasTag("title") ? tags.title : song.title || tags.title;
        if (hasTag("title")) song.name = tags.title;
        else song.name ||= tags.title;
      }
      const originalArtist = song.artist;
      song.artist = cleanArtistName(hasTag("artist") ? tags.artist : song.artist || tags?.artist || "");
      song.albumArtist = cleanArtistName(hasTag("albumArtist") ? tags.albumArtist : song.albumArtist || tags?.albumArtist || "");
      if (song.artist !== originalArtist && needsGenreLookup(song.genre)) delete song.genreLookupAt;
      if (tags) {
        song.album = hasTag("album") ? tags.album : song.album || tags.album;
        song.genre = hasTag("genre") ? tags.genre : song.genre || tags.genre;
        song.track = hasTag("track") ? tags.track : song.track || tags.track;
        song.year = hasTag("year") ? tags.year : song.year || tags.year;
        if (!tags.metadataReadError) {
          song.id3ScanVersion = ID3_SCAN_VERSION;
          song.embeddedCoverScanned = true;
        }
      }
      song.artistNormalizationVersion = ARTIST_NORMALIZATION_VERSION;
      await putSong(song);
      const key = song.driveFileId || `local-${song.id}`;
      if (!metadata.songCovers[key] && tags?.cover) {
        const cover = await coverToDataUrl(tags.cover);
        if (cover) metadata = setCoverState(metadata, key, cover, deviceId);
      }
      changed += 1;
    } catch (error) {
      console.warn(`Metadaten für „${song.name || song.file.name}“ konnten nicht gelesen werden:`, error);
    }
  }
  if (changed) await persistMetadata(false);
  setStatus(`${changed} Song(s) mit Musik-Infos geprüft.`);
}

// Die Bereitschaft umfasst sowohl Datenbank-/Bibliotheksinitialisierung als auch
// das Binden der UI-Events. Der HTML-Bootstrap wartet auf genau dieses Promise.
appReady = initializeApp().then(() => {
  bindEvents();
  genreEnricher = createGenreEnricher({
    getSongs,
    saveSong: async song => {
      await putSong(song);
      const current = songs.find(item => item.id === song.id);
      if (current) current.genre = song.genre;
      renderAll();
    },
    onProgress: updateGenreStatus
  });
  coverEnricher = createCoverEnricher({
    getSongs,
    getCover: song => metadata.songCovers[song.driveFileId || `local-${song.id}`],
    saveCover: async (song, cover) => {
      if (cover) metadata = setCoverState(metadata, song.driveFileId || `local-${song.id}`, cover, deviceId);
      song.coverLookupAt = Date.now();
      await putSong(song);
      if (cover) {
        await persistMetadata();
        renderAll();
      }
    }
  });
  void genreEnricher.retryMissing();
  void coverEnricher.retryMissing();
  return true;
});
window.MySpotifyAppReady = appReady;
appReady.catch(error => {
  console.error("MySpotify Initialisierung fehlgeschlagen:", error);
  setStatus(`MySpotify konnte nicht vollständig gestartet werden: ${error.message}`);
});

drive = createGoogleDrive({
  getMetadata: async () => { await appReady; return structuredClone(metadata); },
  setMetadata: setCloudMetadata,
  getStoredSongs,
  saveDownloadedSong: async song => {
    await requestPersistentStorage();
    return addSong(song);
  },
  setDriveFileId: async (songId, driveFileId) => {
    await appReady;
    const stored = await getSongs();
    const song = stored.find(item => item.id === songId);
    if (!song) throw new Error("Lokaler Song wurde nicht gefunden.");
    const oldKey = song.driveFileId || `local-${song.id}`;
    const newKey = driveFileId || `local-${song.id}`;
    metadata = migrateSongMetadata(metadata, oldKey, newKey, deviceId);
    await dbRequest("settings", "readwrite", store => store.put({key: "library", value: metadata}));
    if (driveFileId) song.driveFileId = driveFileId;
    else delete song.driveFileId;
    await putSong(song);
  },
  deleteLocalSong: removeSong,
  refreshLibrary: async () => {
    await refreshSongs();
    void genreEnricher?.retryMissing();
    void coverEnricher?.retryMissing();
  },
  waitUntilReady: () => appReady,
  setStatus
});

// Kleine, bewusst lesbare Debug-Schnittstelle für lokale Fehlersuche.
window.MySpotify = {
  getState: () => ({songCount: songs.length, currentSongId: player?.currentSongId ?? null, playlistCount: metadata.playlists.length, initialized: Boolean(player), activeSection, activePlaylistId, driveChoice: getDriveChoice()}),
  sync: () => drive.synchronizeSongs(),
  connectGoogleDrive: () => drive.connect()
};
