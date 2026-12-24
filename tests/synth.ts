import { ANALYSIS_RATE, type Note } from '../src/renderer/src/notes/analyze.ts';

export type Voice = 'sine' | 'saw' | 'square';

export interface Played {
  pitch: number;
  start: number;
  end: number;
}

/** A repeatable random source in 0..1, so tests never flake. */
export const randomFrom = (seed: number) => () => {
  seed = (seed * 1664525 + 1013904223) >>> 0;
  return seed / 2 ** 32;
};

/** Adds band-limited notes to a buffer; drive above 0 clips them like a distorted 808. */
export const play = (out: Float32Array, notes: Played[], voice: Voice, gain: number, drive = 0, detune = 0) => {
  for (const { pitch, start, end } of notes) {
    const frequency = 440 * 2 ** ((pitch - 69 + detune) / 12);
    const partials = voice === 'sine' ? 1 : Math.min(30, Math.floor(ANALYSIS_RATE / 2 / frequency));
    const last = Math.min(out.length, Math.round(end * ANALYSIS_RATE));
    for (let i = Math.round(start * ANALYSIS_RATE); i < last; i++) {
      const t = i / ANALYSIS_RATE - start;
      let value = 0;
      for (let h = 1; h <= partials; h += voice === 'square' ? 2 : 1) value += Math.sin(2 * Math.PI * frequency * h * t) / h;
      if (drive) value = Math.tanh(value * (1 + drive * 6));
      out[i] += value * gain * Math.min(1, t / 0.005, (end - start - t) / 0.01);
    }
  }
};

export const kick = (out: Float32Array, at: number, gain: number) => {
  let phase = 0;
  for (let i = 0; i < 0.25 * ANALYSIS_RATE; i++) {
    const t = i / ANALYSIS_RATE;
    phase += (2 * Math.PI * (45 + 160 * Math.exp(-t * 35))) / ANALYSIS_RATE;
    const at0 = Math.round(at * ANALYSIS_RATE) + i;
    if (at0 < out.length) out[at0] += Math.sin(phase) * Math.exp(-t * 14) * gain;
  }
};

export const noiseHit = (out: Float32Array, at: number, length: number, gain: number, random: () => number) => {
  for (let i = 0; i < length * ANALYSIS_RATE; i++) {
    const at0 = Math.round(at * ANALYSIS_RATE) + i;
    if (at0 < out.length) out[at0] += (random() * 2 - 1) * gain * Math.exp((-4 * i) / (length * ANALYSIS_RATE));
  }
};

/** The share of played time where the detected note has the right pitch. */
export const accuracy = (played: Played[], found: Note[]): number => {
  let right = 0;
  let total = 0;
  for (const note of played) {
    for (let t = note.start + 0.03; t < note.end - 0.03; t += 0.01) {
      total++;
      if (found.some(other => t >= other.start && t < other.end && other.pitch === note.pitch)) right++;
    }
  }
  return right / total;
};

export const sequence = (pitches: number[], length: number, gap = 0.02, from = 0): Played[] =>
  pitches.map((pitch, i) => ({ pitch, start: from + i * length, end: from + (i + 1) * length - gap }));
