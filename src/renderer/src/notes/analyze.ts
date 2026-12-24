import { FFT } from './fft.ts';

export interface Note {
  /** MIDI note number. */
  pitch: number;
  start: number;
  end: number;
  /** 0 is a guess, 1 is certain. */
  confidence: number;
}

export interface NoteLines {
  bass: Note[];
  melody: Note[];
}

/** The rate analyze() expects its audio at. */
export const ANALYSIS_RATE = 22050;
/** Part of the cache key: raise it whenever a change here alters the results. */
export const ANALYSIS_VERSION = 2;

/** B0–G3. Modern subs often sit below E1; without room for them, their harmonics get named instead. */
export const BASS_RANGE = { low: 23, high: 55 };
/** G3–C7. */
export const MELODY_RANGE = { low: 55, high: 96 };

const HOP_SECONDS = 512 / ANALYSIS_RATE;
/** Frames in the running median that removes drum hits. */
const MEDIAN_FRAMES = 5;

interface LineConfig {
  low: number;
  high: number;
  rate: number;
  size: number;
  window: number;
  harmonics: number;
  /** How much each further harmonic counts. */
  decay: number;
  maxFrequency: number;
  /** Cost of changing pitch: fixed, plus an amount per semitone up to an octave. */
  jump: number;
  perSemitone: number;
  /** Cost of starting or ending a note. */
  gate: number;
  /** Salience, relative to the song's strong frames, below which silence wins. */
  floor: number;
}

const BASS: LineConfig = {
  ...BASS_RANGE,
  rate: ANALYSIS_RATE / 4,
  size: 4096,
  window: 1280,
  harmonics: 6,
  decay: 0.75,
  maxFrequency: 1000,
  jump: 0.45,
  perSemitone: 0.012,
  gate: 0.3,
  floor: 0.3
};

const MELODY: LineConfig = {
  ...MELODY_RANGE,
  rate: ANALYSIS_RATE,
  size: 4096,
  window: 2560,
  harmonics: 8,
  decay: 0.8,
  maxFrequency: 7000,
  jump: 0.45,
  perSemitone: 0.02,
  gate: 0.25,
  floor: 0.32
};

const midiOf = (frequency: number) => 69 + 12 * Math.log2(frequency / 440);

/** Low-passes and keeps every 4th sample. */
const decimate4 = (input: Float32Array): Float32Array => {
  const taps = 63;
  const middle = (taps - 1) / 2;
  const kernel = new Float64Array(taps);
  let sum = 0;
  for (let i = 0; i < taps; i++) {
    const x = i - middle;
    const cutoff = 0.21; // of the input rate's Nyquist, just under the new one
    const sinc = x === 0 ? cutoff : Math.sin(Math.PI * cutoff * x) / (Math.PI * x);
    kernel[i] = sinc * (0.54 - 0.46 * Math.cos((2 * Math.PI * i) / (taps - 1)));
    sum += kernel[i];
  }
  const output = new Float32Array(Math.ceil(input.length / 4));
  for (let i = 0; i < output.length; i++) {
    let value = 0;
    for (let k = 0; k < taps; k++) value += kernel[k] * (input[i * 4 + k - middle] ?? 0);
    output[i] = value / sum;
  }
  return output;
};

interface Spectra {
  frames: number;
  /** Bins kept per frame. */
  bins: number;
  data: Float32Array;
}

/**
 * Compressed magnitudes with the local noise floor removed. Both channels go through one FFT and
 * are added as energy, so a wide chorus or flanger can't cancel itself out as it would in a mono mix.
 */
