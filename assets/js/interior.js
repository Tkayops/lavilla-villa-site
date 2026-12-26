// Furnished villa interior — photo-scanned CC0 models from Poly Haven (polyhaven.com) plus a few
// hand-built soft pieces (sofa, platform bed, kitchen joinery) dressed in Poly Haven fabric/wood textures.
//
//   import { buildInterior } from './assets/js/interior.js';
//   const { meshes, lights } = await buildInterior({ groundGroup, upperGroup, G0: 0.6, C1: 3.5, F2: 4.2 });
//
// Every top-level object made from a glTF carries userData.src (relative .gltf path) and userData.xform
// so the layout can be rebuilt in Blender; hand-built geometry uses named MeshStandardMaterials.
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';

const ASSETS = new URL('../', import.meta.url);            // …/assets/
const MODELS = new URL('models/interior/', ASSETS).href;
const TEX = MODELS + 'textures/';
const REL = 'assets/models/interior/';

/* ---------------------------------------------------------------- loading */
const loader = new GLTFLoader();
const cache = new Map();
function model(id) {
  if (!cache.has(id)) cache.set(id, loader.loadAsync(`${MODELS}${id}/${id}_1k.gltf`).then(g => {
    g.scene.traverse(o => {
      if (!o.isMesh) return;
      o.castShadow = o.receiveShadow = true;
      for (const m of [].concat(o.material)) { m.envMapIntensity = 1; if (m.alphaTest > 0) m.alphaTest = .5; }
    });
    return g.scene;
  }));
  return cache.get(id);
}

const tl = new THREE.TextureLoader();
const tcache = new Map();
function tex(file, srgb) {
  if (!tcache.has(file)) {
    const t = tl.load(TEX + file);
    t.wrapS = t.wrapT = THREE.RepeatWrapping; t.anisotropy = 8;
    if (srgb) t.colorSpace = THREE.SRGBColorSpace;
    tcache.set(file, t);
  }
  return tcache.get(file);
}
// PBR material from a Poly Haven texture set; geometry UVs are written in metres (see boxUV), `tile` = metres per repeat.
function fabric(name, id, { tile = .5, color = 0xffffff, diff = true, normal = 1, rough = 1, ...rest } = {}) {
  const set = t => { const c = t.clone(); c.repeat.set(1 / tile, 1 / tile); c.needsUpdate = true; return c; };
  const m = new THREE.MeshStandardMaterial({
    name, color, roughness: rough, envMapIntensity: 1,
    map: diff ? set(tex(`${id}_diff_1k.jpg`, true)) : null,
    normalMap: set(tex(`${id}_nor_gl_1k.jpg`)),
    roughnessMap: set(tex(`${id}_rough_1k.jpg`)),
    ...rest,
  });
  m.normalScale.set(normal, normal);
  return m;
}
const std = (name, o) => new THREE.MeshStandardMaterial({ name, envMapIntensity: 1, ...o });

// Box-project UVs in metres (dominant-normal axis) so textures keep real scale on any box-like shape.
function boxUV(g) {
  const p = g.attributes.position, n = g.attributes.normal, uv = new Float32Array(p.count * 2);
  for (let i = 0; i < p.count; i++) {
    const ax = Math.abs(n.getX(i)), ay = Math.abs(n.getY(i)), az = Math.abs(n.getZ(i));
    let u, v;
    if (ax >= ay && ax >= az) { u = p.getZ(i); v = p.getY(i); }
    else if (ay >= az) { u = p.getX(i); v = p.getZ(i); }
    else { u = p.getX(i); v = p.getY(i); }
    uv[i * 2] = u; uv[i * 2 + 1] = v;
  }
  g.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  return g;
}

