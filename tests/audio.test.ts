import { describe, expect, it } from 'vitest';
import { mp3Duration } from '../src/renderer/src/audio/mp3.ts';
import { loudnessOf, PeakHold } from '../src/renderer/src/audio/loudness.ts';
import { Monitor } from '../src/renderer/src/audio/monitor.ts';
import { Bars, BeamFeed, Curve, curveColumns, gainAt, traceColumns, Trigger, vectorPoints } from '../src/renderer/src/audio/shape.ts';
import { Spectrum } from '../src/renderer/src/audio/spectrum.ts';

/** MPEG-1 layer III frames at 128 kbit/s and 44.1 kHz: 417 bytes and 1152 samples each. */
const mp3 = (frames: number, tag = 0) => {
  const bytes = new Uint8Array(tag + frames * 417);
  if (tag) bytes.set([0x49, 0x44, 0x33, 4, 0, 0, 0, 0, (tag - 10) >> 7, (tag - 10) & 127]);
  for (let i = 0; i < frames; i++) bytes.set([0xff, 0xfb, 0x90, 0x00], tag + i * 417);
  return bytes;
};

describe('mp3Duration', () => {
  it('works from the bitrate, with or without a tag in front', () => {
    const seconds = (1000 * 1152) / 44100;
    expect(mp3Duration(mp3(1000).buffer)).toBeCloseTo(seconds, 0);
    expect(mp3Duration(mp3(1000, 2000).buffer)).toBeCloseTo(seconds, 0);
  });

  it('prefers the frame count of a variable bitrate header', () => {
    const bytes = mp3(10);
    bytes.set([...'Xing'].map(letter => letter.charCodeAt(0)), 36);
    new DataView(bytes.buffer).setUint32(40, 1);
    new DataView(bytes.buffer).setUint32(44, 5000);
    expect(mp3Duration(bytes.buffer)).toBeCloseTo((5000 * 1152) / 44100, 3);
  });

  it('gives null for anything else', () => {
    expect(mp3Duration(new ArrayBuffer(0))).toBeNull();
    expect(mp3Duration(new ArrayBuffer(5000))).toBeNull();
    expect(mp3Duration(new TextEncoder().encode('not an mp3 at all').buffer as ArrayBuffer)).toBeNull();
  });
});

const options = { count: 40, smoothing: 0, rise: 26, lowGain: 0, highGain: 0, low: 35, high: 16000, bass: 0, height: 1, cap: 1 };

describe('Bars', () => {
  const spectrum = (hertz: number, binWidth: number) => new Float32Array(2048).fill(-120).fill(-12, Math.round(hertz / binWidth), Math.round(hertz / binWidth) + 1);

  it('puts a higher tone further right and settles at silence', () => {
    const bars = new Bars();
    const peakOf = (hertz: number) => {
      const loud = spectrum(hertz, 10);
      for (let i = 0; i < 30; i++) bars.update(loud, loud, 10, options, 1 / 60);
      const heights = [...bars.heights];
      const quiet = new Float32Array(2048).fill(-Infinity);
      for (let i = 0; i < 200; i++) bars.update(quiet, quiet, 10, options, 1 / 60);
      expect(Math.max(...bars.heights)).toBe(0);
      return heights.indexOf(Math.max(...heights));
    };
    const places = [60, 250, 1000, 4000, 12000].map(peakOf);
    expect(places).toEqual([...places].sort((a, b) => a - b));
    expect(new Set(places).size).toBe(5);
  });

  it('rises faster than it falls and stays within 0 to 1', () => {
    const bars = new Bars();
    const loud = new Float32Array(2048).fill(20);
    bars.update(loud, loud, 10, { ...options, count: 20, smoothing: 0.5 }, 1 / 60);
    const risen = bars.heights[10];
    for (let i = 0; i < 60; i++) bars.update(loud, loud, 10, { ...options, count: 20, smoothing: 0.5 }, 1 / 60);
    expect(Math.max(...bars.heights)).toBeLessThanOrEqual(1);
    const top = bars.heights[10];
    const quiet = new Float32Array(2048).fill(-Infinity);
    bars.update(quiet, quiet, 10, { ...options, count: 20, smoothing: 0.5 }, 1 / 60);
    expect(top - bars.heights[10]).toBeLessThan(risen);
  });
});

