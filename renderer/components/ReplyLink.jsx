import { useContext } from 'react';
import { defaultUrlTransform } from 'react-markdown';
import { ThreadContext } from './Files.jsx';
import { openViewer } from './Attachments.jsx';
import { call, guard } from '../store.js';
import { destination } from '../reply-links.mjs';

// Only ReplyLink receives raw destinations. Images retain Markdown's URL filter.
export const transform = (url, key) => key === 'href' ? url : defaultUrlTransform(url);
const slug = text => text.trim().toLowerCase().replace(/[^\p{L}\p{N}\s_-]/gu, '').replace(/\s+/g, '-');

export function ReplyLink({ href, children, title }) {
  const threadId = useContext(ThreadContext);
  let target;
  try { target = destination(href); } catch {}
  const follow = guard(async event => {
    if (event.button > 1) return;
    event.preventDefault();
    if (!event.nativeEvent.isTrusted) return;
    if (!target) throw Error('Unsupported link. Use a web address or a workspace file.');
    if (target.web) return call('open:external', target.web);
    if (target.fragment != null) {
      const scope = event.currentTarget.closest('.snippet-prose, .msg');
      const heading = [...scope.querySelectorAll('h1,h2,h3,h4,h5,h6')].find(el =>
        el.closest('.snippet-prose, .msg') === scope && slug(el.textContent) === slug(target.fragment));
      if (!heading) throw Error('Heading not found in this message.');
      heading.scrollIntoView({ block: 'center' });
      return;
    }
    if (!threadId) throw Error('No workspace for this file.');
    const file = await call('files:reference', threadId, target.path);
    openViewer(threadId, [{ ...file, line: target.line }], 0);
  });
  return <a href={target?.web || '#'} title={title || href} onClick={follow} onAuxClick={follow}>{children}</a>;
}
