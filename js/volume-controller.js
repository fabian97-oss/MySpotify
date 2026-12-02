export function clampVolume(value) {
  const volume = Number(value);
  return Number.isFinite(volume) ? Math.min(1, Math.max(0, volume)) : 0.7;
}

export function createVolumeController(audio, AudioContextClass = globalThis.AudioContext || globalThis.webkitAudioContext) {
  let context = null;
  let gain = null;
  let mode = "media-element";

  const resume = () => {
    if (!context || context.state === "running") return Promise.resolve(true);
    try { return context.resume().then(() => true, () => false); }
    catch { return Promise.resolve(false); }
  };

  function enableWebAudio() {
    if (gain) return true;
    if (typeof AudioContextClass !== "function") return false;
    try {
      context = new AudioContextClass();
      const source = context.createMediaElementSource(audio);
      gain = context.createGain();
      source.connect(gain);
      gain.connect(context.destination);
      mode = "web-audio";
      audio.volume = 1;
      return true;
    } catch {
      try { void context?.close?.(); } catch {}
      context = null;
      gain = null;
      return false;
    }
  }

  function setVolume(value) {
    const volume = clampVolume(value);
    if (gain) {
      gain.gain.value = volume;
      return {volume, mode};
    }

    try { audio.volume = volume; } catch {}
    if (Number.isFinite(audio.volume) && Math.abs(audio.volume - volume) < 0.015) {
      return {volume, mode};
    }

    if (enableWebAudio()) {
      gain.gain.value = volume;
      void resume();
      return {volume, mode};
    }
    mode = "system";
    return {volume, mode};
  }

  return {setVolume, resume, getMode: () => mode};
}
