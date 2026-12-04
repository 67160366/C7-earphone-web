// battery.html: the battery chain of the C7 box on its own, step by step, for soldering.
// Real-size boards from wiring-boards.js (cm). The wires and their lengths come from C7_WIRES in
// structure-layout.js (cables 'pwr' and 'pwr5'), so this page never disagrees with structure.html.
// Offline: vendored Three.js, no CDN.
import * as THREE from 'three';
import { OrbitControls } from './vendor/three/OrbitControls.js';
import { esp32, tp4056, mt3608, lipo, slideSwitch, capacitor, leadWire } from './wiring-boards.js';
import { C7, C7_WIRES, pinAt } from './structure-layout.js';

const $ = (id) => document.getElementById(id);
const stage = $('stage'), canvas = $('c');
const V = (x, y, z) => new THREE.Vector3(x, y, z);

// ---------- renderer / scene (same light setup as the wiring bench) ----------
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true });
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 0.95;
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFShadowMap;

function studioRoom() {
  const room = new THREE.Scene();
  room.add(new THREE.Mesh(new THREE.BoxGeometry(30, 20, 30), new THREE.MeshBasicMaterial({ color: 0x4a5257, side: THREE.BackSide })));
  const panel = (w, h, c, pos, rot) => { const p = new THREE.Mesh(new THREE.PlaneGeometry(w, h), new THREE.MeshBasicMaterial({ color: new THREE.Color(c).multiplyScalar(5), side: THREE.DoubleSide })); p.position.set(...pos); p.rotation.set(...rot); room.add(p); };
  panel(14, 8, 0xfff2e4, [-6, 9.5, 4], [Math.PI / 2, 0, 0]);
  panel(8, 10, 0xdfeeff, [14.5, 3, -6], [0, -Math.PI / 2, 0]);
  panel(6, 8, 0xffffff, [-14.5, 2, 6], [0, Math.PI / 2, 0]);
  return room;
}
const scene = new THREE.Scene();
scene.environment = new THREE.PMREMGenerator(renderer).fromScene(studioRoom(), 0.04).texture;
const camera = new THREE.PerspectiveCamera(30, 1, 0.3, 400);
const controls = new OrbitControls(camera, canvas);
controls.enableDamping = true; controls.minDistance = 3; controls.maxDistance = 120;
let dirty = true;
controls.addEventListener('change', () => { dirty = true; });
const key = new THREE.DirectionalLight(0xffffff, 2.3);
key.position.set(-6, 10, 30); key.castShadow = true;
key.shadow.mapSize.set(2048, 2048); key.shadow.bias = -0.0004; key.shadow.normalBias = 0.02;
Object.assign(key.shadow.camera, { left: -16, right: 16, top: 12, bottom: -12, near: 1, far: 80 });
scene.add(key);
const rim = new THREE.DirectionalLight(0xcfe8ff, 1.0); rim.position.set(20, -12, 14); scene.add(rim);
const bench = new THREE.Group(); scene.add(bench);

function textSprite(text, color = '#eef4f5', h = 0.26, bg = 'rgba(10,16,18,0.82)') {
  const c = document.createElement('canvas'), ctx = c.getContext('2d');
  const font = '600 44px "IBM Plex Sans Thai", "Leelawadee UI", Tahoma, sans-serif';
  ctx.font = font;
  const w = Math.ceil(ctx.measureText(text).width) + 28; c.width = w; c.height = 64;
  ctx.font = font;
  ctx.fillStyle = bg; ctx.beginPath(); ctx.roundRect(0, 0, w, 64, 12); ctx.fill();
  ctx.fillStyle = color; ctx.textBaseline = 'middle'; ctx.fillText(text, 14, 34);
  const tex = new THREE.CanvasTexture(c); tex.colorSpace = THREE.SRGBColorSpace; tex.anisotropy = 4;
  const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, depthWrite: false, depthTest: false, transparent: true }));
  sp.scale.set(h * w / 64, h, 1); sp.renderOrder = 6; return sp;
}
const BADGE = { s: '#c27a00', p: '#0f9aa5', r: '#8a4fd0' };
function badgeSprite(text, kind, h = 0.34) {
  const c = document.createElement('canvas'), ctx = c.getContext('2d');
  ctx.font = '700 40px "IBM Plex Mono", Consolas, monospace';
  const w = Math.max(64, Math.ceil(ctx.measureText(text).width) + 30); c.width = w; c.height = 64;
  ctx.fillStyle = BADGE[kind]; ctx.strokeStyle = '#ffffff'; ctx.lineWidth = 5;
  ctx.beginPath(); ctx.roundRect(3, 3, w - 6, 58, 29); ctx.fill(); ctx.stroke();
  ctx.font = '700 40px "IBM Plex Mono", Consolas, monospace'; ctx.fillStyle = '#fff'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  ctx.fillText(text, w / 2, 34);
  const tex = new THREE.CanvasTexture(c); tex.colorSpace = THREE.SRGBColorSpace;
  const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, depthWrite: false, depthTest: false, transparent: true }));
  sp.scale.set(h * w / 64, h, 1); sp.renderOrder = 8; return sp;
}

