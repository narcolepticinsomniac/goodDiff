try {
  const cached = JSON.parse(localStorage.getItem('monaco-diff-theme-vars') || 'null');
  if (localStorage.getItem('monaco-diff-word-wrap') === 'false') document.documentElement.classList.add('unwrapped');
  if (cached) {
    if (cached.scheme) document.documentElement.dataset.colorScheme = cached.scheme;
    if (typeof cached.tinted === 'boolean') {
      document.documentElement.dataset.themeTinted = cached.tinted ? 'true' : 'false';
    }
    if (cached.bg) {
      document.documentElement.style.setProperty('--vscode-editor-background', cached.bg);
    }
  }
} catch {}
