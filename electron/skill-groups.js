const { randomUUID } = require('node:crypto');

const curated = [
  { id: 'orin-build', title: 'Build and Ship', description: 'Plan changes, improve the code and prepare a release.',
    names: ['project-plan', 'api-design', 'code-review', 'test-plan', 'release-notes'] },
  { id: 'orin-design', title: 'Design Review', description: 'Review an interface for clarity, usability and accessibility.',
    names: ['interface-critique', 'accessibility-review', 'test-plan'] },
  { id: 'orin-research', title: 'Research and Writing', description: 'Review evidence, check data and make the results easier to use.',
    names: ['research-brief', 'data-quality-review', 'documentation-review'] }
].map(({ names, ...collection }) => ({
  ...collection, curated: true, members: names.map(name => ({ catalogId: 'orin:' + name }))
}));

function label(value) {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > 80) throw new Error('Enter a name up to 80 characters.');
  return value.trim();
}

function saveCollection(collections, change, known) {
  if (change.id && !collections.some(entry => entry.id === change.id)) throw new Error('This collection no longer exists.');
  if (!Array.isArray(change.members) || change.members.length > 100) throw new Error('Collections can hold up to 100 skills.');
  const seen = new Set();
  const members = [];
  for (const member of change.members) {
    const kind = member?.skillId ? 'skillId' : 'catalogId';
    const id = member?.[kind];
    if (typeof id !== 'string' || (!known[kind].has(id) &&
        !collections.find(entry => entry.id === change.id)?.members.some(ref => ref[kind] === id))) {
      throw new Error('A collection skill no longer exists.');
    }
    if (seen.has(kind + ':' + id)) continue;
    seen.add(kind + ':' + id);
    members.push({ [kind]: id });
  }
  const entry = { id: change.id || randomUUID(), title: label(change.title), members };
  return [...collections.filter(item => item.id !== entry.id), entry];
}

function saveVariants(groups, change, records) {
  if (change.id && !groups.some(group => group.id === change.id)) throw new Error('This variant group no longer exists.');
  if (!Array.isArray(change.members)) throw new Error('Choose two or more versions.');
  const members = [...new Set(change.members)];
  if (members.length < 2 || members.length > 20) throw new Error('Choose between two and twenty versions.');
  const alreadyGrouped = new Set(groups.filter(group => group.id !== change.id).flatMap(group => group.members));
  if (members.some(id => !records.has(id) || alreadyGrouped.has(id))) throw new Error('A skill is missing or already belongs to another variant group.');
  if (change.preferred && !members.includes(change.preferred)) throw new Error('Choose a preferred version from this group.');
  const group = { id: change.id || randomUUID(), title: label(change.title), members, preferred: change.preferred || null };
  return [...groups.filter(item => item.id !== group.id), group];
}

function portableVariant(groups, original, installed, records) {
  const prior = groups.find(group => group.members.includes(original.id));
  return saveVariants(groups, { id: prior?.id, title: prior?.title || original.name,
    members: [...(prior?.members || [original.id]), installed.id], preferred: prior?.preferred }, records);
}

function removeMember(groups, id) {
  return groups.map(group => ({
    ...group,
    members: group.members.filter(member => member !== id),
    preferred: group.preferred === id ? null : group.preferred
  })).filter(group => group.members.length > 1);
}

function specificity(record, target) {
  if (record.policy.models !== 'all') {
    if (record.policy.models.some(model => model.connectionId === target.connectionId && model.model && model.model === target.model)) return 3;
    return 2;
  }
  return Array.isArray(record.source?.compatibility) ? 1 : 0;
}

// Candidates have already passed workspace and model policy. Resolve one
// version before checking automatic activation so manual variants stay manual.
function pickVariants(candidates, groups, target) {
  const available = new Map(candidates.map(record => [record.id, record]));
  for (const group of groups) {
    const members = group.members.map(id => available.get(id)).filter(Boolean);
    if (!members.length) continue;
    const preferred = members.find(record => record.id === group.preferred);
    const winner = preferred || members.reduce((best, record) =>
      specificity(record, target) > specificity(best, target) ? record : best);
    for (const record of members) {
      if (record !== winner) available.delete(record.id);
    }
    available.set(winner.id, { ...winner, variantGroup: group.id, variantTitle: group.title });
  }
  return [...available.values()];
}

function collectionView(collections, records, listings) {
  const bySkill = new Map(records.map(record => [record.id, record]));
  const byCatalog = new Map(listings.map(item => [item.id, item]));
  const installed = new Map(records.filter(record => record.source?.catalogId).map(record => [record.source.catalogId, record]));
  return [...curated, ...collections].map(collection => ({
    ...collection,
    items: collection.members.map(ref => {
      const listing = byCatalog.get(ref.catalogId);
      const skill = bySkill.get(ref.skillId) || installed.get(ref.catalogId) ||
        (listing?.installed && records.find(record => record.name === listing.installed));
      return {
        ref,
        title: listing?.title || skill?.name || 'Unavailable skill',
        description: listing?.description || skill?.description || '',
        installation: skill?.id,
        ...(listing ? { catalog: { id: listing.id, version: listing.version } } : {})
      };
    })
  }));
}

module.exports = { collectionView, saveCollection, saveVariants, portableVariant, removeMember, pickVariants };
