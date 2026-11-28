# goodDiff

A fast, two-way editable side-by-side diff editor built as a Chrome Extension (Manifest V3) powered by Monaco Editor. Compare text, local files, and remote Git repositories—merge changes bi-directionally, save directly back to disk, or commit edits straight to GitHub, GitLab, Bitbucket, and Gitea/Forgejo.

## Features

- **Side-by-Side Editable Diffing:** Built on Monaco Editor `0.58.0` with full syntax highlighting across 25+ languages, automatic language detection, word wrap toggle, and one-click panel swapping.
- **Bi-Directional Chunk Merging & Navigation:**
  - Gutter chunk controls (`❯` merge left-to-right, `❮` merge right-to-left, `▲` / `▼` jump between diffs).
  - Keyboard navigation (`ArrowUp`, `ArrowDown`, `ArrowLeft`, `ArrowRight` when a chunk bar is focused).
  - Interactive diff minimap rail along the scrollbar.
- **Choreographed Cross-Panel Undo/Redo:** Unified undo/redo stack (`Ctrl/Cmd + Z`, `Ctrl/Cmd + Shift + Z`, `Ctrl/Cmd + Y`) across both panels that scrolls to the target diff before restoring edits.
- **Local File Editing & Saving:**
  - Open local files via the File System Access API (`showOpenFilePicker`) with persistent recent-file history and custom labels.
  - When unsaved edits are detected on a local file, a floppy-disk save icon appears in the URL toolbar to write changes back to disk.
- **Direct Git Repository Integration:**
  - Paste standard blob or raw URLs from **GitHub**, **GitLab**, **Bitbucket**, or **Gitea / Forgejo** (including `/refs/heads/` links).
  - Editing a loaded Git file reveals an amber save icon; clicking it walks through connecting a Personal Access Token (with optional per-repo, per-provider, or other-account ignore rules) and turns the icon blue for committing with a custom commit message.
  - Manage saved tokens and ignore rules anytime under **Git tokens & rules** in the top-right menu.
- **Themes & Toolbar Customization:**
  - Includes VS Dark, VS Light, High Contrast themes, and the full `monaco-themes` library with adaptive UI surface coloring.
  - Customize the extension toolbar icon and favicon color with automatic light/dark mode fallback.

## Build & Install (Unpacked Chrome Extension)

1. **Clone the repository and install dependencies** (run from the project root where `package.json` is located):
   ```bash
   npm install
   npm run build
   ```
   *Note: The first build bundles Monaco Editor and its Web Workers into `node_modules/.vite/monaco-fast` and outputs the extension to `dist/`. Subsequent builds reuse the worker cache.*

2. **Load into Chrome (or Edge / Brave):**
   - Open `chrome://extensions` in your browser.
   - Enable **Developer mode** in the top-right corner.
   - Click **Load unpacked** and select the generated **`dist/`** folder.

3. **Launch:** Click the **goodDiff** extension icon in your browser toolbar to open the diff editor in a new tab.

## Project Structure

```text
goodDiff/
├── package.json
├── package-lock.json
├── vite.config.js
└── src/
    ├── background.js      # Service worker for tab launch & dynamic toolbar icon rendering
    ├── editor.css         # Adaptive dark/light theme styles & UI components
    ├── editor.html        # Main extension page
    ├── editor.js          # Diff editor, history engine, local file & Git workflows
    ├── gitProviders.js    # URL parsers & REST API adapters (GitHub, GitLab, Bitbucket, Gitea)
    ├── manifest.json      # Chrome Extension Manifest V3 configuration
    └── theme-preload.js   # Synchronous first-paint theme restoration
```
