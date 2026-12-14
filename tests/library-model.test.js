import test from "node:test";
import assert from "node:assert/strict";
import {buildAlbumGroups, buildArtistGroups, getRecentlyPlayed, getTopPlayed, sortAlbumSongs} from "../js/library-model.js";

test("Künstlergruppen normalisieren Großschreibung und Leerraum, Anzeige behält Originalschreibweise", () => {
  const groups = buildArtistGroups([{id: 1, artist: "  souly  "}, {id: 2, artist: "Souly"}, {id: 3}]);
  assert.equal(groups.find(group => group.name.toLowerCase() === "souly").songs.length, 2);
  assert.ok(groups.some(group => group.name === "Unbekannter Interpret"));
});

test("Kollaborationen erscheinen als einzelne Künstler, und jeder Künstler findet den gemeinsamen Song", () => {
  const song = {id: 4, artist: "01099; 01099, Paul, $OHO BANI; $OHO BANI"};
  const groups = buildArtistGroups([song]);
  assert.equal(groups.length, 3);
  assert.ok(["01099", "Paul", "$OHO BANI"].every(name => groups.some(group => group.name === name)));
  assert.ok(groups.every(group => group.songs.length === 1 && group.songs[0].id === 4));
});

test("gleichnamige Alben verschiedener Künstler bleiben getrennt; leere Alben werden ausgelassen", () => {
  const groups = buildAlbumGroups([
    {id: 1, artist: "A", album: "Greatest Hits", track: "2"},
    {id: 2, artist: "A", album: "Greatest Hits", track: "1"},
    {id: 3, artist: "B", album: "Greatest Hits"},
    {id: 4, artist: "B", album: "Unbekanntes Album"}
  ]);
  assert.equal(groups.length, 2);
  assert.deepEqual(groups.find(group => group.artist === "A").songs.map(song => song.id), [2, 1]);
});

test("Albumtrackliste sortiert echte Tracknummern vor dem Titelfallback", () => {
  assert.deepEqual(sortAlbumSongs([{id: "z", name: "Z"}, {id: 3, track: "3/9"}, {id: 1, track: "1"}]).map(song => song.id), [1, 3, "z"]);
});

test("zuletzt gehört und meistgespielt werden korrekt aggregiert", () => {
  const songs = [{id: 1, name: "One"}, {id: 2, name: "Two"}];
  const events = [{songId: 1, playedAt: 1, listenedSeconds: 30}, {songId: 2, playedAt: 2, listenedSeconds: 30}, {songId: 1, playedAt: 3, listenedSeconds: 31}];
  assert.equal(getTopPlayed(events, songs, 1)[0].song.id, 1);
  assert.deepEqual(getRecentlyPlayed(events, songs).map(entry => entry.song.id), [1, 2]);
});
