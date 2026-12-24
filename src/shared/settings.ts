export const VISUALIZERS = ['bars', 'scope', 'vector', 'notes', 'spectrum'] as const;
export type Visualizer = (typeof VISUALIZERS)[number];

export const VIEW_MODES = ['auto', 'single', 'combined'] as const;
export type ViewMode = (typeof VIEW_MODES)[number];

export const PATTERNS = ['bayer8', 'bayer4', 'bayer2', 'halftone', 'lines', 'crosshatch', 'noise'] as const;
export type Pattern = (typeof PATTERNS)[number];

export const VECTOR_MODES = ['digital', 'tube'] as const;
export type VectorMode = (typeof VECTOR_MODES)[number];

/** Something's place in a picture, as fractions from its top left. */
export interface Box<Kind extends string = string> {
  kind: Kind;
  x: number;
  y: number;
  w: number;
  h: number;
}

/** A visualizer's place in the combined view, whose picture is the window less the meter's strip. */
export type Panel = Box<Visualizer>;

/** Bars are either shaped to look good, or an exact reading of each frequency's level. */
export const BAR_MODES = ['visual', 'monitor'] as const;
export type BarMode = (typeof BAR_MODES)[number];

/** A place on the desktop, in screen pixels. */
export interface Place {
  x: number;
  y: number;
  w: number;
  h: number;
}

export const VIDEO_SITES = ['youtube', 'social'] as const;
/** Whose rules a video keeps to: YouTube's, or the stricter ones of Instagram and TikTok. */
export type VideoSite = (typeof VIDEO_SITES)[number];

export const VIDEO_SIZES = ['1080p', '4k'] as const;
export type VideoSize = (typeof VIDEO_SIZES)[number];

export const VIDEO_SHAPES = ['wide', 'tall'] as const;
/** 16:9 or 9:16. */
export type VideoShape = (typeof VIDEO_SHAPES)[number];

export const VIDEO_RATES = [60, 30] as const;
export type VideoRate = (typeof VIDEO_RATES)[number];

export const VIDEO_TIMES = ['off', 'elapsed', 'both'] as const;
/** The clock in a video: none, the time elapsed, or that and the song's length. */
export type VideoTime = (typeof VIDEO_TIMES)[number];

/** Where a video shows what. The words keep their places while they are switched off. */
export interface VideoLayout {
  panels: Panel[];
  title: Box<'title'>;
  time: Box<'time'>;
}

export const MIN_FLOAT = { w: 160, h: 100 };

export const MAX_PANELS = 3;
export const MIN_PANEL = 0.15;
/** The least width and height of the words in a video. */
export const MIN_WORDS = { w: 0.1, h: 0.05 };
/** Panels snap to a grid of this many steps in each direction. */
export const PANEL_GRID = 40;

/** The bars and the spectrum always cover at least this ratio of frequencies: one octave. */
export const MIN_BAR_SPAN = 2;

