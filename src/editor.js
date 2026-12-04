import * as monaco from 'monaco-editor';
import themeList from 'monaco-themes/themes/themelist.json';
const themeModules = import.meta.glob('../node_modules/monaco-themes/themes/*.json');
import { parseGitUrl, fetchGitFile, commitGitFile, fetchAuthenticatedUser } from './gitProviders.js';

// 1. Configure Web Workers for Manifest V3 (loads pre-bundled workers in 0ms)
self.MonacoEnvironment = {
  getWorker(_, label) {
    const map = {
      json: 'json.worker.js',
      css: 'css.worker.js',
      scss: 'css.worker.js',
      less: 'css.worker.js',
      html: 'html.worker.js',
      handlebars: 'html.worker.js',
      razor: 'html.worker.js',
      typescript: 'ts.worker.js',
      javascript: 'ts.worker.js'
    };
    const file = map[label] || 'editor.worker.js';
    return new Worker(chrome.runtime.getURL(`assets/workers/${file}`));
  }
};

// 2. Populate Language Selector (Defaults to 'plaintext')
const commonLanguages = [
  'plaintext', 'javascript', 'typescript', 'html', 'css', 'scss', 'json',
  'python', 'java', 'c', 'cpp', 'csharp', 'go', 'rust', 'php', 'ruby',
  'swift', 'kotlin', 'sql', 'yaml', 'xml', 'markdown', 'shell', 'dockerfile', 'graphql'
];

const langSelect = document.getElementById('langSelect');
const registeredLangs = new Set(monaco.languages.getLanguages().map(l => l.id));

commonLanguages.forEach(lang => {
  if (registeredLangs.has(lang)) {
    const opt = document.createElement('option');
    opt.value = lang;
    opt.textContent = lang;
    langSelect.appendChild(opt);
  }
});

langSelect.value = 'plaintext';

window.addEventListener('pageshow', () => {
  setBothLanguages('plaintext');

  document.querySelectorAll('.url-input').forEach(inp => {
    inp.value = '';
  });
});

// 3. Create Blank Models & Two-Way Editable Diff Editor
const originalModel = monaco.editor.createModel('', 'plaintext');
const modifiedModel = monaco.editor.createModel('', 'plaintext');

const WRAP_STORAGE_KEY = 'monaco-diff-word-wrap';
let isWordWrap = localStorage.getItem(WRAP_STORAGE_KEY) !== 'false';
const TEXTURE_STORAGE_KEY = 'monaco-diff-texture';
const CUSTOM_CSS_KEY = 'monaco-diff-custom-css';

function applyUserCustomCss(cssText) {
  let styleEl = document.getElementById('user-custom-css');
  if (!styleEl) {
    styleEl = document.createElement('style');
    styleEl.id = 'user-custom-css';
    document.head.appendChild(styleEl);
  }
  styleEl.textContent = cssText || '';
}

// Synchronous restore from localStorage cache for 0ms paint, then sync from chrome.storage.local
applyUserCustomCss(localStorage.getItem(CUSTOM_CSS_KEY) || '');
if (typeof chrome !== 'undefined' && chrome.storage?.local) {
  chrome.storage.local.get({ [CUSTOM_CSS_KEY]: '' }, res => {
    const storedCss = res[CUSTOM_CSS_KEY] || '';
    localStorage.setItem(CUSTOM_CSS_KEY, storedCss);
    applyUserCustomCss(storedCss);
  });
}

const diffEditor = monaco.editor.createDiffEditor(document.getElementById('diff-container'), {
  theme: 'vs-dark',
  automaticLayout: true,
  renderSideBySide: true,
  originalEditable: true,
  readOnly: false,
  renderMarginRevertIcon: false,
  enableSplitViewResizer: true,
  renderIndicators: true,
  ignoreTrimWhitespace: false,
  scrollBeyondLastLine: true,
  renderFinalNewline: 'on',
  diffWordWrap: isWordWrap ? 'on' : 'off',
  fontSize: 16,
  lineHeight: 24,
});

diffEditor.setModel({
  original: originalModel,
  modified: modifiedModel
});

const originalEditor = diffEditor.getOriginalEditor();
const modifiedEditor = diffEditor.getModifiedEditor();
// ============================================================================
// Cross-Panel Choreographed History Engine (Undo / Redo)
// ============================================================================
function applyMinimalModelUpdate(editor, model, nextText) {
  const currentText = model.getValue();
  if (currentText === nextText) return;

  const oldLines = currentText.split('\n');
  const newLines = nextText.split('\n');

  // Find first differing line from top
  let prefix = 0;
  const minLen = Math.min(oldLines.length, newLines.length);
  while (prefix < minLen && oldLines[prefix] === newLines[prefix]) {
    prefix++;
  }

  // Find first differing line from bottom (without overlapping prefix)
  let suffix = 0;
  while (
    suffix < minLen - prefix &&
    oldLines[oldLines.length - 1 - suffix] === newLines[newLines.length - 1 - suffix]
  ) {
    suffix++;
  }

  const startLine = prefix + 1;
  const endLine = oldLines.length - suffix;
  const replacementLines = newLines.slice(prefix, newLines.length - suffix);

  // Pure insertion (no lines removed, only added)
  if (endLine < startLine) {
    const insertText = replacementLines.join('\n');
    if (startLine === 1) {
      editor.executeEdits('history-restore', [
        { range: new monaco.Range(1, 1, 1, 1), text: `${insertText}\n` }
      ]);
    } else {
      const prevLine = startLine - 1;
      const prevMaxCol = model.getLineMaxColumn(prevLine);
      editor.executeEdits('history-restore', [
        {
          range: new monaco.Range(prevLine, prevMaxCol, prevLine, prevMaxCol),
          text: `\n${insertText}`
        }
      ]);
    }
    return;
  }

  // Pure deletion (lines removed, none added)
  if (replacementLines.length === 0) {
    const totalLines = model.getLineCount();
    if (endLine < totalLines) {
      editor.executeEdits('history-restore', [
        { range: new monaco.Range(startLine, 1, endLine + 1, 1), text: '' }
      ]);
    } else if (startLine > 1) {
      const prevMaxCol = model.getLineMaxColumn(startLine - 1);
      editor.executeEdits('history-restore', [
        {
          range: new monaco.Range(startLine - 1, prevMaxCol, endLine, model.getLineMaxColumn(endLine)),
          text: ''
        }
      ]);
    } else {
      editor.executeEdits('history-restore', [
        { range: model.getFullModelRange(), text: '' }
      ]);
    }
    return;
  }

  // Standard in-place line replacement
  editor.executeEdits('history-restore', [
    {
      range: new monaco.Range(startLine, 1, endLine, model.getLineMaxColumn(endLine)),
      text: replacementLines.join('\n')
    }
  ]);
}

function forceCenterLinesForUndo(origLine, modLine, pullUpExtra = false) {
  keepChunkBarFocused = true;
  const extraOffset = pullUpExtra ? 24 : 0;

  if (modLine) {
    const modCenter = modifiedEditor.getLayoutInfo().height * 0.5;
    const modTop = modifiedEditor.getTopForLineNumber(Number(modLine));
    modifiedEditor.setScrollTop(Math.max(0, modTop - modCenter + extraOffset));
  }
  if (origLine) {
    const origCenter = originalEditor.getLayoutInfo().height * 0.5;
    const origTop = originalEditor.getTopForLineNumber(Number(origLine));
    originalEditor.setScrollTop(Math.max(0, origTop - origCenter + extraOffset));
  }

  renderCustomGutterControls();
  requestAnimationFrame(() => focusCurrentChunkBar());
}

class CrossPanelHistory {
  constructor(origModel, modModel) {
    this.origModel = origModel;
    this.modModel = modModel;
    this.stack = [
      {
        orig: '',
        mod: '',
        type: 'init',
        anchor: { origLine: 1, modLine: 1, origEmpty: false }
      }
    ];
    this.index = 0;
    this.isRestoring = false;
    this.typingTimer = null;
    this.actionTimer = null;
    this.pendingJumpAfterDiff = false;
  }

  getCurrentAnchor() {
    const changes = getChanges();
    if (changes.length > 0 && currentDiffIndex >= 0 && changes[currentDiffIndex]) {
      const meta = extractChunkMeta(changes[currentDiffIndex]);
      return {
        origLine: meta.origTargetLine,
        modLine: meta.modTargetLine,
        origEmpty: meta.origIsEmpty
      };
    }
    return {
      origLine: originalEditor.getPosition()?.lineNumber || 1,
      modLine: modifiedEditor.getPosition()?.lineNumber || 1,
      origEmpty: false
    };
  }

  commit(type = 'edit', explicitAnchor = null) {
    if (this.isRestoring) return;
    clearTimeout(this.typingTimer);

    const orig = this.origModel.getValue();
    const mod = this.modModel.getValue();
    const current = this.stack[this.index];

    if (current && current.orig === orig && current.mod === mod) return;

    this.stack = this.stack.slice(0, this.index + 1);
    this.stack.push({
      orig,
      mod,
      type,
      anchor: explicitAnchor || this.getCurrentAnchor()
    });
    if (this.stack.length > 100) {
      this.stack.shift();
    }
    this.index = this.stack.length - 1;
  }

  scheduleTypingCommit() {
    if (this.isRestoring) return;
    clearTimeout(this.typingTimer);
    this.typingTimer = setTimeout(() => {
      this.commit('typing');
    }, 600);
  }

  applySnapshot(entry, { jumpToFirstDiff = false, onApplied = null } = {}) {
    clearTimeout(this.actionTimer);
    this.isRestoring = true;
    pendingFirstDiffJump = false;
    this.pendingJumpAfterDiff = jumpToFirstDiff;

    applyMinimalModelUpdate(originalEditor, this.origModel, entry.orig);
    applyMinimalModelUpdate(modifiedEditor, this.modModel, entry.mod);

    this.isRestoring = false;
    updateSaveIndicator('a');
    updateSaveIndicator('b');

    if (onApplied) {
      requestAnimationFrame(() => onApplied());
    }
  }

  undo() {
    clearTimeout(this.typingTimer);
    clearTimeout(this.actionTimer);
    if (this.index <= 0) return;

    // Tally and skip any sequential swaps immediately preceding current index
    let swapCount = 0;
    while (this.index > 0 && this.stack[this.index].type === 'swap') {
      swapCount++;
      this.index--;
    }

    const postSwapEntry = this.stack[this.index];

    const performStandardUndo = () => {
      // No non-swap target left in history -> cycle to first existing diff
      if (this.index <= 0) {
        if (getChanges().length > 0) goToIndex(0);
        return;
      }

      const currentEntry = this.stack[this.index];
      const targetEntry = this.stack[this.index - 1];
      this.index--;

      const targetIsEmpty = targetEntry.orig === '' && targetEntry.mod === '';
      const currentIsEmpty = currentEntry.orig === '' && currentEntry.mod === '';

      // Exception 1: Undoing to empty editor -> immediate + focus left
      if (targetIsEmpty) {
        this.applySnapshot(targetEntry, {
          onApplied: () => {
            originalEditor.setScrollTop(0);
            modifiedEditor.setScrollTop(0);
            originalEditor.focus();
          }
        });
        return;
      }

      // Exception 2: Undoing from empty editor -> immediate + cycle to first diff
      if (currentIsEmpty) {
        this.applySnapshot(targetEntry, { jumpToFirstDiff: true });
        return;
      }

      // Standard Undo: immediately center-scroll to action anchor, wait 500ms, then execute
      const anchor = currentEntry.anchor || targetEntry.anchor;
      if (anchor) {
        forceCenterLinesForUndo(anchor.origLine, anchor.modLine, anchor.origEmpty);
      }

      this.actionTimer = setTimeout(() => {
        this.applySnapshot(targetEntry, {
          onApplied: () => {
            if (anchor) {
              const changes = getChanges();
              if (changes.length > 0) {
                let bestIdx = 0;
                let bestDist = Infinity;
                changes.forEach((c, idx) => {
                  const m = extractChunkMeta(c);
                  const dist = Math.abs(m.modTargetLine - anchor.modLine);
                  if (dist < bestDist) {
                    bestDist = dist;
                    bestIdx = idx;
                  }
                });
                currentDiffIndex = bestIdx;
                updateCounterUI();
              }
              forceCenterLinesForUndo(anchor.origLine, anchor.modLine, anchor.origEmpty);
            } else if (getChanges().length > 0) {
              goToIndex(0);
            }
          }
        });
      }, 500);
    };

    if (swapCount > 0) {
      // Apply the state from before the sequential swap(s) immediately, then continue to next undo target
      this.applySnapshot(postSwapEntry, {
        onApplied: () => performStandardUndo()
      });
    } else {
      performStandardUndo();
    }
  }

  redo() {
    clearTimeout(this.typingTimer);
    clearTimeout(this.actionTimer);

    // At the end of history: cycle to the first existing diff & refocus its chunk-bar
    if (this.index >= this.stack.length - 1) {
      if (getChanges().length > 0) {
        goToIndex(0);
        keepChunkBarFocused = true;
        focusCurrentChunkBar();
      }
      return;
    }

    // Tally and skip any sequential swaps immediately following current index
    let swapCount = 0;
    while (
      this.index < this.stack.length - 1 &&
      this.stack[this.index + 1].type === 'swap'
    ) {
      swapCount++;
      this.index++;
    }

    const postSwapEntry = this.stack[this.index];

    const performStandardRedo = () => {
      // Only swaps remained ahead in history -> cycle to first existing diff & refocus chunk-bar
      if (this.index >= this.stack.length - 1) {
        if (getChanges().length > 0) {
          goToIndex(0);
          keepChunkBarFocused = true;
          focusCurrentChunkBar();
        }
        return;
      }

      const currentEntry = this.stack[this.index];
      const nextEntry = this.stack[this.index + 1];

      // Peek past any trailing swaps after nextEntry to find the true subsequent anchor
      let peekIdx = this.index + 2;
      while (peekIdx < this.stack.length && this.stack[peekIdx].type === 'swap') {
        peekIdx++;
      }
      const afterNextEntry = this.stack[peekIdx] || null;
      this.index++;

      const currentIsEmpty = currentEntry.orig === '' && currentEntry.mod === '';
      const currentHasOneSide =
        (currentEntry.orig === '') !== (currentEntry.mod === '');
      const nextHasBothSides = nextEntry.orig !== '' && nextEntry.mod !== '';

      // Redoing from empty (or single-side-populated into full diff) -> immediate + land on first diff
      if ((currentIsEmpty || currentHasOneSide) && nextHasBothSides) {
        this.applySnapshot(nextEntry, { jumpToFirstDiff: true });
        return;
      }

      // Redoing from empty into single-side-populated -> immediate + scroll top & focus empty side
      if (currentIsEmpty && !nextHasBothSides) {
        this.applySnapshot(nextEntry, {
          onApplied: () => {
            originalEditor.setScrollTop(0);
            modifiedEditor.setScrollTop(0);
            if (nextEntry.orig !== '') modifiedEditor.focus();
            else originalEditor.focus();
          }
        });
        return;
      }

      // Standard Redo: navigate to target anchor, execute, pause 500ms, then cycle to next diff (or first diff)
      if (nextEntry.anchor) {
        centerScrollToLines(
          nextEntry.anchor.origLine,
          nextEntry.anchor.modLine,
          nextEntry.anchor.origEmpty
        );
      }

      this.actionTimer = setTimeout(() => {
        this.applySnapshot(nextEntry, {
          onApplied: () => {
            this.actionTimer = setTimeout(() => {
              if (afterNextEntry?.anchor) {
                centerScrollToLines(
                  afterNextEntry.anchor.origLine,
                  afterNextEntry.anchor.modLine,
                  afterNextEntry.anchor.origEmpty
                );
              } else if (getChanges().length > 0) {
                goToIndex(0);
                keepChunkBarFocused = true;
                focusCurrentChunkBar();
              }
            }, 500);
          }
        });
      }, 500);
    };

    if (swapCount > 0) {
      // Apply the final sequential swap state immediately, then proceed to the target redo
      this.applySnapshot(postSwapEntry, {
        onApplied: () => performStandardRedo()
      });
    } else {
      performStandardRedo();
    }
  }
}

