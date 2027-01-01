"""오리지널 스포츠 쿠페. 실행: python car.py [렌더링을 저장할 폴더]
부품 이름은 src/vehicle/carModel.ts 와 약속한 것: body, brake_light, wheel_XX, caliper_XX
"""
import sys, os, time
sys.path.insert(0, os.path.dirname(__file__))
from surf import *
import car_shape as C
import bl
import bpy

# 잡다한 부품의 재질: 색, 거칠기, 금속성, 얼룩 세기. 색은 정점에, 나머지는 작은 팔레트 그림에 담는다
SWATCH = {
    'plastic': ((.022, .022, .024), .62, 0, .5),
    'gloss': ((.010, .010, .011), .16, 0, .2),
    'gap': ((.003, .003, .003), .9, 0, 0),
    'rubber': ((.020, .019, .019), .88, 0, 1.0),
    'rim': ((.30, .29, .28), .30, 1, .7),
    'steel': ((.42, .40, .38), .34, 1, .9),
    'chrome': ((.75, .74, .73), .10, 1, .2),
    'bronze': ((.50, .17, .03), .42, .6, .4),
    'cloth': ((.035, .030, .030), .92, 0, .2),
    'tan': ((.22, .10, .05), .60, 0, .3),
    'plate': ((.62, .60, .55), .5, 0, .6),
    'well': ((.008, .008, .008), .95, 0, .3),
}
NAMES = list(SWATCH)


class Kit:
    """재질 이름을 달아 모은 부품들"""
    def __init__(self):
        self.parts = []

    def add(self, mat, *meshes):
        for m in meshes:
            self.parts.append((mat, m))

    def build(self):
        mesh = join([m for _, m in self.parts])
        slot = np.concatenate([np.full(len(m.v), NAMES.index(k)) for k, m in self.parts])
        return mesh, slot


def recess(patch, depth, lip=None):
    """영역을 안으로 밀어 넣고 둘레에 벽을 세운다"""
    d = np.array(depth, float)
    wall = walls(patch, lambda v, n: v + d)
    return Mesh(patch.v + d, patch.f, patch.n), wall


def body_parts(h):
    m = surface(C.shell, (0, .05, -2.35), (1.05, 1.32, 2.35), h, half=True)
    P = {}
    _, m = split(m, C.arches(m.v), C.shell)
    for k in ('windshield', 'rear_glass', 'side_glass'):
        fn = getattr(C, k)
        w, m = split(m, fn(m.v), C.shell)
        P[k], P[k + '_rim'] = split(w, fn(w.v) + (.016 if k == 'side_glass' else .030), C.shell)
    for k in ('headlight', 'grille', 'side_intake', 'vent', 'tail_bar', 'plate', 'tail_panel'):
        P[k], m = split(m, getattr(C, k)(m.v), C.shell)
    P['black'], m = split(m, C.black_lower(m.v), C.shell)
    gaps, w = [], .0024
    for fn, alive in C.seams():
        outer_in, out = split(m, fn(m.v) - w, C.shell)
        strip, inner = split(outer_in, -fn(outer_in.v) - w, C.shell)
        ok = alive(strip.v[strip.f].mean(1))
        gaps.append(strip.pick(ok))
        m = join([out, inner, strip.pick(~ok)])
    P['seam'], P['paint'] = join(gaps), m
    return P


