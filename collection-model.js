// Old catalogs did not record the picker kind. Infer standalone ZIPs from
// their retained member provenance, rather than a folder's name alone.
export function sourceKind(root, entries) {
  if (root.kind) return root.kind;
  if (root.directory) return 'directory';
  const locations = entries.flatMap(entry => entry.locations.filter(location => location.sourceId === root.id));
  return locations.length && locations.every(location => location.archivePath === root.name) ? 'zip' : 'folder';
}

export function sourceSummaries(roots, entries, activeSourceId) {
  const summaries = new Map(roots.map(root => [root.id, {
    id: root.id, name: root.name, kind: sourceKind(root, entries),
    total: 0, available: 0, shared: 0, indexing: root.id === activeSourceId,
    permission: root.permission, connected: Boolean(root.connected), error: root.error || '',
  }]));
  for (const entry of entries) {
    const ids = new Set(entry.locations.map(location => location.sourceId));
    for (const id of ids) {
      const summary = summaries.get(id);
      if (!summary) continue;
      summary.total++;
      if (entry.locations.some(location => location.sourceId === id && location.available)) summary.available++;
      if (ids.size > 1) summary.shared++;
    }
  }
  return [...summaries.values()];
}

export function matchesSource(entry, sourceId) {
  return !sourceId || entry.locations.some(location => location.sourceId === sourceId);
}
