import { HardDrive } from 'lucide-react';
import { LOGOS } from '../provider-logos.mjs';

// Which logo and company a connection preset shows. A preset without a logo shows the first letter of its name.
const PRESETS = {
  'claude-code': ['claude', 'Anthropic'], anthropic: ['claude', 'Anthropic'],
  codex: ['openai', 'OpenAI'], openai: ['openai', 'OpenAI'],
  antigravity: ['antigravity', 'Google'], google: ['gemini', 'Google'],
  copilot: ['copilot', 'GitHub'], 'github-models': ['github', 'GitHub'],
  openrouter: ['openrouter'], deepseek: ['deepseek'], mistral: ['mistral'], groq: ['groq'], xai: ['grok', 'xAI'],
  ollama: ['ollama'], lmstudio: ['lmstudio']
};
export const logoOf = preset => PRESETS[preset]?.[0] || null;
export const companyOf = preset => PRESETS[preset]?.[1] || '';

export function ProviderLogo({ connection, size = 20 }) {
  const logo = logoOf(connection.preset);
  if (logo) {
    return (
      <svg className={`logo logo-${logo}`} width={size} height={size} viewBox="0 0 24 24" fill="currentColor" fillRule="evenodd" aria-hidden="true">
        {LOGOS[logo].map(shape => [shape].flat()).map(([d, opacity]) => <path key={d} d={d} opacity={opacity} />)}
      </svg>
    );
  }
  if (connection.route === 'local') return <HardDrive className="logo" size={size} aria-hidden="true" />;
  return <span className="logo logo-letter" style={{ width: size, height: size }} aria-hidden="true">{connection.name.trim().charAt(0).toUpperCase()}</span>;
}
