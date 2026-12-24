import type { Ref } from 'react';
import { QUIETEST } from '../audio/loudness.ts';

const MARKS = [0, -12, -24, -36, QUIETEST];

/** How far up the scale a loudness is, as a percentage. */
const place = (loudness: number) => `${Math.min(100, Math.max(0, (1 - loudness / QUIETEST) * 100)).toFixed(1)}%`;

/** Moves the bar and the peak marker. Runs every frame, so it bypasses React. */
export const showLoudness = (meter: HTMLElement | null, loudness: number, loudest: number) => {
  meter?.style.setProperty('--level', place(loudness));
  meter?.style.setProperty('--peak', place(loudest));
};

export const loudnessText = (loudness: number) => (loudness < QUIETEST ? '–' : loudness.toFixed(1));

/** The song's loudness, whatever is on screen. It is measured before the volume control. */
export const LoudnessMeter = ({ meter, reading }: { meter: Ref<HTMLDivElement>; reading: Ref<HTMLSpanElement> }) => (
  <div className="meter" ref={meter} role="img" aria-label="Loudness meter">
    <span className="mono" ref={reading}>
      –
    </span>
    <div className="meter-scale">
      <div className="meter-track" />
      <ol>
        {MARKS.map(mark => (
          <li key={mark}>{Math.abs(mark)}</li>
        ))}
      </ol>
    </div>
    <span>LUFS</span>
  </div>
);
