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
