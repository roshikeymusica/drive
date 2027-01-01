"""자연물이 나눠 쓰는 그림: 잎 뭉치와 나무껍질(2048x1536), 바위, 절벽.

잎 뭉치는 바늘잎과 잎사귀를 하나하나 모델로 만들어 위에서 찍은 그림이다.
  위 1024줄: 512 칸 8개 (소나무 2, 사이프러스 2, 참나무 2, 덤불 2)
  아래 512줄: 소나무 껍질, 회색 껍질 (가로로 이어진다. 가로가 줄기 방향)
"""
import os
import numpy as np
import bpy
from PIL import Image
from scipy.ndimage import distance_transform_edt, gaussian_filter
import bl
import polyhaven
from roadside_tex import linear, srgb
from surf import unit

W, H = 2048, 1536
CELLS = {'pine': (0, 1), 'cypress': (2, 3), 'oak': (4, 5), 'bush': (6, 7)}
BARK = {'pine': 1024, 'grey': 1280}


class Strips:
    """가늘고 긴 잎과 가지를 모은다. 좌표는 칸 안의 -0.5..0.5, z 가 보는 쪽"""

    def __init__(self, seed):
        self.r = np.random.default_rng(seed)
        self.v, self.f, self.c, self.n = [], [], [], 0

    def blade(self, a, d, length, width, color, curl=0.0, steps=4, tip=.15, fold=0.0, belly=.45):
        """a 에서 d 쪽으로 뻗는 잎 하나"""
        d = unit(np.asarray(d, float)); a = np.asarray(a, float)
        side = np.cross(d, [0, 0, 1.]); side = side / max(np.linalg.norm(side), 1e-6)
        up = np.cross(side, d)
        t = np.linspace(0, 1, steps)
        w = width * np.maximum(np.sin(np.pi * np.clip(t / (2 * belly), 0, .5)) * (t < belly) + np.cos(np.pi / 2 * np.clip((t - belly) / (1 - belly), 0, 1)) * (t >= belly), tip)
        mid = a + d * (t * length)[:, None] + (up * curl * length) * (t ** 2)[:, None]
        cols = 3 if fold else 2
        rows = [mid - side * w[:, None], mid + side * w[:, None]] if not fold else [mid - side * w[:, None] + up * (w * fold)[:, None], mid, mid + side * w[:, None] + up * (w * fold)[:, None]]
        v = np.stack(rows, 1).reshape(-1, 3)
        i = np.arange(steps - 1)[:, None] * cols + np.arange(cols - 1)[None]
        i = i.ravel()
        f = np.concatenate([np.stack([i, i + 1, i + cols + 1], 1), np.stack([i, i + cols + 1, i + cols], 1)])
        shade = np.repeat(.82 + .36 * t, cols)[:, None]
        self.v.append(v); self.f.append(f + self.n); self.c.append(np.asarray(color) * shade); self.n += len(v)

    def twig(self, pts, w0, w1, color):
        p = np.asarray(pts, float)
        for i in range(len(p) - 1):
            k = i / max(len(p) - 1, 1)
            self.blade(p[i], p[i + 1] - p[i], np.linalg.norm(p[i + 1] - p[i]) * 1.08, w0 + (w1 - w0) * k, color, tip=.9, steps=3)


def pick(r, colors):
    return np.array(colors[r.integers(len(colors))]) * r.uniform(.75, 1.25)


def bent(r, a, ang, length, n=6, wob=.12):
    p = [np.array(a, float)]
    for _ in range(n):
        ang += r.normal(0, wob)
        p.append(p[-1] + np.array([np.sin(ang), np.cos(ang), r.normal(0, .15)]) * length / n)
    return np.array(p), ang


