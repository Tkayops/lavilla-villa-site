"""Rebuild the LAVILLA scroll scene in Blender from render/manifest.json and save render/lavilla.blend.

    blender -b --python render/build_scene.py -- [--frames N] [--res 1920x1080] [--samples 64]

The manifest is exported by the site (exportManifest() in index.html): villa boxes per teardown
layer, glTF instances (Poly Haven furniture / plants), lights, and per-frame camera, layer offsets,
door and time of day. Three.js is Y-up, Blender Z-up: (x, y, z) -> (x, -z, y).
"""
import bpy, bmesh, json, math, os, sys
from mathutils import Matrix, Vector

HERE = os.path.dirname(os.path.abspath(__file__))
SITE = os.path.dirname(HERE)
argv = sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else []
def arg(name, default):
    return argv[argv.index(name) + 1] if name in argv else default

man = json.load(open(os.path.join(HERE, 'manifest.json')))
FRAMES = int(arg('--frames', man['frames']))
RES = [int(v) for v in arg('--res', '1920x1080').split('x')]
SAMPLES = int(arg('--samples', 64))
SHOT = arg('--shot', 'story')                     # story | build | orbit | daynight | stills
DEFAULT_FRAMES = {'story': man['frames'], 'build': 240, 'orbit': 120, 'daynight': 120, 'stills': 9, 'pool': 120, 'masterplan': 120}
FRAMES = int(arg('--frames', DEFAULT_FRAMES[SHOT]))

C = Matrix(((1, 0, 0, 0), (0, 0, -1, 0), (0, 1, 0, 0), (0, 0, 0, 1)))   # three -> blender
def v3(x, y, z): return Vector((x, -z, y))

# ---------------------------------------------------------------- reset
bpy.ops.wm.read_factory_settings(use_empty=True)
scene = bpy.context.scene
scene.frame_start, scene.frame_end = 1, FRAMES
scene.render.fps = 24

# ---------------------------------------------------------------- materials
PBR = os.path.join(SITE, 'assets', 'pbr')
def img(path, non_color=False):
    im = bpy.data.images.load(path, check_existing=True)
    if non_color: im.colorspace_settings.name = 'Non-Color'
    return im

def new_mat(name):
    m = bpy.data.materials.new(name); m.use_nodes = True
    nt = m.node_tree; bsdf = nt.nodes.get('Principled BSDF')
    return m, nt, bsdf

def pbr_mat(name, tex, per_metre=1.0, rot=0.0, tint=None, bump=.15):
    """World-space box-projected PBR (the site uses metre UVs; boxes here have none)."""
    m, nt, bsdf = new_mat(name); N, L = nt.nodes, nt.links
    geo = N.new('ShaderNodeNewGeometry')
    mp = N.new('ShaderNodeMapping'); mp.inputs['Scale'].default_value = (per_metre,) * 3
    mp.inputs['Rotation'].default_value = (0, 0, rot)
    L.new(geo.outputs['Position'], mp.inputs['Vector'])
    def tx(kind, nc):
        t = N.new('ShaderNodeTexImage'); t.image = img(os.path.join(PBR, f'{tex}_{kind}.jpg'), nc)
        t.projection = 'BOX'; t.projection_blend = .25; L.new(mp.outputs['Vector'], t.inputs['Vector']); return t
    d, r = tx('diff', False), tx('rough', True)
    col = d.outputs['Color']
    if tint:
        mix = N.new('ShaderNodeMix'); mix.data_type = 'RGBA'; mix.blend_type = 'MULTIPLY'; mix.inputs['Factor'].default_value = 1
        mix.inputs[7].default_value = (*hex_rgb(tint), 1); L.new(col, mix.inputs[6]); col = mix.outputs[2]
    L.new(col, bsdf.inputs['Base Color']); L.new(r.outputs['Color'], bsdf.inputs['Roughness'])
    bp = N.new('ShaderNodeBump'); bp.inputs['Strength'].default_value = bump
    L.new(d.outputs['Color'], bp.inputs['Height']); L.new(bp.outputs['Normal'], bsdf.inputs['Normal'])
    return m

def hex_rgb(h):
    h = h.lstrip('#'); c = [int(h[i:i + 2], 16) / 255 for i in (0, 2, 4)]
    return [x / 12.92 if x <= .04045 else ((x + .055) / 1.055) ** 2.4 for x in c]   # sRGB -> linear

def flat(name, color, rough=.6, metal=0., emit=None, emit_strength=0.):
    m, nt, b = new_mat(name)
    b.inputs['Base Color'].default_value = (*hex_rgb(color), 1)
    b.inputs['Roughness'].default_value = rough; b.inputs['Metallic'].default_value = metal
    if emit:
        b.inputs['Emission Color'].default_value = (*hex_rgb(emit), 1); b.inputs['Emission Strength'].default_value = emit_strength
    return m

def glass(name, tint='#e8f0f0'):
    m, nt, b = new_mat(name)
    b.inputs['Base Color'].default_value = (*hex_rgb(tint), 1)
    b.inputs['Transmission Weight'].default_value = 1.0; b.inputs['Roughness'].default_value = .01; b.inputs['IOR'].default_value = 1.5
    return m

