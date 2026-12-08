import assert from 'node:assert/strict';
import test from 'node:test';
import { probeVideo } from '../web/js/probe.js';

const u32 = (n) => { const b = Buffer.alloc(4); b.writeUInt32BE(n >>> 0); return b; };
const i32 = (n) => { const b = Buffer.alloc(4); b.writeInt32BE(n); return b; };
const box = (type, ...parts) => {
  const body = Buffer.concat(parts);
  return Buffer.concat([u32(body.length + 8), Buffer.from(type, 'latin1'), body]);
};

function mvhd(timescale, duration) {
  return box('mvhd', u32(0), u32(0), u32(0), u32(timescale), u32(duration), Buffer.alloc(80));
}

function videoTrak(w, h, rotation = 0) {
  const r = (rotation * Math.PI) / 180;
  const fx = (v) => i32(Math.round(v * 65536));
  const matrix = Buffer.concat([fx(Math.cos(r)), fx(Math.sin(r)), u32(0), fx(-Math.sin(r)), fx(Math.cos(r)), u32(0), u32(0), u32(0), u32(0x40000000)]);
  const tkhd = box('tkhd', u32(0), u32(0), u32(0), u32(1), u32(0), u32(0), Buffer.alloc(8), Buffer.alloc(8), matrix, u32(w * 65536), u32(h * 65536));
  const hdlr = box('hdlr', u32(0), u32(0), Buffer.from('vide'), Buffer.alloc(12));
  return box('trak', tkhd, box('mdia', hdlr));
}

function soundTrak() {
  return box('trak', box('mdia', box('hdlr', u32(0), u32(0), Buffer.from('soun'), Buffer.alloc(12))));
}

test('reads duration and size from a moov at the end (iPhone style)', async () => {
  const file = new Blob([
    box('ftyp', Buffer.from('qt  '), u32(0)),
    box('wide'),
    box('mdat', Buffer.alloc(5000)),
    box('moov', mvhd(600, 600 * 12.5), soundTrak(), videoTrak(1920, 1080, 90)),
  ]);
  const info = await probeVideo(file);
  assert.equal(info.duration, 12.5);
  assert.equal(info.rotation, 90);
  assert.deepEqual([info.width, info.height], [1080, 1920]); // portrait once rotated
});

test('reads a moov at the start', async () => {
  const file = new Blob([box('ftyp', Buffer.from('isom')), box('moov', mvhd(1000, 3200), videoTrak(720, 1280)), box('mdat', Buffer.alloc(100))]);
  const info = await probeVideo(file);
  assert.equal(info.duration, 3.2);
  assert.deepEqual([info.width, info.height, info.rotation], [720, 1280, 0]);
});

test('returns null for files it does not understand', async () => {
  assert.equal(await probeVideo(new Blob([Buffer.from('\x1aE\xdf\xa3 not an mp4 at all')])), null);
  assert.equal(await probeVideo(new Blob([])), null);
  assert.equal(await probeVideo(new Blob([box('ftyp', Buffer.from('isom')), box('mdat', Buffer.alloc(10))])), null);
});