// ---------- boards on the bench, laid out in the order the power flows ----------
// id (same ids as structure-layout.js): [maker, x, y, title, title offset y]
const BOARDS = {
  bat: [lipo, -4.6, -3.9, 'แบต LiPo 803040 · 3.7 V', -2.35],
  tp: [() => tp4056({ rprog: '302' }), -4.2, 1.6, 'TP4056 ชาร์จ USB-C', 1.2],
  sw: [slideSwitch, 0.6, 4.1, 'สวิตช์ SS12D00', 0.78],
  mt: [mt3608, 4.8, 1.6, 'MT3608 บูสต์เป็น 5 V', 1.2],
  esp: [esp32, 11.8, 1.9, 'ESP32 DevKit V1', 2.95],
};
const pickables = [], pinPos = {}, boardAt = {};
const pinLabels = [];
const PIN_TEXT = { 'sw.A': 'ริม', 'sw.B': 'กลาง', 'esp.GNDL': 'GND' };
const SHOW_PINS = ['bat.+', 'bat.-', 'tp.OUT+', 'tp.B+', 'tp.B-', 'tp.OUT-', 'sw.A', 'sw.B', 'mt.VIN+', 'mt.VIN-', 'mt.VOUT+', 'mt.VOUT-', 'esp.VIN', 'esp.GNDL'];
function buildBoards() {
  for (const [id, [make, x, y, title, ty]] of Object.entries(BOARDS)) {
    const b = make(); b.group.position.set(x, y, 0); bench.add(b.group); boardAt[id] = V(x, y, 0);
    b.group.traverse((o) => { o.userData.part = id; if (o.isMesh) { o.castShadow = true; pickables.push(o); } });
    const t = textSprite(title, '#ffffff', 0.3); t.position.set(x, y + ty, 0.4); bench.add(t);
    for (const [k, p] of Object.entries(b.pins)) pinPos[id + '.' + k] = V(x + p.x, y + p.y, p.z);
    for (const l of b.labels) {
      const k = id + '.' + l.k; if (!SHOW_PINS.includes(k)) continue;
      const sp = textSprite(PIN_TEXT[k] || l.n, '#dfe8ea', 0.2); sp.position.set(x + l.x + l.lx, y + l.y + l.ly, 0.5); bench.add(sp);
      pinLabels.push(sp);
    }
  }
  // the USB-C socket and the third (unused) switch pin, named so nobody wires them
  const usb = textSprite('USB-C (ชาร์จ)', '#c9d6d9', 0.2); usb.position.copy(boardAt.tp).add(V(-1.1, -0.75, 0.7)); bench.add(usb); pinLabels.push(usb);
  const sw3 = textSprite('ขาริมอีกข้าง ไม่ใช้', '#a9b8bc', 0.17); sw3.position.copy(boardAt.sw).add(V(0.75, -0.72, 0.5)); bench.add(sw3); pinLabels.push(sw3);
}

// ---------- electrolytic capacitor 470 uF, lying down, legs soldered onto the VOUT pads ----------
const capGroup = new THREE.Group(); bench.add(capGroup);
function buildCap() {
  const mt = boardAt.mt, top = 0.08, x0 = mt.x + 2.25, zc = 0.12, cap = capacitor(), L = cap.l;
  cap.group.position.set(x0, mt.y, zc); capGroup.add(cap.group);
  for (const s of ["+", "-"]) {   // + = long leg, - = leg under the stripe
    const pad = pinPos[s === "+" ? "mt.VOUT+" : "mt.VOUT-"], e = cap.leads[s].clone().add(cap.group.position);
    capGroup.add(leadWire([e, e.clone().add(V(-0.2, 0, 0)), V(pad.x + 0.28, pad.y, top + 0.12), V(pad.x + 0.03, pad.y, top + 0.04)]));
  }
  capGroup.traverse((o) => { o.userData.part = 'cap'; if (o.isMesh) { o.castShadow = true; pickables.push(o); } });
  const t = textSprite('ตัวเก็บประจุ 470 µF (คร่อม VOUT)', '#ffffff', 0.26); t.position.set(x0 + L / 2 + 0.3, mt.y + 0.85, 0.6); capGroup.add(t);
  const pl = textSprite('ขา +', '#dfe8ea', 0.18); pl.position.set(x0 + 0.95, mt.y + 0.45, 0.5); capGroup.add(pl);
  const mn = textSprite('ขา − (แถบ)', '#dfe8ea', 0.18); mn.position.set(x0 + 0.95, mt.y - 0.5, 0.5); capGroup.add(mn);
  pinLabels.push(pl, mn);
}

