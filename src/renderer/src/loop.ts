import type { Panel, Settings } from '@shared/settings';
import { PeakHold } from './audio/loudness.ts';
import type { Monitor } from './audio/monitor.ts';
import { METER_WIDTH, Renderer, type BarsPlace, type Scene } from './gl/renderer.ts';
import { Picture } from './picture.ts';
import type { Player } from './player.ts';
import { videoScene } from './video/scene.ts';

export interface View {
  settings: Settings;
  panels: Panel[];
  calm: boolean;
  /** What the overlay shows, while it is open. */
  float: { panel: Panel; gutter: number } | null;
  /** The title of the video being set up, whose frames the window then shows, or null. */
  video: { title: string } | null;
}

/** The overlay's window and the canvas in it. */
export interface FloatTarget {
  window: Window;
  canvas: HTMLCanvasElement;
}

/** What the page's own text needs each frame, kept out of React so it costs no renders. */
export interface Tick {
  position: number;
  duration: number;
  /** The MIDI notes sounding now, or null. */
  bass: number | null;
  melody: number | null;
  /** LUFS now and its recent highest, or -Infinity in silence. */
  loudness: number;
  loudest: number;
  /** The frequency monitor, or null when it is off, and where each window shows its bars, if it does. */
  monitor: Monitor | null;
  bars: BarsPlace | null;
  floatBars: BarsPlace | null;
}

/** Starts the one animation loop that measures the audio and draws everything, in both windows. */
export const startLoop = (canvas: HTMLCanvasElement, player: Player, view: () => View, onTick: (tick: Tick) => void) => {
  let renderer = new Renderer(canvas);
  const picture = new Picture(player.engine.live);
  const { monitor } = picture;
  const peaks = new PeakHold();
  let generation = -1;
  let last = performance.now();
  let resized = true;
  let joined = true;

  let float: (FloatTarget & { renderer: Renderer }) | null = null;
  let cancel = () => {};
  /** Follows the overlay while it is open, because frames stop coming to a minimised window. */
  const schedule = () => {
    const source = float && !float.window.closed ? float.window : window;
    const request = source.requestAnimationFrame(frame);
    cancel = () => source.cancelAnimationFrame(request);
  };

  const frame = () => {
    schedule();
    // Not the time given to the frame, which counts from when its own window opened.
    const now = performance.now();
    const shown = document.visibilityState === 'visible';
    if (resized && shown) {
      // Resizing clears the canvas, so do it only when about to draw.
      resized = false;
      const ratio = window.devicePixelRatio || 1;
      canvas.width = Math.max(1, Math.round(canvas.clientWidth * ratio));
      canvas.height = Math.max(1, Math.round(canvas.clientHeight * ratio));
    }
    const dt = Math.min(0.1, Math.max(0, (now - last) / 1000));
    last = now;
    const { settings, panels, calm, float: overlay, video } = view();
    const { engine } = player;
    const { status, source } = player.snapshot();
    const playing = status === 'playing';
    if (player.generation !== generation) {
      generation = player.generation;
      picture.reset();
    }
    // The end of the last song can still be sounding while the next one loads.
    if (status === 'loading') {
      monitor.reset();
      joined = source === 'queue';
    }

    const live = engine.measure();
    const position = engine.heard;
    // Coming in halfway through a sound looks like a click, so wait until that has passed before holding peaks.
    const shapes = picture.next(live, settings, { dt, calm, playing, hold: playing && joined });
    joined ||= live.recentLeft[0] !== 0 || live.recentRight[0] !== 0;
    const scene: Scene = {
      ...shapes,
      panels,
      position,
      notes: player.lines,
      words: [],
      welcome: status === 'empty',
      gutter: METER_WIDTH,
      labels: true,
      detail: 1
    };
    if (shown && video) {
      const frame = videoScene(shapes, { ...video, position, duration: engine.duration, notes: player.lines }, Math.min(canvas.width, canvas.height));
      renderer.draw(frame.scene, frame.ratio);
    } else if (shown) {
      renderer.draw(scene, window.devicePixelRatio || 1);
    }
    if (float && overlay && !float.window.closed) {
      const { canvas: target } = float;
      const ratio = float.window.devicePixelRatio || 1;
      const width = Math.max(1, Math.round(target.clientWidth * ratio));
      const height = Math.max(1, Math.round(target.clientHeight * ratio));
      if (target.width !== width) target.width = width;
      if (target.height !== height) target.height = height;
      float.renderer.draw({ ...scene, panels: [overlay.panel], gutter: overlay.gutter }, ratio);
    }

    const sounding = (line: 'bass' | 'melody') =>
      player.lines?.[line].find(note => note.start <= position && position < note.end)?.pitch ?? null;
    onTick({
      position,
      duration: engine.duration,
      bass: sounding('bass'),
      melody: sounding('melody'),
      loudness: live.loudness,
      loudest: peaks.update(live.loudness, dt),
      monitor: settings.barMode === 'monitor' ? monitor : null,
      bars: renderer.barsPlace,
      floatBars: float?.renderer.barsPlace ?? null
    });
  };

  const fit = new ResizeObserver(() => (resized = true));
  fit.observe(canvas);

  const lost = (event: Event) => {
    event.preventDefault();
    cancel();
  };
  const restored = () => {
    renderer = new Renderer(canvas);
    last = performance.now();
    schedule();
  };
  canvas.addEventListener('webglcontextlost', lost);
  canvas.addEventListener('webglcontextrestored', restored);
  schedule();

  return {
    stop: () => {
      cancel();
      fit.disconnect();
      canvas.removeEventListener('webglcontextlost', lost);
      canvas.removeEventListener('webglcontextrestored', restored);
    },
    resetPeaks: () => monitor.reset(),
    /** Starts or stops drawing the overlay. */
    setFloat: (target: FloatTarget | null) => {
      cancel();
      float = target && { ...target, renderer: new Renderer(target.canvas, true) };
      target?.canvas.addEventListener('webglcontextlost', event => event.preventDefault());
      target?.canvas.addEventListener('webglcontextrestored', () => {
        if (float?.canvas === target.canvas) float.renderer = new Renderer(target.canvas, true);
      });
      schedule();
    }
  };
};
