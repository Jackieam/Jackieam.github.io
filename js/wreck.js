/* ------------------------------------------------------------------ */
/*  "Destroy this page" — the page is the level.                        */
/*                                                                      */
/*  It starts from the card at the foot of the page (#gate), where the  */
/*  seven Dragon Balls lie in a hole. They scatter behind blocks of the */
/*  page. Click anything and Vegeta blasts it to pieces for real;       */
/*  collect all seven and the dragon grants a wish, which is always the */
/*  same one: put the homepage back.                                    */
/*                                                                      */
/*    every shot      breaks the block it hits and whatever it touches  */
/*    every 4th shot  is a beam, and breaks everything on its way there */
/*    FINAL EXPLOSION after CHARGE blocks: everything on screen         */
/*    the radar       centre = middle of the window; a triangle on the  */
/*                    rim means further on, in that direction           */
/*                                                                      */
/*  THE PAGE IS NEVER ACTUALLY CHANGED. A broken block only gets the    */
/*  class "wrecked" (visibility: hidden), so the layout stays put and   */
/*  taking the class off restores it exactly. The pieces that fly and    */
/*  the holes they leave are pictures, made by js/wreck-fx.js. Esc,     */
/*  "Restore page", the wish and a plain reload all end in the same     */
/*  intact page. Keep it that way: nothing in here may remove, move or  */
/*  rewrite page content.                                               */
/*                                                                      */
/*  The portrait cannot be broken. That is the barrier in js/vegeta.js, */
/*  not an oversight.                                                   */
/*                                                                      */
/*  Nothing is sent anywhere. The best time sits in localStorage        */
/*  ("wreck-best", milliseconds). A link ending in #destroy starts the  */
/*  game on load, which is what "Copy result" hands out.                */
/* ------------------------------------------------------------------ */

