r"""Builds the bridge avatar (a young man in a navy suit with white shirt and teal tie, rigged, head-to-waist + arms + detailed hands).

Run (PowerShell, from the project folder; always headless; use absolute paths; adjust the blender.exe path if installed elsewhere):
  & "C:\Program Files\Blender Foundation\Blender 5.3\blender.exe" --background --factory-startup --python tools\blender\build_avatar.py -- "$PWD\public\avatar\avatar.glb" [<abs previewDir>]
Prints AVATAR_OK <bytes>. With previewDir, also renders avatar-preview.png, avatar-hand.png, avatar-34.png, avatar-bent.png (forearm/fingers posed) there.

Conventions
- Blender units are meters, Z up. The character faces -Y (Blender Front view); glTF export maps
  (x,y,z) -> (x,z,-y), so it faces +Z in three.js (toward the default camera).
- _R is the character's own right side, i.e. Blender/glTF -X (viewer's left). _L is +X.
- Bones use Blender defaults: local +Y points from head to tail, roll 0.
- Rest pose: arms hang slightly away from the body, palms toward the thighs, thumb forward (-Y),
  fingers together and gently curled toward the palm.
- Hierarchy: spine > neck > head ; spine > shoulder_X > upper_arm_X > forearm_X > hand_X > <finger>_1_X > _2_X > _3_X.
- Suit: jacket torso loft (broad shoulders, flared hem), shirt V + lapels + tie + 2 buttons as patches hugging the chest,
  white collar band on the neck, jacket sleeves to the wrist (weighted upper_arm/forearm only) with a white shirt cuff,
  short dark trousers band below the hem (bust-style cut).
- Skinning: every mesh piece (capsule, ellipsoid, torso loft, palm) is weighted 100% to ONE bone, except the
  skin arm: one continuous tube shoulder->elbow->wrist whose vertices blend upper_arm/forearm/hand over
  ~6-7 cm around each joint, and the sleeve tubes (blend upper_arm/forearm). Finger knuckles are the rounded start caps of the child segment (same radius
  as the segment, no bulge). Fingers deform only their own finger.
- head node extras (glTF coordinates): faceWidth, nose [x,y,z].
"""
import sys, os, math
import bpy, bmesh
from mathutils import Vector, Matrix

argv = sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else []
OUT = os.path.abspath(argv[0] if argv else 'public/avatar/avatar.glb')
PREVIEW = os.path.abspath(argv[1]) if len(argv) > 1 else None

C = lambda r, g, b: (r, g, b, 1)
SKIN, JACKET, HAIR = C(0.80, 0.50, 0.36), C(0.045, 0.060, 0.105), C(0.085, 0.045, 0.025)
SHIRT, TIE, TROUSERS, LAPEL = C(0.90, 0.90, 0.89), C(0.028, 0.212, 0.238), C(0.030, 0.034, 0.050), C(0.062, 0.078, 0.130)
WHITE, PUPIL, LIP = C(0.93, 0.92, 0.90), C(0.015, 0.01, 0.012), C(0.66, 0.38, 0.33)
IRIS, BLUSH, TRIM, LASH = C(0.34, 0.17, 0.07), C(0.90, 0.50, 0.42), C(0.93, 0.88, 0.76), C(0.07, 0.04, 0.03)
SIDES = {'L': 1, 'R': -1}  # sign of X
K = 1.22  # face feature scale
HEAD_C, HEAD_R = Vector((0, 0, 1.52)), (0.125, 0.115, 0.14)  # face width = 2*0.125 = 0.25 m
Z = Vector((0, 0, 1))

bpy.ops.wm.read_factory_settings(use_empty=True)
mats = {}
def mat(name, col, rough=0.6):
    if name not in mats:
        m = bpy.data.materials.new(name); m.use_nodes = True
        p = m.node_tree.nodes['Principled BSDF']
        p.inputs['Base Color'].default_value = col
        p.inputs['Roughness'].default_value = rough
        mats[name] = m
    return mats[name]
skin, jacket, hair = mat('skin', SKIN, 0.55), mat('jacket', JACKET, 0.8), mat('hair', HAIR, 0.92)
shirt, tie, trousers, lapel = mat('shirt', SHIRT, 0.6), mat('tie', TIE, 0.5), mat('trousers', TROUSERS, 0.8), mat('lapel', LAPEL, 0.75)
white, pupil, lip = mat('eyewhite', WHITE, 0.25), mat('pupil', PUPIL, 0.2), mat('lip', LIP, 0.4)
iris, blush, trim, lash = mat('iris', IRIS, 0.55), mat('blush', BLUSH, 0.5), mat('trim', TRIM, 0.7), mat('lash', LASH, 0.5)

