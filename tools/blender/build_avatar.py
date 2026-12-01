"""Builds the SignBridge avatar (stylized, rigged, head-to-waist + arms + detailed hands).

Run (set BLENDER_BIN to override the Blender path; always headless):
  blender --background --factory-startup --python tools/blender/build_avatar.py -- public/avatar/avatar.glb [previewDir]
Prints AVATAR_OK <bytes>. With previewDir, also renders avatar-preview.png and avatar-hand.png there.

Conventions
- Blender units are meters, Z up. The character faces -Y (Blender Front view); glTF export maps
  (x,y,z) -> (x,z,-y), so it faces +Z in three.js (toward the default camera).
- _R is the character's own right side, i.e. Blender/glTF -X (viewer's left). _L is +X.
- Bones use Blender defaults: local +Y points from head to tail, roll 0.
- Rest pose: arms hang straight down, palms facing the body, thumb forward (-Y), fingers slightly curled.
- Hierarchy: spine > neck > head ; spine > shoulder_X > upper_arm_X > forearm_X > hand_X > <finger>_1_X > _2_X > _3_X.
- Skinning: every mesh piece is one rigid soft ellipsoid weighted 100% to its own bone (explicit vertex
  groups, no automatic weights), so fingers deform only their own finger.
- head node extras (glTF coordinates): faceWidth, nose [x,y,z].
"""
import sys, os, math
import bpy, bmesh
from mathutils import Vector, Matrix

argv = sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else []
OUT = os.path.abspath(argv[0] if argv else 'public/avatar/avatar.glb')
PREVIEW = os.path.abspath(argv[1]) if len(argv) > 1 else None

SKIN, SHIRT, DARK, LIP = (0.80, 0.55, 0.42, 1), (0.10, 0.40, 0.65, 1), (0.02, 0.02, 0.03, 1), (0.6, 0.2, 0.2, 1)
SIDES = {'L': 1, 'R': -1}  # sign of X
HEAD_C, HEAD_R = Vector((0, 0, 1.57)), (0.07, 0.08, 0.10)  # face width = 2*0.07 = 0.14 m

bpy.ops.wm.read_factory_settings(use_empty=True)
mats = {}
def mat(name, col):
    if name not in mats:
        m = bpy.data.materials.new(name); m.use_nodes = True
        p = m.node_tree.nodes['Principled BSDF']
        p.inputs['Base Color'].default_value = col
        p.inputs['Roughness'].default_value = 0.6
        mats[name] = m
    return mats[name]

bones = {}  # name -> (parent, head, tail)
def bone(name, parent, head, tail): bones[name] = (parent, Vector(head), Vector(tail))

bone('spine', None, (0, 0, 1.0), (0, 0, 1.38))
bone('neck', 'spine', (0, 0, 1.38), (0, 0, 1.50))
bone('head', 'neck', (0, 0, 1.50), (0, 0, 1.72))
# y offset of each finger MCP (front = -y), z offset, segment lengths (~1.2x MediaPipe proportions)
FING = {
    'index':  (-0.030, 0.000, (0.050, 0.030, 0.025)),
    'middle': (-0.010, 0.000, (0.056, 0.034, 0.026)),
    'ring':   ( 0.010, 0.000, (0.050, 0.031, 0.025)),
    'pinky':  ( 0.030, 0.008, (0.040, 0.023, 0.021)),
}
CURL = (12, 25, 30)  # degrees added per segment, bending toward the palm (medial)
for s, sg in SIDES.items():
    sh = Vector((0.17 * sg, 0, 1.36))
    bone(f'shoulder_{s}', 'spine', (0, 0, 1.36), sh)
    el = sh - Vector((0, 0, 0.26))
    bone(f'upper_arm_{s}', f'shoulder_{s}', sh, el)
    wr = el - Vector((0, 0, 0.24))
    bone(f'forearm_{s}', f'upper_arm_{s}', el, wr)
    mcp0 = wr - Vector((0, 0, 0.11))
    bone(f'hand_{s}', f'forearm_{s}', wr, mcp0)
    toward_palm = Vector((-sg, 0, 0))
    for f, (y, dz, lens) in FING.items():
        p, ang, prev = mcp0 + Vector((0, y, dz)), 0, f'hand_{s}'
        for i, L in enumerate(lens, 1):
            ang += math.radians(CURL[i - 1])
            q = p + (Vector((0, 0, -1)) * math.cos(ang) + toward_palm * math.sin(ang)) * L
            bone(f'{f}_{i}_{s}', prev, p, q)
            prev, p = f'{f}_{i}_{s}', q
    # thumb: starts near the wrist, points down-forward, curls slightly toward the palm
    p, prev = wr - Vector((0, 0.022, 0.02)), f'hand_{s}'
    for i, (L, d) in enumerate(zip((0.048, 0.036, 0.030), ((0, -0.45, -0.89), (0, -0.55, -0.83), (0, -0.50, -0.80))), 1):
        q = p + (Vector(d).normalized() + toward_palm * (0.12 * i)).normalized() * L
        bone(f'thumb_{i}_{s}', prev, p, q)
        prev, p = f'thumb_{i}_{s}', q