def make_wheel():
    k = Kit()
    half = [(.098, .3395), (.118, .328), (.129, .305), (.130, .285), (.124, .262), (.112, .247)]
    tread = [(-.098, .3395)]
    for g in (-.060, -.021, .021, .060):
        tread += [(g - .006, .340), (g - .0045, .3325), (g + .0045, .3325), (g + .006, .340)]
    tire = lathe([(-x, r) for x, r in half[::-1]][:-1] + tread + half, 96, 50)
    k.add('rubber', tire)
    k.add('rubber', lathe([(.1295, .297), (.1318, .296), (.1318, .292), (.1295, .291)], 64))
    k.add('rim', lathe([(-.112, .247), (-.118, .252), (-.122, .246), (-.112, .228), (-.06, .218), (.07, .222), (.104, .236), (.113, .243), (.119, .249), (.122, .2475), (.1215, .243), (.113, .2345)], 72))

    def spokes(p):
        x, y, z = p.T
        r = np.hypot(y, z)
        sector = 2 * np.pi / 5
        a = np.abs((np.arctan2(z, y) + sector / 2) % sector - sector / 2)
        px, py = r * np.cos(a), r * np.sin(a)
        # 허브에서 두 갈래로 벌어지는 살
        a0, a1 = np.array([.045, .012]), np.array([.236, .074])
        t = np.clip(((px - a0[0]) * (a1 - a0)[0] + (py - a0[1]) * (a1 - a0)[1]) / np.sum((a1 - a0) ** 2), 0, 1)
        d = np.hypot(px - a0[0] - t * (a1 - a0)[0], py - a0[1] - t * (a1 - a0)[1]) - (.0125 + .004 * (1 - t) ** 2 + .003 * t ** 4)
        face = .074 + .038 * np.clip((r - .05) / .19, 0, 1) ** 1.6  # 가운데가 들어간 오목한 면
        spoke = smax(d, np.abs(x - face + .013) - .013 - .004 * (1 - t), .007)
        hub = smax(r - .060, np.abs(x - .045) - .032, .010)
        out = smin(spoke, hub, .016)
        lug = np.minimum.reduce([np.hypot(y - .036 * np.cos(q), z - .036 * np.sin(q)) for q in np.arange(5) * sector + sector / 2])
        out = smax(out, -np.maximum(lug - .0085, .066 - x), .003)
        return smax(out, r - .238, .004)
    k.add('rim', surface(spokes, (-.005, -.25, -.25), (.13, .25, .25), .0052))
    k.add('gloss', lathe([(.0765, .021), (.081, .019), (.082, 0)], 20))
    for q in np.arange(5) * 2 * np.pi / 5 + np.pi / 5:
        k.add('steel', lathe([(.060, .0065), (.071, .0065), (.073, .004), (.073, 0)], 6).moved(0, .036 * np.cos(q), .036 * np.sin(q)))
    k.add('steel', lathe([(-.005, .165), (.020, .165), (.021, .163), (.021, .092), (.034, .088), (.036, .05)], 48))
    k.add('well', lathe([(-.06, .225), (-.06, 0)], 24).flip())
    return k


def make_caliper():
    def f(p):
        x, y, z = p.T
        r, a = np.hypot(y, z), np.arctan2(y, z)
        d = smax(np.abs(r - .140) - .036, np.abs(a) * .14 - .078, .02)
        d = smax(d, np.abs(x - .008) - .040, .012)
        d = smax(d, -(smax(np.abs(x - .008) - .016, r - .170, .004)), .004)  # 디스크가 지나가는 틈
        return smax(d, -np.maximum(np.abs(np.abs(a) * .14 - .035) - .010, .043 - x), .004)
    return surface(f, (-.05, -.13, .05), (.06, .13, .20), .005)


def seat():
    back = rbox((.50, .66, .13), .05, 4).bend(lambda v: np.stack([v[:, 0] * (1 - .30 * np.clip(v[:, 1] / .33, 0, 1) ** 2), v[:, 1], v[:, 2] + .05 * (v[:, 0] / .25) ** 2], 1)).turned('x', -14).moved(0, .74, -.30)
    base = rbox((.50, .16, .52), .06, 4).moved(0, .42, 0)
    return [back, base, rbox((.24, .15, .09), .04, 4).moved(0, 1.075, -.375)]


