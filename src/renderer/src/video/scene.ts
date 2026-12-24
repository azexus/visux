import type { Settings, VideoSize } from '@shared/settings';
import { clock } from '../clock.ts';
import type { Scene } from '../gl/renderer.ts';
import type { Word } from '../gl/words.ts';
import type { NoteLines } from '../notes/analyze.ts';
import type { Shapes } from '../picture.ts';

/** The shorter side of a video, in pixels. */
const SHORT_SIDE: Record<VideoSize, number> = { '1080p': 1080, '4k': 2160 };

/** Instagram takes no more than 1920 pixels across, so videos for it are 1080p. */
export const videoPixels = ({ videoSite, videoSize, videoShape }: Settings): { width: number; height: number } => {
  const short = SHORT_SIDE[videoSite === 'social' ? '1080p' : videoSize];
  const long = (short * 16) / 9;
  return videoShape === 'wide' ? { width: long, height: short } : { width: short, height: long };
};

/** Single pixels in a 1080p video cost more than Instagram allows, and turn to mush when a site compresses them. */
const SOCIAL_DOT = 2;

/** How many pixels wide a dot of the dithering is, in a picture this many times as large as 1080p. */
const videoDot = ({ dither, pixelSize, videoSite, videoFineDots }: Settings, scale: number): number => {
  if (!dither) return 1;
  const social = videoSite === 'social';
  if (videoFineDots && !social && scale > 1) return pixelSize;
  return Math.max(1, Math.round(scale * (social ? Math.max(SOCIAL_DOT, pixelSize) : pixelSize)));
};

/** What a video shows besides the shapes. */
export interface VideoText {
  title: string;
  duration: number;
}

export interface VideoMoment extends VideoText {
  position: number;
  notes: NoteLines | null;
}

const wordsOf = ({ videoLayouts, videoShape, videoTitle, videoTime }: Settings, { title, duration, position }: VideoMoment): Word[] => {
  const layout = videoLayouts[videoShape];
  const words: Word[] = [];
  if (videoTitle && title.trim()) words.push({ ...layout.title, text: title, font: 'title' });
  if (videoTime !== 'off') {
    const total = clock(duration);
    const both = videoTime === 'both';
    const now = clock(Math.min(position, duration));
    words.push({ ...layout.time, text: both ? `${now} / ${total}` : now, longest: both ? `${total} / ${total}` : total, font: 'time' });
  }
  return words;
};

/**
 * Arranges the shapes as a frame of a video. Sizes are those of a 1080p picture, and grow and shrink with it,
 * so the preview, a 1080p video and a 4K one look alike.
 * @param short the shorter side of the picture being drawn on, in pixels
 */
export const videoScene = (shapes: Shapes, moment: VideoMoment, short: number): { scene: Scene; ratio: number } => {
  const { settings } = shapes;
  const scale = short / SHORT_SIDE['1080p'];
  const usual = settings.dither ? settings.pixelSize : 1;
  const dot = videoDot(settings, scale);
  // The renderer draws in dots, so larger ones need thinner lines and tighter glows to look the same.
  const finer = (scale * usual) / dot;
  return {
    ratio: scale,
    scene: {
      ...shapes,
      settings: { ...settings, pixelSize: dot, lineThickness: Math.max(1, Math.round(settings.lineThickness * finer)) },
      detail: Math.max(0.5, finer),
      panels: settings.videoLayouts[settings.videoShape].panels,
      position: moment.position,
      notes: moment.notes,
      words: wordsOf(settings, moment),
      welcome: false,
      gutter: 0,
      labels: false
    }
  };
};
