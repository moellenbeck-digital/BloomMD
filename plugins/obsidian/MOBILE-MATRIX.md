# BloomMD for Obsidian mobile – touch matrix

Mobile support (`isDesktopOnly: false`) may only be released for a plugin version once this matrix
passed for exactly that version. `scripts/release.mjs` enforces the line
`Verified plugin version: <version>`; QA and beta builds opt in with
`BLOOMMD_ALLOW_UNVERIFIED_MOBILE=1`.

## Automated (Obsidian desktop, mobile emulation)

Run `bun run qa:obsidian-ink-smoke` in the monorepo. It drives real Obsidian with
`app.emulateMobile(true)`, an iPad viewport and CDP touch/pen input.

| Area | Check |
|---|---|
| Loading | Obsidian loads the plugin in mobile mode |
| Map | Finger pan and pinch; map toolbar targets ≥ 44 px; no horizontal overflow |
| Inspector | Opens, full screen, tab targets ≥ 44 px |
| Handwriting | Pen draws with pressure, finger pans without drawing |
| Shared mode | Commands explain that shared mode is desktop-only |
| Concept map | Finger drag moves a node and keeps its position after reload |
| Focus mode | Covers the 1180×820 iPad viewport; no toolbar control is clipped or overflows |
| Node menu | Long press opens the menu; no floating action bar on touch |
| Map drawing | In draw mode a finger pans without drawing, the pen adds a stroke |

## Manual (real iPad with Apple Pencil)

| Area | Check |
|---|---|
| Install | Plugin activates in Obsidian for iPadOS (BRAT beta or copied files) |
| Map | Finger pan, pinch zoom, tap node, open inspector |
| Inspector | Full screen in portrait, landscape and Split View |
| Pencil | Smooth writing without lag; pressure changes stroke width |
| Palm rejection | Resting palm does not draw; fingers move the canvas while the Pencil is used |
| Tools | Highlighter, eraser, undo/redo, lasso move/scale/delete |
| Links | Link handwriting to a note; Pencil hover (M2/M4 iPad Pro, Pencil Pro) shows the page preview; tap opens the note |
| Sync | Drawing appears in the normal note view and on the Mac after vault sync |
| Scribble | Handwriting into the Text tab is converted by iPadOS |
| Concept map | Drag a node with a finger; resize it by its corners; link it to a note and open the note from its badge; add a labelled connection |
| Focus mode | Covers the whole screen in split view; leaving restores the split |
| Presentation | Slides show drawings as images |
| Map drawing | Draw on the map with the Pencil, pan with a finger, draw a line from node to node to connect them |
| Text fields | Scribble into a text field on a drawing; lasso it and turn it into a node |
| Node menu | Long press a node, release, pick an action |
| Study mode | Tap covered nodes to reveal; reveal all / reset |
| Export | PNG and PDF land in the attachment folder and open from Files |

## Known limits

- Apple Pencil Pro squeeze and barrel roll, and Pencil double tap, are not available to web content in Obsidian.
- Shared mode (collaboration) is desktop-only for now.
- Handwriting recognition (ink to text) is not included.

## Results

On 2026-10-21, plugin 0.6.0 passed all 58 automated clean-vault steps in real Obsidian
with mobile emulation, including Pencil, palm and concept-map flows. The release
package contract passed separately in QA mode.
On 2026-10-24, plugin 0.7.0 passed all 58 automated steps again (including the agent panel and the
`structuredClone` fallback for older mobile WebViews). The build is installed in the iCloud test vault
"BloomMD iPad Test" for the manual matrix on a real iPad with Apple Pencil. On 2026-10-24 the owner (Max Möllenbeck)
confirmed the manual matrix on a real iPad for 0.7.0.

On 2026-10-25, plugin 0.7.1 (0.7.0 plus code quality fixes from the Obsidian review, no change in
behaviour) passed all 58 automated steps again; the manual iPad matrix confirmed for 0.7.0 applies.

