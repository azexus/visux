import { contextBridge, ipcRenderer, webUtils } from 'electron';
import type { Bridge } from '@shared/bridge';

const bridge: Bridge = {
  // getPathForFile returns '' for files made by scripts, so a page can't invent a path to read.
  openFiles: dropped =>
    ipcRenderer.invoke('open-files', dropped?.map(file => webUtils.getPathForFile(file)).filter(Boolean)),
  readFile: id => ipcRenderer.invoke('read-file', id),
  loadSettings: () => ipcRenderer.invoke('load-settings'),
  saveSettings: settings => ipcRenderer.invoke('save-settings', settings),
  startDesktop: sampleRate => ipcRenderer.invoke('start-desktop', sampleRate),
  stopDesktop: () => ipcRenderer.invoke('stop-desktop'),
  createVideo: title => ipcRenderer.invoke('create-video', title),
  writeVideo: (bytes, at) => ipcRenderer.invoke('write-video', { bytes, at }),
  finishVideo: () => ipcRenderer.invoke('finish-video'),
  cancelVideo: () => ipcRenderer.invoke('cancel-video'),
  showVideo: () => ipcRenderer.invoke('show-video'),
  onDesktop: listener => void ipcRenderer.on('desktop', (_event, news) => listener(news)),
  floatMenu: (settings, playing) => ipcRenderer.invoke('float-menu', { settings, playing })
};

contextBridge.exposeInMainWorld('visux', bridge);