# ---------------------------------------------------------------- bones
bones = {}  # name -> (parent, head, tail)
def bone(name, parent, head, tail): bones[name] = (parent, Vector(head), Vector(tail))
bone('spine', None, (0, 0, 0.95), (0, 0, 1.32))
bone('neck', 'spine', (0, 0, 1.32), (0, 0, 1.38))
bone('head', 'neck', (0, 0, 1.38), (0, 0, 1.68))
# finger: (y offset of MCP, along-hand offset, segment lengths ~1.2x MediaPipe ratios, base radius); fingers touch
FING = {
    'index':  (-0.0262, 0.000, (0.050, 0.030, 0.025), 0.0088),
    'middle': (-0.0087, 0.000, (0.056, 0.034, 0.026), 0.0088),
    'ring':   ( 0.0087, 0.000, (0.050, 0.031, 0.025), 0.0085),
    'pinky':  ( 0.0262, 0.008, (0.040, 0.023, 0.021), 0.0078),
}
CURL = (10, 22, 28)  # degrees added per segment, toward the palm
TILT = (12, 9, 6)    # upper arm / forearm / hand angle away from the body (degrees)
finger_rad = {}      # bone name -> (r0, r1)
for s, sg in SIDES.items():
    def dirn(deg): a = math.radians(deg); return Vector((sg * math.sin(a), 0, -math.cos(a)))
    sh = Vector((0.20 * sg, 0, 1.27))
    bone(f'shoulder_{s}', 'spine', (0, 0, 1.27), sh)
    el = sh + dirn(TILT[0]) * 0.23
    bone(f'upper_arm_{s}', f'shoulder_{s}', sh, el)
    wr = el + dirn(TILT[1]) * 0.20
    bone(f'forearm_{s}', f'upper_arm_{s}', el, wr)
    dh = dirn(TILT[2])
    mcp0 = wr + dh * 0.11
    bone(f'hand_{s}', f'forearm_{s}', wr, mcp0)
    inward = Vector((-sg, 0, 0))  # palm faces the thigh
    for f, (y, dz, lens, r) in FING.items():
        p, ang, prev = mcp0 + dh * dz + Vector((0, y, 0)), 0, f'hand_{s}'
        for i, L in enumerate(lens, 1):
            ang += math.radians(CURL[i - 1])
            q = p + (dh * math.cos(ang) + inward * math.sin(ang)) * L
            bone(f'{f}_{i}_{s}', prev, p, q)
            finger_rad[f'{f}_{i}_{s}'] = (r * (1, 0.9, 0.8)[i - 1], r * (0.9, 0.8, 0.7)[i - 1])
            prev, p = f'{f}_{i}_{s}', q
    # thumb: thicker, along the front edge of the palm, pointing down and slightly forward
    p, prev = wr + dh * 0.025 + Vector((0, -0.028, 0)) + inward * 0.008, f'hand_{s}'
    for i, (L, d, r) in enumerate(zip((0.048, 0.036, 0.030), ((0.88, -0.45), (0.85, -0.50), (0.85, -0.50)), (0.0122, 0.0108, 0.0095)), 1):
        q = p + (dh * d[0] + Vector((0, d[1], 0)) + inward * (0.10 * i)).normalized() * L
        bone(f'thumb_{i}_{s}', prev, p, q)
        finger_rad[f'thumb_{i}_{s}'] = (r, r * 0.88)
        prev, p = f'thumb_{i}_{s}', q

# ---------------------------------------------------------------- mesh builders (each fills a bmesh in world space)
# A builder may return a per-vertex list of {bone: weight} (creation order); otherwise the whole part is 100% its bone.
parts = []  # (bone, material, builder)
def frame(d): return Z.rotation_difference(d).to_matrix().to_4x4()
Y = Vector((0, 1, 0))

def ellipsoid(b, c, r, d, m, res=(14, 8)):
    """d: axis direction (Z maps to it) or a full 4x4 rotation matrix."""
    def build(bm):
        bmesh.ops.create_uvsphere(bm, u_segments=res[0], v_segments=res[1], radius=1)
        bmesh.ops.transform(bm, matrix=Matrix.Translation(c) @ (d if isinstance(d, Matrix) else frame(d)) @ Matrix.Diagonal((*r, 1)), verts=bm.verts)
    parts.append((b, m, build))

def stitch(bm, rings):
    """Quads between consecutive rings; a ring of length 1 is a pole."""
    for a, c in zip(rings, rings[1:]):
        n = max(len(a), len(c))
        for k in range(n):
            k2 = (k + 1) % n
            vs = [a[0], c[k], c[k2]] if len(a) == 1 else [a[k], c[k], c[k2], a[k2]] if len(c) > 1 else [a[k], c[0], a[k2]]
            bm.faces.new(vs)

def capsule(b, h, t, r0, r1, m, n=16, cap0=True):
    """Tapered capsule from h to t: radius r0 at h, r1 at t, hemispherical rounded ends."""
    h, t = Vector(h), Vector(t); L = (t - h).length
    prof = ([(-r0, 0)] + [(-r0 * math.cos(math.radians(a)), r0 * math.sin(math.radians(a))) for a in (22.5, 45, 67.5)] if cap0 else [(0, 0)])  # no start cap: it would coincide with the previous segment's end cap (z-fight)
    prof += [(0, r0), (L, r1)] + [(L + r1 * math.cos(math.radians(a)), r1 * math.sin(math.radians(a))) for a in (67.5, 45, 22.5)] + [(L + r1, 0)]
    def build(bm):
        M = Matrix.Translation(h) @ frame((t - h).normalized())
        rings = []
        for s, rad in prof:
            if rad == 0: rings.append([bm.verts.new(M @ Vector((0, 0, s)))]); continue
            rings.append([bm.verts.new(M @ Vector((rad * math.cos(2 * math.pi * k / n), rad * math.sin(2 * math.pi * k / n), s))) for k in range(n)])
        stitch(bm, rings)
    parts.append((b, m, build))

def sphere(b, c, r, m, res=(18, 12)): ellipsoid(b, c, (r, r, r), Z, m, res)

def loft(b, ctrl, m, n=36, sub=4):
    """Torso: elliptical rings through control (z, rx, ry), Catmull-Rom interpolated."""
    def cr(p0, p1, p2, p3, t): return tuple(0.5 * ((2 * b1) + (-a + c) * t + (2 * a - 5 * b1 + 4 * c - d) * t * t + (-a + 3 * b1 - 3 * c + d) * t ** 3) for a, b1, c, d in zip(p0, p1, p2, p3))
    pts = [cr(ctrl[max(i - 1, 0)], ctrl[i], ctrl[i + 1], ctrl[min(i + 2, len(ctrl) - 1)], k / sub) for i in range(len(ctrl) - 1) for k in range(sub)] + [ctrl[-1]]
    def build(bm):
        rings = [[bm.verts.new((rx * math.cos(2 * math.pi * k / n), ry * math.sin(2 * math.pi * k / n), z)) for k in range(n)] for z, rx, ry in pts]
        stitch(bm, rings)
        bm.faces.new(rings[0][::-1]); bm.faces.new(rings[-1])
    parts.append((b, m, build))
    return pts

