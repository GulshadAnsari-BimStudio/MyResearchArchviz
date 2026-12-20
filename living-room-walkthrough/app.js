import * as T from 'three';
import { GLTFLoader } from './vendor/GLTFLoader.js';
import { MeshoptDecoder } from './vendor/meshopt_decoder.module.js';

// Lighting was baked in Blender, one picture per light. This page adds the pictures together
// in the proportions the visitor chooses, so any mix of lights stays physically believable.
const STATES = ['day_open', 'day_sheer', 'day_drape', 'lamp', 'led', 'ceiling', 'down'];
const GAIN = { day: 1.0, lamp: 5.0, led: 1.0, ceiling: 1.5, down: 1.6 };
const VERSION = new URL(import.meta.url).search;         // every update loads a matching set of files
const A = 'assets/', $ = s => document.querySelector(s), $$ = s => [...document.querySelectorAll(s)];
const calm = matchMedia('(prefers-reduced-motion: reduce)').matches, touch = matchMedia('(pointer: coarse)').matches;
const fail = m => { $('#load').classList.remove('off'); $('#msg').textContent = m; $('#load i').hidden = true; };

// ---------------------------------------------------------------- renderer
T.ShaderChunk.tonemapping_pars_fragment = T.ShaderChunk.tonemapping_pars_fragment.replace('color = agxDefaultContrastApprox( color );',
  'color = agxDefaultContrastApprox( color ); color = pow( max( color, 0.0 ), vec3( 1.32 ) ); color = mix( vec3( dot( color, vec3( .2126, .7152, .0722 ) ) ), color, 1.12 );');
