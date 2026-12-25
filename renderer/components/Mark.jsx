import { useId } from 'react';

// The Orchestaff mark, the same drawing as build/icon.svg: an O woven with an S. The back of the S cuts through the O,
// and the O passes in front of the S above it. The gaps are masks, so the mark works on any background.
const O = { cx: 8.9, cy: 12, r: 7 };
const S = 'M20.8 6.42C19.74 4 17.83 2.7 15.5 2.7C12.32 2.7 10.2 4.56 10.2 7.44C10.2 13.3 20.8 10.7 20.8 16.56C20.8 19.44 18.68 21.3 15.5 21.3C14.79 21.3 14.11 21.18 13.49 20.94';
const BACK = 'M11.86 10.51C14.84 12.53 20.8 12.16 20.8 16.56'; // the part of the S that crosses the right side of the O
const area = { maskUnits: 'userSpaceOnUse', x: -1, y: 0, width: 25, height: 24 };

export function Mark({ size = 20, className = '', live = false }) {
  const id = useId();
  return (
    <svg className={`mark ${live ? 'live' : ''} ${className}`} width={size} height={size} viewBox="-.65 0 24 24" fill="none" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <mask id={`${id}o`} {...area}>
        <rect x="-1" width="25" height="24" fill="#fff" />
        <path d={BACK} stroke="#000" strokeWidth="3.9" strokeLinecap="butt" />
      </mask>
      <mask id={`${id}s`} {...area}>
        <rect x="-1" width="25" height="24" fill="#fff" />
        <circle {...O} stroke="#000" strokeWidth="3.9" />
        <path d={BACK} stroke="#fff" strokeLinecap="butt" />
      </mask>
      <circle {...O} stroke="currentColor" mask={`url(#${id}o)`} />
      <g mask={`url(#${id}s)`}><path className="mark-s" d={S} pathLength="100" /></g>
    </svg>
  );
}

// Streaming indicator: the S runs through the O like a thread.
export function Working({ label = 'Working' }) {
  return <span className="working"><span className="working-mark"><Mark size={15} live /></span>{label}</span>;
}
