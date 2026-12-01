import test from "node:test";
import assert from "node:assert/strict";
import {lookupMusicBrainzGenre, createGenreEnricher, needsGenreLookup} from "../js/genre-enrichment.js";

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
    {id: 2, title: "Already tagged", artist: "Artist", genre: "Jazz", file: {}},
    {id: 3, title: "Platform label", artist: "Artist", genre: "Music", file: {}}
  ];
  const saved = [];
  let releaseLookup;
  const lookup = song => new Promise(resolve => { releaseLookup = () => resolve({genre: song.id === 3 ? "Electronic" : "Synth-pop", matched: true}); });
  const service = createGenreEnricher({
    getSongs: async () => songs,
    saveSong: async song => saved.push({...song}),
    lookup,
    now: () => 10_000,
    wait: async () => {}
  });

  assert.equal(needsGenreLookup("Music"), true);
  assert.equal(needsGenreLookup("Jazz"), false);
  const task = service.enqueue([1, 2, 3]);
  assert.equal(service.isRunning(), true);
  await new Promise(resolve => setImmediate(resolve));
  releaseLookup({genre: "Synth-pop", matched: true});
  await new Promise(resolve => setImmediate(resolve));
  releaseLookup({genre: "Electronic", matched: true});
  const result = await task;
  assert.deepEqual(result, {checked: 2, updated: 2});
  assert.equal(saved[0].genre, "Synth-pop");
  assert.equal(saved[1].genre, "Electronic");
  assert.equal(songs[1].genre, "Jazz");
});
