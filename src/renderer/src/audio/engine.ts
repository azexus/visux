import { BASS_BELOW, BASS_FFT_SIZE, DISPLAY_LEAD, SPECTRUM_LEAD, SPECTRUM_SIZE, WAVE_LEAD, WAVE_SIZE, type LiveAudio } from './live.ts';
import { LOUDNESS_SECONDS, loudnessOf } from './loudness.ts';
import { mp3Duration } from './mp3.ts';
import { Spectrum } from './spectrum.ts';
import tapUrl from './tap.worklet.ts?worker&url';

/** Songs longer than this are streamed: decoded audio takes about 20 MB a minute. */
export const LONGEST_DECODED = 15 * 60;

/** The most an AnalyserNode can hold. Enough for a loudness reading at sample rates up to 81 kHz. */
const LOUDNESS_SIZE = 32768;
/** How long the desktop's sound takes to get here, during which it is also on its way to the speakers. */
const TAP_DELAY = 0.05;

/** Plays one song at a time and measures it. The analysers sit before the volume, so it doesn't affect them. */
export class AudioEngine {
  onEnded: () => void = () => {};
  /** Seconds to hold the picture back, on top of the delay the system reports. */
  trim = 0;
  readonly live: LiveAudio;

  private readonly context = new AudioContext();
  private readonly input: GainNode;
  private readonly volume: GainNode;
  private readonly spectrumHold: DelayNode;
  private readonly waveHold: DelayNode;
  private latency = 0;
  private readonly wave: [AnalyserNode, AnalyserNode];
  private readonly spectrum: [AnalyserNode, AnalyserNode];
  private readonly spectra: Spectrum;
  private readonly recent: [Float32Array<ArrayBuffer>, Float32Array<ArrayBuffer>];
  private readonly weighted: [AnalyserNode, AnalyserNode];
  private readonly weightedWave: [Float32Array<ArrayBuffer>, Float32Array<ArrayBuffer>];
  private readonly low: AnalyserNode;
  private readonly lowBins: Float32Array<ArrayBuffer>;

  private buffer: AudioBuffer | null = null;
  private source: AudioBufferSourceNode | null = null;
  private startedAt = 0;
  private offset = 0;
  private stoppedAt = -Infinity;

  private tap: AudioWorkletNode | null = null;
  private tapReady: Promise<void> | null = null;

  private readonly element = new Audio();
  private streaming = false;

  constructor() {
    const { context } = this;
    // Forces two channels, so a mono song reaches both analysers.
    this.input = new GainNode(context, { channelCount: 2, channelCountMode: 'explicit', channelInterpretation: 'speakers' });
    this.volume = new GainNode(context);
    const analyser = (fftSize: number) => new AnalyserNode(context, { fftSize, smoothingTimeConstant: 0, minDecibels: -100, maxDecibels: 0 });
    this.wave = [analyser(WAVE_SIZE), analyser(WAVE_SIZE)];
    this.spectrum = [analyser(SPECTRUM_SIZE), analyser(SPECTRUM_SIZE)];
    this.spectra = new Spectrum(SPECTRUM_SIZE, context.sampleRate);
    this.recent = [new Float32Array(SPECTRUM_SIZE), new Float32Array(SPECTRUM_SIZE)];
    this.weighted = [analyser(LOUDNESS_SIZE), analyser(LOUDNESS_SIZE)];
    this.weightedWave = [new Float32Array(LOUDNESS_SIZE), new Float32Array(LOUDNESS_SIZE)];
    this.low = analyser(BASS_FFT_SIZE);
    // Sound can take a third of a second to reach Bluetooth headphones. The analysers wait as long.
    this.spectrumHold = new DelayNode(context, { maxDelayTime: 2 });
    this.waveHold = new DelayNode(context, { maxDelayTime: 2 });
    this.input.connect(this.waveHold);
    this.input.connect(this.spectrumHold);
    // LUFS weighs frequencies as the ear does: the K-weighting of ITU-R BS.1770, a shelf and a high-pass.
    const shelf = new BiquadFilterNode(context, { type: 'highshelf', frequency: 1681.97, gain: 4 });
    const highPass = new BiquadFilterNode(context, { type: 'highpass', frequency: 38.135, Q: 20 * Math.log10(0.5003) });
    this.waveHold.connect(shelf).connect(highPass);
    for (const [from, pair] of [
      [this.waveHold, this.wave],
      [this.spectrumHold, this.spectrum],
      [highPass, this.weighted]
    ] as const) {
      const splitter = new ChannelSplitterNode(context, { numberOfOutputs: 2 });
      from.connect(splitter);
      pair.forEach((node, channel) => splitter.connect(node, channel));
    }
    this.waveHold.connect(this.low);
    this.input.connect(this.volume).connect(context.destination);
    context.createMediaElementSource(this.element).connect(this.input);
    this.element.addEventListener('ended', () => this.streaming && this.onEnded());
    this.lowBins = new Float32Array(this.low.frequencyBinCount);
    this.live = {
      spectrumLeft: new Float32Array(SPECTRUM_SIZE / 2).fill(-Infinity),
      spectrumRight: new Float32Array(SPECTRUM_SIZE / 2).fill(-Infinity),
      recentLeft: this.recent[0],
      recentRight: this.recent[1],
      waveLeft: new Float32Array(WAVE_SIZE),
      waveRight: new Float32Array(WAVE_SIZE),
      bass: 0,
      loudness: -Infinity,
      binWidth: context.sampleRate / SPECTRUM_SIZE,
      sampleRate: context.sampleRate,
      time: 0
    };
  }

