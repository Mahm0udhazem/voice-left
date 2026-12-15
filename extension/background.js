// The saved-results store, shared with the offscreen page: same origin, same database. The
// manifest declares this service worker as a module, so importScripts is not available here; a
// plain import of a file with no exports loads it and it hangs VLCache on the global, exactly as
// it does when the offscreen page loads it as an ordinary script.
import './cache.js';

// MV3 service worker. One click = one tab capture, Chrome 116+ pattern:
// getMediaStreamId() in the worker, consume the id in an offscreen document.
const OFFSCREEN_PATH = 'offscreen.html';
let activeTabId = null;
// Capture-to-file: same tab capture, no model, the audio goes straight to a file he can hand
// to the desktop app. Separate from the live path because they cannot both hold the tab.
let recordTabId = null, recordStartedAt = 0, lastSaved = null;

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

async function toggleTab(tab) {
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
    if (recordTabId !== null) { await stopRecord(); }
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
}


// The panel asks for this on a timer, so it stays cheap: the store lookup only happens for a tab
// that is actually being looked at, and a failure there must not blank the panel.
async function snapshot(tabId) {
  const base = { activeTabId, stats: lastState, error: lastError, captureEnded,
                 recordTabId, recordStartedAt, saved: lastSaved };
  base.cached = tabId != null ? await cachedFor(tabId) : null;
  return base;
}

