import { access, open, rename, unlink, type FileHandle } from 'node:fs/promises';
import { unlinkSync } from 'node:fs';
import { basename, dirname, extname, join } from 'node:path';

/** A file name that is safe to suggest, from any title. */
export const fileNameFor = (title: string): string => {
  const tidy = title
    .replace(/[\p{Cc}\p{Cf}/\\]+/gu, ' ')
    .replace(/\s+/g, ' ')
    // A dot in front would hide the file.
    .replace(/^[.\s]+/, '')
    .trim();
  // File systems allow 255 bytes, and the ending and a number need some.
  let name = '';
  for (const char of tidy) {
    if (Buffer.byteLength(name + char) > 200) break;
    name += char;
  }
  return `${name || 'Visux video'}.mp4`;
};

const exists = (path: string) =>
  access(path).then(
    () => true,
    () => false
  );

/** The path as an MP4's. An ending added here was not part of what the user agreed to replace, so it avoids other files. */
export const asMp4 = async (path: string): Promise<string> => {
  if (extname(path).toLowerCase() === '.mp4') return path;
  let free = `${path}.mp4`;
  for (let i = 2; await exists(free); i++) free = `${path} (${i}).mp4`;
  return free;
};

/** The video being written. It has a name of its own until it is whole, so a failure never costs an older file. */
export class VideoFile {
  private handle: FileHandle | null = null;
  private path = '';
  private draft = '';
  /** The last one that was finished. */
  finished: string | null = null;

  get busy(): boolean {
    return this.handle !== null;
  }

  /** @returns the file's name */
  async start(path: string): Promise<string> {
    if (this.handle) throw new Error('A video is being written already');
    const draft = join(dirname(path), `.${basename(path)}.part`);
    this.handle = await open(draft, 'w');
    this.draft = draft;
    this.path = path;
    return basename(path);
  }

  async write(bytes: Uint8Array, at: number): Promise<void> {
    if (!this.handle) throw new Error('No video is being written');
    for (let done = 0; done < bytes.length; ) {
      done += (await this.handle.write(bytes, done, bytes.length - done, at + done)).bytesWritten;
    }
  }

  async finish(): Promise<void> {
    const { handle } = this;
    if (!handle) throw new Error('No video is being written');
    await handle.sync();
    this.handle = null;
    await handle.close();
    await rename(this.draft, this.path);
    this.finished = this.path;
  }

  async cancel(): Promise<void> {
    const { handle } = this;
    this.handle = null;
    await handle?.close().catch(() => undefined);
    if (this.draft) await unlink(this.draft).catch(() => undefined);
    this.draft = '';
  }

  /** The same, for when the app is about to end and can't wait. */
  drop(): void {
    if (!this.handle) return;
    void this.handle.close().catch(() => undefined);
    this.handle = null;
    try {
      unlinkSync(this.draft);
    } catch {
      // Gone already.
    }
  }
}
