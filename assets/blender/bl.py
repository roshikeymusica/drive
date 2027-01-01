"""블렌더 연결: 메시 올리기, 재질, 렌더링, 굽기, GLB 내보내기"""
import os
import bpy
import numpy as np

BUILD = os.path.join(os.path.dirname(__file__), '..', 'build')
os.makedirs(BUILD, exist_ok=True)


def reset():
    bpy.ops.wm.read_factory_settings(use_empty=True)
    s = bpy.context.scene
    s.render.engine = 'CYCLES'
    s.cycles.device = 'CPU'
    return s


def to_bl(v):
    """게임 좌표(x 왼쪽, y 위, z 앞) → 블렌더 좌표. GLB 로 내보내면 다시 게임 좌표가 된다"""
    return np.stack([v[:, 0], -v[:, 2], v[:, 1]], 1)


def add(name, mesh, mats, slots=None, uv=None, parent=None, at=(0, 0, 0)):
    """mesh: surf.Mesh, mats: 재질(들), slots: 면마다 재질 번호, uv: 면 꼭짓점마다 (n,3,2)"""
    me = bpy.data.meshes.new(name)
    me.from_pydata(to_bl(mesh.v).tolist(), [], mesh.f.tolist())
    for m in mats if isinstance(mats, (list, tuple)) else [mats]:
        me.materials.append(m)
    if slots is not None:
        me.polygons.foreach_set('material_index', np.asarray(slots, np.int32))
    if uv is not None:
        me.uv_layers.new(name='UVMap').data.foreach_set('uv', np.asarray(uv, np.float32).ravel())
    me.polygons.foreach_set('use_smooth', np.ones(len(me.polygons), bool))
    me.normals_split_custom_set_from_vertices(to_bl(mesh.n).tolist())
    ob = bpy.data.objects.new(name, me)
    ob.location = to_bl(np.array([at], float))[0]
    bpy.context.scene.collection.objects.link(ob)
    ob.parent = parent
    return ob


def empty(name, at=(0, 0, 0), parent=None):
    ob = bpy.data.objects.new(name, None)
    ob.location = to_bl(np.array([at], float))[0]
    bpy.context.scene.collection.objects.link(ob)
    ob.parent = parent
    return ob


def pbr(name, color, rough=0.5, metal=0.0, coat=0.0, coat_rough=0.05, emit=None, strength=0, alpha=1.0, ior=1.5):
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    m.use_backface_culling = True  # GLB 에서 바깥 면만 그리게
    b = m.node_tree.nodes['Principled BSDF']
    b.inputs['Base Color'].default_value = (*color, 1)
    b.inputs['Roughness'].default_value = rough
    b.inputs['Metallic'].default_value = metal
    b.inputs['Coat Weight'].default_value = coat
    b.inputs['Coat Roughness'].default_value = coat_rough
    b.inputs['Alpha'].default_value = alpha
    b.inputs['IOR'].default_value = ior
    if emit:
        b.inputs['Emission Color'].default_value = (*emit, 1)
        b.inputs['Emission Strength'].default_value = strength
    return m


def studio(sun_deg=14):
    """노을빛 비슷한 확인용 조명과 바닥"""
    w = bpy.data.worlds.new('w')
    bpy.context.scene.world = w
    w.use_nodes = True
    nt = w.node_tree
    bg = nt.nodes['Background']
    geo = nt.nodes.new('ShaderNodeTexCoord')
    sep = nt.nodes.new('ShaderNodeSeparateXYZ')
    ramp = nt.nodes.new('ShaderNodeValToRGB')
    nt.links.new(geo.outputs['Generated'], sep.inputs[0])
    nt.links.new(sep.outputs['Z'], ramp.inputs[0])
    nt.links.new(ramp.outputs[0], bg.inputs[0])
    e = ramp.color_ramp.elements
    e[0].position, e[0].color = 0.0, (0.10, 0.08, 0.08, 1)
    e[1].position, e[1].color = 1.0, (0.16, 0.22, 0.42, 1)
    for p, c in ((0.02, (1.5, 0.8, 0.45, 1)), (0.16, (0.9, 0.62, 0.55, 1)), (0.45, (0.35, 0.36, 0.52, 1))):
        x = e.new(p); x.color = c
    sun = bpy.data.lights.new('sun', 'SUN')
    sun.energy, sun.angle, sun.color = 4.5, 0.02, (1, 0.72, 0.48)
    so = bpy.data.objects.new('sun', sun)
    so.rotation_euler = (np.radians(90 - sun_deg), 0, np.radians(35))
    bpy.context.scene.collection.objects.link(so)
    bpy.ops.mesh.primitive_plane_add(size=200)
    bpy.context.object.name = 'floor'
    bpy.context.object.data.materials.append(pbr('floor', (0.09, 0.085, 0.085), 0.75))


def shot(path, eye, target, lens=55, size=(800, 450), samples=24):
    """eye, target 은 게임 좌표"""
    from mathutils import Vector
    s = bpy.context.scene
    cam = s.camera
    if not cam:
        cam = bpy.data.objects.new('cam', bpy.data.cameras.new('cam'))
        s.collection.objects.link(cam)
        s.camera = cam
    a, b = (Vector(to_bl(np.array([p], float))[0]) for p in (eye, target))
    cam.location = a
    cam.rotation_euler = (b - a).to_track_quat('-Z', 'Y').to_euler()
    cam.data.lens = lens
    s.render.resolution_x, s.render.resolution_y = size
    s.cycles.samples = samples
    s.cycles.use_denoising = True
    s.cycles.max_bounces = 6
    s.view_settings.view_transform = 'AgX'
    s.view_settings.look = 'AgX - Medium High Contrast'
    s.render.filepath = path
    bpy.ops.render.render(write_still=True)


def sheet(paths, out, cols=2):
    from PIL import Image
    im = [Image.open(p).convert('RGB') for p in paths]
    w, h = im[0].size
    rows = -(-len(im) // cols)
    page = Image.new('RGB', (w * cols, h * rows))
    for i, x in enumerate(im):
        page.paste(x, ((i % cols) * w, (i // cols) * h))
    page.save(out)
