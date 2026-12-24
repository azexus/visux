import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { asMp4, fileNameFor, VideoFile } from '../src/main/video-file.ts';
import { WAVE_SIZE } from '../src/renderer/src/audio/live.ts';
import { Recording } from '../src/renderer/src/audio/recording.ts';
import { fitText } from '../src/renderer/src/gl/words.ts';
import { Picture } from '../src/renderer/src/picture.ts';
import { AacEncoder } from '../src/renderer/src/video/aac.ts';
import { Mp4Writer } from '../src/renderer/src/video/mp4.ts';
import { videoBitrate, videoBytes } from '../src/renderer/src/video/exporter.ts';
import { videoPixels, videoScene } from '../src/renderer/src/video/scene.ts';
import { DEFAULT_SETTINGS, type Settings } from '../src/shared/settings.ts';
import { decodeAac } from './aac-decoder.ts';
import { randomFrom } from './synth.ts';

const RATE = 48000;

const tone = (seconds: number, hertz: number, gain = 0.5) =>
  Float32Array.from({ length: seconds * RATE }, (_, i) => gain * Math.sin((2 * Math.PI * hertz * i) / RATE));

/** Decibels between a signal and what coding changed about it, leaving out the ends. */
const clearance = (original: Float32Array, decoded: Float32Array) => {
  let [signal, noise] = [0, 0];
  for (let i = 4096; i < original.length - 4096; i++) {
    signal += original[i] ** 2;
    noise += (original[i] - decoded[i]) ** 2;
  }
  return 10 * Math.log10(signal / noise);
};

const roundTrip = (left: Float32Array, right: Float32Array) => {
  const encoder = new AacEncoder(left, right);
  const frames = Array.from({ length: encoder.frames }, (_, i) => encoder.encode(i));
  return { frames, ...decodeAac(frames) };
};

describe('AacEncoder', () => {
  it('keeps different channels apart, and everything in its place', () => {
    const [left, right] = [tone(1, 440), tone(1, 3000, 0.3)];
    const decoded = roundTrip(left, right);
    expect(clearance(left, decoded.left)).toBeGreaterThan(24);
    expect(clearance(right, decoded.right)).toBeGreaterThan(20);
  });

  it('spends little on the side of a mono song', () => {
    const random = randomFrom(3);
    const [noise, other] = [0, 1].map(() => Float32Array.from({ length: RATE / 2 }, () => random() * 0.4 - 0.2));
    const bytes = (right: Float32Array) => {
      const encoder = new AacEncoder(noise, right);
      return Array.from({ length: encoder.frames }, (_, i) => encoder.encode(i).length).reduce((sum, length) => sum + length, 0);
    };
    expect(bytes(noise)).toBeLessThan(0.65 * bytes(other));
  });

  it('uses short blocks for sudden sounds, so that no noise comes before them', () => {
    const samples = new Float32Array(RATE / 2);
    const random = randomFrom(9);
    for (let i = 0; i < 2000; i++) samples[20000 + i] = (random() * 2 - 1) * 0.7 * Math.exp(-i / 400);
    const { left, kinds } = roundTrip(samples, samples);
    expect(kinds).toContain(2);
    // A short block reaches back 256 samples at most; a long one would reach back 2048.
    expect(Math.max(...left.subarray(16000, 19740).map(Math.abs))).toBeLessThan(1e-4);
  });

  it('stays within the largest frame that decoders have to take', () => {
    const random = randomFrom(5);
    const loud = () => Float32Array.from({ length: 8192 }, () => (random() < 0.5 ? -1 : 1));
    const { frames, left } = roundTrip(loud(), loud());
    expect(Math.max(...frames.map(frame => frame.length * 8))).toBeLessThanOrEqual(12288);
    expect(left.some(value => Math.abs(value) > 0.5)).toBe(true);
  });

  it('takes silence and songs that end in the middle of a frame', () => {
    const { frames, left } = roundTrip(new Float32Array(3000), new Float32Array(3000));
    expect(frames).toHaveLength(3);
    expect(left.every(value => value === 0)).toBe(true);
  });
});

interface Atom {
  type: string;
  from: number;
  to: number;
}

const atoms = (bytes: Uint8Array, from = 0, to = bytes.length): Atom[] => {
  const view = new DataView(bytes.buffer, bytes.byteOffset);
  const found: Atom[] = [];
  for (let at = from; at < to; ) {
    const size = view.getUint32(at);
    expect(size).toBeGreaterThanOrEqual(8);
    found.push({ type: String.fromCharCode(...bytes.subarray(at + 4, at + 8)), from: at + 8, to: at + size });
    at += size;
  }
  expect(found.at(-1)?.to).toBe(to);
  return found;
};

