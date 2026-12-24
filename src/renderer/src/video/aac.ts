import { FFT } from '../notes/fft.ts';
import { LONG_BANDS, SCALE_CODES, SHORT_BANDS, SPECTRUM_CODES } from './aac-tables.ts';

/** Samples per frame and channel. */
export const AAC_FRAME = 1024;
export const AAC_RATE = 48000;
/** Tells a decoder what follows: AAC-LC, 48 kHz, two channels. */
export const AAC_CONFIG = Uint8Array.of(0x11, 0x90);

/** The most bits a frame may take, below the format's limit of 6144 per channel. About 420 kbit/s. */
const MOST_BITS = 9000;
/** Sound above this frequency is left out, as nobody hears it and MP3s seldom have it. */
const BANDWIDTH = 20000;
/** How far the noise stays below the sound that hides it, in decibels, at low and high frequencies. */
const CLEAR_LOW = 27;
const CLEAR_HIGH = 17;
/** Noise per line, in squared 16-bit steps before the transform, that is too quiet to matter. */
const FLOOR = 0.04;
/** How many times louder than what came before a sound has to start to need short blocks. */
const ATTACK = 9;
const HOP = 128;

const LONG = 0;
const START = 1;
const SHORT = 2;
const STOP = 3;

/** The largest value each spectrum book can hold. Book 0 is for silence; 11 has an escape for larger ones. */
const LARGEST = [0, 1, 1, 2, 2, 4, 4, 7, 7, 12, 12, 8191];

class BitWriter {
  private bytes = new Uint8Array(2048);
  private length = 0;
  private held = 0;
  private count = 0;

  put(value: number, bits: number): void {
    for (let left = bits; left > 0; ) {
      const take = Math.min(left, 8 - this.count);
      this.held = (this.held << take) | ((value >>> (left - take)) & ((1 << take) - 1));
      this.count += take;
      left -= take;
      if (this.count === 8) {
        if (this.length === this.bytes.length) {
          const grown = new Uint8Array(this.length * 2);
          grown.set(this.bytes);
          this.bytes = grown;
        }
        this.bytes[this.length++] = this.held;
        this.held = this.count = 0;
      }
    }
  }

  code(code: number): void {
    this.put(code >>> 5, code & 31);
  }

  finish(): Uint8Array<ArrayBuffer> {
    if (this.count) this.put(0, 8 - this.count);
    return this.bytes.slice(0, this.length);
  }
}

/** The transform of the format, for two real signals at once. */
class Mdct {
  private readonly fft: FFT;
  private readonly re: Float64Array;
  private readonly im: Float64Array;
  private readonly before: { cos: Float64Array; sin: Float64Array };
  private readonly after: { cos: Float64Array; sin: Float64Array };

  constructor(readonly size: number) {
    this.fft = new FFT(size);
    this.re = new Float64Array(size);
    this.im = new Float64Array(size);
    const turns = (count: number, angle: (i: number) => number) => ({
      cos: Float64Array.from({ length: count }, (_, i) => Math.cos(angle(i))),
      sin: Float64Array.from({ length: count }, (_, i) => Math.sin(angle(i)))
    });
    this.before = turns(size, i => (-Math.PI * i) / size);
    this.after = turns(size / 2, k => (-2 * Math.PI * ((size / 2 + 1) / 2) * (k + 0.5)) / size);
  }

  /** Transforms `size` windowed samples of each channel into half as many lines, written from `at` on. */
  run(left: Float64Array, right: Float64Array, outLeft: Float64Array, outRight: Float64Array, at: number): void {
    const { size, re, im, before, after } = this;
    for (let i = 0; i < size; i++) {
      re[i] = left[i] * before.cos[i] - right[i] * before.sin[i];
      im[i] = left[i] * before.sin[i] + right[i] * before.cos[i];
    }
    this.fft.transform(re, im);
    for (let k = 0; k < size / 2; k++) {
      // Each channel's result mirrors itself, which is what tells the two apart.
      const mirror = size - 1 - k;
      const c = after.cos[k];
      const s = after.sin[k];
      outLeft[at + k] = (re[k] + re[mirror]) * c - (im[k] - im[mirror]) * s;
      outRight[at + k] = (im[k] + im[mirror]) * c - (re[mirror] - re[k]) * s;
    }
  }
}

const slope = (length: number) => Float64Array.from({ length }, (_, i) => Math.sin((Math.PI * (i + 0.5)) / (2 * length)));