const spectra = (left: Float32Array, right: Float32Array, config: LineConfig, report: (done: number) => void): Spectra => {
  const { size, window: length, rate, maxFrequency } = config;
  const hop = HOP_SECONDS * rate;
  const frames = Math.max(1, Math.ceil(left.length / hop));
  const bins = Math.min(size / 2, Math.ceil((maxFrequency / rate) * size));
  const fft = new FFT(size);
  const re = new Float64Array(size);
  const im = new Float64Array(size);
  const taper = Float64Array.from({ length }, (_, i) => (0.5 - 0.5 * Math.cos((2 * Math.PI * i) / length)) * (2 / length));
  const data = new Float32Array(frames * bins);
  // About 3 semitones either side at the bottom of the range, wider than any single peak.
  const reach = Math.max(6, Math.round((3 * size) / length));
  const prefix = new Float64Array(bins + 1);
  for (let frame = 0; frame < frames; frame++) {
    const first = Math.round(frame * hop) - length / 2;
    re.fill(0);
    im.fill(0);
    for (let i = Math.max(0, -first); i < length && first + i < left.length; i++) {
      re[i] = left[first + i] * taper[i];
      im[i] = right[first + i] * taper[i];
    }
    fft.transform(re, im);
    const offset = frame * bins;
    for (let k = 0; k < bins; k++) {
      const mirror = (size - k) % size;
      const power = (re[k] * re[k] + im[k] * im[k] + re[mirror] * re[mirror] + im[mirror] * im[mirror]) / 2;
      const value = Math.pow(power, 0.3);
      data[offset + k] = value;
      prefix[k + 1] = prefix[k] + value;
    }
    for (let k = 0; k < bins; k++) {
      const from = Math.max(0, k - reach * 2);
      const to = Math.min(bins, k + reach * 2 + 1);
      const floor = (prefix[to] - prefix[from]) / (to - from);
      data[offset + k] = Math.max(0, data[offset + k] - floor);
    }
    if (frame % 200 === 0) report(frame / frames);
  }
  return { frames, bins, data };
};

/** A running median over time: steady tones stay, clicks and drum hits go. Works in place. */
const suppressDrums = (spectrum: Spectra): Spectra => {
  const { frames, bins, data } = spectrum;
  const half = MEDIAN_FRAMES >> 1;
  // The rows still needed, kept from before they were overwritten.
  const rows = Array.from({ length: MEDIAN_FRAMES }, (_, j) => {
    const at = Math.min(frames - 1, Math.max(0, j - half));
    return data.slice(at * bins, (at + 1) * bins);
  });
  const sorted = new Float64Array(MEDIAN_FRAMES);
  for (let frame = 0; frame < frames; frame++) {
    for (let k = 0; k < bins; k++) {
      for (let j = 0; j < MEDIAN_FRAMES; j++) {
        const value = rows[j][k];
        let slot = j;
        while (slot > 0 && sorted[slot - 1] > value) {
          sorted[slot] = sorted[slot - 1];
          slot--;
        }
        sorted[slot] = value;
      }
      data[frame * bins + k] = sorted[half];
    }
    const oldest = rows.shift()!;
    const at = frame + 1 + half;
    // Past the end, the last row repeats; it may already have been overwritten, so copy the kept one.
    if (at < frames) oldest.set(data.subarray(at * bins, (at + 1) * bins));
    else oldest.set(rows[rows.length - 1]);
    rows.push(oldest);
  }
  return spectrum;
};

interface Peaks {
  /** Where each frame's peaks start in the arrays; one longer than the frame count. */
  offsets: Uint32Array;
  midi: Float32Array;
  strength: Float32Array;
}

const findPeaks = ({ frames, bins, data }: Spectra, config: LineConfig): Peaks => {
  const offsets = new Uint32Array(frames + 1);
  const midi: number[] = [];
  const strength: number[] = [];
  const lowest = 440 * 2 ** ((config.low - 1 - 69) / 12);
  for (let frame = 0; frame < frames; frame++) {
    const row = frame * bins;
    for (let k = Math.max(1, Math.floor((lowest * config.size) / config.rate)); k < bins - 1; k++) {
      const value = data[row + k];
      if (value <= 0 || value < data[row + k - 1] || value <= data[row + k + 1]) continue;
      const before = data[row + k - 1];
      const after = data[row + k + 1];
      const curve = before - 2 * value + after;
      const shift = curve < 0 ? (0.5 * (before - after)) / curve : 0;
      midi.push(midiOf(((k + shift) * config.rate) / config.size));
      strength.push(value);
    }
    offsets[frame + 1] = midi.length;
  }
  return { offsets, midi: Float32Array.from(midi), strength: Float32Array.from(strength) };
};

