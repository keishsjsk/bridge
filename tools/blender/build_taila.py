r"""Converts the Sketchfab model "Taila | Original work" (Partaevil, CC BY 4.0) into the bridge avatar GLB (Kazakh restyle).

Run (PowerShell; headless):
  & "C:\Program Files\Blender Foundation\Blender 5.3\blender.exe" --background --factory-startup --python tools\blender\build_taila.py -- <src.glb> <out.glb> [previewDir]
Prints the bone mapping, the measured TORSO / HEAD tables for public/avatar-pose.js, TAILA_OK <bytes> <triangles>.

What it does
- imports the Rigify deform skeleton in its original bind pose (arms stretched out, hair splayed), drops the animation and the 2 m helper sphere,
- renames the DEF- bones to the contract names (see public/avatar.js and test/avatar-glb.test.js), merges the twist bones
  (upper_arm.001, forearm.001) and palm bones (palm.01-04) into upper_arm / forearm / hand, re-parents the loose roots,
- poses the arms to hang ~14 deg away from the body (palms toward the thighs, thumbs forward), curls the fingers gently, lets the long hair
  hang down, bakes this into the meshes (custom normals rotated with the skin) and applies the pose as the new rest pose,
- recolors the textures (black hair, gold trim, cream stripes, deep blue cloth), adds a takiya skullcap on the head bone,
- rebuilds the materials for three.js (base-color texture, matte; inverted-hull outlines solid near-black with back-face culling),
- measures faceWidth / nose (head extras) and the TORSO / HEAD keep-out tables, exports the GLB and renders previews.
Convention: Blender Z up, character faces -Y (glTF +Z); _R is the character's right = -X.
"""
import sys, os, math, tempfile
import bpy, bmesh
import numpy as np
from mathutils import Vector, Matrix

argv = sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else []
if len(argv) < 2: raise SystemExit('usage: -- <src.glb> <out.glb> [previewDir]')
SRC, OUT = os.path.abspath(argv[0]), os.path.abspath(argv[1])
PREVIEW = os.path.abspath(argv[2]) if len(argv) > 2 else None
TMP = tempfile.mkdtemp(prefix='taila_')
TEX_SIZE = int(os.environ.get('TAILA_TEX', 1024))
SIDES = {'L': 1, 'R': -1}  # sign of X
upd = lambda: bpy.context.view_layer.update()

# ------------------------------------------------------------------ import + cleanup
bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.import_scene.gltf(filepath=SRC)
arm = bpy.data.objects['rig_deform']; adata = arm.data
for a in list(bpy.data.actions): bpy.data.actions.remove(a)
arm.animation_data_clear()
if 'Icosphere' in bpy.data.objects: bpy.data.objects.remove(bpy.data.objects['Icosphere'], do_unlink=True)
for pb in arm.pose.bones: pb.matrix_basis = Matrix.Identity(4)  # rest = the original bind pose, not an animation frame
adata.pose_position = 'POSE'
arm.location = (0, 0, 0)  # the source offsets the rig node by (-0.043, -0.002, -0.008); meshes and bones are centred in their own frame
meshes = [o for o in bpy.data.objects if o.type == 'MESH']
for o in meshes:  # 2nd UV set and vertex colours are not used by the new materials
    me = o.data
    while len(me.uv_layers) > 1: me.uv_layers.remove(me.uv_layers[-1])
    for ca in list(me.color_attributes): me.color_attributes.remove(ca)
upd()

# ------------------------------------------------------------------ rig conversion
SPINE, NECK, HEAD = 'DEF-spine.003', 'DEF-spine.004', 'DEF-spine.005'
rename = {SPINE: 'spine', NECK: 'neck', HEAD: 'head'}
merge = {}  # source group -> destination group (DEF names, before renaming)
for s in SIDES:
    rename[f'DEF-shoulder.{s}'] = f'shoulder_{s}'; rename[f'DEF-upper_arm.{s}'] = f'upper_arm_{s}'
    rename[f'DEF-forearm.{s}'] = f'forearm_{s}'; rename[f'DEF-hand.{s}'] = f'hand_{s}'
    for f in ('index', 'middle', 'ring', 'pinky'):
        for i in (1, 2, 3): rename[f'DEF-f_{f}.0{i}.{s}'] = f'{f}_{i}_{s}'
    for i in (1, 2, 3): rename[f'DEF-thumb.0{i}.{s}'] = f'thumb_{i}_{s}'
    merge[f'DEF-upper_arm.{s}.001'] = f'DEF-upper_arm.{s}'
    merge[f'DEF-forearm.{s}.001'] = f'DEF-forearm.{s}'
    for i in (1, 2, 3, 4): merge[f'DEF-palm.0{i}.{s}'] = f'DEF-hand.{s}'

bpy.context.view_layer.objects.active = arm
bpy.ops.object.mode_set(mode='EDIT')
eb = adata.edit_bones
print('BONE_MAPPING spine<-%s neck<-%s head<-%s' % (SPINE, NECK, HEAD))
print('  spine head z=%.3f tail z=%.3f | neck %.3f..%.3f | head %.3f..%.3f' % (eb[SPINE].head.z, eb[SPINE].tail.z, eb[NECK].head.z, eb[NECK].tail.z, eb[HEAD].head.z, eb[HEAD].tail.z))
for b in eb: b.use_connect = False
for s in SIDES:
    sh, ua, fa, ha = (eb[f'DEF-{n}.{s}'] for n in ('shoulder', 'upper_arm', 'forearm', 'hand'))
    elbow, wrist, mcp = fa.head.copy(), ha.head.copy(), eb[f'DEF-f_middle.01.{s}'].head.copy()
    sh.tail = ua.head.copy(); ua.tail = elbow; fa.tail = wrist; ha.tail = mcp  # forearm starts exactly at the elbow (= upper_arm tail)
    sh.parent = eb[SPINE]; ua.parent = sh; fa.parent = ua; ha.parent = fa
for n in ('DEF-spine.006',): eb[n].parent = eb[HEAD]
for b in list(eb):
    if b.parent is None and b.name not in ('DEF-spine',):
        if b.name.startswith(('DEF-hair', 'DEF-face-shape', 'DEF-eye', 'DEF-nose', 'DEF-mouth', 'DEF-cheek')): b.parent = eb[HEAD]
        elif b.name.startswith(('DEF-pelvis', 'DEF-thigh', 'DEF-skirt')): b.parent = eb['DEF-spine']
for b in eb:  # glTF import leaves garbage leaf-bone lengths (eyes, nose, skirt): shorten, keep direction
    if not b.children and b.length > 0.2: b.tail = b.head + (b.tail - b.head).normalized() * 0.04
bpy.ops.object.mode_set(mode='OBJECT')

def vgroup_merge(o, src, dst):
    vgs = o.vertex_groups
    if src not in vgs: return
    s = vgs[src]; d = vgs.get(dst) or vgs.new(name=dst)
    for v in o.data.vertices:
        ws = next((g.weight for g in v.groups if g.group == s.index), 0)
        if ws > 0:
            wd = next((g.weight for g in v.groups if g.group == d.index), 0)
            d.add([v.index], ws + wd, 'REPLACE')
    vgs.remove(s)
for o in meshes:
    for src, dst in merge.items(): vgroup_merge(o, src, dst)
    for old, new in rename.items():
        if old in o.vertex_groups and new not in o.vertex_groups: o.vertex_groups[old].name = new
bpy.ops.object.mode_set(mode='EDIT')
for src in merge: adata.edit_bones.remove(adata.edit_bones[src])
for old, new in rename.items(): adata.edit_bones[old].name = new
bpy.ops.object.mode_set(mode='OBJECT')
for o in meshes:
    for old, new in rename.items(): assert old not in o.vertex_groups, (o.name, old)
upd()
PB = arm.pose.bones