interface Bands {
  /** Bands that are coded in each window, and where each of them starts and ends in the frame. */
  perWindow: number;
  starts: Int32Array;
  ends: Int32Array;
  /** Decibels of clearance per band. */
  clear: Float64Array;
}

const layOut = (offsets: readonly number[], windows: number): Bands => {
  const lines = AAC_FRAME / windows;
  const hertz = AAC_RATE / 2 / lines;
  const perWindow = offsets.findIndex(offset => offset * hertz >= BANDWIDTH);
  const count = perWindow * windows;
  const bands = { perWindow, starts: new Int32Array(count), ends: new Int32Array(count), clear: new Float64Array(count) };
  for (let band = 0; band < count; band++) {
    const window = Math.floor(band / perWindow);
    const [from, to] = [offsets[band % perWindow], offsets[(band % perWindow) + 1]];
    bands.starts[band] = window * lines + from;
    bands.ends[band] = window * lines + to;
    // Hearing gets less exact towards the treble, from about 1 kHz on.
    const height = Math.min(1, Math.max(0, Math.log2(((from + to) / 2) * hertz / 1000) / 4));
    bands.clear[band] = CLEAR_LOW + (CLEAR_HIGH - CLEAR_LOW) * height;
  }
  return bands;
};

const LONG_LAYOUT = layOut(LONG_BANDS, 1);
const SHORT_LAYOUT = layOut(SHORT_BANDS, 8);

/** How many values a book codes at once. */
const groupOf = (book: number) => (book < 5 ? 4 : 2);

/** The place in a book's list of codes for the values at `i`. */
const codeAt = (book: number, q: Int32Array, i: number): number => {
  const [a, b] = [q[i], q[i + 1]];
  if (book <= 2) return 27 * (a + 1) + 9 * (b + 1) + 3 * (q[i + 2] + 1) + q[i + 3] + 1;
  if (book <= 4) return 27 * Math.abs(a) + 9 * Math.abs(b) + 3 * Math.abs(q[i + 2]) + Math.abs(q[i + 3]);
  if (book <= 6) return 9 * (a + 4) + b + 4;
  const wide = book <= 8 ? 8 : book <= 10 ? 13 : 17;
  return wide * Math.min(wide - 1, Math.abs(a)) + Math.min(wide - 1, Math.abs(b));
};

/** Books that leave the signs out of their codes and add them after. */
const signedApart = (book: number) => book === 3 || book === 4 || book >= 7;

const escapeBits = (value: number) => (value < 16 ? 0 : 2 * (31 - Math.clz32(value)) - 3);

const bitsFor = (book: number, q: Int32Array, from: number, to: number): number => {
  const codes = SPECTRUM_CODES[book - 1];
  const step = groupOf(book);
  let bits = 0;
  for (let i = from; i < to; i += step) bits += codes[codeAt(book, q, i)] & 31;
  if (signedApart(book)) for (let i = from; i < to; i++) if (q[i]) bits++;
  if (book === 11) for (let i = from; i < to; i++) bits += escapeBits(Math.abs(q[i]));
  return bits;
};

/** One channel of a frame, ready to be written. */
class Channel {
  readonly q = new Int32Array(AAC_FRAME);
  readonly scales = new Int32Array(8 * 15);
  readonly books = new Uint8Array(8 * 15);
  private readonly power = new Float64Array(AAC_FRAME);
  bits = 0;

