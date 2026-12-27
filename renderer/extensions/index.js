// Main can select bundled pages by id only. Never import a path from IPC.
export async function settingsPages(ids, load = () => import('./community.js')) {
  if (!ids?.length) return [];
  try {
    const { pages } = await load();
    const seen = new Set();
    return pages.filter(page => ids.includes(page.id)).map(({ id, label, icon, Component }) => {
      if (seen.has(id) || typeof label !== 'string' || !label.trim() || !icon || typeof Component !== 'function') {
        throw new Error('Invalid extension page.');
      }
      seen.add(id);
      return { id: 'extension:' + id, label, icon, Component };
    });
  } catch {
    console.warn('Additional settings are unavailable.');
    return [];
  }
}
