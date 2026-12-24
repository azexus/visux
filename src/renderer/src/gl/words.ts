/** Words drawn into the picture itself, in a box given as fractions from the picture's top left. */
export interface Word {
  text: string;
  /** The longest text that will be shown here, which sets the size, so a running clock keeps its own. */
  longest?: string;
  font: 'title' | 'time';
  x: number;
  y: number;
  w: number;
  h: number;
}

export const WORD_FONTS = { title: 'Julius Sans One', time: 'Visux Mono' } as const;

/** From one line to the next, as a share of the size. */
const LEADING = 1.2;
const MOST_LINES = 3;
/** The pixel font is only crisp at multiples of this size. */
const CRISP = 16;

/** Breaks words into a number of lines, as evenly as they allow. */
const breakLines = (words: string[], count: number, measure: (text: string) => number): string[] => {
  // The shortest limit on a line's length that needs no more lines than this.
  const fill = (limit: number) => {
    const lines: string[] = [];
    for (const word of words) {
      const longer = lines.length ? `${lines[lines.length - 1]} ${word}` : word;
      if (lines.length && measure(longer) <= limit) lines[lines.length - 1] = longer;
      else lines.push(word);
    }
    return lines;
  };
  let low = Math.max(...words.map(measure));
  let high = measure(words.join(' '));
  if (fill(low).length <= count) return fill(low);
  for (let i = 0; i < 20; i++) {
    const middle = (low + high) / 2;
    if (fill(middle).length <= count) high = middle;
    else low = middle;
  }
  return fill(high);
};

/**
 * Finds the largest size at which text fits a box, on up to three lines.
 * @param measure the width of a text at a size of 1
 */
export const fitText = (text: string, width: number, height: number, measure: (text: string) => number): { size: number; lines: string[] } => {
  const words = text.split(/\s+/).filter(Boolean);
  let best = { size: 0, lines: [] as string[] };
  for (let count = 1; count <= Math.min(MOST_LINES, words.length); count++) {
    const lines = breakLines(words, count, measure);
    const size = Math.min(height / (lines.length * LEADING), width / Math.max(...lines.map(measure), 1e-6));
    if (size > best.size) best = { size, lines };
  }
  return best;
};

/** Keeps a drawing of the words: their shapes in red, and the soft shadow around them in green. */
export class Words {
  readonly canvas = new OffscreenCanvas(1, 1);
  private readonly context = this.canvas.getContext('2d', { alpha: false })!;
  private shown = '';

  /** Redraws the words if they have changed, and says whether they had. */
  draw(words: Word[], width: number, height: number): boolean {
    const wanted = JSON.stringify([words, width, height]);
    if (wanted === this.shown) return false;
    this.shown = wanted;
    const { canvas, context } = this;
    // Setting the size also clears the canvas and resets the context.
    canvas.width = width;
    canvas.height = height;
    context.textAlign = 'center';
    context.textBaseline = 'middle';
    for (const { text, longest = text, font, x, y, w, h } of words) {
      const face = (size: number) => `${size}px '${WORD_FONTS[font]}', sans-serif`;
      context.font = face(100);
      const fitted = fitText(longest, w * width, h * height, part => context.measureText(part).width / 100);
      const size = font === 'time' && fitted.size >= CRISP ? Math.floor(fitted.size / CRISP) * CRISP : fitted.size;
      if (size < 1) continue;
      const lines = longest === text ? fitted.lines : [text];
      context.font = face(size);
      const write = () =>
        lines.forEach((line, i) => context.fillText(line, Math.round((x + w / 2) * width), Math.round((y + h / 2) * height + (i - (lines.length - 1) / 2) * size * LEADING)));
      context.globalCompositeOperation = 'lighter';
      context.fillStyle = context.shadowColor = '#0f0';
      // Written several times over, as one soft shadow of such thin letters is faint.
      context.shadowBlur = size * 0.9;
      for (let i = 0; i < 5; i++) write();
      context.shadowColor = 'transparent';
      context.fillStyle = '#f00';
      write();
    }
    return true;
  }
}
