import { describe, expect, it } from 'vitest';
import { ANALYSIS_RATE, analyze, type Note } from '../src/renderer/src/notes/analyze.ts';
import { accuracy, kick, noiseHit, play, randomFrom, sequence } from './synth.ts';

const seconds = (length: number) => new Float32Array(Math.round(length * ANALYSIS_RATE));
const audible = (notes: Note[]) => notes.filter(note => note.confidence > 0.3);

const bassline = sequence([33, 33, 36, 31, 29, 29, 40, 38], 0.5);
const lead = sequence([69, 72, 76, 74, 72, 67, 64, 69, 81, 79, 76, 72, 74, 76, 69, 67], 0.25);

describe('analyze', () => {
  it('finds nothing in silence', () => {
    expect(analyze(seconds(2), seconds(2))).toEqual({ bass: [], melody: [] });
  });

  it('copes with an empty buffer', () => {
    expect(analyze(seconds(0), seconds(0))).toEqual({ bass: [], melody: [] });
  });

  it('names single tones across both ranges', () => {
    for (const pitch of [24, 27, 33, 40, 47, 54]) {
      const audio = seconds(1.5);
      play(audio, sequence([pitch], 1.5), 'saw', 0.3);
      expect(accuracy(sequence([pitch], 1.5), analyze(audio, audio).bass), `bass ${pitch}`).toBeGreaterThan(0.9);
    }
    for (const pitch of [56, 64, 76, 88, 95]) {
      const audio = seconds(1.5);
      play(audio, sequence([pitch], 1.5), 'saw', 0.3);
      expect(accuracy(sequence([pitch], 1.5), analyze(audio, audio).melody), `melody ${pitch}`).toBeGreaterThan(0.9);
    }
  });

  it('separates a sub bass from a lead', () => {
    const audio = seconds(4);
    play(audio, bassline, 'sine', 0.4);
    play(audio, lead, 'saw', 0.2);
    const lines = analyze(audio, audio);
    expect(accuracy(bassline, lines.bass)).toBeGreaterThan(0.85);
    expect(accuracy(lead, lines.melody)).toBeGreaterThan(0.85);
  });

  it('holds up under drums and a distorted bass', () => {
    const audio = seconds(4);
    const random = randomFrom(1);
    play(audio, bassline, 'sine', 0.3, 1);
    play(audio, lead, 'square', 0.22);
    for (let t = 0; t < 4; t += 0.5) kick(audio, t, 0.7);
    for (let t = 0.25; t < 4; t += 0.5) noiseHit(audio, t, 0.12, 0.35, random);
    for (let t = 0; t < 4; t += 0.125) noiseHit(audio, t, 0.03, 0.15, random);
    const lines = analyze(audio, audio);
    expect(accuracy(bassline, lines.bass)).toBeGreaterThan(0.75);
    expect(accuracy(lead, lines.melody)).toBeGreaterThan(0.7);
  });

  it('hears a lead whose channels would cancel out in mono', () => {
    const left = seconds(4);
    play(left, lead, 'saw', 0.3);
    expect(accuracy(lead, analyze(left, left.map(value => -value)).melody)).toBeGreaterThan(0.85);
  });

  it('adjusts to a song that is not tuned to A440', () => {
    const audio = seconds(4);
    play(audio, lead, 'saw', 0.3, 0, 0.35);
    expect(accuracy(lead, analyze(audio, audio).melody)).toBeGreaterThan(0.85);
  });

  it('names a clipped sub by its fundamental, not its harmonics', () => {
    const audio = seconds(4);
    const sub = sequence([27, 26, 27, 30], 1, 0.05);
    play(audio, sub, 'sine', 0.4, 1.5);
    expect(accuracy(sub, analyze(audio, audio).bass)).toBeGreaterThan(0.85);
  });

  it('counts repeated notes separately', () => {
    const audio = seconds(4);
    const repeated = sequence([69, 69, 69, 69, 69, 69, 69, 69], 0.5, 0.1);
    play(audio, repeated, 'saw', 0.3);
    expect(audible(analyze(audio, audio).melody)).toHaveLength(8);
  });

  it('starts notes when they are struck, even under a kick', () => {
    const audio = seconds(4.5);
    const played = bassline.map(note => ({ ...note, start: note.start + 0.2, end: note.end + 0.2 }));
    play(audio, played, 'sine', 0.4, 1);
    for (const note of played) kick(audio, note.start, 0.6);
    const { bass } = analyze(audio, audio);
    const late = played.map(note => Math.min(...bass.map(found => Math.abs(found.start - note.start)))).sort((a, b) => a - b);
    expect(late[Math.floor(late.length * 0.75)]).toBeLessThan(0.02);
  });

  it('gives noise a low confidence', () => {
    const audio = seconds(4);
    const random = randomFrom(2);
    for (let i = 0; i < audio.length; i++) audio[i] = (random() * 2 - 1) * 0.3;
    play(audio, lead, 'saw', 0.3);
    const buried = analyze(audio, audio).melody;
    const clean = seconds(4);
    play(clean, lead, 'saw', 0.3);
    const mean = (notes: Note[]) => notes.reduce((sum, note) => sum + note.confidence, 0) / Math.max(1, notes.length);
    expect(mean(buried)).toBeLessThan(mean(analyze(clean, clean).melody));
  });
});
