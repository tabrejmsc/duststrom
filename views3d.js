/* views3d.js - 3D map and 3D charts for the dust storm app. Uses GL3D (gl3d.js) and the app API (window.DustApp). */
(function () {
  "use strict";
  const { View3D, parseColor, pushBox, pushPrism, pushLine } = window.GL3D;
  const A = () => window.DustApp;
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const lerp = (a, b, t) => a + (b - a) * t;
  const mix = (c1, c2, t) => [lerp(c1[0], c2[0], t), lerp(c1[1], c2[1], t), lerp(c1[2], c2[2], t)];
  const rgba = (css, a) => { const c = parseColor(css); return [c[0], c[1], c[2], a == null ? 1 : a]; };
  const noWebGL = (host) => { host.textContent = ""; const p = document.createElement("p"); p.className = "small muted"; p.textContent = "This 3D view needs WebGL, which isn't available in this browser."; host.append(p); };

  // =====================================================================
  // 3D terrain map
  // =====================================================================
  const MAP = { lonC: 45.25, latC: 24.4, vex: 15 };
  const STOPS = [2, 5, 10, 20, 30]; // % of days, matching the legend bins
  MAP.cos = Math.cos((MAP.latC * Math.PI) / 180);
  const wx = (lon) => (lon - MAP.lonC) * MAP.cos;
  const wz = (lat) => -(lat - MAP.latC);
  const wy = (h) => (Math.max(h, 0) / 111000) * MAP.vex;

  function decodeTerrain(t) {
    const b = Uint8Array.from(atob(t.h), (c) => c.charCodeAt(0));
    const h = new Int16Array(b.buffer, b.byteOffset, b.byteLength / 2);
    const c = Uint8Array.from(atob(t.c), (ch) => ch.charCodeAt(0));
    const kb = Uint8Array.from(atob(t.ksa), (ch) => ch.charCodeAt(0));
    const ksa = (i) => (kb[i >> 3] >> (7 - (i & 7))) & 1;
    return Object.assign({}, t, { H: h, C: c, ksa });
  }
  function heightAt(T, lon, lat) {
    const fx = clamp((lon - T.lon0) / T.step, 0, T.nx - 1.001), fy = clamp((lat - T.lat0) / T.step, 0, T.ny - 1.001);
    const x0 = Math.floor(fx), y0 = Math.floor(fy), tx = fx - x0, ty = fy - y0;
    const g = (x, y) => Math.max(0, T.H[y * T.nx + x]);
    return lerp(lerp(g(x0, y0), g(x0 + 1, y0), tx), lerp(g(x0, y0 + 1), g(x0 + 1, y0 + 1), tx), ty);
  }
  function hash(i) { let x = Math.sin(i * 12.9898) * 43758.5453; return (x - Math.floor(x)) * 2 - 1; }

  function terrainColor(cls, h, lon, lat, n) {
    let c;
    if (cls === 0) {
      const d = -h;
      if (d < 15) c = mix([0.36, 0.72, 0.72], [0.16, 0.52, 0.62], d / 15);
      else if (d < 200) c = mix([0.16, 0.52, 0.62], [0.08, 0.31, 0.5], (d - 15) / 185);
      else c = mix([0.08, 0.31, 0.5], [0.04, 0.17, 0.36], Math.min((d - 200) / 1200, 1));
      return c;
    }
    if (cls === 1) c = mix([0.82, 0.7, 0.54], [0.69, 0.54, 0.39], clamp(h / 1100, 0, 1));
    else if (cls === 2) c = lat > 27 ? [0.84, 0.5, 0.29] : lat > 23.5 ? [0.87, 0.6, 0.36] : [0.89, 0.66, 0.42];
    else if (cls === 3) {
      c = mix([0.6, 0.47, 0.36], [0.4, 0.33, 0.28], clamp((h - 500) / 2400, 0, 1));
      if (lat < 20.5 && h > 1700) c = mix(c, [0.33, 0.36, 0.22], 0.45);
    } else if (cls === 4) c = [0.2, 0.18, 0.17];
    else if (cls === 5) c = [0.9, 0.87, 0.8];
    else if (cls === 6) c = [0.33, 0.5, 0.22];
    else c = [0.7, 0.6, 0.5];
    const k = 1 + 0.07 * n;
    return [c[0] * k, c[1] * k, c[2] * k];
  }

  class Map3D {
    constructor(host, terrain) {
      this.host = host;
      this.T = decodeTerrain(terrain);
      this.view = new View3D(host, { height: "clamp(340px, 52vw, 560px)", az: 0.0, el: 0.82, dist: 15.5, target: [0.3, 0, 0.9], minDist: 3, maxDist: 40, fov: 0.72,
        light: [-0.55, 0.7, -0.5], ambient: 0.52, ariaLabel: "3D relief map of Saudi Arabia with dust-storm columns for each city" });
      this.ok = this.view.ok;
      if (!this.ok) { noWebGL(host); return; }
      this.tip = A().makeTip(host);
      this.view.onHover = (d, x, y) => this._hover(d, x, y);
      this.view.onClick = (d) => { if (d && d.city) A().setCity(d.city); };
      this._buildTerrain();
      this._buildBorder();
      this.view.fit([wx(34.4), 0, wz(32.6)], [wx(56.2), 0.3, wz(16.2)], 0.015);
      this.particles = null;
    }
    _buildTerrain() {
      const T = this.T, nx = T.nx, ny = T.ny, n = nx * ny;
      const P = new Float32Array(n * 3), N = new Float32Array(n * 3), Cc = new Float32Array(n * 4);
      const Y = new Float32Array(n);
      for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
        const k = j * nx + i, lon = T.lon0 + i * T.step, lat = T.lat0 + j * T.step;
        const y = T.C[k] === 0 ? 0 : wy(T.H[k]);
        Y[k] = y;
        P[k * 3] = wx(lon); P[k * 3 + 1] = y; P[k * 3 + 2] = wz(lat);
        let col = terrainColor(T.C[k], T.H[k], lon, lat, hash(k) * 0.6 + hash(k * 7 + 3) * 0.4);
        if (T.C[k] !== 0 && !T.ksa(k)) col = mix(col, [0.78, 0.75, 0.7], 0.14);
        Cc[k * 4] = col[0]; Cc[k * 4 + 1] = col[1]; Cc[k * 4 + 2] = col[2]; Cc[k * 4 + 3] = 1;
      }
      // soften class boundaries: two passes of a 3x3 blur on land colours (water stays crisp)
      for (let pass = 0; pass < 2; pass++) {
        const src = Cc.slice();
        for (let j = 1; j < ny - 1; j++) for (let i = 1; i < nx - 1; i++) {
          const k = j * nx + i;
          if (T.C[k] === 0) continue;
          for (let ch = 0; ch < 3; ch++) {
            let sum = 0, cnt = 0;
            for (let dj = -1; dj <= 1; dj++) for (let di = -1; di <= 1; di++) { const q = k + dj * nx + di; if (T.C[q] !== 0) { sum += src[q * 4 + ch] * (di || dj ? 1 : 2); cnt += di || dj ? 1 : 2; } }
            Cc[k * 4 + ch] = sum / cnt;
          }
        }
      }
      const dx = T.step * MAP.cos, dz = T.step;
      for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
        const k = j * nx + i;
        const hl = Y[j * nx + Math.max(i - 1, 0)], hr = Y[j * nx + Math.min(i + 1, nx - 1)];
        const hd = Y[Math.max(j - 1, 0) * nx + i], hu = Y[Math.min(j + 1, ny - 1) * nx + i];
        // world z decreases as lat (j) increases
        let gx = (hr - hl) / (2 * dx), gz = -(hu - hd) / (2 * dz);
        let nxv = -gx, nyv = 1, nzv = -gz;
        const l = Math.hypot(nxv, nyv, nzv);
        N[k * 3] = nxv / l; N[k * 3 + 1] = nyv / l; N[k * 3 + 2] = nzv / l;
      }
      const idx = new Uint32Array((nx - 1) * (ny - 1) * 6);
      let q = 0;
      for (let j = 0; j < ny - 1; j++) for (let i = 0; i < nx - 1; i++) {
        const a = j * nx + i, b = a + 1, c = a + nx, d = c + 1;
        idx[q++] = a; idx[q++] = c; idx[q++] = b; idx[q++] = b; idx[q++] = c; idx[q++] = d;
      }
      this.terrainItem = this.view.addMesh({ pos: P, nrm: N, col: Cc, idx, group: "terrain" });
      this.baseCol = Cc.slice();
      // skirt so the block has sides
      const S = [], SN = [], SC = [];
      const edge = (pts, nrm) => {
        for (let k = 0; k < pts.length - 1; k++) {
          const [x0, z0, y0] = pts[k], [x1, z1, y1] = pts[k + 1];
          const base = -0.35;
          for (const p of [[x0, base, z0], [x1, base, z1], [x1, y1, z1], [x0, base, z0], [x1, y1, z1], [x0, y0, z0]]) { S.push(...p); SN.push(...nrm); SC.push(0.42, 0.36, 0.3, 1); }
        }
      };
      const row = (j) => Array.from({ length: nx }, (_, i) => [P[(j * nx + i) * 3], P[(j * nx + i) * 3 + 2], P[(j * nx + i) * 3 + 1]]);
      const colm = (i) => Array.from({ length: ny }, (_, j) => [P[(j * nx + i) * 3], P[(j * nx + i) * 3 + 2], P[(j * nx + i) * 3 + 1]]);
      edge(row(0), [0, 0, 1]); edge(row(ny - 1).reverse(), [0, 0, -1]); edge(colm(0).reverse(), [-1, 0, 0]); edge(colm(nx - 1), [1, 0, 0]);
      this.view.addMesh({ pos: new Float32Array(S), nrm: new Float32Array(SN), col: new Float32Array(SC), group: "terrain" });
    }
    _buildBorder() {
      const T = this.T, L = [], LC = [];
      const b = T.border;
      const col = [1, 1, 1, 0.92];
      let prev = null;
      for (let k = 0; k < b.length - 1; k++) {
        const [lo0, la0] = b[k], [lo1, la1] = b[k + 1];
        const steps = Math.max(1, Math.ceil(Math.hypot(lo1 - lo0, la1 - la0) / 0.04));
        for (let s = 0; s <= steps; s++) {
          const lo = lerp(lo0, lo1, s / steps), la = lerp(la0, la1, s / steps);
          const p = [wx(lo), wy(heightAt(T, lo, la)) + 0.015, wz(la)];
          if (prev) pushLine(L, LC, prev, p, col);
          prev = p;
        }
      }
      this.view.addLines(new Float32Array(L), new Float32Array(LC), "border");
      const app = A();
      const geo = [["Red Sea", 37.4, 21.6], ["Arabian Gulf", 52.3, 26.3], ["Rub' al Khali", 50.2, 20.6], ["An Nafud", 40.6, 28.85], ["Hejaz", 38.4, 25.2], ["Asir", 42.6, 19.0]];
      for (const [t, lo, la] of geo) this.view.addLabel([wx(lo), wy(heightAt(T, lo, la)) + 0.05, wz(la)], t, "geo", "geo");
    }
    /* Drape a NASA dust-frequency grid (CoreJS fdsGrid accessor) over the terrain colours; null restores them. */
    setOverlay(grid, month) {
      if (!this.ok || !this.terrainItem) return;
      const key = grid ? `${grid.lat0}|${grid.nx}|${month}|${A().S.fdsThr}` : "none";
      if (key === this._overlayKey) return;
      this._overlayKey = key;
      const T = this.T, nx = T.nx, ny = T.ny, base = this.baseCol;
      let out = base;
      if (grid) {
        const app = A();
        const binCols = [1, 2, 3, 4, 5].map((b) => parseColor(app.binVar(b, true)));
        out = base.slice();
        for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
          const k = j * nx + i;
          if (T.C[k] === 0) continue;
          const v = grid.value(month, T.lon0 + i * T.step, T.lat0 + j * T.step);
          if (!(v >= 1)) continue; // NaN or < 1 % keeps the plain terrain
          // continuous ramp through the legend's colour stops (2, 5, 10, 20, 30 %) - no blocky bin edges
          let c;
          if (v >= STOPS[STOPS.length - 1]) c = binCols[binCols.length - 1];
          else if (v <= STOPS[0]) c = binCols[0];
          else {
            let q = 0;
            while (v > STOPS[q + 1]) q++;
            c = mix(binCols[q], binCols[q + 1], (v - STOPS[q]) / (STOPS[q + 1] - STOPS[q]));
          }
          const a = Math.min(1, (v - 1) / 2) * (0.3 + 0.45 * clamp(v / 35, 0, 1));
          out[k * 4] = lerp(base[k * 4], c[0], a); out[k * 4 + 1] = lerp(base[k * 4 + 1], c[1], a); out[k * 4 + 2] = lerp(base[k * 4 + 2], c[2], a);
        }
      }
      const gl = this.view.gl;
      gl.bindBuffer(gl.ARRAY_BUFFER, this.terrainItem.col);
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, out);
      this.view.render();
    }
    update() {
      if (!this.ok) return;
      const app = A(), S = app.S, mo = app.monthOf(S.date), v = this.view, T = this.T;
      v.clearGroup("cities");
      const P = [], N = [], C = [], picks = [];
      const L = [], LC = [];
      for (const loc of S.model.locations) {
        const fr = app.freq(loc.name, mo), f = fr == null ? 0 : fr, b = app.bin(f);
        const x = wx(loc.lon), z = wz(loc.lat), g = wy(heightAt(T, loc.lon, loc.lat));
        const top = g + 0.12 + Math.min(f, 0.6) * 7.5;
        const sel = loc.name === S.city;
        pushPrism(P, N, C, x, z, sel ? 0.17 : 0.13, g - 0.02, top, 12, rgba(app.binVar(b, true)));
        const dat = { city: loc.name, f: fr, region: loc.region, perYear: app.daysPerYear(loc.name), b };
        picks.push({ pos: [x, top, z], r: 22, data: dat });
        picks.push({ pos: [x, g + 0.05, z], r: 18, data: dat });
        v.addLabel([x, top + 0.05, z], sel ? `${loc.name} · ${app.pct(this.p || 0)} today` : loc.name, sel ? "city sel" : "city", "cities");
        if (sel) {
          const ring = rgba("var(--text-primary)", 0.95), r = 0.42;
          for (let k = 0; k < 40; k++) {
            const a0 = (k / 40) * Math.PI * 2, a1 = ((k + 1) / 40) * Math.PI * 2;
            const p0 = [x + r * Math.cos(a0), 0, z + r * Math.sin(a0)], p1 = [x + r * Math.cos(a1), 0, z + r * Math.sin(a1)];
            p0[1] = wy(heightAt(T, loc.lon + (r * Math.cos(a0)) / MAP.cos, loc.lat - r * Math.sin(a0))) + 0.02;
            p1[1] = wy(heightAt(T, loc.lon + (r * Math.cos(a1)) / MAP.cos, loc.lat - r * Math.sin(a1))) + 0.02;
            pushLine(L, LC, p0, p1, ring);
          }
        }
      }
      v.addMesh({ pos: new Float32Array(P), nrm: new Float32Array(N), col: new Float32Array(C), group: "cities" });
      if (L.length) v.addLines(new Float32Array(L), new Float32Array(LC), "cities");
      v.setPicks(picks);
      this._plume();
    }
    setRisk(p) {
      this.p = p;
      if (!this.ok) return;
      const sel = this.view.labels.find((l) => l.el.classList.contains("sel"));
      if (sel) sel.el.textContent = `${A().S.city} · ${A().pct(p)} today`;
      this._plume();
    }
    _plume() {
      const app = A(), S = app.S, v = this.view, T = this.T;
      const loc = app.locByName(S.city);
      const p = this.p || 0;
      const n = Math.round(1400 * Math.pow(p, 0.8));
      const wind = S.inputs ? S.inputs.WS10M_MAX : 5, dirFrom = S.inputs ? S.inputs.WD10M : 0;
      const to = ((dirFrom + 180) * Math.PI) / 180;
      const ux = Math.sin(to), uz = -Math.cos(to);
      const reach = 1.2 + wind * 0.22;
      const cx = wx(loc.lon), cz = wz(loc.lat);
      const sand = parseColor("#c99a62");
      const st = (this.ps = { n, ux, uz, reach, cx, cz, age: new Float32Array(n), off: new Float32Array(n * 2), speed: 0.002 + wind * 0.00042 });
      for (let i = 0; i < n; i++) { st.age[i] = Math.random(); st.off[i * 2] = (Math.random() - 0.5) * 2; st.off[i * 2 + 1] = Math.random(); }
      const pos = new Float32Array(n * 3), col = new Float32Array(n * 4), size = new Float32Array(n);
      const fill = () => {
        for (let i = 0; i < n; i++) {
          const a = st.age[i];
          const along = -0.3 + a * reach;
          const spread = 0.25 + a * (0.5 + reach * 0.35);
          const side = st.off[i * 2] * spread;
          const x = cx + ux * along - uz * side, z = cz + uz * along + ux * side;
          const lon = MAP.lonC + x / MAP.cos, lat = MAP.latC - z;
          const g = wy(heightAt(T, lon, lat));
          pos[i * 3] = x; pos[i * 3 + 1] = g + 0.04 + st.off[i * 2 + 1] * (0.08 + a * 0.55); pos[i * 3 + 2] = z;
          const fade = Math.sin(Math.PI * a);
          col[i * 4] = sand[0]; col[i * 4 + 1] = sand[1]; col[i * 4 + 2] = sand[2]; col[i * 4 + 3] = (0.18 + 0.5 * p) * fade;
          size[i] = 10 + a * 30;
        }
      };
      fill();
      if (this.particles) v.updatePoints(this.particles, pos, col, size);
      else this.particles = v.addPoints({ pos, col, size, soft: true, group: "plume" });
      if (n > 0) {
        v.setAnimation(() => {
          for (let i = 0; i < n; i++) { st.age[i] += st.speed * (0.6 + 0.8 * st.off[i * 2 + 1]); if (st.age[i] > 1) { st.age[i] -= 1; st.off[i * 2] = (Math.random() - 0.5) * 2; } }
          fill();
          const gl = v.gl, it = this.particles;
          gl.bindBuffer(gl.ARRAY_BUFFER, it.pos); gl.bufferData(gl.ARRAY_BUFFER, pos, gl.DYNAMIC_DRAW);
          gl.bindBuffer(gl.ARRAY_BUFFER, it.col); gl.bufferData(gl.ARRAY_BUFFER, col, gl.DYNAMIC_DRAW);
          gl.bindBuffer(gl.ARRAY_BUFFER, it.size); gl.bufferData(gl.ARRAY_BUFFER, size, gl.DYNAMIC_DRAW);
        });
      } else v.setAnimation(null);
    }
    _hover(d, x, y) {
      if (!d) return this.tip.hide();
      const app = A(), mo = app.monthOf(app.S.date);
      this.tip.show(x, y, `${d.city} · ${d.region}`, [
        { key: "dot", color: app.binVar(d.b, true), value: d.f == null ? "no data" : app.pct(d.f, 1), label: `of ${app.MONTHS_LONG[mo - 1]} days (${app.freqSource(true)})` },
        { value: app.fmt(d.perYear), label: "dust-storm days per year" },
        { value: "Click", label: "to select this city" },
      ]);
    }
  }

  // =====================================================================
  // shared 3D axes (X 0..10, Z 0..10, Y 0..H)
  // =====================================================================
  function axes3d(v, o, group) {
    const L = [], LC = [];
    const grid = rgba("var(--axis)", 0.9), faint = rgba("var(--grid)", 1);
    const X = o.xLen || 10, Z = o.zLen || 10, H = o.yLen || 5;
    pushLine(L, LC, [0, 0, 0], [X, 0, 0], grid); pushLine(L, LC, [0, 0, 0], [0, 0, -Z], grid);
    pushLine(L, LC, [0, 0, -Z], [0, H, -Z], grid); pushLine(L, LC, [X, 0, -Z], [X, H, -Z], grid); pushLine(L, LC, [0, 0, 0], [0, H, 0], faint);
    for (const t of o.x.ticks) { const px = ((t - o.x.min) / (o.x.max - o.x.min)) * X; pushLine(L, LC, [px, 0, 0], [px, 0, -Z], faint); pushLine(L, LC, [px, 0, -Z], [px, H, -Z], faint); v.addLabel([px, 0, 0.45], o.x.fmt(t), "tick", group); }
    for (const t of o.z.ticks) { const pz = -((t - o.z.min) / (o.z.max - o.z.min)) * Z; pushLine(L, LC, [0, 0, pz], [X, 0, pz], faint); pushLine(L, LC, [0, 0, pz], [0, H, pz], faint); v.addLabel([-0.45, 0, pz], o.z.fmt(t), "tick right", group); }
    for (const t of o.y.ticks) { const py = ((t - o.y.min) / (o.y.max - o.y.min)) * H; pushLine(L, LC, [0, py, -Z], [X, py, -Z], faint); pushLine(L, LC, [0, py, 0], [0, py, -Z], faint); v.addLabel([X + 0.3, py, -Z], o.y.fmt(t), "tick left", group); }
    v.addLabel([X / 2, 0, 2.0], o.x.label, "axis", group);
    v.addLabel([-2.6, 0, -Z / 2], o.z.label, "axis", group);
    v.addLabel([X + 0.3, H + 0.6, -Z], o.y.label, "axis left", group);
    v.addLines(new Float32Array(L), new Float32Array(LC), group);
  }

  // =====================================================================
  // Risk surface: P(dust) over max wind x soil wetness
  // =====================================================================
  let surf = null;
  function renderSurface(host) {
    const app = A(), S = app.S;
    if (!surf || surf.host !== host) {
      const v = new View3D(host, { height: 400, az: -0.62, el: 0.5, dist: 19, target: [5, 1.8, -5], minDist: 6, maxDist: 45, ambient: 0.55, light: [-0.3, 0.8, 0.5], ariaLabel: "3D surface of dust-storm probability against max wind speed and soil wetness" });
      surf = { host, v, tip: v.ok ? app.makeTip(host) : null };
      if (!v.ok) { noWebGL(host); return; }
      v.fit([-2.4, 0, -10], [10.8, 5.4, 1.6], 0.05);
      v.onHover = (d, x, y) => {
        if (!d) return surf.tip.hide();
        surf.tip.show(x, y, d.cur ? "Your current inputs" : "On this surface", [
          { key: "dot", color: RISK[app.C.riskLevel(d.p).key], value: app.pct(d.p), label: app.C.riskLevel(d.p).label + " risk" },
          { value: `${d.w.toFixed(1)} m/s`, label: "max wind" }, { value: d.g.toFixed(2), label: "soil wetness" },
        ]);
      };
    }
    const v = surf.v;
    if (!v.ok) return;
    v.clear();
    axes3d(v, {
      x: { min: 2, max: 20, ticks: [5, 10, 15, 20], fmt: (t) => `${t} m/s`, label: "Max wind speed" },
      z: { min: 0.03, max: 0.5, ticks: [0.1, 0.2, 0.3, 0.4, 0.5], fmt: (t) => t.toFixed(1), label: "Soil wetness" },
      y: { min: 0, max: 1, ticks: [0, 0.25, 0.5, 0.75, 1], fmt: (t) => `${Math.round(t * 100)}%`, label: "Dust-storm probability" },
    }, "axes");
    const NX = 36, NZ = 30, W0 = 2, W1 = 20, G0 = 0.03, G1 = 0.5, H = 5;
    const ratio = S.inputs.WS10M_MAX > 0 ? S.inputs.WS10M / S.inputs.WS10M_MAX : 0.6;
    const grid = new Float32Array((NX + 1) * (NZ + 1));
    const picks = [];
    for (let j = 0; j <= NZ; j++) for (let i = 0; i <= NX; i++) {
      const w = lerp(W0, W1, i / NX), g = lerp(G0, G1, j / NZ);
      const p = app.probFor(Object.assign({}, S.inputs, { WS10M_MAX: w, WS10M: w * ratio, GWETTOP: g }), S.city, S.date);
      grid[j * (NX + 1) + i] = p;
      if (i % 2 === 0 && j % 2 === 0) picks.push({ pos: [(i / NX) * 10, p * H, -(j / NZ) * 10], r: 14, data: { w, g, p } });
    }
    const P = [], N = [], C = [], L = [], LC = [];
    const pt = (i, j) => [(i / NX) * 10, grid[j * (NX + 1) + i] * H, -(j / NZ) * 10];
    const colAt = (p) => { const c = rgba(RISK[app.C.riskLevel(p).key]); return [lerp(c[0], 1, 0.18), lerp(c[1], 1, 0.18), lerp(c[2], 1, 0.18), 1]; };
    const nrmAt = (i, j) => {
      const a = pt(Math.max(i - 1, 0), j), b = pt(Math.min(i + 1, NX), j), c = pt(i, Math.max(j - 1, 0)), d = pt(i, Math.min(j + 1, NZ));
      const ux = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], uz = [d[0] - c[0], d[1] - c[1], d[2] - c[2]];
      let n = [uz[1] * ux[2] - uz[2] * ux[1], uz[2] * ux[0] - uz[0] * ux[2], uz[0] * ux[1] - uz[1] * ux[0]];
      if (n[1] < 0) n = n.map((q) => -q);
      const l = Math.hypot(...n) || 1;
      return n.map((q) => q / l);
    };
    for (let j = 0; j < NZ; j++) for (let i = 0; i < NX; i++) {
      for (const [a, b] of [[i, j], [i + 1, j], [i + 1, j + 1], [i, j], [i + 1, j + 1], [i, j + 1]]) {
        P.push(...pt(a, b)); N.push(...nrmAt(a, b)); C.push(...colAt(grid[b * (NX + 1) + a]));
      }
    }
    const wire = rgba("var(--surface-1)", 0.55);
    for (let j = 0; j <= NZ; j += 3) for (let i = 0; i < NX; i++) { const a = pt(i, j), b = pt(i + 1, j); a[1] += 0.01; b[1] += 0.01; pushLine(L, LC, a, b, wire); }
    for (let i = 0; i <= NX; i += 3) for (let j = 0; j < NZ; j++) { const a = pt(i, j), b = pt(i, j + 1); a[1] += 0.01; b[1] += 0.01; pushLine(L, LC, a, b, wire); }
    v.addMesh({ pos: new Float32Array(P), nrm: new Float32Array(N), col: new Float32Array(C), group: "surf", spec: 0.12 });
    // current point
    const cw = clamp(S.inputs.WS10M_MAX, W0, W1), cg = clamp(S.inputs.GWETTOP, G0, G1);
    const cp = app.probFor(S.inputs, S.city, S.date);
    const cpos = [((cw - W0) / (W1 - W0)) * 10, cp * H + 0.02, -((cg - G0) / (G1 - G0)) * 10];
    pushLine(L, LC, [cpos[0], 0, cpos[2]], cpos, rgba("var(--text-primary)", 1));
    v.addLines(new Float32Array(L), new Float32Array(LC), "surf");
    v.ring = parseColor("var(--surface-1)");
    v.addPoints({ pos: new Float32Array(cpos), col: new Float32Array(rgba("var(--text-primary)")), size: new Float32Array([14]), group: "surf" });
    v.addLabel(cpos, "You are here", "cur", "surf");
    picks.push({ pos: cpos, r: 18, data: { w: S.inputs.WS10M_MAX, g: S.inputs.GWETTOP, p: cp, cur: true } });
    v.setPicks(picks);
  }
  const RISK = { low: "var(--good)", moderate: "var(--warning)", high: "var(--serious)", severe: "var(--critical)" };

  // =====================================================================
  // 3D bars: dust-day share by city x month
  // =====================================================================
  let bars = null;
  function renderBars3D(host) {
    const app = A(), S = app.S;
    if (!bars || bars.host !== host) {
      const v = new View3D(host, { height: 460, az: -0.5, el: 0.6, dist: 15, target: [6, 1.2, -4.5], minDist: 6, maxDist: 50, ambient: 0.55, light: [-0.4, 0.85, 0.35], ariaLabel: "3D bar chart of dust-storm day share by city and month" });
      bars = { host, v, tip: v.ok ? app.makeTip(host) : null };
      if (!v.ok) { noWebGL(host); return; }
      v.onHover = (d, x, y) => {
        if (!d) return bars.tip.hide();
        bars.tip.show(x, y, `${d.city} · ${app.MONTHS_LONG[d.mo - 1]}`, [{ key: "dot", color: app.binVar(d.b, true), value: app.pct(d.f, 1), label: "of days were dust-storm days" }]);
      };
    }
    const v = bars.v;
    if (!v.ok) return;
    v.clear();
    const locs = S.model.locations.slice().sort((a, b) => app.daysPerYear(b.name) - app.daysPerYear(a.name));
    const P = [], N = [], C = [], L = [], LC = [], picks = [];
    let fmax = 0;
    for (const l of locs) for (let m = 1; m <= 12; m++) fmax = Math.max(fmax, app.freq(l.name, m) || 0);
    const top = Math.max(0.1, Math.ceil(fmax * 10) / 10);
    const Hs = 4 / top; // tallest bar ~4 units
    const faint = rgba("var(--grid)", 1), axis = rgba("var(--axis)", 1);
    const Xn = 12, Zn = locs.length;
    const step = top > 0.5 ? 0.2 : 0.1;
    for (let t = 0; t <= top + 1e-6; t += step) {
      const y = t * Hs;
      pushLine(L, LC, [0, y, -Zn], [Xn, y, -Zn], t === 0 ? axis : faint);
      pushLine(L, LC, [0, y, 0], [0, y, -Zn], t === 0 ? axis : faint);
      v.addLabel([Xn + 0.25, y, -Zn], `${Math.round(t * 100)}%`, "tick left");
    }
    for (let i = 0; i <= Xn; i++) pushLine(L, LC, [i, 0, 0], [i, 0, -Zn], faint);
    for (let k = 0; k <= Zn; k++) pushLine(L, LC, [0, 0, -k], [Xn, 0, -k], faint);
    locs.forEach((l, k) => {
      v.addLabel([-0.25, 0, -k - 0.5], l.name, "tick right");
      for (let mo = 1; mo <= 12; mo++) {
        const f = app.freq(l.name, mo) || 0, b = app.bin(f);
        const x = mo - 0.5, z = -k - 0.5, h = Math.max(0.03, f * Hs);
        pushBox(P, N, C, x, z, 0.36, 0.36, 0, h, rgba(app.binVar(b, false)));
        picks.push({ pos: [x, h, z], r: 16, data: { city: l.name, mo, f, b } });
      }
    });
    app.MONTHS.forEach((m, i) => v.addLabel([i + 0.5, 0, 0.45], m, "tick"));
    v.addMesh({ pos: new Float32Array(P), nrm: new Float32Array(N), col: new Float32Array(C) });
    v.addLines(new Float32Array(L), new Float32Array(LC));
    v.setPicks(picks);
    if (!bars.fitted) { bars.fitted = true; v.fitPoints([[-1.8, 0, 0.6], [12.6, 0, 0.6], [-1.8, 0, -Zn], [12.6, 0, -Zn], [0, top * Hs + 0.3, -Zn], [12.6, top * Hs + 0.3, -Zn], ...picks.map((q) => q.pos)], 0.03); }
  }

  // =====================================================================
  // 3D scatter: max wind x humidity x AOD
  // =====================================================================
  let scat = null;
  function renderScatter3D(host, city) {
    const app = A(), S = app.S;
    if (!scat || scat.host !== host) {
      const v = new View3D(host, { height: 420, az: -0.7, el: 0.42, dist: 18.5, target: [5, 2, -5], minDist: 6, maxDist: 50, ariaLabel: "3D scatter of max wind, humidity and aerosol optical depth" });
      scat = { host, v, tip: v.ok ? app.makeTip(host) : null };
      if (!v.ok) { noWebGL(host); return; }
      v.fit([-2.4, 0, -10], [11, 5.4, 1.6], 0.05);
      v.onHover = (d, x, y) => {
        if (!d) return scat.tip.hide();
        scat.tip.show(x, y, app.fmtDate(d.date), [
          { key: "dot", color: d.dust ? "var(--series-aod)" : "var(--series-prob)", value: d.aod.toFixed(2), label: d.dust ? "AOD · dust storm" : "AOD · no dust storm" },
          { value: `${d.w.toFixed(1)} m/s`, label: "max wind" }, { value: `${Math.round(d.rh)}%`, label: "humidity" },
        ]);
      };
    }
    const v = scat.v;
    if (!v.ok) return;
    v.clear();
    const sr = S.series[city];
    const H = 5, AMAX = 4;
    axes3d(v, {
      x: { min: 0, max: 18, ticks: [0, 6, 12, 18], fmt: (t) => `${t} m/s`, label: "Max wind speed" },
      z: { min: 0, max: 100, ticks: [0, 25, 50, 75, 100], fmt: (t) => `${t}%`, label: "Relative humidity" },
      y: { min: 0, max: AMAX, ticks: [0, 1, 2, 3, 4], fmt: (t) => t.toFixed(0), label: "AOD (550 nm)" },
    });
    // threshold plane at AOD 1
    const yT = (S.model.aod_threshold / AMAX) * H;
    const tp = rgba("var(--series-aod)", 0.12);
    const pl = [[0, yT, 0], [10, yT, 0], [10, yT, -10], [0, yT, 0], [10, yT, -10], [0, yT, -10]];
    v.addMesh({ pos: new Float32Array(pl.flat()), nrm: new Float32Array(Array(6).fill([0, 1, 0]).flat()), col: new Float32Array(Array(6).fill(tp).flat()), lit: false, alpha: true });
    v.addLabel([10.3, yT, 0], "Dust-storm threshold", "tick left");
    const n = sr.date.length;
    const pos = new Float32Array(n * 3), col = new Float32Array(n * 4), size = new Float32Array(n);
    const cD = rgba("var(--series-aod)"), cN = rgba("var(--series-prob)", 0.75);
    const picks = [];
    for (let i = 0; i < n; i++) {
      const w = sr.wmax[i], rh = sr.rh[i], a = sr.aod[i], dust = a >= S.model.aod_threshold;
      const p = [clamp(w / 18, 0, 1) * 10, clamp(a / AMAX, 0, 1) * H, -clamp(rh / 100, 0, 1) * 10];
      pos.set(p, i * 3); col.set(dust ? cD : cN, i * 4); size[i] = dust ? 10 : 7;
      picks.push({ pos: p, r: 9, data: { date: sr.date[i], w, rh, aod: a, dust } });
    }
    v.ring = parseColor("var(--surface-1)");
    v.addPoints({ pos, col, size });
    v.setPicks(picks);
  }

  // =====================================================================
  // 3D ribbons: AOD through the year, one curtain per city
  // =====================================================================
  let rib = null;
  function renderRibbons3D(host, year) {
    const app = A(), S = app.S;
    if (!rib || rib.host !== host) {
      const v = new View3D(host, { height: 420, az: -0.42, el: 0.5, dist: 17, target: [7, 1.4, -5], minDist: 6, maxDist: 55, ambient: 0.75, light: [-0.3, 0.6, 0.8], ariaLabel: "3D ribbons of aerosol optical depth through the year for each city" });
      rib = { host, v, tip: v.ok ? app.makeTip(host) : null };
      if (!v.ok) { noWebGL(host); return; }
      v.onHover = (d, x, y) => {
        if (!d) return rib.tip.hide();
        rib.tip.show(x, y, `${d.city} · ${app.fmtDate(d.date)}`, [{ key: "dot", color: d.aod >= S.model.aod_threshold ? "var(--bin-4)" : "var(--bin-1)", value: d.aod.toFixed(2), label: d.aod >= S.model.aod_threshold ? "AOD · dust storm" : "AOD" }]);
      };
    }
    const v = rib.v;
    if (!v.ok) return;
    v.clear();
    const locs = S.model.locations.slice().sort((a, b) => b.dust_days_per_year - a.dust_days_per_year);
    const XL = 14, H = 3.8, AMAX = 4, thr = S.model.aod_threshold;
    const P = [], N = [], C = [], L = [], LC = [], picks = [];
    const lo = rgba("var(--bin-1)"), hi = rgba("var(--bin-4)");
    const faint = rgba("var(--grid)", 1);
    locs.forEach((l, k) => {
      const sr = S.series[l.name];
      const idx = []; sr.date.forEach((d, i) => { if (d.startsWith(year)) idx.push(i); });
      const z = -k * 1.1 - 0.5, nd = idx.length;
      const X = (i) => (i / Math.max(nd - 1, 1)) * XL;
      for (let q = 0; q < nd - 1; q++) {
        const a0 = Math.min(sr.aod[idx[q]], AMAX), a1 = Math.min(sr.aod[idx[q + 1]], AMAX);
        const y0 = (a0 / AMAX) * H, y1 = (a1 / AMAX) * H;
        const c = Math.max(a0, a1) >= thr ? hi : lo;
        const cb = [c[0] * 0.78, c[1] * 0.78, c[2] * 0.78, 1];
        const x0 = X(q), x1 = X(q + 1);
        const tri = [[x0, 0, z, cb], [x1, 0, z, cb], [x1, y1, z, c], [x0, 0, z, cb], [x1, y1, z, c], [x0, y0, z, c]];
        for (const [px, py, pz, cc] of tri) { P.push(px, py, pz); N.push(0, 0, 1); C.push(...cc); }
        if (q % 3 === 0) picks.push({ pos: [x0, y0, z], r: 8, data: { city: l.name, date: sr.date[idx[q]], aod: sr.aod[idx[q]] } });
      }
      pushLine(L, LC, [0, 0, z], [XL, 0, z], faint);
      v.addLabel([-0.25, 0, z], l.name, "tick right");
    });
    const zEnd = -locs.length * 1.1;
    // month ticks
    app.MONTHS.forEach((m, i) => { const x = (i / 12) * XL; pushLine(L, LC, [x, 0, 0], [x, 0, zEnd], faint); v.addLabel([x + XL / 24, 0, 0.5], m, "tick"); });
    for (const t of [0, 1, 2, 3, 4]) { const y = (t / AMAX) * H; pushLine(L, LC, [0, y, zEnd], [XL, y, zEnd], faint); v.addLabel([XL + 0.25, y, zEnd], t.toFixed(0), "tick left"); }
    v.addLabel([XL + 0.25, H + 0.5, zEnd], "AOD (550 nm)", "axis left");
    // threshold plane
    const yT = (thr / AMAX) * H, tp = rgba("var(--text-secondary)", 0.1);
    const pl = [[0, yT, 0.2], [XL, yT, 0.2], [XL, yT, zEnd], [0, yT, 0.2], [XL, yT, zEnd], [0, yT, zEnd]];
    v.addMesh({ pos: new Float32Array(P), nrm: new Float32Array(N), col: new Float32Array(C), lit: false });
    v.addMesh({ pos: new Float32Array(pl.flat()), nrm: new Float32Array(Array(6).fill([0, 1, 0]).flat()), col: new Float32Array(Array(6).fill(tp).flat()), lit: false, alpha: true });
    v.addLabel([XL + 0.25, yT, 0.2], "Dust-storm threshold (1.0)", "tick left");
    v.addLines(new Float32Array(L), new Float32Array(LC));
    v.setPicks(picks);
    if (!rib.fitted) { rib.fitted = true; v.fitPoints([[-1.6, 0, 0.6], [XL + 1.6, 0, 0.6], [-1.6, 0, zEnd], [XL + 1.6, 0, zEnd], [0, H + 0.3, zEnd], [XL + 1.6, H + 0.3, zEnd], ...picks.map((q) => q.pos)], 0.03); }
  }

  // =====================================================================
  // 3D horizontal bars: feature importance
  // =====================================================================
  let imp = null;
  function renderImportance3D(host, rows) {
    const app = A();
    if (!imp || imp.host !== host) {
      const v = new View3D(host, { height: 34 * rows.length + 60, az: -0.12, el: 1.0, dist: 13.5, target: [4.2, 0, -(rows.length - 1) / 2], minDist: 5, maxDist: 40, ambient: 0.55, light: [-0.4, 0.85, 0.5], ariaLabel: "3D bar chart of feature importance", hint: "" });
      imp = { host, v, tip: v.ok ? app.makeTip(host) : null };
      if (!v.ok) { noWebGL(host); return false; }
      v.fit([-4.6, 0, -rows.length + 0.4], [9.4, 0.45, 0.6], 0.03);
      v.onHover = (d, x, y) => { if (!d) return imp.tip.hide(); imp.tip.show(x, y, d.label, [{ key: "line", color: "var(--series-prob)", value: d.value.toFixed(3), label: "drop in test ROC AUC" }]); };
    }
    const v = imp.v;
    if (!v.ok) return false;
    v.clear();
    const max = Math.max(...rows.map((r) => r.value), 1e-9), Lx = 8;
    const P = [], N = [], C = [], L = [], LC = [], picks = [];
    const col = rgba("var(--series-prob)"), faint = rgba("var(--grid)", 1);
    rows.forEach((r, k) => {
      const len = Math.max(0.04, (r.value / max) * Lx), z = -k;
      pushBox(P, N, C, len / 2, z, len / 2, 0.3, 0, 0.45, col);
      v.addLabel([-0.25, 0, z], r.label, "tick right");
      v.addLabel([len + 0.2, 0.45, z], r.value.toFixed(3), "tick left");
      picks.push({ pos: [len / 2, 0.45, z], r: 30, data: r });
    });
    pushLine(L, LC, [0, 0, 0.6], [0, 0, -rows.length + 0.4], faint);
    v.addMesh({ pos: new Float32Array(P), nrm: new Float32Array(N), col: new Float32Array(C) });
    v.addLines(new Float32Array(L), new Float32Array(LC));
    v.setPicks(picks);
    return true;
  }

  // =====================================================================
  // 3D intensity profile: month x DOD threshold x % of days (NASA MODIS)
  // =====================================================================
  let prof = null;
  function renderProfile3D(host, city, rows, scale) {
    // scale: { bin(percent) -> 0..5 } ; colours reuse the shared ramp
    const binP = scale && scale.bin ? scale.bin : (pc) => A().bin(pc / 100);
    const app = A();
    if (!prof || prof.host !== host) {
      const v = new View3D(host, { height: 440, az: -0.5, el: 0.75, dist: 15, target: [6, 1.2, -4], minDist: 6, maxDist: 50, ambient: 0.55, light: [-0.4, 0.85, 0.35], ariaLabel: "3D bar chart of NASA MODIS dust-storm frequency by month and intensity" });
      prof = { host, v, tip: v.ok ? app.makeTip(host) : null };
      if (!v.ok) { noWebGL(host); return; }
      v.onHover = (d, x, y) => {
        if (!d) return prof.tip.hide();
        prof.tip.show(x, y, `${d.city} · ${app.MONTHS_LONG[d.mo - 1]}`, [{ key: "dot", color: app.binVar(d.b, true), value: d.f == null ? "no data" : app.pct(d.f / 100, 1), label: `of days with dust optical depth > ${d.t}` }]);
      };
    }
    const v = prof.v;
    if (!v.ok) return;
    v.clear();
    let fmax = 0;
    for (const r of rows) if (r.v) for (const x of r.v) if (x != null) fmax = Math.max(fmax, x);
    const top = Math.max(10, Math.ceil(fmax / 10) * 10), Hs = 4 / top;
    const P = [], N = [], C = [], L = [], LC = [], picks = [];
    const faint = rgba("var(--grid)", 1), axis = rgba("var(--axis)", 1), Zn = rows.length;
    const step = top > 50 ? 20 : 10;
    for (let t = 0; t <= top + 1e-6; t += step) {
      const y = t * Hs;
      pushLine(L, LC, [0, y, -Zn], [12, y, -Zn], t === 0 ? axis : faint);
      pushLine(L, LC, [0, y, 0], [0, y, -Zn], t === 0 ? axis : faint);
      v.addLabel([12.25, y, -Zn], `${t}%`, "tick left");
    }
    for (let i = 0; i <= 12; i++) pushLine(L, LC, [i, 0, 0], [i, 0, -Zn], faint);
    // strongest storms (shortest bars) in front, light dust (tallest) at the back
    rows.slice().reverse().forEach((r, k) => {
      v.addLabel([-0.25, 0, -k - 0.5], `DOD > ${r.t}`, "tick right");
      for (let mo = 1; mo <= 12; mo++) {
        const f = r.v ? r.v[mo - 1] : null, b = binP(f || 0);
        const x = mo - 0.5, z = -k - 0.5, hgt = Math.max(0.03, (f || 0) * Hs);
        pushBox(P, N, C, x, z, 0.36, 0.36, 0, hgt, rgba(app.binVar(b, false)));
        picks.push({ pos: [x, hgt, z], r: 16, data: { city, mo, f, b, t: r.t } });
      }
    });
    app.MONTHS.forEach((m, i) => v.addLabel([i + 0.5, 0, 0.45], m, "tick"));
    v.addLabel([12.25, top * Hs + 0.5, -Zn], "% of days", "axis left");
    v.addMesh({ pos: new Float32Array(P), nrm: new Float32Array(N), col: new Float32Array(C) });
    v.addLines(new Float32Array(L), new Float32Array(LC));
    v.setPicks(picks);
    if (!prof.fitted) { prof.fitted = true; v.fitPoints([[-2.2, 0, 0.6], [13.2, 0, 0.6], [-2.2, 0, -Zn], [13.2, 0, -Zn], [0, 4.5, -Zn], [13.2, 4.5, -Zn], ...picks.map((q) => q.pos)], 0.03); }
  }

  window.Views3D = { Map3D, renderSurface, renderBars3D, renderScatter3D, renderRibbons3D, renderImportance3D, renderProfile3D };
  window.Views3D._debug = () => ({ prof, bars, scat, rib, surf, imp });
})();
