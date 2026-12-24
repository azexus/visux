import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { app } from 'electron';
import type { DesktopEvent } from '@shared/bridge';
import { NowPlaying } from './media.ts';

/** Bytes in one stereo sample of 32-bit floats. */
const FRAME = 8;
const TITLE_EVERY = 2000;
/** A recording that ends sooner than this many milliseconds has failed; after this many in a row, give up. */
const TOO_SHORT = 2000;
const TRIES = 3;

const ENV = { ...process.env, LC_ALL: 'C.UTF-8' };

/** Listens to whatever the computer is playing, through PulseAudio or PipeWire, and looks up what it is. */
export class DesktopAudio {
  private recorder: ChildProcess | null = null;
  private watcher: ChildProcess | null = null;
  private timer: NodeJS.Timeout | undefined;
  private retry: NodeJS.Timeout | undefined;
  private rate = 48000;
  private failures = 0;
  private output = '';
  /** Changes with every start and stop, so that late answers can tell they are out of date. */
  private session = 0;

  constructor(private readonly send: (event: DesktopEvent) => void) {}

  /** @param rate samples per second to deliver. Rejects if the recorder isn't installed. */
  async start(rate: number): Promise<void> {
    this.stop();
    this.rate = rate;
    this.failures = 0;
    const session = this.session;
    await this.record();
    if (session !== this.session) return;
    this.followOutput(session);
    this.followTitle(session);
  }

  stop(): void {
    this.session++;
    clearTimeout(this.timer);
    clearTimeout(this.retry);
    this.recorder?.kill();
    this.watcher?.kill();
    this.recorder = this.watcher = null;
  }

  private record(): Promise<void> {
    // The monitor of an output is a copy of all that is sent to it.
    const recorder = spawn(
      'parec',
      ['--device=@DEFAULT_MONITOR@', '--format=float32le', `--rate=${this.rate}`, '--channels=2', '--latency-msec=20', '--client-name=Visux', '--stream-name=Visualizer'],
      { env: ENV, stdio: ['ignore', 'pipe', 'ignore'] }
    );
    this.recorder = recorder;
    const began = Date.now();
    let rest: Buffer = Buffer.alloc(0);
    recorder.stdout.on('data', (data: Buffer) => {
      if (recorder !== this.recorder) return;
      // Pieces can end in the middle of a sample.
      const all = rest.length ? Buffer.concat([rest, data]) : data;
      const whole = all.length - (all.length % FRAME);
      rest = Buffer.from(all.subarray(whole));
      if (whole) this.send({ audio: new Uint8Array(all.subarray(0, whole)) });
    });
    return new Promise((resolve, reject) => {
      recorder.once('spawn', resolve);
      recorder.once('error', error => {
        if (recorder === this.recorder) this.stop();
        reject(error);
      });
      recorder.once('exit', () => {
        if (recorder !== this.recorder) return;
        // The sound server may just be restarting.
        this.failures = Date.now() - began < TOO_SHORT ? this.failures + 1 : 1;
        if (this.failures >= TRIES) {
          this.stop();
          this.send({ lost: true });
          return;
        }
        this.retry = setTimeout(() => void this.record().catch(() => this.send({ lost: true })), 700);
      });
    });
  }

  /** Moves over when the sound does, for example to headphones. */
  private followOutput(session: number): void {
    const check = (moved: boolean) =>
      execFile('pactl', ['get-default-sink'], { env: ENV, timeout: 2000 }, (error, stdout) => {
        const output = stdout.trim();
        if (error || session !== this.session || !output || output === this.output) return;
        this.output = output;
        if (!moved || !this.recorder) return;
        const old = this.recorder;
        this.recorder = null;
        old.kill();
        void this.record().catch(() => this.send({ lost: true }));
      });
    this.output = '';
    check(false);
    const watcher = spawn('pactl', ['subscribe'], { env: ENV, stdio: ['ignore', 'pipe', 'ignore'] });
    this.watcher = watcher;
    watcher.on('error', () => {});
    watcher.stdout.on('data', (data: Buffer) => {
      if (/ on server/.test(data.toString())) check(true);
    });
  }

  private followTitle(session: number): void {
    const playing = new NowPlaying();
    const look = async () => {
      const ours = new Set([process.pid, ...app.getAppMetrics().map(metric => metric.pid)]);
      const title = await playing.find(ours);
      if (session !== this.session) return;
      this.send({ title });
      this.timer = setTimeout(look, TITLE_EVERY);
    };
    void look();
  }
}
