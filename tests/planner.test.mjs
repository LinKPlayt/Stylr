import assert from 'node:assert/strict';
import test from 'node:test';
import { gridAnalysis } from '../web/js/beat.js';
import { PACES, exportFrames, makePlan, pickFor, segmentIndexAt, shotKey } from '../web/js/planner.js';

const clips = [
  { id: 'a', duration: 8 },
  { id: 'b', duration: 5 },
  { id: 'c', duration: 12 },
];

const plan = ({ length = 15, pace = 'steady', seed = 42, clipList = clips } = {}) =>
  makePlan({ clips: clipList, analysis: gridAnalysis(120, 60), targetLength: length, beatsPerCut: PACES[pace].beatsPerCut, seed });

test('segments are contiguous and fill the edit', () => {
  for (const length of [15, 30, 45]) {
    const p = plan({ length });
    assert.equal(p.segments[0].timelineStart, 0);
    for (let i = 1; i < p.segments.length; i++) {
      const prev = p.segments[i - 1];
      assert.ok(Math.abs(prev.timelineStart + prev.timelineDuration - p.segments[i].timelineStart) < 1e-9);
    }
    const last = p.segments.at(-1);
    assert.ok(Math.abs(last.timelineStart + last.timelineDuration - p.duration) < 1e-9);
    assert.ok(Math.abs(p.duration - length) < 1e-3);
  }
});

test('every cut lands on a beat', () => {
  for (const pace of Object.keys(PACES)) {
    const p = plan({ pace });
    for (const seg of p.segments.slice(1)) {
      assert.ok(p.beatTimes.some((b) => Math.abs(b - seg.timelineStart) < 1e-6), `${pace} cut at ${seg.timelineStart}`);
    }
  }
});

test('faster pace means more cuts', () => {
  const counts = ['chill', 'steady', 'hype'].map((pace) => plan({ pace }).segments.length);
  assert.ok(counts[0] < counts[1] && counts[1] < counts[2], String(counts));
});

test('source ranges stay inside clips and no clip repeats back to back', () => {
  const durations = Object.fromEntries(clips.map((c) => [c.id, c.duration]));
  for (let seed = 0; seed < 50; seed++) {
    for (const pace of Object.keys(PACES)) {
      const segs = plan({ length: 45, pace, seed }).segments;
      segs.forEach((s, i) => {
        assert.ok(s.sourceStart >= 0);
        assert.ok(s.sourceStart + s.sourceDuration <= durations[s.clipId] + 1e-9);
        if (i) assert.notEqual(s.clipId, segs[i - 1].clipId);
      });
    }
  }
});

test('same seed gives the same edit', () => {
  assert.deepEqual(plan({ seed: 7 }), plan({ seed: 7 }));
});

test('short clips play at real speed: a long shot is split on a beat instead of slowed down', () => {
  const p = plan({ pace: 'chill', clipList: [{ id: 's', duration: 1.2 }, { id: 't', duration: 1.4 }] });
  for (const s of p.segments) {
    assert.ok(Math.abs(s.sourceDuration - s.timelineDuration) < 1e-9, `shot at ${s.timelineStart} is slowed`);
    assert.ok(s.sourceStart + s.sourceDuration <= (s.clipId === 's' ? 1.2 : 1.4) + 1e-9);
  }
  for (const s of p.segments.slice(1)) assert.ok(p.beatTimes.some((b) => Math.abs(b - s.timelineStart) < 1e-6), `cut at ${s.timelineStart} is off the beat`);
});

test('video is never slowed down or frozen when there is footage for it', () => {
  for (let seed = 0; seed < 40; seed++) {
    for (const pace of Object.keys(PACES)) {
      const p = makePlan({ clips: [{ id: 'a', duration: 3 }, { id: 'b', duration: 2.2 }, { id: 'p', duration: 8, photo: true }], analysis: gridAnalysis(90, 60), targetLength: 30, beatsPerCut: PACES[pace].beatsPerCut, seed });
      for (const s of p.segments) assert.ok(Math.abs(s.sourceDuration - s.timelineDuration) < 1e-9, `${pace}/${seed}: ${JSON.stringify(s)}`);
    }
  }
});