def pine(seed):
    s = Strips(seed); r = s.r
    bark = (.075, .045, .028)
    needle = [(.050, .078, .026), (.062, .090, .028), (.040, .066, .026), (.080, .098, .030)]
    main, _ = bent(r, (0, -.49, 0), r.uniform(-.1, .1), .62)
    twigs = [main]
    for i, t in enumerate((1, 1, 2, 2, 3, 3, 4, 4, 5, 5)):
        side = 1 if i % 2 else -1
        twigs.append(bent(r, main[t], side * r.uniform(.6, 1.15), r.uniform(.20, .34) * (1.15 - t * .07), 4)[0])
    for p in twigs:
        s.twig(p, .0065, .0035, bark)
    for p in twigs:
        d = unit(p[-1] - p[-2])
        n = 190
        for k in range(n):
            back = r.uniform(0, 1) ** 1.3
            j = (len(p) - 1) * (1 - back * .75); i = min(int(j), len(p) - 2)
            a = p[i] + (p[i + 1] - p[i]) * (j - i)
            spread = r.uniform(.25, 1.15) * (.45 + .55 * back + .1)
            az = r.uniform(0, 2 * np.pi)
            side = np.array([d[1], -d[0], 0])
            dd = d * np.cos(spread) + (side * np.cos(az) + np.array([0, 0, 1]) * np.sin(az)) * np.sin(spread)
            col = pick(r, needle) * (.62 + .38 * (1 - back)) if r.uniform() > .025 else np.array((.16, .085, .03))
            s.blade(a, dd, r.uniform(.095, .15), .0021, col, curl=r.normal(0, .12), steps=3, tip=.35, belly=.3)
    return s


def cypress(seed):
    s = Strips(seed); r = s.r
    col = [(.036, .060, .026), (.046, .074, .028), (.030, .050, .025), (.058, .080, .030)]
    def spray(a, ang, length, depth, z):
        p, _ = bent(r, (a[0], a[1], z), ang, length, 7, .07)
        s.twig(p, .0095 - depth * .0017, .0065 - depth * .0008, pick(r, col) * (.7 + .15 * depth))
        if depth == 3: return
        n = [11, 8, 6][depth]
        for i in range(n):
            t = .12 + .86 * i / n
            j = t * (len(p) - 1); k = min(int(j), len(p) - 2)
            side = 1 if i % 2 else -1
            spray(p[k] + (p[k + 1] - p[k]) * (j - k), ang + side * r.uniform(.45, .8), length * (1 - t * .55) * [.44, .42, .40][depth], depth + 1, z + r.normal(0, .02))
    for x, a, l in ((0, 0, .95), (-.13, -.22, .78), (.14, .2, .80), (-.05, -.42, .6), (.06, .45, .6), (-.1, -.1, .7), (.1, .32, .72), (-.08, -.33, .72)):
        spray((x * .6, -.48), a + r.normal(0, .05), l, 0, r.uniform(-.05, .05))
    return s


def leafy(seed, leaf, count, size, width, bark, arms):
    s = Strips(seed); r = s.r
    main, _ = bent(r, (0, -.49, 0), r.uniform(-.15, .15), .72)
    twigs = [main]
    for i in range(arms):
        t = 1 + i * 4 // arms
        twigs.append(bent(r, main[t], (1 if i % 2 else -1) * r.uniform(.5, 1.2), r.uniform(.24, .42) * (1.1 - t * .06), 5)[0])
    for p in twigs:
        s.twig(p, .007, .003, bark)
    for _ in range(count):
        p = twigs[r.integers(len(twigs))]
        j = r.uniform(.2, 1) ** .7 * (len(p) - 1); i = min(int(j), len(p) - 2)
        a = p[i] + (p[i + 1] - p[i]) * (j - i); d = unit(p[i + 1] - p[i])
        ang = r.choice([-1, 1]) * r.uniform(.3, 1.3)
        dd = np.array([d[0] * np.cos(ang) - d[1] * np.sin(ang), d[0] * np.sin(ang) + d[1] * np.cos(ang), r.normal(0, .45)])
        k = .6 + .4 * np.clip(np.linalg.norm(a[:2] - [0, -.4]) / .8, 0, 1)
        s.blade(a, dd, size * r.uniform(.7, 1.25), size * width * r.uniform(.8, 1.15), pick(r, leaf) * k, curl=r.normal(-.1, .2), steps=6, tip=.02, fold=r.uniform(-.1, .55), belly=.5)
    return s