def torus(b, c, R, r, sy, m, nu=36, nv=12):
    """Ring of minor radius r around a horizontal circle of major radius R (y squashed by sy), centre c."""
    def build(bm):
        vs = [[bm.verts.new(c + Vector(((R + r * math.cos(2 * math.pi * j / nv)) * math.cos(2 * math.pi * i / nu),
                                         (R + r * math.cos(2 * math.pi * j / nv)) * math.sin(2 * math.pi * i / nu) * sy,
                                         r * math.sin(2 * math.pi * j / nv)))) for j in range(nv)] for i in range(nu)]
        for i in range(nu):
            for j in range(nv): bm.faces.new([vs[i][j], vs[(i + 1) % nu][j], vs[(i + 1) % nu][(j + 1) % nv], vs[i][(j + 1) % nv]])
    parts.append((b, m, build))

def solidify(bm, thick):
    """Replace bm's open shell by a closed copy thickened inward (Solidify modifier, evaluated here so the export stays modifier-free)."""
    me = bpy.data.meshes.new('t'); bm.to_mesh(me)
    o = bpy.data.objects.new('t', me); bpy.context.scene.collection.objects.link(o)
    md = o.modifiers.new('s', 'SOLIDIFY'); md.thickness = thick; md.offset = -1
    me2 = bpy.data.meshes.new_from_object(o.evaluated_get(bpy.context.evaluated_depsgraph_get()))
    bm.clear(); bm.from_mesh(me2)
    bpy.data.objects.remove(o); bpy.data.meshes.remove(me); bpy.data.meshes.remove(me2)

# torso: suit jacket (broad shoulders, slight waist, flared hem) over dark trousers; white shirt V with lapels and a tie on the chest
JK = loft('spine', [(0.925, 0.152, 0.094), (0.950, 0.146, 0.090), (1.01, 0.136, 0.086), (1.10, 0.142, 0.090), (1.19, 0.162, 0.094),
                    (1.25, 0.186, 0.094), (1.285, 0.172, 0.088), (1.31, 0.122, 0.072), (1.338, 0.085, 0.064), (1.346, 0.076, 0.060)], jacket)
loft('spine', [(0.790, 0.060, 0.040), (0.800, 0.095, 0.062), (0.820, 0.124, 0.080), (0.860, 0.138, 0.086), (0.935, 0.146, 0.090)], trousers)  # bust-style cut: short dark waist, rounded closed bottom
def torso_at(z):
    for p0, p1 in zip(JK, JK[1:]):
        if p0[0] <= z <= p1[0]: t = (z - p0[0]) / (p1[0] - p0[0]); return p0[1] + (p1[1] - p0[1]) * t, p0[2] + (p1[2] - p0[2]) * t
    return JK[-1][1:]
def patch(m, rows, off, N=8):
    """Open surface hugging the front of the jacket, off metres proud. rows: (z, xl, xr) top to bottom."""
    def build(bm):
        rs = []
        for z, xl, xr in rows:
            rx, ry = torso_at(z)
            rs.append([bm.verts.new((x, -ry * math.sqrt(max(0, 1 - (x / rx) ** 2)) - off, z)) for x in (xl + (xr - xl) * k / N for k in range(N + 1))])
        for r0, r1 in zip(rs, rs[1:]):
            for k in range(N): bm.faces.new([r0[k], r1[k], r1[k + 1], r0[k + 1]])
    parts.append(('spine', m, build))
ZV, ZT = 1.130, 1.345  # V-neck bottom / top
vw = lambda z: 0.052 * (z - ZV) / (ZT - ZV)  # shirt V half-width
zs = [ZT - (ZT - ZV) * k / 10 for k in range(11)]
patch(shirt, [(z, -vw(z), vw(z)) for z in zs], 0.0035, 10)
for sg in (1, -1):
    # lapel: runs from the collar down to the notch at the V tip, widest near the chest
    lw = lambda z: 0.014 + 0.030 * math.sin(math.pi * min(1, (z - ZV + 0.02) / (ZT - ZV + 0.02))) ** 0.8
    rows = [(z, sg * vw(z), sg * (vw(z) + lw(z))) for z in zs]
    patch(lapel, rows, 0.0075, 4)
# tie: knot + blade tapering to a point
zt = [1.322 - 0.265 * k / 12 for k in range(13)]
tw = lambda z: 0.0085 + 0.011 * math.sin(math.pi * min(1, (1.322 - z) / 0.12) / 2) if z > 1.07 else max(0.0, 0.0195 * (z - 1.052) / 0.018)
patch(tie, [(z, -tw(z), tw(z)) for z in zt], 0.0095, 6)
rx_k, ry_k = torso_at(1.325)
ellipsoid('spine', Vector((0, -ry_k * 0.985 - 0.0075, 1.328)), (0.0145, 0.0095, 0.0125), Z, tie, (14, 10))
for z in (1.015, 0.965):  # closed jacket buttons
    rx_b, ry_b = torso_at(z)
    ellipsoid('spine', Vector((0, -ry_b - 0.0006, z)), (0.0085, 0.0030, 0.0085), Z, trousers, (14, 6))
