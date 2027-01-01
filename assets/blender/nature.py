"""자연물 묶음: 나무 4종, 덤불 2종, 풀, 바위 5종, 절벽 3종.

사용법: python nature.py look <그림 폴더> <모델 이름들>   확인용 그림
"""
import os
import sys
import numpy as np
import bpy
import bl
import nature_tex as T
import tree


SIZE = (400, 440)


def nodes(mat):
    nt = mat.node_tree
    return nt, nt.nodes['Principled BSDF']


def picture(nt, file, data=False):
    n = nt.nodes.new('ShaderNodeTexImage')
    n.image = bpy.data.images.load(os.path.join(bl.BUILD, file))
    if data: n.image.colorspace_settings.name = 'Non-Color'
    return n


def times(nt, a, b):
    m = nt.nodes.new('ShaderNodeVectorMath'); m.operation = 'MULTIPLY'
    nt.links.new(a, m.inputs[0]); nt.links.new(b, m.inputs[1])
    return m.outputs[0]


def vertex(nt, name='Col'):
    v = nt.nodes.new('ShaderNodeVertexColor'); v.layer_name = name
    return v.outputs[0]


def foliage_mat():
    m = bl.pbr('foliage', (1, 1, 1), .75); m.use_backface_culling = False
    nt, b = nodes(m)
    c = picture(nt, 'foliage_color.png')
    cut = nt.nodes.new('ShaderNodeMath'); cut.operation = 'GREATER_THAN'; cut.inputs[1].default_value = .4
    nt.links.new(c.outputs[1], cut.inputs[0]); nt.links.new(cut.outputs[0], b.inputs['Alpha'])
    col = times(nt, c.outputs[0], vertex(nt)); nt.links.new(col, b.inputs['Base Color'])
    nm = nt.nodes.new('ShaderNodeNormalMap'); nt.links.new(picture(nt, 'foliage_normal.png', True).outputs[0], nm.inputs[1]); nt.links.new(nm.outputs[0], b.inputs['Normal'])
    # 확인용 그림에서는 잎이 빛을 통과시키게 한다. 게임은 셰이더가 대신한다
    tr = nt.nodes.new('ShaderNodeBsdfTranslucent'); nt.links.new(times(nt, c.outputs[0], vertex(nt)), tr.inputs[0]); nt.links.new(nm.outputs[0], tr.inputs[1])
    hole = nt.nodes.new('ShaderNodeBsdfTransparent'); leaf = nt.nodes.new('ShaderNodeMixShader'); nt.links.new(cut.outputs[0], leaf.inputs[0]); nt.links.new(hole.outputs[0], leaf.inputs[1]); nt.links.new(tr.outputs[0], leaf.inputs[2])
    both = nt.nodes.new('ShaderNodeMixShader'); both.inputs[0].default_value = .5
    nt.links.new(b.outputs[0], both.inputs[1]); nt.links.new(leaf.outputs[0], both.inputs[2]); nt.links.new(both.outputs[0], nt.nodes['Material Output'].inputs[0])
    return m


def put(name, m, mat, size, at=(0, 0, 0)):
    """Part 를 올린다. shade 는 정점 색이 된다"""
    uv = np.stack([m.uv[:, 0] / size[0], 1 - m.uv[:, 1] / size[1]], 1)[m.f]
    assert np.isfinite(m.v).all() and np.isfinite(uv).all(), name
    ob = bl.add(name, m, mat, uv=uv, at=at)
    a = ob.data.color_attributes.new('Col', 'FLOAT_COLOR', 'POINT')
    s = getattr(m, 'shade', np.ones(len(m.v)))
    a.data.foreach_set('color', np.stack([s, s, s, np.ones(len(s))], 1).astype(np.float32).ravel())
    ob.data.color_attributes.active_color = a
    return ob


