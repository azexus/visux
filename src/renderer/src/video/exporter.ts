import type { Settings } from '@shared/settings';
import type { Track } from '@shared/bridge';
import { LONGEST_DECODED } from '../audio/engine.ts';
import { mp3Duration } from '../audio/mp3.ts';
import type { NoteLines } from '../notes/analyze.ts';
import { cachedNotes, extractNotes, hashOf } from '../notes/extract.ts';
import { AAC_RATE } from './aac.ts';
import { videoPixels } from './scene.ts';
import type { VideoJob, VideoReply } from './worker.ts';

export interface ExportState {
  status: 'idle' | 'choosing' | 'preparing' | 'notes' | 'making' | 'done' | 'failed';
  /** 0 to 1, within this status. */
  progress: number;
  /** Seconds until it is done, once that can be told. */
  left: number | null;
  /** The file's name, without its folder. */
  file: string | null;
  message: string | null;
  /** How large the finished file is. */
  bytes: number;
}

/** The average bits per second of the sound, roughly. */
const SOUND_RATE = 300e3;
/** Instagram takes 25 Mbit/s and 300 MB at most. These leave room, as the encoder only aims for a rate. */
const SOCIAL_RATE = 18e6;
const SOCIAL_BYTES = 285e6;
/** The most Instagram's documentation allows. TikTok takes 4 GB. */
export const INSTAGRAM_BYTES = 300e6;
/** However few bits it is given, the encoder needs about this many a second for dots under 4 pixels wide. */
const DOTS_RATE = 15e6;
/** Fine dots need far more than ordinary video, so this is well above what YouTube suggests; it sets no limit. */
const RATES = { '1080p': { 30: 25e6, 60: 40e6 }, '4k': { 30: 60e6, 60: 100e6 } } as const;

/** Bits per second for the picture. */
export const videoBitrate = ({ videoSite, videoSize, videoRate }: Settings, seconds: number): number =>
  videoSite === 'social' ? Math.min(SOCIAL_RATE, Math.round((SOCIAL_BYTES * 8) / Math.max(1, seconds) - SOUND_RATE)) : RATES[videoSize][videoRate];

/** The most bytes a video is likely to take. */
export const videoBytes = (settings: Settings, seconds: number): number => {
  const least = settings.dither && settings.pixelSize >= 4 ? 0 : DOTS_RATE;
  return ((Math.max(least, videoBitrate(settings, seconds)) + SOUND_RATE) * seconds) / 8;
};

/** H.264 High, at the lowest level that allows this many pixels a second. */
const codecFor = (settings: Settings): string => {
  const { width, height } = videoPixels(settings);
  if (width * height <= 1920 * 1080) return 'avc1.64002A';
  return settings.videoRate === 30 ? 'avc1.640033' : 'avc1.640034';
};

interface Order {
  track: Track;
  title: string;
  settings: Settings;
  calm: boolean;
  /** The song's notes, if they are known already. */
  notes: NoteLines | null;
}

const IDLE: ExportState = { status: 'idle', progress: 0, left: null, file: null, message: null, bytes: 0 };

/** Turns a song into a video file, one at a time, while the player goes on. */
export class Exporter {
  private state = IDLE;
  private readonly listeners = new Set<() => void>();
  private job: AbortController | null = null;

  readonly subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  readonly snapshot = () => this.state;

  get busy(): boolean {
    return this.job !== null;
  }

  async start(order: Order): Promise<void> {
    if (this.job) return;
    const job = new AbortController();
    const { signal } = job;
    this.job = job;
    this.set({ ...IDLE, status: 'choosing' });
    let file: string | null = null;
    try {
      file = await window.visux.createVideo(order.title.trim() || order.track.name);
      if (file === null) return this.set(IDLE);
      this.set({ ...IDLE, status: 'preparing', file });
      const work = await this.prepare(order, signal);
      this.set({ status: 'making', progress: 0 });
      const bytes = await this.make(work, signal);
      await window.visux.finishVideo();
      this.set({ status: 'done', progress: 1, left: null, bytes });
    } catch (error) {
      if (file !== null) await window.visux.cancelVideo().catch(() => undefined);
      if (signal.aborted) return this.set(IDLE);
      console.error(error);
      const text = String(error);
      this.set({
        status: 'failed',
        left: null,
        message: text.includes('ENOSPC')
          ? 'The disk is full, so the video couldn’t be finished.'
          : /EACCES|EPERM|EROFS/.test(text)
            ? 'Visux isn’t allowed to save files in that folder.'
            : `Couldn’t make the video. ${error instanceof Error ? error.message : text}`
      });
    } finally {
      this.job = null;
    }
  }

  cancel(): void {
    this.job?.abort();
  }

  /** Forgets the last result. */
  dismiss(): void {
    if (!this.job) this.set(IDLE);
  }

  private async prepare({ track, title, settings, calm, notes }: Order, signal: AbortSignal): Promise<VideoJob> {
    const bytes = await window.visux.readFile(track.id);
    signal.throwIfAborted();
    const seconds = mp3Duration(bytes);
    if (seconds === null || seconds > LONGEST_DECODED) throw new Error('Only songs under 15 minutes can be made into videos.');
    const hash = await hashOf(bytes);
    // Decoded afresh, at the rate that videos use, whatever the sound card's is.
    const audio = await new OfflineAudioContext(2, 1, AAC_RATE).decodeAudioData(bytes);
    signal.throwIfAborted();
    const { panels } = settings.videoLayouts[settings.videoShape];
    let lines = notes;
    if (!lines && panels.some(panel => panel.kind === 'notes')) {
      lines = await cachedNotes(hash);
      if (!lines) {
        this.set({ status: 'notes', progress: 0 });
        lines = await extractNotes(audio, hash, signal, progress => this.set({ progress }));
      }
      signal.throwIfAborted();
    }
    const left = audio.getChannelData(0);
    return {
      left,
      right: audio.numberOfChannels > 1 ? audio.getChannelData(1) : left.slice(),
      settings,
      calm,
      title,
      notes: lines,
      codec: codecFor(settings),
      bitrate: videoBitrate(settings, audio.duration),
      created: Date.now() / 1000
    };
  }

  private make(work: VideoJob, signal: AbortSignal): Promise<number> {
    return new Promise((resolve, reject) => {
      const worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });
      const stop = () => {
        worker.terminate();
        signal.removeEventListener('abort', abort);
      };
      const fail = (error: unknown) => {
        stop();
        reject(error);
      };
      const abort = () => fail(signal.reason);
      signal.addEventListener('abort', abort);
      const startedAt = performance.now();
      worker.onmessage = ({ data }: MessageEvent<VideoReply>) => {
        if ('write' in data) {
          window.visux.writeVideo(data.write, data.at).then(() => worker.postMessage('written'), fail);
        } else if ('progress' in data) {
          const spent = (performance.now() - startedAt) / 1000;
          this.set({ progress: data.progress, left: spent > 3 && data.progress > 0 ? (spent / data.progress) * (1 - data.progress) : null });
        } else if ('error' in data) {
          fail(new Error(data.error));
        } else {
          stop();
          resolve(data.bytes);
        }
      };
      worker.onerror = event => fail(new Error(event.message || 'It stopped unexpectedly.'));
      worker.postMessage(work, [work.left.buffer, work.right.buffer]);
    });
  }

  private set(change: Partial<ExportState>): void {
    this.state = { ...this.state, ...change };
    this.listeners.forEach(listener => listener());
  }
}
