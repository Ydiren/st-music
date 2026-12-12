import createAtariAudio from './generated/atari-audio.js';
import { archiveEntries, readArchiveEntry } from './zip-archive.js';
import { loadCatalog, saveCatalog } from './catalog-store.js';
import { sourceKind, sourceSummaries, matchesSource } from './collection-model.js';

const PAGE_SIZE = 100;
const entries = [];
const roots = [];
const identities = new Map();
// Runtime sources may contain Files; the persisted catalog never does.
const sources = new Map();
const supported = /\.(sndh|snd|ym)$/i;
const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
let engine;
let nextId = 0;
let scanned = 0;
let scanning = false;
let activeSourceId;
let restoring = false;
let failed = false;
let rootName = 'Saved library';
let lastPublish = 0;
let query = { revision: 0, text: '', sort: 'path', direction: 'asc', page: 0 };
let cachedView;
let operations = Promise.resolve();
let storageReadable = true;

function indexSearch(entry) {
  entry.search = [entry.title, entry.author, entry.year, entry.subtuneCount ?? '',
    ...entry.locations.map(location => `${location.sourceName}/${location.path}`)].join('\n').toLowerCase();
  cachedView = undefined;
}

function matchesAndSorts() {
  const key = JSON.stringify([query.text, query.sort, query.direction, query.sourceId, entries.length]);
  if (cachedView?.key === key) return cachedView.entries;
  const terms = query.text.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const matches = entries.filter(entry => matchesSource(entry, query.sourceId) && terms.every(term => entry.search.includes(term)));
  const field = query.sort;
  const direction = query.direction === 'desc' ? -1 : 1;
  matches.sort((a, b) => {
    const av = a[field];
    const bv = b[field];
    const aMissing = av === null || av === '';
    const bMissing = bv === null || bv === '';
    if (aMissing !== bMissing) return aMissing ? 1 : -1;
    const comparison = aMissing ? 0 : field === 'subtuneCount' ? av - bv : collator.compare(av, bv);
    return comparison * direction || collator.compare(a.path, b.path) || a.id - b.id;
  });
  cachedView = { key, entries: matches };
  return matches;
}

function publish() {
  const matches = matchesAndSorts();
  const page = Math.min(query.page, Math.max(0, Math.ceil(matches.length / PAGE_SIZE) - 1));
  const start = page * PAGE_SIZE;
  self.postMessage({
    type: 'view', revision: query.revision, page, root: rootName, restoring,
    sources: sourceSummaries(roots, entries, activeSourceId),
    total: entries.length, matched: matches.length, scanned, scanning, failed,
    unavailable: entries.filter(entry => entry.metadataError).length,
    disconnected: entries.filter(entry => !entry.locations.some(location => location.available)).length,
    entries: matches.slice(start, start + PAGE_SIZE).map(({ search, ...entry }) => ({
      ...entry, available: entry.locations.some(location => location.available),
    })),
  });
  lastPublish = performance.now();
}

async function initializeEngine() {
  if (engine) return;
  const response = await fetch(new URL('./generated/atari-audio.wasm', import.meta.url));
  if (!response.ok) throw new Error(`Could not load the metadata engine (${response.status}). Run npm run build first.`);
  engine = await createAtariAudio({ wasmBinary: await response.arrayBuffer() });
}

async function getFile(source) {
  return source.kind === 'file' ? source.getFile() : source;
}

async function sourceBytes(source) {
  if (source.zipEntry) return readArchiveEntry(source.zipEntry, engine.HEAPU8.byteLength);
  if (source.archive) {
    let memberIndex = 0;
    for await (const entry of archiveEntries(await getFile(source.archive))) {
      if (memberIndex++ === source.memberIndex && !entry.directory && entry.filename === source.memberPath) {
        return readArchiveEntry(entry, engine.HEAPU8.byteLength);
      }
    }
    throw new Error('The ZIP member is no longer available.');
  }
  return new Uint8Array(await (await getFile(source)).arrayBuffer());
}

async function contentId(bytes) {
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
}

function metadata(bytes) {
  const pointer = engine._malloc(bytes.length);
  if (!pointer) throw new Error('Not enough engine memory to inspect this file.');
  try {
    engine.HEAPU8.set(bytes, pointer);
    if (!engine._inspect_song(pointer, bytes.length, 48000)) throw new Error('Metadata unavailable: unrecognized music data.');
    return {
      title: engine.UTF8ToString(engine._song_title()).trim(),
      author: engine.UTF8ToString(engine._song_author()).trim(),
      year: engine.UTF8ToString(engine._song_year()).trim(),
      subtuneCount: engine._subtune_count() || null,
    };
  } finally {
    engine._unload_song();
    engine._free(pointer);
  }
}

function sameLocation(a, b) {
  return a.sourceId === b.sourceId && a.path === b.path && a.memberIndex === b.memberIndex;
}

