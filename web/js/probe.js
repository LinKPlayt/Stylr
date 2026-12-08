// Reads duration / size / rotation straight from an MP4 or MOV file's header boxes, so a clip
// can be imported even when Safari is slow to fire media events for it. Only small slices of
// the file are read, whatever its size.

const MAX_MOOV = 16 * 1024 * 1024;

const text4 = (view, at) => String.fromCharCode(view.getUint8(at), view.getUint8(at + 1), view.getUint8(at + 2), view.getUint8(at + 3));

async function readSlice(file, start, end) {
  return new DataView(await file.slice(start, end).arrayBuffer());
}

/** Iterates the child boxes of [start, end) in a DataView. */
function* boxes(view, start = 0, end = view.byteLength) {
  let at = start;
  while (at + 8 <= end) {
    let size = view.getUint32(at);
    const type = text4(view, at + 4);
    let header = 8;
    if (size === 1) {
      if (at + 16 > end) return;
      size = Number(view.getBigUint64(at + 8));
      header = 16;
    } else if (size === 0) {
      size = end - at;
    }
    if (size < header || at + size > end) return;
    yield { type, start: at + header, end: at + size };
    at += size;
  }
}

const child = (view, box, type) => {
  for (const b of boxes(view, box.start, box.end)) if (b.type === type) return b;
  return null;
};

function parseMoov(view) {
  const moov = { start: 0, end: view.byteLength };
  const mvhd = child(view, moov, 'mvhd');
  if (!mvhd) return null;
  const version = view.getUint8(mvhd.start);
  let timescale, duration;
  if (version === 1) {
    timescale = view.getUint32(mvhd.start + 20);
    duration = Number(view.getBigUint64(mvhd.start + 24));
  } else {
    timescale = view.getUint32(mvhd.start + 12);
    duration = view.getUint32(mvhd.start + 16);
  }
  const result = { duration: timescale ? duration / timescale : 0, width: 0, height: 0, rotation: 0 };

  for (const trak of boxes(view, moov.start, moov.end)) {
    if (trak.type !== 'trak') continue;
    const mdia = child(view, trak, 'mdia');
    const hdlr = mdia && child(view, mdia, 'hdlr');
    if (!hdlr || text4(view, hdlr.start + 8) !== 'vide') continue;
    const tkhd = child(view, trak, 'tkhd');
    if (!tkhd) continue;
    const v = view.getUint8(tkhd.start);
    const matrixAt = tkhd.start + (v === 1 ? 52 : 40);
    const a = view.getInt32(matrixAt) / 65536;
    const b = view.getInt32(matrixAt + 4) / 65536;
    const w = view.getUint32(matrixAt + 36) / 65536;
    const h = view.getUint32(matrixAt + 40) / 65536;
    const rotation = ((Math.round((Math.atan2(b, a) * 180) / Math.PI) % 360) + 360) % 360;
    const sideways = rotation === 90 || rotation === 270;
    Object.assign(result, { width: sideways ? h : w, height: sideways ? w : h, rotation });
    break;
  }
  return result;
}

/**
 * @param {Blob} file
 * @returns {Promise<{duration:number,width:number,height:number,rotation:number}|null>}
 */
export async function probeVideo(file) {
  try {
    const size = file.size;
    let at = 0;
    for (let guard = 0; guard < 64 && at + 8 <= size; guard++) {
      const head = await readSlice(file, at, Math.min(size, at + 16));
      let boxSize = head.getUint32(0);
      const type = text4(head, 4);
      if (boxSize === 1) boxSize = Number(head.getBigUint64(8));
      else if (boxSize === 0) boxSize = size - at;
      if (boxSize < 8) return null;
      if (type === 'moov') {
        if (boxSize > MAX_MOOV) return null;
        const header = head.getUint32(0) === 1 ? 16 : 8;
        const info = parseMoov(await readSlice(file, at + header, at + boxSize));
        return info && info.duration > 0 ? info : null;
      }
      at += boxSize;
    }
  } catch {
    // not an MP4/MOV we understand
  }
  return null;
}
