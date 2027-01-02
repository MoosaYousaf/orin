import { createRoot } from 'react-dom/client';
import './styles.css';

if (location.hash.startsWith('#panel-')) {
  document.documentElement.classList.add('panel-page');
  import('./extensions/Panel.jsx').then(({ default: Panel }) => createRoot(document.getElementById('root')).render(<Panel id={location.hash.slice(7)} />));
} else {
  import('./workspace.jsx');
}
