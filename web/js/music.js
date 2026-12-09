// Song search (free 30-second previews from Deezer/iTunes, plus full-length songs from Audius)
// and sound files.

async function getJson(path) {
  const response = await fetch(path, { headers: { accept: 'application/json' } });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || 'Song search isn’t available right now.');
  return data;
}

/** @returns {Promise<{previews: object[], full: object[]}>} songs: {id,title,artist,artwork,preview,full?,duration?} */
export async function searchSongs(query) {
  const q = query.trim();
  if (q.length < 2) return { previews: [], full: [] };
  const data = await getJson(`api/music/search?q=${encodeURIComponent(q)}`);
  return {
    previews: Array.isArray(data.results) ? data.results : [],
    full: Array.isArray(data.full) ? data.full : [],
  };
}

/** Our proxied URL for a song's audio (refreshes expired Deezer links; full songs go by id). */
export const previewUrl = (song) => (song.preview
  ? `api/music/preview?src=${encodeURIComponent(song.preview)}&id=${encodeURIComponent(song.id)}`
  : `api/music/preview?id=${encodeURIComponent(song.id)}`);

/**
 * Downloads a song (through our server, so its beat can be read).
 * @param {(fraction: number) => void} [onProgress]  0..1 while downloading, when the size is known
 */
export async function fetchPreview(song, onProgress) {
  // Give up if the download stalls (bad signal), rather than spinning forever.
  const controller = new AbortController();
  let timer;
  const stall = () => { clearTimeout(timer); timer = setTimeout(() => controller.abort(), 25_000); };
  stall();
  try {
    const response = await fetch(previewUrl(song), { signal: controller.signal });
    if (!response.ok) {
      const data = await response.json().catch(() => ({}));
      throw new Error(data.error || 'Couldn’t load that song. Try another one.');
    }
    const total = Number(response.headers.get('content-length') || 0);
    let blob;
    if (response.body?.getReader && total) {
      const reader = response.body.getReader();
      const parts = [];
      let got = 0;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        parts.push(value);
        got += value.byteLength;
        stall();
        onProgress?.(Math.min(1, got / total));
      }
      blob = new Blob(parts, { type: response.headers.get('content-type') || 'audio/mpeg' });
    } else {
      blob = await response.blob();
    }
    if (blob.size < 1000) throw new Error('That song preview is empty. Try another one.');
    return blob;
  } catch (error) {
    if (error.name === 'AbortError') throw new Error('The download stopped. Check your connection and try again.');
    if (error instanceof TypeError) throw new Error('Couldn’t download that song. Are you online?');
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

// File types iOS Files / Safari can decode (any music you have as a file works).
export const SOUND_ACCEPT = [
  'audio/*', 'video/*',
  '.mp3', '.m4a', '.aac', '.wav', '.aif', '.aiff', '.caf', '.flac', '.ogg', '.oga', '.opus', '.weba', '.alac', '.amr',
  '.mp4', '.mov', '.m4v', '.webm', '.3gp',
].join(',');

export const MAX_SOUND_BYTES = 300 * 1024 * 1024;

/** One shared <audio> for tapping ▶ on a search result. */
let previewAudio = null;
let previewId = null;
export function togglePreview(song, onChange) {
  previewAudio ??= Object.assign(new Audio(), { preload: 'none' });
  previewAudio.onended = previewAudio.onpause = () => { previewId = null; onChange?.(null); };
  if (previewId === song.id && !previewAudio.paused) {
    previewAudio.pause();
    return;
  }
  previewAudio.src = previewUrl(song); // through our server: works even after the link expires
  previewAudio.play()
    .then(() => { previewId = song.id; onChange?.(song.id); })
    .catch(() => { previewId = null; onChange?.(null); });
}

export function stopPreview() {
  if (previewAudio && !previewAudio.paused) previewAudio.pause();
}