  /**
   * Replaces the current song and leaves it paused at the start. Rejects if the file can't be decoded.
   * Resolves to null if `current` says the load has been overtaken by a newer one.
   */
  async load(bytes: ArrayBuffer, current: () => boolean): Promise<{ decoded: AudioBuffer | null } | null> {
    this.unload();
    const length = mp3Duration(bytes);
    if (length === null) throw new Error('No MP3 audio found');
    if (length > LONGEST_DECODED) {
      const url = URL.createObjectURL(new Blob([bytes], { type: 'audio/mpeg' }));
      try {
        await new Promise((resolve, reject) => {
          this.element.onloadedmetadata = resolve;
          this.element.onerror = () => reject(new Error('Could not play this file'));
          this.element.src = url;
        });
      } catch (error) {
        URL.revokeObjectURL(url);
        throw error;
      }
      if (!current()) return null;
      this.streaming = true;
      return { decoded: null };
    }
    const decoded = await this.context.decodeAudioData(bytes);
    if (!current()) return null;
    this.buffer = decoded;
    return { decoded };
  }

  /** Measures sound handed to `feed` instead of a song. It is never played, as it already is by its own app. */
  async listen(): Promise<void> {
    this.unload();
    await this.context.resume();
    this.tapReady ??= this.context.audioWorklet.addModule(tapUrl);
    await this.tapReady;
    this.unlisten();
    this.volume.disconnect();
    this.tap = new AudioWorkletNode(this.context, 'tap', { numberOfInputs: 0, outputChannelCount: [2] });
    this.tap.connect(this.input);
  }

  /** @param samples 32-bit floats as left, right pairs */
  feed(samples: Uint8Array<ArrayBuffer>): void {
    if (!this.tap) return;
    // Copied, because floats have to start at a multiple of 4 bytes.
    const floats = new Float32Array(samples.slice().buffer);
    this.tap.port.postMessage(floats, [floats.buffer]);
  }

  unlisten(): void {
    if (!this.tap) return;
    this.tap.port.postMessage(null);
    this.tap.disconnect();
    this.tap = null;
    this.volume.connect(this.context.destination);
  }

  get sampleRate(): number {
    return this.context.sampleRate;
  }

  unload(): void {
    this.stopSource();
    this.element.pause();
    if (this.element.src) {
      URL.revokeObjectURL(this.element.src);
      this.element.onerror = null;
      this.element.removeAttribute('src');
      this.element.load();
    }
    this.streaming = false;
    this.buffer = null;
    this.offset = 0;
  }

