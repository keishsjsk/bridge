r"""Builds the SignBridge avatar (stylized mascot, rigged, head-to-waist + arms + detailed hands).

Run (PowerShell, from the project folder; always headless; use absolute paths; adjust the blender.exe path if installed elsewhere):
  & "C:\Program Files\Blender Foundation\Blender 5.3\blender.exe" --background --factory-startup --python tools\blender\build_avatar.py -- "$PWD\public\avatar\avatar.glb" [<abs previewDir>]
Prints AVATAR_OK <bytes>. With previewDir, also renders avatar-preview.png, avatar-hand.png, avatar-34.png there.

Conventions
- Blender units are meters, Z up. The character faces -Y (Blender Front view); glTF export maps
  (x,y,z) -> (x,z,-y), so it faces +Z in three.js (toward the default camera).
- _R is the character's own right side, i.e. Blender/glTF -X (viewer's left). _L is +X.
- Bones use Blender defaults: local +Y points from head to tail, roll 0.
- Rest pose: arms hang slightly away from the body, palms toward the thighs, thumb forward (-Y),
  fingers together and gently curled toward the palm.
- Hierarchy: spine > neck > head ; spine > shoulder_X > upper_arm_X > forearm_X > hand_X > <finger>_1_X > _2_X > _3_X.
- Skinning: explicit and rigid. Every mesh piece (capsule, ellipsoid, torso loft) is weighted 100% to ONE
  bone; joint spheres (shoulder, elbow, wrist, every knuckle) are weighted to the child bone and overlap
  the parent capsule so bending shows no gaps. Fingers deform only their own finger.
- head node extras (glTF coordinates): faceWidth, nose [x,y,z].
"""
import sys, os, math
import bpy, bmesh
from mathutils import Vector, Matrix

argv = sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else []
OUT = os.path.abspath(argv[0] if argv else 'public/avatar/avatar.glb')
PREVIEW = os.path.abspath(argv[1]) if len(argv) > 1 else None

C = lambda r, g, b: (r, g, b, 1)
SKIN, SHIRT, HAIR = C(0.80, 0.52, 0.38), C(0.10, 0.42, 0.75), C(0.10, 0.055, 0.03)
WHITE, PUPIL, LIP = C(0.9, 0.9, 0.9), C(0.02, 0.015, 0.02), C(0.45, 0.12, 0.12)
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
skin, shirt, hair = mat('skin', SKIN), mat('shirt', SHIRT), mat('hair', HAIR)
white, pupil, lip = mat('eyewhite', WHITE, 0.3), mat('pupil', PUPIL, 0.3), mat('lip', LIP)

