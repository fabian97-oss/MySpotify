const API_ROOT = "https://musicbrainz.org/ws/2";
const MIN_REQUEST_INTERVAL_MS = 1100;
const RETRY_AFTER_MS = 30 * 24 * 60 * 60 * 1000;
let lastApiRequestAt = 0;
const wait = milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds));

const normalize = value => String(value || "")
  .normalize("NFKD")
  .replace(/[\u0300-\u036f]/g, "")
  .toLocaleLowerCase("en-US")
  .replace(/[^a-z0-9]+/g, " ")
  .trim();

const cleanArtist = value => String(value || "").replace(/\s+-\s+Topic\s*$/i, "").trim();
export const needsGenreLookup = genre => !String(genre || "").trim() || /^music$/i.test(String(genre).trim());

function quoteLucene(value) {
  return `"${String(value).replace(/[\\"]/g, "\\$&")}"`;
}

function creditedArtist(credits = []) {
  return credits.map(credit => typeof credit === "string"
    ? credit
    : `${credit.name || credit.artist?.name || ""}${credit.joinphrase || ""}`).join("").trim();
}

async function fetchJson(url, signal) {
  const pause = MIN_REQUEST_INTERVAL_MS - (Date.now() - lastApiRequestAt);
  if (lastApiRequestAt && pause > 0) await wait(pause);
  lastApiRequestAt = Date.now();
  const response = await fetch(url, {
    headers: {Accept: "application/json"},
    signal
  });
  if (!response.ok) {
    const error = new Error(`MusicBrainz antwortete mit HTTP ${response.status}.`);
    error.status = response.status;
    throw error;
  }
  return response.json();
}

export async function lookupMusicBrainzGenre(song, {signal} = {}) {
  const title = song?.title || song?.name;
  const artist = cleanArtist(song?.artist);
  if (!title || !artist || artist === "Unbekannter Interpret") return {genre: "", matched: false};

  const query = `recording:${quoteLucene(title)} AND artist:${quoteLucene(artist)}`;
  const searchUrl = `${API_ROOT}/recording?${new URLSearchParams({query, fmt: "json", limit: "5"})}`;
  const results = await fetchJson(searchUrl, signal);
  const wantedTitle = normalize(title);
  const wantedArtist = normalize(artist);
  const match = (results.recordings || []).find(recording =>
    normalize(recording.title) === wantedTitle
    && normalize(cleanArtist(creditedArtist(recording["artist-credit"]))) === wantedArtist
    && Number(recording.score) >= 90
  );
  if (!match?.id) return {genre: "", matched: false};

  const detailUrl = `${API_ROOT}/recording/${encodeURIComponent(match.id)}?${new URLSearchParams({inc: "genres+release-groups", fmt: "json"})}`;
  const detail = await fetchJson(detailUrl, signal);
  const recordingGenre = (detail.genres || []).sort((a, b) => (b.count || 0) - (a.count || 0))[0]?.name;
  if (recordingGenre) return {genre: recordingGenre, matched: true};

  const releaseGroupId = detail["release-groups"]?.[0]?.id;
  if (!releaseGroupId) return {genre: "", matched: true};
  const releaseGroupUrl = `${API_ROOT}/release-group/${encodeURIComponent(releaseGroupId)}?${new URLSearchParams({inc: "genres", fmt: "json"})}`;
  const releaseGroup = await fetchJson(releaseGroupUrl, signal);
  const genre = (releaseGroup.genres || []).sort((a, b) => (b.count || 0) - (a.count || 0))[0]?.name || "";
  return {genre, matched: true};
}

export function createGenreEnricher({getSongs, saveSong, onProgress = () => {}, lookup = lookupMusicBrainzGenre, now = Date.now, wait = ms => new Promise(resolve => setTimeout(resolve, ms))}) {
  let running = null;
  let lastRequestAt = 0;
  const queuedSongIds = new Set();

  async function runQueue(songIds = []) {
    for (const id of songIds) queuedSongIds.add(id);
    if (running) return running;

    running = (async () => {
      let updated = 0;
      let checked = 0;
      let songCache = new Map((await getSongs()).map(song => [song.id, song]));
      try {
        while (queuedSongIds.size) {
          const id = queuedSongIds.values().next().value;
          queuedSongIds.delete(id);
          if (!songCache.has(id)) songCache = new Map((await getSongs()).map(song => [song.id, song]));
          const song = songCache.get(id);
          if (!song?.file || !needsGenreLookup(song.genre)) continue;
          if (song.genreLookupAt && now() - song.genreLookupAt < RETRY_AFTER_MS) continue;

          const pause = MIN_REQUEST_INTERVAL_MS - (now() - lastRequestAt);
          if (lastRequestAt && pause > 0) await wait(pause);
          try {
            lastRequestAt = now();
            const result = await lookup(song);
            song.genre = result.genre || "";
            song.genreLookupAt = now();
            await saveSong(song);
            checked += 1;
            if (result.genre) updated += 1;
            onProgress({state: "running", checked, updated, pending: queuedSongIds.size});
          } catch (error) {
            console.warn(`MusicBrainz-Abfrage für „${song.title || song.name}“ fehlgeschlagen:`, error);
            onProgress({state: "error", checked, updated, pending: queuedSongIds.size, error});
            if (error.status === 429 || error.status >= 500 || !error.status) break;
          }
        }
      } finally {
        running = null;
        onProgress({state: "complete", checked, updated, pending: queuedSongIds.size});
        if (queuedSongIds.size) queueMicrotask(() => runQueue());
      }
      return {checked, updated};
    })();
    return running;
  }

  return {
    enqueue: songIds => runQueue(songIds),
    isRunning: () => Boolean(running),
    retryMissing: async () => {
      const songs = await getSongs();
      return runQueue(songs.filter(song => song.file && needsGenreLookup(song.genre) && (!song.genreLookupAt || now() - song.genreLookupAt >= RETRY_AFTER_MS)).map(song => song.id));
    }
  };
}
