import { describe, expect, it } from 'vitest';
import { BeatDetector } from '../src/renderer/src/audio/beat.ts';

/** Bass energy for a kick on every beat, over an optional constant bass. */
const run = (bpm: number, options: { fps?: number; seconds?: number; sustained?: number; gain?: number; sensitivity?: number } = {}) => {
  const { fps = 60, seconds = 10, sustained = 0, gain = 0.8, sensitivity = 0.5 } = options;
  const detector = new BeatDetector();
  const beats: number[] = [];
  for (let frame = 0; frame < seconds * fps; frame++) {
    const time = frame / fps;
    const since = time % (60 / bpm);
    const kick = gain * Math.min(1, since / 0.02) * Math.exp(-since * 12);
    if (detector.update(sustained + kick, time, sensitivity) > 0) beats.push(time);
  }
  return beats;
};

const expected = (bpm: number, seconds = 10) => (seconds * bpm) / 60;

describe('BeatDetector', () => {
  it.each([70, 100, 128, 140, 174])('counts every kick at %i bpm', bpm => {
    expect(Math.abs(run(bpm).length - expected(bpm))).toBeLessThanOrEqual(1);
  });

  it('gives the same count at 30, 60 and 144 fps', () => {
    for (const fps of [30, 60, 144]) expect(Math.abs(run(128, { fps }).length - expected(128))).toBeLessThanOrEqual(1);
  });

  it('hears kicks over a sustained 808', () => {
    expect(Math.abs(run(140, { sustained: 0.3, gain: 0.5 }).length - expected(140))).toBeLessThanOrEqual(1);
  });

  it('stays quiet for silence and for a steady tone', () => {
    const detector = new BeatDetector();
    for (let i = 0; i < 300; i++) expect(detector.update(0, i / 60, 1)).toBe(0);
    detector.reset();
    detector.update(0.6, 0, 1);
    for (let i = 1; i < 300; i++) expect(detector.update(0.6 + 0.01 * Math.sin(i), i / 60, 0.5)).toBe(0);
  });

  it('never fires twice within the minimum gap', () => {
    const beats = run(400, { sensitivity: 1 });
    for (let i = 1; i < beats.length; i++) expect(beats[i] - beats[i - 1]).toBeGreaterThanOrEqual(0.2);
  });

  it('finds at least as many beats when more sensitive', () => {
    const quiet = { sustained: 0.4, gain: 0.12 };
    expect(run(120, { ...quiet, sensitivity: 1 }).length).toBeGreaterThanOrEqual(run(120, { ...quiet, sensitivity: 0 }).length);
  });
});
