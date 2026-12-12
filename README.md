# ST Music

A local-file Atari ST music player for the browser, using Arnaud Carré's
[AtariAudio](https://github.com/arnaud-carre/AtariAudio).

## Run

Requirements: Node.js 20+, Git, and Emscripten 7+ (`em++` on your PATH).
On macOS with Homebrew:

```sh
brew install node emscripten
npm ci
npm run build
npm start
```

Open http://127.0.0.1:5173. Use the music-note button in the empty collection
to try **Comic Bakery**, then press **Play**. It is also available under
**Sources → Other options**.
Alternatively, use the file icon in the header to open a local SNDH, SND, or YM file. Pause preserves the emulated
position; Stop resets the selected subtune. Volume changes affect output gain,
not the emulated chip registers. Playback never starts automatically.

The Subtune dropdown lists the songs reported by AtariAudio and marks the
file's default. Switching starts the chosen subtune at 0:00: playing continues,
paused stays paused, and stopped stays stopped. Stop keeps your selection.
For single-subtune files, the dropdown shows the sole entry and is disabled.

Try `sndh_lf/Mad_Max/Games/Wings_Of_Death.sndh` for nine selectable subtunes.

The reference button reads the existing file at
`sndh_lf/Mad_Max/Demos/Cuddly_Demos/Comic_Bakery.sndh`; the build does not copy or
bundle any music. The file picker also works without that reference collection.
Selected files are read in memory and are not uploaded or persisted.

Run `npm ci` to install the pinned ZIP reader from the lockfile. The first build
downloads the pinned AtariAudio revision into `vendor/AtariAudio`; later builds
reuse it and reject a different revision. Generated engine and ZIP assets,
including redistribution notices, live in `generated/`.
`EMXX` can specify a different compiler executable. `PORT` changes the local
server port.

If an older Node installation shadows Homebrew's, use
`export PATH="$(brew --prefix node)/bin:$PATH"` before running the commands.

## Browse a collection

The compact player stays above **Collection** and **Sources** tabs. Collection
opens by default. Switching tabs preserves the loaded track, playback, search,
filters, sorting, and current page. Arrow keys, Home, and End switch tabs;
Tab moves into the selected workspace. Icon buttons have accessible names and
hover tooltips, with visible keyboard focus. Volume and file details expand
under **Volume & track details**.

Search and tracks are the main Collection workspace. **Sort & filters** contains
sorting, order, and an optional **Source** filter (default: All sources). The
source filter combines with search; a track present in several sources matches
any of them and appears once. The collapsed summary names the active source.
Per-track source locations and metadata warnings expand on demand.

**Sources** lists folders and ZIPs, their track/shared counts, access state, and
source details. Add-folder and add-ZIP icons add sources. An unavailable-track
or collection-notice action opens Sources with the relevant source highlighted.
Reconnect a saved direct folder, or reselect a ZIP/compatible folder using its
row action. A direct folder can also be reselected if files have moved or
changed. The source attention count can remain visible even when every track
has another available location. No source is removed by these actions.

In **Sources**, use **Add folder** for direct read-only directory
access when the browser provides it. Alternatively use
**Other options → Select folder another way…**, which uses the browser's directory
file input and is also available when direct folder access is unsupported. **Add ZIP files** adds
archives directly. Selecting another source adds to or reconnects the existing
library; it does not replace the catalog.

The scanner discovers `.sndh`, `.snd`, and `.ym` files in subfolders and inside
`.zip` archives, ignoring extension case. SHA-256 of the complete file bytes
identifies duplicates across folders and archives: one library entry retains
every source location, available in its result’s source details. Different bytes
stay separate even when title, composer, and other metadata match. Each result shows
embedded title, composer, year, and subtune count. Archived locations show both
archive and full member paths. Missing metadata is shown as Unknown; unreadable
tracks remain listed with a warning and are not merged without a content hash.

Search is case-insensitive and requires every whitespace-separated word to
match somewhere in the title, composer, year, subtune count, or any source path.
Sort by the first discovered source path, title, composer, year, or subtune count,
in either direction. Counts and pagination refer to unique tracks, not locations.
Numeric portions sort naturally, missing values stay last in both directions,
and ties use source path. Changing search or sort returns to the first page.
Results update while indexing continues, with at most 100 matches per page.
Use a result’s load icon to load it into the existing transport, then press Play.
Browsing, searching, sorting, and indexing do not stop current playback;
explicitly loading a different track does.

Content hashing, metadata indexing, and queries run in a dedicated Web Worker,
separate from the UI thread and audio renderer. It reads one file at a time and
uses a separate AtariAudio instance to parse metadata without initializing or
executing the music's replay code. Duplicate content is inspected only once.
Temporary file bytes and parser data are released after inspection; only hashes,
metadata, and source references are retained.

Selecting a track tries its original locations in discovery order. Unreadable,
missing, or changed sources are skipped; playback uses the first source whose
bytes still match the indexed hash. If none is available, the error lists each
source failure. Reselect the folder to index changed content. ZIPs are read by
byte ranges, not buffered as whole archives; music members are extracted
individually for inspection. Selection reopens the archive and extracts the
member again. Compatible folder mode uses the browser-provided File snapshots;
direct directory access re-reads current files. Extracted bytes are discarded,
not cached or written into persistent storage. The app does not upload music.

Catalog metadata, content hashes, stable track IDs, and every source location
are saved in IndexedDB after indexing finishes. Supported directory handles are
saved too, without copying the music. Reload restores the catalog and checks
saved handles without opening a permission prompt. A track is available only
when at least one current source can be read and matches its indexed bytes.
Missing, changed, or unpermitted sources remain visible as unavailable, with
track loading unavailable when no source is accessible. Its review-source
action remains usable.

Use **Reconnect saved folders** to request read access to saved handles and
recheck files. If handles are unsupported or access cannot be restored, reselect
the original folder or ZIP. Compatible folder selections reconnect by folder
name and relative path; directly selected ZIPs reconnect by archive filename.
Content hashes preserve track identity even across different sources. Repeating
a selection does not add duplicate tracks or duplicate locations. Compatible
mode's File snapshots last only for the current visit and must be reselected
after reload. Previously cataloged versions of changed files remain unavailable
unless another matching source exists.

The catalog is local to the browser profile and site origin (including port).
Clearing site data removes it; private browsing and storage policies may limit
retention. Storage failures are reported rather than treated as successful
saves. Playlists, catalog export, and offline application loading are separate
features.

Nested ZIPs are not traversed. Password-protected members remain visible but
cannot be played. Corrupt archives report their source paths and do not stop
other files from being indexed; member CRC failures appear as metadata/playback
errors rather than feeding damaged bytes into AtariAudio. Extraction checks
declared and actual output size and rejects members larger than the fixed audio
engine memory capacity.

## Implementation

- `native/bridge.cpp`: small C interface around the AtariAudio renderer.
- `scripts/build.mjs`: pinned dependency acquisition and WebAssembly compilation.
- `audio-worklet.js`: owns the engine and renders signed 16-bit mono PCM at the
  AudioContext's actual sample rate, converting to browser floating-point audio.
  Its render path reuses the engine's output buffer and does not allocate sample
  arrays per block. Fixed 64 MiB WebAssembly memory avoids growth during rendering.
- `player.js`: transport commands, position reporting, and smoothed output gain.
- `app.js`, `index.html`, `style.css`: compact player, local loading, and workspace UI.
- `workspace.js`: accessible Collection/Sources tab switching without changing player or query state.
- `icons.js`: local SVG icons and accessible button labels.
- `collection-model.js`: legacy source-kind inference, source counts/availability, and source membership filtering.
- `collection.js`: folder selection, search/sort controls, paginated metadata
  results, inspectable source locations, and handoff to the transport. Stable
  entry IDs survive sorting and reload; query revisions reject stale responses.
- `collection-worker.js`: recursive discovery, SHA-256 content identity,
  catalog restoration/reconnection, AtariAudio metadata inspection, cached
  filtering/sorting, and verified multi-source playback reads. Only the current
  page is sent to the UI. Fallback relative paths are sent explicitly because
  nonstandard File properties are not a reliable structured-cloning contract.
- `catalog-store.js`: IndexedDB catalog snapshots and saved directory-handle
  lookup for explicit user-initiated permission requests. Runtime Files, Blobs,
  and extracted audio bytes are not stored.
- `zip-archive.js`: range-based ZIP enumeration and bounded, CRC-checked member
  extraction, using zip.js 2.24.0 inside the existing collection worker.
- `scripts/zip-assets.mjs`: copies the self-contained ZIP module and license
  notices into `generated/`; no CDN or nested ZIP workers are required.

For playback, WebAssembly bytes are fetched on the main thread and transferred
to the AudioWorklet for initialization; the worklet does not fetch resources.
The collection worker independently loads the same generated engine for
metadata inspection, with separate state and memory from the audio renderer.
Pause suspends the AudioContext after acknowledging the exact render position.
An explicit Play resumes it. Acknowledged Stop resets the engine before the UI
shows zero.

Use localhost or HTTPS: AudioWorklet requires a secure context. The development
server binds to loopback only and exposes files beneath this project directory;
it is not a production hosting configuration. For deployment, publish only app
files and `generated/`, including its third-party notices. Do not publish the
music collection without permission. Static hosting needs JavaScript and
`application/wasm` MIME types. No shared-memory/cross-origin-isolation headers
are required.

## Current scope and verification

Playback supports numbered subtune selection and continuous looping, with a
persistent searchable, sortable library of content-deduplicated loose and
ZIP-contained music. Queue/duration policies, visualization, mute/solo, and
offline app caching are not yet implemented.

Browser smoke checks exercised Comic Bakery at 48 kHz through the actual
AudioWorklet: non-silent varying PCM, pause position preservation, resume, zero
volume producing silence, stop/reset/restart, local file selection, replacement
while paused, invalid-file errors, and recovery by loading a valid file. Desktop
and 390 px mobile layouts were visually checked in Chromium. No audio fidelity
claim is made from those checks; comparison against the STE remains manual.
Subtune browser checks exercised Wings of Death's nine-entry list, selection
while stopped/playing/paused, elapsed reset, audio output, Stop retaining the
selected subtune, and replacement by a single-subtune file. Desktop and mobile
selector layouts were visually checked. The user has additionally confirmed
sampled-sound SNDH, digi drums, and YM sampled playback by listening.
Compatibility with other browsers remains unverified.

Collection smoke checks in Chromium used a 3,004-track nested fixture with real
browser FileSystemDirectoryHandles and a FileList fallback. Both paths loaded
Wings of Death with its nine subtunes. During scanning, playback remained running,
only 100 rows were mounted, and no main-thread tasks over 50 ms were recorded.
Checks also covered extension case, ignoring non-music files, pagination,
replacement, empty collections, picker cancellation, the direct-API-absent
fallback, and a 390 px layout without horizontal overflow. The directory-handle
fixture used temporary origin-private storage; the FileList fixture was supplied
programmatically. Native OS chooser interaction and Firefox/Safari remain manual
verification items; these checks do not claim to exercise those permission UIs.

Metadata-library smoke checks in Chromium indexed a 3,008-file fixture containing
real Mad Max, Count Zero, AN Cool, and YM music, plus malformed and missing-tag
examples. Checks covered live multi-word/case-insensitive search, numeric subtune
sorting (1, 9, 17), unknown values last, natural source-path ordering, pagination,
rapid replacement queries, empty results/clearing search, and correct result-to-
track/subtune loading. The isolated indexing run kept audio running with
non-silent PCM, at most 100 DOM rows, and no main-thread tasks over 50 ms.
Direct directory-handle metadata lookup and the FileList fallback were both
exercised; a 390 px layout was visually checked without horizontal overflow.

ZIP browser smoke checks indexed a 3,007-track mixed fixture containing stored
and deflated music, Unicode member paths, an unreadable archive, a bad-CRC
member, and a password-protected member. Healthy tracks remained searchable
and playable; identical member paths in different archives loaded the correct
music and subtunes. Tests verified nested ZIP exclusion, recovery after a
damaged track, FileList and real directory-handle paths, and a 390 px layout.
Indexing preserved running audio/non-silent PCM and recorded no main-thread
tasks over 50 ms. Browser-only fixtures were removed after verification.

Content-deduplication checks in Chromium indexed 1,001 identical loose/ZIP
locations as one entry alongside a byte-different track with identical metadata.
All paths remained visible and the Unicode ZIP member path was searchable.
Indexing preserved running audio and non-silent PCM. Real directory handles in
temporary origin-private storage exercised deleted-source fallback, changed-byte
rejection, ZIP fallback (including a preceding non-music member), all-sources-
absent errors, and recovery when a source returned. Source rows were visually
checked. Fixtures were supplied programmatically, not through native choosers.

Catalog-persistence checks in Chromium exercised reload with stable IDs and
duplicate source locations, unavailable/disabled selection-based tracks,
compatible-folder reselection, automatic reuse of permitted directory handles,
explicit reconnection after deleted files returned, and standalone ZIP
reselection without duplicate catalog rows or locations. IndexedDB snapshots
were inspected for the absence of File/Blob/audio buffers. Reconnection and
indexing retained running audio with non-silent PCM. Unavailable source rows
were visually checked. Handles came from temporary origin-private storage and
FileLists were supplied programmatically; native chooser/permission prompts and
Firefox/Safari remain manual verification items.

Run `npm test` for the source/workspace and ZIP regression suites (Emscripten is not needed for these
tests). Independent fixtures cover stored/deflated members, Unicode names,
reading after enumeration closes, CRC corruption, output-capacity boundaries,
forged sizes, and truncated archives.

AtariAudio is pinned to `5fd4b46b1a2a8fa776f8f0f68f648ef70c03ef10` (1.30).
See `THIRD_PARTY_NOTICES.txt` for engine licenses and credits. Music rights are
separate from software licenses.

Collection/Sources UX checks exercised ZIP and compatible-folder imports,
shared-content deduplication and source filtering, tab-state retention and
keyboard arrow/Home/End navigation, reload without autoplay, contextual ZIP
reselection, partial source availability, local single-file loading, reference
loading, and playback/subtune controls across tabs. Desktop and 320/390 px
layouts were inspected; measured page widths did not overflow. These browser
checks used supplied file-chooser fixtures, not native OS permission dialogs.
Source model/worker regressions cover legacy catalogs, source/search/sort
composition, unique-track pagination, per-source counts, and targeted directory
reconnection with permitted/denied mock handles. Native saved-directory
permission dialogs and Firefox/Safari remain manual verification items.
