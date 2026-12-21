// The spare tape that waits on the road: a chunky cassette unit, modelled after its concept picture. A dark aubergine shell
// with cut corners; a louvred lid; a red indicator strip under it; a fascia with two bays, in each a reel (a ring of cyan
// light, a grooved disc, a three-armed metal hub) that turns; the rewind mark between them; a "NITE 86" plate; a cyan light
// strip round the foot of the shell. One merged mesh (a part id per face, and for the turning parts the axis they turn on).
// There is one of it: it is placed each frame from the frame state.
// Local frame: the fascia faces +z (towards the camera, which looks down −z), y up, the origin at the middle of the shell.
import * as THREE from '../vendor/three.module.min.js';
import { ENV_GLSL } from './vehicles.js';
import { ROAD_U, ROAD_GLSL } from './road.js';

// half width, half height and half depth of the shell, the cut of its corners; where the reels sit and how big they are
export const TAPE3D = { hw: 1.2, hh: 0.74, hd: 0.3, cut: 0.13, reelX: 0.68, reelY: -0.25, reelR: 0.3 };
const P_SHELL = 0, P_SLAT = 1, P_LED = 2, P_DARK = 3, P_RING = 4, P_DISC = 5, P_METAL = 6, P_MARK = 7, P_PLATE = 8, P_CYAN = 9, P_RIM = 10;

