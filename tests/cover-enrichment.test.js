import test from "node:test";
import assert from "node:assert/strict";
import {lookupMusicBrainzCover, createCoverEnricher} from "../js/cover-enrichment.js";

test("Cover-Suche akzeptiert nur exakten Titel und Interpret und nutzt ein geprüftes Frontcover", async () => {
  const originalFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async url => {
    calls.push(String(url));
    if (String(url).includes("/recording?")) return Response.json({recordings: [
      {id: "wrong", title: "Frisch", score: 100, "artist-credit": [{name: "Other Artist"}]},
      {id: "right", title: "Frisch", score: 99, "artist-credit": [{name: "Justin Bieber", joinphrase: " feat. "}, {name: "Nicki Minaj", joinphrase: ""}]}
    ]});
    if (String(url).includes("/recording/right?")) return Response.json({releases: [
      {"release-group": {id: "123e4567-e89b-12d3-a456-426614174000"}}
    ]});
    return Response.json({images: [{front: true, image: "https://ia800000.us.archive.org/cover.jpg"}]});
  };
  try {
    const result = await lookupMusicBrainzCover({title: "Frisch", artist: "Justin Bieber & Nicki Minaj"});
    assert.equal(result.cover, "https://ia800000.us.archive.org/cover.jpg");
    assert.equal(result.matched, true);
    assert.equal(calls.length, 3);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("Cover-Suche ignoriert nicht sichere Bild-URLs", async () => {
  const originalFetch = globalThis.fetch;
  let call = 0;
  globalThis.fetch = async () => {
    call += 1;
    if (call === 1) return Response.json({recordings: [
      {id: "right", title: "Frisch", score: 99, "artist-credit": [{name: "Souly"}]}
    ]});
    if (call === 2) return Response.json({releases: [
      {"release-group": {id: "123e4567-e89b-12d3-a456-426614174000"}}
    ]});
    return Response.json({images: [{front: true, image: "https://evil.example/cover.jpg"}]});
  };
  try {
    const result = await lookupMusicBrainzCover({title: "Frisch", artist: "Souly"});
    assert.equal(result.cover, "");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("Cover-Anreicherung läuft für Songs ohne Cover und überschreibt vorhandene Cover nicht", async () => {
  const songs = [
    {id: 1, title: "Song ohne Cover", artist: "Künstler", file: {}},
    {id: 2, title: "Song mit Cover", artist: "Künstler", file: {}}
  ];
  const covers = new Map([[2, "vorhandenes-cover"]]);
  const saved = [];
  const enricher = createCoverEnricher({
    getSongs: async () => songs,
    getCover: song => covers.get(song.id),
    saveCover: async (song, cover) => { saved.push([song.id, cover]); covers.set(song.id, cover); },
    lookup: async song => ({cover: `https://ia800000.us.archive.org/${song.id}.jpg`}),
    now: () => 1000
  });
  const result = await enricher.retryMissing();
  assert.deepEqual(result, {checked: 1, updated: 1});
  assert.deepEqual(saved, [[1, "https://ia800000.us.archive.org/1.jpg"]]);
});