describe('Mp4Writer', () => {
  const make = (frames: number, rate: number) => {
    let file = new Uint8Array(0);
    const soundFrames = Math.ceil((frames / rate) * (RATE / 1024));
    const writer = new Mp4Writer({
      width: 1080,
      height: 1920,
      rate,
      frames,
      soundFrames,
      created: 0,
      write: (bytes, at) => {
        if (file.length < at + bytes.length) {
          const grown = new Uint8Array(at + bytes.length);
          grown.set(file);
          file = grown;
        }
        file.set(bytes, at);
      }
    });
    for (let i = 0; i < soundFrames; i++) writer.addSound(new Uint8Array(50 + (i % 7)).fill(200));
    for (let i = 0; i < frames; i++) writer.addPicture(new Uint8Array(100 + i).fill(i), i % (rate / 2) === 0, Uint8Array.of(1, 2, 3));
    writer.finish();
    return { file, soundFrames };
  };

  /** Finds a box by its path, taking the given one where there are several. */
  const find = (file: Uint8Array, path: string[], nth = 0): Atom => {
    let [from, to] = [0, file.length];
    let atom!: Atom;
    path.forEach(type => {
      const all = atoms(file, from, to).filter(each => each.type === type);
      atom = all[type === 'trak' ? nth : 0];
      expect(atom, type).toBeDefined();
      ({ from, to } = atom);
    });
    return atom;
  };

  it('puts the index first and has no edit lists', () => {
    const { file } = make(100, 60);
    expect(atoms(file).map(({ type }) => type)).toEqual(['ftyp', 'moov', 'free', 'free', 'mdat']);
    for (const nth of [0, 1]) {
      const track = find(file, ['moov', 'trak'], nth);
      expect(atoms(file, track.from, track.to).map(({ type }) => type)).toEqual(['tkhd', 'mdia']);
    }
  });

  it.each([
    [1, 30],
    [100, 60],
    [301, 30]
  ])('leads to every one of %i frames at %i a second', (frames, rate) => {
    const { file, soundFrames } = make(frames, rate);
    const view = new DataView(file.buffer);
    for (const nth of [0, 1]) {
      const table = (type: string) => find(file, ['moov', 'trak', 'mdia', 'minf', 'stbl', type], nth).from + 4;
      const count = view.getUint32(table('stsz') + 4);
      expect(count).toBe(nth ? soundFrames : frames);
      expect(view.getUint32(table('stts') + 4)).toBe(count);
      const runs = Array.from({ length: view.getUint32(table('stsc')) }, (_, i) => ({
        first: view.getUint32(table('stsc') + 4 + i * 12),
        each: view.getUint32(table('stsc') + 8 + i * 12)
      }));
      let sample = 0;
      for (let chunk = 1; chunk <= view.getUint32(table('stco')); chunk++) {
        let at = view.getUint32(table('stco') + chunk * 4);
        const { each } = runs.findLast(({ first }) => first <= chunk)!;
        for (let i = 0; i < each; i++, sample++) {
          const size = view.getUint32(table('stsz') + 8 + sample * 4);
          expect(size).toBe(nth ? 50 + (sample % 7) : 100 + sample);
          expect(file[at]).toBe(nth ? 200 : sample % 256);
          expect(file[at + size - 1]).toBe(nth ? 200 : sample % 256);
          at += size;
        }
      }
      expect(sample).toBe(count);
    }
  });
});

describe('Recording', () => {
  it('looks at the moment asked for, and finds silence outside the song', () => {
    const samples = new Float32Array(RATE);
    samples[RATE / 2] = 1;
    const recording = new Recording(samples, samples, RATE);
    // The wave ends a little after the moment itself, as a live one does.
    const { waveLeft } = recording.measure(0.5);
    expect(waveLeft.indexOf(1)).toBe(WAVE_SIZE - Math.round(0.025 * RATE));
    expect(recording.measure(0).waveLeft.every(value => value === 0)).toBe(true);
    expect(recording.measure(3).bass).toBe(0);
  });

  it('measures bass and levels as an analyser would', () => {
    const bass = tone(1, 60, 0.5);
    const live = new Recording(bass, bass, RATE).measure(0.5);
    // A Blackman window spreads a tone over about three bins, whose powers add up to a little less than it had.
    expect(live.bass).toBeGreaterThan(0.2);
    expect(live.bass).toBeLessThan(0.5);
    const loudest = live.spectrumLeft.indexOf(Math.max(...live.spectrumLeft));
    expect(loudest * live.binWidth).toBeCloseTo(60, -1);
  });
});

describe('videoScene', () => {
  const shapesFor = (change: Partial<Settings>) => {
    const settings = { ...DEFAULT_SETTINGS, ...change };
    const silence = new Float32Array(RATE);
    const live = new Recording(silence, silence, RATE).measure(0);
    return new Picture(live).next(live, settings, { dt: 1 / 60, calm: false, playing: true, hold: true });
  };
  const moment = { title: 'Song', duration: 605, position: 61, notes: null };

  it('writes the title and time that were asked for', () => {
    const words = (change: Partial<Settings>) => videoScene(shapesFor(change), moment, 1080).scene.words.map(({ text }) => text);
    expect(words({})).toEqual(['Song', '1:01']);
    expect(words({ videoTime: 'both' })).toEqual(['Song', '1:01 / 10:05']);
    expect(words({ videoTime: 'off', videoTitle: false })).toEqual([]);
  });

  it('looks the same at 4K as at 1080p, unless finer dots are wanted', () => {
    const look = (change: Partial<Settings>, short: number) => {
      const { settings, detail } = videoScene(shapesFor({ pixelSize: 2, lineThickness: 3, ...change }), moment, short).scene;
      return [settings.pixelSize, settings.lineThickness, detail];
    };
    expect(look({}, 1080)).toEqual([2, 3, 1]);
    expect(look({}, 2160)).toEqual([4, 3, 1]);
    expect(look({ videoFineDots: true }, 2160)).toEqual([2, 6, 2]);
    expect(look({ dither: false }, 2160)).toEqual([1, 6, 2]);
  });
});