function build() {
  const { hw, hh, hd, cut, reelX, reelY, reelR } = TAPE3D;
  const pos = [], nor = [], part = [], axis = [];
  const M = new THREE.Matrix4(), at = (x, y, z) => new THREE.Matrix4().makeTranslation(x, y, z);
  // ax: [x, y, direction] of the axis a turning part turns on (along z)
  const merge = (g, p, m, ax = [0, 0, 0]) => {
    const g2 = g.index ? g.toNonIndexed() : g; if (m) g2.applyMatrix4(m);
    const a = g2.getAttribute('position').array, n = g2.getAttribute('normal').array;
    for (let i = 0; i < a.length; i += 3) { pos.push(a[i], a[i + 1], a[i + 2]); nor.push(n[i], n[i + 1], n[i + 2]); part.push(p); axis.push(ax[0], ax[1], ax[2]); }
  };
  const shape = (poly) => { const sh = new THREE.Shape(); poly.forEach(([a, b], i) => (i ? sh.lineTo(a, b) : sh.moveTo(a, b))); return sh; };
  // a rectangle with cut corners, counter-clockwise
  const oct = (cx, cy, w, h, c) => [[cx - w + c, cy - h], [cx + w - c, cy - h], [cx + w, cy - h + c], [cx + w, cy + h - c], [cx + w - c, cy + h], [cx - w + c, cy + h], [cx - w, cy + h - c], [cx - w, cy - h + c]];
  const box = (x, y, z, sx, sy, sz, p, rx = 0) => merge(new THREE.BoxGeometry(sx, sy, sz), p, rx ? at(x, y, z).multiply(new THREE.Matrix4().makeRotationX(rx)) : at(x, y, z));
  // a thin bar along the fascia plane from (x1, y1) to (x2, y2)
  const bar = (x1, y1, x2, y2, z, th, p) => {
    const len = Math.hypot(x2 - x1, y2 - y1);
    merge(new THREE.BoxGeometry(len + th, th, th), p, at((x1 + x2) / 2, (y1 + y2) / 2, z).multiply(M.makeRotationZ(Math.atan2(y2 - y1, x2 - x1))));
  };
  const disc = (x, y, z, r, h, p, ax, seg = 28) => { const g = new THREE.CylinderGeometry(r, r, h, seg); g.rotateX(Math.PI / 2); merge(g, p, at(x, y, z), ax); };

  // ── the shell: an extruded outline with cut corners, its edges bevelled so they catch the light ──
  { const bev = 0.03, g = new THREE.ExtrudeGeometry(shape(oct(0, 0, hw - bev, hh - bev, cut)), { depth: 2 * (hd - bev), bevelEnabled: true, bevelThickness: bev, bevelSize: bev, bevelSegments: 1 });
    merge(g, P_SHELL, at(0, 0, -(hd - bev))); }
  // ── the lid: a dark recess with four louvres across it, ribs over the top ──
  box(0, 0.445, hd + 0.004, 2.16, 0.47, 0.008, P_DARK);
  for (let k = 0; k < 4; k++) box(0, 0.275 + k * 0.113, hd + 0.03, 2.14, 0.062, 0.085, P_SLAT, -0.5);
  for (const sx of [-1, 1]) box(sx * 1.105, 0.445, hd + 0.03, 0.07, 0.5, 0.06, P_SHELL);
  for (const z of [-0.16, 0, 0.16]) box(0, hh + 0.012, z, 2.0, 0.024, 0.075, P_SLAT);
  // ── the red indicator strip in its bezel ──
  box(0, 0.135, hd + 0.012, 2.3, 0.125, 0.024, P_DARK);
  box(0, 0.135, hd + 0.03, 2.24, 0.07, 0.02, P_LED);
  // ── the fascia: a plate with the two reel bays cut out of it ──
  { const sh = shape([[-1.15 + 0.1, -0.7], [1.15 - 0.1, -0.7], [1.15, -0.6], [1.15, 0.05], [-1.15, 0.05], [-1.15, -0.6]]);
    for (const sx of [-1, 1]) sh.holes.push(new THREE.Path(oct(sx * reelX, reelY, 0.375, 0.375, 0.075).reverse().map(([a, b]) => new THREE.Vector2(a, b))));
    merge(new THREE.ExtrudeGeometry(sh, { depth: 0.07, bevelEnabled: false }), P_SHELL, at(0, 0, hd - 0.005)); }
  // ── the reels ──
  for (const sx of [-1, 1]) {
    const cx = sx * reelX, ax = [cx, reelY, 1];
    box(cx, reelY, hd + 0.002, 0.75, 0.75, 0.006, P_DARK);
    disc(cx, reelY, hd + 0.014, reelR - 0.01, 0.02, P_DISC, ax, 40);
    merge(new THREE.TorusGeometry(reelR, 0.028, 8, 48), P_RING, at(cx, reelY, hd + 0.034));
    for (let k = 0; k < 3; k++) {                                              // the hub's three arms, tapering outwards
      const g = new THREE.ExtrudeGeometry(shape([[0.04, -0.055], [0.255, -0.024], [0.255, 0.024], [0.04, 0.055]]), { depth: 0.022, bevelEnabled: false });
      merge(g, P_METAL, at(cx, reelY, hd + 0.026).multiply(M.makeRotationZ(Math.PI / 2 + k * Math.PI * 2 / 3)), ax);
    }
    disc(cx, reelY, hd + 0.045, 0.09, 0.05, P_METAL, ax, 20); disc(cx, reelY, hd + 0.078, 0.048, 0.02, P_METAL, ax, 16);
  }
  // ── the rewind mark: two arrowheads pointing left ──
  for (const dx of [-0.105, 0.115]) merge(new THREE.ExtrudeGeometry(shape([[0.12, 0.15], [-0.12, 0], [0.12, -0.15]]), { depth: 0.02, bevelEnabled: false }), P_MARK, at(dx, reelY + 0.02, hd + 0.06));
  // ── the name plate and its two screws ──
  box(0, -0.565, hd + 0.072, 0.46, 0.14, 0.016, P_PLATE);
  for (const sx of [-1, 1]) disc(sx * 0.2, -0.565, hd + 0.082, 0.011, 0.008, P_DARK, undefined, 8);
  // ── light strips: cyan round the foot of the shell and up its sides, a dim violet along the top ──
  { const z = hd - 0.012, th = 0.034, x0 = hw - cut, y0 = hh - cut;
    bar(-x0, -hh, x0, -hh, z, th, P_CYAN);
    for (const sx of [-1, 1]) { bar(sx * x0, -hh, sx * hw, -y0, z, th, P_CYAN); bar(sx * hw, -y0, sx * hw, -0.38, z, th, P_CYAN); box(sx * (hw + 0.004), -0.5, 0, 0.012, 0.03, 2 * hd - 0.12, P_CYAN); }
    bar(-x0, hh, x0, hh, z, 0.022, P_RIM);
    for (const sx of [-1, 1]) { bar(sx * x0, hh, sx * hw, y0, z, 0.022, P_RIM); bar(sx * hw, y0, sx * hw, 0.2, z, 0.022, P_RIM); }
  }
  // ── the back: the tape's window, so it is not blank if it is ever seen from behind ──
  box(0, -0.05, -hd - 0.004, 1.5, 0.5, 0.008, P_DARK);
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  g.setAttribute('aPart', new THREE.Float32BufferAttribute(part, 1));
  g.setAttribute('aAxis', new THREE.Float32BufferAttribute(axis, 3));
  return g;
}