# ------------------------------------------------------------------ rest pose (pose bones, baked afterwards)
def setm(pb, M): pb.matrix = M; upd()
def aim(pb, target, w=1.0):
    M = pb.matrix.copy(); cur = (M.to_3x3() @ Vector((0, 1, 0))).normalized()
    t = (cur * (1 - w) + target.normalized() * w).normalized()
    R = cur.rotation_difference(t).to_matrix().to_4x4(); h = M.translation.copy()
    setm(pb, Matrix.Translation(h) @ R @ Matrix.Translation(-h) @ M)
def rotw(pb, axis, ang):  # rotate about the bone head, world axis
    M = pb.matrix.copy(); h = M.translation.copy()
    setm(pb, Matrix.Translation(h) @ Matrix.Rotation(ang, 4, axis.normalized()) @ Matrix.Translation(-h) @ M)
def bdir(pb): return (pb.matrix.to_3x3() @ Vector((0, 1, 0))).normalized()
def palm_normal(s):
    sg = SIDES[s]; d = (PB[f'middle_1_{s}'].head - PB[f'hand_{s}'].head).normalized()
    r = PB[f'index_1_{s}'].head - PB[f'pinky_1_{s}'].head
    return sg * d.cross(r).normalized()  # for a hanging hand: toward the thigh
FING = ('thumb', 'index', 'middle', 'ring', 'pinky')
def curl(s, f, angs, n=None):
    n = n or palm_normal(s)
    axis = bdir(PB[f'{f}_1_{s}']).cross(n).normalized()  # one hinge axis for the whole finger (the segments curl in one plane)
    for i, a in enumerate(angs, 1): rotw(PB[f'{f}_{i}_{s}'], axis, math.radians(a))

ARM_OUT = math.radians(float(os.environ.get('TAILA_ARM', 14)))
for s, sg in SIDES.items():
    aim(PB[f'upper_arm_{s}'], Vector((sg * math.sin(ARM_OUT), 0.0, -math.cos(ARM_OUT))))
    aim(PB[f'forearm_{s}'], Vector((sg * math.sin(ARM_OUT * 0.8), -0.10, -1)))
    aim(PB[f'hand_{s}'], Vector((sg * math.sin(ARM_OUT * 0.6), -0.06, -1)))
    n = palm_normal(s); d = bdir(PB[f'hand_{s}']); inward = Vector((-sg, 0, 0))
    inward -= d * inward.dot(d); inward.normalize()
    ang = math.atan2(d.dot(n.cross(inward)), n.dot(inward))
    print(f'PALM {s}: twist needed {math.degrees(ang):.1f} deg (palm normal {tuple(round(x, 2) for x in n)})')
    rotw(PB[f'hand_{s}'], d, ang)
    for f, angs in (('index', (10, 18, 14)), ('middle', (13, 20, 16)), ('ring', (16, 22, 18)), ('pinky', (19, 24, 20)), ('thumb', (4, 9, 10))): curl(s, f, angs)
    # long hair hangs down behind the shoulders
    for root, tdir, ws in ((f'DEF-hair.{s}', (0.02, 0.10, -1), (0.6, 1, 1, 1)), (f'DEF-hair.{s}.004', (0.015, 0.10, -1), (0.6, 1, 1, 1)),
                           (f'DEF-hair.{s}.008', (0.03, 0.02, -1), (0.6, 1, 1, 1)), (f'DEF-hair.{s}.012', (0.03, 0.0, -1), (0.6, 1, 1))):
        pb = PB[root]; k = 0
        while pb:
            aim(pb, Vector((sg * tdir[0], tdir[1], tdir[2])), ws[min(k, len(ws) - 1)])
            pb = pb.children[0] if pb.children else None; k += 1

# ------------------------------------------------------------------ bake: skin the meshes with the pose (normals follow), then pose -> rest
Dm = {pb.name: (pb.matrix @ pb.bone.matrix_local.inverted()).to_3x3() for pb in PB}
for o in meshes:
    me = o.data; gname = {g.index: g.name for g in o.vertex_groups}
    vm = []
    for v in me.vertices:
        acc = Matrix(((0, 0, 0), (0, 0, 0), (0, 0, 0))); tot = 0
        for g in v.groups:
            if gname[g.group] in Dm: acc = acc + Dm[gname[g.group]] * g.weight; tot += g.weight
        vm.append(acc * (1 / tot) if tot > 1e-6 else Matrix.Identity(3))
    nrm = [(vm[l.vertex_index] @ n.vector).normalized() for l, n in zip(me.loops, me.corner_normals)]
    bpy.ops.object.select_all(action='DESELECT'); o.select_set(True); bpy.context.view_layer.objects.active = o
    bpy.ops.object.modifier_apply(modifier='Armature')
    me.normals_split_custom_set([tuple(n) for n in nrm])
bpy.ops.object.select_all(action='DESELECT'); arm.select_set(True); bpy.context.view_layer.objects.active = arm
bpy.ops.object.mode_set(mode='POSE'); bpy.ops.pose.armature_apply(selected=False); bpy.ops.object.mode_set(mode='OBJECT')
for o in meshes:
    md = o.modifiers.new('Armature', 'ARMATURE'); md.object = arm; o.parent = arm
upd()
armish = lambda n: n.startswith(('upper_arm', 'forearm', 'hand', 'shoulder', 'thumb', 'index', 'middle', 'ring', 'pinky'))
ho = bpy.data.objects['Hair']  # hair must never follow the arms: move any arm/shoulder weight to the head bone
hg = ho.vertex_groups['head']; hn = {g.index: g.name for g in ho.vertex_groups}; nmoved = 0
for v in ho.data.vertices:
    mv = [(g.group, g.weight) for g in v.groups if armish(hn[g.group])]
    for gi, w in mv: ho.vertex_groups[gi].remove([v.index])
    if mv: hg.add([v.index], sum(w for _, w in mv), 'ADD'); nmoved += 1
print('HAIR_ARM_WEIGHT moved on', nmoved, 'vertices')
# hair clear of the arms: below the chin everything is gathered behind the shoulder line (y >= 0.10) and inside |x| ~0.12 (soft beyond), faded in between 1.36 and 1.30 so the
# short face-framing locks above the jaw stay as they are; arms and torso then stay visible from the front and the 3/4 views
for v in ho.data.vertices:
    w = min(max((1.36 - v.co.z) / 0.06, 0), 1); w = w * w * (3 - 2 * w)
    if not w: continue
    ax = abs(v.co.x); nx = 0.12 + (ax - 0.12) * 0.25 if ax > 0.12 else ax
    v.co.x = math.copysign(ax + (nx - ax) * w, v.co.x); v.co.y += (max(v.co.y, 0.10) - v.co.y) * w
ho.data.update()
def islands(me):
    bm = bmesh.new(); bm.from_mesh(me); seen = set(); res = []
    for v in bm.verts:
        if v.index in seen: continue
        st, comp = [v], []; seen.add(v.index)
        while st:
            x = st.pop(); comp.append(x.index)
            for e in x.link_edges:
                o = e.other_vert(x)
                if o.index not in seen: seen.add(o.index); st.append(o)
        res.append(comp)
    bm.free(); return res
def prune(o, pred):
    """Delete the connected pieces of o's mesh (cloth and its outline hull are separate pieces) for which pred(centre, size, bbox) is true."""
    bm = bmesh.new(); bm.from_mesh(o.data); bm.verts.ensure_lookup_table(); seen = set(); kill = []
    for v in bm.verts:
        if v.index in seen: continue
        st, comp = [v], []; seen.add(v.index)
        while st:
            x = st.pop(); comp.append(x)
            for e in x.link_edges:
                w = e.other_vert(x)
                if w.index not in seen: seen.add(w.index); st.append(w)
        cs = [c.co for c in comp]; cen = sum(cs, Vector()) / len(cs)
        bb = (min(c.x for c in cs), max(c.x for c in cs), min(c.z for c in cs), max(c.z for c in cs))
        if pred(cen, len(comp), bb): kill += comp
    nv = len(kill); bmesh.ops.delete(bm, geom=kill, context='VERTS'); bm.to_mesh(o.data); bm.free(); o.data.update()
    return nv
