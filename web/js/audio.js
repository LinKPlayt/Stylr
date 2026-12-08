// Makes short songs (like 30-second previews) long enough for any edit by looping whole bars
// with a short crossfade, and extends the beat analysis to match. Pure functions on sample
// arrays, so they're testable without Web Audio.
/**
 * Picks a loop region of whole bars: from the first downbeat to the last downbeat that keeps
 * the beat count a multiple of 4 (so downbeats stay on beat 1 after looping).
 * @returns {{loopStart:number, loopEnd:number, startIndex:number, endIndex:number}|null}
 */
export function loopRegion(analysis) {
  const { beatTimes, downbeatPhase = 0 } = analysis;
  const first = Math.min(Math.max(0, downbeatPhase), beatTimes.length - 1);
  const bars = Math.floor((beatTimes.length - 1 - first) / 4);
  if (first < 0 || bars < 2) return null;
  const startIndex = first;
  const endIndex = first + bars * 4;
  const loopStart = beatTimes[startIndex];
  const loopEnd = beatTimes[endIndex];
  if (!(loopEnd - loopStart >= 2)) return null;
  return { loopStart, loopEnd, startIndex, endIndex };
}

/** The beat analysis of the looped song, at least `minDuration` long. */
export function extendAnalysis(analysis, region, minDuration) {
  const { beatTimes, beatStrengths = [] } = analysis;
  const { loopStart, loopEnd, startIndex, endIndex } = region;
  const span = loopEnd - loopStart;
  const copies = Math.max(0, Math.ceil((minDuration - loopEnd) / span));
  const times = beatTimes.slice(0, endIndex);
  const strengths = beatStrengths.slice(0, endIndex);
  for (let k = 0; k <= copies; k++) {
    for (let i = startIndex; i < endIndex; i++) {
      times.push(loopEnd + k * span + (beatTimes[i] - loopStart));
      strengths.push(beatStrengths[i] ?? 1);
    }
  }
  const duration = loopEnd + copies * span;
  const keep = times.filter((t) => t <= duration + 1e-6).length;
  return {
    ...analysis,
    beatTimes: times.slice(0, keep),
    beatStrengths: strengths.slice(0, keep),
    duration,
    looped: { loopStart, loopEnd, originalDuration: analysis.duration },
  };
}

/**
 * Builds the looped audio: the song up to loopEnd, then [loopStart, loopEnd) repeated.
 * Each join crossfades from the song's natural continuation into the loop start.
 * @param {Float32Array[]} channels
 * @returns {Float32Array[]}
 */
export function loopChannels(channels, sampleRate, region, duration, fadeSeconds = 0.03) {
  const { loopStart, loopEnd } = region;
  const a = Math.round(loopStart * sampleRate);
  const b = Math.round(loopEnd * sampleRate);
  const span = b - a;
  const total = Math.round(duration * sampleRate);
  const fade = Math.min(Math.round(fadeSeconds * sampleRate), Math.floor(span / 4));
  return channels.map((src) => {
    const out = new Float32Array(total);
    out.set(src.subarray(0, Math.min(b, total)));
    for (let at = b; at < total; at += span) {
      const n = Math.min(span, total - at);
      out.set(src.subarray(a, a + n), at);
      for (let i = 0; i < Math.min(fade, n); i++) {
        const x = (i + 0.5) / fade;
        const tail = b + i < src.length ? src[b + i] : 0;
        out[at + i] = src[a + i] * Math.sin((x * Math.PI) / 2) + tail * Math.cos((x * Math.PI) / 2);
      }
    }
    return out;
  });
}

/** Whether a song needs looping to cover an edit of `length` seconds plus some room to move. */
export const needsLoop = (analysis, length = 45) => analysis.duration < length + 8;

export const LOOP_TARGET = 60; // seconds: enough for a 45s edit starting anywhere in the first bars
