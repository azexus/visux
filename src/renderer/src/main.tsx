import { createRoot } from 'react-dom/client';
import { App } from './App.tsx';
import { Player } from './player.ts';
import { Exporter } from './video/exporter.ts';
import './styles.css';

// Dropping a file anywhere else would otherwise replace the page with it.
for (const type of ['dragover', 'drop']) window.addEventListener(type, event => event.preventDefault());

const settings = await window.visux.loadSettings();
createRoot(document.getElementById('root')!).render(<App player={new Player()} exporter={new Exporter()} initial={settings} />);
