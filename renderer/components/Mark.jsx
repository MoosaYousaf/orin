import crayon from '../mark.png?inline';

// The Orchestaff mark: a crayon "OS", the same drawing as the app icon (scripts/crayon-mark.cjs). From 32 px up it is the crayon
// drawing as a mask, so it takes the text color. Below that the grain would blur, so the same letters are plain lines.
const S = 'M197,82C195.8,78.8,194.2,67.5,190,63C185.8,58.5,178.3,54.8,172,55C165.7,55.2,156.5,59.2,152,64C147.5,68.8,144.3,77.5,145,84C145.7,90.5,150.5,97.5,156,103C161.5,108.5,171.2,111.5,178,117C184.8,122.5,193.5,128.8,197,136C200.5,143.2,201.5,153,199,160C196.5,167,188.8,175,182,178C175.2,181,165.2,181.3,158,178C150.8,174.7,142.2,161.3,139,158';

export function Mark({ size = 20, className = '', live = false }) {
  if (size >= 32) return <span className={`mark ${className}`} style={{ display: 'inline-block', width: size, height: size, background: 'currentColor', mask: `url("${crayon}") center / contain no-repeat` }} aria-hidden="true" />;
  return (
    <svg className={`mark ${live ? 'live' : ''} ${className}`} width={size} height={size} viewBox="33 30 180 180" fill="none" stroke="currentColor" strokeWidth="17" strokeLinecap="round" aria-hidden="true">
      <ellipse cx="80" cy="120" rx="39" ry="61" />
      <path className="mark-s" d={S} pathLength="100" />
    </svg>
  );
}

// Streaming indicator: the S is drawn again and again, like a thread.
export function Working({ label = 'Working' }) {
  return <span className="working"><span className="working-mark"><Mark size={15} live /></span>{label}</span>;
}
