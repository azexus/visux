import { randomUUID } from 'node:crypto';
import { readFile, rename, stat, writeFile } from 'node:fs/promises';
import { basename, extname, join, normalize, sep } from 'node:path';
import { app, BrowserWindow, dialog, ipcMain, Menu, powerSaveBlocker, protocol, screen, session, shell, type IpcMainInvokeEvent, type MenuItemConstructorOptions } from 'electron';
import { FLOAT_WINDOW, type MenuChoice, type Track } from '@shared/bridge';
import { DesktopAudio } from './desktop-audio.ts';
import { asMp4, fileNameFor, VideoFile } from './video-file.ts';
import { MIN_FLOAT, parseSettings, type Settings } from '@shared/settings';

const ORIGIN = 'app://visux';
const RENDERER = join(import.meta.dirname, '../renderer');
const DEV_URL = app.isPackaged ? undefined : process.env.ELECTRON_RENDERER_URL;

const CSP = [
  "default-src 'none'",
  "script-src 'self'",
  "worker-src 'self'",
  "style-src 'self'",
  "font-src 'self'",
  "img-src 'self'",
  'media-src blob:',
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'"
].join('; ');

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.png': 'image/png',
  '.ttf': 'font/ttf'
};

// Chromium's own background traffic; page requests are blocked in blockNetwork.
app.commandLine.appendSwitch('disable-background-networking');
app.commandLine.appendSwitch('disable-component-update');

protocol.registerSchemesAsPrivileged([
  { scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true } }
]);

let window: BrowserWindow | null = null;
/** The overlay above other apps. */
let float: BrowserWindow | null = null;
const desktop = new DesktopAudio(event => {
  if (window && !window.isDestroyed()) window.webContents.send('desktop', event);
});
const paths = new Map<string, string>();
const video = new VideoFile();
/** Keeps the computer from going to sleep while a video is made. */
let awake: number | null = null;

const letSleep = () => {
  if (awake !== null) powerSaveBlocker.stop(awake);
  awake = null;
};

const serveRenderer = () => {
  protocol.handle('app', async request => {
    const url = new URL(request.url);
    const file = normalize(join(RENDERER, decodeURIComponent(url.pathname === '/' ? '/index.html' : url.pathname)));
    const type = MIME[extname(file)];
    if (url.host !== 'visux') return new Response(null, { status: 404 });
    if (!file.startsWith(RENDERER + sep) || !type) return new Response(null, { status: 404 });
    try {
      return new Response(new Uint8Array(await readFile(file)), {
        headers: { 'content-type': type, 'content-security-policy': CSP, 'x-content-type-options': 'nosniff' }
      });
    } catch {
      return new Response(null, { status: 404 });
    }
  });
};

const blockNetwork = () => {
  const dev = DEV_URL ? new URL(DEV_URL).host : null;
  session.defaultSession.webRequest.onBeforeRequest((details, callback) => {
    const { protocol: scheme, host } = new URL(details.url);
    const local = ['app:', 'blob:', 'data:', 'devtools:'].includes(scheme);
    callback({ cancel: !local && !(dev && host === dev) });
  });
  session.defaultSession.setPermissionRequestHandler((_contents, permission, callback) =>
    callback(permission === 'fullscreen')
  );
  session.defaultSession.setPermissionCheckHandler((_contents, permission) => permission === 'fullscreen');
};

const register = async (files: string[]): Promise<Track[]> => {
  const tracks: Track[] = [];
  for (const file of files) {
    if (extname(file).toLowerCase() !== '.mp3') continue;
    const info = await stat(file).catch(() => null);
    if (!info?.isFile()) continue;
    const id = randomUUID();
    paths.set(id, file);
    tracks.push({ id, name: basename(file, extname(file)), size: info.size });
  }
  return tracks;
};

const settingsFile = () => join(app.getPath('userData'), 'settings.json');

/** Saves run one after another, so two quick changes can't interleave on disk. */
let saving: Promise<void> = Promise.resolve();

const saveSettings = (value: unknown) => {
  const json = JSON.stringify(parseSettings(value), null, 2);
  saving = saving
    .catch(() => undefined)
    .then(async () => {
      const file = settingsFile();
      await writeFile(`${file}.tmp`, json);
      await rename(`${file}.tmp`, file);
    });
  return saving;
};