def look(out, names):
    bl.reset(); bl.studio(); mat = foliage_mat()
    bpy.context.scene.cycles.transparent_max_bounces = 32
    for i, name in enumerate(names):
        lv = tree.bush(*tree.BUSH[name]) if name in tree.BUSH else tree.tree(name)
        x = i * 200
        for k, m in enumerate(lv[:3]): put(f'{name}{k}', m, mat, (T.W, T.H), (x, 0, -k * 50))
        h = lv[0].v[:, 1].max(); files = []
        d = h * 1.75 + .6
        for j, a in enumerate((20, 110, 200, 290)):  # 앞, 옆, 뒤, 옆
            files.append(f'{out}/{name}_{j}.png'); r = np.radians(a)
            bl.shot(files[-1], (x + np.sin(r) * d, h * .32, np.cos(r) * d), (x, h * .5, 0), 42, SIZE, 6)
        files.append(f'{out}/{name}_4.png'); bl.shot(files[-1], (x + h * .38, min(1.6, h), -h * .5), (x, h * .62, 0), 35, SIZE, 6)
        files.append(f'{out}/{name}_5.png'); bl.shot(files[-1], (x + 1.2, 1.3, -1.7), (x, min(1.1, h * .5), 0), 40, SIZE, 6)
        for k in (1, 2):
            files.append(f'{out}/{name}_{5 + k}.png'); bl.shot(files[-1], (x + np.sin(.35) * d, h * .32, np.cos(.35) * d - k * 50), (x, h * .5, -k * 50), 42, SIZE, 6)
        bl.sheet(files, f'{out}/{name}.png', 4)
        print(name, '완료', flush=True)


def select(obs, active=None):
    bpy.ops.object.select_all(action='DESELECT')
    for o in obs: o.select_set(True)
    bpy.context.view_layer.objects.active = active or obs[0]


def stone_look(name, m):
    """촘촘한 돌에 칠할 정점 정보: (오목한 정도, 위를 보는 정도, 얼룩)"""
    from scipy.sparse import coo_matrix
    n = len(m.v); e = np.concatenate([m.f[:, [0, 1]], m.f[:, [1, 2]], m.f[:, [2, 0]]])
    a = coo_matrix((np.ones(len(e)), (e[:, 0], e[:, 1])), (n, n)).tocsr(); a = a + a.T
    a = a.multiply(1 / np.maximum(np.asarray(a.sum(1)).ravel(), 1)[:, None]).tocsr()
    w = m.v
    for _ in range(14): w = a @ w
    c = np.sum((w - m.v) * m.n, 1); c = c / (np.percentile(np.abs(c), 92) + 1e-9)
    up = m.n[:, 1]
    for _ in range(3): up = a @ up
    return np.stack([np.clip(.5 - c * .5, 0, 1), np.clip(up, 0, 1), np.ones(n)], 1)


def stone_high_mat(kind):
    """사진 질감을 상자처럼 여섯 방향에서 입히고, 갈라진 틈은 어둡게, 모서리는 밝게, 윗면에는 이끼와 먼지"""
    m = bpy.data.materials.new('high'); m.use_nodes = True
    nt, b = nodes(m)
    N = lambda t: nt.nodes.new('ShaderNode' + t)
    def math(op, a, v=None, c=None):
        k = N('Math'); k.operation = op; k.use_clamp = op == 'MULTIPLY_ADD'
        for i, x in enumerate((a, v, c)):
            if x is None: continue
            if isinstance(x, (int, float)): k.inputs[i].default_value = x
            else: nt.links.new(x, k.inputs[i])
        return k.outputs[0]
    def mix(f, a, c):
        k = N('Mix'); k.data_type = 'RGBA'; nt.links.new(f, k.inputs[0])
        for i, x in ((6, a), (7, c)):
            if isinstance(x, tuple): k.inputs[i].default_value = (*x, 1)
            else: nt.links.new(x, k.inputs[i])
        return k.outputs[2]
    tc = N('TexCoord'); mp = N('Mapping'); nt.links.new(tc.outputs['Object'], mp.inputs[0])
    k = .62 if kind == 'rock' else .24
    mp.inputs['Scale'].default_value = (k, k, k)
    t = picture(nt, f'{kind}_color.png'); t.projection = 'BOX'; t.projection_blend = .35; nt.links.new(mp.outputs[0], t.inputs[0])
    sep = N('SeparateColor'); nt.links.new(vertex(nt), sep.inputs[0])
    cav, up = sep.outputs[0], sep.outputs[1]
    n1 = N('TexNoise'); n1.inputs['Scale'].default_value = 2.2 if kind == 'rock' else .7; n1.inputs['Detail'].default_value = 8; nt.links.new(tc.outputs['Object'], n1.inputs['Vector'])
    n2 = N('TexNoise'); n2.inputs['Scale'].default_value = 9 if kind == 'rock' else 3; n2.inputs['Detail'].default_value = 9; n2.inputs['Roughness'].default_value = .68; nt.links.new(tc.outputs['Object'], n2.inputs['Vector'])
    col = times(nt, t.outputs[0], mix(n1.outputs[0], (1.02, .70, .50), (.62, .56, .50)))
    dark = N('CombineColor'); g = math('ADD', math('MULTIPLY', cav, 1.15), .42)
    for i in range(3): nt.links.new(g, dark.inputs[i])
    col = times(nt, col, dark.outputs[0])
    # 이끼: 위를 보는 곳의 얼룩. 마른 흙먼지: 움푹한 윗면
    lichen = math('MULTIPLY', math('MULTIPLY_ADD', n2.outputs[0], 9.0, -5.1), math('MULTIPLY_ADD', up, 1.5, -.15))
    col = mix(math('MULTIPLY', lichen, .62), col, (.215, .195, .105))
    moss = math('MULTIPLY', math('MULTIPLY_ADD', n1.outputs[0], 7.0, -3.9), math('MULTIPLY_ADD', up, 3.0, -1.7))
    col = mix(math('MULTIPLY', moss, .75), col, (.075, .085, .030))
    em = N('Emission'); nt.links.new(col, em.inputs[0]); nt.links.new(em.outputs[0], nt.nodes['Material Output'].inputs[0])
    return m


