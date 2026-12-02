import test from "node:test";
import assert from "node:assert/strict";
import {inferAudioMimeType, makePlayableAudioFile, playbackErrorMessage} from "../js/audio-source.js";

test("Audio-MIME wird aus der Dateiendung ergänzt, wenn Browser oder Drive nur octet-stream liefern", () => {
  assert.equal(inferAudioMimeType("lied.mp3", "application/octet-stream"), "audio/mpeg");
  assert.equal(inferAudioMimeType("lied.m4a", ""), "audio/mp4");
  assert.equal(inferAudioMimeType("lied.aac", "application/octet-stream"), "audio/aac");
  assert.equal(inferAudioMimeType("lied.wav", "application/octet-stream"), "audio/wav");
  assert.equal(inferAudioMimeType("lied.ogg", "application/octet-stream"), "audio/ogg");
  assert.equal(inferAudioMimeType("lied.flac", "application/octet-stream"), "audio/flac");
  assert.equal(inferAudioMimeType("lied.mp3", "audio/custom"), "audio/custom");
});

test("Play-Datei erhält bei generischem MIME einen passenden Audio-Typ und Namen", () => {
  const original = new File([new Uint8Array([1, 2, 3])], "song.mp3", {type: "application/octet-stream"});
  const playable = makePlayableAudioFile(original);
  assert.equal(playable.name, "song.mp3");
  assert.equal(playable.type, "audio/mpeg");
  assert.equal(original.type, "application/octet-stream", "Originalobjekt bleibt unverändert");
});

test("Audiofehler erklären nicht unterstützte Formate und beschädigte Dateien getrennt", () => {
  assert.match(playbackErrorMessage({code: 4}, {name: "song.wma"}), /nicht abspielen/);
  assert.match(playbackErrorMessage({code: 3}, {}), /beschädigt/);
});

test("Audiofehler lesen Datei und Dateinamen aus dem Song-Datensatz", () => {
  const storedBlob = new Blob([new Uint8Array([1, 2, 3])], {type: "application/octet-stream"});
  const message = playbackErrorMessage({code: 4}, {name: "Anzeigetitel", fileName: "MeinSong.mp3", file: storedBlob});
  assert.match(message, /audio\/mpeg/);
  assert.doesNotMatch(message, /application\/octet-stream/);
});

test("Audiofehler verwenden den gespeicherten Dateinamen, wenn die Datei keinen Namen mehr hat", () => {
  const message = playbackErrorMessage({code: 4}, {
    fileName: "MeinSong.mp3",
    file: new Blob([new Uint8Array([1])], {type: "application/octet-stream"})
  });
  assert.match(message, /audio\/mpeg/);
});