  async play(): Promise<void> {
    await this.context.resume();
    if (this.streaming) return this.element.play();
    if (!this.buffer || this.source) return;
    if (this.offset >= this.buffer.duration - 0.01) this.offset = 0;
    const source = new AudioBufferSourceNode(this.context, { buffer: this.buffer });
    source.connect(this.input);
    source.onended = () => {
      if (this.source !== source) return;
      this.source = null;
      this.offset = this.buffer?.duration ?? 0;
      this.onEnded();
    };
    source.start(0, this.offset);
    this.startedAt = this.context.currentTime;
    this.source = source;
  }

  pause(): void {
    if (this.streaming) return this.element.pause();
    this.offset = this.position;
    this.stopSource();
  }

  seek(seconds: number): void {
    const target = Math.min(this.duration, Math.max(0, seconds));
    if (this.streaming) {
      this.element.currentTime = target;
      return;
    }
    const playing = this.source !== null;
    this.stopSource();
    this.offset = target;
    if (playing) void this.play();
  }

  /** @param level 0 to 1, as shown on the slider */
  setVolume(level: number): void {
    // Squared, because loudness is heard on a curve.
    this.volume.gain.setTargetAtTime(level * level, this.context.currentTime, 0.015);
  }

  get duration(): number {
    if (this.streaming) return Number.isFinite(this.element.duration) ? this.element.duration : 0;
    return this.buffer?.duration ?? 0;
  }

  get position(): number {
    if (this.streaming) return this.element.currentTime;
    if (!this.source) return this.offset;
    return Math.min(this.duration, this.offset + this.context.currentTime - this.startedAt);
  }

  /** The place in the song to draw now, so that it appears together with its sound. */
  get heard(): number {
    const behind = this.latency + this.trim - DISPLAY_LEAD;
    if (this.streaming) return Math.max(0, this.position - (this.element.paused ? 0 : behind));
    // After a start nothing new is heard at first, and after a stop the last of the sound still arrives.
    if (this.source) return Math.max(this.offset, this.position - behind);
    return Math.max(0, this.offset - Math.max(0, behind - (this.context.currentTime - this.stoppedAt)));
  }

  measure(): LiveAudio {
    const { live, lowBins, context } = this;
    // The reported delay wavers by a few milliseconds, which would make the notes jitter.
    const reported = context.outputLatency || 0;
    this.latency += (reported - this.latency) * (Math.abs(reported - this.latency) > 0.05 ? 1 : 0.02);
    for (const [hold, lead] of [
      [this.spectrumHold, SPECTRUM_LEAD],
      [this.waveHold, WAVE_LEAD]
    ] as const) {
      const wait = Math.min(2, Math.max(0, this.latency + this.trim - lead - (this.tap ? TAP_DELAY : 0)));
      if (Math.abs(wait - hold.delayTime.value) > 0.01) hold.delayTime.value = wait;
    }
    live.time = context.currentTime;
    const { recent, weightedWave } = this;
    this.spectrum.forEach((node, channel) => node.getFloatTimeDomainData(recent[channel]));
    this.spectra.measure(recent[0], recent[1], live.spectrumLeft, live.spectrumRight);
    this.weighted.forEach((node, channel) => node.getFloatTimeDomainData(weightedWave[channel]));
    live.loudness = loudnessOf(weightedWave[0], weightedWave[1], Math.min(LOUDNESS_SIZE, Math.round(LOUDNESS_SECONDS * context.sampleRate)));
    this.wave[0].getFloatTimeDomainData(live.waveLeft);
    this.wave[1].getFloatTimeDomainData(live.waveRight);
    this.low.getFloatFrequencyData(lowBins);
    const width = this.context.sampleRate / BASS_FFT_SIZE;
    let power = 0;
    for (let bin = 1; bin * width < BASS_BELOW; bin++) power += 10 ** (lowBins[bin] / 10);
    live.bass = 2 * Math.sqrt(power);
    return live;
  }

  private stopSource(): void {
    const { source } = this;
    this.source = null;
    if (source) this.stoppedAt = this.context.currentTime;
    source?.stop();
    source?.disconnect();
  }
}
