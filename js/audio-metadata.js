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
  return String(name).replace(EXTENSION_RE, "").replace(/[._-]+/g, " ").trim() || "Unbekannter Titel";
}

export async function readAudioMetadata(file) {
  const fallback = {title: filenameFallback(file?.name), artist: "Unbekannter Interpret", album: "Unbekanntes Album", genre: "", track: "", year: "", cover: null};
  if (!file?.slice) return fallback;
  const head = new Uint8Array(await file.slice(0, Math.min(file.size || 0, 16 * 1024 * 1024)).arrayBuffer());
  if (head[0] !== 0x49 || head[1] !== 0x44 || head[2] !== 0x33) return fallback;
  const version = head[3];
  const tagSize = version === 4 ? decodeSynchsafe(head.subarray(6, 10)) : ((head[6] << 24) | (head[7] << 16) | (head[8] << 8) | head[9]) >>> 0;
  const end = Math.min(head.length, 10 + tagSize);
  const result = {...fallback};
  for (let offset = 10; offset + 10 <= end;) {
    const id = new TextDecoder().decode(head.subarray(offset, offset + 4));
    if (!/^[A-Z0-9]{4}$/.test(id)) break;
    const size = version === 4 ? decodeSynchsafe(head.subarray(offset + 4, offset + 8)) : ((head[offset + 4] << 24) | (head[offset + 5] << 16) | (head[offset + 6] << 8) | head[offset + 7]) >>> 0;
    if (!size) break;
    const payload = head.subarray(offset + 10, Math.min(end, offset + 10 + size));
    const map = {TIT2: "title", TPE1: "artist", TALB: "album", TCON: "genre", TRCK: "track", TYER: "year", TDRC: "year"};
    if (map[id]) result[map[id]] = decodeFrameValue(payload) || result[map[id]];
    if (id === "APIC") result.cover = parsePicture(payload);
    offset += 10 + size;
  }
  return result;
}

export function coverToDataUrl(cover) {
  if (!cover?.bytes?.length) return null;
  let binary = "";
  for (let i = 0; i < cover.bytes.length; i += 1) binary += String.fromCharCode(cover.bytes[i]);
  return `data:${cover.mime};base64,${btoa(binary)}`;
}
