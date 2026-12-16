/* The hero city, modelled and rendered: no film, no plate.

   The layout is the old Seedance painting's — every building, tree, road and
   cloud bank was measured off it (tools6/), then rebuilt here as geometry. The
   painting itself is not used: its pixels were 1080p-class mush upscaled, and
   nothing derived from them can be sharp on a large screen. Geometry rendered
   at the device's own resolution is.

   One orthographic camera at the painting's own projection. Its streets run
   at 26.5 deg and ~151 deg on screen, i.e. 2:1 dimetric: a camera yawed
   45 deg and pitched 30 deg. The world unit is one pixel of the old
   3840x2160 frame measured across the screen, which is also the space the
   hero's flashpoints are anchored in, so they still land on their buildings.

   Static scenery is built once: buildings (facades drawn by a shader, so the
   windows stay crisp at any size), roof plant, spires, trees, the ground
   slab, roads, water, and the cloud bank behind the skyline. Its sun shadows
   are rendered once into a shadow map. Moving things are updated per frame:
   birds, cars, people, fountain water. */

import {
  WebGLRenderer, Scene, OrthographicCamera, Mesh, ShaderMaterial, Vector3, Matrix4, Quaternion,
  Euler, Color, BoxGeometry, CylinderGeometry, ConeGeometry, SphereGeometry, IcosahedronGeometry,
  PlaneGeometry, BufferGeometry, BufferAttribute, InstancedMesh, InstancedBufferAttribute,
  MeshLambertMaterial, MeshBasicMaterial, DirectionalLight, HemisphereLight, Points, DoubleSide,
  PCFShadowMap, Shape, DataTexture, RGBAFormat, LinearFilter, ShapeGeometry, mergeGeometries
} from './vendor/three.min.js';
import { FRAME, LANES, PEOPLE, STANDING, FOUNTAINS, STREAM } from './city-data.js';
import { BUILDINGS as B0, TREES, CLOUDS, SLAB, SKIRT, ROADS, VIADUCTS, LANE_H, LAND, WATER, GRASS, PLAZA, STREETS } from './city-scene.js';

/* the station's hall and annexe and the kiosks are plain boxes: they join the buildings */
const SD = LAND.station.deck || 0;
const BUILDINGS = B0.concat([[...LAND.station.hall, 'w r', { y0: SD }], [...LAND.station.block, 'o p', { y0: SD }], ...LAND.kiosks.map((k) => [...k, 'w p', {}])]);

const FW = FRAME.w, FH = FRAME.h;
const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
const Q_ = new URLSearchParams(location.search);
/* ?big=N blows the moving models up in place, for checking their shapes */
const BIG = Math.max(1, Number(Q_.get('big')) || 1);

/* deterministic randomness: the city is the same on every visit */
const rng = (seed) => () => ((seed = (seed * 16807) % 2147483647) - 1) / 2147483646;
const C = (hex) => new Color(hex);
const lin = (hex) => C(hex).toArray();          /* linear rgb, for vertex colours */

