const fs = require('node:fs/promises');
const path = require('node:path');

const signals = [
  ['Development', ['package.json', 'deno.json', 'Cargo.toml', 'go.mod', 'pyproject.toml', 'Gemfile', 'pom.xml', 'build.gradle', 'Makefile']],
  ['Design', ['index.html', 'vite.config.js', 'vite.config.ts', 'vite.config.mjs', 'next.config.js', 'next.config.mjs', 'storybook', '.storybook', 'figma']],
  ['Testing', ['test', 'tests', '__tests__', 'playwright.config.ts', 'vitest.config.ts', 'pytest.ini']],
  ['Writing', ['docs', 'README.md', 'CHANGELOG.md', 'mkdocs.yml']],
  ['Research', ['references', 'bibliography.bib', 'papers', 'research']],
  ['Data', ['data', 'datasets', 'notebooks', 'analysis']]
];

async function workspaceSignals(workspace) {
  if (!workspace?.path || workspace.kind !== 'code') return [];
  // Look at known root paths only. The files are never opened and no inventory
  // is sent to the catalog publisher or model.
  const matches = await Promise.all(signals.map(async ([category, paths]) => {
    const matches = await Promise.all(paths.map(async name => {
      try {
        const entry = await fs.lstat(path.join(workspace.path, name));
        return (entry.isFile() || entry.isDirectory()) ? name : null;
      } catch { return null; }
    }));
    return { category, files: matches.filter(Boolean) };
  }));
  return matches.filter(match => match.files.length);
}

const DESCRIPTION_SHORT = 200;
const entry = (skill, short) => {
  const description = skill.description || '';
  const text = short && description.length > DESCRIPTION_SHORT ? description.slice(0, DESCRIPTION_SHORT - 1) + '…' : description;
  return `<skill name="${skill.name}">${text.replace(/</g, '&lt;')}</skill>`;
};

function catalogPlan(list, window = 0) {
  const budget = window ? Math.max(2000, Math.round(window * 0.08)) : 8000;
  const long = list.map(skill => entry(skill, false));
  const fullLength = long.reduce((sum, line) => sum + line.length + 1, 0);
  const shortened = fullLength > budget;
  const lines = shortened ? list.map(skill => entry(skill, true)) : long;
  let chars = lines.reduce((sum, line) => sum + line.length + 1, 0);
  const skipped = new Set();
  if (chars > budget) {
    const order = list.map((skill, index) => ({ index, usage: skill.usage || 0 }))
      .sort((a, b) => a.usage - b.usage || b.index - a.index);
    for (const { index } of order) {
      if (chars <= budget) break;
      skipped.add(index);
      chars -= lines[index].length + 1;
    }
  }
  return {
    budget, chars, fullLength, shortened, window,
    entries: lines.filter((_, index) => !skipped.has(index)),
    dropped: [...skipped].map(index => list[index].name),
    compacted: list.filter((_, index) => !skipped.has(index) && lines[index] !== long[index]).map(skill => skill.name)
  };
}

module.exports = { catalogPlan, workspaceSignals };
