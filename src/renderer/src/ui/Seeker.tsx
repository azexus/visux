import { useImperativeHandle, useRef, type Ref } from 'react';
import { clock } from '../clock.ts';
import type { Player } from '../player.ts';

export interface SeekerHandle {
  /** Moves the handle. Runs every frame, so it bypasses React. */
  show: (position: number, duration: number) => void;
}

interface Props {
  ref: Ref<SeekerHandle>;
  player: Player;
  disabled: boolean;
}

const write = (element: HTMLElement, text: string) => {
  if (element.textContent !== text) element.textContent = text;
};

/** The song's position, which can be dragged, between the time elapsed and the song's length. */
export const Seeker = ({ ref, player, disabled }: Props) => {
  const input = useRef<HTMLInputElement>(null);
  const elapsed = useRef<HTMLSpanElement>(null);
  const total = useRef<HTMLSpanElement>(null);
  const seeking = useRef(false);

  useImperativeHandle(
    ref,
    () => ({
      show: (position, duration) => {
        const { current: slider } = input;
        if (!slider || !elapsed.current || !total.current) return;
        const shown = seeking.current ? slider.valueAsNumber : position;
        write(elapsed.current, clock(shown));
        write(total.current, clock(duration));
        const max = String(duration || 1);
        if (slider.max !== max) slider.max = max;
        if (!seeking.current) slider.value = String(position);
        slider.style.setProperty('--fill', `${(shown / (duration || 1)) * 100}%`);
        const spoken = `${clock(shown)} of ${clock(duration)}`;
        if (slider.ariaValueText !== spoken) slider.ariaValueText = spoken;
      }
    }),
    []
  );

  return (
    <>
      <span className="mono" ref={elapsed} />
      <input
        ref={input}
        type="range"
        min={0}
        step="any"
        defaultValue={0}
        aria-label="Position"
        disabled={disabled}
        onInput={() => (seeking.current = true)}
        onChange={() => {}}
        onPointerUp={event => {
          if (seeking.current) player.engine.seek(event.currentTarget.valueAsNumber);
          seeking.current = false;
        }}
        onPointerCancel={() => (seeking.current = false)}
        onKeyDown={event => {
          const step = { ArrowLeft: -5, ArrowDown: -5, ArrowRight: 5, ArrowUp: 5, PageDown: -30, PageUp: 30 }[event.key];
          if (!step) return;
          event.preventDefault();
          player.engine.seek(player.engine.position + step);
        }}
      />
      <span className="mono" ref={total} />
    </>
  );
};
