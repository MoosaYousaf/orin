const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

// Selection and the live state show as a background, never as a bar on one edge. A side bar on a rounded element
// draws as a crescent (the old active conversation row and the Market and Terminal buttons had one).
const root = path.join(__dirname, '../renderer');
const sheets = fs.readdirSync(root, { recursive: true }).filter(name => name.endsWith('.css')).sort((a, b) => (b === 'styles.css') - (a === 'styles.css'));
const css = sheets.map(name => fs.readFileSync(path.join(root, name), 'utf8')).join('\n').replace(/\/\*[\s\S]*?\*\//g, '');
const rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(([, selector, body]) => ({ selector: selector.trim(), body }));
const STATE = /\.(active|on|selected|current|open|live|checked)\b|\[aria-(current|selected|pressed|checked|expanded)/;

test('styles: no inset shadow draws a bar on a left or right edge', () => {
  const bad = rules.filter(r => [...r.body.matchAll(/box-shadow\s*:([^;]+)/g)].some(([, value]) =>
    value.split(/,(?![^(]*\))/).some(shadow => /\binset\b/.test(shadow) && Number.parseFloat(shadow.replace(/\binset\b/, '').trim()) !== 0)));
  assert.deepEqual(bad.map(r => r.selector), []);
});

test('styles: selected and active states use no side border or edge pseudo-element bar', () => {
  const bad = rules.filter(r => STATE.test(r.selector) && (/border-(left|right|inline-start|inline-end)\s*:/.test(r.body)
    || (/::?(before|after)/.test(r.selector) && /(^|;)\s*(left|right)\s*:\s*0/.test(r.body) && /width\s*:\s*[1-4]px/.test(r.body))));
  assert.deepEqual(bad.map(r => r.selector), []);
});

test('styles: a focus ring never changes the shape of the element it marks', () => {
  // A pseudo-element (a tooltip bubble) has its own shape; only the focused element itself counts.
  const bad = rules.filter(r => r.selector.split(',').some(part => /:focus(-visible|-within)?\b/.test(part) && !/::?(before|after)/.test(part)) && /(^|;)\s*border-radius\s*:/.test(r.body));
  assert.deepEqual(bad.map(r => r.selector), []);
});

// One ring for the whole app, for keyboard use. Chromium matches :focus-visible on a text field also after a mouse
// click, so a text field shows its caret and no ring. A component adds no focus border, ring, or glow of its own.
const FOCUS = [':focus-visible, .thread-row:has(> .thread-title:focus-visible)', ':is(.btn.primary, .send, a):focus-visible', ':is(input:not([type="checkbox"], [type="radio"], [type="range"]), textarea, dialog, [tabindex="-1"], .thread-title):focus-visible'];
const focusLooks = list => list.filter(r => /:focus(-visible|-within)?\b/.test(r.selector) && !/::?(before|after)/.test(r.selector)
  && /(^|;)\s*(outline|border|box-shadow)[\w-]*\s*:/.test(r.body) || /(^|;)\s*outline\s*:\s*(0|none)\b/.test(r.body)).map(r => r.selector);
test('styles: one focus ring for the whole app, and none on a text field', () => {
  assert.deepEqual(focusLooks([{ selector: '.box:focus-within', body: ' border-color: red; ' }, { selector: '.box input', body: ' outline: 0; ' }, { selector: '.row:focus-visible', body: ' background: red; ' }]), ['.box:focus-within', '.box input']);
  assert.deepEqual(focusLooks(rules), FOCUS);
});

// A halo is the live state (a running conversation, the microphone). Hover and selection are a background.
test('styles: only the live state draws a halo', () => {
  const halo = r => [...r.body.matchAll(/box-shadow\s*:([^;]+)/g)].some(([, value]) => /(^|,|inset)\s*0 0 0 (?!1px (rgba|var\(--border))/.test(value));
  assert.equal(halo({ body: ' box-shadow: var(--shadow), 0 0 0 4px red; ' }), true);
  assert.deepEqual(rules.filter(halo).map(r => r.selector).filter(selector => !/^(\.dot-live|\.icon-btn\.mic\.live|0%, 100%|50%)$/.test(selector)), []);
});

test('styles: the time field shows no native clock popup', () => {
  assert.ok(rules.some(r => r.selector === 'input::-webkit-calendar-picker-indicator' && /display:\s*none/.test(r.body)));
});

test('styles: focus mode draws no bullet before replies, tools, or thinking', () => {
  const bad = rules.filter(r => r.selector.includes('.app.focus') && /::?before/.test(r.selector) && /content\s*:\s*'●'/.test(r.body));
  assert.deepEqual(bad.map(r => r.selector), []);
});

test('styles: focus mode replies start at the left edge', () => {
  const bad = rules.filter(r => r.selector.split(',').some(s => s.trim() === '.app.focus .msg.assistant') && /padding-left/.test(r.body));
  assert.deepEqual(bad.map(r => r.selector), []);
});

// WCAG 2.2 AA: 4.5:1 for text and 3:1 for the border that shows where a field is, on each surface that carries them.
// Hover and selection are translucent layers, so the test mixes them over the surface first.
const block = css.split('@media (prefers-color-scheme: dark)');
const tokens = text => Object.fromEntries([...text.slice(text.indexOf(':root')).split('}')[0].matchAll(/--([\w-]+)\s*:\s*([^;]+);/g)].map(([, name, value]) => [name, value.trim()]));
const light = tokens(block[0]), dark = { ...light, ...tokens(block[1]) };
const rgba = value => (value.startsWith('#') ? [1, 3, 5].map(i => Number.parseInt(value.slice(i, i + 2), 16)) : value.match(/[\d.]+/g).map(Number));
const over = (top, base) => { const [r, g, b, a = 1] = rgba(top); return [r, g, b].map((v, i) => v * a + base[i] * (1 - a)); };
const luminance = color => { const [r, g, b] = color.map(v => (v / 255 <= .04045 ? v / 255 / 12.92 : ((v / 255 + .055) / 1.055) ** 2.4)); return .2126 * r + .7152 * g + .0722 * b; };
const contrast = (a, b) => { const [x, y] = [luminance(a), luminance(b)]; return (Math.max(x, y) + .05) / (Math.min(x, y) + .05); };

for (const [theme, t] of Object.entries({ light, dark })) test(`styles: ${theme} text and field borders have enough contrast`, () => {
  const plain = ['bg', 'sidebar', 'surface', 'raised', 'user', 'code'].map(name => [name, rgba(t[name])]);
  const layered = ['bg', 'raised'].flatMap(name => ['hover', 'selected'].map(layer => [`${layer} on ${name}`, over(t[layer], rgba(t[name]))]));
  const low = [];
  const check = (name, color, surfaces, least) => { for (const [where, surface] of surfaces) { const ratio = contrast(color, surface); if (ratio < least) low.push(`${name} on ${where}: ${ratio.toFixed(2)}`); } };
  for (const name of ['text', 'text-2', 'text-3', 'danger', 'success', 'warning']) check(name, rgba(t[name]), [...plain, ...layered], 4.5);
  check('danger', rgba(t.danger), [['its own tint', over(`rgba(${rgba(t.danger)}, .08)`, rgba(t.bg))]], 4.5);
  check('on-accent', rgba(t['on-accent']), [['accent', rgba(t.accent)], ['accent-hover', rgba(t['accent-hover'])]], 4.5);
  check('white', [255, 255, 255], [['danger-fill', rgba(t['danger-fill'])]], 4.5);
  for (const name of ['field', 'accent']) check(name, rgba(t[name]), plain.filter(([where]) => ['bg', 'surface', 'raised'].includes(where)), 3);
  assert.deepEqual(low, []);
});

// The model picker is translucent, so its text and logos must also be readable over pure black and pure white content.
const LOGO = /^\.logo-[\w, .-]+$/;
for (const [theme, t] of Object.entries({ light, dark })) test(`styles: ${theme} text and provider logos have enough contrast on the glass panel`, () => {
  const surfaces = [];
  for (const behind of ['#000000', '#ffffff']) for (const end of ['glass-top', 'glass-bottom']) {
    const panel = over(t[end], rgba(behind)), where = `${end} over ${behind}`;
    surfaces.push([where, panel], [`hover on ${where}`, over(t['glass-hover'], panel)]);
  }
  const low = [];
  const check = (name, color, least) => { for (const [where, surface] of surfaces) { const ratio = contrast(rgba(color), surface); if (ratio < least) low.push(`${name} on ${where}: ${ratio.toFixed(2)}`); } };
  check('glass-text', t['glass-text'], 4.5);
  check('glass-text-2', t['glass-text-2'], 4.5);
  check('glass-danger', t['glass-danger'], 4.5);
  const logos = rules.filter(r => LOGO.test(r.selector) && r.body.includes('light-dark('));
  assert.ok(logos.length >= 5);
  for (const r of logos) check(r.selector, r.body.match(/light-dark\((#\w{6}), (#\w{6})\)/)[theme === 'light' ? 1 : 2], 3);
  assert.deepEqual(low, []);
});

// A later rule with its own background would hide the glass, and the text colors inside are chosen for glass.
test('styles: a frosted panel has no other background', () => {
  const glass = rules.find(r => /var\(--glass-top\)/.test(r.body)), names = glass.selector.match(/\.[\w-]+/g);
  assert.ok(names.includes('.menu'));
  const bad = rules.filter(r => r.selector !== glass.selector && names.some(name => r.selector.split(',').some(s => s.trim() === name)) && /(^|;)\s*background/.test(r.body));
  assert.deepEqual(bad.map(r => r.selector), []);
});

// The user asked for the highlight of the top bar buttons on everything in the side panel that takes a click.
test('styles: each control of the side panel has the hover highlight', () => {
  const controls = ['.segmented button', '.side-action', '.side-search', '.ws-head', '.thread-row', '.ws-more', '.foot-btn'];
  const plain = controls.filter(name => !rules.some(r => r.selector.startsWith(name + ':') && r.selector.includes(':hover') && /background: var\(--hover\)/.test(r.body)));
  assert.deepEqual(plain, [], 'Give it a :hover rule with background: var(--hover), as .icon-btn has.');
});

// The user removed the mauve wash. Pages and floating panels are plain slate: no color glow, and no red-leaning glass.
test('styles: no mauve on pages or floating panels', () => {
  const fix = 'Use the plain slate tokens: no radial gradient, and glass colors with blue at least as strong as red.';
  assert.deepEqual(rules.filter(r => /radial-gradient/.test(r.body)).map(r => r.selector), [], fix);
  const warm = [light, dark].flatMap(t => ['glass-top', 'glass-bottom'].filter(name => { const [r, , b] = rgba(t[name]); return r > b; }).map(name => `${name}: ${t[name]}`));
  assert.deepEqual(warm, [], fix);
  const surfaces = ['bg', 'sidebar', 'surface', 'raised', 'border', 'border-strong', 'field', 'hover', 'selected', 'user', 'code', 'accent', 'accent-hover', 'accent-soft'];
  const mauve = [light, dark].flatMap(t => surfaces.filter(name => { const [r, g] = rgba(t[name]); return g < r; }).map(name => `${name}: ${t[name]}`));
  assert.deepEqual(mauve, [], 'A surface with less green than red looks mauve. Use a slate value with green at least as strong as red.');
});

test('styles: the small mark has the same letters as the app icon', () => {
  const { plainMark } = require('../scripts/crayon-mark.cjs');
  const mark = fs.readFileSync(path.join(__dirname, '../renderer/components/Mark.jsx'), 'utf8');
  assert.ok(mark.includes(plainMark().match(/ d="([^"]+)"/)[1]), 'Copy the path that plainMark() in scripts/crayon-mark.cjs gives into Mark.jsx, and run npm run icons.');
});

test('styles: selected agent rows keep text legible in both themes', () => {
  const selected = rules.find(r => r.selector === '.ag-entry.on');
  const mix = selected?.body.match(/color-mix\(in srgb, var\(--sidebar\), var\(--text\) (\d+)%\)/);
  assert.ok(mix, 'Use the sidebar and text tokens for the dark selected Agents row.');
  const textWeight = Number(mix[1]) / 100;
  for (const [theme, t] of Object.entries({ light, dark })) {
    const background = over(theme === 'dark' ? `rgba(${rgba(t.text)}, ${textWeight})` : t.selected, rgba(t.sidebar));
    for (const token of ['text', 'text-2', 'warning', 'accent']) {
      const ratio = contrast(rgba(t[token]), background);
      assert.ok(ratio >= 4.5, `${theme} ${token} on selected Agents row is ${ratio.toFixed(2)}:1`);
    }
  }
});
