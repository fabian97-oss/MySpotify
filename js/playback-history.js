export const MAX_PLAY_HISTORY = 500;

export function listenThreshold(duration) {
  if (!Number.isFinite(duration) || duration <= 0) return Infinity;
  return duration < 30 ? duration * 0.5 : 30;
}

export function normalizePlayHistory(value) {
  const events = Array.isArray(value?.events) ? value.events : [];
  const years = value?.years && typeof value.years === "object" && !Array.isArray(value.years) ? value.years : null;
  return {
    events: events.filter(event => event && event.songId != null && Number.isFinite(event.playedAt) && Number.isFinite(event.listenedSeconds)).slice(-MAX_PLAY_HISTORY),
    ...(years ? {years} : {})
  };
}

export function createListeningTracker(onQualified = () => {}, now = () => performance.now(), onProgress = () => {}, wallNow = () => Date.now()) {
  let session = null;
  let enabled = true;

  function makeSessionId() {
    return globalThis.crypto?.randomUUID?.() || `${wallNow()}-${Math.random().toString(16).slice(2)}`;
  }

  function emitProgress(force = false) {
    if (!enabled || !session?.qualified || !session.playedAt) return;
    if (!force && session.listened - session.lastReported < 15) return;
    if (session.listened <= session.lastReported) return;
    session.lastReported = session.listened;
    onProgress({sessionId: session.id, songId: session.songId, playedAt: session.playedAt, listenedSeconds: Math.round(session.listened * 10) / 10});
  }

  function select(songId, duration = 0, currentTime = 0) {
    if (!enabled) return;
    if (session?.songId === songId) {
      session.duration = duration || session.duration;
      return;
    }
    emitProgress(true);
    session = {id: makeSessionId(), songId, duration, listened: 0, qualified: false, playing: false, blocked: false, lastTime: currentTime, lastWall: now(), playedAt: 0, lastReported: 0};
  }

  function setPlaying(playing, currentTime = 0, blocked = false) {
    if (!enabled || !session) return;
    session.playing = Boolean(playing);
    if (session.playing && !session.playedAt) session.playedAt = wallNow();
    session.blocked = Boolean(blocked);
    session.lastTime = currentTime;
    session.lastWall = now();
    if (!session.playing) emitProgress(true);
  }

  function sample(currentTime, {duration, seeking = false, waiting = false} = {}) {
    if (!enabled || !session) return null;
    if (Number.isFinite(duration) && duration > 0) session.duration = duration;
    const wall = now();
    const elapsed = Math.max(0, (wall - session.lastWall) / 1000);
    const delta = currentTime - session.lastTime;
    const canCount = session.playing && !session.blocked && !seeking && !waiting;
    if (canCount && delta > 0 && delta <= Math.max(12, elapsed * 2.5)) session.listened += delta;
    session.lastTime = currentTime;
    session.lastWall = wall;
    if (!session.qualified && session.listened >= listenThreshold(session.duration)) {
      session.qualified = true;
      const event = {sessionId: session.id, songId: session.songId, playedAt: session.playedAt || wallNow(), listenedSeconds: Math.round(session.listened * 10) / 10};
      session.lastReported = session.listened;
      onQualified(event);
      return event;
    }
    emitProgress();
    return null;
  }

  function end(songId) {
    if (session?.songId === songId) {
      emitProgress(true);
      session = null;
    }
  }

  return {
    select,
    setPlaying,
    sample,
    end,
    flush: () => emitProgress(true),
    setEnabled(value) {
      enabled = Boolean(value);
      if (!enabled) session = null;
    },
    getSession: () => session ? {...session} : null
  };
}
