import { loadCatalog } from './catalog-store.js';
import { iconButton } from './icons.js';
import { showWorkspace } from './workspace.js';

const PAGE_SIZE = 100;

export class CollectionBrowser {
  constructor(onSelect) {
    this.onSelect = onSelect;
    this.entries = [];
    this.sources = [];
    this.sourceSignature = '';
    this.total = 0;
    this.matched = 0;
    this.page = 0;
    this.scanned = 0;
    this.unavailable = 0;
    this.scanning = false;
    this.restoring = true;
    this.disconnected = 0;
    this.root = 'Saved library';
    this.archiveErrors = [];
    this.waiting = false;
    this.busy = false;
    this.picking = false;
    this.sequence = 0;
    this.revision = 0;
    this.pending = new Map();
    this.renderedRows = '';
    this.elements = Object.fromEntries([
      'choose-folder', 'folder-files', 'zip-files', 'reconnect-folders', 'collection-status', 'collection-error',
      'collection-list', 'collection-results', 'collection-previous', 'collection-next', 'collection-page',
      'collection-search', 'collection-sort', 'collection-order', 'collection-empty',
      'collection-source', 'sources-list', 'sources-empty', 'collection-count',
      'collection-notice', 'collection-notice-text', 'sources-attention',
      'collection-browse', 'collection-first-use', 'collection-filter-summary',
    ].map(id => [id, document.getElementById(id)]));

    document.getElementById('choose-zip').addEventListener('click', () => this.pickFiles('zip'));
    document.getElementById('compatible-folder').addEventListener('click', () => this.pickFiles('folder'));
    document.getElementById('add-first-source').addEventListener('click', () => this.reviewSources());
    document.getElementById('review-sources').addEventListener('click', () => this.reviewSources());
    this.elements['sources-list'].addEventListener('click', event => {
      const button = event.target.closest('[data-source-action]');
      if (!button) return;
      const source = this.sources.find(source => source.id === button.dataset.sourceAction);
      if (source?.kind === 'directory' && button.dataset.reselect) void this.chooseFolder(source);
      else if (source?.kind === 'directory') void this.reconnectFolders(source.id);
      else if (source) this.pickFiles(source.kind, source);
    });
    this.elements['choose-folder'].addEventListener('click', () => this.chooseFolder());
    for (const id of ['folder-files', 'zip-files']) {
      this.elements[id].addEventListener('cancel', () => { this.reselectSource = undefined; });
    }
    this.elements['folder-files'].addEventListener('change', event => {
      const files = Array.from(event.target.files, file => ({
        file, path: file.webkitRelativePath || file.name,
      }));
      event.target.value = '';
      if (!files.length) return;
      const root = files[0].path.includes('/') ? files[0].path.split('/')[0] : 'Selected folder';
      this.start(root, { files, kind: 'folder' });
    });
    this.elements['zip-files'].addEventListener('change', event => {
      const files = Array.from(event.target.files);
      event.target.value = '';
      if (this.reselectSource && (files.length !== 1 || files[0].name !== this.reselectSource.name)) {
        this.showError(`Select only ${this.reselectSource.name} to reconnect this source.`);
        this.reselectSource = undefined;
        return;
      }
      for (const file of files) this.start(file.name, { files: [{ file, path: file.name }], kind: 'zip' });
    });
    this.elements['reconnect-folders'].addEventListener('click', () => this.reconnectFolders());
    this.elements['collection-search'].addEventListener('input', () => this.requestView(0));
    for (const id of ['collection-sort', 'collection-order', 'collection-source']) {
      this.elements[id].addEventListener('change', () => this.requestView(0));
    }
    this.elements['collection-previous'].addEventListener('click', () => this.requestView(this.page - 1));
    this.elements['collection-next'].addEventListener('click', () => this.requestView(this.page + 1));
    this.elements['collection-list'].addEventListener('click', event => {
      const button = event.target.closest('button[data-entry]');
      if (!button || button.disabled) return;
      const entry = this.entries.find(entry => entry.id === Number(button.dataset.entry));
      if (!entry) return;
      if (entry.available === false) { this.reviewSources(entry.locations[0]?.sourceId); return; }
      const worker = this.worker;
      void this.onSelect(entry.path, () => this.read(entry.id, worker));
    });
    this.initializeWorker();
    this.worker.postMessage({ type: 'restore' });
    this.requestView(0);
  }