describe('Bars options', () => {
  const settle = (change: Partial<typeof options>, hertz = 100, level = -12) => {
    const bars = new Bars();
    const loud = new Float32Array(2048).fill(-120).fill(level, Math.round(hertz / 10), Math.round(hertz / 10) + 2);
    for (let i = 0; i < 60; i++) bars.update(loud, loud, 10, { ...options, ...change }, 1 / 60);
    return [...bars.heights];
  };
  const peak = (heights: number[]) => heights.indexOf(Math.max(...heights));

  it('gives loud neighbours a flat top at the cap', () => {
    const heights = settle({ cap: 0.4, smoothing: 1, height: 3 });
    expect(Math.max(...heights)).toBeCloseTo(0.4);
    expect(heights.filter(height => height > 0.399).length).toBeGreaterThan(2);
  });

  it('scales with the height setting', () => {
    expect(Math.max(...settle({ height: 0.5 }, 100, -40))).toBeCloseTo(Math.max(...settle({}, 100, -40)) / 2);
  });

  it('gives the bass more width, and more height next to the treble, as the bias rises', () => {
    expect(peak(settle({ bass: 1 }, 200))).toBeGreaterThan(peak(settle({ bass: 0 }, 200)));
    expect(Math.max(...settle({ bass: 1 }, 5000, -40))).toBeLessThan(Math.max(...settle({ bass: 0 }, 5000, -40)));
  });

  it('shows only the chosen range', () => {
    expect(Math.max(...settle({ low: 400 }, 100))).toBe(0);
    expect(Math.max(...settle({ high: 1000 }, 5000))).toBe(0);
  });
});

describe('rise time', () => {
  const firstFrame = (rise: number, smoothing = 0) => {
    const bars = new Bars();
    const loud = new Float32Array(2048).fill(-30);
    return bars.update(loud, loud, 10, { ...options, rise, smoothing }, 1 / 60)[10];
  };

  it('jumps at once at 0 and takes longer the higher it is, whatever the smoothing', () => {
    const full = firstFrame(0);
    expect(full).toBeGreaterThan(0.5);
    expect(firstFrame(100)).toBeLessThan(full * 0.2);
    expect(firstFrame(20)).toBeGreaterThan(firstFrame(100));
    expect(firstFrame(0, 1)).toBeCloseTo(full);
  });
});

describe('low and high gain', () => {
  it('change their own end and leave the middle alone', () => {
    expect(gainAt(50, 12, -6)).toBe(12);
    expect(gainAt(800, 12, -6)).toBeCloseTo(0);
    expect(gainAt(12000, 12, -6)).toBe(-6);
    const flat = new Float32Array(2048).fill(-45);
    const heights = (change: object) => [...new Bars().update(flat, flat, 10, { ...options, rise: 0, ...change }, 1 / 60)];
    const plain = heights({});
    const raised = heights({ lowGain: 10 });
    expect(raised[2]).toBeGreaterThan(plain[2]);
    expect(raised[38]).toBeCloseTo(plain[38]);
    expect(heights({ highGain: -10 })[38]).toBeLessThan(plain[38]);
  });
});

describe('Curve', () => {
  it('peaks at the tone, stays in range and is drawn without gaps', () => {
    const curve = new Curve();
    const tone = new Float32Array(2048).fill(-120).fill(0, 99, 102);
    const heights = curve.update(tone, tone, 10, { ...options, rise: 0, smoothing: 0.5 }, 1 / 60);
    const peak = heights.indexOf(Math.max(...heights));
    expect(35 * (16000 / 35) ** (peak / 255)).toBeGreaterThan(900);
    expect(35 * (16000 / 35) ** (peak / 255)).toBeLessThan(1100);
    const out = new Float32Array(1400);
    curveColumns(out, heights, 700, 300);
    expect(Math.min(...out)).toBeGreaterThanOrEqual(0);
    expect(Math.max(...out)).toBeLessThanOrEqual(300);
    for (let i = 1; i < 700; i++) {
      expect(out[i * 2]).toBeLessThanOrEqual(out[i * 2 - 1]);
      expect(out[i * 2 + 1]).toBeGreaterThanOrEqual(out[i * 2 - 2]);
    }
  });
});

