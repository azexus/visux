import { PATTERNS, type Panel, type Settings } from '@shared/settings';
import { MONITOR_FLOOR, MONITOR_TOP } from '../audio/monitor.ts';
import type { NoteLines } from '../notes/analyze.ts';
import { BACKGROUND } from './background.ts';
import { link, type Program } from './program.ts';
import { BARS, BEAM, BEAM_VERTEX, BOXES, BOXES_VERTEX, COPY, DITHER, FULLSCREEN, GAUSS, NOTHING, SCOPE, SPECTRUM, TUBE, TUBE_FACE, TUBE_VERTEX } from './shaders.ts';
import { Words, type Word } from './words.ts';

export interface Scene {
  dt: number;
  settings: Settings;
  /** What to draw and where, as fractions of the window. */
  panels: Panel[];
  /** Heights from 0 to 1. */
  bars: Float32Array;
  /** The highest each bar has been, which turns the bars into a frequency monitor, or null. */
  peaks: Float32Array | null;
  /** Fills (low, high) pixel pairs for the spectrum's line, as `trace` does. */
  curve: (out: Float32Array, columns: number, height: number) => void;
  /** Fills (low, high) pixel pairs for a trace of this many columns and this height. */
  trace: (out: Float32Array, columns: number, height: number) => void;
  /** Vectorscope points in 0..1, as x, y pairs. */
  points: Float32Array;
  /** The sound since the last frame, as left, right pairs, for the tube's beam. */
  beam: { samples: Float32Array; count: number; seconds: number; gain: number };
  playing: boolean;
  bass: number;
  /** Strength of a beat starting in this frame, or 0. */
  beat: number;
  /** Fades from 1 after each beat. */
  pulse: number;
  calm: boolean;
  position: number;
  notes: NoteLines | null;
  /** Words to write into the picture. */
  words: Word[];
  /** Whether this is the welcome screen, which shows no panels and is dark in the middle. */
  welcome: boolean;
  /** CSS pixels kept free of panels at the right, for the loudness meter. */
  gutter: number;
  /** Whether to leave room around the frequency monitor for its labels. */
  labels: boolean;
  /** How many times finer than usual the picture is, which glows and small shapes have to make up for. */
  detail: number;
}

interface Target {
  texture: WebGLTexture;
  framebuffer: WebGLFramebuffer;
  width: number;
  height: number;
}

interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** Where the bars were drawn, in CSS pixels from the canvas's top left. */
export interface BarsPlace {
  x: number;
  top: number;
  height: number;
  /** From one bar to the next. */
  pitch: number;
  count: number;
  /** Whether room was left around the bars for labels. */
  labels: boolean;
}

interface Ripple {
  x: number;
  y: number;
  age: number;
  strength: number;
}

const RIPPLE_SECONDS = 1.6;
const MAX_RIPPLES = 4;
const MAX_BOXES = 1024;
/** The background is smooth, so it is drawn no wider than this and enlarged. */
const BACKGROUND_WIDTH = 960;

/** Seconds of notes across the notes view, and where in it "now" sits. */
const NOTES_SECONDS = 6;
export const NOTES_NOW = 0.3;
/** The share of the notes view, from the top, that belongs to the melody. */
export const MELODY_SHARE = 0.58;

/** The loudness meter's width in CSS pixels. Matches .meter in styles.css. */
export const METER_WIDTH = 58;

/** CSS pixels the frequency monitor leaves around its bars for labels, and the least a panel needs for that. */
const LABELS = { left: 34, top: 58, bottom: 20, width: 400, height: 170 };

/** Draws every layer at low resolution into one canvas, then dithers and enlarges the result. */
export class Renderer {
  private readonly gl: WebGL2RenderingContext;
  private readonly programs: Record<
    'background' | 'bars' | 'scope' | 'spectrum' | 'beam' | 'tube' | 'face' | 'fade' | 'copy' | 'boxes' | 'gauss' | 'dither',
    Program
  >;
  private readonly format: { internal: number; type: number };
  private readonly empty: WebGLVertexArrayObject;
  private readonly boxes: { vao: WebGLVertexArrayObject; buffer: WebGLBuffer; data: Float32Array };
  private readonly data: Record<'bars' | 'peaks' | 'trace' | 'points' | 'samples', { texture: WebGLTexture; width: number }>;
  private words: { drawing: Words; texture: WebGLTexture } | null = null;

