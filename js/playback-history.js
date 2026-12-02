export const MAX_PLAY_HISTORY = 500;

export function listenThreshold(duration) {
  if (!Number.isFinite(duration) || duration <= 0) return Infinity;
  return duration < 30 ? duration * 0.5 : 30;
}

export function normalizePlayHistory(value) {
  const events = Array.isArray(value?.events) ? value.events : [];
  return {events: events.filter(event => event && event.songId != null && Number.isFinite(event.playedAt) && Number.isFinite(event.listenedSeconds)).slice(-MAX_PLAY_HISTORY)};
}

export function createListeningTracker(onQualified = () => {}, now = () => performance.now()) {
  let session = null;

  function select(songId, duration = 0, currentTime = 0) {
    if (session?.songId === songId) {
      session.duration = duration || session.duration;
      return;
    }
    session = {songId, duration, listened: 0, qualified: false, playing: false, blocked: false, lastTime: currentTime, lastWall: now()};
  }

  function setPlaying(playing, currentTime = 0, blocked = false) {
    if (!session) return;
    session.playing = Boolean(playing);
    session.blocked = Boolean(blocked);
    session.lastTime = currentTime;
    session.lastWall = now();
  }

  function sample(currentTime, {duration, seeking = false, waiting = false} = {}) {
    if (!session) return null;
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
      const event = {songId: session.songId, playedAt: Date.now(), listenedSeconds: Math.round(session.listened * 10) / 10};
      onQualified(event);
      return event;
    }
    return null;
  }

  function end(songId) {
    if (session?.songId === songId) session = null;
  }

  return {
    select,
    setPlaying,
    sample,
    end,
    getSession: () => session ? {...session} : null
  };
}
