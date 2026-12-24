import { ANALYSIS_RATE, ANALYSIS_VERSION, type NoteLines } from './analyze.ts';
import type { WorkerReply } from './worker.ts';

const STORE = 'lines';

const request = <T>(action: IDBRequest<T>) =>
  new Promise<T>((resolve, reject) => {
    action.onsuccess = () => resolve(action.result);
    action.onerror = () => reject(action.error);
  });

let opening: Promise<IDBDatabase> | null = null;

const database = () => {
  opening ??= (() => {
    const open = indexedDB.open('notes', ANALYSIS_VERSION);
    open.onupgradeneeded = () => {
      // Results from an older analysis are out of date, so start again.
      if (open.result.objectStoreNames.contains(STORE)) open.result.deleteObjectStore(STORE);
      open.result.createObjectStore(STORE);
    };
    return request(open);
  })();
  return opening;
};

export const hashOf = async (bytes: ArrayBuffer): Promise<string> =>
  Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), byte => byte.toString(16).padStart(2, '0')).join('');

/** A broken cache only costs time, so its failures never reach the caller. */
export const cachedNotes = async (hash: string): Promise<NoteLines | null> => {
  try {
    return (await request((await database()).transaction(STORE).objectStore(STORE).get(hash))) ?? null;
  } catch {
    return null;
  }
};

const remember = async (hash: string, lines: NoteLines) => {
  try {
    await request((await database()).transaction(STORE, 'readwrite').objectStore(STORE).put(lines, hash));
  } catch {
    // Analysed again next time.
  }
};

/** Analyses a song in a worker. Aborting the signal stops the worker and rejects. */
export const extractNotes = async (
  audio: AudioBuffer,
  hash: string,
  signal: AbortSignal,
  onProgress: (done: number) => void
): Promise<NoteLines> => {
  const offline = new OfflineAudioContext(audio.numberOfChannels > 1 ? 2 : 1, Math.max(1, Math.ceil(audio.duration * ANALYSIS_RATE)), ANALYSIS_RATE);
  const source = new AudioBufferSourceNode(offline, { buffer: audio });
  source.connect(offline.destination);
  source.start();
  const resampled = await offline.startRendering();
  signal.throwIfAborted();
  const left = resampled.getChannelData(0);
  const right = resampled.numberOfChannels > 1 ? resampled.getChannelData(1) : left;
  const lines = await new Promise<NoteLines>((resolve, reject) => {
    const worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });
    const stop = () => {
      worker.terminate();
      signal.removeEventListener('abort', abort);
    };
    const abort = () => {
      stop();
      reject(signal.reason);
    };
    signal.addEventListener('abort', abort);
    worker.onmessage = ({ data }: MessageEvent<WorkerReply>) => {
      if ('progress' in data) return onProgress(data.progress);
      stop();
      resolve(data.lines);
    };
    worker.onerror = event => {
      stop();
      reject(new Error(event.message || 'The note analysis stopped unexpectedly'));
    };
    worker.postMessage({ left, right }, left === right ? [left.buffer] : [left.buffer, right.buffer]);
  });
  void remember(hash, lines);
  return lines;
};