/** How far the song sits from A440, in semitones between -0.5 and 0.5. */
const tuningOf = ({ midi, strength }: Peaks): number => {
  let x = 0;
  let y = 0;
  for (let i = 0; i < midi.length; i++) {
    const weight = strength[i] * strength[i];
    x += weight * Math.cos(2 * Math.PI * midi[i]);
    y += weight * Math.sin(2 * Math.PI * midi[i]);
  }
  return Math.atan2(y, x) / (2 * Math.PI);
};

/** Takes the harmonics of an already traced line out of another line's peaks. */
const removeLine = (peaks: Peaks, path: Int16Array, tuning: number) => {
  for (let frame = 0; frame < path.length; frame++) {
    if (path[frame] < 0) continue;
    const root = path[frame] + tuning;
    for (let i = peaks.offsets[frame]; i < peaks.offsets[frame + 1]; i++) {
      const harmonic = 2 ** ((peaks.midi[i] - root) / 12);
      const nearest = Math.round(harmonic);
      if (nearest < 2 || nearest > 16) continue;
      const error = Math.abs(12 * Math.log2(harmonic / nearest));
      // Distant harmonics are weaker, so what is found there is more likely to be the melody.
      if (error < 0.35) peaks.strength[i] *= 1 - 0.7 * Math.pow(0.9, nearest - 2);
    }
  }
};

/** Scores each pitch in each frame by how much energy sits on its harmonics. */
const salienceOf = (peaks: Peaks, frames: number, config: LineConfig, tuning: number): Float32Array => {
  const pitches = config.high - config.low + 1;
  const salience = new Float32Array(frames * pitches);
  const shifts = Float64Array.from({ length: config.harmonics }, (_, h) => 12 * Math.log2(h + 1));
  const weights = Float64Array.from({ length: config.harmonics }, (_, h) => config.decay ** h);
  for (let frame = 0; frame < frames; frame++) {
    const row = frame * pitches;
    for (let i = peaks.offsets[frame]; i < peaks.offsets[frame + 1]; i++) {
      for (let h = 0; h < config.harmonics; h++) {
        const exact = peaks.midi[i] - tuning - shifts[h] - config.low;
        const nearest = Math.round(exact);
        for (let p = Math.max(0, nearest - 1); p <= Math.min(pitches - 1, nearest + 1); p++) {
          const distance = Math.abs(exact - p);
          if (distance >= 0.8) continue;
          const closeness = Math.cos((Math.PI / 2) * (distance / 0.8)) ** 2;
          salience[row + p] += peaks.strength[i] * weights[h] * closeness;
        }
      }
    }
  }
  return salience;
};

/** Scales salience so the song's strong frames sit near 1. */
const normalize = (salience: Float32Array, frames: number, pitches: number): boolean => {
  const tops = new Float32Array(frames);
  for (let frame = 0; frame < frames; frame++) {
    for (let p = 0; p < pitches; p++) tops[frame] = Math.max(tops[frame], salience[frame * pitches + p]);
  }
  const strong = tops.slice().sort()[Math.floor(frames * 0.9)];
  if (strong < 1e-3) return false;
  for (let i = 0; i < salience.length; i++) salience[i] /= strong;
  return true;
};

/** Finds the smoothest strong line (Viterbi). Gives a pitch index per frame, or -1 for silence. */
const trace = (salience: Float32Array, frames: number, config: LineConfig): Int16Array => {
  const pitches = config.high - config.low + 1;
  const silent = pitches;
  const states = pitches + 1;
  const from = new Uint8Array(frames * states);
  let score = new Float64Array(states);
  let next = new Float64Array(states);
  const moves = Float64Array.from({ length: pitches }, (_, d) => (d === 0 ? 0 : config.jump + config.perSemitone * Math.min(d, 12)));
  for (let frame = 0; frame < frames; frame++) {
    const row = frame * pitches;
    for (let p = 0; p < pitches; p++) {
      let best = score[silent] - config.gate;
      let origin = silent;
      for (let q = 0; q < pitches; q++) {
        const value = score[q] - moves[Math.abs(p - q)];
        if (value > best) {
          best = value;
          origin = q;
        }
      }
      next[p] = best + Math.min(1.2, salience[row + p]);
      from[frame * states + p] = origin;
    }
    let best = score[silent];
    let origin = silent;
    for (let q = 0; q < pitches; q++) {
      if (score[q] - config.gate > best) {
        best = score[q] - config.gate;
        origin = q;
      }
    }
    next[silent] = best + config.floor;
    from[frame * states + silent] = origin;
    [score, next] = [next, score];
  }
  const path = new Int16Array(frames);
  let state = score.indexOf(Math.max(...score));
  for (let frame = frames - 1; frame >= 0; frame--) {
    path[frame] = state === silent ? -1 : state;
    state = from[frame * states + state];
  }
  return path;
};