async function startRecord(tab) {
  try {
    if (activeTabId !== null) {
      await chrome.runtime.sendMessage({ target: 'offscreen', type: 'stop' });
      activeTabId = null;
    }
    if (recordTabId !== null) await stopRecord();
    const streamId = await chrome.tabCapture.getMediaStreamId({ targetTabId: tab.id });
    await ensureOffscreen();
    // The video id goes in the name so the same video always produces the same key, which is
    // what lets the desktop app answer "already prepared" the second time he drops it.
    let host = 'tab', vid = '';
    try {
      const u = new URL(tab.url);
      host = u.hostname.replace(/^www\./, '') || 'tab';
      const v = u.searchParams.get('v');
      if (v) vid = '-' + v.slice(0, 11);
    } catch {}
    const d = new Date();
    const stamp = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}-${String(d.getHours()).padStart(2, '0')}${String(d.getMinutes()).padStart(2, '0')}`;
    const filename = `voice-left-${host}${vid}-${stamp}.webm`;
    const cacheKey = host + vid;
    // The saved result has to remember where in the video it began, or it can never be lined up
    // with the picture later. The player is the only thing that knows, and it lives in the page.
    let anchorSeconds = null;
    try {
      const pos = await chrome.tabs.sendMessage(tab.id, { type: 'position' });
      if (pos && typeof pos.position === 'number') anchorSeconds = pos.position;
    } catch { /* no player on this page: the entry is stored without an anchor */ }
    const msg = { target: 'offscreen', type: 'record-start', streamId, filename, cacheKey, anchorSeconds };
    try { await chrome.runtime.sendMessage(msg); }
    catch (e) { await new Promise((r) => setTimeout(r, 150)); await chrome.runtime.sendMessage(msg); }
    recordTabId = tab.id;
    recordStartedAt = Date.now();
    lastError = null;
    await chrome.action.setBadgeText({ text: 'REC' });
    await chrome.action.setTitle({ title: 'Voice Left: recording this tab to a file' }).catch(() => {});
  } catch (e) {
    lastError = 'could not start recording: ' + (e && e.message ? e.message : String(e));
    await chrome.action.setBadgeText({ text: 'ERR' }).catch(() => {});
  }
}

async function stopRecord() {
  try { await chrome.runtime.sendMessage({ target: 'offscreen', type: 'record-stop' }); } catch {}
  recordTabId = null;
  recordStartedAt = 0;
  await chrome.action.setBadgeText({ text: activeTabId ? 'ON' : '' }).catch(() => {});
}


// The same key the recorder uses, so the store and the file name agree about what "this video" is.
function cacheKeyFor(url) {
  try {
    const u = new URL(url);
    const host = u.hostname.replace(/^www\./, '') || 'tab';
    const v = u.searchParams.get('v');
    return host + (v ? '-' + v.slice(0, 11) : '');
  } catch { return ''; }
}

async function cachedFor(tabId) {
  try {
    const tab = await chrome.tabs.get(tabId);
    const key = cacheKeyFor(tab.url || '');
    if (!key || !self.VLCache) return null;
    return await self.VLCache.info(key);
  } catch { return null; }
}

chrome.action.onClicked.addListener((tab) => { toggleTab(tab); });

// What the last run left behind, so the panel can show the truth instead of guessing.
let lastState = null, lastError = null, captureEnded = false;

chrome.runtime.onMessage.addListener(async (msg, sender, reply) => {
  if (msg && msg.target === 'bg' && msg.type === 'toggle') {
    const id = msg.tabId != null ? msg.tabId : (sender && sender.tab ? sender.tab.id : null);
    if (id == null) { reply({ error: 'no tab' }); return true; }
    const tab = await chrome.tabs.get(id);
    await toggleTab(tab);
    reply(await snapshot(id));
    return true;
  }
  if (msg && msg.target === 'bg' && msg.type === 'record-toggle') {
    const id = msg.tabId != null ? msg.tabId : (sender && sender.tab ? sender.tab.id : null);
    if (id == null) { reply({ error: 'no tab' }); return true; }
    if (recordTabId === id) await stopRecord();
    else await startRecord(await chrome.tabs.get(id));
    reply(await snapshot(id));
    return true;
  }
  if (msg && msg.target === 'worker' && msg.type === 'save-file') {
    const p = msg.payload || {};
    try {
      const id = await chrome.downloads.download({ url: p.url, filename: p.filename, saveAs: false });
      lastSaved = { filename: p.filename, bytes: p.bytes, downloadId: id, at: Date.now() };
      lastError = null;
      chrome.action.setTitle({ title: `Voice Left: saved ${p.filename}` }).catch(() => {});
    } catch (e) {
      lastError = 'could not save the file: ' + (e && e.message ? e.message : String(e));
      chrome.action.setBadgeText({ text: 'ERR' }).catch(() => {});
    }
    return true;
  }
  if (msg && msg.target === 'bg' && msg.type === 'depth-set') {
    await chrome.storage.local.set({ depthFrames: msg.frames | 0 });
    reply({ ok: true });
    return true;
  }
  if (msg && msg.target === 'bg' && msg.type === 'state') {
    // the panel asks; nudge the offscreen page to answer with fresh numbers
    try { chrome.runtime.sendMessage({ target: 'offscreen', type: 'state' }); } catch {}
    reply(await snapshot(msg.tabId != null ? msg.tabId : null));
    return true;
  }
  if (msg && msg.target === 'worker' && msg.type === 'error') {
    lastError = (msg.payload && msg.payload.message) || 'unknown error';
    chrome.action.setBadgeText({ text: 'ERR' }).catch(() => {});
    chrome.action.setTitle({ title: `Voice Left: stopped - ${lastError}` }).catch(() => {});
    return;
  }
  if (msg && msg.target === 'worker' && msg.type === 'capture-ended') {
    captureEnded = true;
    activeTabId = null;
    chrome.action.setBadgeText({ text: '' }).catch(() => {});
    chrome.action.setTitle({ title: 'Voice Left: the tab stopped sharing its sound. Press the button again.' }).catch(() => {});
    return;
  }
  if (msg && msg.target === 'worker' && msg.type === 'state') {
    lastState = msg.payload || null;
    return;
  }
  if (msg && msg.target === 'worker' && msg.type === 'stats') {
    // One glance should answer "is this machine keeping up?", because that single fact decides
    // whether the sound is clean. The raw numbers follow it, because they are what tells us
    // whether a cheaper path is needed.
    const s = msg.payload || {};
    lastState = s;
    lastError = null;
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
