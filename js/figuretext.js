/*
 * Keeps text inside scaled SVG figures at the size it was authored at.
 *
 * The problem this solves is not obvious, and it defeated a direct measurement earlier: every
 * figure here is drawn into a fixed viewBox and displayed at `width: 100%`, so the browser
 * scales the whole drawing to its container. Text scales with it. A label authored at 14 is
 * 14 USER UNITS, not 14 CSS pixels, and the rendered size is 14 x (containerWidth / viewBoxWidth).
 *
 * Measured before this file existed:
 *
 *   figure                 viewBox   at 1280px      at 375px
 *   hero (viewBox 560)       560     11.7px          7.9px
 *   AMM charts (600)         600     15.6px          6.2px
 *
 * So the figures were below the project's 14px floor on a desktop and roughly half of it on a
 * phone -- on the axis labels of a teaching course, in an app whose standing complaint was that
 * it is hard to read. getComputedStyle reports the SPECIFIED value (14px), which is why a check
 * that trusted it reported the floor as met. Only the rendered geometry shows the truth.
 *
 * The fix is to divide the authored size by the scale, so the glyphs land at the intended CSS
 * size whatever the container does. Geometry is untouched: only font-size changes, so no figure
 * needs to know this file exists. That matters -- there are six separate drawing modules, and
 * correcting them individually would mean six chances to get it wrong and six places to
 * regress.
 *
 * Nothing here runs if a figure has no viewBox, because then user units are already CSS pixels.
 */
(function (window) {
  'use strict';
  var document = window.document;

  /* The authored size has to be cached the first time we touch an element: after we write
   * font-size, the computed value is ours, not the author's, and re-reading it would compound
   * the correction on every resize until the labels filled the chart. */
  function authoredSize(text) {
    var cached = text.getAttribute('data-px');
    if (cached) return parseFloat(cached);
    var px = parseFloat(window.getComputedStyle(text).fontSize);
    if (!isFinite(px) || px <= 0) return 0;
    text.setAttribute('data-px', String(px));
    return px;
  }

  function correct(svg) {
    var vb = svg.viewBox && svg.viewBox.baseVal;
    if (!vb || !vb.width) return;
    var width = svg.getBoundingClientRect().width;
    if (!width) return;                       // not laid out yet, or hidden
    var scale = width / vb.width;
    if (!isFinite(scale) || scale <= 0) return;

    var texts = svg.querySelectorAll('text');
    for (var i = 0; i < texts.length; i++) {
      var px = authoredSize(texts[i]);
      if (!px) continue;
      // Round, or a sub-pixel change on every resize tick rewrites the DOM for nothing.
      var units = Math.round((px / scale) * 100) / 100;
      /*
       * This has to be an inline STYLE, not a font-size attribute. A presentation attribute
       * sits below every CSS rule in the cascade, and several figures are sized from the
       * stylesheet (`svg.lab text`, `svg.impact text`, `svg.tornado .tv`). Writing the
       * attribute there changed nothing at all: the correction silently did nothing on the
       * AMM page while appearing to work on the hero, which has no such rule.
       */
      if (texts[i].style.fontSize !== units + 'px') {
        texts[i].style.fontSize = units + 'px';
      }
    }
  }

  function correctAll(root) {
    var scope = root && root.querySelectorAll ? root : document;
    var svgs = scope.querySelectorAll('svg');
    for (var i = 0; i < svgs.length; i++) correct(svgs[i]);
    observeAll(svgs);
  }

  /* One observer for every figure. Resizing changes the scale, so the correction has to be
   * recomputed; the WeakSet stops a figure being watched twice when a redraw re-runs this. */
  var watched = typeof WeakSet === 'function' ? new WeakSet() : null;
  var ro = typeof ResizeObserver === 'function'
    ? new ResizeObserver(function (entries) {
        for (var i = 0; i < entries.length; i++) correct(entries[i].target);
      })
    : null;

  function observeAll(svgs) {
    if (!ro || !watched) return;
    for (var i = 0; i < svgs.length; i++) {
      if (watched.has(svgs[i])) continue;
      watched.add(svgs[i]);
      ro.observe(svgs[i]);
    }
  }

  /* Most of these figures are redrawn as innerHTML when a slider moves, which destroys the
   * corrected elements. Watching for added nodes keeps it working without every module having
   * to call back in. Only childList is watched: reacting to attributes would see our own
   * font-size writes and loop. */
  function watchForRedraws() {
    if (typeof MutationObserver !== 'function') return;
    var pending = false;
    new MutationObserver(function (records) {
      if (pending) return;
      for (var i = 0; i < records.length; i++) {
        if (records[i].addedNodes && records[i].addedNodes.length) {
          pending = true;
          // Coalesce: a redraw can add dozens of nodes, and one pass handles all of them.
          window.requestAnimationFrame(function () {
            pending = false;
            correctAll(document);
          });
          return;
        }
      }
    }).observe(document.body, { childList: true, subtree: true });
  }

  function start() {
    correctAll(document);
    watchForRedraws();
    // Webfonts land after first paint and change nothing about the scale, but a late layout
    // can change the container width, so one more pass once everything has settled.
    window.addEventListener('load', function () { correctAll(document); });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', start);
  } else {
    start();
  }

  var LP = window.LP || (window.LP = {});
  LP.figuretext = { correct: correct, correctAll: correctAll };
})(window);
