try {
  if (localStorage.getItem('monaco-diff-texture') === 'false') {
    document.documentElement.classList.add('no-texture');
  }
  const savedTexture = localStorage.getItem('monaco-diff-texture') ?? 'texture-gun-metal';
  if (savedTexture && savedTexture !== 'none' && savedTexture !== 'false') {
    document.documentElement.classList.add(savedTexture);
  }
  const savedUserCss = localStorage.getItem('monaco-diff-custom-css');
  if (savedUserCss) {
    const styleEl = document.createElement('style');
    styleEl.id = 'user-custom-css';
    styleEl.textContent = savedUserCss;
    (document.head || document.documentElement).appendChild(styleEl);
  }
  if (localStorage.getItem('monaco-diff-word-wrap') === 'false') {
    document.documentElement.classList.add('unwrapped');
  }
  const cached = JSON.parse(localStorage.getItem('monaco-diff-theme-vars') || 'null');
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