describe('Spectrum', () => {
  const rate = 48000;
  const size = 8192;
  const measure = (left: Float32Array, right = left) => {
    const out = [new Float32Array(size / 2), new Float32Array(size / 2)];
    new Spectrum(size, rate).measure(left, right, out[0], out[1]);
    return out;
  };
  /** A tone at an exact bin that began this many seconds ago. */
  const tone = (bin: number, since = 1) => Float32Array.from({ length: size }, (_, i) => (size - i > since * rate ? 0 : Math.sin((2 * Math.PI * bin * i) / size)));

  it('keeps the channels apart and reads a full-scale tone as an AnalyserNode would', () => {
    const [left, right] = measure(tone(100), tone(300));
    expect(left[100]).toBeCloseTo(20 * Math.log10(0.21), 1);
    expect(right[300]).toBeCloseTo(20 * Math.log10(0.21), 1);
    expect(left[300]).toBeLessThan(-90);
    expect(right[100]).toBeLessThan(-90);
  });

  it('shows a new sound within 20 dB after 20 ms, and within 7 dB after 45 ms', () => {
    const full = measure(tone(100))[0][100];
    expect(measure(tone(100, 0.02))[0][100]).toBeGreaterThan(full - 20);
    expect(measure(tone(100, 0.045))[0][100]).toBeGreaterThan(full - 7);
  });

  it('keeps loud bass out of the bars above it', () => {
    const [left] = measure(tone(9));
    expect(Math.max(...left.subarray(45))).toBeLessThan(left[9] - 55);
  });
});

describe('Monitor', () => {
  const rate = 48000;
  const bars = { count: 60, low: 20, high: 20000 };
  const wave = (hertz: number, decibels: number) =>
    Float32Array.from({ length: 8192 }, (_, i) => 10 ** (decibels / 20) * Math.sin((2 * Math.PI * hertz * i) / rate));
  const read = (left: Float32Array, right = left) => {
    const monitor = new Monitor(rate);
    monitor.update(left, right, 800, bars, true);
    return monitor;
  };

  it('reads any tone to within half a decibel, in the right bar', () => {
    for (let hertz = 32; hertz < 18000; hertz *= 1.137) {
      const monitor = read(wave(hertz, -14));
      const top = Math.max(...monitor.levels);
      expect(Math.abs(top + 14), `${hertz} Hz reads ${top}`).toBeLessThan(0.5);
      const bar = monitor.levels.indexOf(top);
      expect(monitor.edge(bar) / 1.03).toBeLessThan(hertz);
      expect(monitor.edge(bar + 1) * 1.03).toBeGreaterThan(hertz);
    }
  });

  it('adds up noise by its energy', () => {
    let seed = 1;
    const noise = Float32Array.from({ length: 8192 }, () => ((seed = (seed * 16807) % 2147483647) / 2147483647 - 0.5) * 0.5);
    // Uniform noise of this size has a power of 1/48. A tone's is half its squared amplitude.
    const share = 15000 / 24000;
    expect(Math.abs(read(noise).zoneLevels[4] - 10 * Math.log10((2 * share) / 48))).toBeLessThan(1.5);
  });

  it('sorts sounds into their zones', () => {
    for (const [zone, hertz] of [40, 90, 200, 1000, 9000].entries()) {
      const { zoneLevels } = read(wave(hertz, -10));
      expect(zoneLevels.indexOf(Math.max(...zoneLevels))).toBe(zone);
      expect(Math.abs(zoneLevels[zone] + 10)).toBeLessThan(0.5);
    }
  });

  it('catches a click that came and went between two frames', () => {
    const quiet = new Float32Array(8192);
    const click = quiet.slice();
    for (let i = 0; i < 480; i++) click[8192 - 2400 + i] = 0.5 * Math.sin((2 * Math.PI * 9000 * i) / rate);
    const monitor = new Monitor(rate);
    monitor.update(click, click, 2800, bars, true);
    expect(monitor.zonePeaks[4]).toBeGreaterThan(-10);
    monitor.update(quiet, quiet, 800, bars, true);
    expect(monitor.zoneLevels[4]).toBeLessThan(-100);
    expect(Math.max(...monitor.levels)).toBeLessThan(-100);
    expect(Math.max(...monitor.peaks)).toBeGreaterThan(-10);
    monitor.reset();
    expect(Math.max(...monitor.peaks)).toBe(-Infinity);
  });

  it('leaves the peaks alone when told not to hold', () => {
    const monitor = new Monitor(rate);
    monitor.update(wave(100, 0), wave(100, 0), 800, bars, false);
    expect(Math.max(...monitor.peaks)).toBe(-Infinity);
  });
});

