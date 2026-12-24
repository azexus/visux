export const WAVE_SIZE = 4096;
/** Long enough to tell sub-bass notes apart. */
export const SPECTRUM_SIZE = 8192;
export const BASS_FFT_SIZE = 2048;
/** Where the bass that beats are found in ends, in hertz. */
export const BASS_BELOW = 150;
/** How much earlier the picture has to be worked out than heard: it takes a frame or so to appear. */
export const DISPLAY_LEAD = 0.02;
/** The spectrum looks back over a stretch of sound, so it lags by about this much. */
export const SPECTRUM_LEAD = 0.06;
/** The same for the waveform and the beat, which follow the sound more closely. */
export const WAVE_LEAD = 0.045;

/** What the sound is like at one moment. */
export interface LiveAudio {
  /** Decibels per bin. */
  spectrumLeft: Float32Array<ArrayBuffer>;
  spectrumRight: Float32Array<ArrayBuffer>;
  /** The samples behind the spectrum, oldest first. */
  recentLeft: Float32Array<ArrayBuffer>;
  recentRight: Float32Array<ArrayBuffer>;
  /** The latest samples, oldest first. */
  waveLeft: Float32Array<ArrayBuffer>;
  waveRight: Float32Array<ArrayBuffer>;
  /** Bass amplitude, 0 to about 1. */
  bass: number;
  /** Momentary loudness in LUFS, or -Infinity in silence. */
  loudness: number;
  binWidth: number;
  sampleRate: number;
  /** The audio clock, in seconds, when this was measured. */
  time: number;
}
