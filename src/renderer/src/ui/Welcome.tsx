import { useLayoutEffect, useRef } from 'react';
import { Button } from './Button.tsx';

interface Props {
  /** How many songs are waiting in the queue. */
  queued: number;
  onOpen: () => void;
  onDesktop: () => void;
  onDrawer: (name: 'settings' | 'queue') => void;
  /** Tells where the butterfly was when this screen went away. */
  onLeave: (place: DOMRect) => void;
}

/** What there is to see before anything plays. */
export const Welcome = ({ queued, onOpen, onDesktop, onDrawer, onLeave }: Props) => {
  const mark = useRef<HTMLSpanElement>(null);
  const leave = useRef(onLeave);
  leave.current = onLeave;
  useLayoutEffect(() => {
    const element = mark.current!;
    // Runs just before the page loses the element.
    return () => leave.current(element.getBoundingClientRect());
  }, []);
  return (
    <main className="welcome">
      <span className="mark" ref={mark} aria-hidden="true" />
      <h1>Visux</h1>
      <div className="group">
        <Button className="large" onClick={onOpen}>
          Open MP3s
        </Button>
        <Button className="large" onClick={onDesktop}>
          Desktop audio
        </Button>
      </div>
      <p>Or drop MP3s anywhere</p>
      <div className="welcome-corner group">
        {queued > 0 && <Button onClick={() => onDrawer('queue')}>Queue</Button>}
        <Button onClick={() => onDrawer('settings')}>Settings</Button>
      </div>
    </main>
  );
};
