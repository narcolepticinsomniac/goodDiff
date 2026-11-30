const ICON_PATH =
  'M1 1.75C1 .784 1.784 0 2.75 0h7.586c.464 0 .909.184 1.237.513l2.914 2.914c.329.328.513.773.513 1.237v9.586A1.75 1.75 0 0 1 13.25 16H2.75A1.75 1.75 0 0 1 1 14.25Zm1.75-.25a.25.25 0 0 0-.25.25v12.5c0 .138.112.25.25.25h10.5a.25.25 0 0 0 .25-.25V4.664a.25.25 0 0 0-.073-.177l-2.914-2.914a.25.25 0 0 0-.177-.073ZM8 3.25a.75.75 0 0 1 .75.75v1.5h1.5a.75.75 0 0 1 0 1.5h-1.5v1.5a.75.75 0 0 1-1.5 0V7h-1.5a.75.75 0 0 1 0-1.5h1.5V4A.75.75 0 0 1 8 3.25Zm-3 8a.75.75 0 0 1 .75-.75h4.5a.75.75 0 0 1 0 1.5h-4.5a.75.75 0 0 1-.75-.75Z';

chrome.action.onClicked.addListener(() => {
  chrome.tabs.create({ url: chrome.runtime.getURL('editor.html') });
});

chrome.runtime.onStartup.addListener(() => {
  setIcon();
});

chrome.runtime.onInstalled.addListener(() => {
  setIcon();
});

chrome.storage.sync.onChanged.addListener((changes) => {
  if (changes.iconColor || changes.defaultIconColor) {
    setIcon();
  }
});

async function setIcon() {
  const { iconColor = 'auto', defaultIconColor = '#abb2bf' } =
    await chrome.storage.sync.get(['iconColor', 'defaultIconColor']);

  const fill = iconColor === 'auto' ? defaultIconColor : iconColor;
  const path = new Path2D(ICON_PATH);

  // Render both 16x16 and 32x32 for crisp Retina/HiDPI toolbar display
  const sizes = [16, 32];
  const imageData = {};

  for (const size of sizes) {
    const canvas = new OffscreenCanvas(size, size);
    const ctx = canvas.getContext('2d');
    ctx.clearRect(0, 0, size, size);
    ctx.save();
    ctx.scale(size / 16, size / 16);
    ctx.fillStyle = fill;
    ctx.fill(path);
    ctx.restore();
    imageData[size] = ctx.getImageData(0, 0, size, size);
  }

  chrome.action.setIcon({ imageData });
}

const MENU_PARENT = 'gooddiff-parent';
const MENU_OPEN_DIRECT = 'gooddiff-open-direct';
const MENU_QUEUE = 'gooddiff-queue';
const MENU_PAIR_NOW = 'gooddiff-pair-now';
const MENU_CLEAR_QUEUE = 'gooddiff-clear-queue';

const STAGED_KEY = 'gooddiffStagedItem';
const LAUNCH_KEY = 'gooddiffPendingLaunch';

function setupContextMenus() {
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({
      id: MENU_PARENT,
      title: 'goodDiff',
      contexts: ['selection', 'link']
    });

    chrome.contextMenus.create({
      id: MENU_OPEN_DIRECT,
      parentId: MENU_PARENT,
      title: 'Open directly',
      contexts: ['selection', 'link']
    });

    chrome.contextMenus.create({
      id: MENU_QUEUE,
      parentId: MENU_PARENT,
      title: 'Queue to pair (Left)',
      contexts: ['selection', 'link']
    });

    chrome.contextMenus.create({
      id: MENU_PAIR_NOW,
      parentId: MENU_PARENT,
      title: 'Complete pair with queued item',
      contexts: ['selection', 'link'],
      visible: false
    });

    chrome.contextMenus.create({
      id: MENU_CLEAR_QUEUE,
      parentId: MENU_PARENT,
      title: 'Clear queued item',
      contexts: ['selection', 'link'],
      visible: false
    });
  });
}

async function syncMenuState() {
  const { [STAGED_KEY]: staged } = await chrome.storage.local.get(STAGED_KEY);
  const hasStaged = Boolean(staged);

  chrome.contextMenus.update(MENU_QUEUE, {
    title: hasStaged ? 'Replace queued item' : 'Queue to pair (Left)'
  });
  chrome.contextMenus.update(MENU_PAIR_NOW, {
    visible: hasStaged,
    title: hasStaged
      ? `Complete pair with "${staged.label}"`
      : 'Complete pair with queued item'
  });
  chrome.contextMenus.update(MENU_CLEAR_QUEUE, {
    visible: hasStaged
  });
}

chrome.runtime.onInstalled.addListener(() => {
  setupContextMenus();
  syncMenuState();
});

chrome.runtime.onStartup.addListener(() => {
  syncMenuState();
});

function extractPayload(info) {
  if (info.linkUrl) {
    const clean = info.linkUrl.split(/[?#]/)[0];
    const label = clean.split('/').filter(Boolean).pop() || info.linkUrl;
    return { type: 'url', value: info.linkUrl, label: label.slice(0, 32) };
  }
  if (info.selectionText) {
    const firstLine = info.selectionText.trim().split(/\r?\n/)[0] || 'Selection';
    return { type: 'text', value: info.selectionText, label: firstLine.slice(0, 32) };
  }
  return null;
}

async function openEditorWithPayload(payload) {
  await chrome.storage.local.set({ [LAUNCH_KEY]: payload });
  const editorUrl = chrome.runtime.getURL('editor.html');
  await chrome.tabs.create({ url: editorUrl });
}

chrome.contextMenus.onClicked.addListener(async (info) => {
  if (info.menuItemId === MENU_CLEAR_QUEUE) {
    await chrome.storage.local.remove(STAGED_KEY);
    await syncMenuState();
    return;
  }

  const item = extractPayload(info);
  if (!item) return;

  if (info.menuItemId === MENU_OPEN_DIRECT) {
    await openEditorWithPayload({ left: item, right: null });
    return;
  }

  if (info.menuItemId === MENU_QUEUE) {
    await chrome.storage.local.set({ [STAGED_KEY]: item });
    await syncMenuState();
    return;
  }

  if (info.menuItemId === MENU_PAIR_NOW) {
    const { [STAGED_KEY]: staged } = await chrome.storage.local.get(STAGED_KEY);
    await chrome.storage.local.remove(STAGED_KEY);
    await syncMenuState();

    if (staged) {
      await openEditorWithPayload({ left: staged, right: item });
    } else {
      await openEditorWithPayload({ left: item, right: null });
    }
  }
});