describe('loudness', () => {
  it('adds the channels up and gives silence as -Infinity', () => {
    const wave = Float32Array.from({ length: 48000 }, (_, i) => Math.sin((2 * Math.PI * 1000 * i) / 48000));
    const quiet = new Float32Array(48000);
    expect(loudnessOf(wave, quiet, 19200)).toBeCloseTo(-0.691 - 3.01, 1);
    expect(loudnessOf(wave, wave, 19200)).toBeCloseTo(-0.691, 1);
    expect(loudnessOf(quiet, quiet, 19200)).toBe(-Infinity);
  });

  it('holds a peak, then lets it sink to the present level', () => {
    const hold = new PeakHold();
    hold.update(-10, 0.1);
    expect(hold.update(-30, 1)).toBe(-10);
    expect(hold.update(-30, 1)).toBeLessThan(-10);
    for (let i = 0; i < 5; i++) hold.update(-30, 1);
    expect(hold.level).toBe(-30);
  });
});

describe('Trigger', () => {
  it('holds a moving wave still', () => {
    const trigger = new Trigger();
    const starts = Array.from({ length: 20 }, (_, frame) => {
      const phase = frame * 0.9;
      const samples = Float32Array.from({ length: 4096 }, (_, i) => Math.sin(i * 0.05 + phase) + 0.4 * Math.sin(i * 0.1 + 2 * phase));
      const start = trigger.find(samples, 1536);
      return samples[start + 20];
    });
    const settled = starts.slice(5);
    expect(Math.max(...settled) - Math.min(...settled)).toBeLessThan(0.15);
  });
});

describe('drawing helpers', () => {
  it('traces silence as a line through the middle', () => {
    const out = new Float32Array(20);
    traceColumns(out, new Float32Array(4096), 0, 1536, 10, 100, 1);
    expect([...out]).toEqual(Array(20).fill(50));
  });

  it('draws mono as a vertical line and leans towards the louder side', () => {
    const wave = Float32Array.from({ length: 64 }, (_, i) => Math.sin(i / 3));
    const out = new Float32Array(128);
    vectorPoints(out, wave, wave, 64, 1);
    for (let i = 0; i < 64; i++) expect(out[i * 2]).toBeCloseTo(0.5);
    vectorPoints(out, new Float32Array(64).fill(1), new Float32Array(64), 64, 1);
    expect(out[0]).toBeLessThan(0.5);
    expect(out[1]).toBeGreaterThan(0.5);
  });
});

describe('BeamFeed', () => {
  it('hands out every sample once and in order, though batches and frames are uneven', () => {
    const feed = new BeamFeed(4096);
    const latest = new Float32Array(4096);
    let made = 0;
    const drawn: number[] = [];
    let arrived = 0;
    for (let frame = 0; frame < 300; frame++) {
      // Sound comes 1920 samples at a time, drawing asks for about 800.
      const batch = arrived < frame * 800 ? 1920 : 0;
      arrived += batch;
      latest.copyWithin(0, batch);
      for (let i = 4096 - batch; i < 4096; i++) latest[i] = ++made;
      feed.take(latest, latest, batch, 780 + (frame % 5) * 10);
      if (feed.count && drawn.length) expect(feed.samples[0]).toBe(drawn[drawn.length - 1]);
      for (let i = 1; i < feed.count; i++) drawn.push(feed.samples[i * 2]);
    }
    const from = drawn.findIndex(value => value > 0);
    expect(drawn.length).toBeGreaterThan(200_000);
    for (let i = from + 1; i < drawn.length; i++) if (drawn[i] !== drawn[i - 1] + 1) throw new Error(`gap at ${i}`);
  });

  it('catches up after a long pause without reading outside the buffer', () => {
    const feed = new BeamFeed(4096);
    const wave = new Float32Array(4096).fill(0.5);
    feed.take(wave, wave, 1e6, 4800);
    expect(feed.count).toBeLessThanOrEqual(4096);
    expect(feed.samples.subarray(0, feed.count * 2).every(value => value === 0.5)).toBe(true);
  });
});
