import {fetchMusicMetadataJson} from "./music-enrichment-requests.js?v=2.5.3";

const API_ROOT = "https://musicbrainz.org/ws/2";
const COVER_ART_ROOT = "https://coverartarchive.org";
const MIN_REQUEST_INTERVAL_MS = 1100;
const RETRY_AFTER_MS = 30 * 24 * 60 * 60 * 1000;

const normalize = value => String(value || "")
  .normalize("NFKD")
  .replace(/[\u0300-\u036f]/g, "")
  .toLocaleLowerCase("en-US")
  .replace(/[^a-z0-9]+/g, " ")
  .trim();

const cleanArtist = value => String(value || "").replace(/\s+-\s+Topic\s*$/i, "").trim();
const wait = milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds));

function quoteLucene(value) {
  return `"${String(value).replace(/[\\"]/g, "\\$&")}"`;
}

function creditedArtist(credits = []) {
  return credits.map(credit => typeof credit === "string"
    ? credit
    : `${credit.name || credit.artist?.name || ""}${credit.joinphrase || ""}`).join("").trim();
}

function artistMatches(wanted, credited) {
  const omit = new Set(["and", "feat", "featuring", "ft", "with"]);
  const wantedTokens = normalize(wanted).split(" ").filter(token => token && !omit.has(token));
  const creditedTokens = new Set(normalize(credited).split(" ").filter(Boolean));
  return wantedTokens.length > 0 && wantedTokens.every(token => creditedTokens.has(token));
}

function imageUrl(image) {
  if (!image?.front || typeof image.image !== "string") return "";
  try {
    const url = new URL(image.image);
    if (!/^https?:$/.test(url.protocol)
      || (url.hostname !== "coverartarchive.org" && !/(^|\.)archive\.org$/i.test(url.hostname))) return "";
    url.protocol = "https:";
    return url.href;
  } catch {
    return "";
  }
}

export async function lookupMusicBrainzCover(song, {signal} = {}) {
  const title = song?.title || song?.name;
  const artist = cleanArtist(song?.artist);
  if (!title || !artist || artist === "Unbekannter Interpret") return {cover: "", matched: false};

  const query = `recording:${quoteLucene(title)}`;
  const searchUrl = `${API_ROOT}/recording?${new URLSearchParams({query, fmt: "json", limit: "25"})}`;
  const results = await fetchMusicMetadataJson(searchUrl, {signal});
  const wantedTitle = normalize(title);
  const match = (results.recordings || []).find(recording =>
    normalize(recording.title) === wantedTitle
    && artistMatches(artist, cleanArtist(creditedArtist(recording["artist-credit"])))
    && Number(recording.score) >= 90
  );
  if (!match?.id) return {cover: "", matched: false};

  const detailUrl = `${API_ROOT}/recording/${encodeURIComponent(match.id)}?${new URLSearchParams({inc: "releases", fmt: "json"})}`;
  const detail = await fetchMusicMetadataJson(detailUrl, {signal});
  const releaseGroupIds = [...new Set((detail.releases || [])
    .map(release => release["release-group"]?.id)
    .filter(Boolean))];
  for (const id of releaseGroupIds.slice(0, 3)) {
    try {
      const art = await fetchMusicMetadataJson(`${COVER_ART_ROOT}/release-group/${encodeURIComponent(id)}`, {signal});
      const cover = (art.images || []).map(imageUrl).find(Boolean);
      if (cover) return {cover, matched: true};
    } catch (error) {
      if (error.name === "AbortError") throw error;
      if (error.status !== 404) throw error;
    }
  }
  return {cover: "", matched: true};
}

export function createCoverEnricher({getSongs, getCover, saveCover, onProgress = () => {}, lookup = lookupMusicBrainzCover, now = Date.now, pause = wait}) {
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
          if (!song?.file || getCover(song)) continue;
          if (song.coverLookupAt && now() - song.coverLookupAt < RETRY_AFTER_MS) continue;

          const delay = MIN_REQUEST_INTERVAL_MS - (now() - lastRequestAt);
          if (lastRequestAt && delay > 0) await pause(delay);
          try {
            lastRequestAt = now();
            const result = await lookup(song);
            song.coverLookupAt = now();
            await saveCover(song, result.cover || "");
            checked += 1;
            if (result.cover) updated += 1;
            onProgress({state: "running", checked, updated, pending: queuedSongIds.size});
          } catch (error) {
            console.warn(`Cover-Suche für „${song.title || song.name}“ fehlgeschlagen:`, error);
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
      return runQueue(songs.filter(song => song.file && !getCover(song) && (!song.coverLookupAt || now() - song.coverLookupAt >= RETRY_AFTER_MS)).map(song => song.id));
    }
  };
}
