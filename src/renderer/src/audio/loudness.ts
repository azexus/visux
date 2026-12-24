/** The length of sound behind each reading, in seconds: LUFS "momentary". */
export const LOUDNESS_SECONDS = 0.4;
/** The bottom of the meter's scale. Anything quieter counts as silence. */
export const QUIETEST = -48;

/** Seconds the peak marker waits before it falls, and how fast it does, in LUFS per second. */
const HOLD = 1.5;
const FALL = 12;

/**
 * The loudness in LUFS of the last `count` samples of an already K-weighted stereo signal, after ITU-R BS.1770.
 * Rough, as the reading isn't gated and true peaks aren't looked at.
 */
export const loudnessOf = (left: Float32Array, right: Float32Array, count: number): number => {
  let sum = 0;
  for (let i = left.length - count; i < left.length; i++) sum += left[i] * left[i] + right[i] * right[i];
  return -0.691 + 10 * Math.log10(sum / count);
};

/** The highest recent reading, which stays for a moment and then sinks. */
export class PeakHold {
  level = -Infinity;
  private age = 0;

  update(level: number, dt: number): number {
    this.age += dt;
    if (this.age > HOLD) this.level -= FALL * dt;
    if (level >= this.level) {
      this.level = level;
      this.age = 0;
    }
    return this.level;
  }
}
