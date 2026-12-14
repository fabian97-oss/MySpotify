import {splitArtistNames} from "./audio-metadata.js?v=2.6.0";

export const UNKNOWN_ARTIST = "Unbekannter Interpret";

export function normalizeLibraryName(value) {
  return String(value || "")
    .normalize("NFKC")
    .replace(/[\u200B-\u200D\uFEFF]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .toLocaleLowerCase("de-DE");
}

export function getSongArtist(song) {
  return splitArtistNames(song?.artist || song?.albumArtist || "")[0] || UNKNOWN_ARTIST;
}

export function getSongArtists(song) {
  return splitArtistNames(song?.artist || song?.albumArtist || "");
}

export function songHasArtist(song, artistName) {
  const wanted = normalizeLibraryName(artistName);
  return Boolean(wanted && getSongArtists(song).some(artist => normalizeLibraryName(artist) === wanted));
}

export function matchesSongSearch(song, rawQuery = "") {
  const filters = [];
  const freeText = String(rawQuery).replace(/(^|\s)(artist|album|genre|year|track):(?:"([^"]+)"|'([^']+)'|(\S+))/gi, (whole, leading, field, doubleQuoted, singleQuoted, plain) => {
    filters.push({field: field.toLocaleLowerCase("en-US"), value: (doubleQuoted || singleQuoted || plain || "").trim()});
    return leading;
  }).replace(/\s+/g, " ").trim();
  const searchable = value => normalizeLibraryName(value).replace(/[;,]+/g, " ");
  const contains = (value, wanted) => searchable(value).includes(searchable(wanted));

  const haystack = [song?.title, song?.name, song?.artist, song?.albumArtist, song?.album, song?.genre, song?.year].filter(Boolean).join(" ");
  if (freeText && !searchable(freeText).split(/\s+/).filter(Boolean).every(term => contains(haystack, term))) return false;
  return filters.every(({field, value}) => {
    if (!value) return true;
    if (field === "artist") return getSongArtists(song).some(artist => contains(artist, value));
    if (field === "album") return contains(song?.album, value);
    if (field === "genre") return contains(song?.genre, value);
    if (field === "track") return contains(song?.title || song?.name, value);
    if (field === "year") {
      const range = value.match(/^(\d{4})-(\d{4})$/);
      const year = Number(String(song?.year || "").match(/\d{4}/)?.[0]);
      return range ? year >= Number(range[1]) && year <= Number(range[2]) : year === Number(value);
    }
    return true;
  });
}

export function buildPersonalizedMix(songs = [], events = [], favoriteIds = [], limit = 30) {
  const songMap = new Map(songs.map(song => [String(song.id), song]));
  const artistCounts = new Map();
  const genreCounts = new Map();
  const playCounts = new Map();
  for (const event of events) {
    const song = songMap.get(String(event.songId));
    if (!song) continue;
    playCounts.set(String(song.id), (playCounts.get(String(song.id)) || 0) + 1);
    for (const artist of getSongArtists(song)) artistCounts.set(normalizeLibraryName(artist), (artistCounts.get(normalizeLibraryName(artist)) || 0) + 1);
    if (song.genre) genreCounts.set(normalizeLibraryName(song.genre), (genreCounts.get(normalizeLibraryName(song.genre)) || 0) + 1);
  }
  const topArtists = new Map([...artistCounts].sort((a, b) => b[1] - a[1]).slice(0, 5));
  const topGenres = new Map([...genreCounts].sort((a, b) => b[1] - a[1]).slice(0, 5));
  const favorites = new Set(favoriteIds.map(String));
  const recent = new Set(events.slice(-20).map(event => String(event.songId)));
  return songs.map(song => {
    const artistScore = getSongArtists(song).reduce((sum, artist) => sum + (topArtists.get(normalizeLibraryName(artist)) || 0), 0);
    const genreScore = topGenres.get(normalizeLibraryName(song.genre)) || 0;
    const plays = playCounts.get(String(song.id)) || 0;
    const score = (favorites.has(String(song.id)) ? 8 : 0) + artistScore * 2 + genreScore * 2 + Math.log1p(plays) - (recent.has(String(song.id)) ? 2 : 0);
    return {song, score};
  }).sort((a, b) => b.score - a.score || (b.song.addedAt || 0) - (a.song.addedAt || 0))
    .slice(0, Math.max(0, limit)).map(item => item.song);
}