const floatMenu = (settings: Settings, playing: boolean | null) =>
  new Promise<MenuChoice>(resolve => {
    if (!float) return resolve({});
    const { floatVisualizer, barMode, vectorMode, tubeRuler, floatBar, floatMeter } = settings;
    const mode = (label: string, change: Partial<Settings>): MenuItemConstructorOptions => ({
      label,
      type: 'radio',
      checked: (Object.keys(change) as (keyof Settings)[]).every(key => settings[key] === change[key]),
      click: () => resolve({ change })
    });
    const tick = (label: string, checked: boolean, change: Partial<Settings>, enabled = true): MenuItemConstructorOptions => ({
      label,
      type: 'checkbox',
      checked,
      enabled,
      click: () => resolve({ change })
    });
    const menu = Menu.buildFromTemplate([
      mode('Bars', { floatVisualizer: 'bars', barMode: 'visual' }),
      mode('Bars, frequency monitor', { floatVisualizer: 'bars', barMode: 'monitor' }),
      mode('Spectrum', { floatVisualizer: 'spectrum' }),
      mode('Scope', { floatVisualizer: 'scope' }),
      mode('Vectorscope, digital', { floatVisualizer: 'vector', vectorMode: 'digital' }),
      mode('Vectorscope, tube', { floatVisualizer: 'vector', vectorMode: 'tube' }),
      mode('Notes', { floatVisualizer: 'notes' }),
      { type: 'separator' },
      tick('Tube ruler', tubeRuler, { tubeRuler: !tubeRuler }, floatVisualizer === 'vector' && vectorMode === 'tube'),
      tick('Floating bar', floatBar, { floatBar: !floatBar }),
      tick('Loudness meter', floatMeter, { floatMeter: !floatMeter }),
      { type: 'separator' },
      { label: 'Reset peaks', enabled: floatVisualizer === 'bars' && barMode === 'monitor', click: () => resolve({ action: 'reset-peaks' }) },
      { label: playing ? 'Pause' : 'Play', enabled: playing !== null, click: () => resolve({ action: 'toggle' }) },
      { label: 'Show Visux', click: () => resolve({ action: 'show' }) },
      { label: 'Close overlay', click: () => resolve({ action: 'close' }) }
    ]);
    // Closing comes before the click, so give the click a moment to arrive.
    menu.popup({ window: float, callback: () => setTimeout(() => resolve({}), 200) });
  });

const showMain = () => {
  if (window?.isMinimized()) window.restore();
  window?.focus();
};

const handle = (channel: string, listener: (argument: unknown) => unknown) => {
  ipcMain.handle(channel, (event: IpcMainInvokeEvent, argument: unknown) => {
    if (!window || event.senderFrame !== window.webContents.mainFrame) throw new Error('Unknown sender');
    return listener(argument);
  });
};

const handleBridge = () => {
  handle('open-files', async dropped => {
    if (Array.isArray(dropped)) return register(dropped.filter(file => typeof file === 'string'));
    const result = await dialog.showOpenDialog(window!, {
      title: 'Open MP3s',
      properties: ['openFile', 'multiSelections'],
      filters: [{ name: 'MP3 audio', extensions: ['mp3', 'MP3'] }]
    });
    return register(result.filePaths);
  });
  handle('read-file', async id => {
    const file = paths.get(String(id));
    if (!file) throw new Error('That file was not opened by the user');
    const bytes = await readFile(file);
    return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
  });
  handle('load-settings', async () => {
    try {
      return parseSettings(JSON.parse(await readFile(settingsFile(), 'utf8')));
    } catch {
      return parseSettings(null);
    }
  });
  handle('save-settings', saveSettings);
  handle('start-desktop', rate => {
    if (typeof rate !== 'number' || !(rate >= 8000 && rate <= 384000)) throw new Error('Bad sample rate');
    return desktop.start(Math.round(rate));
  });
  handle('stop-desktop', () => desktop.stop());
  handle('create-video', async title => {
    if (video.busy) throw new Error('A video is being made already');
    const { canceled, filePath } = await dialog.showSaveDialog(window!, {
      title: 'Save video',
      defaultPath: join(app.getPath('videos'), fileNameFor(String(title))),
      filters: [{ name: 'MP4 video', extensions: ['mp4'] }]
    });
    if (canceled || !filePath) return null;
    const name = await video.start(await asMp4(filePath));
    awake = powerSaveBlocker.start('prevent-app-suspension');
    return name;
  });
  handle('write-video', value => {
    const { bytes, at } = (value ?? {}) as { bytes?: unknown; at?: unknown };
    if (!(bytes instanceof Uint8Array) || !Number.isSafeInteger(at) || (at as number) < 0) throw new Error('Bad piece of video');
    return video.write(bytes, at as number);
  });
  handle('finish-video', async () => {
    await video.finish();
    letSleep();
  });
  handle('cancel-video', async () => {
    letSleep();
    await video.cancel();
  });
  handle('show-video', () => {
    if (video.finished) shell.showItemInFolder(video.finished);
  });
  handle('float-menu', async value => {
    const { settings, playing } = (value ?? {}) as { settings?: unknown; playing?: unknown };
    const choice = await floatMenu(parseSettings(settings), typeof playing === 'boolean' ? playing : null);
    if (choice.action === 'show') showMain();
    return choice;
  });
};