RIM = 2.5  # 절벽에서 이보다 뒤는 산속이라 만들지 않는다
SIZES = {'rock': (2048, 2048), 'cliff': (2048, 2048)}


def stones(kind):
    """촘촘한 돌을 줄이고, 펼쳐서, 색과 요철을 굽는다 → assets/build/{kind}_atlas_*.png, {kind}.npz"""
    import rock
    from PIL import Image
    from surf import Mesh
    s = bl.reset(); W, H = SIZES[kind]
    names = [n for n in rock.NAMES if n.startswith(kind)]
    hm = stone_high_mat(kind); lm = bl.pbr('low', (1, 1, 1))
    nt, _ = nodes(lm); target = nt.nodes.new('ShaderNodeTexImage'); nt.nodes.active = target
    high, low = [], []
    for i, n in enumerate(names):
        m = rock.build(n)
        look_ = stone_look(n, m)
        mid = m.v[m.f].mean(1); fn = np.cross(m.v[m.f[:, 1]] - m.v[m.f[:, 0]], m.v[m.f[:, 2]] - m.v[m.f[:, 0]]); fn /= np.linalg.norm(fn, axis=1)[:, None] + 1e-12
        hidden = (mid[:, 1] < -.12) & (fn[:, 1] < -.2) if kind == 'rock' else (mid[:, 2] < -RIM) | (fn[:, 1] < -.5) & (mid[:, 1] < -.6)
        x = i * 40
        m.shade = look_[:, 0]
        h = bl.add(n + '_high', m, hm, at=(x, 0, 0))
        a = h.data.color_attributes.new('Col', 'FLOAT_COLOR', 'POINT'); a.data.foreach_set('color', np.concatenate([look_, np.ones((len(look_), 1))], 1).astype(np.float32).ravel())
        l = bl.add(n, Mesh(m.v, m.f[~hidden], m.n), lm, at=(x, 0, 0))
        select([l]); d = l.modifiers.new('d', 'DECIMATE'); d.ratio = 4700 / len(l.data.polygons); bpy.ops.object.modifier_apply(modifier='d')
        bpy.ops.object.mode_set(mode='EDIT'); bpy.ops.mesh.select_all(action='SELECT'); bpy.ops.mesh.delete_loose(); bpy.ops.object.mode_set(mode='OBJECT')
        bpy.ops.mesh.customdata_custom_splitnormals_clear(); bpy.ops.object.shade_smooth()
        high.append(h); low.append(l)
    select(low); bpy.ops.object.mode_set(mode='EDIT'); bpy.ops.mesh.select_all(action='SELECT')
    bpy.ops.uv.smart_project(angle_limit=np.radians(62), island_margin=.003, area_weight=.3); bpy.ops.uv.select_all(action='SELECT')
    bpy.ops.uv.average_islands_scale(); bpy.ops.uv.pack_islands(margin=.003, rotate=True); bpy.ops.object.mode_set(mode='OBJECT')
    b = s.render.bake; b.use_selected_to_active = True; b.margin = 10; b.cage_extrusion = .06 if kind == 'rock' else .2; b.max_ray_distance = .3 if kind == 'rock' else .9
    maps = {}
    for typ, samples in (('EMIT', 4), ('NORMAL', 4), ('AO', 12)):
        im = bpy.data.images.new(typ, W, H, float_buffer=True); im.colorspace_settings.name = 'Non-Color'; target.image = im
        s.cycles.samples = samples; s.world = s.world or bpy.data.worlds.new('w'); s.world.light_settings.distance = .5 if kind == 'rock' else 1.6
        for i, (h, l) in enumerate(zip(high, low)):
            select([h, l], l); b.use_clear = i == 0
            for o in high: o.hide_render = o is not h
            bpy.ops.object.bake(type=typ)
        px = np.empty(W * H * 4, np.float32); im.pixels.foreach_get(px); maps[typ] = px.reshape(H, W, 4)[::-1, :, :3].copy()
    from roadside_tex import srgb
    ao = .25 + .75 * maps['AO'].mean(-1, keepdims=True)
    save = lambda a, f: Image.fromarray((np.clip(a, 0, 1) * 255 + .5).astype(np.uint8)).save(os.path.join(bl.BUILD, f))
    save(srgb(maps['EMIT'] * ao), f'{kind}_atlas_color.png'); save(maps['NORMAL'], f'{kind}_atlas_normal.png')
    out = {}
    for n, l in zip(names, low):
        me = l.data; me.calc_loop_triangles()
        get = lambda col, attr, k, t=np.float32: (lambda a: (col.foreach_get(attr, a), a)[1].reshape(-1, k))(np.empty(len(col) * k, t))
        v = get(me.vertices, 'co', 3); tv = get(me.loop_triangles, 'vertices', 3, np.int32); tl = get(me.loop_triangles, 'loops', 3, np.int32)
        uv = get(me.uv_layers[0].data, 'uv', 2); nn = get(me.vertices, 'normal', 3)
        back = lambda q: np.stack([q[:, 0], q[:, 2], -q[:, 1]], 1)
        out[n + '_v'], out[n + '_n'], out[n + '_f'], out[n + '_uv'] = back(v), back(nn), tv, uv[tl]
        print(n, len(tv), flush=True)
    np.savez(os.path.join(bl.BUILD, f'{kind}.npz'), **out)


