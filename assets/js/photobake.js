/* photobake.js — bake a photograph into a mesh's UV texture by camera projection.

   Pipeline (all GPU, one call):
     1. per projector: RGBA-packed depth map of the mesh alone, from the projector camera
     2. UV-space pass: a coverage pass (alpha = 1 on every rasterised texel), then one additive
        pass per projector writing (w * linearColour, w)  ->  accum.a = 1 + Σw, gutters stay 0
     3. resolve: Σwc / Σw, blended over baseMap by clamp(Σw, 0, 1); unseen texels = baseMap
     4. dilation: grow covered texels into empty UV gutters, `dilate` passes
     5. final copy into an 8-bit SRGB8_ALPHA8 target (hardware linear -> sRGB on write)

   Colour spaces: everything between passes is LINEAR sRGB in half-float targets.
     - photo: decoded sRGB -> linear in the shader, unless photo.colorSpace === SRGBColorSpace
       (then the GPU already decodes it on sampling).
     - baseMap: SRGBColorSpace -> hardware decode; LinearSRGBColorSpace -> used as is;
       NoColorSpace -> treated as sRGB-encoded and decoded in the shader.
     - output: texture.colorSpace = SRGBColorSpace, stored sRGB-encoded (8 bit), so the usual
       material.map path decodes it back to linear — same as the original glTF baseColor map.

   UV convention: texel row t holds v = t (gl_Position = uv * 2 - 1), which is exactly how three
   samples a flipY = false glTF texture, so the result drops in as material.map unchanged. */
import * as THREE from 'three';

const MAX_DEPTH_RES = 2048;

const SRGB_DECODE = /* glsl */`
vec3 srgbToLinear(vec3 c) {
  return mix(c / 12.92, pow((c + 0.055) / 1.055, vec3(2.4)), step(vec3(0.04045), c));
}`;

const FULLSCREEN_VS = /* glsl */`
varying vec2 vUv;
void main() { vUv = position.xy * 0.5 + 0.5; gl_Position = vec4(position.xy, 0.0, 1.0); }`;

const UV_VS = /* glsl */`
uniform mat4 uModel;
uniform mat3 uNormalM;
varying vec3 vW;
varying vec3 vN;
void main() {
  vW = (uModel * vec4(position, 1.0)).xyz;
  vN = uNormalM * normal;
  gl_Position = vec4(uv * 2.0 - 1.0, 0.0, 1.0);
}`;

const COVER_FS = /* glsl */`void main() { gl_FragColor = vec4(0.0, 0.0, 0.0, 1.0); }`;

const PROJECT_FS = /* glsl */`
#include <packing>
uniform sampler2D uPhoto;
uniform sampler2D uDepth;
uniform mat4 uVP;
uniform mat4 uView;
uniform vec3 uCamPos;
uniform float uNear, uFar, uBias, uWeight, uExposure, uFlipX, uPhotoRaw, uAbsN, uEdge;
varying vec3 vW;
varying vec3 vN;
${SRGB_DECODE}
void main() {
  // all texture reads happen before any discard so implicit derivatives stay well defined
  vec4 pc = uVP * vec4(vW, 1.0);
  vec2 duv = (pc.xy / max(pc.w, 1e-6)) * 0.5 + 0.5;           // projector screen uv (depth map)
  vec2 puv = vec2(uFlipX > 0.5 ? 1.0 - duv.x : duv.x, duv.y);  // photo uv
  vec3 c = texture2D(uPhoto, puv).rgb;
  float packedZ = unpackRGBAToDepth(texture2D(uDepth, duv));

  if (pc.w <= 0.0) discard;
  if (duv.x < 0.0 || duv.x > 1.0 || duv.y < 0.0 || duv.y > 1.0) discard;

  float dz = -perspectiveDepthToViewZ(packedZ, uNear, uFar);
  float fz = -(uView * vec4(vW, 1.0)).z;
  float vis = 1.0 - smoothstep(uBias, 2.0 * uBias, fz - dz);      // occluded -> 0

  float nd = dot(normalize(vN), normalize(uCamPos - vW));
  if (uAbsN > 0.5) nd = abs(nd);
  float facing = smoothstep(0.05, 0.35, nd);
  facing *= 1.0 - smoothstep(0.3, 0.55, normalize(vN).y);   // roof tops aren't in the photo: keep the base texture there

  vec2 e = min(duv, 1.0 - duv);
  float edge = smoothstep(0.0, uEdge, min(e.x, e.y));

  float w = uWeight * vis * facing * edge;
  if (w <= 0.0) discard;

  if (uPhotoRaw > 0.5) c = srgbToLinear(c);
  gl_FragColor = vec4(c * uExposure * w, w);
}`;

