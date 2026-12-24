/** Seconds of history behind the moving average. */
const MEMORY = 1.5;
/** A beat is a rise in bass within this many seconds. */
const RISE = 0.07;
/** The shortest time between two beats. */
const MIN_GAP = 0.2;

/**
 * Finds beats as sudden rises in bass, judged against how much the bass has been rising lately.
 * Works from the times it is given, so the frame rate doesn't matter.
 */
export class BeatDetector {
  private levels: { time: number; level: number }[] = [];
  private rises: { time: number; rise: number }[] = [];
  private lastBeat = -Infinity;
  private armed = true;

  reset(): void {
    this.levels = [];
    this.rises = [];
    this.lastBeat = -Infinity;
    this.armed = true;
  }

  /**
   * @param energy bass amplitude, 0 to about 1
   * @param time seconds, never going backwards between resets
   * @param sensitivity 0 to 1
   * @returns the strength of a beat starting now, 0 to 1, or 0 when there is none
   */
  update(energy: number, time: number, sensitivity: number): number {
    // Rises are judged on a curve closer to loudness, so quiet passages still have beats.
    const level = Math.sqrt(Math.max(0, energy));
    while (this.levels.length && this.levels[0].time < time - RISE) this.levels.shift();
    while (this.rises.length && this.rises[0].time < time - MEMORY) this.rises.shift();
    let lowest = level;
    for (const past of this.levels) lowest = Math.min(lowest, past.level);
    const rise = level - lowest;
    let average = 0;
    for (const past of this.rises) average += past.rise;
    average /= Math.max(1, this.rises.length);
    this.levels.push({ time, level });
    this.rises.push({ time, rise });

    // A kick handing over to its 808 looks like a second hit, so the bar starts high after a beat.
    const settling = 1 + 2 * Math.exp((this.lastBeat - time) / 0.15);
    const threshold = settling * Math.max(0.09 - 0.07 * sensitivity, average * (3.6 - 2.4 * sensitivity));
    if (rise < threshold * 0.6) this.armed = true;
    if (!this.armed || rise < threshold || time - this.lastBeat < MIN_GAP) return 0;
    this.armed = false;
    this.lastBeat = time;
    return Math.min(1, 0.5 + rise * 1.5);
  }
}
