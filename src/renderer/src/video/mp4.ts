import { AAC_CONFIG, AAC_FRAME, AAC_RATE } from './aac.ts';

type Bytes = Uint8Array<ArrayBuffer>;

/** Seconds of picture, and then of the sound that goes with it, that lie together in the file. */
const CHUNK_SECONDS = 0.5;
/** Written out in pieces of about this many bytes. */
const PIECE = 4 << 20;
/** Units a second of frame times, per frame a second, so every frame lasts a whole number of them. */
const TICKS = 1000;
/** Seconds between the format's epoch, 1904, and 1970. */
const EPOCH = 2082844800;

const encoder = new TextEncoder();

const join = (parts: readonly Uint8Array[]): Bytes => {
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
};

/** Whole numbers of so many bytes each, most significant byte first. */
const ints = (size: 1 | 2 | 4 | 8, ...values: number[]): Bytes => {
  const out = new Uint8Array(values.length * size);
  values.forEach((value, i) => {
    let rest = value;
    for (let byte = size - 1; byte >= 0; byte--) {
      out[i * size + byte] = rest % 256;
      rest = Math.floor(rest / 256);
    }
  });
  return out;
};

const [u8, u16, u32] = ([1, 2, 4] as const).map(size => (...values: number[]) => ints(size, ...values));

const box = (type: string, ...parts: Uint8Array[]): Bytes => {
  const body = join(parts);
  return join([u32(body.length + 8), encoder.encode(type), body]);
};

/** A box that starts with a version, 0, and flags. */
const full = (type: string, flags: number, ...parts: Uint8Array[]) => box(type, u32(flags), ...parts);

/** No rotation or scaling, as 3 by 3 fixed-point numbers. */
const UPRIGHT = u32(0x10000, 0, 0, 0, 0x10000, 0, 0, 0, 0x40000000);

/** Collects what the index at the front has to say about one track. */
class Samples {
  readonly sizes: number[] = [];
  readonly chunks: { at: number; count: number }[] = [];
  private pending: Uint8Array[] = [];

  get waiting(): number {
    return this.pending.length;
  }

  add(sample: Uint8Array): void {
    this.pending.push(sample);
  }

  /** Takes the oldest waiting samples as one chunk that starts at a place in the file. */
  take(count: number, at: number): Uint8Array[] {
    const taken = this.pending.splice(0, count);
    if (!taken.length) return taken;
    this.sizes.push(...taken.map(sample => sample.length));
    this.chunks.push({ at, count: taken.length });
    return taken;
  }

  /** @param ticks how long each sample lasts */
  table(description: Uint8Array, ticks: number, large: boolean, keys?: number[]): Bytes {
    const { sizes, chunks } = this;
    const runs = chunks.flatMap(({ count }, i) => (i && chunks[i - 1].count === count ? [] : [i + 1, count, 1]));
    return box(
      'stbl',
      full('stsd', 0, u32(1), description),
      full('stts', 0, u32(1, sizes.length, ticks)),
      ...(keys ? [full('stss', 0, u32(keys.length, ...keys))] : []),
      full('stsc', 0, u32(runs.length / 3, ...runs)),
      full('stsz', 0, u32(0, sizes.length, ...sizes)),
      full(large ? 'co64' : 'stco', 0, u32(chunks.length), ints(large ? 8 : 4, ...chunks.map(({ at }) => at)))
    );
  }
}

export interface Mp4Options {
  width: number;
  height: number;
  /** Frames a second. */
  rate: number;
  /** How many frames of each there will be, which sets aside the room for the index. */
  frames: number;
  soundFrames: number;
  /** Seconds since 1970. */
  created: number;
  /** Puts bytes at a place in the file. */
  write: (bytes: Bytes, at: number) => void;
}

/**
 * Writes an MP4 the way YouTube and Instagram ask for it: the index at the front, and no edit lists.
 * The index can only be written last, so room for it is left. Its largest size follows from the number of frames.
 */
export class Mp4Writer {
  private readonly picture = new Samples();
  private readonly sound = new Samples();
  private readonly keys: number[] = [];
  private readonly start: Bytes;
  private readonly room: number;
  private readonly perChunk: number;
  private frames = 0;
  private config: Uint8Array | null = null;
  /** Where the next bytes go, and those that haven't been written yet. */
  private at: number;
  private held: Uint8Array[] = [];
  private heldBytes = 0;

  constructor(private readonly options: Mp4Options) {
    const { frames, soundFrames, rate } = options;
    this.start = box('ftyp', encoder.encode('isom'), u32(512), encoder.encode('isomiso2avc1mp41'));
    this.perChunk = Math.max(1, Math.round(rate * CHUNK_SECONDS));
    const chunks = Math.ceil(frames / this.perChunk) + 1;
    // For each frame its size and perhaps a mark as a key frame; for each chunk its place and frame count.
    this.room = 4096 + 8 * frames + 4 * soundFrames + 2 * 20 * chunks;
    this.at = this.start.length + this.room + 16;
  }

  /** @param config the decoder's settings, which come with the first frame */
  addPicture(sample: Uint8Array, key: boolean, config?: Uint8Array): void {
    this.config ??= config ?? null;
    this.frames++;
    if (key) this.keys.push(this.frames);
    this.picture.add(sample);
    if (this.picture.waiting === this.perChunk) this.endChunk();
  }

  addSound(sample: Uint8Array): void {
    this.sound.add(sample);
  }

