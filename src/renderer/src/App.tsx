import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type DragEvent } from 'react';
import { VISUALIZERS, type Panel, type Settings, type Visualizer } from '@shared/settings';
import { METER_WIDTH } from './gl/renderer.ts';
import { startLoop, type FloatTarget, type Tick, type View } from './loop.ts';
import { titleOf, type Player } from './player.ts';
import { Button } from './ui/Button.tsx';
import { ExportPanel } from './ui/ExportPanel.tsx';
import { FloatWindow } from './ui/FloatWindow.tsx';
import { Icon } from './ui/Icon.tsx';
import { LoudnessMeter, loudnessText, showLoudness } from './ui/LoudnessMeter.tsx';
import { MonitorOverlay, showMonitor, type Pointer } from './ui/MonitorOverlay.tsx';
import { VISUALIZER_NAMES } from './ui/names.ts';
import { noteName, NotesOverlay } from './ui/NotesOverlay.tsx';
import { Seeker, type SeekerHandle } from './ui/Seeker.tsx';
import { SettingsPanel } from './ui/SettingsPanel.tsx';
import { Welcome } from './ui/Welcome.tsx';
import type { Exporter } from './video/exporter.ts';

/** From this width on, the automatic view shows the panels together. */
const WIDE = 1000;
const HIDE_AFTER = 3000;
const SAVE_AFTER = 300;
/** Milliseconds between changes of the loudness in figures, which would be a blur at every frame. */
const READING_EVERY = 200;

/** The space a single visualizer gets, clear of the bars above and below. */
const FULL: Record<Visualizer, Omit<Panel, 'kind'>> = {
  bars: { x: 0.05, y: 0.16, w: 0.9, h: 0.66 },
  scope: { x: 0, y: 0.15, w: 1, h: 0.7 },
  vector: { x: 0.05, y: 0.12, w: 0.9, h: 0.74 },
  notes: { x: 0.03, y: 0.14, w: 0.94, h: 0.7 },
  spectrum: { x: 0.05, y: 0.16, w: 0.9, h: 0.66 }
};

/** The overlay is small, so its visualizer gets nearly all of it. */
const FLOAT: Omit<Panel, 'kind'> = { x: 0.02, y: 0.04, w: 0.96, h: 0.92 };

type Drawer = 'settings' | 'queue' | 'export';
const DRAWER_NAMES: Record<Drawer, string> = { settings: 'Settings', queue: 'Queue', export: 'Export video' };

const useMedia = (query: string) => {
  const media = useMemo(() => window.matchMedia(query), [query]);
  return useSyncExternalStore(
    useCallback(
      listener => {
        media.addEventListener('change', listener);
        return () => media.removeEventListener('change', listener);
      },
      [media]
    ),
    () => media.matches
  );
};

const useSettings = (initial: Settings) => {
  const [settings, setSettings] = useState(initial);
  const saved = useRef(initial);
  useEffect(() => {
    if (settings === saved.current) return;
    const save = () => {
      saved.current = settings;
      window.visux.saveSettings(settings).catch(() => undefined);
    };
    const timer = setTimeout(save, SAVE_AFTER);
    // Closing the window soon after a change must not lose it.
    window.addEventListener('pagehide', save);
    return () => {
      clearTimeout(timer);
      window.removeEventListener('pagehide', save);
    };
  }, [settings]);
  const change = useCallback((part: Partial<Settings>) => setSettings(current => ({ ...current, ...part })), []);
  return [settings, change] as const;
};

