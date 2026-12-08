import assert from 'node:assert/strict';
import test from 'node:test';
import { gridAnalysis } from '../web/js/beat.js';
import { PACES, makePlan, segmentIndexAt } from '../web/js/planner.js';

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

test('short clips become slow motion', () => {
  const p = plan({ pace: 'chill', clipList: [{ id: 's', duration: 1.2 }] });
  assert.ok(p.segments.some((s) => s.sourceDuration < s.timelineDuration - 0.001));
  assert.ok(p.segments.every((s) => s.sourceDuration <= 1.2));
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