def text(word, size):
    """번호판에 쓸 글자. 블렌더에 들어 있는 글꼴을 쓴다"""
    cu = bpy.data.curves.new('t', 'FONT')
    cu.body, cu.size, cu.align_x, cu.align_y, cu.resolution_u = word, size, 'CENTER', 'CENTER', 2
    ob = bpy.data.objects.new('t', cu)
    me = ob.to_mesh()
    me.calc_loop_triangles()
    v = np.array([x.co for x in me.vertices])
    f = np.array([t.vertices for t in me.loop_triangles])
    m = Mesh(v, f, np.tile([0., 0, 1], (len(v), 1)))
    c = np.cross(v[f[:, 1]] - v[f[:, 0]], v[f[:, 2]] - v[f[:, 0]])[:, 2] < 0
    m.f[c] = m.f[c][:, ::-1]
    bpy.data.objects.remove(ob)
    return m


def assemble(h=.012):
    P = body_parts(h)
    trim = Kit()
    both = lambda m: m.both()
    for k in ('windshield_rim', 'rear_glass_rim', 'side_glass_rim'):
        trim.add('gloss', both(P[k]))
    trim.add('gap', both(P['seam']))
    trim.add('plastic', both(P['black']))
    # 바퀴 집
    shell = surface(C.shell, (0, .05, -2.35), (1.05, 1.32, 2.35), .02, half=True)
    _, shell = split(shell, C.arches(shell.v), C.shell)
    near = shell.pick(np.all(np.abs(C.arch_r(shell.v[shell.f].reshape(-1, 3)).reshape(-1, 3) - C.ARCH) < .2, 1))
    e = border(near)
    on = np.abs(C.arch_r(near.v) - C.ARCH) < .002
    keep = on[e].all(1) & (near.v[e][:, :, 0] > .63).all(1)
    a, b = near.v[e[keep, 0]], near.v[e[keep, 1]]
    for x0, x1, mat in ((None, .022, 'plastic'), (.022, None, 'well')):
        pa, pb = a.copy(), b.copy(); qa, qb = a.copy(), b.copy()
        if x0: pa[:, 0] -= x0; pb[:, 0] -= x0
        if x1: qa[:, 0] -= x1; qb[:, 0] -= x1
        else: qa[:, 0] = qb[:, 0] = .55
        k = len(a); i = np.arange(k)
        n = np.stack([np.zeros(k), C.WHEEL_Y - a[:, 1], np.sign(a[:, 2]) * C.AXLE - a[:, 2]], 1)
        w = Mesh(np.concatenate([pa, pb, qa, qb]), np.concatenate([np.stack([i, i + k, i + 3 * k], 1), np.stack([i, i + 3 * k, i + 2 * k], 1)]), unit(np.tile(n, (4, 1))))
        c = np.cross(w.v[w.f[:, 1]] - w.v[w.f[:, 0]], w.v[w.f[:, 2]] - w.v[w.f[:, 0]])
        bad = np.sum(c * w.n[w.f[:, 0]], 1) < 0
        w.f[bad] = w.f[bad][:, ::-1]
        trim.add(mat, both(w))
    for z in (1, -1):
        disc = lathe([(0, .39), (0, 0)], 32).moved(.55, C.WHEEL_Y, z * C.AXLE)
        if disc.n[0, 0] < 0: disc = disc.flip()
        trim.add('well', both(split(disc, .15 - disc.v[:, 1])[0]))

    # 앞 흡기구: 안으로 파고 가로살을 넣는다
    for k, depth in (('grille', .10), ('side_intake', .07)):
        back, wall = recess(P[k], (0, 0, -depth))
        trim.add('well', both(back)); trim.add('gloss', both(wall))
    for y in np.arange(.243, .375, .028):
        x = np.linspace(-.46, .46, 25)
        z = C.z_at(np.abs(x), np.full_like(x, y))
        bar = rbox((.94, .007, .030), .003, 1)
        sl = sweep(np.stack([x, np.full_like(x, y), z - .030], 1), .0055, 6)
        sl.v[:, 2] += (sl.v[:, 2] - C.z_at(np.abs(sl.v[:, 0]), np.full(len(sl.v), y)) + .030) * 1.8
        trim.add('gloss', sl)
    for s in (1, -1):
        for y in (.27, .315, .36):
            x = np.linspace(.545, .775, 8)
            trim.add('gloss', sweep(np.stack([s * x, np.full_like(x, y), C.z_at(x, np.full_like(x, y)) - .03], 1), .005, 6))
    back, wall = recess(P['vent'], (-.05, 0, .02))
    trim.add('well', both(back)); trim.add('gloss', both(wall))

    # 전조등: 어두운 안쪽, 가는 주간등, 투명 덮개
    back, wall = recess(P['headlight'], (0, -.004, -.055))
    trim.add('gloss', both(back)); trim.add('plastic', both(wall))
    lamp, clear = [], [P['headlight'].both()]
    for s in (1, -1):
        x = np.linspace(.515, .868, 22)
        y = np.interp(x, [.50, .88], [.524, .602])
        z = C.z_at(x, y) - .012
        lamp.append(sweep(np.stack([s * x, y, z], 1), .0055, 6))
        for cx, cy in ((.625, .517), (.705, .533), (.785, .549)):
            z = float(C.z_at(cx, cy)) - .038
            trim.add('chrome', lathe([(0, .0185), (.016, .0205), (.018, .019), (.004, .0165)], 20, axis='z').moved(s * cx, cy, z))
            lamp.append(lathe([(.004, .0165), (.011, .010), (.013, 0)], 16, axis='z').moved(s * cx, cy, z))

    # 뒤: 검은 판 안에 한 줄 후미등, 번호판, 디퓨저, 배기구
    back, wall = recess(P['tail_panel'], (0, 0, .020))
    trim.add('gloss', both(back)); trim.add('gloss', both(wall))
    bar = P['tail_bar'].both()
    wall = walls(P['tail_bar'], lambda v, n: v - n * .022)
    trim.add('gloss', both(wall))
    brake = Mesh(bar.v - bar.n * .004, bar.f, bar.n)
    back, wall = recess(P['plate'], (0, 0, .018))
    trim.add('plastic', both(back)); trim.add('plastic', both(wall))
    pz = float(C.z_at(0, .51, -1))
    label = Kit()
    label.add('plate', rbox((.46, .11, .008), .003, 1).turned('x', 12).moved(0, .510, pz - .010))
    for x in (.10, .28, .46):
        for s in ((1, -1)):
            trim.add('plastic', rbox((.010, .13, .36), .004, 1).turned('x', 14).moved(s * x, .215, -1.98))
    for s in (1, -1):
        for x in (.60, .70):
            z = float(C.z_at(x, .275, -1))
            tip = lathe([(-.10, .036), (.035, .043), (.039, .0415), (.038, .039), (-.06, .034)], 28, axis='z').turned('y', 180)
            trim.add('chrome', tip.moved(s * x, .268, z + .012))
            trim.add('well', lathe([(0, .036), (0, 0)], 20, axis='z').turned('y', 180).moved(s * x, .268, z + .05))

    # 옆거울: 앞은 둥글고 뒤는 잘린 쐐기 모양
    def mirror(p):
        x, y, z = (p - np.array([.945, .895, .44])).T
        k = 1 - .45 * np.clip(z / .15, 0, 1) ** 2
        d = smax(np.abs(x - .01) - .100 * k, np.abs(y + .10 * (x - .1) * (x < .1)) - .054 * k, .055)
        return smax(smax(d, z - .125, .06), -z - .030, .008)
    shellm = surface(mirror, (.80, .80, .38), (1.10, 1.0, .60), .0085)
    low, cap = split(shellm, shellm.v[:, 1] - .872, mirror)
    trim.add('gloss', both(low))
    trim.add('chrome', both(rbox((.165, .078, .005), .002, 1).moved(.955, .895, .4085)))
    trim.add('gloss', both(sweep([(.72, .835, .47), (.80, .848, .47), (.90, .865, .465)], [.024, .018, .020], 10)))
    # 와이퍼
    for x0, x1 in ((.56, .02), (-.06, -.52)):
        x = np.linspace(x0, x1, 11)
        z = .745 - .30 * x * x - np.linspace(0, .05, 11)
        trim.add('plastic', sweep(np.stack([x, C.y_at(np.abs(x), z) + .007, z], 1), .0065, 5))
    # 번호판 글자
    label.add('gloss', text('DRIVE', .088).turned('y', 180).turned('x', 12).moved(0, .510, pz - .0150))
    # 실내
    for s in (1, -1):
        for m in seat():
            trim.add('tan', m.moved(s * .36, 0, -.28))
    dash = rbox((1.38, .20, .46), .08, 4).moved(0, .74, .46)
    trim.add('cloth', dash, rbox((1.5, .04, 2.6), .01, 1).moved(0, .33, -.35), rbox((.24, .30, 1.2), .05, 3).moved(0, .46, -.10), rbox((1.30, .05, .8), .02, 2).moved(0, .84, -1.32))
    ring = lathe([(.012 * np.cos(a), .175 + .012 * np.sin(a)) for a in np.linspace(0, 2 * np.pi, 9)], 32, 60, axis='z')
    trim.add('plastic', *[m.turned('x', 22).moved(.36, .83, .15) for m in (ring, rbox((.33, .03, .02), .008, 2), rbox((.09, .08, .035), .015, 2))])
    inside = P['paint'].both()
    c = inside.v[inside.f].mean(1)
    inside = inside.pick((c[:, 1] > .50) & (c[:, 2] > -1.62) & (c[:, 2] < .66) & ((c[:, 1] > .9) | (np.abs(c[:, 0]) > .6)))
    trim.add('cloth', Mesh(inside.v - inside.n * .018, inside.f, inside.n).flip())

    paint = join([P['paint'].both(), cap.both()])
    glass = join([P[k].both() for k in ('windshield', 'rear_glass', 'side_glass')])
    return dict(paint=paint, trim=trim, label=label, glass=glass, clear=join(clear), lamp=join(lamp), brake=brake)