capsule('neck', (0, 0, 1.30), (0, 0, 1.42), 0.062, 0.056, skin, 20)
torus('spine', Vector((0, 0, 1.335)), 0.062, 0.011, 0.90, jacket, 36, 10)  # jacket collar stand
capsule('neck', (0, 0, 1.322), (0, 0, 1.356), 0.0700, 0.0660, shirt, 40)       # white shirt collar band

def arm_w(s, x):
    """Skin weights at distance x along shoulder->elbow->wrist: ~7 cm blend at the elbow, ~6 cm at the wrist (shared by arm tube and palm)."""
    a = (bones[f'upper_arm_{s}'][2] - bones[f'upper_arm_{s}'][1]).length; b = a + (bones[f'forearm_{s}'][2] - bones[f'forearm_{s}'][1]).length
    sm = lambda t: (lambda t: t * t * (3 - 2 * t))(min(max(t, 0), 1))
    fe, fh = sm((x - (a - 0.035)) / 0.07), sm((x - (b - 0.03)) / 0.06)
    return {f'upper_arm_{s}': 1 - fe, f'forearm_{s}': fe * (1 - fh), f'hand_{s}': fh}

def arm_tube(s, sg):
    """One continuous skin tube shoulder -> elbow -> wrist (+3 cm into the palm); vertices blend upper_arm/forearm/hand."""
    _, sh, el = bones[f'upper_arm_{s}']; _, _, wr = bones[f'forearm_{s}']
    d1, d2 = (el - sh).normalized(), (wr - el).normalized()
    a, b = (el - sh).length, (el - sh).length + (wr - el).length
    ext = 0.03
    R = [(0, 0.050), (0.12, 0.047), (a, 0.041), (a + 0.05, 0.042), (b, 0.0205), (b + ext, 0.0185)]
    def rad(x):
        for (x0, r0), (x1, r1) in zip(R, R[1:]):
            if x <= x1: t = (min(max(x, x0), x1) - x0) / (x1 - x0); t = t * t * (3 - 2 * t); return r0 + (r1 - r0) * t
        return R[-1][1]
    def flat(x): return 1 - 0.32 * min(max((x - (a + 0.08)) / (b - a - 0.08), 0), 1)  # thickness fades toward the flat wrist
    def sm(t): t = min(max(t, 0), 1); return t * t * (3 - 2 * t)
    wts = lambda x: arm_w(s, x)
    xs = [a * i / 18 for i in range(18)] + [a + (b - a) * i / 16 for i in range(17)] + [b + ext * i / 3 for i in range(1, 4)]
    def build(bm):
        W, rings = [], []
        r0 = rad(0)
        for ph in (60, 30):  # rounded shoulder end, hidden by the sleeve
            x = -r0 * math.sin(math.radians(ph)); rings.append((x, r0 * math.cos(math.radians(ph))))
        for x in xs: rings.append((x, rad(x)))
        out = []
        def point(x): return sh + d1 * x if x <= a else el + d2 * (x - a)
        for x, r in rings:
            d = d1 if x < a - 1e-6 else d2 if x > a + 1e-6 else (d1 + d2).normalized()
            n = d.cross(Y).normalized(); f = flat(x) if x >= 0 else 1
            c = point(x)
            out.append([bm.verts.new(c + Y * (r * math.cos(2 * math.pi * k / 20)) + n * (r * f * math.sin(2 * math.pi * k / 20))) for k in range(20)])
            W += [wts(max(x, 0))] * 20
        pole0 = bm.verts.new(sh - d1 * r0); W.append(wts(0)); out.insert(0, [pole0])
        pole1 = bm.verts.new(point(b + ext)); W.append(wts(b + ext)); out.append([pole1])
        stitch(bm, out)
        return W
    parts.append((f'upper_arm_{s}', skin, build))

def sleeve(s):
    """Jacket sleeve: tube shoulder -> wrist, weighted upper_arm/forearm only (a cuff follows the forearm, not the hand), plus a white shirt cuff."""
    _, sh, el = bones[f'upper_arm_{s}']; _, _, wr = bones[f'forearm_{s}']
    d1, d2 = (el - sh).normalized(), (wr - el).normalized()
    a = (el - sh).length; b = a + (wr - el).length
    sm = lambda t: (lambda t: t * t * (3 - 2 * t))(min(max(t, 0), 1))
    wts = lambda x: (lambda e: {f'upper_arm_{s}': 1 - e, f'forearm_{s}': e})(sm((x - (a - 0.04)) / 0.08))
    def tube(R, fl, xs, m, n=20, cap=False):
        def rad(x):
            for (x0, r0), (x1, r1) in zip(R, R[1:]):
                if x <= x1: return r0 + (r1 - r0) * sm((x - x0) / (x1 - x0))
            return R[-1][1]
        def build(bm):
            W, out = [], []
            for x in xs:
                d = d1 if x < a - 1e-6 else d2 if x > a + 1e-6 else (d1 + d2).normalized()
                nrm = d.cross(Y).normalized(); r = rad(x); f = fl(x)
                c = sh + d1 * x if x <= a else el + d2 * (x - a)
                out.append([bm.verts.new(c + Y * (r * math.cos(2 * math.pi * k / n)) + nrm * (r * f * math.sin(2 * math.pi * k / n))) for k in range(n)])
                W += [wts(x)] * n
            if cap:
                pole = bm.verts.new(sh - d1 * (R[0][1] * 0.9)); W.append(wts(0)); out.insert(0, [pole])
            stitch(bm, out)
            return W
        parts.append((f'upper_arm_{s}', m, build))
    xe = b - 0.012  # sleeve ends just short of the wrist; the cuff peeks out 1 cm
    tube([(0, 0.057), (0.10, 0.053), (a - 0.02, 0.0475), (a + 0.05, 0.0445), (xe - 0.05, 0.0385), (xe, 0.0345)],
         lambda x: 1 - 0.22 * sm((x - (a + 0.06)) / (xe - a - 0.06)), [a * i / 16 for i in range(17)] + [a + (xe - a) * i / 14 for i in range(1, 15)], jacket, 24, True)
    tube([(0, 0.0335), (1, 0.0335)], lambda x: 0.75, [xe - 0.03 + 0.001 * i * 0 + (0.052 * i / 4) for i in range(5)], shirt, 28)

