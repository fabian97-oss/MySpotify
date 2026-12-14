const EXTENSION_RE = /\.([a-z0-9]+)$/i;
export const AUDIO_METADATA_SCAN_VERSION = 2;
export const ARTIST_NORMALIZATION_VERSION = 1;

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

export function splitArtistNames(name = "") {
  const seen = new Set();
  return String(name)
    .replace(/\u0000/g, ",")
    .split(/[;,]+/)
    .map(artist => artist.replace(/\s+-\s+Topic\s*$/i, "").replace(/\s+/g, " ").trim())
    .filter(artist => {
      const key = artist.normalize("NFKC").toLocaleLowerCase("de-DE");
      if (!artist || seen.has(key)) return false;
      seen.add(key);
      return true;
    });
}

export function cleanArtistName(name = "") {
  return splitArtistNames(name).join(", ");
}

export function needsAudioMetadataBackfill(song, hasStoredCover, scanVersion) {
  return Boolean(song && (
    song.artistNormalizationVersion !== ARTIST_NORMALIZATION_VERSION
    || (song.file && (song.id3ScanVersion !== scanVersion || (!hasStoredCover && !song.embeddedCoverScanned)))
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

const atomTypeDecoder = new TextDecoder("latin1");

async function readAtomHeader(file, offset, parentEnd) {
  if (offset + 8 > parentEnd) return null;
  const bytes = new Uint8Array(await file.slice(offset, offset + 16).arrayBuffer());
  if (bytes.length < 8) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const size32 = view.getUint32(0, false);
  const type = atomTypeDecoder.decode(bytes.subarray(4, 8));
  let headerSize = 8;
  let size;
  if (size32 === 1) {
    if (bytes.length < 16) return null;
    const extendedSize = view.getBigUint64(8, false);
    if (extendedSize > BigInt(Number.MAX_SAFE_INTEGER)) return null;
    size = Number(extendedSize);
    headerSize = 16;
  } else {
    size = size32 === 0 ? parentEnd - offset : size32;
  }
  if (size < headerSize || offset + size > parentEnd) return null;
  return {type, start: offset, contentStart: offset + headerSize, end: offset + size};
}

async function readChildAtoms(file, parent, {skipMetaHeader = false} = {}) {
  const atoms = [];
  let offset = parent.contentStart + (skipMetaHeader ? 4 : 0);
  let guard = 0;
  while (offset + 8 <= parent.end && guard++ < 10_000) {
    const atom = await readAtomHeader(file, offset, parent.end);
    if (!atom) break;
    atoms.push(atom);
    offset = atom.end;
  }
  return atoms;
}

async function findMetadataList(file, parent, depth = 0) {
  if (depth > 4) return null;
  const children = await readChildAtoms(file, parent, {skipMetaHeader: parent.type === "meta"});
  for (const child of children) {
    if (child.type === "ilst") return child;
    if (["moov", "udta", "meta"].includes(child.type)) {
      const found = await findMetadataList(file, child, depth + 1);
      if (found) return found;
    }
  }
  return null;
}

async function readM4AMetadata(file, fallback) {
  let moov = null;
  const fileEnd = Number(file.size) || 0;
  for (let offset = 0, guard = 0; offset + 8 <= fileEnd && guard++ < 10_000;) {
    const atom = await readAtomHeader(file, offset, fileEnd);
    if (!atom) break;
    if (atom.type === "moov") { moov = atom; break; }
    offset = atom.end;
  }
  if (!moov) return null;

  const ilst = await findMetadataList(file, moov);
  if (!ilst) return null;
  const result = {...fallback, id3Fields: [], metadataFields: []};
  const fields = new Set();
  const items = await readChildAtoms(file, ilst);
  for (const item of items) {
    const dataAtom = (await readChildAtoms(file, item)).find(atom => atom.type === "data");
    if (!dataAtom || dataAtom.contentStart + 8 > dataAtom.end) continue;
    const header = new Uint8Array(await file.slice(dataAtom.contentStart, dataAtom.contentStart + 8).arrayBuffer());
    if (header.length < 8) continue;
    const dataType = new DataView(header.buffer, header.byteOffset, header.byteLength).getUint32(0, false);
    const valueStart = dataAtom.contentStart + 8;
    const valueLength = dataAtom.end - valueStart;

    if (item.type === "trkn" && valueLength >= 6) {
      const value = new Uint8Array(await file.slice(valueStart, valueStart + Math.min(valueLength, 8)).arrayBuffer());
      const track = value.length >= 4 ? new DataView(value.buffer, value.byteOffset, value.byteLength).getUint16(2, false) : 0;
      if (track) { result.track = String(track); fields.add("track"); }
      continue;
    }

    if (item.type === "covr") {
      if (valueLength > 0 && valueLength <= 8 * 1024 * 1024) {
        const bytes = new Uint8Array(await file.slice(valueStart, dataAtom.end).arrayBuffer());
        const mime = dataType === 14 ? "image/png" : dataType === 27 ? "image/bmp" : "image/jpeg";
        result.cover = {mime, bytes};
        fields.add("cover");
      }
      continue;
    }

    const field = ({"©nam": "title", "©ART": "artist", aART: "albumArtist", "©alb": "album", "©gen": "genre", "©day": "year"})[item.type];
    if (!field || valueLength <= 0 || valueLength > 1024 * 1024) continue;
    const valueBytes = new Uint8Array(await file.slice(valueStart, dataAtom.end).arrayBuffer());
    const value = new TextDecoder("utf-8", {fatal: false}).decode(valueBytes).replace(/[\0\uFEFF]/g, "").trim();
    if (!value) continue;
    result[field] = field === "artist" || field === "albumArtist" ? cleanArtistName(value) : field === "year" ? value.match(/\d{4}/)?.[0] || value : value;
    fields.add(field);
  }
  result.metadataFields = [...fields];
  return result;
}

async function readAudioMetadataUnchecked(file) {
  const fallback = fallbackMetadata(file);
  if (!file?.slice) return {...fallback, id3Fields: []};
  if (/\.m4a$/i.test(file.name || "") || /^audio\/(?:mp4|x-m4a)$/i.test(file.type || "")) {
    const m4a = await readM4AMetadata(file, fallback);
    if (m4a?.metadataFields.length) return m4a;
  }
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
