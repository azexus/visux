import { useEffect, useLayoutEffect, useRef, useState, type PointerEvent, type Ref } from 'react';
import { createPortal } from 'react-dom';
import { FLOAT_WINDOW } from '@shared/bridge';
import { MIN_FLOAT, type Panel, type Place, type Settings } from '@shared/settings';
import { titleOf, type Player, type PlayerState } from '../player.ts';
import { Icon } from './Icon.tsx';
import { LoudnessMeter } from './LoudnessMeter.tsx';
import { MonitorOverlay, type Pointer } from './MonitorOverlay.tsx';
import { NotesOverlay } from './NotesOverlay.tsx';
import { Seeker, type SeekerHandle } from './Seeker.tsx';

const FIRST_SIZE = { w: 480, h: 220 };
/** Milliseconds until the title bar and the seek bar go, and how soon they do once the pointer has left. */
const HIDE_AFTER = 2500;
const HIDE_SOON = 600;

/** The overlay's text that changes with every frame. */
export interface FloatRefs {
  meter: Ref<HTMLDivElement>;
  reading: Ref<HTMLSpanElement>;
  melody: Ref<HTMLSpanElement>;
  bass: Ref<HTMLSpanElement>;
  monitor: Ref<HTMLDivElement>;
  seeker: Ref<SeekerHandle>;
}

interface Props {
  settings: Settings;
  state: PlayerState;
  player: Player;
  panel: Panel;
  gutter: number;
  refs: FloatRefs;
  /** Hands over the canvas to draw on, or null once it is gone. */
  attach: (target: { window: Window; canvas: HTMLCanvasElement } | null) => void;
  onChange: (change: Partial<Settings>) => void;
  onClose: () => void;
  onResetPeaks: () => void;
  /** Where the pointer is over the picture, or null. */
  onPoint: (pointer: Pointer | null) => void;
}

/** The bottom right corner of the screen, until the overlay is moved for the first time. */
const firstPlace = (): Place => ({
  x: Math.max(0, window.screen.availWidth - FIRST_SIZE.w - 40),
  y: Math.max(0, window.screen.availHeight - FIRST_SIZE.h - 40),
  ...FIRST_SIZE
});

/**
 * A small window above other apps. It shares this page's scripts, so one player and one animation loop
 * serve both windows.
 */
