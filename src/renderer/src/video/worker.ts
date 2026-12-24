import type { Settings } from '@shared/settings';
import julius from '../assets/fonts/JuliusSansOne-Regular.ttf?url';
import mono from '../assets/fonts/VisuxMono-Regular.ttf?url';
import { Recording } from '../audio/recording.ts';
import { LumaReader } from '../gl/luma.ts';
import { Renderer } from '../gl/renderer.ts';
import { WORD_FONTS } from '../gl/words.ts';
import type { NoteLines } from '../notes/analyze.ts';
import { Picture } from '../picture.ts';
import { AAC_FRAME, AAC_RATE, AacEncoder } from './aac.ts';
import { Mp4Writer } from './mp4.ts';
import { videoPixels, videoScene } from './scene.ts';

export interface VideoJob {
  left: Float32Array<ArrayBuffer>;
  right: Float32Array<ArrayBuffer>;
  settings: Settings;
  calm: boolean;
  title: string;
  notes: NoteLines | null;
  codec: string;
  bitrate: number;
  /** Seconds since 1970. */
  created: number;
}

export type VideoReply =
  /** Bytes for a place in the file, to be answered with 'written' once they are there. */
  | { write: Uint8Array<ArrayBuffer>; at: number }
  /** The share that is done. */
  | { progress: number }
  /** It is all written, and this large. */
  | { bytes: number }
  | { error: string };

/** How many frames may wait for the encoder, and pieces of the file for the disk. */
const MOST_FRAMES = 4;
const MOST_WRITES = 4;

const reply = (message: VideoReply, transfer: Transferable[] = []) => self.postMessage(message, { transfer });

let writes = 0;
let written = () => {};

const make = async ({ left, right, settings, calm, title, notes, codec, bitrate, created }: VideoJob) => {
  await Promise.all(
    ([
      [WORD_FONTS.title, julius],
      [WORD_FONTS.time, mono]
    ] as const).map(async ([name, url]) => (self as unknown as { fonts: FontFaceSet }).fonts.add(await new FontFace(name, `url(${url})`).load()))
  );
  const { videoRate: rate } = settings;
  // YouTube asks for key frames half a second apart. Elsewhere the bits are better spent on the picture.
  const keySeconds = settings.videoSite === 'youtube' ? 0.5 : 2;
  const { width, height } = videoPixels(settings);
  const duration = left.length / AAC_RATE;
  const frames = Math.max(1, Math.round(duration * rate));
  const canvas = new OffscreenCanvas(width, height);
  const renderer = new Renderer(canvas);
  const reader = new LumaReader(canvas);
  const recording = new Recording(left, right, AAC_RATE);
  const picture = new Picture(recording.measure(0));
  const sound = new AacEncoder(left, right);
  const file = new Mp4Writer({
    width,
    height,
    rate,
    frames,
    soundFrames: sound.frames,
    created,
    write: (bytes, at) => {
      writes++;
      reply({ write: bytes, at }, [bytes.buffer]);
    }
  });

  let failure: unknown = null;
  let encoded = 0;
  let ready = () => {};
  const encoder = new VideoEncoder({
    output: (chunk, metadata) => {
      try {
        const bytes = new Uint8Array(chunk.byteLength);
        chunk.copyTo(bytes);
        const description = metadata?.decoderConfig?.description;
        file.addPicture(bytes, chunk.type === 'key', description && new Uint8Array(description as ArrayBuffer));
        encoded++;
      } catch (error) {
        failure ??= error;
      }
    },
    error: error => {
      failure ??= error;
      ready();
    }
  });
  encoder.addEventListener('dequeue', () => ready());
  encoder.configure({ codec, width, height, bitrate, framerate: rate, bitrateMode: 'variable', latencyMode: 'quality', avc: { format: 'avc' } });

  /** Hands a finished picture to the encoder. */
  const encode = async (frame: number, planes: Uint8Array<ArrayBuffer>) => {
    const image = new VideoFrame(planes, {
      format: 'I420',
      codedWidth: width,
      codedHeight: height,
      timestamp: Math.round((frame / rate) * 1e6),
      duration: Math.round(1e6 / rate),
      colorSpace: { primaries: 'bt709', transfer: 'bt709', matrix: 'bt709', fullRange: false }
    });
    encoder.encode(image, { keyFrame: frame % (rate * keySeconds) === 0 });
    image.close();
    while (encoder.encodeQueueSize > MOST_FRAMES && !failure) await new Promise<void>(resolve => (ready = resolve));
    while (writes > MOST_WRITES) await new Promise<void>(resolve => (written = resolve));
    if (failure) throw failure;
  };

  let soundFrame = 0;
  let read = 0;
  let toldAt = 0;
  for (let frame = 0; frame < frames; frame++) {
    const time = frame / rate;
    while (soundFrame < sound.frames && (soundFrame * AAC_FRAME) / AAC_RATE <= time) file.addSound(sound.encode(soundFrame++));
    const shapes = picture.next(recording.measure(time), settings, { dt: 1 / rate, calm, playing: true, hold: true });
    const { scene, ratio } = videoScene(shapes, { title, duration, position: time, notes }, Math.min(width, height));
    renderer.draw(scene, ratio);
    if (renderer.lost) throw new Error('The graphics driver stopped.');
    reader.start();
    // Pictures are fetched a little later than drawn, so that drawing and encoding overlap.
    if (reader.full) await encode(read++, await reader.next());
    if (performance.now() - toldAt > 200) {
      toldAt = performance.now();
      reply({ progress: frame / frames });
    }
  }
  while (read < frames) await encode(read++, await reader.next());
  await encoder.flush();
  if (failure) throw failure;
  if (encoded !== frames) throw new Error(`The encoder lost ${frames - encoded} frames`);
  while (soundFrame < sound.frames) file.addSound(sound.encode(soundFrame++));
  const bytes = file.finish();
  while (writes) await new Promise<void>(resolve => (written = resolve));
  reply({ bytes });
};

self.onmessage = ({ data }: MessageEvent<VideoJob | 'written'>) => {
  if (data === 'written') {
    writes--;
    written();
    return;
  }
  make(data).catch((error: unknown) => reply({ error: error instanceof Error ? error.message : String(error) }));
};