  /**
   * Rounds the lines so that each band's noise stays below its limit, and picks the cheapest books.
   * @param ease multiplies the limits, to save bits
   */
  quantize(lines: Float64Array, bands: Bands, limits: Float64Array, ease: number, short: boolean): void {
    const { q, scales, books, power } = this;
    const { starts, ends, perWindow } = bands;
    const count = starts.length;
    const silent = new Uint8Array(count);
    for (let band = 0; band < count; band++) {
      const [from, to] = [starts[band], ends[band]];
      let energy = 0;
      let roots = 0;
      let largest = 0;
      for (let i = from; i < to; i++) {
        const size = Math.abs(lines[i]);
        const root = Math.sqrt(size);
        energy += size * size;
        roots += root;
        power[i] = root * Math.sqrt(root);
        largest = Math.max(largest, size);
      }
      const limit = limits[band] * ease;
      if (energy <= limit) {
        silent[band] = 1;
        continue;
      }
      // Rounding x to steps of (x / step) ^ 0.75 leaves noise of 4/27 * step ^ 1.5 * sqrt(x) per line.
      const step = ((27 * limit) / (4 * roots)) ** (2 / 3);
      const least = 4 * Math.log2(largest / 8000 ** (4 / 3));
      scales[band] = Math.min(255, Math.max(0, Math.ceil(100 + least), Math.floor(100 + 4 * Math.log2(step))));
    }
    // One scale may differ from the next by 60 at most. Lowering one only makes it more exact.
    let lowest = 255;
    for (let band = 0; band < count; band++) if (!silent[band]) lowest = Math.min(lowest, scales[band]);
    for (let band = 0; band < count; band++) scales[band] = Math.min(scales[band], lowest + 60);
    q.fill(0);
    for (let band = 0; band < count; band++) {
      if (silent[band]) continue;
      const scale = 2 ** ((-3 / 16) * (scales[band] - 100));
      for (let i = starts[band]; i < ends[band]; i++) {
        const value = Math.min(8191, Math.floor(power[i] * scale + 0.4054));
        q[i] = lines[i] < 0 ? -value : value;
      }
    }
    this.bits = 0;
    for (let first = 0; first < count; first += perWindow) this.bits += this.chooseBooks(bands, first, short ? 7 : 9);
    // An empty band that a neighbour's book covers needs a scale too. Repeating the last one costs least.
    let last = -1;
    for (let band = 0; band < count && last < 0; band++) if (books[band] && !this.empty(starts[band], ends[band])) last = scales[band];
    for (let band = 0; band < count; band++) {
      if (!books[band]) continue;
      if (this.empty(starts[band], ends[band])) scales[band] = last;
      this.bits += SCALE_CODES[scales[band] - last + 60] & 31;
      last = scales[band];
    }
  }

  private empty(from: number, to: number): boolean {
    for (let i = from; i < to; i++) if (this.q[i]) return false;
    return true;
  }

  /** Finds the books that take the fewest bits for a window, counting what each change of book costs. */
  private chooseBooks({ starts, ends, perWindow }: Bands, first: number, change: number): number {
    const { q, books } = this;
    const from: Uint8Array[] = [];
    let costs = new Float64Array(12).fill(change);
    for (let band = 0; band < perWindow; band++) {
      const [start, end] = [starts[first + band], ends[first + band]];
      let largest = 0;
      for (let i = start; i < end; i++) largest = Math.max(largest, Math.abs(q[i]));
      let best = 0;
      for (let book = 1; book < 12; book++) if (costs[book] < costs[best]) best = book;
      const next = new Float64Array(12).fill(Infinity);
      const came = new Uint8Array(12);
      for (let book = 0; book < 12; book++) {
        if (LARGEST[book] < largest) continue;
        const stay = costs[book] <= costs[best] + (band ? change : 0);
        came[book] = stay ? book : best;
        // Every band with a book has a scale factor, of about 3 bits.
        next[book] = (stay ? costs[book] : costs[best] + change) + (book ? bitsFor(book, q, start, end) + (largest ? 3 : 1) : 0);
      }
      from.push(came);
      costs = next;
    }
    let book = costs.indexOf(Math.min(...costs));
    let bits = 0;
    for (let band = perWindow - 1; band >= 0; band--) {
      books[first + band] = book;
      if (book) bits += bitsFor(book, q, starts[first + band], ends[first + band]);
      const before = from[band][book];
      if (band === 0 || before !== book) bits += change;
      book = before;
    }
    return bits;
  }

  write(out: BitWriter, { starts, ends, perWindow }: Bands, short: boolean): void {
    const { q, scales, books } = this;
    const count = starts.length;
    const first = books.subarray(0, count).findIndex(book => book > 0);
    let last = first < 0 ? 100 : scales[first];
    out.put(last, 8);
    const lengthBits = short ? 3 : 5;
    const full = (1 << lengthBits) - 1;
    for (let window = 0; window < count; window += perWindow) {
      for (let band = window; band < window + perWindow; ) {
        let end = band + 1;
        while (end < window + perWindow && books[end] === books[band]) end++;
        out.put(books[band], 4);
        let length = end - band;
        for (; length >= full; length -= full) out.put(full, lengthBits);
        out.put(length, lengthBits);
        band = end;
      }
    }
    for (let band = 0; band < count; band++) {
      if (!books[band]) continue;
      out.code(SCALE_CODES[scales[band] - last + 60]);
      last = scales[band];
    }
    // No pulses, no temporal noise shaping, no gain control.
    out.put(0, 3);
    for (let band = 0; band < count; band++) {
      const book = books[band];
      if (!book) continue;
      const codes = SPECTRUM_CODES[book - 1];
      const step = groupOf(book);
      for (let i = starts[band]; i < ends[band]; i += step) {
        out.code(codes[codeAt(book, q, i)]);
        if (signedApart(book)) for (let j = i; j < i + step; j++) if (q[j]) out.put(q[j] < 0 ? 1 : 0, 1);
        if (book !== 11) continue;
        for (let j = i; j < i + step; j++) {
          const size = Math.abs(q[j]);
          if (size < 16) continue;
          const power = 31 - Math.clz32(size);
          // As many ones as the number needs bits beyond 4, a zero, and the number without its leading one.
          for (let k = 4; k < power; k++) out.put(1, 1);
          out.put(0, 1);
          out.put(size - (1 << power), power);
        }
      }
    }
  }
}

