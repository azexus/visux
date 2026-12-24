import { useId, type CSSProperties, type ReactNode } from 'react';
import { BAR_MODES, DEFAULT_SETTINGS, MIN_BAR_SPAN, PATTERNS, RANGES, VECTOR_MODES, VIEW_MODES, VISUALIZERS, type Settings } from '@shared/settings';
import { Button } from './Button.tsx';
import { LayoutEditor } from './LayoutEditor.tsx';
import { BAR_MODE_NAMES, PATTERN_NAMES, VECTOR_MODE_NAMES, VIEW_NAMES, VISUALIZER_NAMES } from './names.ts';

interface Props {
  settings: Settings;
  calm: boolean;
  onChange: (change: Partial<Settings>) => void;
  onResetPeaks: () => void;
}

export const Section = ({ title, children }: { title: string; children: ReactNode }) => (
  <section>
    <h3>{title}</h3>
    {children}
  </section>
);

export const Chips = <T extends string | number>(props: {
  label: string;
  options: readonly T[];
  names: Record<T, string>;
  value: T;
  disabled?: readonly T[];
  onChange: (value: T) => void;
}) => (
  <div className="chips" role="group" aria-label={props.label}>
    {props.options.map(option => (
      <Button
        key={option}
        on={option === props.value}
        aria-pressed={option === props.value}
        disabled={props.disabled?.includes(option)}
        onClick={() => props.onChange(option)}
      >
        {props.names[option]}
      </Button>
    ))}
  </div>
);

const hertz = (value: number) => (value < 1000 ? `${Math.round(value)} Hz` : `${(value / 1000).toFixed(value < 10000 ? 1 : 0)} kHz`);

const decibels = (value: number) => `${value > 0 ? '+' : ''}${value} dB`;

const milliseconds = (value: number) => `${value} ms`;

const percent = (value: number) => `${Math.round(value * 100)}%`;

export const SettingsPanel = ({ settings, calm, onChange, onResetPeaks }: Props) => {
  const slider = (key: keyof typeof RANGES, label: string, format: (value: number) => string) => (
    <Slider key={key} label={label} text={format(settings[key])} value={settings[key]} {...RANGES[key]} onChange={value => onChange({ [key]: value })} />
  );
  return (
    <>
      <Section title="View">
        <Chips label="View" options={VIEW_MODES} names={VIEW_NAMES} value={settings.viewMode} onChange={viewMode => onChange({ viewMode })} />
        <p className="hint">Fit window shows the combined view when the window is wide.</p>
      </Section>
      <Section title="Single view">
        <Chips label="Single view" options={VISUALIZERS} names={VISUALIZER_NAMES} value={settings.visualizer} onChange={visualizer => onChange({ visualizer })} />
      </Section>
      <Section title="Combined view">
        <LayoutEditor panels={settings.panels} onChange={panels => onChange({ panels })} />
      </Section>
      <Section title="Background">
        {slider('backgroundOpacity', 'Opacity', percent)}
      </Section>
      <Section title="Bars">
        <Chips label="Bars mode" options={BAR_MODES} names={BAR_MODE_NAMES} value={settings.barMode} onChange={barMode => onChange({ barMode })} />
        <FrequencyRange low={settings.barLow} high={settings.barHigh} onChange={(barLow, barHigh) => onChange({ barLow, barHigh })} />
        {slider('barCount', 'Number of bars', String)}
        {slider('barGap', 'Gap', percent)}
        {settings.barMode === 'monitor' ? (
          <>
            <Button onClick={onResetPeaks}>Reset peaks</Button>
            <p className="hint">Exact levels in dBFS, with nothing smoothed. The lines mark the highest each bar has been in this song. Point at a bar to read it.</p>
          </>
        ) : (
          <>
            {slider('barLowGain', 'Low gain', decibels)}
            {slider('barHighGain', 'High gain', decibels)}
            {slider('barBass', 'Bass bias', percent)}
            {slider('barHeight', 'Height', percent)}
            {slider('barCap', 'Height cap', percent)}
            {slider('barRise', 'Rise time', milliseconds)}
            {slider('barSmoothing', 'Smoothing', percent)}
            <p className="hint">Rise time is how long bars take to jump up; 0 is at once. Smoothing blends neighbours and slows the fall.</p>
          </>
        )}
      </Section>
      <Section title="Spectrum">
        <FrequencyRange
          low={settings.spectrumLow}
          high={settings.spectrumHigh}
          onChange={(spectrumLow, spectrumHigh) => onChange({ spectrumLow, spectrumHigh })}
        />
        {slider('spectrumLowGain', 'Low gain', decibels)}
        {slider('spectrumHighGain', 'High gain', decibels)}
        {slider('spectrumBass', 'Bass bias', percent)}
        {slider('spectrumHeight', 'Height', percent)}
        {slider('spectrumCap', 'Height cap', percent)}
        {slider('spectrumFill', 'Fill', percent)}
        {slider('spectrumRise', 'Rise time', milliseconds)}
        {slider('spectrumSmoothing', 'Smoothing', percent)}
      </Section>
      <Section title="Lines">
        {slider('lineThickness', 'Line thickness', String)}
      </Section>
      <Section title="Vectorscope">
        <Chips label="Vectorscope mode" options={VECTOR_MODES} names={VECTOR_MODE_NAMES} value={settings.vectorMode} onChange={vectorMode => onChange({ vectorMode })} />
        {settings.vectorMode === 'tube' && (
          <Button on={settings.tubeRuler} aria-pressed={settings.tubeRuler} onClick={() => onChange({ tubeRuler: !settings.tubeRuler })}>
            Ruler
          </Button>
        )}
        {slider('trailLength', 'Trail length', value => `${value.toFixed(2)}s`)}
      </Section>
      <Section title="Dither">
        <Button on={settings.dither} aria-pressed={settings.dither} onClick={() => onChange({ dither: !settings.dither })}>
          {settings.dither ? 'Dither on' : 'Dither off'}
        </Button>
        {settings.dither && (
          <>
            <Chips label="Dither pattern" options={PATTERNS} names={PATTERN_NAMES} value={settings.pattern} onChange={pattern => onChange({ pattern })} />
            {slider('pixelSize', 'Pixel size', String)}
            {slider('ditherStrength', 'Strength', percent)}
            <Button on={settings.solid} aria-pressed={settings.solid} onClick={() => onChange({ solid: !settings.solid })}>
              Solid white shapes
            </Button>
          </>
        )}
        <p className="hint">{settings.dither ? 'Solid white leaves the dots to the background.' : 'Without dithering, shapes are always solid white.'}</p>
      </Section>
      <Section title="Shadow">
        {slider('shadowOpacity', 'Window and videos', percent)}
        {slider('floatShadow', 'Overlay', percent)}
        <p className="hint">Darkens what is behind the shapes, in every view.</p>
      </Section>
      <Section title="Beat">
        {slider('beatSensitivity', 'Sensitivity', percent)}
        {slider('bloom', 'Bloom', percent)}
        <Button on={calm} aria-pressed={calm} onClick={() => onChange({ reducedFlashing: !calm })}>
          Reduced flashing
        </Button>
      </Section>
      <Section title="Timing">
        {slider('pictureDelay', 'Picture delay', value => `${value > 0 ? '+' : ''}${value} ms`)}
        <p className="hint">
          Bluetooth and other sound delays are allowed for already. If the picture still runs early, raise this; if it runs late, lower it.
        </p>
      </Section>
      <Section title="Reset">
        <Button onClick={() => onChange(originals(settings))}>Use the original settings</Button>
      </Section>
    </>
  );
};