// ---------- wires: the battery cables of C7_WIRES ----------
const by = Object.fromEntries(C7.parts.map((p) => [p.id, p]));
const boxPin = ([id, pin]) => { const p = by[id]; return p.pins && !p.kind ? p.pins[pin] : pinAt(p, pin); };
const polyLen = (pts) => pts.slice(1).reduce((s, p, i) => s + Math.hypot(p[0] - pts[i][0], p[1] - pts[i][1], p[2] - pts[i][2]), 0);
const NET = {
  bp: { name: 'ไฟบวกแบต', color: 0xd0312d, wire: 'สายแดง' },
  v5: { name: 'ไฟ 5 V', color: 0xe5731b, wire: 'สายแดง (หรือสีส้ม)' },
  gnd: { name: 'GND', color: 0x2b2d31, wire: 'สายดำ' },
};
for (const n of Object.values(NET)) { n.mat = new THREE.MeshPhysicalMaterial({ color: n.color, roughness: 0.45, clearcoat: 0.4 }); n.hot = n.mat.clone(); n.hot.emissive = new THREE.Color(0x3cc3cc); n.hot.emissiveIntensity = 0.25; }
const kOf = (e) => e[0] + '.' + e[1];
const WIRES = C7_WIRES.filter((w) => (w.cable === 'pwr' || w.cable === 'pwr5') && w.b[0] !== 'cap').map((w, i) => {
  const a = kOf(w.a), b = kOf(w.b), from5 = a.startsWith('mt.VOUT');
  const mm = polyLen([boxPin(w.a), ...(w.via || []), boxPin(w.b)]);
  return { id: 'w' + i, a, b, net: w.net === 'gnd' ? 'gnd' : from5 ? 'v5' : 'bp', type: w.type, cm: mm / 10, cut: Math.ceil(mm / 10 + 2) };
});
const capInBox = C7_WIRES.some((w) => w.b[0] === 'cap');

// Joints, numbered in the order they are made. kind: s = solder, p = plug-in, r = resistor rework.
const J = [
  { n: '1', pin: 'tp.OUT+', kind: 's', step: 2, what: 'สายแดง → สวิตช์' },
  { n: '2', pin: 'sw.A', kind: 's', step: 2, what: 'สายแดงจาก TP4056 OUT+' },
  { n: '3', pin: 'sw.B', kind: 's', step: 2, what: 'สายแดง → MT3608 VIN+' },
  { n: '4', pin: 'mt.VIN+', kind: 's', step: 2, what: 'สายแดงจากขากลางสวิตช์' },
  { n: '5', pin: 'tp.OUT-', kind: 's', step: 3, what: 'สายดำ → MT3608 VIN−' },
  { n: '6', pin: 'mt.VIN-', kind: 's', step: 3, what: 'สายดำจาก TP4056 OUT−' },
  { n: '7', pin: 'tp.B+', kind: 's', step: 4, what: 'สายแดงของแบต (+)' },
  { n: '8', pin: 'tp.B-', kind: 's', step: 4, what: 'สายดำของแบต (−)' },
  { n: '9', pin: 'mt.VOUT+', kind: 's', step: 6, what: 'ขา + ตัวเก็บประจุ และสาย 5 V ไป ESP32 VIN (จุดเดียวกัน)' },
  { n: '10', pin: 'mt.VOUT-', kind: 's', step: 6, what: 'ขา − ตัวเก็บประจุ และสาย GND ไป ESP32 (จุดเดียวกัน)' },
  { n: 'P1', pin: 'esp.VIN', kind: 'p', step: 7, what: 'หัวจัมเปอร์ตัวเมียเสียบขา VIN' },
  { n: 'P2', pin: 'esp.GNDL', kind: 'p', step: 7, what: 'หัวจัมเปอร์ตัวเมียเสียบขา GND ข้าง VIN' },
  { n: 'R', pin: 'tp.RPROG', kind: 'r', step: 1, what: 'ถอดตัว 122 (1.2 kΩ) ใส่ตัว 302 (3 kΩ)' },
];
const WIRE_STEP = (w) => (w.a === 'bat.+' || w.a === 'bat.-') ? 4 : w.a.startsWith('mt.VOUT') ? 7 : w.a === 'tp.OUT-' ? 3 : 2;