# mesh pieces: (bone, center, radii, long axis, material)
parts = []
def seg_part(name, r, m, grow=1.12):
    _, h, t = bones[name]
    parts.append((name, (h + t) / 2, (r, r, (t - h).length / 2 * grow), (t - h).normalized(), m))
skin, shirt, dark = mat('skin', SKIN), mat('shirt', SHIRT), mat('dark', DARK)
THICK = {'neck': 0.052, 'shoulder': 0.055, 'upper_arm': 0.052, 'forearm': 0.044}
for name in bones:
    base = name[:-2] if name[-2] == '_' else name
    if base in ('spine', 'head'): continue
    if base in ('neck', 'forearm'): seg_part(name, THICK[base], skin)
    elif base in ('shoulder', 'upper_arm'): seg_part(name, THICK[base], shirt)
    elif base == 'hand':
        _, h, t = bones[name]
        parts.append((name, (h + t) / 2 + Vector((0, 0, 0.008)), (0.036, 0.040, 0.062), Vector((0, 0, -1)), skin))
    else:  # finger segment, base like 'index_2'
        i = int(base.split('_')[1])
        seg_part(name, {1: 0.0125, 2: 0.0115, 3: 0.0105}[i] * (1.15 if base.startswith('thumb') else 1), skin, 1.18)
Z = Vector((0, 0, 1))
parts.append(('spine', Vector((0, 0, 1.20)), (0.145, 0.09, 0.20), Z, shirt))
parts.append(('spine', Vector((0, 0, 1.34)), (0.175, 0.09, 0.07), Z, shirt))
parts.append(('head', HEAD_C, HEAD_R, Z, skin))
NOSE_R = 0.016
NOSE_C = HEAD_C + Vector((0, -(HEAD_R[1] + 0.003), -0.012))
parts.append(('head', NOSE_C, (NOSE_R,) * 3, Z, skin))
for sg in (1, -1):
    parts.append(('head', HEAD_C + Vector((0.030 * sg, -0.074, 0.018)), (0.011, 0.008, 0.015), Z, dark))  # eyes
    parts.append(('head', HEAD_C + Vector((0.073 * sg, 0, 0)), (0.010, 0.016, 0.026), Z, skin))  # ears
parts.append(('head', HEAD_C + Vector((0, -0.074, -0.045)), (0.020, 0.006, 0.007), Z, mat('lip', LIP)))  # smile

# armature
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

# mesh: ellipsoids joined, each weighted fully to its bone
objs = []
for k, (b, c, r, d, m) in enumerate(parts):
    bm = bmesh.new()
    big = b in ('head', 'spine')
    bmesh.ops.create_uvsphere(bm, u_segments=24 if big else 14, v_segments=14 if big else 8, radius=1)
    M = Matrix.Translation(c) @ Z.rotation_difference(d).to_matrix().to_4x4() @ Matrix.Diagonal((*r, 1))
    bmesh.ops.transform(bm, matrix=M, verts=bm.verts)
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
    target['faceWidth'] = 2 * HEAD_R[0]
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
    shot((0, -2.3, 1.2), (0, 0, 1.13), 50, 'avatar-preview.png')
    shot((-0.62, -0.45, 0.86), (-0.20, 0, 0.78), 85, 'avatar-hand.png')