async function discover(root, path, source, provenance = {}) {
  scanned++;
  if (!provenance.archivePath && /\.zip$/i.test(path)) {
    try {
      let memberIndex = 0;
      for await (const entry of archiveEntries(await getFile(source))) {
        if (!entry.directory && supported.test(entry.filename)) {
          await discover(root, `${path} :: ${entry.filename}`, {
            zipEntry: entry, archive: source, memberPath: entry.filename, memberIndex,
          }, { archivePath: path, memberPath: entry.filename, memberIndex });
        }
        memberIndex++;
      }
    } catch (error) {
      root.error = `Could not read ZIP ${path}: ${error.message}`;
      self.postMessage({ type: 'archive-error', path, error: error.message });
    }
  }
  if (supported.test(path)) {
    let bytes;
    let identity;
    let metadataError = '';
    try {
      bytes = await sourceBytes(source);
      identity = await contentId(bytes);
    } catch (error) {
      metadataError = error.message;
    }
    const location = { sourceId: root.id, sourceName: root.name, path, ...provenance, available: Boolean(bytes) };
    let entry = identities.get(identity);
    // An unreadable location retains its catalog row instead of accumulating
    // another unknown-content row on each reselection.
    if (!entry && !identity) entry = entries.find(candidate => !candidate.identity && candidate.locations.some(old => sameLocation(old, location)));
    if (!entry) {
      let info;
      try {
        if (!bytes) throw new Error(metadataError);
        info = metadata(bytes);
      } catch (error) {
        info = { title: '', author: '', year: '', subtuneCount: null };
        metadataError = error.message;
      }
      entry = { id: nextId++, identity, path, ...info, metadataError, locations: [] };
      entries.push(entry);
      if (identity) identities.set(identity, entry);
    }
    let retained = entry.locations.find(old => sameLocation(old, location));
    if (retained) Object.assign(retained, location);
    else entry.locations.push(retained = location);
    const playbackSource = source.zipEntry
      ? { archive: source.archive, memberPath: source.memberPath, memberIndex: source.memberIndex } : source;
    if (bytes) sources.set(retained, playbackSource);
    indexSearch(entry);
  }
  if (performance.now() - lastPublish >= 100) publish();
  if (scanned % 100 === 0) await new Promise(resolve => setTimeout(resolve, 0));
}

async function scanDirectory(root, directory) {
  const pending = [{ directory, prefix: '' }];
  while (pending.length) {
    const { directory, prefix } = pending.pop();
    for await (const [name, handle] of directory.entries()) {
      const path = prefix + name;
      if (handle.kind === 'directory') pending.push({ directory: handle, prefix: path + '/' });
      else if (handle.kind === 'file') await discover(root, path, handle);
    }
  }
}

async function persist() {
  if (!storageReadable) {
    self.postMessage({ type: 'catalog-error', error: 'Changes were not saved because the existing catalog could not be read. Reload to retry storage access.' });
    return;
  }
  try {
    // Explicit whitelist: never structured-clone a runtime File/Blob or bytes.
    await saveCatalog({ nextId, roots: roots.map(root => ({ id: root.id, name: root.name, directory: root.directory, kind: sourceKind(root, entries) })),
      entries: entries.map(({ search, ...entry }) => ({ ...entry,
        locations: entry.locations.map(({ available, ...location }) => location),
      })),
    });
  } catch (error) {
    self.postMessage({ type: 'catalog-error', error: `Catalog changes could not be saved: ${error.message}` });
  }
}

async function fileAt(directory, path) {
  const parts = path.split('/');
  const name = parts.pop();
  for (const part of parts) directory = await directory.getDirectoryHandle(part);
  return directory.getFileHandle(name);
}

async function reconnect(sourceId) {
  restoring = true;
  rootName = 'Saved library';
  for (const entry of entries) for (const location of entry.locations) {
    // Selection-based Files remain usable in this visit, but never across reload.
    location.available = sources.has(location);
  }
  publish();
  try {
    if (!roots.some(root => root.directory)) return;
    await initializeEngine();
    for (const root of roots) {
      if (!root.directory || (sourceId && root.id !== sourceId)) continue;
      root.error = '';
      let permitted = false;
      try { permitted = await root.directory.queryPermission({ mode: 'read' }) === 'granted'; } catch { /* Unsupported handles require reselection. */ }
      root.permission = permitted ? 'granted' : 'prompt';
      root.connected = permitted;
      for (const entry of entries) for (const location of entry.locations) {
        if (location.sourceId !== root.id) continue;
        const current = sources.get(location);
        // Explicitly reselected Files do not depend on a saved handle's permission.
        if (current && (current.archive || current) instanceof Blob) continue;
        sources.delete(location);
        location.available = false;
        if (permitted) {
          try {
            const handle = await fileAt(root.directory, location.archivePath || location.path);
            const source = location.archivePath ? {
              archive: handle, memberPath: location.memberPath, memberIndex: location.memberIndex,
            } : handle;
            const bytes = await sourceBytes(source);
            if (entry.identity && await contentId(bytes) !== entry.identity) throw new Error('Content changed.');
            sources.set(location, source);
            location.available = true;
          } catch { /* Keep catalog metadata visible without presenting it as playable. */ }
        }
        if (performance.now() - lastPublish >= 100) publish();
      }
    }
  } finally {
    restoring = false;
    publish();
  }
}