def palm(s, sg):
    """Flat, wide, rounded-rectangle palm from just behind the wrist to just past the finger bases (superellipse sections)."""
    _, wr, mcp = bones[f'hand_{s}']
    d = (mcp - wr).normalized(); n = d.cross(Y).normalized()
    if n.dot(Vector((-sg, 0, 0))) < 0: n = -n  # n: palm normal side (toward the thigh)
    st = [(-0.060, 0.0275, 0.0232), (-0.045, 0.0255, 0.0205), (-0.030, 0.0238, 0.0185), (-0.010, 0.0262, 0.0178), (0.012, 0.0285, 0.0178), (0.035, 0.0320, 0.0180), (0.065, 0.0375, 0.0180), (0.100, 0.0405, 0.0170),
          (0.110, 0.0390, 0.0152), (0.117, 0.0335, 0.0120), (0.122, 0.0220, 0.0080)]
    e, N = 2.6, 20
    Lb = (bones[f'upper_arm_{s}'][2] - bones[f'upper_arm_{s}'][1]).length + (bones[f'forearm_{s}'][2] - bones[f'forearm_{s}'][1]).length
    def sp(v): return math.copysign(abs(v) ** (2 / e), v)
    def build(bm):
        yw = lambda c: 1.25 if c < 0 else 1  # wider on the thumb side (-Y) so the thumb base sits inside the palm
        rings = [[bm.verts.new(wr + d * t + Y * (hw * yw(math.cos(2 * math.pi * k / N)) * sp(math.cos(2 * math.pi * k / N))) + n * (ht * sp(math.sin(2 * math.pi * k / N)))) for k in range(N)] for t, hw, ht in st]
        p0, p1 = bm.verts.new(wr + d * -0.075), bm.verts.new(wr + d * 0.1245)
        stitch(bm, [[p0]] + rings + [[p1]])
        # same weights as the forearm tube at the same position, so the wrist deforms without a step
        return [w for t, _, _ in st for w in [arm_w(s, Lb + t)] * N] + [arm_w(s, Lb - 0.075), arm_w(s, Lb + 0.1245)]
    parts.append((f'hand_{s}', skin, build))
    # thenar pad at the thumb base
    ellipsoid(f'hand_{s}', wr + d * 0.034 + Vector((0, -0.024, 0)) + n * 0.002, (0.0140, 0.0130, 0.026), d, skin, (16, 10))

def finger_tube(f, s):
    """One continuous tapered tube per finger (3 segments); weights blend bone i / i+1 over ~1.6 cm around each joint, so curling has no seams."""
    names = [f'{f}_{i}_{s}' for i in (1, 2, 3)]
    pts = [bones[names[0]][1]] + [bones[n][2] for n in names]
    dirs = [(pts[i + 1] - pts[i]).normalized() for i in range(3)]
    cs = [0.0]
    for i in range(3): cs.append(cs[-1] + (pts[i + 1] - pts[i]).length)
    rs = [finger_rad[names[0]][0]] + [finger_rad[n][1] for n in names]
    C_ = cs[3]
    sm = lambda t: (lambda t: t * t * (3 - 2 * t))(min(max(t, 0), 1))
    def rad(x):
        for i in range(3):
            if x <= cs[i + 1] + 1e-9: return rs[i] + (rs[i + 1] - rs[i]) * sm((x - cs[i]) / (cs[i + 1] - cs[i]))
        return rs[3]
    def dir_at(x):
        for i in (1, 2):
            if abs(x - cs[i]) < 1e-9: return (dirs[i - 1] + dirs[i]).normalized()
        return dirs[0] if x < cs[1] else dirs[1] if x < cs[2] else dirs[2]
    def center(x): return pts[0] + dirs[0] * x if x < 0 else pts[3] + dirs[2] * (x - C_) if x > C_ else next(pts[i] + dirs[i] * (x - cs[i]) for i in range(3) if x <= cs[i + 1] + 1e-9)
    def wts(x):
        f2, f3 = sm((x - (cs[1] - 0.008)) / 0.016), sm((x - (cs[2] - 0.008)) / 0.016)
        return {names[0]: 1 - f2, names[1]: f2 * (1 - f3), names[2]: f3}
    xs = sorted(set([round(C_ * i / 14, 6) for i in range(15)] + [cs[1], cs[2]]))
    def build(bm):
        W, out, n = [], [], 14
        r0, r3 = rs[0], rs[3]
        rows = [(-r0 * math.sin(math.radians(ph)), r0 * math.cos(math.radians(ph))) for ph in (70, 48, 25)] + [(x, rad(x)) for x in xs] + [(C_ + r3 * math.sin(math.radians(ph)), r3 * math.cos(math.radians(ph))) for ph in (25, 48, 70)]
        for x, r in rows:
            d = dir_at(x) if 0 <= x <= C_ else dirs[0] if x < 0 else dirs[2]
            u = d.cross(Y if abs(d.y) < 0.7 else Vector((1, 0, 0))).normalized(); v = d.cross(u)
            c = center(x)
            out.append([bm.verts.new(c + u * (r * math.cos(2 * math.pi * k / n)) + v * (r * math.sin(2 * math.pi * k / n))) for k in range(n)])
            W += [wts(min(max(x, 0), C_))] * n
        p0, p1 = bm.verts.new(pts[0] - dirs[0] * r0), bm.verts.new(pts[3] + dirs[2] * r3)
        W += [wts(0), wts(C_)]
        stitch(bm, [[p0]] + out + [[p1]])
        return W
    parts.append((names[0], skin, build))

