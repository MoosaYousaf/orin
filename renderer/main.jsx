import { createRoot } from 'react-dom/client';
import { DetachedArtifact } from './components/Artifacts.jsx';
import { App } from './App.jsx';
import { start, call, toast } from './store.js';
import { loadDrafts } from './components/Composer.jsx';
import './styles.css';

// Events from sandboxed documents do not bubble into this document.
function followLink(event) {
  if (!event.isTrusted || event.defaultPrevented || event.button > 1) return;
  const link = event.target.closest?.('a[href]');
  if (!link || !/^https?:\/\//i.test(link.getAttribute('href'))) return;
  event.preventDefault();
  call('open:external', link.href).catch(toast);
}
document.addEventListener('click', followLink);
document.addEventListener('auxclick', followLink);
if (location.hash === '#artifact-preview') {
  const root = createRoot(document.getElementById('root'));
  call('artifact:snapshot').then(block => root.render(<DetachedArtifact block={block} />))
    .catch(() => root.render('Preview unavailable.'));
} else if (location.hash.startsWith('#panel-')) {
  document.documentElement.classList.add('panel-page');
  import('./extensions/Panel.jsx').then(({ default: Panel }) => createRoot(document.getElementById('root')).render(<Panel id={location.hash.slice(7)} />));
} else {
  start();
  // Unsent drafts load first, so a composer shows its saved text when it mounts. A failure only loses the restore.
  loadDrafts().catch(() => {}).finally(() => createRoot(document.getElementById('root')).render(<App />));
}
