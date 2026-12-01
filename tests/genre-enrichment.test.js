import test from "node:test";
import assert from "node:assert/strict";
import {lookupMusicBrainzGenre, createGenreEnricher} from "../js/genre-enrichment.js";

test("MusicBrainz genre lookup accepts only an exact title and artist match", async () => {
  const originalFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async url => {
    calls.push(String(url));
    return calls.length === 1
      ? Response.json({recordings: [
        {id: "wrong", score: 100, title: "Song", "artist-credit": [{name: "Other"}]},
        {id: "right", score: 96, title: "Song", "artist-credit": [{name: "Artist"}]}
      ]})
      : Response.json({id: "right", genres: [{name: "Synth-pop", count: 8}]});
  };
  try {
    const result = await lookupMusicBrainzGenre({title: "Song", artist: "Artist - Topic"});
    assert.deepEqual(result, {genre: "Synth-pop", matched: true});
    assert.equal(calls.length, 2);
    assert.match(calls[0], /recording/);
  } finally { globalThis.fetch = originalFetch; }
});

test("Genre enrichment queues work in the background and preserves existing genres", async () => {
  const songs = [
    {id: 1, title: "Missing genre", artist: "Artist", file: {}},
    {id: 2, title: "Already tagged", artist: "Artist", genre: "Jazz", file: {}}
  ];
  const saved = [];
  let releaseLookup;
  const lookup = () => new Promise(resolve => { releaseLookup = resolve; });
  const service = createGenreEnricher({
    getSongs: async () => songs,
    saveSong: async song => saved.push({...song}),
    lookup,
    now: () => 10_000,
    wait: async () => {}
  });

  const task = service.enqueue([1, 2]);
  assert.equal(service.isRunning(), true);
  await new Promise(resolve => setImmediate(resolve));
  releaseLookup({genre: "Synth-pop", matched: true});
  const result = await task;
  assert.deepEqual(result, {checked: 1, updated: 1});
  assert.equal(saved[0].genre, "Synth-pop");
  assert.equal(songs[1].genre, "Jazz");
});
