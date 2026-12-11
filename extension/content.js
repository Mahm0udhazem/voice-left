// The button he asked for, in the player's own control bar next to the volume button, on YouTube
// only, because that is where a person is already thinking about sound.
// It never starts on its own: one press starts it for this tab, another press stops it.
const BTN_ID = 'voice-left-btn';

function svg(active) {
  const c = active ? '#4ad295' : 'currentColor';
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="22" height="22" fill="none"
    stroke="${c}" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"
    style="display:block;margin:0 auto">
    <path d="M9 18V6l10-2v12"/><circle cx="6.5" cy="18" r="2.5"/><circle cx="16.5" cy="16" r="2.5"/>
    <path d="M3 3l18 18" stroke="${c}"/></svg>`;
}

function paint(active) {
  const b = document.getElementById(BTN_ID);
  if (!b) return;
  b.innerHTML = svg(active);
  b.dataset.on = active ? '1' : '0';
  b.title = active
    ? 'Voice Left is on for this tab. Click to stop.'
    : 'Voice Left: click to remove the music from this video';
}

function makeButton() {
  const b = document.createElement('button');
  b.id = BTN_ID;
  b.className = 'ytp-button';
  b.type = 'button';
  b.style.cssText = 'width:36px;height:100%;padding:0;border:0;background:none;cursor:pointer;opacity:.92';
  b.innerHTML = svg(false);
  b.addEventListener('click', async (e) => {
    e.preventDefault(); e.stopPropagation();
    b.disabled = true;
    try {
      const r = await chrome.runtime.sendMessage({ target: 'bg', type: 'toggle' });
      paint(!!(r && r.activeTabId != null));
    } catch {}
    b.disabled = false;
  });
  return b;
}

function place() {
  const bar = document.querySelector('.ytp-right-controls');
  if (!bar || bar.querySelector('#' + BTN_ID)) return;
  const b = makeButton();
  // Next to the volume control, which is where the user already is when they think about sound.
  const anchor = bar.querySelector('.ytp-volume-panel') || bar.querySelector('.ytp-mute-button')
    || bar.querySelector('.ytp-settings-button');
  if (anchor && anchor.parentNode === bar) bar.insertBefore(b, anchor);
  else bar.insertBefore(b, bar.firstChild);
  sync();
}

async function sync() {
  try {
    const s = await chrome.runtime.sendMessage({ target: 'bg', type: 'state' });
    paint(!!(s && s.activeTabId != null));
  } catch {}
}

place();
let queued = false;
new MutationObserver(() => {
  if (queued) return;
  queued = true;
  setTimeout(() => { queued = false; place(); }, 400);
}).observe(document.documentElement, { childList: true, subtree: true });
setInterval(sync, 1500);

// Where the video is right now. A saved result is only reusable if the store remembers the point
// in the video it starts from, and this is the only context that can read the player's clock.
chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  if (msg && msg.type === 'position') {
    const v = document.querySelector('video');
    reply({ position: v && isFinite(v.currentTime) ? v.currentTime : null });
    return true;
  }
  return false;
});
