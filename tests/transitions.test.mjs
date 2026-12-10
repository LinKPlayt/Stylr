import assert from 'node:assert/strict';
import test from 'node:test';
import { gridAnalysis } from '../web/js/beat.js';
import { makePlan, seededRandom } from '../web/js/planner.js';
import { chooseTransitions, transitionAt } from '../web/js/transitions.js';

const clips = ['a', 'b', 'c', 'd'].map((id) => ({ id, duration: 12 }));
// A song that's quiet for 8 bars, then loud (the drop), so every rule gets used.
function song(bpm = 120, bars = 24) {
  const a = gridAnalysis(bpm, (bars * 4 * 60) / bpm);
  a.beatStrengths = a.beatTimes.map((t, i) => (i < 32 ? 0.2 : 1));
  return a;
}
const plan = (mode, extra = {}) => makePlan({ clips, analysis: song(), targetLength: 30, beatsPerCut: 'auto', seed: 11, musicStart: 0, transitions: mode, ...extra });

test('transitions: the first shot never has one, cuts-only has none', () => {
  for (const mode of ['auto', 'smooth', 'soft', 'cuts']) assert.equal(plan(mode).segments[0].transition, null);
  assert.ok(plan('cuts').segments.every((s) => s.transition === null));
});

test('transitions: changing them never changes which clips are used or where the cuts are', () => {
  const shape = (p) => p.segments.map((s) => `${s.clipId}@${s.timelineStart.toFixed(3)}:${s.sourceStart.toFixed(3)}`).join();
  assert.equal(shape(plan('auto')), shape(plan('cuts')));
  assert.equal(shape(plan('smooth')), shape(plan('soft')));
});

test('transitions: each fits between its neighbours and never overlaps the next one', () => {
  for (const mode of ['auto', 'smooth', 'soft']) {
    const { segments } = plan(mode);
    let lastEnd = 0;
    segments.forEach((s, i) => {
      const tr = s.transition;
      if (!tr) return;
      const start = s.timelineStart - tr.duration * tr.pre, end = s.timelineStart + tr.duration * (1 - tr.pre);
      assert.ok(tr.duration <= Math.min(segments[i - 1].timelineDuration, s.timelineDuration) * 0.9 + 1e-9, `${mode} #${i} too long`);
      assert.ok(start >= lastEnd - 1e-9, `${mode} #${i} overlaps the previous transition`);
      lastEnd = end;
    });
  }
});

test('transitions: smart mode is musical: fades in the quiet part, motion on loud phrases, an accent on the drop', () => {
  const p = plan('auto');
  const types = p.segments.map((s) => s.transition?.type ?? 'cut');
  const quiet = p.segments.filter((s) => s.timelineStart > 0 && s.timelineStart < 15.5 && s.transition);
  const loud = p.segments.filter((s) => s.timelineStart > 16.5 && s.transition);
  assert.ok(quiet.every((s) => s.transition.type === 'fade'), `quiet: ${quiet.map((s) => s.transition.type)}`);
  assert.ok(loud.some((s) => ['whip', 'zoom', 'spin'].includes(s.transition.type)), `loud: ${loud.map((s) => s.transition.type)}`);
  const drop = p.segments.find((s) => s.timelineStart >= p.revealTime - 0.03);
  assert.ok(['flash', 'zoom'].includes(drop.transition?.type), `drop got ${drop.transition?.type}`);
  // Still mostly crisp cuts: transitions are accents.
  assert.ok(types.filter((t) => t === 'cut').length > types.length / 2, types.join(' '));
});

test('transitions: smooth and smart modes never repeat the same move twice in a row', () => {
  for (let seed = 1; seed < 80; seed++) {
    for (const mode of ['smooth', 'auto']) {
      const segs = plan(mode, { seed }).segments;
      const types = segs.map((s) => s.transition?.type).filter(Boolean);
      if (mode === 'smooth') assert.ok(types.length > 5);
      // consecutive cuts (a plain cut in between breaks the run)
      segs.forEach((s, i) => {
        if (i > 1 && s.transition && segs[i - 1].transition && s.transition.type !== 'fade') {
          assert.notEqual(s.transition.type, segs[i - 1].transition.type, `${mode} seed ${seed}: ${segs.map((x) => x.transition?.type ?? '-').join(' ')}`);
        }
      });
    }
  }
});

test('transitions: too-short shots get a plain cut', () => {
  const segs = [{ timelineStart: 0, timelineDuration: 0.2 }, { timelineStart: 0.2, timelineDuration: 0.2 }];
  const out = chooseTransitions(segs, { beats: [0, 0.2], strengths: [1, 1], downs: [0], revealTime: null, period: 0.5, mode: 'smooth', random: seededRandom(1) });
  assert.deepEqual(out, [null, null]);
});

test('transitionAt: runs -1 → 0 before the cut and 0 → 1 after it', () => {
  const segments = [
    { timelineStart: 0, timelineDuration: 2, transition: null },
    { timelineStart: 2, timelineDuration: 2, transition: { type: 'whip', duration: 0.4, pre: 0.5, dir: 1 } },
  ];
  assert.equal(transitionAt(segments, 1.7, 0), null);
  assert.ok(Math.abs(transitionAt(segments, 1.8, 0).u + 1) < 1e-9);
  assert.ok(Math.abs(transitionAt(segments, 1.9, 0).u + 0.5) < 1e-9);
  assert.equal(transitionAt(segments, 2, 1).u, 0);
  assert.ok(Math.abs(transitionAt(segments, 2.1, 1).u - 0.5) < 1e-9);
  assert.equal(transitionAt(segments, 2.2, 1), null);
});

test('transitions: smart mode keeps glitches rare (4 s apart, never right after another transition)', () => {
  const loud = gridAnalysis(128, 60);
  loud.beatStrengths = loud.beatTimes.map((t, i) => 0.5 + 0.5 * Math.abs(Math.sin(i * 1.7)));
  let total = 0;
  for (let seed = 1; seed < 60; seed++) {
    const { segments } = makePlan({ clips, analysis: loud, targetLength: 30, beatsPerCut: 1, seed, musicStart: 0, transitions: 'auto' });
    let last = -Infinity;
    segments.forEach((s, i) => {
      if (s.transition?.type !== 'glitch') return;
      total++;
      assert.ok(s.timelineStart - last >= 4 - 1e-9, `seed ${seed}: glitches at ${last} and ${s.timelineStart}`);
      assert.equal(segments[i - 1].transition, null);
      last = s.timelineStart;
    });
  }
  assert.ok(total > 0, 'glitches still happen sometimes');
});

test('transitions: a song with steady energy still gets varied moves on its phrases', () => {
  const flat = gridAnalysis(124, 60);
  flat.beatStrengths = flat.beatTimes.map(() => 0.8);
  const types = makePlan({ clips, analysis: flat, targetLength: 30, beatsPerCut: 2, seed: 5, musicStart: 0, transitions: 'auto' })
    .segments.map((s) => s.transition?.type).filter(Boolean);
  assert.ok(new Set(types).size >= 2, types.join(' '));
  types.slice(1).forEach((t, i) => assert.notEqual(t, types[i], types.join(' ')));
});
