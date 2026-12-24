export interface LevelOptions {
  /** 0 keeps the shape detailed and quick, 1 blends neighbours and falls slowly. It never slows the rise. */
  smoothing: number;
  /** Milliseconds to rise most of the way to a louder sound. 0 is at once. */
  rise: number;
  /** The frequencies at the left and right edges, in hertz. */
  low: number;
  high: number;
  /** 0 spaces octaves evenly, 1 gives most of the width and height to the bass. */
  bass: number;
  /** Decibels added to the low and to the high frequencies. */
  lowGain: number;
  highGain: number;
  /** Multiplies every level. */
  height: number;
  /** Where levels stop growing. Loud neighbours that all reach it form a flat top. */
  cap: number;
}

export interface BarOptions extends LevelOptions {
  count: number;
}

/** The low gain fades out, and the high gain fades in, over this many octaves either side of the middle. */
const GAIN_MIDDLE = 800;
const GAIN_OCTAVES = 3;

/** The decibels the two gains add at a frequency. In full at 100 Hz and below, and at 6.4 kHz and above. */
export const gainAt = (hertz: number, lowGain: number, highGain: number): number => {
  const octaves = Math.log2(hertz / GAIN_MIDDLE) / GAIN_OCTAVES;
  const share = Math.min(1, Math.abs(octaves));
  return (octaves < 0 ? lowGain : highGain) * share * share * (3 - 2 * share);
};

/**
 * Fills `target` with the level of each of its evenly placed bands, before smoothing and the cap.
 * @param left decibels per FFT bin
 * @param binWidth hertz per bin
 */
const readLevels = (target: Float32Array, left: Float32Array, right: Float32Array, binWidth: number, options: LevelOptions) => {
  const { low, high, bass, lowGain, highGain, height } = options;
  const count = target.length;
  const last = left.length - 1;
  const powerAt = (bin: number) => 10 ** (left[bin] / 10) + 10 ** (right[bin] / 10);
  const binAt = (edge: number) => (low * (high / low) ** ((edge / count) ** (1 + bass))) / binWidth;
  // Music falls off towards the treble. Lifting it uses the whole height; the bass bias undoes that.
  const lift = 3.2 - 3 * bass;
  for (let i = 0; i < count; i++) {
    const from = binAt(i);
    const to = binAt(i + 1);
    let power = 0;
    if (Math.floor(to) - Math.ceil(from) < 1) {
      // Narrower than a bin: read between the two nearest.
      const middle = Math.min(last - 1, (from + to) / 2);
      const below = Math.floor(middle);
      power = powerAt(below) * (1 - middle + below) + powerAt(below + 1) * (middle - below);
    } else {
      for (let bin = Math.ceil(from); bin <= Math.min(last, Math.floor(to)); bin++) power = Math.max(power, powerAt(bin));
    }
    const hertz = ((from + to) / 2) * binWidth;
    const decibels = 10 * Math.log10(power / 2 + 1e-12) + lift * Math.log2(hertz / 100) + gainAt(hertz, lowGain, highGain);
    target[i] = height * Math.max(0, (decibels + 62) / 42) ** 2;
  }
};

/** Moves the shown levels towards their targets. */
const ease = (levels: Float32Array, target: Float32Array, { smoothing, rise, cap }: LevelOptions, dt: number) => {
  const up = rise > 0 ? 1 - Math.exp((-dt * 1000) / rise) : 1;
  const down = 1 - Math.exp(-dt * (14 - 10 * smoothing));
  for (let i = 0; i < levels.length; i++) {
    // Capped before easing, so levels leave the ceiling as soon as the sound drops.
    const goal = Math.min(cap, target[i]);
    levels[i] += (goal - levels[i]) * (goal > levels[i] ? up : down);
    if (!(levels[i] > 1e-4)) levels[i] = 0;
  }
};

/** Turns decibel spectra into bar heights from 0 to 1. */
export class Bars {
  heights = new Float32Array(0);
  private target = new Float32Array(0);

  update(left: Float32Array, right: Float32Array, binWidth: number, options: BarOptions, dt: number): Float32Array {
    const { count, smoothing } = options;
    if (this.heights.length !== count) {
      this.heights = new Float32Array(count);
      this.target = new Float32Array(count);
    }
    const { heights, target } = this;
    readLevels(target, left, right, binWidth, options);
    // Each bar pulls its neighbours up, which gives rounded hills rather than spikes.
    const falloff = 0.75 * smoothing;
    if (falloff > 0) {
      for (let i = 1; i < count; i++) target[i] = Math.max(target[i], target[i - 1] * falloff);
      for (let i = count - 2; i >= 0; i--) target[i] = Math.max(target[i], target[i + 1] * falloff);
    }
    ease(heights, target, options, dt);
    return heights;
  }
}

const CURVE_POINTS = 256;

/** Turns decibel spectra into one continuous curve, as evenly spaced heights from 0 to 1. */
export class Curve {
  readonly heights = new Float32Array(CURVE_POINTS);
  private readonly target = new Float32Array(CURVE_POINTS);
  private readonly sums = new Float64Array(CURVE_POINTS + 1);

  update(left: Float32Array, right: Float32Array, binWidth: number, options: LevelOptions, dt: number): Float32Array {
    const { heights, target } = this;
    readLevels(target, left, right, binWidth, options);
    // Never quite off: at the low end several points share one FFT bin, which would show as corners.
    const radius = 1 + Math.round(7 * options.smoothing);
    this.blur(radius);
    this.blur(radius);
    ease(heights, target, options, dt);
    return heights;
  }

