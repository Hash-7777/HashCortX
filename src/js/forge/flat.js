// ==============================================================
// The 3D view, drawn without the graphics chip
//
// Some computers hand out a 3D context that cannot draw: a virtual machine, a
// remote desktop, a graphics driver that has stopped. 3D Forge then refused to
// open, or opened on an empty view while the part was there to measure and
// save. Here the same scene is drawn by the processor into an ordinary
// canvas, so the part is seen, turned, picked and changed as anywhere else.
//
// open() is asked for the view's renderer. Where the chip really draws, it is
// three's own and nothing here is used again. "Really" is one cleared pixel
// read back: a context can be handed out, report no error and draw nothing.
//
// The renderer below has the part of WebGLRenderer the mode uses. It fills
// triangles against a depth buffer, so parts that go through each other meet
// where they should, and lights them with the scene's own lights. It has no
// shadows and no reflections. The part itself, its sizes and its files do not
// come from the picture and are the same.
//
// Loaded before the modes and published as window.HCForgeFlat.
// Checked by scripts/checks/forge-flat.mjs.
// ==============================================================

(function () {
  'use strict';

  /** Drawn at up to twice the view's size, which smooths the edges, and at no more than this many pixels. */
  const MOST_PIXELS = 1400000;
  /** Stands in for the light the room's reflections add, by colour, so a white part is as white here. */
  const ROOM = [1.56, 1.78, 2.16];
  const NEAR = 0.05;
  /** A hair outside a triangle still counts as in it, or the seam between two shows the background through. */
  const EDGE = -1e-6;

  // From light to the screen's own scale, looked up: once a pixel is too often to work out.
  const STEPS = 2047;
  const toScreen = new Uint8Array(STEPS + 1);
  for (let i = 0; i <= STEPS; i++) {
    const v = i / STEPS;
    toScreen[i] = Math.round(255 * (v <= 0.0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - 0.055));
  }
  const screen = (v) => toScreen[v <= 0 ? 0 : v >= 1 ? STEPS : (v * STEPS) | 0];

  /** What a picture on a surface is made of, read once. */
  const pictures = new WeakMap();
  function pictureOf(image) {
    const w = image && (image.naturalWidth || image.width), h = image && (image.naturalHeight || image.height);
    if (!w || !h || image.complete === false) return null;
    if (!pictures.has(image)) {
      let got = null;
      try {
        const c = document.createElement('canvas');
        c.width = Math.min(w, 1024); c.height = Math.max(1, Math.round(h * (c.width / w)));
        const g = c.getContext('2d');
        g.drawImage(image, 0, 0, c.width, c.height);
        got = { w: c.width, h: c.height, data: g.getImageData(0, 0, c.width, c.height).data };
      } catch { /* a picture that may not be read is left out */ }
      pictures.set(image, got);
    }
    return pictures.get(image);
  }

  function renderer(THREE) {
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d', { alpha: false });
    let W = 0, H = 0, thick = 1, image = null, pix = null, depth = null;
    const mvp = new THREE.Matrix4(), look = new THREE.Matrix4(), turn = new THREE.Matrix3(), at = new THREE.Vector3(), to = new THREE.Vector3();

    function setSize(w, h) {
      const k = Math.max(0.7, Math.min(2, Math.sqrt(MOST_PIXELS / Math.max(1, w * h))));
      canvas.width = W = Math.max(1, Math.round(w * k));
      canvas.height = H = Math.max(1, Math.round(h * k));
      thick = k > 1.25 ? 2 : 1;
      image = ctx.createImageData(W, H);
      pix = image.data;
      depth = new Float32Array(W * H);
    }

    // ── the lights ──────────────────────────────────────────────
    let suns = [], fill = [0, 0, 0], sky = null;
    function readLights(all) {
      suns = []; fill = [...ROOM]; sky = null;
      for (const l of all) {
        const c = [l.color.r * l.intensity, l.color.g * l.intensity, l.color.b * l.intensity];
        if (l.isDirectionalLight) {
          at.setFromMatrixPosition(l.matrixWorld).sub(to.setFromMatrixPosition(l.target.matrixWorld)).normalize();
          suns.push({ x: at.x, y: at.y, z: at.z, c });
        } else if (l.isAmbientLight) fill = fill.map((v, i) => v + c[i]);
        else if (l.isHemisphereLight) sky = { up: c, down: [l.groundColor.r * l.intensity, l.groundColor.g * l.intensity, l.groundColor.b * l.intensity] };
      }
    }
    const lit = [0, 0, 0];
    function light(x, y, z) {
      const up = 0.5 + 0.5 * y;
      for (let i = 0; i < 3; i++) lit[i] = fill[i] + (sky ? sky.up[i] * up + sky.down[i] * (1 - up) : 0);
      for (const s of suns) {
        const d = x * s.x + y * s.y + z * s.z;
        if (d > 0) for (let i = 0; i < 3; i++) lit[i] += s.c[i] * d;
      }
      for (let i = 0; i < 3; i++) lit[i] /= Math.PI;
    }

    // ── one pixel ───────────────────────────────────────────────
    function put(i, z, r, g, b, a, write) {
      const p = i * 4;
      if (a >= 0.995) { pix[p] = r; pix[p + 1] = g; pix[p + 2] = b; }
      else { pix[p] += (r - pix[p]) * a; pix[p + 1] += (g - pix[p + 1]) * a; pix[p + 2] += (b - pix[p + 2]) * a; }
      if (write) depth[i] = z;
    }

    // ── the corners of a shape, on the screen ───────────────────
    let sx = new Float32Array(0), sy, sz, sw, nx, ny, nz;
    function place(o, camera, normals) {
      const pos = o.geometry.attributes.position, n = pos.count, nor = normals && o.geometry.attributes.normal;
      if (sx.length < n) [sx, sy, sz, sw, nx, ny, nz] = Array.from({ length: 7 }, () => new Float32Array(n));
      const e = mvp.multiplyMatrices(look, o.matrixWorld).elements;
      const t = nor ? turn.getNormalMatrix(o.matrixWorld).elements : null;
      for (let i = 0; i < n; i++) {
        const x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i), w = e[3] * x + e[7] * y + e[11] * z + e[15];
        sx[i] = e[0] * x + e[4] * y + e[8] * z + e[12]; sy[i] = e[1] * x + e[5] * y + e[9] * z + e[13]; sz[i] = e[2] * x + e[6] * y + e[10] * z + e[14]; sw[i] = w;
        if (!t) continue;
        const a = nor.getX(i), b = nor.getY(i), c = nor.getZ(i);
        const p = t[0] * a + t[3] * b + t[6] * c, q = t[1] * a + t[4] * b + t[7] * c, r = t[2] * a + t[5] * b + t[8] * c, l = Math.hypot(p, q, r) || 1;
        nx[i] = p / l; ny[i] = q / l; nz[i] = r / l;
      }
      return nor;
    }

    // ── a filled shape ──────────────────────────────────────────
    const corner = () => ({ x: 0, y: 0, z: 0, i: 0, r: 0, g: 0, b: 0, u: 0, v: 0 });
    const A = corner(), B = corner(), C = corner();
    function fillShape(o, m, from, count, camera, fog) {
      const geo = o.geometry, idx = geo.index, uv = geo.attributes.uv, lights = !m.isMeshBasicMaterial, nor = place(o, camera, lights);
      const picture = m.map ? pictureOf(m.map.image) : null;
      if (m.map && !picture) return;
      const mirrored = o.matrixWorld.determinant() < 0, glow = m.emissive ? m.emissiveIntensity : 0;
      const alpha = m.transparent ? m.opacity : 1, write = m.depthWrite !== false && alpha > 0.5, test = m.depthTest !== false;
      const set = (c, i, away) => {
        const w = sw[i];
        c.x = (sx[i] / w * 0.5 + 0.5) * W; c.y = (0.5 - sy[i] / w * 0.5) * H; c.z = sz[i] / w; c.i = 1 / w;
        if (lights && nor) light(nx[i] * away, ny[i] * away, nz[i] * away); else lit[0] = lit[1] = lit[2] = lights ? 0.6 : 1;
        const f = fog && m.fog !== false ? 1 - Math.exp(-((fog.density * w) ** 2)) : 0, k = 1 - f;
        c.r = (m.color.r * lit[0] + (glow && m.emissive.r * glow)) * k + (f && fog.color.r * f);
        c.g = (m.color.g * lit[1] + (glow && m.emissive.g * glow)) * k + (f && fog.color.g * f);
        c.b = (m.color.b * lit[2] + (glow && m.emissive.b * glow)) * k + (f && fog.color.b * f);
        if (picture && uv) { c.u = uv.getX(i) / w; c.v = uv.getY(i) / w; }
      };
      for (let t = from; t + 2 < from + count; t += 3) {
        const a = idx ? idx.getX(t) : t, b = idx ? idx.getX(t + 1) : t + 1, c = idx ? idx.getX(t + 2) : t + 2;
        if (sw[a] <= NEAR || sw[b] <= NEAR || sw[c] <= NEAR) continue;   // behind the eye
        const ax = sx[a] / sw[a], ay = sy[a] / sw[a];
        const front = ((sx[b] / sw[b] - ax) * (sy[c] / sw[c] - ay) - (sy[b] / sw[b] - ay) * (sx[c] / sw[c] - ax) > 0) !== mirrored;
        if (m.side === THREE.BackSide ? front : m.side !== THREE.DoubleSide && !front) continue;
        const away = front ? 1 : -1;
        set(A, a, away); set(B, b, away); set(C, c, away);
        const area = (B.x - A.x) * (C.y - A.y) - (B.y - A.y) * (C.x - A.x);
        if (!area) continue;
        const x0 = Math.max(0, Math.floor(Math.min(A.x, B.x, C.x))), x1 = Math.min(W - 1, Math.ceil(Math.max(A.x, B.x, C.x)));
        const y0 = Math.max(0, Math.floor(Math.min(A.y, B.y, C.y))), y1 = Math.min(H - 1, Math.ceil(Math.max(A.y, B.y, C.y)));
        const bx = (C.y - A.y) / area, by = -(C.x - A.x) / area, cx = -(B.y - A.y) / area, cy = (B.x - A.x) / area;
        for (let y = y0; y <= y1; y++) {
          let q = (x0 + 0.5 - A.x) * bx + (y + 0.5 - A.y) * by, r = (x0 + 0.5 - A.x) * cx + (y + 0.5 - A.y) * cy;
          for (let x = x0; x <= x1; x++, q += bx, r += cx) {
            const p = 1 - q - r;
            if (p < EDGE || q < EDGE || r < EDGE) continue;
            const i = y * W + x, z = p * A.z + q * B.z + r * C.z;
            if (test && z >= depth[i]) continue;
            let R = p * A.r + q * B.r + r * C.r, G = p * A.g + q * B.g + r * C.g, L = p * A.b + q * B.b + r * C.b, a1 = alpha;
            if (picture) {
              const w = 1 / (p * A.i + q * B.i + r * C.i), u = (p * A.u + q * B.u + r * C.u) * w, v = (p * A.v + q * B.v + r * C.v) * w;
              const tx = Math.min(picture.w - 1, Math.max(0, (u * picture.w) | 0)), ty = Math.min(picture.h - 1, Math.max(0, ((1 - v) * picture.h) | 0)), s = (ty * picture.w + tx) * 4;
              a1 *= picture.data[s + 3] / 255;
              if (a1 < 0.004) continue;
              put(i, z, picture.data[s] * Math.min(1, R), picture.data[s + 1] * Math.min(1, G), picture.data[s + 2] * Math.min(1, L), a1, write);
            } else put(i, z, screen(R), screen(G), screen(L), a1, write);
          }
        }
      }
    }

    // ── a line ──────────────────────────────────────────────────
    function drawLine(a, b, m, fog) {
      let ax = sx[a], ay = sy[a], az = sz[a], aw = sw[a], bx = sx[b], by = sy[b], bz = sz[b], bw = sw[b];
      if (aw <= NEAR && bw <= NEAR) return;
      if (aw <= NEAR || bw <= NEAR) {   // one end is behind the eye: it is cut where it passes it
        const t = (NEAR - aw) / (bw - aw), x = ax + (bx - ax) * t, y = ay + (by - ay) * t, z = az + (bz - az) * t;
        if (aw <= NEAR) { ax = x; ay = y; az = z; aw = NEAR; } else { bx = x; by = y; bz = z; bw = NEAR; }
      }
      let x0 = (ax / aw * 0.5 + 0.5) * W, y0 = (0.5 - ay / aw * 0.5) * H, x1 = (bx / bw * 0.5 + 0.5) * W, y1 = (0.5 - by / bw * 0.5) * H;
      // Only the piece that crosses the view is walked: a floor line can run far outside it.
      let s = 0, e = 1; const dx = x1 - x0, dy = y1 - y0;
      for (const [d, lo, hi] of [[dx, -x0, W - x0], [dy, -y0, H - y0]]) {
        if (!d) { if (lo > 0 || hi < 0) return; continue; }
        s = Math.max(s, Math.min(lo / d, hi / d)); e = Math.min(e, Math.max(lo / d, hi / d));
      }
      if (s >= e) return;
      const long = Math.max(Math.abs(dx), Math.abs(dy)), n = Math.ceil(long * (e - s)) || 1, flat = Math.abs(dx) >= Math.abs(dy);
      const alpha = m.transparent ? m.opacity : 1, test = m.depthTest !== false, za = az / aw, zb = bz / bw, r = screen(m.color.r), g = screen(m.color.g), l = screen(m.color.b);
      for (let k = 0; k <= n; k++) {
        const t = s + (e - s) * (k / n), x = (x0 + dx * t) | 0, y = (y0 + dy * t) | 0, z = za + (zb - za) * t - 0.00002;
        const w = 1 / (1 / aw + (1 / bw - 1 / aw) * t), a1 = fog && m.fog !== false ? alpha * Math.exp(-((fog.density * w) ** 2)) : alpha;
        for (let j = 0; j < thick; j++) {
          const X = flat ? x : x + j, Y = flat ? y + j : y;
          if (X < 0 || Y < 0 || X >= W || Y >= H) continue;
          const i = Y * W + X;
          if (!test || z < depth[i]) put(i, z, r, g, l, a1, false);
        }
      }
    }
    function drawLines(o, m, camera, fog) {
      place(o, camera, false);
      const idx = o.geometry.index, n = idx ? idx.count : o.geometry.attributes.position.count, get = (i) => (idx ? idx.getX(i) : i);
      if (o.isLineSegments) for (let i = 0; i + 1 < n; i += 2) drawLine(get(i), get(i + 1), m, fog);
      else { for (let i = 0; i + 1 < n; i++) drawLine(get(i), get(i + 1), m, fog); if (o.isLineLoop && n > 2) drawLine(get(n - 1), get(0), m, fog); }
    }
    function drawEdges(o, m, from, count, camera, fog) {
      place(o, camera, false);
      const idx = o.geometry.index, get = (i) => (idx ? idx.getX(i) : i);
      for (let t = from; t + 2 < from + count; t += 3) { const a = get(t), b = get(t + 1), c = get(t + 2); drawLine(a, b, m, fog); drawLine(b, c, m, fog); drawLine(c, a, m, fog); }
    }

    // ── a frame ─────────────────────────────────────────────────
    function render(scene, camera) {
      if (!W) setSize(canvas.clientWidth || 300, canvas.clientHeight || 150);
      scene.updateMatrixWorld();
      if (!camera.parent) camera.updateMatrixWorld();
      look.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
      const back = scene.background && scene.background.isColor ? scene.background : null, r = back ? screen(back.r) : 0, g = back ? screen(back.g) : 0, b = back ? screen(back.b) : 0;
      for (let p = 0; p < pix.length; p += 4) { pix[p] = r; pix[p + 1] = g; pix[p + 2] = b; pix[p + 3] = 255; }
      depth.fill(1);
      const jobs = [], lights = [];
      (function walk(o) {
        if (!o.visible) return;
        if (o.isLight) lights.push(o);
        if (o.geometry && o.geometry.attributes && o.geometry.attributes.position && o.layers.test(camera.layers) && (o.isMesh || o.isLine)) {
          const n = o.geometry.index ? o.geometry.index.count : o.geometry.attributes.position.count, w = o.matrixWorld.elements;
          const far = at.set(w[12], w[13], w[14]).applyMatrix4(camera.matrixWorldInverse).z;
          const pieces = Array.isArray(o.material) ? o.geometry.groups.map((p) => [o.material[p.materialIndex], p.start, Math.min(p.count, n - p.start)]) : [[o.material, 0, n]];
          // Too faint to see over the background (the floor) costs a whole view of blending and shows nothing.
          for (const [m, from, count] of pieces) if (m && m.color && m.visible !== false && (!m.transparent || m.opacity > 0.025)) jobs.push({ o, m, from, count, far, last: m.depthTest === false ? 1 : 0 });
        }
        for (const c of o.children) walk(c);
      })(scene);
      readLights(lights);
      // Solid first, then what is seen through, far to near; what ignores depth, the handles, over everything.
      jobs.sort((x, y) => x.last - y.last || !!x.m.transparent - !!y.m.transparent || x.o.renderOrder - y.o.renderOrder || (x.m.transparent ? x.far - y.far : 0));
      const fog = scene.fog && scene.fog.isFogExp2 ? scene.fog : null;
      for (const j of jobs) {
        if (j.o.isLine) drawLines(j.o, j.m, camera, fog);
        else if (j.m.wireframe) drawEdges(j.o, j.m, j.from, j.count, camera, fog);
        else fillShape(j.o, j.m, j.from, j.count, camera, fog);
      }
      ctx.putImageData(image, 0, 0);
    }

    return { flat: true, domElement: canvas, shadowMap: {}, setPixelRatio() {}, setSize, render, dispose() {} };
  }

  /**
   * The renderer for the 3D view: the graphics chip's own where it draws, this
   * file's where it does not. `without` says the chip has already been lost.
   */
  function open(THREE, options, without = false) {
    let chip = null;
    if (!without) {
      try {
        chip = new THREE.WebGLRenderer(options);
        chip.clear();
        const gl = chip.getContext(), px = new Uint8Array(4);
        gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
        // The view is not see-through, so a cleared pixel is solid. One that is not was never drawn.
        if (!gl.isContextLost() && px[3] === 255) return chip;
      } catch { /* no 3D here */ }
      try { chip?.dispose(); } catch { /* it never started */ }
    }
    return renderer(THREE);
  }

  window.HCForgeFlat = { open, renderer, MOST_PIXELS };
})();
