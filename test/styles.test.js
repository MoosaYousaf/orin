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
