import type { KeyboardEvent, PointerEvent } from 'react';
import { fitBox, LAYOUTS, MAX_PANELS, PANEL_GRID, VISUALIZERS, type Box, type Panel, type Visualizer } from '@shared/settings';
import { Button } from './Button.tsx';
import { VISUALIZER_NAMES } from './names.ts';

const overlap = (a: Box, b: Box) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

/** Puts a new panel in the first ready-made place that is free, or in the middle if none is. */
const placeNew = (kind: Visualizer, panels: Panel[], ready: Panel[]): Panel =>
  ready.map(place => ({ ...place, kind })).find(place => !panels.some(panel => overlap(place, panel))) ?? { kind, x: 0.3, y: 0.35, w: 0.4, h: 0.3 };

/** Gives the panels the places of a ready-made layout. */
export const arrange = (panels: Panel[], places: Panel[]): Panel[] =>
  // Bars get the main place when they are shown; otherwise whatever comes first does.
  [...panels].sort((a, b) => VISUALIZERS.indexOf(a.kind) - VISUALIZERS.indexOf(b.kind)).map(({ kind }, i) => ({ ...places[i], kind }));

interface PickerProps {
  panels: Panel[];
  /** Places where a new panel may go. */
  ready: Panel[];
  onChange: (panels: Panel[]) => void;
}

/** Chooses which visualizers are shown together. */
export const PanelPicker = ({ panels, ready, onChange }: PickerProps) => {
  const toggle = (kind: Visualizer) => {
    if (!panels.some(panel => panel.kind === kind)) onChange([...panels, placeNew(kind, panels, ready)]);
    else if (panels.length > 1) onChange(panels.filter(panel => panel.kind !== kind));
  };
  return (
    <div className="chips" role="group" aria-label="Shown together">
      {VISUALIZERS.map(kind => {
        const on = panels.some(panel => panel.kind === kind);
        return (
          <Button key={kind} on={on} aria-pressed={on} disabled={on ? panels.length === 1 : panels.length === MAX_PANELS} onClick={() => toggle(kind)}>
            {VISUALIZER_NAMES[kind]}
          </Button>
        );
      })}
    </div>
  );
};

interface MapProps<B extends Box> {
  boxes: B[];
  names: Record<B['kind'], string>;
  /** Taller than wide, as videos for phones are. */
  tall?: boolean;
  onChange: (box: B) => void;
}

/** A small map of the picture on which boxes can be moved and resized. */
export const LayoutMap = <B extends Box>({ boxes, names, tall = false, onChange }: MapProps<B>) => {
  const drag = (event: PointerEvent<HTMLElement>, box: B, resize: boolean) => {
    if (event.button !== 0) return;
    event.stopPropagation();
    const target = event.currentTarget;
    const map = target.closest('.map')!.getBoundingClientRect();
    const { clientX, clientY, pointerId } = event;
    target.setPointerCapture(pointerId);
    const move = (moved: globalThis.PointerEvent) => {
      const dx = (moved.clientX - clientX) / map.width;
      const dy = (moved.clientY - clientY) / map.height;
      onChange(
        fitBox(resize ? { ...box, w: Math.min(1 - box.x, box.w + dx), h: Math.min(1 - box.y, box.h + dy) } : { ...box, x: box.x + dx, y: box.y + dy })
      );
    };
    const end = () => {
      target.removeEventListener('pointermove', move);
      target.removeEventListener('pointerup', end);
      target.removeEventListener('pointercancel', end);
    };
    target.addEventListener('pointermove', move);
    target.addEventListener('pointerup', end);
    target.addEventListener('pointercancel', end);
  };

  const nudge = (event: KeyboardEvent, box: B) => {
    const step = 1 / PANEL_GRID;
    const [dx, dy] = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] }[event.key] ?? [0, 0];
    if (!dx && !dy) return;
    event.preventDefault();
    event.stopPropagation();
    onChange(
      fitBox(event.shiftKey ? { ...box, w: Math.min(1 - box.x, box.w + dx), h: Math.min(1 - box.y, box.h + dy) } : { ...box, x: box.x + dx, y: box.y + dy })
    );
  };

  return (
    <div className={`map${tall ? ' tall' : ''}`}>
      {boxes.map(box => {
        const name = names[box.kind as B['kind']];
        return (
          <div
            key={box.kind}
            className="map-panel"
            role="button"
            tabIndex={0}
            aria-label={`${name} position. Arrow keys move it, Shift and arrow keys resize it.`}
            style={{ left: `${box.x * 100}%`, top: `${box.y * 100}%`, width: `${box.w * 100}%`, height: `${box.h * 100}%` }}
            onPointerDown={event => drag(event, box, false)}
            onKeyDown={event => nudge(event, box)}
          >
            {name}
            <span className="map-corner" onPointerDown={event => drag(event, box, true)} />
          </div>
        );
      })}
    </div>
  );
};

const LAYOUT_NAMES: Record<keyof typeof LAYOUTS, string> = { sides: 'Sides', stacked: 'Stacked', wide: 'Wide' };

/** Everything about the combined view: what it shows and where. */
export const LayoutEditor = ({ panels, onChange }: { panels: Panel[]; onChange: (panels: Panel[]) => void }) => (
  <>
    <PanelPicker panels={panels} ready={Object.values(LAYOUTS).flat()} onChange={onChange} />
    <p className="hint">Up to {MAX_PANELS} at once. Drag to move, or drag a corner to resize. With the keyboard, use the arrow keys, and Shift to resize.</p>
    <LayoutMap boxes={panels} names={VISUALIZER_NAMES} onChange={moved => onChange(panels.map(panel => (panel.kind === moved.kind ? moved : panel)))} />
    <div className="chips" role="group" aria-label="Ready-made layouts">
      {(Object.keys(LAYOUTS) as (keyof typeof LAYOUTS)[]).map(name => (
        <Button key={name} onClick={() => onChange(arrange(panels, LAYOUTS[name]))}>
          {LAYOUT_NAMES[name]}
        </Button>
      ))}
    </div>
  </>
);