const canvas = $('#view');
let renderer;
try { renderer = new T.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' }); }
catch (e) { fail('This browser cannot show 3D. Please try a recent Chrome, Edge, Safari or Firefox.'); throw e; }
renderer.setPixelRatio(Math.min(devicePixelRatio, touch ? 1.5 : 2));
renderer.toneMapping = T.AgXToneMapping;
const scene = new T.Scene(), camera = new T.PerspectiveCamera(60, 1, .05, 300);
camera.rotation.order = 'YXZ';
const V = (x, y, z) => new T.Vector3(x, z, -y);          // Blender axes -> web axes

// ---------------------------------------------------------------- loading
const queue = [], jobs = []; let running = 0, got = 0;
async function grab(url) {                                // a few at a time, with retries for weak connections
  for (let n = 0; ; n++) {
    try { const r = await fetch(url + VERSION); if (!r.ok) throw Error(url + ' ' + r.status); return await r.blob(); }
    catch (e) { if (n === 4) throw e; await new Promise(f => setTimeout(f, 300 * 2 ** n)); }
  }
}
function next() { while (running < 4 && queue.length) { running++; queue.shift()().finally(() => { running--; next(); }); } }
function load(url, use) {
  const job = new Promise((ok, no) => queue.push(() => grab(url).then(use).then(v => { $('#bar').style.width = ++got / jobs.length * 100 + '%'; ok(v); }).catch(no)));
  jobs.push(job); job.catch(() => {}); next(); return job;
}
function pic(name, { color = true, wrap, aniso = 8, max = 0 } = {}) {
  const t = new T.Texture(); t.flipY = false; t.colorSpace = color ? T.SRGBColorSpace : T.NoColorSpace;
  if (wrap) t.wrapS = t.wrapT = wrap;
  t.anisotropy = Math.min(aniso, renderer.capabilities.getMaxAnisotropy());
  load(A + name + '.webp', async b => {
    t.image = await createImageBitmap(b, { premultiplyAlpha: 'none', colorSpaceConversion: 'none', ...(max ? { resizeWidth: max, resizeHeight: max, resizeQuality: 'high' } : {}) });
    t.needsUpdate = true;
  });
  return t;
}

// ---------------------------------------------------------------- light mixer
const weights = new Float32Array(7), tint = Array.from({ length: 7 }, () => new T.Vector3());
const quadScene = new T.Scene(), quadCam = new T.OrthographicCamera(-1, 1, 1, -1, 0, 1);
const quad = new T.Mesh(new T.PlaneGeometry(2, 2)); quad.frustumCulled = false; quadScene.add(quad);
function mixer(group, size, info) {
  const u = { w: { value: tint }, k: { value: STATES.map(s => info[`${group}_${s}`].scale) } };
  STATES.forEach((s, i) => {
    const t = pic(`lm_${group}_${s}`, { color: false, aniso: 1, max: touch && (group === 'shell' || group === 'furn') ? 1024 : 0 }); t.generateMipmaps = false; t.minFilter = T.LinearFilter; u['m' + i] = { value: t };
  });
  const mat = new T.ShaderMaterial({ uniforms: u, depthTest: false, depthWrite: false, toneMapped: false,
    vertexShader: 'varying vec2 v; void main(){ v = uv; gl_Position = vec4(position.xy, 0., 1.); }',
    fragmentShader: `varying vec2 v; uniform vec3 w[7]; uniform float k[7]; ${STATES.map((_, i) => `uniform sampler2D m${i};`).join('')}
      void main(){ vec3 c = vec3(0.); ${STATES.map((_, i) => `if (w[${i}].g > 0.) c += pow(texture2D(m${i}, v).rgb, vec3(2.2)) * (k[${i}] * w[${i}]);`).join('\n')} gl_FragColor = vec4(c, 1.); }` });
  const exact = group === 'vert', rt = new T.WebGLRenderTarget(size, size, { type: T.HalfFloatType, depthBuffer: false, generateMipmaps: !exact,
    minFilter: exact ? T.NearestFilter : T.LinearMipmapLinearFilter, magFilter: exact ? T.NearestFilter : T.LinearFilter });
  rt.texture.anisotropy = exact ? 1 : 4;
  return { rt, draw() { quad.material = mat; renderer.setRenderTarget(rt); renderer.render(quadScene, quadCam); renderer.setRenderTarget(null); } };
}

// ---------------------------------------------------------------- materials
const ROOM = { min: V(-6.24, 5.9, 0), max: V(2.2, -3, 4.25), at: V(-2.0, .6, 1.5) };
const lo = ROOM.min.clone().min(ROOM.max), hi = ROOM.min.clone().max(ROOM.max);
const maps = T.ShaderChunk.lights_fragment_maps.replace('iblIrradiance += getIBLIrradiance( geometryNormal );', '')
  .replace('#ifdef USE_LIGHTMAP', '#if defined( USE_LIGHTMAP ) || defined( POINT_LIGHT )')
  .replace('vec4 lightMapTexel = texture2D( lightMap, vLightMapUv );', '')
  .replace('vec3 lightMapIrradiance = lightMapTexel.rgb * lightMapIntensity;', `
   #ifdef POINT_LIGHT
     vec3 lightMapIrradiance = vPointLight * PI;
   #else
     vec3 lightMapIrradiance = texture2D( lightMap, vLightMapUv ).rgb * lightMapIntensity;
   #endif`)
  .replace('irradiance += lightMapIrradiance;', `
   #if defined( USE_NORMALMAP_TANGENTSPACE ) && defined( ENVMAP_TYPE_CUBE_UV )      // fabric and stone relief, lit from the brighter side of the room
     const vec3 LU = vec3( .2126, .7152, .0722 );
     float ra = dot( getIBLIrradiance( normal ), LU ), rb = dot( getIBLIrradiance( nonPerturbedNormal ), LU );
     float facing = clamp( dot( normal, nonPerturbedNormal ), 0., 1. );
     lightMapIrradiance *= clamp( pow( ra / max( rb, 1e-4 ), relief ), .25, 2.2 ) * mix( 1., facing, cavity );
   #endif
   irradiance += lightMapIrradiance;`);
const env = T.ShaderChunk.envmap_physical_pars_fragment.replace('reflectVec = inverseTransformDirection( reflectVec, viewMatrix );',
  `reflectVec = inverseTransformDirection( reflectVec, viewMatrix );
   { vec3 wp = cameraPosition + ( vec4( - vViewPosition, 0.0 ) * viewMatrix ).xyz;       // reflections line up with the walls
     vec3 ta = ( bMax - wp ) / reflectVec, tb = ( bMin - wp ) / reflectVec, tm = max( ta, tb );
     float t = max( min( min( tm.x, tm.y ), tm.z ), 0.0 ); reflectVec = normalize( wp + reflectVec * t - bAt ); }`);
const bmin = { value: lo }, bmax = { value: hi }, bat = { value: ROOM.at };
// fabric is projected from three sides and blended, so it never stretches or shows a join on rounded shapes
const WRAP = { vert: 'varying vec3 vWp, vWn;\n', frag: 'varying vec3 vWp, vWn;\nvec3 wrapW() { vec3 w = pow( abs( normalize( vWn ) ), vec3( 5. ) ); return w / ( w.x + w.y + w.z ); }\n',
  map: `{ vec3 w = wrapW(), q = vWp / .5; diffuseColor.rgb *= texture2D( map, q.zy ).rgb * w.x + texture2D( map, q.xz ).rgb * w.y + texture2D( map, q.xy ).rgb * w.z; }`,
  normal: `{ vec3 w = wrapW(), q = vWp / .5, n = normalize( vWn );
    vec3 a = texture2D( normalMap, q.zy ).xyz * 2. - 1., b = texture2D( normalMap, q.xz ).xyz * 2. - 1., c = texture2D( normalMap, q.xy ).xyz * 2. - 1.;
    a.xy *= normalScale; b.xy *= normalScale; c.xy *= normalScale;
    vec3 r = vec3( a.xy + n.zy, abs( a.z ) * n.x ).zyx * w.x + vec3( b.xy + n.xz, abs( b.z ) * n.y ).xzy * w.y + vec3( c.xy + n.xy, abs( c.z ) * n.z ) * w.z;
    normal = normalize( ( viewMatrix * vec4( r, 0. ) ).xyz ); }` };
function std({ wrap, ...p }, lm, relief = 1.4, cavity = .5) {
  const m = new T.MeshStandardMaterial({ metalness: 0, roughness: .9, dithering: true, ...p });
  const pt = lm?.userData.points; if (pt) m.defines = { ...m.defines, POINT_LIGHT: '', USE_UV1: '' };
  else if (lm) { m.lightMap = lm; m.lightMapIntensity = Math.PI; }
  m.onBeforeCompile = s => {
    Object.assign(s.uniforms, { bMin: bmin, bMax: bmax, bAt: bat, relief: { value: relief }, cavity: { value: cavity }, pointMap: { value: pt ? lm : null } });
    if (pt) { s.vertexShader = 'uniform sampler2D pointMap; varying vec3 vPointLight;\n' + s.vertexShader.replace('#include <begin_vertex>', '#include <begin_vertex>\n vPointLight = textureLod( pointMap, uv1, 0. ).rgb;'); s.fragmentShader = 'varying vec3 vPointLight;\n' + s.fragmentShader; }
    if (wrap) {
      s.vertexShader = WRAP.vert + s.vertexShader.replace('#include <project_vertex>', '#include <project_vertex>\n vWp = ( modelMatrix * vec4( transformed, 1. ) ).xyz; vWn = mat3( modelMatrix ) * objectNormal;');
      s.fragmentShader = WRAP.frag + s.fragmentShader.replace('#include <map_fragment>', WRAP.map).replace('#include <normal_fragment_maps>', WRAP.normal);
    }
    s.fragmentShader = 'uniform vec3 bMin, bMax, bAt; uniform float relief, cavity;\n' + s.fragmentShader.replace('#include <lights_fragment_maps>', maps).replace('#include <envmap_physical_pars_fragment>', env);
  };
  m.customProgramCacheKey = () => [!!pt, !!wrap].join();
  return m;
}
const rgb = (r, g, b) => new T.Color().setRGB(r / 255, g / 255, b / 255, T.SRGBColorSpace);

// ---------------------------------------------------------------- city outside
function city() {
  const W = 4096, H = 1024, mk = () => { const c = document.createElement('canvas'); c.width = W; c.height = H; return c; };
  const day = mk(), night = mk(), d = day.getContext('2d'), n = night.getContext('2d'), hz = H * .56;
  let s = 11; const r = () => (s = (s * 16807) % 2147483647) / 2147483647;
  let g = d.createLinearGradient(0, 0, 0, hz); g.addColorStop(0, '#8fb6da'); g.addColorStop(.75, '#d3e3ef'); g.addColorStop(1, '#eef1ee'); d.fillStyle = g; d.fillRect(0, 0, W, H);
  g = n.createLinearGradient(0, 0, 0, hz); g.addColorStop(0, '#070b18'); g.addColorStop(.8, '#1b2238'); g.addColorStop(1, '#3d3540'); n.fillStyle = g; n.fillRect(0, 0, W, H);
  for (let L = 0; L < 4; L++) {                                    // far to near
    const f = L / 3, mixc = (a, b) => a.map((v, i) => Math.round(v + (b[i] - v) * f));
    for (let x = -60; x < W; x += 24 + r() * (40 + 70 * f)) {
      const w = 34 + r() * (40 + 70 * f), top = hz - (1 - f * .75) * 40 - Math.pow(r(), 2.2) * (170 + 40 * f) + f * 130, j = (r() - .5) * 18, warm = r() > .6;
      const c = mixc([200, 212, 222], warm ? [176, 164, 150] : [128, 146, 162]).map(v => v + j), k = mixc([40, 42, 60], [16, 18, 28]);
      d.fillStyle = `rgb(${c})`; d.fillRect(x, top, w, H - top); n.fillStyle = `rgb(${k})`; n.fillRect(x, top, w, H - top);
      d.fillStyle = `rgba(255,255,255,${.1 + .08 * r()})`; d.fillRect(x, top, w * .3, H - top);
      const sx = 5 + 4 * f, sy = 7 + 5 * f; d.fillStyle = `rgba(60,84,108,${.16 + .3 * f})`;
      for (let y = top + 6; y < H; y += sy) for (let q = x + 4; q < x + w - sx; q += sx) {
        d.fillRect(q, y, sx * .55, sy * .55);
        if (r() < .3) { n.fillStyle = ['rgba(255,208,140,', 'rgba(255,232,196,', 'rgba(190,214,255,'][r() * 3 | 0] + (.25 + .75 * r()) + ')'; n.fillRect(q, y, sx * .55, sy * .5); }
      }
    }
  }
  const tx = c => { const t = new T.CanvasTexture(c); t.colorSpace = T.SRGBColorSpace; t.anisotropy = 8; return t; };
  const m = new T.ShaderMaterial({ side: T.BackSide, uniforms: { a: { value: tx(day) }, b: { value: tx(night) }, f: { value: 1 } },
    vertexShader: 'varying vec2 v; void main(){ v = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.); }',
    fragmentShader: `varying vec2 v; uniform sampler2D a, b; uniform float f;
      void main(){ gl_FragColor = vec4(mix(texture2D(b, v, .6).rgb * .55, mix(vec3(.92, .96, 1.), texture2D(a, v, 1.2).rgb, .62) * 4., f), 1.);
      #include <tonemapping_fragment>
      #include <colorspace_fragment>
      }` });
  const R = 90, mesh = new T.Mesh(new T.CylinderGeometry(R, R, 100, 64, 1, true, Math.PI, Math.PI), m);   // half circle facing the window
  mesh.position.copy(V(-5, 1.4, 1.6 + 100 * (.56 - .5))); scene.add(mesh); return m;
}

// ---------------------------------------------------------------- state
const goal = { lamp: 1, led: 1, ceiling: 0, down: 0, day: 1, drapes: 1, sheers: 1 };
const now = { ...goal }; let curtains = [], glow = {}, sky, mix = [], info, cube, pmrem, envRT, ready = false;
let dirtyLight = true, dirtyView = true, dirtyEnv = true;

function relight() {
  const d = now.drapes, s = now.sheers, day = now.day * GAIN.day, amb = (1 - now.day) * .012;
  [d * s, d * (1 - s), 1 - d].forEach((v, i) => weights[i] = v * (day + amb));
  ['lamp', 'led', 'ceiling', 'down'].forEach((k, i) => weights[3 + i] = now[k] * GAIN[k]);
  // eyes and cameras settle towards neutral white under warm lamps: correct most of the way, keep some warmth
  const avg = [0, 1, 2].map(c => STATES.reduce((s, k, i) => s + weights[i] * info['shell_' + k].rgb[c], 1e-4));
  const warm = Math.max(avg[0] / avg[1] / 1.1, 1), wb = [warm ** -.12, warm ** -.3, Math.min(Math.max((avg[1] / avg[2]) ** .3, .8), 1.35)];
  tint.forEach((v, i) => v.fromArray(wb).multiplyScalar(weights[i]));
  mix.forEach(m => m.draw());
  for (const m of curtains) m.morphTargetInfluences[0] = m.name.includes('Drape') ? d : s;
  glow.led.color.setRGB(1, .74, .45).multiplyScalar(.02 + 3 * now.led); glow.ceiling.color.setRGB(1, .74, .45).multiplyScalar(.02 + 3 * now.ceiling);
  glow.down.color.setRGB(1, .86, .68).multiplyScalar(.05 + 5 * now.down); glow.lamp.color.setRGB(1, .78, .5).multiplyScalar(.05 + 6 * now.lamp);
  for (const k in glow) { const c = glow[k].color; c.setRGB(c.r * wb[0], c.g * wb[1], c.b * wb[2]); }
  sky.uniforms.f.value = now.day;
  // the eye adapts: brighter exposure when little light is on
  let L = 0; STATES.forEach((k, i) => L += weights[i] * info['shell_' + k].mean);
  target = Math.min(1.14 * Math.pow(.45 / (L + .012), .55), 3.2);
  if (pane) pane.envMapIntensity = .35 - .3 * now.day;                      // glass mirrors the room at night, hardly by day
}
let target = 1, pane;
function reflections() {
  const e = renderer.toneMapping; renderer.toneMapping = T.NoToneMapping; scene.environment = null;
  cube.update(renderer, scene); renderer.toneMapping = e;
  const old = envRT; envRT = pmrem.fromCubemap(cube.renderTarget.texture); scene.environment = envRT.texture; old?.dispose();
  if (pane) { if (!pane.envMap) pane.needsUpdate = true; pane.envMap = envRT.texture; }   // own copy, so its strength can follow day and night
}

// ---------------------------------------------------------------- build
async function build() {
  info = await load(A + 'light.json', b => b.text().then(JSON.parse));
  const S = mixer('shell', touch ? 1024 : 2048, info), F = mixer('furn', touch ? 1024 : 2048, info), C = mixer('curtain', 1024, info), P = mixer('vert', info.vert_lamp.size, info); mix = [S, F, C, P]; P.rt.texture.userData.points = true;
  const M = T.MirroredRepeatWrapping, sh = S.rt.texture, fu = F.rt.texture; sh.channel = fu.channel = 1;
  const floor = pic('floor', { wrap: M, aniso: 16 }), conc = pic('concrete'), oak = pic('oak', { wrap: M }), bou = pic('boucle', { wrap: M }), mar = pic('marble'), rug = pic('rug', { aniso: 16 }), art = pic('wall_art', { aniso: 16 });
  const N = (n, wrap, k) => ({ normalMap: pic('n_' + n, { color: false, wrap, aniso: 16 }), normalScale: new T.Vector2(k, k) });
  const nb = N('boucle', M, 1), no = N('oak', M, 1);
  const metal = (c, r) => std({ color: c, metalness: 1, roughness: r }, fu), flat = (c, r) => std({ color: c, roughness: r }, fu);
  const mats = {
    'shell|Polished concrete floor': std({ map: floor, roughness: .3, ...N('floor', M, .6) }, sh), 'shell|Plaster': std({ color: rgb(226, 224, 219) }, sh),
    'shell|Concrete wall': std({ map: conc, roughness: .75, ...N('concrete', undefined, 1) }, sh), 'shell|Oak slats': std({ map: oak, roughness: .6, ...no }, sh),
    'furn|Oak slats': std({ map: oak, roughness: .55, ...no }, fu), 'furn|Plaster': flat(rgb(226, 224, 219), .9), 'furn|Window frame': flat(rgb(74, 76, 77), .4),
    'vert|Boucle': std({ wrap: true, map: bou, roughness: 1, ...nb }, P.rt.texture, 1.8, .9), 'vert|Boucle stitched': std({ wrap: true, map: bou, roughness: 1, ...nb }, P.rt.texture, 1.8, .9), 'vert|Stoneware': std({ color: rgb(176, 166, 153), roughness: .75 }, P.rt.texture), 'furn|White marble': std({ map: mar, roughness: .13 }, fu),
    'furn|Braided wool': std({ map: rug, roughness: 1, ...N('rug', undefined, .8) }, fu, 1.2, .5), 'furn|Rug base': flat(rgb(150, 138, 122), 1), 'furn|Wall art': std({ map: art, roughness: .8 }, fu),
    'furn|Canvas edge': new T.MeshStandardMaterial({ color: rgb(196, 190, 180), roughness: .9 }), 'furn|Brushed nickel': metal(rgb(176, 168, 156), .27), 'furn|Aged brass': metal(rgb(178, 148, 102), .3),
    'furn|Stoneware': flat(rgb(176, 166, 153), .75), 'furn|Dark backing': flat(rgb(38, 31, 27), .9), 'furn|Paper': flat(rgb(222, 217, 208), .9),
    'furn|White cover': flat(rgb(222, 219, 213), .5), 'furn|Black cover': flat(rgb(36, 36, 37), .45), 'furn|Grey ink': flat(rgb(135, 130, 124), .6) };
  fabric.mats = [mats['vert|Boucle'], mats['vert|Boucle stitched']];
  const cloth = new T.MeshBasicMaterial({ map: C.rt.texture, side: T.DoubleSide }), sheer = new T.MeshBasicMaterial({ map: C.rt.texture, side: T.DoubleSide, transparent: true, opacity: .8, depthWrite: false }); sheer.color.setScalar(1.3);
  for (const k of ['led', 'ceiling', 'down', 'lamp']) glow[k] = new T.MeshBasicMaterial();
  const dark = new T.MeshBasicMaterial({ color: 0x060504 });
  const gltf = await load(A + 'room.glb', async b => new GLTFLoader().setMeshoptDecoder(MeshoptDecoder).parseAsync(await b.arrayBuffer(), ''));
  gltf.scene.updateMatrixWorld(true);
  gltf.scene.traverse(o => {
    if (!o.isMesh) return;
    let p = o; while (p && !/\|/.test(p.userData.name || p.name)) p = p.parent;
    const name = p ? (p.userData.name || p.name) : o.name; o.name = name;
    if (name.startsWith('curtain')) { o.material = name.includes('Sheer') ? sheer : cloth; o.frustumCulled = false; curtains.push(o); o.userData.act = name.includes('Drape') ? 'drapes' : 'sheers'; }
    else if (name.startsWith('gap')) o.material = dark;
    else if (name.startsWith('glow')) o.material = /Bulb/.test(name) ? glow.lamp : /Ceiling/.test(name) ? glow.ceiling : /Down/.test(name) ? glow.down : glow.led;
    else { o.material = mats[name] || (console.warn('no material', name), dark); if (name.startsWith('vert|Boucle')) o.userData.act = 'sofa'; if (name === 'furn|Brushed nickel') o.userData.act = 'lamp'; if (name === 'shell|Polished concrete floor' || name === 'furn|Braided wool') o.userData.floor = true; }
  });
  scene.add(gltf.scene);
  // window glass: adds reflections only
  const glass = new T.Mesh(new T.PlaneGeometry(8.65, 2.95), Object.assign(std({ color: 0, roughness: .02, transparent: true, depthWrite: false }), { blending: T.AdditiveBlending, envMapIntensity: .3 }));
  pane = glass.material; glass.rotation.y = Math.PI / 2; glass.position.copy(V(-6.3, 1.32, 1.58)); scene.add(glass);
  sky = city();
  cube = new T.CubeCamera(.1, 200, new T.WebGLCubeRenderTarget(256, { type: T.HalfFloatType, generateMipmaps: true, minFilter: T.LinearMipmapLinearFilter })); cube.position.copy(ROOM.at);
  pmrem = new T.PMREMGenerator(renderer);
  $('#load').hidden = false;
}

// ---------------------------------------------------------------- walking
const EYE = 1.6, me = { x: 1.2, y: -2.1, yaw: 0, pitch: 0 }, keys = new Set(); let path = null, fly = null;
const yawTo = (x, y, tx, ty) => Math.atan2(-(tx - x), ty - y);                 // 0 looks towards the sofa wall
const VIEWS = { entrance: [1.45, -2.25, -3.9, 3.6, -.03], sofa: [-2.9, .35, -3.2, 4.9, -.08], window: [-1.4, 2.1, -6.2, .9, .02], art: [-3.46, 1.75, -3.46, 5.9, .14] };
function free(p) {                                                             // keep out of furniture and walls
  const box = (x0, x1, y0, y1) => { if (p.x > x0 && p.x < x1 && p.y > y0 && p.y < y1) { const d = [p.x - x0, x1 - p.x, p.y - y0, y1 - p.y], i = d.indexOf(Math.min(...d)); if (i === 0) p.x = x0; else if (i === 1) p.x = x1; else if (i === 2) p.y = y0; else p.y = y1; } };
  const disc = (x, y, r) => { const dx = p.x - x, dy = p.y - y, d = Math.hypot(dx, dy) || .001; if (d < r) { p.x = x + dx / d * r; p.y = y + dy / d * r; } };
  box(-4.8, -1.62, 3.9, 6); disc(-3.128, 2.944, .8); disc(-1.52, 4.89, .55); box(1.6, 3, .6, 3.8);
  p.x = Math.min(Math.max(p.x, -5.45), 1.85); p.y = Math.min(Math.max(p.y, -2.6), 5.45); return p;
}
function go(name) {
  const [x, y, tx, ty, pitch] = VIEWS[name]; path = null; const yaw = yawTo(x, y, tx, ty);
  if (calm) { Object.assign(me, { x, y, yaw, pitch }); dirtyView = true; return; }
  fly = { t: 0, a: { ...me }, b: { x, y, yaw: me.yaw + Math.atan2(Math.sin(yaw - me.yaw), Math.cos(yaw - me.yaw)), pitch } };
}
const K = { ArrowUp: 'f', KeyW: 'f', ArrowDown: 'b', KeyS: 'b', KeyA: 'l', KeyD: 'r', ArrowLeft: 'tl', ArrowRight: 'tr', KeyQ: 'tl', KeyE: 'tr' };
addEventListener('keydown', e => { if (/INPUT/.test(e.target.tagName) && e.target.type === 'range' || e.metaKey || e.ctrlKey) return; const k = K[e.code]; if (k) { keys.add(k); path = fly = null; e.preventDefault(); seen(); } });
addEventListener('keyup', e => keys.delete(K[e.code])); addEventListener('blur', () => keys.clear());

const ray = new T.Raycaster(), ring = new T.Mesh(new T.RingGeometry(.13, .16, 48), new T.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: .75, depthWrite: false }));
ring.rotation.x = -Math.PI / 2; ring.visible = false; scene.add(ring);
function pick(e) {
  ray.setFromCamera(new T.Vector2(e.clientX / innerWidth * 2 - 1, 1 - e.clientY / innerHeight * 2), camera);
  return ray.intersectObjects(scene.children, true).find(h => h.object !== ring && h.object.name);
}
const fingers = new Map(); let moved = 0, pinch = 0;
canvas.addEventListener('pointerdown', e => { canvas.setPointerCapture(e.pointerId); fingers.set(e.pointerId, [e.clientX, e.clientY]); if (fingers.size === 1) moved = 0; pinch = 0; canvas.classList.add('drag'); ring.visible = false; });
canvas.addEventListener('pointermove', e => {
  const f = fingers.get(e.pointerId);
  if (!f) { if (!ready || touch) return; const h = pick(e); canvas.classList.toggle('hot', !!h?.object.userData.act); ring.visible = !!h?.object.userData.floor; if (ring.visible) ring.position.copy(h.point).setY(.035); dirtyView = true; return; }
  const dx = e.clientX - f[0], dy = e.clientY - f[1]; f[0] = e.clientX; f[1] = e.clientY; moved += Math.abs(dx) + Math.abs(dy);
  if (fingers.size === 2) { const [a, b] = [...fingers.values()], d = Math.hypot(a[0] - b[0], a[1] - b[1]); if (pinch) zoom((pinch - d) * .12); pinch = d; moved = 99; return; }
  if (moved < 5) return; fly = null;
  const k = camera.fov / innerHeight * Math.PI / 180 * 1.15; me.yaw += dx * k; me.pitch = Math.min(Math.max(me.pitch + dy * k, -1.3), 1.3); dirtyView = true;
});
const up = e => {
  const tap = fingers.delete(e.pointerId) && moved < 8 && e.type === 'pointerup' && !fingers.size; pinch = 0; canvas.classList.remove('drag');
  if (!tap || !ready) return; const h = pick(e); if (!h) return; const a = h.object.userData.act; seen();
  $('#pop').hidden = a !== 'sofa';
  if (a === 'sofa') palette(); else if (a === 'lamp') set('lamp', goal.lamp ? 0 : 1); else if (a) set(a, goal[a] > .5 ? 0 : 1);
  else if (h.object.userData.floor) { const p = free({ x: h.point.x, y: -h.point.z }); fly = null; if (calm) { me.x = p.x; me.y = p.y; dirtyView = true; } else path = { ...p, stuck: 0 }; }
};
canvas.addEventListener('pointerup', up); canvas.addEventListener('pointercancel', up);
const zoom = d => { zoomed = Math.min(Math.max(zoomed + d, -28), 12); size(); }; let zoomed = 0;
canvas.addEventListener('wheel', e => { e.preventDefault(); zoom(Math.sign(e.deltaY) * 1.5); }, { passive: false });
function size() {
  renderer.setSize(innerWidth, innerHeight, false); camera.aspect = innerWidth / innerHeight;
  camera.fov = Math.min(Math.max((camera.aspect < 1 ? 74 : 58) + zoomed, 24), 86); camera.updateProjectionMatrix(); dirtyView = true;
}
addEventListener('resize', size);

