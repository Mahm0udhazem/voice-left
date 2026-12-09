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
    // One glance should answer "is this machine keeping up?", because that single fact decides
    // whether the sound is clean. The raw numbers follow it, because they are what tells us
    // whether a cheaper path is needed.
    const s = msg.payload || {};
    const parts = [];
    if (s.modelMs != null) {
      const verdict =
        s.modelMs < 8 ? 'keeping up comfortably'
        : s.modelMs < 10 ? 'just keeping up'
        : 'too slow, the sound will break up';
      parts.push(`Voice Left: ${verdict}`);
      parts.push(`${s.modelMs} ms of work per 10 ms of audio`);
    } else {
      parts.push('Voice Left');
    }
    if (s.dropped) parts.push(`${s.dropped} gaps`);
    if (s.skipped) parts.push(`${s.skipped} jumps`);
    if (s.latencyMs) parts.push(`${s.latencyMs} ms behind the picture`);
    chrome.action.setTitle({ title: parts.join(' \u00b7 ') }).catch(() => {});
    console.log('[voice left stats]', s);
  }
});