const createWindow = () => {
  window = new BrowserWindow({
    width: 1280,
    height: 760,
    minWidth: 480,
    minHeight: 400,
    backgroundColor: '#000000',
    title: 'Visux',
    show: false,
    webPreferences: {
      preload: join(import.meta.dirname, '../preload/index.cjs'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      spellcheck: false,
      // Dropping a file doesn't count as a user gesture, but it should still start playback.
      autoplayPolicy: 'no-user-gesture-required'
    }
  });
  window.once('ready-to-show', () => window?.show());
  // A page that has closed, reloaded or crashed has nobody left to listen or to go on with a video.
  const abandon = () => {
    desktop.stop();
    video.drop();
    letSleep();
  };
  window.on('close', event => {
    if (!video.busy) return;
    const choice = dialog.showMessageBoxSync(window!, {
      type: 'warning',
      message: 'A video is still being made',
      detail: 'If you quit now, it will be lost.',
      buttons: ['Keep going', 'Quit'],
      defaultId: 0,
      cancelId: 0
    });
    if (choice === 0) event.preventDefault();
  });
  window.on('closed', () => {
    window = null;
    abandon();
  });
  window.webContents.on('did-start-navigation', details => details.isMainFrame && !details.isSameDocument && abandon());
  window.webContents.on('render-process-gone', abandon);
  // The page may open one window, the overlay, which it fills in itself.
  window.webContents.setWindowOpenHandler(({ url, frameName }) =>
    frameName === FLOAT_WINDOW && url === 'about:blank' && !float
      ? {
          action: 'allow',
          overrideBrowserWindowOptions: {
            title: 'Visux overlay',
            frame: false,
            transparent: true,
            backgroundColor: '#00000000',
            hasShadow: false,
            alwaysOnTop: true,
            // Window managers leave toolbars out of the taskbar. On X11, skipTaskbar alone doesn't manage that.
            type: 'toolbar',
            skipTaskbar: true,
            // Transparent windows can't be resized by their edges on Linux; the page has its own corner for it.
            resizable: false,
            minimizable: false,
            maximizable: false,
            fullscreenable: false,
            minWidth: MIN_FLOAT.w,
            minHeight: MIN_FLOAT.h
          }
        }
      : { action: 'deny' }
  );
  window.webContents.on('did-create-window', child => {
    float = child;
    child.on('closed', () => (float = null));
    child.setVisibleOnAllWorkspaces(true);
    child.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    child.webContents.on('will-navigate', event => event.preventDefault());
    // The screen it was last on may be gone.
    const bounds = child.getBounds();
    const { workArea } = screen.getDisplayMatching(bounds);
    const within = (at: number, size: number, from: number, room: number) => Math.max(from, Math.min(at, from + room - size));
    child.setPosition(within(bounds.x, bounds.width, workArea.x, workArea.width), within(bounds.y, bounds.height, workArea.y, workArea.height));
  });
  window.webContents.on('will-navigate', event => event.preventDefault());
  window.webContents.on('before-input-event', (_event, input) => {
    if (input.type !== 'keyDown') return;
    if (input.control && input.key.toLowerCase() === 'q') app.quit();
    if (input.key === 'F12' && !app.isPackaged) window?.webContents.toggleDevTools();
  });
  void window.loadURL(DEV_URL ?? `${ORIGIN}/index.html`);
};

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    showMain();
  });
  app.on('window-all-closed', () => app.quit());
  void app.whenReady().then(() => {
    Menu.setApplicationMenu(null);
    blockNetwork();
    serveRenderer();
    handleBridge();
    createWindow();
  });
}