MAT = {
    'concrete': pbr_mat('concrete', 'concrete_floor_02', .5),
    'charcoal': pbr_mat('charcoal', 'smooth_concrete_floor', .5, tint='#55585a'),
    'stone': pbr_mat('stone', 'large_floor_tiles_02', .5),
    'wood': pbr_mat('wood', 'fine_grained_wood', .7, rot=math.pi / 2),
    'woodH': pbr_mat('woodH', 'fine_grained_wood', .7),
    'woodLight': pbr_mat('woodLight', 'wood_table_001', .6),
    'woodDark': pbr_mat('woodDark', 'black_walnut_veneer_01', .6),
    'ground': pbr_mat('ground', 'leafy_grass', .25, tint='#7aa55a', bump=.4),        # deeper, lusher lawn as in the photo
    'dark': flat('dark', '#1b1d1e', .42, .6),
    'glass': glass('glass'),
    'fabric': flat('fabric', '#e8e1d4', 1.), 'fabricDark': flat('fabricDark', '#5f564c', 1.),
    'rug': flat('rug', '#c7b9a0', 1.), 'white': flat('white', '#f0ece4', .3),
    'water': flat('water', '#1d4b52', .03, 0.),
    'led': flat('led', '#ffe7c2', .5, emit='#ffc27a'), 'bulb': flat('bulb', '#fff1d6', .5, emit='#ffc480'),
    'leaf': flat('leaf', '#2f5a2a', .85),
}
w = MAT['water'].node_tree.nodes['Principled BSDF']; w.inputs['Transmission Weight'].default_value = .85; w.inputs['IOR'].default_value = 1.33
def mat(name): return MAT.get(name) or MAT.setdefault(name, flat(name, '#888888'))

# ---------------------------------------------------------------- geometry helpers
def boxes_object(name, boxes, parent):
    """One mesh per (group, material): many axis-aligned boxes merged."""
    by_mat = {}
    for b in boxes: by_mat.setdefault(b[0], []).append(b[1:])
    objs = []
    for mname, bl in by_mat.items():
        bm = bmesh.new()
        for x0, y0, z0, x1, y1, z1 in bl:
            lo, hi = v3(x0, y0, z1), v3(x1, y1, z0)      # z flips sign -> swap
            r = bmesh.ops.create_cube(bm, size=1.0)
            for v in r['verts']:
                v.co = Vector((lo.x + (v.co.x + .5) * (hi.x - lo.x), lo.y + (v.co.y + .5) * (hi.y - lo.y), lo.z + (v.co.z + .5) * (hi.z - lo.z)))
        me = bpy.data.meshes.new(f'{name}_{mname}'); bm.to_mesh(me); bm.free()
        me.materials.append(mat(mname))
        ob = bpy.data.objects.new(me.name, me); bpy.context.collection.objects.link(ob); ob.parent = parent
        if mname == 'glass': ob.visible_shadow = False
        objs.append(ob)
    return objs

GLTF_CACHE = {}
LIB = bpy.data.collections.new('gltf_library'); scene.collection.children.link(LIB)
LIB.hide_render = True; LIB.hide_viewport = True
def gltf_collection(src):
    if src in GLTF_CACHE: return GLTF_CACHE[src]
    path = os.path.join(SITE, src.split('?')[0].lstrip('./'))
    if not os.path.exists(path):
        print('MISSING model, skipped:', src); GLTF_CACHE[src] = None; return None
    before = set(bpy.data.objects)
    bpy.ops.import_scene.gltf(filepath=path)
    new = [o for o in bpy.data.objects if o not in before]
    col = bpy.data.collections.new(os.path.basename(path)); LIB.children.link(col)
    for o in new:
        for c in list(o.users_collection): c.objects.unlink(o)
        col.objects.link(o)
    GLTF_CACHE[src] = col
    return col

def gltf_instance(entry, parent):
    col = gltf_collection(entry['src'])
    if col is None: return None
    e = bpy.data.objects.new('inst_' + col.name, None)
    e.instance_type = 'COLLECTION'; e.instance_collection = col
    m3 = Matrix([entry['matrix'][i::4] for i in range(4)])        # column-major -> rows
    e.matrix_world = C @ m3 @ C.inverted()
    bpy.context.collection.objects.link(e); e.parent = parent
    if parent: e.matrix_parent_inverse = parent.matrix_world.inverted()
    return e

def special(sp, parent):
    p = v3(*sp['pos']); s = sp['scale']
    if sp['kind'] == 'hip':                                       # low hip roof: 4-sided frustum
        bpy.ops.mesh.primitive_cone_add(vertices=4, radius1=1, radius2=.3, depth=1, location=p, rotation=(0, 0, math.pi / 4))
        ob = bpy.context.active_object; ob.scale = (s[0], s[2], s[1])
    else:                                                         # bulb
        bpy.ops.mesh.primitive_uv_sphere_add(radius=.14, location=p); ob = bpy.context.active_object
        bpy.ops.object.shade_smooth()
    ob.data.materials.append(mat(sp.get('mat') or 'dark')); ob.parent = parent
    return ob

LIGHTS = []
def point_light(L, parent):
    d = bpy.data.lights.new('lamp', 'POINT'); d.color = hex_rgb(L['color']); d.shadow_soft_size = .25
    ob = bpy.data.objects.new('lamp', d); ob.location = v3(*L['pos']); bpy.context.collection.objects.link(ob); ob.parent = parent
    LIGHTS.append(d)

def build_group(g, animated=True):
    root = bpy.data.objects.new('grp_' + g['name'], None); bpy.context.collection.objects.link(root)
    boxes_object(g['name'], g.get('boxes', []), root)
    for sp in g.get('specials', []): special(sp, root)
    for L in g.get('lights', []): point_light(L, root)
    for e in g.get('gltf', []): gltf_instance(e, root)
    return root