const BASE_SAMPLE = /* glsl */`
uniform sampler2D uBase;
uniform mat3 uBaseMat;
uniform float uHasBase, uBaseRaw;
uniform vec3 uBaseColor;
${SRGB_DECODE}
vec3 baseAt(vec2 uv) {
  if (uHasBase < 0.5) return uBaseColor;
  vec3 c = texture2D(uBase, (uBaseMat * vec3(uv, 1.0)).xy).rgb;
  return uBaseRaw > 0.5 ? srgbToLinear(c) : c;
}`;

const RESOLVE_FS = /* glsl */`
uniform sampler2D uAccum;
varying vec2 vUv;
${BASE_SAMPLE}
void main() {
  vec4 a = texture2D(uAccum, vUv);
  vec3 base = baseAt(vUv);
  float ws = a.a - 1.0;
  vec3 c = ws > 1e-4 ? a.rgb / ws : base;
  gl_FragColor = a.a < 0.5 ? vec4(0.0)                              // never rasterised: gutter
                           : vec4(mix(base, c, clamp(ws, 0.0, 1.0)), 1.0);
}`;

const DILATE_FS = /* glsl */`
uniform sampler2D uSrc;
uniform vec2 uTexel;
varying vec2 vUv;
void main() {
  vec4 c = texture2D(uSrc, vUv);
  if (c.a > 0.5) { gl_FragColor = c; return; }
  vec3 s = vec3(0.0); float n = 0.0;
  for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) {
    vec4 t = texture2D(uSrc, vUv + vec2(float(x), float(y)) * uTexel);
    if (t.a > 0.5) { s += t.rgb; n += 1.0; }
  }
  gl_FragColor = n > 0.0 ? vec4(s / n, 1.0) : vec4(0.0);
}`;

const FINAL_FS = /* glsl */`
uniform sampler2D uSrc;
varying vec2 vUv;
${BASE_SAMPLE}
void main() {
  vec4 c = texture2D(uSrc, vUv);
  vec3 base = baseAt(vUv);
  gl_FragColor = vec4(c.a > 0.5 ? c.rgb : base, 1.0);              // linear; SRGB8 target encodes
}`;

const floatRT = (size) => new THREE.WebGLRenderTarget(size, size, {
  type: THREE.HalfFloatType, format: THREE.RGBAFormat, colorSpace: THREE.LinearSRGBColorSpace,
  minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter, generateMipmaps: false, depthBuffer: false,
});

/**
 * Bake one or more projected photos into a UV texture for `mesh`.
 * @returns {THREE.Texture} sRGB texture (texture.userData.renderTarget holds its WebGLRenderTarget —
 *          call .dispose() on that when done).
 */
