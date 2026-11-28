/* gl3d.js - a small WebGL engine for the dust storm app.
   Orbit camera, lit triangle meshes, lines, point sprites, HTML labels and hover picking.
   No dependencies. Works with WebGL2 or WebGL1 (+OES_element_index_uint). */
(function (root) {
  "use strict";

  // ---------- 4x4 matrices (column-major) ----------
  function mul(a, b) {
    const o = new Float32Array(16);
    for (let c = 0; c < 4; c++)
      for (let r = 0; r < 4; r++) {
        let s = 0;
        for (let k = 0; k < 4; k++) s += a[k * 4 + r] * b[c * 4 + k];
        o[c * 4 + r] = s;
      }
    return o;
  }
  function persp(fovy, asp, n, f) {
    const t = 1 / Math.tan(fovy / 2), o = new Float32Array(16);
    o[0] = t / asp; o[5] = t; o[10] = (f + n) / (n - f); o[11] = -1; o[14] = (2 * f * n) / (n - f);
    return o;
  }
  function lookAt(e, c, u) {
    let zx = e[0] - c[0], zy = e[1] - c[1], zz = e[2] - c[2];
    let l = Math.hypot(zx, zy, zz); zx /= l; zy /= l; zz /= l;
    let xx = u[1] * zz - u[2] * zy, xy = u[2] * zx - u[0] * zz, xz = u[0] * zy - u[1] * zx;
    l = Math.hypot(xx, xy, xz); xx /= l; xy /= l; xz /= l;
    const yx = zy * xz - zz * xy, yy = zz * xx - zx * xz, yz = zx * xy - zy * xx;
    const o = new Float32Array(16);
    o[0] = xx; o[4] = xy; o[8] = xz; o[12] = -(xx * e[0] + xy * e[1] + xz * e[2]);
    o[1] = yx; o[5] = yy; o[9] = yz; o[13] = -(yx * e[0] + yy * e[1] + yz * e[2]);
    o[2] = zx; o[6] = zy; o[10] = zz; o[14] = -(zx * e[0] + zy * e[1] + zz * e[2]);
    o[15] = 1;
    return o;
  }

  // ---------- colours ----------
  function parseColor(str) {
    str = (str || "").trim();
    if (str.startsWith("var(")) str = getComputedStyle(document.documentElement).getPropertyValue(str.slice(4, -1).trim()).trim();
    if (str.startsWith("#")) {
      let h = str.slice(1);
      if (h.length === 3) h = h.split("").map((c) => c + c).join("");
      return [parseInt(h.slice(0, 2), 16) / 255, parseInt(h.slice(2, 4), 16) / 255, parseInt(h.slice(4, 6), 16) / 255];
    }
    const m = str.match(/rgba?\(([^)]+)\)/);
    if (m) { const p = m[1].split(",").map(Number); return [p[0] / 255, p[1] / 255, p[2] / 255]; }
    return [0.5, 0.5, 0.5];
  }

  // ---------- shaders ----------
  const MESH_VS = `
attribute vec3 aPos; attribute vec3 aNrm; attribute vec4 aCol;
uniform mat4 uVP; varying vec3 vN; varying vec4 vC; varying vec3 vP;
void main(){ gl_Position = uVP * vec4(aPos, 1.0); vN = aNrm; vC = aCol; vP = aPos; }`;
  const MESH_FS = `
precision mediump float;
varying vec3 vN; varying vec4 vC; varying vec3 vP;
uniform vec3 uL; uniform float uAmb; uniform vec3 uEye; uniform float uSpec;
void main(){
  vec3 n = normalize(vN);
  float d = max(dot(n, uL), 0.0);
  vec3 c = vC.rgb * (uAmb + (1.0 - uAmb) * d);
  if (uSpec > 0.0) { vec3 v = normalize(uEye - vP); vec3 h = normalize(uL + v); c += uSpec * pow(max(dot(n, h), 0.0), 40.0); }
  gl_FragColor = vec4(c, vC.a);
}`;
  const LINE_VS = `
attribute vec3 aPos; attribute vec4 aCol; uniform mat4 uVP; varying vec4 vC;
void main(){ gl_Position = uVP * vec4(aPos, 1.0); vC = aCol; }`;
  const LINE_FS = `precision mediump float; varying vec4 vC; void main(){ gl_FragColor = vC; }`;
  const PT_VS = `
attribute vec3 aPos; attribute vec4 aCol; attribute float aSize;
uniform mat4 uVP; uniform float uDpr; varying vec4 vC;
void main(){ gl_Position = uVP * vec4(aPos, 1.0); gl_PointSize = aSize * uDpr; vC = aCol; }`;
  const PT_FS = `
precision mediump float; varying vec4 vC; uniform float uSoft; uniform vec4 uRing;
void main(){
  vec2 d = gl_PointCoord - vec2(0.5); float r = length(d);
  if (r > 0.5) discard;
  if (uSoft > 0.5) { float a = pow(1.0 - r * 2.0, 1.6); gl_FragColor = vec4(vC.rgb, vC.a * a); return; }
  float edge = smoothstep(0.5, 0.44, r);
  vec3 col = r > 0.34 ? uRing.rgb : vC.rgb;
  gl_FragColor = vec4(col, vC.a * edge);
}`;

  function compile(gl, vs, fs) {
    const mk = (type, src) => {
      const s = gl.createShader(type);
      gl.shaderSource(s, src); gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s));
      return s;
    };
    const p = gl.createProgram();
    gl.attachShader(p, mk(gl.VERTEX_SHADER, vs));
    gl.attachShader(p, mk(gl.FRAGMENT_SHADER, fs));
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p));
    const loc = { p };
    const na = gl.getProgramParameter(p, gl.ACTIVE_ATTRIBUTES);
    for (let i = 0; i < na; i++) { const a = gl.getActiveAttrib(p, i); loc[a.name] = gl.getAttribLocation(p, a.name); }
    const nu = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS);
    for (let i = 0; i < nu; i++) { const u = gl.getActiveUniform(p, i); loc[u.name] = gl.getUniformLocation(p, u.name); }
    return loc;
  }

  const reduceMotion = () => typeof matchMedia !== "undefined" && matchMedia("(prefers-reduced-motion: reduce)").matches;

  class View3D {
    constructor(host, opt) {
      this.opt = Object.assign({ height: 420, fov: 0.75, az: 0, el: 0.8, dist: 20, target: [0, 0, 0],
        minDist: 2, maxDist: 80, minEl: 0.12, maxEl: 1.5, light: [-0.5, 0.75, -0.45], ambient: 0.5,
        ariaLabel: "3D chart", hint: "Drag to rotate · Shift-drag to pan · Ctrl/⌘ + scroll to zoom" }, opt || {});
      this.host = host;
      host.textContent = "";
      host.classList.add("v3d");
      this.canvas = document.createElement("canvas");
      this.canvas.className = "v3d-canvas";
      this.canvas.style.height = typeof this.opt.height === "number" ? this.opt.height + "px" : this.opt.height;
      this.canvas.setAttribute("tabindex", "0");
      this.canvas.setAttribute("role", "img");
      this.canvas.setAttribute("aria-label", this.opt.ariaLabel);
      host.append(this.canvas);
      this.overlay = document.createElement("div");
      this.overlay.className = "v3d-overlay";
      host.append(this.overlay);
      const ctl = document.createElement("div");
      ctl.className = "v3d-ctl";
      const btn = (t, label, fn) => { const b = document.createElement("button"); b.type = "button"; b.textContent = t; b.title = label; b.setAttribute("aria-label", label); b.addEventListener("click", fn); ctl.append(b); };
      btn("+", "Zoom in", () => this.zoom(0.8));
      btn("−", "Zoom out", () => this.zoom(1.25));
      btn("⟲", "Reset view", () => this.resetView());
      host.append(ctl);
      if (this.opt.hint) { const h = document.createElement("div"); h.className = "v3d-hint"; h.textContent = this.opt.hint; host.append(h); }

      const attrs = { antialias: true, alpha: true, premultipliedAlpha: false };
      let gl = this.canvas.getContext("webgl2", attrs);
      this.gl2 = !!gl;
      if (!gl) { gl = this.canvas.getContext("webgl", attrs) || this.canvas.getContext("experimental-webgl", attrs); }
      this.ok = !!gl;
      if (!gl) return;
      this.gl = gl;
      this.uintOK = this.gl2 || !!gl.getExtension("OES_element_index_uint");
      this.pMesh = compile(gl, MESH_VS, MESH_FS);
      this.pLine = compile(gl, LINE_VS, LINE_FS);
      this.pPt = compile(gl, PT_VS, PT_FS);
      this.meshes = []; this.lines = []; this.points = []; this.labels = []; this.picks = [];
      this.home = { az: this.opt.az, el: this.opt.el, dist: this.opt.dist, target: this.opt.target.slice() };
      this.cam = { az: this.opt.az, el: this.opt.el, dist: this.opt.dist, target: this.opt.target.slice() };
      this.ring = [1, 1, 1, 1];
      this._bind();
      this.ro = new ResizeObserver(() => this.render());
      this.ro.observe(host);
      this.visible = true;
      this.io = new IntersectionObserver((es) => { this.visible = es[0].isIntersecting; if (this.visible && this.anim) this._loop(); });
      this.io.observe(this.canvas);
    }

    // ----- geometry -----
    _buf(data, target) {
      const gl = this.gl, b = gl.createBuffer();
      gl.bindBuffer(target || gl.ARRAY_BUFFER, b);
      gl.bufferData(target || gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
      return b;
    }
    addMesh(m) {
      const gl = this.gl;
      const it = { pos: this._buf(m.pos), nrm: this._buf(m.nrm), col: this._buf(m.col), lit: m.lit !== false, spec: m.spec || 0, alpha: !!m.alpha, group: m.group || "" };
      if (m.idx) {
        const big = m.idx instanceof Uint32Array;
        if (big && !this.uintOK) throw new Error("32-bit indices not supported");
        it.idx = this._buf(m.idx, gl.ELEMENT_ARRAY_BUFFER); it.count = m.idx.length; it.itype = big ? gl.UNSIGNED_INT : gl.UNSIGNED_SHORT;
      } else it.count = m.pos.length / 3;
      this.meshes.push(it);
      this.render();
      return it;
    }
    addLines(pos, col, group) {
      const it = { pos: this._buf(pos), col: this._buf(col), count: pos.length / 3, group: group || "" };
      this.lines.push(it); this.render(); return it;
    }
    addPoints(opt) {
      const gl = this.gl;
      const it = { pos: gl.createBuffer(), col: gl.createBuffer(), size: gl.createBuffer(), count: 0, soft: !!opt.soft, depthWrite: !opt.soft, group: opt.group || "" };
      this.points.push(it);
      this.updatePoints(it, opt.pos, opt.col, opt.size);
      return it;
    }
    updatePoints(it, pos, col, size) {
      const gl = this.gl;
      gl.bindBuffer(gl.ARRAY_BUFFER, it.pos); gl.bufferData(gl.ARRAY_BUFFER, pos, gl.DYNAMIC_DRAW);
      gl.bindBuffer(gl.ARRAY_BUFFER, it.col); gl.bufferData(gl.ARRAY_BUFFER, col, gl.DYNAMIC_DRAW);
      gl.bindBuffer(gl.ARRAY_BUFFER, it.size); gl.bufferData(gl.ARRAY_BUFFER, size, gl.DYNAMIC_DRAW);
      it.count = pos.length / 3;
      this.render();
    }
    addLabel(pos, text, cls, group) {
      const el = document.createElement("div");
      el.className = "v3d-label " + (cls || "");
      el.textContent = text;
      this.overlay.append(el);
      const lb = { pos, el, group: group || "" };
      this.labels.push(lb);
      this.render();
      return lb;
    }
    setPicks(p) { this.picks = p || []; }
    clearGroup(g) {
      const gl = this.gl;
      const keep = (arr, del) => arr.filter((it) => { if (it.group === g) { del(it); return false; } return true; });
      this.meshes = keep(this.meshes, (m) => { gl.deleteBuffer(m.pos); gl.deleteBuffer(m.nrm); gl.deleteBuffer(m.col); if (m.idx) gl.deleteBuffer(m.idx); });
      this.lines = keep(this.lines, (l) => { gl.deleteBuffer(l.pos); gl.deleteBuffer(l.col); });
      this.points = keep(this.points, (p) => { gl.deleteBuffer(p.pos); gl.deleteBuffer(p.col); gl.deleteBuffer(p.size); });
      this.labels = keep(this.labels, (l) => l.el.remove());
      this.render();
    }
    clear() {
      const gl = this.gl;
      for (const m of this.meshes) { gl.deleteBuffer(m.pos); gl.deleteBuffer(m.nrm); gl.deleteBuffer(m.col); if (m.idx) gl.deleteBuffer(m.idx); }
      for (const l of this.lines) { gl.deleteBuffer(l.pos); gl.deleteBuffer(l.col); }
      for (const p of this.points) { gl.deleteBuffer(p.pos); gl.deleteBuffer(p.col); gl.deleteBuffer(p.size); }
      this.meshes = []; this.lines = []; this.points = []; this.picks = [];
      this.labels.forEach((l) => l.el.remove()); this.labels = [];
      this.anim = null;
    }

    // ----- camera -----
    eye() {
      const c = this.cam;
      return [c.target[0] + c.dist * Math.cos(c.el) * Math.sin(c.az), c.target[1] + c.dist * Math.sin(c.el), c.target[2] + c.dist * Math.cos(c.el) * Math.cos(c.az)];
    }
    /* Frame a world-space box: picks the target and the camera distance so every corner is on screen. */
    fit(min, max, pad) { this._fitBox = { min, max, pad: pad == null ? 0.06 : pad }; this.render(); }
    /* Frame an arbitrary set of world points (tighter than a box when content doesn't fill it). */
    fitPoints(points, pad) {
      const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
      for (const p of points) for (let k = 0; k < 3; k++) { min[k] = Math.min(min[k], p[k]); max[k] = Math.max(max[k], p[k]); }
      this._fitBox = { min, max, points, pad: pad == null ? 0.06 : pad };
      this.render();
    }
    _doFit() {
      const { min, max, pad, points } = this._fitBox;
      const W = this.canvas.clientWidth, H = this.canvas.clientHeight;
      if (!W || !H) return false;
      this.cam.target = [(min[0] + max[0]) / 2, (min[1] + max[1]) / 2, (min[2] + max[2]) / 2];
      let corners = points;
      if (!corners) { corners = []; for (const x of [min[0], max[0]]) for (const y of [min[1], max[1]]) for (const z of [min[2], max[2]]) corners.push([x, y, z]); }
      const search = () => {
        let lo = 0.3, hi = 400;
        for (let it = 0; it < 40; it++) {
          const mid = (lo + hi) / 2;
          this.cam.dist = mid;
          const vp = this._vp();
          const ok = corners.every((c) => { const p = this.project(c, vp); return p && p.x >= pad * W && p.x <= (1 - pad) * W && p.y >= pad * H && p.y <= (1 - pad) * H; });
          if (ok) hi = mid; else lo = mid;
        }
        this.cam.dist = hi;
        return hi;
      };
      let hi = search();
      // perspective makes the box project off-centre: slide the target to centre it, then fit again
      for (let pass = 0; pass < 4; pass++) {
        const vp = this._vp();
        let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
        for (const c of corners) { const p = this.project(c, vp); if (!p) continue; x0 = Math.min(x0, p.x); x1 = Math.max(x1, p.x); y0 = Math.min(y0, p.y); y1 = Math.max(y1, p.y); }
        const dx = (x0 + x1) / 2 - W / 2, dy = (y0 + y1) / 2 - H / 2;
        if (Math.abs(dx) < 2 && Math.abs(dy) < 2) break;
        const k = (2 * this.cam.dist * Math.tan(this.opt.fov / 2)) / H;
        const az = this.cam.az, el = this.cam.el;
        const r = [Math.cos(az), 0, -Math.sin(az)], u = [-Math.sin(el) * Math.sin(az), Math.cos(el), -Math.sin(el) * Math.cos(az)];
        for (let q = 0; q < 3; q++) this.cam.target[q] += (r[q] * dx - u[q] * dy) * k * 0.9;
        hi = search();
      }
      this.opt.maxDist = Math.max(this.opt.maxDist, hi * 2.5);
      this.opt.minDist = Math.min(this.opt.minDist, hi * 0.25);
      this.home = { az: this.cam.az, el: this.cam.el, dist: hi, target: this.cam.target.slice() };
      this._fitBox = null;
      return true;
    }
    zoom(f) { this.cam.dist = Math.min(this.opt.maxDist, Math.max(this.opt.minDist, this.cam.dist * f)); this.render(); }
    resetView() { this.cam = { az: this.home.az, el: this.home.el, dist: this.home.dist, target: this.home.target.slice() }; this.render(); }
    _vp() {
      const w = this.canvas.clientWidth || 1, h = this.canvas.clientHeight || 1;
      const e = this.eye();
      const proj = persp(this.opt.fov, w / h, Math.max(0.05, this.cam.dist / 200), this.cam.dist * 8 + 50);
      return mul(proj, lookAt(e, this.cam.target, [0, 1, 0]));
    }
    project(p, vp) {
      vp = vp || this.vp || this._vp();
      const x = vp[0] * p[0] + vp[4] * p[1] + vp[8] * p[2] + vp[12];
      const y = vp[1] * p[0] + vp[5] * p[1] + vp[9] * p[2] + vp[13];
      const w = vp[3] * p[0] + vp[7] * p[1] + vp[11] * p[2] + vp[15];
      if (w <= 0.0001) return null;
      const W = this.canvas.clientWidth, H = this.canvas.clientHeight;
      return { x: ((x / w) * 0.5 + 0.5) * W, y: (1 - ((y / w) * 0.5 + 0.5)) * H, w };
    }

    // ----- interaction -----
    _bind() {
      const cv = this.canvas;
      const pts = new Map();
      let drag = null, moved = 0, pinch = null;
      cv.addEventListener("pointerdown", (e) => {
        cv.setPointerCapture(e.pointerId);
        pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
        drag = { x: e.clientX, y: e.clientY, pan: e.shiftKey || e.button === 2 };
        moved = 0;
        if (pts.size === 2) { const [a, b] = [...pts.values()]; pinch = { d: Math.hypot(a.x - b.x, a.y - b.y), dist: this.cam.dist }; }
      });
      cv.addEventListener("pointermove", (e) => {
        if (pts.has(e.pointerId)) pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
        if (pinch && pts.size === 2) {
          const [a, b] = [...pts.values()];
          const d = Math.hypot(a.x - b.x, a.y - b.y);
          this.cam.dist = Math.min(this.opt.maxDist, Math.max(this.opt.minDist, (pinch.dist * pinch.d) / Math.max(d, 1)));
          moved = 99; this.render(); return;
        }
        if (drag) {
          const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
          moved += Math.abs(dx) + Math.abs(dy);
          drag.x = e.clientX; drag.y = e.clientY;
          if (drag.pan) {
            const s = this.cam.dist * 0.0018, c = Math.cos(this.cam.az), sn = Math.sin(this.cam.az);
            this.cam.target[0] -= (dx * c - dy * sn) * s;
            this.cam.target[2] -= (-dx * sn - dy * c) * s;
          } else {
            this.cam.az -= dx * 0.008;
            this.cam.el = Math.min(this.opt.maxEl, Math.max(this.opt.minEl, this.cam.el + dy * 0.006));
          }
          if (this.onHover) this.onHover(null);
          this.render();
          return;
        }
        this._hover(e);
      });
      const up = (e) => {
        pts.delete(e.pointerId);
        if (pts.size < 2) pinch = null;
        if (drag && moved < 5 && this.onClick) { const it = this._pick(e); if (it) this.onClick(it.data); }
        if (!pts.size) drag = null;
      };
      cv.addEventListener("pointerup", up);
      cv.addEventListener("pointercancel", up);
      cv.addEventListener("pointerleave", () => { if (!drag && this.onHover) this.onHover(null); });
      cv.addEventListener("contextmenu", (e) => e.preventDefault());
      cv.addEventListener("wheel", (e) => {
        if (!(e.ctrlKey || e.metaKey || document.activeElement === cv)) return;
        e.preventDefault();
        this.zoom(Math.exp(e.deltaY * 0.0012));
      }, { passive: false });
      cv.addEventListener("keydown", (e) => {
        const k = e.key;
        if (k === "ArrowLeft") this.cam.az += 0.08;
        else if (k === "ArrowRight") this.cam.az -= 0.08;
        else if (k === "ArrowUp") this.cam.el = Math.min(this.opt.maxEl, this.cam.el + 0.06);
        else if (k === "ArrowDown") this.cam.el = Math.max(this.opt.minEl, this.cam.el - 0.06);
        else if (k === "+" || k === "=") return this.zoom(0.85);
        else if (k === "-") return this.zoom(1.18);
        else return;
        e.preventDefault(); this.render();
      });
    }
    _pick(e) {
      if (!this.picks.length) return null;
      const r = this.canvas.getBoundingClientRect();
      const mx = e.clientX - r.left, my = e.clientY - r.top;
      const vp = this.vp || this._vp();
      let best = null, bd = Infinity;
      for (const p of this.picks) {
        const s = this.project(p.pos, vp);
        if (!s) continue;
        const d = Math.hypot(s.x - mx, s.y - my);
        if (d <= (p.r || 16) && d < bd) { bd = d; best = { data: p.data, x: s.x, y: s.y }; }
      }
      return best;
    }
    _hover(e) {
      if (!this.onHover) return;
      const it = this._pick(e);
      this.canvas.style.cursor = it ? "pointer" : "grab";
      if (it) this.onHover(it.data, it.x, it.y); else this.onHover(null);
    }

    // ----- animation -----
    setAnimation(fn) {
      this.anim = fn;
      if (fn) this._loop();
    }
    _loop() {
      if (this._raf || !this.anim) return;
      const step = (t) => {
        this._raf = null;
        if (!this.anim || !this.visible || document.hidden) return;
        if (!reduceMotion()) this.anim(t);
        this._draw();
        if (!reduceMotion()) this._raf = requestAnimationFrame(step);
      };
      this._raf = requestAnimationFrame(step);
    }

    // ----- rendering -----
    render() {
      if (!this.ok || this._pending) return;
      this._pending = requestAnimationFrame(() => { this._pending = null; this._draw(); });
    }
    _draw() {
      const gl = this.gl, cv = this.canvas;
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const W = Math.round(cv.clientWidth * dpr), H = Math.round(cv.clientHeight * dpr);
      if (!W || !H) return;
      if (cv.width !== W || cv.height !== H) { cv.width = W; cv.height = H; }
      if (this._fitBox) this._doFit();
      gl.viewport(0, 0, W, H);
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
      gl.enable(gl.DEPTH_TEST);
      gl.depthFunc(gl.LEQUAL);
      const vp = (this.vp = this._vp());
      const eye = this.eye();
      const L = this.opt.light, ll = Math.hypot(L[0], L[1], L[2]);

      const bindAttr = (loc, buf, size) => {
        if (loc === undefined || loc < 0) return;
        gl.bindBuffer(gl.ARRAY_BUFFER, buf);
        gl.enableVertexAttribArray(loc);
        gl.vertexAttribPointer(loc, size, gl.FLOAT, false, 0, 0);
      };
      const off = () => { for (let i = 0; i < 8; i++) gl.disableVertexAttribArray(i); };
      off();

      // meshes: opaque first, then translucent
      const pm = this.pMesh;
      gl.useProgram(pm.p);
      gl.uniformMatrix4fv(pm.uVP, false, vp);
      gl.uniform3f(pm.uL, L[0] / ll, L[1] / ll, L[2] / ll);
      gl.uniform3f(pm.uEye, eye[0], eye[1], eye[2]);
      const drawMesh = (m) => {
        gl.uniform1f(pm.uAmb, m.lit ? this.opt.ambient : 1.0);
        gl.uniform1f(pm.uSpec, m.spec);
        bindAttr(pm.aPos, m.pos, 3); bindAttr(pm.aNrm, m.nrm, 3); bindAttr(pm.aCol, m.col, 4);
        if (m.idx) { gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, m.idx); gl.drawElements(gl.TRIANGLES, m.count, m.itype, 0); }
        else gl.drawArrays(gl.TRIANGLES, 0, m.count);
      };
      gl.disable(gl.BLEND);
      gl.depthMask(true);
      this.meshes.filter((m) => !m.alpha).forEach(drawMesh);
      off();

      // lines
      gl.enable(gl.BLEND);
      // keep destination alpha at 1 so translucent marks don't punch holes in the canvas
      gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
      const pl = this.pLine;
      if (this.lines.length) {
        off();
        gl.useProgram(pl.p);
        gl.uniformMatrix4fv(pl.uVP, false, vp);
        for (const l of this.lines) { bindAttr(pl.aPos, l.pos, 3); bindAttr(pl.aCol, l.col, 4); gl.drawArrays(gl.LINES, 0, l.count); }
      }
      // translucent meshes
      const tr = this.meshes.filter((m) => m.alpha);
      if (tr.length) {
        off();
        gl.useProgram(pm.p);
        gl.depthMask(false);
        tr.forEach(drawMesh);
        gl.depthMask(true);
        off();
      }
      // points
      if (this.points.length) {
        const pp = this.pPt;
        off();
        gl.useProgram(pp.p);
        gl.uniformMatrix4fv(pp.uVP, false, vp);
        gl.uniform1f(pp.uDpr, dpr);
        gl.uniform4f(pp.uRing, this.ring[0], this.ring[1], this.ring[2], 1);
        for (const p of this.points) {
          if (!p.count) continue;
          gl.uniform1f(pp.uSoft, p.soft ? 1 : 0);
          gl.depthMask(p.depthWrite);
          bindAttr(pp.aPos, p.pos, 3); bindAttr(pp.aCol, p.col, 4); bindAttr(pp.aSize, p.size, 1);
          gl.drawArrays(gl.POINTS, 0, p.count);
        }
        gl.depthMask(true);
        off();
      }

      // labels
      for (const lb of this.labels) {
        const s = this.project(lb.pos, vp);
        if (!s || s.x < -40 || s.y < -20 || s.x > cv.clientWidth + 40 || s.y > cv.clientHeight + 20) { lb.el.style.display = "none"; continue; }
        lb.el.style.display = "";
        lb.el.style.transform = `translate(${s.x.toFixed(1)}px, ${s.y.toFixed(1)}px)`;
      }
    }
  }

  // ---------- geometry helpers ----------
  /* Box (bar) from (x,z) footprint with given half-sizes, y from y0 to y1. Pushes into arrays. */
  function pushBox(P, N, C, x, z, hx, hz, y0, y1, rgba) {
    const v = [
      [[x - hx, y0, z + hz], [x + hx, y0, z + hz], [x + hx, y1, z + hz], [x - hx, y1, z + hz], [0, 0, 1]],
      [[x + hx, y0, z - hz], [x - hx, y0, z - hz], [x - hx, y1, z - hz], [x + hx, y1, z - hz], [0, 0, -1]],
      [[x + hx, y0, z + hz], [x + hx, y0, z - hz], [x + hx, y1, z - hz], [x + hx, y1, z + hz], [1, 0, 0]],
      [[x - hx, y0, z - hz], [x - hx, y0, z + hz], [x - hx, y1, z + hz], [x - hx, y1, z - hz], [-1, 0, 0]],
      [[x - hx, y1, z + hz], [x + hx, y1, z + hz], [x + hx, y1, z - hz], [x - hx, y1, z - hz], [0, 1, 0]],
    ];
    for (const [a, b, c, d, n] of v) for (const p of [a, b, c, a, c, d]) { P.push(p[0], p[1], p[2]); N.push(n[0], n[1], n[2]); C.push(rgba[0], rgba[1], rgba[2], rgba[3]); }
  }
  /* Vertical prism (column) with `sides` faces. */
  function pushPrism(P, N, C, x, z, r, y0, y1, sides, rgba) {
    for (let i = 0; i < sides; i++) {
      const a0 = (i / sides) * Math.PI * 2, a1 = ((i + 1) / sides) * Math.PI * 2, am = (a0 + a1) / 2;
      const x0 = x + r * Math.cos(a0), z0 = z + r * Math.sin(a0), x1 = x + r * Math.cos(a1), z1 = z + r * Math.sin(a1);
      const n = [Math.cos(am), 0, Math.sin(am)];
      for (const p of [[x0, y0, z0], [x1, y0, z1], [x1, y1, z1], [x0, y0, z0], [x1, y1, z1], [x0, y1, z0]]) { P.push(...p); N.push(...n); C.push(...rgba); }
      for (const p of [[x, y1, z], [x1, y1, z1], [x0, y1, z0]]) { P.push(...p); N.push(0, 1, 0); C.push(...rgba); }
    }
  }
  function pushLine(L, LC, a, b, rgba) { L.push(a[0], a[1], a[2], b[0], b[1], b[2]); LC.push(...rgba, ...rgba); }

  root.GL3D = { View3D, parseColor, pushBox, pushPrism, pushLine };
})(typeof self !== "undefined" ? self : this);
