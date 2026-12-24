import { LONG_BANDS, SCALE_CODES, SHORT_BANDS, SPECTRUM_CODES } from '../src/renderer/src/video/aac-tables.ts';

/** Reads what AacEncoder writes, straight from the standard's description and with no speed in mind. */

const books = [SCALE_CODES, ...SPECTRUM_CODES].map(codes => new Map(codes.map((code, i) => [code, i])));

const transform = (lines: Float64Array): Float64Array => {
  const size = lines.length * 2;
  const shift = (size / 2 + 1) / 2;
  const used = [...lines.keys()].filter(k => lines[k] !== 0);
  return Float64Array.from({ length: size }, (_, i) => {
    let sum = 0;
    for (const k of used) sum += lines[k] * Math.cos(((2 * Math.PI) / size) * (i + shift) * (k + 0.5));
    return (sum * 2) / size / 32768;
  });
};

const rise = (length: number, i: number) => Math.sin((Math.PI * (i + 0.5)) / (2 * length));

export const decodeAac = (frames: Uint8Array[]) => {
  const out = [0, 1].map(() => new Float32Array((frames.length + 1) * 1024));
  const kinds: number[] = [];
  frames.forEach((bytes, frame) => {
    let at = 0;
    const read = (count: number) => {
      let value = 0;
      for (let i = 0; i < count; i++, at++) value = value * 2 + ((bytes[at >> 3] >> (7 - (at & 7))) & 1);
      return value;
    };
    const code = (book: number) => {
      let value = 0;
      for (let length = 1; length < 20; length++) {
        value = value * 2 + read(1);
        const index = books[book].get(value * 32 + length);
        if (index !== undefined) return index;
      }
      throw new Error('No such code');
    };
    if (read(3) !== 1 || read(4) !== 0 || read(1) !== 1 || read(1) !== 0) throw new Error('Not a pair of channels with a common window');
    const kind = read(2);
    kinds.push(kind);
    read(1);
    const short = kind === 2;
    const bands = read(short ? 4 : 6);
    if (read(short ? 7 : 1) !== 0) throw new Error('Unexpected grouping or prediction');
    const offsets = short ? SHORT_BANDS : LONG_BANDS;
    const windows = short ? 8 : 1;
    const joint = read(2) === 1 ? Array.from({ length: bands * windows }, () => read(1)) : [];
    const spectra = [0, 1].map(() => {
      let scale = read(8);
      const chosen: number[] = [];
      for (let window = 0; window < windows; window++) {
        while (chosen.length < (window + 1) * bands) {
          const book = read(4);
          let length = 0;
          let part: number;
          const full = short ? 7 : 31;
          do length += part = read(short ? 3 : 5);
          while (part === full);
          for (let i = 0; i < length; i++) chosen.push(book);
        }
        if (chosen.length !== (window + 1) * bands) throw new Error('A section runs on into the next window');
      }
      const scales = chosen.map(book => (book ? (scale += code(0) - 60) : 0));
      if (read(3) !== 0) throw new Error('Unexpected tools');
      const lines = new Float64Array(1024);
      chosen.forEach((book, band) => {
        if (!book) return;
        const start = Math.floor(band / bands) * 128;
        for (let i = start + offsets[band % bands]; i < start + offsets[(band % bands) + 1]; ) {
          const index = code(book);
          const values =
            book <= 4
              ? [27, 9, 3, 1].map(place => (Math.floor(index / place) % 3) - (book <= 2 ? 1 : 0))
              : ((wide: number, less: number) => [Math.floor(index / wide) - less, (index % wide) - less])(...((book <= 6 ? [9, 4] : [book <= 8 ? 8 : book <= 10 ? 13 : 17, 0]) as [number, number]));
          const signs = values.map(value => (value && (book === 3 || book === 4 || book >= 7) && read(1) ? -1 : 1));
          values.forEach((value, j) => {
            let size = Math.abs(value);
            if (book === 11 && size === 16) {
              let power = 4;
              while (read(1)) power++;
              size = 2 ** power + read(power);
            }
            lines[i + j] = Math.sign(value) * signs[j] * size ** (4 / 3) * 2 ** ((scales[band] - 100) / 4);
          });
          i += values.length;
        }
      });
      return lines;
    });
    if (read(3) !== 7) throw new Error('The frame does not end where it should');
    joint.forEach((on, band) => {
      if (!on) return;
      const start = Math.floor(band / bands) * 128;
      for (let i = start + offsets[band % bands]; i < start + offsets[(band % bands) + 1]; i++) {
        const [mid, side] = [spectra[0][i], spectra[1][i]];
        spectra[0][i] = mid + side;
        spectra[1][i] = mid - side;
      }
    });
    spectra.forEach((lines, channel) => {
      const add = (i: number, value: number) => (out[channel][frame * 1024 + i] += value);
      if (short) {
        for (let window = 0; window < 8; window++) {
          transform(lines.subarray(window * 128, (window + 1) * 128)).forEach((value, i) => add(448 + window * 128 + i, value * rise(128, i < 128 ? i : 255 - i)));
        }
        return;
      }
      const steep = (i: number) => (i < 448 ? 0 : i < 576 ? rise(128, i - 448) : 1);
      transform(lines).forEach((value, i) => {
        const side = i < 1024 ? i : 2047 - i;
        add(i, value * (kind === (i < 1024 ? 3 : 1) ? steep(side) : rise(1024, side)));
      });
    });
  });
  return { left: out[0], right: out[1], kinds };
};