On 2026-11-27, plugin 0.8.0 (source 5cc38db5) passed all 59 automated clean-vault
steps in real Obsidian with mobile emulation. This includes title/path search in a folded branch,
centering the selection, 44 px touch targets, finger pan/drag, drawing tools, Pencil and palm flows.
On 2026-11-27 the owner, Max Möllenbeck, confirmed that the full manual checklist passed on an
iPad Pro 11-inch with Obsidian 1.15, including search, navigation and Pencil interaction. The tested
package was `BloomMD-iPad-Test-0.8.0.zip`, built from source 5cc38db5. iPadOS version and Pencil
model were not reported. Later changes only adjust test fixtures, test timeouts and documentation;
the four packaged plugin files are unchanged.

Tested package SHA-256:
- main.js: ec8af5c15d0271465be14077428d18d3247f3d510d3996d987f257285d3a4d75
- shared-runtime.js: 45666c8370e68655ecc3cc29e34ba1c8f73d86393f3368361a257285757535a6
- styles.css: fc7669bff60fd03fc290ca797d831b329e6960df6628d8731b8506ec4aaf7974
- manifest.json: 116e16f360a3d4cd92540d993e77fd0a3b0823747b21c4f7fe4f023245662983

Verified plugin version: 0.8.0

## 0.8.1 Community packaging

On 2026-11-29, the canonical 0.8.1 candidate passed all 59 automated clean-vault steps in real
Obsidian, including mobile emulation, search, touch and Pencil input. The clean vault installs
only `manifest.json`, `main.js` and `styles.css`, matching Community installation.

On 2026-11-30 the owner confirmed the iPad test for the supplied
`BloomMD-iPad-Test-0.8.1.zip` and explicitly authorized publication. This is the owner's
reported device-test result; the exact iPadOS version and Pencil model were not provided.
The standalone mirror also passed all 59 native/mobile-emulation steps. Its three installed
assets were compared byte-for-byte with the test package, generated from source 1cb2d39a.
Subsequent release changes only record this confirmation and do not change runtime assets.

Tested package SHA-256:
- main.js: a10a64eef79a1dd17b3d1a918c9cc6b2bc90ce5aedc9fea8e840c60eb75391fc
- manifest.json: cfd091c54e82c576829404b8040264b5d89d8260dc292be22b6469f16ceac9f2
- styles.css: fc7669bff60fd03fc290ca797d831b329e6960df6628d8731b8506ec4aaf7974

Verified plugin version: 0.8.1

## 0.8.2 Blocked status

0.8.2 fixes data loss: 0.8.1 dropped the task status `blocked` and its reason `blockedBy` when
saving through the plugin. Because of this, 0.8.2 is released without a device test on a real iPad
(decision by the Chief of Staff on behalf of the owner, 2026-12-08, issue #574).

Replacement evidence instead of the manual iPad matrix:
- CI check "Mobile touch views" (`.github/workflows/mobile.yml`) passed on main at the release
  commit d9cefd7513fc08c1a3961e4903f12ecdf065c9e5 (run 48154757259) and at the last plugin source
  change 3e7aaeb86e82c73667302e213378946981310a26 (run 48044315341). This check measures the shared
  touch views (iPhone SE, iPad portrait, Pixel 5 profiles); it does not load the plugin in Obsidian.
- Plugin test chain `bun run test` and `bun run build` passed at d9cefd7 on 2026-12-08, including
  `canvas runtime: blocked tasks` (`blocked` and `blockedBy` are kept after saving).

Not done: the manual iPad matrix and the automated Obsidian mobile emulation
(`bun run qa:obsidian-ink-smoke`) for 0.8.2. The owner repeats the device test later; a finding
becomes a new issue.

Built package SHA-256 (canonical build at d9cefd7, before the mirror sync):
- main.js: 294d8ca8f36aa409dff52a0053c453fc5ab32cbb76a8bc397e921e2f97b50b8a
- manifest.json: a7df3fd6588b657f170b97833f8a1d6ad5d6b5d6fe15e30b61c0a93ec76afe5e
- styles.css: 0b4e0fb2b5c8029b6762a837511494653abf90cc158f68e332dc728ea7551e45

Verified by CI touch views, not on a device (2026-12-08).
Verified plugin version: 0.8.2
