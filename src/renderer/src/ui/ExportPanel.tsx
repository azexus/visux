import { useSyncExternalStore, type CSSProperties } from 'react';
import {
  MAX_PANELS,
  VIDEO_LAYOUTS,
  VIDEO_RATES,
  VIDEO_SHAPES,
  VIDEO_SITES,
  VIDEO_SIZES,
  VIDEO_TIMES,
  type Settings,
  type VideoLayout
} from '@shared/settings';
import { clock } from '../clock.ts';
import { INSTAGRAM_BYTES, videoBytes, type Exporter, type ExportState } from '../video/exporter.ts';
import { Button } from './Button.tsx';
import { arrange, LayoutMap, PanelPicker } from './LayoutEditor.tsx';
import { VIDEO_SHAPE_NAMES, VIDEO_SITE_NAMES, VIDEO_SIZE_NAMES, VIDEO_TIME_NAMES, VISUALIZER_NAMES } from './names.ts';
import { Chips, Section } from './SettingsPanel.tsx';

interface Props {
  settings: Settings;
  exporter: Exporter;
  /** The song's length in seconds, or null when there is no song to export. */
  duration: number | null;
  /** Why the current sound can't be exported, if it can't. */
  obstacle: string | null;
  title: string;
  onTitle: (title: string) => void;
  onChange: (change: Partial<Settings>) => void;
  onStart: () => void;
}

const BOX_NAMES = { ...VISUALIZER_NAMES, title: 'Title', time: 'Time' };
const LAYOUT_NAMES = { sides: 'Balanced', stacked: 'Stacked', large: 'Large bars' };
/** TikTok takes videos of up to 10 minutes, and Instagram ones of up to 15. */
const LONGEST_SOCIAL = 10 * 60;

const size = (bytes: number) => (bytes < 1e9 ? `${Math.max(1, Math.round(bytes / 1e6))} MB` : `${(bytes / 1e9).toFixed(1)} GB`);

