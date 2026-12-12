import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import { sourceKind, sourceSummaries, matchesSource } from '../collection-model.js';

const location = (sourceId, available = false, extra = {}) => ({ sourceId, sourceName: sourceId, path: 'Song.sndh', available, ...extra });

test('shared tracks count once per source and retain partial availability', () => {
  const roots = [{ id: 'folder', name: 'Collection', kind: 'folder' }, { id: 'zip', name: 'Music.zip', kind: 'zip' }];
  const entries = [
    { locations: [location('folder', true), location('folder', true, { path: 'Copy.sndh' }), location('zip')] },
    { locations: [location('zip')] },
  ];
  const [folder, zip] = sourceSummaries(roots, entries, 'folder');
  assert.deepEqual([folder.total, folder.available, folder.shared, folder.indexing], [1, 1, 1, true]);
  assert.deepEqual([zip.total, zip.available, zip.shared, zip.indexing], [2, 0, 1, false]);
  assert.equal(entries.filter(entry => matchesSource(entry, 'folder')).length, 1);
  assert.equal(entries.filter(entry => matchesSource(entry, 'zip')).length, 2);
  assert.equal(entries.filter(entry => matchesSource(entry, '')).length, 2);
});

test('legacy catalogs distinguish standalone ZIP from ZIPs inside folders', () => {
  const root = { id: 'old', name: 'Music.zip' };
  assert.equal(sourceKind(root, [{ locations: [location('old', false, { archivePath: 'Music.zip' })] }]), 'zip');
  assert.equal(sourceKind(root, [{ locations: [location('old', false, { archivePath: 'nested/Music.zip' })] }]), 'folder');
  assert.equal(sourceKind({ ...root, directory: {} }, []), 'directory');
  assert.equal(sourceKind({ ...root, kind: 'zip' }, []), 'zip');
});

test('worker restores existing IDs, combines source/search/sort, and paginates unique tracks', async () => {
  const entries = Array.from({ length: 105 }, (_, i) => ({
    id: i + 400, identity: `hash-${i}`, path: `Song${i}.sndh`, title: `Song ${i}`, author: 'Composer', year: '1990', subtuneCount: i + 1,
    locations: [location('folder'), ...(i % 2 === 0 ? [location('zip', false, { archivePath: 'Music.zip', path: `Music.zip :: Song${i}.sndh` })] : [])],
  }));
  const messages = [];
  let code = await readFile(new URL('../collection-worker.js', import.meta.url), 'utf8');
  code = code.replace(/^import .*;\n/gm, '').replaceAll('import.meta.url', "'http://localhost/'");
  const self = { postMessage: message => messages.push(structuredClone(message)) };
  vm.runInNewContext(code, { self, sourceKind, sourceSummaries, matchesSource, performance,
    loadCatalog: async () => ({ nextId: 505, roots: [{ id: 'folder', name: 'Loose' }, { id: 'zip', name: 'Music.zip' }], entries: structuredClone(entries) }),
    saveCatalog: async () => {}, Blob, setTimeout,
  });
  self.onmessage({ data: { type: 'restore' } });
  await new Promise(resolve => setImmediate(resolve));
  let view = messages.filter(message => message.type === 'view').at(-1);
  assert.equal(view.total, 105);
  assert.equal(view.disconnected, 105);
  assert.equal(view.sources[1].kind, 'zip');
  const query = { type: 'query', revision: 10, text: 'composer 1990', sort: 'subtuneCount', direction: 'desc', sourceId: 'zip', page: 0 };
  self.onmessage({ data: query });
  view = messages.at(-1);
  assert.equal(view.matched, 53);
  assert.equal(view.entries[0].id, 504);
  assert.equal(view.entries[0].locations.length, 2);
  assert.equal(view.entries[0].available, false);
  self.onmessage({ data: { ...query, sourceId: '', page: 1 } });
  view = messages.at(-1);
  assert.equal(view.entries.length, 5);
  assert.equal(view.page, 1);
  self.onmessage({ data: { ...query, sourceId: 'zip', page: 1, text: 'Song 104' } });
  view = messages.at(-1);
  assert.equal(view.entries.length, 1);
  assert.equal(view.page, 0);
  assert.equal(view.entries[0].id, 504);
  assert.equal(messages.some(message => message.type === 'catalog-error'), false);
});

test('targeted reconnect checks only its directory and keeps another valid source playable', async () => {
  const { webcrypto } = await import('node:crypto');
  const bytes = new TextEncoder().encode('saved song bytes');
  const identity = Buffer.from(await webcrypto.subtle.digest('SHA-256', bytes)).toString('hex');
  let permissionA = 'granted', permissionB = 'denied';
  const checks = { a: 0, b: 0 };
  const directory = id => ({
    queryPermission: async () => { checks[id]++; return id === 'a' ? permissionA : permissionB; },
    getFileHandle: async () => ({ kind: 'file', getFile: async () => new Blob([bytes]) }),
  });
  const saved = { nextId: 10, roots: [{ id: 'a', name: 'A', directory: directory('a') }, { id: 'b', name: 'B', directory: directory('b') }],
    entries: [{ id: 9, identity, path: 'Song.sndh', title: 'Song', author: '', year: '', subtuneCount: 1, locations: [location('a'), location('b')] }] };
  const messages = [];
  const self = { postMessage: message => messages.push(structuredClone(message)) };
  const code = (await readFile(new URL('../collection-worker.js', import.meta.url), 'utf8')).replace(/^import .*;\n/gm, '').replaceAll('import.meta.url', "'http://localhost/'");
  vm.runInNewContext(code, { self, sourceKind, sourceSummaries, matchesSource, performance, Blob, setTimeout,
    URL, crypto: webcrypto, loadCatalog: async () => saved, saveCatalog: async () => {},
    fetch: async () => ({ ok: true, arrayBuffer: async () => new ArrayBuffer(1) }),
    createAtariAudio: async () => ({ HEAPU8: new Uint8Array(4096) }),
  });
  async function waitForView(predicate) {
    for (let i = 0; i < 100; i++) {
      const view = messages.filter(message => message.type === 'view').at(-1);
      if (view && predicate(view)) return view;
      await new Promise(resolve => setTimeout(resolve, 2));
    }
    assert.fail('Worker did not finish operation');
  }
  self.onmessage({ data: { type: 'restore' } });
  let view = await waitForView(view => !view.restoring && view.total === 1);
  assert.equal(view.entries[0].available, true);
  assert.equal(view.sources[1].available, 0);
  const previousB = checks.b;
  permissionB = 'granted';
  messages.length = 0;
  self.onmessage({ data: { type: 'reconnect', sourceId: 'a' } });
  view = await waitForView(view => !view.restoring);
  assert.equal(checks.b, previousB);
  assert.equal(view.sources[1].available, 0);
  assert.equal(view.disconnected, 0);
  assert.equal(view.entries[0].id, 9);
  permissionA = 'denied';
  messages.length = 0;
  self.onmessage({ data: { type: 'reconnect', sourceId: 'a' } });
  view = await waitForView(view => !view.restoring);
  assert.equal(view.entries[0].available, false);
  assert.equal(view.total, 1);
  assert.equal(messages.some(message => message.type === 'catalog-error'), false);
});