  setBusy(busy) {
    if (this.busy === busy) return;
    this.busy = busy;
    this.updateControls();
  }

  updateControls() {
    const sourceBusy = this.busy || this.picking || this.scanning || this.restoring || !this.worker;
    for (const id of ['choose-folder', 'folder-files', 'zip-files', 'reconnect-folders', 'choose-zip', 'compatible-folder']) {
      document.getElementById(id).disabled = sourceBusy;
    }
    for (const button of this.elements['sources-list'].querySelectorAll('button')) button.disabled = sourceBusy;
    this.elements['reconnect-folders'].hidden = !this.sources.some(source => source.kind === 'directory');
    this.elements['collection-previous'].disabled = this.waiting || this.page === 0;
    this.elements['collection-next'].disabled = this.waiting || (this.page + 1) * PAGE_SIZE >= this.matched;
    this.elements['collection-list'].setAttribute('aria-busy', String(this.waiting));
    for (const button of this.elements['collection-list'].querySelectorAll('button')) {
      button.disabled = this.busy || this.waiting || !this.worker;
    }
  }

  showError(message = '') {
    this.elements['collection-error'].textContent = message;
    this.elements['collection-error'].hidden = !message;
  }

  pickFiles(kind, source) {
    this.reselectSource = source;
    this.elements[kind === 'zip' ? 'zip-files' : 'folder-files'].click();
  }

  reviewSources(sourceId) {
    showWorkspace('sources', true);
    for (const row of this.elements['sources-list'].children) row.classList.remove('source-highlight');
    const source = sourceId || this.sources.find(source => source.available < source.total || (!source.total && !source.connected) || source.error)?.id;
    const row = [...this.elements['sources-list'].children].find(row => row.dataset.source === source);
    if (row) {
      row.classList.add('source-highlight');
      row.querySelector('details').open = true;
      row.querySelector('summary').focus();
    }
  }

  async chooseFolder(source) {
    this.reselectSource = source;
    if (typeof window.showDirectoryPicker !== 'function') { this.pickFiles('folder', source); return; }
    if (this.busy || this.picking || this.scanning || this.restoring || !this.worker) return;
    this.picking = true;
    this.updateControls();
    try {
      const directory = await window.showDirectoryPicker({ mode: 'read' });
      this.start(directory.name, { directory });
    } catch (error) {
      if (error.name !== 'AbortError') this.showError(`${error.message} You can also use the folder selection below.`);
    } finally {
      this.picking = false;
      this.updateControls();
    }
  }

  async reconnectFolders(sourceId) {
    if (this.busy || this.picking || this.scanning || this.restoring || !this.worker) return;
    this.picking = true;
    this.updateControls();
    this.showError();
    try {
      const catalog = await loadCatalog();
      const directories = (catalog?.roots || []).filter(root => root.directory && (!sourceId || root.id === sourceId)).map(root => root.directory);
      await Promise.all(directories.map(async directory => {
        if (typeof directory.requestPermission === 'function') {
          const permission = await directory.requestPermission({ mode: 'read' });
          if (permission !== 'granted') this.showError('Folder access was not granted. Reconnect again or reselect the folder using Other options.');
        }
      }));
    } catch (error) {
      this.showError(`Could not reconnect folder access: ${error.message}`);
    } finally {
      this.restoring = true;
      this.worker?.postMessage({ type: 'reconnect', sourceId });
      this.picking = false;
      this.updateControls();
    }
  }