export function buildArtistGroups(songs = []) {
  const groups = new Map();
  for (const song of songs) {
    const names = getSongArtists(song);
    for (const name of names.length ? names : [UNKNOWN_ARTIST]) {
      const key = normalizeLibraryName(name);
      if (!groups.has(key)) groups.set(key, {key, name, songs: []});
      const group = groups.get(key);
      group.songs.push(song);
      if (group.name === UNKNOWN_ARTIST && name !== UNKNOWN_ARTIST) group.name = name;
    }
  }
  return [...groups.values()].sort((a, b) => a.name.localeCompare(b.name, "de", {sensitivity: "base"}));
}

export function sortAlbumSongs(songs = []) {
  const trackNumber = song => {
    const match = String(song.track || "").match(/\d+/);
    return match ? Number(match[0]) : null;
  };
  return [...songs].sort((a, b) => {
    const aTrack = trackNumber(a);
    const bTrack = trackNumber(b);
    if (aTrack != null && bTrack != null && aTrack !== bTrack) return aTrack - bTrack;
    if (aTrack != null && bTrack == null) return -1;
    if (aTrack == null && bTrack != null) return 1;
    return String(a.title || a.name).localeCompare(String(b.title || b.name), "de", {sensitivity: "base"});
  });
}

export function buildAlbumGroups(songs = []) {
  const groups = new Map();
  for (const song of songs) {
    const name = String(song.album || "").trim();
    if (!name || /^unbekanntes album$/i.test(name)) continue;
    const artist = String(song.albumArtist || song.artist || "").trim() || UNKNOWN_ARTIST;
    const key = `${normalizeLibraryName(artist)}\u0000${normalizeLibraryName(name)}`;
    if (!groups.has(key)) groups.set(key, {key, name, artist, year: song.year || "", cover: song.cover || null, songs: []});
    const group = groups.get(key);
    group.songs.push(song);
    if (!group.cover && song.cover) group.cover = song.cover;
    if (!group.year && song.year) group.year = song.year;
  }
  return [...groups.values()].map(group => ({...group, songs: sortAlbumSongs(group.songs)}))
    .sort((a, b) => a.name.localeCompare(b.name, "de", {sensitivity: "base"}) || a.artist.localeCompare(b.artist, "de", {sensitivity: "base"}));
}

export function getTopPlayed(events = [], songs = [], limit = 20) {
  const songMap = new Map(songs.map(song => [String(song.id), song]));
  const counts = new Map();
  for (const event of events) counts.set(String(event.songId), (counts.get(String(event.songId)) || 0) + 1);
  return [...counts].map(([id, count]) => ({song: songMap.get(id), count}))
    .filter(item => item.song)
    .sort((a, b) => b.count - a.count || String(a.song.title || a.song.name).localeCompare(String(b.song.title || b.song.name), "de", {sensitivity: "base"}))
    .slice(0, limit);
}

export function getRecentlyPlayed(events = [], songs = [], limit = 12) {
  const songMap = new Map(songs.map(song => [String(song.id), song]));
  const seen = new Set();
  const result = [];
  for (const event of [...events].sort((a, b) => b.playedAt - a.playedAt)) {
    const id = String(event.songId);
    if (seen.has(id) || !songMap.has(id)) continue;
    seen.add(id);
    result.push({song: songMap.get(id), playedAt: event.playedAt});
    if (result.length >= limit) break;
  }
  return result;
}
