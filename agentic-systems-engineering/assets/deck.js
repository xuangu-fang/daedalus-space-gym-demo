/* Minimal offline slide controller. Keys: ←/→ PageUp/PageDown Space Home End · F fullscreen · G/O contents · N notes · D open demo · Esc close · ? help */
(function () {
  'use strict';
  var slides = Array.prototype.slice.call(document.querySelectorAll('.slide'));
  var stage = document.getElementById('stage'), toc = document.getElementById('toc'), notes = document.getElementById('notes');
  var demo = document.getElementById('demo'), frame = demo.querySelector('iframe'), help = document.getElementById('help'), progress = document.getElementById('progress');
  var NOTES = window.DECK_NOTES || {}, cur = 0, mainCount = slides.filter(function (s) { return !s.hasAttribute('data-appendix'); }).length;

  function fit() { var s = Math.min(window.innerWidth / 1920, window.innerHeight / 1080); stage.style.transform = 'scale(' + s + ')'; }
  function label(i) { var s = slides[i]; return s.getAttribute('data-id') || ('S' + (i + 1)); }
  function show(i, silent) {
    i = Math.max(0, Math.min(slides.length - 1, i)); slides[cur].classList.remove('active'); cur = i; slides[cur].classList.add('active');
    if (!silent) try { history.replaceState(null, '', '#/' + label(cur)); } catch (e) { location.hash = '/' + label(cur); }
    progress.style.width = (100 * (cur + 1) / slides.length) + '%'; renderNotes();
    Array.prototype.forEach.call(toc.querySelectorAll('li[data-i]'), function (li) { li.classList.toggle('cur', +li.getAttribute('data-i') === cur); });
    document.title = label(cur) + ' · ' + (slides[cur].getAttribute('data-title') || '') ;
  }
  function fromHash() { var h = (location.hash || '').replace(/^#\/?/, ''); if (!h) return 0; for (var i = 0; i < slides.length; i++) if (label(i).toLowerCase() === h.toLowerCase()) return i; var n = parseInt(h, 10); return isNaN(n) ? 0 : n - 1; }
  function renderNotes() {
    var id = label(cur), n = NOTES[id];
    notes.innerHTML = '<h4>' + id + ' · 讲稿（N 关闭）</h4>' + (n ? n : '<p>（本页无讲稿）</p>');
  }
  function buildToc() {
    var html = '<h2>目录 · 点击跳转（G / O 关闭）</h2><ol>', act = '';
    slides.forEach(function (s, i) { var a = s.getAttribute('data-act'); if (a && a !== act) { act = a; html += '<li class="act">' + a + '</li>'; }
      html += '<li data-i="' + i + '"><b>' + label(i) + '</b><span>' + (s.getAttribute('data-title') || '') + '</span></li>'; });
    toc.innerHTML = html + '</ol>';
    toc.addEventListener('click', function (e) { var li = e.target.closest('li[data-i]'); if (li) { show(+li.getAttribute('data-i')); toc.classList.remove('open'); } else if (e.target === toc) toc.classList.remove('open'); });
  }
  function openDemo(url, title, status) {
    if (location.protocol === 'file:' && /mission-studio-showcase/.test(url)) { alert('Mission Studio 需要通过本地 HTTP 服务打开（运行 start.sh / start.bat 后访问 http://127.0.0.1:8765/）。当前为 file:// 方式，请使用本页静态截图。'); return; }
    demo.querySelector('.ttl').textContent = title || url; demo.querySelector('.st').textContent = status || ''; frame.src = url; demo.classList.add('open');
  }
  function closeDemo() { demo.classList.remove('open'); frame.src = 'about:blank'; window.focus(); }
  function fullscreen() { var d = document.documentElement; if (!document.fullscreenElement) (d.requestFullscreen || d.webkitRequestFullscreen || function () {}).call(d); else (document.exitFullscreen || document.webkitExitFullscreen).call(document); }

  document.addEventListener('click', function (e) {
    var b = e.target.closest('[data-demo]'); if (b) { e.preventDefault(); openDemo(b.getAttribute('data-demo'), b.getAttribute('data-demo-title'), b.getAttribute('data-demo-status')); return; }
    var g = e.target.closest('[data-goto]'); if (g) { e.preventDefault(); for (var i = 0; i < slides.length; i++) if (label(i) === g.getAttribute('data-goto')) show(i); }
  });
  demo.querySelector('.back').addEventListener('click', closeDemo);
  window.addEventListener('message', function (e) { if (e.data === 'deck:close-demo') closeDemo(); });
  document.getElementById('hud').addEventListener('click', function (e) { var a = e.target.getAttribute('data-act'); if (!a) return;
    if (a === 'prev') show(cur - 1); if (a === 'next') show(cur + 1); if (a === 'toc') toc.classList.toggle('open'); if (a === 'notes') notes.classList.toggle('open'); if (a === 'full') fullscreen(); if (a === 'help') help.classList.toggle('open'); if (a === 'print') window.print(); });
  document.addEventListener('keydown', function (e) {
    if (e.target && /INPUT|SELECT|TEXTAREA/.test(e.target.tagName)) return;
    if (demo.classList.contains('open')) { if (e.key === 'Escape') closeDemo(); return; }
    var k = e.key;
    if (k === 'Escape') { toc.classList.remove('open'); help.classList.remove('open'); notes.classList.remove('open'); return; }
    if (k === 'ArrowRight' || k === 'PageDown' || k === ' ' || k === 'ArrowDown') { e.preventDefault(); show(cur + 1); }
    else if (k === 'ArrowLeft' || k === 'PageUp' || k === 'ArrowUp' || k === 'Backspace') { e.preventDefault(); show(cur - 1); }
    else if (k === 'Home') show(0); else if (k === 'End') show(mainCount - 1);
    else if (k === 'f' || k === 'F') fullscreen(); else if (k === 'g' || k === 'G' || k === 'o' || k === 'O') toc.classList.toggle('open');
    else if (k === 'n' || k === 'N') notes.classList.toggle('open'); else if (k === '?' || k === 'h' || k === 'H') help.classList.toggle('open');
    else if (k === 'a' || k === 'A') show(mainCount);
    else if (k === 'd' || k === 'D') { var b = slides[cur].querySelector('[data-demo]'); if (b) b.click(); }
  });
  window.addEventListener('resize', fit); window.addEventListener('hashchange', function () { var i = fromHash(); if (i !== cur) show(i, true); });
  if (/[?&]calm=1/.test(location.search)) document.body.classList.add('calm');
  slides.forEach(function (s, i) { var p = s.querySelector('.pageno'); if (p && !p.textContent) p.textContent = label(i) + (s.hasAttribute('data-appendix') ? '' : ' / ' + mainCount); });
  buildToc(); fit(); slides.forEach(function (s) { s.classList.remove('active'); }); show(fromHash(), true);
  window.DECK = { show: show, count: slides.length, mainCount: mainCount, label: label, current: function () { return cur; } };
})();