// How a wire leaves its pin: up from a solder pad, or down out of a jumper housing under an ESP32 header pin.
const under = (k) => pinPos[k].clone().add(V(0, 0, -1.9));
const wireGroup = new THREE.Group(), plugGroup = new THREE.Group(), blobGroup = new THREE.Group(), markGroup = new THREE.Group();
bench.add(wireGroup, plugGroup, blobGroup, markGroup);
const wireMesh = {};
function buildWires() {
  const blob = new THREE.SphereGeometry(0.075, 14, 8), solder = new THREE.MeshStandardMaterial({ color: 0xc9ced2, metalness: 1, roughness: 0.22 });
  const sleeve = new THREE.MeshStandardMaterial({ color: 0x111214, roughness: 0.7 });
  const housing = new THREE.BoxGeometry(0.25, 0.25, 1.4), black = new THREE.MeshStandardMaterial({ color: 0x17181a, roughness: 0.55 });
  WIRES.forEach((w, i) => {
    const ends = [w.a, w.b].map((k) => (k.startsWith('esp.') ? { at: under(k), ctrl: under(k).add(V(-0.9, 0, -0.6)), plug: true } : { at: pinPos[k], ctrl: pinPos[k].clone().add(V(0, 0, 0.9 + (i % 4) * 0.35)) }));
    const d = ends[0].at.distanceTo(ends[1].at);
    for (const e of ends) if (!e.plug) e.ctrl.z += d * 0.05;
    const curve = new THREE.CubicBezierCurve3(ends[0].at, ends[0].ctrl, ends[1].ctrl, ends[1].at);
    const m = new THREE.Mesh(new THREE.TubeGeometry(curve, 80, 0.05, 8), NET[w.net].mat);
    m.castShadow = true; m.userData.part = w.id; wireGroup.add(m); wireMesh[w.id] = m;
    // heat-shrink sleeve over the first few millimetres at each soldered end
    for (const [t0, t1, e] of [[0.0, 0.08, ends[0]], [0.92, 1.0, ends[1]]]) {
      if (e.plug) continue;
      const pts = []; for (let k = 0; k <= 6; k++) pts.push(curve.getPoint(t0 + (t1 - t0) * k / 6));
      const s = new THREE.Mesh(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts), 8, 0.075, 10, false), sleeve);
      s.userData.part = w.id; s.userData.wire = w.id; m.add(s); s.position.set(0, 0, 0);
    }
  });
  // one solder blob per soldered pad, one housing per jumper end
  for (const j of J) {
    if (j.kind === 's') { const b = new THREE.Mesh(blob, solder); b.position.copy(pinPos[j.pin]); b.scale.set(1, 1, 0.55); blobGroup.add(b); j.blob = b; }
    if (j.kind === 'p') { const h = new THREE.Mesh(housing, black); h.position.copy(pinPos[j.pin]).add(V(0, 0, -1.2)); h.userData.part = 'esp'; plugGroup.add(h); }
  }
  for (const j of J) {
    const sp = badgeSprite(j.n, j.kind), p = pinPos[j.pin];
    const off = j.kind === 'p' ? V(-0.7, j.pin === 'esp.VIN' ? -0.3 : 0.3, -0.6) : j.kind === 'r' ? V(0.42, -0.12, 0.45) : V(j.pin === 'sw.A' ? -0.12 : j.pin === 'sw.B' ? 0.12 : 0.02, j.pin === 'sw.A' || j.pin === 'sw.B' ? -1.0 : 0.33, 0.62);
    sp.position.copy(p).add(off); markGroup.add(sp); j.sprite = sp;
  }
  // R3: a ring around the resistor so it can be found on the board
  const ring = new THREE.Mesh(new THREE.TorusGeometry(0.17, 0.014, 8, 40), new THREE.MeshBasicMaterial({ color: 0xb98cf0 }));
  ring.position.copy(pinPos['tp.RPROG']).add(V(0, 0, 0.02)); markGroup.add(ring); J.find((j) => j.n === 'R').ring = ring;
  // always-on callout: where R3 is on the board, joined to it by a thin line
  const r3 = pinPos['tp.RPROG'], tag = textSprite('R3 ตัวต้านทานตั้งกระแส: 122 → 302 (3 kΩ)', '#e6d4ff', 0.22);
  const tagAt = V(boardAt.tp.x - 0.4, boardAt.tp.y - 1.55, 0.6); tag.position.copy(tagAt); markGroup.add(tag);
  const lead = new THREE.Line(new THREE.BufferGeometry().setFromPoints([tagAt.clone().add(V(0, 0.12, 0)), r3.clone().add(V(0, -0.17, 0.02))]), new THREE.LineBasicMaterial({ color: 0xb98cf0, depthTest: false }));
  lead.renderOrder = 7; markGroup.add(lead);
  // the trimmer of the MT3608 and the meter reading
  const trim = textSprite('ตัวปรับ: ตั้ง VOUT = 5.0 V', '#ffe2a8', 0.22); trim.position.copy(boardAt.mt).add(V(0.4, 0.62, 1.0)); markGroup.add(trim); trimLabel = trim;
}
let trimLabel = null;

