// MV3 service worker. One click = one tab capture, Chrome 116+ pattern:
// getMediaStreamId() in the worker, consume the id in an offscreen document.
const OFFSCREEN_PATH = 'offscreen.html';
let activeTabId = null;

async function ensureOffscreen() {
  const existing = await chrome.runtime.getContexts({
    contextTypes: ['OFFSCREEN_DOCUMENT'],
    documentUrls: [chrome.runtime.getURL(OFFSCREEN_PATH)],
  });
  if (existing.length) return;
  await chrome.offscreen.createDocument({
    url: OFFSCREEN_PATH,
    reasons: ['DISPLAY_MEDIA'],
    justification: 'Consume tabCapture stream and play back separated audio',
  });
}

chrome.action.onClicked.addListener(async (tab) => {
  try {
    if (activeTabId === tab.id) {
      await chrome.runtime.sendMessage({ target: 'offscreen', type: 'stop' });
      activeTabId = null;
      await chrome.action.setBadgeText({ text: '' });
      return;
    }
    if (activeTabId !== null) {
      await chrome.runtime.sendMessage({ target: 'offscreen', type: 'stop' });
    }
    const streamId = await chrome.tabCapture.getMediaStreamId({ targetTabId: tab.id });
    await ensureOffscreen();
    // the offscreen document may not have registered its listener yet
    try {
      await chrome.runtime.sendMessage({ target: 'offscreen', type: 'start', streamId });
    } catch (e) {
      await new Promise((r) => setTimeout(r, 150));
      await chrome.runtime.sendMessage({ target: 'offscreen', type: 'start', streamId });
    }
    activeTabId = tab.id;
    await chrome.action.setBadgeText({ text: 'ON' });
  } catch (e) {
    console.error('toggle failed', e);
    await chrome.action.setBadgeText({ text: 'ERR' });
  }
});

chrome.runtime.onMessage.addListener((msg) => {
  if (msg && msg.target === 'worker' && msg.type === 'stats') {
    // The numbers that decide whether this machine can keep up, on the toolbar tooltip so they
    // can be read without a debugger: ms per 10 ms frame, and how much has been skipped.
    const s = msg.payload || {};
    const parts = [];
    if (s.modelMs != null) parts.push(`${s.modelMs} ms per 10 ms frame`);
    if (s.dropped) parts.push(`${s.dropped} gaps`);
    if (s.skipped) parts.push(`${s.skipped} skips`);
    if (s.latencyMs) parts.push(`${s.latencyMs} ms behind the picture`);
    chrome.action.setTitle({ title: parts.length ? `Voice Left: ${parts.join(', ')}` : 'Voice Left' }).catch(() => {});
    console.log('[voice left stats]', s);
  }
});
