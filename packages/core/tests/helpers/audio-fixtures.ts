/**
 * Tiny audio files built in code for the W13 upload tests (no binary fixtures in the repo).
 * `tinyMp3` = ID3v2.3 tag + MPEG-1 Layer III frames (128 kbit/s, 44.1 kHz, silent);
 * `tinyM4a` = ftyp + moov (one track with the given handler types) + mdat.
 */

/** One MPEG-1 Layer III frame header: 128 kbit/s, 44.1 kHz, no padding, mono -> 417 bytes per frame. */
const MP3_FRAME_HEADER = [0xff, 0xfb, 0x90, 0xc4];
export const MP3_FRAME_LENGTH = 417;

function id3v23(title = 'Episode 1'): Buffer {
  const text = Buffer.concat([Buffer.from([0x00]), Buffer.from(title, 'latin1')]); // encoding byte + text
  const frame = Buffer.alloc(10 + text.length);
  frame.write('TIT2', 0, 'latin1');
  frame.writeUInt32BE(text.length, 4);
  text.copy(frame, 10);
  const header = Buffer.from([0x49, 0x44, 0x33, 0x03, 0x00, 0x00, 0, 0, 0, 0]);
  const size = frame.length; // < 128, so the syncsafe number is just the last byte
  header[9] = size & 0x7f;
  header[8] = (size >> 7) & 0x7f;
  return Buffer.concat([header, frame]);
}

export function mp3Frames(count: number): Buffer {
  const frames: Buffer[] = [];
  for (let i = 0; i < count; i += 1) {
    const f = Buffer.alloc(MP3_FRAME_LENGTH);
    Buffer.from(MP3_FRAME_HEADER).copy(f, 0);
    frames.push(f);
  }
  return Buffer.concat(frames);
}

export function tinyMp3(opts: { frames?: number; id3?: boolean; title?: string } = {}): Buffer {
  const parts = [mp3Frames(opts.frames ?? 8)];
  if (opts.id3 !== false) parts.unshift(id3v23(opts.title));
  return Buffer.concat(parts);
}

function box(type: string, ...payload: Buffer[]): Buffer {
  const body = Buffer.concat(payload);
  const head = Buffer.alloc(8);
  head.writeUInt32BE(8 + body.length, 0);
  head.write(type, 4, 'latin1');
  return Buffer.concat([head, body]);
}

function hdlr(handler: string): Buffer {
  const payload = Buffer.alloc(4 + 4 + 4 + 12);
  payload.write(handler, 8, 'latin1');
  return box('hdlr', payload, Buffer.from(`${handler}Handler\0`, 'latin1'));
}

export function tinyM4a(opts: { handlers?: string[]; brand?: string; compatible?: string[]; mdat?: Buffer } = {}): Buffer {
  const brand = opts.brand ?? 'M4A ';
  const compatible = opts.compatible ?? ['M4A ', 'isom', 'mp42'];
  const ftyp = box('ftyp', Buffer.from(brand, 'latin1'), Buffer.alloc(4), ...compatible.map((c) => Buffer.from(c, 'latin1')));
  const traks = (opts.handlers ?? ['soun']).map((h) => box('trak', box('mdia', box('mdhd', Buffer.alloc(24)), hdlr(h))));
  const moov = box('moov', box('mvhd', Buffer.alloc(100)), ...traks);
  const mdat = box('mdat', opts.mdat ?? Buffer.alloc(64, 0x21));
  return Buffer.concat([ftyp, moov, mdat]);
}