  /** A moving average over `radius` points to each side, or as many as there are. */
  private blur(radius: number): void {
    const { target, sums } = this;
    for (let i = 0; i < CURVE_POINTS; i++) sums[i + 1] = sums[i] + target[i];
    for (let i = 0; i < CURVE_POINTS; i++) {
      const reach = Math.min(radius, i, CURVE_POINTS - 1 - i);
      target[i] = (sums[i + reach + 1] - sums[i - reach]) / (2 * reach + 1);
    }
  }
}

/** For each pixel column, the lowest and highest point of a curve there, as pairs in pixels. */
export const curveColumns = (out: Float32Array, heights: Float32Array, columns: number, height: number) => {
  const last = heights.length - 1;
  const at = (column: number) => {
    const position = (column / columns) * last;
    const i = Math.min(last - 1, Math.floor(position));
    const t = position - i;
    const [a, b, c, d] = [heights[Math.max(0, i - 1)], heights[i], heights[i + 1], heights[Math.min(last, i + 2)]];
    // Catmull-Rom, so the curve stays round when it is much wider than its points.
    const value = b + 0.5 * t * (c - a + t * (2 * a - 5 * b + 4 * c - d + t * (3 * (b - c) + d - a)));
    return Math.min(1, Math.max(0, value)) * height;
  };
  let from = at(0);
  for (let column = 0; column < columns; column++) {
    const to = at(column + 1);
    out[column * 2] = Math.min(from, to);
    out[column * 2 + 1] = Math.max(from, to);
    from = to;
  }
};

const POINTS = 96;

/** Picks where the oscilloscope trace starts, so a repeating wave stands still. */
export class Trigger {
  private readonly previous = new Float32Array(POINTS);

  /** @returns the index of a rising zero crossing that leaves room for `length` samples after it */
  find(samples: Float32Array, length: number): number {
    const room = samples.length - length;
    const stride = Math.floor(length / POINTS);
    let best = 0;
    let bestScore = -Infinity;
    for (let i = 1; i < room; i++) {
      if (samples[i - 1] >= 0 || samples[i] < 0) continue;
      // Of all the crossings, the one that looks most like the last frame is the steadiest.
      let score = 0;
      for (let k = 0; k < POINTS; k++) score += samples[i + k * stride] * this.previous[k];
      if (score > bestScore) {
        bestScore = score;
        best = i;
      }
    }
    for (let k = 0; k < POINTS; k++) this.previous[k] = this.previous[k] * 0.6 + samples[best + k * stride] * 0.4;
    return best;
  }
}

/** For each pixel column, the lowest and highest point of the wave there, as pairs in pixels. */
export const traceColumns = (out: Float32Array, samples: Float32Array, start: number, length: number, columns: number, height: number, gain: number) => {
  const yOf = (value: number) => (0.5 + 0.46 * Math.max(-1, Math.min(1, value * gain))) * height;
  const at = (position: number) => {
    const index = Math.min(samples.length - 2, Math.floor(position));
    const part = position - index;
    return samples[index] * (1 - part) + samples[index + 1] * part;
  };
  for (let column = 0; column < columns; column++) {
    const from = start + (column / columns) * (length - 1);
    const to = start + ((column + 1) / columns) * (length - 1);
    let low = Math.min(at(from), at(to));
    let high = Math.max(at(from), at(to));
    for (let i = Math.ceil(from); i <= Math.floor(to) && i < samples.length; i++) {
      low = Math.min(low, samples[i]);
      high = Math.max(high, samples[i]);
    }
    out[column * 2] = yOf(low);
    out[column * 2 + 1] = yOf(high);
  }
};

/** Vectorscope points in 0..1: mono is a vertical line, left leans left and right leans right. */
export const vectorPoints = (out: Float32Array, left: Float32Array, right: Float32Array, count: number, gain: number) => {
  const offset = left.length - count;
  for (let i = 0; i < count; i++) {
    const l = left[offset + i] * gain;
    const r = right[offset + i] * gain;
    // Halved rather than divided by the square root of 2, so full-scale mono just reaches the edge.
    out[i * 2] = 0.5 + Math.max(-1, Math.min(1, (r - l) / 2)) * 0.48;
    out[i * 2 + 1] = 0.5 + Math.max(-1, Math.min(1, (l + r) / 2)) * 0.48;
  }
};

/** Samples kept in hand, about 25 ms, because sound arrives in uneven batches. */
const RESERVE = 1200;

/**
 * Hands out the stereo signal piece by piece, each sample once and in order, at an even pace.
 * That is what lets a beam be drawn continuously, however the frames and the audio batches fall.
 */
export class BeamFeed {
  /** The samples to draw, as left, right pairs. Starts with the last one of the piece before. */
  readonly samples: Float32Array;
  /** How many pairs of `samples` are in use. */
  count = 0;
  private waiting = 0;

  constructor(private readonly size: number) {
    this.samples = new Float32Array(size * 2);
  }

  /**
   * @param left the latest samples, oldest first
   * @param arrived how many of them are new since the last call
   * @param due how many should be drawn for the time that has passed
   */
  take(left: Float32Array, right: Float32Array, arrived: number, due: number): void {
    // One is left over for the join to the piece before. Anything older than the buffer is lost.
    this.waiting = Math.min(this.size - 1, this.waiting + Math.max(0, Math.round(arrived)));
    const surplus = this.waiting - due - RESERVE;
    const take = Math.round(Math.min(this.waiting, Math.max(0, due + surplus * 0.1)));
    const first = this.size - this.waiting - 1;
    this.count = take > 0 ? take + 1 : 0;
    for (let i = 0; i < this.count; i++) {
      this.samples[i * 2] = left[first + i];
      this.samples[i * 2 + 1] = right[first + i];
    }
    this.waiting -= take;
  }
}
