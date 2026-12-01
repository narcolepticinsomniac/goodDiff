# goodDiff

A fast, two-way editable side-by-side diff editor Chrome Extension powered by Monaco Editor.

## Features

* **Two-Way Editable Diff:** Edit either panel directly, swap sides, toggle word wrap, copy panel contents, and auto-detect syntax highlighting across 25+ languages from file extensions or pasted content.
* **Choreographed Auto-Cycling & Navigation:**
  * **Auto-Jump on Load:** Automatically jumps and centers on the first diff (`#1`) as soon as both panels are populated via paste, file open, drag-and-drop, paired history, or browser context menu.
  * **Auto-Advance on Merge:** Merging a chunk left-to-right (`❯`) or right-to-left (`❮`) automatically cycles to and centers on the next remaining diff (wrapping back to `#1` after the last diff).
  * **Choreographed Cross-Panel Undo / Redo:** Single undo/redo stack across both panels. Undoing or redoing an action scrolls to the affected diff, executes the change, and auto-cycles to the next relevant diff.
  * **Gutter Controls, Marker Rail & Arrow Key Navigation:** Navigate and merge diffs using the center gutter controls, the overview marker rail, or single-key arrow shortcuts.
* **Local File Editing, Drag-and-Drop & Paired History:** Open or drag-and-drop up to two local files at once via the File System Access API, save edits directly back to disk, label recent items, and reopen previously paired files or URLs in both panels with a single click.
* **Browser Context Menu Integration:** Right-click any selected text or link on a webpage to **Open directly** in the left panel, **Queue to pair (Left)**, and **Complete pair with queued item** to open both side-by-side.
* **Direct Git Commits:** Load files from **GitHub**, **GitLab**, **Bitbucket**, or **Gitea / Forgejo** URLs (including `blob`, `raw`, `edit`, and `blame` links), connect a Personal Access Token on demand (with optional owner/organization scoping and repo/host ignore rules), and commit edits directly back to the branch.
* **Customizable Themes, Textures & Custom CSS:** Choose from built-in and `monaco-themes` color schemes, apply header/gutter background textures (e.g., Gun metal, Micro carbon, Twill), customize the extension toolbar icon and favicon color, or inject live-previewed Custom User CSS.

---

## Keyboard Shortcuts

When a diff chunk bar is focused—or whenever focus is outside an editor text area or input—arrow keys navigate and merge diffs directly without moving the text cursor:

| Key / Shortcut | Action |
| :--- | :--- |
| **`↓` (Down Arrow)** | Jump to and center the **next diff** (wraps to `#1` at the end) |
| **`↑` (Up Arrow)** | Jump to and center the **previous diff** (wraps to the last diff at `#1`) |
| **`→` (Right Arrow)** | **Merge Left → Right** (`❯`) on the active diff and auto-cycle to the next diff |
| **`←` (Left Arrow)** | **Merge Right → Left** (`❮`) on the active diff and auto-cycle to the next diff |
| **`Ctrl/Cmd + Z`** | **Choreographed Undo** across both panels (scrolls to target diff and restores state) |
| **`Ctrl/Cmd + Shift + Z` / `Ctrl/Cmd + Y`** | **Choreographed Redo** across both panels (executes and auto-cycles to the next diff) |
| **`Esc`** | Dismiss open menus, recent dropdowns, or dialogs |

> **Smart Refocus:** If you click the center gutter or outside the text editors, pressing any arrow key (`↑`, `↓`, `←`, `→`) automatically refocuses the nearest visible diff chunk in the viewport first so you never accidentally trigger an unintended merge.

---

## Privacy & Data Handling

* **100% Local Processing:** All diffing, syntax highlighting, theme rendering, and file edits happen locally inside your browser. No code, text, telemetry, or analytics are ever sent to external servers.
* **Local-Only Storage:** Recent URLs, custom labels, appearance settings, and Custom CSS are stored locally in `localStorage` and `chrome.storage.local` (toolbar icon color preferences sync via `chrome.storage.sync`). File handles are stored locally in your browser's IndexedDB (`file-handles-db`) and require explicit browser permission prompts before reading or writing to disk.
* **Direct Provider Connections:** Network requests are only made when you explicitly load a URL or commit changes to a Git host. Git Personal Access Tokens are stored locally in `chrome.storage.local`, can be scoped strictly to your own repositories/organizations, and are transmitted exclusively to the matching Git provider's official API.
* **Favicon Lookups:** When rendering recent URL history, favicons are resolved via Chrome's built-in `_favicon` API with a domain-only fallback to Google's favicon service (`https://www.google.com/s2/favicons`).

---

## Install (Pre-Built Release — No Node.js Required)

1. Download **`goodDiff.zip`** from the latest release on the **Releases** page.
2. Extract the zip archive into a permanent folder on your computer.
3. Open `chrome://extensions` in Chrome, Edge, or Brave.
4. Enable **Developer mode** in the top-right corner.
5. Click **Load unpacked** and select the extracted folder (containing `manifest.json`).

---

## Build from Source

1. **Clone the repository and install dependencies** (run from the project root where `package.json` is located):
   ```bash
   git clone https://github.com/narcolepticinsomniac/goodDiff.git
   cd goodDiff
   npm install
   npm run build
   ```
   *(The first build automatically bundles Monaco and its web workers into a local cache inside `node_modules/.vite/monaco-fast`, making subsequent builds near-instant.)*

2. **Load into Chrome / Edge / Brave:**
   * Open `chrome://extensions`
   * Enable **Developer mode** in the top-right corner
   * Click **Load unpacked** and select the generated **`dist/`** folder

---

## Repository Structure

```text
goodDiff/
├── .gitignore
├── LICENSE
├── README.md
├── package.json
├── package-lock.json
├── vite.config.js
└── src/
    ├── background.js
    ├── editor.css
    ├── editor.html
    ├── editor.js
    ├── gitProviders.js
    ├── manifest.json
    └── theme-preload.js
```

---

## Git Provider Token Permissions

When you edit a file loaded from a Git host, an amber save icon appears in that panel's URL bar. Click it to enter a Personal Access Token (or manage tokens and ignore rules anytime via **Menu → Git tokens & rules**):

* **GitHub:** Fine-grained Personal Access Token with **Repository permissions → Contents → Read and write**
* **GitLab:** Personal Access Token with **`write_repository`** or **`api`** scope
* **Bitbucket:** App Password entered as `username:app_password` with **Repositories: Write** permission (or a Repo Access Token)
* **Gitea / Forgejo:** Access Token with **`write:repository`** scope
