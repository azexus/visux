import type { Settings } from './settings';

/** The name the page opens the overlay's window under; the main process allows no other. */
export const FLOAT_WINDOW = 'visux-overlay';

/** What was picked from the overlay's menu: settings to change, or something to do. */
export interface MenuChoice {
  change?: Partial<Settings>;
  action?: 'toggle' | 'show' | 'close' | 'reset-peaks';
}

export interface Track {
  /** Stands in for the path, which the renderer never sees. */
  id: string;
  name: string;
  size: number;
}

/** News from the desktop's sound while listening to it. */
export type DesktopEvent =
  /** 32-bit float samples, as left, right pairs. */
  | { audio: Uint8Array<ArrayBuffer> }
  /** What is playing, or null when nothing says. */
  | { title: string | null }
  /** Listening has stopped and can't go on. */
  | { lost: true };

export interface Bridge {
  /** Registers dropped files, or shows the file dialog when given none. */
  openFiles(dropped?: File[]): Promise<Track[]>;
  /** Reads a file that openFiles returned. */
  readFile(id: string): Promise<ArrayBuffer>;
  loadSettings(): Promise<Settings>;
  saveSettings(settings: Settings): Promise<void>;
  /** Starts listening to all the sound the computer plays, at this many samples a second. */
  startDesktop(sampleRate: number): Promise<void>;
  stopDesktop(): Promise<void>;
  /** Asks where to save a video and opens the file. Gives its name, or null if the user thought better of it. */
  createVideo(title: string): Promise<string | null>;
  /** Puts bytes at a place in that file. */
  writeVideo(bytes: Uint8Array<ArrayBuffer>, at: number): Promise<void>;
  finishVideo(): Promise<void>;
  /** Deletes what there is of an unfinished video. */
  cancelVideo(): Promise<void>;
  /** Shows the last finished video in the file manager. */
  showVideo(): Promise<void>;
  onDesktop(listener: (event: DesktopEvent) => void): void;
  /** Shows the overlay's menu at the pointer, and gives what was picked. Playing is null if it can't be paused. */
  floatMenu(settings: Settings, playing: boolean | null): Promise<MenuChoice>;
}
