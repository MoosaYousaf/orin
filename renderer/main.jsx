import { createRoot } from 'react-dom/client';
import { App } from './App.jsx';
import { start } from './store.js';
import { loadDrafts } from './components/Composer.jsx';
import './styles.css';

start();
// Unsent drafts load first, so a composer shows its saved text when it mounts. A failure only loses the restore.
loadDrafts().catch(() => {}).finally(() => createRoot(document.getElementById('root')).render(<App />));
