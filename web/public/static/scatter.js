// Draws .scatter blocks rendered by _shared/scatter.ts. Plain DOM: points are
// absolutely positioned <a><img> so team-logo/headshot CSS keeps working.
(function () {
  document.querySelectorAll(".scatter").forEach(function (root) {
    var data = JSON.parse(root.querySelector('script[type="application/json"]').textContent);
    var plot = root.querySelector(".scatter-plot");
    var teams = root.dataset.kind === "teams";
    var open = null;
    var picked = null; // index of the tapped point; the others are dimmed

    function value(name) {
      var el = root.querySelector('[data-filter="' + name + '"]');
      return el ? el.value : "";
    }

    function el(tag, cls, text) {
      var node = document.createElement(tag);
      node.className = cls;
      if (text) node.textContent = text;
      return node;
    }

    function draw() {
      var five = value("strength") === "5v5";
      var total = value("mode") === "total";
      var last = +value("range") || 0;
      var shown = [];
      data.points.forEach(function (p, i) {
        var rows = last ? p.rows.slice(-last) : p.rows;
        var f = 0, a = 0, sec = 0;
        rows.forEach(function (r) {
          var o = five ? 0 : 3;
          f += r[o]; a += r[o + 1]; sec += r[o + 2];
        });
        if (!sec) return;
        if (!teams && ((value("pos") && p.pos !== value("pos")) || p.rows[0][5] < +value("min") * 60)) return;
        var k = total ? 1 : 3600 / sec;
        shown.push({ p: p, i: String(i), x: a * k, y: f * k, pct: (100 * f) / (f + a || 1), sec: sec, games: rows.length });
      });
      plot.textContent = "";
      if (!shown.length) {
        plot.appendChild(el("p", "empty-note", "Ei pelaajia näillä rajauksilla."));
        return;
      }
      var mean = function (key) { return shown.reduce(function (s, d) { return s + d[key]; }, 0) / shown.length; };
      var mx = data.league ? data.league[five ? 0 : 1] : mean("x");
      var my = data.league ? mx : mean("y");
      // Symmetric around the average so the crosshair stays in the middle.
      var span = function (key, mid) { return Math.max.apply(null, shown.map(function (d) { return Math.abs(d[key] - mid); })) * 1.12 || 1; };
      var sx = span("x", mx), sy = span("y", my);

      [["Avoin peli", "tl"], ["Hyvä", "tr"], ["Heikko", "bl"], ["Tiivis", "br"]].forEach(function (q) {
        plot.appendChild(el("span", "scatter-quadrant " + q[1], q[0]));
      });
      if (!shown.some(function (d) { return d.i === picked; })) picked = null;
      shown.forEach(function (d) {
        var dot = el("button", "scatter-dot");
        dot.dataset.i = d.i;
        dot.type = "button";
        dot.setAttribute("aria-label", d.p.label);
        // x reversed: fewer xG against = further right
        var left = 50 - ((d.x - mx) / sx) * 46;
        var top = 50 - ((d.y - my) / sy) * 46;
        dot.style.left = left + "%";
        dot.style.top = top + "%";
        var img = el("img", teams ? "" : "is-headshot");
        img.src = d.p.img;
        img.alt = "";
        img.onerror = function () { dot.textContent = d.p.short; };
        dot.appendChild(img);
        dot.addEventListener("click", function (event) {
          event.stopPropagation();
          picked = picked === d.i ? null : d.i;
          mark();
          if (picked) show(d, left, top);
        });
        plot.appendChild(dot);
        if (d.i === picked) show(d, left, top);
      });
      mark();
    }

    function mark() {
      if (open && !picked) open.remove();
      plot.querySelectorAll(".scatter-dot").forEach(function (dot) {
        dot.classList.toggle("is-dim", picked !== null && dot.dataset.i !== picked);
        dot.classList.toggle("is-highlight", dot.dataset.i === picked);
      });
    }

    function show(d, left, top) {
      if (open) open.remove();
      open = el("a", "scatter-tip");
      open.href = d.p.href;
      var digits = value("mode") === "total" ? 1 : 2;
      var unit = value("mode") === "total" ? "" : "/60";
      open.appendChild(el("strong", "", d.p.label));
      open.appendChild(el("span", "", "xGF" + unit + " " + d.y.toFixed(digits) + " · xGA" + unit + " " + d.x.toFixed(digits)));
      open.appendChild(el("span", "", "xGF% " + d.pct.toFixed(1) + " · " + (teams ? d.games + " ott." : Math.round(d.sec / 60) + " min")));
      open.appendChild(el("span", "scatter-tip-link", teams ? "Joukkueen sivu →" : "Pelaajan sivu →"));
      open.style[left > 50 ? "right" : "left"] = (left > 50 ? 100 - left : left) + "%";
      open.style[top > 60 ? "bottom" : "top"] = (top > 60 ? 100 - top + 5 : top + 5) + "%";
      plot.appendChild(open);
    }

    plot.addEventListener("click", function (event) {
      if (open && open.contains(event.target)) return;
      picked = null;
      mark();
    });
    root.querySelectorAll("select").forEach(function (s) { s.addEventListener("change", draw); });
    draw();
  });
})();