/** Everything about turning the current song into a video. The window shows a preview meanwhile. */
export const ExportPanel = ({ settings, exporter, duration, obstacle, title, onTitle, onChange, onStart }: Props) => {
  const job = useSyncExternalStore(exporter.subscribe, exporter.snapshot);
  const { videoShape, videoSite } = settings;
  const layout = settings.videoLayouts[videoShape];
  const ready = VIDEO_LAYOUTS[videoShape];
  const social = videoSite === 'social';
  const place = (change: Partial<VideoLayout>) => onChange({ videoLayouts: { ...settings.videoLayouts, [videoShape]: { ...layout, ...change } } });
  const boxes = [...layout.panels, ...(settings.videoTitle ? [layout.title] : []), ...(settings.videoTime !== 'off' ? [layout.time] : [])];

  return (
    <>
      <Section title="Made for">
        <Chips label="Made for" options={VIDEO_SITES} names={VIDEO_SITE_NAMES} value={videoSite} onChange={site => onChange({ videoSite: site })} />
        <p className="hint">
          {social
            ? 'Keeps to 1080p and under 25 Mbit/s, as Instagram asks. Dots are at least 2 pixels wide, to survive its compression.'
            : 'The best quality, for YouTube and Shorts. Files are large.'}
        </p>
      </Section>
      <Section title="Picture">
        <Chips
          label="Size"
          options={VIDEO_SIZES}
          names={VIDEO_SIZE_NAMES}
          value={social ? '1080p' : settings.videoSize}
          disabled={social ? ['4k'] : []}
          onChange={videoSize => onChange({ videoSize })}
        />
        <Chips label="Shape" options={VIDEO_SHAPES} names={VIDEO_SHAPE_NAMES} value={videoShape} onChange={shape => onChange({ videoShape: shape })} />
        <Chips
          label="Frames per second"
          options={VIDEO_RATES}
          names={{ 60: '60 fps', 30: '30 fps' }}
          value={settings.videoRate}
          onChange={videoRate => onChange({ videoRate })}
        />
        {!social && settings.videoSize === '4k' && settings.dither && (
          <>
            <Button on={settings.videoFineDots} aria-pressed={settings.videoFineDots} onClick={() => onChange({ videoFineDots: !settings.videoFineDots })}>
              Finest dots
            </Button>
            <p className="hint">Dots are as large as at 1080p unless this is on. The finest ones can blur when a site compresses the video.</p>
          </>
        )}
      </Section>
      <Section title="Shows">
        <PanelPicker panels={layout.panels} ready={Object.values(ready).flatMap(({ panels }) => panels)} onChange={panels => place({ panels })} />
        <p className="hint">Up to {MAX_PANELS} visualizers, and the title and time.</p>
        <Button on={settings.videoTitle} aria-pressed={settings.videoTitle} onClick={() => onChange({ videoTitle: !settings.videoTitle })}>
          Title
        </Button>
        {settings.videoTitle && (
          <input className="text" type="text" aria-label="Title text" maxLength={200} value={title} onChange={event => onTitle(event.target.value)} />
        )}
        <Chips label="Time" options={VIDEO_TIMES} names={VIDEO_TIME_NAMES} value={settings.videoTime} onChange={videoTime => onChange({ videoTime })} />
      </Section>
      <Section title="Layout">
        <LayoutMap
          boxes={boxes}
          names={BOX_NAMES}
          tall={videoShape === 'tall'}
          onChange={box => {
            if (box.kind === 'title') place({ title: { ...box, kind: 'title' } });
            else if (box.kind === 'time') place({ time: { ...box, kind: 'time' } });
            else place({ panels: layout.panels.map(panel => (panel.kind === box.kind ? { ...box, kind: panel.kind } : panel)) });
          }}
        />
        <div className="chips" role="group" aria-label="Ready-made layouts">
          {(Object.keys(LAYOUT_NAMES) as (keyof typeof LAYOUT_NAMES)[]).map(name => (
            <Button key={name} onClick={() => place({ ...ready[name], panels: arrange(layout.panels, ready[name].panels) })}>
              {LAYOUT_NAMES[name]}
            </Button>
          ))}
        </div>
        <p className="hint">The look comes from Settings. The window shows a preview, in which dots are larger than in the video.</p>
      </Section>
      <div className="export-foot">
        <Progress job={job} />
        {exporter.busy ? (
          <Button onClick={() => exporter.cancel()} disabled={job.status === 'choosing'}>
            Cancel export
          </Button>
        ) : (
          <>
            {obstacle ? (
              <p className="hint">{obstacle}</p>
            ) : (
              duration !== null && (
                <p className="hint">
                  {clock(duration)}, about {size(videoBytes(settings, duration))}.
                  {social && duration > LONGEST_SOCIAL && ' TikTok takes 10 minutes at most.'}
                  {social && videoBytes(settings, duration) > INSTAGRAM_BYTES && ' Instagram may refuse more than 300 MB. A pixel size of 4 in Settings makes files much smaller.'}
                </p>
              )
            )}
            <Button className="large" disabled={obstacle !== null} onClick={onStart}>
              Export MP4
            </Button>
          </>
        )}
      </div>
    </>
  );
};

const STEPS = { choosing: 'Choose where to save it', preparing: 'Reading the song', notes: 'Finding notes', making: 'Making the video' };

const Progress = ({ job }: { job: ExportState }) => {
  if (job.status === 'idle') return null;
  if (job.status === 'failed') return <p role="alert">{job.message}</p>;
  if (job.status === 'done') {
    return (
      <>
        <p className="export-file">Saved {job.file}, {size(job.bytes)}</p>
        <Button onClick={() => void window.visux.showVideo()}>Show in folder</Button>
      </>
    );
  }
  const percent = `${Math.floor(job.progress * 100)}%`;
  return (
    <>
      <p>
        {STEPS[job.status]} {(job.status === 'making' || job.status === 'notes') && <span className="mono">{percent}</span>}
      </p>
      <div className="export-track" role="progressbar" aria-label="Export" aria-valuenow={Math.floor(job.progress * 100)} style={{ '--fill': percent } as CSSProperties} />
      {job.left !== null && <p className="hint">About {clock(Math.ceil(job.left))} left. You can keep using Visux.</p>}
    </>
  );
};
