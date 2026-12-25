/*
 * Dark unless the reader has chosen light. Loaded in the head, before anything paints, so a
 * reader who chose light never sees a dark flash first.
 */
(function () {
  var KEY = 'poollens.theme';
  var root = document.documentElement;
  var saved = null;
  // Storage throws when it is blocked; the switch then works for this page only.
  try { saved = localStorage.getItem(KEY); } catch (e) { /* see above */ }
  if (saved === 'light') root.setAttribute('data-theme', 'light');

  document.addEventListener('DOMContentLoaded', function () {
    var bar = document.querySelector('.topbar');
    if (!bar) return;
    var b = document.createElement('button');
    b.type = 'button';
    b.className = 'theme-switch';
    function label() {
      b.textContent = root.getAttribute('data-theme') === 'light' ? 'Dark mode' : 'Light mode';
    }
    b.addEventListener('click', function () {
      var light = root.getAttribute('data-theme') !== 'light';
      if (light) root.setAttribute('data-theme', 'light'); else root.removeAttribute('data-theme');
      try { localStorage.setItem(KEY, light ? 'light' : 'dark'); } catch (e) { /* see above */ }
      label();
    });
    label();
    bar.insertBefore(b, bar.querySelector('.nav-auth'));
  });
})();