export function createCity(canvas) {
  let renderer;
  try {
    renderer = new WebGLRenderer({ canvas, antialias: true, alpha: false,
      preserveDrawingBuffer: Q_.has('inspect') });
  } catch (e) {
    return null;               /* no WebGL: the canvas keeps its CSS background, the poster */
  }
  const BG = 0xede2d4;            /* = --hero-sky in style.css: the stage and the gap above it are one sky */
  renderer.setClearColor(BG, 1);
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = PCFShadowMap;
  renderer.shadowMap.autoUpdate = false;          /* the scenery never moves: one shadow pass */

  /* ── camera ──────────────────────────────────────────────── */
  const cam = new OrthographicCamera(-FW / 2, FW / 2, FH / 2, -FH / 2, -40000, 40000);
  const toCam = new Vector3(Math.cos(Math.PI / 6) * Math.SQRT1_2, Math.sin(Math.PI / 6), Math.cos(Math.PI / 6) * Math.SQRT1_2);
  cam.position.copy(toCam).multiplyScalar(20000);
  cam.lookAt(0, 0, 0);
  cam.updateMatrixWorld();
  const R = new Vector3().setFromMatrixColumn(cam.matrixWorld, 0);
  const U = new Vector3().setFromMatrixColumn(cam.matrixWorld, 1);
  const V = new Vector3().setFromMatrixColumn(cam.matrixWorld, 2);   /* towards the camera */
  const DEPTH = 1 / 80000;                                             /* view-z -> depth buffer */

  /* frame pixel -> the point on the plane y = h that lands on it */
  function ground(fx, fy, out = new Vector3(), h = 0) {
    out.copy(R).multiplyScalar(fx - FW / 2).addScaledVector(U, FH / 2 - fy);
    return out.addScaledVector(V, (h - out.y) / V.y);
  }
  /* a direction on screen -> the ground direction that projects onto it */
  const headingOf = (dx, dy) => Math.atan2(-(2 * Math.SQRT2 * dy - Math.SQRT2 * dx) / 2, (Math.SQRT2 * dx + 2 * Math.SQRT2 * dy) / 2);
  const PX = 1 / Math.hypot(R.x, U.x);   /* world units per screen px along a ground axis */

  const scene = new Scene();
  /* light: a warm sun from the front left, which is where the painting lit
     its towers from (left faces bright, right faces in shade), and a sky
     that keeps the shaded faces from going grey */
  const SUN = new Vector3(1, 1.3, 0.2).normalize();      /* the painting's light: from the right, shadows fall up-left */
  const hemi = new HemisphereLight(0xfff4e8, 0xe6d3bd, 2.2);
  const sun = new DirectionalLight(0xfff0dc, 1.85);
  sun.position.copy(SUN).multiplyScalar(6000).add(new Vector3(150, 0, 150));
  sun.target.position.set(150, 0, 150);
  sun.castShadow = true;
  Object.assign(sun.shadow.camera, { left: -3900, right: 3900, top: 3900, bottom: -3900, near: 10, far: 14000 });
  sun.shadow.bias = -0.0004;
  sun.shadow.normalBias = 1.2;
  sun.shadow.radius = 3;
  scene.add(hemi, sun, sun.target);

  /* ── geometry helpers ────────────────────────────────────── */
  const flat = (g) => { g = g.index ? g.toNonIndexed() : g; if (g.attributes.uv) g.deleteAttribute('uv'); return g; };
  const paint = (g, rgb) => {
    const n = g.attributes.position.count, c = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) c.set(rgb, i * 3);
    g.setAttribute('color', new BufferAttribute(c, 3));
    return g;
  };
  const boxAt = (x0, y0, z0, x1, y1, z1, rgb) =>
    paint(flat(new BoxGeometry(x1 - x0, y1 - y0, z1 - z0).translate((x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2)), rgb);
  const plainMat = () => new MeshLambertMaterial({ vertexColors: true });
  function addStatic(geos, mat, { cast = true, receive = true, order = 0 } = {}) {
    if (!geos.length) return null;
    const m = new Mesh(mergeGeometries(geos), mat);
    m.castShadow = cast; m.receiveShadow = receive; m.renderOrder = order;
    m.matrixAutoUpdate = false;
    scene.add(m);
    return m;
  }

  /* ── buildings ───────────────────────────────────────────── */
  /* A building is a box whose walls carry a facade id. The facade is drawn in
     the fragment shader from the wall's own coordinates, so a window is never
     a texel: punched windows, ribbon windows, or a glazed curtain wall, with a
     storefront at the foot, a parapet at the top and corner trim.             */
  const PAL = {
    o: { wall: '#E2864F', trim: '#F4EEE6', roof: '#E3A07A' },
    w: { wall: '#F4EFE8', trim: '#DB7A40', roof: '#EAD8CA' },
    g: { wall: '#8C98A3', trim: '#F1EEEA', roof: '#D8D4CF' },
    c: { wall: '#EAD8C0', trim: '#F4EEE5', roof: '#E5DCCF' }
  };
  const FAC = { x: 0, p: 1, r: 2, v: 3, b: 1 };
  const bPos = [], bNor = [], bCol = [], bFac = [], bBnd = [], bTrim = [];
  const roofBits = [], spireBits = [];
  function wallFace(p, n, col, fac, bnd, trim) {
    for (const v of p) { bPos.push(...v); bNor.push(...n); bCol.push(...col); bFac.push(...fac); bBnd.push(...bnd); bTrim.push(...trim); }
  }
  const FOOTS = [];
  function block(x0, z0, x1, z1, y0, y1, cols, fac, trim, gy = y0) {
    FOOTS.push([x0, z0, x1, z1, y1]);
    /* gy: where this facade's storeys are counted from (an upper setback
       continues the floors of the block below it, so it has no shopfront) */
    const bnd = [x0, z0, x1, z1];
    const q = (a, b, c, d) => [a, b, c, a, c, d];
    const P = (x, y, z) => [x, y, z];
    const F = [fac[0], fac[1], fac[2], gy];
    /* +x (right on screen), +z (left on screen), -x, -z, top */
    wallFace(q(P(x1, y0, z1), P(x1, y0, z0), P(x1, y1, z0), P(x1, y1, z1)), [1, 0, 0], cols.r, F, bnd, [...trim, y1]);
    wallFace(q(P(x0, y0, z1), P(x1, y0, z1), P(x1, y1, z1), P(x0, y1, z1)), [0, 0, 1], cols.l, F, bnd, [...trim, y1]);
    wallFace(q(P(x0, y0, z0), P(x0, y0, z1), P(x0, y1, z1), P(x0, y1, z0)), [-1, 0, 0], cols.l, F, bnd, [...trim, y1]);
    wallFace(q(P(x1, y0, z0), P(x0, y0, z0), P(x0, y1, z0), P(x1, y1, z0)), [0, 0, -1], cols.r, F, bnd, [...trim, y1]);
    wallFace(q(P(x0, y1, z1), P(x1, y1, z1), P(x1, y1, z0), P(x0, y1, z0)), [0, 1, 0], cols.roof, [-1, fac[1], fac[2], gy], bnd, [...trim, y1]);
  }
  /* a block with rounded corners: its walls are the rounded outline's
     segments, each a facade face, so the windows wrap round the corners */
  const roundLine = (x0, z0, x1, z1, rr, n = 6) => {
    const out = [];
    for (const [cx, cz, a0] of [[x1 - rr, z1 - rr, 0], [x0 + rr, z1 - rr, 0.5], [x0 + rr, z0 + rr, 1], [x1 - rr, z0 + rr, 1.5]])
      for (let k = 0; k <= n; k++) { const a = Math.PI * (a0 + 0.5 * k / n); out.push([cx + rr * Math.cos(a), cz + rr * Math.sin(a)]); }
    return out;
  };
  function roundBlock(x0, z0, x1, z1, y0, y1, cols, fac, trim, gy, rr) {
    FOOTS.push([x0, z0, x1, z1, y1]);
    const F = [fac[0], fac[1], fac[2], gy], bnd = [x0, z0, x1, z1], o = roundLine(x0, z0, x1, z1, rr);
    const cx = (x0 + x1) / 2, cz = (z0 + z1) / 2;
    for (let i = 0; i < o.length; i++) {
      const [ax, az] = o[i], [bx, bz] = o[(i + 1) % o.length], l = Math.hypot(bx - ax, bz - az);
      if (l < 0.01) continue;
      const nx = (bz - az) / l, nz = -(bx - ax) / l;
      wallFace([[bx, y0, bz], [ax, y0, az], [ax, y1, az], [bx, y0, bz], [ax, y1, az], [bx, y1, bz]], [nx, 0, nz], nx - nz > 0 ? cols.r : cols.l, F, bnd, [...trim, y1]);
      wallFace([[cx, y1, cz], [bx, y1, bz], [ax, y1, az]], [0, 1, 0], cols.roof, [-1, fac[1], fac[2], gy], bnd, [...trim, y1]);
    }
  }
  const roundPrism = (x0, z0, x1, z1, y0, y1, rr, rgb) => {
    const o = roundLine(x0, z0, x1, z1, rr), pos = [], cx = (x0 + x1) / 2, cz = (z0 + z1) / 2;
    for (let i = 0; i < o.length; i++) {
      const [ax, az] = o[i], [bx, bz] = o[(i + 1) % o.length];
      pos.push(bx, y0, bz, ax, y0, az, ax, y1, az, bx, y0, bz, ax, y1, az, bx, y1, bz, cx, y1, cz, bx, y1, bz, ax, y1, az);
    }
    const g = new BufferGeometry();
    g.setAttribute('position', new BufferAttribute(new Float32Array(pos), 3));
    g.computeVertexNormals();
    return paint(g, rgb);
  };
  /* the painting's buildings are never bare boxes: they stand on a white
     podium band, carry balconies or fins, step back at the top, and their
     roofs are cluttered with plant, penthouses and gardens */
  const WHT = lin('#F3EFE8'), GLASSB = lin('#5F6E78'), LAWNR = lin('#86AE4C'), SHRUB = lin('#3F6A2E'), PLANT = lin('#DAD5CE'), PLANTD = lin('#B9B3AB');
  const roofStuff0 = (r, x0, z0, x1, z1, h, rim, opt, small) => {
    const w = x1 - x0, d = z1 - z0, cx = (x0 + x1) / 2, cz = (z0 + z1) / 2;
    const pr = Math.min(3, w * 0.04, d * 0.04), ph = 3.4;
    roofBits.push(boxAt(x0, h, z0, x1, h + ph, z0 + pr, rim), boxAt(x0, h, z1 - pr, x1, h + ph, z1, rim),
                  boxAt(x0, h, z0, x0 + pr, h + ph, z1, rim), boxAt(x1 - pr, h, z0, x1, h + ph, z1, rim));
    if (small) return;
    if (!opt.nogarden && w > 50 && d > 50 && r() < 0.32) {
      /* a roof garden: a planted bed with shrubs */
      const gx0 = x0 + w * (0.12 + r() * 0.2), gz0 = z0 + d * (0.12 + r() * 0.2), gx1 = gx0 + w * (0.35 + r() * 0.2), gz1 = gz0 + d * (0.35 + r() * 0.2);
      roofBits.push(boxAt(gx0 - 1.5, h, gz0 - 1.5, gx1 + 1.5, h + 2.6, gz1 + 1.5, WHT), boxAt(gx0, h + 2.6, gz0, gx1, h + 3.2, gz1, LAWNR));
      const n = 2 + Math.floor(r() * 4);
      for (let k = 0; k < n; k++) {
        const sx = gx0 + (gx1 - gx0) * (0.15 + 0.7 * r()), sz = gz0 + (gz1 - gz0) * (0.15 + 0.7 * r()), sr = 3 + r() * 4;
        roofBits.push(paint(flat(new IcosahedronGeometry(sr, 1).scale(1, 0.85, 1).translate(sx, h + 3 + sr * 0.8, sz)), SHRUB));
      }
    }
    /* stair core and plant */
    const core = 0.2 + r() * 0.14, ox = (r() - 0.5) * 0.3, oz = (r() - 0.5) * 0.3;
    roofBits.push(boxAt(cx - w * core / 2 + w * ox, h, cz - d * core / 2 + d * oz, cx + w * core / 2 + w * ox, h + 9 + r() * 9, cz + d * core / 2 + d * oz, PLANT));
    const units = 2 + Math.floor(r() * 4);
    for (let k = 0; k < units; k++) {
      const ux = x0 + w * (0.1 + r() * 0.72), uz = z0 + d * (0.1 + r() * 0.72), us = 4 + r() * 6;
      roofBits.push(boxAt(ux, h, uz, ux + us, h + 3 + r() * 4, uz + us * (0.6 + r() * 0.8), PLANTD));
    }
    if (r() < 0.35) {          /* a water tank */
      const tx = x0 + w * (0.2 + r() * 0.6), tz = z0 + d * (0.2 + r() * 0.6), tr = 3.5 + r() * 2.5;
      roofBits.push(paint(flat(new CylinderGeometry(tr, tr, 9, 12).translate(tx, h + 4.5 + 3, tz)), PLANT),
                    paint(flat(new CylinderGeometry(0.8, 0.8, 3, 6).translate(tx, h + 1.5, tz)), PLANTD));
    }
    if (r() < 0.3) {           /* skylights */
      const n = 2 + Math.floor(r() * 3), sx0 = x0 + w * 0.15, sz = z0 + d * (0.55 + r() * 0.2);
      for (let k = 0; k < n; k++) roofBits.push(boxAt(sx0 + k * 9, h, sz, sx0 + k * 9 + 6, h + 1.6, sz + Math.min(18, d * 0.2), GLASSB));
    }
    const q = rng(1 + ((Math.floor(x0 * 7 + z0 * 13 + h) % 90000) + 90000) % 90000);
    if (w > 60 && d > 60 && q() < 0.35) {
      /* a solar array: rows of dark tilted panels on low frames */
      const rows = 2 + Math.floor(q() * 3), ax0 = x0 + w * (0.5 + q() * 0.15), ax1 = Math.min(x1 - 6, ax0 + w * 0.32), az0 = z0 + d * 0.12;
      for (let k = 0; k < rows; k++) {
        const z_ = az0 + k * 10;
        if (z_ + 7 > z1 - 6) break;
        roofBits.push(paint(flat(new BoxGeometry(ax1 - ax0, 0.8, 7).rotateX(-0.35).translate((ax0 + ax1) / 2, h + 3.2, z_ + 3.5)), lin('#3E4E63')),
                      boxAt(ax0 + 1, h, z_ + 5, ax1 - 1, h + 2.4, z_ + 6, PLANTD));
      }
    }
    if (w > 40 && d > 40 && q() < 0.3) {
      /* a water tank on legs */
      const tx = x0 + w * (0.2 + q() * 0.6), tz = z0 + d * (0.2 + q() * 0.6), tr = 5 + q() * 3, th = 10 + q() * 6;
      for (const [a, b] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) roofBits.push(boxAt(tx + a * tr * 0.6 - 0.8, h, tz + b * tr * 0.6 - 0.8, tx + a * tr * 0.6 + 0.8, h + 6, tz + b * tr * 0.6 + 0.8, PLANTD));
      roofBits.push(paint(flat(new CylinderGeometry(tr, tr, th, 14).translate(tx, h + 6 + th / 2, tz)), lin(q() < 0.5 ? '#D9CFC2' : '#C9764A')),
                    paint(flat(new ConeGeometry(tr * 1.05, 3.5, 14).translate(tx, h + 6 + th + 1.75, tz)), PLANTD));
    }
  };
  /* the same, with a rectangle of the roof kept clear of plant (for a terrace) */
  let ROOF_CLEAR = null;
  const roofStuff = (r, x0, z0, x1, z1, h, rim, opt, small) => {
    const mark = roofBits.length + 4;
    roofStuff0(r, x0, z0, x1, z1, h, rim, opt, small);
    if (ROOF_CLEAR) {
      const [a0, b0, a1, b1] = ROOF_CLEAR;
      const kept = roofBits.splice(mark).filter((g) => {
        g.computeBoundingBox(); const bb = g.boundingBox;
        return bb.max.x < a0 || bb.min.x > a1 || bb.max.z < b0 || bb.min.z > b1;
      });
      roofBits.push(...kept); ROOF_CLEAR = null;
    }
  };
  let craneTick = null;
  BUILDINGS.forEach(([x0, z0, x1, z1, h, style, opt], i) => {
    const r = rng(300 + i * 17);
    const [cl, fc = 'p'] = style.split(' ');
    const right = PAL[cl[0]], left = PAL[cl[1] || cl[0]];
    const cols = { r: lin(right.wall), l: lin(left.wall), roof: lin(cl[0] === 'o' && r() < 0.6 ? PAL.o.roof : PAL.w.roof) };
    const trimHex = cl.length > 1 ? PAL[cl[1]].trim : right.trim;
    const trimC = lin(trimHex);
    const rim = lin(cl.length > 1 ? left.trim : right.trim);
    /* glass towers: a grey one is all curtain wall; an orange or white one is
       solid wall cut by tall window strips */
    const fac = fc === 'v' && cl[0] !== 'g' ? 3 : fc === 'v' ? 4 : FAC[fc] ?? 1;
    const floor = fac >= 3 ? 27 + r() * 6 : 30 + r() * 6;            /* storeys read at the painting's scale, not a real one */
    let bay = fac === 1 ? 26 + r() * 8 : fac === 2 ? 16 + r() * 6 : fac === 3 ? 26 + r() * 8 : 21 + r() * 6;
    const y0 = opt.y0 || 0, gy = y0 > 0 ? y0 - floor * 1.4 : 0;
    const r2 = rng(900 + i * 31);
    /* the painting's towers are stout: their footprints run deeper behind the
       front corner than the outline alone shows, and a broad face carries one
       or two wide glass bands, not a fine grid                               */
    const skyline = h - y0 > 300 && 1080 + 0.35355 * (x1 + z1) < 1010;      /* the towers of the back cluster */
    if (skyline && !opt.nowide) { x0 -= (x1 - x0) * 0.22; z0 -= (z1 - z0) * 0.22; }
    const w = x1 - x0, d = z1 - z0, cx = (x0 + x1) / 2, cz = (z0 + z1) / 2, H = h - y0;
    const tall = H > 230, foot = floor * 1.25;
    if (tall && fac === 3) bay = Math.max(bay, Math.min(w, d) * (0.48 + r2() * 0.1));
    if (tall && fac === 4) bay = 30 + r2() * 10;
    /* the facade's manner: plain punched, paired, wide, a glazed recess up
       the middle, an accent band, glazed corners; ribbons with fins or deep
       spandrels                                                              */
    const vr = fac === 1 ? [0, 0, 1, 2, 3, 4, 5][Math.floor(r2() * 7)] : fac === 2 ? [0, 1, 2][Math.floor(r2() * 3)] : 0;
    const F = [fac + 10 * vr, floor, bay];
    const pilotis = !tall && y0 === 0 && !opt.plain && !opt.round && H > 70 && w > 50 && d > 50 && r2() < 0.22;
    let top = [x0, z0, x1, z1], stepped = false, finTop = h - 2;
    if (opt.round) {
      /* the rounded pavilion: a recessed dark ground floor under a white
         band, the orange body wrapped in ribbon windows */
      const rr = Math.min(w, d) * 0.22;
      roofBits.push(roundPrism(x0 + 5, z0 + 5, x1 - 5, z1 - 5, y0, y0 + foot, rr - 5, lin('#56606A')));
      roofBits.push(roundPrism(x0 - 3, z0 - 3, x1 + 3, z1 + 3, y0 + foot, y0 + foot + 5, rr + 3, WHT));
      roundBlock(x0, z0, x1, z1, y0 + foot + 5, h, cols, [2, 17, bay], trimC, y0 + foot + 5 - 17 * 1.25 + 4, rr);
      roofBits.push(roundPrism(x0 - 1.5, z0 - 1.5, x1 + 1.5, z1 + 1.5, h, h + 3.5, rr + 1.5, WHT));
      roofBits.push(roundPrism(x0 + 2.5, z0 + 2.5, x1 - 2.5, z1 - 2.5, h, h + 3.6, rr - 2.5, cols.roof));
      stepped = true; top = [x0 + rr * 0.7, z0 + rr * 0.7, x1 - rr * 0.7, z1 - rr * 0.7];
    } else if (tall && !opt.plain && r() < 0.45) {
      /* a setback crown: the top storeys step in, over a ledge */
      const hs = y0 + H * (0.74 + r() * 0.12), ins = Math.min(w, d) * (0.1 + r() * 0.07);
      finTop = hs - 2.2;
      block(x0, z0, x1, z1, y0, hs, cols, F, trimC, gy);
      roofBits.push(boxAt(x0 - 1.8, hs - 2.2, z0 - 1.8, x1 + 1.8, hs + 1.6, z1 + 1.8, rim));
      top = [x0 + ins * 0.6, z0 + ins * 0.6, x1 - ins, z1 - ins];
      block(...top, hs, h, cols, F, trimC, gy);
    } else if (!tall && !opt.plain && !opt.nostep && Math.max(w, d) > 110 && H > 70 && r() < 0.5) {
      /* stepped massing: the front end of a long block drops a few storeys
         to a terrace, as many of the painting's mid-rises do */
      const k = 0.45 + r() * 0.2, hl = y0 + Math.max(floor * 2, Math.round(H * (0.5 + r() * 0.2) / floor) * floor + floor * 0.25);
      if (w >= d) {
        const xs = x0 + w * k;
        block(x0, z0, xs, z1, y0, h, cols, F, trimC, gy); block(xs, z0, x1, z1, y0, hl, cols, F, trimC, gy);
        roofStuff(r, xs, z0, x1, z1, hl, rim, opt, r() < 0.5); top = [x0, z0, xs, z1];
      } else {
        const zs = z0 + d * k;
        block(x0, z0, x1, zs, y0, h, cols, F, trimC, gy); block(x0, zs, x1, z1, y0, hl, cols, F, trimC, gy);
        roofStuff(r, x0, zs, x1, z1, hl, rim, opt, r() < 0.5); top = [x0, z0, x1, zs];
      }
      stepped = true;
    } else if (opt.site) {
      /* a tower going up: finished storeys below, the top two still a bare
         concrete frame round a lift core, a hoist up the lit face, and a
         tower crane rising from the core                                   */
      const hs = h - floor * 2.3, CON = lin('#D3CDC4'), COL = lin('#BFB8AE'), YEL = lin('#E7B43C');
      block(x0, z0, x1, z1, y0, hs, cols, F, trimC, gy);
      const cw_ = Math.min(w, d) * 0.3, kx = cx - cw_ / 2, kz = cz - cw_ / 2;
      roofBits.push(boxAt(kx, hs, kz, kx + cw_, h + floor * 0.6, kz + cw_, CON));
      for (let k = 1; k <= 2; k++) {
        const y = hs + k * floor, part = k === 2;
        roofBits.push(boxAt(x0 + 1, y - 2.4, z0 + 1, part ? x0 + w * 0.55 : x1 - 1, y, z1 - 1, CON));
        for (const [L, a0, onX] of [[w, x0, false], [d, z0, true]]) {
          const n = Math.max(2, Math.round(L / 30));
          for (let j = 0; j <= n; j++) {
            const u = a0 + 2 + (L - 4) * j / n;
            if (part && !onX && u > x0 + w * 0.55) continue;
            for (const e of [0, 1]) {
              const [px, pz] = onX ? [e ? x1 - 2 : x0 + 2, u] : [u, e ? z1 - 2 : z0 + 2];
              roofBits.push(boxAt(px - 1.6, y - floor, pz - 1.6, px + 1.6, y - 2.4, pz + 1.6, COL));
            }
          }
        }
      }
      roofBits.push(boxAt(x1, 0, cz - 4, x1 + 6, h - floor * 0.4, cz + 4, YEL), boxAt(x1 + 1, 0, cz - 3, x1 + 5.5, h - floor * 0.4, cz + 3, lin('#C79427')));
      /* the crane: a lattice mast, and a jib that slews slowly round it */
      const mb = h + floor * 0.6, mt = mb + 150, mx = cx, mz = cz, ms = 3.2;
      for (const [sx, sz] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) roofBits.push(boxAt(mx + sx * ms - 0.6, mb, mz + sz * ms - 0.6, mx + sx * ms + 0.6, mt, mz + sz * ms + 0.6, YEL));
      for (let y = mb + 6; y < mt; y += 7) {
        roofBits.push(boxAt(mx - ms, y, mz - ms - 0.4, mx + ms, y + 0.7, mz - ms + 0.4, YEL), boxAt(mx - ms, y, mz + ms - 0.4, mx + ms, y + 0.7, mz + ms + 0.4, YEL),
                      boxAt(mx - ms - 0.4, y, mz - ms, mx - ms + 0.4, y + 0.7, mz + ms, YEL), boxAt(mx + ms - 0.4, y, mz - ms, mx + ms + 0.4, y + 0.7, mz + ms, YEL));
      }
      const jg = [], bx_ = (a, b, c, d_, e, f, col) => jg.push(boxAt(a, b, c, d_, e, f, col));
      const bar = (x0_, y0_, x1_, y1_, th, col) => {
        const L = Math.hypot(x1_ - x0_, y1_ - y0_);
        jg.push(paint(flat(new BoxGeometry(L, th, th).rotateZ(Math.atan2(y1_ - y0_, x1_ - x0_)).translate((x0_ + x1_) / 2, (y0_ + y1_) / 2, 0)), col));
      };
      bx_(-5, 0, -5, 5, 5, 5, YEL);                                  /* slewing ring */
      bx_(-3, 5, 3.5, 4, 11, 8.5, YEL); bx_(-2.5, 6.5, 8.4, 3.5, 10, 8.7, lin('#2E3A44'));   /* cab */
      bx_(-1.2, 5, -1.2, 1.2, 26, 1.2, YEL);                         /* apex */
      for (const zz of [-2.2, 2.2]) bx_(0, 5, zz - 0.5, 125, 6, zz + 0.5, YEL);
      bx_(0, 10, -0.5, 118, 11, 0.5, YEL);
      for (let x = 6; x < 124; x += 8) { bar(x, 5.5, x + 4, 10.5, 0.6, YEL); bar(x + 4, 10.5, x + 8, 5.5, 0.6, YEL); }
      for (const zz of [-2.4, 2.4]) bx_(-42, 5, zz - 0.6, 0, 6.2, zz + 0.6, YEL);
      bx_(-40, 4.6, -2.6, -6, 5.2, 2.6, lin('#9C9A96'));
      bx_(-41, -2, -4, -31, 6, 4, lin('#B9B4AC'));                    /* counterweight */
      bar(0, 26, 80, 11, 0.5, lin('#8A8C8F')); bar(0, 26, -38, 6, 0.5, lin('#8A8C8F'));
      const jib = new Mesh(mergeGeometries(jg), plainMat());
      jib.position.set(mx, mt, mz); jib.castShadow = true; scene.add(jib);
      const tg = [boxAt(-3, -1.5, -3, 3, 4.5, 3, lin('#5A5F66')), boxAt(-0.25, -70, -0.25, 0.25, -1.5, 0.25, lin('#4A4E54')),
                  boxAt(-2, -76, -2, 2, -70, 2, YEL), boxAt(-0.6, -79, -0.6, 0.6, -76, 0.6, lin('#4A4E54'))];
      const trolley = new Mesh(mergeGeometries(tg), plainMat());
      jib.add(trolley);
      craneTick = (t) => {
        jib.rotation.y = 2.2 + 0.75 * Math.sin(t * 0.09);
        trolley.position.x = 72 + 34 * Math.sin(t * 0.13 + 1.1);
      };
      top = [x0, z0, x1, z1]; stepped = true; opt = { ...opt, plain: true, nogarden: true };
    } else if (pilotis) {
      /* lifted on columns: a dark recessed ground floor, white posts round it */
      block(x0, z0, x1, z1, y0 + foot, h, cols, F, trimC, gy);
      roofBits.push(boxAt(x0 + 7, 0, z0 + 7, x1 - 7, foot, z1 - 7, lin('#4F5760')), boxAt(x0, foot - 3, z0, x1, foot, z1, WHT));
      const step_ = 26;
      for (let t = 3; t <= w - 3; t += Math.max(18, (w - 6) / Math.round((w - 6) / step_))) roofBits.push(boxAt(x0 + t - 2.2, 0, z1 - 5.4, x0 + t + 2.2, foot, z1 - 1, WHT));
      for (let t = 3; t <= d - 3; t += Math.max(18, (d - 6) / Math.round((d - 6) / step_))) roofBits.push(boxAt(x1 - 5.4, 0, z0 + t - 2.2, x1 - 1, foot, z0 + t + 2.2, WHT));
    } else {
      block(x0, z0, x1, z1, y0, h, cols, F, trimC, gy);
      if (!tall && fac === 1 && vr < 3 && y0 === 0 && !opt.plain && H > 60 && r2() < 0.45) {
        /* balconies: slabs stacked up the lit faces, each behind a solid
           parapet in white or the building's accent colour                  */
        const nf = Math.floor((H - foot - floor * 0.55) / floor), every = r2() < 0.5 ? 1 : 2, deep = 5 + r2() * 2;
        const rail = cl[0] === 'o' ? WHT : r2() < 0.5 ? WHT : lin(PAL.o.wall), ph = floor * (0.26 + r2() * 0.08);
        for (const ax of [0, 1]) {
          const L = ax ? d : w, nb = Math.max(1, Math.floor(L / bay)), cw = L / nb;
          for (let j = 0; j < nb; j++) {
            if (j % every) continue;
            const a = j * cw + cw * 0.12, b = (j + 1) * cw - cw * 0.12;
            for (let k = 1; k < nf; k++) {
              const yb = foot + k * floor + 0.5;
              if (ax) {
                roofBits.push(boxAt(x1, yb - 1.6, z0 + a, x1 + deep, yb, z0 + b, WHT),
                              boxAt(x1 + deep - 1.2, yb, z0 + a, x1 + deep, yb + ph, z0 + b, rail));
              } else {
                roofBits.push(boxAt(x0 + a, yb - 1.6, z1, x0 + b, yb, z1 + deep, WHT),
                              boxAt(x0 + a, yb, z1 + deep - 1.2, x0 + b, yb + ph, z1 + deep, rail));
              }
            }
          }
        }
      }
    }
    let awn = false;
    if (y0 === 0 && !opt.plain && !opt.round && !pilotis && H > 45 && r() < (tall ? 0.85 : 0.7)) {
      /* the podium band: a white canopy over a glazed ground floor */
      const o = 3.5 + r() * 3;
      if (!tall && w > 45 && d > 45 && r2() < 0.4) {
        /* a deep canopy with rounded corners reaching over the pavement, on slim posts */
        const ox = 10 + r2() * 8, rr = 10 + r2() * 6;
        roofBits.push(roundPrism(x0 - o, z0 - o, x1 + ox, z1 + ox, foot - 3, foot + 1.5, rr, WHT));
        for (const [px, pz] of [[x1 + ox - rr * 0.6, z1 + ox - rr * 0.6], [x1 + ox - 3, z0 + d * 0.5], [x0 + w * 0.5, z1 + ox - 3]])
          roofBits.push(paint(flat(new CylinderGeometry(1.1, 1.1, foot - 3, 6).translate(px, (foot - 3) / 2, pz)), WHT));
      } else roofBits.push(boxAt(x0 - o, foot - 2.4, z0 - o, x1 + o, foot + 1.2, z1 + o, WHT));
    } else if (y0 === 0 && !tall && !opt.plain && !opt.round && !pilotis && H > 45 && r2() < 0.75) {
      /* striped shop awnings over the street-facing ground floor */
      awn = true;
      const A1 = lin(r2() < 0.5 ? '#D9773F' : '#B9573A'), A2 = lin('#F4EEE6'), ay = foot - 4, dep = 8;
      for (const onX of [true, false]) {
        if (r2() < 0.25) continue;
        const L = onX ? d : w, n = Math.max(2, Math.floor((L - 10) / 30));
        for (let k = 0; k < n; k++) {
          const a0 = 6 + k * (L - 12) / n + 2, a1 = 6 + (k + 1) * (L - 12) / n - 2;
          for (let t = a0, m = 0; t < a1 - 0.5; t += 5, m++) {
            const t1 = Math.min(a1, t + 5), c = m % 2 ? A1 : A2;
            const g = onX ? new BoxGeometry(dep, 1.2, t1 - t).rotateZ(-0.32).translate(x1 + dep / 2 - 1, ay, z0 + (t + t1) / 2)
                          : new BoxGeometry(t1 - t, 1.2, dep).rotateX(0.32).translate(x0 + (t + t1) / 2, ay, z1 + dep / 2 - 1);
            roofBits.push(paint(flat(g), c));
          }
        }
      }
    }
    if (!tall && !stepped && fac === 1 && !opt.plain && (fc === 'b' || r() < 0.45) && H > 50) {
      /* balconies: a white slab and a glass rail per storey on one or both lit faces */
      const both = r() < 0.4, onX = both || r() < 0.5, p = 5 + r() * 2, m = 4;
      for (let y = y0 + foot + floor; y < h - floor * 0.6; y += floor) {
        if (onX) roofBits.push(boxAt(x1, y - 1.3, z0 + m, x1 + p, y + 1.0, z1 - m, WHT), boxAt(x1 + p - 0.9, y + 1.0, z0 + m, x1 + p, y + 4.6, z1 - m, GLASSB));
        if (!onX || both) roofBits.push(boxAt(x0 + m, y - 1.3, z1, x1 - m, y + 1.0, z1 + p, WHT), boxAt(x0 + m, y + 1.0, z1 + p - 0.9, x1 - m, y + 4.6, z1 + p, GLASSB));
      }
    }
    if (y0 === 0 && !awn && !pilotis && !opt.round && !opt.plain && H > 45 && w > 40 && d > 40 && r2() < 0.7) {
      /* the entrance: a white portal standing proud of the wall, glazed doors,
         a thin canopy over them and a step down to the pavement              */
      const onX = r2() < 0.5, L = onX ? d : w, a0 = onX ? z0 : x0;
      const nb = Math.max(1, Math.floor(L / bay)), cw = L / nb, j = Math.floor(nb / 2), u = a0 + (j + 0.5) * cw;
      const pw = Math.min(26, cw * 0.8), ph = foot - 4, DOOR = lin('#3C4650'), STEP = lin('#E4DCD0');
      const P = (aa, y0_, o0, bb, y1_, o1, c) => roofBits.push(onX ? boxAt(x1 + o0, y0_, aa, x1 + o1, y1_, bb, c) : boxAt(aa, y0_, z1 + o0, bb, y1_, z1 + o1, c));
      P(u - pw / 2 - 2.5, 0, 0, u + pw / 2 + 2.5, ph + 2.5, 3, WHT);
      P(u - pw / 2, 0.8, 3, u + pw / 2, ph, 3.4, DOOR);
      P(u - 0.4, 0.8, 3.3, u + 0.4, ph, 3.6, WHT);
      P(u - pw / 2 - 5, ph + 2.5, 0, u + pw / 2 + 5, ph + 4.3, 13, WHT);
      P(u - pw / 2 - 3, 0, 3, u + pw / 2 + 3, 1.3, 9, STEP);
    }
    if (tall && fac <= 2 && !opt.plain && !opt.nofin && r() < 0.55) {
      /* fins: pilasters in the trim colour running up the lit faces */
      /* on the facade's own bay lines, so a pilaster never cuts a window */
      for (const [L, a0, onX] of [[w, x0, false], [d, z0, true]]) {
        const nb = Math.max(1, Math.floor(L / bay)), cw = L / nb, every = nb > 6 ? 2 : 1;
        for (let j = every; j < nb; j += every) {
          const u = a0 + j * cw;
          roofBits.push(onX ? boxAt(x1 - 0.01, foot, u - 2.2, x1 + 3.2, finTop, u + 2.2, trimC)
                            : boxAt(u - 2.2, foot, z1 - 0.01, u + 2.2, finTop, z1 + 3.2, trimC));
        }
      }
    }
    const [tx0, tz0, tx1, tz1] = top, tw = tx1 - tx0, td = tz1 - tz0;
    /* a roof terrace on some low roofs: the front corner kept clear of plant */
    const terrace = !tall && !opt.plain && !opt.round && H < 200 && tw > 60 && td > 60 && r2() < 0.3;
    if (terrace) ROOF_CLEAR = [tx0 + tw * 0.38, tz0 + td * 0.38, tx1, tz1];
    const heli = tall && !opt.spire && !opt.site && tw > 70 && td > 70 && r2() < 0.35;
    const hx = (tx0 + tx1) / 2, hz = (tz0 + tz1) / 2, he = Math.min(tw, td) * 0.31;
    if (heli) ROOF_CLEAR = [hx - he - 3, hz - he - 3, hx + he + 3, hz + he + 3];
    if (!opt.site) roofStuff(r, tx0, tz0, tx1, tz1, h, rim, heli ? { ...opt, nogarden: true } : opt, false);
    if (terrace) {
      const a0 = tx0 + tw * 0.38 + 3, b0 = tz0 + td * 0.38 + 3, a1 = tx1 - 5, b1 = tz1 - 5, DECK = lin('#C49C76');
      roofBits.push(boxAt(a0, h, b0, a1, h + 1, b1, DECK));
      if (r2() < 0.55 && a1 - a0 > 26 && b1 - b0 > 26) {
        /* a pool with a white coping, loungers along its side */
        const px0 = a0 + 4, px1 = a1 - 4, pz0 = b0 + 4, pz1 = pz0 + Math.min(20, (b1 - b0) * 0.5);
        roofBits.push(boxAt(px0 - 1.6, h + 1, pz0 - 1.6, px1 + 1.6, h + 2, pz1 + 1.6, WHT), boxAt(px0, h + 1, pz0, px1, h + 2.15, pz1, lin('#63B4C2')));
        for (let x = px0 + 1; x + 3.6 < px1 && pz1 + 12 < b1; x += 7.5)
          roofBits.push(boxAt(x, h + 1, pz1 + 5, x + 3.6, h + 2.4, pz1 + 12, WHT), boxAt(x, h + 2.4, pz1 + 10, x + 3.6, h + 4.6, pz1 + 12, WHT));
      } else {
        /* parasols over tables */
        const n = 2 + Math.floor(r2() * 2);
        for (let k = 0; k < n; k++) {
          const ux = a0 + 8 + (a1 - a0 - 16) * r2(), uz = b0 + 8 + (b1 - b0 - 16) * r2();
          roofBits.push(paint(flat(new CylinderGeometry(2.6, 2.6, 0.8, 10).translate(ux, h + 4.2, uz)), WHT),
                        paint(flat(new CylinderGeometry(0.5, 0.5, 12, 5).translate(ux, h + 7, uz)), lin('#E9E4DC')),
                        paint(flat(new ConeGeometry(8, 3.2, 8).translate(ux, h + 13.6, uz)), lin(['#E07A3E', '#F3EBDD', '#C9563A'][k % 3])));
        }
      }
      for (let x = a0 + 3; x < a1 - 3; x += 9) roofBits.push(paint(flat(new IcosahedronGeometry(2.6, 1).scale(1, 0.8, 1).translate(x, h + 3, b1 - 2)), SHRUB));
    }
    /* a helipad on some broad tower roofs: a raised deck on legs */
    if (heli) {
      const e = he, HY = h + 7;
      for (const [sx, sz] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) roofBits.push(boxAt(hx + sx * e * 0.8 - 1, h, hz + sz * e * 0.8 - 1, hx + sx * e * 0.8 + 1, HY, hz + sz * e * 0.8 + 1, PLANTD));
      roofBits.push(boxAt(hx - e, HY, hz - e, hx + e, HY + 1.4, hz + e, lin('#56606A')));
      const ring = new Shape(); ring.absarc(0, 0, e * 0.78, 0, Math.PI * 2, false);
      const hole = new Shape(); hole.absarc(0, 0, e * 0.78 - 2, 0, Math.PI * 2, true); ring.holes.push(hole);
      roofBits.push(paint(flat(new ShapeGeometry(ring, 36).rotateX(-Math.PI / 2).translate(hx, HY + 1.5, hz)), WHT));
      const hw = e * 0.17, hh = e * 0.34, sw = Math.max(1.3, e * 0.045);
      roofBits.push(boxAt(hx - hw - sw, HY + 1.4, hz - hh, hx - hw + sw, HY + 1.6, hz + hh, WHT),
                    boxAt(hx + hw - sw, HY + 1.4, hz - hh, hx + hw + sw, HY + 1.6, hz + hh, WHT),
                    boxAt(hx - hw, HY + 1.4, hz - sw, hx + hw, HY + 1.6, hz + sw, WHT));
      for (const [sx, sz] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) roofBits.push(boxAt(hx + sx * (e - 2) - 1, HY + 1.4, hz + sz * (e - 2) - 1, hx + sx * (e - 2) + 1, HY + 2.6, hz + sz * (e - 2) + 1, lin('#E8873E')));
    }
    if (skyline && !opt.spire && !opt.site && !heli && r2() < 0.45) {
      /* a crown frame: an open grid of beams over the roof, in the trim colour */
      const [a0, b0, a1, b1] = [tx0 + 2, tz0 + 2, tx1 - 2, tz1 - 2], fh = 16 + r2() * 14, fc_ = lin(cl[0] === 'o' ? PAL.o.trim : PAL.w.trim);
      for (const [px_, pz_] of [[a0, b0], [a1, b0], [a0, b1], [a1, b1]]) roofBits.push(boxAt(px_ - 1.6, h, pz_ - 1.6, px_ + 1.6, h + fh, pz_ + 1.6, fc_));
      roofBits.push(boxAt(a0 - 1.6, h + fh - 3, b0 - 1.6, a1 + 1.6, h + fh, b0 + 1.6, fc_), boxAt(a0 - 1.6, h + fh - 3, b1 - 1.6, a1 + 1.6, h + fh, b1 + 1.6, fc_),
                    boxAt(a0 - 1.6, h + fh - 3, b0 - 1.6, a0 + 1.6, h + fh, b1 + 1.6, fc_), boxAt(a1 - 1.6, h + fh - 3, b0 - 1.6, a1 + 1.6, h + fh, b1 + 1.6, fc_));
      for (let t = a0 + 9; t < a1 - 4; t += 9) roofBits.push(boxAt(t - 0.8, h + fh - 2.4, b0, t + 0.8, h + fh - 0.6, b1, fc_));
    }
    if (h > 140 && !opt.spire && !opt.site && !heli && r2() < 0.3) {
      /* radio masts */
      const n = 1 + Math.floor(r2() * 2);
      for (let k = 0; k < n; k++) {
        const mx = tx0 + (tx1 - tx0) * (0.25 + r2() * 0.5), mz = tz0 + (tz1 - tz0) * (0.25 + r2() * 0.5), mh = 22 + r2() * 26;
        roofBits.push(paint(flat(new CylinderGeometry(0.7, 1.1, mh, 5).translate(mx, h + mh / 2, mz)), lin('#7E8186')));
        if (r2() < 0.5) roofBits.push(paint(flat(new CylinderGeometry(3.2, 0.6, 2, 8).rotateZ(0.6).translate(mx + 2, h + mh * 0.6, mz)), lin('#E4E0DA')));
      }
    }
    if (skyline && !opt.nowing && r2() < 0.75) {
      /* a lower wing against one flank, in the other colour, as the painting
         clusters its towers                                                  */
      const onX = r2() < 0.5, span = (onX ? d : w) * (0.5 + r2() * 0.3), out = (onX ? w : d) * (0.45 + r2() * 0.3);
      const hw = y0 + Math.max(floor * 4, Math.round(H * (0.3 + r2() * 0.3) / floor) * floor + floor * 0.3);
      const wk = cl[0] === 'o' ? 'w' : 'o', wc = { r: lin(PAL[wk].wall), l: lin(PAL[r2() < 0.5 ? wk : 'g'].wall), roof: lin(PAL[wk].roof) };
      const wf = r2() < 0.5 ? 2 : 1, wb = wf === 2 ? 18 : 24;
      if (onX) { block(x1 - 2, z0, x1 + out, z0 + span, y0, hw, wc, [wf, floor, wb], lin(PAL[wk].trim), gy); roofStuff(r2, x1, z0, x1 + out, z0 + span, hw, lin(PAL[wk].trim), opt, r2() < 0.4); }
      else { block(x0, z1 - 2, x0 + span, z1 + out, y0, hw, wc, [wf, floor, wb], lin(PAL[wk].trim), gy); roofStuff(r2, x0, z1, x0 + span, z1 + out, hw, lin(PAL[wk].trim), opt, r2() < 0.4); }
    }
    if (!tall && !opt.plain && !terrace && tx1 - tx0 > 45 && tz1 - tz0 > 45 && r() < 0.4) {
      /* a penthouse storey, set back, glazed in ribbons */
      const a = 0.2 + r() * 0.15, b = 0.2 + r() * 0.15;
      const px0 = tx0 + (tx1 - tx0) * a, pz0 = tz0 + (tz1 - tz0) * b, px1 = tx1 - (tx1 - tx0) * 0.12, pz1 = tz1 - (tz1 - tz0) * 0.12;
      block(px0, pz0, px1, pz1, h, h + floor * 0.95, { r: lin(PAL.w.wall), l: lin(PAL.w.wall), roof: lin(PAL.w.roof) }, [2, floor, 9], trimC, h - floor * 1.3);
      roofStuff(r, px0, pz0, px1, pz1, h + floor * 0.95, WHT, opt, true);
    }
    if (opt.vault) {
      /* a barrel roof in orange over a white hall */
      const alongX = w >= d, rad = (alongX ? d : w) * 0.46, len = (alongX ? w : d) * 0.9;
      const g = new CylinderGeometry(rad, rad, len, 24, 1, false, -Math.PI / 2, Math.PI).scale(1, 1, 0.55);
      if (alongX) g.rotateZ(Math.PI / 2);
      g.rotateX(-Math.PI / 2);
      roofBits.push(paint(flat(g.translate(cx, h, cz)), lin('#D9773F')));
    }
    if (opt.crown) roofBits.push(boxAt(x0 + w * 0.2, h, z0 + d * 0.2, x1 - w * 0.15, h + 34, z1 - d * 0.15, lin('#D77743')));
    if (opt.spire) {
      const sx = (tx0 + tx1) / 2 - w * 0.06, sz = (tz0 + tz1) / 2 - d * 0.06, sh = opt.spire;
      spireBits.push(paint(flat(new CylinderGeometry(4.5, 6.5, 22, 8).translate(sx, h + 11, sz)), lin('#C9C3BB')));
      spireBits.push(paint(flat(new CylinderGeometry(1.2, 3.2, sh, 6).translate(sx, h + 22 + sh / 2, sz)), lin('#B4582E')));
    }
  });
  const bGeo = new BufferGeometry();
  bGeo.setAttribute('position', new BufferAttribute(new Float32Array(bPos), 3));
  bGeo.setAttribute('normal', new BufferAttribute(new Float32Array(bNor), 3));
  bGeo.setAttribute('color', new BufferAttribute(new Float32Array(bCol), 3));
  bGeo.setAttribute('fac', new BufferAttribute(new Float32Array(bFac), 4));
  bGeo.setAttribute('bnd', new BufferAttribute(new Float32Array(bBnd), 4));
  bGeo.setAttribute('trim', new BufferAttribute(new Float32Array(bTrim), 4));
  const facadeMat = new MeshLambertMaterial({ vertexColors: true });
  facadeMat.onBeforeCompile = (s) => {
    s.vertexShader = 'attribute vec4 fac; attribute vec4 bnd; attribute vec4 trim;\nvarying vec4 vFac; varying vec4 vBnd; varying vec4 vTrim; varying vec3 vW; varying vec3 vWN;\n' +
      s.vertexShader.replace('#include <worldpos_vertex>', '#include <worldpos_vertex>\n vW = (modelMatrix * vec4(transformed, 1.0)).xyz; vWN = normal; vFac = fac; vBnd = bnd; vTrim = trim;');
    s.fragmentShader = 'varying vec4 vFac; varying vec4 vBnd; varying vec4 vTrim; varying vec3 vW; varying vec3 vWN;\n' +
      `float box1(float x, float a, float b, float w){ return smoothstep(a - w, a + w, x) - smoothstep(b - w, b + w, x); }
       float hash(vec2 p){ return fract(sin(dot(p, vec2(41.3, 289.1))) * 43758.5); }\n` +
      s.fragmentShader.replace('#include <color_fragment>', `#include <color_fragment>
      {
        float style = vFac.x, fl = vFac.y, bay = vFac.z, y0 = vFac.w, y1 = vTrim.w;
        vec3 trimC = vTrim.rgb;
        if (style < -0.5) {
          /* roof: parapet shadow along the rim, a faint panel grid */
          float e = min(min(vW.x - vBnd.x, vBnd.z - vW.x), min(vW.z - vBnd.y, vBnd.w - vW.z));
          diffuseColor.rgb *= mix(0.86, 1.0, smoothstep(2.5, 9.0, e));
          vec2 g = abs(fract(vW.xz / 26.0) - 0.5);
          diffuseColor.rgb *= 1.0 - 0.025 * (1.0 - smoothstep(0.46, 0.5, max(g.x, g.y)));
        } else {
          bool alongX = abs(vWN.z) > 0.5;
          float u = alongX ? vW.x : vW.z;
          float u0 = alongX ? vBnd.x : vBnd.y, u1 = alongX ? vBnd.z : vBnd.w;
          float lu = u - u0, W = u1 - u0, y = vW.y - y0, H = y1 - y0;
          float aa = fwidth(u) * 0.8 + 0.001, ay = fwidth(y) * 0.8 + 0.001;
          vec3 glassD = vec3(0.016, 0.020, 0.026), glassL = vec3(0.20, 0.235, 0.27);
          float side = abs(vWN.x) > 0.5 ? 1.0 : 0.0;          /* the lit, right-facing walls reflect more sky */
          float foot = fl * 1.25;                            /* storefront storey */
          float top = H - fl * 0.55;                         /* parapet band */
          float n = floor(max(y - foot, 0.0) / fl);
          float fy = mod(y - foot, fl);
          float nb = max(1.0, floor(W / bay));
          float cw = W / nb, cu = mod(lu, cw);
          float win = 0.0, mull = 0.0, acc = 0.0;
          float vr = floor(style / 10.0 + 0.001); style -= vr * 10.0;
          float mid = abs(lu - W * 0.5), band = 1.0 - smoothstep(W * 0.085 - aa, W * 0.085 + aa, mid);
          float body = step(foot, y) * (1.0 - step(top, y));
          if (style > 3.5) {               /* curtain wall: big glass panes, light mullions, faint floor lines */
            float vb = 1.0 - box1(cu, 0.6, cw - 0.6, aa);
            float hb = 1.0 - box1(mod(y - foot, fl * 3.0), 0.8, fl * 3.0 - 0.2, ay);
            win = (1.0 - max(vb * 0.55, hb * 0.5)) * step(foot, y) * (1.0 - step(top, y));
          } else if (style > 2.5) {        /* slots of glass running the height of the wall */
            win = box1(cu, cw * 0.32, cw * 0.68, aa) * step(foot, y) * (1.0 - step(top, y));
            win *= 1.0 - 0.3 * (1.0 - box1(fy, 1.0, fl - 1.0, ay));
            win *= 0.88;
          } else if (style > 1.5) {        /* ribbon windows */
            win = box1(fy, fl * (vr > 1.5 ? 0.34 : 0.22), fl * (vr > 1.5 ? 0.8 : 0.88), ay) * body;
            mull = 1.0 - box1(mod(lu, bay * 0.5), 0.45, bay * 0.5 - 0.45, aa);
            win *= 1.0 - mull * 0.55;
            if (vr > 0.5 && vr < 1.5) acc = (1.0 - box1(mod(lu, bay), 1.3, bay - 1.3, aa)) * body;   /* fins */
          } else if (style > 0.5) {        /* punched windows, in several manners */
            float wx = box1(cu, cw * 0.17, cw * 0.83, aa), wy = box1(fy, fl * 0.26, fl * 0.84, ay);
            if (vr > 0.5 && vr < 1.5) wx = box1(cu, cw * 0.1, cw * 0.44, aa) + box1(cu, cw * 0.56, cw * 0.9, aa);
            else if (vr > 1.5 && vr < 2.5) { wx = box1(cu, cw * 0.06, cw * 0.94, aa) * smoothstep(0.7 - aa, 0.7 + aa, abs(cu - cw * 0.5)); wy = box1(fy, fl * 0.3, fl * 0.8, ay); }
            win = wx * wy * body;
            if (vr > 2.5 && vr < 3.5 && W > 55.0) win = max(win * (1.0 - band), band * (1.0 - step(top, y)) * step(2.0, y) * (0.78 + 0.22 * box1(fy, 1.0, fl - 1.0, ay)));
            if (vr > 3.5 && vr < 4.5 && W > 55.0) { acc = band * (1.0 - step(top, y)); win *= 1.0 - band; }
            if (vr > 4.5) {
              float ce = 1.0 - smoothstep(cw * 0.85 - aa, cw * 0.85 + aa, min(lu, W - lu));
              win = max(win, ce * body * box1(fy, fl * 0.1, fl * 0.94, ay));
            }
          }
          /* the glass: dark, with a band of reflected sky that shifts floor to floor */
          float refl = 0.12 + 0.3 * hash(vec2(n, floor(lu / cw) + vBnd.x)) + side * 0.18;
          float grad = clamp(fy / fl, 0.0, 1.0);
          vec3 glass = mix(glassD, glassL, refl * (0.55 + 0.45 * grad));
          if (style > 3.5) glass = mix(glass, vec3(0.46, 0.52, 0.58), 0.3 + 0.25 * side + 0.3 * clamp(y / max(H, 1.0), 0.0, 1.0));
          if (style > 2.5 && style < 3.5) glass = mix(glassD, glassL * 1.35, 0.35 + 0.5 * clamp(y / max(H, 1.0), 0.0, 1.0) + side * 0.2);
          /* window reveals: a thin light frame round each opening */
          vec3 col = diffuseColor.rgb;
          col = mix(col, trimC, acc * 0.92);
          col = mix(col, glass, win);
          /* storefront: a dark glazed band with piers */
          float shop = (1.0 - step(foot - fl * 0.15, y)) * box1(mod(lu, cw), 1.5, cw - 1.5, aa) * step(2.0, y);
          col = mix(col, mix(glassD, glassL, 0.35 + side * 0.2), shop * 0.92);
          /* trim: corners and the parapet band carry the second colour */
          float edge = min(lu, W - lu);
          float t = max(1.0 - smoothstep(3.6 - aa, 3.6 + aa, edge), smoothstep(top - ay, top + ay, y) * (style > 3.5 ? 1.0 : 0.6));
          col = mix(col, trimC, t * 0.85);
          /* slab edges between floors, faintly, on solid walls */
          col *= 1.0 - 0.06 * (1.0 - box1(fy, 0.8, fl - 0.8, ay)) * (1.0 - win) * step(foot, y);
          /* ground contact: a little occlusion at the foot */
          col *= mix(0.74, 1.0, smoothstep(0.0, 26.0, vW.y));
          diffuseColor.rgb = col;
        }
      }`);
  };
  const bMesh = new Mesh(bGeo, facadeMat);
  bMesh.castShadow = bMesh.receiveShadow = true;
  bMesh.matrixAutoUpdate = false;
  scene.add(bMesh);
  addStatic(roofBits, plainMat());
  addStatic(spireBits, plainMat());

  /* ── ground: the slab, its skirt, roads, water, grass ────── */
  const shapeOf = (pts) => new Shape(pts.map(([x, z]) => ({ x, y: -z })));
  const layer = (polys, hex, y, order) => {
    const geos = polys.filter((p) => p.length > 2).map((p) => {
      const g = new ShapeGeometry(shapeOf(p)).rotateX(-Math.PI / 2).translate(0, y, 0);
      return paint(flat(g), lin(hex));
    });
    const m = addStatic(geos, plainMat(), { cast: false, order });
    return m;
  };
  {
    /* the slab's far edge runs up behind the skyline; fade it into the sky
       there so its outline never shows between the towers */
    const m = layer([SLAB], '#E5E0D9', 0, 0);
    m.material.transparent = true;
    m.material.onBeforeCompile = (sh) => {
      sh.vertexShader = 'varying float vFy; varying vec2 vXZ;\n' + sh.vertexShader.replace('#include <worldpos_vertex>',
        '#include <worldpos_vertex>\n vec4 wq = modelMatrix * vec4(transformed, 1.0); vFy = 1080.0 + 0.35355 * (wq.x + wq.z); vXZ = wq.xz;');
      /* the open ground is paving, not a blank sheet: large pale slabs with
         faint joints, and a slow wash of tone across the city             */
      sh.fragmentShader = 'varying float vFy; varying vec2 vXZ;\n' + sh.fragmentShader
        .replace('#include <color_fragment>', `#include <color_fragment>
          { vec2 g = abs(fract(vXZ / 34.0) - 0.5) * 34.0; float aw = fwidth(vXZ.x) * 0.9;
            float l = 1.0 - smoothstep(0.55 - aw, 0.55 + aw, min(g.x, g.y));
            float n = sin(vXZ.x * 0.013) * sin(vXZ.y * 0.011) + sin(vXZ.x * 0.0041 + 1.3) * sin(vXZ.y * 0.0057 + 0.7);
            diffuseColor.rgb *= (1.0 - 0.05 * l) * (1.0 + 0.02 * n); }`)
        .replace('#include <opaque_fragment>', 'diffuseColor.a *= smoothstep(600.0, 780.0, vFy);\n#include <opaque_fragment>');
    };
  }
  /* skirt: the slab's cut front face, as the painting drew it */
  {
    const p = [], c = [];
    const top = lin('#CDB9A0'), bot = lin('#AC967C');
    for (let i = 0; i < SKIRT.length - 1; i++) {
      const [ax, az] = SKIRT[i], [bx, bz] = SKIRT[i + 1];
      const D = 58;
      p.push(ax, 0, az, bx, 0, bz, bx, -D, bz, ax, 0, az, bx, -D, bz, ax, -D, az);
      c.push(...top, ...top, ...bot, ...top, ...bot, ...bot);
    }
    const g = new BufferGeometry();
    g.setAttribute('position', new BufferAttribute(new Float32Array(p), 3));
    g.setAttribute('color', new BufferAttribute(new Float32Array(c), 3));
    g.computeVertexNormals();
    addStatic([g], new MeshLambertMaterial({ vertexColors: true, side: DoubleSide }), { cast: false });
    /* the front is not one flat cut: stepped plinths stand out from it, and
       lamp posts line the edge, as in the painting */
    const [sx0, sz0] = SKIRT[0], [sx1, sz1] = SKIRT[SKIRT.length - 1];
    const len = Math.hypot(sx1 - sx0, sz1 - sz0), dx = (sx1 - sx0) / len, dz = (sz1 - sz0) / len;
    const r = rng(909), bits = [], tans = ['#DCC9B2', '#D5C0A6', '#E2D2BE', '#C9B396'].map(lin);
    /* bastions: blocks of the wall that stand forward of it, paved on top,
       some with a step down to a lower ledge; low plinths between them */
    const pave = lin('#E9DCCB');
    for (let t = 60 + r() * 80; t < len - 160; t += 120 + r() * 220) {
      const L = 90 + r() * 150, P = 28 + r() * 30, top = r() < 0.3 ? -14 : 0;
      const at_ = (s_, o) => [sx0 + dx * s_ + Math.SQRT1_2 * o, sz0 + dz * s_ + Math.SQRT1_2 * o];
      const [cx, cz] = at_(t + L / 2, P / 2 - 2);
      bits.push(paint(flat(new BoxGeometry(L, top + 58, P).rotateY(Math.PI / 4).translate(cx, (top - 58) / 2, cz)), tans[Math.floor(r() * 4)]));
      bits.push(paint(flat(new BoxGeometry(L - 4, 1.2, P - 4).rotateY(Math.PI / 4).translate(cx, top + 0.6, cz)), pave));
      if (r() < 0.5) {
        const L2 = L * (0.3 + r() * 0.3), [c2x, c2z] = at_(t + (r() < 0.5 ? L2 / 2 : L - L2 / 2), P + 7);
        bits.push(paint(flat(new BoxGeometry(L2, 58 - 26, 18).rotateY(Math.PI / 4).translate(c2x, -26 - (58 - 26) / 2, c2z)), tans[Math.floor(r() * 4)]));
      }
      t += L;
      const L3 = 30 + r() * 60, [c3x, c3z] = at_(t + 20 + L3 / 2, 5);
      bits.push(paint(flat(new BoxGeometry(L3, 22, 10).rotateY(Math.PI / 4).translate(c3x, -58 + 11, c3z)), tans[3]));
    }
    for (let t = 70; t < len - 40; t += 170 + r() * 60) {
      const px = sx0 + dx * t - Math.SQRT1_2 * 6, pz = sz0 + dz * t - Math.SQRT1_2 * 6;
      bits.push(paint(flat(new CylinderGeometry(1.4, 1.8, 46, 6).translate(px, 23, pz)), lin('#B8673A')));
      bits.push(paint(flat(new SphereGeometry(3, 8, 6).translate(px, 47, pz)), lin('#F3E6CF')));
    }
    addStatic(bits, plainMat(), { cast: true });
  }
  /* roads: centre lines (the cars' own lanes, and the painting's straight
     streets), turned into ribbons: a pale kerb band, the asphalt, a dashed
     centre line. Viaducts are the same ribbon on a deck with parapets and
     piers.                                                                  */
  const smooth = (p) => {
    let q = p.map((v) => v.slice());
    for (let pass = 0; pass < 2; pass++)
      q = q.map((v, i) => (i === 0 || i === q.length - 1 ? v : v.map((c, k) => 0.25 * q[i - 1][k] + 0.5 * c + 0.25 * q[i + 1][k])));
    return q;
  };
  const resample = (p, step = 12) => {
    const out = [];
    for (let i = 0; i < p.length - 1; i++) {
      const p0 = p[Math.max(0, i - 1)], p1 = p[i], p2 = p[i + 1], p3 = p[Math.min(p.length - 1, i + 2)];
      const n = Math.max(1, Math.ceil(Math.hypot(p2[0] - p1[0], p2[1] - p1[1]) / step));
      for (let k = 0; k < n; k++) {
        const t = k / n;
        const cr = (a, b, c, d) => 0.5 * (2 * b + (-a + c) * t + (2 * a - 5 * b + 4 * c - d) * t * t + (-a + 3 * b - 3 * c + d) * t * t * t);
        out.push([cr(p0[0], p1[0], p2[0], p3[0]), cr(p0[1], p1[1], p2[1], p3[1])]);
      }
    }
    out.push(p[p.length - 1].slice());
    return out;
  };
  /* the two edges of a centre line, offset by +-w/2 */
  const edges = (p, w) => p.map((v, i) => {
    const a = p[Math.max(0, i - 1)], b = p[Math.min(p.length - 1, i + 1)];
    let tx = b[0] - a[0], tz = b[1] - a[1]; const l = Math.hypot(tx, tz) || 1; tx /= l; tz /= l;
    return [[v[0] - tz * w / 2, v[1] + tx * w / 2], [v[0] + tz * w / 2, v[1] - tx * w / 2], [tx, tz]];
  });
  function strip(p, w, y, rgb) {
    const e = edges(p, w), pos = [], nor = [];
    for (let i = 0; i < e.length - 1; i++) {
      const [l0, r0] = e[i], [l1, r1] = e[i + 1];
      pos.push(l0[0], y, l0[1], r0[0], y, r0[1], l1[0], y, l1[1], r0[0], y, r0[1], r1[0], y, r1[1], l1[0], y, l1[1]);
    }
    for (let k = 0; k < pos.length / 3; k++) nor.push(0, 1, 0);
    const g = new BufferGeometry();
    g.setAttribute('position', new BufferAttribute(new Float32Array(pos), 3));
    g.setAttribute('normal', new BufferAttribute(new Float32Array(nor), 3));
    return paint(g, rgb);
  }
  /* a vertical band along one edge of a centre line (a parapet, a deck's side) */
  function wall(p, w, side, y0, y1, rgb) {
    const e = edges(p, w), pos = [], nor = [];
    for (let i = 0; i < e.length - 1; i++) {
      const a = e[i][side], b = e[i + 1][side], [tx, tz] = e[i][2];
      const nx = side ? tz : -tz, nz = side ? -tx : tx;
      pos.push(a[0], y0, a[1], b[0], y0, b[1], b[0], y1, b[1], a[0], y0, a[1], b[0], y1, b[1], a[0], y1, a[1]);
      for (let k = 0; k < 6; k++) nor.push(nx, 0, nz);
    }
    const g = new BufferGeometry();
    g.setAttribute('position', new BufferAttribute(new Float32Array(pos), 3));
    g.setAttribute('normal', new BufferAttribute(new Float32Array(nor), 3));
    return paint(g, rgb);
  }
  function dashes(p, y, rgb, out) {
    let s = 0, on = 6;
    for (let i = 0; i < p.length - 1; i++) {
      const a = p[i], b = p[i + 1], l = Math.hypot(b[0] - a[0], b[1] - a[1]);
      if (s % 34 < 17 && i > on && i < p.length - on) out.push(strip([a, b], 2.4, y, rgb));
      s += l;
    }
  }
  /* the painting's other streets: flat grey ground between the blocks */
  if (STREETS && STREETS.length) {
    layer(STREETS, '#8F949A', 0.45, 1);
    /* parking: on the broader grey lots, a row of parked cars nose to the kerb,
       with painted bay lines                                                 */
    const pr = rng(4242), parked = [], bays = [];
    const PCOL = ['#F4F1EA', '#E9B23C', '#D8763A', '#9AA6A8', '#7E97A3', '#B8452F', '#5A5F68', '#EDE6D6'].map(lin);
    const GL = lin('#2A3138');
    let total = 0;
    for (const p of STREETS) {
      const xs = p.map((q) => q[0]), zs = p.map((q) => q[1]);
      const x0 = Math.min(...xs), x1 = Math.max(...xs), z0 = Math.min(...zs), z1 = Math.max(...zs), w = x1 - x0, d = z1 - z0;
      if (p.length !== 4 || Math.min(w, d) < 44 || Math.max(w, d) < 70 || pr() < 0.35 || total > 170) continue;
      const hits = (q) => { const a = q.map((v) => v[0]), b = q.map((v) => v[1]); return Math.min(...a) < x1 && Math.max(...a) > x0 && Math.min(...b) < z1 && Math.max(...b) > z0; };
      if ((WATER || []).some(hits) || BUILDINGS.some((b) => b[0] < x1 && b[2] > x0 && b[1] < z1 && b[3] > z0)) continue;
      const nearRoad = [[x0, z0], [x1, z0], [x0, z1], [x1, z1], [(x0 + x1) / 2, (z0 + z1) / 2]].some(([px, pz]) => ROADS.some((r) => {
        for (let k = 0; k < r.p.length - 1; k++) {
          const [ax, az] = r.p[k], [bx, bz] = r.p[k + 1], vx = bx - ax, vz = bz - az, l2 = vx * vx + vz * vz || 1;
          const t = Math.max(0, Math.min(1, ((px - ax) * vx + (pz - az) * vz) / l2));
          if (Math.hypot(px - ax - vx * t, pz - az - vz * t) < r.w / 2 + 14) return true;
        }
        return false;
      }));
      if (nearRoad) continue;
      const alongX = w >= d, L = alongX ? w : d;
      for (const sd of (Math.min(w, d) > 80 ? [0, 1] : [0])) {
        for (let t = 8; t + 15 < L - 6; t += 17) {
          const cx = alongX ? x0 + t + 7.5 : (sd ? x1 - 19 : x0 + 19), cz = alongX ? (sd ? z1 - 19 : z0 + 19) : z0 + t + 7.5;
          const lx = alongX ? x0 + t : (sd ? x1 - 36 : x0 + 2), lz = alongX ? (sd ? z1 - 36 : z0 + 2) : z0 + t;
          bays.push(alongX ? strip([[lx, lz], [lx, lz + 34]], 1.2, 0.75, lin('#EDE9E1')) : strip([[lx, lz], [lx + 34, lz]], 1.2, 0.75, lin('#EDE9E1')));
          if (pr() < 0.3) continue;
          const c = PCOL[Math.floor(pr() * PCOL.length)], rot = alongX ? Math.PI / 2 : 0;
          const car = (gw, gh, gd, y) => paint(flat(new BoxGeometry(gw, gh, gd).rotateY(rot).translate(cx, y, cz)), c);
          parked.push(car(28, 5, 13, 4.5), paint(flat(new BoxGeometry(14, 4, 11.4).rotateY(rot).translate(cx, 9, cz)), GL), car(12, 1, 11, 11.4));
          total++;
        }
      }
    }
    addStatic(bays, new MeshLambertMaterial({ vertexColors: true, side: DoubleSide }), { cast: false, order: 2 });
    addStatic(parked, plainMat(), { cast: true });
  }
  /* paved courts in dusty terracotta, with a white kerb and a ring drawn on the paving */
  if (LAND.courts && LAND.courts.length) {
    layer(LAND.courts, '#CBA584', 0.5, 1);
    const cg = [], CW = lin('#F1ECE4');
    for (const c of LAND.courts) {
      for (let i = 0; i < c.length; i++) cg.push(strip([c[i], c[(i + 1) % c.length]], 4, 1.4, CW));
      const cx = c.reduce((a, q) => a + q[0], 0) / c.length, cz = c.reduce((a, q) => a + q[1], 0) / c.length;
      const sh = new Shape(); sh.absarc(0, 0, 46, 0, Math.PI * 2, false);
      const ho = new Shape(); ho.absarc(0, 0, 43, 0, Math.PI * 2, true); sh.holes.push(ho);
      cg.push(paint(flat(new ShapeGeometry(sh, 40).rotateX(-Math.PI / 2).translate(cx + 30, 0.9, cz + 20)), CW));
    }
    addStatic(cg, new MeshLambertMaterial({ vertexColors: true, side: DoubleSide }), { cast: false, order: 2 });
  }
  const FOUNT_W = FOUNTAINS.map((f) => ground(f.x, f.y));
  /* plazas: warm paving with a brick grid, edged in white */
  if (PLAZA && PLAZA.length) {
    const geos = PLAZA.map((p) => paint(flat(new ShapeGeometry(shapeOf(p)).rotateX(-Math.PI / 2).translate(0, 0.3, 0)), lin('#E9D0B8')));
    const pm = new MeshLambertMaterial({ vertexColors: true, side: DoubleSide });
    pm.onBeforeCompile = (sh) => {
      sh.vertexShader = 'varying vec3 vWP;\n' + sh.vertexShader.replace('#include <worldpos_vertex>', '#include <worldpos_vertex>\n vWP = (modelMatrix * vec4(transformed, 1.0)).xyz;');
      sh.fragmentShader = 'varying vec3 vWP;\n' + sh.fragmentShader.replace('#include <color_fragment>', `#include <color_fragment>
        { vec2 g = abs(fract(vWP.xz / 22.0) - 0.5) * 22.0; float a = fwidth(vWP.x) * 0.9;
          float l = 1.0 - smoothstep(0.7 - a, 0.7 + a, min(g.x, g.y));
          diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.62, 0.33, 0.19), l * 0.55); }`);
    };
    addStatic(geos, pm, { cast: false, order: 1 });
    /* street furniture: round planters at the corners, benches along the sides */
    const fr = rng(727), fur = [], PW = lin('#F1ECE4'), PB = lin('#B2643A'), PS = lin('#477434');
    for (const p of PLAZA) {
      const xs = p.map((q) => q[0]), zs = p.map((q) => q[1]);
      const x0 = Math.min(...xs), x1 = Math.max(...xs), z0 = Math.min(...zs), z1 = Math.max(...zs), w = x1 - x0, d = z1 - z0;
      if (w < 50 || d < 50) continue;
      for (const [cx, cz] of [[x0 + 10, z0 + 10], [x1 - 10, z0 + 10], [x0 + 10, z1 - 10], [x1 - 10, z1 - 10]]) {
        if (fr() < 0.35) continue;
        fur.push(paint(flat(new CylinderGeometry(6, 5.2, 5, 12).translate(cx, 2.5, cz)), PW),
                 paint(flat(new IcosahedronGeometry(5.5, 1).scale(1, 0.8, 1).translate(cx, 8, cz)), PS));
      }
      const alongX = w >= d, L = alongX ? w : d;
      for (let t = 34; t < L - 34; t += 46 + fr() * 30) {
        for (const sd of [0, 1]) {
          if (fr() < 0.4) continue;
          const bx = alongX ? x0 + t : (sd ? x1 - 9 : x0 + 9), bz = alongX ? (sd ? z1 - 9 : z0 + 9) : z0 + t;
          const g = alongX ? [16, 4.5] : [4.5, 16];
          fur.push(boxAt(bx - g[0] / 2, 3, bz - g[1] / 2, bx + g[0] / 2, 4.4, bz + g[1] / 2, PB),
                   boxAt(bx - g[0] / 2 + 1, 0, bz - g[1] / 2 + 1, bx + g[0] / 2 - 1, 3, bz + g[1] / 2 - 1, PW));
        }
      }
      if (w >= 60 && d >= 60 && fr() < 0.75) {
        /* a café spilling onto the paving: parasols over tables and chairs */
        const n = 1 + Math.floor(fr() * 3), CH = lin('#4E555C'), TOPC = lin('#F4F0EA');
        const placed = [];
        for (let k = 0; k < n * 3 && placed.length < n; k++) {
          const ux = x0 + 24 + (w - 48) * fr(), uz = z0 + 24 + (d - 48) * fr();
          if (TREES.some((t) => Math.abs(t[0] - ux) < 15 && Math.abs(t[1] - uz) < 15)) continue;
          if (FOUNT_W.some((f) => Math.hypot(f.x - ux, f.z - uz) < 48)) continue;
          if (placed.some(([qx, qz]) => Math.hypot(qx - ux, qz - uz) < 22)) continue;
          placed.push([ux, uz]);
          fur.push(paint(flat(new CylinderGeometry(3, 3, 0.7, 12).translate(ux, 4.4, uz)), TOPC),
                   paint(flat(new CylinderGeometry(0.6, 0.9, 4.2, 6).translate(ux, 2.1, uz)), CH),
                   paint(flat(new CylinderGeometry(0.45, 0.45, 13, 5).translate(ux, 6.5, uz)), TOPC),
                   paint(flat(new ConeGeometry(9, 3.4, 8).translate(ux, 14.2, uz)), lin(['#E07A3E', '#F3EBDD', '#C9563A', '#4E9FA3'][Math.floor(fr() * 4)])));
          for (let c = 0; c < 4; c++) {
            const a = c * Math.PI / 2 + 0.4, qx = ux + Math.cos(a) * 5.2, qz = uz + Math.sin(a) * 5.2;
            fur.push(boxAt(qx - 1.3, 0, qz - 1.3, qx + 1.3, 2.8, qz + 1.3, CH));
          }
        }
      }
    }
    addStatic(fur, plainMat(), { cast: true });
  }
  /* raised park decks: a lawn on a cream slab with a railing, on round piers */
  for (const dk of LAND.decks || []) {
    const [x0, z0, x1, z1] = dk.b, h = dk.h, g = [], FAS = lin('#E8DCCB'), PIER = lin('#E1D9CE');
    g.push(boxAt(x0, h - 13, z0, x1, h, z1, FAS), boxAt(x0 - 1.5, h - 15, z0 - 1.5, x1 + 1.5, h - 12, z1 + 1.5, lin('#CDBFAD')));
    g.push(boxAt(x0 + 6, h, z0 + 6, x1 - 6, h + 2.6, z1 - 6, lin('#82A94A')));
    const edge = (ax, az, bx, bz) => {
      const L = Math.hypot(bx - ax, bz - az), n = Math.max(2, Math.round(L / 8));
      for (let k = 0; k <= n; k++) { const u = k / n, x = ax + (bx - ax) * u, z = az + (bz - az) * u; g.push(boxAt(x - 0.6, h, z - 0.6, x + 0.6, h + 7.5, z + 0.6, WHT)); }
      g.push(boxAt(Math.min(ax, bx) - 0.8, h + 6.6, Math.min(az, bz) - 0.8, Math.max(ax, bx) + 0.8, h + 7.8, Math.max(az, bz) + 0.8, WHT));
    };
    edge(x0 + 1.5, z1 - 1.5, x1 - 1.5, z1 - 1.5); edge(x1 - 1.5, z0 + 1.5, x1 - 1.5, z1 - 1.5); edge(x0 + 1.5, z0 + 1.5, x1 - 1.5, z0 + 1.5); edge(x0 + 1.5, z0 + 1.5, x0 + 1.5, z1 - 1.5);
    for (const [cx, cz] of dk.cols) {
      g.push(paint(flat(new CylinderGeometry(7, 8, h - 15, 14).translate(cx, (h - 15) / 2, cz)), PIER));
      g.push(paint(flat(new CylinderGeometry(10, 7, 5, 14).translate(cx, h - 17.5, cz)), PIER));
    }
    const dr = rng(515);
    for (let k = 0; k < 6; k++) {
      const sx = x0 + 12 + (x1 - x0 - 24) * dr(), sz = z0 + 12 + (z1 - z0 - 24) * dr(), rr = 3.5 + dr() * 3;
      g.push(paint(flat(new IcosahedronGeometry(rr, 1).scale(1.3, 0.8, 1).translate(sx, h + 2.6 + rr * 0.7, sz)), lin(dr() < 0.5 ? '#5E6B34' : '#6F7C3A')));
    }
    addStatic(g, plainMat(), { cast: true });
  }
  /* lawn plots: raised beds with a white kerb, as the painting's blocks are */
  if (GRASS && GRASS.length) {
    const top = [], side = [], kerbs = [];
    const KC = lin('#EFE9E0'), KS = lin('#D9D1C6'), LC = lin('#8DB250');
    const khOf = (p) => {
      const xs = p.map((q) => q[0]), zs = p.map((q) => q[1]), m = Math.max(Math.max(...xs) - Math.min(...xs), Math.max(...zs) - Math.min(...zs));
      return p.length === 4 && m < 170 && rng(Math.floor(Math.abs(p[0][0] * 3 + p[0][1] * 7)) % 99991 + 1)() < 0.35 ? 11 : 3.2;
    };
    for (const p of GRASS) {
      const KH = khOf(p), kw = KH > 5 ? 4.6 : 3.2;
      top.push(paint(flat(new ShapeGeometry(shapeOf(p)).rotateX(-Math.PI / 2).translate(0, KH, 0)), LC));
      const pos = [], nor = [];
      for (let i = 0; i < p.length; i++) {
        const [ax, az] = p[i], [bx, bz] = p[(i + 1) % p.length];
        const l = Math.hypot(bx - ax, bz - az) || 1, nx = (bz - az) / l, nz = -(bx - ax) / l;
        pos.push(ax, 0, az, bx, 0, bz, bx, KH + 0.4, bz, ax, 0, az, bx, KH + 0.4, bz, ax, KH + 0.4, az);
        for (let k = 0; k < 6; k++) nor.push(nx, 0, nz);
        kerbs.push(strip([[ax, az], [bx, bz]], kw, KH + 0.45, KC));
      }
      const g = new BufferGeometry();
      g.setAttribute('position', new BufferAttribute(new Float32Array(pos), 3));
      g.setAttribute('normal', new BufferAttribute(new Float32Array(nor), 3));
      side.push(paint(g, KS));
    }
    const both = () => new MeshLambertMaterial({ vertexColors: true, side: DoubleSide });
    addStatic(side, both(), { cast: false, order: 2 });
    addStatic(top, both(), { cast: false, order: 2 });
    addStatic(kerbs, both(), { cast: false, order: 3 });
    /* shrubs and flower beds on the lawns: low clipped bushes, a few beds of
       orange and cream flowers, as the painting dots its parks             */
    const sr_ = rng(828), shr = [], SH = ['#3E6A2D', '#4C7B33', '#5C8B3A'].map(lin), FL = ['#E08A4A', '#F1E3CF', '#D46A3A'].map(lin);
    const PATH = lin('#E6D7C2'), paths = [];
    for (const p of GRASS) {
      const xs = p.map((q) => q[0]), zs = p.map((q) => q[1]), KH = khOf(p);
      const x0 = Math.min(...xs), x1 = Math.max(...xs), z0 = Math.min(...zs), z1 = Math.max(...zs), w = x1 - x0, d = z1 - z0;
      if (p.length === 4 && w > 50 && d > 50 && (w <= 95 || d <= 95) && sr_() < 0.5) {
        /* a clipped hedge along the lawn's front edges */
        const HG = SH[0], HT = SH[2], hh = 5 + sr_() * 2;
        if (sr_() < 0.8) shr.push(boxAt(x0 + 4, KH, z1 - 8.5, x1 - 4, KH + hh, z1 - 4, HG), boxAt(x0 + 4.4, KH + hh, z1 - 8.1, x1 - 4.4, KH + hh + 0.8, z1 - 4.4, HT));
        if (sr_() < 0.6) shr.push(boxAt(x1 - 8.5, KH, z0 + 4, x1 - 4, KH + hh, z1 - 9, HG), boxAt(x1 - 8.1, KH + hh, z0 + 4.4, x1 - 4.4, KH + hh + 0.8, z1 - 9.4, HT));
      }
      if (p.length === 4 && w > 95 && d > 95 && sr_() < 0.8) {
        /* a footpath across the lawn, sometimes two crossing */
        const px_ = x0 + w * (0.3 + sr_() * 0.4), pz_ = z0 + d * (0.3 + sr_() * 0.4);
        paths.push(strip([[px_, z0 + 1], [px_, z1 - 1]], 7, KH + 0.08, PATH));
        if (sr_() < 0.6) paths.push(strip([[x0 + 1, pz_], [x1 - 1, pz_]], 7, KH + 0.1, PATH));
      }
      if (p.length !== 4 || w < 40 || d < 40) continue;
      const n = Math.min(5, Math.floor(w * d / 2600));
      for (let k = 0; k < n; k++) {
        const cx = x0 + 9 + (w - 18) * sr_(), cz = z0 + 9 + (d - 18) * sr_();
        if (sr_() < 0.7) {
          const rr = 3.5 + sr_() * 3.5;
          shr.push(paint(flat(new IcosahedronGeometry(rr, 1).scale(1.3, 0.8, 1).translate(cx, KH + rr * 0.7, cz)), SH[Math.floor(sr_() * 3)]));
          if (sr_() < 0.5) shr.push(paint(flat(new IcosahedronGeometry(rr * 0.8, 1).scale(1.2, 0.8, 1).translate(cx + rr * 1.4, KH + rr * 0.55, cz - rr * 0.5)), SH[Math.floor(sr_() * 3)]));
        } else {
          const L = 14 + sr_() * 14, alongX = sr_() < 0.5, c = FL[Math.floor(sr_() * 3)];
          const bx = alongX ? L : 7, bz = alongX ? 7 : L;
          shr.push(boxAt(cx - bx / 2 - 1.2, KH, cz - bz / 2 - 1.2, cx + bx / 2 + 1.2, KH + 2.2, cz + bz / 2 + 1.2, KC));
          for (let t = -L / 2 + 3; t <= L / 2 - 3; t += 4.5)
            shr.push(paint(flat(new IcosahedronGeometry(2.4, 0).translate(cx + (alongX ? t : 0), KH + 3.6, cz + (alongX ? 0 : t))), c));
        }
      }
    }
    /* playgrounds on two open lawns: a sand pad, a slide tower, swings, a seesaw */
    {
      /* two open lawns in the foreground, picked by eye (screen px); the pad is
         clamped inside its lawn and kept free of trees and street furniture */
      const pick = [];
      for (const [fx, fy] of [[2469, 1877], [1788, 1738]]) {
        const g = ground(fx, fy), x = g.x, z = g.z;
        const p = GRASS.find((q) => { const xs = q.map((v) => v[0]), zs = q.map((v) => v[1]); return x > Math.min(...xs) && x < Math.max(...xs) && z > Math.min(...zs) && z < Math.max(...zs); });
        if (!p) continue;
        const xs = p.map((v) => v[0]), zs = p.map((v) => v[1]);
        const cx = Math.max(Math.min(...xs) + 25, Math.min(Math.max(...xs) - 25, x)), cz = Math.max(Math.min(...zs) + 25, Math.min(Math.max(...zs) - 25, z));
        pick.push([cx, cz, khOf(p)]);
        FOOTS.push([cx - 24, cz - 24, cx + 24, cz + 24]);
      }
      for (let k = shr.length - 1; k >= 0; k--) {
        shr[k].computeBoundingBox(); const bb = shr[k].boundingBox;
        if (pick.some(([cx, cz]) => bb.max.x > cx - 25 && bb.min.x < cx + 25 && bb.max.z > cz - 25 && bb.min.z < cz + 25)) shr.splice(k, 1);
      }
      const pg = [], OR = lin('#E0733A'), TE = lin('#4FA3A5'), YE = lin('#E9B23C'), RD = lin('#C9563A'), SAND = lin('#E6CFA4');
      for (const [cx, cz, KH] of pick) {
        pg.push(boxAt(cx - 22, KH, cz - 22, cx + 22, KH + 0.9, cz + 22, SAND), boxAt(cx - 23, KH, cz - 23, cx + 23, KH + 0.6, cz + 23, lin('#F1ECE4')));
        const y = KH + 0.9;
        /* slide tower */
        for (const [sx, sz] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) pg.push(boxAt(cx - 12 + sx * 3.5 - 0.6, y, cz - 10 + sz * 3.5 - 0.6, cx - 12 + sx * 3.5 + 0.6, y + 15, cz - 10 + sz * 3.5 + 0.6, OR));
        pg.push(boxAt(cx - 16, y + 8, cz - 14, cx - 8, y + 9, cz - 6, YE));
        pg.push(paint(flat(new ConeGeometry(6.4, 5, 4).rotateY(Math.PI / 4).translate(cx - 12, y + 17.5, cz - 10)), RD));
        pg.push(paint(flat(new BoxGeometry(17, 0.8, 3.4).rotateZ(-0.5).translate(cx - 0.6, y + 4.4, cz - 10)), TE));
        /* swings */
        for (const sz of [-1, 1]) pg.push(boxAt(cx + 4, y, cz + 6 + sz * 9 - 0.6, cx + 5.2, y + 13, cz + 6 + sz * 9 + 0.6, TE));
        pg.push(boxAt(cx + 4, y + 12.4, cz - 3.6, cx + 5.2, y + 13.4, cz + 15.6, TE));
        for (const sz of [-4, 4]) {
          pg.push(boxAt(cx + 4.4, y + 4, cz + 6 + sz - 0.2, cx + 4.8, y + 12.4, cz + 6 + sz + 0.2, lin('#6B7076')));
          pg.push(boxAt(cx + 3, y + 3.4, cz + 6 + sz - 1.8, cx + 6.2, y + 4.2, cz + 6 + sz + 1.8, RD));
        }
        /* seesaw */
        pg.push(boxAt(cx - 14, y, cz + 11, cx - 12, y + 2.6, cz + 13, lin('#6B7076')));
        pg.push(paint(flat(new BoxGeometry(18, 0.8, 2.4).rotateZ(0.16).translate(cx - 13, y + 3.2, cz + 12)), YE));
      }
      addStatic(pg, plainMat(), { cast: true });
    }
    addStatic(shr, plainMat(), { cast: true });
    addStatic(paths, new MeshLambertMaterial({ vertexColors: true, side: DoubleSide }), { cast: false, order: 3 });
  }
  {
    const asphalt = [], kerb = [], dash = [], deck = [], piers = [];
    const A = lin('#8D9297'), K = lin('#EDE7DF'), Dc = lin('#F6F3EC'), Wd = lin('#EDE9E3'), Ws = lin('#D9D4CC');
    ROADS.forEach((r, i) => {
      const p = resample(r.p.length > 2 ? smooth(r.p) : r.p);
      kerb.push(strip(p, r.w + 22, 0.6, K));
      asphalt.push(strip(p, r.w, 0.9 + i * 0.004, A));
      const e = edges(p, r.w - 6);
      dash.push(strip(e.map((v) => v[0]), 1.6, 1.15 + i * 0.004, Dc), strip(e.map((v) => v[1]), 1.6, 1.15 + i * 0.004, Dc));
      dashes(p, 1.2 + i * 0.004, Dc, dash);
    });
    /* zebra crossings: where two roads meet, a band of white bars across each
       road just short of the junction                                        */
    const signals = [];
    {
      const RP = ROADS.map((r) => resample(r.p.length > 2 ? smooth(r.p) : r.p));
      const cum = RP.map((p) => { const c = [0]; for (let i = 1; i < p.length; i++) c.push(c[i - 1] + Math.hypot(p[i][0] - p[i - 1][0], p[i][1] - p[i - 1][1])); return c; });
      const hit = (a, b, c, d) => {
        const r_ = [b[0] - a[0], b[1] - a[1]], s_ = [d[0] - c[0], d[1] - c[1]], den = r_[0] * s_[1] - r_[1] * s_[0];
        if (Math.abs(den) < 1e-6) return null;
        const t = ((c[0] - a[0]) * s_[1] - (c[1] - a[1]) * s_[0]) / den, u = ((c[0] - a[0]) * r_[1] - (c[1] - a[1]) * r_[0]) / den;
        return t >= 0 && t <= 1 && u >= 0 && u <= 1 ? [t, u] : null;
      };
      const ext = (p) => {
        const n = p.length, a = p[0], b = p[1], y = p[n - 2], z = p[n - 1];
        const la = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1, lz = Math.hypot(z[0] - y[0], z[1] - y[1]) || 1;
        return [[a[0] - (b[0] - a[0]) / la * 30, a[1] - (b[1] - a[1]) / la * 30], ...p, [z[0] + (z[0] - y[0]) / lz * 30, z[1] + (z[1] - y[1]) / lz * 30]];
      };
      const done = [];
      const zebra = (i, s0, wOther) => {
        const wantLight = s0 === s0;
        const p = RP[i], c = cum[i], L = c[c.length - 1], w = ROADS[i].w;
        for (const sg of [-1, 1]) {
          const s1 = s0 + sg * (wOther / 2 + 14);
          if (s1 < 8 || s1 > L - 8) continue;
          if (done.some(([j, x, z]) => j === i && Math.hypot(x - s1, z) < 30)) continue;
          done.push([i, s1, 0]);
          let k = 1; while (k < c.length - 1 && c[k] < s1) k++;
          const f = (s1 - c[k - 1]) / Math.max(1e-6, c[k] - c[k - 1]);
          const x = p[k - 1][0] + (p[k][0] - p[k - 1][0]) * f, z = p[k - 1][1] + (p[k][1] - p[k - 1][1]) * f;
          let tx = p[k][0] - p[k - 1][0], tz = p[k][1] - p[k - 1][1]; const tl = Math.hypot(tx, tz) || 1; tx /= tl; tz /= tl;
          for (let o = -w / 2 + 5; o <= w / 2 - 5; o += 6.5) {
            const qx = x - tz * o, qz = z + tx * o;
            dash.push(strip([[qx - tx * 6, qz - tz * 6], [qx + tx * 6, qz + tz * 6]], 3.4, 1.3, Dc));
          }
          if (w >= 30) {
            /* traffic for the junction keeps right: a stop line across its half,
               and an arrow in its lane pointing on                             */
            const sx = x + tx * sg * 12, sz = z + tz * sg * 12, nx = -tz * -sg, nz = tx * -sg;
            dash.push(strip([[sx + nx * 1.5, sz + nz * 1.5], [sx + nx * (w / 2 - 3), sz + nz * (w / 2 - 3)]], 2.6, 1.3, Dc));
            const ax = sx + tx * sg * 22 + nx * w / 4, az = sz + tz * sg * 22 + nz * w / 4, dx = -tx * sg, dz = -tz * sg;
            dash.push(strip([[ax - dx * 7, az - dz * 7], [ax + dx * 3, az + dz * 3]], 1.8, 1.3, Dc));
            const hx = ax + dx * 3, hz = az + dz * 3, g = new BufferGeometry();
            g.setAttribute('position', new BufferAttribute(new Float32Array([hx - nx * 3.4, 1.3, hz - nz * 3.4, hx + dx * 6, 1.3, hz + dz * 6, hx + nx * 3.4, 1.3, hz + nz * 3.4]), 3));
            g.setAttribute('normal', new BufferAttribute(new Float32Array([0, 1, 0, 0, 1, 0, 0, 1, 0]), 3));
            dash.push(paint(g, Dc));
          }
          if (wantLight && sg < 0) {
            /* a signal post on the kerb, its arm reaching over the road */
            const o = w / 2 + 9, lx = x - tz * o, lz = z + tx * o, ang = Math.atan2(tx, tz);
            signals.push(paint(flat(new CylinderGeometry(1.1, 1.4, 34, 6).translate(lx, 17, lz)), lin('#4A4F55')));
            const arm = new Matrix4().makeRotationY(ang).setPosition(lx, 0, lz);
            signals.push(paint(flat(new BoxGeometry(18, 1.4, 1.4).translate(9, 33, 0).applyMatrix4(arm)), lin('#4A4F55')),
                         paint(flat(new BoxGeometry(3.4, 9, 3.4).translate(17, 28, 0).applyMatrix4(arm)), lin('#2F3338')),
                         paint(flat(new BoxGeometry(3.6, 1.8, 3.6).translate(17, 30.5, 0).applyMatrix4(arm)), lin('#D8563A')));
          }
        }
      };
      for (let i = 0; i < RP.length; i++) for (let j = i + 1; j < RP.length; j++) {
        const A = ext(RP[i]), B = ext(RP[j]);
        for (let a = 0; a < A.length - 1; a++) for (let b = 0; b < B.length - 1; b++) {
          const h = hit(A[a], A[a + 1], B[b], B[b + 1]);
          if (!h) continue;
          const si = (a === 0 ? -30 : cum[i][Math.min(a - 1, cum[i].length - 1)]) + h[0] * Math.hypot(A[a + 1][0] - A[a][0], A[a + 1][1] - A[a][1]);
          const sj = (b === 0 ? -30 : cum[j][Math.min(b - 1, cum[j].length - 1)]) + h[1] * Math.hypot(B[b + 1][0] - B[b][0], B[b + 1][1] - B[b][1]);
          zebra(i, si, ROADS[j].w); zebra(j, sj, ROADS[i].w);
        }
      }
    }
    const VA = lin('#9EA2A6'), Wp = lin('#F4F1EC');
    for (const v of VIADUCTS) {
      const p = resample(smooth(v.p)), h = v.h, W = v.w + 16;
      /* the deck: a deep white fascia, a parapet on each side, a pale carriageway */
      deck.push(strip(p, W, h, Wd), strip(p, W, h - 15, Ws));
      deck.push(wall(p, W, 0, h - 15, h + 5, Wd), wall(p, W, 1, h - 15, h + 5, Wd));
      deck.push(wall(p, W - 5, 0, h, h + 5, Wp), wall(p, W - 5, 1, h, h + 5, Wp), strip(p.map((q) => q), 0.01, h + 5, Wp));
      const e = edges(p, W - 2.5);
      deck.push(strip(e.map((q) => q[0]), 2.6, h + 5.05, Wp), strip(e.map((q) => q[1]), 2.6, h + 5.05, Wp));
      asphalt.push(strip(p, v.w, h + 0.3, VA));
      const e2 = edges(p, v.w - 5);
      dash.push(strip(e2.map((q) => q[0]), 1.6, h + 0.55, Dc), strip(e2.map((q) => q[1]), 1.6, h + 0.55, Dc));
      dashes(p, h + 0.6, Dc, dash);
      /* piers: square columns under a cross-head */
      let acc = 50;
      for (let i = 1; i < p.length; i++) {
        acc += Math.hypot(p[i][0] - p[i - 1][0], p[i][1] - p[i - 1][1]);
        if (acc < 105 || i > p.length - 4) continue;
        acc = 0;
        const [tx, tz] = e[i][2], nx = -tz, nz = tx, cx = p[i][0], cz = p[i][1];
        for (const o of [-0.26, 0.26]) {
          const px = cx + nx * W * o, pz = cz + nz * W * o;
          piers.push(boxAt(px - 5, 0, pz - 5, px + 5, h - 15, pz + 5, Ws));
        }
        const hd = new BoxGeometry(W * 0.78, 7, 12).rotateY(-Math.atan2(nz, nx)).translate(cx, h - 18.5, cz);
        piers.push(paint(flat(hd), Wd));
      }
    }
    const stops = [], lampXZ = [];
    /* is a point on some other carriageway, or on the grey streets? */
    const CL = ROADS.map((r) => ({ p: resample(r.p.length > 2 ? smooth(r.p) : r.p, 20), w: r.w }));
    const onCarriage = (x, z, self) => {
      for (let k = 0; k < CL.length; k++) {
        if (k === self) continue;
        const { p, w } = CL[k];
        for (let i = 0; i < p.length - 1; i++) {
          const a = p[i], b = p[i + 1], vx = b[0] - a[0], vz = b[1] - a[1], L2 = vx * vx + vz * vz || 1;
          const t = Math.max(0, Math.min(1, ((x - a[0]) * vx + (z - a[1]) * vz) / L2));
          const dx = x - a[0] - vx * t, dz = z - a[1] - vz * t;
          if (dx * dx + dz * dz < (w / 2 + 5) ** 2) return true;
        }
      }
      for (const q of STREETS) {
        let c = false;
        for (let i = 0, j = q.length - 1; i < q.length; j = i++) {
          const [ax, az] = q[i], [bx, bz] = q[j];
          if ((az > z) !== (bz > z) && x < ax + (z - az) * (bx - ax) / (bz - az)) c = !c;
        }
        if (c) return true;
      }
      return false;
    };
    /* street lamps: tall orange posts with a white lantern, as the painting has them */
    const lamps = [], LO = lin('#C8622C'), LW = lin('#F6EBD8'), lr = rng(515);
    ROADS.forEach((r, ri) => {
      const p = resample(r.p.length > 2 ? smooth(r.p) : r.p, 10), e = edges(p, r.w + 18);
      let acc = 40 + lr() * 60, side = 0;
      for (let i = 1; i < p.length - 1; i++) {
        acc += Math.hypot(p[i][0] - p[i - 1][0], p[i][1] - p[i - 1][1]);
        if (acc < 150) continue;
        acc = lr() * 30; side ^= 1;
        const [x, z] = e[i][side];
        if (FOOTS.some((f) => x > f[0] - 4 && x < f[2] + 4 && z > f[1] - 4 && z < f[3] + 4) || onCarriage(x, z, ri)) continue;
        lampXZ.push([x, z]);
        lamps.push(paint(flat(new CylinderGeometry(1.3, 1.8, 52, 6).translate(x, 26, z)), LO),
                   paint(flat(new BoxGeometry(4.2, 6, 4.2).translate(x, 54, z)), LW),
                   paint(flat(new ConeGeometry(3.6, 3, 4).rotateY(Math.PI / 4).translate(x, 58.5, z)), LO));
      }
    });
    /* bus shelters on the main avenue: a white frame, a glass back, an orange roof */
    {
      const p = resample(smooth(ROADS[0].p), 10), e = edges(p, ROADS[0].w + 30);
      let acc = 260;
      stops.length = 0;
      for (let i = 2; i < p.length - 2; i++) {
        acc += Math.hypot(p[i][0] - p[i - 1][0], p[i][1] - p[i - 1][1]);
        if (acc < 560) continue;
        acc = 0;
        const [x, z] = e[i][i % 2], [tx, tz] = e[i][2], ang = -Math.atan2(tz, tx), sg = i % 2 ? -1 : 1;
        stops.push([x, z]);
        const M = new Matrix4().makeRotationY(ang).setPosition(x, 0, z);
        const part = (sx, sy, sz, px, py, pz, rgb) => lamps.push(paint(flat(new BoxGeometry(sx, sy, sz).translate(px, py, pz).applyMatrix4(M)), rgb));
        part(30, 1.5, 12, 0, 0.75, 0, lin('#E7E1D8'));
        part(1.6, 22, 1.6, -13, 11, sg * 4, LW); part(1.6, 22, 1.6, 13, 11, sg * 4, LW);
        part(28, 16, 0.8, 0, 11, sg * 5, lin('#7E98A0'));
        part(34, 2.2, 14, 0, 23, 0, LO);
        part(10, 2.4, 2.4, 0, 5, -sg * 1, lin('#F3EEE6'));
      }
    }
    /* low white walls along stretches of the roads, as the painting edges its
       carriageways: broken at junctions, side streets, buildings and water   */
    {
      const pr = rng(4545), par = [], PC = lin('#EEE9E2'), PT = lin('#FAF8F4');
      const lines = [...ROADS.map((r) => ({ p: resample(r.p.length > 2 ? smooth(r.p) : r.p, 30), w: r.w })),
                     ...VIADUCTS.map((v) => ({ p: resample(smooth(v.p), 30), w: v.w + 10 }))];
      /* the other carriageways' segments, bucketed on a coarse grid */
      const GS = 90, grid = new Map(), key = (i, j) => i * 100003 + j;
      lines.forEach((l, k) => {
        const m = l.w / 2 + 24;
        for (let i = 0; i < l.p.length - 1; i++) {
          const a = l.p[i], b = l.p[i + 1];
          const i0 = Math.floor((Math.min(a[0], b[0]) - m) / GS), i1 = Math.floor((Math.max(a[0], b[0]) + m) / GS);
          const j0 = Math.floor((Math.min(a[1], b[1]) - m) / GS), j1 = Math.floor((Math.max(a[1], b[1]) + m) / GS);
          for (let gi = i0; gi <= i1; gi++) for (let gj = j0; gj <= j1; gj++) {
            const kk = key(gi, gj); if (!grid.has(kk)) grid.set(kk, []); grid.get(kk).push([k, a, b, m]);
          }
        }
      });
      const bbOf = (q) => { const xs = q.map((v) => v[0]), zs = q.map((v) => v[1]); return [Math.min(...xs), Math.min(...zs), Math.max(...xs), Math.max(...zs)]; };
      const WB = WATER.map(bbOf), SB = STREETS.map(bbOf);
      const tgrid = new Map();
      for (const t of TREES) if (!t[5]) { const kk = key(Math.floor(t[0] / GS), Math.floor(t[1] / GS)); if (!tgrid.has(kk)) tgrid.set(kk, []); tgrid.get(kk).push(t); }
      const segD = (x, z, a, b) => {
        const vx = b[0] - a[0], vz = b[1] - a[1], L2 = vx * vx + vz * vz || 1;
        const t = Math.max(0, Math.min(1, ((x - a[0]) * vx + (z - a[1]) * vz) / L2));
        return Math.hypot(x - a[0] - vx * t, z - a[1] - vz * t);
      };
      const inPoly = (x, z, poly) => {
        let c = false;
        for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
          const [ax, az] = poly[i], [bx, bz] = poly[j];
          if ((az > z) !== (bz > z) && x < ax + (z - az) * (bx - ax) / (bz - az)) c = !c;
        }
        return c;
      };
      const free = (x, z, self) => {
        const cellv = grid.get(key(Math.floor(x / GS), Math.floor(z / GS)));
        if (cellv) for (const [k, a, b, m] of cellv) if (k !== self && segD(x, z, a, b) < m) return false;
        for (const b of BUILDINGS) if (x > b[0] - 6 && x < b[2] + 6 && z > b[1] - 6 && z < b[3] + 6) return false;
        for (let i = 0; i < WATER.length; i++) { const b = WB[i]; if (x > b[0] && x < b[2] && z > b[1] && z < b[3] && inPoly(x, z, WATER[i])) return false; }
        for (let i = 0; i < STREETS.length; i++) { const b = SB[i]; if (x > b[0] && x < b[2] && z > b[1] && z < b[3] && inPoly(x, z, STREETS[i])) return false; }
        for (const [sx, sz] of stops) if (Math.hypot(x - sx, z - sz) < 28) return false;
        for (let di = -1; di <= 1; di++) for (let dj = -1; dj <= 1; dj++) {
          const tv = tgrid.get(key(Math.floor(x / GS) + di, Math.floor(z / GS) + dj));
          if (tv) for (const t of tv) if (Math.abs(x - t[0]) < 7 && Math.abs(z - t[1]) < 7) return false;
        }
        for (const f of FOOTS) if (x > f[0] - 6 && x < f[2] + 6 && z > f[1] - 6 && z < f[3] + 6) return false;
        return true;
      };
      ROADS.forEach((r, ri) => {
        const p = resample(r.p.length > 2 ? smooth(r.p) : r.p, 10), e = edges(p, r.w + 27);
        for (const side of [0, 1]) {
          let run = [];
          const flush = () => {
            if (run.length >= 6 && pr() < 0.62) par.push(wall(run, 4.2, 0, 0, 10.5, PC), wall(run, 4.2, 1, 0, 10.5, PC), strip(run, 4.2, 10.5, PT));
            run = [];
          };
          for (let i = 3; i < p.length - 3; i++) {
            const q = e[i][side];
            if (free(q[0], q[1], ri) && run.length < 22 + pr() * 14) run.push(q);
            else { flush(); }
          }
          flush();
        }
      });
      addStatic(par, new MeshLambertMaterial({ vertexColors: true, side: DoubleSide }), { cast: true });
      /* benches facing the road, a litter bin beside each */
      const bn = [], WOOD = lin('#B9794C'), IRON = lin('#555A61'), BIN = lin('#6B7076'), br = rng(2323);
      ROADS.forEach((r, ri) => {
        const p = resample(r.p.length > 2 ? smooth(r.p) : r.p, 10), e = edges(p, r.w + 15);
        let acc = 60 + br() * 120;
        for (let i = 3; i < p.length - 3; i++) {
          acc += Math.hypot(p[i][0] - p[i - 1][0], p[i][1] - p[i - 1][1]);
          if (acc < 210) continue;
          const side = br() < 0.5 ? 0 : 1, [x, z] = e[i][side], [tx, tz] = e[i][2];
          if (!free(x, z, ri) || lampXZ.some(([lx, lz]) => Math.abs(lx - x) < 12 && Math.abs(lz - z) < 12)) continue;
          acc = br() * 60;
          const M = new Matrix4().makeRotationY(-Math.atan2(tz, tx)).setPosition(x, 0, z), o = side ? -1 : 1;
          const part = (sx, sy, sz, px, py, pz, c) => bn.push(paint(flat(new BoxGeometry(sx, sy, sz).translate(px, py, pz).applyMatrix4(M)), c));
          part(14, 1.1, 4.2, 0, 4, 0, WOOD); part(14, 3.6, 0.9, 0, 7, o * 2.3, WOOD);
          part(1, 4, 4, -5.5, 2, 0, IRON); part(1, 4, 4, 5.5, 2, 0, IRON); part(1, 4.5, 0.8, -5.5, 6.5, o * 2.3, IRON); part(1, 4.5, 0.8, 5.5, 6.5, o * 2.3, IRON);
          bn.push(paint(flat(new CylinderGeometry(1.9, 1.6, 5.5, 8).translate(0, 2.75, 0).applyMatrix4(new Matrix4().setPosition(9.5, 0, 0)).applyMatrix4(M)), BIN));
        }
      });
      addStatic(bn, plainMat(), { cast: true });
    }
    /* lamps along the viaduct parapets */
    for (const v of VIADUCTS) {
      const p = resample(smooth(v.p), 10), e = edges(p, v.w + 12);
      let acc = 60;
      for (let i = 1; i < p.length - 1; i++) {
        acc += Math.hypot(p[i][0] - p[i - 1][0], p[i][1] - p[i - 1][1]);
        if (acc < 130) continue;
        acc = 0;
        const [x, z] = e[i][i % 2];
        lamps.push(paint(flat(new CylinderGeometry(1.1, 1.4, 34, 6).translate(x, v.h + 22, z)), LO),
                   paint(flat(new BoxGeometry(3.6, 4.5, 3.6).translate(x, v.h + 41, z)), LW));
      }
    }
    addStatic(lamps, plainMat(), { cast: true });
    addStatic(signals, plainMat(), { cast: true });
    const both = () => new MeshLambertMaterial({ vertexColors: true, side: DoubleSide });
    addStatic(kerb, both(), { cast: false, order: 3 });
    addStatic(asphalt, both(), { cast: false, order: 4 });
    addStatic(dash, both(), { cast: false, order: 5 });
    addStatic(deck, new MeshLambertMaterial({ vertexColors: true, side: DoubleSide }), { cast: true });
    addStatic(piers, plainMat(), { cast: true });
  }

  /* ── landmarks ───────────────────────────────────────────── */
  {
    const geos = [], glass = lin('#7E9AA0'), white = lin('#F1EDE7'), orange = lin('#D9773F'), dark = lin('#45525C');
    /* the station: a barrel vault on a white base, its front end glazed */
    const st = LAND.station, [vx0, vz0, vx1, vz1] = st.vault, vb = st.vault_base;
    const rad = (vx1 - vx0) / 2, cx = (vx0 + vx1) / 2, len = vz1 - vz0;
    geos.push(boxAt(vx0, SD, vz0, vx1, SD + vb, vz1, white));
    if (st.deck_poly && st.deck_poly.length > 2) {
      /* the platform: a white slab with a deep fascia, on round columns */
      const dp = st.deck_poly;
      geos.push(paint(flat(new ShapeGeometry(shapeOf(dp)).rotateX(-Math.PI / 2).translate(0, SD, 0)), white));
      geos.push(paint(flat(new ShapeGeometry(shapeOf(dp)).rotateX(-Math.PI / 2).translate(0, 0.7, 0)), lin('#7D7670')));   /* the shade under it */
      const sp = [];
      for (let i = 0; i < dp.length; i++) {
        const [ax, az] = dp[i], [bx, bz] = dp[(i + 1) % dp.length], y1 = SD, y0 = SD - 14;
        sp.push(ax, y1, az, bx, y1, bz, bx, y0, bz, ax, y1, az, bx, y0, bz, ax, y0, az,
                ax, y1, az, bx, y0, bz, bx, y1, bz, ax, y1, az, ax, y0, az, bx, y0, bz);
      }
      const sg = new BufferGeometry();
      sg.setAttribute('position', new BufferAttribute(new Float32Array(sp), 3));
      sg.computeVertexNormals();
      geos.push(paint(sg, lin('#E8E3DC')));
      const cr_ = rng(616);
      for (let i = 0; i < dp.length; i++) {
        const [ax, az] = dp[i], [bx, bz] = dp[(i + 1) % dp.length], L = Math.hypot(bx - ax, bz - az);
        for (let t = 30; t < L - 20; t += 95) {
          const u = t / L, x = ax + (bx - ax) * u, z = az + (bz - az) * u;
          const cx_ = dp.reduce((a, q) => a + q[0], 0) / dp.length, cz_ = dp.reduce((a, q) => a + q[1], 0) / dp.length;
          const k = 18 / Math.hypot(cx_ - x, cz_ - z);
          geos.push(paint(flat(new CylinderGeometry(6, 7, SD - 14, 12).translate(x + (cx_ - x) * k, (SD - 14) / 2, z + (cz_ - z) * k)), lin('#E4DED6')));
        }
        cr_();
      }
    }
    const shell = (z0, z1, rgb) => geos.push(paint(flat(new CylinderGeometry(rad, rad, z1 - z0, 32, 1, true, Math.PI / 2, Math.PI)
      .rotateX(Math.PI / 2).translate(cx, SD + vb, (z0 + z1) / 2)), rgb));
    shell(vz0, vz1 - len * 0.42, white);
    shell(vz1 - len * 0.42, vz1, glass);
    for (let k = 1; k < 6; k++) {                                       /* ribs over the glass */
      const z = vz1 - len * 0.42 * (k / 6);
      geos.push(paint(flat(new CylinderGeometry(rad + 1.2, rad + 1.2, 2.5, 32, 1, true, Math.PI / 2, Math.PI)
        .rotateX(Math.PI / 2).translate(cx, SD + vb, z)), white));
    }
    geos.push(paint(flat(new CylinderGeometry(rad, rad, 1, 32, 1, false, Math.PI / 2, Math.PI)
      .rotateX(Math.PI / 2).translate(cx, SD + vb, vz1 + 0.5)), glass));
    /* the round office: white floor slabs, dark glass between, an orange drum on top */
    const ro = LAND.round, [rx, rz] = ro.c, fl = 37;
    for (let y = 0; y < ro.h - 4; y += fl) {
      geos.push(paint(flat(new CylinderGeometry(ro.r - 3, ro.r - 3, Math.min(fl, ro.h - y), 48).translate(rx, y + Math.min(fl, ro.h - y) / 2, rz)), dark));
      geos.push(paint(flat(new CylinderGeometry(ro.r, ro.r, 11, 48).translate(rx, y + fl - 5.5, rz)), white));
    }
    geos.push(paint(flat(new CylinderGeometry(ro.r, ro.r, 6, 48).translate(rx, ro.h + 3, rz)), white));
    geos.push(paint(flat(new CylinderGeometry(ro.r * 0.42, ro.r * 0.42, 16, 40).translate(rx, ro.h + 8, rz)), orange));
    geos.push(paint(flat(new CylinderGeometry(ro.r * 0.12, ro.r * 0.12, 6, 20).translate(rx, ro.h + 19, rz)), white));
    /* the amphitheatre: a round white podium, a lawn stage, orange tiers down its front */
    const am = LAND.amphi, [ax, az] = am.c;
    {
      const ann = (r0, r1, y, rgb) => {
        const sh = new Shape(); sh.absarc(0, 0, r1, 0, Math.PI * 2, false);
        const hole = new Shape(); hole.absarc(0, 0, r0, 0, Math.PI * 2, true); sh.holes.push(hole);
        return paint(flat(new ShapeGeometry(sh, 48).rotateX(-Math.PI / 2).translate(ax, y, az)), rgb);
      };
      const tube = (r_, y0, y1, rgb) => paint(flat(new CylinderGeometry(r_, r_, y1 - y0, 56, 1, true).translate(ax, (y0 + y1) / 2, az)), rgb);
      geos.push(tube(am.r, 0, am.h + 4, white), ann(am.r * 0.9, am.r, am.h + 4, white));
      const nT = 4, step = (am.h - 3) / nT, seatA = lin('#ECDCC8'), seatB = lin('#F6EEE3');
      for (let k = 0; k < nT; k++) {
        const ro_ = am.r * (0.9 - 0.11 * k), ri_ = am.r * (0.9 - 0.11 * (k + 1)), y = am.h - step * k;
        geos.push(ann(ri_, ro_, y, k % 2 ? seatB : seatA), tube(ri_, y - step, y, lin('#D9CFC2')));
      }
      geos.push(ann(0, am.r * (0.9 - 0.11 * nT), am.h - step * nT, lin('#D7C9A6')));
    }
    for (let k = 1; k <= 3; k++) {
      /* each step: an annular tread and its riser, on the front-left arc */
      const ro_ = am.r + k * 11, ri_ = am.r + (k - 1) * 11, y = am.h * (1 - k / 4), a0 = -0.95 - Math.PI / 2, a1 = 0.95 - Math.PI / 2;
      const sh = new Shape();
      sh.moveTo(ro_ * Math.cos(a0), ro_ * Math.sin(a0)); sh.absarc(0, 0, ro_, a0, a1, false);
      sh.lineTo(ri_ * Math.cos(a1), ri_ * Math.sin(a1)); sh.absarc(0, 0, ri_, a1, a0, true);
      geos.push(paint(flat(new ShapeGeometry(sh, 24).rotateX(-Math.PI / 2).translate(ax, y, az)), k % 2 ? lin('#E59A63') : orange));
      geos.push(paint(flat(new CylinderGeometry(ro_, ro_, y, 40, 1, true, -0.95, 1.9).translate(ax, y / 2, az)), lin('#C9652F')));
    }
    /* gazebos: a slab, four posts, a pyramid roof */
    for (const g of LAND.gazebos) {
      const [gx, gz] = g.c, hs = g.s / 2;
      geos.push(boxAt(gx - hs - 4, 0, gz - hs - 4, gx + hs + 4, 3, gz + hs + 4, white));
      for (const [sx, sz] of [[-1, -1], [1, -1], [-1, 1], [1, 1]])
        geos.push(paint(flat(new CylinderGeometry(2, 2, g.h, 8).translate(gx + sx * hs, g.h / 2, gz + sz * hs)), white));
      geos.push(paint(flat(new ConeGeometry(g.s * 0.86, 20, 4, 1).rotateY(Math.PI / 4).translate(gx, g.h + 10, gz)), orange));
    }
    /* a refuge island under an arch foot that stands in a junction: a kerbed
       paved square with bollards at its corners                            */
    for (const [ix, iz] of LAND.islands || []) {
      geos.push(boxAt(ix - 15, 0, iz - 15, ix + 15, 2.6, iz + 15, lin('#E9E3DA')), boxAt(ix - 13, 2.6, iz - 13, ix + 13, 2.9, iz + 13, lin('#DCCFBE')));
      for (const [sx, sz] of [[-1, -1], [1, -1], [-1, 1], [1, 1]])
        geos.push(paint(flat(new CylinderGeometry(1.2, 1.2, 6, 8).translate(ix + sx * 12, 5.6, iz + sz * 12)), lin('#F3EFE8')));
    }
    /* white arches over paths: an elliptic band in the vertical plane through both feet */
    for (const q of LAND.arches) {
      const [ax0, az0] = q.a, [bx0, bz0] = q.b, span = Math.hypot(bx0 - ax0, bz0 - az0), R0 = span / 2;
      const u = new Vector3((bx0 - ax0) / span, 0, (bz0 - az0) / span), up = new Vector3(0, 1, 0), nrm = new Vector3(-u.z, 0, u.x);
      const mid = new Vector3((ax0 + bx0) / 2, q.y0 || 0, (az0 + bz0) / 2), N = 28, X = new Vector3(), Y = new Vector3(), Mb = new Matrix4();
      const pt = (th) => mid.clone().addScaledVector(u, -R0 * Math.cos(th)).addScaledVector(up, q.h * Math.sin(th));
      for (let i = 0; i < N; i++) {
        const p0 = pt(Math.PI * i / N), p1 = pt(Math.PI * (i + 1) / N), c = p0.clone().add(p1).multiplyScalar(0.5);
        X.copy(p1).sub(p0); const L = X.length(); X.normalize(); Y.crossVectors(nrm, X).normalize();
        Mb.makeBasis(X, Y, nrm).setPosition(c);
        geos.push(paint(flat(new BoxGeometry(L + 1.5, 9, q.t).applyMatrix4(Mb)), white));
      }
    }
    for (const w of LAND.walks) {
      const p = resample(w.p, 10);
      geos.push(strip(p, w.w, w.h, white), wall(p, w.w, 0, 0, w.h + 3, white), wall(p, w.w, 1, 0, w.h + 3, white));
    }
    addStatic(geos, new MeshLambertMaterial({ vertexColors: true, side: DoubleSide }));
  }
  if (WATER) {
    /* each basin: a white coping round a sunk pool */
    const rimG = [], waterG = [];
    const grow = (p, k) => {
      const cx = p.reduce((s, q) => s + q[0], 0) / p.length, cz = p.reduce((s, q) => s + q[1], 0) / p.length;
      return p.map(([x, z]) => [cx + (x - cx) * k, cz + (z - cz) * k]);
    };
    const offset = (p, d) => {
      let A = 0;
      for (let i = 0; i < p.length; i++) { const a = p[i], b = p[(i + 1) % p.length]; A += a[0] * b[1] - b[0] * a[1]; }
      const sg = A > 0 ? 1 : -1, n = p.length;
      return p.map((v, i) => {
        const a = p[(i + n - 1) % n], b = p[(i + 1) % n];
        const n1 = [(v[1] - a[1]), -(v[0] - a[0])], n2 = [(b[1] - v[1]), -(b[0] - v[0])];
        const l1 = Math.hypot(...n1) || 1, l2 = Math.hypot(...n2) || 1;
        const m = [n1[0] / l1 + n2[0] / l2, n1[1] / l1 + n2[1] / l2], lm = Math.hypot(...m) || 1;
        const k = Math.min(2.5, 1 / Math.max(0.4, (m[0] / lm) * (n1[0] / l1) + (m[1] / lm) * (n1[1] / l1)));
        return [v[0] + sg * d * k * m[0] / lm, v[1] + sg * d * k * m[1] / lm];
      });
    };
    const ringWall = (p, y0, y1, rgb) => {
      const pos = [];
      for (let i = 0; i < p.length; i++) {
        const [ax, az] = p[i], [bx, bz] = p[(i + 1) % p.length];
        pos.push(ax, y0, az, bx, y0, bz, bx, y1, bz, ax, y0, az, bx, y1, bz, ax, y1, az);
      }
      const g = new BufferGeometry();
      g.setAttribute('position', new BufferAttribute(new Float32Array(pos), 3));
      g.computeVertexNormals();
      return paint(g, rgb);
    };
    const COP = lin('#F2EEE8'), COPS = lin('#DCD6CD');
    for (const p of WATER) {
      const out = offset(p, 9), sh = shapeOf(out);
      sh.holes.push(shapeOf(p));
      rimG.push(paint(flat(new ShapeGeometry(sh).rotateX(-Math.PI / 2).translate(0, 6, 0)), COP));
      rimG.push(ringWall(out, 0, 6, COPS), ringWall(p, 0.5, 6, lin('#A9B4B2')));
      waterG.push(flat(new ShapeGeometry(shapeOf(p)).rotateX(-Math.PI / 2).translate(0, 2.4, 0)));
    }
    addStatic(rimG, new MeshLambertMaterial({ vertexColors: true, side: DoubleSide }), { cast: false, order: 6 });
    const wm = new MeshLambertMaterial({ color: 0x7fb4b8, side: DoubleSide });
    const m = new Mesh(mergeGeometries(waterG), wm); m.receiveShadow = true; m.renderOrder = 7; scene.add(m);
  }

  /* ── trees ───────────────────────────────────────────────── */
  /* As the painting draws them: a crown of soft puffs, ochre where the light
     falls and deep green underneath, on a thin dark trunk; cypresses are three
     stacked tiers. Instanced, so six hundred trees cost four draw calls.      */
  const ramp = (stops, t) => {
    t = Math.min(1, Math.max(0, t)) * (stops.length - 1);
    const i = Math.min(stops.length - 2, Math.floor(t)), f = t - i;
    return stops[i].map((v, k) => v + (stops[i + 1][k] - v) * f);
  };
  const LEAFR = ['#1E3A1F', '#2E5A28', '#467F31', '#6DA43F', '#9CC85A'].map(lin);
  const NEEDR = ['#183020', '#24472B', '#356235', '#4F8040'].map(lin);
  /* broadleaf crowns in three habits: a round cluster, a tall oval, and a
     wide spreading crown of several lobes                                  */
  const CROWNS = [
    [[0, 0.06, 0, 0.62], [-0.44, -0.1, 0.2, 0.5], [0.42, -0.08, -0.22, 0.5], [0.08, -0.2, 0.46, 0.48],
     [-0.12, -0.16, -0.46, 0.47], [0.14, 0.44, 0.06, 0.44], [-0.32, 0.3, -0.14, 0.4], [0.36, 0.26, 0.3, 0.38]],
    [[0, -0.28, 0, 0.5], [0.04, 0.12, 0.02, 0.5], [-0.02, 0.52, 0, 0.4], [0.24, -0.06, 0.16, 0.38],
     [-0.22, 0.2, -0.14, 0.38], [0.16, 0.36, -0.18, 0.32], [-0.18, -0.2, 0.2, 0.36], [0.02, 0.82, 0.02, 0.26]],
    [[0, 0.1, 0, 0.5], [-0.58, -0.02, 0.12, 0.42], [0.58, -0.02, -0.1, 0.42], [0.1, -0.04, 0.58, 0.4],
     [-0.12, -0.02, -0.58, 0.4], [0.38, 0.2, 0.4, 0.36], [-0.4, 0.2, -0.34, 0.36], [0.42, 0.18, -0.42, 0.34], [-0.4, 0.16, 0.42, 0.34]]
  ];
  const crownGeo = (puffs) => {
    const gs = puffs.map(([x, y, z, r]) => new SphereGeometry(r, 11, 8).translate(x, y, z));
    const g = mergeGeometries(gs); g.deleteAttribute('uv');
    const p = g.attributes.position, n = g.attributes.normal, c = new Float32Array(p.count * 3);
    for (let i = 0; i < p.count; i++) {
      const t = 0.5 + 0.42 * p.getY(i) + 0.32 * n.getY(i) + 0.1 * n.getZ(i) - 0.06 * n.getX(i);
      c.set(ramp(LEAFR, t), i * 3);
    }
    g.setAttribute('color', new BufferAttribute(c, 3));
    return g;
  };
  const cypressGeo = (() => {
    const tiers = [[1, 0.5, 0.27], [0.78, 0.44, 0.55], [0.52, 0.4, 0.8]];
    const g = mergeGeometries(tiers.map(([r, h, y]) => new ConeGeometry(r, h, 18, 2).translate(0, y, 0)));
    g.deleteAttribute('uv');
    const p = g.attributes.position, n = g.attributes.normal, c = new Float32Array(p.count * 3);
    for (let i = 0; i < p.count; i++) c.set(ramp(NEEDR, 0.15 + 0.5 * p.getY(i) + 0.35 * n.getY(i) + 0.12 * n.getZ(i)), i * 3);
    g.setAttribute('color', new BufferAttribute(c, 3));
    return g;
  })();
  const trunkGeo = paint(flat(new CylinderGeometry(1, 1.25, 1, 6).translate(0, 0.5, 0)), lin('#4A3A2C'));
  const TINT = [[1, 1, 1], [0.84, 0.95, 0.84], [1.03, 1.02, 0.92], [0.76, 0.88, 0.76], [0.93, 1.0, 0.93], [1.0, 1.04, 0.98]].map(([r, g, b]) => new Color(r, g, b));
  const inBld = ([x, z, , , , gy = 0]) => !gy && FOOTS.some((f) => x > f[0] - 3 && x < f[2] + 3 && z > f[1] - 3 && z < f[3] + 3);
  const TREES_OK = TREES.filter((t) => !inBld(t));
  const broad = TREES_OK.filter((t) => t[4] === 0), cones = TREES_OK.filter((t) => t[4] === 1);
  const leafMat = new MeshLambertMaterial({ vertexColors: true });
  const treeMesh = (geo, n) => { const m = new InstancedMesh(geo, leafMat, n); m.castShadow = m.receiveShadow = true; scene.add(m); return m; };
  const habit = broad.map((t, i) => { const u = rng(7000 + i)(); return u < 0.58 ? 0 : u < 0.8 ? 2 : 1; });
  const crowns = CROWNS.map((pf, k) => treeMesh(crownGeo(pf), Math.max(1, habit.filter((v) => v === k).length)));
  const ci = [0, 0, 0], spires = treeMesh(cypressGeo, cones.length);
  const trunks = new InstancedMesh(trunkGeo, plainMat(), TREES_OK.length);
  trunks.castShadow = true; scene.add(trunks);
  {
    const M = new Matrix4(), Q = new Quaternion(), S = new Vector3(), P = new Vector3(), Y = new Vector3(0, 1, 0);
    const r = rng(4242);
    let ti = 0;
    broad.forEach(([x, z, rad, hc, , gy = 0], i) => {
      hc = Math.max(hc, rad * 1.25);
      const k = habit[i], s = rad * (k === 1 ? 0.6 : k === 2 ? 0.66 : 0.68 + r() * 0.1);
      hc -= rad * (k === 1 ? 0.02 : 0.12);
      const sy = k === 1 ? 1.15 : k === 2 ? 0.78 : 0.9 + r() * 0.14;
      crowns[k].setMatrixAt(ci[k], M.compose(P.set(x, gy + hc, z), Q.setFromAxisAngle(Y, r() * 6.28), S.set(s, s * sy, s)));
      crowns[k].setColorAt(ci[k]++, TINT[Math.floor(r() * TINT.length)]);
      const tr = Math.max(1.6, rad * 0.075);
      trunks.setMatrixAt(ti++, M.compose(P.set(x, gy, z), Q.identity(), S.set(tr, hc - s * 0.3, tr)));
    });
    cones.forEach(([x, z, rad, htop, , gy = 0], i) => {
      const y0 = rad * 0.6, s = rad * 0.98;
      spires.setMatrixAt(i, M.compose(P.set(x, gy + y0, z), Q.setFromAxisAngle(Y, r() * 6.28), S.set(s, htop - y0, s)));
      spires.setColorAt(i, TINT[Math.floor(r() * TINT.length)]);
      const tr = Math.max(1.5, rad * 0.08);
      trunks.setMatrixAt(ti++, M.compose(P.set(x, gy, z), Q.identity(), S.set(tr, y0 + 6, tr)));
    });
    for (const m of [...crowns, spires, trunks]) { m.instanceMatrix.needsUpdate = true; m.computeBoundingSphere(); }
  }

  /* ── the clouds ──────────────────────────────────────────── */
  /* Cumulus up in the sky, above the roofs, drawn the way the observer's
     clouds on this page are painted: each cloud is a flat-bottomed heap of
     rounded puffs, every puff carrying smaller puffs on its crown and those
     smaller ones again. Puffs are painted back to front (a lower puff stands
     in front of the one above it), lit from the upper left, shadowed warm
     underneath and in the creases where one puff tucks behind another. The
     heap is painted once into a texture at build time and hangs far behind
     the city on a frame-aligned quad.                                        */
  {
    /* Not one cloud repeated: each body has its own kind and character.
       heap   a broad flat-bottomed cumulus, cauliflower crown
       tower  a towering cumulus, steep sides, a crown that leans
       flat   a low stratocumulus bank, many small puffs, soft relief
       puffs  a few small fair-weather puffs strung out in a row
       wisp   a thin high streak, feathered, faint
       [centre x, base y, half width, height, kind, options] in frame px    */
    const BODIES0 = [
      [545, 455, 390, 235, 'heap', { yaw: 0.45, pk: -0.6, warm: 0.9, con: 1.05 }],
      [1085, 360, 165, 290, 'tower', { lean: 0.22, yaw: -0.3, warm: 0.6 }],
      [1630, 455, 250, 70, 'flat', { yaw: 0.2, warm: 0.5, con: 0.85 }],
      [1905, 215, 125, 70, 'puffs', { n: 3, warm: 0.3 }],
      [2390, 300, 215, 150, 'heap', { yaw: -0.55, pk: 0.5, warm: 0.45 }],
      [2975, 470, 365, 215, 'heap', { yaw: -0.25, pk: 0.35, warm: 1, haze: 0.08 }],
      [3585, 345, 150, 225, 'tower', { lean: -0.26, yaw: 0.5, warm: 0.7, con: 1.1 }],
      [3730, 560, 110, 60, 'puffs', { n: 2, warm: 0.6, haze: 0.2 }],
      [215, 300, 150, 75, 'puffs', { n: 3, warm: 0.8, haze: 0.15 }],
      [720, 128, 340, 34, 'wisp', { warm: 0.4, tilt: -0.035 }],
      [1480, 92, 250, 26, 'wisp', { warm: 0.2, tilt: 0.05 }],
      [2790, 175, 420, 38, 'wisp', { warm: 0.6, tilt: 0.025 }],
      [3390, 100, 220, 24, 'wisp', { warm: 0.3, tilt: -0.06 }]
    ];
    const SC = 0.75, cr = rng(9091);
    /* a row of puffs becomes several small heaps */
    const BODIES = [];
    for (const [cx, by, bw, bh, kind, o] of BODIES0) {
      if (kind !== 'puffs') { BODIES.push({ cx, by, bw, bh, kind, ...o }); continue; }
      for (let k = 0; k < o.n; k++) {
        const s = 0.6 + cr() * 0.7, x = cx - bw + 2 * bw * (k + 0.5) / o.n + (cr() - 0.5) * bw * 0.5;
        BODIES.push({ cx: x, by: by + (cr() - 0.5) * bh * 1.6, bw: bh * s * (1.15 + cr() * 0.5), bh: bh * s * 0.8, kind: 'heap', ps: 0.28, warm: o.warm, haze: o.haze, pk: (cr() - 0.5) * 1.2, yaw: (cr() - 0.5) * 1.4 });
      }
    }
    /* 1. the puffs, in painting order (far to near). Each heap is built in 3D
       and seen from a little above, the way the observer's clouds are drawn:
       a ragged disc of small flat puffs for the base, receding into depth and
       fading at its near rim, and an off-centre dome of billows standing on
       it. Every puff keeps the normal of the dome where it sits, so the heap
       is lit as one body (bright crown, shaded flank) as well as puff by puff.
       {x, y, r, ax (x stretch), b (body), f (family), mx my mz (body normal,
       view space, y down), fa (opacity), sh (contact shade)}                 */
    const puffs = [];
    let fam = 0;
    const FRONT = [0, 0, 1];
    const P_ = (x, y, r, ax, b, f, m, fa, sh) => ({ x, y, r, ax, b, f, mx: m[0], my: m[1], mz: m[2], fa, sh, p5: 0, p6: 0, wob: 0, rt: null });
    const crown = (px, py, r, bi, nMin, nMax, deep, m, fa) => {
      const n = nMin + Math.floor(cr() * (nMax - nMin + 1)), kids = [];
      for (let k = 0; k < n; k++) {
        const t = -Math.PI * (0.1 + 0.8 * (k + 0.25 + cr() * 0.5) / n), rc = r * (0.42 + cr() * 0.18), dd = r - rc * (0.4 + cr() * 0.25);
        const kx = px + Math.cos(t) * dd, ky = py + Math.sin(t) * dd;
        if (deep && rc > 16) {
          const mm = 1 + Math.floor(cr() * 2);
          for (let j = 0; j < mm; j++) {
            const t2 = t + (j - (mm - 1) / 2) * 1.0 + (cr() - 0.5) * 0.4, rg = rc * (0.45 + cr() * 0.15), d2 = rc - rg * 0.45;
            kids.push(P_(kx + Math.cos(t2) * d2, ky + Math.sin(t2) * d2, rg, 1, bi, fam, m, fa, 0));
          }
        }
        kids.push(P_(kx, ky, rc, 1, bi, fam, m, fa, 0));
      }
      return kids;
    };
    const EL = 0.4, cE = Math.cos(EL), sE = Math.sin(EL);
    const body3 = (b, bi) => {
      const { cx, by, bw, bh, kind } = b, tw = kind === 'tower', fl = kind === 'flat', lean = b.lean || 0;
      const bd = bw * (tw ? 0.7 : fl ? 0.5 : 0.56);
      const yaw = b.yaw ?? (cr() - 0.5) * 0.9, cY = Math.cos(yaw), sY = Math.sin(yaw);
      const dR = tw ? 0.74 : fl ? 0.9 : 0.7;
      const ou = (b.pk ?? (cr() - 0.5)) * (1 - dR) * 0.9, ow = (cr() - 0.5) * 0.5 * (1 - dR);
      const A = bw * dR, C = bd * dR, B = bh / cE * (fl ? 0.5 : 1);
      const ph = [cr() * 6.28, cr() * 6.28, cr() * 6.28, cr() * 6.28];
      const lump = (x, y, z) => 1 + 0.14 * Math.sin(x * 3.7 + ph[0]) * Math.sin(z * 4.3 + ph[1]) + 0.08 * Math.sin(y * 6.1 + x * 2.3 + ph[2]);
      const scr = (px, py, pz) => {
        const X = px * cY - pz * sY + lean * bw * 0.45 * Math.pow(Math.max(0, py) / B, 1.4), Z = px * sY + pz * cY;
        return [cx + X, by - py * cE + Z * sE, Z * cE + py * sE, Z];
      };
      const vnorm = (nx, ny, nz) => {
        const X = nx * cY - nz * sY, Z = nx * sY + nz * cY;
        return [X, -(ny * cE - Z * sE), ny * sE + Z * cE];
      };
      const groups = [];
      /* the dome: billows over the upper half of an ellipsoid, lumpy */
      const r0 = bh * (b.ps || (fl ? 0.3 : 0.2));
      const area = 2 * Math.PI * (A * B + B * C + A * C) / 3;
      const n = Math.min(240, Math.round(1.8 * area / (Math.PI * r0 * r0)));
      for (let k = 0; k < n; k++) {
        const y = 0.04 + 0.96 * cr(), th = cr() * 6.2832, q = Math.sqrt(1 - y * y), x = q * Math.cos(th), z = q * Math.sin(th);
        let nx = x / A, ny = y / B, nz = z / C; const nl = Math.hypot(nx, ny, nz); nx /= nl; ny /= nl; nz /= nl;
        const vn = vnorm(nx, ny, nz);
        if (vn[2] < -0.22) continue;
        const l = lump(x, y, z), r = r0 * (0.7 + 0.6 * cr()) * (1.18 - 0.42 * y);
        const [sx, sy, d] = scr(A * x * l + ou * bw - nx * r * 0.5, Math.max(r * 0.35, B * y * l - ny * r * 0.5), C * z * l + ow * bd - nz * r * 0.5);
        groups.push({ d, sx, sy, r, vn, top: y > 0.3, skirt: false, fa: 1, sh: 0 });
      }
      /* the base: a ragged disc of small flat puffs, those under the dome left out */
      const rs = bh * (fl ? 0.16 : tw ? 0.12 : 0.1), step = rs * 1.2;
      for (let u = -1; u <= 1; u += step / bw) for (let w = -1; w <= 1; w += step / bd) {
        const ju = u + (cr() - 0.5) * step / bw * 0.9, jw = w + (cr() - 0.5) * step / bd * 0.9;
        const rr = ju * ju + jw * jw, ang = Math.atan2(jw, ju), rim = 0.8 + 0.2 * Math.sin(ang * 3 + ph[3]) * Math.sin(ang * 2 + ph[0]);
        if (rr > rim * rim) continue;
        const du = (ju - ou) * bw / A, dw = (jw - ow) * bd / C, dd = du * du + dw * dw;
        if (dd < 0.72) continue;
        const r = rs * (0.7 + 0.55 * cr()) * (1.12 - 0.45 * rr / (rim * rim));
        const [sx, sy, d, Z] = scr(ju * bw, r * 0.35, jw * bd);
        const zf = Math.min(1, Math.max(0, (Z / bd - 0.15) / 0.85)), ef = Math.min(1, Math.max(0, (Math.sqrt(rr) / rim - 0.6) / 0.4));
        const fa = (1 - 0.32 * zf) * (1 - 0.25 * ef);
        const sh = Math.min(1, Math.max(0, 1 - (dd - 0.72) / 0.9)) * (du > 0 ? 1 : 0.45);
        /* the base layer is a flattened body too: its normal tips outward toward the rim */
        const ex_ = ju * 1.25, ez_ = jw * 1.25, el_ = Math.hypot(ex_, 1, ez_);
        groups.push({ d, sx, sy, r, vn: vnorm(ex_ / el_, 1 / el_, ez_ / el_), top: false, skirt: true, fa, sh });
      }
      groups.sort((g1, g2) => g1.d - g2.d);
      for (const g of groups) {
        if (g.skirt) { if (cr() < 0.4) puffs.push(...crown(g.sx, g.sy, g.r, bi, 1, 1, false, g.vn, g.fa)); }
        else puffs.push(...crown(g.sx, g.sy, g.r, bi, g.top ? 2 : 1, g.top ? (tw ? 4 : 3) : 2, g.top, g.vn, g.fa));
        puffs.push(P_(g.sx, g.sy, g.r, g.skirt ? 1.5 : 1, bi, fam, g.vn, g.fa, g.sh));
        fam++;
      }
    };
    BODIES.map((b, i) => [b, i]).sort((p1, p2) => p1[0].by - p2[0].by).forEach(([b, bi]) => {
      const { cx, by, bw, bh, kind } = b;
      if (kind === 'wisp') {
        /* a streak: long flat ellipses, thinning to both ends, slightly bowed and tilted */
        const n = 7 + Math.floor(cr() * 5), bow = (cr() - 0.5) * bh * 2, tl = b.tilt || 0;
        for (let k = 0; k < n; k++) {
          const u = -1 + 2 * (k + cr() * 0.6) / n, prof = Math.pow(Math.max(0, 1 - u * u), 0.6);
          const r = bh * (0.45 + 0.55 * prof) * (0.8 + cr() * 0.4);
          if (r < 3) continue;
          puffs.push(P_(cx + u * bw, by - bh * 0.5 + bow * (1 - u * u) + u * bw * tl + (cr() - 0.5) * bh * 0.6, r, 3 + cr() * 2.5, bi, fam++, FRONT, 1, 0));
        }
        return;
      }
      body3(b, bi);
    });
    let ya = 1e9, yb = -1e9;
    for (const p of puffs) { ya = Math.min(ya, p.y - p.r * 1.6 - 24); yb = Math.max(yb, p.y + p.r * 1.6 + 24); }
    ya = Math.max(0, Math.floor(ya)); yb = Math.min(FH, Math.ceil(yb));
    const W = Math.ceil(FW * SC), Hh = Math.ceil((yb - ya) * SC), N = W * Hh;
    /* 2. paint them: who is in front at each texel, and the crease shadow
       each puff throws on whatever it overlaps */
    const idx = new Int32Array(N).fill(-1), ao = new Float32Array(N), edge = new Float32Array(N).fill(-9), near = new Int32Array(N);
    for (const p of puffs) { p.p5 = cr() * 6.28; p.p6 = cr() * 6.28; p.wob = BODIES[p.b].wob || (BODIES[p.b].kind === 'wisp' ? 0.1 : 0.055); }
    const NA = 256;
    for (const p of puffs) {
      p.rt = new Float32Array(NA + 1);
      for (let n = 0; n <= NA; n++) { const a = -Math.PI + 2 * Math.PI * n / NA; p.rt[n] = p.r * (1 + p.wob * Math.sin(5 * a + p.p5) + p.wob * 0.64 * Math.sin(9 * a + p.p6)); }
    }
    const reff = (p, dx, dy) => { const u = (Math.atan2(dy, dx) + Math.PI) * (NA / (2 * Math.PI)), n = u | 0, f = u - n; return p.rt[n] + (p.rt[Math.min(NA, n + 1)] - p.rt[n]) * f; };
    puffs.forEach((pf, q) => {
      const r = pf.r * 1.09, ring = Math.min(22, pf.r * 0.36), pad = r + ring, wisp = BODIES[pf.b].kind === 'wisp';
      const rin = wisp ? -1 : pf.r * (1 - 1.7 * pf.wob) - 1;          /* surely inside, whatever the wobble */
      const i0 = Math.max(0, Math.floor((pf.x - pad * pf.ax) * SC)), i1 = Math.min(W - 1, Math.ceil((pf.x + pad * pf.ax) * SC));
      const j0 = Math.max(0, Math.floor((pf.y - pad - ya) * SC)), j1 = Math.min(Hh - 1, Math.ceil((pf.y + pad - ya) * SC));
      for (let j = j0; j <= j1; j++) {
        const dy = (j + 0.5) / SC + ya - pf.y;
        for (let i = i0; i <= i1; i++) {
          const dx = ((i + 0.5) / SC - pf.x) / pf.ax, d = Math.sqrt(dx * dx + dy * dy), k = j * W + i;
          if (d > pad) continue;
          const re = d < rin ? pf.r : reff(pf, dx, dy);
          if (d < re) { idx[k] = q; ao[k] = wisp ? ao[k] * 0.5 : 0; }
          else if (!wisp && idx[k] >= 0 && d < re + ring) {
            const w = puffs[idx[k]].f === pf.f ? 0.45 : 1;
            ao[k] = Math.max(ao[k], w * (1 - (d - re) / ring) * (dy < 0 ? 0.6 : 1));
          }
          if (re - d > edge[k]) { edge[k] = re - d; near[k] = q; }
        }
      }
    });
    /* 3. colour: a pillow-lit puff, darker low in the puff and low in the
       cloud, the creases, brush grain; each body with its own warmth,
       contrast and haze                                                     */
    const hash = (x, y) => { let h = (Math.imul(x, 374761393) + Math.imul(y, 668265263)) | 0; h = Math.imul(h ^ (h >>> 13), 1274126177); return ((h ^ (h >>> 16)) >>> 0) / 4294967296; };
    const grain = (x, y) => {
      const xi = Math.floor(x), yi = Math.floor(y), xf = x - xi, yf = y - yi;
      const sx = xf * xf * (3 - 2 * xf), sy = yf * yf * (3 - 2 * yf);
      const a1 = hash(xi, yi), b1 = hash(xi + 1, yi), c1 = hash(xi, yi + 1), d1 = hash(xi + 1, yi + 1);
      return a1 + (b1 - a1) * sx + (c1 - a1) * sy + (a1 - b1 - c1 + d1) * sx * sy;
    };
    const WARM = [[220, 188, 150], [242, 220, 192], [254, 246, 232]], COOL = [[214, 205, 196], [237, 231, 223], [253, 251, 247]], SKY = [237, 226, 212];
    const ramps = BODIES.map((b) => WARM.map((c, n) => c.map((v, m) => v * (b.warm ?? 0.7) + COOL[n][m] * (1 - (b.warm ?? 0.7)))));
    const Lx = -0.42, Ly = -0.7, Lz = 0.58, Ln = Math.hypot(Lx, Ly, Lz);
    const px = new Uint8Array(N * 4);
    /* the bodies' options as flat records of one shape, so the loop below stays fast */
    const BD = BODIES.map((b) => ({ wisp: b.kind === 'wisp', con: b.con || 1, haze: b.haze || 0 }));
    for (let j = 0; j < Hh; j++) for (let i = 0; i < W; i++) {
      const k = j * W + i, q = idx[k];
      if (q < 0 && edge[k] <= -2 / SC) continue;
      const X = (i + 0.5) / SC, Y = (j + 0.5) / SC + ya;
      const pf = puffs[q >= 0 ? q : near[k]], b = BD[pf.b], wisp = b.wisp;
      let t = 0.75, alpha = 0;
      if (q >= 0) {
        const r = reff(pf, (X - pf.x) / pf.ax, Y - pf.y);
        const ex = (X - pf.x) / pf.ax / r, ey = (Y - pf.y) / r, f = Math.min(1, Math.sqrt(ex * ex + ey * ey));
        const nx = ex * 0.92 * f, ny = ey * 0.92 * f, nz = Math.sqrt(Math.max(0, 1 - nx * nx - ny * ny));
        const mx = nx * 0.6 + pf.mx * 0.55, my = ny * 0.6 + pf.my * 0.55, mz = nz * 0.6 + pf.mz * 0.55, ml = Math.sqrt(mx * mx + my * my + mz * mz) || 1;
        const dif = (mx * Lx + my * Ly + mz * Lz) / (Ln * ml), con = wisp ? 0.35 : b.con;
        t = 0.62 + con * (0.78 * dif - 0.32);
        t -= con * 0.1 * Math.min(1, Math.max(0, (ey - 0.3) / 0.6));
        t -= con * 0.2 * pf.sh;
        t -= 0.5 * con * ao[k];
        t += 0.07 * (grain(X / 5, Y / 5) - 0.5) + 0.04 * (grain(X / 13 + 7, Y / 13) - 0.5);
        if (wisp) {
          const fe = Math.min(1, Math.max(0, edge[k] / (pf.r * 0.45)));
          alpha = 0.9 * fe * (2 - fe) * (0.8 + 0.4 * (grain(X / 40, Y / 6) - 0.5));
        } else alpha = Math.min(1, Math.max(0, edge[k] * SC + 0.5));
      } else if (!wisp) alpha = Math.min(1, Math.max(0, edge[k] * SC + 0.5));
      if (pf.fa < 0.999) alpha *= Math.min(1, pf.fa * (0.82 + 0.36 * grain(X / 9, Y / 4)));
      t = Math.min(1, Math.max(0, t));
      const R_ = ramps[pf.b], c0 = t < 0.5 ? R_[0] : R_[1], c1 = t < 0.5 ? R_[1] : R_[2], u = t < 0.5 ? t * 2 : t * 2 - 1, hz = b.haze;
      for (let m = 0; m < 3; m++) px[k * 4 + m] = (c0[m] + (c1[m] - c0[m]) * u) * (1 - hz) + SKY[m] * hz;
      px[k * 4 + 3] = alpha * (1 - hz * 0.4) * 255;
    }
    const tex = new DataTexture(px, W, Hh, RGBAFormat);
    tex.magFilter = tex.minFilter = LinearFilter;
    tex.needsUpdate = true;
    /* a frame-aligned quad far behind the city */
    const corner = (fx, fy) => new Vector3().copy(R).multiplyScalar(fx - FW / 2).addScaledVector(U, FH / 2 - fy).addScaledVector(V, -6000);
    const a = corner(0, ya), b = corner(FW, ya), c = corner(FW, yb), d = corner(0, yb);
    const g = new BufferGeometry();
    g.setAttribute('position', new BufferAttribute(new Float32Array([...a.toArray(), ...d.toArray(), ...c.toArray(), ...a.toArray(), ...c.toArray(), ...b.toArray()]), 3));
    g.setAttribute('uv', new BufferAttribute(new Float32Array([0, 0, 0, 1, 1, 1, 0, 0, 1, 1, 1, 0]), 2));
    const mat = new ShaderMaterial({
      uniforms: { field: { value: tex } },
      transparent: true, depthWrite: false,
      vertexShader: `varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
      fragmentShader: `uniform sampler2D field; varying vec2 vUv;
        void main(){
          vec4 f = texture2D(field, vUv);
          if (f.a <= 0.002) discard;
          gl_FragColor = vec4(f.rgb, f.a);
        }`
    });
    const m = new Mesh(g, mat);
    m.frustumCulled = false;
    m.renderOrder = -1;
    scene.add(m);
  }

  /* ── moving things: shared helpers ───────────────────────── */
  const fading = (mat) => {
    mat.transparent = true;
    mat.onBeforeCompile = (s) => {
      s.vertexShader = 'attribute float fade;\nvarying float vFade;\n' + s.vertexShader.replace('#include <begin_vertex>', '#include <begin_vertex>\nvFade = fade;');
      s.fragmentShader = 'varying float vFade;\n' + s.fragmentShader.replace('#include <dithering_fragment>', '#include <dithering_fragment>\ngl_FragColor.a *= vFade;');
    };
    return mat;
  };
  function instanced(geo, mat, n, order) {
    const m = new InstancedMesh(geo.clone(), mat, n);
    m.instanceMatrix.setUsage(35048);
    m.geometry.setAttribute('fade', new InstancedBufferAttribute(new Float32Array(n).fill(1), 1));
    m.frustumCulled = false;
    m.renderOrder = order;
    m.receiveShadow = true;
    scene.add(m);
    return m;
  }
  const M = new Matrix4(), Q = new Quaternion(), Q2 = new Quaternion(), E = new Euler(), E2 = new Euler();
  const S = new Vector3(), P = new Vector3(), P2 = new Vector3();
  const SHADOW = new Vector3(2.4, 0.2, -2.0);
  const setM = (mesh, i, pos, yaw, roll, pitch, sc) => {
    E.set(roll, yaw, pitch, 'YXZ');
    mesh.setMatrixAt(i, M.compose(pos, Q.setFromEuler(E), S.setScalar(sc)));
  };
  const box = (w, h, d, x, y, z, rgb) => paint(flat(new BoxGeometry(w, h, d).translate(x, y, z)), rgb);

  /* ── cars ────────────────────────────────────────────────── */
  const GLASS = [0.03, 0.04, 0.055], TYRE = [0.01, 0.01, 0.012], WHITE = [1, 1, 1];
  const wheels = (L, W, r) => [-1, 1].flatMap((sx) => [-1, 1].map((sz) =>
    paint(flat(new CylinderGeometry(r, r, 1.6, 10).rotateX(Math.PI / 2).translate(sx * L * 0.3, r, sz * (W / 2 - 0.4))), TYRE)));
  const sedanGeo = mergeGeometries([
    box(30, 4.6, 13.6, 0, 4.5, 0, WHITE), box(15.5, 4.2, 12, -1.5, 8.9, 0, GLASS), box(13, 0.9, 11, -2, 11.3, 0, WHITE),
    box(1.2, 1.4, 3, 15.1, 5.2, 4.2, [1, 0.9, 0.7]), box(1.2, 1.4, 3, 15.1, 5.2, -4.2, [1, 0.9, 0.7]),
    box(1.2, 1.4, 3, -15.1, 5.2, 4.2, [0.7, 0.03, 0.01]), box(1.2, 1.4, 3, -15.1, 5.2, -4.2, [0.7, 0.03, 0.01]),
    ...wheels(30, 13.6, 2.5)
  ]);
  const vanGeo = mergeGeometries([
    box(42, 6, 15, 0, 5.5, 0, WHITE), box(41.4, 3.4, 14.4, 0, 10.2, 0, GLASS), box(42, 1.2, 15, 0, 12.5, 0, WHITE),
    box(1.2, 1.6, 3, 21.1, 6, 5, [1, 0.9, 0.7]), box(1.2, 1.6, 3, 21.1, 6, -5, [1, 0.9, 0.7]),
    ...wheels(42, 15, 2.8)
  ]);
  const shadowGeo = new PlaneGeometry(1, 1).rotateX(-Math.PI / 2);
  const carMat = fading(new MeshLambertMaterial({ vertexColors: true }));
  const shadowMat = fading(new MeshBasicMaterial({ color: 0x3a2a1c, opacity: 0.22, depthWrite: false }));
  const PAINT = ['#F4F1EA', '#F7F4EE', '#EDE6D6', '#E9B23C', '#E9B23C', '#D8763A', '#C9622F',
                 '#F2EFE8', '#9AA6A8', '#7E97A3', '#B8452F', '#5A5F68'];
  const lanes = LANES.map((ln, li) => {
    const pts = ln.pts.map(([x, y]) => [x, y]);
    if (ln.dir < 0) pts.reverse();
    const seg = [0];
    for (let i = 1; i < pts.length; i++) seg.push(seg[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]));
    const big = ln.len > 28, gap = big ? 260 : 150, r = rng(1000 + li * 97);
    const cars = Array.from({ length: ln.n }, (_, k) => ({ off: (k + 0.35 * r()) / ln.n, paint: C(PAINT[Math.floor(r() * PAINT.length)]), big: big && r() < 0.7 }));
    return { pts, seg, total: seg[seg.length - 1], loop: seg[seg.length - 1] + gap, speed: ln.speed, cars, h: LANE_H[li] || 0 };
  });
  const nCars = lanes.reduce((n, l) => n + l.cars.length, 0);
  const sedans = instanced(sedanGeo, carMat, nCars, 3);
  const vans = instanced(vanGeo, carMat.clone(), nCars, 3);
  vans.material.onBeforeCompile = carMat.onBeforeCompile;
  const carShadows = instanced(shadowGeo, shadowMat, nCars, 2);
  function lanePoint(l, s) {
    let i = 1;
    while (i < l.seg.length - 1 && l.seg[i] < s) i++;
    const a = l.pts[i - 1], b = l.pts[i], k = (s - l.seg[i - 1]) / Math.max(1e-6, l.seg[i] - l.seg[i - 1]);
    return [a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k, b[0] - a[0], b[1] - a[1]];
  }
  function updateCars(t) {
    let si = 0, vi = 0, k = 0;
    for (const l of lanes) for (const c of l.cars) {
      const s = ((c.off * l.loop + l.speed * t) % l.loop + l.loop) % l.loop;
      const on = s < l.total;
      const [x, y, dx, dy] = lanePoint(l, Math.min(s, l.total));
      const fade = on ? Math.min(1, s / 40, (l.total - s) / 40) : 0;
      ground(x, y, P, l.h); P.y = l.h + 1.2;
      const yaw = headingOf(dx, dy), len = c.big ? 42 : 30, wid = c.big ? 15 : 13.6;
      const mesh = c.big ? vans : sedans, idx = c.big ? vi++ : si++;
      setM(mesh, idx, P, yaw, 0, 0, fade > 0 ? BIG : 0);
      mesh.setColorAt(idx, c.paint);
      mesh.geometry.attributes.fade.array[idx] = fade;
      E.set(0, yaw, 0);
      carShadows.setMatrixAt(k, M.compose(P2.copy(P).add(SHADOW).setY(l.h + 1.3), Q.setFromEuler(E), S.set(len + 7, 1, wid + 5)));
      carShadows.geometry.attributes.fade.array[k++] = fade;
    }
    for (let i = si; i < sedans.count; i++) sedans.setMatrixAt(i, M.makeScale(0, 0, 0));
    for (let i = vi; i < vans.count; i++) vans.setMatrixAt(i, M.makeScale(0, 0, 0));
    for (const m of [sedans, vans, carShadows]) {
      m.instanceMatrix.needsUpdate = true; m.geometry.attributes.fade.needsUpdate = true;
      if (m.instanceColor) m.instanceColor.needsUpdate = true;
    }
  }

  /* ── people ──────────────────────────────────────────────── */
  const torsoGeo = new BoxGeometry(3.4, 6, 2.4).translate(0, 9.2, 0);
  const headGeo = new SphereGeometry(1.75, 10, 8).translate(0, 13.9, 0);
  const legGeo = new BoxGeometry(1.4, 6.2, 1.5).translate(0, -3.1, 0);
  const people = [];
  const SHIRT = ['#F4F1EA', '#D8763A', '#2F3B52', '#5E8C8A', '#E9C46A', '#9C3D30', '#ECE7DD'];
  const SKIN = ['#E8C4A0', '#C99772', '#8D5D3F', '#F1D3B6'], PANTS = ['#2B2F38', '#4A5361', '#6B5A48', '#1F2228'];
  PEOPLE.forEach((z, zi) => {
    const r = rng(5000 + zi * 131), c = ground(z.x, z.y);
    for (let k = 0; k < z.n; k++) people.push({
      cx: c.x, cz: c.z, rx: z.rx * PX * 0.9, rz: z.ry * PX * 1.8, x: c.x + (r() - 0.5) * z.rx * PX, z: c.z + (r() - 0.5) * z.ry * PX,
      a: r() * Math.PI * 2, v: 7 + r() * 7, ph: r() * 6.28, turn: (r() - 0.5) * 0.6, stand: r() < 0.25,
      shirt: C(SHIRT[Math.floor(r() * 7)]), skin: C(SKIN[Math.floor(r() * 4)]), pants: C(PANTS[Math.floor(r() * 4)])
    });
  });
  STANDING.forEach((sp, k) => {
    const r = rng(6000 + k * 37), c = ground(sp.x, sp.y), strolls = r() < 0.3;
    people.push({ cx: c.x, cz: c.z, rx: 14 * PX, rz: 10 * PX, x: c.x, z: c.z, a: r() * Math.PI * 2, v: strolls ? 5 + r() * 4 : 0,
      ph: r() * 6.28, turn: (r() - 0.5) * 0.8, stand: !strolls,
      shirt: C(SHIRT[Math.floor(r() * 6)]), skin: C(SKIN[Math.floor(r() * 4)]), pants: C(PANTS[Math.floor(r() * 4)]) });
  });
  const pMat = () => new MeshLambertMaterial();
  const torsos = instanced(torsoGeo, pMat(), people.length, 4), heads = instanced(headGeo, pMat(), people.length, 4);
  const legsL = instanced(legGeo, pMat(), people.length, 4), legsR = instanced(legGeo, pMat(), people.length, 4);
  const pShadows = instanced(shadowGeo, shadowMat.clone(), people.length, 2);
  people.forEach((p, i) => { torsos.setColorAt(i, p.shirt); heads.setColorAt(i, p.skin); legsL.setColorAt(i, p.pants); legsR.setColorAt(i, p.pants); });
  let lastT = 0;
  function updatePeople(t) {
    const dt = Math.min(0.05, Math.max(0, t - lastT));
    people.forEach((p, i) => {
      if (p.stand) p.a += Math.sin(t * 0.21 + p.ph) * 0.15 * dt;
      else {
        const ex = (p.x - p.cx) / p.rx, ez = (p.z - p.cz) / p.rz;
        p.a += p.turn * Math.sin(t * 0.37 + p.ph) * dt;
        if (ex * ex + ez * ez > 0.8) {
          let d = Math.atan2(-(p.cz - p.z), p.cx - p.x) - p.a; d = Math.atan2(Math.sin(d), Math.cos(d));
          p.a += d * Math.min(1, dt * 2.2);
        }
        p.x += Math.cos(p.a) * p.v * dt; p.z -= Math.sin(p.a) * p.v * dt;
      }
      const swing = p.stand ? 0 : Math.sin(t * p.v * 0.55 + p.ph) * 0.55;
      const bob = p.stand ? 0 : Math.abs(Math.cos(t * p.v * 0.55 + p.ph)) * 0.35;
      P.set(p.x, 0.4 + bob, p.z);
      setM(torsos, i, P, p.a, 0, 0, BIG); setM(heads, i, P, p.a, 0, 0, BIG);
      for (const [mesh, side, sgn] of [[legsL, 0.85, 1], [legsR, -0.85, -1]]) {
        E.set(0, p.a, sgn * swing, 'YXZ'); Q.setFromEuler(E);
        P2.set(0, 0, side * BIG).applyQuaternion(Q).add(P).setY((6.6 + bob) * BIG);
        mesh.setMatrixAt(i, M.compose(P2, Q, S.setScalar(BIG)));
      }
      E.set(0, p.a, 0); P2.set(p.x, 0, p.z).addScaledVector(SHADOW, 0.6).setY(1.3);
      pShadows.setMatrixAt(i, M.compose(P2, Q.setFromEuler(E), S.set(5, 1, 4)));
    });
    for (const m of [torsos, heads, legsL, legsR, pShadows]) m.instanceMatrix.needsUpdate = true;
    for (const m of [torsos, heads, legsL, legsR]) m.instanceColor.needsUpdate = true;
  }

  /* ── birds: they cross the sky ───────────────────────────── */
  /* Swallow proportions with a gull bend in the wing (see v5). Flocks fly
     real routes across the frame, in from one edge and out at the other, at
     their own height and speed; each bird holds a loose slot in its flock,
     flaps in bursts, glides between, and banks into the gentle turns of the
     route. Lone birds wheel in wide, drifting circles over the skyline.      */
  const tri = (pts) => { const g = new BufferGeometry(); g.setAttribute('position', new BufferAttribute(new Float32Array(pts.flat()), 3)); g.computeVertexNormals(); return g; };
  const birdBody = mergeGeometries([
    new SphereGeometry(1, 10, 6).scale(4.6, 1.15, 1.25), new SphereGeometry(1.05, 8, 6).translate(4.3, 0.3, 0),
    tri([[-3.2, 0, 0.55], [-12.5, -0.2, 2.9], [-4.4, 0, 0.1], [-3.2, 0, -0.55], [-4.4, 0, -0.1], [-12.5, -0.2, -2.9],
         [-3.2, 0, 0.55], [-4.4, 0, 0.1], [-4.4, 0, -0.1], [-3.2, 0, 0.55], [-4.4, 0, -0.1], [-3.2, 0, -0.55]])
  ].map(flat));
  const wing = (s) => {
    const rl = [1.6, 0, 0.6 * s], rt = [-2.2, 0, 0.6 * s], el = [1.0, 1.3, 6.5 * s], et = [-2.6, 1.1, 6.0 * s], tip = [-7.2, -0.7, 17 * s];
    return tri([rl, el, rt, el, et, rt, el, tip, et]);
  };
  const birdMat = () => fading(new MeshLambertMaterial({ side: DoubleSide }));
  /* routes, in frame px: [x, y] waypoints off one edge to off the other */
  const ROUTES = [
    { pts: [[-200, 520], [700, 430], [1500, 380], [2400, 300], [3200, 340], [4100, 260]], alt: 1500, speed: 105 },
    { pts: [[4100, 640], [3300, 560], [STREAM.x0, STREAM.y0], [STREAM.x1, STREAM.y1], [1300, 250], [-200, 330]], alt: 1700, speed: 88 },
    { pts: [[-200, 980], [600, 820], [1300, 760], [1900, 640], [2700, 600], [4100, 470]], alt: 820, speed: 120 },
    { pts: [[4100, 300], [3000, 180], [2000, 150], [900, 210], [-200, 160]], alt: 2000, speed: 95 },
    { pts: [[-200, 1300], [500, 1180], [1100, 1120], [1700, 1050], [2300, 900], [3000, 820], [4100, 760]], alt: 420, speed: 130 }
  ];
  ROUTES.forEach((rt) => {
    rt.seg = [0];
    for (let i = 1; i < rt.pts.length; i++) rt.seg.push(rt.seg[i - 1] + Math.hypot(rt.pts[i][0] - rt.pts[i - 1][0], rt.pts[i][1] - rt.pts[i - 1][1]));
    rt.len = rt.seg[rt.seg.length - 1];
  });
  /* smooth position along a route: Catmull-Rom through the waypoints */
  function routeAt(rt, s, out) {
    s = Math.max(0, Math.min(rt.len - 1e-3, s));
    let i = 1; while (i < rt.seg.length - 1 && rt.seg[i] < s) i++;
    const k = (s - rt.seg[i - 1]) / (rt.seg[i] - rt.seg[i - 1]);
    const p0 = rt.pts[Math.max(0, i - 2)], p1 = rt.pts[i - 1], p2 = rt.pts[i], p3 = rt.pts[Math.min(rt.pts.length - 1, i + 1)];
    const cr = (a, b, c, d) => 0.5 * (2 * b + (-a + c) * k + (2 * a - 5 * b + 4 * c - d) * k * k + (-a + 3 * b - 3 * c + d) * k * k * k);
    out[0] = cr(p0[0], p1[0], p2[0], p3[0]); out[1] = cr(p0[1], p1[1], p2[1], p3[1]);
    return out;
  }
  const flocks = [];
  ROUTES.forEach((rt, ri) => {
    const r = rng(900 + ri * 31);
    const groups = ri === 4 ? 1 : 2;
    for (let g = 0; g < groups; g++) {
      const n = 3 + Math.floor(r() * 5);
      const members = Array.from({ length: n }, (_, k) => {
        /* a loose V: slot k trails behind and to alternate sides */
        const row = Math.ceil(k / 2), side = k === 0 ? 0 : (k % 2 ? 1 : -1);
        return { back: row * (26 + r() * 10), side: side * row * (20 + r() * 8), up: (r() - 0.5) * 18,
          flapF: 3.0 + r() * 1.6, ph: r() * 6.28, glide: r() * 6.28, sc: 1.25 + r() * 0.35, wob: r() * 6.28 };
      });
      flocks.push({ rt, off: (g / groups + r() * 0.2) % 1, members, gap: 700 + r() * 900, speed: rt.speed * (0.9 + r() * 0.2), alt: rt.alt + (r() - 0.5) * 120 });
    }
  });
  const loners = Array.from({ length: 6 }, (_, i) => {
    const r = rng(1700 + i * 13);
    return { cx: 600 + r() * 2700, cy: 260 + r() * 520, rad: 140 + r() * 220, per: 26 + r() * 20, dir: r() < 0.5 ? 1 : -1,
      drift: (r() - 0.5) * 30, ph: r() * 6.28, alt: 900 + r() * 900, flapF: 3.2 + r() * 1.2, glide: r() * 6.28, sc: 1.3 + r() * 0.3 };
  });
  const nBirds = flocks.reduce((n, f) => n + f.members.length, 0) + loners.length;
  const bBodies = instanced(birdBody, birdMat(), nBirds, 6);
  const bWingL = instanced(wing(1), birdMat(), nBirds, 6), bWingR = instanced(wing(-1), birdMat(), nBirds, 6);
  {
    const r = rng(55);
    for (let i = 0; i < nBirds; i++) { const c = C(r() < 0.7 ? '#9C5A36' : '#B86C3E'); for (const m of [bBodies, bWingL, bWingR]) m.setColorAt(i, c); }
  }
  const A2 = [0, 0], B2 = [0, 0];
  function placeBird(i, sx, sy, alt, yaw, roll, sc, fade, flap) {
    ground(sx, sy, P, alt);
    setM(bBodies, i, P, yaw, roll, 0, sc * BIG * (fade > 0 ? 1 : 0));
    E.set(roll, yaw, 0, 'YXZ'); Q.setFromEuler(E);
    for (const [mesh, sgn] of [[bWingL, 1], [bWingR, -1]]) {
      Q2.setFromEuler(E2.set(sgn * -flap, 0, 0)).premultiply(Q);
      mesh.setMatrixAt(i, M.compose(P, Q2, S.setScalar(sc * BIG * (fade > 0 ? 1 : 0))));
      mesh.geometry.attributes.fade.array[i] = fade;
    }
    bBodies.geometry.attributes.fade.array[i] = fade;
  }
  const flapOf = (b, t) => {
    const burst = 0.5 + 0.5 * Math.sin(t * 0.7 + b.glide);
    return burst > 0.35 ? Math.sin(t * b.flapF * 6.283 + b.ph) * 0.95 : 0.16 + Math.sin(t * 1.3 + b.ph) * 0.05;
  };
  function updateBirds(t) {
    let i = 0;
    for (const f of flocks) {
      const loop = f.rt.len + f.gap;
      const s = ((f.off * loop + f.speed * t) % loop + loop) % loop;
      for (const b of f.members) {
        const sb = s - b.back;
        const on = sb > 0 && sb < f.rt.len;
        routeAt(f.rt, sb, A2); routeAt(f.rt, sb + 8, B2);
        const dx = B2[0] - A2[0], dy = B2[1] - A2[1], dl = Math.hypot(dx, dy) || 1;
        /* sideways slot, perpendicular to the direction of travel on screen */
        const wob = Math.sin(t * 0.6 + b.wob) * 6;
        const sx = A2[0] - dy / dl * (b.side + wob), sy = A2[1] + dx / dl * (b.side + wob) * 0.5 + b.up;
        /* bank into the bend: curvature of the route here */
        routeAt(f.rt, sb + 60, B2);
        const turn = Math.atan2(B2[1] - A2[1], B2[0] - A2[0]) - Math.atan2(dy, dx);
        const roll = Math.max(-0.5, Math.min(0.5, Math.atan2(Math.sin(turn), Math.cos(turn)) * 2.2));
        placeBird(i++, sx, sy, f.alt, headingOf(dx, dy), roll, b.sc, on ? 1 : 0, flapOf(b, t));
      }
    }
    for (const b of loners) {
      /* wheeling: a wide circle that drifts, banked, mostly gliding */
      const w = (2 * Math.PI / b.per) * b.dir, a = b.ph + w * t;
      const cx = b.cx + Math.sin(t * 0.013 + b.ph) * b.drift * 10, cy = b.cy;
      const sx = cx + Math.cos(a) * b.rad, sy = cy + Math.sin(a) * b.rad * 0.45;
      const dx = -Math.sin(a) * b.dir, dy = Math.cos(a) * b.dir * 0.45;
      placeBird(i++, sx, sy, b.alt, headingOf(dx, dy), -b.dir * 0.45, b.sc, 1, flapOf(b, t) * 0.8);
    }
    for (const m of [bBodies, bWingL, bWingR]) { m.instanceMatrix.needsUpdate = true; m.geometry.attributes.fade.needsUpdate = true; }
  }

  /* ── pedal boats drifting on the lakes ──────────────────────── */
  let boatTick = null;
  {
    const inPoly = (x, z, q) => { let c = false; for (let i = 0, j = q.length - 1; i < q.length; j = i++) { const [ax, az] = q[i], [bx, bz] = q[j]; if ((az > z) !== (bz > z) && x < ax + (z - az) * (bx - ax) / (bz - az)) c = !c; } return c; };
    const edgeD = (x, z, q) => { let m = 1e9; for (let i = 0, j = q.length - 1; i < q.length; j = i++) { const a = q[j], b = q[i], vx = b[0] - a[0], vz = b[1] - a[1], L2 = vx * vx + vz * vz || 1, t = Math.max(0, Math.min(1, ((x - a[0]) * vx + (z - a[1]) * vz) / L2)); m = Math.min(m, Math.hypot(x - a[0] - vx * t, z - a[1] - vz * t)); } return m; };
    const lakes = WATER.filter((q) => q.length > 8);
    const fw = FOUNTAINS.map((f) => ground(f.x, f.y));
    const ok = (x, z) => {
      const home = lakes.filter((q) => inPoly(x, z, q));
      if (home.length !== 1) return false;                         /* clear of where two basins overlap */
      if (lakes.some((q) => edgeD(x, z, q) < 34)) return false;
      if (fw.some((f) => Math.hypot(f.x - x, f.z - z) < 50)) return false;
      for (const wk of LAND.walks) for (let i = 0; i < wk.p.length - 1; i++) {
        const a = wk.p[i], b = wk.p[i + 1], vx = b[0] - a[0], vz = b[1] - a[1], L2 = vx * vx + vz * vz || 1, t = Math.max(0, Math.min(1, ((x - a[0]) * vx + (z - a[1]) * vz) / L2));
        if (Math.hypot(x - a[0] - vx * t, z - a[1] - vz * t) < wk.w / 2 + 30) return false;
      }
      return true;
    };
    const spots = [];
    for (const q of lakes) {
      const xs = q.map((v) => v[0]), zs = q.map((v) => v[1]);
      for (let x = Math.min(...xs); x < Math.max(...xs); x += 12) for (let z = Math.min(...zs); z < Math.max(...zs); z += 12) if (ok(x, z)) spots.push([x, z]);
    }
    const br = rng(6161), boats = [];
    for (let k = 0; k < 40 && boats.length < 5 && spots.length; k++) {
      const [x, z] = spots[Math.floor(br() * spots.length)];
      if (boats.some((b) => Math.hypot(b.x - x, b.z - z) < 70)) continue;
      boats.push({ x, z, rr: 8 + br() * 10, per: 55 + br() * 45, ph: br() * 6.28, dir: br() < 0.5 ? 1 : -1, c: ['#E07A3E', '#F3EBDD', '#4E9FA3', '#E9B23C'][boats.length % 4] });
    }
    if (boats.length) {
      const hull = new CylinderGeometry(1, 1, 3, 16).scale(8.5, 1, 4.6);
      const parts = (c) => mergeGeometries([
        paint(flat(hull.clone().translate(0, 1.5, 0)), lin('#F6F3EE')), paint(flat(new BoxGeometry(9, 1.2, 6).translate(-1, 3.4, 0)), lin('#3D4750')),
        ...[[-4, -2.4], [-4, 2.4], [3, -2.4], [3, 2.4]].map(([px, pz]) => paint(flat(new BoxGeometry(0.5, 5, 0.5).translate(px, 5.5, pz)), lin('#E9E4DC'))),
        paint(flat(new BoxGeometry(9.5, 0.9, 6.6).translate(-0.5, 8.3, 0)), lin(c))
      ]);
      const meshes = boats.map((b) => { const m = new Mesh(parts(b.c), plainMat()); m.castShadow = true; scene.add(m); return m; });
      boatTick = (t) => boats.forEach((b, i) => {
        const a = b.ph + b.dir * t * 6.283 / b.per;
        meshes[i].position.set(b.x + Math.cos(a) * b.rr, 2.2 + 0.25 * Math.sin(t * 1.4 + b.ph), b.z + Math.sin(a) * b.rr);
        meshes[i].rotation.y = -a - b.dir * Math.PI / 2;
      });
      boatTick(0);
    }
  }
  /* ── fountains: ballistic droplets on the GPU, in a basin ─── */
  const fMats = [];
  FOUNTAINS.forEach((f, fi) => {
    const base = ground(f.x, f.y);
    const basin = paint(flat(new CylinderGeometry(f.r * PX * 0.55, f.r * PX * 0.6, 5, 28).translate(base.x, 2.5, base.z)), lin('#EEE8DF'));
    const pool = paint(flat(new CylinderGeometry(f.r * PX * 0.48, f.r * PX * 0.48, 1, 28).translate(base.x, 5.1, base.z)), lin('#7FB2B6'));
    const jet = paint(flat(new CylinderGeometry(2.2, 3.2, 9, 10).translate(base.x, 6, base.z)), lin('#E6E0D6'));
    addStatic([basin, pool, jet], plainMat(), { cast: true });
    const n = 520, seed = new Float32Array(n * 4), r = rng(7000 + fi);
    for (let i = 0; i < n; i++) seed.set([r(), r(), r(), r()], i * 4);
    const g = new BufferGeometry();
    g.setAttribute('position', new BufferAttribute(new Float32Array(n * 3), 3));
    g.setAttribute('seed', new BufferAttribute(seed, 4));
    const hWorld = f.h / Math.hypot(R.y, U.y);
    const mat = new ShaderMaterial({
      uniforms: { t: { value: 0 }, px: { value: 1 }, base: { value: base.clone().setY(8) }, h: { value: hWorld }, rad: { value: f.r * PX * 0.35 } },
      transparent: true, depthWrite: false,
      vertexShader: `uniform float t; uniform float px; uniform vec3 base; uniform float h; uniform float rad; attribute vec4 seed; varying float vA;
        void main(){ float life = 1.15 + seed.w * 0.25; float a = fract(t / life + seed.x); float g = 8.0 * h / (life * life);
          float vy = g * life * 0.5 * (0.82 + 0.18 * seed.y); float ang = seed.z * 6.2832;
          vec3 p = base + vec3(cos(ang), 0.0, sin(ang)) * rad * a * (0.6 + seed.y) + vec3(0.0, max(0.0, vy * a * life - 0.5 * g * pow(a * life, 2.0)), 0.0);
          vA = smoothstep(0.0, 0.08, a) * (1.0 - smoothstep(0.75, 1.0, a));
          gl_PointSize = (1.3 + seed.y * 1.3) * px + 1.0; gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.0); }`,
      fragmentShader: `varying float vA; void main(){ float d = length(gl_PointCoord - 0.5); gl_FragColor = vec4(0.94, 0.97, 1.0, vA * 0.6 * smoothstep(0.5, 0.1, d)); }`
    });
    const pts = new Points(g, mat); pts.frustumCulled = false; pts.renderOrder = 8;
    scene.add(pts); fMats.push(mat);
  });

  /* ── sizing: the same cover crop, top-anchored, that hero.js assumes ── */
  let pxScale = 1, shadowDone = false;
  function resize() {
    const cw = canvas.clientWidth, ch = canvas.clientHeight;
    if (!cw || !ch) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    renderer.setPixelRatio(dpr);
    renderer.setSize(cw, ch, false);
    let s = Math.max(cw / FW, ch / FH), vw = cw / s, vh = ch / s, x0 = (FW - vw) / 2, y0 = 0;
    /* ?view=x,y,w frames a piece of the city at that size, for close inspection */
    const view = Q_.get('view');
    if (view) { const [vx, vy, ww] = view.split(',').map(Number); s = cw / ww; vw = ww; vh = ch / s; x0 = vx; y0 = vy; }
    Object.assign(cam, { left: x0 - FW / 2, right: x0 + vw - FW / 2, top: FH / 2 - y0, bottom: FH / 2 - y0 - vh });
    cam.updateProjectionMatrix();
    pxScale = s * dpr;
    fMats.forEach((m) => { m.uniforms.px.value = pxScale; });
    const big = cw * dpr > 1600;
    const size = big ? 4096 : 2048;
    if (sun.shadow.mapSize.x !== size) {
      sun.shadow.mapSize.set(size, size);
      if (sun.shadow.map) { sun.shadow.map.dispose(); sun.shadow.map = null; }
      shadowDone = false;
    }
  }

  /* ── loop ────────────────────────────────────────────────── */
  let raf = 0, running = false, ready = false;
  const t0 = performance.now();
  /* hero.js samples the frame's top rows to colour the gap above the stage.
     The top of this frame is open sky, the clear colour, so a swatch of it
     at the frame's aspect is an exact stand-in for a rendered frame. */
  const snap = document.createElement('canvas');
  snap.width = 96; snap.height = 54; snap.naturalWidth = 96;
  { const g = snap.getContext('2d'); g.fillStyle = '#' + C(BG).getHexString(); g.fillRect(0, 0, 96, 54); }
  function frame(now) {
    const t = (now - t0) / 1000;
    fMats.forEach((m) => { m.uniforms.t.value = t; });
    updateBirds(t); updateCars(t); updatePeople(t);
    if (craneTick) craneTick(t);
    if (boatTick) boatTick(t);
    lastT = t;
    if (!shadowDone) { renderer.shadowMap.needsUpdate = true; shadowDone = true; }
    renderer.render(scene, cam);
  }
  function loop(now) {
    raf = running ? requestAnimationFrame(loop) : 0;
    if (ready) frame(now);
  }
  const api = {
    width: FW, height: FH, fit: 'cover', image: null, renderer,
    ready: new Promise((ok) => requestAnimationFrame(() => {
      resize();
      ready = true;
      frame(reduce ? t0 + 4000 : performance.now());
      api.image = snap;
      ok(snap);
    })),
    start() { if (reduce || running) return; running = true; raf = requestAnimationFrame(loop); },
    stop() { running = false; if (raf) cancelAnimationFrame(raf); raf = 0; },
    resize() { resize(); if (ready && !running) frame(reduce ? t0 + 4000 : performance.now()); }
  };
  new ResizeObserver(() => api.resize()).observe(canvas);
  if (Q_.has('inspect')) window.__city = api;
  return api;
}