describe('dots for Instagram and TikTok', () => {
  it('are never single pixels, though lines keep their width', () => {
    const settings = { ...DEFAULT_SETTINGS, videoSite: 'social' as const, videoFineDots: true, pixelSize: 1, lineThickness: 4 };
    const silence = new Float32Array(100);
    const live = new Recording(silence, silence, RATE).measure(0);
    const shapes = new Picture(live).next(live, settings, { dt: 1 / 60, calm: false, playing: true, hold: true });
    const { scene } = videoScene(shapes, { title: '', duration: 1, position: 0, notes: null }, 1080);
    expect([scene.settings.pixelSize, scene.settings.lineThickness, scene.detail]).toEqual([2, 2, 0.5]);
  });
});

describe('limits of the sites', () => {
  const social: Settings = { ...DEFAULT_SETTINGS, videoSite: 'social', videoSize: '4k', videoShape: 'tall' };

  it('keeps to what Instagram takes, whatever the size and length', () => {
    expect(videoPixels(social)).toEqual({ width: 1080, height: 1920 });
    for (const seconds of [5, 60, 240, 899]) {
      expect(videoBitrate(social, seconds)).toBeGreaterThan(1e6);
      expect(videoBitrate(social, seconds)).toBeLessThanOrEqual(25e6);
    }
    expect(videoBytes(social, 150)).toBeLessThan(300e6);
    // The estimate has to own up to what single dots cost.
    expect(videoBytes(social, 240)).toBeGreaterThan(300e6);
    expect(videoBytes({ ...social, pixelSize: 4 }, 240)).toBeLessThan(300e6);
  });

  it('allows 4K for YouTube', () => {
    expect(videoPixels({ ...social, videoSite: 'youtube' })).toEqual({ width: 2160, height: 3840 });
  });
});

describe('fitText', () => {
  const measure = (text: string) => text.length * 0.5;

  it('fills the width with short text and breaks up long text', () => {
    expect(fitText('Song', 100, 1000, measure)).toEqual({ size: 50, lines: ['Song'] });
    const { size, lines } = fitText('One rather long title of a song', 100, 60, measure);
    expect(lines.length).toBeGreaterThan(1);
    expect(lines.join(' ')).toBe('One rather long title of a song');
    expect(Math.max(...lines.map(measure)) * size).toBeLessThanOrEqual(100.001);
  });

  it('copes with nothing to show', () => {
    expect(fitText('  ', 100, 100, measure).lines).toEqual([]);
  });
});

describe('VideoFile', () => {
  let folder = '';
  beforeEach(async () => {
    folder = await mkdtemp(join(tmpdir(), 'visux-'));
  });
  afterEach(() => rm(folder, { recursive: true }));

  it('replaces an older video only once the new one is whole', async () => {
    const path = join(folder, 'a.mp4');
    await writeFile(path, 'old');
    const video = new VideoFile();
    expect(await video.start(path)).toBe('a.mp4');
    await video.write(Uint8Array.of(3, 4), 2);
    await video.write(Uint8Array.of(1, 2), 0);
    expect(await readFile(path, 'utf8')).toBe('old');
    await video.finish();
    expect([...(await readFile(path))]).toEqual([1, 2, 3, 4]);
    expect(await readdir(folder)).toEqual(['a.mp4']);
  });

  it('leaves nothing behind when given up', async () => {
    const video = new VideoFile();
    for (const giveUp of [() => video.cancel(), async () => video.drop()]) {
      await video.start(join(folder, 'b.mp4'));
      await video.write(Uint8Array.of(1), 0);
      await giveUp();
      expect(await readdir(folder)).toEqual([]);
      expect(video.busy).toBe(false);
      await expect(video.write(Uint8Array.of(1), 0)).rejects.toThrow();
    }
  });

  it('adds a missing ending without touching other files', async () => {
    expect(await asMp4('/x/y.MP4')).toBe('/x/y.MP4');
    expect(await asMp4(join(folder, 'c'))).toBe(join(folder, 'c.mp4'));
    await writeFile(join(folder, 'c.mp4'), '');
    expect(await asMp4(join(folder, 'c'))).toBe(join(folder, 'c (2).mp4'));
  });

  it('suggests names that every file system takes', () => {
    expect(fileNameFor('AC/DC \n – Song')).toBe('AC DC – Song.mp4');
    expect(fileNameFor('../.hidden')).toBe('hidden.mp4');
    expect(fileNameFor(' .. ')).toBe('Visux video.mp4');
    expect(Buffer.byteLength(fileNameFor('é'.repeat(300)))).toBeLessThan(230);
  });
});