  /** Writes what is left, then the index. Gives the size of the file. */
  finish(): number {
    this.endChunk();
    this.put(this.sound.take(Infinity, this.at));
    this.flush();
    const from = this.start.length + this.room;
    const size = this.at - from;
    const large = size >= 2 ** 32;
    // Small files don't need the long form of the size, and not everything reads it.
    const header = large ? join([u32(1), encoder.encode('mdat'), ints(8, size)]) : join([box('free'), u32(size - 8), encoder.encode('mdat')]);
    const index = this.index(this.at >= 2 ** 32);
    const spare = this.room - index.length - 8;
    if (spare < 0) throw new Error('The index of the video outgrew its room');
    this.options.write(join([this.start, index, u32(spare + 8), encoder.encode('free')]), 0);
    this.options.write(header, from);
    return this.at;
  }

  private endChunk(): void {
    this.put(this.picture.take(Infinity, this.at));
    const until = Math.ceil(((this.frames / this.options.rate) * AAC_RATE) / AAC_FRAME);
    this.put(this.sound.take(Math.max(0, until - this.sound.sizes.length), this.at));
  }

  private put(samples: Uint8Array[]): void {
    for (const sample of samples) {
      this.held.push(sample);
      this.heldBytes += sample.length;
      this.at += sample.length;
    }
    if (this.heldBytes >= PIECE) this.flush();
  }

  private flush(): void {
    if (!this.heldBytes) return;
    this.options.write(join(this.held), this.at - this.heldBytes);
    this.held = [];
    this.heldBytes = 0;
  }

  private index(large: boolean): Bytes {
    const { width, height, rate } = this.options;
    const { picture, sound } = this;
    if (!this.config) throw new Error('The encoder gave no settings for its decoder');
    const seconds = { picture: picture.sizes.length / rate, sound: (sound.sizes.length * AAC_FRAME) / AAC_RATE };
    const length = Math.round(Math.max(seconds.picture, seconds.sound) * AAC_RATE);
    const avc1 = box(
      'avc1',
      u16(0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0, width, height),
      // 72 dots per inch, one frame per sample, no name, 24 bits of colour.
      u32(0x480000, 0x480000, 0),
      u16(1),
      new Uint8Array(32),
      u16(24, 0xffff),
      box('avcC', this.config),
      // BT.709 throughout, limited range.
      box('colr', encoder.encode('nclx'), u16(1, 1, 1), u8(0)),
      box('pasp', u32(1, 1))
    );
    const bytes = sound.sizes.reduce((sum, size) => sum + size, 0);
    const tagged = (tag: number, ...parts: Uint8Array[]) => {
      const body = join(parts);
      return join([u8(tag, body.length), body]);
    };
    const esds = full(
      'esds',
      0,
      tagged(
        3,
        u16(2),
        u8(0),
        // MPEG-4 sound: its buffer, and its highest and average bits per second.
        tagged(4, u8(0x40, 0x15, 0, 0x18, 0), u32(...[Math.max(0, ...rates(sound.sizes)), bytes / Math.max(seconds.sound, 1e-3)].map(rate => Math.round(rate * 8))), tagged(5, AAC_CONFIG)),
        tagged(6, u8(2))
      )
    );
    const mp4a = box('mp4a', u16(0, 0, 0, 1, 0, 0, 0, 0, 2, 16, 0, 0), u32(AAC_RATE * 65536), esds);
    return box(
      'moov',
      full('mvhd', 0, u32(...this.times, AAC_RATE, length, 0x10000), u16(0x100, 0), u32(0, 0), UPRIGHT, new Uint8Array(24), u32(3)),
      this.track(1, seconds.picture, rate * TICKS, 'vide', full('vmhd', 1, u16(0, 0, 0, 0)), picture.table(avc1, TICKS, large, this.keys)),
      this.track(2, seconds.sound, AAC_RATE, 'soun', full('smhd', 0, u16(0, 0)), sound.table(mp4a, AAC_FRAME, large))
    );
  }

  private track(id: number, seconds: number, scale: number, kind: 'vide' | 'soun', header: Uint8Array, table: Uint8Array): Bytes {
    const { width, height } = this.options;
    const seen = kind === 'vide';
    return box(
      'trak',
      full('tkhd', 3, u32(...this.times, id, 0, Math.round(seconds * AAC_RATE), 0, 0), u16(0, seen ? 0 : 1, seen ? 0 : 0x100, 0), UPRIGHT, u32(...(seen ? [width * 65536, height * 65536] : [0, 0]))),
      box(
        'mdia',
        // The language is given as undetermined.
        full('mdhd', 0, u32(...this.times, scale, Math.round(seconds * scale)), u16(0x55c4, 0)),
        full('hdlr', 0, u32(0), encoder.encode(kind), u32(0, 0, 0), encoder.encode(seen ? 'VideoHandler\0' : 'SoundHandler\0')),
        box('minf', header, box('dinf', full('dref', 0, u32(1), full('url ', 1))), table)
      )
    );
  }

  /** When the file was made and last changed. */
  private get times(): [number, number] {
    const time = Math.round(this.options.created) + EPOCH;
    return [time, time];
  }
}

/** The bytes in each full second of sound. */
const rates = (sizes: number[]): number[] => {
  const frames = Math.round(AAC_RATE / AAC_FRAME);
  const sums: number[] = [];
  sizes.forEach((size, i) => (sums[Math.floor(i / frames)] = (sums[Math.floor(i / frames)] ?? 0) + size));
  return sums;
};