export const FloatWindow = (props: Props) => {
  const { settings, state, player, panel, gutter, refs, onChange, onClose, onResetPeaks, onPoint } = props;
  const [child, setChild] = useState<Window | null>(null);
  const [awake, setAwake] = useState(true);
  const canvas = useRef<HTMLCanvasElement>(null);
  const latest = useRef(props);
  latest.current = props;

  useLayoutEffect(() => {
    const { x, y, w, h } = latest.current.settings.floatPlace ?? firstPlace();
    const opened = window.open('about:blank', FLOAT_WINDOW, `popup,left=${x},top=${y},width=${w},height=${h}`);
    if (!opened) {
      latest.current.onClose();
      return;
    }
    const { document: page } = opened;
    page.title = 'Visux overlay';
    page.documentElement.className = 'float-page';
    for (const style of document.querySelectorAll('link[rel=stylesheet], style')) {
      const copy = page.importNode(style, true);
      if (style instanceof HTMLLinkElement) copy.setAttribute('href', style.href);
      page.head.append(copy);
    }
    const closed = () => latest.current.onClose();
    opened.addEventListener('pagehide', closed);
    setChild(opened);
    return () => {
      opened.removeEventListener('pagehide', closed);
      opened.close();
    };
  }, []);

  useLayoutEffect(() => {
    if (!child || !canvas.current) return;
    const { attach } = latest.current;
    attach({ window: child, canvas: canvas.current });
    return () => attach(null);
  }, [child]);

  const title = titleOf(state);
  // Another song shows its title for a moment, whether or not anyone points at the overlay.
  useEffect(() => {
    if (!child) return;
    let timer = 0;
    const sleep = (after: number) => {
      // The overlay's own timers, as those of a minimised main window hardly run.
      child.clearTimeout(timer);
      timer = child.setTimeout(() => {
        if (child.document.querySelector(':is(.float-bar, .float-seek):is(:hover, :active, :has(:focus-visible))')) sleep(HIDE_AFTER);
        else setAwake(false);
      }, after);
    };
    const wake = () => {
      setAwake(true);
      sleep(HIDE_AFTER);
    };
    const leave = () => sleep(HIDE_SOON);
    const events = ['pointermove', 'pointerdown', 'keydown', 'focusin'] as const;
    events.forEach(type => child.addEventListener(type, wake));
    child.document.documentElement.addEventListener('pointerleave', leave);
    wake();
    return () => {
      child.clearTimeout(timer);
      events.forEach(type => child.removeEventListener(type, wake));
      child.document.documentElement.removeEventListener('pointerleave', leave);
    };
  }, [child, title]);

  if (!child) return null;

  /** Moves the window with the pointer, or resizes it from its corner. */
  const drag = (event: PointerEvent<HTMLElement>, resize: boolean) => {
    if (event.button !== 0 || (event.target as Element).closest('button, input')) return;
    event.stopPropagation();
    const target = event.currentTarget;
    const { screenX, screenY, pointerId } = event;
    const from: Place = { x: child.screenX, y: child.screenY, w: child.innerWidth, h: child.innerHeight };
    let place = from;
    target.setPointerCapture(pointerId);
    const move = (moved: globalThis.PointerEvent) => {
      const dx = moved.screenX - screenX;
      const dy = moved.screenY - screenY;
      if (resize) {
        place = { ...from, w: Math.max(MIN_FLOAT.w, from.w + dx), h: Math.max(MIN_FLOAT.h, from.h + dy) };
        child.resizeTo(place.w, place.h);
      } else {
        place = { ...from, x: from.x + dx, y: from.y + dy };
        child.moveTo(place.x, place.y);
      }
    };
    const end = () => {
      target.removeEventListener('pointermove', move);
      target.removeEventListener('pointerup', end);
      target.removeEventListener('pointercancel', end);
      if (place !== from) onChange({ floatPlace: place });
    };
    target.addEventListener('pointermove', move);
    target.addEventListener('pointerup', end);
    target.addEventListener('pointercancel', end);
  };

  const playing = state.status === 'playing';
  /** The desktop's sound belongs to other apps, so it can't be paused or skipped from here. */
  const queued = state.source === 'queue';
  const menu = async () => {
    const { change, action } = await window.visux.floatMenu(settings, queued ? playing : null);
    if (change) onChange(change);
    if (action === 'toggle') player.toggle();
    if (action === 'close') onClose();
    if (action === 'reset-peaks') onResetPeaks();
  };

  const loaded = state.status !== 'empty';
  return createPortal(
    <div
      className={`float${settings.floatBar ? '' : ' bare'}${awake ? '' : ' asleep'}`}
      onPointerDown={event => drag(event, false)}
      onContextMenu={event => {
        event.preventDefault();
        void menu();
      }}
    >
      {settings.floatBar && (
        <header className="float-bar" inert={!awake}>
          <span className="mark" aria-hidden="true" />
          <h1 className="float-title">{title ?? 'Visux'}</h1>
          {queued && (
            <>
              <button type="button" aria-label="Previous" disabled={!loaded} onClick={() => player.previous()}>
                <Icon name="previous" />
              </button>
              <button type="button" aria-label={playing ? 'Pause' : 'Play'} disabled={!loaded || state.status === 'loading'} onClick={() => player.toggle()}>
                <Icon name={playing ? 'pause' : 'play'} />
              </button>
              <button type="button" aria-label="Next" disabled={!state.queue[state.index + 1]} onClick={() => player.next()}>
                <Icon name="next" />
              </button>
            </>
          )}
          <button type="button" aria-label="Close overlay" onClick={onClose}>
            <Icon name="close" />
          </button>
        </header>
      )}
      <div className="float-stage">
        <canvas
          ref={canvas}
          className="stage"
          aria-hidden="true"
          onPointerMove={event => onPoint({ x: event.nativeEvent.offsetX, y: event.nativeEvent.offsetY })}
          onPointerLeave={() => onPoint(null)}
        />
        {!loaded && <span className="mark float-mark" aria-hidden="true" />}
        <MonitorOverlay root={refs.monitor} />
        {loaded && panel.kind === 'notes' && <NotesOverlay panel={panel} gutter={gutter} state={state} melody={refs.melody} bass={refs.bass} />}
        {settings.floatMeter && <LoudnessMeter meter={refs.meter} reading={refs.reading} />}
      </div>
      {queued && loaded && (
        <div className="float-seek" inert={!awake}>
          <Seeker ref={refs.seeker} player={player} disabled={false} />
        </div>
      )}
      <span className="float-grip" onPointerDown={event => drag(event, true)} />
    </div>,
    child.document.body
  );
};
