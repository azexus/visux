import type { Track } from '@shared/bridge';
import { AudioEngine } from './audio/engine.ts';
import type { NoteLines } from './notes/analyze.ts';
import { cachedNotes, extractNotes, hashOf } from './notes/extract.ts';

export type NotesStatus = 'none' | 'working' | 'ready' | 'too-long' | 'failed' | 'desktop';

export interface PlayerState {
  queue: Track[];
  /** The current track's place in the queue, or -1. */
  index: number;
  status: 'empty' | 'loading' | 'playing' | 'paused';
  /** Whether this is a song from the queue or whatever the desktop is playing. */
  source: 'queue' | 'desktop';
  /** What the desktop is playing, if known. */
  title: string | null;
  /** Tracks that couldn't be played; they are skipped. */
  broken: ReadonlySet<string>;
  message: string | null;
  notes: NotesStatus;
  /** 0 to 1 while notes are being worked out. */
  progress: number;
}

/** The name of what is being shown, or null when there is nothing. */
export const titleOf = ({ source, title, queue, index }: PlayerState): string | null =>
  source === 'desktop' ? (title ?? 'Desktop audio') : (queue[index]?.name ?? null);

/** The queue and the current song. React reads its state; the frame loop reads the engine directly. */
export class Player {
  readonly engine = new AudioEngine();
  lines: NoteLines | null = null;
  /** Changes with every load, so the frame loop knows to start afresh. */
  generation = 0;

  private state: PlayerState = {
    queue: [],
    index: -1,
    status: 'empty',
    source: 'queue',
    title: null,
    broken: new Set(),
    message: null,
    notes: 'none',
    progress: 0
  };
  private readonly listeners = new Set<() => void>();
  private analysis: AbortController | null = null;

  constructor() {
    this.engine.onEnded = () => {
      const next = this.neighbour(1);
      if (next >= 0) void this.select(next);
      else this.set({ status: 'paused' });
    };
    let known: string | null = null;
    window.visux.onDesktop(news => {
      if (this.state.source !== 'desktop') return;
      if ('audio' in news) this.engine.feed(news.audio);
      else if ('lost' in news) this.leaveDesktop('The desktop’s sound can’t be reached any more.');
      else if (news.title !== this.state.title) {
        // Another song: beats and peaks start afresh. A pause in between doesn't count.
        if (news.title && news.title !== known) this.generation++;
        known = news.title ?? known;
        this.set({ title: news.title });
      }
    });
  }

  readonly subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  readonly snapshot = () => this.state;

  /** Adds tracks to the queue and plays the first of them, unless something is already playing. */
  add(tracks: Track[]): void {
    if (!tracks.length) return;
    const first = this.state.queue.length;
    this.set({ queue: [...this.state.queue, ...tracks], message: null });
    if (this.state.source === 'desktop' || this.state.status === 'empty' || this.state.status === 'paused') void this.select(first);
  }

  /** Follows all the sound the computer plays, or stops doing so. */
  async toggleDesktop(): Promise<void> {
    if (this.state.source === 'desktop') return this.leaveDesktop();
    this.stop();
    const generation = this.generation;
    this.set({ source: 'desktop', status: 'loading', title: null, notes: 'desktop', message: null });
    try {
      await this.engine.listen();
      if (generation !== this.generation) return;
      await window.visux.startDesktop(this.engine.sampleRate);
      if (generation === this.generation) this.set({ status: 'playing' });
    } catch {
      if (generation !== this.generation) return;
      this.leaveDesktop('Couldn’t listen to the desktop. It needs PulseAudio or PipeWire, and the package “pulseaudio-utils”.');
    }
  }

  private leaveDesktop(message: string | null = null): void {
    this.stop();
    this.set({ message });
  }

