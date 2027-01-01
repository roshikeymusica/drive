"""그늘(AO)과 흙먼지를 실제 데이터로 굽는다. 블렌더 전용 재질은 GLB 로 넘어가지 않기 때문"""
import os
import bpy
import numpy as np
from scipy.ndimage import gaussian_filter
import bl

W, H = 2048, 1024


def _bake(ob, mat, kind, image, samples):
    nt = mat.node_tree
    node = nt.nodes.new('ShaderNodeTexImage')
    node.image = image
    nt.nodes.active = node
    bpy.ops.object.select_all(action='DESELECT')
    ob.select_set(True)
    bpy.context.view_layer.objects.active = ob
    s = bpy.context.scene
    s.cycles.samples = samples
    bpy.ops.object.bake(type=kind, margin=12, use_clear=True)
    nt.nodes.remove(node)
    px = np.empty(W * H * 4, np.float32)
    image.pixels.foreach_get(px)
    return px.reshape(H, W, 4)[..., :3]  # 아래 줄이 먼저


def run(paint, mat, trims, color):
    from PIL import Image
    scene = bpy.context.scene
    world_ao = bpy.context.scene.world.light_settings
    world_ao.distance = 0.6
    ao = _bake(paint, mat, 'AO', bpy.data.images.new('ao', W, H, float_buffer=True), 48)[..., 0]

    # 위치를 구워 두면 먼지를 차의 실제 자리에 맞춰 그릴 수 있다
    nt = mat.node_tree
    out = nt.nodes['Material Output']
    old = out.inputs['Surface'].links[0].from_socket
    geo, em = nt.nodes.new('ShaderNodeNewGeometry'), nt.nodes.new('ShaderNodeEmission')
    half = nt.nodes.new('ShaderNodeVectorMath'); half.operation = 'MULTIPLY_ADD'
    half.inputs[1].default_value = (.2, .2, .2); half.inputs[2].default_value = (.5, .5, .5)
    nt.links.new(geo.outputs['Position'], half.inputs[0]); nt.links.new(half.outputs[0], em.inputs[0]); nt.links.new(em.outputs[0], out.inputs['Surface'])
    img = bpy.data.images.new('pos', W, H, float_buffer=True); img.colorspace_settings.name = 'Non-Color'
    p = (_bake(paint, mat, 'EMIT', img, 1) - .5) / .2
    nt.links.new(old, out.inputs['Surface'])
    y, z = p[..., 2], -p[..., 1]

    rng = np.random.default_rng(7)
    def noise(s, sx=None):
        g = gaussian_filter(rng.standard_normal((H, W)), (s, sx or s), mode='wrap')
        return g / g.std()
    low = np.clip((.52 - y) / .38, 0, 1) ** 1.6
    behind = sum(np.exp(-(((z - (a - .62)) / .30) ** 2)) for a in (1.3, -1.3)) * np.clip((.62 - y) / .4, 0, 1)
    tail = np.clip((-z - 1.95) / .25, 0, 1) * np.clip((.85 - y) / .5, 0, 1)
    dust = np.clip((low * .24 + behind * .18 + tail * .13) * (1 + .16 * noise(30, 50) + .08 * noise(5)), 0, .6)
    dust = np.clip(dust + np.clip(noise(40) * .02 + noise(2.5) * .008, 0, .05), 0, 1)
    ao = np.clip(ao, 0, 1)

    rgb = np.array(color)[None, None] * (1 - dust[..., None]) + np.array([.17, .115, .08]) * dust[..., None]
    srgb = np.where(rgb < .0031308, rgb * 12.92, 1.055 * np.power(np.maximum(rgb, 1e-6), 1 / 2.4) - .055)
    rough = np.clip(.34 + .05 * noise(6) * .3 + dust * .9, .2, 1)
    # R 은 그늘이면서 클리어코트 세기로도 쓴다: 먼지 낀 곳과 구석은 덜 반짝인다
    orm = np.stack([ao * (1 - dust * .9), rough, .55 * (1 - dust)], -1)
    save = lambda a, n: Image.fromarray((np.clip(a[::-1], 0, 1) * 255 + .5).astype(np.uint8)).save(os.path.join(bl.BUILD, n))
    save(srgb, 'car_paint_color.png'); save(orm, 'car_paint_orm.png')

    # 나머지 부품의 그늘은 정점 색에 곱한다
    for ob in trims:
        me = ob.data
        ca = me.color_attributes.new('AO', 'FLOAT_COLOR', 'POINT')
        me.color_attributes.active_color = ca
        bpy.ops.object.select_all(action='DESELECT')
        ob.select_set(True); bpy.context.view_layer.objects.active = ob
        scene.cycles.samples = 32
        bpy.ops.object.bake(type='AO', target='VERTEX_COLORS')
        a, c = (np.empty(len(me.vertices) * 4, np.float32) for _ in range(2))
        ca.data.foreach_get('color', a)
        col = me.color_attributes['Col']; col.data.foreach_get('color', c)
        k = np.repeat(.25 + .75 * np.clip(a[0::4], 0, 1), 4); k[3::4] = 1
        col.data.foreach_set('color', c * k)
        me.color_attributes.remove(ca)
        me.color_attributes.active_color = me.color_attributes['Col']
        me.color_attributes.render_color_index = me.color_attributes.active_color_index