// ---------- steps ----------
const STEPS = [
  { t: 'ภาพรวม', focus: null, body: [
    'ไฟเดินจากซ้ายไปขวา: แบต → TP4056 (ชาร์จ + ป้องกัน) → สวิตช์ → MT3608 (ยกเป็น 5 V) → ขา VIN ของ ESP32',
    'มีจุดบัดกรี 10 จุด + เปลี่ยนตัวต้านทาน 1 ตัว ส่วนฝั่ง ESP32 เสียบหัวจัมเปอร์ 2 จุด ไม่บัดกรี',
    'กด "ถัดไป" เพื่อดูทีละขั้นตามลำดับที่แนะนำ แตะบอร์ดหรือสายเพื่อดูรายละเอียด',
  ] },
  { t: 'เปลี่ยนตัวต้านทาน R3 บน TP4056', focus: ['tp', 1.6], body: [
    'ทำก่อนต่ออย่างอื่น ตอนที่บอร์ดยังไม่มีสายและยังไม่ได้ต่อแบต',
    'วางบอร์ดให้ช่อง USB-C อยู่ด้านบน: R3 คือตัวต้านทานติดผิวตัวตั้งทางซ้ายของชิป CSM4056T (U1) ข้างขาบนสุดของชิป อยู่เหนือ C4 มีตัวหนังสือ R3 พิมพ์ข้าง ๆ (ในโมเดลบอร์ดหันช่อง USB-C ไปทางซ้าย R3 จึงอยู่ใต้ชิป)',
    'ส่องตัวหนังสือบนตัวต้านทานด้วยแว่นขยายก่อนถอด ต้องเขียนว่า 122 ถ้าไม่ใช่ ให้หยุดและถ่ายรูปมาดูก่อน',
    'ถอดออกด้วยหัวแร้ง 2 ตัวหรือลมร้อน เช็ดแผ่นทองแดงให้เรียบ แล้วบัดกรีตัว 302 (3 kΩ) แทน',
    'กระแสชาร์จ = 1200 ÷ R = 1200 ÷ 3000 = 0.4 A เหมาะกับแบต 1100 mAh กว่า 1 A เดิม',
    'ถ้าแผ่นทองแดงหลุดหรือหาแบบติดผิวไม่ได้ ใช้แบบมีขา 1/8 W บัดกรีคร่อมแผ่นเดิม',
  ], measure: 'วัดความต้านทานคร่อมตัวที่ใส่ (ยังไม่ต่อไฟ) ควรได้ใกล้ 3 kΩ' },
  { t: 'TP4056 OUT+ → สวิตช์ → MT3608 VIN+', focus: ['sw', 3.4, V(0.4, -1.4, 0)], body: [
    'สวมท่อหดเข้าสายก่อน แล้วบัดกรีสายแดงจาก OUT+ (จุด 1) ไปขาริมฝั่ง ON ของสวิตช์ (จุด 2)',
    'บัดกรีสายแดงอีกเส้นจากขากลางสวิตช์ (จุด 3) ไป VIN+ ของ MT3608 (จุด 4)',
    'ขาริมอีกข้างของสวิตช์ปล่อยว่าง (ตัดทิ้งได้)',
    'ก่อนบัดกรี ให้ใช้มิเตอร์โหมดวัดความต่อเนื่องหาว่าเลื่อนไปทางไหน ขากลางจึงต่อกับขาริมที่ใช้ แล้วใช้ทางนั้นเป็น ON',
    'บัดกรีขาสวิตช์ให้เร็ว ถ้าร้อนนาน ตัวพลาสติกจะละลาย แล้วหดท่อหดคลุมขาทั้ง 2 ขา',
  ], measure: 'เลื่อนสวิตช์ไป ON: จุด 1 กับจุด 4 ต้องต่อถึงกัน · OFF: ต้องไม่ต่อกัน' },
  { t: 'TP4056 OUT− → MT3608 VIN−', focus: ['mt', 3.6, V(-4.5, -0.8, 0)], body: [
    'บัดกรีสายดำจาก OUT− (จุด 5) ไป VIN− ของ MT3608 (จุด 6)',
    'ต้องเป็น OUT− เท่านั้น ห้ามใช้ B− เพราะวงจรป้องกัน DW01 ตัดไฟอยู่ระหว่าง B− กับ OUT−',
  ], measure: 'วัดความต่อเนื่อง จุด 5 กับจุด 6 ต้องต่อถึงกัน และจุด 5 ต้องไม่ต่อกับจุด 1' },
  { t: 'ต่อแบตเข้า B+ / B−', focus: ['bat', 3.2, V(0.4, 2.6, 0)], body: [
    'ปิดสวิตช์ก่อน ต่อแบตเป็นอย่างสุดท้ายของฝั่งไฟเข้า เพื่อให้จุดอื่นไม่มีไฟตอนบัดกรี',
    'วัดขั้วสายแบตด้วยมิเตอร์ก่อน: สายบวก → B+ (จุด 7), สายลบ → B− (จุด 8)',
    'ถ้าเป็นสายเปลือย ตัดและบัดกรีทีละเส้น พันเทปปิดปลายอีกเส้นไว้ ห้ามให้แตะกัน',
    'อย่าจี้หัวแร้งที่ตัวเซลล์หรือแผ่นวงจรป้องกันบนแบต',
  ], measure: 'B+ ถึง B− ควรได้ 3.0–4.2 V · OUT+ ถึง OUT− ควรได้ค่าเดียวกัน (ถ้าได้ 0 V ให้เสียบ USB-C ชาร์จสักครู่เพื่อปลุกวงจรป้องกัน)' },
  { t: 'ตั้ง MT3608 ให้ได้ 5.0 V', focus: ['mt', 2.4], body: [
    'ยังไม่ต่อ ESP32 · เปิดสวิตช์',
    'วางสายมิเตอร์ที่ VOUT+ และ VOUT− แล้วหมุนตัวปรับสีน้ำเงินช้า ๆ จนอ่านได้ 5.0 V อย่าเดาทิศการหมุน ให้ดูค่าบนมิเตอร์',
    'บางตัวต้องหมุนหลายสิบรอบกว่าค่าจะเริ่มเปลี่ยน',
    'ตั้งได้แล้วหยดกาวหรือยาทาเล็บล็อกตัวปรับ แล้วปิดสวิตช์',
  ], measure: 'VOUT+ ถึง VOUT− = 5.0 V (ยอมรับ 4.9–5.1 V) ถ้าเกิน 5.5 V ห้ามต่อ ESP32', warn: 'ถ้าตัวปรับเลื่อน ไฟออกขึ้นได้ถึง 28 V ซึ่งทำให้ ESP32 เสีย' },
  { t: 'บัดกรีตัวเก็บประจุ 470 µF', focus: ['mt', 2.8, V(1.4, 0, 0)], body: [
    'ปิดสวิตช์ก่อน',
    'ขาบวก (ขายาว) → VOUT+ (จุด 9) · ขาลบ (ฝั่งแถบสีที่ตัวถัง) → VOUT− (จุด 10)',
    'งอขาให้ตัวถังวางนอนชิดบอร์ด สวมท่อหดที่ขาทั้งสองกันขาแตะกัน ในกล่องหยดกาวร้อนยึดตัวถังกับพื้น',
    'จุด 9 และ 10 จะมีทั้งขาตัวเก็บประจุและสายไป ESP32 อยู่ด้วยกัน เผื่อดีบุกพอให้จับได้ทั้งสองอย่าง',
  ], measure: 'เปิดสวิตช์ VOUT ยังเป็น 5.0 V และตัวเก็บประจุไม่ร้อน', warn: 'ใส่กลับขั้วแล้วตัวเก็บประจุอาจบวมหรือแตก' },
  { t: 'สาย 5 V ไป ESP32', focus: ['esp', 4.2, V(-3, -0.6, 0)], body: [
    'ใช้สายจัมเปอร์เมีย-เมีย 2 เส้น ตัดปลายหนึ่งทิ้ง ปอกแล้วบัดกรีกับ VOUT+ (จุด 9, สายแดง) และ VOUT− (จุด 10, สายดำ)',
    'ปลายหัวตัวเมียเสียบขา VIN (P1) และขา GND ที่อยู่ติดกับ VIN (P2) ของ ESP32 จากด้านล่าง ไม่ต้องบัดกรีบน ESP32',
    'ขา VIN กับ GND อยู่ติดกันที่ปลายแถวซ้าย ถ้าเสียบสลับกัน ESP32 เสีย ให้ดูตัวหนังสือบนบอร์ดก่อนเสียบ',
    'ห้ามต่อสายนี้เข้าขา 3V3',
  ], measure: 'ก่อนเสียบ: วัดปลายหัวจัมเปอร์ได้ 5.0 V แดงเป็นบวก · เสียบแล้วเปิดสวิตช์: ไฟ LED แดงบน ESP32 ติด' },
  { t: 'ตรวจครั้งสุดท้ายและชาร์จ', focus: null, body: [
    'หดท่อหดทุกจุด ตรวจว่าไม่มีเส้นลวดฝอยโผล่ แตะกันหรือแตะบอร์ดอื่น',
    'ชาร์จ: ปิดสวิตช์ เสียบ USB-C ที่ TP4056 ไฟแดงติดระหว่างชาร์จ และเปลี่ยนเป็นสีน้ำเงินหรือเขียวเมื่อเต็ม (ราว 3–3.5 ชั่วโมงที่ 400 mA)',
    'ถ้าจะเสียบ micro-USB เข้า ESP32 (อัปโหลดเฟิร์มแวร์หรือส่งข้อมูลทางสาย) ให้ปิดสวิตช์แบตก่อนทุกครั้ง',
  ], measure: 'ชาร์จเต็มแล้ว B+ ถึง B− ≈ 4.2 V' },
];
let step = 0;
function applyStep() {
  const s = STEPS[step], showAll = step === 0;
  for (const w of WIRES) {
    const ws = WIRE_STEP(w), m = wireMesh[w.id];
    m.visible = showAll || ws <= step;
    const hot = !showAll && ws === step;
    m.material = hot ? NET[w.net].hot : NET[w.net].mat;
    m.children.forEach((c) => { c.visible = m.visible; });
  }
  for (const j of J) {
    const on = showAll || j.step <= step, hot = !showAll && j.step === step;
    j.sprite.visible = st.marks && on;
    j.sprite.scale.multiplyScalar((hot ? 1.3 : 1) / (j.sprite.userData.k || 1)); j.sprite.userData.k = hot ? 1.3 : 1;
    j.sprite.material.opacity = hot || showAll ? 1 : 0.6;
    if (j.blob) j.blob.visible = on;
  }
  plugGroup.visible = showAll || step >= 7;
  trimLabel.visible = showAll || step === 5;
  if (s.focus) focusOn(...s.focus); else fitAll();
  renderStep(); renderJoints(); dirty = true;
}