test('shots of one clip use different footage while there is enough', () => {
  for (let seed = 0; seed < 20; seed++) {
    const p = makePlan({ clips: [{ id: 'a', duration: 30 }, { id: 'b', duration: 30 }], analysis: gridAnalysis(120, 60), targetLength: 15, beatsPerCut: 2, seed });
    for (const id of ['a', 'b']) {
      const parts = p.segments.filter((s) => s.clipId === id).map((s) => [s.sourceStart, s.sourceStart + s.sourceDuration]).sort((x, y) => x[0] - y[0]);
      for (let i = 1; i < parts.length; i++) assert.ok(parts[i][0] >= parts[i - 1][1] - 0.05, `seed ${seed}: ${id} reuses footage ${JSON.stringify(parts)}`);
    }
  }
});

// A clip whose seconds 6..9 are sharp, bright and lively; blurry and dark elsewhere.
function momentsClip(id, duration, good) {
  const step = 0.25, n = Math.ceil(duration / step);
  const at = (i) => { const t = i * step; return t >= good[0] && t < good[1]; };
  return {
    id, duration,
    moments: {
      step,
      sharp: Array.from({ length: n }, (_, i) => (at(i) ? 900 : 60)),
      bright: Array.from({ length: n }, (_, i) => (at(i) ? 130 : 25)),
      contrast: Array.from({ length: n }, (_, i) => (at(i) ? 60 : 12)),
      motion: Array.from({ length: n }, (_, i) => (at(i) ? 30 : 2)),
    },
  };
}

test('the best moments are chosen: the opening shot comes from the best part of the best clip', () => {
  const clips = [momentsClip('good', 20, [6, 9]), momentsClip('dull', 20, [30, 31])];
  for (let seed = 1; seed <= 10; seed++) {
    const p = makePlan({ clips, analysis: gridAnalysis(120, 60), targetLength: 15, beatsPerCut: 2, seed });
    const first = p.segments[0];
    assert.equal(first.clipId, 'good', `seed ${seed}`);
    assert.ok(first.sourceStart >= 6 - 0.3 && first.sourceStart + first.sourceDuration <= 9 + 0.3, `seed ${seed}: ${first.sourceStart}`);
  }
});

test('shots you pick yourself are kept, also after a remix', () => {
  const base = plan({ seed: 5 });
  const cut = base.segments[3];
  const other = clips.find((c) => c.id !== cut.clipId && c.duration > cut.timelineDuration + 1);
  const overrides = { [shotKey(cut.timelineStart)]: { clipId: other.id, sourceStart: 1.25 } };
  for (const seed of [5, 6, 7]) {
    const p = makePlan({ clips, analysis: gridAnalysis(120, 60), targetLength: 15, beatsPerCut: 2, seed, overrides });
    const s = p.segments.find((x) => Math.abs(x.timelineStart - cut.timelineStart) < 1e-9);
    assert.equal(s.clipId, other.id);
    assert.equal(s.sourceStart, 1.25);
    assert.equal(s.sourceDuration, s.timelineDuration);
  }
  // the beats move a hair (e.g. the AI beat check): the pick stays with its shot
  assert.equal(pickFor(overrides, cut.timelineStart + 0.03)?.pick.clipId, other.id);
  assert.equal(pickFor(overrides, cut.timelineStart + 0.3), null);
  // a pick past the end of the clip is moved back inside it
  const late = { [shotKey(cut.timelineStart)]: { clipId: 'b', sourceStart: 99 } };
  const s = makePlan({ clips, analysis: gridAnalysis(120, 60), targetLength: 15, beatsPerCut: 2, seed: 5, overrides: late }).segments[3];
  assert.ok(s.sourceStart + s.sourceDuration <= 5 + 1e-9);
});