for s, sg in SIDES.items():
    capsule(f'shoulder_{s}', (0.09 * sg, 0, 1.26), bones[f'shoulder_{s}'][2], 0.066, 0.058, jacket)
    _, sh, el = bones[f'upper_arm_{s}']
    sphere(f'upper_arm_{s}', sh, 0.058, jacket, (16, 10))                      # shoulder joint (same radius as the sleeve)
    arm_tube(s, sg)                                                            # continuous skin: upper arm + forearm
    sleeve(s)                                                                  # jacket sleeve to the wrist + shirt cuff
    palm(s, sg)
    for f in ('thumb', 'index', 'middle', 'ring', 'pinky'): finger_tube(f, s)

# head
HX, HY, HZ = HEAD_R
def sculpt(co):
    """Soft jaw taper, fuller cheeks, flatter back of the skull; the face front (eyes/nose/mouth line) keeps the ellipsoid surface."""
    d = co - HEAD_C; zr = d.z / HZ
    t = max(0.0, -zr - 0.1) / 0.9
    d.x *= 1 - 0.28 * t ** 1.2
    d.z *= 1 + 0.14 * max(0.0, min(1.0, (-zr - 0.35) / 0.65)) ** 1.3  # longer jaw: less neck shows
    g = math.exp(-(((abs(d.x) - 0.072) / 0.035) ** 2 + ((d.z + 0.045) / 0.04) ** 2))
    d.x *= 1 + 0.05 * g
    if d.y > 0: d.y *= 0.95
    return HEAD_C + d
def head_build(bm):
    bmesh.ops.create_uvsphere(bm, u_segments=48, v_segments=32, radius=1)
    bmesh.ops.transform(bm, matrix=Matrix.Translation(HEAD_C) @ Matrix.Diagonal((*HEAD_R, 1)), verts=bm.verts)
    for v in bm.verts: v.co = sculpt(v.co)
parts.append(('head', skin, head_build))
def front_y(x, z): return HEAD_C.y - HY * math.sqrt(max(0, 1 - (x / HX) ** 2 - (z / HZ) ** 2))
def hp(x, zr, dy=0): return Vector((x, front_y(x, zr) + dy, HEAD_C.z + zr))
def chain(pts, radii, m, n=8):
    for a_, b_, r0, r1 in zip(pts, pts[1:], radii, radii[1:]): capsule('head', a_, b_, r0, r1, m, n)

for sg in (1, -1):
    e = hp(0.040 * K * sg, 0.010 * K, 0.004 * K)
    rot = Matrix.Rotation(sg * math.radians(20), 3, 'Z'); M = Matrix.Translation(e) @ rot.to_4x4()  # eye frame follows the face surface
    P = lambda x, y, z: e + rot @ Vector((x, y, z))
    rad = (0.0205, 0.0105, 0.0128)
    ellipsoid('head', e, rad, rot.to_4x4(), white, (18, 12))                                              # eyeball
    ellipsoid('head', P(0, -0.0075, -0.0030), (0.0112, 0.0055, 0.0108), rot.to_4x4(), iris, (24, 14))       # iris
    ellipsoid('head', P(0, -0.0097, -0.0030), (0.0058, 0.0040, 0.0058), rot.to_4x4(), pupil, (20, 12))        # pupil
    sphere('head', P(0.0055, -0.0124, 0.0030), 0.0031, white, (8, 6))                                       # specular highlight
    # lash line along the lid edge, with a small flick at the outer corner
    arc = []
    for i in range(11):
        u = -1 + 0.2 * i  # u<0: inner corner, u>0: outer corner
        z = rad[2] * 0.93 * math.sqrt(max(0, 1 - u * u))  # hugs the top outline of the eyeball
        y = -rad[1] * math.sqrt(max(0, 1 - (u * 0.97) ** 2 - (z / rad[2]) ** 2))
        arc.append(P(sg * u * rad[0] * 1.04, y - 0.0012, z))
    arc.append(P(sg * rad[0] * 1.17, arc[-1].y * 0 - 0.0035 + 0.0, rad[2] * -0.12 + 0.0035))
    arc[-1] = e + rot @ Vector((sg * rad[0] * 1.17, -0.0035, rad[2] * -0.12 + 0.0035))
    chain(arc, [0.0010, 0.0013, 0.0016, 0.0018, 0.0019, 0.0020, 0.0020, 0.0018, 0.0016, 0.0013, 0.0011, 0.0007], lash, 8)
    # eyebrow: soft arch, slightly thick, tapering at both ends
    chain([hp(x * K * sg, z * K, 0.0012) for x, z in ((0.028, 0.0455), (0.038, 0.0510), (0.050, 0.0535), (0.062, 0.0500), (0.072, 0.0430))],
          [0.0026, 0.0040, 0.0043, 0.0036, 0.0020], hair, 8)
    # ear: flat disc standing off the skull, flaring out toward the back, with a darker inner hollow
    ear_c = HEAD_C + Vector(((HX + 0.006) * sg, 0.006, -0.010))
    rot_e = Matrix.Rotation(math.radians(-25 * sg), 4, 'Z')
    ellipsoid('head', ear_c, (0.0095, 0.0190, 0.0345), rot_e, skin, (16, 10))
    ellipsoid('head', ear_c + Vector((0.0058 * sg, -0.002, -0.002)), (0.0040, 0.0098, 0.0190), rot_e, mat('ear', C(0.70, 0.43, 0.33)), (12, 8))

