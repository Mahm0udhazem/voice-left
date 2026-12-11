// The window. All the work happens in the main process; this file only drives
// the UI and shows the two brand button states the designer supplied.
let input = null, output = null, processed = null, brand = null, showingProcessed = true;
let audioOnly = false, startedAt = 0;

const $ = (id) => document.getElementById(id);
// Windows paths use backslashes, so never split on '/'.
const baseName = (p) => String(p || '').split(/[\\/]/).pop();

async function boot() {
  brand = await window.vl.brand();
  $('name').textContent = brand.name;
  $('tagline').textContent = brand.tagline.en;
  $('mark').src = '../brand/icons/icon128.png';
  $('btn-img').src = '../brand/button-on@3x.png';
  document.title = brand.name;
  // Before anything else: can this copy of the program actually do the job? A missing model, a
  // missing worklet or an engine that will not open the model are all things the user can do
  // nothing about, and they must be said plainly on screen rather than discovered after a wait.
  await preflight();
  const c = await window.vl.codecs();
  const note = document.getElementById('codec-note');
  // One quiet line saying what the program does: it decodes the video itself, nothing to install.
  if (c.message) { note.textContent = c.message; note.classList.remove('hidden'); }
  // No ffmpeg is no longer a reason to stop: the engine inside the app decodes and encodes.
  if (!c.ok) { note.style.borderColor = '#3a3a4a'; }
  checkForUpdate();
}