  start(root, source) {
    if (!this.worker) return;
    const expected = this.reselectSource;
    this.reselectSource = undefined;
    if (expected && expected.name !== root) {
      this.showError(`Select ${expected.name} to reconnect this source. To add another source, use Add folder or Add ZIP.`);
      return;
    }
    this.archiveErrors = [];
    this.root = root;
    this.scanning = true;
    this.failed = false;
    this.showError();
    this.worker.postMessage({ type: 'scan', root, sourceId: expected?.id, ...source });
    this.requestView(0);
  }

  initializeWorker() {
    const worker = new Worker(new URL('./collection-worker.js', import.meta.url), { type: 'module' });
    this.worker = worker;
    worker.onmessage = ({ data }) => {
      if (worker !== this.worker) return;
      if (data.type === 'view') {
        // A previous search or page response must never replace newer results.
        if (data.revision !== this.revision) return;
        this.waiting = false;
        this.entries = data.entries;
        this.sources = data.sources || [];
        this.total = data.total;
        this.matched = data.matched;
        this.page = data.page;
        this.scanned = data.scanned;
        this.unavailable = data.unavailable;
        this.root = data.root;
        this.restoring = data.restoring;
        this.disconnected = data.disconnected;
        this.scanning = data.scanning;
        this.failed = data.failed;
        this.scheduleRender();
      } else if (data.type === 'scan-error') {
        this.showError(`Could not finish indexing the source: ${data.error}`);
      } else if (data.type === 'catalog-error') {
        this.showError(`Could not restore or save the catalog: ${data.error}`);
      } else if (data.type === 'archive-error') {
        this.archiveErrors.push(`Could not index ZIP ${data.path}: ${data.error}`);
        this.showError(this.archiveErrors.join('\n'));
      } else if (data.type === 'read') {
        const request = this.pending.get(data.request);
        if (!request) return;
        this.pending.delete(data.request);
        if (data.error) request.reject(new Error(data.error));
        else request.resolve(data.buffer);
      }
    };
    worker.onerror = event => {
      if (worker !== this.worker) return;
      event.preventDefault();
      this.scanning = false;
      this.restoring = false;
      this.waiting = false;
      this.failed = true;
      const error = new Error(event.message || 'The collection worker stopped unexpectedly. Reload the page to restore your catalog.');
      this.showError(error.message);
      this.rejectReads(error);
      worker.terminate();
      this.worker = null;
      this.scheduleRender();
    };
  }

  requestView(page) {
    if (!this.worker) return;
    this.elements['collection-results'].scrollTop = 0;
    this.waiting = true;
    this.worker.postMessage({
      type: 'query', revision: ++this.revision, page,
      text: this.elements['collection-search'].value,
      sort: this.elements['collection-sort'].value,
      direction: this.elements['collection-order'].value,
      sourceId: this.elements['collection-source'].value,
    });
    this.render();
  }

  read(id, worker) {
    if (!worker || worker !== this.worker) return Promise.reject(new Error('Select a track from an available collection.'));
    return new Promise((resolve, reject) => {
      const request = ++this.sequence;
      this.pending.set(request, { resolve, reject });
      worker.postMessage({ type: 'read', id, request });
    });
  }

  rejectReads(error) {
    for (const request of this.pending.values()) request.reject(error);
    this.pending.clear();
  }

  scheduleRender() {
    if (this.renderScheduled) return;
    this.renderScheduled = true;
    requestAnimationFrame(() => {
      this.renderScheduled = false;
      this.render();
    });
  }