// ---------- camera ----------
function frameAt(target, half) {
  const vf = THREE.MathUtils.degToRad(camera.fov) / 2, hf = Math.atan(Math.tan(vf) * camera.aspect);
  const d = half / Math.tan(Math.min(vf, hf)) * 1.08;
  controls.target.copy(target);
  camera.position.copy(target).add(V(0, -d * 0.42, d * 0.91));
  controls.update(); dirty = true;
}
function fitAll() {
  const vf = THREE.MathUtils.degToRad(camera.fov) / 2, hf = Math.atan(Math.tan(vf) * camera.aspect);
  const d = Math.max(6.2 / Math.tan(vf), 10.2 / Math.tan(hf)) * 1.05;
  controls.target.set(3.6, -0.2, 0);
  camera.position.copy(controls.target).add(V(0, -d * 0.36, d * 0.93));
  controls.update(); dirty = true;
}
function focusOn(id, half, shift = V()) { frameAt((boardAt[id] || V()).clone().add(shift), half); }

// ---------- panel ----------
const st = { marks: true, pins: true };
const PIN_NAME = {
  'bat.+': 'แบต สาย +', 'bat.-': 'แบต สาย −', 'tp.B+': 'TP4056 B+', 'tp.B-': 'TP4056 B−', 'tp.OUT+': 'TP4056 OUT+', 'tp.OUT-': 'TP4056 OUT−',
  'sw.A': 'สวิตช์ ขาริม (ON)', 'sw.B': 'สวิตช์ ขากลาง', 'mt.VIN+': 'MT3608 VIN+', 'mt.VIN-': 'MT3608 VIN−', 'mt.VOUT+': 'MT3608 VOUT+', 'mt.VOUT-': 'MT3608 VOUT−',
  'esp.VIN': 'ESP32 VIN', 'esp.GNDL': 'ESP32 GND (ข้าง VIN)', 'tp.RPROG': 'TP4056 R3',
};
const el = (tag, text, parent, cls) => { const e = document.createElement(tag); if (text != null) e.textContent = text; if (cls) e.className = cls; parent?.appendChild(e); return e; };
function renderStep() {
  const s = STEPS[step], box = $('step'); box.innerHTML = '';
  el('h3', (step ? step + '. ' : '') + s.t, box);
  const ul = el('ul', null, box, 'tight'); for (const t of s.body) el('li', t, ul);
  if (s.measure) { const m = el('div', null, box, 'measure'); el('b', 'วัดด้วยมิเตอร์: ', m); m.append(s.measure); }
  if (s.warn) el('div', s.warn, box, 'warnbox');
  $('count').textContent = step ? `ขั้น ${step} จาก ${STEPS.length - 1}` : 'ภาพรวม';
  $('prev').disabled = step === 0; $('next').disabled = step === STEPS.length - 1;
  [...$('dots').children].forEach((b, i) => b.setAttribute('aria-pressed', i === step));
}
function wireFor(pin) { return WIRES.filter((w) => w.a === pin || w.b === pin); }
function renderJoints() {
  const t = $('joints'); t.innerHTML = '';
  const hr = t.insertRow(); for (const h of ['#', 'จุด', 'ต่อกับ', 'วิธี']) el('th', h, hr);
  for (const j of J) {
    const tr = t.insertRow(); tr.dataset.on = step && j.step === step ? '1' : '0';
    const c0 = tr.insertCell(); el('span', j.n, c0, 'badge ' + j.kind);
    const c1 = tr.insertCell(); c1.textContent = PIN_NAME[j.pin]; el('small', 'ขั้น ' + j.step, c1);
    const c2 = tr.insertCell(); c2.textContent = j.what;
    const ws = wireFor(j.pin);
    if (ws.length) el('small', ws.map((w) => `${NET[w.net].wire} ${w.cm.toFixed(1)} ซม. ในกล่อง → ตัด ${w.cut} ซม.`).join(' · '), c2);
    tr.insertCell().textContent = { s: 'บัดกรี + ท่อหด', p: 'เสียบ ไม่บัดกรี', r: 'บัดกรีแบบติดผิว' }[j.kind];
  }
}
const INFO = {
  bat: ['แบต LiPo 803040', ['3.7 V 1100 mAh 1 เซลล์ มีวงจรป้องกันในตัวใต้เทป ขนาด 40 × 30 × 8 มม.', 'สายบวก → TP4056 B+ (จุด 7) · สายลบ → B− (จุด 8)', 'ห้ามต่อแบตเข้า ESP32 หรือ MT3608 ตรง ๆ', 'ในกล่อง: วางบนเทปโฟมสองหน้าในช่องแบตใต้ ESP32']],
  tp: ['TP4056 USB-C มีวงจรป้องกัน', ['B+ / B−: ต่อแบต · OUT+ / OUT−: จ่ายไฟออก (ผ่านวงจรป้องกัน DW01)', 'IN+ / IN− ด้านช่อง USB-C ไม่ต้องต่อ ชาร์จผ่านช่อง USB-C ได้เลย', 'R3 (เขียน 122) ตั้งกระแสชาร์จ อยู่ซ้ายของชิป CSM4056T เมื่อหัน USB-C ขึ้นด้านบน: เปลี่ยนเป็น 302 = 3 kΩ ให้ชาร์จที่ 400 mA', 'ชิปบนบอร์ดนี้: U1 CSM4056T (ตัวชาร์จ แบบเดียวกับ TP4056), U2 DW01 (ตัดไฟเมื่อแบตหมดหรือเกิน), U3 8205A (สวิตช์ตัดไฟของ DW01)', 'ไฟแดง = กำลังชาร์จ · ไฟน้ำเงินหรือเขียว = เต็ม']],
  sw: ['สวิตช์เลื่อน SS12D00', ['3 ขา ใช้ขากลางกับขาริม 1 ข้าง ขาริมอีกข้างไม่ใช้', 'คั่นสายบวกระหว่าง TP4056 OUT+ กับ MT3608 VIN+', 'วัดด้วยมิเตอร์ว่าเลื่อนไปทางไหนขากลางต่อกับขาที่ใช้ แล้วให้ทางนั้นเป็น ON', 'ในกล่อง: อยู่ในร่องชิดผนังล่าง ก้านเลื่อนลอดช่องผนัง']],
  mt: ['MT3608 บูสต์เป็น 5 V', ['VIN+ / VIN− รับไฟแบต 3.0–4.2 V · VOUT+ / VOUT− จ่าย 5 V ไป ESP32', 'ตั้ง VOUT = 5.0 V ด้วยตัวปรับสีน้ำเงินก่อนต่อ ESP32 แล้วหยดกาวล็อก', 'ตัวเก็บประจุ 470 µF บัดกรีคร่อม VOUT+ / VOUT− กันไฟตกตอน Wi-Fi ส่ง', 'ไฟออกต่ำกว่าไฟเข้าไม่ได้ (เป็นตัวยกแรงดันอย่างเดียว)']],
  cap: ['ตัวเก็บประจุอิเล็กโทรไลต์ 470 µF', ['ตัวที่มีอยู่ (จากรูป): ตัวถังสีเขียว Low ESR ทน 105 °C ขนาดราว Ø6.3 × 11 มม. ขาห่าง 2.5 มม. · ต้องทนแรงดันอย่างน้อย 10 V (ดูตัวเลขบนตัวถัง)', 'ร่องในกล่องกว้าง 6.5 มม. ยาว 12 มม.: ตัว Ø6.3 × 11 มม. ใส่ได้แต่พอดี ถ้าวัดได้เกิน 6.5 มม. ต้องขยายร่อง', 'ขายาว = ขาบวก → VOUT+ · ขาฝั่งแถบสี = ขาลบ → VOUT−', capInBox ? 'ในกล่อง: วางนอนในร่องบนพื้น ระหว่างแบตกับ TP4056 หยดกาวร้อนยึดตัวถัง' : '', 'ช่วยจ่ายกระแสกระชากตอน Wi-Fi ส่ง (ราว 0.3–0.5 A ช่วงสั้น ๆ) ไม่ให้ ESP32 รีเซ็ต'].filter(Boolean)],
  esp: ['ESP32 DevKit V1 (ฝั่งไฟเข้า)', ['ใช้ขา VIN และขา GND ที่อยู่ติดกันปลายแถวซ้าย (ฝั่งเดียวกับ VIN)', 'เสียบหัวจัมเปอร์ตัวเมียเข้าขาตัวผู้ใต้บอร์ด ไม่บัดกรี', 'ห้ามต่อ 5 V เข้าขา 3V3 · ปิดสวิตช์แบตก่อนเสียบ micro-USB']],
};
function showInfo(id) {
  const box = $('info'); box.innerHTML = '';
  const w = WIRES.find((x) => x.id === id);
  if (w) {
    el('h3', `${NET[w.net].name}: ${PIN_NAME[w.a]} → ${PIN_NAME[w.b]}`, box);
    const ul = el('ul', null, box, 'tight');
    el('li', `${NET[w.net].wire} · ${w.type}`, ul);
    el('li', `ทางเดินในกล่องยาวราว ${w.cm.toFixed(1)} ซม. ตัดเผื่อ ${w.cut} ซม.`, ul);
    el('li', `ทำในขั้นที่ ${WIRE_STEP(w)}`, ul);
    return;
  }
  if (!INFO[id]) { el('h3', 'แตะชิ้นส่วนในโมเดล', box); el('p', 'แตะบอร์ด ตัวเก็บประจุ หรือสาย เพื่อดูว่าต่อกับอะไร', box, 'note'); return; }
  el('h3', INFO[id][0], box); const ul = el('ul', null, box, 'tight'); for (const t of INFO[id][1]) el('li', t, ul);
}