export interface Settings {
  visualizer: Visualizer;
  /** 1 shows the background at full brightness. */
  backgroundOpacity: number;
  viewMode: ViewMode;
  panels: Panel[];
  barMode: BarMode;
  barCount: number;
  barGap: number;
  barSmoothing: number;
  /** The frequencies at the left and right edges of the bars, in hertz. */
  barLow: number;
  barHigh: number;
  /** How far the bars favour the bass, in both width and height. */
  barBass: number;
  barHeight: number;
  /** The tallest a bar can get, as a share of the space it has. */
  barCap: number;
  /** Decibels added to the low and high frequencies. */
  barLowGain: number;
  barHighGain: number;
  /** Milliseconds a bar takes to rise most of the way to a louder sound. 0 is at once. */
  barRise: number;
  /** The same for the spectrum, which has its own copy of each. */
  spectrumSmoothing: number;
  spectrumLow: number;
  spectrumHigh: number;
  spectrumBass: number;
  spectrumHeight: number;
  spectrumCap: number;
  spectrumLowGain: number;
  spectrumHighGain: number;
  spectrumRise: number;
  /** How bright the area under the spectrum's line is. */
  spectrumFill: number;
  lineThickness: number;
  vectorMode: VectorMode;
  trailLength: number;
  /** Whether the tube shows its dotted scale. */
  tubeRuler: boolean;
  /** Off shows smooth greys. */
  dither: boolean;
  /** Whether shapes are drawn in plain white even when dithered. Without dithering they always are. */
  solid: boolean;
  ditherStrength: number;
  pixelSize: number;
  pattern: Pattern;
  bloom: number;
  /** How far the background gives way around the shapes. */
  shadowOpacity: number;
  /** The same for the overlay, where the shadow falls on whatever is behind the window. */
  floatShadow: number;
  beatSensitivity: number;
  /** null follows the system's reduced motion preference. */
  reducedFlashing: boolean | null;
  /** Milliseconds to hold the picture back, for sound that arrives later than the system says. */
  pictureDelay: number;
  volume: number;
  /** What the overlay, a small window above other apps, shows. */
  floatVisualizer: Visualizer;
  /** Off leaves only the visualizer itself, with no title bar, buttons or black behind it. */
  floatBar: boolean;
  floatMeter: boolean;
  /** Where the overlay was last, or null before its first use. */
  floatPlace: Place | null;
  videoSite: VideoSite;
  /** Only for YouTube. Elsewhere videos are always 1080p. */
  videoSize: VideoSize;
  videoShape: VideoShape;
  /** Frames per second. */
  videoRate: VideoRate;
  videoTitle: boolean;
  videoTime: VideoTime;
  /** Whether 4K videos use dots of single pixels, rather than ones as large as at 1080p. */
  videoFineDots: boolean;
  /** Each shape of video has a layout of its own. */
  videoLayouts: Record<VideoShape, VideoLayout>;
}

export const LAYOUTS: Record<'sides' | 'stacked' | 'wide', Panel[]> = {
  sides: [
    { kind: 'bars', x: 0.25, y: 0.2, w: 0.5, h: 0.6 },
    { kind: 'scope', x: 0.025, y: 0.3, w: 0.2, h: 0.4 },
    { kind: 'vector', x: 0.775, y: 0.3, w: 0.2, h: 0.4 }
  ],
  stacked: [
    { kind: 'bars', x: 0.1, y: 0.275, w: 0.8, h: 0.4 },
    { kind: 'scope', x: 0.1, y: 0.05, w: 0.8, h: 0.2 },
    { kind: 'vector', x: 0.35, y: 0.7, w: 0.3, h: 0.275 }
  ],
  wide: [
    { kind: 'bars', x: 0.05, y: 0.45, w: 0.9, h: 0.45 },
    { kind: 'scope', x: 0.05, y: 0.1, w: 0.55, h: 0.3 },
    { kind: 'vector', x: 0.65, y: 0.1, w: 0.3, h: 0.3 }
  ]
};

const words = (title: Omit<Box, 'kind'>, time: Omit<Box, 'kind'>) => ({
  title: { kind: 'title', ...title } as const,
  time: { kind: 'time', ...time } as const
});