/* ---------------------------------------------------------------- builders */
function mesh(geo, mat, name) {
  const m = new THREE.Mesh(geo, mat); m.name = name || mat.name; m.castShadow = m.receiveShadow = true; return m;
}
// rounded box by min/max corners (parent-local), optional radius
function rb(parent, mat, x0, y0, z0, x1, y1, z1, r = 0, name) {
  const w = x1 - x0, h = y1 - y0, d = z1 - z0;
  const rr = Math.min(r, Math.min(w, h, d) / 2 - 1e-4);
  const g = rr > 0 ? new RoundedBoxGeometry(w, h, d, 3, rr) : new THREE.BoxGeometry(w, h, d);
  g.translate((x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2);
  const m = mesh(boxUV(g), mat, name); parent.add(m); return m;
}

/**
 * Place a glTF model: optional node filter, uniform scale, yaw (and pitch/roll for laid-down props),
 * re-centred on (x,z) by its measured bounding box and dropped so min.y = y.
 */
async function place(parent, id, { x = 0, y = 0, z = 0, rot = 0, rx = 0, rz = 0, s = 1, only = null, h = null, name } = {}) {
  const src = await model(id);
  const o = src.clone(true);
  if (only) for (const c of [...o.children]) if (!only.test(c.name)) o.remove(c);
  o.rotation.order = 'YXZ'; o.rotation.set(rx, rot, rz);
  o.scale.setScalar(s);
  o.updateMatrixWorld(true);
  let b = new THREE.Box3().setFromObject(o, true);
  if (h) { o.scale.multiplyScalar(h / (b.max.y - b.min.y)); o.updateMatrixWorld(true); b = new THREE.Box3().setFromObject(o, true); }
  o.position.set(-(b.min.x + b.max.x) / 2, -b.min.y, -(b.min.z + b.max.z) / 2);
  const g = new THREE.Group();
  g.name = name || id;
  g.add(o); g.position.set(x, y, z);
  const size = b.getSize(new THREE.Vector3());
  g.userData.src = `${REL}${id}/${id}_1k.gltf`;
  g.userData.nodes = only ? o.children.map(c => c.name) : null;
  g.userData.xform = { position: [x, y, z], rotationYXZ: [rx, rot, rz], scale: o.scale.x, size: size.toArray() };
  g.userData.top = y + size.y;
  g.userData.size = size;
  parent.add(g);
  return g;
}

/* ---------------------------------------------------------------- main */
export async function buildInterior({ groundGroup, upperGroup, G0 = 0.6, C1 = 3.5, F2 = 4.2 }) {
  const lights = [];
  const added = [];
  const G = new THREE.Group(); G.name = 'interior_ground'; groundGroup.add(G); added.push(G);
  const U = new THREE.Group(); U.name = 'interior_upper'; upperGroup.add(U); added.push(U);

  /* ---- materials ---- */
  const M = {
    boucle: fabric('sofa_boucle', 'curly_teddy_natural', { tile: .45, color: 0xf4eee4, normal: .8 }),
    linen: fabric('bed_linen', 'rough_linen', { tile: .35, diff: false, color: 0xefe9de, normal: .7 }),
    linenSheet: fabric('bed_sheet', 'rough_linen', { tile: .35, diff: false, color: 0xf7f4ee, normal: .5 }),
    jersey: fabric('headboard_fabric', 'cotton_jersey', { tile: .4, color: 0xd9cbbd, normal: .8 }),
    waffle: fabric('throw_waffle', 'waffle_pique_cotton', { tile: .25, color: 0xe0b88a, normal: 1 }),
    jute: fabric('rug_jute', 'hessian_380', { tile: .3, color: 0xeee2cc, normal: 1.2 }),
    juteBorder: fabric('rug_jute_border', 'hessian_380', { tile: .3, color: 0x8a7558, normal: 1.2 }),
    teak: fabric('teak_veneer', 'teak_veneer', { tile: 1.2, color: 0xe2c8a8, normal: .6 }),
    teakDark: fabric('teak_dark', 'teak_veneer', { tile: 1.2, color: 0x6e4a30, normal: .6 }),
    quartz: std('quartz_counter', { color: 0xebe6dd, roughness: .28 }),
    plinth: std('plinth_dark', { color: 0x1d1a17, roughness: .7 }),
    carcass: std('carcass_charcoal', { color: 0x2b2a28, roughness: .75 }),
    steel: std('brushed_steel', { color: 0xc3c5c6, metalness: 1, roughness: .32 }),
    blackMetal: std('black_metal', { color: 0x1a1a1a, metalness: .55, roughness: .45 }),
    brass: std('brass', { color: 0xc9a46a, metalness: 1, roughness: .32 }),
    glassBlack: std('cooktop_glass', { color: 0x0b0b0c, roughness: .08, metalness: .2 }),
    shade: fabric('lamp_shade_linen', 'rough_linen', { tile: .25, diff: false, color: 0xf4ead8, normal: .5, emissive: 0xffc68a, emissiveIntensity: .55, side: THREE.DoubleSide }),
    bulb: std('bulb_glow', { color: 0xfff3dc, emissive: 0xffd29a, emissiveIntensity: 2.2 }),
    led: std('led_strip', { color: 0xfff0d8, emissive: 0xffcf8f, emissiveIntensity: 1.6 }),
    ceramicBlack: std('ceramic_black', { color: 0x2a2725, roughness: .5 }),
  };

  /* ---- helpers for repeated pieces ---- */
  const tableLamp = async (parent, x, y, z, s = 1) => {
    const base = await place(parent, 'ceramic_vase_02', { x, y, z, s: .9 * s, name: 'table_lamp_base' });
    const top = base.userData.top;
    const neck = mesh(new THREE.CylinderGeometry(.008, .008, .07 * s, 8), M.brass, 'table_lamp_neck'); neck.position.set(x, top + .035 * s, z); parent.add(neck);
    const sh = mesh(new THREE.CylinderGeometry(.13 * s, .16 * s, .2 * s, 40, 1, true), M.shade, 'table_lamp_shade');
    sh.position.set(x, top + .07 * s + .07 * s, z); sh.castShadow = false; parent.add(sh);
    const b = mesh(new THREE.SphereGeometry(.03 * s, 12, 8), M.bulb, 'table_lamp_bulb'); b.position.set(x, top + .1 * s, z); b.castShadow = false; parent.add(b);
    return top + .27 * s;
  };
  const floorLamp = (parent, x, y, z) => {
    const g = new THREE.Group(); g.name = 'floor_lamp'; g.position.set(x, y, z); parent.add(g);
    const base = mesh(new THREE.CylinderGeometry(.16, .17, .025, 40), M.blackMetal, 'floor_lamp_base'); base.position.y = .0125; g.add(base);
    const pole = mesh(new THREE.CylinderGeometry(.011, .011, 1.42, 10), M.brass, 'floor_lamp_pole'); pole.position.y = .025 + .71; g.add(pole);
    const sh = mesh(new THREE.CylinderGeometry(.2, .24, .34, 48, 1, true), M.shade, 'floor_lamp_shade'); sh.position.y = 1.5; sh.castShadow = false; g.add(sh);
    const b = mesh(new THREE.SphereGeometry(.045, 12, 8), M.bulb, 'floor_lamp_bulb'); b.position.y = 1.46; b.castShadow = false; g.add(b);
    return g;
  };
  // clay pot + scanned plant (Poly Haven plants without pots)
  const pottedPlant = async (parent, plantId, only, x, y, z, potS, plantS = 1, rot = 0, sink = .06) => {
    const pot = await place(parent, 'planter_pot_clay', { x, y, z, s: potS, rot, name: 'planter_pot' });
    return place(parent, plantId, { x, y: pot.userData.top - sink * potS, z, s: plantS, rot, only, name: plantId });
  };

  const jobs = [];
  const P = (...a) => { const p = place(...a); jobs.push(p); return { then: fn => { const q = p.then(fn); jobs.push(q); return q; } }; };

  /* ================================================================ GROUND FLOOR */
  const y0 = G0;

  /* ---------- living (x −7..−2) ---------- */
  // jute rug with a darker bound edge
  {
    const cx = -4.65, cz = -1.55, w = 3.5, d = 2.7;
    rb(G, M.juteBorder, cx - w / 2, y0, cz - d / 2, cx + w / 2, y0 + .012, cz + d / 2, .004, 'living_rug_border');
    rb(G, M.jute, cx - w / 2 + .06, y0 + .001, cz - d / 2 + .06, cx + w / 2 - .06, y0 + .014, cz + d / 2 - .06, .004, 'living_rug');
  }
  // modern low sofa (hand-built, bouclé), facing +z toward the garden
  {
    const S = new THREE.Group(); S.name = 'sofa'; S.position.set(-4.65, y0, -3.0); G.add(S);
    const L = 2.7, D = .98, hx = L / 2, hz = D / 2;
    rb(S, M.plinth, -hx + .08, 0, -hz + .08, hx - .08, .07, hz - .08, 0, 'sofa_plinth');
    rb(S, M.boucle, -hx, .07, -hz, hx, .32, hz, .05, 'sofa_base');
    rb(S, M.boucle, -hx, .07, -hz, hx, .78, -hz + .2, .07, 'sofa_back');
    rb(S, M.boucle, -hx, .07, -hz, -hx + .22, .62, hz, .07, 'sofa_arm_l');
    rb(S, M.boucle, hx - .22, .07, -hz, hx, .62, hz, .07, 'sofa_arm_r');
    const ix0 = -hx + .23, ix1 = hx - .23, half = (ix1 - ix0) / 2;
    for (let i = 0; i < 2; i++) {
      const a = ix0 + i * half + .008, b = ix0 + (i + 1) * half - .008;
      rb(S, M.boucle, a, .31, -hz + .2, b, .48, hz - .01, .07, 'sofa_seat_cushion');
      const bc = rb(S, M.boucle, a, 0, -.11, b, .5, .11, .1, 'sofa_back_cushion');
      bc.position.set(0, .47, -hz + .32); bc.rotation.x = -.16;
    }
    S.userData.handBuilt = 'low modular sofa 2.7×0.98 m';
  }
  P(G, 'throw_pillows_01', { x: -5.55, y: y0 + .48, z: -3.07, rot: .25, s: .95, name: 'sofa_pillows_l' });
  P(G, 'throw_pillows_01', { x: -3.75, y: y0 + .48, z: -3.07, rot: Math.PI - .25, s: .95, name: 'sofa_pillows_r' });

  // coffee table + styling
  P(G, 'modern_coffee_table_01', { x: -4.65, y: y0 + .014, z: -1.5, rot: Math.PI / 2 }).then(async t => {
    const ty = t.userData.top;
    const b1 = await place(G, 'book_encyclopedia_set_01', { only: /book13$/, x: -4.95, y: ty, z: -1.55, rz: Math.PI / 2, rot: .2 });
    const b2 = await place(G, 'book_encyclopedia_set_01', { only: /book15$/, x: -4.96, y: b1.userData.top, z: -1.54, rz: Math.PI / 2, rot: -.1 });
    await place(G, 'carved_wooden_elephant', { x: -4.97, y: b2.userData.top, z: -1.55, rot: .6, s: 1.3 });
    await place(G, 'potted_plant_04', { x: -4.3, y: ty, z: -1.42 });
    await place(G, 'lambis_shell', { x: -4.6, y: ty, z: -1.72, rot: 1.9 });
  });
  // armchairs opposite the sofa, angled in
  P(G, 'modern_arm_chair_01', { x: -5.75, y: y0, z: -.05, rot: Math.PI + .35, name: 'armchair_l' });
  P(G, 'modern_arm_chair_01', { x: -3.55, y: y0, z: -.05, rot: Math.PI - .35, name: 'armchair_r' });
  P(G, 'wicker_basket_02', { x: -6.7, y: y0, z: -.1, rot: .4, s: 1.6, only: /base$/ });

  // side table + lamp at the left sofa end, floor lamp at the right
  P(G, 'side_table_01', { x: -6.45, y: y0, z: -2.85, rot: Math.PI / 2 }).then(async t => {
    await tableLamp(G, -6.45, t.userData.top, -2.95);
    await place(G, 'standing_picture_frame_02', { x: -6.5, y: t.userData.top, z: -2.62, rot: -Math.PI / 2 + .3 });
  });
  floorLamp(G, -3.0, y0, -3.25);
  const lampL = new THREE.PointLight(0xffc27e, 2.2, 6, 2); lampL.position.set(-3.0, y0 + 1.48, -3.25); lampL.name = 'floor_lamp_light'; G.add(lampL); lights.push(lampL);

  // media console on the back wall + art + objects
  P(G, 'modern_wooden_cabinet', { x: -4.65, y: y0, z: -4.42 + .27, name: 'living_console' }).then(async c => {
    const ty = c.userData.top;
    await place(G, 'ceramic_vase_01', { x: -5.65, y: ty, z: -4.18, s: 1.0 });
    await place(G, 'ceramic_vase_03', { x: -5.42, y: ty, z: -4.2, s: 1.0 });
    await place(G, 'book_encyclopedia_set_01', { only: /book0[1-9]$|book1[0-2]$/, x: -4.45, y: ty, z: -4.22, rot: 0 });
    await place(G, 'wooden_bowl_01', { x: -4.95, y: ty, z: -4.15, s: .9 });
    await pottedPlant(G, 'calathea_orbifolia_01', /_a$/, -3.75, ty, -4.18, 1.25, .9);
  });
  P(G, 'hanging_picture_frame_01', { x: -5.2, y: y0 + 1.15, z: -4.42 + .012, s: 1.3, name: 'art_l' });
  P(G, 'hanging_picture_frame_01', { x: -4.1, y: y0 + 1.15, z: -4.42 + .012, s: 1.3, name: 'art_r' });

  // big money tree in the back-left corner, alocasia + reading chair by the glass
  jobs.push(pottedPlant(G, 'pachira_aquatica_01', /_d$/, -7.0, y0, -3.85, 2.3, 1.05, .4, .1));
  P(G, 'mid_century_lounge_chair', { x: -6.2, y: y0, z: 2.55, rot: .75, s: .9, name: 'reading_chair' });
  P(G, 'side_table_01', { x: -6.95, y: y0, z: 1.75, rot: .2, s: .9, name: 'reading_side_table' }).then(async t => {
    await place(G, 'ceramic_vase_04', { x: -6.95, y: t.userData.top, z: 1.75, s: .9 });
  });
  P(G, 'potted_plant_01', { x: -7.0, y: y0, z: 3.85, s: 1.15, rot: 1.2 });
  P(G, 'potted_plant_02', { x: -2.9, y: y0, z: 3.9, s: 1.5, rot: 2.1, name: 'alocasia_front' });

  /* ---------- dining (around x −1.2..1.2, z −3.4..−2.0) ---------- */
  P(G, 'dining_table', { only: /^dining_table$/, x: 0, y: y0, z: -2.7 }).then(async t => {
    const ty = t.userData.top;
    await place(G, 'ceramic_vase_01', { x: -.12, y: ty, z: -2.72, s: .85 });
    await place(G, 'ceramic_vase_03', { x: .1, y: ty, z: -2.64, s: .8 });
    await place(G, 'ceramic_vase_04', { x: .28, y: ty, z: -2.76, s: .55 });
  });
  for (const [x, z, r] of [[-.5, -3.5, 0], [.5, -3.5, 0], [-.5, -1.9, Math.PI], [.5, -1.9, Math.PI], [-1.3, -2.7, Math.PI / 2], [1.3, -2.7, -Math.PI / 2]])
    P(G, 'dining_chair_02', { x, y: y0, z, rot: r, name: 'dining_chair' });
  for (const x of [-.62, 0, .62]) P(G, 'modern_ceiling_lamp_01', { x, y: C1 - .95, z: -2.7, name: 'dining_pendant' });

  /* ---------- kitchen: back run x 1.8..6.2, island x 2.2..5.0 ---------- */
  {
    const K = new THREE.Group(); K.name = 'kitchen'; G.add(K);
    const zb = -4.42, zf = -3.8, top = y0 + .9;
    rb(K, M.plinth, 1.8, y0, zb, 6.2, y0 + .1, zf - .06, 0, 'kitchen_plinth');
    rb(K, M.carcass, 1.8, y0 + .1, zb, 6.2, top - .04, zf - .02, 0, 'kitchen_carcass');
    const nd = 8, dw = 4.4 / nd;
    for (let i = 0; i < nd; i++) {
      const x0 = 1.8 + i * dw + .003, x1 = 1.8 + (i + 1) * dw - .003;
      rb(K, M.teak, x0, y0 + .105, zf - .02, x1, top - .045, zf, .003, 'kitchen_door');
      const hx = i % 2 ? x0 + .04 : x1 - .04;
      rb(K, M.brass, hx - .006, top - .2, zf, hx + .006, top - .06, zf + .02, .004, 'kitchen_pull');
    }
    // counter with a cut-out for the sink
    const sx0 = 3.45, sx1 = 4.15, sz0 = -4.28, sz1 = -3.88, ct = .04;
    rb(K, M.quartz, 1.78, top - ct, zb, sx0, top, zf + .03, .004, 'kitchen_counter');
    rb(K, M.quartz, sx1, top - ct, zb, 6.22, top, zf + .03, .004, 'kitchen_counter');
    rb(K, M.quartz, sx0, top - ct, zb, sx1, top, sz0, 0, 'kitchen_counter');
    rb(K, M.quartz, sx0, top - ct, sz1, sx1, top, zf + .03, 0, 'kitchen_counter');
    // sink basin
    const bd = .2;
    rb(K, M.steel, sx0, top - ct - bd, sz0, sx1, top - ct - bd + .01, sz1, 0, 'sink');
    rb(K, M.steel, sx0, top - ct - bd, sz0, sx0 + .01, top - ct, sz1, 0, 'sink');
    rb(K, M.steel, sx1 - .01, top - ct - bd, sz0, sx1, top - ct, sz1, 0, 'sink');
    rb(K, M.steel, sx0, top - ct - bd, sz0, sx1, top - ct, sz0 + .01, 0, 'sink');
    rb(K, M.steel, sx0, top - ct - bd, sz1 - .01, sx1, top - ct, sz1, 0, 'sink');
    // faucet
    const fx = (sx0 + sx1) / 2, fz = -4.34;
    const curve = new THREE.CatmullRomCurve3([V(fx, top, fz), V(fx, top + .25, fz), V(fx, top + .36, fz + .05), V(fx, top + .35, fz + .17), V(fx, top + .27, fz + .21)]);
    K.add(mesh(new THREE.TubeGeometry(curve, 40, .012, 12), M.blackMetal, 'faucet'));
    const fb = mesh(new THREE.CylinderGeometry(.025, .028, .05, 20), M.blackMetal, 'faucet'); fb.position.set(fx, top + .025, fz); K.add(fb);
    const lever = mesh(new THREE.CylinderGeometry(.006, .006, .1, 8), M.blackMetal, 'faucet'); lever.position.set(fx + .05, top + .17, fz); lever.rotation.z = -1.1; K.add(lever);
    // cooktop
    rb(K, M.glassBlack, 4.95, top, -4.32, 5.6, top + .006, -3.86, .004, 'cooktop');
    for (const [cx, cz, r] of [[5.1, -4.18, .09], [5.42, -4.18, .07], [5.1, -3.98, .07], [5.42, -3.98, .09]]) {
      const ring = mesh(new THREE.RingGeometry(r - .004, r, 40), std('cooktop_ring', { color: 0x555555, roughness: .4 }), 'cooktop_ring');
      ring.rotation.x = -Math.PI / 2; ring.position.set(cx, top + .0065, cz); ring.castShadow = false; K.add(ring);
    }
    // stone backsplash
    rb(K, M.quartz, 1.8, top, zb, 6.2, y0 + 1.5, zb + .015, 0, 'kitchen_backsplash');
    // upper cabinets + open shelves
    const uy0 = y0 + 1.55, uy1 = y0 + 2.45, ud = .36;
    for (const [a, b] of [[1.8, 3.05], [4.55, 6.2]]) {
      rb(K, M.carcass, a, uy0, zb, b, uy1, zb + ud - .02, 0, 'upper_carcass');
      const n = Math.round((b - a) / .42), w = (b - a) / n;
      for (let i = 0; i < n; i++) rb(K, M.teak, a + i * w + .003, uy0 + .005, zb + ud - .02, a + (i + 1) * w - .003, uy1 - .005, zb + ud, .003, 'upper_door');
      rb(K, M.led, a + .03, uy0 - .006, zb + ud - .08, b - .03, uy0, zb + ud - .05, 0, 'under_cabinet_led');
    }
    for (const sy of [y0 + 1.62, y0 + 2.02]) rb(K, M.teakDark, 3.12, sy, zb, 4.48, sy + .04, zb + .28, .004, 'open_shelf');
    K.userData.handBuilt = 'kitchen joinery';

    // shelf + counter styling
    P(K, 'ceramic_vase_02', { x: 3.35, y: y0 + 1.66, z: -4.28, s: .85 });
    P(K, 'ceramic_vase_04', { x: 3.62, y: y0 + 1.66, z: -4.28, s: .8 });
    P(K, 'book_encyclopedia_set_01', { only: /book1[4-9]$/, x: 4.2, y: y0 + 1.66, z: -4.3 });
    P(K, 'wooden_bowl_01', { x: 3.6, y: y0 + 2.06, z: -4.28, s: .85 });
    P(K, 'potted_plant_04', { x: 4.2, y: y0 + 2.06, z: -4.28, s: 1.0 });
    P(K, 'ceramic_vase_03', { x: 2.2, y: top, z: -4.25, s: .75 });
    P(K, 'standing_picture_frame_02', { x: 2.55, y: top, z: -4.3, rot: -Math.PI / 2 - .2, s: 1.1 });

    // island with waterfall stone ends and fluted teak front
    const ix0 = 2.2, ix1 = 5.0, iz0 = -2.4, iz1 = -1.45, itop = y0 + .92;
    rb(K, M.carcass, ix0 + .06, y0, iz0, ix1 - .06, itop - .06, iz1 - .015, 0, 'island_body');
    rb(K, M.quartz, ix0 - .03, itop - .06, iz0 - .05, ix1 + .03, itop, -1.25, .006, 'island_top');
    rb(K, M.quartz, ix0 - .03, y0, iz0 - .05, ix0 + .03, itop - .06, -1.25, 0, 'island_waterfall');
    rb(K, M.quartz, ix1 - .03, y0, iz0 - .05, ix1 + .03, itop - .06, -1.25, 0, 'island_waterfall');
    const fl = new THREE.CylinderGeometry(.018, .018, itop - .06 - y0 - .08, 10, 1, false, 0, Math.PI);
    boxUV(fl);
    const nFl = Math.floor((ix1 - ix0 - .14) / .038);
    const flutes = new THREE.InstancedMesh(fl, M.teak, nFl); flutes.name = 'island_flutes';
    const mtx = new THREE.Matrix4();
    for (let i = 0; i < nFl; i++) { mtx.makeTranslation(ix0 + .09 + i * .038, y0 + .08 + (itop - .06 - y0 - .08) / 2, iz1 - .015); flutes.setMatrixAt(i, mtx); }
    flutes.castShadow = flutes.receiveShadow = true; K.add(flutes);
    rb(K, M.plinth, ix0 + .06, y0, iz1 - .05, ix1 - .06, y0 + .08, iz1 - .015, 0, 'island_plinth');
    // back (kitchen) side doors
    for (let i = 0; i < 6; i++) { const w = (ix1 - ix0 - .12) / 6; rb(K, M.teak, ix0 + .06 + i * w + .003, y0 + .08, iz0 - .02, ix0 + .06 + (i + 1) * w - .003, itop - .07, iz0, .003, 'island_door'); }

    // island styling: bowl of limes, vase, cookbook
    P(K, 'wooden_bowl_01', { x: 2.95, y: itop, z: -1.85 }).then(async b => {
      const by = b.userData.top - .07;
      for (const [dx, dz] of [[0, 0], [.06, .04], [-.06, .03], [.02, -.06], [-.04, -.05]]) await place(K, 'food_lime_01', { x: 2.95 + dx, y: by + (dx === 0 && dz === 0 ? .03 : 0), z: -1.85 + dz, rot: dx * 30 });
    });
    P(K, 'ceramic_vase_01', { x: 4.45, y: itop, z: -1.95, s: .8 });
    P(K, 'potted_plant_04', { x: 4.65, y: itop, z: -1.75 });
    // stools on the +z side (kept within z < −1.0)
    for (const x of [2.85, 3.6, 4.35]) P(K, 'bar_chair_round_01', { x, y: y0, z: -1.22, s: .88, rot: x * 2, name: 'counter_stool' });
  }

  // entrance + stair-foot plants
  P(G, 'potted_plant_02', { x: 2.5, y: y0, z: 3.95, s: 1.4, rot: .5, name: 'alocasia_entry' });
  P(G, 'potted_plant_01', { x: 5.45, y: y0, z: 3.85, s: 1.1, rot: 2.4 });

  /* ================================================================ UPPER FLOOR (bedroom) */
  const yu = F2;
  {
    const cx = -4.7, cz = -3.15, w = 3.4, d = 3.0;
    rb(U, M.juteBorder, cx - w / 2, yu, cz - d / 2, cx + w / 2, yu + .012, cz + d / 2, .004, 'bed_rug_border');
    rb(U, M.jute, cx - w / 2 + .06, yu + .001, cz - d / 2 + .06, cx + w / 2 - .06, yu + .014, cz + d / 2 - .06, .004, 'bed_rug');
  }
  // low platform bed (hand-built)
  {
    const B = new THREE.Group(); B.name = 'platform_bed'; B.position.set(-4.7, yu + .012, -3.5); U.add(B);
    const W = 2.1, L = 2.3, hw = W / 2, hl = L / 2;              // local z: −hl = head
    rb(B, M.plinth, -hw + .12, 0, -hl + .12, hw - .12, .1, hl - .12, 0, 'bed_plinth');
    rb(B, M.teak, -hw, .1, -hl, hw, .3, hl, .02, 'bed_frame');
    rb(B, M.linenSheet, -hw + .08, .28, -hl + .1, hw - .08, .52, hl - .08, .06, 'bed_mattress');
    // headboard: upholstered panel on a teak back
    rb(B, M.teakDark, -1.45, 0, -hl - .12, 1.45, 1.2, -hl - .04, .01, 'bed_headboard_back');
    rb(B, M.jersey, -1.25, .3, -hl - .06, 1.25, 1.12, -hl + .04, .045, 'bed_headboard');
    // duvet: top + rolled fold + side drops
    const dz0 = -hl + .72, dz1 = hl - .04;
    rb(B, M.linen, -hw + .04, .5, dz0, hw - .04, .58, dz1, .035, 'bed_duvet');
    rb(B, M.linen, -hw + .04, .49, dz0 - .02, hw - .04, .62, dz0 + .22, .06, 'bed_duvet_fold');
    rb(B, M.linen, -hw + .02, .3, dz0, -hw + .07, .57, dz1, .02, 'bed_duvet_drop');
    rb(B, M.linen, hw - .07, .3, dz0, hw - .02, .57, dz1, .02, 'bed_duvet_drop');
    rb(B, M.linen, -hw + .02, .3, dz1 - .05, hw - .02, .57, dz1 + .01, .02, 'bed_duvet_drop');
    // waffle throw across the foot
    const tz0 = hl - .62;
    rb(B, M.waffle, -hw + .01, .575, tz0, hw - .01, .6, hl + .02, .01, 'bed_throw');
    rb(B, M.waffle, -hw - .005, .38, tz0, -hw + .025, .6, hl + .02, .01, 'bed_throw');
    rb(B, M.waffle, hw - .025, .38, tz0, hw + .005, .6, hl + .02, .01, 'bed_throw');
    rb(B, M.waffle, -hw - .005, .38, hl - .01, hw + .005, .6, hl + .025, .01, 'bed_throw');
    // sleeping pillows, slightly leaning
    for (const px of [-.47, .47]) {
      const p = rb(B, M.linenSheet, -.37, -.09, -.25, .37, .09, .25, .085, 'bed_pillow');
      p.position.set(px, .64, -hl + .32); p.rotation.x = -1.05;
    }
    B.userData.handBuilt = 'low platform bed 2.1×2.3 m';
  }
  P(U, 'throw_pillows_01', { x: -4.7, y: yu + .55, z: -4.12, s: 1.0, name: 'bed_cushions' });
  // nightstands with lamps
  for (const nx of [-6.15, -3.25]) {
    P(U, 'side_table_01', { x: nx, y: yu + .012, z: -4.45, rot: Math.PI / 2, name: 'nightstand' }).then(async t => {
      await tableLamp(U, nx, t.userData.top, -4.5);
      if (nx < -5) await place(U, 'book_encyclopedia_set_01', { only: /book13$/, x: nx + .02, y: t.userData.top, z: -4.28, rz: Math.PI / 2, rot: .3 });
      else await place(U, 'potted_plant_04', { x: nx, y: t.userData.top, z: -4.28 });
    });
  }
  const bedLight = new THREE.PointLight(0xffc27e, 2.0, 6, 2); bedLight.position.set(-4.7, yu + 1.25, -3.6); bedLight.name = 'bedside_glow'; U.add(bedLight); lights.push(bedLight);
  // bench at the foot of the bed
  P(U, 'WoodenTable_01', { x: -4.7, y: yu + .012, z: -1.9, s: .8, name: 'bed_bench' }).then(async b => {
    await place(U, 'wicker_basket_02', { x: -5.1, y: b.userData.top, z: -1.9, s: 1.0 });
  });
  // lounge corner + dresser
  P(U, 'mid_century_lounge_chair', { x: -1.6, y: yu, z: -3.4, rot: -.55, s: .9, name: 'bedroom_lounge_chair' });
  P(U, 'side_table_01', { x: -.85, y: yu, z: -4.25, s: .9, name: 'lounge_side_table' }).then(async t => {
    await place(U, 'ceramic_vase_01', { x: -.85, y: t.userData.top, z: -4.25, s: .9 });
  });
  jobs.push(pottedPlant(U, 'pachira_aquatica_01', /_c$/, -2.5, yu, -4.35, 1.8, 1.0, 1.2, .1));
  P(U, 'modern_wooden_cabinet', { x: 2.2, y: yu, z: -4.75 + .27, name: 'bedroom_dresser' }).then(async c => {
    const ty = c.userData.top;
    await place(U, 'ceramic_vase_03', { x: 1.3, y: ty, z: -4.5 });
    await place(U, 'ceramic_vase_02', { x: 1.55, y: ty, z: -4.5 });
    await place(U, 'carved_wooden_elephant', { x: 2.6, y: ty, z: -4.45, s: 1.6, rot: .3 });
    await place(U, 'lambis_shell', { x: 3.0, y: ty, z: -4.42, rot: .8 });
  });
  P(U, 'hanging_picture_frame_01', { x: 2.2, y: yu + 1.05, z: -4.75 + .012, s: 1.45, name: 'bedroom_art' });
  P(U, 'potted_plant_02', { x: 4.0, y: yu, z: -4.25, s: 1.4, rot: 1.0 });
  P(U, 'potted_plant_01', { x: -7.45, y: yu, z: 3.75, s: 1.1 });
  jobs.push(pottedPlant(U, 'calathea_orbifolia_01', /_b$/, -6.8, yu, 3.9, 1.4, 1.1));
  P(U, 'modern_arm_chair_01', { x: -.6, y: yu, z: 2.8, rot: Math.PI * .85, name: 'bedroom_armchair' });

  /* ---- finish ---- */
  for (let k = 0; k < jobs.length; k++) await jobs[k];   // jobs may append more while resolving
  // pendant globes glow
  G.traverse(g => {
    if (!g.userData.src?.includes('modern_ceiling_lamp_01')) return;
    g.traverse(o => {
      if (o.isMesh && /globe|glass/i.test(o.material.name)) {
        if (!o.material.userData.glow) { o.material = o.material.clone(); o.material.userData.glow = 1; o.material.emissive = new THREE.Color(0xffd6a0); o.material.emissiveIntensity = 1.3; }
        o.castShadow = false;
      }
    });
  });

  const meshes = [];
  for (const g of added) g.traverse(o => { if (o.isMesh) meshes.push(o); });
  return { meshes, lights };
}

function V(x, y, z) { return new THREE.Vector3(x, y, z); }
