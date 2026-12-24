/**
 * Evens out a stereo stream that arrives in uneven pieces. It starts with a little in hand and, each time it
 * runs dry, waits for a little more than before, up to a limit, because gaps show up as clicks in the spectrum.
 */
export class Ring {
  private readonly data: Float32Array;
  private readonly size: number;
  private start = 0;
  private filled = 0;
  private waiting = true;
  private reserve: number;

  constructor(private readonly sampleRate: number) {
    this.size = sampleRate;
    this.data = new Float32Array(this.size * 2);
    this.reserve = Math.round(0.03 * sampleRate);
  }

  /** @param samples left, right pairs */
  write(samples: Float32Array): void {
    const count = samples.length >> 1;
    for (let i = Math.max(0, count - this.size); i < count; i++) {
      const at = (this.start + this.filled) % this.size;
      this.data[at * 2] = samples[i * 2];
      this.data[at * 2 + 1] = samples[i * 2 + 1];
      if (this.filled < this.size) this.filled++;
      else this.start = (this.start + 1) % this.size;
    }
    // Too far behind the sound that is heard: skip to the present.
    if (this.filled > this.reserve + 0.15 * this.sampleRate) this.drop(this.filled - this.reserve);
  }

  read(left: Float32Array, right: Float32Array): void {
    if (this.waiting && this.filled >= this.reserve) this.waiting = false;
    const count = this.waiting ? 0 : Math.min(left.length, this.filled);
    for (let i = 0; i < count; i++) {
      const at = (this.start + i) % this.size;
      left[i] = this.data[at * 2];
      right[i] = this.data[at * 2 + 1];
    }
    left.fill(0, count);
    right.fill(0, count);
    this.drop(count);
    if (!this.waiting && count < left.length) {
      this.waiting = true;
      this.reserve = Math.min(Math.round(0.1 * this.sampleRate), Math.round(this.reserve + 0.015 * this.sampleRate));
    }
  }

  private drop(count: number): void {
    this.start = (this.start + count) % this.size;
    this.filled -= count;
  }
}