/** Ready-made layouts for videos, with room for the words. The first of each is the default. */
export const VIDEO_LAYOUTS = {
  wide: {
    sides: { panels: LAYOUTS.sides, ...words({ x: 0.1, y: 0.825, w: 0.8, h: 0.075 }, { x: 0.4, y: 0.9, w: 0.2, h: 0.05 }) },
    stacked: {
      panels: [
        { kind: 'bars', x: 0.1, y: 0.25, w: 0.8, h: 0.35 },
        { kind: 'scope', x: 0.1, y: 0.05, w: 0.8, h: 0.175 },
        { kind: 'vector', x: 0.1, y: 0.65, w: 0.2, h: 0.3 }
      ],
      ...words({ x: 0.35, y: 0.725, w: 0.55, h: 0.1 }, { x: 0.35, y: 0.85, w: 0.55, h: 0.05 })
    },
    large: {
      panels: [
        { kind: 'bars', x: 0.05, y: 0.35, w: 0.9, h: 0.45 },
        { kind: 'scope', x: 0.05, y: 0.05, w: 0.65, h: 0.25 },
        { kind: 'vector', x: 0.75, y: 0.05, w: 0.2, h: 0.25 }
      ],
      ...words({ x: 0.05, y: 0.85, w: 0.7, h: 0.1 }, { x: 0.775, y: 0.875, w: 0.175, h: 0.05 })
    }
  },
  tall: {
    sides: {
      panels: [
        { kind: 'bars', x: 0.05, y: 0.375, w: 0.9, h: 0.275 },
        { kind: 'scope', x: 0.05, y: 0.225, w: 0.9, h: 0.15 },
        { kind: 'vector', x: 0.2, y: 0.675, w: 0.6, h: 0.2 }
      ],
      ...words({ x: 0.1, y: 0.1, w: 0.8, h: 0.075 }, { x: 0.3, y: 0.175, w: 0.4, h: 0.05 })
    },
    stacked: {
      panels: [
        { kind: 'bars', x: 0.05, y: 0.45, w: 0.9, h: 0.25 },
        { kind: 'scope', x: 0.05, y: 0.725, w: 0.9, h: 0.15 },
        { kind: 'vector', x: 0.1, y: 0.1, w: 0.8, h: 0.325 }
      ],
      ...words({ x: 0.1, y: 0.875, w: 0.8, h: 0.05 }, { x: 0.3, y: 0.925, w: 0.4, h: 0.05 })
    },
    large: {
      panels: [
        { kind: 'bars', x: 0.05, y: 0.325, w: 0.9, h: 0.4 },
        { kind: 'scope', x: 0.05, y: 0.75, w: 0.55, h: 0.15 },
        { kind: 'vector', x: 0.65, y: 0.75, w: 0.3, h: 0.15 }
      ],
      ...words({ x: 0.1, y: 0.125, w: 0.8, h: 0.1 }, { x: 0.3, y: 0.225, w: 0.4, h: 0.05 })
    }
  }
} satisfies Record<VideoShape, Record<string, VideoLayout>>;

export const DEFAULT_SETTINGS: Settings = {
  visualizer: 'bars',
  backgroundOpacity: 0.55,
  viewMode: 'auto',
  panels: LAYOUTS.sides,
  barMode: 'visual',
  barCount: 63,
  barGap: 0.3,
  barSmoothing: 0.6,
  barLow: 28,
  barHigh: 10000,
  barBass: 0.7,
  barHeight: 1,
  barCap: 0.6,
  barLowGain: 0,
  barHighGain: 0,
  barRise: 10,
  spectrumSmoothing: 0.4,
  spectrumLow: 28,
  spectrumHigh: 16000,
  spectrumBass: 0.3,
  spectrumHeight: 1,
  spectrumCap: 1,
  spectrumLowGain: 0,
  spectrumHighGain: 0,
  spectrumRise: 10,
  spectrumFill: 1,
  lineThickness: 2,
  vectorMode: 'digital',
  trailLength: 0.35,
  tubeRuler: true,
  dither: true,
  solid: false,
  ditherStrength: 1,
  pixelSize: 1,
  pattern: 'bayer8',
  bloom: 0.6,
  shadowOpacity: 0.3,
  floatShadow: 0.6,
  beatSensitivity: 0.5,
  reducedFlashing: null,
  pictureDelay: 0,
  volume: 0.8,
  floatVisualizer: 'bars',
  floatBar: true,
  floatMeter: true,
  floatPlace: null,
  videoSite: 'youtube',
  videoSize: '1080p',
  videoShape: 'wide',
  videoRate: 60,
  videoTitle: true,
  videoTime: 'elapsed',
  videoFineDots: false,
  videoLayouts: { wide: VIDEO_LAYOUTS.wide.sides, tall: VIDEO_LAYOUTS.tall.sides }
};

type NumericKey = Exclude<{ [K in keyof Settings]: Settings[K] extends number ? K : never }[keyof Settings], 'videoRate'>;
type FlagKey = { [K in keyof Settings]: Settings[K] extends boolean ? K : never }[keyof Settings];