  /** Where the bars are, or null when they aren't shown. */
  barsPlace: BarsPlace | null = null;

  private width = 0;
  /** The part of the width that panels share. */
  private panelWidth = 0;
  private height = 0;
  private detail = 1;
  private background: Target | null = null;
  private shapes!: Target;
  private tight!: [Target, Target];
  private wide!: [Target, Target];
  private trails: [Target, Target] | null = null;
  private phosphor: Target | null = null;
  private traceData = new Float32Array(0);

  private time = Math.random() * 40;
  private ripples: Ripple[] = [];

  constructor(
    private readonly canvas: HTMLCanvasElement | OffscreenCanvas,
    /** Leaves out the background, so whatever is behind the window shows instead. */
    private readonly clear = false
  ) {
    // Both kinds of canvas have the same method, but not the same type.
    const gl = (canvas as HTMLCanvasElement).getContext('webgl2', {
      alpha: clear,
      antialias: false,
      depth: false,
      stencil: false,
      powerPreference: 'high-performance'
    });
    if (!gl) throw new Error('WebGL2 is not available');
    this.gl = gl;
    const float = gl.getExtension('EXT_color_buffer_float') ?? gl.getExtension('EXT_color_buffer_half_float');
    this.format = float ? { internal: gl.RGBA16F, type: gl.HALF_FLOAT } : { internal: gl.RGBA8, type: gl.UNSIGNED_BYTE };
    this.programs = {
      background: link(gl, FULLSCREEN, BACKGROUND),
      bars: link(gl, FULLSCREEN, BARS),
      scope: link(gl, FULLSCREEN, SCOPE),
      spectrum: link(gl, FULLSCREEN, SPECTRUM),
      beam: link(gl, BEAM_VERTEX, BEAM),
      tube: link(gl, TUBE_VERTEX, TUBE),
      face: link(gl, FULLSCREEN, TUBE_FACE),
      fade: link(gl, FULLSCREEN, NOTHING),
      copy: link(gl, FULLSCREEN, COPY),
      boxes: link(gl, BOXES_VERTEX, BOXES),
      gauss: link(gl, FULLSCREEN, GAUSS),
      dither: link(gl, FULLSCREEN, DITHER)
    };
    this.empty = gl.createVertexArray();
    this.data = { bars: this.dataTexture(), peaks: this.dataTexture(), trace: this.dataTexture(), points: this.dataTexture(), samples: this.dataTexture() };
    this.boxes = this.createBoxes();
  }

  /** Whether the graphics driver has taken everything away. */
  get lost(): boolean {
    return this.gl.isContextLost();
  }

