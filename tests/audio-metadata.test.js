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
});

test("ID3-Nachscan läuft nach erfolgreichem Scan nicht bei jedem App-Start erneut", () => {
  const songWithoutTrackAndYear = {file: new Blob(["audio"]), id3ScanVersion: 1, embeddedCoverScanned: true};
  assert.equal(needsAudioMetadataBackfill(songWithoutTrackAndYear, false, 1), false);
  assert.equal(needsAudioMetadataBackfill({...songWithoutTrackAndYear, id3ScanVersion: 0}, false, 1), true);
  assert.equal(needsAudioMetadataBackfill({...songWithoutTrackAndYear, embeddedCoverScanned: false}, false, 1), true);
  assert.equal(needsAudioMetadataBackfill({...songWithoutTrackAndYear, embeddedCoverScanned: false}, true, 1), false);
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
