import { FFT } from '../notes/fft.ts';
import { BASS_BELOW, BASS_FFT_SIZE, DISPLAY_LEAD, SPECTRUM_LEAD, SPECTRUM_SIZE, WAVE_LEAD, WAVE_SIZE, type LiveAudio } from './live.ts';
import { Spectrum } from './spectrum.ts';

/** Fills `out` with the samples just before `end`, and silence where there are none. */
const before = (out: Float32Array, samples: Float32Array, end: number) => {
  const from = end - out.length;
  const first = Math.min(out.length, Math.max(0, -from));
  const last = Math.max(first, Math.min(out.length, samples.length - from));
  out.fill(0, 0, first);
  out.set(samples.subarray(from + first, from + last), first);
  out.fill(0, last);
};

/**
 * Measures a whole decoded song at any moment, as AudioEngine does while playing one. The loudness is left
 * out, as videos don't show it.
 */
export class Recording {
  private readonly live: LiveAudio;
  private readonly spectra: Spectrum;
  private readonly fft = new FFT(BASS_FFT_SIZE);
  /** The window an AnalyserNode uses. */
  private readonly window = Float64Array.from({ length: BASS_FFT_SIZE }, (_, i) => {
    const turn = (2 * Math.PI * i) / BASS_FFT_SIZE;
    return 0.42 - 0.5 * Math.cos(turn) + 0.08 * Math.cos(2 * turn);
  });
  private readonly re = new Float64Array(BASS_FFT_SIZE);
  private readonly im = new Float64Array(BASS_FFT_SIZE);

  constructor(
    private readonly left: Float32Array,
    private readonly right: Float32Array,
    private readonly sampleRate: number
  ) {
    this.spectra = new Spectrum(SPECTRUM_SIZE, sampleRate);
    this.live = {
      spectrumLeft: new Float32Array(SPECTRUM_SIZE / 2),
      spectrumRight: new Float32Array(SPECTRUM_SIZE / 2),
      recentLeft: new Float32Array(SPECTRUM_SIZE),
      recentRight: new Float32Array(SPECTRUM_SIZE),
      waveLeft: new Float32Array(WAVE_SIZE),
      waveRight: new Float32Array(WAVE_SIZE),
      bass: 0,
      loudness: -Infinity,
      binWidth: sampleRate / SPECTRUM_SIZE,
      sampleRate,
      time: 0
    };
  }

  /** @param time the place in the song, in seconds, that is heard as the picture shows */
  measure(time: number): LiveAudio {
    const { live, left, right, sampleRate } = this;
    // As far ahead as the live picture looks, less the time that one takes to appear.
    const spectrumEnd = Math.round((time + SPECTRUM_LEAD - DISPLAY_LEAD) * sampleRate);
    const waveEnd = Math.round((time + WAVE_LEAD - DISPLAY_LEAD) * sampleRate);
    before(live.recentLeft, left, spectrumEnd);
    before(live.recentRight, right, spectrumEnd);
    this.spectra.measure(live.recentLeft, live.recentRight, live.spectrumLeft, live.spectrumRight);
    before(live.waveLeft, left, waveEnd);
    before(live.waveRight, right, waveEnd);
    live.bass = this.bass(live.waveLeft, live.waveRight);
    live.time = time;
    return live;
  }

  private bass(left: Float32Array, right: Float32Array): number {
    const { re, im, window } = this;
    const from = left.length - BASS_FFT_SIZE;
    for (let i = 0; i < BASS_FFT_SIZE; i++) re[i] = ((left[from + i] + right[from + i]) / 2) * window[i];
    im.fill(0);
    this.fft.transform(re, im);
    const width = this.sampleRate / BASS_FFT_SIZE;
    let power = 0;
    for (let bin = 1; bin * width < BASS_BELOW; bin++) power += (re[bin] ** 2 + im[bin] ** 2) / BASS_FFT_SIZE ** 2;
    return 2 * Math.sqrt(power);
  }
}