// ---------------------------------------------------------------- controls
function set(k, v) { goal[k] = v; sync(); }
function sync() {
  $$('[data-light]').forEach(i => i.checked = !!goal[i.dataset.light]);
  $('#all').textContent = ['lamp', 'led', 'ceiling', 'down'].some(k => goal[k]) ? 'All off' : 'All on';
  for (const k of ['drapes', 'sheers']) { $('#' + k).value = goal[k] * 100; $(`[data-toggle=${k}]`).textContent = goal[k] > .5 ? 'Close' : 'Open'; }
  $$('[data-time]').forEach(b => b.setAttribute('aria-pressed', +b.dataset.time === goal.day));
}
$$('[data-light]').forEach(i => i.onchange = () => set(i.dataset.light, +i.checked));
$('#all').onclick = () => { const v = ['lamp', 'led', 'ceiling', 'down'].some(k => goal[k]) ? 0 : 1; for (const k of ['lamp', 'led', 'ceiling', 'down']) goal[k] = v; sync(); };
for (const k of ['drapes', 'sheers']) { $('#' + k).oninput = e => set(k, e.target.value / 100); $(`[data-toggle=${k}]`).onclick = () => set(k, goal[k] > .5 ? 0 : 1); }
$$('[data-time]').forEach(b => b.onclick = () => set('day', +b.dataset.time));
$$('[data-view]').forEach(b => b.onclick = () => { $('#pop').hidden = true; go(b.dataset.view); seen(); });
const menu = open => { document.body.classList.toggle('closed', !open); $('#menu').setAttribute('aria-expanded', open); };
$('#menu').onclick = () => menu(document.body.classList.contains('closed')); menu(innerWidth > 640);
$('#hint').textContent = touch ? 'Drag to look. Tap the floor to walk. Tap the sofa, lamp or curtains.' : 'Drag to look. Click the floor or use W A S D to walk. Click the sofa, lamp or curtains.';
const seen = () => setTimeout(() => $('#hint').classList.add('off'), 1200);