// the lettering on the plate: white on black, read as a mask
function lettering() {
  const c = document.createElement('canvas'); c.width = 256; c.height = 80;
  const g = c.getContext('2d'), t = new THREE.CanvasTexture(c); t.colorSpace = THREE.NoColorSpace; t.anisotropy = 8;
  const paint = () => {
    g.fillStyle = '#000'; g.fillRect(0, 0, 256, 80); g.fillStyle = '#fff'; g.textAlign = 'center'; g.textBaseline = 'middle';
    g.font = '700 52px "Chakra Petch", "Arial Narrow", Arial, sans-serif'; g.fillText('NITE 86', 128, 43); t.needsUpdate = true;
  };
  paint();
  if (document.fonts && document.fonts.load) document.fonts.load('700 52px "Chakra Petch"').then(paint, () => {});
  return t;
}

const EU = new THREE.Euler();

export class Tape {
  // pal: the palette uniforms the vehicles already keep up to date (sky, horizon, sun, road, fog, and the time)
  constructor(pal) {
    const u = this.u = { ...ROAD_U, ...pal, uFade: { value: 1 }, uTurn: { value: 0 }, uMap: { value: lettering() } };
    const m = this.group = new THREE.Mesh(build(), new THREE.ShaderMaterial({
      uniforms: u,
      vertexShader: /* glsl */`
        attribute float aPart; attribute vec3 aAxis; uniform float uTurn;
        varying vec3 vN, vW, vL, vP, vNL, vAxis; varying float vPart;
        ${ROAD_GLSL}
        void main(){
          vec3 p = position, n = normal;
          if (aAxis.z != 0.0) { float a = uTurn * aAxis.z, c = cos(a), s = sin(a); vec2 d = p.xy - aAxis.xy; p.xy = aAxis.xy + vec2(c * d.x - s * d.y, s * d.x + c * d.y); n.xy = vec2(c * n.x - s * n.y, s * n.x + c * n.y); }
          vL = position; vP = p; vNL = normal; vAxis = aAxis; vPart = aPart;
          vW = bend((modelMatrix * vec4(p, 1.0)).xyz); vN = mat3(modelMatrix) * n;
          gl_Position = projectionMatrix * viewMatrix * vec4(vW, 1.0); }`,
      fragmentShader: /* glsl */`
        precision highp float;
        uniform vec3 cSky, cTop, cHor, cSun, cGrid, cFog; uniform float uFade, uT; uniform sampler2D uMap;
        varying vec3 vN, vW, vL, vP, vNL, vAxis; varying float vPart;
        ${ENV_GLSL}
        const vec3 CYAN = vec3(0.3, 0.9, 1.0), ICE = vec3(0.52, 0.88, 1.0), VIOLET = vec3(0.62, 0.3, 1.0);
        void main(){
          vec3 N = normalize(vN), V = normalize(cameraPosition - vW), R = reflect(-V, N);
          float nv = max(dot(N, V), 0.0), fr = 0.04 + 0.96 * pow(1.0 - nv, 5.0), dist = length(vW - cameraPosition), rim = pow(1.0 - nv, 3.0);
          // its own light, as in the picture: a violet key from above and to the left, the cyan of its strips from below
          float key = max(dot(N, normalize(vec3(-0.45, 0.7, 0.55))), 0.0), under = max(-N.y, 0.0), front = max(vNL.z, 0.0);
          float part = vPart; vec3 col;
          if (part < 1.5) {                    // the shell and its louvres: dark aubergine plastic, a satin sheen
            vec3 base = part < 0.5 ? vec3(0.07, 0.048, 0.11) : vec3(0.085, 0.06, 0.13);
            col = base * (0.6 + 0.5 * max(N.y, 0.0)) + base * VIOLET * 1.7 * key + CYAN * 0.1 * under
              + env(R) * (0.05 + 0.95 * fr) * 0.35 + VIOLET * rim * 0.14;
            if (part < 0.5 && front > 0.5 && vL.y < 0.05) {                    // the fascia takes a little of the reels' light, and has a fine seam round each bay
              vec2 d = abs(vec2(abs(vL.x) - ${TAPE3D.reelX.toFixed(3)}, vL.y - ${TAPE3D.reelY.toFixed(3)}));
              col += CYAN * 0.055 * smoothstep(0.62, 0.36, max(d.x, d.y));
            }
          } else if (part < 2.5) {             // the indicator strip: a red dot matrix, a brighter run of light going along it
            vec2 c = fract(vL.xy * vec2(46.0, 46.0)) - 0.5;
            float dots = smoothstep(0.46, 0.2, length(c)), run = 0.55 + 0.45 * smoothstep(0.6, 1.0, sin(vL.x * 2.6 - uT * 3.2));
            col = vec3(1.0, 0.1, 0.22) * (0.35 + 1.5 * dots) * run * front + vec3(0.16, 0.01, 0.03);
          } else if (part < 3.5) col = vec3(0.012, 0.01, 0.026) + CYAN * 0.03 * front * step(vL.y, 0.05) + env(R) * 0.03;      // recesses
          else if (part < 4.5) col = CYAN * (1.55 + 0.15 * sin(uT * 7.0));                                                     // the reels' rings of light
          else if (part < 5.5) {               // the reel discs: fine grooves, a sheen that stays where the light is while the disc turns
            vec2 d = vP.xy - vAxis.xy; float r = length(d), th = atan(d.y, d.x);
            float groove = 0.5 + 0.5 * sin(r * 260.0), sheen = pow(abs(cos(th - 0.9)), 14.0) + 0.6 * pow(abs(cos(th + 0.5)), 30.0);
            col = vec3(0.02, 0.024, 0.045) * (0.7 + 0.6 * groove) + ICE * sheen * (0.07 + 0.07 * groove) + CYAN * 0.12 * smoothstep(0.18, 0.3, r);
          } else if (part < 6.5) {             // bare metal: the hubs
            col = vec3(0.36, 0.38, 0.46) * (0.3 + 0.6 * key + 0.3 * front) + env(R) * 0.22 + ICE * 0.06 + cHor * rim * 0.12;
          } else if (part < 7.5) col = ICE * (0.85 + 0.35 * front);                                                             // the rewind mark
          else if (part < 8.5) {               // the name plate: brushed metal, dark letters
            col = vec3(0.56, 0.57, 0.66) * (0.55 + 0.5 * key) + env(R) * 0.2;
            col *= 0.9 + 0.1 * sin(vL.y * 900.0);
            vec2 uv = vec2((vL.x + 0.23) / 0.46, (vL.y + 0.635) / 0.14);
            if (front > 0.5) col = mix(col, vec3(0.03, 0.025, 0.05), texture2D(uMap, uv).r);
          } else if (part < 9.5) col = CYAN * 1.7;                                                                             // the cyan strip
          else col = VIOLET * 0.85;                                                                                            // the violet edge light
          col = mix(cFog, col, uFade);
          col = mix(col, cFog, (1.0 - exp(-dist / 900.0)) * 0.6);
          gl_FragColor = vec4(col, 1.0);
        }`,
    }));
    m.frustumCulled = false; m.renderOrder = 5; m.visible = false;
  }
  // x, y, z: its middle · yaw: 0 = the fascia square to the camera · pitch: + = its top leans away · turn: how far the reels have turned (radians)
  place(x, y, z, yaw, pitch, roll, scale, fade, turn) {
    const g = this.group;
    g.visible = true; g.rotation.copy(EU.set(-pitch, yaw, roll, 'YXZ')); g.position.set(x, y, z); g.scale.setScalar(scale); g.updateMatrix();
    this.u.uFade.value = fade; this.u.uTurn.value = turn;
  }
}