def stone_mat(kind):
    m = bl.pbr(kind, (1, 1, 1), .9); nt, b = nodes(m)
    nt.links.new(picture(nt, f'{kind}_atlas_color.png').outputs[0], b.inputs['Base Color'])
    nm = nt.nodes.new('ShaderNodeNormalMap'); nt.links.new(picture(nt, f'{kind}_atlas_normal.png', True).outputs[0], nm.inputs[1]); nt.links.new(nm.outputs[0], b.inputs['Normal'])
    return m


def load_stone(kind):
    from surf import Mesh
    z = np.load(os.path.join(bl.BUILD, f'{kind}.npz'))
    return {k[:-2]: (Mesh(z[k], z[k[:-2] + '_f'], z[k[:-2] + '_n']), z[k[:-2] + '_uv']) for k in z.files if k.endswith('_v')}


def look_stones(out, kind):  # 한 번에 하나씩 보여 준다
    bl.reset(); bl.studio(); mat = stone_mat(kind)
    for i, (n, (m, uv)) in enumerate(load_stone(kind).items()):
        x = i * 15; ob = bl.add(n, m, mat, uv=uv, at=(x, 0, 0)); R = np.abs(m.v).max(); files = []
        for j, a in enumerate((25, 115, 205, 320) if kind == 'rock' else (0, 45, 75, 320)):
            r = np.radians(a); files.append(f'{out}/{n}_{j}.png')
            bl.shot(files[-1], (x + np.sin(r) * R * 2.9, R * .75, np.cos(r) * R * 2.9), (x, m.v[:, 1].max() * .42, 0), 45, (380, 300), 6)
        ob.hide_render = True; bl.sheet(files, f'{out}/{n}.png', 4); print(n, '완료', flush=True)


CELL, GRID = 256, 4  # 빌보드 한 칸의 픽셀, 한 줄의 칸 수


