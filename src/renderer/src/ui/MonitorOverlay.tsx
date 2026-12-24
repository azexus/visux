import type { Ref } from 'react';
import { MONITOR_FLOOR, monitorHeight, ZONES, type Monitor } from '../audio/monitor.ts';
import type { BarsPlace } from '../gl/renderer.ts';

const DECIBELS = [0, -12, -24, -36, -48, -60];
const HERTZ = [50, 100, 200, 500, 1000, 2000, 5000, 10000];
/** Milliseconds between changes of the figures. Each shows the loudest moment since the one before. */
const FIGURES_EVERY = 150;

export interface Pointer {
  x: number;
  y: number;
}

const level = (decibels: number) => (decibels < MONITOR_FLOOR ? '–' : decibels.toFixed(1));

const pitch = (hertz: number) => (hertz < 1000 ? String(Math.round(hertz)) : `${(hertz / 1000).toFixed(hertz < 10000 ? 2 : 1)}k`);

/** The words and figures on the frequency monitor; the bars themselves are drawn by the renderer. */
export const MonitorOverlay = ({ root }: { root: Ref<HTMLDivElement> }) => (
  <div className="monitor" ref={root} hidden>
    <div className="monitor-labels">
      {DECIBELS.map(value => (
        <span key={value} data-decibels={value}>
          {value}
        </span>
      ))}
      {HERTZ.map(value => (
        <span key={value} data-hertz={value}>
          {value < 1000 ? value : `${value / 1000}k`}
        </span>
      ))}
      {ZONES.map(zone => (
        <div key={zone.name} data-zone={zone.name}>
          {zone.name}
          <span className="mono" />
          <small />
        </div>
      ))}
    </div>
    <p className="monitor-tip" hidden>
      <span className="mono" />
      <small />
    </p>
  </div>
);

interface Shown {
  layout: string;
  at: number;
  loudest: Float32Array;
}

const shown = new WeakMap<HTMLElement, Shown>();

const write = (element: Element | null, text: string) => {
  if (element && element.textContent !== text) element.textContent = text;
};

/** Brings the words into line with the bars. Runs every frame, so it bypasses React. */
export const showMonitor = (root: HTMLElement | null, monitor: Monitor | null, place: BarsPlace | null, pointer: Pointer | null) => {
  if (!root) return;
  root.hidden = !monitor || !place;
  if (!monitor || !place) return;
  let state = shown.get(root);
  if (!state) shown.set(root, (state = { layout: '', at: 0, loudest: new Float32Array(ZONES.length).fill(-Infinity) }));
  const { x, top, height, pitch: step, count, labels } = place;
  const across = (hertz: number) => x + step * count * (Math.log(hertz / monitor.low) / Math.log(monitor.high / monitor.low));

  const layout = [x, top, height, step, count, labels, monitor.low, monitor.high].join();
  if (layout !== state.layout) {
    state.layout = layout;
    root.querySelector<HTMLElement>('.monitor-labels')!.hidden = !labels;
    for (const each of root.querySelectorAll<HTMLElement>('[data-decibels]')) {
      each.style.left = `${x - 3}px`;
      each.style.top = `${top + height * (1 - monitorHeight(Number(each.dataset.decibels)))}px`;
    }
    for (const each of root.querySelectorAll<HTMLElement>('[data-hertz]')) {
      const hertz = Number(each.dataset.hertz);
      each.hidden = hertz < monitor.low || hertz > monitor.high;
      each.style.left = `${across(hertz)}px`;
      each.style.top = `${top + height + 4}px`;
    }
    ZONES.forEach((zone, i) => {
      const each = root.querySelector<HTMLElement>(`[data-zone="${ZONES[i].name}"]`)!;
      const from = Math.max(zone.low, monitor.low);
      const to = Math.min(zone.high, monitor.high);
      each.hidden = from >= to;
      if (from >= to) return;
      each.style.left = `${across(from)}px`;
      each.style.maxWidth = `${across(to) - across(from)}px`;
      each.style.bottom = `calc(100% - ${top - 4}px)`;
    });
  }

  state.loudest.forEach((value, i, all) => (all[i] = Math.max(value, monitor.zoneLevels[i])));
  if (labels && performance.now() - state.at > FIGURES_EVERY) {
    state.at = performance.now();
    ZONES.forEach((zone, i) => {
      const each = root.querySelector(`[data-zone="${zone.name}"]`)!;
      write(each.querySelector('.mono'), level(state.loudest[i]));
      write(each.querySelector('small'), `max ${level(monitor.zonePeaks[i])}`);
    });
    state.loudest.fill(-Infinity);
  }

  const tip = root.querySelector<HTMLElement>('.monitor-tip')!;
  const slot = pointer ? Math.floor((pointer.x - x) / step) : -1;
  const over = pointer !== null && slot >= 0 && slot < count && pointer.y >= top - 4 && pointer.y <= top + height + 4;
  tip.hidden = !over;
  if (!over) return;
  // In a narrow panel one drawn bar can stand for several.
  const bars = monitor.peaks.length;
  const first = Math.ceil((slot * bars) / count);
  const end = Math.max(first + 1, Math.ceil(((slot + 1) * bars) / count));
  const peak = Math.max(...monitor.peaks.subarray(first, end));
  write(tip.querySelector('.mono'), peak < MONITOR_FLOOR ? 'No peak yet' : `${peak.toFixed(1)} dB`);
  write(tip.querySelector('small'), `${pitch(monitor.edge(first))}–${pitch(monitor.edge(end))} Hz`);
  const half = tip.offsetWidth / 2;
  tip.style.left = `${Math.min(root.clientWidth - half, Math.max(half, x + (slot + 0.5) * step))}px`;
  tip.style.top = `${Math.max(tip.offsetHeight + 2, top + height * (1 - monitorHeight(peak)) - 8)}px`;
};