# ---------------------------------------------------------------- bones
bones = {}  # name -> (parent, head, tail)
def bone(name, parent, head, tail): bones[name] = (parent, Vector(head), Vector(tail))
bone('spine', None, (0, 0, 0.95), (0, 0, 1.32))
bone('neck', 'spine', (0, 0, 1.32), (0, 0, 1.38))
bone('head', 'neck', (0, 0, 1.38), (0, 0, 1.68))
# finger: (y offset of MCP, along-hand offset, segment lengths ~1.2x MediaPipe ratios, base radius); fingers touch
FING = {
    'index':  (-0.0262, 0.000, (0.050, 0.030, 0.025), 0.0098),
    'middle': (-0.0087, 0.000, (0.056, 0.034, 0.026), 0.0098),
    'ring':   ( 0.0087, 0.000, (0.050, 0.031, 0.025), 0.0094),
    'pinky':  ( 0.0262, 0.008, (0.040, 0.023, 0.021), 0.0086),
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
    for i, (L, d, r) in enumerate(zip((0.048, 0.036, 0.030), ((0.88, -0.45), (0.85, -0.50), (0.85, -0.50)), (0.0135, 0.0120, 0.0105)), 1):
        q = p + (dh * d[0] + Vector((0, d[1], 0)) + inward * (0.10 * i)).normalized() * L
        bone(f'thumb_{i}_{s}', prev, p, q)
        finger_rad[f'thumb_{i}_{s}'] = (r, r * 0.88)
        prev, p = f'thumb_{i}_{s}', q

# ---------------------------------------------------------------- mesh builders (each fills a bmesh in world space)
parts = []  # (bone, material, builder)
def frame(d): return Z.rotation_difference(d).to_matrix().to_4x4()

def ellipsoid(b, c, r, d, m, res=(14, 8)):
    def build(bm):
        bmesh.ops.create_uvsphere(bm, u_segments=res[0], v_segments=res[1], radius=1)
        bmesh.ops.transform(bm, matrix=Matrix.Translation(c) @ frame(d) @ Matrix.Diagonal((*r, 1)), verts=bm.verts)
    parts.append((b, m, build))

def capsule(b, h, t, r0, r1, m, n=16):
    """Tapered capsule from h to t: radius r0 at h, r1 at t, hemispherical rounded ends."""
    h, t = Vector(h), Vector(t); L = (t - h).length
    prof = [(-r0, 0)] + [(-r0 * math.cos(math.radians(a)), r0 * math.sin(math.radians(a))) for a in (22.5, 45, 67.5)]
    prof += [(0, r0), (L, r1)] + [(L + r1 * math.cos(math.radians(a)), r1 * math.sin(math.radians(a))) for a in (67.5, 45, 22.5)] + [(L + r1, 0)]
    def build(bm):
        M = Matrix.Translation(h) @ frame((t - h).normalized())
        rings = []
        for s, rad in prof:
            if rad == 0: rings.append([bm.verts.new(M @ Vector((0, 0, s)))]); continue
            rings.append([bm.verts.new(M @ Vector((rad * math.cos(2 * math.pi * k / n), rad * math.sin(2 * math.pi * k / n), s))) for k in range(n)])
        for a, c in zip(rings, rings[1:]):
            for k in range(n):
                k2 = (k + 1) % n
                vs = [a[0], c[k], c[k2]] if len(a) == 1 else [a[k], c[k], c[k2], a[k2]] if len(c) > 1 else [a[k], c[0], a[k2]]
                bm.faces.new(vs)
    parts.append((b, m, build))

def sphere(b, c, r, m, res=(18, 12)): ellipsoid(b, c, (r, r, r), Z, m, res)

def loft(b, ctrl, m, n=28, sub=4):
    """Torso: elliptical rings through control (z, rx, ry), Catmull-Rom interpolated."""
    def cr(p0, p1, p2, p3, t): return tuple(0.5 * ((2 * b1) + (-a + c) * t + (2 * a - 5 * b1 + 4 * c - d) * t * t + (-a + 3 * b1 - 3 * c + d) * t ** 3) for a, b1, c, d in zip(p0, p1, p2, p3))
    pts = [cr(ctrl[max(i - 1, 0)], ctrl[i], ctrl[i + 1], ctrl[min(i + 2, len(ctrl) - 1)], k / sub) for i in range(len(ctrl) - 1) for k in range(sub)] + [ctrl[-1]]
    def build(bm):
        rings = [[bm.verts.new((rx * math.cos(2 * math.pi * k / n), ry * math.sin(2 * math.pi * k / n), z)) for k in range(n)] for z, rx, ry in pts]
        for a, c in zip(rings, rings[1:]):
            for k in range(n): bm.faces.new([a[k], c[k], c[(k + 1) % n], a[(k + 1) % n]])
        bm.faces.new(rings[0][::-1]); bm.faces.new(rings[-1])
    parts.append((b, m, build))

# torso: tapered, broad rounded shoulders, narrower waist, shirt
loft('spine', [(0.95, 0.118, 0.072), (1.00, 0.126, 0.078), (1.10, 0.130, 0.082), (1.19, 0.152, 0.090),
               (1.25, 0.176, 0.090), (1.30, 0.150, 0.078), (1.335, 0.070, 0.055), (1.35, 0.045, 0.040)], shirt)
capsule('neck', (0, 0, 1.30), (0, 0, 1.42), 0.048, 0.045, skin)

for s, sg in SIDES.items():
    capsule(f'shoulder_{s}', (0.09 * sg, 0, 1.26), bones[f'shoulder_{s}'][2], 0.062, 0.056, shirt)
    _, sh, el = bones[f'upper_arm_{s}']; _, _, wr = bones[f'forearm_{s}']; _, _, mcp = bones[f'hand_{s}']
    sphere(f'upper_arm_{s}', sh, 0.056, shirt, (16, 10))                       # shoulder joint
    capsule(f'upper_arm_{s}', sh, el, 0.050, 0.044, skin)                      # arm (skin)
    capsule(f'upper_arm_{s}', sh, sh + (el - sh) * 0.52, 0.056, 0.054, shirt)  # T-shirt sleeve to mid-biceps
    sphere(f'forearm_{s}', el, 0.046, skin, (16, 10))                          # elbow
    capsule(f'forearm_{s}', el, wr, 0.043, 0.030, skin)
    sphere(f'hand_{s}', wr, 0.034, skin, (18, 12))                              # wrist
    dh = (mcp - wr).normalized()
    ellipsoid(f'hand_{s}', (wr + mcp) / 2 + dh * 0.004, (0.028, 0.038, 0.060), dh, skin, (16, 10))  # palm
    for name, (r0, r1) in finger_rad.items():
        if not name.endswith('_' + s): continue
        _, h, t = bones[name]
        sphere(name, h, r0 * 1.10, skin)                  # knuckle joint, weighted to the child bone
        capsule(name, h, t, r0, r1, skin)                 # tapered segment with rounded tip/cap

# head
ellipsoid('head', HEAD_C, HEAD_R, Z, skin, (28, 16))
HX, HY, HZ = HEAD_R
def front_y(x, z): return HEAD_C.y - HY * math.sqrt(max(0, 1 - (x / HX) ** 2 - (z / HZ) ** 2))
def hp(x, zr, dy=0): return Vector((x, front_y(x, zr) + dy, HEAD_C.z + zr))
for sg in (1, -1):
    e = hp(0.040 * K * sg, 0.010 * K, 0.004 * K)
    ellipsoid('head', e, (0.0165 * K, 0.0095 * K, 0.0205 * K), Z, white)                                  # eye white
    ellipsoid('head', e + Vector((-0.002 * K * sg, -0.0045 * K, 0)), (0.0105 * K, 0.0060 * K, 0.0135 * K), Z, pupil)  # pupil
    sphere('head', e + Vector((0.0015 * K * sg, -0.0085 * K, 0.0065 * K)), 0.0034 * K, white, (8, 6))          # highlight
    a = math.radians(-12)  # eyebrow, inner end slightly raised (friendly)
    ellipsoid('head', hp(0.042 * K * sg, 0.046 * K, 0.001), (0.0045 * K, 0.0040 * K, 0.0185 * K), Vector((math.cos(a) * sg, 0, math.sin(a))), hair)
    ellipsoid('head', HEAD_C + Vector(Vector(((HX - 0.003) * sg, 0.004, -0.004))), (0.010 * K, 0.015 * K, 0.025 * K), Z, skin)  # ear
NOSE_R = 0.0155 * K
NOSE_C = hp(0, -0.020 * K, 0.004) + Vector((0, -0.002, 0))
sphere('head', NOSE_C, NOSE_R, skin, (12, 8))
smile = [hp(x := 0.0085 * K * k, (-0.058 + (x / K / 0.0255) ** 2 * 0.012) * K, 0.0005) for k in range(-3, 4)]
for a_, b_ in zip(smile, smile[1:]): capsule('head', a_, b_, 0.0042 * K, 0.0042 * K, lip, 8)  # gentle smile, corners up

def hair_cap(bm):  # dark short hair: shell over top/back of the skull, face and ears left clear
    bmesh.ops.create_uvsphere(bm, u_segments=40, v_segments=24, radius=1)
    bmesh.ops.transform(bm, matrix=Matrix.Translation(HEAD_C + Vector((0, 0.004, 0.006))) @ Matrix.Diagonal((HX * 1.07, HY * 1.07, HZ * 1.06, 1)), verts=bm.verts)
    drop = [v for v in bm.verts if not (v.co.z - HEAD_C.z > 0.058 * K or (v.co.y - HEAD_C.y > 0.030 * K and v.co.z - HEAD_C.z > -0.045 * K))]
    bmesh.ops.delete(bm, geom=drop, context='VERTS')
parts.append(('head', hair, hair_cap))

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
    bm = bmesh.new(); build(bm)
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    for f in bm.faces: f.smooth = True
    me = bpy.data.meshes.new(f'p{k}'); bm.to_mesh(me); bm.free()
    me.materials.append(m)
    o = bpy.data.objects.new(f'p{k}', me); bpy.context.scene.collection.objects.link(o)
    o.vertex_groups.new(name=b).add(list(range(len(me.vertices))), 1.0, 'REPLACE')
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
    sc.render.resolution_x = sc.render.resolution_y = 800
    sc.world = bpy.data.worlds.new('w'); sc.world.use_nodes = True
    bg = sc.world.node_tree.nodes['Background']
    bg.inputs[0].default_value = (0.85, 0.88, 0.92, 1); bg.inputs[1].default_value = 0.5
    def light(kind, loc, energy):
        l = bpy.data.objects.new(kind, bpy.data.lights.new(kind, kind)); l.data.energy = energy
        l.location = loc; sc.collection.objects.link(l)
        l.rotation_euler = (Vector((0, 0, 1.2)) - Vector(loc)).to_track_quat('-Z', 'Y').to_euler()
    light('SUN', (1.5, -3, 3), 1.2); light('AREA', (-2, -2, 2), 80)
    def shot(loc, target, lens, path):
        cam = bpy.data.objects.new('cam', bpy.data.cameras.new('cam')); cam.data.lens = lens
        cam.location = loc; sc.collection.objects.link(cam)
        cam.rotation_euler = (Vector(target) - Vector(loc)).to_track_quat('-Z', 'Y').to_euler()
        sc.camera = cam; sc.render.filepath = os.path.join(PREVIEW, path)
        bpy.ops.render.render(write_still=True)
    shot((0, -2.3, 1.18), (0, 0, 1.15), 50, 'avatar-preview.png')
    ht = bones['hand_R'][1] + Vector((0, 0, -0.07))
    shot(ht + Vector((-0.33, -0.45, 0.08)), ht, 85, 'avatar-hand.png')
    shot((-1.3, -1.9, 1.3), (0, 0, 1.15), 50, 'avatar-34.png')
