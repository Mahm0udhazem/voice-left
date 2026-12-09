// The window. All the work happens in the main process; this file only drives
// the UI and shows the two brand button states the designer supplied.
let input = null, output = null, processed = null, brand = null, showingProcessed = true;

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
  const c = await window.vl.codecs();
  const note = document.getElementById('codec-note');
  // One quiet line saying what the program does: it decodes the video itself, nothing to install.
  if (c.message) { note.textContent = c.message; note.classList.remove('hidden'); }
  // No ffmpeg is no longer a reason to stop: the engine inside the app decodes and encodes.
  if (!c.ok) { note.style.borderColor = '#3a3a4a'; }
  checkForUpdate();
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
  if (r && r.warning) { note.textContent = r.warning; note.classList.remove('hidden'); }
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
  const t0 = Date.now();
  try {
    const r = await window.vl.process({ input, output });
    processed = output;
    $('status').textContent = '';
    $('done').textContent = `${r.seconds.toFixed(0)} s of audio in ${(r.wallMs / 1000).toFixed(1)} s, ${r.modelMsPerFrame.toFixed(1)} ms per 10 ms frame`;
    $('done-row').classList.remove('hidden');
    $('prog').style.width = '100%';
    showVideo(true);
  } catch (e) {
    // The program decodes with its own decoder, so a failure here is about the file, not about
    // something missing from the machine. Never word it as an install step.
    const msg = String(e && e.message || e);
    console.log('process failed:', msg);
    $('status').textContent = 'That file could not be opened. Nothing needs to be installed: an H.264 MP4 or a WebM will work.';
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

window.vl.onProgress((s) => { $('status').textContent = `working... ${s.toFixed(0)} s of audio`; });
boot();