def is_box_furniture(b):
    m, x0, y0, z0, x1, y1, z1 = b; w, h, d = x1 - x0, y1 - y0, z1 - z0
    if m in ('fabric', 'fabricDark', 'rug') and y1 < 2.0: return True            # sofa, cushions, armchair, rug
    if m == 'woodDark' and h < 1.3 and y1 < 1.7: return True                     # coffee table, chairs, stool seats
    if m == 'woodLight' and y1 < 1.5 and x0 < 5.9: return True                   # dining table top (stair treads start at x=6)
    if m == 'dark' and w < .1 and d < .1 and y1 < 1.4: return True               # table / stool legs
    if m == 'dark' and x0 < -7.0 and y1 < 1.3: return True                       # old plant pot
    return False
for g in man['groups']:
    if g['name'] == 'Интерьер':
        g['boxes'] = [b for b in g['boxes'] if not is_box_furniture(b)]

static = build_group(man['static'])
groups = [build_group(g) for g in man['groups']]
door_root = build_group(man['door'])
door_parent_idx = next((i for i, g in enumerate(man['groups']) if g['name'].startswith('Остекление')), None)
if door_parent_idx is not None: door_root.parent = groups[door_parent_idx]

# ---------------------------------------------------------------- real furniture + vegetation (Poly Haven, CC0)
import random
rnd = random.Random(7)
G0, C1, F2 = .6, 3.5, 4.2
def group_named(prefix):
    for g, root in zip(man['groups'], groups):
        if g['name'].startswith(prefix): return root
    return None
interior, upper = group_named('Интерьер'), group_named('Мастер')
IM, PL, TR = 'assets/models/interior/{0}/{0}_1k.gltf', 'assets/models/plants/{0}/{0}_1k.gltf', 'assets/models/trees/{0}/{0}_1k.gltf'

def coll_size(col):
    lo, hi = Vector((1e9,) * 3), Vector((-1e9,) * 3)
    for o in col.all_objects:
        if o.type != 'MESH': continue
        for c in o.bound_box:
            v = o.matrix_world @ Vector(c); lo = Vector(map(min, lo, v)); hi = Vector(map(max, hi, v))
    return lo, hi

def put(src, x, y, z, rot=0., scale=1., parent=None, on_top_of=None):
    """Place a model in three.js coords (y up). rot = degrees about the vertical; on_top_of = (src, x, z) stacks it."""
    col = gltf_collection(src)
    if col is None: return None
    e = bpy.data.objects.new('m_' + col.name, None); e.instance_type = 'COLLECTION'; e.instance_collection = col
    e.location = v3(x, y, z); e.rotation_euler = (0, 0, math.radians(rot)); e.scale = (scale,) * 3
    bpy.context.collection.objects.link(e)
    if parent: e.parent = parent
    else: GARDEN.append(e)
    return e
GARDEN = []
def height(src):
    col = gltf_collection(src)
    if col is None: return 0
    lo, hi = coll_size(col); return hi.z - lo.z

# living
put(IM.format('sofa_02'), -4.5, G0, -2.2, 0, parent=interior)
put(IM.format('throw_pillows_01'), -4.5, G0 + .45, -2.35, 0, parent=interior)
put(IM.format('modern_arm_chair_01'), -6.6, G0, .1, 90, parent=interior)
put(IM.format('mid_century_lounge_chair'), -2.9, G0, .5, -120, parent=interior)
put(IM.format('modern_coffee_table_01'), -4.5, G0, -.5, 0, parent=interior)
ct = G0 + height(IM.format('modern_coffee_table_01'))
put(IM.format('ceramic_vase_03'), -4.9, ct, -.5, 0, parent=interior)
put(IM.format('wooden_bowl_01'), -4.1, ct, -.4, 0, parent=interior)
put(IM.format('lambis_shell'), -4.35, ct, -.75, 30, parent=interior)
put(IM.format('side_table_01'), -6.6, G0, -2.3, 0, parent=interior)
put(IM.format('ceramic_vase_01'), -6.6, G0 + height(IM.format('side_table_01')), -2.3, 0, parent=interior)
put(IM.format('modern_wooden_cabinet'), -4.5, G0, -4.15, 0, parent=interior)
cab = G0 + height(IM.format('modern_wooden_cabinet'))
put(IM.format('book_encyclopedia_set_01'), -5.2, cab, -4.15, 0, parent=interior)
put(IM.format('carved_wooden_elephant'), -4.3, cab, -4.15, 15, parent=interior)
put(IM.format('ceramic_vase_02'), -3.6, cab, -4.2, 0, parent=interior)
put(IM.format('hanging_picture_frame_01'), -4.5, 2.3, -4.4, 0, 1.6, parent=interior)
put(IM.format('potted_plant_01'), -6.9, G0, -3.8, 0, parent=interior)
put(IM.format('calathea_orbifolia_01'), -7.0, G0, 3.7, 0, 1.3, parent=interior)
put(IM.format('planter_pot_clay'), -2.4, G0, -3.9, 0, parent=interior)
put(PL.format('anthurium_botany_01'), -2.4, G0 + .35, -3.9, 0, parent=interior)
# dining
put(IM.format('dining_table'), 0, G0, -2.7, 0, parent=interior)
for i, x in enumerate((-.8, 0, .8)):
    put(IM.format('dining_chair_02'), x, G0, -3.6, 0, parent=interior)
    put(IM.format('dining_chair_02'), x, G0, -1.8, 180, parent=interior)