// The refusal. If the model, the worklet or the engine is not usable, the window says so in words
// and will not take a file: better a program that says it is broken than one that quietly hands
// back the original audio and looks like it worked.
async function preflight() {
  let r = null;
  try { r = await window.vl.selfCheck(); } catch (e) { r = { ok: false, problems: [String(e && e.message || e)] }; }
  const bar = $('fault');
  if (!r || r.ok) { bar.classList.add('hidden'); return true; }
  const esc = (s) => String(s).replace(/[<>&]/g, (ch) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;' }[ch]));
  const lines = (r.problems && r.problems.length ? r.problems : ['The audio engine did not start.'])
    .map((p) => `<li>${esc(p)}</li>`)
    .join('');
  // No absolute paths in the sentence: on someone else's machine they are noise, and a raw build
  // path in a red banner reads like a developer build leaked. The paths sit in Details, collapsed.
  const det = (r.details && r.details.length)
    ? `<details><summary>Details</summary><pre>${r.details.map(esc).join('\n')}</pre></details>`
    : '';
  bar.innerHTML = `<b>This copy cannot remove music yet, so it will not take a file.</b>`
    + `<span>Something it needs is missing or will not open. Reinstalling the program is the fix; nothing you do here will change it.</span>`
    + `<ul>${lines}</ul>${det}`;
  bar.classList.remove('hidden');
  // Take the controls away rather than leaving a button that cannot work.
  const drop = $('drop');
  drop.textContent = 'Unavailable until the problem above is fixed';
  drop.style.pointerEvents = 'none';
  drop.style.opacity = '.5';
  $('go').disabled = true;
  return false;
}

// Updates come from the GitHub release page itself, so there is no update server to run.
// The bar stays hidden unless there is genuinely a newer version than this build.
async function checkForUpdate() {
  let r;
  try { r = await window.vl.checkUpdate(); } catch { return; }
  if (!r || !r.ok) return;
  $('ver').textContent = 'Version ' + r.current;
  if (!r.newer) return;
  const latest = String(r.latest || '').replace(/^v/, '');
  $('update-bar').classList.remove('hidden');
  $('update-text').textContent = `Version ${latest} is out. This is ${r.current}.`;
  const go = $('update-go');
  if (!r.asset) {
    $('update-text').textContent = `Version ${latest} is out. Open the release page to download it.`;
    return;
  }
  go.classList.remove('hidden');
  go.onclick = async () => {
    go.disabled = true;
    go.textContent = 'Downloading';
    $('update-prog-wrap').classList.remove('hidden');
    window.vl.onUpdateProgress((p) => { $('update-prog').style.width = p + '%'; });
    let d;
    try { d = await window.vl.downloadUpdate(r.asset.url); } catch (e) { d = { ok: false, error: String(e) }; }
    if (!d || !d.ok) {
      go.disabled = false; go.textContent = 'Download the update';
      $('update-text').textContent = 'The download did not finish. You can get the file from the release page.';
      return;
    }
    go.classList.add('hidden');
    $('update-prog-wrap').classList.add('hidden');
    // Said plainly, because the warning is the same one he saw the first time and it is not a fault.
    $('update-text').textContent = d.next || 'The update is downloaded. Finish installing it, then open this program again.';
  };
}

$('tab-files').onclick = () => {
  $('tab-files').classList.add('on'); $('tab-browser').classList.remove('on');
  $('pane-files').classList.remove('hidden'); $('pane-browser').classList.add('hidden');
};
$('tab-browser').onclick = () => {
  $('tab-browser').classList.add('on'); $('tab-files').classList.remove('on');
  $('pane-browser').classList.remove('hidden'); $('pane-files').classList.add('hidden');
};
$('open-release').onclick = () => window.vl.openExternal('https://github.com/Mahm0udhazem/voice-left/releases/latest');

async function setInput(p) {
  input = p;
  output = p.replace(/\.[^.]+$/, '') + ' - voice left.mp4';
  $('drop').textContent = baseName(p);
  $('go').disabled = false;
  $('status').textContent = '';
  $('player').classList.add('hidden');
  $('done-row').classList.add('hidden');
  // Ask what is inside before the work starts. A file the engine cannot decode should be named
  // now, not discovered after a wait.
  const note = $('file-note');
  let r = null;
  try { r = await window.vl.probe(p); } catch { r = null; }
  // A file with no picture gets a sound file back, and says so before the work starts rather
  // than after: a .wav he can double-click, not a video with nowhere to put the sound.
  audioOnly = false;
  try {
    const ins = await window.vl.inspect(p);
    if (ins && ins.hasVideo === false) {
      audioOnly = true;
      output = p.replace(/\.[^.]+$/, '') + ' - voice left.wav';
    }
  } catch { audioOnly = false; }
  if (r && r.warning) { note.textContent = r.warning; note.classList.remove('hidden'); }
  else if (audioOnly) {
    note.textContent = 'This file has no picture in it, so the result is a sound file you can play anywhere.';
    note.classList.remove('hidden');
  }
  else { note.classList.add('hidden'); note.textContent = ''; }
}

async function choose() {
  const p = await window.vl.pickFile();
  if (!p) return;
  await setInput(p);
}
$('drop').onclick = choose;
$('drop').addEventListener('dragover', (e) => { e.preventDefault(); $('drop').classList.add('over'); });
$('drop').addEventListener('dragleave', () => $('drop').classList.remove('over'));
$('drop').addEventListener('drop', async (e) => {
  e.preventDefault(); $('drop').classList.remove('over');
  const f = e.dataTransfer.files && e.dataTransfer.files[0];
  if (!f) return;
  const p = window.vl.pathFor ? window.vl.pathFor(f) : '';
  if (!p) { $('status').textContent = 'That file could not be read from disk. Use the button to choose it instead.'; return; }
  await setInput(p);
});

$('go').onclick = async () => {
  const dest = await window.vl.pickOutput(output);
  if (!dest) return;
  output = dest;
  $('go').disabled = true;
  $('status').textContent = 'working...';
  $('cancel').classList.remove('hidden');
  $('prog').style.width = '0%';
  startedAt = Date.now();
  const t0 = Date.now();
  try {
    const r = await window.vl.process({ input, output });
    $('cancel').classList.add('hidden');
    if (r && r.cancelled) {
      $('status').textContent = 'Stopped. Nothing was saved.';
      $('go').disabled = false;
      $('prog').style.width = '0%';
      return;
    }
    processed = output;
    $('status').textContent = '';
    // The result, not the method: what came out, and how long it took. No algorithm names here.
    $('done').textContent = `Music removed, voice kept. ${r.seconds.toFixed(0)} s of audio in ${(r.wallMs / 1000).toFixed(1)} s.`;
    $('done-row').classList.remove('hidden');
    $('prog').style.width = '100%';
    if (r && r.audioOnly) {
      $('player').classList.add('hidden');
      $('done').textContent += ' · saved as a sound file';
    } else {
      showVideo(true);
    }
  } catch (e) {
    // The program decodes with its own decoder, so a failure here is about the file, not about
    // something missing from the machine. Never word it as an install step.
    const msg = String(e && e.message || e);
    console.log('process failed:', msg);
    $('cancel').classList.add('hidden');
    $('status').textContent = 'That file could not be opened. Nothing needs to be installed: an H.264 MP4, a WebM or an Opus file will work.';
    $('go').disabled = false;
  }
};
$('reveal').onclick = () => window.vl.reveal(processed);

function showVideo(processedFirst) {
  showingProcessed = processedFirst;
  const v = $('video');
  v.src = 'file://' + encodeURI(showingProcessed ? processed : input);
  $('player').classList.remove('hidden');
  $('btn-img').src = showingProcessed ? '../brand/button-on@3x.png' : '../brand/button-off@3x.png';
  $('badge').classList.toggle('hidden', !showingProcessed);
  v.play().catch(() => {});
}

// The button is a comparison switch: the processed file, then the original, so
// the difference is audible in one click.
$('toggle').onclick = () => {
  if (!processed) return;
  const t = $('video').currentTime;
  showVideo(!showingProcessed);
  $('video').currentTime = t;
};

$('cancel').onclick = async () => {
  $('cancel').disabled = true;
  $('cancel').textContent = 'Stopping';
  try { await window.vl.cancel(); } finally {
    $('cancel').disabled = false;
    $('cancel').textContent = 'Cancel';
  }
};

// A share and a time left, from the machine's own speed on this file, because a bare counter is
// what made the browser version feel stuck.
window.vl.onProgress((p) => {
  const s = typeof p === 'number' ? p : p.s;
  const total = typeof p === 'number' ? 0 : p.total;
  if (!total) { $('status').textContent = `working... ${s.toFixed(0)} s of audio`; return; }
  const share = Math.max(0, Math.min(1, s / total));
  $('prog').style.width = `${(share * 100).toFixed(1)}%`;
  const elapsed = (Date.now() - startedAt) / 1000;
  const left = s > 1 && elapsed > 1 ? (total - s) * (elapsed / s) : null;
  const when = left == null ? '' : left >= 90 ? ` · about ${Math.round(left / 60)} min left` : ` · about ${Math.max(1, Math.round(left))} s left`;
  $('status').textContent = `working... ${Math.round(share * 100)}%${when}`;
});
boot();
