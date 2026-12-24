import type { Ref } from 'react';
import type { Panel } from '@shared/settings';
import { MELODY_SHARE } from '../gl/renderer.ts';
import type { PlayerState } from '../player.ts';

const NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];

export const noteName = (pitch: number) => `${NAMES[pitch % 12]}${Math.floor(pitch / 12) - 1}`;

interface Props {
  panel: Panel;
  /** CSS pixels at the right that panels leave free. */
  gutter: number;
  state: PlayerState;
  melody: Ref<HTMLSpanElement>;
  bass: Ref<HTMLSpanElement>;
}

/** The words on the notes view; the lanes themselves are drawn by the renderer. */
export const NotesOverlay = ({ panel, gutter, state, melody, bass }: Props) => {
  const status =
    state.notes === 'working' ? (
      <>
        Finding notes <span className="mono">{Math.round(state.progress * 100)}%</span>
      </>
    ) : state.notes === 'too-long' ? (
      'Notes are only worked out for songs under 15 minutes'
    ) : state.notes === 'desktop' ? (
      'Notes are only worked out for songs you open'
    ) : state.notes === 'failed' ? (
      "Couldn't work out this song's notes"
    ) : null;
  const percent = (value: number) => `${value * 100}%`;
  const across = (value: number) => `calc((100% - ${gutter}px) * ${value})`;
  return (
    <div className="notes" style={{ left: across(panel.x), top: percent(panel.y), width: across(panel.w), height: percent(panel.h) }}>
      <p className="lane" style={{ top: 0 }}>
        Melody <span className="mono" ref={melody} />
      </p>
      <p className="lane" style={{ top: percent(MELODY_SHARE) }}>
        Bass <span className="mono" ref={bass} />
      </p>
      {status && <p className="notes-status">{status}</p>}
    </div>
  );
};