  render() {
    const status = this.restoring ? 'Restoring saved catalog…'
      : this.scanning ? `Indexing ${this.root}: ${this.scanned} files checked, ${this.total} unique tracks indexed; saving catalog locally…`
      : this.failed ? `${this.root}: indexing incomplete; ${this.total} unique tracks cataloged.`
      : this.total ? `${this.root}: ${this.total} unique tracks cataloged locally.`
      : 'Saved library is empty. Select a folder or ZIP to add music.';
    const metadata = this.unavailable ? ` Metadata unavailable for ${this.unavailable} file${this.unavailable === 1 ? '' : 's'}.` : '';
    const summary = `${this.restoring || this.scanning || this.failed ? status : ''}${metadata}`;
    const statusElement = this.elements['collection-status'];
    if (statusElement.textContent !== summary) statusElement.textContent = summary;
    const sourceSignature = JSON.stringify([this.sources, this.restoring]);
    if (sourceSignature !== this.sourceSignature) {
      const optionsSignature = JSON.stringify(this.sources.map(({ id, name }) => [id, name]));
      if (optionsSignature !== this.optionsSignature) {
        const selected = this.elements['collection-source'].value;
        const options = [new Option('All sources', ''), ...this.sources.map(source => new Option(source.name, source.id))];
        this.elements['collection-source'].replaceChildren(...options);
        this.elements['collection-source'].value = selected;
        this.optionsSignature = optionsSignature;
      }
      const fragment = document.createDocumentFragment();
      for (const source of this.sources) {
        const old = [...this.elements['sources-list'].children].find(row => row.dataset.source === source.id);
        const item = document.createElement('li');
        item.dataset.source = source.id;
        if (old?.classList.contains('source-highlight')) item.classList.add('source-highlight');
        const row = document.createElement('div');
        row.className = 'source-row';
        const info = document.createElement('div');
        info.className = 'source-info';
        const name = document.createElement('h3');
        name.textContent = source.name;
        const counts = document.createElement('p');
        counts.className = 'collection-track-metadata';
        counts.textContent = `${source.kind === 'zip' ? 'ZIP' : 'Folder'} · ${source.total} track${source.total === 1 ? '' : 's'}${source.shared ? ` · ${source.shared} shared` : ''}`;
        const state = document.createElement('p');
        state.className = 'source-state';
        const missing = source.available < source.total || (!source.total && !source.connected);
        state.textContent = source.indexing ? 'Indexing…' : this.restoring ? 'Checking access…'
          : source.error ? source.error : missing ? (source.permission === 'granted' ? 'Files missing or changed — reselect folder'
            : source.kind === 'directory' ? 'Needs access — reconnect or reselect' : 'Needs access — reselect this source')
          : source.kind === 'directory' ? 'Connected' : 'Connected for this visit';
        state.classList.toggle('attention', missing || Boolean(source.error));
        const details = document.createElement('details');
        details.open = old?.querySelector('details')?.open || false;
        const summary = document.createElement('summary');
        summary.textContent = 'Source details';
        const explanation = document.createElement('p');
        explanation.className = 'source-details';
        explanation.textContent = `${source.name} — ` + (source.kind === 'directory'
          ? 'Saved folder access. Reconnect to check permission and files. Use Reselect if files have moved or changed; matching content keeps its catalog identity.'
          : 'Selection lasts for this visit. Reselect this source after a reload; catalog metadata stays saved.');
        details.append(summary, explanation);
        info.append(name, counts, state, details);
        row.append(info);
        if (missing || source.error) {
          const action = document.createElement('button');
          action.dataset.sourceAction = source.id;
          iconButton(action, 'reconnect', `${source.kind === 'directory' ? 'Reconnect' : 'Reselect'} ${source.name}`);
          row.append(action);
          if (source.kind === 'directory') {
            const reselect = document.createElement('button');
            reselect.dataset.sourceAction = source.id;
            reselect.dataset.reselect = 'true';
            iconButton(reselect, 'folder', `Reselect ${source.name}`);
            row.append(reselect);
          }
        }
        item.append(row);
        fragment.append(item);
      }
      this.elements['sources-list'].replaceChildren(fragment);
      this.sourceSignature = sourceSignature;
    }
    const attention = this.sources.filter(source => source.available < source.total || (!source.total && !source.connected) || source.error).length;
    this.elements['sources-attention'].hidden = !attention;
    this.elements['sources-attention'].textContent = attention ? `· ${attention}` : '';
    this.elements['sources-attention'].setAttribute('aria-label', `${attention} source${attention === 1 ? ' needs' : 's need'} attention`);
    this.elements['sources-empty'].hidden = this.sources.length > 0 || this.restoring;
    this.elements['collection-notice'].hidden = !this.disconnected || this.restoring;
    this.elements['collection-notice-text'].textContent = `${this.disconnected} track${this.disconnected === 1 ? '' : 's'} unavailable. Review their sources to restore access.`;
    this.elements['collection-count'].textContent = `${this.total} track${this.total === 1 ? '' : 's'}`;
    const firstUse = !this.total && !this.scanning && !this.restoring && !this.failed;
    this.elements['collection-first-use'].hidden = !firstUse;
    this.elements['collection-browse'].hidden = firstUse;
    const filter = this.elements['collection-source'];
    this.elements['collection-filter-summary'].textContent = `Sort & filters${filter.value ? ` · ${filter.selectedOptions[0]?.textContent}` : ''}`;
    const signature = JSON.stringify(this.entries);
    if (signature !== this.renderedRows) {
      const fragment = document.createDocumentFragment();
      for (const entry of this.entries) {
        const item = document.createElement('li');
        const row = document.createElement('div');
        row.className = 'track-row';
        const info = document.createElement('div');
        info.className = 'track-info';
        const title = document.createElement('span');
        title.className = 'collection-track-title';
        title.textContent = entry.title || 'Unknown title';
        const credits = document.createElement('span');
        credits.className = 'collection-track-metadata';
        credits.textContent = `${entry.author || 'Unknown composer'} · ${entry.year || 'Unknown year'} · ${entry.subtuneCount ?? 'Unknown'} subtune${entry.subtuneCount === 1 ? '' : 's'}`;
        info.append(title, credits);
        if (entry.available === false || entry.metadataError) {
          const warning = document.createElement('span');
          warning.className = 'collection-track-warning';
          warning.textContent = entry.available === false ? 'Unavailable — review source access' : 'Metadata unavailable';
          info.append(warning);
        }
        const button = document.createElement('button');
        button.dataset.entry = String(entry.id);
        iconButton(button, entry.available === false ? 'alert' : 'load', `${entry.available === false ? 'Review sources for' : 'Load'} ${entry.title || entry.path}`);
        row.append(info, button);
        const details = document.createElement('details');
        const label = document.createElement('summary');
        label.textContent = `${entry.locations.length} source location${entry.locations.length === 1 ? '' : 's'}`;
        const path = document.createElement('p');
        path.className = 'collection-track-path';
        path.textContent = entry.locations.map(location => `${location.sourceName} — ${location.available ? 'Available' : 'Unavailable'}\n${location.path}`).join('\n');
        details.append(label, path);
        if (entry.metadataError) { const error = document.createElement('p'); error.className = 'collection-track-warning'; error.textContent = entry.metadataError; details.append(error); }
        item.append(row, details);
        fragment.append(item);
      }
      this.elements['collection-list'].replaceChildren(fragment);
      this.renderedRows = signature;
    }
    const start = this.page * PAGE_SIZE;
    this.elements['collection-page'].textContent = this.matched
      ? `${start + 1}–${start + this.entries.length} of ${this.matched} matches (${this.total} unique tracks)`
      : `0 matches (${this.total} unique tracks)`;
    this.elements['collection-empty'].hidden = firstUse || this.entries.length > 0 || this.waiting || this.restoring;
    this.elements['collection-results'].hidden = this.entries.length === 0;
    this.elements['collection-empty'].textContent = this.scanning
      ? 'No matches yet. Metadata indexing is still running.' : 'No matching music files.';
    this.updateControls();
  }
}
