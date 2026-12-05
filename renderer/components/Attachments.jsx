import { useContext, useEffect, useState } from 'react';
import { X } from 'lucide-react';
import { call, set } from '../store.js';
import { ThreadContext, fileIcon, formatSize, ext } from './Files.jsx';

// Attachments show as tiles: a picture of the file, with the name and size on hover or keyboard focus.
// Files the model makes stay file cards with visible actions (FileCard), so Copy and Download are easy to find.
// A tile shows the file icon first and the thumbnail when main has made it (Quick Look can take a second).
// Images saved in old conversations carry their bytes (`data`) and need no thumbnail.

const IMAGE_EXT = /^(png|jpe?g|gif|webp|svg|heic|heif|tiff?|bmp|avif)$/;
export const isImage = file => /^image\//.test(file.mediaType || '') || IMAGE_EXT.test(ext(file.name || ''));
export const attachmentSize = file => file.size ?? (file.data ? Math.floor(file.data.length * 3 / 4) - (file.data.match(/=*$/)[0].length) : null);

// Thumbnails stay for the window's life, so a message that scrolls back in does not ask main again.
const thumbs = new Map(); // path -> Promise<data URL | null>
function useThumb(threadId, file) {
  const inline = file.data ? `data:${file.mediaType};base64,${file.data}` : null;
  const [src, setSrc] = useState(inline);
  useEffect(() => {
    if (inline || !file.path || !threadId) return;
    let live = true;
    if (!thumbs.has(file.path)) thumbs.set(file.path, call('files:thumb', threadId, file.path).catch(() => null));
    thumbs.get(file.path).then(url => { if (live) setSrc(url); });
    return () => { live = false; };
  }, [threadId, file.path, inline]);
  return src;
}

export const openViewer = (threadId, files, index) => set({ viewer: { threadId, files, index, back: document.activeElement } });

function AttachmentTile({ file, threadId, size, onOpen, onRemove }) {
  const src = useThumb(threadId, file);
  const Icon = fileIcon(file.name || '');
  const bytes = attachmentSize(file);
  const name = file.name || 'Image';
  const meta = bytes != null ? formatSize(bytes) : '';
  const image = isImage(file);
  return (
    <div className={`tile ${size} ${image ? 'image' : 'doc'} ${src ? 'ready' : ''}`}>
      <button className="tile-main" onClick={onOpen} aria-label={`Open ${name}${meta ? `, ${meta}` : ''}`}>
        {src
          ? <><img src={src} alt="" draggable={false} decoding="async" />{!image && ext(name) ? <span className="tile-badge" aria-hidden="true">{ext(name).toUpperCase()}</span> : null}</>
          : <span className="tile-icon"><Icon size={size === 'sm' ? 18 : 24} strokeWidth={1.6} />{ext(name) ? <span className="tile-ext">{ext(name).toUpperCase()}</span> : null}</span>}
        <span className="tile-info" aria-hidden="true"><span className="tile-name">{name}</span>{meta ? <span className="tile-size">{meta}</span> : null}</span>
      </button>
      {onRemove ? <button className="tile-x" title="Remove" aria-label={`Remove ${name}`} onClick={onRemove}><X size={11} /></button> : null}
    </div>
  );
}

// size: 'sm' in the composer, 'md' in chat.
export function Attachments({ files, size = 'md', onRemove }) {
  const threadId = useContext(ThreadContext);
  return (
    <div className={`tiles ${size}`}>
      {files.map((file, i) => (
        <AttachmentTile key={file.path || `${i}:${file.name}`} file={file} threadId={threadId} size={size}
          onOpen={() => openViewer(threadId, files, i)} onRemove={onRemove ? () => onRemove(i) : null} />
      ))}
    </div>
  );
}
