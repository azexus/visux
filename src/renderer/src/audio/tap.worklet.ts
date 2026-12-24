import { Ring } from './ring.ts';

// The parts of AudioWorkletGlobalScope used here; TypeScript's DOM library leaves them out.
declare const sampleRate: number;
declare class AudioWorkletProcessor {
  readonly port: MessagePort;
}
declare function registerProcessor(name: string, processor: new () => AudioWorkletProcessor): void;

/** Feeds sound from outside the page into the audio graph. */
class Tap extends AudioWorkletProcessor {
  private readonly ring = new Ring(sampleRate);
  private open = true;

  constructor() {
    super();
    this.port.onmessage = ({ data }: MessageEvent<Float32Array | null>) => {
      if (data) this.ring.write(data);
      else this.open = false;
    };
  }

  process(_inputs: Float32Array[][], [output]: Float32Array[][]): boolean {
    this.ring.read(output[0], output[1]);
    return this.open;
  }
}

registerProcessor('tap', Tap);