/** Turns the traced line into notes, splitting a held pitch where it is struck again. */
const notesOf = (path: Int16Array, salience: Float32Array, config: LineConfig): Note[] => {
  const pitches = config.high - config.low + 1;
  const notes: Note[] = [];
  const minimum = 3;
  const close = (pitch: number, start: number, end: number) => {
    if (end - start < minimum) return;
    let total = 0;
    for (let frame = start; frame < end; frame++) {
      const row = frame * pitches;
      const own = salience[row + pitch];
      let rival = 0;
      for (let p = 0; p < pitches; p++) {
        // An octave away is mostly the same note's own harmonics, so it says little.
        if (Math.abs(p - pitch) > 1 && Math.abs(p - pitch) !== 12) rival = Math.max(rival, salience[row + p]);
      }
      const clarity = own <= 0 ? 0 : Math.min(1, Math.max(0, (own / (own + rival) - 0.4) / 0.25));
      total += Math.min(1, own) * (0.25 + 0.75 * clarity);
    }
    const confidence = Math.min(1, total / (end - start));
    // Short and unsure is nearly always a drum.
    if (end - start < 6 && confidence < 0.45) return;
    notes.push({ pitch: pitch + config.low, start: start * HOP_SECONDS, end: end * HOP_SECONDS, confidence });
  };
  let start = 0;
  let peak = 0;
  let valley = Infinity;
  let valleyAt = 0;
  const begin = (frame: number) => {
    start = frame;
    peak = 0;
    valley = Infinity;
  };
  for (let frame = 0; frame <= path.length; frame++) {
    const pitch = path[start];
    if (frame === path.length || path[frame] !== pitch) {
      if (pitch >= 0) close(pitch, start, frame);
      begin(frame);
      if (frame === path.length) break;
    }
    if (path[frame] < 0) continue;
    const now = salience[frame * pitches + path[frame]];
    if (now >= peak && valley === Infinity) {
      peak = now;
    } else if (now <= valley) {
      valley = now;
      valleyAt = frame;
    } else if (frame - valleyAt > 7) {
      // Too slow a rise to be a new strike, such as a swell.
      peak = Math.max(now, valley);
      valley = Infinity;
    } else if (valley < peak * 0.75 && now > valley * 1.25 + 0.08) {
      close(pitch, start, valleyAt);
      begin(valleyAt);
      peak = now;
    }
  }
  return notes;
};

/**
 * An 808 often slides into its pitch, which traces as a staircase of semitones. Joins such steps
 * into one note at the pitch it settles on.
 */
const joinSlides = (path: Int16Array): Int16Array => {
  const longest = Math.round(0.2 / HOP_SECONDS);
  const result = path.slice();
  let end = result.length;
  while (end > 0) {
    const settled = result[end - 1];
    let start = end - 1;
    while (start > 0 && result[start - 1] === settled) start--;
    if (settled >= 0 && start > 0 && end - start > 3) {
      const step = result[start - 1];
      let from = start - 1;
      while (from > 0 && result[from - 1] === step) from--;
      if (step >= 0 && Math.abs(step - settled) === 1 && start - from <= longest) {
        result.fill(settled, from, start);
        continue;
      }
    }
    end = start;
  }
  return result;
};

const SNAP_HOP = 0.005;

/** Loudness every SNAP_HOP seconds, quick to rise and slower to fall. */
const envelopeOf = (left: Float32Array, right: Float32Array, rate: number): Float32Array => {
  const hop = rate * SNAP_HOP;
  const envelope = new Float32Array(Math.ceil(left.length / hop));
  const fall = Math.exp(-1 / (0.02 * rate));
  let level = 0;
  for (let i = 0; i < left.length; i++) {
    level = Math.max(level * fall, Math.abs(left[i]), Math.abs(right[i]));
    envelope[Math.floor(i / hop)] = level;
  }
  return envelope;
};

