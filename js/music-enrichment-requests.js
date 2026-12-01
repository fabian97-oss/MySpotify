const MIN_REQUEST_INTERVAL_MS = 1100;
let lastRequestAt = 0;
let requestQueue = Promise.resolve();

export function fetchMusicMetadataJson(url, {signal} = {}) {
  const request = requestQueue.then(async () => {
    const delay = MIN_REQUEST_INTERVAL_MS - (Date.now() - lastRequestAt);
    if (lastRequestAt && delay > 0) await new Promise(resolve => setTimeout(resolve, delay));
    lastRequestAt = Date.now();
    const response = await fetch(url, {headers: {Accept: "application/json"}, signal});
    if (!response.ok) {
      const error = new Error(`Metadaten-Abfrage antwortete mit HTTP ${response.status}.`);
      error.status = response.status;
      throw error;
    }
    return response.json();
  });
  requestQueue = request.catch(() => {});
  return request;
}
