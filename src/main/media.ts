import { execFile } from 'node:child_process';

const PREFIX = 'org.mpris.MediaPlayer2.';
const LONGEST = 200;

const run = (command: string, args: string[]) =>
  new Promise<string>((resolve, reject) => {
    execFile(command, args, { timeout: 2000, maxBuffer: 4e6, env: { ...process.env, LC_ALL: 'C.UTF-8' } }, (error, stdout) =>
      error ? reject(error) : resolve(stdout)
    );
  });

const tidy = (text: unknown): string =>
  typeof text === 'string' ? text.replace(/[\p{Cc}\p{Cf}\s]+/gu, ' ').trim().slice(0, LONGEST) : '';

type Variant = { data?: unknown } | undefined;

/** Reads a media player's answer, as busctl prints it. */
export const readPlayer = (json: string): { playing: boolean; title: string } => {
  const properties = JSON.parse(json)?.data?.[0] as Record<string, Variant> | undefined;
  const metadata = (properties?.Metadata?.data ?? {}) as Record<string, Variant>;
  const title = tidy(metadata['xesam:title']?.data);
  const artists = metadata['xesam:artist']?.data;
  const artist = tidy(Array.isArray(artists) ? artists.filter(name => typeof name === 'string').join(', ') : artists);
  // Video sites often have the artist in the title already.
  const both = artist && title && !title.toLowerCase().includes(artist.toLowerCase());
  return { playing: properties?.PlaybackStatus?.data === 'Playing', title: both ? `${artist} – ${title}` : title };
};

/** The name of an app that is making sound, from pactl's list, for apps that don't say what they play. */
export const readStreams = (json: string, ignored: ReadonlySet<number>): string => {
  const streams = JSON.parse(json) as { corked?: boolean; mute?: boolean; properties?: Record<string, string> }[];
  for (const { corked, mute, properties = {} } of streams) {
    if (corked || mute || ignored.has(Number(properties['application.process.id']))) continue;
    const name = tidy(properties['application.name']);
    if (name) return name;
  }
  return '';
};

/** Finds what the desktop is playing: from media players if one says so, or else the name of the app. */
export class NowPlaying {
  private last = '';

  /** @param ignored process ids of our own */
  async find(ignored: ReadonlySet<number>): Promise<string | null> {
    const bus = (...args: string[]) => run('busctl', ['--user', '--json=short', '--timeout=1', 'call', ...args]);
    try {
      const names = JSON.parse(await bus('org.freedesktop.DBus', '/org/freedesktop/DBus', 'org.freedesktop.DBus', 'ListNames')).data[0] as string[];
      const players = names.filter(name => name.startsWith(PREFIX) && ![...ignored].some(id => name.endsWith(`.instance${id}`)));
      // With several playing, stay with the one shown before.
      players.sort((a, b) => Number(b === this.last) - Number(a === this.last));
      const answers = await Promise.all(
        players.map(name =>
          bus(name, '/org/mpris/MediaPlayer2', 'org.freedesktop.DBus.Properties', 'GetAll', 's', 'org.mpris.MediaPlayer2.Player')
            .then(readPlayer)
            .catch(() => null)
        )
      );
      const found = answers.findIndex(answer => answer?.playing && answer.title);
      if (found >= 0) {
        this.last = players[found];
        return answers[found]!.title;
      }
    } catch {
      // No session bus, or no busctl. The app's name may still be known.
    }
    try {
      return readStreams(await run('pactl', ['-f', 'json', 'list', 'sink-inputs']), ignored) || null;
    } catch {
      return null;
    }
  }
}