  /** @param ratio device pixels per CSS pixel */
  draw(scene: Scene, ratio: number): void {
    const { gl, canvas, programs } = this;
    if (gl.isContextLost()) return;
    const { dither } = scene.settings;
    // How many device pixels one retro pixel covers.
    const pixel = dither ? Math.max(1, Math.round(scene.settings.pixelSize)) : 1;
    const solid = !dither || scene.settings.solid;
    this.resize(Math.ceil(canvas.width / pixel), Math.ceil(canvas.height / pixel), scene.detail);
    this.panelWidth = this.width - Math.round((scene.gutter * ratio) / pixel);
    gl.disable(gl.BLEND);
    gl.bindVertexArray(this.empty);

    const speed = (scene.calm ? 0.5 : 1) * (1 + (scene.calm ? 0 : scene.bass));
    this.time += scene.dt * speed;
    if (scene.beat > 0 && !scene.calm) this.addRipple(scene.beat);
    if (this.clear) {
      this.background ??= this.target(1, 1);
    } else {
      this.drawBackground(scene.dt);
    }
    this.barsPlace = null;
    this.bind(this.shapes);
    gl.clearColor(0, 0, 0, 1);
    gl.clear(gl.COLOR_BUFFER_BIT);
    const panels = scene.welcome ? [] : scene.panels;
    for (const panel of panels) {
      const rect = this.place(panel);
      if (panel.kind === 'bars') this.drawBars(rect, scene, pixel / ratio, solid);
      else if (panel.kind === 'scope') this.drawScope(rect, scene);
      else if (panel.kind === 'spectrum') this.drawSpectrum(rect, scene, solid);
      else if (panel.kind === 'vector' && scene.settings.vectorMode === 'tube') this.drawTube(rect, scene, solid);
      else if (panel.kind === 'vector') this.drawVector(rect, scene, solid);
      else this.drawNotes(rect, scene, solid);
    }
    this.blur(this.shapes, this.tight);
    this.blur(this.tight[0], this.wide);
    if (scene.words.length) this.writeWords(scene.words);

    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, canvas.width, canvas.height);
    const u = this.use(programs.dither, {
      uBackground: this.background!.texture,
      uShapes: this.shapes.texture,
      uTight: this.tight[0].texture,
      uWide: this.wide[0].texture,
      ...(this.words && { uWords: this.words.texture })
    });
    gl.uniform1i(u.uWorded, scene.words.length ? 1 : 0);
    gl.uniform2f(u.uSize, this.width, this.height);
    gl.uniform1f(u.uPixel, pixel);
    gl.uniform1f(u.uOpacity, this.clear ? 0 : scene.settings.backgroundOpacity);
    gl.uniform1i(u.uDither, dither ? 1 : 0);
    gl.uniform1i(u.uClear, this.clear ? 1 : 0);
    gl.uniform1f(u.uShadow, this.clear ? scene.settings.floatShadow : scene.settings.shadowOpacity);
    gl.uniform1f(u.uBloom, scene.settings.bloom);
    gl.uniform1f(u.uSwell, scene.pulse);
    const quiet = (['notes', 'vector'] as const).flatMap(kind => {
      const panel = panels.find(other => other.kind === kind);
      if (scene.welcome && kind === 'vector') return this.welcomeShade();
      if (!panel) return [-1e4, -1e4, 0, 0];
      const { x, y, w, h } = kind === 'vector' ? centredSquare(this.place(panel)) : this.place(panel);
      return [x, y, w, h];
    });
    gl.uniform4fv(u.uQuiet, quiet);
    gl.uniform1f(u.uStrength, scene.settings.ditherStrength);
    gl.uniform1i(u.uPattern, PATTERNS.indexOf(scene.settings.pattern));
    this.fill();
  }

  private drawBackground(dt: number): void {
    const { gl } = this;
    const shrink = Math.max(1, this.width / BACKGROUND_WIDTH);
    const target = this.fit(this.background, Math.ceil(this.width / shrink), Math.ceil(this.height / shrink));
    this.background = target;
    for (const ripple of this.ripples) ripple.age += dt;
    this.ripples = this.ripples.filter(ripple => ripple.age < RIPPLE_SECONDS);
    const aspect = target.width / target.height;
    const ripples = new Float32Array(MAX_RIPPLES * 4);
    this.ripples.forEach(({ x, y, age, strength }, i) => ripples.set([(2 * x - 1) * aspect, 2 * y - 1, age / RIPPLE_SECONDS, strength], i * 4));
    this.bind(target);
    const u = this.use(this.programs.background);
    gl.uniform2f(u.uResolution, target.width, target.height);
    gl.uniform1f(u.uTime, this.time);
    gl.uniform4fv(u.uRipples, ripples);
    this.fill();
  }

  /** The oval behind the welcome screen's words that is kept dark. */
  private welcomeShade(): number[] {
    const { width, height } = this;
    const [w, h] = [Math.min(width, height * 1.3), height * 0.9];
    return [(width - w) / 2, (height - h) / 2, w, h];
  }

  private writeWords(words: Word[]): void {
    const { gl, canvas } = this;
    this.words ??= { drawing: new Words(), texture: gl.createTexture() };
    const { drawing, texture } = this.words;
    if (!drawing.draw(words, canvas.width, canvas.height)) return;
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RG8, gl.RG, gl.UNSIGNED_BYTE, drawing.canvas);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    this.sampling(gl.LINEAR);
  }

  private addRipple(strength: number): void {
    this.ripples.push({ x: Math.random(), y: Math.random(), age: 0, strength });
    if (this.ripples.length > MAX_RIPPLES) this.ripples.shift();
  }

  /** @param unit CSS pixels per low-resolution pixel */
  private drawBars(area: Rect, { bars, peaks, settings, labels: labelled }: Scene, unit: number, solid: boolean): void {
    const { gl } = this;
    let rect = area;
    const labels = labelled && peaks !== null && area.w * unit >= LABELS.width && area.h * unit >= LABELS.height;
    if (labels) {
      const [left, top, bottom] = [LABELS.left, LABELS.top, LABELS.bottom].map(side => Math.round(side / unit));
      rect = { x: area.x + left, y: area.y + bottom, w: area.w - left, h: area.h - top - bottom };
    }
    // Whole pixels per bar keep the edges sharp, so very narrow panels show fewer bars.
    const count = Math.max(1, Math.min(bars.length, Math.floor(rect.w / 2)));
    const pitch = Math.floor(rect.w / count);
    const gap = Math.min(pitch - 1, Math.round(pitch * settings.barGap));
    const fitted = (values: Float32Array) => {
      if (count === values.length) return values;
      const merged = new Float32Array(count);
      for (let i = 0; i < values.length; i++) {
        const slot = Math.floor((i * count) / values.length);
        merged[slot] = Math.max(merged[slot], values[i]);
      }
      return merged;
    };
    this.uploadData('bars', gl.R32F, gl.RED, fitted(bars), count);
    if (peaks) this.uploadData('peaks', gl.R32F, gl.RED, fitted(peaks), count);
    const u = this.use(this.programs.bars, { uBars: this.data.bars.texture, uPeaks: this.data.peaks.texture });
    const used = pitch * count - gap;
    const x = rect.x + ((rect.w - used) >> 1);
    this.barsPlace = { x: x * unit, top: (this.height - rect.y - rect.h) * unit, height: rect.h * unit, pitch: pitch * unit, count, labels };
    gl.uniform4i(u.uRect, x, rect.y, used, rect.h);
    gl.uniform1i(u.uMonitor, peaks ? 1 : 0);
    // Grid lines every 12 decibels, up from the first multiple of 12 on the scale.
    const range = MONITOR_TOP - MONITOR_FLOOR;
    gl.uniform2f(u.uGrid, ((Math.ceil(MONITOR_FLOOR / 12) * 12 - MONITOR_FLOOR) / range) * rect.h, (12 / range) * rect.h);
    gl.uniform1i(u.uCount, count);
    gl.uniform1i(u.uPitch, pitch);
    gl.uniform1i(u.uWidth, pitch - gap);
    gl.uniform1i(u.uSolid, solid ? 1 : 0);
    this.fillRect(rect);
  }

  private drawScope(rect: Rect, { trace, settings }: Scene): void {
    const { gl } = this;
    if (this.traceData.length !== rect.w * 2) this.traceData = new Float32Array(rect.w * 2);
    trace(this.traceData, rect.w, rect.h);
    this.uploadData('trace', gl.RG32F, gl.RG, this.traceData, rect.w);
    const u = this.use(this.programs.scope, { uTrace: this.data.trace.texture });
    gl.uniform4i(u.uRect, rect.x, rect.y, rect.w, rect.h);
    gl.uniform1f(u.uThickness, settings.lineThickness);
    this.fillRect(rect);
  }

  private drawSpectrum(rect: Rect, { curve, settings }: Scene, solid: boolean): void {
    const { gl } = this;
    if (this.traceData.length !== rect.w * 2) this.traceData = new Float32Array(rect.w * 2);
    // The line is centred on the curve, so half of it needs room above and below.
    curve(this.traceData, rect.w, rect.h - settings.lineThickness);
    this.uploadData('trace', gl.RG32F, gl.RG, this.traceData, rect.w);
    const u = this.use(this.programs.spectrum, { uTrace: this.data.trace.texture });
    gl.uniform4i(u.uRect, rect.x, rect.y, rect.w, rect.h);
    gl.uniform1f(u.uThickness, settings.lineThickness);
    gl.uniform1f(u.uFill, settings.spectrumFill);
    gl.uniform1i(u.uSolid, solid ? 1 : 0);
    this.fillRect(rect);
  }

  private drawVector(rect: Rect, { points, settings, dt, playing }: Scene, solid: boolean): void {
    const { gl, programs } = this;
    const square = centredSquare(rect);
    const size = square.w;
    if (!this.trails || this.trails[0].width !== size) {
      this.trails?.forEach(target => this.dropTarget(target));
      this.trails = [this.target(size, size), this.target(size, size)];
    }
    const [previous, next] = this.trails;
    this.bind(next);
    const fade = this.use(programs.copy, { uSource: previous.texture });
    gl.uniform4f(fade.uRect, 0, 0, size, size);
    gl.uniform1f(fade.uGain, settings.trailLength > 0 ? Math.exp((-3 * dt) / settings.trailLength) : 0);
    gl.uniform1f(fade.uLoss, 0.002);
    this.fill();
    if (playing) {
      const count = points.length / 2;
      const scaled = this.scaledPoints(points, size);
      this.uploadData('points', gl.RG32F, gl.RG, scaled, count);
      const u = this.use(programs.beam, { uPoints: this.data.points.texture });
      gl.uniform2f(u.uSize, size, size);
      // The beam crosses itself constantly, so it needs a finer line than the oscilloscope.
      gl.uniform1f(u.uThickness, Math.max(1, settings.lineThickness - 1));
      gl.uniform1i(u.uSolid, solid ? 1 : 0);
      gl.enable(gl.BLEND);
      gl.blendEquation(gl.MAX);
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, count - 1);
      gl.blendEquation(gl.FUNC_ADD);
      gl.disable(gl.BLEND);
    }
    this.trails.reverse();

    this.bind(this.shapes);
    const place = this.use(programs.copy, { uSource: next.texture });
    gl.uniform4f(place.uRect, square.x, square.y, size, size);
    gl.uniform1f(place.uGain, 1);
    gl.uniform1f(place.uLoss, 0);
    this.fillRect(square, true);
  }

  /** A vectorscope as an old tube shows it: a beam sweeping over phosphor that glows and fades. */
  private drawTube(rect: Rect, { beam, settings, dt }: Scene, solid: boolean): void {
    const { gl, programs } = this;
    const square = centredSquare(rect);
    const phosphor = this.fit(this.phosphor, square.w, square.w);
    this.phosphor = phosphor;
    // How fast the flash and the afterglow die away, per second.
    const flash = 1 / 0.03;
    const afterglow = 3 / Math.max(0.06, settings.trailLength);

    this.bind(phosphor);
    gl.enable(gl.BLEND);
    // Scales what is there by a constant, so the phosphor fades in place without a second texture.
    this.use(programs.fade);
    gl.blendColor(Math.exp(-dt * flash), Math.exp(-dt * afterglow), 0, 0);
    gl.blendFunc(gl.ZERO, gl.CONSTANT_COLOR);
    this.fill();
    if (beam.count > 1) {
      this.uploadData('samples', gl.RG32F, gl.RG, beam.samples, beam.count);
      const u = this.use(programs.tube, { uSamples: this.data.samples.texture });
      gl.uniform1i(u.uCount, beam.count);
      gl.uniform1f(u.uSize, square.w);
      gl.uniform1f(u.uGain, beam.gain);
      gl.uniform1f(u.uSpot, 0.3 + 0.3 * settings.lineThickness);
      gl.uniform2f(u.uFade, beam.seconds * flash, beam.seconds * afterglow);
      gl.blendFunc(gl.ONE, gl.ONE);
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, beam.count - 1);
    }
    gl.disable(gl.BLEND);

    this.bind(this.shapes);
    const face = this.use(programs.face, { uPhosphor: phosphor.texture });
    gl.uniform4f(face.uRect, square.x, square.y, square.w, square.h);
    gl.uniform1i(face.uRuler, settings.tubeRuler ? 1 : 0);
    gl.uniform1i(face.uSolid, solid ? 1 : 0);
    this.fillRect(square, true);
  }

  private pointData = new Float32Array(0);

  private scaledPoints(points: Float32Array, size: number): Float32Array {
    if (this.pointData.length !== points.length) this.pointData = new Float32Array(points.length);
    for (let i = 0; i < points.length; i++) this.pointData[i] = points[i] * size;
    return this.pointData;
  }

  private drawNotes(rect: Rect, { notes, position, detail }: Scene, solid: boolean): void {
    const { gl, boxes } = this;
    const { data } = boxes;
    let count = 0;
    const box = (x: number, y: number, w: number, h: number, light: number) => {
      if (count === MAX_BOXES || w <= 0 || h <= 0) return;
      data.set([x, y, w, h, light], count++ * 5);
    };
    const perSecond = rect.w / NOTES_SECONDS;
    const now = rect.x + Math.round(rect.w * NOTES_NOW);
    const split = rect.y + Math.round(rect.h * (1 - MELODY_SHARE));
    const lanes = [
      { notes: notes?.bass ?? [], y: rect.y + 2, h: split - rect.y - 6 },
      { notes: notes?.melody ?? [], y: split + 4, h: rect.y + rect.h - split - 6 }
    ];
    // Drawn dim, so the dithering turns these into dotted lines.
    box(rect.x, split, rect.w, 1, 0.3);
    for (const lane of lanes) {
      if (!lane.notes.length) continue;
      const { low, high } = pitchSpan(lane.notes);
      const row = lane.h / (high - low + 1);
      const height = Math.max(4, Math.min(12 * detail, Math.round(row * 0.8)));
      for (const note of lane.notes) {
        const start = now + (note.start - position) * perSecond;
        const end = now + (note.end - position) * perSecond;
        if (end < rect.x) continue;
        if (start > rect.x + rect.w) break;
        const sounding = note.start <= position && position < note.end;
        const y = Math.round(lane.y + (note.pitch - low + 0.5) * row - height / 2);
        const from = Math.max(rect.x, Math.round(start));
        const to = Math.min(rect.x + rect.w, Math.max(Math.round(start) + 2, Math.round(end) - 1));
        const light = solid ? 1 : 0.15 + 0.85 * note.confidence;
        if (sounding) box(from, y - 1, to - from, height + 2, 1);
        else box(from, y, to - from, height, end < now && !solid ? light * 0.6 : light);
      }
    }
    box(now, rect.y, 1, rect.h, 1);

    gl.bindVertexArray(boxes.vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, boxes.buffer);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, data, 0, count * 5);
    const u = this.use(this.programs.boxes);
    gl.uniform2f(u.uSize, this.width, this.height);
    gl.enable(gl.BLEND);
    gl.blendEquation(gl.MAX);
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, count);
    gl.blendEquation(gl.FUNC_ADD);
    gl.disable(gl.BLEND);
    gl.bindVertexArray(this.empty);
  }

  private blur(source: Target, [result, scratch]: [Target, Target]): void {
    const { gl, programs } = this;
    let from = source.texture;
    // Two rounds give a glow wide enough to see at low resolution.
    for (const reach of [1, 2]) {
      this.bind(scratch);
      let u = this.use(programs.gauss, { uSource: from });
      gl.uniform2f(u.uSize, scratch.width, scratch.height);
      gl.uniform2f(u.uDirection, reach, 0);
      this.fill();
      this.bind(result);
      u = this.use(programs.gauss, { uSource: scratch.texture });
      gl.uniform2f(u.uSize, result.width, result.height);
      gl.uniform2f(u.uDirection, 0, reach);
      this.fill();
      from = result.texture;
    }
  }

  /** From fractions with y down to whole low-resolution pixels with y up. */
  private place(panel: Panel): Rect {
    const x = Math.round(panel.x * this.panelWidth);
    const w = Math.max(8, Math.round(panel.w * this.panelWidth));
    const h = Math.max(8, Math.round(panel.h * this.height));
    return { x, y: this.height - Math.round(panel.y * this.height) - h, w, h };
  }

  private resize(width: number, height: number, detail: number): void {
    if (width === this.width && height === this.height && detail === this.detail) return;
    if (this.width) [this.shapes, ...this.tight, ...this.wide].forEach(target => this.dropTarget(target));
    this.width = width;
    this.height = height;
    this.detail = detail;
    const reduced = (by: number) => this.target(Math.max(1, Math.ceil(width / by)), Math.max(1, Math.ceil(height / by)));
    this.shapes = this.target(width, height);
    this.tight = [reduced(2 * detail), reduced(2 * detail)];
    this.wide = [reduced(8 * detail), reduced(8 * detail)];
  }

  /** Keeps a target if it already has the right size, or replaces it. */
  private fit(target: Target | null, width: number, height: number): Target {
    if (target?.width === width && target.height === height) return target;
    if (target) this.dropTarget(target);
    return this.target(width, height);
  }

  private target(width: number, height: number): Target {
    const { gl, format } = this;
    const texture = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texImage2D(gl.TEXTURE_2D, 0, format.internal, width, height, 0, gl.RGBA, format.type, null);
    this.sampling(gl.LINEAR);
    const framebuffer = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);
    gl.clearColor(0, 0, 0, 1);
    gl.clear(gl.COLOR_BUFFER_BIT);
    return { texture, framebuffer, width, height };
  }

  private dropTarget(target: Target): void {
    this.gl.deleteTexture(target.texture);
    this.gl.deleteFramebuffer(target.framebuffer);
  }

  private sampling(filter: number): void {
    const { gl } = this;
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  }

  private dataTexture(): { texture: WebGLTexture; width: number } {
    const texture = this.gl.createTexture();
    this.gl.bindTexture(this.gl.TEXTURE_2D, texture);
    this.sampling(this.gl.NEAREST);
    return { texture, width: 0 };
  }

  private uploadData(name: 'bars' | 'peaks' | 'trace' | 'points' | 'samples', internal: number, layout: number, values: Float32Array, width: number): void {
    const { gl } = this;
    const slot = this.data[name];
    gl.bindTexture(gl.TEXTURE_2D, slot.texture);
    if (slot.width >= width) {
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, width, 1, layout, gl.FLOAT, values);
    } else {
      gl.texImage2D(gl.TEXTURE_2D, 0, internal, width, 1, 0, layout, gl.FLOAT, values);
      slot.width = width;
    }
  }

  private createBoxes() {
    const { gl } = this;
    const vao = gl.createVertexArray();
    const buffer = gl.createBuffer();
    const data = new Float32Array(MAX_BOXES * 5);
    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.bufferData(gl.ARRAY_BUFFER, data.byteLength, gl.DYNAMIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 4, gl.FLOAT, false, 20, 0);
    gl.vertexAttribDivisor(0, 1);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 1, gl.FLOAT, false, 20, 16);
    gl.vertexAttribDivisor(1, 1);
    gl.bindVertexArray(null);
    return { vao, buffer, data };
  }

  private bind(target: Target): void {
    this.gl.bindFramebuffer(this.gl.FRAMEBUFFER, target.framebuffer);
    this.gl.viewport(0, 0, target.width, target.height);
  }

  private use(program: Program, textures: Record<string, WebGLTexture> = {}): Program['uniforms'] {
    const { gl } = this;
    gl.useProgram(program.program);
    Object.entries(textures).forEach(([name, texture], unit) => {
      gl.activeTexture(gl.TEXTURE0 + unit);
      gl.bindTexture(gl.TEXTURE_2D, texture);
      gl.uniform1i(program.uniforms[name], unit);
    });
    gl.activeTexture(gl.TEXTURE0);
    return program.uniforms;
  }

  private fill(): void {
    this.gl.drawArrays(this.gl.TRIANGLES, 0, 3);
  }

  private fillRect(rect: Rect, brightest = false): void {
    const { gl } = this;
    gl.enable(gl.SCISSOR_TEST);
    gl.scissor(rect.x, rect.y, rect.w, rect.h);
    if (brightest) {
      gl.enable(gl.BLEND);
      gl.blendEquation(gl.MAX);
    }
    this.fill();
    if (brightest) {
      gl.blendEquation(gl.FUNC_ADD);
      gl.disable(gl.BLEND);
    }
    gl.disable(gl.SCISSOR_TEST);
  }
}

const centredSquare = ({ x, y, w, h }: Rect): Rect => {
  const size = Math.min(w, h);
  return { x: x + ((w - size) >> 1), y: y + ((h - size) >> 1), w: size, h: size };
};

const spans = new WeakMap<NoteLines['bass'], { low: number; high: number }>();

/** The pitches a lane has to show, never less than an octave and a half so the steps stay readable. */
const pitchSpan = (notes: NoteLines['bass']) => {
  let span = spans.get(notes);
  if (!span) {
    let low = Infinity;
    let high = -Infinity;
    for (const { pitch } of notes) {
      low = Math.min(low, pitch);
      high = Math.max(high, pitch);
    }
    const spare = Math.max(0, 18 - (high - low));
    span = { low: low - Math.ceil(spare / 2), high: high + Math.floor(spare / 2) };
    spans.set(notes, span);
  }
  return span;
};
