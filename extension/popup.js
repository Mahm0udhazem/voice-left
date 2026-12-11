// The panel he reaches for: on and off, the delay, and the numbers live instead of on hover.
const $ = (id) => document.getElementById(id);
let tabId = null, timer = null, override = null;

function verdictOf(ms) {
  if (ms == null) return null;
  if (ms < 8) return ['good', 'Keeping up comfortably'];
  if (ms < 10) return ['edge', 'Just keeping up'];
  return ['bad', 'This machine cannot keep up'];
}

function render(s) {
  const st = s || {};
  const on = st.activeTabId != null && st.activeTabId === tabId;
  $('power').dataset.on = on ? '1' : '0';
  $('powerText').textContent = on ? 'On for this tab' : 'Off';
  const stats = st.stats || {};
  const v = verdictOf(stats.modelMs);
  const verdict = $('verdict');
  const result = $('result');
  // The line that matters says what came out, not how it was done.
  // When the machine cannot keep up the result line would be a lie, so it goes and the advice
  // takes its place.
  result.hidden = !on || !!st.error || !!(v && v[0] === 'bad');
  // If this video has been done before, say so: it is the difference between "wait again" and
  // "you already have this one".
  const cacheNote = $('cacheNote');
  if (cacheNote) {
    if (st.cached) {
      const days = Math.max(0, Math.round((Date.now() - st.cached.at) / 86400000));
      cacheNote.textContent = days < 1
        ? 'This video is saved already, from earlier today.'
        : `This video is saved already, from ${days} day${days === 1 ? '' : 's'} ago.`;
      cacheNote.hidden = false;
    } else { cacheNote.hidden = true; cacheNote.textContent = ''; }
  }
  if (!on) {
    verdict.dataset.state = '';
    verdict.textContent = 'Not running';
    $('nums').textContent = 'Press the button above to start on this tab.';
  } else if (st.error) {
    verdict.dataset.state = 'bad';
    verdict.textContent = 'Stopped';
    $('nums').textContent = st.error;
  } else if (v) {
    verdict.dataset.state = v[0];
    verdict.textContent = v[1];
    const bits = [`${stats.modelMs} ms of work per 10 ms of sound`];
    if (stats.dropped) bits.push(`${stats.dropped} gaps`);
    if (stats.skipped) bits.push(`${stats.skipped} jumps`);
    if (stats.latencyMs) bits.push(`${stats.latencyMs} ms behind the picture`);
    $('nums').textContent = bits.join(' · ');
    // When it cannot keep up, say what that means and what he can do about it, rather than only
    // that the numbers are bad. The sound is still the sound; it is the timing that suffers.
    const advice = $('advice');
    if (advice) {
      if (v[0] === 'bad') {
        advice.textContent = 'The sound will stutter and drift behind the picture on this machine. '
          + 'Turning it off restores the normal sound. For a clean result, save the file and open it in the desktop app.';
        advice.hidden = false;
      } else { advice.hidden = true; advice.textContent = ''; }
    }
  } else {
    verdict.dataset.state = '';
    verdict.textContent = 'Starting';
    $('nums').textContent = 'Measuring this machine, first second of audio.';
  }
  const e = $('err');
  if (st.captureEnded && !on) {
    e.style.display = 'block';
    e.textContent = 'The tab stopped sharing its sound. Press the button to start again.';
  } else { e.style.display = 'none'; }
}

function renderRecord(st) {
  const on = st.recordTabId != null && st.recordTabId === tabId;
  const btn = $('rec');
  btn.dataset.on = on ? '1' : '0';
  if (on) {
    const secs = st.recordStartedAt ? Math.max(0, Math.round((Date.now() - st.recordStartedAt) / 1000)) : 0;
    btn.textContent = `Stop and save  ${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')}`;
  } else if (st.saved && Date.now() - st.saved.at < 120000) {
    const mb = (st.saved.bytes / 1048576).toFixed(1);
    btn.textContent = `Saved ${st.saved.filename} (${mb} MB)`;
  } else {
    btn.textContent = "Save this tab's audio";
  }
}

async function refresh() {
  try {
    const s = await chrome.runtime.sendMessage({ target: 'bg', type: 'state' });
    render(s);
    renderRecord(s || {});
  } catch { render(null); }
}

async function init() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  tabId = tab ? tab.id : null;
  const got = await chrome.storage.local.get('depthFrames');
  override = got && got.depthFrames ? got.depthFrames : null;
  if (override) { $('delay').value = override; $('delayVal').textContent = `${override * 10} ms`; }
  await refresh();
  timer = setInterval(refresh, 700);
}

$('power').addEventListener('click', async () => {
  if (tabId == null) return;
  $('power').disabled = true;
  try {
    await chrome.runtime.sendMessage({ target: 'bg', type: 'toggle', tabId });
    await refresh();
  } finally { $('power').disabled = false; }
});

$('rec').addEventListener('click', async () => {
  if (tabId == null) return;
  $('rec').disabled = true;
  try {
    await chrome.runtime.sendMessage({ target: 'bg', type: 'record-toggle', tabId });
    await refresh();
  } finally { $('rec').disabled = false; }
});

$('delay').addEventListener('input', (e) => {
  const frames = +e.target.value;
  $('delayVal').textContent = `${frames * 10} ms`;
});
$('delay').addEventListener('change', async (e) => {
  const frames = +e.target.value;
  await chrome.runtime.sendMessage({ target: 'bg', type: 'depth-set', frames });
});
$('reset').addEventListener('click', async () => {
  await chrome.storage.local.remove('depthFrames');
  $('delayVal').textContent = 'auto';
  $('delay').value = 12;
});
window.addEventListener('unload', () => clearInterval(timer));
init();