NOSE_R = 0.0155 * K
NOSE_C = hp(0, -0.020 * K, 0.004) + Vector((0, -0.002, 0))
# nose: ONE soft teardrop mesh (round button tip, tapering up into the face, no separate bridge or nostril balls).
# Built from a unit sphere centred on the tip; only the upper half is stretched/narrowed/sunk, so the front-most point stays exactly at NOSE_C - NOSE_R.
tip_y, NR = NOSE_C.y - NOSE_R, 0.0112
T = Vector((0, tip_y + NR, NOSE_C.z))
def nose_build(bm):
    bmesh.ops.create_uvsphere(bm, u_segments=28, v_segments=20, radius=1)
    for v in bm.verts:
        x, y, z = v.co
        u = max(z, 0.0)
        if z > 0: z = z * 0.040
        else: z = z * 0.0105
        x = x * 0.0122 * (1 - 0.50 * u ** 1.2)
        y = y * NR * (1 - 0.80 * u) + 0.0050 * u
        v.co = T + Vector((x, y, z))
parts.append(('head', skin, nose_build))

# mouth: closed friendly smile with a defined upper lip (cupid bow) and fuller lower lip
def mp(x, dz=0, dy=0): return hp(x, (-0.058 + (x / K / 0.0255) ** 2 * 0.012) * K + dz, dy)
xs_ = [0.0085 * K * k for k in range(-3, 4)]
seam = mat('mouthline', C(0.52, 0.27, 0.26), 0.5)
# low-profile: chains are sunk into the face so only a thin rim shows
chain([mp(x * 0.9, 0.0030, 0.0016) for x in xs_], [0.0016, 0.0022, 0.0026, 0.0024, 0.0026, 0.0022, 0.0016], lip, 8)            # upper lip (barely raised)
chain([mp(x * 0.78, -0.0042, 0.0020) for x in xs_], [0.0012, 0.0026, 0.0032, 0.0034, 0.0032, 0.0026, 0.0012], lip, 8)          # slightly fuller lower lip, flattened
chain([mp(x, -0.0002, 0.0004) for x in xs_], [0.0009, 0.0012, 0.0013, 0.0013, 0.0013, 0.0012, 0.0009], seam, 8)               # lip seam (thin, darker)
for x in (xs_[0] * 1.04, xs_[-1] * 1.04): sphere('head', mp(x, 0.0006, 0.0008), 0.0017, seam, (8, 6))                          # smile corners

def hair_cap(bm):  # hair base: sphere shell cut along a clean slanted plane (sideburns to ear tops, low nape), solidified
    bmesh.ops.create_uvsphere(bm, u_segments=48, v_segments=32, radius=1)
    bmesh.ops.transform(bm, matrix=Matrix.Translation(HEAD_C + Vector((0, 0.004, 0.006))) @ Matrix.Diagonal((HX * 1.09, HY * 1.09, HZ * 1.08, 1)), verts=bm.verts)
    n, co = Vector((0, 0.7, 1)).normalized(), HEAD_C + Vector((0, 0, 0.040))
    bmesh.ops.bisect_plane(bm, geom=list(bm.verts) + list(bm.edges) + list(bm.faces), plane_co=co, plane_no=n)
    bmesh.ops.delete(bm, geom=[v for v in bm.verts if n.dot(v.co - co) < -1e-5], context='VERTS')
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    solidify(bm, 0.009)
parts.append(('head', hair, hair_cap))
ellipsoid('head', HEAD_C + Vector((0, 0.010, 0.094)), (0.104, 0.102, 0.052), Z, hair, (28, 16))     # crown volume
ellipsoid('head', HEAD_C + Vector((0, -0.046, 0.108)), (0.102, 0.036, 0.032), Matrix.Rotation(math.radians(-14), 4, 'X'), hair, (24, 12))  # fringe mass

# ---------------------------------------------------------------- armature
arm_data = bpy.data.armatures.new('Armature'); arm = bpy.data.objects.new('Armature', arm_data)
bpy.context.scene.collection.objects.link(arm)
bpy.context.view_layer.objects.active = arm
bpy.ops.object.mode_set(mode='EDIT')
eb = {}
for n, (p, h, t) in bones.items():
    eb[n] = arm_data.edit_bones.new(n); eb[n].head, eb[n].tail = h, t
for n, (p, h, t) in bones.items():
    if p: eb[n].parent = eb[p]
bpy.ops.object.mode_set(mode='OBJECT')

# ---------------------------------------------------------------- mesh: joined, every piece weighted fully to its bone
objs = []
for k, (b, m, build) in enumerate(parts):
    bm = bmesh.new(); W = build(bm)
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    for f in bm.faces: f.smooth = True
    me = bpy.data.meshes.new(f'p{k}'); bm.to_mesh(me); bm.free()
    me.materials.append(m)
    o = bpy.data.objects.new(f'p{k}', me); bpy.context.scene.collection.objects.link(o)
    if W:
        groups = {}
        for i, w in enumerate(W):
            for bn, wt in w.items():
                if wt > 1e-4: groups.setdefault(bn, o.vertex_groups.new(name=bn)).add([i], wt, 'REPLACE')
    else: o.vertex_groups.new(name=b).add(list(range(len(me.vertices))), 1.0, 'REPLACE')
    objs.append(o)
bpy.ops.object.select_all(action='DESELECT')
for o in objs: o.select_set(True)
bpy.context.view_layer.objects.active = objs[0]
bpy.ops.object.join()
body = bpy.context.view_layer.objects.active; body.name = 'Avatar'
body.modifiers.new('Armature', 'ARMATURE').object = arm
body.parent = arm

# head extras in glTF coordinates (x, z, -y)
nose_tip = NOSE_C + Vector((0, -NOSE_R, 0))
for target in (arm.pose.bones['head'], arm_data.bones['head']):
    target['faceWidth'] = 2 * HX
    target['nose'] = [round(nose_tip.x, 5), round(nose_tip.z, 5), round(-nose_tip.y, 5)]