# ---- 차체 도장 그림: 옆, 위, 앞, 뒤에서 본 모양을 한 장에 편다
def paint_uv(m):
    p = m.v[m.f]
    fn = np.cross(p[:, 1] - p[:, 0], p[:, 2] - p[:, 0])
    a = np.abs(fn)
    side = a[:, 0] > np.maximum(a[:, 1], a[:, 2]) * .9
    top = ~side & (a[:, 1] > a[:, 2] * .9)
    k = 320.0
    x, y, z = np.abs(p[..., 0]), p[..., 1], p[..., 2]
    u, v = np.empty(x.shape), np.empty(x.shape)
    box = [(side, z + 2.3, y, 10, 10), (top, z + 2.3, x, 10, 450), (~side & ~top & (fn[:, 2] > 0), x, y, 1530, 10), (~side & ~top & (fn[:, 2] <= 0), x, y, 1530, 450)]
    for mask, a0, b0, ox, oy in box:
        u[mask], v[mask] = a0[mask] * k + ox, b0[mask] * k + oy
    return np.stack([u / 2048, v / 1024], -1)


def palette(path):
    """거칠기와 금속성 팔레트(ORM). 칸마다 얼룩을 넣는다"""
    from PIL import Image
    from scipy.ndimage import gaussian_filter
    rng = np.random.default_rng(3)
    s = 128
    img = np.zeros((s * 4, s * 4, 3))
    for i, n in enumerate(NAMES):
        _, rough, metal, wear = SWATCH[n]
        g = gaussian_filter(rng.standard_normal((s, s)), 9, mode='wrap'); g /= g.std()
        d = gaussian_filter(rng.standard_normal((s, s)), 2, mode='wrap'); d /= d.std()
        r = np.clip(rough + (g * .07 + d * .03) * wear * (1.2 - rough), .04, 1)
        y, x = divmod(i, 4)
        img[y * s:(y + 1) * s, x * s:(x + 1) * s] = np.stack([np.ones_like(r), r, np.full_like(r, metal) * np.clip(1 - np.maximum(g, 0) * .08 * wear, 0, 1)], -1)
    Image.fromarray((img * 255).astype(np.uint8)).save(path)