  async select(index: number): Promise<void> {
    const track = this.state.queue[index];
    if (!track) return;
    if (this.state.source === 'desktop') this.stop();
    const generation = ++this.generation;
    const current = () => generation === this.generation;
    this.analysis?.abort();
    this.lines = null;
    this.engine.unload();
    this.set({ index, status: 'loading', notes: 'none', progress: 0 });
    try {
      const bytes = await window.visux.readFile(track.id);
      if (!current()) return;
      // Decoding takes the bytes away, so hash them first.
      const hash = await hashOf(bytes);
      if (!current()) return;
      const loaded = await this.engine.load(bytes, current);
      if (!loaded || !current()) return;
      await this.engine.play();
      if (!current()) return;
      this.set({ status: 'playing' });
      if (loaded.decoded) void this.findNotes(loaded.decoded, hash, current);
      else this.set({ notes: 'too-long' });
    } catch {
      if (!current()) return;
      this.engine.unload();
      this.set({ broken: new Set(this.state.broken).add(track.id), message: `Couldn't play “${track.name}”. It may be damaged or not an MP3.` });
      const next = this.neighbour(1);
      if (next >= 0) void this.select(next);
      else this.set({ status: 'empty', index: -1 });
    }
  }

  remove(index: number): void {
    const { queue, index: playing } = this.state;
    if (index === playing) {
      const next = this.neighbour(1);
      this.stop();
      this.set({ queue: queue.filter((_, i) => i !== index) });
      if (next > index) void this.select(next - 1);
      return;
    }
    this.set({ queue: queue.filter((_, i) => i !== index), index: index < playing ? playing - 1 : playing });
  }

  toggle(): void {
    if (this.state.source === 'desktop') return;
    if (this.state.status === 'playing') {
      this.engine.pause();
      this.set({ status: 'paused' });
    } else if (this.state.status === 'paused') {
      void this.engine.play();
      this.set({ status: 'playing' });
    }
  }

  next(): void {
    if (this.state.source === 'desktop') return;
    const next = this.neighbour(1);
    if (next >= 0) void this.select(next);
  }

  /** Goes back to the start of the song, or to the previous one when already near the start. */
  previous(): void {
    if (this.state.source === 'desktop') return;
    const previous = this.neighbour(-1);
    if (this.engine.position > 3 || previous < 0) this.engine.seek(0);
    else void this.select(previous);
  }

  dismiss(): void {
    this.set({ message: null });
  }

  warn(message: string): void {
    this.set({ message });
  }

  private stop(): void {
    this.generation++;
    this.analysis?.abort();
    this.lines = null;
    this.engine.unload();
    if (this.state.source === 'desktop') {
      this.engine.unlisten();
      void window.visux.stopDesktop();
    }
    this.set({ index: -1, status: 'empty', source: 'queue', title: null, notes: 'none', progress: 0 });
  }

  /** The nearest playable track in a direction, or -1. */
  private neighbour(step: 1 | -1): number {
    const { queue, index, broken } = this.state;
    for (let i = index + step; i >= 0 && i < queue.length; i += step) if (!broken.has(queue[i].id)) return i;
    return -1;
  }

  private async findNotes(audio: AudioBuffer, hash: string, current: () => boolean): Promise<void> {
    const cached = await cachedNotes(hash);
    if (!current()) return;
    if (cached) {
      this.lines = cached;
      this.set({ notes: 'ready', progress: 1 });
      return;
    }
    this.set({ notes: 'working', progress: 0 });
    this.analysis = new AbortController();
    try {
      let shown = 0;
      const lines = await extractNotes(audio, hash, this.analysis.signal, done => {
        if (!current() || done - shown < 0.02) return;
        shown = done;
        this.set({ progress: done });
      });
      if (!current()) return;
      this.lines = lines;
      this.set({ notes: 'ready', progress: 1 });
    } catch {
      if (current()) this.set({ notes: 'failed' });
    }
  }

  private set(change: Partial<PlayerState>): void {
    this.state = { ...this.state, ...change };
    this.listeners.forEach(listener => listener());
  }
}