dt = G0 + height(IM.format('dining_table'))
put(IM.format('ceramic_vase_04'), .3, dt, -2.7, 0, parent=interior)
put(IM.format('wooden_bowl_01'), -.4, dt, -2.65, 0, parent=interior)
lamp_h = height(IM.format('modern_ceiling_lamp_01'))
for x in (-.7, .7): put(IM.format('modern_ceiling_lamp_01'), x, C1 - lamp_h, -2.7, 0, parent=interior)
# kitchen
for x in (2.7, 3.6, 4.5): put(IM.format('bar_chair_round_01'), x, G0, -.85, 180, parent=interior)
put(IM.format('wooden_bowl_01'), 3.2, G0 + .96, -1.9, 0, parent=interior)
for i in range(5): put(IM.format('food_lime_01'), 3.15 + rnd.uniform(-.08, .08), G0 + 1.02, -1.9 + rnd.uniform(-.08, .08), rnd.uniform(0, 360), parent=interior)
put(IM.format('potted_plant_04'), 5.6, G0 + .95, -4.1, 0, parent=interior)
put(IM.format('wicker_basket_02'), 5.6, G0, -.3, 0, parent=interior)
put(IM.format('pachira_aquatica_01'), 5.3, G0, 3.7, 0, 1.2, parent=interior)
# upper floor
put(IM.format('WoodenTable_01'), -6.3, F2, -4.3, 0, .55, parent=upper)
put(IM.format('standing_picture_frame_02'), -6.3, F2 + .45, -4.3, 0, parent=upper)
put(IM.format('mid_century_lounge_chair'), 3.0, F2, -2.5, -150, parent=upper)
put(IM.format('potted_plant_02'), 6.8, F2, -4.2, 0, parent=upper)
# planted balcony: ferns + calathea + anthurium spilling over the planter
for i in range(26):
    sp = rnd.choice(['fern_02', 'calathea_orbifolia_01', 'anthurium_botany_01', 'fern_02'])
    put(PL.format(sp), -8.0 + i * .43 + rnd.uniform(-.1, .1), F2 + .55, 5.0 + rnd.uniform(-.2, .2), rnd.uniform(0, 360), rnd.uniform(.9, 1.4), parent=upper)

# garden
def clear(x, z, r_tree=0.):
    if abs(x) < 11.5 + r_tree and -8.5 - r_tree < z < 12: return False         # villa, deck, pool
    if -1.5 < x < 3 and 11 < z < 28: return False                                # stepping-stone path
    if 5 < z < 50 and abs(x - 10) < 12 + (z - 5) * .4: return False      # opening camera's line of sight (plants too)
    if r_tree and z > 7 and abs(x) < 30 and math.hypot(x, z) < 45: return False   # keep the front open for the teardown views
    return True
