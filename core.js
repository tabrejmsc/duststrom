/* Dust storm predictor - model, feature engineering and NASA POWER parsing.
   Pure functions, no DOM. Mirrors scripts/common.py and scripts/train_model.py. */
(function (root) {
  "use strict";

  const sigmoid = (z) => 1 / (1 + Math.exp(-z));

  // ---- models ---------------------------------------------------------------
  function predictGB(m, x) {
    let raw = m.init;
    for (const tr of m.trees) {
      let n = 0;
      while (tr.l[n] !== -1) {
        // sklearn trees compare float32 inputs against float64 thresholds
        n = Math.fround(x[tr.f[n]]) <= tr.t[n] ? tr.l[n] : tr.r[n];
      }
      raw += m.lr * tr.v[n];
    }
    return sigmoid(raw);
  }

  function predictLR(m, x) {
    let z = m.intercept;
    for (let i = 0; i < x.length; i++) z += m.coef[i] * ((x[i] - m.mean[i]) / (m.scale[i] || 1));
    return sigmoid(z);
  }

  function predict(m, x) {
    return m.type === "gradient_boosting" ? predictGB(m, x) : predictLR(m, x);
  }

  // ---- features -------------------------------------------------------------
  function dayOfYear(dateStr) {
    const d = new Date(dateStr + "T00:00:00Z");
    const start = Date.UTC(d.getUTCFullYear(), 0, 1);
    return Math.floor((d - start) / 86400000) + 1;
  }

  /* inputs: {WS10M_MAX, WS10M, WS10M_MAX_LAG1, WD10M, T2M_MAX, RH2M, PS_CHG,
              PRECIP_3D, GWETTOP, date, lat, lon} -> vector in `features` order */
  function featureVector(inp, features) {
    const doy = inp.doy != null ? inp.doy : dayOfYear(inp.date);
    const f = {
      WS10M_MAX: inp.WS10M_MAX,
      WS10M: inp.WS10M,
      WS10M_MAX_LAG1: inp.WS10M_MAX_LAG1,
      WD_NW: Math.cos(((inp.WD10M - 315) * Math.PI) / 180),
      T2M_MAX: inp.T2M_MAX,
      RH2M: inp.RH2M,
      PS_CHG: inp.PS_CHG,
      PRECIP_3D: inp.PRECIP_3D,
      GWETTOP: inp.GWETTOP,
      AOD_LAG1: inp.AOD_LAG1,
      DOY_SIN: Math.sin((2 * Math.PI * doy) / 365.25),
      DOY_COS: Math.cos((2 * Math.PI * doy) / 365.25),
      LAT: inp.lat,
      LON: inp.lon,
    };
    return features.map((k) => f[k]);
  }

  /* rows: [{DATE:'YYYY-MM-DD', LOCATION, LAT, LON, <POWER params>}]
     Adds the same engineered columns as common.add_features(). */
  function engineer(rows, aodThreshold) {
    const groups = new Map();
    for (const r of rows) {
      const key = r.LOCATION || `${r.LAT},${r.LON}`;
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(r);
    }
    const out = [];
    for (const [key, g] of groups) {
      g.sort((a, b) => (a.DATE < b.DATE ? -1 : a.DATE > b.DATE ? 1 : 0));
      for (let i = 0; i < g.length; i++) {
        const r = Object.assign({}, g[i]);
        r.LOCATION = r.LOCATION || key;
        const precip = (j) => {
          const v = g[j].PRECTOTCORR != null ? g[j].PRECTOTCORR : g[j].PRECTOT;
          return v == null ? NaN : v;
        };
        r.WS10M_MAX_LAG1 = i > 0 ? g[i - 1].WS10M_MAX : NaN;
        r.PS_CHG = i > 0 ? g[i].PS - g[i - 1].PS : NaN;
        r.AOD_LAG1 = i > 0 && g[i - 1].AOD_55 != null ? g[i - 1].AOD_55 : NaN;
        let s = 0;
        for (let j = Math.max(0, i - 2); j <= i; j++) s += precip(j);
        r.PRECIP_3D = s;
        if (r.AOD_55 != null && !Number.isNaN(r.AOD_55)) r.DUST_STORM = r.AOD_55 >= aodThreshold ? 1 : 0;
        out.push(r);
      }
    }
    return out;
  }

  function rowToInputs(r) {
    return {
      WS10M_MAX: r.WS10M_MAX, WS10M: r.WS10M, WS10M_MAX_LAG1: r.WS10M_MAX_LAG1, WD10M: r.WD10M,
      T2M_MAX: r.T2M_MAX, RH2M: r.RH2M, PS_CHG: r.PS_CHG, PRECIP_3D: r.PRECIP_3D, GWETTOP: r.GWETTOP,
      AOD_LAG1: r.AOD_LAG1, date: r.DATE, lat: r.LAT, lon: r.LON,
    };
  }

  const REQUIRED = ["WS10M_MAX", "WS10M", "WD10M", "T2M_MAX", "RH2M", "PS", "GWETTOP"];

  // ---- NASA POWER file parsing ---------------------------------------------
  const num = (v) => {
    if (v === undefined || v === null || v === "") return NaN;
    const x = Number(v);
    return x <= -998 ? NaN : x; // POWER fill value is -999
  };
  const pad = (n) => String(n).padStart(2, "0");

  function splitCSVLine(line) {
    const out = [];
    let cur = "", q = false;
    for (let i = 0; i < line.length; i++) {
      const c = line[i];
      if (q) {
        if (c === '"' && line[i + 1] === '"') { cur += '"'; i++; }
        else if (c === '"') q = false;
        else cur += c;
      } else if (c === '"') q = true;
      else if (c === ",") { out.push(cur); cur = ""; }
      else cur += c;
    }
    out.push(cur);
    return out.map((s) => s.trim());
  }

  function parsePowerJSON(obj, name) {
    const par = obj.properties && obj.properties.parameter;
    if (!par) throw new Error("JSON has no properties.parameter block - is it a NASA POWER daily point file?");
    const coords = (obj.geometry && obj.geometry.coordinates) || [NaN, NaN];
    const lon = Number(coords[0]), lat = Number(coords[1]);
    const params = Object.keys(par);
    const dates = Object.keys(par[params[0]]).sort();
    const rows = dates.map((d) => {
      const r = { DATE: `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6, 8)}`, LAT: lat, LON: lon, LOCATION: name };
      for (const p of params) r[p] = num(par[p][d]);
      return r;
    });
    return { rows, params, lat, lon, format: "NASA POWER JSON" };
  }

  function parsePowerCSV(text, name) {
    let lines = text.split(/\r?\n/);
    let lat = NaN, lon = NaN, format = "CSV";
    const endIdx = lines.findIndex((l) => /-END HEADER-/i.test(l));
    if (endIdx >= 0) {
      const head = lines.slice(0, endIdx).join("\n");
      const m = head.match(/Latitude\s+(-?[\d.]+)\s+Longitude\s+(-?[\d.]+)/i);
      if (m) { lat = Number(m[1]); lon = Number(m[2]); }
      lines = lines.slice(endIdx + 1);
      format = "NASA POWER CSV";
    }
    lines = lines.filter((l) => l.trim().length);
    if (!lines.length) throw new Error("No data rows found.");
    const cols = splitCSVLine(lines[0]).map((c) => c.toUpperCase());
    const idx = (c) => cols.indexOf(c);
    const iDate = idx("DATE"), iY = idx("YEAR"), iMo = idx("MO"), iDy = idx("DY"), iDoy = idx("DOY");
    const iLat = idx("LAT"), iLon = idx("LON"), iLoc = idx("LOCATION");
    const skip = new Set(["DATE", "YEAR", "MO", "DY", "DOY", "LAT", "LON", "LOCATION", "REGION"]);
    const params = cols.filter((c) => !skip.has(c));
    const rows = [];
    for (let k = 1; k < lines.length; k++) {
      const v = splitCSVLine(lines[k]);
      let date;
      if (iDate >= 0) date = v[iDate].slice(0, 10).replace(/^(\d{4})(\d{2})(\d{2})$/, "$1-$2-$3");
      else if (iY >= 0 && iMo >= 0 && iDy >= 0) date = `${v[iY]}-${pad(v[iMo])}-${pad(v[iDy])}`;
      else if (iY >= 0 && iDoy >= 0) {
        const d = new Date(Date.UTC(Number(v[iY]), 0, Number(v[iDoy])));
        date = d.toISOString().slice(0, 10);
      } else throw new Error("Could not find date columns (DATE, or YEAR+MO+DY, or YEAR+DOY).");
      const r = {
        DATE: date,
        LAT: iLat >= 0 ? Number(v[iLat]) : lat,
        LON: iLon >= 0 ? Number(v[iLon]) : lon,
        LOCATION: iLoc >= 0 ? v[iLoc] : name,
      };
      params.forEach((p) => { r[p] = num(v[idx(p)]); });
      rows.push(r);
    }
    return { rows, params, lat, lon, format };
  }

  function parsePowerFile(text, filename) {
    const name = (filename || "Upload").replace(/\.(csv|json|txt)$/i, "");
    const t = text.trim();
    if (t.startsWith("{")) return parsePowerJSON(JSON.parse(t), name);
    return parsePowerCSV(text, name);
  }

  // ---- metrics & training ---------------------------------------------------
  function auc(y, p) {
    const idx = p.map((v, i) => i).sort((a, b) => p[a] - p[b]);
    let rank = 1, sumPos = 0, nPos = 0;
    for (let i = 0; i < idx.length; ) {
      let j = i;
      while (j + 1 < idx.length && p[idx[j + 1]] === p[idx[i]]) j++;
      const r = (rank + rank + (j - i)) / 2;
      for (let k = i; k <= j; k++) if (y[idx[k]] === 1) { sumPos += r; nPos++; }
      rank += j - i + 1;
      i = j + 1;
    }
    const nNeg = y.length - nPos;
    if (!nPos || !nNeg) return NaN;
    return (sumPos - (nPos * (nPos + 1)) / 2) / (nPos * nNeg);
  }

  function metricsAt(y, p, thr) {
    let tp = 0, fp = 0, fn = 0, tn = 0;
    for (let i = 0; i < y.length; i++) {
      const h = p[i] >= thr ? 1 : 0;
      if (h && y[i]) tp++; else if (h) fp++; else if (y[i]) fn++; else tn++;
    }
    const precision = tp + fp ? tp / (tp + fp) : 0;
    const recall = tp + fn ? tp / (tp + fn) : 0;
    const f1 = precision + recall ? (2 * precision * recall) / (precision + recall) : 0;
    return { tp, fp, fn, tn, precision, recall, f1, accuracy: (tp + tn) / y.length, n: y.length, positives: tp + fn };
  }

  function bestThreshold(y, p) {
    let best = 0.5, bf = -1;
    for (let t = 0.05; t <= 0.9001; t += 0.01) {
      const f = metricsAt(y, p, t).f1;
      if (f > bf) { bf = f; best = t; }
    }
    return Math.round(best * 100) / 100;
  }

  /* L2-regularised logistic regression, full-batch gradient descent with Adam. */
  function trainLogistic(X, y, opts) {
    const o = Object.assign({ iters: 600, lr: 0.05, l2: 1e-3 }, opts || {});
    const n = X.length, d = X[0].length;
    const mean = new Array(d).fill(0), scale = new Array(d).fill(0);
    for (const x of X) for (let j = 0; j < d; j++) mean[j] += x[j] / n;
    for (const x of X) for (let j = 0; j < d; j++) scale[j] += (x[j] - mean[j]) ** 2 / n;
    for (let j = 0; j < d; j++) scale[j] = Math.sqrt(scale[j]) || 1;
    const Z = X.map((x) => x.map((v, j) => (v - mean[j]) / scale[j]));
    const w = new Array(d).fill(0);
    let b = 0;
    const mw = new Array(d).fill(0), vw = new Array(d).fill(0);
    let mb = 0, vb = 0;
    const b1 = 0.9, b2 = 0.999, eps = 1e-8;
    for (let it = 1; it <= o.iters; it++) {
      const gw = new Array(d).fill(0);
      let gb = 0;
      for (let i = 0; i < n; i++) {
        let z = b;
        for (let j = 0; j < d; j++) z += w[j] * Z[i][j];
        const e = sigmoid(z) - y[i];
        gb += e / n;
        for (let j = 0; j < d; j++) gw[j] += (e * Z[i][j]) / n;
      }
      for (let j = 0; j < d; j++) {
        const g = gw[j] + o.l2 * w[j];
        mw[j] = b1 * mw[j] + (1 - b1) * g;
        vw[j] = b2 * vw[j] + (1 - b2) * g * g;
        w[j] -= (o.lr * (mw[j] / (1 - b1 ** it))) / (Math.sqrt(vw[j] / (1 - b2 ** it)) + eps);
      }
      mb = b1 * mb + (1 - b1) * gb;
      vb = b2 * vb + (1 - b2) * gb * gb;
      b -= (o.lr * (mb / (1 - b1 ** it))) / (Math.sqrt(vb / (1 - b2 ** it)) + eps);
    }
    return { type: "logistic", mean, scale, coef: w, intercept: b };
  }

  // ---- NASA MODIS dust-storm frequency (MYDFDS_CLM_GLB_L3) ----------------
  /* 12 monthly % values for a city, threshold ('1', '0.5', ...) and quality flag (1 or 3); null when missing. */
  function fdsCity(fds, city, thr, flag) {
    const c = fds && fds.cities && fds.cities[city];
    const row = c && c["flag" + flag] && c["flag" + flag][thr];
    return row || null;
  }
  const _gridCache = new Map();
  /* Regional grid accessor: value(month 1-12, lon, lat) -> % (bilinear, NaN where no data). */
  function fdsGrid(fds, thr) {
    const g = fds && fds.grid;
    if (!g || !g.data || !g.data[thr]) return null;
    const key = (fds.created || "") + thr;
    if (_gridCache.has(key)) return _gridCache.get(key);
    const bin = typeof atob === "function" ? atob(g.data[thr]) : Buffer.from(g.data[thr], "base64").toString("binary");
    const q = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) q[i] = bin.charCodeAt(i);
    const nx = g.nx, ny = g.ny, per = nx * ny;
    const at = (m, i, j) => { const v = q[(m - 1) * per + j * nx + i]; return v === g.fill ? NaN : v * g.scale; };
    const acc = {
      nx, ny, lat0: g.lat0, lon0: g.lon0, step: g.step, flag: g.flag,
      value(month, lon, lat) {
        const fx = (lon - g.lon0) / g.step, fy = (lat - g.lat0) / g.step;
        if (fx < -0.5 || fy < -0.5 || fx > nx - 0.5 || fy > ny - 0.5) return NaN;
        const x0 = Math.max(0, Math.min(nx - 1, Math.floor(fx))), y0 = Math.max(0, Math.min(ny - 1, Math.floor(fy)));
        const x1 = Math.min(nx - 1, x0 + 1), y1 = Math.min(ny - 1, y0 + 1);
        const tx = Math.max(0, Math.min(1, fx - x0)), ty = Math.max(0, Math.min(1, fy - y0));
        let s = 0, w = 0;
        for (const [i, j, wt] of [[x0, y0, (1 - tx) * (1 - ty)], [x1, y0, tx * (1 - ty)], [x0, y1, (1 - tx) * ty], [x1, y1, tx * ty]]) {
          const v = at(month, i, j);
          if (!Number.isNaN(v) && wt > 0) { s += v * wt; w += wt; }
        }
        return w > 0 ? s / w : NaN;
      },
    };
    _gridCache.set(key, acc);
    return acc;
  }
  /* Re-base a probability from the training base rate to a new one (prior-shift correction):
     logit(p') = logit(p) + logit(bNew) - logit(bTrain). */
  function priorShift(p, bNew, bTrain) {
    const c = (x, lo) => Math.min(1 - lo, Math.max(lo, x));
    const logit = (x) => Math.log(x / (1 - x));
    return sigmoid(logit(c(p, 1e-6)) + logit(c(bNew, 1e-3)) - logit(c(bTrain, 1e-3)));
  }
  /* Smooth a sample frequency f measured over n days (Laplace / add-half) so 0% months don't explode the shift. */
  const smoothRate = (f, n) => (f * n + 0.5) / (n + 1);

  const RISK_LEVELS = [
    { key: "low", label: "Low", min: 0 },
    { key: "moderate", label: "Moderate", min: 0.2 },
    { key: "high", label: "High", min: 0.4 },
    { key: "severe", label: "Severe", min: 0.65 },
  ];
  function riskLevel(p) {
    let r = RISK_LEVELS[0];
    for (const lv of RISK_LEVELS) if (p >= lv.min) r = lv;
    return r;
  }

  const api = {
    predict, predictGB, predictLR, featureVector, engineer, rowToInputs, parsePowerFile,
    auc, metricsAt, bestThreshold, trainLogistic, riskLevel, RISK_LEVELS, REQUIRED, dayOfYear,
    fdsCity, fdsGrid, priorShift, smoothRate,
  };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.DustCore = api;
})(typeof self !== "undefined" ? self : this);