const history = new CrossPanelHistory(originalModel, modifiedModel);

function overrideNativeUndoRedo(editor) {
  // Override keyboard shortcuts
  editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyZ, () => history.undo());
  editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyMod.Shift | monaco.KeyCode.KeyZ, () => history.redo());
  editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyY, () => history.redo());

  // Override Monaco's built-in 'undo' and 'redo' action IDs (blocks context menu / command palette bypass)
  editor.addAction({
    id: 'undo',
    label: 'Undo (Cross-Panel)',
    run: () => history.undo()
  });
  editor.addAction({
    id: 'redo',
    label: 'Redo (Cross-Panel)',
    run: () => history.redo()
  });
}

overrideNativeUndoRedo(originalEditor);
overrideNativeUndoRedo(modifiedEditor);
// 4. Initial Focus, Mass Insertion Detection & Auto-Jump to First Diff
let pendingFirstDiffJump = false;

// Focus left editor on initial page load
requestAnimationFrame(() => {
  originalEditor.focus();
});

function handleBulkInsertion(side, event) {
  if (history.isRestoring || isMerging || event.isUndoing || event.isRedoing) return;

  let addedLines = 0;
  let addedChars = 0;
  event.changes.forEach(c => {
    addedLines += c.text.split(/\r\n|\r|\n/).length;
    addedChars += c.text.length;
  });

  const isMassInsert = event.isFlush || addedLines >= 5 || addedChars >= 200;
  if (!isMassInsert) {
    history.scheduleTypingCommit();
    return;
  }

  const origEmpty = originalModel.getValueLength() === 0;
  const modEmpty = modifiedModel.getValueLength() === 0;

  // Record snapshot for history
  history.commit('bulk', { origLine: 1, modLine: 1, origEmpty: false });

  // Case A: First editor populated -> scroll both to top and autofocus the empty editor
  if (!origEmpty && modEmpty) {
    setTimeout(() => {
      originalEditor.setScrollTop(0);
      modifiedEditor.setScrollTop(0);
      modifiedEditor.focus();
    }, 0);
    return;
  }
  if (origEmpty && !modEmpty) {
    setTimeout(() => {
      originalEditor.setScrollTop(0);
      modifiedEditor.setScrollTop(0);
      originalEditor.focus();
    }, 0);
    return;
  }

  // Case B: Second editor populated -> arm auto-jump to Diff #1 when diff worker finishes
  if (!origEmpty && !modEmpty) {
    pendingFirstDiffJump = true;
  }
}

originalModel.onDidChangeContent(e => handleBulkInsertion('original', e));
modifiedModel.onDidChangeContent(e => handleBulkInsertion('modified', e));

// Extension-to-Monaco-ID mapping for local files and URLs
const EXT_TO_LANG = {
  js: 'javascript',
  mjs: 'javascript',
  cjs: 'javascript',
  jsx: 'javascript',
  ts: 'typescript',
  tsx: 'typescript',
  py: 'python',
  pyw: 'python',
  html: 'html',
  htm: 'html',
  css: 'css',
  scss: 'scss',
  less: 'less',
  json: 'json',
  jsonc: 'json',
  xml: 'xml',
  svg: 'xml',
  yml: 'yaml',
  yaml: 'yaml',
  md: 'markdown',
  markdown: 'markdown',
  sh: 'shell',
  bash: 'shell',
  zsh: 'shell',
  sql: 'sql',
  rs: 'rust',
  go: 'go',
  java: 'java',
  kt: 'kotlin',
  kts: 'kotlin',
  swift: 'swift',
  c: 'c',
  h: 'c',
  cpp: 'cpp',
  cc: 'cpp',
  cxx: 'cpp',
  hpp: 'cpp',
  cs: 'csharp',
  php: 'php',
  rb: 'ruby',
  dockerfile: 'dockerfile',
  graphql: 'graphql',
  gql: 'graphql'
};

