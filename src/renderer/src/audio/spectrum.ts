import { FFT } from '../notes/fft.ts';

/** Seconds over which the newest samples fade in. Shorter reacts sooner, but bass spills into the bars above it. */
const FADE_IN = 0.015;
/** An AnalyserNode's window averages this, so levels read the same as one's. */
const WINDOW_MEAN = 0.42;

/**
 * Weights for the latest `size` samples, oldest first: nearly full weight for what was just heard, then a
 * long fade into the past. An AnalyserNode's window peaks in its middle instead, so a sound has to be
 * half a window old, about 85 ms, before it shows properly. This takes about 40 ms and tells notes apart as well.
 */
export const recentWindow = (size: number, sampleRate: number): Float64Array => {
  const fade = Math.min(size / 2, Math.round(FADE_IN * sampleRate));
  const weights = Float64Array.from({ length: size }, (_, i) => {
    const age = size - i - 0.5;
    const turn = age < fade ? 1 - age / fade : (age - fade) / (size - fade);
    return Math.cos((turn * Math.PI) / 2) ** 4;
  });
  const mean = weights.reduce((sum, weight) => sum + weight, 0) / size;
  return weights.map(weight => (weight * WINDOW_MEAN) / mean);
};

/** Measures the spectrum of a stereo signal, favouring the newest sound. */
export class Spectrum {
  private readonly fft: FFT;
  private readonly window: Float64Array;
  private readonly re: Float64Array;
  private readonly im: Float64Array;

  constructor(
    private readonly size: number,
    sampleRate: number
  ) {
    this.fft = new FFT(size);
    this.window = recentWindow(size, sampleRate);
    this.re = new Float64Array(size);
    this.im = new Float64Array(size);
  }

  /** Reads the latest samples, oldest first, and fills `outLeft` and `outRight` with decibels per bin. */
  measure(left: Float32Array, right: Float32Array, outLeft: Float32Array, outRight: Float32Array): void {
    const { size, window, re, im } = this;
    for (let i = 0; i < size; i++) {
      re[i] = left[i] * window[i];
      im[i] = right[i] * window[i];
    }
    // Both channels go through one FFT, as its real and imaginary parts, and are pulled apart after it.
    this.fft.transform(re, im);
    const decibels = (a: number, b: number) => 10 * Math.log10((a * a + b * b) / (4 * size * size));
    for (let bin = 0; bin < size / 2; bin++) {
      const mirror = (size - bin) % size;
      outLeft[bin] = decibels(re[bin] + re[mirror], im[bin] - im[mirror]);
      outRight[bin] = decibels(im[bin] + im[mirror], re[mirror] - re[bin]);
    }
  }
}