def sprigs():
    oak = [(.060, .078, .026), (.075, .092, .030), (.048, .066, .028), (.095, .100, .034)]
    bush = [(.110, .110, .038), (.090, .100, .036), (.135, .120, .042), (.075, .088, .036)]
    return [pine(1), pine(2), cypress(3), cypress(4),
            leafy(5, oak, 300, .092, .24, (.07, .055, .042), 13), leafy(6, oak, 300, .092, .24, (.07, .055, .042), 13),
            leafy(7, bush, 620, .060, .20, (.10, .065, .04), 16), leafy(8, bush, 620, .060, .20, (.10, .065, .04), 16)]


def emit_material():
    """빛 계산 없이 색이나 법선을 그대로 찍는 재질"""
    m = bpy.data.materials.new('emit'); m.use_nodes = True
    nt = m.node_tree; nt.nodes.clear()
    out, em = nt.nodes.new('ShaderNodeOutputMaterial'), nt.nodes.new('ShaderNodeEmission')
    at = nt.nodes.new('ShaderNodeVertexColor'); at.layer_name = 'Col'
    nt.links.new(at.outputs[0], em.inputs[0]); nt.links.new(em.outputs[0], out.inputs[0])
    return m


def snap(path, w, h, width, center, samples=16):
    """똑바로 내려다보는 정투영 사진. 투명 배경, 색 변환 없음"""
    s = bpy.context.scene
    cam = bpy.data.objects.new('ortho', bpy.data.cameras.new('ortho'))
    s.collection.objects.link(cam); s.camera = cam
    cam.data.type = 'ORTHO'; cam.data.ortho_scale = width
    cam.location = (*center, 20); cam.data.clip_end = 60
    s.render.resolution_x, s.render.resolution_y = w, h
    s.render.film_transparent = True
    s.cycles.samples = samples; s.cycles.use_denoising = False; s.cycles.max_bounces = 0
    s.view_settings.view_transform = 'Raw'
    s.render.image_settings.file_format = 'OPEN_EXR'; s.render.image_settings.color_depth = '32'; s.render.image_settings.color_mode = 'RGBA'
    s.render.filepath = path
    bpy.ops.render.render(write_still=True)
    im = bpy.data.images.load(path); im.colorspace_settings.name = 'Non-Color'
    px = np.empty(w * h * 4, np.float32); im.pixels.foreach_get(px)
    bpy.data.images.remove(im); bpy.data.objects.remove(cam)
    px = px.reshape(h, w, 4)[::-1].copy()
    px[..., :3] /= np.maximum(px[..., 3:], 1e-4)
    return px


def bleed(rgb, alpha):
    """투명한 곳에 가장 가까운 잎의 색을 번지게 해 둘레에 검은 테가 생기지 않게 한다"""
    i = distance_transform_edt(alpha < .3, return_distances=False, return_indices=True)
    return rgb[i[0], i[1]]


def plain_mesh(name, v, f, mat):
    me = bpy.data.meshes.new(name)
    me.from_pydata(np.asarray(v).tolist(), [], np.asarray(f).tolist())
    me.materials.append(mat)
    ob = bpy.data.objects.new(name, me); bpy.context.scene.collection.objects.link(ob)
    return ob


def set_color(ob, c):
    me = ob.data
    a = me.color_attributes.get('Col') or me.color_attributes.new('Col', 'FLOAT_COLOR', 'POINT')
    a.data.foreach_set('color', np.concatenate([c, np.ones((len(c), 1))], 1).astype(np.float32).ravel()); me.update()


