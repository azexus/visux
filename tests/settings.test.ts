import { describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS, fitBox, LAYOUTS, MAX_PANELS, parseSettings, VIDEO_LAYOUTS } from '../src/shared/settings.ts';

describe('parseSettings', () => {
  it.each([null, undefined, 'text', 4, [], {}])('falls back to the defaults for %j', value => {
    expect(parseSettings(value)).toEqual(DEFAULT_SETTINGS);
  });

  it('keeps valid settings as they are', () => {
    const settings = { ...DEFAULT_SETTINGS, viewMode: 'single', barCount: 30, reducedFlashing: true, dither: false, panels: LAYOUTS.wide };
    expect(parseSettings(JSON.parse(JSON.stringify(settings)))).toEqual(settings);
  });

  it('repairs bad values one by one', () => {
    const parsed = parseSettings({ viewMode: 'lava', barCount: 1e9, bloom: 'lots', volume: -3, pattern: 'lines', reducedFlashing: 'yes' });
    expect(parsed).toEqual({ ...DEFAULT_SETTINGS, barCount: 96, volume: 0, pattern: 'lines' });
  });

  it('replaces a frequency range that is backwards or too narrow', () => {
    const { barLow, barHigh } = DEFAULT_SETTINGS;
    expect(parseSettings({ barLow: 5000, barHigh: 100 })).toMatchObject({ barLow, barHigh });
    const { spectrumLow, spectrumHigh } = DEFAULT_SETTINGS;
    expect(parseSettings({ spectrumLow: 900, spectrumHigh: 1000 })).toMatchObject({ spectrumLow, spectrumHigh });
    expect(parseSettings({ barLow: 40, barHigh: 4000 })).toMatchObject({ barLow: 40, barHigh: 4000 });
  });

  it('drops unknown, repeated and surplus panels', () => {
    const at = { x: 0, y: 0, w: 0.5, h: 0.5 };
    const kinds = ['bars', 'bars', 'lava', 'notes', 'scope', 'vector'];
    const { panels } = parseSettings({ panels: kinds.map(kind => ({ kind, ...at })) });
    expect(panels.map(panel => panel.kind)).toEqual(['bars', 'notes', 'scope']);
    expect(panels).toHaveLength(MAX_PANELS);
  });
});

describe('overlay settings', () => {
  it('keeps a sound place and drops a broken one', () => {
    expect(parseSettings({ floatPlace: { x: -1500, y: 20, w: 400, h: 200 } }).floatPlace).toEqual({ x: -1500, y: 20, w: 400, h: 200 });
    expect(parseSettings({ floatPlace: { x: 0, y: 0, w: 1, h: 1 } }).floatPlace).toEqual({ x: 0, y: 0, w: 160, h: 100 });
    expect(parseSettings({ floatPlace: { x: 0, y: null, w: 1, h: 1 } }).floatPlace).toBeNull();
    expect(parseSettings({ floatBar: false, tubeRuler: 'no', floatVisualizer: 'lava' })).toMatchObject({ floatBar: false, tubeRuler: true, floatVisualizer: 'bars' });
  });
});

describe('video settings', () => {
  it('keeps valid choices and layouts', () => {
    const chosen = { videoSize: '4k', videoShape: 'tall', videoRate: 30, videoTitle: false, videoTime: 'both', videoLayouts: { wide: VIDEO_LAYOUTS.wide.large, tall: VIDEO_LAYOUTS.tall.stacked } };
    expect(parseSettings(JSON.parse(JSON.stringify(chosen)))).toEqual({ ...DEFAULT_SETTINGS, ...chosen });
  });

  it('repairs broken ones part by part', () => {
    const { wide, tall } = DEFAULT_SETTINGS.videoLayouts;
    const title = { x: 0.8, y: 2, w: 0.5, h: 0 };
    const parsed = parseSettings({ videoSize: '8k', videoRate: 25, videoLayouts: { wide: { panels: 'none', title, time: { x: 'left' } }, tall: 7 } });
    expect(parsed).toMatchObject({ videoSize: '1080p', videoRate: 60 });
    expect(parsed.videoLayouts).toEqual({ wide: { ...wide, title: { kind: 'title', x: 0.5, y: 0.95, w: 0.5, h: 0.05 } }, tall });
  });
});

describe('fitBox', () => {
  it('keeps a panel on screen and no smaller than the minimum', () => {
    expect(fitBox({ kind: 'bars', x: 0.9, y: -1, w: 0.5, h: 0.01 })).toEqual({ kind: 'bars', x: 0.5, y: 0, w: 0.5, h: 0.15 });
  });

  it('leaves the ready-made layouts alone', () => {
    for (const panel of Object.values(LAYOUTS).flat()) expect(fitBox(panel)).toEqual(panel);
    for (const { panels, title, time } of Object.values(VIDEO_LAYOUTS).flatMap(shape => Object.values(shape))) {
      for (const box of [...panels, title, time]) expect(fitBox(box)).toEqual(box);
    }
  });
});
