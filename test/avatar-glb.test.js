import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, statSync } from 'node:fs';

const FILE = new URL('../public/avatar/avatar.glb', import.meta.url);
const FINGERS = ['thumb', 'index', 'middle', 'ring', 'pinky'];
const SIDES = ['L', 'R'];
const BONES = ['spine', 'neck', 'head'];
const PARENT = { neck: 'spine', head: 'neck' };
for (const s of SIDES) {
  for (const [b, p] of [['shoulder', 'spine'], ['upper_arm', 'shoulder'], ['forearm', 'upper_arm'], ['hand', 'forearm']]) {
    BONES.push(`${b}_${s}`);
    PARENT[`${b}_${s}`] = p === 'spine' ? 'spine' : `${p}_${s}`;
  }
  for (const f of FINGERS) for (let i = 1; i <= 3; i++) {
    BONES.push(`${f}_${i}_${s}`);
    PARENT[`${f}_${i}_${s}`] = i === 1 ? `hand_${s}` : `${f}_${i - 1}_${s}`;
  }
}

function load() {
  const b = readFileSync(FILE);
  assert.equal(b.toString('latin1', 0, 4), 'glTF');
  const len = b.readUInt32LE(12);
  assert.equal(b.toString('latin1', 16, 20), 'JSON');
  return JSON.parse(b.toString('utf8', 20, 20 + len));
}

const qmul = (a, b) => [
  a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1],
  a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0],
  a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3],
  a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2],
];
const qrot = (q, v) => {
  const r = qmul(qmul(q, [...v, 0]), [-q[0], -q[1], -q[2], q[3]]);
  return [r[0], r[1], r[2]];
};

// world position of a node by composing T*R*S down from the root
function worldPos(g, idx) {
  const parent = new Map();
  g.nodes.forEach((n, i) => (n.children || []).forEach((c) => parent.set(c, i)));
  const chain = [];
  for (let i = idx; i !== undefined; i = parent.get(i)) chain.unshift(g.nodes[i]);
  let pos = [0, 0, 0], rot = [0, 0, 0, 1], sc = [1, 1, 1];
  for (const n of chain) {
    const t = n.translation || [0, 0, 0];
    const s = qrot(rot, t.map((v, k) => v * sc[k]));
    pos = pos.map((v, k) => v + s[k]);
    rot = qmul(rot, n.rotation || [0, 0, 0, 1]);
    sc = sc.map((v, k) => v * (n.scale || [1, 1, 1])[k]);
  }
  return pos;
}

test('avatar.glb exists and is small', () => {
  assert.ok(statSync(FILE).size < 3 * 1024 * 1024);
});

test('avatar.glb has a skin with every contract bone in the right hierarchy', () => {
  const g = load();
  assert.ok(g.skins.length >= 1);
  const byName = new Map(g.nodes.map((n, i) => [n.name, i]));
  const joints = new Set(g.skins.flatMap((s) => s.joints));
  for (const name of BONES) {
    assert.ok(byName.has(name), `missing node ${name}`);
    assert.ok(joints.has(byName.get(name)), `${name} not in skin joints`);
  }
  for (const [c, p] of Object.entries(PARENT)) {
    assert.ok((g.nodes[byName.get(p)].children || []).includes(byName.get(c)), `${c} should be a child of ${p}`);
  }
});

test('avatar.glb skinned mesh and head extras', () => {
  const g = load();
  assert.ok(g.meshes.some((m) => m.primitives.some((p) => p.attributes.JOINTS_0 !== undefined && p.attributes.WEIGHTS_0 !== undefined)));
  const hi = g.nodes.findIndex((n) => n.name === 'head');
  const ex = g.nodes[hi].extras;
  assert.ok(ex && typeof ex.faceWidth === 'number' && ex.faceWidth > 0);
  assert.ok(Array.isArray(ex.nose) && ex.nose.length === 3 && ex.nose.every(Number.isFinite));
  // faces +Z (toward the three.js camera): nose is in front of the head origin
  assert.ok(ex.nose[2] > worldPos(g, hi)[2]);
});

test('character right side (_R) is at glTF -X', () => {
  const g = load();
  const x = (n) => worldPos(g, g.nodes.findIndex((m) => m.name === n))[0];
  assert.ok(x('hand_R') < 0 && x('hand_L') > 0);
});