def save(a, name):
    Image.fromarray((np.clip(a, 0, 1) * 255 + .5).astype(np.uint8)).save(os.path.join(bl.BUILD, name))


def foliage():
    bl.reset(); m = emit_material()
    V, F, C, n = [], [], [], 0
    for i, s in enumerate(sprigs()):
        v = np.concatenate(s.v)
        lo, hi = v[:, :2].min(0), v[:, :2].max(0)  # 칸을 꽉 채운다. 밑동은 아래 가운데
        half = np.abs(v[:, 0]).max()
        v[:, 0] *= .49 / half; v[:, 1] = -.49 + (v[:, 1] - lo[1]) * .98 / (hi[1] - lo[1])
        V.append(v + [i % 4 - 1.5, .5 - i // 4, 0]); F.append(np.concatenate(s.f) + n); C.append(np.concatenate(s.c)); n += len(v)
    V, F, C = np.concatenate(V), np.concatenate(F), np.concatenate(C)
    ob = plain_mesh('sprigs', V, F, m); set_color(ob, C)
    path = os.path.join(bl.BUILD, 'snap.exr')
    px = snap(path, 2048, 1024, 4, (0, 0))
    fn = np.cross(V[F[:, 1]] - V[F[:, 0]], V[F[:, 2]] - V[F[:, 0]])
    nn = np.zeros_like(V)
    for k in range(3): np.add.at(nn, F[:, k], fn)
    nn = unit(nn); nn[nn[:, 2] < 0] *= -1
    set_color(ob, nn * .5 + .5)
    no = snap(path, 2048, 1024, 4, (0, 0), 8)
    a = px[..., 3]
    col, nor = np.zeros((H, W, 4)), np.zeros((H, W, 3))
    col[:1024, :, :3] = srgb(bleed(px[..., :3], a)); col[:1024, :, 3] = np.clip(a * 1.25, 0, 1)
    nor[:1024] = bleed(no[..., :3], a)
    for y, name, tint, gain in ((1024, 'pine_bark', (.86, .90, .92), .78), (1280, 'bark_willow_02', (.95, .95, .95), .50)):
        for dst, kind in ((col, 'diff'), (nor, 'nor_gl')):
            t = polyhaven.get(name, kind)
            im = np.asarray(Image.fromarray((np.rot90(t, 1) * 255).astype(np.uint8)).resize((512, 512), Image.LANCZOS), float) / 255
            if kind == 'diff':
                lin = linear(im); g = lin.mean(-1, keepdims=True)
                flat = gaussian_filter(g, (60, 60, 0), mode='wrap')
                im = srgb((lin * .5 + g * .5) * (g.mean() / flat) ** .8 * np.array(tint) * gain)
            else:  # 그림을 돌렸으니 법선도 돌린다
                x, yy = im[..., 0] - .5, im[..., 1] - .5
                im = np.stack([.5 - yy, .5 + x, im[..., 2]], -1)
            dst[y:y + 256, :, :3] = np.tile(im[:256], (1, 4, 1))
    col[1024:, :, 3] = 1
    save(col, 'foliage_color.png'); save(nor, 'foliage_normal.png')


def stones():
    for out, name, keep in (('rock', 'rock_face_03', .55), ('cliff', 'cliff_side', .8)):
        lin = linear(polyhaven.get(name))
        g = lin.mean(-1, keepdims=True); flat = gaussian_filter(g, (110, 110, 0), mode='wrap')
        lin = (lin * keep + g * (1 - keep)) * (g.mean() / flat) ** .7
        save(srgb(lin / lin.mean((0, 1)) * .30), f'{out}_color.png')  # 평균을 0.3 으로 맞춰 게임에서 원하는 색으로 물들인다
        save(polyhaven.get(name, 'nor_gl'), f'{out}_normal.png')


if __name__ == '__main__':
    foliage(); stones()