(function () {
  "use strict";

  function $(id) { return document.getElementById(id); }

  var startBtn = $("wreck-start"), gate = $("gate"), ui = $("wreck"), pet = window.sitePet;
  if (!startBtn || !gate || !ui || !pet) return;

  var STATIC = false;         // no movement (js/main.js, siteMotion); asked once per game
  var BALLS = 7;
  var CHARGE = 16;            // blocks broken by hand before Final Explosion is ready

  /*  What can be broken. A block is a leaf here: it must not contain another
      one. The two card types are the exception, handled as `frame`: the empty
      box goes by itself once everything in it is gone. */
  var BLOCKS = [
    ".hero h1", ".hero-text > p", ".contact-row li",
    ".section h2", ".section-note", ".news-list li", ".news-more",
    ".feat-teaser", ".feat .topics", ".feat h3", ".feat .pub-authors", ".feat-desc", ".feat .pub-links",
    ".pub-group", ".pub-teaser", ".pub-body", ".cv-list li", ".gate", ".footer > p", ".telemetry"
  ].join(",");

  var S = null;               // the running game, or null
  var raf = 0, last = 0, lastY = 0;
  var ground = null, holes = [], shakes = [];

  /* ============================ the effects ========================== */

  /*  js/wreck-fx.js is fetched when somebody goes for the button. Without it,
      without WebGL2 or with reduced motion the game is the same game: blocks
      go, they just do not fly. live() is "there is something to animate". */
  var FX_URL = "js/wreck-fx.js?v=46";
  var fx = null, fetched = 0, waiting = [];      // fetched: 0 no, 1 on its way, 2 settled

  function load(done) {
    if (done) waiting.push(done);
    if (fetched === 2) { waiting.splice(0).forEach(function (f) { f(); }); return; }
    if (fetched === 1) return;
    fetched = 1;
    var s = document.createElement("script");
    function settled() { fetched = 2; load(); }
    s.src = FX_URL;
    s.onload = function () {
      try { fx = window.wreckFX($("wreck-fx"), edge); } catch (e) { drop(e); }
      settled();
    };
    s.onerror = settled;
    document.head.appendChild(s);
  }

  function live() { return !!fx && !STATIC && !fx.crawls(); }

  /** too slow a machine: the holes stay, the motion goes */
  function still() {
    fx.clear();
    pet.stage(null);
    if (S && ui.classList.contains("storm") && !ui.classList.contains("done")) hurry();
  }

  /** the effects have failed: carry on without them */
  function drop(e) {
    if (e) console.warn("wreck-fx:", e);
    fx = null;
    pet.stage(null);
    if (S && ui.classList.contains("storm") && !ui.classList.contains("done")) hurry();
  }
  $("wreck-fx").addEventListener("webglcontextlost", function () { drop("context lost"); });


  function t(key, vars) {
    var s = window.siteI18n ? window.siteI18n.t(key) : key;
    if (vars) Object.keys(vars).forEach(function (k) { s = s.replace("{" + k + "}", vars[k]); });
    return s;
  }

  function clamp(x, a, b) { return x < a ? a : x > b ? b : x; }
  function mix(a, b, k) { return a + (b - a) * k; }
  function ease(a, b, x) { x = clamp((x - a) / (b - a), 0, 1); return x * x * (3 - 2 * x); }

  function secs(ms) { return (ms / 1000).toFixed(1); }

  function best() {
    try { return parseInt(localStorage.getItem("wreck-best"), 10) || 0; } catch (e) { return 0; }
  }

  function el(tag, cls, parent) {
    var n = document.createElement(tag);
    n.className = cls;
    if (parent) parent.appendChild(n);
    return n;
  }

  /* ========================== the broken edge ======================== */

  /*  How a hole in the page is drawn. The card at the foot of the page has one
      from the start; js/wreck-fx.js is handed this object and cuts all the
      others with it. Points are [x, y], clockwise on the screen; rnd is the
      source of chance, so that the standing hole comes out the same each time
      it has to be redrawn. */
  var edge = {
    /** a torn version of a rectangle */
    tear: function (x0, y0, x1, y1, rnd) {
      var p = [];
      function side(ax, ay, bx, by, nx, ny) {
        var n = Math.max(2, Math.round(Math.hypot(bx - ax, by - ay) / 17));
        for (var i = 0; i < n; i++) {
          var k = (i + (i ? (rnd() - 0.5) * 0.6 : 0)) / n, o = (rnd() - 0.35) * 8 * (i ? 1 : -0.6);
          p.push([mix(ax, bx, k) + nx * o, mix(ay, by, k) + ny * o]);
        }
      }
      side(x0, y0, x1, y0, 0, -1); side(x1, y0, x1, y1, 1, 0); side(x1, y1, x0, y1, 0, 1); side(x0, y1, x0, y0, -1, 0);
      return p;
    },

    /** one crack: dark, thinning out, its lower lip catching the light */
    crack: function (c, path, dark) {
      [[1, 1, dark ? "rgba(150,175,205,.20)" : "rgba(255,255,255,.85)"], [0, 0, dark ? "rgba(0,0,0,.85)" : "rgba(30,34,40,.62)"]].forEach(function (d) {
        for (var q = 0; q < path.length - 1; q++) {
          c.strokeStyle = d[2]; c.lineWidth = 1.5 * (1 - q / path.length) + 0.25;
          c.beginPath(); c.moveTo(path[q][0] + d[0], path[q][1] + d[1]); c.lineTo(path[q + 1][0] + d[0], path[q + 1][1] + d[1]); c.stroke();
        }
      });
    },

    /** the hole: broken walls, `deep` times 6px of them, and the block's own source behind */
    cut: function (c, node, poly, dark, deep, rnd) {
      var k = c.getTransform().a, xs = poly.map(function (p) { return p[0]; }), ys = poly.map(function (p) { return p[1]; });
      var x0 = Math.min.apply(null, xs), y0 = Math.min.apply(null, ys), w = Math.max.apply(null, xs) - x0, h = Math.max.apply(null, ys) - y0;
      var sx = -3.5 * deep, sy = -5.5 * deep;
      function trace(ox, oy) {
        c.beginPath();
        poly.forEach(function (q, i) { if (i) c.lineTo(q[0] + ox, q[1] + oy); else c.moveTo(q[0] + ox, q[1] + oy); });
        c.closePath();
      }
      c.save(); trace(0, 0); c.clip();
      // light comes from the upper left, so the lower and right walls catch it.
      // A facet is a few points long and lies the way the edge does hereabouts:
      // shaded tooth by tooth it looks like corrugated paper
      var lo = dark ? [20, 27, 38] : [112, 120, 129], hi = dark ? [78, 98, 126] : [232, 236, 239], L = poly.length, run = 0, grain = 0;
      poly.forEach(function (a, i) {
        var b = poly[(i + 1) % L], p = poly[(i + L - 2) % L], q = poly[(i + 3) % L], l = Math.hypot(q[0] - p[0], q[1] - p[1]) || 1;
        if (run-- <= 0) { run = 1 + Math.floor(rnd() * 5); grain = rnd() - 0.5; }
        var lit = clamp(0.12 + 0.78 * Math.max(0, ((q[1] - p[1]) * 0.5 - (q[0] - p[0]) * 0.86) / l) + grain * 0.32, 0, 1);
        c.fillStyle = c.strokeStyle = "rgb(" + lo.map(function (v, j) { return Math.round(mix(v, hi[j], lit)); }) + ")";
        c.lineWidth = 0.7;
        c.beginPath(); c.moveTo(a[0], a[1]); c.lineTo(b[0], b[1]); c.lineTo(b[0] + sx, b[1] + sy); c.lineTo(a[0] + sx, a[1] + sy); c.closePath(); c.fill(); c.stroke();
      });
      trace(sx, sy); c.lineJoin = "round"; c.lineWidth = 2.4 * deep; c.strokeStyle = "rgba(0,0,0,.30)"; c.stroke();     // the crease
      c.save(); trace(sx, sy); c.clip();
      c.fillStyle = "#070a0f"; c.fillRect(x0 + sx, y0 + sy, w, h);
      source(c, node, x0, y0, w, h);
      c.restore();
      c.shadowColor = "rgba(0,0,0,.95)"; c.shadowBlur = 20 * k; c.shadowOffsetX = 5 * k; c.shadowOffsetY = 9 * k;
      c.fillStyle = "#000"; c.beginPath(); c.rect(x0 - 60, y0 - 60, w + 120, h + 120);
      poly.forEach(function (q, i) { if (i) c.lineTo(q[0], q[1]); else c.moveTo(q[0], q[1]); }); c.closePath(); c.fill("evenodd");
      c.restore();
      trace(0, 0); c.lineJoin = "round"; c.lineWidth = 1.1;
      c.strokeStyle = dark ? "rgba(150,178,210,.42)" : "rgba(255,255,255,.95)"; c.stroke();
    }
  };

  /** what the page is made of: a block's own markup, set as code */
  function source(c, node, x, y, w, h) {
    var bits = node.outerHTML.replace(/ ?\bwrecked\b/g, "").replace(/\s+/g, " ").replace(/ (class=""|style="[^"]*")/g, "").split(/(<[^>]+>)/).filter(Boolean);
    c.font = "500 11px 'JetBrains Mono', ui-monospace, Consolas, monospace";
    if ("letterSpacing" in c) c.letterSpacing = "0px";
    var cw = c.measureText("0").width, cx = x + 8, cy = y + 16, i = 0;
    while (cy < y + h + 12 && i < 400) {
      var s = bits[i % bits.length], tag = s[0] === "<";
      i++;
      while (s.length) {
        var room = 0, wide = 0;
        while (room < s.length) {
          var cl = s.charCodeAt(room) < 0x2000 ? cw : c.measureText(s[room]).width;
          if (cx + wide + cl > x + w - 6) break;
          wide += cl; room++;
        }
        if (room < 1) { cx = x + 8; cy += 16; if (cy > y + h + 12) break; continue; }
        c.fillStyle = tag ? (/^<\//.test(s) ? "rgba(96,165,190,.62)" : "rgba(110,205,190,.72)") : "rgba(196,204,216,.50)";
        c.fillText(s.slice(0, room), cx, cy);
        cx += wide; s = s.slice(room);
      }
    }
  }

  /* ========================== dragon balls =========================== */

  // star centres on a unit ball, for one to seven stars
  var STARS = [
    [[0, 0]],
    [[-0.27, -0.16], [0.27, 0.16]],
    [[0, -0.3], [-0.3, 0.2], [0.3, 0.2]],
    [[-0.26, -0.26], [0.26, -0.26], [-0.26, 0.26], [0.26, 0.26]],
    [[0, 0], [0, -0.42], [0.42, 0], [0, 0.42], [-0.42, 0]],
    [[0, 0], [0, -0.42], [0.4, -0.13], [0.25, 0.36], [-0.25, 0.36], [-0.4, -0.13]],
    [[0, 0], [0, -0.42], [0.37, -0.21], [0.37, 0.21], [0, 0.42], [-0.37, 0.21], [-0.37, -0.21]]
  ];

  /** signed distance to a five-pointed star of radius r at the origin, y down */
  function starAt(x, y, r) {
    var kx = 0.809017, ky = -0.587785, d;
    x = Math.abs(x); y = -y;
    d = 2 * Math.max(kx * x + ky * y, 0); x -= d * kx; y -= d * ky;
    d = 2 * Math.max(-kx * x + ky * y, 0); x += d * kx; y -= d * ky;
    x = Math.abs(x); y -= r;
    var bx = -0.46 * ky, by = 0.46 * kx - 1, h = Math.max(0, Math.min(r, (x * bx + y * by) / (bx * bx + by * by)));
    return Math.hypot(x - bx * h, y - by * h) * (y * bx - x * by > 0 ? 1 : -1);
  }

  /*  A ball is amber glass with the stars set inside it, so it is traced
      rather than painted: refract the line of sight at the surface, find the
      stars on a plane through the middle, let the glass swallow blue and green
      over the length of the way through, and gather the light on the far wall
      opposite the lamp. Once per ball, on the CPU, a few milliseconds. */
  function starSize(n) { return n === 1 ? 0.36 : n < 4 ? 0.25 : 0.215; }
  var BALL = 160, art = [];
  function ballArt(n) {
    if (art[n]) return art[n];
    var cv = art[n] = document.createElement("canvas"), c = cv.getContext("2d"), im;
    cv.width = cv.height = BALL;
    im = c.createImageData(BALL, BALL);
    var L = [-0.47, -0.66, 0.586], size = starSize(n), eta = 0.69;
    function stars(x, y) {
      var d = 9;
      STARS[n - 1].forEach(function (p) { d = Math.min(d, starAt(x - p[0] * 0.92, y - p[1] * 0.92, size)); });
      return d;
    }
    function step(a, b, x) { x = Math.max(0, Math.min(1, (x - a) / (b - a))); return x * x * (3 - 2 * x); }
    for (var j = 0; j < BALL; j++) {
      for (var i = 0; i < BALL; i++) {
        var x = (i + 0.5) / BALL * 2.03 - 1.015, y = (j + 0.5) / BALL * 2.03 - 1.015, r = Math.hypot(x, y), o = (j * BALL + i) * 4;
        var cover = Math.max(0, Math.min(1, (1 - r) * BALL / 2 + 0.5));
        if (!cover) continue;
        if (r > 0.995) { x *= 0.995 / r; y *= 0.995 / r; r = 0.995; }
        var z = Math.sqrt(1 - r * r), q = eta * z - Math.sqrt(1 - eta * eta * (1 - z * z));
        var tx = x * q, ty = y * q, tz = -eta + z * q;                       // the way on, inside the glass
        var len = -2 * (x * tx + y * ty + z * tz), bx = x + tx * len, by = y + ty * len, bz = z + tz * len;
        var toward = Math.max(0, -(bx * L[0] + by * L[1] + bz * L[2]));
        var lit = 0.62 + 0.20 * (0.5 - by * 0.5) + 2.8 * Math.pow(toward, 5) + 0.70 * toward * toward;
        lit *= 1 - 0.45 * step(0.10, -0.06, stars(bx * 0.98 - 0.16, by * 0.98 - 0.22));   // the stars' own shadow on it
        var col = [lit * 1.25, lit * 0.80 * Math.exp(-0.62 * len), lit * 0.20 * Math.exp(-1.6 * len)];
        var t1 = (0.16 - z) / tz;
        if (t1 > 0) {
          var sd = stars(x + tx * t1, y + ty * t1), on = step(0.014, -0.014, sd);
          var bevel = 0.72 + 0.5 * step(0, -0.09, sd) + 0.30 * (-(x + tx * t1) * 0.6 - (y + ty * t1) * 0.8);
          var red = [0.46 * bevel, 0.018 * bevel, 0.012 * bevel];
          for (var k = 0; k < 3; k++) col[k] += (red[k] - col[k]) * on;
        }
        // the surface: a soft window up on the left, the floor below, a hot spot
        var f = 0.045 + 0.955 * Math.pow(1 - z, 5), rx = 2 * z * x, ry = 2 * z * y, rz = 2 * z * z - 1;
        var wu = -0.815 * rx + 0.58 * ry, wv = -0.34 * rx - 0.478 * ry - 0.81 * rz, wl = rx * L[0] + ry * L[1] + rz * L[2];
        var win = wl < 0.2 ? 0 : step(1, 0.72, Math.hypot(wu / 0.62, (wv - 0.05) / 0.36)) * (0.55 + 0.9 * Math.max(0, -wv + 0.2));
        var nh = x * L[0] * 0.56 + y * L[1] * 0.56 + z * (L[2] + 1) * 0.56;
        var refl = win * 0.42 + f * (0.10 + 0.55 * step(0.2, -0.9, ry)) + 3.2 * Math.pow(Math.max(0, nh), 420);
        var a = [refl, refl * 0.97, refl * 0.92];
        for (k = 0; k < 3; k++) {
          var v = 1 - Math.exp(-(col[k] * 1.55 + a[k]));
          im.data[o + k] = 255 * (v < 0.0031 ? v * 12.92 : 1.055 * Math.pow(v, 1 / 2.4) - 0.055);
        }
        im.data[o + 3] = 255 * cover;
      }
    }
    c.putImageData(im, 0, 0);
    return cv;
  }

  /** put ball n into an empty .dball, at the size the element has */
  function paint(node, n) {
    var px = Math.max(16, Math.round(parseFloat(getComputedStyle(node).fontSize) * Math.min(3, window.devicePixelRatio || 1)));
    var cv = document.createElement("canvas"), c = cv.getContext("2d");
    cv.width = cv.height = px;
    c.imageSmoothingQuality = "high";
    c.drawImage(ballArt(n), 0, 0, px, px);
    node.textContent = "";
    node.appendChild(cv);
    return node;
  }

  /* ============================ the blocks =========================== */

  function collect() {
    var list = [];
    document.querySelectorAll(BLOCKS).forEach(function (node) {
      if (!node.getClientRects().length) return;            // folded news, hidden bits
      list.push({ el: node, frame: node.closest(".feat, .pub"), dead: false, ball: 0 });
    });
    return list;
  }

  /*  One ball in the screenful the game starts from, so the radar and the
      reward explain themselves within a few clicks. The other six are spread
      over the page, one in each sixth of what is left. */
  function hide(blocks) {
    var H = window.innerHeight, pool = blocks.filter(function (b) { return b.el !== gate; });
    pool.forEach(function (b) { var r = b.el.getBoundingClientRect(); b.top = r.top; b.off = Math.abs(r.top + r.height / 2 - H / 2); });
    pool.sort(function (a, b) { return a.top - b.top; });
    var near = pool.filter(function (b) { return b.top > 56 && b.top < H * 0.85; });
    if (!near.length) near = pool.slice().sort(function (a, b) { return a.off - b.off; }).slice(0, 3);
    var rest = pool.filter(function (b) { return near.indexOf(b) < 0; });
    var picked = [near[Math.floor(Math.random() * near.length)]];
    for (var i = 0; i < BALLS - 1; i++) {
      var from = Math.floor(rest.length * i / (BALLS - 1)), to = Math.floor(rest.length * (i + 1) / (BALLS - 1));
      picked.push(rest[from + Math.floor(Math.random() * (to - from))]);
    }
    var numbers = [1, 2, 3, 4, 5, 6, 7].sort(function () { return Math.random() - 0.5; });
    picked.forEach(function (b, k) { if (b) b.ball = numbers[k]; });
    return picked.filter(Boolean);
  }

  /* ============================= breaking ============================ */

  /** jolt the page. The game measures blocks all the time, so wreck() stops it first */
  function shake(p) {
    if (STATIC || !ground.animate) return;
    var f = [];
    for (var i = 0; i < 9; i++) {
      var k = Math.pow(1 - i / 8, 1.5) * 7 * p, a = Math.random() * 6.283;
      f.push({ transform: "translate(" + (Math.cos(a) * k).toFixed(1) + "px," + (Math.sin(a) * k).toFixed(1) + "px)" });
    }
    shakes = [document.querySelector("main"), ground].map(function (n) { return n.animate(f, 220 + 130 * p); });
  }

  /** put a hole (or a burn) from js/wreck-fx.js on the page */
  function dig(h, node, frame) {
    var els = [h.cv, STATIC ? null : h.embers].filter(Boolean);
    els.forEach(function (c, i) {
      c.className = i ? "ember" : "hole";
      c.style.left = (h.left + window.scrollX) + "px";
      c.style.top = (h.top + window.scrollY) + "px";
      ground.appendChild(c);
    });
    holes.push({ node: node, frame: frame, els: els });
  }

  /** take away the holes that `which` picks; slowly, if they are being filled in */
  function fill(which, slowly) {
    holes = holes.filter(function (h) {
      if (!which(h)) return true;
      h.els.forEach(function (c) {
        if (!slowly) { c.remove(); return; }
        c.classList.add("closing");
        setTimeout(function () { c.remove(); }, 500);
      });
      return false;
    });
  }

  /*  Drawing a block takes a few milliseconds, too many for twenty of them in
      the frame of an explosion. So the ones in sight are drawn ahead of time,
      one per frame (see frame()), and used wherever they have scrolled to. */
  function picture(b) {
    var p = b.pic;
    b.pic = null;
    if (!p) return fx.paint(b.el);
    p.top += p.sy - window.scrollY;
    return p;
  }

  function ahead() {
    var b = S.blocks.filter(function (k) {
      if (k.dead || k.pic || k.el.classList.contains("tagline")) return false;    // the tagline is still typing
      var r = k.el.getBoundingClientRect();
      return r.bottom > -100 && r.top < window.innerHeight + 200;
    })[0];
    if (b) { b.pic = fx.paint(b.el); b.pic.sy = window.scrollY; }
  }

  function away(r) { return r.bottom < -40 || r.top > window.innerHeight + 40; }

  /** break a list of blocks around an impact point */
  function wreck(list, ix, iy, power) {
    list = list.filter(function (b) { return !b.dead; });
    if (!list.length) return;
    shakes.splice(0).forEach(function (a) { a.cancel(); });
    list.forEach(function (b) { b.dead = true; });
    var cards = [];                        // boxes with nothing left in them
    list.forEach(function (b) {
      var f = b.frame;
      if (!f || cards.indexOf(f) >= 0 || S.blocks.some(function (k) { return k.frame === f && !k.dead; })) return;
      cards.push(f);
    });
    // measure and draw everything first, change the page after that
    var jobs = list.map(function (b) { return { b: b, el: b.el, r: b.el.getBoundingClientRect(), frame: b.frame }; })
      .concat(cards.map(function (f) { return { el: f, r: f.getBoundingClientRect(), empty: true }; }));
    var near = jobs.slice(0, list.length).sort(function (a, b) { return gapTo(a.r, ix, iy) - gapTo(b.r, ix, iy); })[0];
    if (fx) {
      try {
        jobs.forEach(function (j) {
          if (!live() || away(j.r)) { j.poly = fx.rim(j.el, j.empty); return; }
          var over = !j.empty ? [] : holes.filter(function (h) { return h.frame === j.el; }).map(function (h) { return h.els[0]; });
          var pic = j.empty ? fx.paint(j.el, { empty: true, over: over }) : picture(j.b);
          j.poly = fx.shatter(pic, ix, iy, power, jobs.length);
          fx.puffs(j.r.left, j.r.top, j.r.width, j.r.height, pic.dark);
        });
        jobs.forEach(function (j) {
          if (j.empty) fill(function (h) { return h.frame === j.el; });
          else if (cards.indexOf(j.frame) >= 0) return;            // its card is going as well
          dig(fx.hole(j.el, j.poly, ix, iy, j === near && gapTo(j.r, ix, iy) < 40 ? Math.min(1.7, power) : 0), j.el, j.frame);
        });
      } catch (e) { drop(e); }
    }
    jobs.forEach(function (j) {
      j.el.classList.add("wrecked");
      if (j.b && j.b.ball) reveal(j.b, j.r);
    });
    hud();
    wake();
  }

  /* ============================== aiming ============================= */

  function alive() { return S.blocks.filter(function (b) { return !b.dead; }); }

  function gapTo(r, x, y) {
    return Math.hypot(Math.max(r.left - x, 0, x - r.right), Math.max(r.top - y, 0, y - r.bottom));
  }

  /** the blocks within `reach` of a point, or failing that the closest one nearby */
  function around(x, y, reach) {
    var near = null, nearest = 80, hit = [];
    alive().forEach(function (b) {
      var d = gapTo(b.el.getBoundingClientRect(), x, y);
      if (d <= reach) hit.push(b);
      if (d < nearest) { nearest = d; near = b; }
    });
    return hit.length ? hit : near ? [near] : [];
  }

  /** the blocks a beam from a to b passes through (slab test, 8px of width) */
  function along(ax, ay, bx, by) {
    return alive().filter(function (b) {
      var r = b.el.getBoundingClientRect(), lo = 0, hi = 1;
      return [[ax, bx - ax, r.left - 8, r.right + 8], [ay, by - ay, r.top - 8, r.bottom + 8]].every(function (s) {
        if (Math.abs(s[1]) < 0.001) return s[0] >= s[2] && s[0] <= s[3];
        var p = (s[2] - s[0]) / s[1], q = (s[3] - s[0]) / s[1];
        lo = Math.max(lo, Math.min(p, q)); hi = Math.min(hi, Math.max(p, q));
        return lo <= hi;
      });
    });
  }

  function onScreen() {
    return alive().filter(function (b) {
      var r = b.el.getBoundingClientRect();
      return r.bottom > 50 && r.top < window.innerHeight;
    });
  }

  function clockOn() { if (!S.t0) { S.t0 = performance.now(); $("wreck-hint").classList.add("read"); } }

  /** the bang of a shot, whether or not anything breaks */
  function bang(x, y, power, tint) {
    if (!live()) return;
    fx.blast(x, y, { power: power, tint: tint, dark: fx.theme().dark });
    shake(power);
    wake();
  }

  function fire(x, y) {
    if (!S || S.over) return;
    var game = S, lance = (S.shots + 1) % 4 === 0;
    var from = pet.where();
    var fired = pet.shoot(x, y, lance, function (hx, hy, blocked) {
      if (S !== game || S.over) return;
      if (blocked) { bang(hx, hy, 0.5, lance ? "purple" : "blue"); return; }
      var list = around(hx, hy, 22);
      if (lance) along(from.x, from.y, hx, hy).forEach(function (b) { if (list.indexOf(b) < 0) list.push(b); });
      S.charge = Math.min(CHARGE, S.charge + list.length);
      wreck(list, hx, hy, lance ? 1.35 : 1);
      if (fx && !list.length) dig(fx.scar(hx, hy, 170), null, null);
      bang(hx, hy, lance ? 1.35 : 1, lance ? "purple" : "blue");
    });
    if (!fired) return;                    // mid-explosion: not a shot, not counted
    clockOn();
    S.shots++;
  }

  function boom() {
    if (!S || S.over || S.charge < CHARGE) return;
    var game = S;
    var fired = pet.explode(function () {
      if (S !== game || S.over) return;
      var at = pet.where();
      function far(b) { var r = b.el.getBoundingClientRect(); return Math.hypot((r.left + r.right) / 2 - at.x, (r.top + r.bottom) / 2 - at.y); }
      var all = onScreen().map(function (b) { return { b: b, d: far(b) }; }).sort(function (a, b) { return a.d - b.d; }).map(function (k) { return k.b; });
      bang(at.x, at.y, 2.6, "gold");
      if (!live()) { wreck(all, at.x, at.y, 2.4); return; }
      // the wave takes a third of a second to cross the window, and breaks
      // things as it gets to them
      var ring = Math.max(3, Math.ceil(all.length / 6));
      for (var i = 0; i * ring < all.length; i++) {
        setTimeout(function (some, k) {
          if (S !== game) return;
          var r = some[0].el.getBoundingClientRect(), x = r.left + Math.min(r.width, 420) * Math.random(), y = (r.top + r.bottom) / 2;
          wreck(some, x + (at.x - x) * 0.25, y + (at.y - y) * 0.25, 1.5);
          if (k) bang(x, y, 0.9, "gold");
        }, 40 + i * 62, all.slice(i * ring, (i + 1) * ring), i);
      }
    });
    if (!fired) return;
    clockOn();
    S.shots++;
    S.charge = 0;
    hud();
  }

  /* ========================== finding a ball ========================= */

  /*  Balls in the air. path(k) gives [x, y, diameter] in the window for k from
      0 to 1; with the effects on they leave a trail of light. */
  var flights = [];
  function ball(n, size) {
    var node = el("i", "dball flying", ui);
    node.style.fontSize = size + "px";
    return paint(node, n);
  }
  function put(node, x, y, size) {
    var px = parseFloat(node.style.fontSize);
    node.style.transform = "translate(" + (x - px / 2).toFixed(1) + "px," + (y - px / 2).toFixed(1) + "px) scale(" + (size / px).toFixed(3) + ")";
  }
  function fly(node, wait, sec, path, done) { flights.push({ el: node, t: -wait, sec: sec, path: path, done: done, at: null }); }

  function moveFlights(dt) {
    var landed = [];
    flights = flights.filter(function (f) {
      f.t += dt;
      var p = f.path(clamp(f.t / f.sec, 0, 1)), q = f.at;
      put(f.el, p[0], p[1], p[2]);
      if (q && live()) {
        for (var n = Math.min(14, Math.ceil(Math.hypot(p[0] - q[0], p[1] - q[1]) / 11)), i = 0; i < n; i++) {
          fx.mote(mix(q[0], p[0], i / n) + (Math.random() - 0.5) * p[2] * 0.5, mix(q[1], p[1], i / n) + (Math.random() - 0.5) * p[2] * 0.5, 30);
        }
      }
      f.at = p;
      if (f.t < f.sec) return true;
      f.el.remove();
      if (f.done) landed.push(f.done);
      return false;
    });
    landed.forEach(function (done) { done(); });
  }

  /*  A find gets a moment to itself. The blast goes off, then time all but
      stops: light breaks through between the pieces, the ball comes up turning
      until its stars face you, its name appears, and off it goes to its place
      in the bar. Two at once take turns, and the first makes it shorter.

      The effects draw the ball while it turns (relic() in js/wreck-fx.js);
      without them it is the same ball, not turning, on a plain element. */
  var finds = [], show = null;
  var BREAK = 0.12, RISE = 0.66, LEAVE = 1.65, HURRIED = 1.05;       // seconds

  function reveal(b, r) {
    S.found++;
    if (S.found === BALLS) {               // the clock stops at the find, not at the landing
      S.over = true;
      S.ms = performance.now() - S.t0;
      $("wreck-time").textContent = secs(S.ms);
    }
    if (S.found === 1) pet.say(t("wreck.vg.first"), 1600);
    else if (S.found === BALLS - 1) pet.say(t("wreck.vg.last"), 1900);
    var f = { n: b.ball, nth: S.found, x: r.left + r.width / 2 + window.scrollX, y: r.top + r.height / 2 + window.scrollY, t: 0 };
    if (!STATIC) { finds.push(f); return; }
    caption(f, window.innerWidth / 2, 96);
    clearTimeout(S.hush);
    S.hush = setTimeout(function () { $("wreck-find").classList.remove("on"); }, 1800);
    land(f.n);
  }

  function caption(f, x, y) {
    var c = $("wreck-find");
    c.firstElementChild.textContent = t("wreck.balls").split("|")[f.n - 1];
    c.lastElementChild.textContent = f.nth + " / " + BALLS;
    c.style.left = x + "px";
    c.style.top = y + "px";
    c.classList.add("on");
  }

  function land(n) {
    var game = S;
    if (!game) return;
    $("wreck-balls").children[n - 1].classList.add("got");
    hud();
    // the dragon takes a moment to build: do it while nobody is shooting
    if (S.found >= BALLS - 2 && live()) setTimeout(function () { try { fx.warm(); } catch (e) { drop(e); } }, 60);
    if (slotCount() === BALLS) setTimeout(function () { if (S === game) wish(); }, STATIC ? 1200 : 650);
  }

  function present(dt) {
    var W = window.innerWidth, H = window.innerHeight, f = show;
    if (!f) {
      f = show = finds.shift();
      if (!f) return;
      f.size = Math.min(136, W * 0.31);
      f.el = ball(f.n, f.size);
      f.el.style.opacity = 0;
      f.x -= window.scrollX; f.y -= window.scrollY;
      f.tx = clamp(f.x, Math.min(150, W / 2), Math.max(W - 150, W / 2));
      f.ty = clamp(f.y - 34, 64 + f.size * 0.75, H - f.size * 0.5 - 170);
      f.seen = { stars: STARS[f.n - 1], star: starSize(f.n), axis: [0.243, 0.958, 0.15], z: 0 };
    }
    var was = f.t, s = f.seen;
    f.t += dt;
    if (f.t < BREAK) return;
    if (was < BREAK && live()) { fx.slowmo(0.5, 0.10); fx.gleam(f.x, f.y, 0.8); }
    var k = clamp((f.t - BREAK) / RISE, 0, 1), up = 1 - Math.pow(1 - k, 3), rest = ease(0.5, 1, k), go = finds.length ? HURRIED : LEAVE;
    var pop = 1 + 2.1 * Math.pow(k - 1, 3) + 1.1 * Math.pow(k - 1, 2);         // overshoots a little and settles
    s.size = f.size * (0.12 + 0.88 * pop);
    s.x = mix(f.x, f.tx, up);
    s.y = mix(f.y, f.ty, up) + Math.sin(f.t * 3.1) * 3 * rest;
    s.z = mix(-40, 640, k);                // from behind the pieces to in front of them
    s.turn = -5.2 * Math.pow(1 - k, 2.2) + Math.sin((f.t - BREAK - RISE) * 2.6) * 0.30 * rest * (1 - ease(go - 0.35, go - 0.05, f.t));
    s.glow = 1.0 * (1 - ease(0.05, 0.80, k)) + 0.16 * rest * Math.pow(0.5 + 0.5 * Math.sin(f.t * 7), 2);
    s.light = ease(0, 0.35, k);
    s.flare = Math.exp(-Math.pow((f.t - BREAK - 0.20) / 0.11, 2)) + 0.55 * Math.exp(-Math.pow((f.t - BREAK - RISE) / 0.09, 2));
    if (live()) {
      fx.relic(s);
      f.el.style.opacity = 0;
      if (Math.random() < dt * 34) { var a = Math.random() * 6.283; fx.mote(s.x + Math.cos(a) * s.size * 0.75, s.y + Math.sin(a) * s.size * 0.75, 60); }
    } else {
      f.el.style.opacity = 1;
      put(f.el, s.x, s.y, s.size);
    }
    if (k > 0.55 && !f.named) { f.named = true; caption(f, f.tx, f.ty + f.size / 2 + 20); }
    if (f.t < go) return;

    // off to its place, on a bow
    var slot = $("wreck-balls").children[f.n - 1].getBoundingClientRect(), n = f.n;
    var ex = slot.left + slot.width / 2, ey = slot.top + slot.height / 2, bx = s.x + (ex < s.x ? 1 : -1) * Math.min(150, W * 0.2), by = mix(s.y, ey, 0.25), sx = s.x, sy = s.y, size = s.size;
    f.el.style.opacity = 1;
    put(f.el, sx, sy, size);
    if (live()) { fx.relic(null); fx.gleam(sx, sy, 0.45); }
    $("wreck-find").classList.remove("on");
    fly(f.el, 0, 0.5, function (k) {
      var e = Math.pow(k, 1.9), o = 1 - e;
      return [o * o * sx + 2 * o * e * bx + e * e * ex, o * o * sy + 2 * o * e * by + e * e * ey, mix(size, slot.width, Math.pow(k, 1.3))];
    }, function () { land(n); });
    show = null;
  }

  /** forget what is in the air: the game is over, or it never was */
  function calm() {
    flights.forEach(function (f) { f.el.remove(); });
    if (show) show.el.remove();
    flights = []; finds = []; show = null;
    $("wreck-find").classList.remove("on");
  }

  function slotCount() { return $("wreck-balls").querySelectorAll(".got").length; }

  /* ================================ HUD ============================== */

  var radar = $("wreck-radar"), rx = radar.getContext("2d"), R = 0;

  function hud() {
    $("wreck-boom").disabled = S.charge < CHARGE;
    $("wreck-boom").style.setProperty("--charge", (S.charge / CHARGE * 100) + "%");
    $("wreck-balls").setAttribute("aria-label", slotCount() + " / " + BALLS);
  }

  function sizeRadar() {
    var d = Math.min(2, window.devicePixelRatio || 1), w = radar.clientWidth;
    R = w / 2;
    radar.width = radar.height = w * d;
    rx.setTransform(d, 0, 0, d, 0, 0);
  }

  function drawRadar(now) {
    if (!R) return;
    rx.clearRect(0, 0, R * 2, R * 2);
    rx.save();
    rx.beginPath(); rx.arc(R, R, R - 3, 0, 6.29); rx.clip();
    rx.fillStyle = "#0f6b3a"; rx.fillRect(0, 0, R * 2, R * 2);
    rx.strokeStyle = "rgba(190,255,205,.28)"; rx.lineWidth = 1;
    rx.beginPath();
    for (var g = R % 13; g < R * 2; g += 13) { rx.moveTo(g, 0); rx.lineTo(g, R * 2); rx.moveTo(0, g); rx.lineTo(R * 2, g); }
    rx.stroke();
    if (!STATIC) {
      rx.strokeStyle = "rgba(210,255,220,.4)";
      rx.beginPath(); rx.arc(R, R, (now / 14) % R, 0, 6.29); rx.stroke();
    }
    rx.fillStyle = "#ff5a3c";
    rx.beginPath(); rx.moveTo(R, R - 5); rx.lineTo(R + 4.5, R + 4); rx.lineTo(R - 4.5, R + 4); rx.fill();

    // half the longer side of the window reaches the rim, so whatever is
    // on screen is inside and whatever is not sits on the edge
    var scale = (R - 10) / (Math.max(window.innerWidth, window.innerHeight) / 2 + 40);
    var beat = STATIC ? 1 : 0.55 + 0.45 * Math.sin(now / 170);
    S.balls.forEach(function (b) {
      if (b.dead) return;
      var r = b.el.getBoundingClientRect();
      var dx = (r.left + r.width / 2 - window.innerWidth / 2) * scale;
      var dy = (r.top + r.height / 2 - window.innerHeight / 2) * scale;
      var d = Math.hypot(dx, dy), max = R - 10;
      rx.fillStyle = "rgba(255,226,74," + beat.toFixed(2) + ")";
      rx.beginPath();
      if (d <= max) {
        rx.arc(R + dx, R + dy, 4.2, 0, 6.29);
      } else {
        var a = Math.atan2(dy, dx), x = R + Math.cos(a) * max, y = R + Math.sin(a) * max;
        var s = d < max * 2.4 ? 6 : 4;               // bigger when it is the next screen over
        rx.moveTo(x + Math.cos(a) * s, y + Math.sin(a) * s);
        rx.lineTo(x + Math.cos(a + 2.4) * s, y + Math.sin(a + 2.4) * s);
        rx.lineTo(x + Math.cos(a - 2.4) * s, y + Math.sin(a - 2.4) * s);
      }
      rx.fill();
    });
    rx.restore();
  }

  var frames = 0;
  function frame(now) {
    raf = 0;
    var real = Math.max(0, (now - last) / 1000), dt = Math.min(0.05, real), moving = false;
    last = now;
    if (S && !STATIC) { present(dt); moveFlights(dt); }
    if (live()) {
      try {
        if (window.scrollY !== lastY) { fx.scrolled(window.scrollY - lastY); lastY = window.scrollY; }
        if (S && !ui.classList.contains("done")) {
          var g = pet.glow();
          fx.aura(g.level ? { x: g.x, y: g.y - g.size * 0.36, size: g.size * (0.86 + 0.13 * g.level), level: [0, 0.35, 0.8, 1.35][g.level] } : null);
        } else fx.aura(null);
        moving = fx.tick(dt);
        if (fx.crawls()) { moving = false; still(); }
        if (S && !S.over && real < 0.02 && ++frames % 2) ahead();
      } catch (e) { drop(e); }
    }
    if (S && !S.over) {
      drawRadar(now);
      $("wreck-time").textContent = S.t0 ? secs(performance.now() - S.t0) : "0.0";
    }
    if (moving || (S && (!S.over || show || finds.length || flights.length))) raf = requestAnimationFrame(frame);
  }

  function wake() {
    if (raf) return;
    last = performance.now();
    raf = requestAnimationFrame(frame);
  }

  /* ============================= the wish ============================ */

  function wish() {
    var game = S;
    function mine(f) { return function () { if (S === game && !ui.classList.contains("done")) f(); }; }
    ui.classList.add("wish");
    if (live()) { try { fx.warm(); } catch (e) { drop(e); } }
    if (!live()) {                         // no weather: the words, and the page is back
      $("wreck-wish").textContent = t("wreck.wish.ask");
      window.scrollTo({ top: 0, behavior: "instant" });
      setTimeout(mine(function () { pet.say(t("wreck.vg.wish"), 1500); }), 700);
      setTimeout(mine(function () { mend(true); ui.classList.add("granted"); $("wreck-wish").textContent = t("wreck.wish.done"); }), 1900);
      setTimeout(mine(card), 3200);
      return;
    }
    ui.classList.add("storm");
    var home = [];
    fx.wish({
      ask: mine(function () {
        $("wreck-wish").textContent = t("wreck.wish.ask");
        setTimeout(mine(function () { pet.say(t("wreck.vg.wish"), 2000); }), 700);
      }),
      grant: mine(function () { $("wreck-wish").textContent = t("wreck.wish.done"); }),
      clear: mine(function () { ui.classList.add("cleared"); rebuild(home); })
    });
    // behind the clouds: back to the top, and draw what has to come back there
    setTimeout(mine(function () {
      window.scrollTo({ top: 0, behavior: "instant" });
      home = missing();
      home.forEach(function (h, i) {
        setTimeout(mine(function () { if (fx) { h.pic = fx.paint(h.el, { whole: h.card }); h.pic.sy = window.scrollY; } }), 60 * i);
      });
    }), 750);
    wake();
  }

  /** the broken things in sight, top to bottom; a broken card counts as one */
  function missing() {
    var list = [];
    document.querySelectorAll(".wrecked").forEach(function (n) {
      var card = n.closest(".feat, .pub"), r = n.getBoundingClientRect();
      if (card && card !== n && card.classList.contains("wrecked")) return;
      if (r.bottom > 0 && r.top < window.innerHeight) list.push({ el: n, card: card === n, top: r.top });
    });
    return list.sort(function (a, b) { return a.top - b.top; });
  }

  /** the pieces come home; what is further down the page is simply back */
  function rebuild(home) {
    var game = S, left = home.length;
    function inside(h, n) { return h.el === n || h.el.contains(n); }
    gate.classList.remove("scattered");
    document.querySelectorAll(".wrecked").forEach(function (n) {
      if (!home.some(function (h) { return inside(h, n); })) n.classList.remove("wrecked");
    });
    fill(function (h) { return !h.node || !home.some(function (k) { return inside(k, h.node); }); });
    function all() { setTimeout(function () { if (S === game && !ui.classList.contains("done")) card(); }, 500); }
    if (!left) all();
    home.forEach(function (h, i) {
      var p = h.pic || fx.paint(h.el, { whole: h.card });
      if (h.pic) p.top += p.sy - window.scrollY;
      fx.assemble(p, i * 0.05, function () {
        if (S !== game) return;
        h.el.classList.remove("wrecked");
        h.el.querySelectorAll(".wrecked").forEach(function (n) { n.classList.remove("wrecked"); });
        fill(function (k) { return k.node && inside(h, k.node); }, true);
        if (!--left) all();
      });
    });
  }

  /** "Skip", or the effects died halfway: straight to the end */
  function hurry() {
    if (!S || ui.classList.contains("done")) return;
    if (fx) fx.clear();
    window.scrollTo({ top: 0, behavior: "instant" });
    mend(false);
    card();
  }

  /** put every block back; with `show`, let the visible ones light up in turn */
  function mend(show) {
    gate.classList.remove("scattered");
    var back = Array.prototype.slice.call(document.querySelectorAll(".wrecked"));
    back.forEach(function (n) {
      n.classList.remove("wrecked");
      var top = n.getBoundingClientRect().top;
      if (!show || STATIC || top > window.innerHeight) return;
      n.classList.add("mended");
      n.style.animationDelay = Math.max(0, top * 0.6).toFixed(0) + "ms";
      setTimeout(function () { n.classList.remove("mended"); n.style.animationDelay = ""; }, 1400);
    });
    fill(function () { return true; });
  }

  function card() {
    var record = !best() || S.ms < best();
    if (record) { try { localStorage.setItem("wreck-best", String(Math.round(S.ms))); } catch (e) { /* private mode */ } }
    S.record = record;
    ui.classList.add("done");
    pet.stage(null);
    $("wreck-card").hidden = false;
    fillCard();
    pet.say(t(record ? "wreck.vg.record" : "wreck.vg.end"), 2600);
    $("wreck-again").focus({ preventScroll: true });
  }

  function fillCard() {
    var s = S.ms / 1000;
    $("wreck-verdict").textContent = t(s < 30 ? "wreck.r.fast" : s < 75 ? "wreck.r.ok" : "wreck.r.slow");
    $("wreck-final").textContent = t("wreck.secs", { n: secs(S.ms) });
    $("wreck-best").textContent = S.record ? t("wreck.record") : t("wreck.best", { n: secs(best()) });
    $("wreck-shots").textContent = S.shots;
    $("wreck-ruin").textContent = Math.round((S.blocks.length - alive().length) / S.blocks.length * 100) + "%";
    $("wreck-copy").textContent = t("wreck.copy");
  }

  /* ============================ start / stop ========================= */

  var starting = false;
  function start() {
    if (starting) return;
    starting = true;
    load(function () { starting = false; begin(); });
  }

  function begin() {
    if (S) stop();
    STATIC = window.siteMotion.still();
    var blocks = collect();
    S = { blocks: blocks, balls: [], shots: 0, charge: 0, found: 0, t0: 0, ms: 0, over: false };
    S.balls = hide(blocks);

    ground = el("div", "ground", document.body);
    ground.style.height = document.documentElement.scrollHeight + "px";
    document.body.classList.add("wrecking");
    ui.className = "wreck";
    ui.hidden = false;
    $("wreck-card").hidden = true;
    $("wreck-wish").textContent = "";
    $("wreck-time").textContent = "0.0";
    $("wreck-hint").classList.remove("read");
    var slots = $("wreck-balls");
    slots.textContent = "";
    for (var n = 1; n <= BALLS; n++) paint(el("i", "dball", slots), n);
    sizeRadar();
    hud();
    ui.focus({ preventScroll: true });
    pet.enter();
    if (live()) { fx.clear(); pet.stage(fx); }
    pet.say(t("wreck.vg.start"), 1700);
    lastY = window.scrollY;
    wake();

    // the balls leave, and what is left of the card goes first; on the house
    var r = gate.getBoundingClientRect(), here = r.bottom > 160 && r.top < window.innerHeight - 100, game = S;
    if (here && !STATIC) scatter();
    gate.classList.add("scattered");
    if (!here) return;
    setTimeout(function () {
      if (S !== game) return;
      var r = gate.getBoundingClientRect(), q = gate.querySelector(".gate-balls").getBoundingClientRect();
      var x = (q.left + r.left + r.width / 2) / 2, y = clamp(q.top + q.height / 2, 110, window.innerHeight - 110);
      pet.shoot(x, y, false, function () {
        var b = S === game && S.blocks.filter(function (k) { return k.el === gate && !k.dead; })[0];
        if (b) { wreck([b], x, y, 1.35); bang(x, y, 1.35, "blue"); }
      });
    }, STATIC ? 300 : 900);
  }

  /** the seven balls lift off the card and shoot away over the page */
  function scatter() {
    var far = Math.hypot(window.innerWidth, window.innerHeight) * 1.1;
    var nest = Array.prototype.map.call(gate.querySelectorAll(".gate-balls .dball"), function (d) { return { n: +d.dataset.n, r: d.getBoundingClientRect() }; });
    nest.sort(function (a, b) { return a.r.left - b.r.left || a.r.top - b.r.top; });
    nest.forEach(function (d, i) {
      var x = d.r.left + d.r.width / 2, y = d.r.top + d.r.height / 2, a = (-162 + i * 24) * Math.PI / 180, w = d.r.width;
      fly(ball(d.n, w), Math.abs(i - 3) * 0.03, 0.85, function (k) {
        var up = ease(0, 0.42, k) * 30, go = Math.pow(clamp((k - 0.36) / 0.64, 0, 1), 2.4) * far;
        return [x + Math.cos(a) * go, y - up + Math.sin(a) * go, w * (1 + 0.14 * ease(0, 0.42, k) + 0.8 * ease(0.4, 1, k))];
      });
    });
    if (live()) { var q = gate.querySelector(".gate-balls").getBoundingClientRect(); fx.gleam(q.left + q.width / 2, q.top + q.height / 2, 0.9); }
  }

  function stop() {
    if (!S) return;
    S = null;
    mend(false);
    shakes.splice(0).forEach(function (a) { a.cancel(); });
    if (fx) fx.clear();
    ground.remove();
    calm();
    ui.hidden = true;
    document.body.classList.remove("wrecking");
    pet.leave();
    startBtn.focus({ preventScroll: true });
  }

  startBtn.addEventListener("click", start);
  ["pointerenter", "focus", "touchstart"].forEach(function (e) {
    startBtn.addEventListener(e, function () { load(); }, { passive: true });
  });
  $("wreck-again").addEventListener("click", start);
  $("wreck-close").addEventListener("click", stop);
  $("wreck-quit").addEventListener("click", stop);
  $("wreck-skip").addEventListener("click", hurry);
  $("wreck-boom").addEventListener("click", boom);
  $("wreck-copy").addEventListener("click", function () {
    function say(key) { $("wreck-copy").textContent = t(key); }
    if (!navigator.clipboard) { say("wreck.copyfail"); return; }
    navigator.clipboard.writeText(t("wreck.share", { n: secs(S.ms) }) + " https://jiahaozhang.com/#destroy").then(
      function () { say("wreck.copied"); }, function () { say("wreck.copyfail"); });
  });

  // Capture phase, so that while the game runs no link navigates and no other
  // handler on the page sees the click. Only the game's own controls pass.
  document.addEventListener("click", function (e) {
    if (!S || (e.target.closest && e.target.closest("#wreck"))) return;
    e.preventDefault();
    e.stopPropagation();
    if (e.button === 0 && e.detail) fire(e.clientX, e.clientY);
  }, true);

  document.addEventListener("keydown", function (e) {
    if (!S || e.metaKey || e.ctrlKey || e.altKey) return;
    if (e.key === "Escape") stop();
    else if (e.key === " " && !S.over) { e.preventDefault(); boom(); }
  });

  window.addEventListener("resize", function () {
    if (!S) return;
    sizeRadar();
    S.blocks.forEach(function (b) { b.pic = null; });
  });
  document.addEventListener("sitelang", function () { if (S && !$("wreck-card").hidden) fillCard(); });

  /* ==================== the card at the foot of the page =============== */

  /** a source of chance that gives the same run every time (mulberry32) */
  function chance(seed) {
    return function () {
      var x = seed = seed + 0x6D2B79F5 | 0;
      x = Math.imul(x ^ x >>> 15, x | 1);
      x ^= x + Math.imul(x ^ x >>> 7, x | 61);
      return ((x ^ x >>> 14) >>> 0) / 4294967296;
    };
  }

  /*  The hole the balls lie in: a broken outline, the web of cracks round it
      with the pieces between them knocked out of true, and the light of the
      balls on the source behind. */
  function drawGate() {
    var cv = $("gate-hole"), c = cv.getContext("2d"), k = Math.min(2, window.devicePixelRatio || 1), w = gate.clientWidth, h = gate.clientHeight, i, j;
    if (!w) return;
    cv.width = Math.round(w * k); cv.height = Math.round(h * k);
    c.scale(k, k);
    var g = gate.getBoundingClientRect(), ox = g.left + gate.clientLeft, oy = g.top + gate.clientTop;
    var b = gate.querySelector(".gate-balls").getBoundingClientRect(), clear = [gate.querySelector(".gate-text"), startBtn].map(function (e) { return e.getBoundingClientRect(); });
    var cx = b.left + b.width / 2 - ox, cy = b.top + b.height / 2 - oy, rnd = chance(12);
    var dark = getComputedStyle(document.body).backgroundColor.match(/[\d.]+/g).slice(0, 3).reduce(function (a, v) { return a + +v; }, 0) < 330;
    var D = b.height, rx = Math.min(b.width / 2 + D * 0.72, cx - 10, w - cx - 10), ry = Math.min(D * 0.98, cy - 9, h - cy - 9), N = Math.round(rx / 7), hull = [], poly = [];
    // a long round shape, walked in even steps and knocked about
    var ring = [], sum = [0], M = 480, DEEP = 1.25;
    for (i = 0; i <= M; i++) {
      var a = i / M * 6.2832, cs = Math.cos(a), sn = Math.sin(a);
      ring.push([rx * (cs < 0 ? -1 : 1) * Math.pow(Math.abs(cs), 0.72), ry * (sn < 0 ? -1 : 1) * Math.pow(Math.abs(sn), 0.72)]);
      if (i) sum.push(sum[i - 1] + Math.hypot(ring[i][0] - ring[i - 1][0], ring[i][1] - ring[i - 1][1]));
    }
    for (i = 0, j = 0; i < N; i++) {
      var at = (i + 0.4 + (rnd() - 0.5) * 0.7) / N * sum[M], r = 0.86 + rnd() * 0.2;
      while (sum[j + 1] < at) j++;
      // the ends give less, or the split would lose its length
      hull.push([cx + ring[j][0] * (0.96 + (r - 0.86) * 0.3), cy + ring[j][1] * r]);
    }
    hull.forEach(function (p, i) {
      var q = hull[(i + 1) % N], l = Math.hypot(q[0] - p[0], q[1] - p[1]), n = Math.max(1, Math.round(l / 6));
      for (var j = 0; j < n; j++) { var o = j ? (rnd() - 0.5) * 2.6 : 0; poly.push([mix(p[0], q[0], j / n) - (q[1] - p[1]) / l * o, mix(p[1], q[1], j / n) + (q[0] - p[0]) / l * o]); }
    });

    // how far a crack can run before it meets the words or leaves the card
    function room(x, y, dx, dy) {
      for (var s = 0; s < 240; s += 5) {
        var px = x + dx * s + ox, py = y + dy * s + oy;
        if (px < ox || py < oy || px > ox + w || py > oy + h) return s;
        if (clear.some(function (t) { return px > t.left - 10 && px < t.right + 10 && py > t.top - 8 && py < t.bottom + 8; })) return s * 0.85;
      }
      return s;
    }
    var spokes = [];
    for (i = 0; i < N; i += 2 + (rnd() < 0.35 ? 1 : 0)) {
      var p = hull[i], dir = Math.atan2((p[1] - cy) / ry / ry, (p[0] - cx) / rx / rx) + (rnd() - 0.5) * 1.1;     // square to the edge, more or less
      var len = Math.min(room(p[0], p[1], Math.cos(dir), Math.sin(dir)), 34 + Math.pow(rnd(), 1.4) * 210), path = [p], n = Math.max(2, Math.round(len / 13)), x = p[0], y = p[1];
      for (j = 0; j < n; j++) { dir += (rnd() - 0.5) * 0.34; x += Math.cos(dir) * len / n; y += Math.sin(dir) * len / n; path.push([x, y]); }
      spokes.push({ i: i, path: path });
    }
    spokes.forEach(function (s, m) {       // the pieces between two cracks
      var e = spokes[(m + 1) % spokes.length], u = Math.ceil((s.path.length - 1) * (0.3 + rnd() * 0.45)), v = Math.ceil((e.path.length - 1) * (0.3 + rnd() * 0.45));
      var rim = [], to = e.i > s.i ? e.i : e.i + N, tilt = rnd(), mid = [(s.path[u][0] + e.path[v][0]) / 2 + (rnd() - 0.5) * 9, (s.path[u][1] + e.path[v][1]) / 2 + (rnd() - 0.5) * 9];
      for (j = s.i; j <= to; j++) rim.push(hull[j % N]);
      var all = rim.concat(e.path.slice(1, v + 1), [mid], s.path.slice(1, u + 1).reverse());
      c.beginPath(); all.forEach(function (q, i) { if (i) c.lineTo(q[0], q[1]); else c.moveTo(q[0], q[1]); }); c.closePath();
      c.fillStyle = dark ? (tilt < 0.5 ? "rgba(0,0,0," + (0.30 - tilt * 0.4) + ")" : "rgba(150,185,225," + ((tilt - 0.5) * 0.17) + ")") : "rgba(24,36,54," + (0.012 + tilt * 0.095) + ")";
      c.fill();
      if (rnd() < 0.8) edge.crack(c, [s.path[u], mid, e.path[v]], dark);
    });
    spokes.forEach(function (s) { edge.crack(c, s.path, dark); });
    function glow(reach, stops) {          // round the row of balls, not round a point
      c.save(); c.translate(cx, cy); c.scale(rx / ry, 1);
      var g = c.createRadialGradient(0, 0, 0, 0, 0, ry * reach);
      stops.forEach(function (s) { g.addColorStop(s[0], s[1]); });
      c.fillStyle = g; c.fillRect(-ry * reach, -ry * reach, 2 * ry * reach, 2 * ry * reach);
      c.restore();
    }
    if (dark) glow(1.7, [[0, "rgba(255,170,60,.16)"], [0.55, "rgba(255,170,60,.14)"], [1, "rgba(255,170,60,0)"]]);     // on white it only looks like a stain

    edge.cut(c, gate, poly, dark, DEEP, rnd);
    c.save();
    c.beginPath(); poly.forEach(function (q, i) { if (i) c.lineTo(q[0], q[1]); else c.moveTo(q[0], q[1]); }); c.closePath(); c.clip();
    c.beginPath(); poly.forEach(function (q, i) { if (i) c.lineTo(q[0] - 3.5 * DEEP, q[1] - 5.5 * DEEP); else c.moveTo(q[0] - 3.5 * DEEP, q[1] - 5.5 * DEEP); }); c.closePath();
    c.fillStyle = "rgba(6,9,14,.46)"; c.fill();              // the source stays in the background here
    c.globalCompositeOperation = "screen";
    glow(1.15, [[0, "rgba(255,150,40,.60)"], [0.45, "rgba(240,120,24,.34)"], [0.8, "rgba(220,90,16,.10)"], [1, "rgba(220,90,16,0)"]]);
    c.restore();
    gate.querySelectorAll(".dball").forEach(function (d) { if (art[+d.dataset.n]) paint(d, +d.dataset.n); });
  }

  /** the card is dressed when it comes near: first the hole, then the balls, one per idle moment */
  function dress() {
    var todo = Array.prototype.slice.call(gate.querySelectorAll(".dball"));
    var idle = window.requestIdleCallback ? function (f) { requestIdleCallback(f, { timeout: 200 }); } : function (f) { setTimeout(f, 40); };
    drawGate();
    (function next() { var d = todo.shift(); if (d) { paint(d, +d.dataset.n); idle(next); } })();
    if (window.ResizeObserver) new ResizeObserver(drawGate).observe(gate);
    new MutationObserver(drawGate).observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
    window.matchMedia("(prefers-color-scheme: light)").addEventListener("change", drawGate);
  }

  gate.hidden = false;
  if (window.IntersectionObserver) {
    var watch = new IntersectionObserver(function (seen) {
      if (seen.some(function (e) { return e.isIntersecting; })) { watch.disconnect(); dress(); }
    }, { rootMargin: "1000px 0px" });
    watch.observe(gate);
  } else dress();

  if (location.hash === "#destroy") {
    history.replaceState(null, "", location.pathname + location.search);
    setTimeout(start, 700);
  }
})();