export async function bakePhoto(renderer, mesh, {
  projectors,
  size = 2048,
  baseMap = mesh.material && mesh.material.map,
  depthBias = 0.35,
  dilate = 8,
  exposure = 1.0,
  edgeFade = 0.04,        // photo-border fade width, in photo uv units
  absNormals = false,     // use |N·L| (for meshes with inconsistent winding)
} = {}) {
  if (!projectors || !projectors.length) throw new Error('bakePhoto: no projectors');
  const srcGeo = mesh.geometry;
  if (!srcGeo.attributes.position || !srcGeo.attributes.uv) throw new Error('bakePhoto: mesh needs position + uv');

  // normals: use the mesh's own; otherwise compute on an independent copy (never mutate the caller's geometry)
  let geo = srcGeo, ownGeo = false;
  if (!srcGeo.attributes.normal) {
    geo = new THREE.BufferGeometry();
    geo.setAttribute('position', srcGeo.attributes.position.clone());
    geo.setAttribute('uv', srcGeo.attributes.uv.clone());
    if (srcGeo.index) geo.setIndex(srcGeo.index.clone());
    geo.computeVertexNormals();
    ownGeo = true;
  }

  const model = mesh.matrixWorld.clone();
  const normalM = new THREE.Matrix3().getNormalMatrix(model);   // handles the non-uniform fit scale

  // ---- save renderer state ----
  const prev = {
    rt: renderer.getRenderTarget(), face: renderer.getActiveCubeFace(), mip: renderer.getActiveMipmapLevel(),
    clear: renderer.getClearColor(new THREE.Color()), alpha: renderer.getClearAlpha(),
    autoClear: renderer.autoClear, clipping: renderer.clippingPlanes,
    shadowNeeds: renderer.shadowMap.needsUpdate, xr: renderer.xr.enabled,
  };
  renderer.autoClear = false; renderer.clippingPlanes = []; renderer.xr.enabled = false;

  const disposables = [];
  const track = (o) => (disposables.push(o), o);
  const scene = new THREE.Scene();
  scene.matrixWorldAutoUpdate = false;
  const quadCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);

  try {
    // ---- 1. depth maps (mesh only, at its current world transform) ----
    const depthMat = track(new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking, side: THREE.DoubleSide }));
    const depthProxy = new THREE.Mesh(srcGeo, depthMat);
    depthProxy.matrixAutoUpdate = false; depthProxy.matrix.copy(model); depthProxy.matrixWorld.copy(model);
    depthProxy.frustumCulled = false;
    scene.add(depthProxy);
    const views = projectors.map((p) => {
      const cam = p.camera;
      const aspect = cam.aspect || 1;
      const w = aspect >= 1 ? MAX_DEPTH_RES : Math.round(MAX_DEPTH_RES * aspect);
      const h = aspect >= 1 ? Math.round(MAX_DEPTH_RES / aspect) : MAX_DEPTH_RES;
      const rt = track(new THREE.WebGLRenderTarget(w, h, {
        minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter, generateMipmaps: false,
      }));
      renderer.setRenderTarget(rt); renderer.setClearColor(0xffffff, 1); renderer.clear();
      renderer.render(scene, cam);
      const view = cam.matrixWorld.clone().invert();
      return { p, rt, view, vp: new THREE.Matrix4().multiplyMatrices(cam.projectionMatrix, view),
        pos: new THREE.Vector3().setFromMatrixPosition(cam.matrixWorld) };
    });
    scene.remove(depthProxy);

    // ---- 2. UV-space accumulation ----
    const accum = track(floatRT(size));
    const uvProxy = new THREE.Mesh(geo);
    uvProxy.frustumCulled = false;
    scene.add(uvProxy);
    const geoU = { uModel: { value: model }, uNormalM: { value: normalM } };
    const coverMat = track(new THREE.ShaderMaterial({
      uniforms: geoU, vertexShader: UV_VS, fragmentShader: COVER_FS,
      side: THREE.DoubleSide, depthTest: false, depthWrite: false, blending: THREE.NoBlending,
    }));
    const projU = {
      ...geoU,
      uPhoto: { value: null }, uDepth: { value: null }, uVP: { value: new THREE.Matrix4() }, uView: { value: new THREE.Matrix4() },
      uCamPos: { value: new THREE.Vector3() }, uNear: { value: 1 }, uFar: { value: 1000 }, uBias: { value: depthBias },
      uWeight: { value: 1 }, uExposure: { value: exposure }, uFlipX: { value: 0 }, uPhotoRaw: { value: 1 },
      uAbsN: { value: absNormals ? 1 : 0 }, uEdge: { value: Math.max(1e-4, edgeFade) },
    };
    const projMat = track(new THREE.ShaderMaterial({
      uniforms: projU, vertexShader: UV_VS, fragmentShader: PROJECT_FS,
      side: THREE.DoubleSide, depthTest: false, depthWrite: false, transparent: true,
      blending: THREE.CustomBlending, blendEquation: THREE.AddEquation,
      blendSrc: THREE.OneFactor, blendDst: THREE.OneFactor,
      blendSrcAlpha: THREE.OneFactor, blendDstAlpha: THREE.OneFactor, blendEquationAlpha: THREE.AddEquation,
    }));

    renderer.setRenderTarget(accum); renderer.setClearColor(0x000000, 0); renderer.clear();
    uvProxy.material = coverMat; renderer.render(scene, quadCam);
    uvProxy.material = projMat;
    for (const v of views) {
      const { p } = v;
      projU.uPhoto.value = p.photo; projU.uDepth.value = v.rt.texture;
      projU.uVP.value.copy(v.vp); projU.uView.value.copy(v.view); projU.uCamPos.value.copy(v.pos);
      projU.uNear.value = p.camera.near; projU.uFar.value = p.camera.far;
      projU.uWeight.value = p.weight ?? 1; projU.uFlipX.value = p.flipX ? 1 : 0;
      projU.uPhotoRaw.value = p.photo.colorSpace === THREE.SRGBColorSpace ? 0 : 1;
      renderer.render(scene, quadCam);
    }
    scene.remove(uvProxy);

    // ---- 3. resolve against baseMap ----
    const quad = new THREE.Mesh(track(new THREE.PlaneGeometry(2, 2)));
    quad.frustumCulled = false;
    scene.add(quad);
    if (baseMap) baseMap.updateMatrix();
    const baseU = {
      uBase: { value: baseMap || null }, uBaseMat: { value: baseMap ? baseMap.matrix.clone() : new THREE.Matrix3() },
      uHasBase: { value: baseMap ? 1 : 0 },
      uBaseRaw: { value: baseMap && baseMap.colorSpace !== THREE.SRGBColorSpace && baseMap.colorSpace !== THREE.LinearSRGBColorSpace ? 1 : 0 },
      uBaseColor: { value: new THREE.Color(0.5, 0.5, 0.5) },   // linear grey when there is no baseMap
    };
    const fsMat = (fs, extra) => track(new THREE.ShaderMaterial({
      uniforms: { ...baseU, ...extra }, vertexShader: FULLSCREEN_VS, fragmentShader: fs,
      depthTest: false, depthWrite: false, blending: THREE.NoBlending,
    }));
    let a = track(floatRT(size)), b = track(floatRT(size));
    quad.material = fsMat(RESOLVE_FS, { uAccum: { value: accum.texture } });
    renderer.setRenderTarget(a); renderer.render(scene, quadCam);

    // ---- 4. dilate into gutters ----
    const dilU = { uSrc: { value: null }, uTexel: { value: new THREE.Vector2(1 / size, 1 / size) } };
    quad.material = fsMat(DILATE_FS, dilU);
    for (let i = 0; i < dilate; i++) {
      dilU.uSrc.value = a.texture;
      renderer.setRenderTarget(b); renderer.render(scene, quadCam);
      [a, b] = [b, a];
    }

    // ---- 5. final sRGB 8-bit target (returned, not disposed) ----
    const out = new THREE.WebGLRenderTarget(size, size, {
      type: THREE.UnsignedByteType, format: THREE.RGBAFormat, colorSpace: THREE.SRGBColorSpace,
      minFilter: THREE.LinearMipmapLinearFilter, magFilter: THREE.LinearFilter, generateMipmaps: true,
      depthBuffer: false, anisotropy: Math.min(8, renderer.capabilities.getMaxAnisotropy()),
    });
    quad.material = fsMat(FINAL_FS, { uSrc: { value: a.texture } });
    renderer.setRenderTarget(out); renderer.render(scene, quadCam);   // three regenerates mips after this
    scene.remove(quad);

    const tex = out.texture;
    tex.flipY = false;                 // glTF UV convention (not uploaded, but keeps intent explicit)
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.wrapS = tex.wrapT = THREE.ClampToEdgeWrapping;
    tex.name = 'photobake';
    tex.userData.renderTarget = out;
    return tex;
  } finally {
    renderer.setRenderTarget(prev.rt, prev.face, prev.mip);
    renderer.setClearColor(prev.clear, prev.alpha);
    renderer.autoClear = prev.autoClear;
    renderer.clippingPlanes = prev.clipping;
    renderer.shadowMap.needsUpdate = prev.shadowNeeds;
    renderer.xr.enabled = prev.xr;
    for (const d of disposables) d.dispose();
    if (ownGeo) geo.dispose();
  }
}

/**
 * Clone of a PerspectiveCamera rotated half a turn about the vertical axis through `center`
 * (x,z mirrored as 2c - p, y kept), looking at the equally mirrored target. Pair with flipX:true
 * to paint the far side of a roughly symmetric subject from the same photo.
 */
export function mirroredCamera(cam, center) {
  const c = Array.isArray(center) ? new THREE.Vector3(...center) : (center || new THREE.Vector3());
  cam.updateMatrixWorld();
  const pos = new THREE.Vector3().setFromMatrixPosition(cam.matrixWorld);
  const dir = new THREE.Vector3(); cam.getWorldDirection(dir);
  const tgt = pos.clone().addScaledVector(dir, Math.max(1, pos.distanceTo(c)));
  const m = cam.clone();
  m.position.set(2 * c.x - pos.x, pos.y, 2 * c.z - pos.z);
  m.lookAt(2 * c.x - tgt.x, tgt.y, 2 * c.z - tgt.z);
  m.updateProjectionMatrix();
  m.updateMatrixWorld(true);
  return m;
}
