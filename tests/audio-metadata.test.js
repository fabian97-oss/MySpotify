import test from "node:test";
import assert from "node:assert/strict";
import {filenameFallback, readAudioMetadata, cleanArtistName, needsAudioMetadataBackfill} from "../js/audio-metadata.js";

test("fehlende ID3-Metadaten fallen sinnvoll auf den Dateinamen zurück", async () => {
  const file = new File([new Uint8Array([0, 1, 2])], "The_Beatles-01-Help.mp3", {type: "audio/mpeg"});
  const metadata = await readAudioMetadata(file);
  assert.equal(filenameFallback(file.name), "The Beatles 01 Help");
  assert.equal(metadata.artist, "The Beatles");
  assert.equal(metadata.title, "The Beatles 01 Help");
  assert.equal(metadata.cover, null);
});

test("YouTube-Topic-Suffix wird aus dem Interpret entfernt", () => {
  assert.equal(cleanArtistName("Gustav - Topic"), "Gustav");
  assert.equal(cleanArtistName("Peter Fox"), "Peter Fox");
  assert.equal(cleanArtistName("01099; 01099, Paul, $OHO BANI; $OHO BANI"), "01099, Paul, $OHO BANI");
});

test("ID3-Nachscan läuft nach erfolgreichem Scan nicht bei jedem App-Start erneut", () => {
  const songWithoutTrackAndYear = {file: new Blob(["audio"]), id3ScanVersion: 2, artistNormalizationVersion: 1, embeddedCoverScanned: true};
  assert.equal(needsAudioMetadataBackfill(songWithoutTrackAndYear, false, 2), false);
  assert.equal(needsAudioMetadataBackfill({...songWithoutTrackAndYear, id3ScanVersion: 1}, false, 2), true);
  assert.equal(needsAudioMetadataBackfill({...songWithoutTrackAndYear, embeddedCoverScanned: false}, false, 2), true);
  assert.equal(needsAudioMetadataBackfill({...songWithoutTrackAndYear, embeddedCoverScanned: false}, true, 2), false);
});

test("M4A-Atome lesen Titel, Künstlerliste, Album, Genre, Track und Jahr korrekt", async () => {
  const atom = (type, payload) => {
    const bytes = typeof type === "string" ? new TextEncoder().encode(type) : type;
    const result = new Uint8Array(8 + payload.length);
    new DataView(result.buffer).setUint32(0, result.length, false);
    result.set(bytes, 4);
    result.set(payload, 8);
    return result;
  };
  const data = value => atom("data", new Uint8Array([0, 0, 0, 1, 0, 0, 0, 0, ...value]));
  const textItem = (type, value) => atom(type, data(new TextEncoder().encode(value)));
  const item = (type, value) => atom(type, data(value));
  const concat = (...parts) => {
    const result = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
    let offset = 0;
    for (const part of parts) { result.set(part, offset); offset += part.length; }
    return result;
  };
  const ilst = atom("ilst", concat(
    textItem(new Uint8Array([0xa9, 0x6e, 0x61, 0x6d]), "Frisch"),
    textItem(new Uint8Array([0xa9, 0x41, 0x52, 0x54]), "Souly; Souly, Feature Artist"),
    textItem("aART", "Souly"),
    textItem(new Uint8Array([0xa9, 0x61, 0x6c, 0x62]), "Album"),
    textItem(new Uint8Array([0xa9, 0x67, 0x65, 0x6e]), "Rap"),
    textItem(new Uint8Array([0xa9, 0x64, 0x61, 0x79]), "2024-01-01"),
    item("trkn", new Uint8Array([0, 0, 0, 7, 0, 12, 0, 0]))
  ));
  const meta = atom("meta", concat(new Uint8Array([0, 0, 0, 0]), ilst));
  const udta = atom("udta", meta);
  const moov = atom("moov", udta);
  const file = new File([atom("ftyp", new Uint8Array()), moov], "Frisch.m4a", {type: "audio/mp4"});

  const metadata = await readAudioMetadata(file);
  assert.equal(metadata.title, "Frisch");
  assert.equal(metadata.artist, "Souly, Feature Artist");
  assert.equal(metadata.albumArtist, "Souly");
  assert.equal(metadata.album, "Album");
  assert.equal(metadata.genre, "Rap");
  assert.equal(metadata.track, "7");
  assert.equal(metadata.year, "2024");
  assert.ok(metadata.metadataFields.includes("title"));
});

test("ID3-TIT2 und TPE1 werden ohne vollständiges Audio-Laden gelesen", async () => {
  const frame = (id, value) => {
    const bytes = new TextEncoder().encode(value);
    return new Uint8Array([...new TextEncoder().encode(id), 0, 0, 0, bytes.length + 1, 0, 0, 0, ...bytes]);
  };
  const frames = new Uint8Array([...frame("TIT2", "Titel"), ...frame("TPE1", "Interpret"), ...frame("TPE2", "Album Interpret")]);
  const header = new Uint8Array([0x49, 0x44, 0x33, 3, 0, 0, 0, 0, 0, frames.length]);
  const metadata = await readAudioMetadata(new File([header, frames, new Uint8Array(20_000_000)], "fallback.mp3"));
  assert.equal(metadata.title, "Titel");
  assert.equal(metadata.artist, "Interpret");
  assert.equal(metadata.albumArtist, "Album Interpret");
  assert.deepEqual(metadata.id3Fields, ["title", "artist", "albumArtist"]);
});

test("nicht lesbare ID3-Daten verhindern den Audioimport nicht", async () => {
  const file = {name: "Interpret - Titel.mp3", slice: () => ({arrayBuffer: async () => { throw new Error("Blob-Lesefehler"); }})};
  const metadata = await readAudioMetadata(file);
  assert.equal(metadata.title, "Titel");
  assert.equal(metadata.artist, "Interpret");
  assert.match(metadata.metadataReadError, /Blob-Lesefehler/);
});
