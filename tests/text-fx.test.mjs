import assert from 'node:assert/strict';
import test from 'node:test';
import { fxAt } from '../web/js/fx.js';
import { pulseTimesFor, stageSchedule, textScale } from '../web/js/text.js';

const lines = (spec) => spec.map(([text, block, para]) => ({ text, block, para: para ?? (text ? 0 : -1) }));

test('punchline appears at the reveal time, setup first', () => {
  const l = lines([['me at 9am', 0], ['', 1], ['me at 9:05', 1]]);
  const s = stageSchedule(l, { animation: 'pulse', hasPunchline: true, revealTime: 6 });
  assert.deepEqual(s, [{ time: 0, visible: 1 }, { time: 6, visible: 3 }]);
});

test('a setup that wraps onto several lines shows every line before the drop', () => {
  const l = lines([['they said who does', 0], ['she think she is', 0], ['', 1], ['me: exactly who I am', 1]]);
  const s = stageSchedule(l, { animation: 'pulse', hasPunchline: true, revealTime: 5 });
  assert.deepEqual(s, [{ time: 0, visible: 2 }, { time: 5, visible: 4 }]);
});

test('no reveal time shows everything at once', () => {
  const l = lines([['a', 0], ['', 1], ['b', 1]]);
  assert.deepEqual(stageSchedule(l, { animation: 'pulse', hasPunchline: true, revealTime: null }), [{ time: 0, visible: 3 }]);
});

test('line by line reveals each line on the beat grid, in order', () => {
  const beats = Array.from({ length: 31 }, (_, i) => i * 0.5); // 120 BPM, 15s
  const l = lines([['one', 0, 0], ['two', 0, 1], ['three', 0, 2], ['four', 0, 3], ['', 1, -1], ['five', 1, 4]]);
  const s = stageSchedule(l, { animation: 'lines', hasPunchline: true, beatTimes: beats, duration: 15 });
  assert.deepEqual(s.map((x) => x.visible), [1, 2, 3, 4, 6]);
  assert.deepEqual(s.map((x) => x.time), [0, 1, 2, 3, 4]); // every 2 beats for 4+ lines
});

test('pulse times include downbeats only for the pulse animation', () => {
  const overlay = { stages: [{ time: 0 }, { time: 6 }] };
  assert.deepEqual(pulseTimesFor(overlay, 'pulse', [0, 2, 4, 6]), [0, 2, 4, 6]);
  assert.deepEqual(pulseTimesFor(overlay, 'lines', [0, 2, 4, 6]), [6]);
  assert.ok(textScale(6.01, 'lines', [6]) > 1);
  assert.equal(textScale(7, 'lines', [6]), 1);
});

test('beat effects peak on the cut and settle', () => {
  const cuts = [2, 4];
  assert.ok(fxAt(2.0, 'zoom', cuts, []).scale > 1.1);
  assert.equal(fxAt(3.0, 'zoom', cuts, []).scale, 1);
  assert.ok(fxAt(4.05, 'flash', [], [0, 4]).flash > 0.3);
  assert.equal(fxAt(0.05, 'flash', [], [0, 4]).flash, 0); // no flash on the very first frame
  const shake = fxAt(2.05, 'shake', cuts, []);
  assert.ok(Math.abs(shake.dx) + Math.abs(shake.dy) > 0 && shake.scale > 1);
  assert.deepEqual(fxAt(2.0, 'none', cuts, [2]), { scale: 1, dx: 0, dy: 0, flash: 0 });
});

test('line by line keeps a wrapped sentence together', () => {
  const beats = Array.from({ length: 31 }, (_, i) => i * 0.5);
  // paragraph 0 wraps onto two lines; paragraphs 1 and 2 are single lines
  const l = lines([['things that just make', 0, 0], ['sense:', 0, 0], ['naps', 0, 1], ['iced coffee', 0, 2]]);
  const s = stageSchedule(l, { animation: 'lines', hasPunchline: false, beatTimes: beats, duration: 15 });
  assert.deepEqual(s.map((x) => x.visible), [2, 3, 4]);
});

test('a single long sentence reveals one wrapped line at a time', () => {
  const l = lines([['a long sentence that', 0, 0], ['wraps twice on', 0, 0], ['screen', 0, 0]]);
  const s = stageSchedule(l, { animation: 'lines', hasPunchline: false, beatTimes: [0, 0.5, 1, 1.5, 2, 2.5, 3, 3.5, 4], duration: 15 });
  assert.deepEqual(s.map((x) => x.visible), [1, 2, 3]);
});

test('word by word: one word per beat, punchline waits for the drop', () => {
  const lines = [
    { text: 'me at 3am', block: 0, para: 0 },
    { text: 'thinking', block: 0, para: 0 },
    { text: '', block: 1, para: -1 },
    { text: 'about 2012', block: 1, para: 1 },
  ];
  const beats = Array.from({ length: 30 }, (_, i) => i * 0.5);
  const stages = stageSchedule(lines, { animation: 'words', hasPunchline: true, revealTime: 6, beatTimes: beats, duration: 15 });
  assert.equal(stages.length, 6);
  assert.deepEqual(stages.map((s) => s.words), [1, 2, 3, 4, 5, 6]);
  assert.deepEqual(stages.slice(0, 4).map((s) => s.time), [0, 0.5, 1, 1.5]);
  assert.deepEqual(stages.map((s) => s.visible), [1, 1, 1, 2, 4, 4]);
  assert.equal(stages[4].time, 6); // first punchline word on the drop
  assert.equal(stages[5].time, 6.5);
});

test('word by word: long quotes go two words per beat and never run out of times', () => {
  const lines = [{ text: Array.from({ length: 20 }, (_, i) => `w${i}`).join(' '), block: 0, para: 0 }];
  const stages = stageSchedule(lines, { animation: 'words', beatTimes: [0, 0.5, 1, 1.5], duration: 3 });
  assert.equal(stages.length, 20);
  assert.equal(stages[1].time, 0.25);
  for (let i = 1; i < stages.length; i++) assert.ok(stages[i].time > stages[i - 1].time);
});

test('line by line: the punchline line waits for the drop', () => {
  const l = lines([['me at 9am', 0, 0], ['', 1], ['me at 9:05', 1, 1]]);
  const beats = Array.from({ length: 30 }, (_, i) => i * 0.5);
  const s = stageSchedule(l, { animation: 'lines', hasPunchline: true, revealTime: 6, beatTimes: beats, duration: 15 });
  assert.deepEqual(s, [{ time: 0, visible: 1 }, { time: 6, visible: 3 }]);
});