/** Encodes a stereo recording at 48 kHz as AAC-LC, the one kind of sound that every site and player takes in an MP4. */
export class AacEncoder {
  /** How many frames the recording makes. Each stands for the 1024 samples from its number times 1024 on. */
  readonly frames: number;
  private readonly long = new Mdct(2048);
  private readonly brief = new Mdct(256);
  private readonly longSlope = slope(1024);
  private readonly shortSlope = slope(128);
  private readonly windowed = [new Float64Array(2048), new Float64Array(2048)] as const;
  private readonly pieces = [new Float64Array(256), new Float64Array(256)] as const;
  /** Left, right, mid and side. */
  private readonly lines = [0, 1, 2, 3].map(() => new Float64Array(AAC_FRAME));
  private readonly channels = [new Channel(), new Channel()] as const;
  /** The energy of the treble in each stretch of 128 samples, which is where attacks show. */
  private readonly energies: [Float64Array, Float64Array];

  constructor(
    private readonly left: Float32Array,
    private readonly right: Float32Array
  ) {
    this.frames = Math.ceil(left.length / AAC_FRAME);
    this.energies = [this.trebleOf(left), this.trebleOf(right)];
  }

  /**
   * The format joins each frame to the one before, so a file normally starts with one extra frame, and an edit
   * list to skip it. Some sites reject those. This leaves that frame out instead: the first 21 ms fade in, and
   * everything is in its place.
   */
  encode(frame: number): Uint8Array<ArrayBuffer> {
    const kind = this.kindOf(frame);
    const short = kind === SHORT;
    const bands = short ? SHORT_LAYOUT : LONG_LAYOUT;
    this.transform(frame, kind);
    const [left, right, mid, side] = this.lines;
    const count = bands.starts.length;
    const limits = [this.limitsOf(left, bands), this.limitsOf(right, bands)];
    const joint = new Uint8Array(count);
    const chosen = [left, right];
    for (let i = 0; i < AAC_FRAME; i++) {
      mid[i] = (left[i] + right[i]) / 2;
      side[i] = (left[i] - right[i]) / 2;
    }
    for (let band = 0; band < count; band++) {
      const [from, to] = [bands.starts[band], bands.ends[band]];
      const [l, r, m, s] = this.lines.map(lines => energyOf(lines, from, to) + 1e-9);
      // Cheaper as sum and difference when those are further apart in level than left and right.
      if (4 * m * s >= l * r) continue;
      joint[band] = 1;
      // Noise in either ends up in both channels.
      limits[0][band] = limits[1][band] = Math.min(limits[0][band], limits[1][band]) / 2;
      chosen[0].set(mid.subarray(from, to), from);
      chosen[1].set(side.subarray(from, to), from);
    }

    const overhead = 40 + (joint.includes(1) ? count : 0);
    const attempt = (decibels: number) => {
      this.channels.forEach((channel, i) => channel.quantize(chosen[i], bands, limits[i], 10 ** (decibels / 10), short));
      return this.channels[0].bits + this.channels[1].bits + overhead <= MOST_BITS;
    };
    if (!attempt(0)) {
      let [low, high] = [0, 48];
      while (high - low > 0.75) {
        const middle = (low + high) / 2;
        if (attempt(middle)) high = middle;
        else low = middle;
      }
      attempt(high);
    }
    return this.write(kind, bands, joint);
  }

  private write(kind: number, bands: Bands, joint: Uint8Array): Uint8Array<ArrayBuffer> {
    const out = new BitWriter();
    const short = kind === SHORT;
    // A pair of channels, the first of its kind, that share a window.
    out.put(1, 3);
    out.put(0, 4);
    out.put(1, 1);
    out.put(0, 1);
    out.put(kind, 2);
    out.put(0, 1);
    if (short) {
      out.put(bands.perWindow, 4);
      out.put(0, 7);
    } else {
      out.put(bands.perWindow, 6);
      out.put(0, 1);
    }
    if (joint.includes(1)) {
      out.put(1, 2);
      joint.forEach(on => out.put(on, 1));
    } else {
      out.put(0, 2);
    }
    for (const channel of this.channels) channel.write(out, bands, short);
    out.put(7, 3);
    return out.finish();
  }