# FITTED outfit 1/3: the shoulder capelet, its brooch and the fur collar (all ClothA pieces above z 1.14 except the sleeves' upper stripes, which sit on the arm) are removed together with their outline hulls
is_stripe = lambda cen, n, bb: n <= 20 and 0.06 <= abs(cen.x) <= 0.14 and abs(cen.y) < 0.03 and 1.12 <= cen.z <= 1.2
for o in meshes:
    if o.name.startswith('ClothA'):
        # z >= 1.12 also removes the dark shoulder shard islands (and their hulls) that the old stripe exemption kept
        print('PRUNE', o.name, prune(o, lambda cen, n, bb: cen.z >= 1.12), 'verts')

# FITTED outfit 2/3: sleeves hug the arm. The source has no skin under the sleeves (the Body mesh only holds head, neck, hands and legs), so the
# arm skin radius is an anatomical profile along shoulder-elbow-wrist; every sleeve vertex (cloth, stripes, cuff) is re-centred on the arm bone axis
# and pulled in so the sleeve sits SLEEVE_GAP outside that radius. The outline hulls follow with the same displacement (offset to the matching cloth vertex).
from mathutils.kdtree import KDTree
SLEEVE_GAP, KAPPA, S_WRIST = 0.005, 0.5, 0.445  # S_WRIST: arc length (from the shoulder joint) of the wrist crease; no cloth beyond it
def tab(t, x):
    for (x0, y0), (x1, y1) in zip(t, t[1:]):
        if x <= x1: return y0 + (y1 - y0) * (max(x, x0) - x0) / (x1 - x0)
    return t[-1][1]
def vtab(t, x):  # same for (s, Vector) tables
    for (x0, y0), (x1, y1) in zip(t, t[1:]):
        if x <= x1: return y0 + (y1 - y0) * ((max(x, x0) - x0) / (x1 - x0))
    return t[-1][1]
def island_info(o):
    me = o.data; slot = {}
    for pl in me.polygons:
        for v in pl.vertices: slot[v] = me.materials[pl.material_index].name
    return [(c, slot.get(c[0], '')) for c in islands(me) if c]
