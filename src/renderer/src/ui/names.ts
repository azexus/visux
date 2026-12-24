import type { BarMode, Pattern, VectorMode, VideoShape, VideoSite, VideoSize, VideoTime, ViewMode, Visualizer } from '@shared/settings';

export const VISUALIZER_NAMES: Record<Visualizer, string> = { bars: 'Bars', scope: 'Scope', vector: 'Vector', notes: 'Notes', spectrum: 'Spectrum' };
export const BAR_MODE_NAMES: Record<BarMode, string> = { visual: 'Visualizer', monitor: 'Frequency monitor' };
export const VECTOR_MODE_NAMES: Record<VectorMode, string> = { digital: 'Digital', tube: 'Tube' };
export const VIEW_NAMES: Record<ViewMode, string> = { auto: 'Fit window', single: 'Single', combined: 'Combined' };
export const VIDEO_SITE_NAMES: Record<VideoSite, string> = { youtube: 'YouTube', social: 'Instagram, TikTok' };
export const VIDEO_SIZE_NAMES: Record<VideoSize, string> = { '1080p': '1080p', '4k': '4K' };
export const VIDEO_SHAPE_NAMES: Record<VideoShape, string> = { wide: '16:9', tall: '9:16' };
export const VIDEO_TIME_NAMES: Record<VideoTime, string> = { off: 'No time', elapsed: 'Elapsed', both: 'Elapsed / total' };
export const PATTERN_NAMES: Record<Pattern, string> = {
  bayer8: 'Fine',
  bayer4: 'Medium',
  bayer2: 'Coarse',
  halftone: 'Halftone',
  lines: 'Lines',
  crosshatch: 'Hatch',
  noise: 'Noise'
};