/** What is left after taking away a 200 Hz low-pass, so the bass doesn't hide the melody's attacks. */
const withoutBass = (input: Float32Array): Float32Array => {
  const amount = 1 - Math.exp((-2 * Math.PI * 200) / ANALYSIS_RATE);
  let low = 0;
  return input.map(value => {
    low += amount * (value - low);
    return value - low;
  });
};

/**
 * Pitch needs a moment of steady tone, so notes are found a little after they are struck, and later
 * still under a kick. Moves each start to the sharpest rise in loudness just before it, if there is one.
 */
const snapStarts = (notes: Note[], envelope: Float32Array, reach: number): Note[] => {
  const span = 4;
  const snapped = notes.map(note => ({ ...note }));
  snapped.forEach((note, i) => {
    const previous = snapped[i - 1];
    // The note before keeps at least half its length.
    const earliest = Math.max(note.start - reach, previous ? (previous.start + Math.min(previous.end, note.start)) / 2 : 0, 0);
    const latest = Math.min(note.start + 0.03, (note.start + note.end) / 2);
    let sharpest = 0;
    let at = -1;
    let loudest = 0;
    for (let j = Math.floor(earliest / SNAP_HOP); j <= latest / SNAP_HOP && j + span < envelope.length; j++) {
      const rise = envelope[j + span] - envelope[j];
      loudest = Math.max(loudest, envelope[j + span]);
      if (rise > sharpest) {
        sharpest = rise;
        at = j;
      }
    }
    if (at < 0 || sharpest < loudest * 0.3) return;
    note.start = Math.min(latest, Math.max(earliest, (at + 1) * SNAP_HOP));
    if (previous && previous.end > note.start) previous.end = note.start;
  });
  return snapped;
};

/**
 * Estimates one bass line and one melody line from stereo audio at ANALYSIS_RATE.
 * Pass the same array twice for mono.
 */
export const analyze = (left: Float32Array, right: Float32Array, onProgress: (done: number) => void = () => {}): NoteLines => {
  const lineOf = (config: LineConfig, a: Float32Array, b: Float32Array, from: number, span: number) => {
    const spectrum = suppressDrums(spectra(a, b, config, done => onProgress(from + done * span)));
    return { frames: spectrum.frames, peaks: findPeaks(spectrum, config) };
  };
  const lowLeft = decimate4(left);
  const lowRight = left === right ? lowLeft : decimate4(right);
  const low = lineOf(BASS, lowLeft, lowRight, 0.02, 0.3);
  const high = lineOf(MELODY, left, right, 0.35, 0.55);
  const tuning = tuningOf(high.peaks);

  const bassSalience = salienceOf(low.peaks, low.frames, BASS, tuning);
  const hasBass = normalize(bassSalience, low.frames, BASS.high - BASS.low + 1);
  const bassPath = hasBass ? joinSlides(trace(bassSalience, low.frames, BASS)) : new Int16Array(low.frames).fill(-1);
  const bassMidi = bassPath.map(pitch => (pitch < 0 ? -1 : pitch + BASS.low));

  removeLine(high.peaks, bassMidi.subarray(0, high.frames), tuning);
  const melodySalience = salienceOf(high.peaks, high.frames, MELODY, tuning);
  const hasMelody = normalize(melodySalience, high.frames, MELODY.high - MELODY.low + 1);
  const melodyPath = hasMelody ? trace(melodySalience, high.frames, MELODY) : new Int16Array(high.frames).fill(-1);
  onProgress(1);
  return {
    bass: hasBass ? snapStarts(notesOf(bassPath, bassSalience, BASS), envelopeOf(lowLeft, lowRight, BASS.rate), 0.16) : [],
    melody: hasMelody
      ? snapStarts(notesOf(melodyPath, melodySalience, MELODY), envelopeOf(withoutBass(left), withoutBass(right), MELODY.rate), 0.07)
      : []
  };
};