HULL = ('FullBlack', 'fb')
for s_, sg in SIDES.items():
    ub, fb, hb = PB[f'upper_arm_{s_}'], PB[f'forearm_{s_}'], PB[f'hand_{s_}']
    poly = [ub.head.copy(), fb.head.copy(), hb.head.copy(), hb.head + (PB[f'middle_1_{s_}'].head - hb.head).normalized() * 0.15]
    segl = [(b - a).length for a, b in zip(poly, poly[1:])]
    SKIN = [(0, 0.034), (segl[0], 0.029), (segl[0] + segl[1], 0.019), (segl[0] + segl[1] + 0.1, 0.019)]  # arm skin radius (m) vs arc length
    def proj(pt):
        best = None; acc = 0
        for a, b, L in zip(poly, poly[1:], segl):
            d = b - a; t = max(0, min(1, (pt - a).dot(d) / (L * L))); q = a + d * t; r = (pt - q).length
            if best is None or r < best[2]: best = (acc + t * L, q, r)
            acc += L
        return best[:2]
    def at(sv):
        acc = 0
        for a, b, L in zip(poly, poly[1:], segl):
            if sv <= acc + L or b is poly[-1]: return a + (b - a) * ((sv - acc) / L)
            acc += L
    o = bpy.data.objects['ClothA']; me = o.data; gn = {g.index: g.name for g in o.vertex_groups}
    armset = (f'upper_arm_{s_}', f'forearm_{s_}', f'hand_{s_}', f'thumb_1_{s_}')
    sleeve = []
    for comp, slot in island_info(o):
        vs = [me.vertices[i] for i in comp]; cen = sum((v.co for v in vs), Vector()) / len(vs)
        if sg * cen.x < 0.02 or not 0.75 < cen.z < 1.25: continue
        if is_stripe(cen, len(comp), None) or sum(1 for v in vs if len(v.groups) and gn[max(v.groups, key=lambda g: g.weight).group] in armset) >= 0.6 * len(vs): sleeve.append((comp, slot))
    main = [c for c, sl in sleeve if sl not in HULL and len(c) >= 60]
    bins = {}
    for comp in main:
        for i in comp:
            sv, q = proj(me.vertices[i].co); bins.setdefault(round(sv / 0.02), []).append(me.vertices[i].co - q)
    centre = sorted((k * 0.02, sum(v, Vector()) / len(v)) for k, v in bins.items())
    R0 = sorted((k * 0.02, sum(((x - sum(v, Vector()) / len(v)).length for x in v)) / len(v)) for k, v in bins.items())
    new = {}; orig = {}
    for comp, slot in sleeve:
        if slot in HULL: continue
        sv_all = [proj(me.vertices[i].co)[0] for i in comp]; smin, smax = min(sv_all), max(sv_all)
        cuff = smin >= S_WRIST - 0.012; dbg = []
        for i, sv in zip(comp, sv_all):
            v = me.vertices[i].co.copy(); sv, q = proj(v); u = v - q - vtab(centre, sv); ru = max(u.length, 1e-6)
            rt = tab(SKIN, sv) + SLEEVE_GAP; nr = max(rt + min((ru - tab(R0, sv)) * KAPPA, 0.008), 0.6 * rt)  # cap: the loose shoulder flaps get flattened onto the sleeve
            if not cuff and smin < 0.2 and sv < smin + 0.04: nr *= 0.7  # the top rim hides inside the torso top / under the hair instead of poking through
            if ru < 0.5 * rt: nr = ru  # the sleeve's top cap sits near the axis: keep it there, a radial push would fling those vertices out as spikes
            sn = (S_WRIST - 0.04 + (sv - smin) / max(smax - smin, 1e-6) * 0.04) if cuff else min(sv, S_WRIST) - smin * max(0, 1 - (sv - smin) / 0.1)  # the top rim is pulled up the axis to the shoulder joint (no gap above the sleeve), fading out over 10 cm; cuff squeezed into a narrow band at the wrist
            new[i] = at(sn) + u / ru * nr; orig[i] = v; dbg.append((ru, nr))
        print('SLEEVE_PART', s_, len(comp), slot, 's %.3f-%.3f' % (smin, smax), 'cuff' if cuff else '', 'r %.3f -> %.3f' % (sum(d[0] for d in dbg) / len(dbg), sum(d[1] for d in dbg) / len(dbg)))
    kd = KDTree(len(orig)); keys = list(orig)
    for k, i in enumerate(keys): kd.insert(orig[i], k)
    kd.balance()
    for comp, slot in sleeve:
        if slot not in HULL: continue
        for i in comp:
            v = me.vertices[i].co.copy(); _, k, _ = kd.find(v); j = keys[k]; new[i] = new[j] + (v - orig[j])
    for i, p in new.items(): me.vertices[i].co = p
    me.update()
    # geometric shoulder blend instead of the capelet's spine skinning (a raised arm stretched the rim into a dark wing): s = arc position from the joint;
    # s >= 0.06 keeps the arm weights, s in [-0.02, 0.06] blends upper_arm -> shoulder (smoothstep); no spine weight anywhere on the sleeve
    ua_g, sh_g = o.vertex_groups[f'upper_arm_{s_}'], o.vertex_groups[f'shoulder_{s_}']
    for i in new:
        sa = proj(new[i])[0]; moved = 0
        for g in list(me.vertices[i].groups):
            if sa >= 0.06 and gn[g.group].startswith(('upper_arm', 'forearm', 'hand', 'thumb', 'index', 'middle', 'ring', 'pinky')) and gn[g.group].endswith('_' + s_): continue
            moved += g.weight; o.vertex_groups[g.group].remove([i])
        if sa >= 0.06:
            if moved: ua_g.add([i], moved, 'ADD')
        else:
            t = 1.0  # shoulder blend dropped: partly shoulder-weighted rim vertices were stretched into a flap; the rim follows the arm fully
            ua_g.add([i], t, 'REPLACE'); sh_g.add([i], 1 - t, 'REPLACE')
    if os.environ.get('TAILA_DEBUG') == 'rim' and s_ == 'L':
        for i in sorted(new, key=lambda i: proj(new[i])[0]):
            if proj(new[i])[0] < 0.12: print('DBG_RIM', i, 'hull' if i not in set(sum((c for c, sl in sleeve if sl not in HULL), [])) else 'cloth', 'sa %.3f' % proj(new[i])[0], 'orig (%.3f %.3f %.3f)' % tuple(orig.get(i, me.vertices[i].co)), 'new (%.3f %.3f %.3f)' % tuple(new[i]), {gn[g.group]: round(g.weight, 2) for g in me.vertices[i].groups})
    # cream stripe bands (mesh ClothA.001, weighted to the forearm): same radial fit, ~2 mm outside the fitted sleeve; the band is thin so its own thickness is kept small
    sb = bpy.data.objects.get('ClothA.001')
    if sb:
        mb = sb.data; idx = [v.index for v in mb.vertices if sg * v.co.x > 0.02]
        rus = sorted((mb.vertices[i].co - proj(mb.vertices[i].co)[1] - vtab(centre, proj(mb.vertices[i].co)[0])).length for i in idx); r0 = rus[len(rus) // 20]
        for i in idx:
            v = mb.vertices[i].co.copy(); sv, q = proj(v); u = v - q - vtab(centre, sv); ru = max(u.length, 1e-6)
            mb.vertices[i].co = at(sv) + u / ru * (tab(SKIN, sv) + SLEEVE_GAP + 0.002 + 0.2 * (ru - r0))
        mb.update(); print('STRIPES', s_, len(idx), 'verts, r0 %.3f' % r0)
    print('SLEEVE', s_, 'islands', len(sleeve), 'verts', len(new), 'R0 mid %.3f -> target %.3f' % (R0[len(R0) // 2][1], tab(SKIN, 0.2) + SLEEVE_GAP))

# FITTED outfit 3/3: the torso layer (the black top is the only chest/waist garment in this model) gets a visible waist: it narrows ~12% toward the belt
cen_t = Vector((0, -0.0175, 0))
def waist(z): t = min(max((z - 1.07) / 0.13, 0), 1); return 1 - 0.12 * (1 - t * t * (3 - 2 * t))
for o in meshes:
    if o.name != 'Circle': continue
    me = o.data
    for comp, slot in island_info(o):
        cs = [me.vertices[i].co for i in comp]; cen = sum(cs, Vector()) / len(cs)
        if abs(cen.x) < 0.12 and min(c.z for c in cs) >= 1.04 and cen.z > 1.04 and max(c.z for c in cs) < 1.36 and len(comp) >= 30:
            for i in comp:
                v = me.vertices[i].co; f = waist(v.z); v.x = cen_t.x + (v.x - cen_t.x) * f; v.y = cen_t.y + (v.y - cen_t.y) * f
    me.update()

# ------------------------------------------------------------------ recolour textures (Kazakh restyle)
def rgb2hsv(c):
    r, g, b = c[:, 0], c[:, 1], c[:, 2]; mx = c.max(1); mn = c.min(1); d = mx - mn
    h = np.zeros_like(mx); m = d > 1e-6
    rm = m & (mx == r); gm = m & (mx == g) & ~rm; bm = m & ~rm & ~gm
    h[rm] = ((g - b)[rm] / d[rm]) % 6; h[gm] = (b - r)[gm] / d[gm] + 2; h[bm] = (r - g)[bm] / d[bm] + 4
    return h / 6, np.where(mx > 1e-6, d / np.maximum(mx, 1e-6), 0), mx
def hsv2rgb(h, s, v):
    i = np.floor(h * 6).astype(int) % 6; f = h * 6 - np.floor(h * 6); p, q, t = v * (1 - s), v * (1 - f * s), v * (1 - (1 - f) * s)
    return np.stack([np.choose(i, [v, q, p, p, t, v]), np.choose(i, [t, v, v, q, p, p]), np.choose(i, [p, p, t, v, v, q])], 1)
sstep = lambda x, a, b: np.clip((x - a) / (b - a), 0, 1) ** 2 * (3 - 2 * np.clip((x - a) / (b - a), 0, 1))
def band(h, lo, hi, soft=0.02): return sstep(h, lo - soft, lo) * (1 - sstep(h, hi, hi + soft))
hx = lambda s: np.array([int(s[i:i + 2], 16) / 255 for i in (1, 3, 5)])
# website palette: GOLD = white trims / ornament curls / hair clip, LBLUE tints the trim shading, RED = the accent-blue jacket (names kept from the earlier red restyle), DKRED = navy ornament ground
GOLD, LBLUE, WHITE, RED, DKRED, NAVY, HAIRC = hx('#ffffff'), hx('#e6eefb'), hx('#f5f8fd'), hx('#3d6fe0'), hx('#1b2230'), hx('#1b2230'), hx('#1a1a24')
def trimc(v): t = np.clip(v / 0.85, 0, 1)[:, None]; return np.clip((LBLUE[None] + (GOLD[None] - LBLUE[None]) * t) * np.clip(v / 0.85, 0.6, 1.1)[:, None], 0, 1)
def lerp(a, b, m): return a * (1 - m[:, None]) + b * m[:, None]
def label(mask):
    """4-connected components of a 2-D bool array -> int array (0 = background), count (numpy only: no scipy in Blender's Python)"""
    H, W = mask.shape; lab = np.zeros(mask.shape, np.int32); flat = lab.ravel(); mf = mask.ravel(); n = 0
    for st in np.flatnonzero(mf):
        if flat[st]: continue
        n += 1; flat[st] = n; stack = [st]
        while stack:
            q = stack.pop(); x = q % W
            for nb in ((q - W) if q >= W else -1, (q + W) if q + W < H * W else -1, q - 1 if x else -1, q + 1 if x < W - 1 else -1):
                if nb >= 0 and mf[nb] and not flat[nb]: flat[nb] = n; stack.append(nb)
    return lab, n
def horns(u, v):
    """Kazakh ram-horn motif (koshkar muiz): per cell a pair of mirrored spiral curls. u in [0,1) along the band (cell = 2 curls), v in [0,1] across it. Returns 1 where the yellow stroke is."""
    fu = (u % 1.0); left = fu < 0.5; cx = np.where(left, 0.25, 0.75)
    dx = (fu - cx) * 2.0 * np.where(left, 1, -1); dy = (v - 0.5) * 2.0   # curl-local coordinates, both curls mirrored, radius 1 = half the band
    d = np.hypot(dx, dy); ph = (np.arctan2(dy, dx) % (2 * np.pi)) / (2 * np.pi)
    turn = (d / 0.5 - ph) % 1.0    # spiral pitch 0.5: two turns fit the curl
    stroke = (np.minimum(turn, 1 - turn) * 0.5 < 0.10) & (d < 1.0) & (d > 0.08)
    return stroke | ((np.abs(dy) < 0.12) & (np.abs(fu - 0.5) < 0.12))   # a short bar joins the pair at the cell centre
def ornament(out, trim, y_up):
    """Repaint the wide trim bands (texture-space masks of the orange trims) as: yellow border, dark-red ground, yellow ram-horn curls.
    Straight bands use their principal axes; the big skirt-hem arc uses polar coordinates around the fitted circle."""
    H, W = trim.shape; yy, xx = np.mgrid[0:H, 0:W]; lab, n = label(trim); paint = np.zeros((H, W), np.int8)  # 1 ground, 2 yellow motif
    for k in range(1, n + 1):
        m = lab == k; area = int(m.sum())
        if area < 400: continue
        px, py = xx[m].astype(float), yy[m].astype(float)
        if px.max() - px.min() > 0.5 * W:   # the hem arc: fit the outer edge to a circle (rows grow upward in y_up; the hem is the lower arc)
            cols = np.unique(px.astype(int)); ey = np.array([py[px == c].min() for c in cols]); ex = cols.astype(float)
            A = np.stack([ex, ey, np.ones_like(ex)], 1); sol = np.linalg.lstsq(A, -(ex ** 2 + ey ** 2), rcond=None)[0]; cx_, cy_ = -sol[0] / 2, -sol[1] / 2
            r = np.hypot(px - cx_, py - cy_); th = np.arctan2(py - cy_, px - cx_); nb = 360; bi = ((th + np.pi) / (2 * np.pi) * nb).astype(int) % nb
            lo = np.full(nb, 1e9); hi = np.full(nb, -1e9); np.minimum.at(lo, bi, r); np.maximum.at(hi, bi, r)
            wid = np.maximum(hi - lo, 1.0); v = (r - lo[bi]) / wid[bi]; per = 2.0 * np.median(wid[wid > 4]) ; u = th * np.median(r) / per
            ok = wid[bi] >= 14
        else:
            mu = np.array([px.mean(), py.mean()]); P = np.stack([px - mu[0], py - mu[1]], 1); w_, V = np.linalg.eigh(np.cov(P.T)); e1, e2 = V[:, 1], V[:, 0]
            a_, b_ = P @ e1, P @ e2; L = a_.max() - a_.min(); Wd = b_.max() - b_.min()
            if Wd < 14 or L < 2.0 * Wd or area < 0.65 * L * Wd: continue   # thin, short or bent pieces stay plain yellow
            v = (b_ - b_.min()) / Wd; u = a_ / (2.0 * Wd); ok = np.ones_like(v, bool)
        ed = np.minimum(v, 1 - v) * (hi - lo)[bi] if px.max() - px.min() > 0.5 * W else np.minimum(v, 1 - v) * Wd   # distance to the band edge in px
        vi = (v - 0.15) / 0.7   # the curls live in the middle 70% of the band, the rim stays plain yellow
        mot = horns(u, np.clip(vi, 0, 1)) & (vi > 0) & (vi < 1)
        sel = ok & (ed > 2.5)
        paint[py[sel].astype(int), px[sel].astype(int)] = np.where(mot[sel], 2, 1)
    out = out.copy(); out[paint == 1] = DKRED; out[paint == 2] = GOLD
    return out
def outfit(c, trim_paint=False, ydim=None, light_trim=False, cloth=None):
    """jacket restyle: navy / grey-blue cloth -> red, orange trims, light-blue and light-neutral stripes -> yellow; baked shading (v) is kept"""
    h, s, v = rgb2hsv(c)
    orange = band(h, 0.02, 0.13) * sstep(s, 0.25, 0.45) * sstep(v, 0.2, 0.35)
    lblue = band(h, 0.48, 0.64) * sstep(s, 0.06, 0.16) * sstep(v, 0.5, 0.62)   # light stripes: bright; the cloth itself is dark
    lneut = (1 - sstep(s, 0.12, 0.3)) * sstep(v, 0.5, 0.62)                    # light grey / white pieces (cuff stripes, belt loops, clasp)
    navy = band(h, 0.55, 0.72) * (1 - sstep(v, 0.42, 0.55)) * sstep(s, 0.15, 0.3)
    greyblue = band(h, 0.5, 0.72) * sstep(s, 0.05, 0.12) * (1 - sstep(s, 0.3, 0.4)) * sstep(v, 0.12, 0.2) * (1 - sstep(v, 0.5, 0.6))
    out = c.copy()
    red = np.clip((RED if cloth is None else cloth)[None] * np.clip(v / 0.22, 0.65 if cloth is None else 0.8, 1.1 if cloth is None else 1.5)[:, None], 0, 1)
    out = lerp(out, red, np.maximum(navy, greyblue))
    out = lerp(out, trimc(v), np.maximum(np.maximum(orange, lblue), lneut))
    if trim_paint:
        W_ = ydim[0]; H_ = ydim[1]; im = out.reshape(H_, W_, 3); im[:] = ornament(im, ((orange > 0.6) | ((lblue > 0.6) | (lneut > 0.6)) & light_trim).reshape(H_, W_), None)  # light_trim: the sleeve cuff stripes are only ~3 cm high in 3D, they stay plain yellow
    return out
def hairc(c):
    h, s, v = rgb2hsv(c)
    clip = band(h, 0.48, 0.70) * sstep(s, 0.1, 0.2)
    dark = np.clip(HAIRC[None] * (0.5 + 1.1 * v)[:, None], 0, 1)
    return lerp(dark, trimc(v), clip)
def eyec(c):
    """iris amber -> site-accent blue (hue only, the gradient and the dark rim stay); highlights, pupil (blue-grey), whites and lashes are outside the hue band and stay"""
    h, s, v = rgb2hsv(c)
    m = band(h, 0.0, 0.17, 0.015) * sstep(s, 0.25, 0.4)
    nh = 0.60 + (np.clip(h, 0.02, 0.14) - 0.02) / 0.12 * 0.03
    ns = np.clip(s * 0.8, 0, 1)
    return lerp(c, hsv2rgb(nh, ns, v * 0.92), m)
TEX = {}
def shirt_c(vv):
    """shirt colour from its baked shade: the same dark / mid / light colours as the gloves (10th / 50th / 90th percentile), piecewise linear"""
    t = np.clip((vv - 0.07) / 0.15, 0, 1)[:, None]; d, m_, l = (np.array([(g := float(np.array(x) @ [0.2126, 0.7152, 0.0722])) + (x[i] - g) * 0.3 + (0.01 if i == 2 else 0) for i in range(3)])[None] for x in GLOVE)  # glove luminance range, chroma cut to 30% so the shirt reads white-grey, not skin
    return np.clip(np.where(t < 0.5, d + (m_ - d) * (t / 0.5), m_ + (l - m_) * ((t - 0.5) / 0.5)), 0, 1)
def circle(c, y, h):
    w = c.shape[0] // h; xx = np.tile(np.arange(w), h)
    out = outfit(c, True, (w, h), True)
    hh, ss, vv = rgb2hsv(c); m = (y > 0.66 * h) & (ss < 0.12) & (vv < 0.3) & (xx > 0.2 * w) & (xx < 0.8 * w)  # top of the atlas: torso front/back panels + collar (neutral dark grey) -> white shirt; the outer strips there are the belt
    belt = (y > 0.66 * h) & (ss < 0.12) & (vv < 0.3) & ~m   # the belt straps: dark red-brown
    out = lerp(out, np.clip(NAVY[None] * np.clip(vv / 0.12, 0.8, 1.6)[:, None], 0, 1), belt.astype(float))
    return lerp(out, shirt_c(vv), m.astype(float))  # shirt = the gloves' tone range
def tex(name, fn):
    img = bpy.data.images[name]
    if fn:
        cs = img.colorspace_settings.name; img.colorspace_settings.name = 'Non-Color'  # raw values: no colour-space round trip
        w, h = img.size; px = np.empty(w * h * 4, np.float32); img.pixels.foreach_get(px); a = px.reshape(-1, 4)
        a[:, :3] = fn(a[:, :3], np.repeat(np.arange(h), w), h) if fn is circle else fn(a[:, :3]); img.pixels.foreach_set(a.ravel()); img.update()
        if TEX_SIZE < w: img.scale(TEX_SIZE, TEX_SIZE)
        img.file_format = 'JPEG'; p = os.path.join(TMP, name + '.jpg'); img.filepath_raw = p
        sc = bpy.context.scene; sc.render.image_settings.file_format = 'JPEG'; sc.render.image_settings.quality = 88
        img.save_render(p, scene=sc)
        img.colorspace_settings.name = cs
        new = bpy.data.images.load(p); new.name = name + '_kz'; new.colorspace_settings.name = 'sRGB'; new.pack(); img = new
    elif TEX_SIZE < img.size[0]: img.scale(TEX_SIZE, TEX_SIZE)
    TEX[name] = img; return img
tex('Hair_Mix.014_1024', hairc)
def uv_mask(size, objs, face_ok):
    """UV-space mask (rows from the bottom, like Blender images) of the faces for which face_ok(object, polygon) is true"""
    m = np.zeros((size, size), bool)
    for o in objs:
        me = o.data; uv = me.uv_layers[0].data
        for pl in me.polygons:
            if not face_ok(o, pl): continue
            pts = np.array([uv[l].uv[:] for l in pl.loop_indices]) * size
            for k in range(1, len(pts) - 1):
                a, b, c_ = pts[0], pts[k], pts[k + 1]; x0, x1 = int(min(a[0], b[0], c_[0])), int(max(a[0], b[0], c_[0])) + 1; y0, y1 = int(min(a[1], b[1], c_[1])), int(max(a[1], b[1], c_[1])) + 1
                gx, gy = np.meshgrid(np.arange(x0, x1) + 0.5, np.arange(y0, y1) + 0.5); d = (b[1] - c_[1]) * (a[0] - c_[0]) + (c_[0] - b[0]) * (a[1] - c_[1])
                if abs(d) < 1e-9: continue
                l1 = ((b[1] - c_[1]) * (gx - c_[0]) + (c_[0] - b[0]) * (gy - c_[1])) / d; l2 = ((c_[1] - a[1]) * (gx - c_[0]) + (a[0] - c_[0]) * (gy - c_[1])) / d
                ins = (l1 >= -0.05) & (l2 >= -0.05) & (1 - l1 - l2 >= -0.05); m[np.clip(y0, 0, size):np.clip(y1, 0, size), np.clip(x0, 0, size):np.clip(x1, 0, size)] |= ins[:max(0, min(y1, size) - y0), :max(0, min(x1, size) - x0)]
    return m
def boot_mask(size):  # the boot faces (ClothC* faces below z 0.22): the boots must not follow the jacket colour
    return uv_mask(size, [o for o in meshes if o.name.startswith('ClothC')], lambda o, pl: max(o.data.vertices[i].co.z for i in pl.vertices) <= 0.22)
def glove_palette():
    """colours of the gloves (hands) as exported: dark / mid / light = mean colour of the pixels around the 10th / 50th / 90th luminance percentile of the hand faces' texels"""
    bo = bpy.data.objects['Body']; gn = {g.index: g.name for g in bo.vertex_groups}; hand = ('hand', 'thumb', 'index', 'middle', 'ring', 'pinky')
    dom = lambda v: gn[max(v.groups, key=lambda g: g.weight).group] if len(v.groups) else ''
    m = uv_mask(1024, [bo], lambda o, pl: bo.data.materials[pl.material_index].name.startswith('Body') and all(dom(bo.data.vertices[i]).startswith(hand) for i in pl.vertices))
    img = bpy.data.images['Body_Mix.012_1024']; cs = img.colorspace_settings.name; img.colorspace_settings.name = 'Non-Color'
    w, h = img.size; px = np.empty(w * h * 4, np.float32); img.pixels.foreach_get(px); img.colorspace_settings.name = cs
    c = px.reshape(h, w, 4)[..., :3][m]; lum = c @ np.array([0.2126, 0.7152, 0.0722]); c = c[lum > 0.7]; lum = lum[lum > 0.7]  # the hand texture is bimodal (brown palm shadow vs pale glove tone): the pale mode is what reads as the glove
    o = np.argsort(lum); n = len(o); res = []
    for q in (0.10, 0.50, 0.90):
        i = int(q * (n - 1)); sel = c[o[max(0, i - n // 50): i + n // 50 + 1]]; res.append(sel.mean(0))
    print('GLOVE_PALETTE px', n, ' '.join('#%02x%02x%02x' % tuple(int(round(x * 255)) for x in col) for col in res))
    return res
GLOVE = glove_palette()
BOOTS = boot_mask(1024); print('BOOT_MASK px', int(BOOTS.sum()))
tex('ClothA_Mix.014_1024', lambda c: outfit(c, True, (1024, 1024)))
tex('Weapon_Mix.014_1024', lambda c: np.where(BOOTS.ravel()[:, None], outfit(c, True, (1024, 1024), False, NAVY), outfit(c, True, (1024, 1024))))
tex('Circle_Mix.014_1024', circle)
tex('Eye', eyec)
for n in ('Body_Mix.010_1024', 'Body_Mix.012_1024'): tex(n, None)

# ------------------------------------------------------------------ materials
def lin(c): return tuple((x / 12.92 if x <= 0.04045 else ((x + 0.055) / 1.055) ** 2.4) for x in c)
def mk(name, image=None, color=None, cull=False):
    """Unlit material (exported as KHR_materials_unlit via the exporter's 'light path trick': Mix(Is Camera Ray) -> Emission): the source colour is baked into the texture."""
    m = bpy.data.materials.new(name + '_n'); m.use_nodes = True
    nt = m.node_tree; nt.nodes.clear()
    out = nt.nodes.new('ShaderNodeOutputMaterial'); mix = nt.nodes.new('ShaderNodeMixShader'); em = nt.nodes.new('ShaderNodeEmission')
    lp = nt.nodes.new('ShaderNodeLightPath'); tr = nt.nodes.new('ShaderNodeBsdfTransparent')
    nt.links.new(lp.outputs['Is Camera Ray'], mix.inputs[0]); nt.links.new(tr.outputs[0], mix.inputs[1]); nt.links.new(em.outputs[0], mix.inputs[2]); nt.links.new(mix.outputs[0], out.inputs['Surface'])
    if image:
        t = nt.nodes.new('ShaderNodeTexImage'); t.image = image; nt.links.new(t.outputs['Color'], em.inputs['Color'])
    else: em.inputs['Color'].default_value = (*lin(color), 1)
    m.use_backface_culling = cull
    return m
OUTLINE = (0.02, 0.02, 0.025)
MATS = {}
def build_mats():
    for old in bpy.data.materials:
        n = old.name; base = n.split('.')[0] if n.startswith(('ClothA.', 'ClothCAndW.')) else n
        img = next((nd.image for nd in old.node_tree.nodes if nd.type == 'TEX_IMAGE' and nd.image), None) if old.use_nodes else None
        if n in ('FullBlack', 'fb'): m = mk(n, color=OUTLINE, cull=True)      # inverted hull: only back faces show, solid near-black
        elif n == 'EyesFullBlack': m = mk(n, color=OUTLINE)                   # lashes / brows
        elif n in ('EyesHL', 'EyesInvL'): m = mk(n, color=(1, 1, 1), cull=(n == 'EyesInvL'))
        elif img: m = mk(n, image=TEX[img.name.removesuffix('_kz')])
        else: raise SystemExit('unmapped material ' + n)
        MATS[n] = m
build_mats()
for o in meshes:
    for sl in o.material_slots: sl.material = MATS[sl.material.name]
bpy.data.orphans_purge(do_recursive=True)

# ------------------------------------------------------------------ measurements
def world_verts(o): return [(v.co.copy(), v) for v in o.data.vertices]
def dom_bone(o, v):
    gn = {g.index: g.name for g in o.vertex_groups}
    return gn[max(v.groups, key=lambda g: g.weight).group] if len(v.groups) else ''
head_obj = bpy.data.objects['Body']; hair_obj = bpy.data.objects['Hair']
face_slot = next(i for i, sl in enumerate(head_obj.material_slots) if sl.material.name == 'Face_n')
fv = set(); [fv.update(p.vertices) for p in head_obj.data.polygons if p.material_index == face_slot]
face = [head_obj.data.vertices[i].co.copy() for i in fv]
# takiya geometry reference: crown of the head (hair surface)
crown = [v.co.copy() for v in hair_obj.data.vertices if v.co.z > 1.45 and abs(v.co.x) < 0.07 and v.co.y < 0.12]
ztop = max(c.z for c in crown); top = [c for c in crown if c.z > ztop - 0.012]; ztop = sum(c.z for c in top) / len(top)
yc = sum(c.y for c in top) / len(top); xc = sum(c.x for c in top) / len(top)
hx_ = max(abs(c.x) for c in face if c.z > 1.36)
print('CROWN top z=%.3f centre x=%.3f y=%.3f, head half width %.3f' % (ztop, xc, yc, hx_))

# face width at cheek level (band between eye bottom and mouth), nose tip
cheek = [c for c in face if 1.375 < c.z < 1.405 and c.y < 0.02]
face_w = max(c.x for c in cheek) - min(c.x for c in cheek)
nose_c = [c for c in face if abs(c.x) < 0.012 and 1.372 < c.z < 1.415 and c.y < 0.0]
nose = min(nose_c, key=lambda c: c.y)
print('FACE_PROFILE (z: front y at |x|<0.012):', ' '.join('%.2f:%.3f' % (z / 100, min([c.y for c in face if abs(c.x) < 0.012 and abs(c.z - z / 100) < 0.005] or [9])) for z in range(130, 150, 2)))
print('FACEWIDTH %.4f NOSE_TIP (blender) %s' % (face_w, tuple(round(x, 4) for x in nose)))

# ------------------------------------------------------------------ takiya
def build_takiya():
    R, Hh, z0 = 0.072, 0.042, ztop - 0.030
    bmc = {}
    def lathe(name, prof, n=40, flip=False):
        bm = bmesh.new(); rings = []
        for r, z in prof:
            rings.append([bm.verts.new((xc, yc + 0.0, z))] if r == 0 else [bm.verts.new((xc + r * math.cos(2 * math.pi * k / n), yc + r * math.sin(2 * math.pi * k / n) * 1.04, z)) for k in range(n)])
        for a, c in zip(rings, rings[1:]):
            for k in range(max(len(a), len(c))):
                k2 = (k + 1) % n
                bm.faces.new([a[0], c[k], c[k2]] if len(a) == 1 else [a[k], c[k], c[k2], a[k2]] if len(c) > 1 else [a[k], c[0], a[k2]])
        bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
        for f in bm.faces: f.smooth = True
        me = bpy.data.meshes.new(name); bm.to_mesh(me); bm.free(); return me
    dome = [(0, z0)] + [(R * 0.985, z0)] + [(R * 0.985, z0 + 0.011)] + [(R * math.cos(math.radians(a)), z0 + 0.011 + Hh * math.sin(math.radians(a))) for a in (8, 20, 33, 46, 58, 70, 80, 88)] + [(0, z0 + 0.011 + Hh)]
    band = [(R * 1.012, z0 - 0.002), (R * 1.022, z0 + 0.0045), (R * 1.012, z0 + 0.0115)]
    me_d = lathe('takiya_dome', dome)
    me_b = lathe('takiya_band', [(R * 0.99, z0 - 0.002)] + band + [(R * 0.99, z0 + 0.0115)])
    # finial: gold bead on a short stem
    bm = bmesh.new(); bmesh.ops.create_uvsphere(bm, u_segments=16, v_segments=10, radius=0.0075)
    bmesh.ops.translate(bm, vec=(xc, yc, z0 + 0.011 + Hh + 0.0045), verts=bm.verts)
    me_f = bpy.data.meshes.new('takiya_bead'); bm.to_mesh(me_f); bm.free()
    for p in me_f.polygons: p.use_smooth = True
    for nm, me, m in (('Takiya', me_d, mk('takiya', color=NAVY)), ('TakiyaBand', me_b, mk('takiya_gold', color=RED)), ('TakiyaBead', me_f, mk('takiya_gold2', color=GOLD))):
        me.materials.append(m); o = bpy.data.objects.new(nm, me); bpy.context.scene.collection.objects.link(o)
        g = o.vertex_groups.new(name='head'); g.add(list(range(len(me.vertices))), 1.0, 'REPLACE')
        md = o.modifiers.new('Armature', 'ARMATURE'); md.object = arm; o.parent = arm; meshes.append(o)
build_takiya()

# ------------------------------------------------------------------ keep-out tables
ARMSET = ('upper_arm', 'forearm', 'hand', 'thumb', 'index', 'middle', 'ring', 'pinky', 'DEF-hair', 'DEF-thigh', 'DEF-shin', 'DEF-foot', 'DEF-toe')
tp = []
for o in meshes:
    if o.name in ('Hair',) or o.name.startswith('Takiya'): continue
    for v in o.data.vertices:
        if not len(v.groups): continue
        if dom_bone(o, v).startswith(ARMSET): continue
        tp.append(v.co.copy())
zs = [0.80, 0.86, 0.92, 0.98, 1.04, 1.10, 1.15, 1.20, 1.24, 1.27, 1.29, 1.305, 1.32, 1.335]
rows = []
for z in zs:
    sl = [p for p in tp if abs(p.z - z) < 0.012]
    rows.append([z, round(max(max(p.x for p in sl), -min(p.x for p in sl)), 3), round(-min(p.y for p in sl), 3), round(max(p.y for p in sl), 3)])
cy_chest = [(r[2] - r[3]) / 2 for r in rows if 1.1 <= r[0] <= 1.27]
print('CHEST_CENTRE_Y offset (blender y of centre of front/back) %.4f' % (-sum(cy_chest) / len(cy_chest)))
print('TORSO = [' + ', '.join('[%.3f, %.3f, %.3f]' % (r[0], r[1], r[2]) for r in rows) + ']   # rows [y, halfWidth, front]; back depths: ' + str([r[3] for r in rows]))
hv = [c for c in face if True] + [v.co.copy() for v in hair_obj.data.vertices if v.co.z > 1.33 and v.co.y < 0.06]
zmin, zmax = min(c.z for c in hv), max(c.z for c in hv); cyh = (zmin + zmax) / 2
H_rx = max(abs(c.x) for c in hv if abs(c.z - cyh) < 0.05)
H_rz = -min(c.y for c in hv if abs(c.x) < 0.06)
print('HEAD = { cy: %.3f, rx: %.3f, ry: %.3f, rz: %.3f }' % (cyh, H_rx, (zmax - zmin) / 2, H_rz))

if os.environ.get('TAILA_DEBUG'):  # list the mesh islands around the shoulders (z 1.15-1.40, |x| 0.08-0.30): object, material, size, bbox, dominant bones
    for o in meshes:
        me = o.data; gn = {g.index: g.name for g in o.vertex_groups}; slot = {}
        for pl in me.polygons:
            for v in pl.vertices: slot[v] = me.materials[pl.material_index].name if me.materials else ''
        for comp in islands(me):
            ins = [i for i in comp if 1.15 <= me.vertices[i].co.z <= 1.40 and 0.08 <= abs(me.vertices[i].co.x) <= 0.30]
            if os.environ['TAILA_DEBUG'] == 'arm': ins = [i for i in comp if sum(g.weight for g in me.vertices[i].groups if gn[g.group].startswith(('upper_arm', 'shoulder'))) > 0.3]  # TAILA_DEBUG=arm: islands skinned to the shoulder/upper arm
            if not ins: continue
            cs = [me.vertices[i].co for i in comp]; wt = {}
            for i in comp:
                for g in me.vertices[i].groups: wt[gn[g.group]] = wt.get(gn[g.group], 0) + g.weight
            top = sorted(wt.items(), key=lambda kv: -kv[1])[:3]; tw = sum(wt.values()) or 1
            print('DBG_ISLAND %s mat=%s n=%d in_region=%d bbox x[%.2f,%.2f] y[%.2f,%.2f] z[%.2f,%.2f] bones=%s' % (o.name, slot.get(comp[0], ''), len(comp), len(ins),
                min(c.x for c in cs), max(c.x for c in cs), min(c.y for c in cs), max(c.y for c in cs), min(c.z for c in cs), max(c.z for c in cs), [(k, round(w / tw, 2)) for k, w in top]))

if os.environ.get('TAILA_DEBUG') == 'hair':  # hair vertices in front of the shoulder joints' coronal plane and below the chin: dominant bone histogram
    yj = PB['upper_arm_L'].head.y; print('DBG_HAIR shoulder y %.3f z %.3f' % (yj, PB['upper_arm_L'].head.z)); o = bpy.data.objects['Hair']; gn = {g.index: g.name for g in o.vertex_groups}; hist = {}
    for v in o.data.vertices:
        if v.co.y < yj + 0.01 and v.co.z < 1.33 and len(v.groups):
            k = gn[max(v.groups, key=lambda g: g.weight).group]; h = hist.setdefault(k, [0, 9, -9, 9, -9, 9, -9]); h[0] += 1; h[1:] = [min(h[1], v.co.x), max(h[2], v.co.x), min(h[3], v.co.y), max(h[4], v.co.y), min(h[5], v.co.z), max(h[6], v.co.z)]
    for k, h in sorted(hist.items()): print('DBG_HAIR', k, h[0], 'x[%.2f,%.2f] y[%.2f,%.2f] z[%.2f,%.2f]' % tuple(h[1:]))

# ------------------------------------------------------------------ extras + export
fw = round(face_w, 4)
nose_g = [round(nose.x, 5), round(nose.z, 5), round(-nose.y, 5)]
for target in (PB['head'], adata.bones['head']): target['faceWidth'] = fw; target['nose'] = nose_g
for o in bpy.data.objects: o.select_set(False)
os.makedirs(os.path.dirname(OUT), exist_ok=True)
bpy.ops.export_scene.gltf(filepath=OUT, export_format='GLB', export_skins=True, export_extras=True, export_yup=True, export_apply=False,
                          export_animations=False, export_image_format='JPEG', export_jpeg_quality=88, export_all_influences=False)
tris = sum(len(p.vertices) - 2 for o in meshes for p in o.data.polygons)
print('TAILA_OK', os.path.getsize(OUT), tris)

# ------------------------------------------------------------------ previews
if PREVIEW:
    sc = bpy.context.scene; os.makedirs(PREVIEW, exist_ok=True)
    for n in filter(None, os.environ.get('TAILA_HIDE', '').split(',')): bpy.data.objects[n].hide_render = True  # debug: render without these objects
    sc.render.engine = 'BLENDER_EEVEE'; sc.view_settings.view_transform = 'Standard'; sc.render.image_settings.file_format = 'PNG'
    sc.render.resolution_x = sc.render.resolution_y = 1024
    sc.world = bpy.data.worlds.new('w'); sc.world.use_nodes = True
    bg = sc.world.node_tree.nodes['Background']; bg.inputs[0].default_value = (1, 1, 1, 1); bg.inputs[1].default_value = 0.55  # ~ the app's lights: hemisphere 1.6 + directional 1.8 (three.js, /pi)
    sun = bpy.data.objects.new('sun', bpy.data.lights.new('sun', 'SUN')); sun.data.energy = 0.6; sun.rotation_euler = (math.radians(50), 0, math.radians(-25)); sc.collection.objects.link(sun)
    def shot(loc, target, lens, path):
        cam = bpy.data.objects.new('cam', bpy.data.cameras.new('cam')); cam.data.lens = lens; cam.location = loc; sc.collection.objects.link(cam)
        cam.rotation_euler = (Vector(target) - Vector(loc)).to_track_quat('-Z', 'Y').to_euler(); sc.camera = cam
        sc.render.filepath = os.path.join(PREVIEW, path); bpy.ops.render.render(write_still=True)
    def views(tag, tgt=(0, 0, 1.0), dist=3.2, lens=50):
        t = Vector(tgt)
        shot(t + Vector((0, -dist, 0.1)), t, lens, f'{tag}-front.png')
        shot(t + Vector((-dist * 0.62, -dist * 0.78, 0.15)), t, lens, f'{tag}-34.png')
    views('rest', (0, 0, 0.8), 3.6)
    shot((0, -0.9, 1.45), (0, 0, 1.43), 85, 'rest-face.png')
    shot((-0.55, -0.7, 1.5), (0, 0, 1.43), 85, 'rest-face34.png')
    shot((3.0, 0, 1.0), (0, 0, 1.0), 50, 'rest-side.png')
    shot((0, 3.0, 1.0), (0, 0, 1.0), 50, 'rest-back.png')
    shot((0.5, -0.6, 1.05), (0.19, 0.02, 1.0), 85, 'rest-cuff.png'); shot((0, -0.9, 0.92), (0, 0, 0.88), 70, 'rest-hem.png'); shot((0.35, -0.8, 1.1), (0.05, 0, 1.0), 70, 'rest-belt.png')  # ornament / belt close-ups
    if os.environ.get('TAILA_DEBUG'): shot((0, -1.5, 1.2), (0, 0, 1.2), 60, 'dbg-rest-upper-front.png'); shot((-1.2, -1.0, 1.2), (0, 0, 1.2), 60, 'dbg-rest-upper-34.png')
    if os.environ.get('TAILA_DEBUG'): shot((0.1, -0.8, 1.55), (0.15, -0.1, 1.28), 70, 'dbg-rest-shoulderL-front.png'); shot((0.9, 0.5, 1.5), (0.1, 0.0, 1.25), 70, 'dbg-rest-shoulderL-side.png')
    # pose test: right elbow bent ~100 deg with a full fist in front of the chest; left arm raised forward ~80 deg, fingers spread
    X = Vector((1, 0, 0)); Zv = Vector((0, 0, 1))
    rotw(PB['upper_arm_R'], X, math.radians(-30)); rotw(PB['upper_arm_R'], Zv, math.radians(-28))
    rotw(PB['forearm_R'], X, math.radians(-100))
    n = palm_normal('R')
    for f, angs in (('index', (88, 105, 75)), ('middle', (90, 108, 75)), ('ring', (92, 108, 75)), ('pinky', (92, 108, 75))): curl('R', f, angs, n)
    curl('R', 'thumb', (30, 50, 40), n)
    rotw(PB['upper_arm_L'], X, math.radians(-80))
    nL = palm_normal('L')
    for f, a in (('thumb', 25), ('index', 14), ('middle', 3), ('ring', -8), ('pinky', -20)): rotw(PB[f'{f}_1_L'], nL, math.radians(a * SIDES['L']))
    upd()
    views('pose', (0, -0.1, 1.05), 2.6)
    shot((0, -1.6, 1.4), (0, -0.2, 1.1), 50, 'pose-front-close.png')
    for s in 'RL':
        hc = (PB[f'hand_{s}'].head + PB[f'middle_3_{s}'].tail) / 2
        nn = palm_normal(s)
        shot(hc + nn * 0.3 + Vector((0, 0, 0.05)), hc, 70, f'pose-hand{s}-palm.png')
        shot(hc - nn * 0.3 + Vector((0, 0, 0.05)), hc, 70, f'pose-hand{s}-back.png')
        shot(hc + Vector((0.3 * SIDES[s], -0.1, 0.2)), hc, 70, f'pose-hand{s}-side.png')
    shot((-0.9, -0.9, 1.2), (-0.1, -0.15, 1.1), 50, 'pose-arm-R.png')
    if os.environ.get('TAILA_DEBUG'):
        shot((0.1, -0.8, 1.55), (0.15, -0.1, 1.28), 70, 'dbg-shoulderL-front.png'); shot((0.35, 0.7, 1.7), (0.15, -0.1, 1.28), 70, 'dbg-shoulderL-back.png'); shot((1.0, -0.6, 1.7), (0.1, -0.1, 1.25), 70, 'dbg-shoulderL-top.png')
    # two-handed sign at chin level, seen from the front: do the sleeves still leave the face and hands visible?
    for pb in PB: pb.matrix_basis = Matrix.Identity(4)
    upd()
    for s_, sg in SIDES.items():
        rotw(PB[f'upper_arm_{s_}'], X, math.radians(-50)); rotw(PB[f'upper_arm_{s_}'], Zv, math.radians(-sg * 30))
        rotw(PB[f'forearm_{s_}'], X, math.radians(-95))
        n_ = palm_normal(s_)
        for f, angs in (('index', (20, 25, 20)), ('middle', (25, 30, 20)), ('ring', (30, 35, 20)), ('pinky', (35, 35, 20))): curl(s_, f, angs, n_)
    upd()
    shot((0, -1.5, 1.3), (0, 0, 1.3), 50, 'pose-twohand-front.png')
    shot((0, -0.8, 1.3), (0, 0, 1.3), 50, 'pose-twohand-close.png')
    shot((-0.9, -1.0, 1.3), (0, 0, 1.3), 50, 'pose-twohand-34.png')
