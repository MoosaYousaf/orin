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
// A CLI that the user added carries its own logo and company.
export const logoOf = connection => (connection.added ? (Object.hasOwn(LOGOS, connection.logo) ? connection.logo : null) : PRESETS[connection.preset]?.[0] || null);
export const companyOf = connection => (connection.added ? connection.company : PRESETS[connection.preset]?.[1]) || '';
// The logos to choose from for a CLI that Orchestaff does not know.
const NAMES = { claude: 'Anthropic', openai: 'OpenAI', antigravity: 'Antigravity', gemini: 'Google Gemini', copilot: 'GitHub Copilot', github: 'GitHub', openrouter: 'OpenRouter', deepseek: 'DeepSeek', mistral: 'Mistral', groq: 'Groq', grok: 'xAI Grok', ollama: 'Ollama', lmstudio: 'LM Studio',
  meta: 'Meta', opencode: 'OpenCode', qwen: 'Qwen', kimi: 'Kimi', cursor: 'Cursor', kiro: 'Kiro', goose: 'goose', cline: 'Cline', kilocode: 'Kilo Code', devin: 'Devin', junie: 'JetBrains Junie', codebuddy: 'CodeBuddy', qoder: 'Qoder', amp: 'Amp', minimax: 'MiniMax', zai: 'Z.ai', huggingface: 'Hugging Face', ibm: 'IBM' };
export const logoChoices = [['', 'First letter of the name'], ...Object.keys(LOGOS).map(id => [id, NAMES[id]]).sort((a, b) => a[1].localeCompare(b[1]))];
// The logo whose name is in the text, or ''. "deepseek-cli" → deepseek.
export const guessLogo = text => Object.keys(LOGOS).filter(id => new RegExp(`(^|[^a-z])${id}([^a-z]|$)`, 'i').test(text)).sort((a, b) => b.length - a.length)[0] || '';

export function ProviderLogo({ connection, size = 20 }) {
  if (!connection) return null;
  const logo = logoOf(connection);
  if (logo) {
    return (
      <svg className={`logo logo-${logo}`} width={size} height={size} viewBox="0 0 24 24" fill="currentColor" fillRule="evenodd" aria-hidden="true">
        {LOGOS[logo].map(shape => [shape].flat()).map(([d, opacity]) => <path key={d} d={d} opacity={opacity} />)}
      </svg>
    );
  }
  if (connection.route === 'local') return <HardDrive className="logo" size={size} aria-hidden="true" />;
  const letter = (connection.name || '').trim().charAt(0).toUpperCase() || '?';
  return <span className="logo logo-letter" data-letter={letter} style={{ width: size, height: size }} aria-hidden="true" />;
}
