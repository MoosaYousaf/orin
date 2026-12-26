// The Orchestaff mark, the same drawing as build/icon.svg: the O is a heavy ring with a light ring inside, and the tail
// of the S goes through the O and ends on the inner ring. One color and no gaps, so the two letters are one shape.
// The S is symmetrical: a half turn gives the same S. Below 24 px the inner ring is left out, because it would blur.
const S = 'M27.6 5C27.1 2.89 21.94 1.6 19.4 1.6C16.94 1.6 15.3 3.48 15.3 6.3C15.3 10.06 23.5 11.94 23.5 15.7C23.5 18.52 21.86 20.4 19.4 20.4C16.86 20.4 11.7 19.11 11.2 17';

export function Mark({ size = 20, className = '', live = false }) {
  return (
    <svg className={`mark ${live ? 'live' : ''} ${className}`} width={size} height={size} viewBox=".1 -3.1 28.8 28.8" fill="none" stroke="currentColor" strokeWidth="2.3" strokeLinecap="round" aria-hidden="true">
      <circle cx="8" cy="14.4" r="6.6" />
      {size >= 24 ? <circle cx="8" cy="14.4" r="3.4" strokeWidth="1.2" /> : null}
      <path className="mark-s" d={S} pathLength="100" />
    </svg>
  );
}

// Streaming indicator: the S runs through the O like a thread.
export function Working({ label = 'Working' }) {
  return <span className="working"><span className="working-mark"><Mark size={15} live /></span>{label}</span>;
}