// ---------------------------------------------------------------- sofa colour: the fabric picture is tinted, light and shadow stay as baked
const SOFA = [['Natural ivory', null], ['Sand', '#c2a98a'], ['Terracotta', '#a9593b'], ['Mustard', '#b98a35'], ['Olive', '#6f7350'], ['Forest', '#2f4a3d'], ['Ink blue', '#31435c'], ['Charcoal', '#45423f']];
const fabric = { from: new T.Color(1, 1, 1), to: new T.Color(1, 1, 1), t: 1, i: 0, mats: [] };
function sofa(i) {
  const c = new T.Color(1, 1, 1); if (SOFA[i][1]) { c.set(SOFA[i][1]); const m = info.boucle; c.setRGB(c.r / m[0], c.g / m[1], c.b / m[2]); }
  fabric.from.copy(fabric.mats[0].color); fabric.to.copy(c); fabric.t = calm ? .999 : 0; fabric.i = i;
  $$('[data-sofa]').forEach(b => b.setAttribute('aria-pressed', +b.dataset.sofa === i)); $('[data-name]').textContent = SOFA[i][0];
}
$$('[data-swatches]').forEach(box => SOFA.forEach(([n, c], i) => {
  const b = document.createElement('button'); b.dataset.sofa = i; b.title = n; b.setAttribute('aria-label', n); b.setAttribute('aria-pressed', i === 0); b.style.setProperty('--c', c || '#cfccc4'); b.onclick = () => ready && sofa(i); box.append(b);
}));
$('[data-name]').textContent = SOFA[0][0];
const palette = () => { $('#pop').hidden = false; $('#hint').classList.add('off'); };
$('#popx').onclick = () => { $('#pop').hidden = true; canvas.focus(); };
addEventListener('keydown', e => { if (e.key === 'Escape') $('#pop').hidden = true; });