bpy.ops.object.select_all(action='DESELECT')
os.makedirs(os.path.dirname(OUT), exist_ok=True)
bpy.ops.export_scene.gltf(filepath=OUT, export_format='GLB', export_skins=True, export_extras=True,
                          export_yup=True, export_apply=False, export_animations=False)
print('AVATAR_OK', os.path.getsize(OUT))

if PREVIEW:
    sc = bpy.context.scene
    sc.render.engine = 'BLENDER_EEVEE'; sc.view_settings.view_transform = 'Standard'
    sc.render.resolution_x = sc.render.resolution_y = int(os.environ.get('AVATAR_RES', 800))
    if os.environ.get('AVATAR_TRANSPARENT'): sc.render.film_transparent = True; sc.render.image_settings.color_mode = 'RGBA'  # for compositing on a page background
    sc.world = bpy.data.worlds.new('w'); sc.world.use_nodes = True
    bg = sc.world.node_tree.nodes['Background']
    bg.inputs[0].default_value = (0.74, 0.76, 0.80, 1); bg.inputs[1].default_value = 0.3
    def light(kind, loc, energy, col=(1, 1, 1), size=None):
        l = bpy.data.objects.new(kind, bpy.data.lights.new(kind, kind)); l.data.energy = energy; l.data.color = col
        if size: l.data.size = size
        l.location = loc; sc.collection.objects.link(l)
        l.rotation_euler = (Vector((0, 0, 1.35)) - Vector(loc)).to_track_quat('-Z', 'Y').to_euler()
    light('SUN', (1.5, -3, 3), 1.1, (1.0, 0.92, 0.82)); light('AREA', (-2, -2, 1.8), 60, (0.9, 0.95, 1.0), 2.5); light('AREA', (0.5, 2.5, 2.2), 60, (1, 1, 1), 1.5)
    def shot(loc, target, lens, path):
        cam = bpy.data.objects.new('cam', bpy.data.cameras.new('cam')); cam.data.lens = lens
        cam.location = loc; sc.collection.objects.link(cam)
        cam.rotation_euler = (Vector(target) - Vector(loc)).to_track_quat('-Z', 'Y').to_euler()
        sc.camera = cam; sc.render.filepath = os.path.join(PREVIEW, path)
        bpy.ops.render.render(write_still=True)
    shot((0, -2.3, 1.18), (0, 0, 1.15), 50, 'avatar-preview.png')
    shot((0, -1.05, 1.53), (0, 0, 1.51), 85, 'avatar-face.png')
    shot((-0.65, -0.85, 1.57), (0, 0, 1.51), 85, 'avatar-face34.png')
    ht = bones['hand_R'][1] + Vector((0, 0, -0.07))
    shot(ht + Vector((-0.33, -0.45, 0.08)), ht, 85, 'avatar-hand.png')
    shot((-1.3, -1.9, 1.3), (0, 0, 1.15), 50, 'avatar-34.png')
    # deformation check: forearm_R bent 90 deg forward, index/middle curled ~60 deg total
    def bend(name, axis, deg):
        pb = arm.pose.bones[name]; pb.rotation_mode = 'QUATERNION'
        M = arm_data.bones[name].matrix_local.to_3x3()
        pb.rotation_quaternion = (M.inverted() @ Matrix.Rotation(math.radians(deg), 3, axis) @ M).to_quaternion()
    bend('forearm_R', 'X', -90)
    for f in ('index', 'middle'):
        for i, d in enumerate((15, 20, 25), 1): bend(f'{f}_{i}_R', 'Y', -d)
    bpy.context.view_layer.update()
    shot((-1.0, -1.35, 1.2), (-0.27, -0.2, 0.97), 60, 'avatar-bent.png')
    shot((-0.27, -0.12, 1.55), (-0.27, -0.3, 0.97), 85, 'avatar-bent-top.png')
    hb = arm.pose.bones['hand_R']; hc = (hb.head + hb.tail) / 2
    shot(hc + Vector((0.32, -0.18, 0.22)), hc, 85, 'avatar-bent-hand.png')
    # stress poses: forearm straight, fist (every finger and the thumb curled 90 deg per joint) and spread hand, seen from the palm side and the back
    bend('forearm_R', 'X', 0)
    for f in ('thumb', 'index', 'middle', 'ring', 'pinky'):
        for i in (1, 2, 3): bend(f'{f}_{i}_R', 'Y', -90)
    hb = arm.pose.bones['hand_R']; bpy.context.view_layer.update(); hc = (hb.head + hb.tail) / 2 + Vector((0, 0, -0.05))
    shot(hc + Vector((0.52, -0.30, 0.15)), hc, 85, 'avatar-fist-palm.png')
    shot(hc + Vector((-0.52, -0.30, 0.15)), hc, 85, 'avatar-fist-back.png')
    shot(hc + Vector((0.0, -0.45, -0.35)), hc, 85, 'avatar-fist-front.png')
    for f, phi in (('thumb', -40), ('index', -16), ('middle', -5), ('ring', 6), ('pinky', 18)):
        for i in (1, 2, 3): bend(f'{f}_{i}_R', 'Y', 0)
        bend(f'{f}_1_R', 'X', phi)
    bpy.context.view_layer.update()
    shot(hc + Vector((0.52, -0.30, 0.15)), hc, 85, 'avatar-spread-palm.png')
    shot(hc + Vector((-0.52, -0.30, 0.15)), hc, 85, 'avatar-spread-back.png')
    shot((0, -0.75, 1.20), (0, 0, 1.20), 85, 'avatar-chest.png')
