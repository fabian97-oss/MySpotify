import {normalizePlayHistory} from "./playback-history.js";

const normalized = value => String(value || "").normalize("NFKC").trim().toLocaleLowerCase("de-DE");
const emptyYear = (approximate = false) => ({
  plays: 0,
  listenedSeconds: 0,
  approximate,
  months: {},
  tracks: {},
  artists: {},
  albums: {},
  genres: {}
});

function addBucket(map, key, label, event, {isNew, secondsDelta}) {
  if (!key) return;
  const bucket = map[key] || (map[key] = {name: label, plays: 0, listenedSeconds: 0});
  if (label && (!bucket.name || bucket.name === "Unbekannter Interpret")) bucket.name = label;
  if (isNew) bucket.plays += 1;
  bucket.listenedSeconds = Math.max(0, bucket.listenedSeconds + secondsDelta);
}

function applyEvent(yearRecord, event, song, isNew, secondsDelta) {
  const played = new Date(event.playedAt);
  if (!Number.isFinite(played.getTime())) return;
  const month = String(played.getMonth() + 1).padStart(2, "0");
  const monthBucket = yearRecord.months[month] || (yearRecord.months[month] = {plays: 0, listenedSeconds: 0});
  if (isNew) monthBucket.plays += 1;
  monthBucket.listenedSeconds = Math.max(0, monthBucket.listenedSeconds + secondsDelta);
  if (isNew) yearRecord.plays += 1;
  yearRecord.listenedSeconds = Math.max(0, yearRecord.listenedSeconds + secondsDelta);

  const songId = event.songId ?? song?.id;
  const trackKey = String(songId ?? event.sessionId ?? event.playedAt);
  const title = event.title || event.name || song?.title || song?.name || "Unbekannter Titel";
  const artist = event.artist || song?.artist || "";
  const album = event.album || song?.album || "";
  const genre = event.genre || song?.genre || "";
  const track = yearRecord.tracks[trackKey] || (yearRecord.tracks[trackKey] = {
    songId: songId ?? null,
    title,
    artist,
    album,
    genre,
    plays: 0,
    listenedSeconds: 0
  });
  track.title ||= title;
  track.artist ||= artist;
  track.album ||= album;
  track.genre ||= genre;
  if (isNew) track.plays += 1;
  track.listenedSeconds = Math.max(0, track.listenedSeconds + secondsDelta);

  const artistKey = normalized(artist);
  addBucket(yearRecord.artists, artistKey, artist, event, {isNew, secondsDelta});
  const albumKey = normalized(album) ? `${artistKey}\u0000${normalized(album)}` : "";
  addBucket(yearRecord.albums, albumKey, album, event, {isNew, secondsDelta});
  addBucket(yearRecord.genres, normalized(genre), genre, event, {isNew, secondsDelta});
}

function migrateRecentEvents(events, songsById = new Map()) {
  const years = {};
  for (const event of events) {
    const year = String(new Date(event.playedAt).getFullYear());
    if (year === "NaN") continue;
    const song = songsById.get(String(event.songId));
    const record = years[year] || (years[year] = emptyYear(true));
    const seconds = Math.max(0, Number(event.listenedSeconds) || 0);
    applyEvent(record, event, song, true, seconds);
  }
  return years;
}

function snapshotEvent(event, song) {
  return {
    ...event,
    title: event.title || song?.title || song?.name || "",
    artist: event.artist || song?.artist || "",
    album: event.album || song?.album || "",
    genre: event.genre || song?.genre || ""
  };
}

function copyYears(years) {
  try { return structuredClone(years); }
  catch { return JSON.parse(JSON.stringify(years)); }
}