trees = ['island_tree_01', 'island_tree_02', 'island_tree_03']
def make_palm_collection():
    """A coconut palm: tapered, leaning curve trunk + 14 drooping alpha-cut fronds (texture drawn with PIL)."""
    tex = os.path.join(HERE, 'palm_frond.png')                 # shipped with the bundle; regenerated with PIL if missing
    if not os.path.exists(tex):
        from PIL import Image, ImageDraw
        W, H = 1024, 256; im = Image.new('RGBA', (W, H), (0, 0, 0, 0)); d = ImageDraw.Draw(im)
        rr = random.Random(3)
        for i in range(70):
            t = i / 70; x = int(t * W); y = H // 2 - int(18 * t); L = int((1 - t * .7) * H * .46)
            for side in (-1, 1):
                g = (60 + rr.randint(0, 40), 100 + rr.randint(0, 50), 35 + rr.randint(0, 20), 255)
                d.line([(x, y), (x + int(L * .55), y + side * L)], fill=g, width=7)
        d.line([(0, H // 2), (W, H // 2 - 18)], fill=(120, 110, 60, 255), width=9)
        im.save(tex)
    fm = bpy.data.materials.new('palm_frond'); fm.use_nodes = True; nt = fm.node_tree
    b = next(n for n in nt.nodes if n.type == 'BSDF_PRINCIPLED')
    ti = nt.nodes.new('ShaderNodeTexImage'); ti.image = img(tex)
    nt.links.new(ti.outputs['Color'], b.inputs['Base Color']); nt.links.new(ti.outputs['Alpha'], b.inputs['Alpha'])
    b.inputs['Roughness'].default_value = .6
    if 'Subsurface Weight' in b.inputs: b.inputs['Subsurface Weight'].default_value = .15
    tm = pbr_mat('palm_trunk', 'smooth_concrete_floor', 1.5, tint='#8a7a62', bump=.6)
    col = bpy.data.collections.new('palm'); LIB.children.link(col)
    cu = bpy.data.curves.new('palm_trunk', 'CURVE'); cu.dimensions = '3D'; cu.bevel_depth = .2; cu.bevel_resolution = 3
    sp = cu.splines.new('BEZIER'); sp.bezier_points.add(2)
    for i, (co, r) in enumerate((((0, 0, 0), 1.25), ((.5, 0, 5), 1.0), ((1.6, 0, 10), .8))):
        bp = sp.bezier_points[i]; bp.co = co; bp.radius = r; bp.handle_left_type = bp.handle_right_type = 'AUTO'
    trunk = bpy.data.objects.new('palm_trunk', cu); trunk.data.materials.append(tm); col.objects.link(trunk)
    top = Vector((1.6, 0, 10))
    for i in range(14):
        a = i / 14 * 2 * math.pi
        bm = bmesh.new(); segs = 8
        for k in range(segs + 1):
            t = k / segs; x = t * 4.2; z = -1.6 * t * t + .6 * t
            for v in (-.55 * (1 - .6 * t), .55 * (1 - .6 * t)): bm.verts.new((x, v, z))
        bm.verts.ensure_lookup_table()
        for k in range(segs): bm.faces.new((bm.verts[2 * k], bm.verts[2 * k + 1], bm.verts[2 * k + 3], bm.verts[2 * k + 2]))
        me = bpy.data.meshes.new('frond'); bm.to_mesh(me); bm.free()
        uv = me.uv_layers.new()
        for poly in me.polygons:
            for li in poly.loop_indices:
                vi = me.loops[li].vertex_index; k, side = divmod(vi, 2); uv.data[li].uv = (k / segs, side)
        me.materials.append(fm)
        fr = bpy.data.objects.new('frond', me); fr.location = top
        fr.rotation_euler = (0, -random.Random(i).uniform(-.25, .15), a); col.objects.link(fr)
    return col
PALM = make_palm_collection()
def palm(x, z, metres, rot=None):
    e = bpy.data.objects.new('m_palm', None); e.instance_type = 'COLLECTION'; e.instance_collection = PALM
    e.location = v3(x, 0, z); e.rotation_euler = (0, 0, math.radians(rnd.uniform(0, 360) if rot is None else rot)); e.scale = (metres / 11,) * 3
    bpy.context.collection.objects.link(e); GARDEN.append(e)
for x, z, h in ((-12.5, -9, 12), (12.5, -9.5, 13), (-13.5, 5, 11), (18, -6, 12.5), (-24, 12, 13), (25, 4, 12), (-6, -12, 14), (7, -13, 13)):
    palm(x, z, h)
n = 0
while n < 40:
    a, r = rnd.uniform(0, 2 * math.pi), 18 + rnd.random() * 60
    x, z = math.cos(a) * r, math.sin(a) * r
    if not clear(x, z, 2): continue
    palm(x, z, rnd.uniform(10, 15)); n += 1
TREE_H = {t: max(height(TR.format(t)), .1) for t in trees}          # native model heights, to scale to real metres
def tree(t, x, z, metres, rot=None):
    put(TR.format(t), x, 0, z, rnd.uniform(0, 360) if rot is None else rot, metres / TREE_H[t])
tree('island_tree_02', -16, 8, 17, 40)                               # the big tree framing the photo
tree('island_tree_01', -19, -4, 15, 160)
tree('island_tree_03', 17, -3, 14, 220)
n = 0
while n < 140:                                                       # dense jungle wall close behind and beside the villa
    x, z = rnd.uniform(-45, 45), rnd.uniform(-40, -9.5)
    if not clear(x, z, 3): continue
    tree(rnd.choice(trees), x, z, rnd.uniform(10, 18)); n += 1
n = 0
while n < 260:                                                       # wider canopy, thinning with distance
    a, r = rnd.uniform(0, 2 * math.pi), 16 + rnd.random() ** .6 * 95
    x, z = math.cos(a) * r, math.sin(a) * r
    if not clear(x, z, 3): continue
    tree(rnd.choice(trees), x, z, rnd.uniform(9, 17)); n += 1
shrubs = ['shrub_02', 'shrub_03', 'shrub_04', 'shrub_sorrel_01', 'nettle_plant', 'weed_plant_02']
for i in range(260):                                                 # thick hedge band around the plinth
    side = i % 3
    if side == 0: x, z = rnd.uniform(-12, 12), rnd.uniform(-11, -7.8)
    else: x, z = (-1 if side == 1 else 1) * rnd.uniform(10, 15), rnd.uniform(-9, 7)
    put(PL.format(rnd.choice(shrubs)), x, 0, z, rnd.uniform(0, 360), rnd.uniform(1.4, 2.6))
for i in range(900):                                                 # tropical understory
    a, r = rnd.uniform(0, 2 * math.pi), rnd.uniform(12, 60)
    x, z = math.cos(a) * r, math.sin(a) * r
    if not clear(x, z): continue
    put(PL.format(rnd.choice(shrubs + ['fern_02', 'fern_02', 'anthurium_botany_01', 'calathea_orbifolia_01'])), x, 0, z, rnd.uniform(0, 360), rnd.uniform(1.2, 2.6))
for x10 in range(-92, 93, 6):                                                    # ornamental grasses along the deck edge
    put(PL.format('grass_medium_02'), x10 / 10 + rnd.uniform(-.2, .2), .3, 6.85 + rnd.uniform(-.1, .1), rnd.uniform(0, 360), rnd.uniform(1.0, 1.5))
for i in range(120):                                                             # grasses in the lawn beds
    x, z = rnd.choice((-1, 1)) * rnd.uniform(3, 12), rnd.uniform(11.6, 15.5)
    if -1.5 < x < 3: continue
    put(PL.format('grass_medium_02'), x, 0, z, rnd.uniform(0, 360), rnd.uniform(.9, 1.6))

ground = bpy.data.meshes.new('ground'); bm = bmesh.new()
bmesh.ops.create_grid(bm, x_segments=1, y_segments=1, size=300); bm.to_mesh(ground); bm.free()
ground.materials.append(MAT['ground'])
gob = bpy.data.objects.new('ground', ground); bpy.context.collection.objects.link(gob)

# ---------------------------------------------------------------- sky: real sky photo by day, physical sky for sunset / night
world = bpy.data.worlds.new('sky'); scene.world = world; world.use_nodes = True
wn, wl = world.node_tree.nodes, world.node_tree.links
for n in list(wn): wn.remove(n)
out = wn.new('ShaderNodeOutputWorld')
env = wn.new('ShaderNodeTexEnvironment'); env.image = img(os.path.join(PBR, 'sky_2k.hdr'))
bg_day = wn.new('ShaderNodeBackground'); bg_day.inputs['Strength'].default_value = 1.0
sky = wn.new('ShaderNodeTexSky'); sky.sky_type = 'MULTIPLE_SCATTERING' if 'MULTIPLE_SCATTERING' in [i.identifier for i in sky.bl_rna.properties['sky_type'].enum_items] else 'NISHITA'
for k, v in (('sun_disc', False), ('air_density', 1.2), ('dust_density', 1.5), ('aerosol_density', 1.5)):
    if hasattr(sky, k): setattr(sky, k, v)   # property names differ between Blender versions
bg_sky = wn.new('ShaderNodeBackground'); bg_sky.inputs['Strength'].default_value = .35
mix = wn.new('ShaderNodeMixShader')
wl.new(env.outputs['Color'], bg_day.inputs['Color']); wl.new(sky.outputs['Color'], bg_sky.inputs['Color'])
wl.new(bg_day.outputs[0], mix.inputs[1]); wl.new(bg_sky.outputs[0], mix.inputs[2]); wl.new(mix.outputs[0], out.inputs['Surface'])
sun_d = bpy.data.lights.new('sun', 'SUN'); sun_d.angle = math.radians(3.5)      # soft, slightly hazy shadows as in the photo
sun = bpy.data.objects.new('sun', sun_d); bpy.context.collection.objects.link(sun); sun.rotation_mode = 'QUATERNION'

def sun_dir(el, az):
    phi, th = math.radians(90 - el), math.radians(az)
    return v3(math.sin(phi) * math.sin(th), math.cos(phi), math.sin(phi) * math.cos(th)).normalized()

day, gold = Vector(hex_rgb('#fff2df')), Vector(hex_rgb('#ffa565'))
NIGHT_LIGHTS = []                                               # garden uplights + pool lights, on after dusk
for x, y, z, w in ((-4.7, .1, 8.9, 'pool'), (5.4, .1, 8.9, 'pool'), (-14, .3, 6, 'up'), (13, .3, 5, 'up'), (-12, .3, -8, 'up'), (12, .3, -8.5, 'up'), (0, .3, -9.5, 'up')):
    d_ = bpy.data.lights.new('night_' + w, 'POINT' if w == 'pool' else 'SPOT'); d_.color = hex_rgb('#7fd6e0' if w == 'pool' else '#ffcf8a')
    if w == 'up': d_.spot_size = math.radians(70); d_.shadow_soft_size = .3
    o_ = bpy.data.objects.new(d_.name, d_); o_.location = v3(x, y, z); bpy.context.collection.objects.link(o_)
    if w == 'up': o_.rotation_euler = (0, 0, 0)                   # spot points down by default; flip to point up
    if w == 'up': o_.rotation_euler = (math.pi, 0, 0)
    NIGHT_LIGHTS.append((d_, 120 if w == 'pool' else 900))
def key_light(f, t, el, az, night=0.0, sky_mix=None):
    """t: 0 day → 1 golden hour; night: 0..1 extra interior glow; sky_mix: 0 = HDRI, 1 = physical sky."""
    d = sun_dir(el, az)
    sun.rotation_quaternion = (-d).to_track_quat('-Z', 'Y'); sun.keyframe_insert('rotation_quaternion', frame=f)
    sun_d.energy = max(0.0, (3.4 - 1.4 * t) * min(1.0, max(0.0, (el + 2) / 8))); sun_d.color = day.lerp(gold, t)
    sun_d.keyframe_insert('energy', frame=f); sun_d.keyframe_insert('color', frame=f)
    for k, v in (('sun_elevation', math.radians(el)), ('sun_rotation', math.atan2(d.x, d.y))):
        if hasattr(sky, k): setattr(sky, k, v); sky.keyframe_insert(k, frame=f)
    m = (min(1.0, max(0.0, (t - .3) / .3)) if sky_mix is None else sky_mix)
    mix.inputs[0].default_value = m; mix.inputs[0].keyframe_insert('default_value', frame=f)
    bg_sky.inputs['Strength'].default_value = .35 * (1 - .8 * night) + .06; bg_sky.inputs['Strength'].keyframe_insert('default_value', frame=f)
    glow = max(.45, t, night)                                   # the photo shows the interior lit even by day
    for d_, w_ in NIGHT_LIGHTS: d_.energy = w_ * max(night, smooth(.55, .9, t) * .6); d_.keyframe_insert('energy', frame=f)
    for L in LIGHTS: L.energy = 120 + 220 * glow; L.keyframe_insert('energy', frame=f)
    for name, lo, hi in (('bulb', 2, 12), ('led', 0, 8)):
        b = MAT[name].node_tree.nodes['Principled BSDF'].inputs['Emission Strength']
        b.default_value = lo + (hi - lo) * glow; b.keyframe_insert('default_value', frame=f)

# ---------------------------------------------------------------- camera
cam_d = bpy.data.cameras.new('cam'); cam_d.sensor_fit = 'VERTICAL'; cam_d.sensor_height = 24; cam_d.clip_start = .05; cam_d.clip_end = 800
cam = bpy.data.objects.new('cam', cam_d); bpy.context.collection.objects.link(cam); scene.camera = cam
cam.rotation_mode = 'QUATERNION'
def key_cam(f, pos, tgt, fov):
    cam.location = v3(*pos); cam.rotation_quaternion = (v3(*tgt) - cam.location).to_track_quat('-Z', 'Y')
    cam_d.lens = (cam_d.sensor_height / 2) / math.tan(math.radians(fov) / 2)
    cam.keyframe_insert('location', frame=f); cam.keyframe_insert('rotation_quaternion', frame=f); cam_d.keyframe_insert('lens', frame=f)
def key_groups(f, offsets):
    for root, off in zip(groups, offsets):
        root.location = v3(*off[:3]); root.rotation_euler = (0, 0, off[3] if len(off) > 3 else 0)
        root.keyframe_insert('location', frame=f); root.keyframe_insert('rotation_euler', frame=f)
def smooth(a, b, x):
    t = min(1.0, max(0.0, (x - a) / (b - a))); return t * t * (3 - 2 * t)
REST = [[0, 0, 0, 0] for _ in groups]
META = {'frames': FRAMES, 'width': RES[0], 'height': RES[1], 'shot': SHOT}

# ---------------------------------------------------------------- shots
if SHOT == 'story':                      # the site's scroll timeline, sampled from the manifest
    src_n = len(man['camera'])
    def sample(arr, f): return arr[round((f - 1) / max(1, FRAMES - 1) * (src_n - 1))]
    for f in range(1, FRAMES + 1):
        px, py, pz, tx, ty, tz, fov = sample(man['camera'], f)
        key_cam(f, (px, py, pz), (tx, ty, tz), fov)
        key_groups(f, [sample(g['frames'], f) for g in man['groups']])
        door_root.location = (sample(man['door']['frames'], f), 0, 0); door_root.keyframe_insert('location', frame=f)
        t = sample(man['tod'], f); el, az = sample(man['sun'], f)
        key_light(f, t, el, az)

elif SHOT == 'build':                    # the villa assembles phase by phase while the camera circles
    # manifest group order: 0 foundation, 1 interior, 2 front glass, 3 left glass, 4 right glass, 5 slab, 6 upper, 7 louvres, 8 roof
    PH = [('Участок', 'Разметка и подготовка площадки', 0, .08, []),
          ('Фундамент', 'Монолитная плита на сваях, гидроизоляция', .08, .2, [0]),
          ('Первый этаж', 'Каркас, инженерия и панорамное остекление', .2, .36, [1, 2, 3, 4]),
          ('Перекрытие', 'Монолитная плита с тиковым подшивом', .36, .48, [5]),
          ('Второй этаж', 'Мастер-спальня и терраса-сад', .48, .62, [6]),
          ('Ламели', 'Тиковые солнцезащитные ламели', .62, .72, [7]),
          ('Кровля', 'Вальмовая кровля с выносом 2 м', .72, .86, [8]),
          ('Ландшафт', 'Сад, бассейн и тропические растения', .86, 1.0, ['garden'])]
    META['phases'] = [{'name': n, 'desc': d, 'from': a, 'to': b} for n, d, a, b, _ in PH]
    static.location = (0, 0, -2); static.keyframe_insert('location', frame=1)
    for f in range(1, FRAMES + 1):
        x = (f - 1) / max(1, FRAMES - 1)
        ang = math.radians(15 + 45 * x); rad = 36 - 6 * x; h = 13 - 5 * x          # front-right arc, clear of the jungle
        key_cam(f, (math.sin(ang) * rad, h, math.cos(ang) * rad), (0, 3.6 + .8 * x, 0), 40)
        offs = []
        for gi in range(len(groups)):
            ph = next(p for p in PH if gi in p[4])
            k = smooth(ph[2], ph[3], x)
            offs.append([0, (1 - k) * 22, 0, 0])            # drops in from 22 m above
        key_groups(f, offs)
        for gi, root in enumerate(groups):                    # hidden (no stray shadows) until its phase begins
            ph = next(p for p in PH if gi in p[4])
            root.scale = (1,) * 3 if x >= ph[2] else (1e-3,) * 3; root.keyframe_insert('scale', frame=f)
        static.location = (0, 0, -2 * (1 - smooth(.08, .2, x))); static.keyframe_insert('location', frame=f)
        key_light(f, 0, 32, -38)
    for i, e in enumerate(GARDEN):                           # landscaping grows in, staggered
        s0 = e.scale.copy(); a = .86 + .1 * (i / max(1, len(GARDEN)))
        e.scale = (1e-3,) * 3; e.keyframe_insert('scale', frame=1); e.keyframe_insert('scale', frame=max(1, round(a * FRAMES)))
        e.scale = s0; e.keyframe_insert('scale', frame=min(FRAMES, round((a + .06) * FRAMES)))
    door_root.location = (0, 0, 0)

elif SHOT == 'orbit':                    # seamless 360° turntable: frame i = i * 3°
    for e in GARDEN:                                         # turntable only: clear the trees around the villa
        if e.instance_collection and ('island_tree' in e.instance_collection.name or e.instance_collection.name == 'palm') and e.location.xy.length < 27:
            e.hide_render = True
    for f in range(1, FRAMES + 1):
        ang = math.radians(45 + 360 * (f - 1) / FRAMES)
        key_cam(f, (math.sin(ang) * 32, 26, math.cos(ang) * 32), (0, 3, 0), 40)   # above the ~18 m canopy
        key_groups(f, REST); key_light(f, 0, 32, -38)
    for fc in (cam.animation_data.action.fcurves if hasattr(cam.animation_data.action, 'fcurves') else []):
        for kp in fc.keyframe_points: kp.interpolation = 'LINEAR'

elif SHOT == 'daynight':                 # fixed hero camera, morning → noon → golden hour → night
    for f in range(1, FRAMES + 1):
        x = (f - 1) / max(1, FRAMES - 1)
        # sun elevation keys matched to the site's clock: 0 = 06:30, .34 = 12:00, .68 = 18:00, 1 = 21:30
        K = [(0, 10), (.34, 68), (.62, 8), (.70, 0), (.80, -8), (1, -14)]
        k = next(i for i in range(len(K) - 1) if x <= K[i + 1][0])
        el = K[k][1] + (K[k + 1][1] - K[k][1]) * smooth(K[k][0], K[k + 1][0], x)
        az = -80 + 120 * x
        t = smooth(.5, .72, x); night = smooth(.7, .92, x)
        key_cam(f, (22, 1.7, 21), (0, 4.8, 0), 44)
        key_groups(f, REST); key_light(f, t, el, az, night=night, sky_mix=smooth(.35, .62, x))
        scene.view_settings.exposure = 2.2 * night; scene.view_settings.keyframe_insert('exposure', frame=f)
    META['times'] = {'0': '06:30', '0.34': '12:00', '0.68': '18:00', '1': '21:30'}

elif SHOT == 'stills':                   # living, kitchen, dining, terrace, aerial
    SH = [('living', (.6, 2.0, 3.6), (-4.5, 1.4, -1.2), 55, .55),
          ('kitchen', (-.6, 1.9, 1.4), (3.8, 1.3, -2.6), 55, .55),
          ('dining', (2.6, 2.0, .9), (-.4, 1.2, -2.8), 50, .6),
          ('terrace', (-5.0, 6.7, 4.7), (2, .6, 16), 55, .35),      # above the planter, looking over pools and garden
          ('aerial', (-34, 30, 36), (0, 2.5, 0), 36, .2),
          ('louvres', (2.2, 5.6, 9.4), (5.6, 6.3, 4.4), 30, .25),
          ('soffit', (10.5, 4.4, 9.0), (2.0, 7.4, 3.0), 58, .25),
          ('stone', (3.4, 1.3, 10.2), (.2, .3, 7.6), 40, .3),
          ('glass', (9.6, 2.0, 7.6), (6.4, 2.1, 4.4), 40, .3)]
    near = [e for e in GARDEN if e.instance_collection and ('island_tree' in e.instance_collection.name or e.instance_collection.name == 'palm') and e.location.xy.length < 27]
    META['stills'] = [n for n, *_ in SH]
    for f, (n, pos, tgt, fov, t) in enumerate(SH, 1):
        key_cam(f, pos, tgt, fov); key_groups(f, REST); key_light(f, t, 30 - 20 * t, -38)
        for e in near: e.hide_render = (n == 'aerial'); e.keyframe_insert('hide_render', frame=f)   # clear view for the aerial only
    for fc in (cam.animation_data.action.fcurves if hasattr(cam.animation_data.action, 'fcurves') else []):
        for kp in fc.keyframe_points: kp.interpolation = 'CONSTANT'

elif SHOT == 'pool':                     # golden-hour dolly along the twin pools and deck
    for f in range(1, FRAMES + 1):
        x = (f - 1) / max(1, FRAMES - 1)
        key_cam(f, (-11 + 22 * x, 1.25, 13.5 - 1.5 * math.sin(math.pi * x)), (-3 + 6 * x, 1.8, 5), 42)
        key_groups(f, REST); key_light(f, .78, 9, -20)

elif SHOT == 'masterplan':               # top-down site plan → crane up and tilt into a 3/4 aerial
    for e in GARDEN:
        if e.instance_collection and ('island_tree' in e.instance_collection.name or e.instance_collection.name == 'palm') and e.location.xy.length < 24:
            e.hide_render = True
    for f in range(1, FRAMES + 1):
        x = smooth(0, 1, (f - 1) / max(1, FRAMES - 1))
        pos = (-30 * x, 72 - 40 * x, .5 + 39.5 * x); tgt = (0, 0, 2.5 * x)
        key_cam(f, pos, tgt, 38 + 2 * x); key_groups(f, REST); key_light(f, 0, 55, -30)
    from bpy_extras.object_utils import world_to_camera_view
    scene.frame_set(1)
    def proj(p):
        c = world_to_camera_view(scene, cam, v3(*p)); return {'x': round(c.x, 4), 'y': round(1 - c.y, 4)}
    META['legend'] = [dict(proj(p), label=l) for p, l in (((0, 4, 0), 'Вилла 140 м²'), ((-4.7, .3, 8.9), 'Бассейны'), ((.75, 0, 18), 'Дорожка к дому'),
                                                          ((-16, 0, 8), 'Тропический сад'), ((0, 0, -22), 'Буфер джунглей'))]

# ---------------------------------------------------------------- render settings
r = scene.render
scene.render.engine = 'CYCLES'
cy = scene.cycles; cy.device = 'CPU'; cy.samples = SAMPLES; cy.use_adaptive_sampling = True; cy.adaptive_threshold = .03
cy.use_denoising = True; cy.denoiser = 'OPENIMAGEDENOISE'
cy.max_bounces = 6; cy.diffuse_bounces = 3; cy.glossy_bounces = 3; cy.transmission_bounces = 6; cy.transparent_max_bounces = 8
cy.caustics_reflective = False; cy.caustics_refractive = False; cy.blur_glossy = 1.0
r.use_persistent_data = True
r.resolution_x, r.resolution_y, r.resolution_percentage = RES[0], RES[1], 100
r.image_settings.file_format = 'JPEG'; r.image_settings.quality = 90
os.makedirs(os.path.join(HERE, 'frames', SHOT), exist_ok=True)
r.filepath = os.path.join(HERE, 'frames', SHOT, 'f_')
scene.view_settings.view_transform = 'AgX'; scene.view_settings.look = 'AgX - Medium High Contrast'
json.dump(META, open(os.path.join(HERE, 'frames', SHOT, 'meta.json'), 'w'), ensure_ascii=False, indent=1)
bpy.ops.wm.save_as_mainfile(filepath=os.path.join(HERE, f'lavilla_{SHOT}.blend'))
print(f'BUILD OK [{SHOT}]: {len(bpy.data.objects)} objects, {FRAMES} frames, {RES[0]}x{RES[1]}, {SAMPLES} spp')
