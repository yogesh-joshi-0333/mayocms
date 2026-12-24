import { describe, expect, it } from 'vitest';
import {
  checkAudioFileName,
  checkDeclaredAudioType,
  parseMpegFrameHeader,
  validateAudio,
} from '../../src/server/services/media/audio-validator.js';
import { MP3_FRAME_LENGTH, mp3Frames, tinyM4a, tinyMp3 } from '../helpers/audio-fixtures.js';

// W13: audio uploads are checked by their content (frame chain / box tree), never by name or browser MIME.
describe('audio validator', () => {
  it('accepts a tiny MP3 with and without an ID3 tag', () => {
    expect(parseMpegFrameHeader(tinyMp3({ id3: false }), 0)?.length).toBe(MP3_FRAME_LENGTH);
    expect(validateAudio(tinyMp3())).toEqual({ ok: true, mime: 'audio/mpeg', ext: 'mp3' });
    expect(validateAudio(tinyMp3({ id3: false }))).toEqual({ ok: true, mime: 'audio/mpeg', ext: 'mp3' });
  });

  it('accepts an MP3 with an ID3v1 trailer and a cut-off last frame', () => {
    const v1 = Buffer.alloc(128);
    v1.write('TAG', 0, 'latin1');
    expect(validateAudio(Buffer.concat([tinyMp3(), v1])).ok).toBe(true);
    expect(validateAudio(tinyMp3().subarray(0, -100)).ok).toBe(true);
  });

  it('refuses MP3 look-alikes', () => {
    const cases: Record<string, Buffer> = {
      'ID3 tag with nothing after it': tinyMp3().subarray(0, 30),
      'two frames only': tinyMp3({ frames: 2 }),
      'HTML after the frames': Buffer.concat([tinyMp3(), Buffer.from('<html><script>alert(1)</script></html>')]),
      'script hidden in the ID3 title': tinyMp3({ title: '<SCRIPT>alert(1)</SCRIPT>' }),
      'mixed sample rates': Buffer.concat([mp3Frames(3), Buffer.from([0xff, 0xfb, 0x94, 0xc4]), Buffer.alloc(500)]),
      'bad syncsafe size': Buffer.concat([Buffer.from([0x49, 0x44, 0x33, 3, 0, 0, 0x80, 0, 0, 0]), mp3Frames(4)]),
      'sync byte then junk': Buffer.concat([Buffer.from([0xff, 0xfb, 0x90, 0xc4]), Buffer.from('<?php system($_GET[1]); ?>'.padEnd(800))]),
    };
    for (const [name, buf] of Object.entries(cases)) expect(validateAudio(buf).ok, name).toBe(false);
  });

  it('accepts an audio-only M4A and refuses video, no-audio, truncated and odd MP4 files', () => {
    expect(validateAudio(tinyM4a())).toEqual({ ok: true, mime: 'audio/mp4', ext: 'm4a' });
    expect(validateAudio(tinyM4a({ brand: 'isom', compatible: ['isom', 'mp41'] })).ok).toBe(true);
    const cases: Record<string, Buffer> = {
      'video only': tinyM4a({ handlers: ['vide'] }),
      'audio plus video': tinyM4a({ handlers: ['soun', 'vide'] }),
      'no tracks': tinyM4a({ handlers: [] }),
      truncated: tinyM4a().subarray(0, -10),
      'image brand': tinyM4a({ brand: 'avif', compatible: ['avif', 'mif1'] }),
      'HTML in mdat': tinyM4a({ mdat: Buffer.from('<!DOCTYPE html><body>hi</body>') }),
      'ZIP in mdat': tinyM4a({ mdat: Buffer.concat([Buffer.from('PK\x03\x04'), Buffer.alloc(30), Buffer.from([0x50, 0x4b, 0x05, 0x06]), Buffer.alloc(18)]) }),
      'unknown top-level box': Buffer.concat([tinyM4a(), Buffer.from([0, 0, 0, 8]), Buffer.from('evil', 'latin1')]),
    };
    for (const [name, buf] of Object.entries(cases)) expect(validateAudio(buf).ok, name).toBe(false);
  });

  it('refuses non-audio files', () => {
    const elf = Buffer.concat([Buffer.from([0x7f, 0x45, 0x4c, 0x46]), Buffer.alloc(60)]);
    const pe = Buffer.concat([Buffer.from('MZ'), Buffer.alloc(60)]);
    for (const buf of [elf, pe, Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>'), Buffer.from('alert(1);//////////')]) {
      expect(validateAudio(buf).ok).toBe(false);
    }
  });

  it('checks the file name and the declared type against the content', () => {
    expect(checkAudioFileName('episode-1.mp3', 'audio/mpeg')).toBeNull();
    expect(checkAudioFileName('Episode 1.M4A', 'audio/mp4')).toBeNull();
    expect(checkAudioFileName('talk.mp4', 'audio/mp4')).toBeNull();
    for (const bad of ['shell.php.mp3', 'x.html.mp3', '../up.mp3', 'a\\b.mp3', 'song.m4a', 'noext', 'x.svg.mp3']) {
      expect(checkAudioFileName(bad, 'audio/mpeg'), bad).not.toBeNull();
    }
    expect(checkDeclaredAudioType('audio/mpeg', 'audio/mpeg')).toBeNull();
    expect(checkDeclaredAudioType('', 'audio/mpeg')).toBeNull();
    expect(checkDeclaredAudioType('video/mp4', 'audio/mp4')).toBeNull();
    expect(checkDeclaredAudioType('image/png', 'audio/mpeg')).not.toBeNull();
    expect(checkDeclaredAudioType('text/html', 'audio/mp4')).not.toBeNull();
  });
});
