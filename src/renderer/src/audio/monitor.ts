import { FFT } from '../notes/fft.ts';
import { recentWindow } from './spectrum.ts';

/** The ends of the monitor's scale, in dBFS. */
export const MONITOR_FLOOR = -66;
export const MONITOR_TOP = 6;

/** Where the parts of a song mostly sit, in hertz. They are ranges: whatever sounds inside one counts. */
export const ZONES = [
  { name: 'Sub', low: 20, high: 60 },
  { name: 'Kick', low: 60, high: 130 },
  { name: 'Snare', low: 130, high: 300 },
  { name: 'Melody', low: 300, high: 5000 },
  { name: 'Hi-hats', low: 5000, high: 20000 }
] as const;

/**
 * Bass notes need a long stretch of sound to tell apart, while a hi-hat is over so soon that a long stretch
 * would water it down. So each range of frequencies, up to `below` hertz, gets a length that suits it.
 */
const LENGTHS = [
  { size: 8192, below: 200 },
  { size: 4096, below: 800 },
  { size: 2048, below: 3200 },
  { size: 1024, below: Infinity }
];

/** Stands in for silence, so that logarithms stay finite. */
const NOTHING = 1e-20;

/** The power spectrum of a short stretch of sound, up to one frequency. */
class Stretch {
  private readonly fft: FFT;
  private readonly weights: Float64Array;
  private readonly re: Float64Array;
  private readonly im: Float64Array;
  /** Power per bin, the mean of both channels, and the same in decibels. */
  private readonly power: Float64Array;
  private readonly decibels: Float64Array;
  /** What turns the height of a peak, and a sum of bins, into the squared amplitude of a tone. */
  private readonly peakScale: number;
  private readonly sumScale: number;
  private readonly binWidth: number;

  constructor(
    readonly size: number,
    readonly below: number,
    sampleRate: number
  ) {
    this.fft = new FFT(size);
    this.weights = recentWindow(size, sampleRate);
    this.re = new Float64Array(size);
    this.im = new Float64Array(size);
    this.binWidth = sampleRate / size;
    const bins = Math.min(size / 2, Math.ceil((below * 1.5) / this.binWidth) + 3);
    this.power = new Float64Array(bins);
    this.decibels = new Float64Array(bins);
    const sum = this.weights.reduce((total, weight) => total + weight, 0);
    const squares = this.weights.reduce((total, weight) => total + weight * weight, 0);
    this.peakScale = 10 * Math.log10(4 / (sum * sum));
    this.sumScale = 4 / (size * squares);
  }

  /** @param end how many of the newest samples to leave out */
  measure(left: Float32Array, right: Float32Array, end: number): void {
    const { size, weights, re, im, power, decibels } = this;
    const from = left.length - end - size;
    for (let i = 0; i < size; i++) {
      re[i] = left[from + i] * weights[i];
      im[i] = right[from + i] * weights[i];
    }
    this.fft.transform(re, im);
    for (let bin = 0; bin < power.length; bin++) {
      const mirror = (size - bin) % size;
      // One FFT holds both channels; their powers add up to half of a bin and its mirror image.
      power[bin] = (re[bin] ** 2 + im[bin] ** 2 + re[mirror] ** 2 + im[mirror] ** 2) / 4 + NOTHING;
      decibels[bin] = 10 * Math.log10(power[bin]);
    }
  }

  /** Everything between two frequencies added up, as the squared amplitude of a tone that loud. */
  total(low: number, high: number): number {
    const { power, binWidth } = this;
    const from = low / binWidth;
    const to = Math.min(power.length - 0.5, high / binWidth);
    let sum = 0;
    for (let bin = Math.max(0, Math.round(from)); bin <= Math.min(power.length - 1, Math.round(to)); bin++) {
      sum += power[bin] * Math.max(0, Math.min(to, bin + 0.5) - Math.max(from, bin - 0.5));
    }
    return sum * this.sumScale;
  }