/** The original look. The volume, the overlay's place and the videos have nothing to do with it, so they stay. */
const originals = (settings: Settings): Settings => ({
  ...DEFAULT_SETTINGS,
  volume: settings.volume,
  floatPlace: settings.floatPlace,
  videoSite: settings.videoSite,
  videoSize: settings.videoSize,
  videoShape: settings.videoShape,
  videoRate: settings.videoRate,
  videoTitle: settings.videoTitle,
  videoTime: settings.videoTime,
  videoFineDots: settings.videoFineDots,
  videoLayouts: settings.videoLayouts
});

interface FrequencyRangeProps {
  low: number;
  high: number;
  onChange: (low: number, high: number) => void;
}

/** One track with a handle at each end, spaced by octaves as pitch is heard. */
const FrequencyRange = ({ low, high, onChange }: FrequencyRangeProps) => {
  const min = Math.log2(RANGES.barLow.min);
  const max = Math.log2(RANGES.barHigh.max);
  const span = Math.log2(MIN_BAR_SPAN);
  const place = (value: number) => `${((Math.log2(value) - min) / (max - min)) * 100}%`;
  const handle = (label: string, value: number, from: number, to: number, change: (value: number) => void) => (
    <input
      type="range"
      min={min}
      max={max}
      step={0.05}
      value={Math.log2(value)}
      aria-label={label}
      aria-valuetext={hertz(value)}
      onChange={event => change(Math.round(2 ** Math.min(to, Math.max(from, event.target.valueAsNumber))))}
    />
  );
  return (
    <div className="setting" role="group" aria-label="Frequency range">
      <span>Range</span>
      <span className="mono">
        {hertz(low)} – {hertz(high)}
      </span>
      <div className="range-pair" style={{ '--from': place(low), '--to': place(high) } as CSSProperties}>
        {handle('Lowest frequency', low, min, Math.log2(high) - span, value => onChange(value, high))}
        {handle('Highest frequency', high, Math.log2(low) + span, max, value => onChange(low, value))}
      </div>
    </div>
  );
};

interface SliderProps {
  label: string;
  text: string;
  value: number;
  min: number;
  max: number;
  step: number;
  onChange: (value: number) => void;
}

const Slider = ({ label, text, value, min, max, step, onChange }: SliderProps) => {
  const id = useId();
  return (
    <div className="setting">
      <label htmlFor={id}>{label}</label>
      <output htmlFor={id} className="mono">
        {text}
      </output>
      <input
        id={id}
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        aria-valuetext={text}
        style={{ '--fill': `${((value - min) / (max - min)) * 100}%` } as CSSProperties}
        onChange={event => onChange(event.target.valueAsNumber)}
      />
    </div>
  );
};
