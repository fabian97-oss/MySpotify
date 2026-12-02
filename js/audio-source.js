const MIME_BY_EXTENSION = {
  mp3: "audio/mpeg",
  m4a: "audio/mp4",
  mp4: "audio/mp4",
  aac: "audio/aac",
  wav: "audio/wav",
  wave: "audio/wav",
  ogg: "audio/ogg",
  oga: "audio/ogg",
  opus: "audio/ogg",
  flac: "audio/flac",
  aif: "audio/aiff",
  aiff: "audio/aiff",
  aifc: "audio/aiff",
  wma: "audio/x-ms-wma"
};

const GENERIC_MIME_TYPES = new Set(["", "application/octet-stream", "binary/octet-stream"]);

export function inferAudioMimeType(name, declaredType = "") {
  const declared = String(declaredType || "").split(";")[0].trim().toLowerCase();
  if (!GENERIC_MIME_TYPES.has(declared) && declared.startsWith("audio/")) return declared;
  const extension = String(name || "").match(/\.([a-z0-9]+)$/i)?.[1]?.toLowerCase();
  return MIME_BY_EXTENSION[extension] || declared || "application/octet-stream";
}

export function makePlayableAudioFile(file, fallbackName = "", fallbackLastModified = 0) {
  if (!file || typeof file.slice !== "function") return file;
  const name = file.name || fallbackName || "MySpotify-Audio";
  const type = inferAudioMimeType(name, file.type);
  if (file.type === type && file.name) return file;
  try {
    return new File([file], name, {type, lastModified: file.lastModified || fallbackLastModified || Date.now()});
  } catch {
    return file;
  }
}

export function playbackErrorMessage(audioError, file) {
  const audioFile = file?.file && typeof file.file.slice === "function" ? file.file : file;
  const fileName = file?.fileName || audioFile?.name || "";
  if (audioError?.code === 4) {
    const mime = inferAudioMimeType(fileName, audioFile?.type);
    return `Dieses Audioformat (${mime}) kann dieser Browser nicht abspielen. Die Datei bleibt gespeichert; öffne MySpotify in einem Browser mit Formatunterstützung oder wandle die Datei in MP3/AAC um.`;
  }
  if (audioError?.code === 3) return "Die Audiodatei ist beschädigt oder konnte nicht vollständig decodiert werden.";
  if (audioError?.code === 2) return "Die Audiodatei konnte nicht geladen werden. Prüfe den verfügbaren Gerätespeicher und versuche es erneut.";
  return "Die Audiodatei konnte nicht gelesen werden. Prüfe Dateiformat und Datei und importiere sie bei Bedarf erneut.";
}