  /** Squared noise that each band can hide. */
  private limitsOf(lines: Float64Array, { starts, ends, clear, perWindow }: Bands): Float64Array {
    const limits = new Float64Array(starts.length);
    const windowLines = perWindow === LONG_LAYOUT.perWindow ? 2048 : 256;
    for (let first = 0; first < starts.length; first += perWindow) {
      let spread = 0;
      for (let band = first; band < first + perWindow; band++) {
        // Loud bands hide noise in their neighbours too, more so above them than below.
        spread = Math.max(energyOf(lines, starts[band], ends[band]), spread * 10 ** -1.5);
        limits[band] = spread;
      }
      spread = 0;
      for (let band = first + perWindow - 1; band >= first; band--) {
        spread = limits[band] = Math.max(limits[band], spread * 10 ** -3);
        limits[band] = Math.max(limits[band] * 10 ** (-clear[band] / 10), FLOOR * windowLines * (ends[band] - starts[band]));
      }
    }
    return limits;
  }

  private transform(frame: number, kind: number): void {
    const [left, right] = this.windowed;
    const from = frame * AAC_FRAME;
    this.read(this.left, from, left);
    this.read(this.right, from, right);
    const [outLeft, outRight] = this.lines;
    if (kind === SHORT) {
      const [a, b] = this.pieces;
      for (let window = 0; window < 8; window++) {
        const start = 448 + window * 128;
        for (let i = 0; i < 256; i++) {
          const weight = this.shortSlope[i < 128 ? i : 255 - i];
          a[i] = left[start + i] * weight;
          b[i] = right[start + i] * weight;
        }
        this.brief.run(a, b, outLeft, outRight, window * 128);
      }
      return;
    }
    for (const samples of this.windowed) {
      for (let i = 0; i < 1024; i++) {
        samples[i] *= kind === STOP ? this.steep(i) : this.longSlope[i];
        samples[2047 - i] *= kind === START ? this.steep(i) : this.longSlope[i];
      }
    }
    this.long.run(left, right, outLeft, outRight, 0);
  }

  /** The side of a long window that meets a short one. */
  private steep(i: number): number {
    return i < 448 ? 0 : i < 576 ? this.shortSlope[i - 448] : 1;
  }

  private read(samples: Float32Array, from: number, out: Float64Array): void {
    for (let i = 0; i < out.length; i++) out[i] = (samples[from + i] ?? 0) * 32768;
  }

  /** Short blocks are for sudden sounds, whose noise would otherwise be heard before they start. */
  private kindOf(frame: number): number {
    const short = (n: number) => this.attackIn(n) || (this.attackIn(n - 1) && this.attackIn(n + 1));
    if (short(frame)) return SHORT;
    if (short(frame + 1)) return START;
    return short(frame - 1) ? STOP : LONG;
  }

  /**
   * Whether a sound starts suddenly in the part of the frame that its short windows would cover, or right after,
   * where the frame still overlaps the next one.
   */
  private attackIn(frame: number): boolean {
    const first = frame * 8 + 3;
    return this.energies.some(energies => {
      for (let i = first; i <= first + 8; i++) {
        let before = 0;
        for (let j = i - 6; j < i; j++) before += (energies[j] ?? 0) / 6;
        if (energies[i] > 1e-3 && energies[i] > ATTACK * before) return true;
      }
      return false;
    });
  }

  private trebleOf(samples: Float32Array): Float64Array {
    // Offset by half a stretch, so that eight of them line up with the short windows.
    const energies = new Float64Array(Math.ceil(samples.length / HOP));
    for (let hop = 0; hop < energies.length; hop++) {
      const from = hop * HOP + HOP / 2;
      const to = Math.min(samples.length - 1, from + HOP);
      let sum = 0;
      for (let i = Math.max(2, from); i < to; i++) sum += (samples[i] - 2 * samples[i - 1] + samples[i - 2]) ** 2;
      energies[hop] = sum;
    }
    return energies;
  }
}

const energyOf = (lines: Float64Array, from: number, to: number): number => {
  let sum = 0;
  for (let i = from; i < to; i++) sum += lines[i] * lines[i];
  return sum;
};