export function recordWrappedPlay(historyValue, event, song, {update = false, songs = []} = {}) {
  const history = normalizePlayHistory(historyValue);
  const entry = snapshotEvent(event, song);
  const sessionId = entry.sessionId || `${entry.songId}:${entry.playedAt}`;
  entry.sessionId = sessionId;
  const previousIndex = history.events.findIndex(item => item.sessionId === sessionId);
  if (update && previousIndex < 0) return history;
  const previous = previousIndex >= 0 ? history.events[previousIndex] : null;
  const isNew = !previous;
  const oldSeconds = Number(previous?.listenedSeconds) || 0;
  const secondsDelta = (Number(entry.listenedSeconds) || 0) - oldSeconds;
  const songsById = new Map(songs.map(item => [String(item.id), item]));
  const years = history.years ? copyYears(history.years) : migrateRecentEvents(history.events, songsById);
  const year = String(new Date(entry.playedAt).getFullYear());
  if (year !== "NaN") {
    const record = years[year] || (years[year] = emptyYear());
    if (history.events.length && !history.years) record.approximate = true;
    applyEvent(record, entry, song, isNew, secondsDelta);
  }
  const events = [...history.events];
  if (previousIndex >= 0) events[previousIndex] = entry;
  else events.push(entry);
  return normalizePlayHistory({events, years});
}

export function getWrappedYears(historyValue) {
  const history = normalizePlayHistory(historyValue);
  const available = new Set(Object.keys(history.years || {}));
  for (const event of history.events) {
    const year = new Date(event.playedAt).getFullYear();
    if (Number.isFinite(year)) available.add(String(year));
  }
  return [...available].filter(year => /^\d{4}$/.test(year)).sort((a, b) => Number(b) - Number(a));
}

export function buildWrappedSummary(historyValue, songs = [], selectedYear) {
  const history = normalizePlayHistory(historyValue);
  const songsById = new Map(songs.map(song => [String(song.id), song]));
  const years = history.years ? copyYears(history.years) : migrateRecentEvents(history.events, songsById);
  const year = String(selectedYear ?? getWrappedYears(history)[0] ?? "");
  const record = years[year];
  if (!record) return null;

  const tracks = Object.entries(record.tracks || {}).map(([key, track]) => {
    const song = track.songId == null ? null : songsById.get(String(track.songId));
    return {
      ...track,
      songId: track.songId ?? song?.id ?? null,
      title: track.title || song?.title || song?.name || "Unbekannter Titel",
      artist: track.artist || song?.artist || "",
      album: track.album || song?.album || "",
      genre: track.genre || song?.genre || "",
      key
    };
  }).sort((a, b) => b.listenedSeconds - a.listenedSeconds || b.plays - a.plays);

  const artists = Object.values(record.artists || {}).filter(item => item.name).sort((a, b) => b.listenedSeconds - a.listenedSeconds || b.plays - a.plays);
  const genres = Object.values(record.genres || {}).filter(item => item.name).sort((a, b) => b.listenedSeconds - a.listenedSeconds || b.plays - a.plays);
  const albums = Object.values(record.albums || {}).filter(item => item.name).sort((a, b) => b.listenedSeconds - a.listenedSeconds || b.plays - a.plays);
  const months = Object.entries(record.months || {}).map(([month, stats]) => ({
    month: Number(month),
    name: new Intl.DateTimeFormat("de-DE", {month: "long"}).format(new Date(Number(year), Number(month) - 1, 1)),
    ...stats
  })).sort((a, b) => b.listenedSeconds - a.listenedSeconds || b.plays - a.plays);

  return {
    year: Number(year),
    plays: record.plays || 0,
    listenedSeconds: Math.round(record.listenedSeconds || 0),
    minutes: Math.round((record.listenedSeconds || 0) / 60),
    uniqueTracks: tracks.length,
    uniqueArtists: artists.length || new Set(tracks.map(track => normalized(track.artist)).filter(Boolean)).size,
    topArtist: artists[0] || null,
    topTracks: tracks.slice(0, 5),
    topGenre: genres[0] || null,
    topAlbum: albums[0] || null,
    mostActiveMonth: months[0] || null,
    approximate: Boolean(record.approximate)
  };
}
