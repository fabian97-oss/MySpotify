const EXTENSION_RE = /\.([a-z0-9]+)$/i;

function text(bytes) {
  return new TextDecoder("utf-8", {fatal: false}).decode(bytes).replace(/\0/g, "").trim();
}

function decodeSynchsafe(bytes) {
  return ((bytes[0] & 0x7f) << 21) | ((bytes[1] & 0x7f) << 14) | ((bytes[2] & 0x7f) << 7) | (bytes[3] & 0x7f);
}

function decodeFrameValue(bytes) {
  const encoding = bytes[0];
  const payload = bytes.subarray(1);
  if (encoding === 1 || encoding === 2) {
    const little = encoding === 1;
    const start = encoding === 1 && payload[0] === 0xff && payload[1] === 0xfe ? 2 : encoding === 1 && payload[0] === 0xfe && payload[1] === 0xff ? 2 : 0;
    let value = "";
    for (let i = start; i + 1 < payload.length; i += 2) {
      const code = little ? payload[i] | payload[i + 1] << 8 : payload[i] << 8 | payload[i + 1];
      if (!code) break;
      value += String.fromCodePoint(code);
    }
    return value.trim();
  }
  return text(payload);
}

function parsePicture(bytes) {
  const encoding = bytes[0];
  let offset = 1;
  const mimeEnd = bytes.indexOf(0, offset);
  const mime = text(bytes.subarray(offset, mimeEnd < 0 ? offset : mimeEnd)) || "image/jpeg";
  offset = (mimeEnd < 0 ? offset : mimeEnd + 1) + 1;
  offset += encoding === 1 || encoding === 2 ? 4 : 1;
  while (offset < bytes.length && bytes[offset]) offset += encoding === 1 || encoding === 2 ? 2 : 1;
  offset += encoding === 1 || encoding === 2 ? 2 : 1;
  return {mime: mime === "image/jpg" ? "image/jpeg" : mime, bytes: bytes.subarray(offset)};
}

export function filenameFallback(name = "") {
  const base = String(name).replace(EXTENSION_RE, "").trim();
  const match = base.match(/^\s*(?:\d{1,3}[ ._-]+)?(.+?)\s+-\s+(.+)\s*$/);
  return (match ? match[2].trim() : base.replace(/[._-]+/g, " ").trim()) || "Unbekannter Titel";
}

export function cleanArtistName(name = "") {
  return String(name).replace(/\s+-\s+Topic\s*$/i, "").trim();
}

export function needsAudioMetadataBackfill(song, hasStoredCover, scanVersion) {
  return Boolean(song?.file && (
    song.id3ScanVersion !== scanVersion || (!hasStoredCover && !song.embeddedCoverScanned)
  ));
}

function filenameArtist(name = "") {
  const base = String(name).replace(EXTENSION_RE, "").trim();
  return base.match(/^\s*(?:\d{1,3}[ ._-]+)?(.+?)\s+-\s+(.+)\s*$/)?.[1]?.trim()
    || base.match(/^(.+?)[-_]\d{1,3}[-_].+$/)?.[1]?.replace(/[._]+/g, " ").trim()
    || "Unbekannter Interpret";
}

function fallbackMetadata(file) {
  return {title: filenameFallback(file?.name), artist: cleanArtistName(filenameArtist(file?.name)), album: "Unbekanntes Album", genre: "", track: "", year: "", cover: null};
}

async function readAudioMetadataUnchecked(file) {
  const fallback = fallbackMetadata(file);
  if (!file?.slice) return {...fallback, id3Fields: []};
  const head = new Uint8Array(await file.slice(0, Math.min(file.size || 0, 16 * 1024 * 1024)).arrayBuffer());
  if (head[0] !== 0x49 || head[1] !== 0x44 || head[2] !== 0x33) return {...fallback, id3Fields: []};
  const version = head[3];
  const tagSize = version === 4 ? decodeSynchsafe(head.subarray(6, 10)) : ((head[6] << 24) | (head[7] << 16) | (head[8] << 8) | head[9]) >>> 0;
  const end = Math.min(head.length, 10 + tagSize);
  const result = {...fallback};
  const id3Fields = new Set();
  for (let offset = 10; offset + 10 <= end;) {
    const id = new TextDecoder().decode(head.subarray(offset, offset + 4));
    if (!/^[A-Z0-9]{4}$/.test(id)) break;
    const size = version === 4 ? decodeSynchsafe(head.subarray(offset + 4, offset + 8)) : ((head[offset + 4] << 24) | (head[offset + 5] << 16) | (head[offset + 6] << 8) | head[offset + 7]) >>> 0;
    if (!size) break;
    const payload = head.subarray(offset + 10, Math.min(end, offset + 10 + size));
    const map = {TIT2: "title", TPE1: "artist", TPE2: "albumArtist", TALB: "album", TCON: "genre", TRCK: "track", TYER: "year", TDRC: "year"};
    if (map[id]) {
      const value = decodeFrameValue(payload);
      if (value) {
        result[map[id]] = map[id] === "artist" ? cleanArtistName(value) : value;
        id3Fields.add(map[id]);
      }
    }
    if (id === "APIC") result.cover = parsePicture(payload);
    offset += 10 + size;
  }
  return {...result, id3Fields: [...id3Fields]};
}

export async function readAudioMetadata(file) {
  try {
    return await readAudioMetadataUnchecked(file);
  } catch (error) {
    // ID3-Parsing ist Zusatzinformation. Ein Tag-Lesefehler darf den Import der
    // eigentlichen Audiodatei nicht verhindern.
    return {...fallbackMetadata(file), id3Fields: [], metadataReadError: error?.message || String(error)};
  }
}

export async function coverToDataUrl(cover) {
  if (!cover?.bytes?.length) return null;
  try {
    const bitmap = await createImageBitmap(new Blob([cover.bytes], {type: cover.mime}));
    try {
      const scale = Math.min(1, 600 / Math.max(bitmap.width, bitmap.height));
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.round(bitmap.width * scale));
      canvas.height = Math.max(1, Math.round(bitmap.height * scale));
      canvas.getContext("2d").drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      return canvas.toDataURL("image/jpeg", 0.82);
    } finally { bitmap.close?.(); }
  } catch {
    let binary = "";
    for (let i = 0; i < cover.bytes.length; i += 0x8000) binary += String.fromCharCode(...cover.bytes.subarray(i, i + 0x8000));
    return `data:${cover.mime};base64,${btoa(binary)}`;
  }
}