async function restore() {
  restoring = true;
  publish();
  try {
    let saved;
    try { saved = await loadCatalog(); } catch (error) {
      storageReadable = false;
      throw new Error(`Could not restore the saved catalog; existing storage will not be overwritten: ${error.message}`);
    }
    if (saved) {
      roots.push(...saved.roots);
      nextId = saved.nextId;
      for (const entry of saved.entries) {
        for (const location of entry.locations) location.available = false;
        entries.push(entry);
        if (entry.identity) identities.set(entry.identity, entry);
        indexSearch(entry);
      }
      for (const root of roots) root.kind = sourceKind(root, entries);
    }
    await reconnect();
  } catch (error) {
    self.postMessage({ type: 'catalog-error', error: error.message });
  } finally {
    restoring = false;
    publish();
  }
}

async function findRoot(data) {
  if (data.sourceId) {
    const retained = roots.find(root => root.id === data.sourceId);
    if (retained) {
      if (data.directory) {
        retained.directory = data.directory;
        retained.kind = 'directory';
      }
      return retained;
    }
  }
  if (data.directory) {
    for (const root of roots) {
      if (root.directory && await root.directory.isSameEntry(data.directory)) return root;
    }
  }
  let root = roots.find(root => root.name === data.root && (!root.directory || !data.directory)
    && (data.kind === 'zip' ? sourceKind(root, entries) === 'zip' : sourceKind(root, entries) !== 'zip'));
  if (!root) {
    root = { id: crypto.randomUUID(), name: data.root, kind: data.kind };
    roots.push(root);
  }
  if (data.directory) root.directory = data.directory;
  root.kind = root.directory ? 'directory' : data.kind || sourceKind(root, entries);
  return root;
}

async function scan(data) {
  scanning = true;
  scanned = 0;
  failed = false;
  rootName = data.root;
  publish();
  try {
    const root = await findRoot(data);
    activeSourceId = root.id;
    root.error = '';
    root.connected = true;
    publish();
    await initializeEngine();
    for (const entry of entries) for (const location of entry.locations) {
      if (location.sourceId === root.id) {
        location.available = false;
        sources.delete(location);
      }
    }
    if (data.directory) await scanDirectory(root, data.directory);
    else for (const { file, path: relative } of data.files) {
      const path = relative.includes('/') ? relative.slice(relative.indexOf('/') + 1) : relative;
      await discover(root, path, file);
    }
  } catch (error) {
    failed = true;
    const active = roots.find(root => root.id === activeSourceId);
    if (active) active.error = error.message;
    self.postMessage({ type: 'scan-error', error: error.message });
  } finally {
    await persist();
    scanning = false;
    activeSourceId = undefined;
    publish();
  }
}

async function read(data) {
  try {
    const entry = entries.find(entry => entry.id === data.id);
    if (!entry) throw new Error('This catalog entry is no longer available.');
    const errors = [];
    let buffer;
    for (const location of entry.locations) {
      const source = sources.get(location);
      if (!source) { errors.push(`${location.path}: reselect or reconnect this source.`); continue; }
      try {
        const bytes = await sourceBytes(source);
        if (entry.identity && await contentId(bytes) !== entry.identity) throw new Error('Contents changed since indexing. Reselect the source.');
        buffer = bytes.buffer;
        break;
      } catch (error) {
        location.available = false;
        sources.delete(location);
        errors.push(`${location.path}: ${error.message}`);
      }
    }
    if (!buffer) throw new Error(`No source could be loaded:\n${errors.join('\n')}`);
    self.postMessage({ type: 'read', request: data.request, buffer }, [buffer]);
  } catch (error) {
    self.postMessage({ type: 'read', request: data.request, error: error.message });
  } finally {
    publish();
  }
}

self.onmessage = ({ data }) => {
  if (data.type === 'query') {
    query = { revision: data.revision, text: data.text, sort: data.sort, direction: data.direction, page: data.page, sourceId: data.sourceId };
    publish();
  } else if (data.type === 'read') {
    void read(data);
  } else if (['restore', 'scan', 'reconnect'].includes(data.type)) {
    operations = operations.then(() => data.type === 'restore' ? restore() : data.type === 'scan' ? scan(data) : reconnect(data.sourceId))
      .catch(error => self.postMessage({ type: 'catalog-error', error: error.message }));
  }
};
