import test from "node:test";
import assert from "node:assert/strict";
import {prepareSongForStorage} from "../js/database.js";

test("Audiodateien werden als Blob plus separatem Dateinamen für IndexedDB vorbereitet", async () => {
  const original = new File([new Uint8Array([0, 1, 2, 255])], "Original.mp3", {type: "audio/mpeg", lastModified: 123});
  const song = {name: "Anzeigetitel", file: original};
  const stored = prepareSongForStorage(song);

  assert.ok(stored.file instanceof Blob);
  assert.equal(stored.file instanceof File, false);
  assert.equal(stored.file.size, original.size);
  assert.equal(stored.file.type, "audio/mpeg");
  assert.equal(stored.fileName, "Original.mp3");
  assert.equal(stored.audioSizeBytes, original.size);
  assert.equal(stored.audioLastModified, 123);
  assert.deepEqual(new Uint8Array(await stored.file.arrayBuffer()), new Uint8Array([0, 1, 2, 255]));
  assert.equal(song.file, original, "Quelldatensatz und Dateiobjekt bleiben unverändert");
});

test("beim Speichern bleibt ein vorhandener Originaldateiname erhalten", () => {
  const song = {
    fileName: "MeinOriginal.m4a",
    file: new File([new Uint8Array([1, 2])], "temp.bin", {type: "application/octet-stream"})
  };
  const stored = prepareSongForStorage(song);
  assert.equal(stored.fileName, "MeinOriginal.m4a");
  assert.equal(stored.audioSizeBytes, 2);
});

test("Audiodaten bleiben bei Serialisierung und erneutem Laden vollständig", async () => {
  const bytes = Uint8Array.from({length: 1024}, (_, index) => index % 251);
  const firstLoad = prepareSongForStorage({
    id: 8,
    fileName: "persist.mp3",
    file: new File([bytes], "persist.mp3", {type: "audio/mpeg"})
  });
  const simulatedIndexedDbRead = structuredClone(firstLoad);
  const restored = prepareSongForStorage(simulatedIndexedDbRead);

  assert.equal(restored.file.size, bytes.length);
  assert.equal(restored.audioSizeBytes, bytes.length);
  assert.equal(restored.fileName, "persist.mp3");
  assert.deepEqual(new Uint8Array(await restored.file.arrayBuffer()), bytes);
});
