/* Theme (always follows the OS; the ◐ toggle overrides it for the current
   view only) + the animation switch + the News fold + footer year + a tiny console hello. */

(function () {
  "use strict";

  /*  Two states, and only one of them survives a reload:
        no data-theme  -> prefers-color-scheme decides. Every load starts here.
        data-theme set -> the toggle's override, for this view only.

      The override is deliberately NOT remembered, exactly like the language
      picker: reloading returns to whatever the OS asks for, so the page can
      never sit in a theme the machine is not using. Older builds did persist
      it, so that key is cleared here -- a browser still carrying one would
      otherwise stay pinned to a stale choice. To make it sticky again, read
      the key back into dataset.theme and write it in the click handler.

      The toggle flips whatever is on screen *now*, which is why it asks the
      media query rather than only reading the attribute: with no attribute on
      a light OS the rendered page is light, so one click must go dark. While
      no attribute is set the OS can change under the page and the CSS follows
      on its own -- nothing here has to listen for that. */
  var root = document.documentElement;
  try { localStorage.removeItem("theme"); } catch (e) { /* private mode */ }

  var sysLight = window.matchMedia && window.matchMedia("(prefers-color-scheme: light)");

  function showingLight() {
    if (root.dataset.theme === "light") return true;
    if (root.dataset.theme === "dark") return false;
    return !!(sysLight && sysLight.matches);
  }

  var btn = document.getElementById("theme-toggle");
  if (btn) {
    btn.addEventListener("click", function () {
      root.dataset.theme = showingLight() ? "dark" : "light";
    });
  }

  /*  Animations. A machine with animations turned off (Windows: Settings >
      Accessibility > Visual effects) makes the browser report
      prefers-reduced-motion, and the page then holds nearly everything still.
      Many of those visitors never meant it for web pages, so they, and only
      they, get #motion-toggle in the top bar. Unlike the theme its choice is
      remembered: the OS setting is not going to change by itself, and nobody
      should have to ask twice.

      siteMotion.still() is the one answer to "should this move?" for all the
      scripts; "sitemotion" on document says that the answer may have changed,
      by the button or in the OS. For the stylesheet the overrule is
      data-motion="full" on <html>.

      The media query is read only here and when it reports a change: scripts
      ask still() on every frame, and in Chromium reading .matches just before
      the change event is due swallows the event. */
  var asks = window.matchMedia("(prefers-reduced-motion: reduce)");
  var reduce = asks.matches;
  var moveBtn = document.getElementById("motion-toggle");
  var full = false;
  try { full = localStorage.getItem("motion") === "full"; } catch (e) { /* private mode */ }

  function labelMotion() {
    if (!moveBtn || !window.siteI18n) return;
    var s = window.siteI18n.t(full ? "motion.pause" : "motion.play");
    moveBtn.querySelector(".long").textContent = s;
    moveBtn.querySelector(".short").textContent = window.siteI18n.t("motion.short");
    moveBtn.title = s;
    moveBtn.setAttribute("aria-label", s);
  }
  function setMotion() {
    if (full) root.dataset.motion = "full"; else delete root.dataset.motion;
    labelMotion();
    document.dispatchEvent(new CustomEvent("sitemotion"));
  }

  window.siteMotion = { still: function () { return reduce && !full; } };
  if (full) root.dataset.motion = "full";
  if (asks.addEventListener) {
    asks.addEventListener("change", function () { reduce = asks.matches; setMotion(); });
  }
  document.addEventListener("sitelang", labelMotion);
  document.addEventListener("DOMContentLoaded", labelMotion);     // i18n.js is in by then
  if (moveBtn) {
    moveBtn.addEventListener("click", function () {
      full = !full;
      try {
        if (full) localStorage.setItem("motion", "full"); else localStorage.removeItem("motion");
      } catch (e) { /* private mode */ }
      setMotion();
    });
  }

  /*  News fold. The list shows its newest NEWS_KEEP items; the rest sit
      behind a "Show all (n)" button that this script adds below the list.

      It is done here, not in the markup, so that with scripts off nothing is
      hidden and there is no dead button: the HTML is simply the whole list.
      The older items get the `hidden` attribute (the stylesheet has a rule
      for it -- `.news-list li` is display:flex, which would otherwise beat
      the browser's own [hidden] rule), so the count lives in this one place.

      One item is never hidden on its own: a button that reveals a single
      line costs as much room as the line. Nothing happens until the list is
      at least two longer than NEWS_KEEP.

      The label comes from js/i18n.js ("news.more" / "news.less"), which loads
      after this file -- hence the English fallback for the first paint and
      the relabel on "sitelang", the event i18n.js fires when the language
      changes. The fold always starts closed; it is not remembered. */
  var NEWS_KEEP = 5;
  var newsList = document.querySelector(".news-list");
  var newsItems = newsList ? newsList.querySelectorAll("li") : [];
  if (newsItems.length > NEWS_KEEP + 1) {
    var older = Array.prototype.slice.call(newsItems, NEWS_KEEP);
    var more = document.createElement("button");
    more.type = "button";
    more.className = "news-more";
    if (!newsList.id) newsList.id = "news-list";
    more.setAttribute("aria-controls", newsList.id);

    var word = function (key, fallback) {
      var v = window.siteI18n ? window.siteI18n.t(key) : key;
      return v === key ? fallback : v;
    };
    var paint = function (open) {
      older.forEach(function (li) { li.hidden = !open; });
      more.setAttribute("aria-expanded", open ? "true" : "false");
      more.textContent = open
        ? word("news.less", "Show less")
        : word("news.more", "Show all ({n})").replace("{n}", newsItems.length);
    };
    more.addEventListener("click", function () {
      paint(more.getAttribute("aria-expanded") !== "true");
    });
    document.addEventListener("sitelang", function () {
      paint(more.getAttribute("aria-expanded") === "true");
    });
    paint(false);
    newsList.insertAdjacentElement("afterend", more);
  }

  var year = document.getElementById("year");
  if (year) year.textContent = new Date().getFullYear();

  try {
    console.log("%c▞ jackieam.github.io %c— power level readable. Thanks for stopping by.",
      "color:#3fd8e8;font-weight:bold", "color:inherit");
  } catch (e) { /* no console */ }
})();