def billboards():
    """먼 나무용 그림. 나무마다 네 방향에서 찍은 색과 법선. 가로 = 방향, 세로 = 나무 종류"""
    import json
    bl.reset()
    m = bpy.data.materials.new('flat'); m.use_nodes = True
    nt = m.node_tree; nt.nodes.clear(); N = lambda t: nt.nodes.new('ShaderNode' + t)
    c = picture(nt, 'foliage_color.png'); cut = N('Math'); cut.operation = 'GREATER_THAN'; cut.inputs[1].default_value = .4; nt.links.new(c.outputs[1], cut.inputs[0])
    em, hole, mix, out = N('Emission'), N('BsdfTransparent'), N('MixShader'), N('OutputMaterial')
    col = times(nt, c.outputs[0], vertex(nt)); nor = vertex(nt, 'Nor')
    for a, b in ((cut.outputs[0], mix.inputs[0]), (hole.outputs[0], mix.inputs[1]), (em.outputs[0], mix.inputs[2]), (mix.outputs[0], out.inputs[0])): nt.links.new(a, b)
    bpy.context.scene.cycles.transparent_max_bounces = 64
    V, F, U, S, Q, n, size = [], [], [], [], [], 0, {}
    for row, name in enumerate(tree.SPEC):
        t = tree.tree(name)[0]; keep = t.v[:, 1] > -.5
        h = t.v[:, 1].max() + .15; w = 2 * np.hypot(t.v[:, 0], t.v[:, 2])[keep].max() + .1
        size[name] = [round(float(w), 3), round(float(h), 3)]
        for k in range(4):
            a = k * np.pi / 2; turn = lambda q: np.stack([q[:, 0] * np.cos(a) - q[:, 2] * np.sin(a), q[:, 1], q[:, 0] * np.sin(a) + q[:, 2] * np.cos(a)], 1)
            v = turn(t.v) / [w, h, w]; v[:, 1] = np.maximum(v[:, 1], 0)
            V.append(v + [k - 1.5, 1 - row, 0]); Q.append(turn(t.n)); F.append(t.f + n); S.append(t.shade); n += len(v)
            U.append(np.stack([t.uv[:, 0] / T.W, 1 - t.uv[:, 1] / T.H], 1)[t.f])
    V, F, U, S, Q = map(np.concatenate, (V, F, U, S, Q))
    ob = T.plain_mesh('all', V, F, m); ob.data.uv_layers.new(name='UVMap').data.foreach_set('uv', U.astype(np.float32).ravel())
    T.set_color(ob, np.stack([S, S, S], 1))
    at = ob.data.color_attributes.new('Nor', 'FLOAT_COLOR', 'POINT'); at.data.foreach_set('color', np.concatenate([Q * .5 + .5, np.ones((len(Q), 1))], 1).astype(np.float32).ravel())
    path = os.path.join(bl.BUILD, 'bill.exr'); px = CELL * GRID
    nt.links.new(col, em.inputs[0]); A = T.snap(path, px, px, 4, (0, 0), 48)
    nt.links.new(nor, em.inputs[0]); B = T.snap(path, px, px, 4, (0, 0), 24)
    from roadside_tex import srgb
    a = A[..., 3]; rgb = np.zeros((px, px, 4)); nn = np.zeros((px, px, 3))
    for j in range(GRID):  # 칸마다 따로 번지게 해야 옆 나무의 색이 섞이지 않는다
        for i in range(GRID):
            b = np.s_[j * CELL:(j + 1) * CELL, i * CELL:(i + 1) * CELL]
            rgb[b][..., :3] = srgb(T.bleed(A[b][..., :3], a[b])); nn[b] = T.bleed(B[b][..., :3], a[b])
    rgb[..., 3] = np.clip(a * 1.15, 0, 1)
    T.save(rgb, 'billboard_color.png'); T.save(nn, 'billboard_normal.png')
    print('BILLBOARDS', json.dumps(size))


def grass(blades, steps, width, seed=4):
    """풀 한 포기. 높이 1 짜리라서 게임이 키를 정한다"""
    from surf import Mesh
    r = np.random.default_rng(seed); V, F, n = [], [], 0
    for b in range(blades):
        a = b * 2.39996 + r.uniform(-.4, .4); d = np.array([np.cos(a), 0, np.sin(a)]); s = np.array([-d[2], 0, d[0]])
        root = d * r.uniform(.01, .14); tall = [1, .82, .93, .66, .74, .55, .88, .6][b % 8]; bend = r.uniform(.12, .42)
        t = np.linspace(0, 1, steps + 1)
        mid = root + np.outer(t ** 1.8 * bend, d) + np.outer(t * tall * (1 - .18 * bend * t), [0, 1, 0])
        w = width * (1 - t ** 2.2) * (.75 + .5 * t)
        v = np.concatenate([np.stack([mid[:-1] - s * w[:-1, None], mid[:-1] + s * w[:-1, None]], 1).reshape(-1, 3), mid[-1:]])
        f = [q for i in range(steps - 1) for q in ((2 * i, 2 * i + 1, 2 * i + 2), (2 * i + 2, 2 * i + 1, 2 * i + 3))] + [(2 * steps - 2, 2 * steps - 1, 2 * steps)]
        V.append(v); F.append(np.array(f) + n); n += len(v)
    v = np.concatenate(V)
    return Mesh(v, np.concatenate(F), np.tile([0, 1., 0], (len(v), 1)))