test('exportFrames: every frame shows the next source frame at real speed, and blends see both shots', () => {
  const p = makePlan({ clips, analysis: gridAnalysis(120, 60), targetLength: 15, beatsPerCut: 2, seed: 3, transitions: 'soft' });
  const frames = exportFrames(p, 30, new Map(clips.map((c) => [c.id, c.duration])));
  assert.equal(frames.length, Math.round(p.duration * 30));
  for (let k = 1; k < frames.length; k++) {
    const [a, b] = [frames[k - 1].cur, frames[k].cur];
    if (a.seg === b.seg) assert.ok(Math.abs(b.time - a.time - 1 / 30) < 1e-9, `frame ${k} doesn't advance one frame`);
  }
  const blends = frames.filter((f) => f.other);
  assert.ok(blends.length > 0);
  for (const f of blends) assert.ok(Math.abs(f.other.seg - f.cur.seg) === 1);
});

test('punchline reveal lands on a downbeat', () => {
  const p = plan();
  assert.ok(p.revealTime >= 2);
  assert.ok(p.downbeatTimes.includes(p.revealTime));
});

test('segmentIndexAt finds the playing shot', () => {
  const p = plan();
  p.segments.forEach((s, i) => {
    assert.equal(segmentIndexAt(p, s.timelineStart), i);
    assert.equal(segmentIndexAt(p, s.timelineStart + s.timelineDuration / 2), i);
  });
});

test('no clips throws', () => {
  assert.throws(() => plan({ clipList: [] }));
});

test('"as added" order cycles clips in the order they were added', () => {
  const p = makePlan({ clips, analysis: gridAnalysis(120, 60), targetLength: 15, beatsPerCut: 2, seed: 1, ordered: true });
  assert.deepEqual(p.segments.slice(0, 6).map((s) => s.clipId), ['a', 'b', 'c', 'a', 'b', 'c']);
});

test('a chosen song start is respected', () => {
  const p = makePlan({ clips, analysis: gridAnalysis(120, 60), targetLength: 15, beatsPerCut: 2, seed: 1, musicStart: 20 });
  assert.equal(p.musicStart, 20);
  assert.equal(p.duration, 15);
});

// A song that's quiet for 8s, then loud (the drop), at 120 BPM.
function dropSong() {
  const a = gridAnalysis(120, 60);
  return { ...a, beatStrengths: a.beatTimes.map((t) => (t < 8 ? 0.3 : 1)), isGrid: false };
}

test('auto pace cuts faster where the song is loud', () => {
  const p = makePlan({ clips, analysis: dropSong(), targetLength: 15, beatsPerCut: 'auto', seed: 3, musicStart: 0 });
  const quiet = p.segments.filter((s) => s.timelineStart > 2 && s.timelineStart < 7);
  const loud = p.segments.filter((s) => s.timelineStart >= 9);
  const avg = (list) => list.reduce((n, s) => n + s.timelineDuration, 0) / list.length;
  assert.ok(avg(quiet) >= 1.9, `quiet shots ${avg(quiet)}`); // ~4 beats
  assert.ok(avg(loud) <= 0.6, `loud shots ${avg(loud)}`); // ~1 beat
});

test('auto pace on a flat beat grid is steady (2 beats)', () => {
  const p = plan({ pace: 'auto' });
  const later = p.segments.slice(2, -1);
  assert.ok(later.every((s) => Math.abs(s.timelineDuration - 1) < 1e-6), JSON.stringify(later.map((s) => s.timelineDuration)));
});

test('the punchline lands on the beat drop', () => {
  const p = makePlan({ clips, analysis: dropSong(), targetLength: 15, beatsPerCut: 2, seed: 1, musicStart: 0 });
  assert.equal(p.revealTime, 8);
  // flat energy keeps the old rule: first downbeat after 35%
  assert.equal(plan({ length: 15 }).revealTime, 6);
});

