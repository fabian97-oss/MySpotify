import test from "node:test";
import assert from "node:assert/strict";
import {createListeningTracker, listenThreshold, normalizePlayHistory} from "../js/playback-history.js";

test("Hörschwelle ist 30 Sekunden beziehungsweise die Hälfte kurzer Songs", () => {
  assert.equal(listenThreshold(180), 30);
  assert.equal(listenThreshold(12), 6);
});

test("Wiedergabe zählt erst nach echter Hörzeit, ignoriert Pause und Seek und zählt pro Session einmal", () => {
  let now = 0;
  const events = [];
  const tracker = createListeningTracker(event => events.push(event), () => now);
  tracker.select(7, 100, 0);
  tracker.setPlaying(true, 0);
  now += 10_000;
  tracker.sample(10, {duration: 100});
  tracker.setPlaying(false, 10);
  now += 60_000;
  tracker.sample(10, {duration: 100});
  tracker.setPlaying(true, 10);
  now += 1_000;
  tracker.sample(90, {duration: 100, seeking: true});
  tracker.setPlaying(true, 90);
  for (let second = 1; second <= 19; second += 1) {
    now += 1_000;
    tracker.sample(90 + second, {duration: 100});
  }
  assert.equal(events.length, 0);
  for (let second = 20; second <= 20; second += 1) {
    now += 1_000;
    tracker.sample(90 + second, {duration: 100});
  }
  assert.equal(events.length, 1);
  assert.equal(events[0].songId, 7);
  tracker.sample(121, {duration: 100});
  assert.equal(events.length, 1);
});

test("kürzerer Song zählt bei 50 Prozent und der Verlauf ist auf 500 Events begrenzt", () => {
  let now = 0;
  const events = [];
  const tracker = createListeningTracker(event => events.push(event), () => now);
  tracker.select(4, 10, 0);
  tracker.setPlaying(true, 0);
  now += 5_000;
  tracker.sample(5, {duration: 10});
  assert.equal(events.length, 1);
  assert.equal(normalizePlayHistory({events: Array.from({length: 600}, (_, index) => ({songId: 1, playedAt: index, listenedSeconds: 30}))}).events.length, 500);
});

test("private Hörsession speichert keine neuen Wiedergaben und lässt sich wieder einschalten", () => {
  let now = 0;
  const events = [];
  const tracker = createListeningTracker(event => events.push(event), () => now);
  tracker.setEnabled(false);
  tracker.select(7, 10, 0);
  tracker.setPlaying(true, 0);
  now += 10_000;
  tracker.sample(10, {duration: 10});
  assert.equal(events.length, 0);
  tracker.setEnabled(true);
  tracker.select(8, 10, 0);
  tracker.setPlaying(true, 0);
  now += 5_000;
  tracker.sample(5, {duration: 10});
  assert.equal(events.length, 1);
});