  /** The highest point between two frequencies in decibels, reading between the bins. */
  highest(low: number, high: number): number {
    const { decibels, binWidth } = this;
    const last = decibels.length - 2;
    const from = Math.min(last, Math.max(1, low / binWidth));
    const to = Math.min(last, Math.max(1, high / binWidth));
    const at = (place: number) => {
      const bin = Math.min(last, Math.max(1, Math.round(place)));
      const [a, b, c] = [decibels[bin - 1], decibels[bin], decibels[bin + 1]];
      const off = place - bin;
      return b + (off * (c - a)) / 2 + (off * off * (a - 2 * b + c)) / 2;
    };
    let best = Math.max(at(from), at(to));
    for (let bin = Math.floor(from); bin <= Math.ceil(to); bin++) {
      const [a, b, c] = [decibels[bin - 1], decibels[bin], decibels[bin + 1]];
      if (!(b >= a && b >= c) || a - 2 * b + c === 0) continue;
      const top = bin + (0.5 * (a - c)) / (a - 2 * b + c);
      if (top >= from && top <= to) best = Math.max(best, at(top));
    }
    return best + this.peakScale;
  }
}

/**
 * Measures how loud each bar's frequencies are, with nothing smoothed or shaped. Levels are in dBFS: a
 * full-scale tone in both channels reads 0. Every sample is looked at, not only those a frame happens to catch.
 */
export class Monitor {
  /** Decibels per bar now, and the highest since the last reset. */
  levels = new Float32Array(0);
  peaks = new Float32Array(0);
  /** The same for each of ZONES. */
  readonly zoneLevels = new Float32Array(ZONES.length).fill(-Infinity);
  readonly zonePeaks = new Float32Array(ZONES.length).fill(-Infinity);
  low = 0;
  high = 0;

  private readonly stretches: Stretch[];

  constructor(sampleRate: number) {
    this.stretches = LENGTHS.map(({ size, below }) => new Stretch(size, below, sampleRate));
  }

  reset(): void {
    this.peaks.fill(-Infinity);
    this.zonePeaks.fill(-Infinity);
  }

  /** The frequency at a bar's left edge. The bars split the range into equal parts of an octave. */
  edge(bar: number): number {
    return this.low * (this.high / this.low) ** (bar / this.levels.length);
  }

  /**
   * @param left the latest samples, oldest first, at least 8192 of them
   * @param arrived how many are new since the last call
   * @param hold whether to raise the peaks
   */
  update(left: Float32Array, right: Float32Array, arrived: number, bars: { count: number; low: number; high: number }, hold: boolean): void {
    const { count, low, high } = bars;
    if (this.levels.length !== count || this.low !== low || this.high !== high) {
      this.levels = new Float32Array(count);
      this.peaks = new Float32Array(count).fill(-Infinity);
      this.low = low;
      this.high = high;
    }
    const { levels, peaks, zoneLevels, zonePeaks } = this;
    levels.fill(-Infinity);
    const zones = new Float64Array(ZONES.length);
    let above = 0;
    for (const stretch of this.stretches) {
      const { size, below } = stretch;
      const inZone = new Float64Array(ZONES.length);
      // Overlapping by three quarters, so that no hit falls between two readings.
      for (let end = 0; end === 0 || (end < arrived && end + size <= left.length); end += size / 4) {
        stretch.measure(left, right, end);
        for (let bar = 0; bar < count; bar++) {
          const from = this.edge(bar);
          const to = this.edge(bar + 1);
          const middle = Math.sqrt(from * to);
          if (middle < above || middle >= below) continue;
          // A tone counts in full wherever in the bar it is, and noise by all of its energy.
          levels[bar] = Math.max(levels[bar], stretch.highest(from, to), 10 * Math.log10(stretch.total(from, to)));
        }
        ZONES.forEach((zone, i) => {
          const from = Math.max(above, zone.low);
          const to = Math.min(below, zone.high);
          if (from < to) inZone[i] = Math.max(inZone[i], stretch.total(from, to));
        });
      }
      inZone.forEach((power, i) => (zones[i] += power));
      above = below;
    }
    zones.forEach((power, i) => (zoneLevels[i] = 10 * Math.log10(power)));
    if (!hold) return;
    for (let bar = 0; bar < count; bar++) peaks[bar] = Math.max(peaks[bar], levels[bar]);
    zoneLevels.forEach((level, i) => (zonePeaks[i] = Math.max(zonePeaks[i], level)));
  }
}

/** How far up the scale a level is, from 0 to 1. */
export const monitorHeight = (decibels: number): number =>
  Math.min(1, Math.max(0, (decibels - MONITOR_FLOOR) / (MONITOR_TOP - MONITOR_FLOOR)));