// ---------- picking ----------
const pick = new THREE.Raycaster(), ndc = new THREE.Vector2();
let downAt = null;
const shown = (o) => { while (o) { if (!o.visible) return false; o = o.parent; } return true; };
canvas.addEventListener('pointerdown', (e) => { downAt = [e.clientX, e.clientY]; });
canvas.addEventListener('pointerup', (e) => {
  if (!downAt || Math.hypot(e.clientX - downAt[0], e.clientY - downAt[1]) > 5) return;
  const r = canvas.getBoundingClientRect();
  ndc.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
  pick.setFromCamera(ndc, camera);
  const list = pickables.concat(wireGroup.children, plugGroup.children);
  const hit = pick.intersectObjects(list, true).find((h) => shown(h.object));
  const part = hit ? hit.object.userData.part || null : null;
  showInfo(part);
  if (part && BOARDS[part]) focusOn(part, part === 'esp' ? 3.4 : 2.4);
});

// ---------- UI ----------
STEPS.forEach((s, i) => { const b = el('button', i ? String(i) : '•', $('dots')); b.title = s.t; b.setAttribute('aria-label', s.t); b.onclick = () => { step = i; applyStep(); }; });
$('prev').onclick = () => { if (step > 0) { step--; applyStep(); } };
$('next').onclick = () => { if (step < STEPS.length - 1) { step++; applyStep(); } };
$('fitAll').onclick = fitAll;
$('marks').onchange = (e) => { st.marks = e.target.checked; applyStep(); };
$('pinNames').onchange = (e) => { st.pins = e.target.checked; for (const s of pinLabels) s.visible = st.pins; dirty = true; };

function resize() {
  const w = stage.clientWidth, h = stage.clientHeight;
  if (!w || !h) return;
  renderer.setSize(w, h, false); camera.aspect = w / h; camera.updateProjectionMatrix(); dirty = true;
}
new ResizeObserver(() => { resize(); const s = STEPS[step]; if (s.focus) focusOn(...s.focus); else fitAll(); }).observe(stage);
resize();
function frame() {
  controls.update();
  if (dirty) { dirty = false; renderer.render(scene, camera); }
  requestAnimationFrame(frame);
}
// board silkscreen and labels are drawn on canvases, so wait for the local fonts first
try { await Promise.all([document.fonts.load('600 44px "IBM Plex Sans Thai"', 'กขค ABC'), document.fonts.load('700 24px "IBM Plex Mono"', 'ABC 123')]); } catch { /* fall back to system fonts */ }
buildBoards(); buildCap(); buildWires();
showInfo(null); applyStep();
requestAnimationFrame(frame);
window.c7Battery = { WIRES, J };
