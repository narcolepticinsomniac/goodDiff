# goodDiff

A fast, two-way editable side-by-side diff editor Chrome Extension powered by Monaco Editor.

## Features

* **Two-Way Editable Diff:** Edit either panel directly, swap sides, toggle word wrap, and auto-detect syntax highlighting across 25+ languages.
* **Bi-Directional Chunk Merging & Navigation:** Merge individual diff chunks left-to-right (`❯`) or right-to-left (`❮`), jump between diffs via the gutter controls, overview marker rail, or keyboard arrow keys, and undo/redo across both panels.
* **Local File Editing & Save:** Open local files via the File System Access API, track recent files, and save edits directly back to disk.
* **Direct Git Commits:** Load files from **GitHub**, **GitLab**, **Bitbucket**, or **Gitea / Forgejo** URLs (including raw/blob links), connect a Personal Access Token on demand, and commit edits directly back to the branch.
* **Customizable Themes & Toolbar Icon:** Choose from built-in and `monaco-themes` color schemes and customize the extension toolbar icon and favicon color.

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
   git clone <your-repo-url>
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
* **Bitbucket:** App Password entered as `username:app_password` with **Repositories: Write** permission
* **Gitea / Forgejo:** Access Token with **`write:repository`** scope