export const App = ({ player, exporter, initial }: { player: Player; exporter: Exporter; initial: Settings }) => {
  const state = useSyncExternalStore(player.subscribe, player.snapshot);
  const [settings, change] = useSettings(initial);
  const job = useSyncExternalStore(exporter.subscribe, exporter.snapshot);
  const [drawer, setDrawer] = useState<Drawer | null>(null);
  /** The title typed for a song's video, in place of the file's name. */
  const [retitled, setRetitled] = useState<{ id: string; text: string } | null>(null);
  const [floating, setFloating] = useState(false);
  const [awake, setAwake] = useState(true);
  const [dropping, setDropping] = useState(false);
  const wide = useMedia(`(min-width: ${WIDE}px)`);
  const systemCalm = useMedia('(prefers-reduced-motion: reduce)');

  const canvas = useRef<HTMLCanvasElement>(null);
  const seeker = useRef<SeekerHandle>(null);
  const floatSeeker = useRef<SeekerHandle>(null);
  const melody = useRef<HTMLSpanElement>(null);
  const bass = useRef<HTMLSpanElement>(null);
  const meter = useRef<HTMLDivElement>(null);
  const reading = useRef<HTMLSpanElement>(null);
  const mark = useRef<HTMLSpanElement>(null);
  const main = useRef<HTMLDivElement>(null);
  const header = useRef<HTMLElement>(null);
  const footer = useRef<HTMLElement>(null);
  /** Where the welcome screen's butterfly was. */
  const nest = useRef<DOMRect | null>(null);
  const floatMeter = useRef<HTMLDivElement>(null);
  const floatReading = useRef<HTMLSpanElement>(null);
  const floatMelody = useRef<HTMLSpanElement>(null);
  const floatBass = useRef<HTMLSpanElement>(null);
  const monitor = useRef<HTMLDivElement>(null);
  const floatMonitor = useRef<HTMLDivElement>(null);
  const pointer = useRef<Pointer | null>(null);
  const floatPointer = useRef<Pointer | null>(null);
  const loop = useRef<ReturnType<typeof startLoop> | null>(null);

  const calm = settings.reducedFlashing ?? systemCalm;
  const combined = settings.viewMode === 'combined' || (settings.viewMode === 'auto' && wide);
  const panels = useMemo<Panel[]>(
    () => (combined ? settings.panels : [{ kind: settings.visualizer, ...FULL[settings.visualizer] }]),
    [combined, settings.panels, settings.visualizer]
  );
  const title = titleOf(state);
  const desktop = state.source === 'desktop';
  const loaded = state.status !== 'empty';
  const track = desktop ? undefined : state.queue[state.index];
  const videoTitle = track && retitled?.id === track.id ? retitled.text : (track?.name ?? '');
  const previewing = drawer === 'export' && track !== undefined;
  const obstacle = desktop
    ? 'Only songs you open can be exported, not the desktop’s sound.'
    : !track
      ? 'Open an MP3 to make a video of it.'
      : state.notes === 'too-long'
        ? 'Only songs under 15 minutes can be exported.'
        : null;
  const visible = awake || !loaded || drawer !== null || dropping || state.message !== null;

  const floatPanel = useMemo<Panel>(() => ({ kind: settings.floatVisualizer, ...FLOAT }), [settings.floatVisualizer]);
  const floatGutter = settings.floatMeter ? METER_WIDTH : 0;
  const shown: View = { settings, panels, calm, float: floating ? { panel: floatPanel, gutter: floatGutter } : null, video: previewing ? { title: videoTitle } : null };
  const view = useRef(shown);
  view.current = shown;
  const attach = useCallback((target: FloatTarget | null) => loop.current?.setFloat(target), []);
  const closeFloat = useCallback(() => setFloating(false), []);
  const resetPeaks = () => loop.current?.resetPeaks();

  useEffect(() => {
    const write = (element: HTMLElement | null, text: string) => {
      if (element && element.textContent !== text) element.textContent = text;
    };
    let readAt = 0;
    const onTick = ({ position, duration, bass: low, melody: high, loudness, loudest, monitor: levels, bars, floatBars }: Tick) => {
      showMonitor(monitor.current, levels, bars, pointer.current);
      showMonitor(floatMonitor.current, levels, floatBars, floatPointer.current);
      for (const each of [meter, floatMeter]) showLoudness(each.current, loudness, loudest);
      if (performance.now() - readAt > READING_EVERY) {
        readAt = performance.now();
        for (const each of [reading, floatReading]) write(each.current, loudnessText(loudness));
      }
      for (const each of [seeker, floatSeeker]) each.current?.show(position, duration);
      for (const each of [melody, floatMelody]) write(each.current, high === null ? '–' : noteName(high));
      for (const each of [bass, floatBass]) write(each.current, low === null ? '–' : noteName(low));
    };
    try {
      const started = startLoop(canvas.current!, player, () => view.current, onTick);
      loop.current = started;
      return () => {
        loop.current = null;
        started.stop();
      };
    } catch (error) {
      console.error(error);
      player.warn('The visualizer needs WebGL2, which this computer’s graphics driver doesn’t offer.');
    }
  }, [player]);

  useEffect(() => player.engine.setVolume(settings.volume), [player, settings.volume]);
  useEffect(() => {
    player.engine.trim = settings.pictureDelay / 1000;
  }, [player, settings.pictureDelay]);
  useEffect(() => {
    document.title = title ? `${title} – Visux` : 'Visux';
  }, [title]);

  // Opening a song counts as a sign of life too, as dropping a file moves no pointer.
  useLayoutEffect(() => {
    let timer = 0;
    const wake = () => {
      setAwake(true);
      clearTimeout(timer);
      timer = window.setTimeout(() => setAwake(false), HIDE_AFTER);
    };
    wake();
    const events = ['pointermove', 'pointerdown', 'keydown', 'focusin'] as const;
    events.forEach(type => window.addEventListener(type, wake));
    return () => {
      clearTimeout(timer);
      events.forEach(type => window.removeEventListener(type, wake));
    };
  }, [loaded]);

  // The welcome screen's butterfly flies to its place beside the title when a song opens.
  useLayoutEffect(() => {
    const to = mark.current?.getBoundingClientRect();
    const from = nest.current;
    if (!to || !from || view.current.calm) return;
    const start = `translate(${from.x - to.x}px, ${from.y - to.y}px) scale(${from.width / to.width})`;
    const flight = mark.current!.animate([{ transform: start }, { transform: 'none' }], { duration: 700, easing: 'cubic-bezier(0.6, 0, 0.2, 1)' });
    return () => flight.cancel();
  }, [loaded]);

  // The preview of a video fits between the bars, which wrap onto more rows in a narrow window.
  useLayoutEffect(() => {
    if (!previewing) return;
    const bars = { '--above': header.current, '--below': footer.current };
    const measure = () => {
      for (const [name, bar] of Object.entries(bars)) main.current?.style.setProperty(name, `${bar?.offsetHeight ?? 0}px`);
    };
    measure();
    const fit = new ResizeObserver(measure);
    for (const bar of Object.values(bars)) if (bar) fit.observe(bar);
    return () => fit.disconnect();
  }, [previewing]);

  const open = useCallback(
    async (dropped?: File[]) => {
      const tracks = await window.visux.openFiles(dropped);
      if (dropped?.length && !tracks.length) player.warn('Only MP3 files can be opened.');
      player.add(tracks);
    },
    [player]
  );

  const showSingle = (visualizer: Visualizer) => change({ visualizer, viewMode: 'single' });
  const toggleCombined = () => change({ viewMode: combined ? 'single' : 'combined' });
  const toggleFullScreen = () => {
    if (document.fullscreenElement) void document.exitFullscreen();
    else void document.documentElement.requestFullscreen();
  };
  const toggleDrawer = (name: Drawer) => setDrawer(current => (current === name ? null : name));

  const startExport = () => {
    if (track && !obstacle) void exporter.start({ track, title: videoTitle, settings, calm, notes: player.lines });
  };

  const onKey = useRef<(event: KeyboardEvent) => void>(() => {});
  onKey.current = event => {
    if (event.ctrlKey || event.altKey || event.metaKey) return;
    const target = event.target instanceof HTMLElement ? event.target : null;
    if (target?.matches('input[type=text]')) return;
    // Focused controls keep the keys they already use.
    if (target instanceof HTMLInputElement && /^(Arrow|Home|End|Page)/.test(event.key)) return;
    if (target?.closest('button, [role=button]') && (event.key === ' ' || event.key === 'Enter')) return;
    const nudgeVolume = (by: number) => change({ volume: Math.min(1, Math.max(0, Math.round((settings.volume + by) * 100) / 100)) });
    const keys: Record<string, () => void> = {
      ' ': () => player.toggle(),
      ArrowLeft: () => player.engine.seek(player.engine.position - 5),
      ArrowRight: () => player.engine.seek(player.engine.position + 5),
      ArrowUp: () => nudgeVolume(0.05),
      ArrowDown: () => nudgeVolume(-0.05),
      n: () => player.next(),
      p: () => player.previous(),
      o: () => void open(),
      d: () => void player.toggleDesktop(),
      c: toggleCombined,
      f: toggleFullScreen,
      v: () => setFloating(on => !on),
      m: () => change({ barMode: settings.barMode === 'monitor' ? 'visual' : 'monitor' }),
      r: resetPeaks,
      s: () => toggleDrawer('settings'),
      q: () => toggleDrawer('queue'),
      e: () => toggleDrawer('export'),
      Escape: () => setDrawer(null)
    };
    VISUALIZERS.forEach((kind, i) => (keys[String(i + 1)] = () => showSingle(kind)));
    const action = keys[event.key.length === 1 ? event.key.toLowerCase() : event.key];
    if (!action) return;
    event.preventDefault();
    action();
  };
  useEffect(() => {
    const listener = (event: KeyboardEvent) => onKey.current(event);
    window.addEventListener('keydown', listener);
    return () => window.removeEventListener('keydown', listener);
  }, []);

  const drop = (event: DragEvent) => {
    event.preventDefault();
    setDropping(false);
    void open([...event.dataTransfer.files]);
  };

  const notesPanel = loaded && !previewing ? panels.find(panel => panel.kind === 'notes') : undefined;

  return (
    <div
      className={`app${visible ? '' : ' asleep'}${drawer ? ' with-drawer' : ''}`}
      onDragEnter={() => setDropping(true)}
      onDragOver={event => event.preventDefault()}
      onDragLeave={event => event.currentTarget.contains(event.relatedTarget as Node | null) || setDropping(false)}
      onDrop={drop}
    >
      <div className="main" ref={main}>
        <canvas
          ref={canvas}
          className={`stage${previewing ? ` framed ${settings.videoShape}` : ''}`}
          aria-hidden="true"
          onDoubleClick={toggleFullScreen}
          onPointerMove={event => (pointer.current = { x: event.nativeEvent.offsetX, y: event.nativeEvent.offsetY })}
          onPointerLeave={() => (pointer.current = null)}
        />
        {!previewing && <MonitorOverlay root={monitor} />}
        {notesPanel && <NotesOverlay panel={notesPanel} gutter={METER_WIDTH} state={state} melody={melody} bass={bass} />}

        {loaded && !previewing && <LoudnessMeter meter={meter} reading={reading} />}

        {!loaded && (
          <Welcome
            queued={state.queue.length}
            onOpen={() => void open()}
            onDesktop={() => void player.toggleDesktop()}
            onDrawer={toggleDrawer}
            onLeave={place => (nest.current = place)}
          />
        )}

        {loaded && (
          <header className="bar top" ref={header} inert={!visible}>
            <div className="now">
              <span className="mark" ref={mark} aria-hidden="true" />
              <h2 className="title">{title ?? ''}</h2>
            </div>
            <div className="group" role="group" aria-label="View">
              {VISUALIZERS.map(kind => {
                const on = !combined && settings.visualizer === kind;
                return (
                  <Button key={kind} on={on} aria-pressed={on} onClick={() => showSingle(kind)}>
                    {VISUALIZER_NAMES[kind]}
                  </Button>
                );
              })}
              <Button on={combined} aria-pressed={combined} onClick={toggleCombined}>
                Combined
              </Button>
            </div>
          </header>
        )}

        {loaded && (
          <footer className="bar bottom" ref={footer} inert={!visible}>
            {desktop && <p className="listening">Showing the sound of this computer</p>}
            <div className="group" hidden={desktop}>
              <Button aria-label="Previous" onClick={() => player.previous()}>
                <Icon name="previous" />
              </Button>
              <Button
                aria-label={state.status === 'playing' ? 'Pause' : 'Play'}
                disabled={state.status === 'loading'}
                onClick={() => player.toggle()}
              >
                <Icon name={state.status === 'playing' ? 'pause' : 'play'} />
              </Button>
              <Button aria-label="Next" disabled={!state.queue[state.index + 1]} onClick={() => player.next()}>
                <Icon name="next" />
              </Button>
            </div>
            <div className="seek" hidden={desktop}>
              <Seeker ref={seeker} player={player} disabled={state.status === 'loading'} />
            </div>
            <label className="volume" hidden={desktop}>
              Volume
              <input
                type="range"
                min={0}
                max={1}
                step={0.01}
                value={settings.volume}
                style={{ '--fill': `${settings.volume * 100}%` } as React.CSSProperties}
                onChange={event => change({ volume: event.target.valueAsNumber })}
              />
            </label>
            <div className="group">
              <Button onClick={() => void open()}>Open</Button>
              <Button on={desktop} aria-pressed={desktop} onClick={() => void player.toggleDesktop()}>
                Desktop
              </Button>
              <Button on={floating} aria-pressed={floating} onClick={() => setFloating(!floating)}>
                Overlay
              </Button>
              <Button on={drawer === 'export'} aria-expanded={drawer === 'export'} onClick={() => toggleDrawer('export')}>
                {job.status === 'making' ? `Export ${Math.floor(job.progress * 100)}%` : 'Export'}
              </Button>
              <Button on={drawer === 'queue'} aria-expanded={drawer === 'queue'} onClick={() => toggleDrawer('queue')}>
                Queue
              </Button>
              <Button on={drawer === 'settings'} aria-expanded={drawer === 'settings'} onClick={() => toggleDrawer('settings')}>
                Settings
              </Button>
            </div>
          </footer>
        )}
      </div>

      {drawer && (
        <aside className="drawer" aria-label={DRAWER_NAMES[drawer]}>
          <div className="drawer-head">
            <h2>{DRAWER_NAMES[drawer]}</h2>
            <Button aria-label="Close" onClick={() => setDrawer(null)}>
              <Icon name="close" />
            </Button>
          </div>
          {drawer === 'settings' ? (
            <SettingsPanel settings={settings} calm={calm} onChange={change} onResetPeaks={resetPeaks} />
          ) : drawer === 'export' ? (
            <ExportPanel
              settings={settings}
              exporter={exporter}
              duration={track && player.engine.duration ? player.engine.duration : null}
              obstacle={obstacle}
              title={videoTitle}
              onTitle={text => track && setRetitled({ id: track.id, text })}
              onChange={change}
              onStart={startExport}
            />
          ) : state.queue.length ? (
            <ol className="queue">
              {state.queue.map((item, i) => (
                <li key={item.id} aria-current={i === state.index || undefined}>
                  <button type="button" className="queue-name" onClick={() => void player.select(i)}>
                    {item.name}
                    {state.broken.has(item.id) && <span className="queue-note">Couldn't be played</span>}
                  </button>
                  <button type="button" className="queue-remove" aria-label={`Remove ${item.name}`} onClick={() => player.remove(i)}>
                    <Icon name="close" />
                  </button>
                </li>
              ))}
            </ol>
          ) : (
            <p className="hint">Songs you open are listed here until you close Visux.</p>
          )}
        </aside>
      )}

      <div role="status">
        {state.message && (
          <div className="message">
            <p>{state.message}</p>
            <Button onClick={() => player.dismiss()}>Dismiss</Button>
          </div>
        )}
      </div>
      {floating && (
        <FloatWindow
          settings={settings}
          state={state}
          player={player}
          panel={floatPanel}
          gutter={floatGutter}
          refs={{ meter: floatMeter, reading: floatReading, melody: floatMelody, bass: floatBass, monitor: floatMonitor, seeker: floatSeeker }}
          attach={attach}
          onChange={change}
          onClose={closeFloat}
          onResetPeaks={resetPeaks}
          onPoint={place => (floatPointer.current = place)}
        />
      )}
      {dropping && <div className="dropping">Drop to play</div>}
    </div>
  );
};