export const RANGES: Record<NumericKey, { min: number; max: number; step: number }> = {
  barCount: { min: 12, max: 96, step: 1 },
  barGap: { min: 0, max: 0.8, step: 0.05 },
  barSmoothing: { min: 0, max: 1, step: 0.05 },
  barLow: { min: 10, max: 20000, step: 1 },
  barHigh: { min: 10, max: 20000, step: 1 },
  barBass: { min: 0, max: 1, step: 0.05 },
  barHeight: { min: 0.25, max: 3, step: 0.05 },
  barCap: { min: 0.1, max: 1, step: 0.05 },
  barLowGain: { min: -20, max: 20, step: 1 },
  barHighGain: { min: -20, max: 20, step: 1 },
  barRise: { min: 0, max: 200, step: 5 },
  spectrumSmoothing: { min: 0, max: 1, step: 0.05 },
  spectrumLow: { min: 10, max: 20000, step: 1 },
  spectrumHigh: { min: 10, max: 20000, step: 1 },
  spectrumBass: { min: 0, max: 1, step: 0.05 },
  spectrumHeight: { min: 0.25, max: 3, step: 0.05 },
  spectrumCap: { min: 0.1, max: 1, step: 0.05 },
  spectrumLowGain: { min: -20, max: 20, step: 1 },
  spectrumHighGain: { min: -20, max: 20, step: 1 },
  spectrumRise: { min: 0, max: 200, step: 5 },
  spectrumFill: { min: 0, max: 1, step: 0.05 },
  lineThickness: { min: 1, max: 8, step: 1 },
  trailLength: { min: 0, max: 2, step: 0.05 },
  backgroundOpacity: { min: 0, max: 1, step: 0.05 },
  ditherStrength: { min: 0, max: 1, step: 0.05 },
  pixelSize: { min: 1, max: 10, step: 1 },
  bloom: { min: 0, max: 1.5, step: 0.05 },
  shadowOpacity: { min: 0, max: 1, step: 0.05 },
  floatShadow: { min: 0, max: 1, step: 0.05 },
  beatSensitivity: { min: 0, max: 1, step: 0.05 },
  pictureDelay: { min: -300, max: 300, step: 10 },
  volume: { min: 0, max: 1, step: 0.01 }
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

const oneOf = <T extends string | number>(value: unknown, options: readonly T[], fallback: T): T =>
  options.includes(value as T) ? (value as T) : fallback;

/** Snaps a box to the grid and keeps all of it in the picture. */
export const fitBox = <B extends Box>(box: B): B => {
  const snap = (value: number) => Math.round(value * PANEL_GRID) / PANEL_GRID;
  const least = box.kind === 'title' || box.kind === 'time' ? MIN_WORDS : { w: MIN_PANEL, h: MIN_PANEL };
  const w = clamp(snap(box.w), least.w, 1);
  const h = clamp(snap(box.h), least.h, 1);
  return { ...box, w, h, x: clamp(snap(box.x), 0, 1 - w), y: clamp(snap(box.y), 0, 1 - h) };
};

const readBox = <Kind extends string>(kind: Kind, value: unknown): Box<Kind> | null => {
  if (!isRecord(value)) return null;
  const { x, y, w, h } = value;
  if (![x, y, w, h].every(Number.isFinite)) return null;
  return fitBox<Box<Kind>>({ kind, x: x as number, y: y as number, w: w as number, h: h as number });
};

const readPanels = (value: unknown, fallback: Panel[]): Panel[] => {
  if (!Array.isArray(value)) return fallback;
  const panels: Panel[] = [];
  for (const item of value) {
    if (panels.length === MAX_PANELS) break;
    if (!isRecord(item) || !VISUALIZERS.includes(item.kind as Visualizer)) continue;
    if (panels.some(panel => panel.kind === item.kind)) continue;
    const panel = readBox(item.kind as Visualizer, item);
    if (panel) panels.push(panel);
  }
  return panels.length ? panels : fallback;
};

const readLayout = (value: unknown, fallback: VideoLayout): VideoLayout => {
  const source = isRecord(value) ? value : {};
  return {
    panels: readPanels(source.panels, fallback.panels),
    title: readBox('title', source.title) ?? fallback.title,
    time: readBox('time', source.time) ?? fallback.time
  };
};

const readPlace = (value: unknown): Place | null => {
  if (!isRecord(value)) return null;
  const { x, y, w, h } = value;
  if (![x, y, w, h].every(Number.isFinite)) return null;
  const whole = (side: unknown, min: number) => Math.round(clamp(side as number, min, 20000));
  return { x: whole(x, -20000), y: whole(y, -20000), w: whole(w, MIN_FLOAT.w), h: whole(h, MIN_FLOAT.h) };
};

/** Turns anything, such as a hand-edited or older settings file, into valid settings. */
export const parseSettings = (value: unknown): Settings => {
  const source = isRecord(value) ? value : {};
  const layouts = isRecord(source.videoLayouts) ? source.videoLayouts : {};
  const flag = (key: FlagKey) => {
    const given = source[key];
    return typeof given === 'boolean' ? given : DEFAULT_SETTINGS[key];
  };
  const settings: Settings = {
    ...DEFAULT_SETTINGS,
    visualizer: oneOf(source.visualizer, VISUALIZERS, DEFAULT_SETTINGS.visualizer),
    viewMode: oneOf(source.viewMode, VIEW_MODES, DEFAULT_SETTINGS.viewMode),
    barMode: oneOf(source.barMode, BAR_MODES, DEFAULT_SETTINGS.barMode),
    vectorMode: oneOf(source.vectorMode, VECTOR_MODES, DEFAULT_SETTINGS.vectorMode),
    pattern: oneOf(source.pattern, PATTERNS, DEFAULT_SETTINGS.pattern),
    panels: readPanels(source.panels, DEFAULT_SETTINGS.panels),
    dither: flag('dither'),
    solid: flag('solid'),
    tubeRuler: flag('tubeRuler'),
    floatVisualizer: oneOf(source.floatVisualizer, VISUALIZERS, DEFAULT_SETTINGS.floatVisualizer),
    floatBar: flag('floatBar'),
    floatMeter: flag('floatMeter'),
    floatPlace: readPlace(source.floatPlace),
    videoSite: oneOf(source.videoSite, VIDEO_SITES, DEFAULT_SETTINGS.videoSite),
    videoSize: oneOf(source.videoSize, VIDEO_SIZES, DEFAULT_SETTINGS.videoSize),
    videoShape: oneOf(source.videoShape, VIDEO_SHAPES, DEFAULT_SETTINGS.videoShape),
    videoRate: oneOf(source.videoRate, VIDEO_RATES, DEFAULT_SETTINGS.videoRate),
    videoTitle: flag('videoTitle'),
    videoTime: oneOf(source.videoTime, VIDEO_TIMES, DEFAULT_SETTINGS.videoTime),
    videoFineDots: flag('videoFineDots'),
    videoLayouts: {
      wide: readLayout(layouts.wide, DEFAULT_SETTINGS.videoLayouts.wide),
      tall: readLayout(layouts.tall, DEFAULT_SETTINGS.videoLayouts.tall)
    },
    reducedFlashing: typeof source.reducedFlashing === 'boolean' ? source.reducedFlashing : null
  };
  for (const key of Object.keys(RANGES) as NumericKey[]) {
    const number = source[key];
    if (typeof number === 'number' && Number.isFinite(number)) {
      settings[key] = clamp(number, RANGES[key].min, RANGES[key].max);
    }
  }
  for (const [low, high] of [
    ['barLow', 'barHigh'],
    ['spectrumLow', 'spectrumHigh']
  ] as const) {
    if (settings[high] >= settings[low] * MIN_BAR_SPAN) continue;
    settings[low] = DEFAULT_SETTINGS[low];
    settings[high] = DEFAULT_SETTINGS[high];
  }
  return settings;
};