function detectLanguageFromFilename(filename) {
  if (!filename) return null;
  const cleanName = filename.split(/[?#]/)[0].split('/').pop().toLowerCase();
  if (cleanName === 'dockerfile') return 'dockerfile';
  const ext = cleanName.includes('.') ? cleanName.split('.').pop() : '';
  return EXT_TO_LANG[ext] || null;
}

function detectLanguageFromText(text, filename = '') {
  // 1. Instant match if we have a filename or URL path
  const byExt = detectLanguageFromFilename(filename);
  if (byExt && registeredLangs.has(byExt)) return byExt;

  const trimmed = text.trim();
  if (!trimmed) return null;

  // 2. Structured data & markup
  if ((trimmed.startsWith('{') && trimmed.endsWith('}')) || (trimmed.startsWith('[') && trimmed.endsWith(']'))) {
    try { JSON.parse(trimmed); return 'json'; } catch (_) {}
  }
  if (/^<!DOCTYPE html/i.test(trimmed) || /^<html[\s>]/i.test(trimmed)) return 'html';
  if (/^<\?xml/i.test(trimmed) || (/^<[a-zA-Z0-9_-]+[\s>]/.test(trimmed) && /<\/[a-zA-Z0-9_-]+>$/.test(trimmed))) return 'xml';

  // 3. Systems & compiled languages
  if (/^\s*#include\s*[<"]/m.test(trimmed)) {
    return /\b(std::|cout|cin|vector|string|namespace|template|class\s+\w+)\b/.test(trimmed) ? 'cpp' : 'c';
  }
  if (/^\s*(fn\s+\w+|use\s+std::|let\s+mut\s+|impl\b|pub\s+(fn|struct|enum)\b)/m.test(trimmed)) return 'rust';
  if (/^\s*package\s+\w+/m.test(trimmed) && /\bfunc\s+(\([^)]+\)\s*)?\w+\s*\(/.test(trimmed)) return 'go';
  if (/^\s*using\s+System;/m.test(trimmed) || /\bnamespace\s+[\w.]+\s*\{/.test(trimmed)) return 'csharp';
  if (/^\s*(public|private)\s+(static\s+)?(class|interface|enum)\s+\w+/m.test(trimmed) && /\bSystem\.out\.print/.test(trimmed)) return 'java';

  // 4. Scripting & web languages
  if (/^#!.*\b(bash|sh|zsh)\b/m.test(trimmed) || /^\s*(export\s+\w+=|if\s+\[\s+|fi\b|echo\s+["'\$])/m.test(trimmed)) return 'shell';
  if (/^<\?php/i.test(trimmed)) return 'php';
  if (/^(def |class |import |from .+ import )/m.test(trimmed) && /:\s*$/m.test(trimmed)) return 'python';
  if (/^(interface |type |enum )/m.test(trimmed) || /:\s*(string|number|boolean|any|void)\b/.test(trimmed)) return 'typescript';
  if (/^(const |let |var |function |import .+ from |export )/m.test(trimmed)) return 'javascript';
  if (/^[.#a-zA-Z0-9_-]+\s*\{[\s\S]*?:\s*[^;]+;[\s\S]*?\}/m.test(trimmed)) return 'css';
  if (/^\s*(SELECT|INSERT INTO|UPDATE|DELETE FROM|CREATE TABLE|ALTER TABLE)\b/i.test(trimmed)) return 'sql';

  // 5. Config & Docs
  if (/^---\s*$/m.test(trimmed) || (/^[a-zA-Z0-9_-]+:\s+[^\s]/m.test(trimmed) && !/[{};]/.test(trimmed))) return 'yaml';
  if (/^#{1,6}\s+[^\s]/m.test(trimmed) && /(\*\*|__|```|\[.+\]\(.+\))/.test(trimmed)) return 'markdown';

  return null;
}

const _badgeMeasureCanvas = document.createElement('canvas');
const _badgeMeasureCtx = _badgeMeasureCanvas.getContext('2d');

function resizeLangBadge() {
  if (!langSelect) return;
  const selectedText = langSelect.options[langSelect.selectedIndex]?.text || langSelect.value;
  const styles = getComputedStyle(langSelect);

  _badgeMeasureCtx.font = `${styles.fontWeight} ${styles.fontSize} ${styles.fontFamily}`;
  const textWidth = _badgeMeasureCtx.measureText(selectedText).width;
  const paddingX = parseFloat(styles.paddingLeft) + parseFloat(styles.paddingRight);
  const borderX = parseFloat(styles.borderLeftWidth) + parseFloat(styles.borderRightWidth);

  langSelect.style.width = `${Math.ceil(textWidth + paddingX + borderX + 20)}px`;
}

function setBothLanguages(lang) {
  if (!registeredLangs.has(lang)) return;
  langSelect.value = lang;
  resizeLangBadge();
  monaco.editor.setModelLanguage(originalModel, lang);
  monaco.editor.setModelLanguage(modifiedModel, lang);
}

// Call once after populating #langSelect on startup
resizeLangBadge();

[originalEditor, modifiedEditor].forEach(ed => {
  ed.onDidPaste(() => {
    if (langSelect.value !== 'plaintext') return;
    const detected = detectLanguageFromText(ed.getModel().getValue());
    if (detected) setBothLanguages(detected);
  });
});

function openGitAuthModal(target) {
  return new Promise(resolve => {
    const info = PROVIDER_DOCS[target.provider] || PROVIDER_DOCS.github;
    const settingsUrl = info.url || `${target.webOrigin}/user/settings/applications`;
    const repoKey = getRepoKey(target);
    const owner = getRepoOwner(target);
    const scopeLabel = owner ? `${target.host}/${owner}` : target.host;

    const dialog = document.createElement('dialog');
    dialog.className = 'git-dialog';
    dialog.innerHTML = `
      <h3 id="git-modal-title"></h3>
      <p id="git-modal-hint"></p>
      <p><a id="git-modal-link" target="_blank" rel="noopener noreferrer"></a></p>
      <div class="git-dialog-field">
        <input type="password" id="git-token-input" autocomplete="off" />
      </div>
      <label class="git-dialog-check">
        <input type="checkbox" id="git-only-own-check" checked />
        <span id="git-modal-scope"></span>
      </label>
      <div class="git-dialog-actions">
        <div class="git-dialog-ignore-group">
          <button type="button" class="git-dialog-btn-muted" id="git-ignore-repo">Ignore repo</button>
          <button type="button" class="git-dialog-btn-muted" id="git-ignore-host"></button>
        </div>
        <div style="display:flex;gap:6px;">
          <button type="button" id="git-cancel-btn">Cancel</button>
          <button type="button" class="git-dialog-btn-primary" id="git-save-token-btn">Save Token</button>
        </div>
      </div>
    `;

    dialog.querySelector('#git-modal-title').textContent = `Connect ${info.label} Write Access`;
    dialog.querySelector('#git-modal-hint').textContent = info.hint;
    const linkEl = dialog.querySelector('#git-modal-link');
    linkEl.href = settingsUrl;
    linkEl.textContent = `Generate a token on ${target.host} ↗`;
    dialog.querySelector('#git-token-input').placeholder = `Paste access token for ${scopeLabel}...`;
    dialog.querySelector('#git-modal-scope').textContent = `Restrict this token to repositories under ${scopeLabel}`;
    dialog.querySelector('#git-ignore-host').textContent = `Ignore ${target.host}`;

    document.body.appendChild(dialog);
    const cleanup = result => { dialog.close(); dialog.remove(); resolve(result); };

    dialog.querySelector('#git-cancel-btn').addEventListener('click', () => cleanup(false));
    dialog.addEventListener('cancel', () => cleanup(false));

    dialog.querySelector('#git-ignore-repo').addEventListener('click', async () => {
      if (!gitSettings.ignoredRepos.includes(repoKey)) gitSettings.ignoredRepos.push(repoKey);
      await persistGitSettings();
      cleanup(false);
    });

    dialog.querySelector('#git-ignore-host').addEventListener('click', async () => {
      if (!gitSettings.ignoredHosts.includes(target.host)) gitSettings.ignoredHosts.push(target.host);
      await persistGitSettings();
      cleanup(false);
    });

    dialog.querySelector('#git-save-token-btn').addEventListener('click', async () => {
      const tokenVal = dialog.querySelector('#git-token-input').value.trim();
      if (!tokenVal) return;

      const saveTokenBtn = dialog.querySelector('#git-save-token-btn');
      saveTokenBtn.disabled = true;
      saveTokenBtn.textContent = 'Verifying...';

      const ownerLogin = await fetchAuthenticatedUser(target.provider, target.webOrigin, tokenVal);
      const tokenKey = getTokenKey(target) || (ownerLogin ? `${target.host}/${ownerLogin.toLowerCase()}` : target.host);

      gitSettings.tokens[tokenKey] = tokenVal;
      gitSettings.onlyOwnRepos[tokenKey] = dialog.querySelector('#git-only-own-check').checked;
      gitSettings.tokenOwners[tokenKey] = owner || (ownerLogin ? ownerLogin.toLowerCase() : '');

      await persistGitSettings();
      cleanup(true);
    });

    dialog.showModal();
    dialog.querySelector('#git-token-input').focus();
  });
}

async function handleGitSaveClick(side) {
  const gitMeta = ACTIVE_GIT_META[side];
  if (!gitMeta) return;

  const { target } = gitMeta;
  let { token } = resolveTokenForTarget(target);

  // No token OR active token lacks write access to this repo/org -> open token modal
  if (!token || gitMeta.canWrite === false) {
    const saved = await openGitAuthModal(target);
    token = resolveTokenForTarget(target).token;
    if (saved && token) {
      const check = await fetchGitFile(target, token).catch(() => null);
      if (check) {
        gitMeta.sha = check.sha;
        gitMeta.canWrite = check.canWrite;
        updateSaveIndicator(side);
      }
    }
    return;
  }

  // Authenticated state -> prompt for commit message and push
  const fileName = target.path.split('/').pop();
  const defaultMsg = `Update ${fileName}`;
  const commitMsg = prompt(`Commit to ${target.branch} (${target.host}):`, defaultMsg);
  if (commitMsg === null) return;

  const baseMsg = commitMsg.trim() || defaultMsg;
  const finalMsg = baseMsg.endsWith('via goodDiff') ? baseMsg : `${baseMsg} via goodDiff`;

  // If file was originally loaded unauthenticated (e.g., raw URL), fetch current SHA first
  if (!gitMeta.sha && (target.provider === 'github' || target.provider === 'gitea')) {
    const latest = await fetchGitFile(target, token);
    gitMeta.sha = latest.sha;
  }

  const model = side === 'a' ? originalModel : modifiedModel;
  const newContent = model.getValue();
  const { newSha } = await commitGitFile(
    target,
    token,
    newContent,
    finalMsg,
    gitMeta.sha
  );

  gitMeta.sha = newSha;
  gitMeta.lastSavedText = newContent;
  updateSaveIndicator(side);
}

// 5. Diff Navigation (First, Skip Prev, Prev, Next, Skip Next, Last)
let currentDiffIndex = -1;
const diffCounterEl = document.getElementById('diffCounter');

function getChanges() {
  return diffEditor.getLineChanges() || [];
}

function updateCounterUI() {
  const changes = getChanges();
  if (changes.length === 0) {
    currentDiffIndex = -1;
    diffCounterEl.textContent = '0 / 0';
  } else {
    if (currentDiffIndex >= changes.length) currentDiffIndex = changes.length - 1;
    const displayIdx = currentDiffIndex >= 0 ? currentDiffIndex + 1 : 0;
    diffCounterEl.textContent = `${displayIdx} / ${changes.length}`;
  }

  document.querySelectorAll('.diff-marker').forEach(m => {
    m.classList.toggle('active', Number(m.dataset.chunkIndex) === currentDiffIndex);
  });
}

function goToIndex(index) {
  const changes = getChanges();
  if (!changes.length) return;

  currentDiffIndex = ((index % changes.length) + changes.length) % changes.length;
  const meta = extractChunkMeta(changes[currentDiffIndex]);

  centerScrollToLines(meta.origTargetLine, meta.modTargetLine, meta.origIsEmpty);
  updateCounterUI();
}

// 6. Custom Chunk-Positioned 3-Column Gutter Controls (Prev/Next Anchor Lines + 24px Empty-Orig Offset)
function extractChunkMeta(change) {
  const origStart = change.originalStartLineNumber || 0;
  const origEnd = change.originalEndLineNumber || 0;
  const modStart = change.modifiedStartLineNumber || 0;
  const modEnd = change.modifiedEndLineNumber || 0;

  const origIsEmpty = origEnd === 0 || origStart > origEnd;
  const modIsEmpty = modEnd === 0 || modStart > modEnd;

  let emptySide = 'none';
  if (origIsEmpty && !modIsEmpty) emptySide = 'original';
  else if (!origIsEmpty && modIsEmpty) emptySide = 'modified';

  const origTargetLine = Math.max(1, origStart > 0 ? origStart : modStart);
  const modTargetLine = Math.max(1, modStart > 0 ? modStart : origStart);

  return {
    origStart,
    origEnd,
    origLines: origIsEmpty ? 0 : Math.max(0, origEnd - origStart + 1),
    modStart,
    modEnd,
    modLines: modIsEmpty ? 0 : Math.max(0, modEnd - modStart + 1),
    origIsEmpty,
    modIsEmpty,
    emptySide,
    isBlankInsertion: origIsEmpty || modIsEmpty,
    origTargetLine,
    modTargetLine,
  };
}

let isSwapping = false;

function renderCustomGutterControls() {
  if (isSwapping) return;

  const gutterEl = document.querySelector('#diff-container .gutter.monaco-editor');
  if (!gutterEl) return;

  const changes = getChanges();
  const total = changes.length;

  const existingBars = new Map();
  gutterEl.querySelectorAll('.chunk-bar').forEach(bar => {
    const idx = Number(bar.getAttribute('data-chunk-index'));
    if (!Number.isNaN(idx)) existingBars.set(idx, bar);
  });

  if (!total) {
    existingBars.forEach(bar => bar.remove());
    return;
  }

  const modScrollTop = modifiedEditor.getScrollTop();
  const gutterHeight = gutterEl.clientHeight;
  const activeIndices = new Set();

  changes.forEach((change, idx) => {
    activeIndices.add(idx);
    const curr = extractChunkMeta(change);
    const top = modifiedEditor.getTopForLineNumber(curr.modTargetLine) - modScrollTop;

    const prevIdx = (idx - 1 + total) % total;
    const nextIdx = (idx + 1) % total;
    const prev = extractChunkMeta(changes[prevIdx]);
    const next = extractChunkMeta(changes[nextIdx]);

    const sharedData = {
      'data-chunk-index': idx,
      'data-total-chunks': total,
      'data-orig-start': curr.origStart,
      'data-orig-end': curr.origEnd,
      'data-orig-line-count': curr.origLines,
      'data-orig-empty': String(curr.origIsEmpty),
      'data-mod-start': curr.modStart,
      'data-mod-end': curr.modEnd,
      'data-mod-line-count': curr.modLines,
      'data-mod-empty': String(curr.modIsEmpty),
      'data-empty-side': curr.emptySide,
      'data-is-blank-insertion': String(curr.isBlankInsertion),

      'data-prev-index': prevIdx,
      'data-prev-orig-anchor-line': prev.origTargetLine,
      'data-prev-mod-anchor-line': prev.modTargetLine,
      'data-prev-orig-empty': String(prev.origIsEmpty),
      'data-prev-mod-empty': String(prev.modIsEmpty),
      'data-prev-is-blank-insertion': String(prev.isBlankInsertion),
      'data-prev-empty-side': prev.emptySide,

      'data-next-index': nextIdx,
      'data-next-orig-anchor-line': next.origTargetLine,
      'data-next-mod-anchor-line': next.modTargetLine,
      'data-next-orig-empty': String(next.origIsEmpty),
      'data-next-mod-empty': String(next.modIsEmpty),
      'data-next-is-blank-insertion': String(next.isBlankInsertion),
      'data-next-empty-side': next.emptySide,
    };

    const applyData = el => {
      if (!el) return;
      Object.entries(sharedData).forEach(([k, v]) => el.setAttribute(k, v));
    };

    let bar = existingBars.get(idx);

    if (!bar) {
      bar = document.createElement('div');
      bar.className = 'chunk-bar';
      bar.tabIndex = 0;

      const btnL2R = document.createElement('button');
      btnL2R.className = 'cb-l2r';
      btnL2R.textContent = '❯';
      btnL2R.setAttribute('data-action', 'merge-l2r');

      const navCol = document.createElement('div');
      navCol.className = 'cb-nav';

      const btnUp = document.createElement('button');
      btnUp.className = 'cb-up';
      btnUp.textContent = '▲';
      btnUp.setAttribute('data-action', 'nav-prev');

      const btnDn = document.createElement('button');
      btnDn.className = 'cb-dn';
      btnDn.textContent = '▼';
      btnDn.setAttribute('data-action', 'nav-next');

      navCol.append(btnUp, btnDn);

      const btnR2L = document.createElement('button');
      btnR2L.className = 'cb-r2l';
      btnR2L.textContent = '❮';
      btnR2L.setAttribute('data-action', 'merge-r2l');

      bar.append(btnL2R, navCol, btnR2L);
      gutterEl.appendChild(bar);
    }

    const isOutOfBounds = top < -24 || top > gutterHeight;
    bar.style.display = isOutOfBounds ? 'none' : 'flex';
    bar.style.top = `${top}px`;

    const btnL2R = bar.querySelector('.cb-l2r');
    const btnR2L = bar.querySelector('.cb-r2l');
    const btnUp = bar.querySelector('.cb-up');
    const btnDn = bar.querySelector('.cb-dn');
    const navCol = bar.querySelector('.cb-nav');

    btnL2R?.setAttribute('title', `Chunk #${idx + 1}: Merge Left → Right`);
    btnR2L?.setAttribute('title', `Chunk #${idx + 1}: Merge Right → Left`);
    btnUp?.setAttribute('title', `Prev Diff (#${prevIdx + 1} @ line ${prev.modTargetLine})`);
    btnDn?.setAttribute('title', `Next Diff (#${nextIdx + 1} @ line ${next.modTargetLine})`);

    applyData(bar);
    applyData(btnL2R);
    applyData(btnR2L);
    applyData(btnUp);
    applyData(btnDn);
    applyData(navCol);
  });

  existingBars.forEach((bar, idx) => {
    if (!activeIndices.has(idx)) bar.remove();
  });

  if (keepChunkBarFocused && !document.activeElement?.closest('.monaco-editor .inputarea')) {
    focusCurrentChunkBar();
  }
}

let keepChunkBarFocused = false;

[originalEditor, modifiedEditor].forEach(ed => {
  ed.onDidFocusEditorWidget(() => { keepChunkBarFocused = false; });
  ed.onDidFocusEditorText(() => { keepChunkBarFocused = false; });
});

function focusCurrentChunkBar() {
  if (!keepChunkBarFocused || currentDiffIndex < 0) return;
  const bar = document.querySelector(`.chunk-bar[data-chunk-index="${currentDiffIndex}"]`);
  if (bar && document.activeElement !== bar) {
    bar.focus({ preventScroll: true });
  }
}

function centerScrollToLines(origLine, modLine, pullUpExtra = false) {
  keepChunkBarFocused = true;

  if (modLine) {
    modifiedEditor.revealLineInCenter(Number(modLine));
    if (pullUpExtra) {
      modifiedEditor.setScrollTop(Math.max(0, modifiedEditor.getScrollTop() + 24));
    }
  }
  if (origLine) {
    originalEditor.revealLineInCenter(Number(origLine));
    if (pullUpExtra) {
      originalEditor.setScrollTop(Math.max(0, originalEditor.getScrollTop() + 24));
    }
  }

  renderCustomGutterControls();

  // If asymmetric line-wrapping between left/right shifted the active chunk-bar off-center,
  // nudge scrollTop by the exact pixel delta so the chunk-bar lands at viewport center
  if (currentDiffIndex >= 0) {
    const gutterEl = document.querySelector('#diff-container .gutter.monaco-editor');
    const bar = gutterEl?.querySelector(`.chunk-bar[data-chunk-index="${currentDiffIndex}"]`);
    if (gutterEl && bar && bar.style.display !== 'none') {
      const targetCenter = gutterEl.clientHeight * 0.5;
      const actualBarTop = parseFloat(bar.style.top) || 0;
      const delta = actualBarTop - targetCenter;
      if (Math.abs(delta) > 24 && Math.abs(delta) < 160) {
        const nextTop = Math.max(0, modifiedEditor.getScrollTop() + delta);
        modifiedEditor.setScrollTop(nextTop);
        originalEditor.setScrollTop(nextTop);
        renderCustomGutterControls();
      }
    }
  }

  requestAnimationFrame(() => focusCurrentChunkBar());
}

const ARROW_TO_BTN = {
  ArrowRight: '.cb-l2r',
  ArrowLeft: '.cb-r2l',
  ArrowUp: '.cb-up',
  ArrowDown: '.cb-dn',
};

function isEditableOrControlFocused() {
  const el = document.activeElement;
  if (!el || el === document.body || el === document.documentElement) return false;
  return Boolean(
    el.closest('input, textarea, select, dialog, .monaco-editor, .url-recent-dropdown, #dropdown.menu-open')
  );
}

function refocusChunkBarFromViewport() {
  const changes = getChanges();
  if (!changes.length) return false;

  const gutterEl = document.querySelector('#diff-container .gutter.monaco-editor');
  if (!gutterEl) return false;

  const gutterRect = gutterEl.getBoundingClientRect();
  const centerY = gutterRect.top + gutterRect.height * 0.5;

  // 1. Find visible .chunk-bar inside the viewport closest to vertical center
  let bestIdx = -1;
  let bestDist = Infinity;

  gutterEl.querySelectorAll('.chunk-bar').forEach(bar => {
    if (bar.style.display === 'none') return;
    const rect = bar.getBoundingClientRect();
    const isInsideViewport = rect.bottom > gutterRect.top && rect.top < gutterRect.bottom;
    if (!isInsideViewport) return;

    const barCenterY = rect.top + rect.height * 0.5;
    const dist = Math.abs(barCenterY - centerY);
    if (dist < bestDist) {
      bestDist = dist;
      bestIdx = Number(bar.getAttribute('data-chunk-index'));
    }
  });

  if (bestIdx >= 0) {
    goToIndex(bestIdx);
    return true;
  }

  // 2. Fallback: find the next diff below the current viewport
  const viewportBottom = modifiedEditor.getScrollTop() + gutterEl.clientHeight;
  const nextBelowIdx = changes.findIndex(change => {
    const meta = extractChunkMeta(change);
    return modifiedEditor.getTopForLineNumber(meta.modTargetLine) >= viewportBottom;
  });

  if (nextBelowIdx !== -1) {
    goToIndex(nextBelowIdx);
    return true;
  }

  // 3. Final fallback: jump to the first diff
  goToIndex(0);
  return true;
}

window.addEventListener('keydown', e => {
  if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;

  if (e.key === 'Escape') {
    dismissPopups();
    e.preventDefault();
    return;
  }

  const activeBar = document.activeElement?.closest('.chunk-bar');

  if (activeBar) {
    e.preventDefault();
    return;
  }

  // Prevent browser scroll on arrow keydown when we're about to refocus a chunk-bar on keyup
  if (ARROW_TO_BTN[e.key] && !isEditableOrControlFocused() && getChanges().length > 0) {
    e.preventDefault();
  }
});

window.addEventListener('keyup', e => {
  if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;

  const btnSelector = ARROW_TO_BTN[e.key];
  if (!btnSelector) return;

  const activeBar = document.activeElement?.closest('.chunk-bar');

  // If a .chunk-bar is already focused, trigger its directional action
  if (activeBar) {
    e.preventDefault();
    activeBar.querySelector(btnSelector)?.click();
    return;
  }

  // Otherwise, single-action refocus on keyup (no merge/nav click fired yet)
  if (!isEditableOrControlFocused() && refocusChunkBarFromViewport()) {
    e.preventDefault();
  }
});

// Event Delegation for Custom Gutter Controls & Marker Rail
document.getElementById('diff-container').addEventListener('click', e => {
  const marker = e.target.closest('.diff-marker');

  if (marker) {
    e.preventDefault();
    e.stopPropagation();
    goToIndex(Number(marker.dataset.chunkIndex));
    return;
  }

  const btn = e.target.closest('button[data-action]');
  if (!btn) return;
  e.preventDefault();
  e.stopPropagation();

  const action = btn.getAttribute('data-action');
  const chunkIndex = Number(btn.getAttribute('data-chunk-index'));
  currentDiffIndex = chunkIndex;

  if (action === 'nav-prev') {
    const origAnchor = Number(btn.getAttribute('data-prev-orig-anchor-line'));
    const modAnchor = Number(btn.getAttribute('data-prev-mod-anchor-line'));
    const prevOrigEmpty = btn.getAttribute('data-prev-orig-empty') === 'true';
    currentDiffIndex = Number(btn.getAttribute('data-prev-index'));
    centerScrollToLines(origAnchor, modAnchor, prevOrigEmpty);
    updateCounterUI();
  } else if (action === 'nav-next') {
    const origAnchor = Number(btn.getAttribute('data-next-orig-anchor-line'));
    const modAnchor = Number(btn.getAttribute('data-next-mod-anchor-line'));
    const nextOrigEmpty = btn.getAttribute('data-next-orig-empty') === 'true';
    currentDiffIndex = Number(btn.getAttribute('data-next-index'));
    centerScrollToLines(origAnchor, modAnchor, nextOrigEmpty);
    updateCounterUI();
  } else if (action === 'merge-l2r' || action === 'merge-r2l') {
    const dir = action === 'merge-l2r' ? 'L2R' : 'R2L';
    const totalBefore = Number(btn.getAttribute('data-total-chunks'));
    const wasLast = chunkIndex === totalBefore - 1;

    mergeCurrentDiff(dir);

    setTimeout(() => {
      const changesAfter = getChanges();
      if (changesAfter.length > 0) {
        currentDiffIndex = wasLast ? 0 : Math.min(chunkIndex, changesAfter.length - 1);
        const targetMeta = extractChunkMeta(changesAfter[currentDiffIndex]);
        centerScrollToLines(
          targetMeta.origTargetLine,
          targetMeta.modTargetLine,
          targetMeta.origIsEmpty
        );
        updateCounterUI();
      }
    }, 500);
  }
});

diffEditor.onDidUpdateDiff(() => {
  updateCounterUI();
  renderCustomGutterControls();
  updateMarkers();

  if (pendingFirstDiffJump || history.pendingJumpAfterDiff) {
    pendingFirstDiffJump = false;
    history.pendingJumpAfterDiff = false;
    if (getChanges().length > 0) {
      requestAnimationFrame(() => {
        goToIndex(0);
      });
    }
  }
});

modifiedEditor.onDidScrollChange(() => renderCustomGutterControls());
originalEditor.onDidScrollChange(() => renderCustomGutterControls());
modifiedEditor.onDidLayoutChange(() => {
  renderCustomGutterControls();
  updateMarkers();
});
originalEditor.onDidLayoutChange(() => updateMarkers());

// 7. Bi-Directional Line-Accurate Merge Helper (Preserves Undo Stack)
function getLinesBlock(model, startLine, endLine) {
  if (endLine === 0 || endLine < startLine) return '';
  const lines = [];
  for (let i = startLine; i <= endLine; i++) {
    lines.push(model.getLineContent(i));
  }
  return lines.join('\n');
}

function buildReplaceOperation(targetModel, targetStart, targetEnd, sourceText) {
  const totalLines = targetModel.getLineCount();

  if (targetEnd === 0 || targetEnd < targetStart) {
    if (targetStart === 0) {
      return {
        range: new monaco.Range(1, 1, 1, 1),
        text: sourceText + (totalLines > 0 && targetModel.getLineContent(1) !== '' ? '\n' : '')
      };
    }
    const lineLen = targetModel.getLineMaxColumn(targetStart);
    return {
      range: new monaco.Range(targetStart, lineLen, targetStart, lineLen),
      text: `\n${sourceText}`
    };
  }

  if (sourceText === '') {
    if (targetEnd < totalLines) {
      return { range: new monaco.Range(targetStart, 1, targetEnd + 1, 1), text: '' };
    } else if (targetStart > 1) {
      const prevLineLen = targetModel.getLineMaxColumn(targetStart - 1);
      return {
        range: new monaco.Range(targetStart - 1, prevLineLen, targetEnd, targetModel.getLineMaxColumn(targetEnd)),
        text: ''
      };
    } else {
      return {
        range: new monaco.Range(1, 1, totalLines, targetModel.getLineMaxColumn(totalLines)),
        text: ''
      };
    }
  }

  return {
    range: new monaco.Range(targetStart, 1, targetEnd, targetModel.getLineMaxColumn(targetEnd)),
    text: sourceText
  };
}

let isMerging = false;

function mergeCurrentDiff(direction) {
  const changes = getChanges();
  if (!changes.length) return;
  if (currentDiffIndex < 0) currentDiffIndex = 0;

  const c = changes[currentDiffIndex];
  const preMergeMeta = extractChunkMeta(c);
  const anchor = {
    origLine: preMergeMeta.origTargetLine,
    modLine: preMergeMeta.modTargetLine,
    origEmpty: preMergeMeta.origIsEmpty
  };

  isMerging = true;
  try {
    if (direction === 'L2R') {
      const srcText = getLinesBlock(originalModel, c.originalStartLineNumber, c.originalEndLineNumber);
      const op = buildReplaceOperation(modifiedModel, c.modifiedStartLineNumber, c.modifiedEndLineNumber, srcText);
      modifiedEditor.executeEdits('merge-l2r', [op]);
    } else {
      const srcText = getLinesBlock(modifiedModel, c.modifiedStartLineNumber, c.modifiedEndLineNumber);
      const op = buildReplaceOperation(originalModel, c.originalStartLineNumber, c.originalEndLineNumber, srcText);
      originalEditor.executeEdits('merge-r2l', [op]);
    }
  } finally {
    isMerging = false;
  }

  history.commit('merge', anchor);
}

// ============================================================================
// 8. Toolbar, URL Fetcher & Local File Picker with Unified Recent History
// ============================================================================
function probeCenterAnchor(editor) {
  const dom = editor.getDomNode();
  const rect = dom.getBoundingClientRect();
  const layout = editor.getLayoutInfo();
  const centerY = Math.round(rect.height * 0.5);
  const hit = editor.getTargetAtClientPoint(
    rect.left + layout.contentLeft + 12,
    rect.top + centerY
  );
  const line = hit?.position?.lineNumber || editor.getVisibleRanges()?.at(0)?.startLineNumber || 1;
  const col = hit?.position?.column || 1;
  return { centerY, line, col };
}

function lockScrollUntilConverged(origAnchor, modAnchor, maxMs = 200) {
  const start = performance.now();

  const pinBoth = () => {
    const targetOrigTop = Math.max(
      0,
      originalEditor.getTopForPosition(origAnchor.line, origAnchor.col) - origAnchor.centerY
    );
    const targetModTop = Math.max(
      0,
      modifiedEditor.getTopForPosition(modAnchor.line, modAnchor.col) - modAnchor.centerY
    );

    originalEditor.setScrollTop(targetOrigTop, monaco.editor.ScrollType.Immediate);
    modifiedEditor.setScrollTop(targetModTop, monaco.editor.ScrollType.Immediate);
    renderCustomGutterControls();
    updateMarkers();
  };

  const tick = () => {
    const converged = originalEditor.getScrollHeight() === modifiedEditor.getScrollHeight();
    pinBoth();
    if (!converged && performance.now() - start < maxMs) {
      requestAnimationFrame(tick);
    }
  };

  requestAnimationFrame(tick);
}

// Swap Left & Right Panels
const swapBtn = document.getElementById('swapBtn');
if (swapBtn) {
  swapBtn.addEventListener('click', e => {
    e.preventDefault();
    const leftText = originalModel.getValue();
    const rightText = modifiedModel.getValue();
    if (leftText === rightText) return;

    const preOrig = probeCenterAnchor(originalEditor);
    const preMod = probeCenterAnchor(modifiedEditor);
    const lockedScrollTop = modifiedEditor.getScrollTop();
    const anchor = history.getCurrentAnchor();

    if (history.typingTimer) history.commit('typing');

    isSwapping = true;
    let diffUpdated = false;

    const finishSwap = () => {
      if (diffUpdated) return;
      diffUpdated = true;
      isSwapping = false;
      diffSub.dispose();

      const targetOrigTop = Math.max(
        0,
        originalEditor.getTopForPosition(preMod.line, preMod.col) - preMod.centerY
      );
      const targetModTop = Math.max(
        0,
        modifiedEditor.getTopForPosition(preOrig.line, preOrig.col) - preOrig.centerY
      );
      originalEditor.setScrollTop(targetOrigTop, monaco.editor.ScrollType.Immediate);
      modifiedEditor.setScrollTop(targetModTop, monaco.editor.ScrollType.Immediate);
      renderCustomGutterControls();
      updateMarkers();
    };

    const diffSub = diffEditor.onDidUpdateDiff(finishSwap);

    history.isRestoring = true;
    originalModel.setValue(rightText);
    modifiedModel.setValue(leftText);
    history.isRestoring = false;

    history.commit('swap', anchor);
    updateSaveIndicator('a');
    updateSaveIndicator('b');

    originalEditor.setScrollTop(lockedScrollTop, monaco.editor.ScrollType.Immediate);
    modifiedEditor.setScrollTop(lockedScrollTop, monaco.editor.ScrollType.Immediate);

    const start = performance.now();
    const holdScrollTick = () => {
      if (!diffUpdated) {
        originalEditor.setScrollTop(lockedScrollTop, monaco.editor.ScrollType.Immediate);
        modifiedEditor.setScrollTop(lockedScrollTop, monaco.editor.ScrollType.Immediate);

        if (performance.now() - start < 350) {
          requestAnimationFrame(holdScrollTick);
        } else {
          finishSwap();
        }
      }
    };
    requestAnimationFrame(holdScrollTick);
  });
}

// Word Wrap Toggle (#word-wrap)
const wordWrapBtn = document.getElementById('word-wrap');
if (wordWrapBtn) {
  document.documentElement.classList.toggle('unwrapped', !isWordWrap);
  wordWrapBtn.setAttribute('aria-pressed', String(isWordWrap));

  wordWrapBtn.addEventListener('click', e => {
    e.preventDefault();

    const preOrig = probeCenterAnchor(originalEditor);
    const preMod = probeCenterAnchor(modifiedEditor);

    isWordWrap = !isWordWrap;
    localStorage.setItem(WRAP_STORAGE_KEY, String(isWordWrap));
    const wrapMode = isWordWrap ? 'on' : 'off';

    diffEditor.updateOptions({ diffWordWrap: wrapMode });
    document.documentElement.classList.toggle('unwrapped', !isWordWrap);
    wordWrapBtn.setAttribute('aria-pressed', String(isWordWrap));

    lockScrollUntilConverged(preOrig, preMod);
  });
}

// Undo & Redo (#undo, #redo)
const undoBtn = document.getElementById('undo');
if (undoBtn) {
  undoBtn.addEventListener('click', e => {
    e.preventDefault();
    history.undo();
  });
}

const redoBtn = document.getElementById('redo');
if (redoBtn) {
  redoBtn.addEventListener('click', e => {
    e.preventDefault();
    history.redo();
  });
}

// Copy Buttons (.copyBtn with data-side="a" or "b")
document.querySelectorAll('.copyBtn').forEach(btn => {
  btn.addEventListener('click', async e => {
    e.preventDefault();
    const side = btn.dataset.side;
    const text = side === 'a' ? originalModel.getValue() : modifiedModel.getValue();
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      const ta = document.createElement('textarea');
      ta.value = text;
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      ta.remove();
    }
  });
});

// Clear All (#clearAll)
const clearAllBtn = document.getElementById('clearAll');
if (clearAllBtn) {
  clearAllBtn.addEventListener('click', e => {
    e.preventDefault();
    if (!confirm('Clear both editors and wipe undo/redo history?')) return;

    clearTimeout(history.typingTimer);
    clearTimeout(history.actionTimer);
    history.isRestoring = true;
    pendingFirstDiffJump = false;
    history.pendingJumpAfterDiff = false;

    originalEditor.executeEdits('clear-all', [
      { range: originalModel.getFullModelRange(), text: '' }
    ]);
    modifiedEditor.executeEdits('clear-all', [
      { range: modifiedModel.getFullModelRange(), text: '' }
    ]);

    history.stack = [
      {
        orig: '',
        mod: '',
        type: 'init',
        anchor: { origLine: 1, modLine: 1, origEmpty: false }
      }
    ];
    history.index = 0;
    history.isRestoring = false;

    document.querySelectorAll('.url-input').forEach(inp => {
      inp.value = '';
      delete inp.dataset.handleId;
    });
    ACTIVE_GIT_META.a = null;
    ACTIVE_GIT_META.b = null;
    resetSaveBaseline('a', null);
    resetSaveBaseline('b', null);

    originalEditor.setScrollTop(0);
    modifiedEditor.setScrollTop(0);
    setBothLanguages('plaintext');
    originalEditor.focus();
  });
}

if (langSelect) {
  langSelect.addEventListener('change', e => setBothLanguages(e.target.value));
}

const URL_HISTORY_KEY = 'recent-urls';
const HANDLE_DB_NAME = 'file-handles-db';
const HANDLE_STORE_NAME = 'handles';

function openHandleDB() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(HANDLE_DB_NAME, 1);
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains(HANDLE_STORE_NAME)) {
        req.result.createObjectStore(HANDLE_STORE_NAME);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function saveFileHandle(key, handle) {
  const db = await openHandleDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(HANDLE_STORE_NAME, 'readwrite');
    tx.objectStore(HANDLE_STORE_NAME).put(handle, key);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

async function getFileHandle(key) {
  const db = await openHandleDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(HANDLE_STORE_NAME, 'readonly');
    const req = tx.objectStore(HANDLE_STORE_NAME).get(key);
    req.onsuccess = () => resolve(req.result || null);
    req.onerror = () => reject(req.error);
  });
}

async function deleteFileHandle(key) {
  const db = await openHandleDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(HANDLE_STORE_NAME, 'readwrite');
    tx.objectStore(HANDLE_STORE_NAME).delete(key);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

async function clearAllFileHandles() {
  const db = await openHandleDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(HANDLE_STORE_NAME, 'readwrite');
    tx.objectStore(HANDLE_STORE_NAME).clear();
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

function getRecentEntries() {
  try {
    const raw = JSON.parse(localStorage.getItem(URL_HISTORY_KEY)) || [];
    return raw.map(item => {
      if (typeof item === 'string') {
        const isFile = item.startsWith('file://');
        const cleanName = isFile ? decodeURIComponent(item.split('/').pop().split('#')[0]) : item;
        return {
          id: item,
          type: isFile ? 'file' : 'url',
          name: cleanName,
          url: item,
          displayUrl: item,
          dirIndex: 1,
          customLabel: ''
        };
      }
      return item;
    });
  } catch {
    return [];
  }
}

function saveRecentEntry(entry) {
  const all = getRecentEntries();
  const existing = all.find(item => item.id === entry.id);
  const merged = {
    ...existing,
    ...entry,
    customLabel: entry.customLabel !== undefined ? entry.customLabel : existing?.customLabel || '',
    dirIndex: entry.dirIndex !== undefined ? entry.dirIndex : existing?.dirIndex || 1
  };
  const entries = all.filter(item => item.id !== merged.id);
  entries.unshift(merged);
  if (entries.length > 100) {
    const evicted = entries.slice(100);
    entries.length = 100;
    evicted.forEach(old => {
      if (old.type === 'file') deleteFileHandle(old.id).catch(() => {});
    });
  }
  localStorage.setItem(URL_HISTORY_KEY, JSON.stringify(entries));
}

function updateEntryCustomLabel(id, newLabel) {
  const entries = getRecentEntries();
  const target = entries.find(item => item.id === id);
  if (!target) return;
  target.customLabel = newLabel.trim();
  localStorage.setItem(URL_HISTORY_KEY, JSON.stringify(entries));
}

async function deleteRecentEntry(id) {
  const entries = getRecentEntries().filter(item => item.id !== id);
  localStorage.setItem(URL_HISTORY_KEY, JSON.stringify(entries));
  await deleteFileHandle(id).catch(() => {});
}

async function clearAllRecentHistory() {
  ACTIVE_ENTRY_IDS.a = null;
  ACTIVE_ENTRY_IDS.b = null;
  localStorage.removeItem(URL_HISTORY_KEY);
  await clearAllFileHandles().catch(() => {});
}

async function resolveFileEntryMeta(newHandle) {
  const fileEntries = getRecentEntries().filter(e => e.type === 'file');
  for (const entry of fileEntries) {
    try {
      const existingHandle = await getFileHandle(entry.id);
      if (existingHandle && (await existingHandle.isSameEntry(newHandle))) {
        return { id: entry.id, dirIndex: entry.dirIndex || 1, customLabel: entry.customLabel || '' };
      }
    } catch {}
  }
  const sameNameEntries = fileEntries.filter(e => e.name === newHandle.name);
  const usedIndices = new Set(sameNameEntries.map(e => e.dirIndex || 1));
  let nextDirIndex = 1;
  while (usedIndices.has(nextDirIndex)) nextDirIndex++;
  return {
    id: `file-handle://${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    dirIndex: nextDirIndex,
    customLabel: ''
  };
}

function formatFileMeta(size, lastModified) {
  const parts = [];
  if (typeof size === 'number') {
    if (size < 1024) parts.push(`${size} B`);
    else if (size < 1024 * 1024) parts.push(`${(size / 1024).toFixed(1)} KB`);
    else parts.push(`${(size / (1024 * 1024)).toFixed(1)} MB`);
  }
  if (typeof lastModified === 'number') {
    const d = new Date(lastModified);
    parts.push(d.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }));
  }
  return parts.length ? ` (${parts.join(' • ')})` : '';
}

function formatEntryTag(entry) {
  if (entry.customLabel) return ` [${entry.customLabel}]`;
  if (entry.type === 'file' && entry.dirIndex > 1) return ` #directory-${entry.dirIndex}`;
  return '';
}

const FALLBACK_GLOBE_SVG =
  `data:image/svg+xml,${
  encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16" fill="#888888"><path d="M8 0a8 8 0 1 1 0 16A8 8 0 0 1 8 0ZM5.78 8.75a9.64 9.64 0 0 0 1.363 4.177c.255.426.542.832.857 1.215.245-.296.551-.705.857-1.215A9.64 9.64 0 0 0 10.22 8.75Zm4.44-1.5a9.64 9.64 0 0 0-1.363-4.177c-.307-.51-.612-.919-.857-1.215a9.927 9.927 0 0 0-.857 1.215A9.64 9.64 0 0 0 5.78 7.25Zm-5.944 1.5H1.543a6.507 6.507 0 0 0 4.666 5.5c-.123-.181-.24-.365-.352-.552-.715-1.192-1.437-2.874-1.581-4.948Zm-2.733-1.5h2.733c.144-2.074.866-3.756 1.58-4.948.12-.197.237-.381.353-.552a6.507 6.507 0 0 0-4.666 5.5Zm10.181 1.5c-.144 2.074-.866 3.756-1.58 4.948-.12.197-.237.381-.353.552a6.507 6.507 0 0 0 4.666-5.5Zm2.733-1.5a6.507 6.507 0 0 0-4.666-5.5c.123.181.24.365.353.552.714 1.192 1.436 2.874 1.58 4.948Z"/></svg>'
  )}`;

const FILE_ICON_SVG =
  '<svg class="url-recent-file-icon" width="14" height="14" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><path d="M2 1.75C2 .784 2.784 0 3.75 0h6.586c.464 0 .909.184 1.237.513l2.914 2.914c.329.328.513.773.513 1.237v9.586A1.75 1.75 0 0 1 13.25 16h-9.5A1.75 1.75 0 0 1 2 14.25Zm1.75-.25a.25.25 0 0 0-.25.25v12.5c0 .138.112.25.25.25h9.5a.25.25 0 0 0 .25-.25V6h-2.75A1.75 1.75 0 0 1 9 4.25V1.5Zm6.75.062V4.25c0 .138.112.25.25.25h2.688l-.011-.013-2.914-2.914-.013-.011Z"/></svg>';

const PAIR_ICON_SVG =
  '<svg width="12" height="12" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><path d="M0 2.75C0 1.784.784 1 1.75 1h12.5c.966 0 1.75.784 1.75 1.75v10.5A1.75 1.75 0 0 1 14.25 15H1.75A1.75 1.75 0 0 1 0 13.25ZM1.75 2.5a.25.25 0 0 0-.25.25v10.5c0 .138.112.25.25.25h5.5v-11Zm7 0v11h5.5a.25.25 0 0 0 .25-.25V2.75a.25.25 0 0 0-.25-.25Z"/></svg>';

function getFaviconUrl(pageUrl) {
  if (typeof chrome === 'undefined' || !chrome.runtime?.id) return '';
  const faviconUrl = new URL(`chrome-extension://${chrome.runtime.id}/_favicon/`);
  faviconUrl.searchParams.append('pageUrl', pageUrl);
  faviconUrl.searchParams.append('size', '16');
  return faviconUrl.href;
}

function getGoogleFaviconUrl(pageUrl) {
  try {
    const { hostname } = new URL(pageUrl);
    return `https://www.google.com/s2/favicons?domain=${encodeURIComponent(hostname)}&sz=32`;
  } catch {
    return '';
  }
}

function createUrlFaviconImg(pageUrl) {
  const img = document.createElement('img');
  img.className = 'url-recent-favicon';
  img.width = 14;
  img.height = 14;
  img.alt = '';
  img.loading = 'lazy';

  const chromeSrc = getFaviconUrl(pageUrl);
  const googleSrc = getGoogleFaviconUrl(pageUrl) || FALLBACK_GLOBE_SVG;

  img.src = chromeSrc || googleSrc;

  img.addEventListener('error', function onErr() {
    if (img.dataset.fallback === 'google') {
      img.removeEventListener('error', onErr);
      img.src = FALLBACK_GLOBE_SVG;
    } else {
      img.dataset.fallback = 'google';
      img.src = googleSrc;
    }
  });

  return img;
}

function loadTextIntoMonaco(model, text, filename = '') {
  model.setValue(text);
  if (langSelect && langSelect.value === 'plaintext') {
    const detected = detectLanguageFromText(text, filename);
    if (detected) setBothLanguages(detected);
  }
}

const SAVED_DISK_TEXT = { a: null, b: null };
const ACTIVE_GIT_META = { a: null, b: null };
const ACTIVE_ENTRY_IDS = { a: null, b: null };

function recordSideSource(side, id) {
  ACTIVE_ENTRY_IDS[side] = id || null;
  const idA = ACTIVE_ENTRY_IDS.a;
  const idB = ACTIVE_ENTRY_IDS.b;
  if (!idA || !idB || idA === idB) return;

  const entries = getRecentEntries();
  const entryA = entries.find(e => e.id === idA);
  const entryB = entries.find(e => e.id === idB);
  if (!entryA || !entryB) return;

  entryA.pairedId = idB;
  entryB.pairedId = idA;
  localStorage.setItem(URL_HISTORY_KEY, JSON.stringify(entries));
}

const PROTO = ['https', '//'].join(':');

const PROVIDER_DOCS = {
  github: {
    label: 'GitHub',
    url: [`${PROTO  }github.com`, 'settings', 'personal-access-tokens', 'new'].join('/'),
    hint: 'Choose Repository access, open "Repository permissions", check "Contents", and set it to "Read and write".'
  },
  gitlab: {
    label: 'GitLab',
    url: [`${PROTO  }gitlab.com`, '-', 'user_settings', 'personal_access_tokens'].join('/'),
    hint: 'Create a Personal Access Token with the "write_repository" or "api" scope.'
  },
  bitbucket: {
    label: 'Bitbucket',
    url: `${[`${PROTO  }bitbucket.org`, 'account', 'settings', 'app-passwords'].join('/')  }/`,
    hint: 'Enter "username:app_password" with "Repositories: Write" permission (or a Repo Access Token).'
  },
  gitea: {
    label: 'Gitea / Forgejo',
    url: '',
    hint: 'Open User Settings → Applications and generate a token with "write:repository" permission.'
  }
};

let gitSettings = {
  tokens: {},         // e.g. { "://github.com": "ghp_...", "://github.com": "ghp_..." }
  tokenOwners: {},    // e.g. { "://github.com": "narcolepticinsomniac" }
  onlyOwnRepos: {},   // e.g. { "://github.com": true }
  ignoredHosts: [],   // e.g. ["bitbucket.org"]
  ignoredRepos: []    // e.g. ["://github.com"]
};

function getTokenKey(target) {
  if (!target) return '';
  const owner = getRepoOwner(target);
  return (owner ? `${target.host}/${owner}` : target.host).toLowerCase();
}

function resolveTokenForTarget(target) {
  if (!target) return { key: '', token: '' };
  const scopedKey = getTokenKey(target);
  if (scopedKey && gitSettings.tokens[scopedKey]) {
    return { key: scopedKey, token: gitSettings.tokens[scopedKey] };
  }
  const hostKey = target.host.toLowerCase();
  if (gitSettings.tokens[hostKey]) {
    return { key: hostKey, token: gitSettings.tokens[hostKey] };
  }
  return { key: scopedKey || hostKey, token: '' };
}

async function loadGitSettings() {
  if (typeof chrome !== 'undefined' && chrome.storage?.local) {
    const res = await chrome.storage.local.get({ gitSettings });
    gitSettings = { ...gitSettings, ...res.gitSettings };

    // Migrate legacy host-only keys (e.g. "github.com") to "://github.com<owner>" when owner is known
    let migrated = false;
    for (const key of Object.keys(gitSettings.tokens)) {
      if (!key.includes('/') && gitSettings.tokenOwners[key]) {
        const owner = gitSettings.tokenOwners[key].toLowerCase();
        const scopedKey = `${key.toLowerCase()}/${owner}`;
        if (!gitSettings.tokens[scopedKey]) {
          gitSettings.tokens[scopedKey] = gitSettings.tokens[key];
          gitSettings.tokenOwners[scopedKey] = owner;
          if (key in gitSettings.onlyOwnRepos) {
            gitSettings.onlyOwnRepos[scopedKey] = gitSettings.onlyOwnRepos[key];
          }
        }
        delete gitSettings.tokens[key];
        delete gitSettings.tokenOwners[key];
        delete gitSettings.onlyOwnRepos[key];
        migrated = true;
      }
    }
    if (migrated) await persistGitSettings();
  }
  updateSaveIndicator('a');
  updateSaveIndicator('b');
}

async function persistGitSettings() {
  if (typeof chrome !== 'undefined' && chrome.storage?.local) {
    await chrome.storage.local.set({ gitSettings });
  }
  updateSaveIndicator('a');
  updateSaveIndicator('b');
}

function getRepoKey(target) {
  if (!target) return '';
  const repoSlug = target.projectPath || `${target.owner}/${target.repo}`;
  return `${target.host}/${repoSlug}`.toLowerCase();
}

function getRepoOwner(target) {
  if (!target) return '';
  if (target.owner) return target.owner.toLowerCase();
  if (target.projectPath) return target.projectPath.split('/')[0].toLowerCase();
  return '';
}

function isGitTargetIgnored(target) {
  if (!target) return true;
  if (gitSettings.ignoredHosts.includes(target.host)) return true;
  if (gitSettings.ignoredRepos.includes(getRepoKey(target))) return true;

  const { key } = resolveTokenForTarget(target);
  if (gitSettings.onlyOwnRepos[key]) {
    const knownOwner = gitSettings.tokenOwners[key];
    const repoOwner = getRepoOwner(target);
    if (knownOwner && repoOwner && knownOwner !== repoOwner) return true;
  }
  return false;
}

function updateSaveIndicator(side) {
  const group = document.querySelector(`.url-fetch-group[data-side="${side}"]`);
  if (!group) return;
  const input = group.querySelector('.url-input');
  const saveBtn = group.querySelector('.url-save-btn');
  if (!input || !saveBtn) return;

  const model = side === 'a' ? originalModel : modifiedModel;
  const currentText = model.getValue();

  // Case 1: Local file handle attached
  if (input.dataset.handleId) {
    const isDirty = SAVED_DISK_TEXT[side] !== null && currentText !== SAVED_DISK_TEXT[side];
    saveBtn.classList.remove('needs-auth');
    saveBtn.title = 'Save changes to local file';
    saveBtn.classList.toggle('hidden', !isDirty);
    return;
  }

  // Case 2: Remote Git target attached
  const gitMeta = ACTIVE_GIT_META[side];
  if (gitMeta) {
    const isDirty = currentText !== gitMeta.lastSavedText;
    if (!isDirty || isGitTargetIgnored(gitMeta.target)) {
      saveBtn.classList.add('hidden');
      return;
    }
    const { token } = resolveTokenForTarget(gitMeta.target);
    const hasWriteAccess = Boolean(token) && gitMeta.canWrite !== false;
    saveBtn.classList.toggle('needs-auth', !hasWriteAccess);
    saveBtn.title = hasWriteAccess
      ? `Commit changes to ${gitMeta.target.branch} (${gitMeta.target.host})`
      : `Connect ${PROVIDER_DOCS[gitMeta.target.provider]?.label || 'Git'} token with write access for ${gitMeta.target.owner || gitMeta.target.host}`;
    saveBtn.classList.remove('hidden');
    return;
  }

  saveBtn.classList.add('hidden');
}

function resetSaveBaseline(side, text = null) {
  SAVED_DISK_TEXT[side] = text;
  updateSaveIndicator(side);
}

originalModel.onDidChangeContent(() => updateSaveIndicator('a'));
modifiedModel.onDidChangeContent(() => updateSaveIndicator('b'));
loadGitSettings();

async function loadLocalHandle(handle, meta, model, input) {
  let perm = await handle.queryPermission({ mode: 'read' });
  if (perm !== 'granted') perm = await handle.requestPermission({ mode: 'read' });
  if (perm !== 'granted') throw new Error('Read permission was denied for this local file.');
  const file = await handle.getFile();
  const text = await file.text();
  const displayUrl = `file:///${encodeURI(file.name)}`;
  saveRecentEntry({
    id: meta.id,
    type: 'file',
    name: file.name,
    displayUrl,
    size: file.size,
    lastModified: file.lastModified,
    dirIndex: meta.dirIndex,
    customLabel: meta.customLabel
  });
  const side = input?.closest('.url-fetch-group')?.dataset.side;
  if (input) {
    input.value = displayUrl;
    input.dataset.handleId = meta.id;
  }
  loadTextIntoMonaco(model, text, file.name);
  if (side) {
    resetSaveBaseline(side, text);
    recordSideSource(side, meta.id);
  }
}

async function saveLocalSide(side) {
  const group = document.querySelector(`.url-fetch-group[data-side="${side}"]`);
  const input = group?.querySelector('.url-input');
  const handleId = input?.dataset.handleId;
  if (!handleId) return;

  const handle = await getFileHandle(handleId);
  if (!handle) throw new Error('Local file handle not found. Please re-open the file.');

  let perm = await handle.queryPermission({ mode: 'readwrite' });
  if (perm !== 'granted') perm = await handle.requestPermission({ mode: 'readwrite' });
  if (perm !== 'granted') return; // User declined permission prompt

  const model = side === 'a' ? originalModel : modifiedModel;
  const content = model.getValue();
  const writable = await handle.createWritable();
  await writable.write(content);
  await writable.close();

  const updatedFile = await handle.getFile();
  const existingEntry = getRecentEntries().find(e => e.id === handleId);
  if (existingEntry) {
    saveRecentEntry({
      ...existingEntry,
      size: updatedFile.size,
      lastModified: updatedFile.lastModified
    });
  }

  resetSaveBaseline(side, content);
}

document.querySelectorAll('.url-fetch-group').forEach(group => {
  const side = group.dataset.side;
  const getTargetModel = () => (side === 'a' ? originalModel : modifiedModel);
  const input = group.querySelector('.url-input');
  const loadBtn = group.querySelector('.url-load-btn');
  const clearBtn = group.querySelector('.url-clear-btn');
  const recentBtn = group.querySelector('.url-recent-btn');
  const dropdown = group.querySelector('.url-recent-dropdown');

  const saveBtn = document.createElement('button');
  saveBtn.type = 'button';
  saveBtn.className = 'url-save-btn hidden';
  saveBtn.title = 'Save changes';
  saveBtn.setAttribute('aria-label', 'Save changes');
  saveBtn.innerHTML = '<svg width="12" height="12" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><path d="M1.75 1h10.586c.464 0 .909.184 1.237.513l.914.914c.329.328.513.773.513 1.237v10.586A1.75 1.75 0 0 1 13.25 16H2.75A1.75 1.75 0 0 1 1 14.25V2.75C1 1.784 1.784 1 2.75 1ZM2.5 2.75v11.5c0 .138.112.25.25.25H4v-4.25C4 9.56 4.56 9 5.25 9h5.5c.69 0 1.25.56 1.25 1.25v4.25h1.25a.25.25 0 0 0 .25-.25V3.664a.25.25 0 0 0-.073-.177l-.914-.914a.25.25 0 0 0-.177-.073H11v3.25c0 .69-.56 1.25-1.25 1.25h-3.5C5.56 7 5 6.44 5 5.75V2.5H2.75a.25.25 0 0 0-.25.25Zm4 0v3h3v-3h-3Zm-1 7.75v4h5v-4h-5Z"/></svg>';
  clearBtn.parentNode.insertBefore(saveBtn, clearBtn);

  saveBtn.addEventListener('click', async e => {
    e.preventDefault();
    e.stopPropagation();
    saveBtn.disabled = true;
    try {
      if (input.dataset.handleId) {
        await saveLocalSide(side);
      } else if (ACTIVE_GIT_META[side]) {
        await handleGitSaveClick(side);
      }
    } catch (err) {
      alert(`Save failed: ${err.message}`);
    } finally {
      saveBtn.disabled = false;
    }
  });

  async function fetchUrl(explicitHandleId = null) {
    const url = input.value.trim();
    if (!url) return;
    const handleId = explicitHandleId || (url.startsWith('file://') ? input.dataset.handleId : null);

    if (handleId || url.startsWith('file://')) {
      ACTIVE_GIT_META[side] = null;
      ACTIVE_ENTRY_IDS[side] = null;
      input.disabled = true;
      loadBtn.disabled = true;
      try {
        const lookupId = handleId || url;
        const handle = await getFileHandle(lookupId);
        if (!handle) throw new Error('Local file handle not found. Please re-open it using the folder button.');
        const existingEntry = getRecentEntries().find(e => e.id === lookupId);
        await loadLocalHandle(handle, { id: lookupId, dirIndex: existingEntry?.dirIndex || 1, customLabel: existingEntry?.customLabel || '' }, getTargetModel(), input);
      } catch (err) {
        alert(`Failed to load file: ${err.message}`);
      } finally {
        input.disabled = false;
        loadBtn.disabled = false;
      }
      return;
    }

    let parsedUrl;
    try { parsedUrl = new URL(url); } catch { alert('Please enter a valid URL.'); return; }
    delete input.dataset.handleId;
    resetSaveBaseline(side, null);
    ACTIVE_GIT_META[side] = null;
    ACTIVE_ENTRY_IDS[side] = null;

    input.disabled = true;
    loadBtn.disabled = true;
    try {
      const gitTarget = parseGitUrl(url);
      if (gitTarget) {
        gitTarget.host = parsedUrl.host.toLowerCase();
        gitTarget.webOrigin = parsedUrl.origin;
        if (gitTarget.host.endsWith('githubusercontent.com')) {
          gitTarget.host = 'github.com';
          gitTarget.webOrigin = 'https://github.com';
        }
        const { token } = resolveTokenForTarget(gitTarget);
        const { content, sha, canWrite } = await fetchGitFile(gitTarget, token);
        ACTIVE_GIT_META[side] = { target: gitTarget, sha, lastSavedText: content, canWrite };
        saveRecentEntry({ id: url, type: 'url', url });
        recordSideSource(side, url);
        loadTextIntoMonaco(getTargetModel(), content, gitTarget.path);
        updateSaveIndicator(side);
      } else {
        const res = await fetch(url);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const text = await res.text();
        saveRecentEntry({ id: url, type: 'url', url });
        recordSideSource(side, url);
        loadTextIntoMonaco(getTargetModel(), text, url);
      }
    } catch (err) {
      alert(`Failed to load URL: ${err.message}`);
    } finally {
      input.disabled = false;
      loadBtn.disabled = false;
    }
  }

  function renderRecentDropdown() {
    dropdown.innerHTML = '';
    const entries = getRecentEntries();
    const listContainer = document.createElement('div');
    listContainer.className = 'url-recent-list';
    if (!entries.length) {
      listContainer.innerHTML = '<div class="url-recent-item" style="opacity:0.5;cursor:default;">No recent items</div>';
      dropdown.appendChild(listContainer);
      return;
    }

    entries.forEach(entry => {
      const item = document.createElement('div');
      item.className = 'url-recent-item';
      const labelSpan = document.createElement('span');
      labelSpan.className = 'url-recent-label';
      const textSpan = document.createElement('span');
      textSpan.className = 'url-recent-text';

      const tag = formatEntryTag(entry);
      const isFile = entry.type === 'file';
      const meta = isFile ? formatFileMeta(entry.size, entry.lastModified) : '';

      if (isFile) {
        labelSpan.insertAdjacentHTML('afterbegin', FILE_ICON_SVG);
        textSpan.textContent = `${entry.name}${tag}${meta}`;
      } else {
        labelSpan.appendChild(createUrlFaviconImg(entry.url));
        textSpan.textContent = `${entry.url}${tag}`;
      }

      labelSpan.appendChild(textSpan);
      item.title = `${isFile ? entry.displayUrl : entry.url}${tag}${meta}`;

      item.addEventListener('click', () => {
        input.value = isFile ? entry.displayUrl : entry.url;
        if (isFile) input.dataset.handleId = entry.id;
        else delete input.dataset.handleId;
        dropdown.classList.add('hidden');
        fetchUrl(isFile ? entry.id : null);
      });

      const actions = document.createElement('div');
      actions.className = 'url-recent-actions';

      const pairedEntry = entry.pairedId ? entries.find(item => item.id === entry.pairedId) : null;
      if (pairedEntry) {
        const pairBtn = document.createElement('button');
        pairBtn.type = 'button';
        pairBtn.className = 'url-recent-pair-btn';
        pairBtn.innerHTML = PAIR_ICON_SVG;
        const pairName = pairedEntry.type === 'file' ? pairedEntry.name : pairedEntry.url;
        pairBtn.title = `Open pair in both editors (with ${pairName})`;

        pairBtn.addEventListener('click', e => {
          e.stopPropagation();
          document.querySelectorAll('.url-recent-dropdown').forEach(d => d.classList.add('hidden'));

          // Put clicked entry into the current side's input, and its partner into the opposite side
          const otherSide = side === 'a' ? 'b' : 'a';
          const otherGroup = document.querySelector(`.url-fetch-group[data-side="${otherSide}"]`);
          const otherInput = otherGroup?.querySelector('.url-input');
          const otherLoadBtn = otherGroup?.querySelector('.url-load-btn');

          input.value = isFile ? entry.displayUrl : entry.url;
          if (isFile) input.dataset.handleId = entry.id;
          else delete input.dataset.handleId;

          if (otherInput) {
            const partnerIsFile = pairedEntry.type === 'file';
            otherInput.value = partnerIsFile ? pairedEntry.displayUrl : pairedEntry.url;
            if (partnerIsFile) otherInput.dataset.handleId = pairedEntry.id;
            else delete otherInput.dataset.handleId;
          }

          fetchUrl(isFile ? entry.id : null);
          otherLoadBtn?.click();
        });

        actions.appendChild(pairBtn);
      }
      const editBtn = Object.assign(document.createElement('button'), { type: 'button', className: 'url-recent-edit-btn', textContent: '✎', title: 'Edit label' });
      editBtn.addEventListener('click', e => {
        e.stopPropagation();
        const next = prompt(`Custom label for "${entry.name || entry.url}" (leave blank to clear):`, entry.customLabel || '');
        if (next !== null) { updateEntryCustomLabel(entry.id, next); renderRecentDropdown(); }
      });
      const delBtn = Object.assign(document.createElement('button'), { type: 'button', className: 'url-recent-delete-btn', textContent: '✕', title: 'Remove' });
      delBtn.addEventListener('click', async e => { e.stopPropagation(); await deleteRecentEntry(entry.id); renderRecentDropdown(); });
      actions.append(editBtn, delBtn);
      item.append(labelSpan, actions);
      listContainer.appendChild(item);
    });

    const footer = document.createElement('div');
    footer.className = 'url-recent-footer';
    const clearAllBtn = Object.assign(document.createElement('button'), { type: 'button', className: 'url-recent-clear-all-btn', textContent: 'Clear History' });
    clearAllBtn.addEventListener('click', async e => {
      e.stopPropagation();
      if (confirm('Clear all recent URLs and local file history?')) {
        await clearAllRecentHistory();
        document.querySelectorAll('.url-input').forEach(inp => delete inp.dataset.handleId);
        ACTIVE_GIT_META.a = null;
        ACTIVE_GIT_META.b = null;
        ACTIVE_ENTRY_IDS.a = null;
        ACTIVE_ENTRY_IDS.b = null;
        resetSaveBaseline('a', null);
        resetSaveBaseline('b', null);
        renderRecentDropdown();
      }
    });
    footer.appendChild(clearAllBtn);
    dropdown.append(listContainer, footer);
  }

  loadBtn.addEventListener('click', () => {
    const hasValidValue = URL.canParse(input.value);
    if (!hasValidValue) {
      input.value = '';
      document.activeElement?.blur();
      return;
    }
    fetchUrl();
  });

  input.addEventListener('input', () => { delete input.dataset.handleId; ACTIVE_GIT_META[side] = null; ACTIVE_ENTRY_IDS[side] = null; resetSaveBaseline(side, null); });
  input.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); dropdown.classList.add('hidden'); fetchUrl(); } });

  clearBtn.addEventListener('click', () => {
    const hadValidValue = URL.canParse(input.value);
    input.value = '';
    delete input.dataset.handleId;
    ACTIVE_GIT_META[side] = null;
    ACTIVE_ENTRY_IDS[side] = null;
    resetSaveBaseline(side, null);
    hadValidValue ? input.focus() : document.activeElement?.blur();
  });

  recentBtn.addEventListener('click', e => {
    e.stopPropagation();
    const opening = dropdown.classList.contains('hidden');
    document.querySelectorAll('.url-recent-dropdown').forEach(d => d.classList.add('hidden'));
    if (opening) { renderRecentDropdown(); dropdown.classList.remove('hidden'); }
  });
});

langSelect.addEventListener('click', () => {
  langSelect.classList.toggle('select-open');
  if (!document.querySelector('.select-open')) langSelect.blur();
});

const menuBtn = document.querySelector('.dropdown-button');

menuBtn.addEventListener('click', () => {
  menuBtn.closest('#dropdown').classList.toggle('menu-open');
  if (!document.querySelector('.menu-open')) menuBtn.blur();
});

function dismissPopups(e = null) {
  const target = e?.target || null;

  if ((!target || !target.closest('#langSelect')) && langSelect.classList.contains('select-open')) {
    langSelect.classList.remove('select-open');
  }

  const menuOpen = document.querySelector('.menu-open');
  if (menuOpen && (!target || !target.closest('#dropdown'))) {
    menuOpen.classList.remove('menu-open');
    setTimeout(() => {
      menuOpen.querySelectorAll('.theme-submenu-list').forEach(el => el.classList.add('hidden'));
      menuOpen.querySelectorAll('.theme-submenu-toggle').forEach(el => el.setAttribute('aria-expanded', 'false'));
    }, 200);
  }

  if (
    document.querySelector('.url-recent-dropdown:not(.hidden)') &&
    (!target || !target.closest('.url-recent-dropdown, .url-recent-btn'))
  ) {
    document.querySelectorAll('.url-recent-dropdown').forEach(d => d.classList.add('hidden'));
  }

  // Note: For <dialog.showModal()>, clicking the ::backdrop sets target === dialog itself
  document.querySelectorAll('dialog.git-dialog[open]').forEach(dialog => {
    let shouldClose = !target;
    if (target && target === dialog && typeof e.clientX === 'number') {
      const rect = dialog.getBoundingClientRect();
      shouldClose =
        e.clientX < rect.left ||
        e.clientX > rect.right ||
        e.clientY < rect.top ||
        e.clientY > rect.bottom;
    }
    if (shouldClose) {
      dialog.dispatchEvent(new Event('cancel'));
      if (dialog.isConnected) {
        dialog.close();
        dialog.remove();
      }
    }
  });
  if (!e) {
    document.querySelector('.custom-css-panel #custom-css-cancel')?.click();
    document.activeElement?.blur();
  }
}

document.addEventListener('pointerdown', e => dismissPopups(e), true);

// Prevent bare gutter clicks from focusing modifiedEditor & jumping cursor to EOF
['pointerdown', 'mousedown', 'mouseup', 'click'].forEach(evtName => {
  window.addEventListener(
    evtName,
    e => {
      const inGutter = e.target.closest?.('.gutter.monaco-editor');
      if (!inGutter) return;
      if (e.target.closest('.chunk-bar')) return;

      if (evtName === 'pointerdown') dismissPopups(e);

      e.preventDefault();
      e.stopPropagation();
      e.stopImmediatePropagation();

      if (evtName === 'pointerdown' || evtName === 'mousedown') {
        keepChunkBarFocused = false;
        if (document.activeElement && document.activeElement !== document.body) {
          document.activeElement.blur();
        }
      }
    },
    true
  );
});

document.querySelectorAll('.file-open-btn').forEach(btn => {
  const side = btn.dataset.side;

  btn.addEventListener('click', async () => {
    try {
      const handles = await window.showOpenFilePicker({ multiple: true });
      if (!handles || !handles.length) return;
      const entries = handles.slice(0, 2).map(handle => ({ handle }));
      await loadDroppedOrPickedEntries(entries, side);
    } catch (err) {
      if (err.name !== 'AbortError') alert(`Failed to open file: ${err.message}`);
    }
  });
});

// Drag & Drop 1 or 2 Files Directly into Left ('a') or Right ('b') Editor
[
  { side: 'a', editor: originalEditor },
  { side: 'b', editor: modifiedEditor }
].forEach(({ side, editor }) => {
  const domNode = editor.getDomNode();
  if (!domNode) return;

  let dragDepth = 0;
  const hasFiles = e => Array.from(e.dataTransfer?.types || []).includes('Files');

  domNode.addEventListener(
    'dragenter',
    e => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      e.stopPropagation();
      dragDepth++;
      domNode.classList.add('file-drop-active');
    },
    true
  );

  domNode.addEventListener(
    'dragover',
    e => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      e.stopPropagation();
      e.dataTransfer.dropEffect = 'copy';
    },
    true
  );

  domNode.addEventListener(
    'dragleave',
    e => {
      if (!hasFiles(e)) return;
      e.stopPropagation();
      dragDepth = Math.max(0, dragDepth - 1);
      if (dragDepth === 0) {
        domNode.classList.remove('file-drop-active');
      }
    },
    true
  );

  domNode.addEventListener(
    'drop',
    async e => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      e.stopPropagation();
      dragDepth = 0;
      domNode.classList.remove('file-drop-active');

      const items = Array.from(e.dataTransfer?.items || [])
        .filter(item => item.kind === 'file')
        .slice(0, 2);
      const fallbackFiles = Array.from(e.dataTransfer?.files || []).slice(0, 2);
      if (!items.length && !fallbackFiles.length) return;

      try {
        // Call getAsFileSystemHandle() synchronously on ALL items BEFORE any await
        // (Chromium clears DataTransferItemList immediately after the first microtask yield)
        const handlePromises = items.map(item =>
          (typeof item.getAsFileSystemHandle === 'function'
            ? item.getAsFileSystemHandle().catch(() => null)
            : Promise.resolve(null))
        );
        const resolvedHandles = await Promise.all(handlePromises);

        const entries = [];
        const maxCount = Math.max(resolvedHandles.length, fallbackFiles.length);

        for (let i = 0; i < maxCount; i++) {
          const handle = resolvedHandles.at(i);
          const fallbackFile = fallbackFiles.at(i);
          if (handle && handle.kind === 'file') {
            entries.push({ handle });
          } else if (fallbackFile) {
            entries.push({ file: fallbackFile });
          }
        }

        await loadDroppedOrPickedEntries(entries, side);
      } catch (err) {
        alert(`Failed to load dropped file: ${err.message}`);
      }
    },
    true
  );
});

// Prevent browser from navigating away if a file is dropped on the toolbar or gutter
['dragover', 'drop'].forEach(evtName => {
  window.addEventListener(evtName, e => {
    if (Array.from(e.dataTransfer?.types || []).includes('Files')) {
      e.preventDefault();
    }
  });
});

async function loadDroppedOrPickedEntries(entries, primarySide) {
  const limited = entries.slice(0, 2);
  if (!limited.length) return;

  const assignments =
    limited.length === 1
      ? [{ side: primarySide, entry: limited.at(0) }]
      : [
        { side: 'a', entry: limited.at(0) },
        { side: 'b', entry: limited.at(1) }
      ];

  const isBatch = assignments.length === 2;
  if (isBatch) {
    history.isRestoring = true;
  }

  try {
    for (const { side, entry } of assignments) {
      if (!entry) continue;
      const model = side === 'a' ? originalModel : modifiedModel;
      const input = document.querySelector(`.url-fetch-group[data-side="${side}"] .url-input`);
      ACTIVE_GIT_META[side] = null;
      ACTIVE_ENTRY_IDS[side] = null;

      if (entry.handle) {
        const meta = await resolveFileEntryMeta(entry.handle);
        await saveFileHandle(meta.id, entry.handle);
        await loadLocalHandle(entry.handle, meta, model, input);
      } else if (entry.file) {
        const text = await entry.file.text();
        if (input) {
          delete input.dataset.handleId;
          input.value = `file:///${encodeURI(entry.file.name)}`;
        }
        resetSaveBaseline(side, null);
        loadTextIntoMonaco(model, text, entry.file.name);
      }
    }
  } finally {
    if (isBatch) {
      history.isRestoring = false;
    }
  }

  if (isBatch) {
    history.commit('bulk', { origLine: 1, modLine: 1, origEmpty: false });
    pendingFirstDiffJump = true;
    requestAnimationFrame(() => {
      if (getChanges().length > 0) {
        pendingFirstDiffJump = false;
        goToIndex(0);
      }
    });
  }
}

// ============================================================================
// 9. Toolbar Icon & Favicon Color Customizer (Inline Dropdown Item)
// ============================================================================
(function initInlineIconColorPicker() {
  const dropdownMenu =
    document.querySelector('#dropdown .dropdown-items') ||
    document.getElementById('right-actions');

  if (!dropdownMenu) return;

  const ICON_SVG_PATH =
    'M1 1.75C1 .784 1.784 0 2.75 0h7.586c.464 0 .909.184 1.237.513l2.914 2.914c.329.328.513.773.513 1.237v9.586A1.75 1.75 0 0 1 13.25 16H2.75A1.75 1.75 0 0 1 1 14.25Zm1.75-.25a.25.25 0 0 0-.25.25v12.5c0 .138.112.25.25.25h10.5a.25.25 0 0 0 .25-.25V4.664a.25.25 0 0 0-.073-.177l-2.914-2.914a.25.25 0 0 0-.177-.073ZM8 3.25a.75.75 0 0 1 .75.75v1.5h1.5a.75.75 0 0 1 0 1.5h-1.5v1.5a.75.75 0 0 1-1.5 0V7h-1.5a.75.75 0 0 1 0-1.5h1.5V4A.75.75 0 0 1 8 3.25Zm-3 8a.75.75 0 0 1 .75-.75h4.5a.75.75 0 0 1 0 1.5h-4.5a.75.75 0 0 1-.75-.75Z';

  const item = document.createElement('label');
  item.className = 'icon-color-menu-item';

  item.innerHTML = `
    <svg id="menu-icon-preview" width="14" height="14" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
      <path d="${ICON_SVG_PATH}"></path>
    </svg>
    <span>Customize color</span>
    <input type="color" id="inline-icon-color" class="icon-color-picker-native" value="#abb2bf" title="Customize icon color">
    <button type="button" id="inline-icon-reset" class="icon-color-reset-btn hidden" title="Reset to system default">Auto</button>
  `;

  dropdownMenu.appendChild(item);

  const previewSvg = item.querySelector('#menu-icon-preview');
  const colorInput = item.querySelector('#inline-icon-color');
  const resetBtn = item.querySelector('#inline-icon-reset');
  const darkMedia = window.matchMedia('(prefers-color-scheme: dark)');
  const getSystemDefaultColor = () => (darkMedia.matches ? '#e2e8f0' : '#424242');

  let currentMode = 'auto';
  let saveTimeout = null;

  function updateIconAndFavicon(iconColor, defaultIconColor) {
    const resolved = iconColor === 'auto' ? defaultIconColor : iconColor;
    previewSvg.style.color = resolved;

    let favicon = document.getElementById('dynamic-favicon');
    if (!favicon) {
      favicon = document.createElement('link');
      favicon.id = 'dynamic-favicon';
      favicon.rel = 'icon';
      favicon.type = 'image/svg+xml';
      document.head.appendChild(favicon);
    }

    const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16" fill="${resolved}"><path d="M1 1.75C1 .784 1.784 0 2.75 0h7.586c.464 0 .909.184 1.237.513l2.914 2.914c.329.328.513.773.513 1.237v9.586A1.75 1.75 0 0 1 13.25 16H2.75A1.75 1.75 0 0 1 1 14.25Zm1.75-.25a.25.25 0 0 0-.25.25v12.5c0 .138.112.25.25.25h10.5a.25.25 0 0 0 .25-.25V4.664a.25.25 0 0 0-.073-.177l-2.914-2.914a.25.25 0 0 0-.177-.073ZM8 3.25a.75.75 0 0 1 .75.75v1.5h1.5a.75.75 0 0 1 0 1.5h-1.5v1.5a.75.75 0 0 1-1.5 0V7h-1.5a.75.75 0 0 1 0-1.5h1.5V4A.75.75 0 0 1 8 3.25Zm-3 8a.75.75 0 0 1 .75-.75h4.5a.75.75 0 0 1 0 1.5h-4.5a.75.75 0 0 1-.75-.75Z"/></svg>`;
    favicon.href = `data:image/svg+xml,${encodeURIComponent(svg)}`;
  }

  function syncStorage(mode, customHex) {
    const defaultIconColor = getSystemDefaultColor();
    const storedColor = mode === 'auto' ? 'auto' : customHex;
    currentMode = mode;
    resetBtn.classList.toggle('hidden', mode === 'auto');
    updateIconAndFavicon(storedColor, defaultIconColor);

    clearTimeout(saveTimeout);
    saveTimeout = setTimeout(() => {
      if (typeof chrome !== 'undefined' && chrome.storage?.sync) {
        chrome.storage.sync.set({ iconColor: storedColor, defaultIconColor });
      }
    }, 150);
  }

  // Click on label opens the native color palette directly
  item.addEventListener('click', e => {
    if (e.target === resetBtn) return;
    if (e.target !== colorInput) {
      e.preventDefault();
      colorInput.showPicker ? colorInput.showPicker() : colorInput.click();
    }
  });

  colorInput.addEventListener('input', () => {
    syncStorage('custom', colorInput.value);
  });

  resetBtn.addEventListener('click', e => {
    e.preventDefault();
    e.stopPropagation();
    const sysDefault = getSystemDefaultColor();
    colorInput.value = sysDefault;
    syncStorage('auto', sysDefault);
  });

  (async () => {
    const defaultIconColor = getSystemDefaultColor();
    let stored = { iconColor: 'auto', defaultIconColor };
    if (typeof chrome !== 'undefined' && chrome.storage?.sync) {
      stored = await chrome.storage.sync.get({ iconColor: 'auto', defaultIconColor });
    }

    const isAuto = stored.iconColor === 'auto';
    currentMode = isAuto ? 'auto' : 'custom';
    colorInput.value = isAuto ? defaultIconColor : stored.iconColor;
    resetBtn.classList.toggle('hidden', isAuto);
    updateIconAndFavicon(stored.iconColor, defaultIconColor);

    darkMedia.addEventListener('change', () => {
      const nextDefault = getSystemDefaultColor();
      if (currentMode === 'auto') {
        colorInput.value = nextDefault;
        syncStorage('auto', nextDefault);
      } else if (typeof chrome !== 'undefined' && chrome.storage?.sync) {
        chrome.storage.sync.set({ defaultIconColor: nextDefault });
      }
    });
  })();
})();

// ============================================================================
// 10. Editor Themes Accordion Submenu (Built-in + monaco-themes)
// ============================================================================

(function initEditorThemesSubmenu() {
  const dropdownMenu =
    document.querySelector('#dropdown .dropdown-items') ||
    document.getElementById('right-actions');

  if (!dropdownMenu) return;

  const STORAGE_KEY = 'monaco-diff-theme';
  const VARS_CACHE_KEY = 'monaco-diff-theme-vars';

  // Synchronously restore cached theme CSS vars on first paint (0ms delay)

  try {
    const cached = JSON.parse(localStorage.getItem(VARS_CACHE_KEY) || 'null');
    if (cached) {
      if (cached.scheme) document.documentElement.dataset.colorScheme = cached.scheme;
      if (cached.bg) {
        document.documentElement.style.setProperty('--vscode-editor-background', cached.bg);
      }
    }
  } catch {}

  const BUILTIN_THEMES = [
    { id: 'vs-dark', name: 'VS Dark (Default)', isLight: false, builtin: true },
    { id: 'vs', name: 'VS Light', isLight: true, builtin: true },
    { id: 'hc-black', name: 'High Contrast Dark', isLight: false, builtin: true },
    { id: 'hc-light', name: 'High Contrast Light', isLight: true, builtin: true }
  ];

  const BUILTIN_BG = {
    'vs-dark': '#1e1e1e',
    'vs': '#ffffff',
    'hc-black': '#000000',
    'hc-light': '#ffffff'
  };

  const loadedThemes = new Map([
    ['vs-dark', { isLight: false, bg: '#1e1e1e' }],
    ['vs', { isLight: true, bg: '#ffffff' }],
    ['hc-black', { isLight: false, bg: '#000000' }],
    ['hc-light', { isLight: true, bg: '#ffffff' }]
  ]);

  const registeredExternal = Object.entries(themeList)
    .map(([slug, displayName]) => ({
      id: slug,
      name: displayName,
      isLight: false,
      builtin: false
    }))
    .sort((a, b) => a.name.localeCompare(b.name));

  const allThemes = [...BUILTIN_THEMES, ...registeredExternal];

  const toggleBtn = document.createElement('div');
  toggleBtn.className = 'theme-submenu-toggle';
  toggleBtn.setAttribute('role', 'button');
  toggleBtn.setAttribute('tabindex', '0');
  toggleBtn.setAttribute('aria-expanded', 'false');

  toggleBtn.innerHTML = `
    <svg width="14" height="14" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
      <path d="M8 1a7 7 0 0 0 0 14c.93 0 1.5-.64 1.5-1.4 0-.36-.13-.69-.35-.94-.21-.24-.34-.56-.34-.91 0-.77.63-1.4 1.4-1.4h1.64A3.15 3.15 0 0 0 15 7.2C15 3.78 11.87 1 8 1ZM4.25 8.5a1 1 0 1 1 0-2 1 1 0 0 1 0 2Zm1.5-3a1 1 0 1 1 0-2 1 1 0 0 1 0 2Zm4.5 0a1 1 0 1 1 0-2 1 1 0 0 1 0 2Zm1.5 3a1 1 0 1 1 0-2 1 1 0 0 1 0 2Z"/>
    </svg>
    <span>Editor themes</span>
    <span class="theme-submenu-chevron">▼</span>
  `;

  const submenuList = document.createElement('div');
  submenuList.className = 'theme-submenu-list hidden';

  let activeThemeId = localStorage.getItem(STORAGE_KEY) || 'vs-dark';
  if (!allThemes.some(t => t.id === activeThemeId)) activeThemeId = 'vs-dark';

  function isBgTinted(hex) {
    let clean = (hex || '').replace('#', '').trim();
    if (clean.length === 3) {
      clean = clean.split('').map(c => c + c).join('');
    }
    if (clean.length < 6) return false;
    const r = parseInt(clean.slice(0, 2), 16);
    const g = parseInt(clean.slice(2, 4), 16);
    const b = parseInt(clean.slice(4, 6), 16);
    return Math.max(r, g, b) - Math.min(r, g, b) > 4;
  }

  async function applyEditorTheme(themeId) {
    const themeObj = allThemes.find(t => t.id === themeId);
    if (!themeObj) return;

    if (!loadedThemes.has(themeId)) {
      const matchEntry = Object.entries(themeModules).find(([path]) =>
        path.endsWith(`/${themeObj.name}.json`)
      );
      if (matchEntry) {
        const mod = await matchEntry[1]();
        const themeData = mod.default || mod;
        monaco.editor.defineTheme(themeId, themeData);
        const isLightTheme = themeData.base === 'vs';
        const bg = themeData.colors?.['editor.background'] || (isLightTheme ? '#ffffff' : '#1e1e1e');
        loadedThemes.set(themeId, { isLight: isLightTheme, bg });
      }
    }

    const info = loadedThemes.get(themeId) || {
      isLight: themeObj.isLight,
      bg: BUILTIN_BG[themeId] || (themeObj.isLight ? '#ffffff' : '#1e1e1e')
    };

    const scheme = info.isLight ? 'light' : 'dark';
    const tinted = isBgTinted(info.bg);
    themeObj.isLight = info.isLight;
    activeThemeId = themeId;

    localStorage.setItem(STORAGE_KEY, themeId);
    localStorage.setItem('monaco-diff-scheme', scheme);
    localStorage.setItem(VARS_CACHE_KEY, JSON.stringify({ scheme, bg: info.bg, tinted }));

    monaco.editor.setTheme(themeId);
    document.documentElement.dataset.colorScheme = scheme;
    document.documentElement.dataset.themeTinted = tinted ? 'true' : 'false';
    document.documentElement.style.setProperty('--vscode-editor-background', info.bg);

    submenuList.querySelectorAll('.theme-submenu-option').forEach(opt => {
      const isSelected = opt.dataset.themeId === themeId;
      opt.classList.toggle('active', isSelected);
      opt.querySelector('.theme-check').textContent = isSelected ? '✓' : '';
    });
  }

  allThemes.forEach(t => {
    const opt = document.createElement('div');
    opt.className = `theme-submenu-option ${t.id === activeThemeId ? 'active' : ''}`;
    opt.dataset.themeId = t.id;
    const nameSpan = document.createElement('span');
    nameSpan.textContent = t.name;
    const checkSpan = document.createElement('span');
    checkSpan.className = 'theme-check';
    checkSpan.textContent = t.id === activeThemeId ? '✓' : '';
    opt.append(nameSpan, checkSpan);
    opt.addEventListener('click', e => {
      e.stopPropagation();
      applyEditorTheme(t.id);
    });
    submenuList.appendChild(opt);
  });

  toggleBtn.addEventListener('click', e => {
    e.stopPropagation();
    const isOpening = submenuList.classList.contains('hidden');

    if (isOpening) {
      dropdownMenu.querySelectorAll('.theme-submenu-list').forEach(list => {
        if (list !== submenuList) list.classList.add('hidden');
      });
      dropdownMenu.querySelectorAll('.theme-submenu-toggle[aria-expanded="true"]').forEach(btn => {
        if (btn !== toggleBtn) btn.setAttribute('aria-expanded', 'false');
      });
    }

    submenuList.classList.toggle('hidden', !isOpening);
    toggleBtn.setAttribute('aria-expanded', String(isOpening));

    if (isOpening) {
      submenuList.querySelector('.active')?.scrollIntoView({ block: 'nearest' });
    }
  });

  dropdownMenu.append(toggleBtn, submenuList);
  applyEditorTheme(activeThemeId);
})();

const diffContainer = document.getElementById('diff-container');
const markerTrack = document.createElement('div');
markerTrack.className = 'marker-track';
diffContainer.appendChild(markerTrack);

function updateMarkers() {
  markerTrack.innerHTML = '';

  if (originalModel.getValueLength() === 0 || modifiedModel.getValueLength() === 0) return;

  // Position 12px track immediately to the left of the left editor's vertical scrollbar
  const layout = originalEditor.getLayoutInfo();
  const scrollbarWidth = layout.verticalScrollbarWidth || 14;
  markerTrack.style.left = `${Math.max(0, layout.width - scrollbarWidth - 12)}px`;

  const changes = getChanges();
  if (!changes.length) return;

  const lineHeight = 24;
  const trackHeight = markerTrack.clientHeight || 1;
  const minMarkerPct = (5 / trackHeight) * 100;

  // Measure actual content height (excludes scrollBeyondLastLine empty space)
  const lastLineLeft = originalModel.getLineCount();
  const totalHeightLeft =
    Math.max(1, originalEditor.getTopForLineNumber(lastLineLeft) + lineHeight);

  changes.forEach((change, idx) => {
    const meta = extractChunkMeta(change);

    const isBottomInsertLeft = meta.origIsEmpty && meta.origStart >= lastLineLeft;
    const rawTop = isBottomInsertLeft
      ? originalEditor.getTopForLineNumber(lastLineLeft) + lineHeight
      : originalEditor.getTopForLineNumber(meta.origTargetLine);

    const rawHeight = meta.origIsEmpty
      ? 5
      : Math.max(meta.origLines * lineHeight, 5);

    const heightPct = (rawHeight / totalHeightLeft) * 100;
    const effectiveHeightPct = Math.max(heightPct, minMarkerPct);
    let topPct = (rawTop / totalHeightLeft) * 100;
    if (topPct + effectiveHeightPct > 100) {
      topPct = Math.max(0, 100 - effectiveHeightPct);
    }

    const kindClass = meta.origIsEmpty
      ? 'is-addition'
      : meta.modIsEmpty
        ? 'is-deletion'
        : '';

    const marker = document.createElement('div');
    marker.className = `diff-marker ${kindClass} ${idx === currentDiffIndex ? 'active' : ''}`.trim();
    marker.style.top = `${topPct}%`;
    marker.style.height = `max(${heightPct}%, 5px)`;
    marker.title = `Diff #${idx + 1} (line ${meta.origTargetLine})`;
    marker.dataset.chunkIndex = idx;
    markerTrack.appendChild(marker);
  });
}

// ============================================================================
// 11. Header/Gutter Texture Toggle & Custom User CSS Editor
// ============================================================================

const TEXTURE_PRESETS = [
  { id: 'none', name: 'Disable texture' },
  { id: 'texture-gun-metal', name: 'Gun metal (Default)' },
  { id: 'texture-micro-carbon', name: 'Micro carbon' },
  { id: 'texture-dots', name: 'Dots' },
  { id: 'texture-wide-dots', name: 'Wide dots' },
  { id: 'texture-stacked-circles', name: 'Stacked circles' },
  { id: 'texture-twill', name: 'Twill' },
  { id: 'texture-cross-stripes', name: 'Cross stripes' },
  { id: 'texture-circles', name: 'Circles' },
  { id: 'texture-tiny-bubbles', name: 'Tiny bubbles' },
  { id: 'texture-triple-dash', name: 'Triple dash' }
];

const TEXTURE_CLASS_IDS = TEXTURE_PRESETS
  .map(t => t.id)
  .filter(id => id !== 'none');

function applyTexturePreset(presetId) {
  let normalized = presetId;
  if (normalized === 'false') normalized = 'none';
  if (!normalized) normalized = 'texture-gun-metal';

  document.documentElement.classList.remove(...TEXTURE_CLASS_IDS);
  if (normalized !== 'none') {
    document.documentElement.classList.add(normalized);
  }

  localStorage.setItem(TEXTURE_STORAGE_KEY, normalized);
  return normalized;
}

let activeTextureId = applyTexturePreset(localStorage.getItem(TEXTURE_STORAGE_KEY));

(function initAppearanceTweaksMenu() {
  const dropdownMenu = document.querySelector('#dropdown .dropdown-items');
  if (!dropdownMenu) return;

  // 1. CSS Texture Accordion Submenu
  const textureToggleBtn = document.createElement('div');
  textureToggleBtn.className = 'theme-submenu-toggle';
  textureToggleBtn.setAttribute('role', 'button');
  textureToggleBtn.setAttribute('tabindex', '0');
  textureToggleBtn.setAttribute('aria-expanded', 'false');

  textureToggleBtn.innerHTML = `
    <svg width="14" height="14" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
      <path d="M1.75 1h12.5c.966 0 1.75.784 1.75 1.75v10.5A1.75 1.75 0 0 1 14.25 15H1.75A1.75 1.75 0 0 1 0 13.25V2.75C0 1.784.784 1 1.75 1ZM1.5 2.75v10.5c0 .138.112.25.25.25h12.5a.25.25 0 0 0 .25-.25V2.75a.25.25 0 0 0-.25-.25H1.75a.25.25 0 0 0-.25.25ZM4 4h2v2H4V4Zm4 0h2v2H8V4Zm4 0h2v2h-2V4ZM2 6h2v2H2V6Zm4 0h2v2H6V6Zm4 0h2v2h-2V6ZM4 8h2v2H4V8Zm4 0h2v2H8V8Zm4 0h2v2h-2V8ZM2 10h2v2H2v-2Zm4 0h2v2H6v-2Zm4 0h2v2h-2v-2Z"/>
    </svg>
    <span>CSS Texture</span>
    <span class="theme-submenu-chevron">▼</span>
  `;

  const textureSubmenuList = document.createElement('div');
  textureSubmenuList.className = 'theme-submenu-list hidden';

  function selectTexture(presetId) {
    activeTextureId = applyTexturePreset(presetId);
    textureSubmenuList.querySelectorAll('.theme-submenu-option').forEach(opt => {
      const isSelected = opt.dataset.textureId === activeTextureId;
      opt.classList.toggle('active', isSelected);
      opt.querySelector('.theme-check').textContent = isSelected ? '✓' : '';
    });
  }

  TEXTURE_PRESETS.forEach(preset => {
    const opt = document.createElement('div');
    opt.className = `theme-submenu-option ${preset.id === activeTextureId ? 'active' : ''}`;
    opt.dataset.textureId = preset.id;

    const nameSpan = document.createElement('span');
    nameSpan.textContent = preset.name;

    const checkSpan = document.createElement('span');
    checkSpan.className = 'theme-check';
    checkSpan.textContent = preset.id === activeTextureId ? '✓' : '';

    opt.append(nameSpan, checkSpan);
    opt.addEventListener('click', e => {
      e.stopPropagation();
      selectTexture(preset.id);
    });
    textureSubmenuList.appendChild(opt);
  });

  textureToggleBtn.addEventListener('click', e => {
    e.stopPropagation();
    const isOpening = textureSubmenuList.classList.contains('hidden');

    if (isOpening) {
      dropdownMenu.querySelectorAll('.theme-submenu-list').forEach(list => {
        if (list !== textureSubmenuList) list.classList.add('hidden');
      });
      dropdownMenu.querySelectorAll('.theme-submenu-toggle[aria-expanded="true"]').forEach(btn => {
        if (btn !== textureToggleBtn) btn.setAttribute('aria-expanded', 'false');
      });
    }

    textureSubmenuList.classList.toggle('hidden', !isOpening);
    textureToggleBtn.setAttribute('aria-expanded', String(isOpening));

    if (isOpening) {
      textureSubmenuList.querySelector('.active')?.scrollIntoView({ block: 'nearest' });
    }
  });

  // 2. Custom User CSS Modal Item
  const cssBtn = document.createElement('div');
  cssBtn.className = 'theme-submenu-toggle';
  cssBtn.setAttribute('role', 'button');
  cssBtn.setAttribute('tabindex', '0');

  cssBtn.innerHTML = `
    <svg width="14" height="14" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
      <path d="M4.72 3.22a.75.75 0 0 1 1.06 1.06L2.06 8l3.72 3.72a.75.75 0 1 1-1.06 1.06L.47 8.53a.75.75 0 0 1 0-1.06l4.25-4.25Zm6.56 0a.75.75 0 1 0-1.06 1.06L13.94 8l-3.72 3.72a.75.75 0 1 0 1.06 1.06l4.25-4.25a.75.75 0 0 0 0-1.06l-4.25-4.25Z"/>
    </svg>
    <span>Custom CSS</span>
  `;

  // Allow native browser context menu (for DevTools "Inspect") inside editors while Custom CSS panel is open
  window.addEventListener(
    'contextmenu',
    e => {
      if (!document.querySelector('.custom-css-panel')) return;
      if (e.target.closest?.('#diff-container')) {
        e.stopPropagation();
        e.stopImmediatePropagation();
      }
    },
    true
  );

  cssBtn.addEventListener('click', e => {
    e.stopPropagation();
    document.querySelector('#dropdown')?.classList.remove('menu-open');

    const existing = document.querySelector('.custom-css-panel');
    if (existing) {
      existing.querySelector('.custom-css-textarea')?.focus();
      return;
    }

    const initialCss = localStorage.getItem(CUSTOM_CSS_KEY) || '';
    const panel = document.createElement('div');
    panel.className = 'custom-css-panel';
    panel.setAttribute('role', 'dialog');
    panel.setAttribute('aria-label', 'Custom User CSS');

    panel.innerHTML = `
      <div class="custom-css-header" title="Drag to move">
        <h3>Custom User CSS</h3>
        <span style="font-size:11px;color:var(--text-muted);">Live preview • Drag or resize</span>
      </div>
      <div class="custom-css-body">
        <details class="custom-css-hints">
          <summary>Selectors &amp; CSS variables reference</summary>
          <div class="custom-css-hints-grid">
            <code>#toolbar</code><span>Top header bar</span>
            <code>.gutter.monaco-editor</code><span>Center diff gutter</span>
            <code>.chunk-bar</code><span>Merge &amp; nav arrow buttons</span>
            <code>.url-input</code><span>Left/right URL &amp; file inputs</span>
            <code>.diff-marker</code><span>Scrollbar diff indicator ticks</span>
            <code>--vscode-editor-background</code><span>Active editor background color</span>
            <code>html[data-color-scheme="dark"]</code><span>Dark / light theme targeting</span>
          </div>
        </details>
        <textarea class="custom-css-textarea" spellcheck="false" placeholder="/* Example: */\n#toolbar { background-color: #111; }\n.chunk-bar { opacity: 0.9; }"></textarea>
        <div class="git-dialog-actions" style="justify-content:space-between;margin-top:10px;padding-top:10px;">
          <button type="button" class="git-dialog-btn-muted" id="custom-css-clear">Clear</button>
          <div style="display:flex;gap:6px;">
            <button type="button" id="custom-css-cancel">Cancel</button>
            <button type="button" class="git-dialog-btn-primary" id="custom-css-save">Save</button>
          </div>
        </div>
      </div>
    `;

    const header = panel.querySelector('.custom-css-header');
    const textarea = panel.querySelector('.custom-css-textarea');
    textarea.value = initialCss;

    // Drag-to-move by header bar
    let dragOffsetX = 0;
    let dragOffsetY = 0;
    let isDragging = false;

    header.addEventListener('pointerdown', ev => {
      if (ev.button !== 0) return;
      isDragging = true;
      const rect = panel.getBoundingClientRect();
      panel.style.inset = 'auto';
      panel.style.margin = '0';
      panel.style.left = `${rect.left}px`;
      panel.style.top = `${rect.top}px`;
      dragOffsetX = ev.clientX - rect.left;
      dragOffsetY = ev.clientY - rect.top;
      header.setPointerCapture(ev.pointerId);
    });

    header.addEventListener('pointermove', ev => {
      if (!isDragging) return;
      const maxLeft = Math.max(0, window.innerWidth - panel.offsetWidth);
      const maxTop = Math.max(0, window.innerHeight - panel.offsetHeight);
      panel.style.left = `${Math.min(maxLeft, Math.max(0, ev.clientX - dragOffsetX))}px`;
      panel.style.top = `${Math.min(maxTop, Math.max(0, ev.clientY - dragOffsetY))}px`;
    });

    const endDrag = ev => {
      if (!isDragging) return;
      isDragging = false;
      if (header.hasPointerCapture(ev.pointerId)) {
        header.releasePointerCapture(ev.pointerId);
      }
    };
    header.addEventListener('pointerup', endDrag);
    header.addEventListener('pointercancel', endDrag);

    // Live preview as you type
    textarea.addEventListener('click', () => {
      textarea.classList.add('init');
    }, { once: true });

    textarea.addEventListener('input', () => {
      applyUserCustomCss(textarea.value);
    });

    // Support Tab indentation
    textarea.addEventListener('keydown', ev => {
      if (ev.key === 'Tab') {
        ev.preventDefault();
        const start = textarea.selectionStart;
        const end = textarea.selectionEnd;
        textarea.setRangeText('  ', start, end, 'end');
        applyUserCustomCss(textarea.value);
      }
    });

    const revertAndClose = () => {
      applyUserCustomCss(initialCss);
      panel.remove();
    };

    panel.querySelector('#custom-css-cancel').addEventListener('click', revertAndClose);

    panel.querySelector('#custom-css-clear').addEventListener('click', () => {
      textarea.value = '';
      applyUserCustomCss('');
      textarea.focus();
    });

    panel.querySelector('#custom-css-save').addEventListener('click', async () => {
      const nextCss = textarea.value;
      localStorage.setItem(CUSTOM_CSS_KEY, nextCss);
      applyUserCustomCss(nextCss);
      if (typeof chrome !== 'undefined' && chrome.storage?.local) {
        await chrome.storage.local.set({ [CUSTOM_CSS_KEY]: nextCss });
      }
      panel.remove();
    });

    document.body.appendChild(panel);
    textarea.focus();
  });

  dropdownMenu.append(textureToggleBtn, textureSubmenuList, cssBtn);
})();

(function initGitSettingsMenuItem() {
  const dropdownMenu = document.querySelector('#dropdown .dropdown-items');
  if (!dropdownMenu) return;

  const menuBtn = document.createElement('div');
  menuBtn.className = 'theme-submenu-toggle';
  menuBtn.setAttribute('role', 'button');
  menuBtn.setAttribute('tabindex', '0');

  menuBtn.innerHTML = `
    <svg width="14" height="14" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
      <path d="M8 0c4.42 0 8 3.58 8 8a8.013 8.013 0 0 1-5.45 7.59c-.4.08-.55-.17-.55-.38 0-.27.01-1.13.01-2.2 0-.75-.25-1.23-.54-1.48 1.78-.2 3.65-.88 3.65-3.95 0-.88-.31-1.59-.82-2.15.08-.2.36-1.02-.08-2.12 0 0-.67-.22-2.2.82-.64-.18-1.32-.27-2-.27-.68 0-1.36.09-2 .27-1.53-1.03-2.2-.82-2.2-.82-.44 1.1-.16 1.92-.08 2.12-.51.56-.82 1.28-.82 2.15 0 3.06 1.86 3.75 3.64 3.95-.23.2-.44.55-.51 1.07-.46.21-1.61.55-2.33-.66-.15-.24-.6-.83-1.23-.82-.67.01-.27.38.01.53.34.19.73.9.82 1.13.16.45.68 1.31 2.69.94 0 .67.01 1.3.01 1.49 0 .21-.15.45-.55.38A7.995 7.995 0 0 1 0 8c0-4.42 3.58-8 8-8Z"/>
    </svg>
    <span>Git tokens &amp; rules</span>
  `;

  menuBtn.addEventListener('click', e => {
    e.stopPropagation();
    document.querySelector('#dropdown')?.classList.remove('menu-open');

    const dialog = document.createElement('dialog');
    dialog.className = 'git-dialog';

    const render = () => {
      const tokenKeys = Object.keys(gitSettings.tokens);
      const formatTokenLabel = key => {
        const owner = gitSettings.tokenOwners[key];
        if (!key.includes('/') && owner) return `${key}/${owner}`;
        return key;
      };
      dialog.innerHTML = `
        <h3>Git Tokens &amp; Ignore Rules</h3>
        <div class="git-rules-section">
          <strong>Saved Tokens:</strong>
          <div id="git-chips-tokens"></div>
        </div>
        <div class="git-rules-section">
          <strong>Ignored Providers:</strong>
          <div id="git-chips-hosts"></div>
        </div>
        <div class="git-rules-section">
          <strong>Ignored Repositories:</strong>
          <div id="git-chips-repos"></div>
        </div>
        <div class="git-dialog-actions" style="justify-content:flex-end;">
          <button type="button" class="git-dialog-btn-primary" id="git-rules-close">Done</button>
        </div>
      `;

      const fillChips = (selector, items, type, labelFn = v => v) => {
        const container = dialog.querySelector(selector);
        if (!items.length) {
          const empty = document.createElement('span');
          empty.style.cssText = 'color:var(--text-muted);font-size:11px;';
          empty.textContent = 'None';
          container.appendChild(empty);
          return;
        }
        items.forEach(v => {
          const chip = document.createElement('span');
          chip.className = 'git-rule-chip';
          chip.append(document.createTextNode(`${labelFn(v)} `));
          const btn = document.createElement('button');
          btn.type = 'button';
          btn.dataset.type = type;
          btn.dataset.val = v;
          btn.textContent = '×';
          chip.appendChild(btn);
          container.appendChild(chip);
        });
      };

      fillChips('#git-chips-tokens', tokenKeys, 'token', formatTokenLabel);
      fillChips('#git-chips-hosts', gitSettings.ignoredHosts, 'host');
      fillChips('#git-chips-repos', gitSettings.ignoredRepos, 'repo');

      dialog.querySelectorAll('.git-rule-chip button').forEach(btn => {
        btn.addEventListener('click', async () => {
          const { type, val } = btn.dataset;
          if (type === 'token') {
            delete gitSettings.tokens[val];
            delete gitSettings.tokenOwners[val];
            delete gitSettings.onlyOwnRepos[val];
          } else if (type === 'host') {
            gitSettings.ignoredHosts = gitSettings.ignoredHosts.filter(h => h !== val);
          } else if (type === 'repo') {
            gitSettings.ignoredRepos = gitSettings.ignoredRepos.filter(r => r !== val);
          }
          await persistGitSettings();
          render();
        });
      });

      dialog.querySelector('#git-rules-close').addEventListener('click', () => {
        dialog.close();
        dialog.remove();
      });
    };

    render();
    document.body.appendChild(dialog);
    dialog.showModal();
  });

  dropdownMenu.appendChild(menuBtn);
})();

// ============================================================================
// 12. Context Menu Launch Payload Loader (Direct & Paired Items)
// ============================================================================
(async function consumeContextMenuLaunch() {
  if (typeof chrome === 'undefined' || !chrome.storage?.local) return;

  const LAUNCH_KEY = 'gooddiffPendingLaunch';
  const res = await chrome.storage.local.get(LAUNCH_KEY);
  const payload = res[LAUNCH_KEY];
  if (!payload) return;

  await chrome.storage.local.remove(LAUNCH_KEY);

  const loadSideItem = (side, item) => {
    if (!item) return;
    const group = document.querySelector(`.url-fetch-group[data-side="${side}"]`);
    const input = group?.querySelector('.url-input');
    const loadBtn = group?.querySelector('.url-load-btn');
    const model = side === 'a' ? originalModel : modifiedModel;

    if (item.type === 'url') {
      if (input) {
        delete input.dataset.handleId;
        input.value = item.value;
      }
      loadBtn?.click();
    } else if (item.type === 'text') {
      ACTIVE_GIT_META[side] = null;
      ACTIVE_ENTRY_IDS[side] = null;
      if (input) {
        delete input.dataset.handleId;
        input.value = '';
      }
      resetSaveBaseline(side, null);
      loadTextIntoMonaco(model, item.value);
    }
  };

  loadSideItem('a', payload.left);

  if (payload.right) {
    loadSideItem('b', payload.right);
    pendingFirstDiffJump = true;
  }
})();