def palette_uv(m, slot):
    """팔레트 한 칸 안을 위치에 따라 왕복하게"""
    p = m.v[m.f]
    fn = np.abs(np.cross(p[:, 1] - p[:, 0], p[:, 2] - p[:, 0]))
    ax = fn.argmax(1)
    a = np.where(ax[:, None] == 0, p[..., 2], p[..., 0]); b = np.where(ax[:, None] == 1, p[..., 2], p[..., 1])
    tri = lambda t: np.abs((t / .9) % 2 - 1) * .9 + .05
    i = slot[m.f]
    return np.stack([(i % 4 + tri(a)) / 4, 1 - (i // 4 + tri(b)) / 4], -1)


def trim_color(m, slot, floor=True):
    """정점 색 = 재질 색 × 얼룩. 아래쪽에는 흙먼지가 더 낀다"""
    col = np.array([SWATCH[n][0] for n in NAMES])[slot]
    wear = np.array([SWATCH[n][3] for n in NAMES])[slot]
    v = m.v
    g = sum(np.sin(v @ np.array(k) + o) for k, o in (((23, 31, 17), 1), ((41, -19, 29), 2), ((-13, 37, 43), 4))) / 3
    col = col * (1 + .25 * g * wear)[:, None]
    dust = (np.clip((.30 - v[:, 1]) / .25, 0, 1) * .22 if floor else .10) * wear
    return col * (1 - dust)[:, None] + np.array([.20, .13, .09]) * dust[:, None]


def main(out, final):
    t0 = time.time()
    bl.reset()
    A = assemble(.012 if final else .015)
    W, CAL = make_wheel(), make_caliper()
    print('모양', round(time.time() - t0, 1), flush=True)
    pal = os.path.join(bl.BUILD, 'car_palette.png')
    palette(pal)

    # 재질
    trim_mat = bl.pbr('trim', (1, 1, 1))
    nt = trim_mat.node_tree; b = nt.nodes['Principled BSDF']
    vc = nt.nodes.new('ShaderNodeVertexColor'); vc.layer_name = 'Col'
    tex = nt.nodes.new('ShaderNodeTexImage'); tex.image = bpy.data.images.load(pal); tex.image.colorspace_settings.name = 'Non-Color'
    sep = nt.nodes.new('ShaderNodeSeparateColor')
    nt.links.new(vc.outputs[0], b.inputs['Base Color']); nt.links.new(tex.outputs[0], sep.inputs[0])
    nt.links.new(sep.outputs[1], b.inputs['Roughness']); nt.links.new(sep.outputs[2], b.inputs['Metallic'])
    paint_mat = bl.pbr('paint', PAINT, .36, .55, 1, .04)
    glass_mat = bl.pbr('glass', (.012, .014, .016), .04, alpha=.80)
    clear_mat = bl.pbr('clear', (.03, .03, .035), .03, alpha=.16)
    lamp_mat = bl.pbr('light_front', (.9, .9, .9), .2, emit=(1, .93, .82), strength=6)
    brake_mat = bl.pbr('light_rear', (.35, .005, .004), .18, emit=(1, .035, .012), strength=2.5)

    def add_trim(name, mesh, slot, parent, at=(0, 0, 0), floor=False):
        ob = bl.add(name, mesh, trim_mat, uv=palette_uv(mesh, slot), parent=parent, at=at)
        ca = ob.data.color_attributes.new('Col', 'FLOAT_COLOR', 'POINT')
        c = trim_color(mesh, slot, floor)
        ca.data.foreach_set('color', np.concatenate([c, np.ones((len(c), 1))], 1).astype(np.float32).ravel())
        return ob

    body = bl.empty('body')
    paint = bl.add('paint', A['paint'], paint_mat, uv=paint_uv(A['paint']), parent=body)
    tm, ts = A['trim'].build()
    trim = add_trim('trim', tm, ts, body, floor=True)
    lm, ls = A['label'].build()
    label = add_trim('label', lm, ls, body)  # 글자는 작아서 삼각형을 줄이지 않는다
    bl.add('glass', A['glass'], glass_mat, parent=body)
    bl.add('headlight_cover', A['clear'], clear_mat, parent=body)
    bl.add('headlight', A['lamp'], lamp_mat, parent=body)
    bl.add('brake_light', A['brake'], brake_mat, parent=body)
    wm, ws = W.build()
    cs = np.full(len(CAL.v), NAMES.index('bronze'))
    wheels, cals = [], []
    for i, n in enumerate(('FL', 'FR', 'RL', 'RR')):
        s = 1 if i % 2 == 0 else -1
        at = (s * .815, C.WHEEL_Y, C.AXLE if i < 2 else -C.AXLE)
        hub = bl.empty('wheel_' + n, at)
        if i == 0:
            first = add_trim('wheel_mesh', wm, ws, hub); wheels.append(first)
        else:
            ob = first.copy(); bpy.context.scene.collection.objects.link(ob); ob.parent = hub; ob.location = (0, 0, 0); wheels.append(ob)
        wheels[-1].rotation_euler = (0, 0, 0 if s > 0 else np.pi)
        ch = bl.empty('caliper_' + n, at)
        if i == 0:
            cf = add_trim('caliper_mesh', CAL, cs, ch); cob = cf
        else:
            cob = cf.copy(); bpy.context.scene.collection.objects.link(cob); cob.parent = ch; cob.location = (0, 0, 0)
        cob.rotation_euler = (0, 0 if s > 0 else np.pi, 0)  # 앞뒤는 그대로 두고 좌우만 뒤집는다
        cals.append(cob)
    print('조립', round(time.time() - t0, 1), flush=True)
    bl.studio()
    if final:
        import car_bake
        car_bake.run(paint, paint_mat, [trim, label, wheels[0], cals[0]], PAINT)
        print('굽기', round(time.time() - t0, 1), flush=True)
        keep = [o for o in bpy.data.objects if o.name not in ('floor', 'sun', 'cam')]
        bpy.ops.object.select_all(action='DESELECT')
        for o in keep: o.select_set(True)
        bpy.ops.export_scene.gltf(filepath=os.path.join(bl.BUILD, 'car_raw.glb'), use_selection=True, export_yup=True, export_apply=False, export_vertex_color='ACTIVE', export_image_format='AUTO')
    if out:
        V = {'0': ((5.0, 1.5, 5.4), (0, .52, 0), 52), '1': ((7.4, .8, 0), (0, .58, 0), 52), '2': ((-4.4, 1.6, -5.4), (0, .52, 0), 52), '3': ((0, .95, 7.2), (0, .55, 0), 55),
             '4': ((1.9, .95, 4.1), (.45, .5, 1.6), 50), '5': ((0, .9, -7.0), (0, .6, 0), 60), '6': ((2.9, .75, 2.3), (.9, .4, 1.1), 60), '7': ((3.2, 3.2, -3.4), (0, .6, 0), 45)}
        pick = (sys.argv[3] if len(sys.argv) > 3 else '0123')
        f = []
        for i in pick:
            f.append(f'{out}/r{i}.png'); bl.shot(f[-1], *V[i], (760, 430), 20)
        bl.sheet(f, f'{out}/sheet_{pick}.png')
        print('그리기', round(time.time() - t0, 1), flush=True)


PAINT = (.42, .022, .014)

if __name__ == '__main__':
    main(sys.argv[1] if len(sys.argv) > 1 and sys.argv[1] != '-' else None, 'final' in sys.argv)
