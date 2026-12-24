import type { Settings } from '@shared/settings';
import { BeatDetector } from './audio/beat.ts';
import type { LiveAudio } from './audio/live.ts';
import { Monitor, monitorHeight } from './audio/monitor.ts';
import { Bars, BeamFeed, Curve, curveColumns, traceColumns, Trigger, vectorPoints, type LevelOptions } from './audio/shape.ts';
import type { Scene } from './gl/renderer.ts';

/** Samples across the oscilloscope, about a 30th of a second. */
const TRACE_LENGTH = 1536;
const VECTOR_POINTS = 1024;

/** The parts of a scene that follow from the sound, whatever they are drawn on. */
export type Shapes = Omit<Scene, 'panels' | 'position' | 'notes' | 'words' | 'welcome' | 'gutter' | 'labels' | 'detail'>;

/** Turns measurements of the sound into what to draw, frame by frame. Live pictures and videos both use it. */
export class Picture {
  readonly monitor: Monitor;
  private readonly bars = new Bars();
  private readonly curve = new Curve();
  private readonly trigger = new Trigger();
  private readonly beats = new BeatDetector();
  private readonly mono: Float32Array;
  private readonly points = new Float32Array(VECTOR_POINTS * 2);
  private readonly beam: BeamFeed;
  private heardUntil = 0;
  private clock = 0;
  private pulse = 0;
  private shownPulse = 0;
  private gain = 1;

  /** @param first measurements of the kind that will follow */
  constructor(first: LiveAudio) {
    this.monitor = new Monitor(first.sampleRate);
    this.mono = new Float32Array(first.waveLeft.length);
    this.beam = new BeamFeed(first.waveLeft.length);
  }

  /** Forgets the last song. */
  reset(): void {
    this.beats.reset();
    this.monitor.reset();
  }

  /**
   * @param dt seconds since the last frame
   * @param hold whether the frequency monitor's peaks may rise
   */
  next(live: LiveAudio, settings: Settings, { dt, calm, playing, hold }: { dt: number; calm: boolean; playing: boolean; hold: boolean }): Shapes {
    const { monitor, mono, points, beam } = this;
    const { waveLeft, waveRight } = live;
    this.clock += dt;
    let peak = 0;
    for (let i = 0; i < mono.length; i++) {
      mono[i] = (waveLeft[i] + waveRight[i]) / 2;
      peak = Math.max(peak, Math.abs(waveLeft[i]), Math.abs(waveRight[i]));
    }
    // Quiet songs are enlarged, slowly enough that dynamics still show.
    const wanted = Math.min(2.5, 0.9 / Math.max(peak, 0.01));
    this.gain += (wanted - this.gain) * (1 - Math.exp(-dt * (wanted < this.gain ? 8 : 0.6)));
    const { gain } = this;

    const beat = playing ? this.beats.update(live.bass, this.clock, settings.beatSensitivity) : 0;
    this.pulse = beat > 0 ? Math.max(this.pulse, beat) : this.pulse * Math.exp(-dt * 5.5);
    // Calm mode swells gently instead of flashing.
    this.shownPulse = calm ? this.shownPulse + (this.pulse * 0.3 - this.shownPulse) * (1 - Math.exp(-dt * 4)) : this.pulse;

    const start = this.trigger.find(mono, TRACE_LENGTH);
    vectorPoints(points, waveLeft, waveRight, VECTOR_POINTS, gain);
    const arrived = (live.time - this.heardUntil) * live.sampleRate;
    beam.take(waveLeft, waveRight, arrived, dt * live.sampleRate);
    this.heardUntil = live.time;
    const barOptions = {
      count: Math.round(settings.barCount),
      smoothing: settings.barSmoothing,
      rise: settings.barRise,
      low: settings.barLow,
      high: settings.barHigh,
      bass: settings.barBass,
      lowGain: settings.barLowGain,
      highGain: settings.barHighGain,
      height: settings.barHeight,
      cap: settings.barCap
    };
    const monitoring = settings.barMode === 'monitor';
    if (monitoring) monitor.update(live.recentLeft, live.recentRight, arrived, barOptions, hold);
    const curveOptions: LevelOptions = {
      smoothing: settings.spectrumSmoothing,
      rise: settings.spectrumRise,
      low: settings.spectrumLow,
      high: settings.spectrumHigh,
      bass: settings.spectrumBass,
      lowGain: settings.spectrumLowGain,
      highGain: settings.spectrumHighGain,
      height: settings.spectrumHeight,
      cap: settings.spectrumCap
    };
    const heights = this.curve.update(live.spectrumLeft, live.spectrumRight, live.binWidth, curveOptions, dt);
    return {
      dt,
      settings,
      bars: monitoring ? monitor.levels.map(monitorHeight) : this.bars.update(live.spectrumLeft, live.spectrumRight, live.binWidth, barOptions, dt),
      peaks: monitoring ? monitor.peaks.map(monitorHeight) : null,
      curve: (out, columns, height) => curveColumns(out, heights, columns, height),
      trace: (out, columns, height) => traceColumns(out, mono, start, TRACE_LENGTH, columns, height, gain),
      points,
      beam: { samples: beam.samples, count: beam.count, seconds: 1 / live.sampleRate, gain },
      playing,
      bass: Math.min(1, live.bass),
      beat,
      pulse: this.shownPulse,
      calm
    };
  }
}
