/* Voice Left — page behaviour. No dependencies. */
(function () {
  'use strict';

  var root = document.documentElement;
  var reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  var demos = [];

  /* ---------------- language ---------------- */
  var TITLES = {
    en: 'Voice Left — takes the music out of a video, keeps the voices',
    ar: 'Voice Left — بيشيل الموسيقى من الفيديو ويسيب الأصوات'
  };

  function applyLang(lang, remember) {
    lang = lang === 'ar' ? 'ar' : 'en';
    root.dataset.lang = lang;
    root.lang = lang;
    root.dir = lang === 'ar' ? 'rtl' : 'ltr';
    document.title = TITLES[lang];
    var buttons = document.querySelectorAll('[data-set-lang]');
    for (var i = 0; i < buttons.length; i++) {
      var on = buttons[i].getAttribute('data-set-lang') === lang;
      buttons[i].classList.toggle('is-on', on);
      buttons[i].setAttribute('aria-pressed', on ? 'true' : 'false');
    }
    if (remember) {
      try { localStorage.setItem('vl-lang', lang); } catch (e) {}
    }
    stopAllAudio();
  }

  var params = new URLSearchParams(location.search);
  var saved = null;
  try { saved = localStorage.getItem('vl-lang'); } catch (e) {}
  var initial = params.get('lang') || saved || ((navigator.language || '').toLowerCase().indexOf('ar') === 0 ? 'ar' : 'en');
  applyLang(initial, false);

  var langButtons = document.querySelectorAll('[data-set-lang]');
  for (var b = 0; b < langButtons.length; b++) {
    langButtons[b].addEventListener('click', function () {
      applyLang(this.getAttribute('data-set-lang'), true);
    });
  }

  /* ---------------- reveal on scroll ---------------- */
  var reveals = document.querySelectorAll('.reveal');
  if ('IntersectionObserver' in window && !reduce) {
    var io = new IntersectionObserver(function (entries) {
      entries.forEach(function (entry) {
        if (entry.isIntersecting) {
          entry.target.classList.add('is-in');
          io.unobserve(entry.target);
        }
      });
    }, { rootMargin: '0px 0px -12% 0px', threshold: 0.12 });
    for (var r = 0; r < reveals.length; r++) io.observe(reveals[r]);
  } else {
    for (var r2 = 0; r2 < reveals.length; r2++) reveals[r2].classList.add('is-in');
  }

  /* ---------------- mark parallax ---------------- */
  if (!reduce && window.matchMedia('(hover: hover) and (pointer: fine)').matches) {
    var arts = document.querySelectorAll('.hero__art');
    for (var a = 0; a < arts.length; a++) {
      (function (art) {
        var mark = art.querySelector('.mark');
        if (!mark) return;
        art.addEventListener('pointermove', function (e) {
          var box = art.getBoundingClientRect();
          var x = (e.clientX - box.left) / box.width - 0.5;
          var y = (e.clientY - box.top) / box.height - 0.5;
          mark.style.transform = 'perspective(900px) rotateY(' + (x * 9).toFixed(2) + 'deg) rotateX(' + (-y * 9).toFixed(2) + 'deg) translateZ(0)';
        });
        art.addEventListener('pointerleave', function () {
          mark.style.transform = '';
        });
      })(arts[a]);
    }
  }

  /* ---------------- the button demo ---------------- */
  /* The two clips ship as base64 text, in two parts each, so the bytes are exactly
     the files the pipeline produced. They are stitched back into a Blob here. */
  function loadClip(name) {
    var parts = ['assets/' + name + '.a.b64', 'assets/' + name + '.b.b64'];
    return Promise.all(parts.map(function (u) { return fetch(u, { cache: 'force-cache' }); }))
      .then(function (rs) {
        if (!rs[0].ok || !rs[1].ok) throw new Error('clip missing');
        return Promise.all(rs.map(function (r) { return r.text(); }));
      })
      .then(function (t) {
        var b64 = (t[0] + t[1]).replace(/\s+/g, '');
        var bin = atob(b64), n = bin.length, bytes = new Uint8Array(n);
        for (var i = 0; i < n; i++) bytes[i] = bin.charCodeAt(i);
        return URL.createObjectURL(new Blob([bytes], { type: 'audio/mpeg' }));
      });
  }

  function clipReady(ok) {
    var times = document.querySelectorAll('[data-time]');
    var progs = document.querySelectorAll('[data-prog]');
    for (var i = 0; i < times.length; i++) times[i].hidden = !ok;
    for (var k = 0; k < progs.length; k++) progs[k].parentElement.hidden = !ok;
  }

  var COPY = {
    en: { on: 'music on', off: 'music removed' },
    ar: { on: 'الموسيقى شغالة', off: 'الموسيقى اتشالت' }
  };

  function fmt(t) {
    if (!isFinite(t) || t < 0) t = 0;
    var m = Math.floor(t / 60);
    var s = Math.floor(t % 60);
    return m + ':' + (s < 10 ? '0' : '') + s;
  }

  var demoNodes = document.querySelectorAll('[data-demo]');
  for (var d = 0; d < demoNodes.length; d++) {
    demos.push(setupDemo(demoNodes[d]));
  }

  function setupDemo(box) {
    var page = box.closest('.page');
    var lang = (page && page.getAttribute('data-for')) || 'en';
    var btn = box.querySelector('.vlbtn');
    var before = box.querySelector('[data-aud-before]');
    var after = box.querySelector('[data-aud-after]');
    var waveBefore = box.querySelector('.wave--before');
    var waveAfter = box.querySelector('.wave--after');
    var stateEl = box.querySelector('[data-state]');
    var timeEl = box.querySelector('[data-time]');
    var progEl = box.querySelector('[data-prog]');
    var stopEl = box.querySelector('[data-stop]');
    if (!btn || !before || !after) return null;

    var started = false;
    var removed = false;
    var raf = null;

    function paint() {
      btn.classList.toggle('is-on', removed);
      btn.setAttribute('aria-pressed', removed ? 'true' : 'false');
      if (waveBefore) waveBefore.classList.toggle('is-live', !removed);
      if (waveAfter) waveAfter.classList.toggle('is-live', removed);
      if (stateEl) stateEl.textContent = removed ? COPY[lang].off : COPY[lang].on;
      if (stopEl) stopEl.hidden = !started;
      before.volume = removed ? 0 : 1;
      after.volume = removed ? 1 : 0;
    }

    function tick() {
      var t = before.currentTime || 0;
      var dur = before.duration || 12;
      if (timeEl) timeEl.textContent = fmt(t);
      if (progEl) progEl.style.width = Math.min(100, (t / dur) * 100).toFixed(2) + '%';
      raf = started ? requestAnimationFrame(tick) : null;
    }


    function start() {
      stopOthers(box);
      before.currentTime = 0;
      after.currentTime = 0;
      var p1 = before.play();
      var p2 = after.play();
      if (p1 && p1.catch) p1.catch(function () {});
      if (p2 && p2.catch) p2.catch(function () {});
      started = true;
      if (!raf) raf = requestAnimationFrame(tick);
    }

    btn.addEventListener('click', function () {
      if (!started) {
        start();
        removed = true;
      } else {
        removed = !removed;
      }
      paint();
    });

    if (stopEl) {
      stopEl.addEventListener('click', function () {
        before.pause();
        after.pause();
        before.currentTime = 0;
        after.currentTime = 0;
        started = false;
        removed = false;
        paint();
        if (timeEl) timeEl.textContent = '0:00';
        if (progEl) progEl.style.width = '0%';
        if (raf) { cancelAnimationFrame(raf); raf = null; }
      });
    }

    paint();
    return { stop: function () {
      before.pause();
      after.pause();
      started = false;
      removed = false;
      paint();
      if (raf) { cancelAnimationFrame(raf); raf = null; }
    }, box: box };
  }

  function stopOthers(keep) {
    for (var i = 0; i < demos.length; i++) {
      if (demos[i] && demos[i].box !== keep) demos[i].stop();
    }
  }

  function attachClips() {
    var jobs = [['demo-before', 'data-aud-before'], ['demo-after', 'data-aud-after']];
    return Promise.all(jobs.map(function (job) {
      return loadClip(job[0]).then(function (url) {
        var els = document.querySelectorAll('[' + job[1] + ']');
        for (var i = 0; i < els.length; i++) { els[i].src = url; els[i].load(); }
      });
    })).then(function () { clipReady(true); })
       .catch(function () { clipReady(false); });
  }
  attachClips();

  function stopAllAudio() {
    for (var i = 0; i < demos.length; i++) if (demos[i]) demos[i].stop();
  }

  /* ---------------- download ---------------- */
  var FALLBACK = { tag: 'v0.1.15', file: 'voice-left-0.1.15-win-x64.exe', bytes: 117647189 };
  var release = FALLBACK;
  var releaseUrl = 'https://github.com/Mahm0udhazem/voice-left/releases/download/' + FALLBACK.tag + '/' + FALLBACK.file;

  fetch('release.json', { cache: 'no-store' })
    .then(function (r) { return r.ok ? r.json() : null; })
    .then(function (j) {
      if (j && j.file) {
        release = j;
        releaseUrl = 'https://github.com/Mahm0udhazem/voice-left/releases/download/' + j.tag + '/' + j.file;
        relabel();
      }
    })
    .catch(function () {});

  function copy(lang) {
    var mb = (release.bytes / 1e6).toFixed(1);
    var ver = String(release.tag || '').replace(/^v/, '');
    if (lang === 'ar') {
      return {
        idle: 'نزّل نسخة ' + ver + ' · ' + mb + ' ميجا',
        busy: 'بينزل ',
        done: 'اتنزّل · نزّله تاني',
        warn: 'التنزيل بدأ · بص في التنزيلات'
      };
    }
    return {
      idle: 'Download ' + release.tag + ' · ' + mb + ' MB',
      busy: 'Downloading ',
      done: 'Saved to your downloads · again',
      warn: 'Download started · check your downloads'
    };
  }

  var dlButtons = document.querySelectorAll('[data-dl]');
  for (var i = 0; i < dlButtons.length; i++) {
    dlButtons[i].addEventListener('click', function () { beginDownload(this); });
  }

  function relabel() {
    for (var i = 0; i < dlButtons.length; i++) {
      var el = dlButtons[i];
      if (el.dataset.state && el.dataset.state !== 'idle') continue;
      var lang = el.closest('.page') ? el.closest('.page').getAttribute('data-for') : 'en';
      el.querySelector('[data-dl-label]').textContent = copy(lang).idle;
    }
  }
  relabel();

  function setBtn(el, state, pct) {
    el.dataset.state = state;
    el.classList.toggle('is-busy', state === 'busy');
    el.classList.toggle('is-done', state === 'done');
    el.classList.toggle('is-warn', state === 'warn');
    el.style.setProperty('--p', (pct || 0) + '%');
  }

  function beginDownload(el) {
    if (el.dataset.state === 'busy') return;
    var lang = el.closest('.page') ? el.closest('.page').getAttribute('data-for') : 'en';
    var c = copy(lang);
    var label = el.querySelector('[data-dl-label]');
    setBtn(el, 'busy', 0);
    label.textContent = c.busy + ' 0%';

    fetch(release.file, { cache: 'no-store' })
      .then(function (res) {
        if (!res.ok) throw new Error('HTTP ' + res.status);
        if (!res.body || !res.body.getReader) throw new Error('no stream');
        var total = Number(res.headers.get('content-length')) || release.bytes || 0;
        var reader = res.body.getReader();
        var chunks = [];
        var got = 0;
        function pump() {
          return reader.read().then(function (step) {
            if (step.done) return chunks;
            chunks.push(step.value);
            got += step.value.length;
            var pct = total ? Math.min(99, Math.round((got / total) * 100)) : 0;
            el.style.setProperty('--p', pct + '%');
            label.textContent = c.busy + ' ' + pct + '%';
            return pump();
          });
        }
        return pump().then(function (all) {
          var blob = new Blob(all, { type: 'application/zip' });
          var url = URL.createObjectURL(blob);
          var a = document.createElement('a');
          a.href = url;
          a.download = release.file;
          document.body.appendChild(a);
          a.click();
          a.remove();
          setTimeout(function () { URL.revokeObjectURL(url); }, 30000);
        });
      })
      .then(function () {
        setBtn(el, 'done', 100);
        label.textContent = c.done;
      })
      .catch(function () {
        // The browser cannot read GitHub's release bytes from this page, so hand the
        // download to the browser itself. The page stays where it is.
        var a = document.createElement('a');
        a.href = releaseUrl;
        a.download = release.file;
        a.rel = 'noopener';
        document.body.appendChild(a);
        a.click();
        a.remove();
        setBtn(el, 'warn', 100);
        label.textContent = c.warn;
      });
  }
})();
