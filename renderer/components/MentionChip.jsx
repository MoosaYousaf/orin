import { ProviderLogo } from './ProviderLogo.jsx';

// Inline @model or @agent mention chip shared by the composer mirror and sent user bubbles.
export function MentionChip({ mention, text, connection }) {
  const refText = text.startsWith('@') ? text.slice(1) : text;
  return (
    <span className="mention-chip" data-mention={mention}>
      {connection ? (
        <span className="mention-at">@<span className="mention-logo" aria-hidden="true"><ProviderLogo connection={connection} size={12} /></span></span>
      ) : '@'}
      {refText}
    </span>
  );
}