test('shots skip the first and last moments of long videos, but not photos', () => {
  const clips = [{ id: 'v', duration: 10 }, { id: 'p', duration: 8, photo: true }];
  for (let seed = 1; seed <= 20; seed++) {
    const plan = makePlan({ clips, analysis: gridAnalysis(120, 40), targetLength: 30, beatsPerCut: 2, seed });
    for (const s of plan.segments.filter((x) => x.clipId === 'v')) {
      assert.ok(s.sourceStart >= 0.8 - 1e-9, `starts after the record tap (${s.sourceStart})`);
      assert.ok(s.sourceStart + s.sourceDuration <= 10 - 0.6 + 1e-9, 'ends before the stop tap');
    }
  }
  const short = makePlan({ clips: [{ id: 's', duration: 2 }, { id: 't', duration: 2 }], analysis: gridAnalysis(120, 20), targetLength: 15, beatsPerCut: 4, seed: 3 });
  assert.ok(short.segments.every((s) => s.sourceStart + s.sourceDuration <= 2), 'short clips use all their footage');
});

test('a trimmed clip only uses the part you kept', () => {
  const clips = [{ id: 't', duration: 12, start: 4, end: 7 }, { id: 'u', duration: 10 }];
  for (let seed = 1; seed <= 25; seed++) {
    const plan = makePlan({ clips, analysis: gridAnalysis(120, 40), targetLength: 30, beatsPerCut: 2, seed });
    for (const s of plan.segments.filter((x) => x.clipId === 't')) {
      assert.ok(s.sourceStart >= 4 - 1e-9, `starts inside the trim (${s.sourceStart})`);
      assert.ok(s.sourceStart + s.sourceDuration <= 7 + 1e-9, `ends inside the trim (${s.sourceStart + s.sourceDuration})`);
    }
  }
  // a very short trim is still used at real speed (the shot is split to fit it)
  const slow = makePlan({ clips: [{ id: 's', duration: 9, start: 5, end: 5.4 }, { id: 'u', duration: 9 }], analysis: gridAnalysis(60, 20), targetLength: 15, beatsPerCut: 4, seed: 2 });
  for (const s of slow.segments.filter((x) => x.clipId === 's')) {
    assert.ok(s.sourceStart >= 5 - 1e-9 && s.sourceStart + s.sourceDuration <= 5.4 + 1e-9);
  }
});

test('cuts stay on the bar when the pace changes mid-bar', () => {
  // Loud (1-beat cuts) until 9.5s, then quiet (4-beat cuts): quiet cuts must land on the "1".
  const a = gridAnalysis(120, 60);
  const analysis = { ...a, beatStrengths: a.beatTimes.map((t) => (t < 9.5 ? 1 : 0.2)), isGrid: false };
  const p = makePlan({ clips, analysis, targetLength: 30, beatsPerCut: 'auto', seed: 2, musicStart: 0 });
  const quiet = p.segments.map((s) => s.timelineStart).filter((t) => t >= 12 && t < 28);
  assert.ok(quiet.length >= 3);
  for (const t of quiet) assert.ok(Math.abs(t / 2 - Math.round(t / 2)) < 1e-6, `cut at ${t} is not on a downbeat`);
});

test('steady (2-beat) cuts land on beats 1 and 3', () => {
  const p = makePlan({ clips, analysis: { ...gridAnalysis(120, 60), downbeatPhase: 1 }, targetLength: 15, beatsPerCut: 2, seed: 4, musicStart: 0.5 });
  // downbeats at 0.5, 2.5, …: relative to the start, bars begin at 0, 2, 4 → cuts on whole seconds
  for (const s of p.segments.slice(1)) assert.ok(Math.abs(s.timelineStart - Math.round(s.timelineStart)) < 1e-6, `${s.timelineStart}`);
});

test('there is always a cut exactly on the drop', () => {
  for (const pace of ['auto', 4, 2, 1]) {
    for (let seed = 1; seed <= 5; seed++) {
      const p = makePlan({ clips, analysis: dropSong(), targetLength: 15, beatsPerCut: pace, seed, musicStart: 0 });
      assert.ok(p.segments.some((s) => Math.abs(s.timelineStart - p.revealTime) < 1e-9), `pace ${pace} seed ${seed}`);
    }
  }
});