// ---------------------------------------------------------------- loop
let last = 0, envTick = 0;
function frame(t) {
  requestAnimationFrame(frame); const dt = Math.min((t - last) / 1000, .05); last = t; if (!ready) return;
  for (const k in goal) if (now[k] !== goal[k]) {                              // lights fade, curtains glide like a motor track
    const sp = calm ? 99 : k === 'drapes' || k === 'sheers' ? .42 : k === 'day' ? .8 : 4, d = goal[k] - now[k];
    now[k] = Math.abs(d) <= sp * dt ? goal[k] : now[k] + Math.sign(d) * sp * dt; dirtyLight = true;
  }
  const f = (keys.has('f') ? 1 : 0) - (keys.has('b') ? 1 : 0), s = (keys.has('r') ? 1 : 0) - (keys.has('l') ? 1 : 0), r = (keys.has('tl') ? 1 : 0) - (keys.has('tr') ? 1 : 0);
  if (f || s || r) { const v = 1.9 * dt, c = Math.cos(me.yaw), n = Math.sin(me.yaw); me.x += (-n * f + c * s) * v; me.y += (c * f + n * s) * v; me.yaw += r * 1.5 * dt; free(me); dirtyView = true; }
  if (path) {
    const dx = path.x - me.x, dy = path.y - me.y, d = Math.hypot(dx, dy), v = Math.min(2.1 * dt, d), bx = me.x, by = me.y;
    if (d > .02) { me.x += dx / d * v; me.y += dy / d * v; free(me); path.stuck += Math.hypot(me.x - bx, me.y - by) < v * .25 ? 1 : 0; }
    if (d < .03 || path.stuck > 12) path = null; dirtyView = true;
  }
  if (fly) { fly.t = Math.min(fly.t + dt / 1.6, 1); const e = fly.t * fly.t * (3 - 2 * fly.t); for (const k of ['x', 'y', 'yaw', 'pitch']) me[k] = fly.a[k] + (fly.b[k] - fly.a[k]) * e; if (fly.t === 1) fly = null; dirtyView = true; }
  if (fabric.t < 1) { fabric.t = Math.min(fabric.t + dt * 2.5, 1); fabric.mats.forEach(m => m.color.lerpColors(fabric.from, fabric.to, fabric.t)); dirtyEnv = dirtyView = true; }
  if (dirtyLight) { relight(); dirtyLight = false; dirtyEnv = dirtyView = true; }
  if (dirtyEnv && (++envTick % 5 === 0 || Object.keys(goal).every(k => now[k] === goal[k]))) { const v = ring.visible; ring.visible = false; reflections(); ring.visible = v; dirtyEnv = false; dirtyView = true; }
  const ex = renderer.toneMappingExposure; if (Math.abs(target - ex) > .004) { renderer.toneMappingExposure = ex + (target - ex) * (calm ? 1 : Math.min(1, dt * 3)); dirtyView = true; }
  if (!dirtyView) return; dirtyView = false;
  camera.position.copy(V(me.x, me.y, EYE)); camera.rotation.set(me.pitch, me.yaw, 0); renderer.render(scene, camera);
}
canvas.addEventListener('webglcontextlost', () => fail('The 3D view stopped. Refresh the page to continue.'));

size(); { const [x, y, tx, ty, p] = VIEWS.entrance; Object.assign(me, { x, y, yaw: yawTo(x, y, tx, ty), pitch: p }); }
requestAnimationFrame(frame);
build().then(() => Promise.all(jobs)).then(() => { ready = true; relight(); renderer.toneMappingExposure = target; sync(); $('#load').classList.add('off'); window.walk = { me, goal, now, go, set, sofa, renderer, scene }; })
  .catch(e => { console.error(e); fail('The room did not load. Check the connection and refresh the page.'); });