GRASS = {'grass': (6, 3, .0095), 'grass_mid': (3, 2, .015), 'grass_far': (2, 1, .024)}


def export():
    """assets/build/nature_raw.glb. 세밀함마다 이름 뒤에 _mid, _far 를 붙인다"""
    from PIL import Image
    bl.reset(); obs = []
    fm = bl.pbr('foliage', (1, 1, 1)); fm.use_backface_culling = False
    for name, lv in tree.build().items():
        for m, k in zip(lv, ('', '_mid', '_far', '_shadow')): obs.append(put(name + k, m, fm, (T.W, T.H)))
    for kind in ('rock', 'cliff'):
        mat = bl.pbr(kind, (1, 1, 1), .92)
        for n, (m, uv) in load_stone(kind).items():
            for k in ('', '_mid', '_far'): obs.append(bl.add(n + k, m, mat, uv=uv))
            if kind == 'cliff':  # 뒤쪽의 열린 가장자리. 게임은 이 점들이 땅속에 있는 자리에만 놓는다
                e = np.sort(np.concatenate([m.f[:, [0, 1]], m.f[:, [1, 2]], m.f[:, [2, 0]]]), 1)
                key = np.round(m.v * 500).astype(int); _, same = np.unique(key, axis=0, return_inverse=True); same = same.ravel()
                u, c = np.unique(np.sort(same[e], 1), axis=0, return_counts=True)
                first = np.zeros(same.max() + 1, int); first[same] = np.arange(len(same))
                p = m.v[first[np.unique(u[c == 1])]]; p = p[p[:, 1] > -.4]
                print('RIM', n, np.round(p[tree.spread(p, 14)], 2).tolist(), 'size', np.round([m.v[:, 0].max() - m.v[:, 0].min(), m.v[:, 1].max(), m.v[:, 2].max()], 2).tolist())
    board = bl.pbr('billboard', (1, 1, 1))
    from surf import Mesh
    quad = Mesh([(-.5, 0, 0), (.5, 0, 0), (.5, 1, 0), (-.5, 1, 0)], [(0, 1, 2), (0, 2, 3)], np.tile([0, 0, 1.], (4, 1)))
    obs.append(bl.add('billboard', quad, board, uv=(quad.v[quad.f][:, :, :2] + [.5, 0])))
    obs.append(bl.add('ground', quad, bl.pbr('ground', (1, 1, 1)), uv=(quad.v[quad.f][:, :, :2] + [.5, 0])))  # 게임이 산비탈에 입힐 그림을 나르는 판
    for n, a in GRASS.items():
        g = grass(*a); obs.append(bl.add(n, g, fm, uv=np.zeros((len(g.f), 3, 2)))); print(n, len(g.f))
    select(obs)
    bpy.ops.export_scene.gltf(filepath=os.path.join(bl.BUILD, 'nature_raw.glb'), use_selection=True, export_yup=True, export_vertex_color='ACTIVE', export_image_format='NONE', export_tangents=False)
    for f, px in (('foliage_normal', (1024, 768)), ('rock_atlas_normal', (1024, 1024)), ('cliff_atlas_normal', (1024, 1024)), ('billboard_normal', (512, 512))):
        Image.open(os.path.join(bl.BUILD, f + '.png')).resize(px, Image.BOX).save(os.path.join(bl.BUILD, f + '_s.png'))


if __name__ == '__main__':
    a = sys.argv[1:]
    if a[0] == 'look': look(a[1], a[2:])
    if a[0] == 'bake':
        for k in a[1:]: stones(k)
    if a[0] == 'stones': look_stones(a[1], a[2])
    if a[0] == 'billboards': billboards()
    if a[0] == 'export': export()
