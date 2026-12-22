const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

// Selection and the live state show as a background, never as a bar on one edge. A side bar on a rounded element
// draws as a crescent (the old active conversation row and the Market and Terminal buttons had one).
const css = fs.readFileSync(path.join(__dirname, '../renderer/styles.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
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
