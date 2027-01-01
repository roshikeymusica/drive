"""도로 시설: 가드레일, 시선유도 기둥(반사판), 가로등, 전봇대, 표지판.

사용법: python roadside.py <그림 폴더|-> [final] [모델 이름들]
모든 모델은 원점이 길바닥 높이에 있고, 길 진행 방향이 +Z, 왼쪽이 +X 다. 밑동은 땅속까지 이어진다.
"""
import os
import sys
import numpy as np
from surf import Mesh, join, lathe, rbox, sweep, unit
import roadside_tex as T

PX = 512  # 강철 그림 1m 의 픽셀 수


class Part(Mesh):
    """점마다 그림 좌표(픽셀)를 가진 메시"""

    def __init__(self, m, uv):
        super().__init__(m.v, m.f, m.n)
        self.uv = np.asarray(uv, float)

    def moved(self, x=0, y=0, z=0):
        return Part(Mesh.moved(self, x, y, z), self.uv)

    def turned(self, axis, deg):
        return Part(Mesh.turned(self, axis, deg), self.uv)

    def mirrored_z(self):
        k = np.array([1, 1, -1])
        return Part(Mesh(self.v * k, self.f[:, ::-1], self.n * k), self.uv)


def merge(parts):
    return Part(join(parts), np.concatenate([p.uv for p in parts]))


_count = [0]


def steel(m, scale=1.0, grow=(0, 0, 0)):
    """법선이 향한 면으로 펼쳐 강철 그림에 얹는다. 부품마다 다른 자리를 쓴다"""
    _count[0] += 1
    a = np.argmax(np.abs(m.n) + [0, 1e-3, 2e-3], 1)
    u = np.where(a == 2, m.v[:, 0], m.v[:, 2]); v = np.where(a == 1, m.v[:, 0], m.v[:, 1])
    lo = [u.min(), v.min()]
    span = np.array([(u.max() - lo[0]) * PX * scale, (v.max() - lo[1]) * PX * scale])
    room = np.array([2040, 248]) - span
    at = np.array([4, 4]) + np.maximum(room, 0) * (np.array([.618, .414]) * _count[0] % 1)
    k = np.minimum(1, np.array([2040, 248]) / np.maximum(span, 1))
    return Part(m, np.stack([at[0] + (u - lo[0]) * PX * scale * k[0], at[1] + (v - lo[1]) * PX * scale * k[1]], 1))


def plain(m, name):
    """작은 색판 하나로 칠한다"""
    x, y, w, h = T.swatch(name)
    a = np.argmax(np.abs(m.n) + [0, 1e-3, 2e-3], 1)
    u = np.where(a == 0, m.v[:, 2], m.v[:, 0]); v = np.where(a == 1, m.v[:, 2], m.v[:, 1])
    fit = lambda t, s: 8 + np.clip((t - t.min()) * 420 % (s - 16) if t.max() - t.min() > .26 else (t - t.min()) * 420, 0, s - 16)
    return Part(m, np.stack([x + fit(u, w), y + fit(v, h)], 1))


def tube(rings, sides, region, span=None, phase=0.0, sharp=50):
    """세워진 기둥. rings: (높이, 반지름) 목록. 그림의 가로가 높이, 세로가 둘레"""
    x, y, w, h = region
    p = np.array(rings, float)
    lo, hi = span or (p[:, 0].min(), p[:, 0].max())
    a = np.linspace(0, 2 * np.pi, sides + 1)
    c, s = np.cos(a + phase), np.sin(a + phase)
    d = unit(np.diff(p, axis=0)); nr = np.stack([-d[:, 1], d[:, 0]], 1)  # (y, r) 방향의 바깥 법선
    V, N, U, F, at = [], [], [], [], 0
    for i in range(len(p) - 1):
        for j, o in ((i, i - 1), (i + 1, i + 1)):
            n = nr[i]
            if 0 <= o < len(nr) and np.dot(nr[i], nr[o]) > np.cos(np.radians(sharp)):
                n = unit(nr[i] + nr[o])
            V.append(np.stack([c * p[j, 1], np.full_like(c, p[j, 0]), s * p[j, 1]], 1))
            N.append(np.stack([c * n[1], np.full_like(c, n[0]), s * n[1]], 1))
            t = np.clip((p[j, 0] - lo) / (hi - lo), 0, 1)
            U.append(np.stack([np.full_like(c, x + 3 + t * (w - 6)), y + 3 + a / (2 * np.pi) * (h - 6)], 1))
        q = np.arange(sides); k = sides + 1
        F += [np.stack([q, q + k, q + 1], 1) + at, np.stack([q + 1, q + k, q + k + 1], 1) + at]
        at += 2 * k
    return Part(Mesh(np.concatenate(V), np.concatenate(F), np.concatenate(N)), np.concatenate(U))


def plate(poly, thick, front, back=None):
    """xy 평면의 볼록한 판. 앞이 -Z. front(점) → 그림 좌표"""
    p = np.array(poly, float)
    if np.sum(p[:, 0] * np.roll(p[:, 1], -1) - np.roll(p[:, 0], -1) * p[:, 1]) < 0:
        p = p[::-1]
    k = len(p)
    fan = np.array([(0, i, i + 1) for i in range(1, k - 1)])
    at = lambda z: np.concatenate([p, np.full((k, 1), z)], 1)
    face = Part(Mesh(at(0), fan[:, ::-1], np.tile([0, 0, -1.], (k, 1))), front(p))
    rear = Mesh(at(thick), fan, np.tile([0, 0, 1.], (k, 1)))
    rear = back(rear) if back else steel(rear)
    q = np.roll(p, -1, 0); e = unit(q - p); n = np.stack([e[:, 1], -e[:, 0], np.zeros(k)], 1)
    v = np.concatenate([np.c_[p, np.zeros(k)], np.c_[q, np.zeros(k)], np.c_[q, np.full(k, thick)], np.c_[p, np.full(k, thick)]])
    i = np.arange(k)
    rim = Mesh(v, np.concatenate([np.stack([i, i + k, i + 2 * k], 1), np.stack([i, i + 2 * k, i + 3 * k], 1)]), np.tile(n, (4, 1)))
    return merge([face, rear, steel(rim)])


def extrude(profile, z0, z1, sharp=40, steps=(0, 1), region=T.STEEL, u0=0, v0=0, closed=True):
    """xy 단면을 z 로 뽑는다. 그림의 가로가 z, 세로가 단면 둘레"""
    p = np.array(profile, float); k = len(p)
    q = np.roll(p, -1, 0); e = unit(q - p); n = np.stack([e[:, 1], -e[:, 0]], 1)
    if np.sum(p[:, 0] * np.roll(p[:, 1], -1) - np.roll(p[:, 0], -1) * p[:, 1]) < 0:
        n = -n
    run = np.concatenate([[0], np.cumsum(np.linalg.norm(q - p, axis=1))])
    V, N, U, F, at = [], [], [], [], 0
    zs = z0 + (z1 - z0) * np.array(steps)
    for i in range(k if closed else k - 1):
        na, nb = n[i], n[i]
        if np.dot(n[i], n[i - 1]) > np.cos(np.radians(sharp)): na = unit(n[i] + n[i - 1])
        if np.dot(n[i], n[(i + 1) % k]) > np.cos(np.radians(sharp)): nb = unit(n[i] + n[(i + 1) % k])
        for z in zs:
            V += [(*p[i], z), (*q[i], z)]; N += [(*na, 0), (*nb, 0)]
            uu = region[0] + 2 + (u0 + abs(z - z0)) * (PX * .995) % (region[2] - 3) if z != zs[-1] else region[0] + 2 + min((u0 + abs(z1 - z0)) * PX * .995, region[2] - 4)
            U += [(uu, region[1] + 4 + (v0 + run[i]) * PX % 246), (uu, region[1] + 4 + min((v0 + run[i]) * PX % 246 + (run[i + 1] - run[i]) * PX, 247))]
        for j in range(len(zs) - 1):
            a = at + j * 2
            F += [(a, a + 1, a + 3), (a, a + 3, a + 2)]
        at += 2 * len(zs)
    m = Mesh(V, F, N)
    face = np.cross(m.v[m.f[:, 1]] - m.v[m.f[:, 0]], m.v[m.f[:, 2]] - m.v[m.f[:, 0]])
    bad = np.sum(face * m.n[m.f[:, 0]], 1) < 0
    m.f[bad] = m.f[bad][:, ::-1]
    return Part(m, U)


def bolt(x, y, z, axis='x', r=.014, t=.012, side=1):
    """육각 머리 볼트. axis 쪽으로 튀어나온다"""
    m = lathe([(0, r), (t * .8, r), (t, r * .75), (t, 0)], 6, 20)
    m = m if axis == 'x' else m.turned('y', {'z': -90}[axis])
    if side < 0:
        m = m.turned('y', 180)
    return steel(m.moved(x, y, z))


# ---------------------------------------------------------------- 가드레일
RAIL_H = .62  # 빔 가운데 높이


def w_beam(n=4):
    """길 쪽(+X)으로 두 번 튀어나온 W 단면. 두께까지 닫힌 단면"""
    y = np.array([-.156, -.143, -.118, -.075, -.045, -.020, 0, .020, .045, .075, .118, .143, .156])
    x = np.array([.004, .0, .012, .083, .083, .030, .020, .030, .083, .083, .012, .0, .004]) - .052
    if n == 0:  # 먼 곳
        keep = [0, 3, 4, 6, 8, 9, 12]; y, x = y[keep], x[keep]
    front = np.stack([x, y], 1)
    back = np.stack([x - .006, y], 1)[::-1]
    return np.concatenate([front, back]), len(y)


def rail_beam(length, far=False, steps=(0, 1)):
    prof, k = w_beam(0 if far else 4)
    if far:
        prof = prof[:k]
        front = extrude(prof, 0, length, 60, closed=False)
        back = Part(Mesh(front.v - [.004, 0, 0], front.f[:, ::-1], -front.n), front.uv)
        return merge([front, back]).moved(0, RAIL_H)
    return extrude(prof, 0, length, 60, steps).moved(0, RAIL_H)


def rail_post(z, far=False):
    r = .057
    if far:
        return tube([(-.9, r), (.80, r), (.80, 0)], 5, T.STEEL).moved(-.20, 0, z)
    post = tube([(-.9, r), (.03, r), (.79, r), (.812, r * .8), (.818, 0)], 12, T.STEEL).moved(-.20, 0, z)
    block = steel(rbox((.085, .22, .075), .008, 1).moved(-.101, RAIL_H, z))
    lap = [bolt(.030, RAIL_H + dy, z + dz, r=.013, t=.01) for dy in (-.060, .060) for dz in (-.10, .10)]
    return merge([post, block, bolt(-.031, RAIL_H, z, r=.018, t=.016), *lap])


def reflector(z, color='amber'):
    """빔 골에 붙은 작은 반사판. 양쪽 차로에서 보이게 세모꼴"""
    p = np.array([(-.030, 0), (.030, -.045), (.036, 0), (.030, .045)])
    m = Mesh([(x, y, zz) for y in (-.045, .045) for x, zz in p], [(0, 2, 1), (0, 3, 2), (4, 5, 6), (4, 6, 7), *[t for i in range(4) for t in ((i, (i + 1) % 4, (i + 1) % 4 + 4), (i, (i + 1) % 4 + 4, i + 4))]])
    f = m.v[m.f]; n = unit(np.cross(f[:, 1] - f[:, 0], f[:, 2] - f[:, 0])); mid = f.mean(1) - m.v.mean(0)
    flip = np.sum(n * mid, 1) < 0; n[flip] *= -1; idx = m.f.copy(); idx[flip] = idx[flip][:, ::-1]
    hard = Mesh(m.v[idx].reshape(-1, 3), np.arange(len(idx) * 3).reshape(-1, 3), np.repeat(n, 3, 0))
    return plain(hard, color).moved(0, RAIL_H, z)


def rail(far=False):
    # 길이 4m. 게임에서 실제 조각 길이에 맞춰 살짝 늘리거나 줄인다
    if far:
        return merge([rail_beam(4.0, True), rail_post(.0, True)])
    return merge([rail_beam(4.0, steps=(0, .04, .5, .96, 1)), rail_post(0), reflector(2.0)])


def rail_end(far=False, post=True):
    """끝을 뒤로 둥글게 말아 마감한 부분. +Z 로 0.75m"""
    prof, k = w_beam(0 if far else 4)
    prof = prof[:k]
    n = 4 if far else 12
    t = np.linspace(0, 1, n + 1)
    path, heads, s0 = [], [], 0
    a0 = np.clip((t - .35) / .65, 0, 1) * np.pi * 1.02
    R = .15
    x, z = 0., 0.
    for i in range(n + 1):
        path.append((x, z)); heads.append(a0[i])
        if i < n:
            ds = .35 / (.35 * n) if t[i + 1] <= .351 else R * np.pi * 1.02 / (.65 * n)
            am = (a0[i] + a0[i + 1]) / 2
            x -= np.sin(am) * ds; z += np.cos(am) * ds
    base = extrude(prof, 0, 1, 60, tuple(t), closed=False)
    out = []
    for side in (1, -1):
        v, nn = base.v.copy(), base.n.copy()
        i = np.round(v[:, 2] * n).astype(int)
        P = np.array(path)[i]; A = np.array(heads)[i]
        off = v[:, 0] + (0 if side > 0 else -.006)
        v = np.stack([P[:, 0] + np.cos(A) * off, v[:, 1], P[:, 1] + np.sin(A) * off], 1)
        nn = np.stack([np.cos(A) * base.n[:, 0], base.n[:, 1], np.sin(A) * base.n[:, 0]], 1)
        out.append(Part(Mesh(v, base.f if side > 0 else base.f[:, ::-1], nn * side), base.uv))
    m = merge(out).moved(0, RAIL_H)
    if far:
        return merge([m, rail_post(0, True)] if post else [m])
    return merge([m, reflector(.17, 'red')] + ([rail_post(0)] if post else []))


# ---------------------------------------------------------------- 시선유도 기둥
def marker(far=False):
    """흰 기둥에 검은 띠와 반사판. 윗면은 비스듬히 깎였다"""
    if far:
        return merge([post_shape(6, 1), plain(rbox((.052, .135, .088), .001, 0).moved(0, .77, 0), 'amber')])
    p = post_shape(20, 3)
    refl = []
    for s in (1, -1):
        r = plain(rbox((.052, .135, .012), .005, 2).moved(0, .77, 0), 'amber' if s > 0 else 'white')
        r = plain(Mesh(r.v, r.f, r.n), 'amber')
        refl.append(r.moved(0, 0, -s * .0385) if s > 0 else r.moved(0, 0, .0385))
    foot = tube([(-.02, .11), (.012, .11), (.022, .095), (.022, .03)], 16, T.swatch('black'))
    return merge([p, *refl, foot])


def post_shape(sides, bevel):
    a = np.linspace(0, 2 * np.pi, sides, endpoint=False) + np.pi / sides
    sup = lambda t, k: np.sign(t) * np.abs(t) ** k
    ring = np.stack([.060 * sup(np.cos(a), .75), .038 * sup(np.sin(a), .55)], 1)
    x, y, w, h = T.POST
    rows = [(-.35, 1., 0), (0, 1., 0), (.35, .99, 0), (.95, .97, 0)] if bevel > 1 else [(-.35, 1., 0), (.95, .97, 0)]
    rows += [(1.0, .96, 1)] if bevel == 1 else [(.992, .96, 1), (1.0, .88, 1)]
    V, U = [], []
    c = np.arange(sides + 1) % sides
    for yy, k, top in rows:
        r = ring[c] * k
        lift = (r[:, 0] / .06) * .030 if top else 0
        V.append(np.stack([r[:, 0], yy + lift * np.ones(sides + 1), r[:, 1]], 1))
        U.append(np.stack([np.full(sides + 1, x + 3 + np.clip(yy / 1.03, 0, 1) * (w - 6)), y + 3 + np.arange(sides + 1) / sides * (h - 6)], 1))
    k = sides + 1; i = np.arange(sides)
    F = np.concatenate([np.concatenate([np.stack([i, i + k, i + 1], 1), np.stack([i + 1, i + k, i + k + 1], 1)]) + j * k for j in range(len(rows) - 1)])
    m = Mesh(np.concatenate(V), F)
    nxt = np.roll(ring, -1, 0) - np.roll(ring, 1, 0); n2 = unit(np.stack([nxt[:, 1], -nxt[:, 0]], 1))[c]
    m.n = np.concatenate([unit(np.stack([n2[:, 0], np.full(k, .5 if (top and j == len(rows) - 1 and bevel > 1) else 0.), n2[:, 1]], 1)) for j, (_, _, top) in enumerate(rows)])
    face = np.cross(m.v[m.f[:, 1]] - m.v[m.f[:, 0]], m.v[m.f[:, 2]] - m.v[m.f[:, 0]])
    bad = np.sum(face * m.n[m.f[:, 0]], 1) < 0; m.f[bad] = m.f[bad][:, ::-1]
    lid = V[-1][:-1]; top = Mesh(lid, [(0, j + 1, j) for j in range(1, sides - 1)], np.tile(unit(np.array([-.45, 1, 0])), (sides, 1)))
    g = np.cross(top.v[top.f[0, 1]] - top.v[top.f[0, 0]], top.v[top.f[0, 2]] - top.v[top.f[0, 0]])
    if g[1] < 0: top.f = top.f[:, ::-1]
    return merge([Part(m, np.concatenate(U)), Part(top, np.stack([x + w - 40 + lid[:, 0] * 300, y + 64 + lid[:, 2] * 300], 1))])


# ---------------------------------------------------------------- 가로등
def lamp(far=False):
    """길 쪽(-X)으로 팔을 뻗은 8m 가로등"""
    s = 6 if far else 14
    pole = tube([(-.3, .098), (.02, .098), (.9, .094), (.93, .080), (7.7, .046), (7.72, .0)] if not far else [(-.3, .096), (.9, .09), (7.7, .046)], s, T.STEEL, sharp=30)
    t = np.linspace(0, 1, 5 if far else 12)
    path = np.stack([-2.15 * t ** 1.25, 7.55 + .62 * (1 - (1 - t) ** 2.2), 0 * t], 1)
    arm = steel(sweep(path, np.linspace(.040, .028, len(t)), 5 if far else 10), .4)
    hx, hy = path[-1, 0] - .28, path[-1, 1] + .005
    if far:
        head = plain(rbox((.66, .075, .26), .02, 0).moved(hx, hy), 'paint')
        glass = plain(rbox((.42, .02, .2), .002, 0).moved(hx - .06, hy - .04), 'lens')
        return merge([pole, arm, head, glass])
    a = np.linspace(0, 2 * np.pi, 28, endpoint=False)
    se = lambda q, k: np.sign(q) * np.abs(q) ** k
    shape = lambda k, yy: np.stack([hx + .36 * k * se(np.cos(a), .45), np.full(28, hy + yy), .145 * k * se(np.sin(a), .5) * (1 - .18 * np.cos(a))], 1)
    rows = [shape(.90, -.040), shape(.97, -.034), shape(1, -.016), shape(.97, .012), shape(.80, .034), shape(.45, .046), shape(0, .050)]
    k = 28; i = np.arange(k); j = (i + 1) % k
    f = np.concatenate([np.concatenate([np.stack([i, j, i + k], 1), np.stack([j, j + k, i + k], 1)]) + r * k for r in range(len(rows) - 1)])
    shell = Mesh(np.concatenate(rows), f)
    if shell.n[k * 2, 0] < 0: shell = Mesh(shell.v, shell.f[:, ::-1])
    under = Mesh(rows[0], [(0, q, q + 1) for q in range(1, k - 1)], np.tile([0, -1., 0], (k, 1)))
    g = np.cross(under.v[1] - under.v[0], under.v[2] - under.v[0])
    if g[1] > 0: under.f = under.f[:, ::-1]
    lens = plain(rbox((.40, .018, .19), .006, 1).moved(hx - .07, hy - .040), 'lens')
    fins = [plain(rbox((.012, .03, .17), .003, 0).moved(hx + .02 + q * .036, hy + .048), 'paint') for q in range(6)]
    collar = steel(lathe([(-.09, .034), (-.09, .046), (.09, .046), (.09, .034)], 12).moved(path[-1, 0] - .01, hy - .003))
    base = [steel(rbox((.34, .022, .34), .005, 1).moved(0, .02)), tube([(-.25, .21), (.008, .21), (.008, 0)], 4, T.swatch('porcelain'), phase=np.pi / 4)]
    nuts = [steel(lathe([(0, .02), (.024, .02), (.028, .014), (.065, .013), (.065, 0)], 6, 20, 'y').moved(x, .031, z)) for x in (-.13, .13) for z in (-.13, .13)]
    ribs = [steel(Mesh(*rib()).turned('y', q)) for q in (45, 135, 225, 315)]
    door = steel(rbox((.012, .36, .105), .004, 1).moved(.091, .55))
    clamp = tube([(7.45, .050), (7.45, .066), (7.62, .066), (7.62, .050)], 14, T.STEEL)
    return merge([pole, arm, plain(shell, 'paint'), plain(under, 'paint'), lens, *fins, collar, *base, *nuts, *ribs, door, clamp])


def rib():
    p = np.array([(.088, .03), (.165, .03), (.088, .17)])
    v, n, f = [], [], []
    for s in (1, -1):
        v += [(x, y, s * .004) for x, y in p]; n += [(0, 0, s)] * 3
    f = [(0, 1, 2), (3, 5, 4)]
    a, b = p[1], p[2]; m = unit(np.array([b[1] - a[1], a[0] - b[0]]))
    v += [(*a, .004), (*a, -.004), (*b, -.004), (*b, .004)]; n += [(*m, 0)] * 4; f += [(6, 7, 8), (6, 8, 9)]
    return np.array(v), np.array(f), np.array(n, float)


# ---------------------------------------------------------------- 전봇대
ARM_Y = 9.15
WIRES = [(-.95, ARM_Y + .335), (-.35, ARM_Y + .335), (.95, ARM_Y + .335)]  # 게임의 전깃줄이 걸리는 자리 (x, y)
CABLE = (-.19, 6.6)


def pole(far=False):
    r = lambda y: .175 - .0085 * y
    s = 7 if far else 18
    ys = [-.5, 0, 10.0] if far else [-.5, 0, 2.5, 5, 7.5, 9.97]
    body = tube([(y, r(max(y, 0))) for y in ys] + ([] if far else [(10.0, r(10) - .025)]) + [(10.0, 0)], s, T.CONCRETE, (0, 10.0))
    arm = lambda y, w: steel(rbox((w, .075, .075), .006, 0 if far else 1).moved(0, y, -.135), .8)
    parts = [body, arm(ARM_Y, 2.1)]
    for x, _ in WIRES:
        parts.append(insulator(far).moved(x, ARM_Y + .037, -.135))
    if far:
        return merge(parts + [arm(8.3, 1.3)])
    parts.append(arm(8.3, 1.3))
    for y in (ARM_Y, 8.3):  # 기둥을 감싼 U 볼트와 받침쇠
        ring = r(y) + .008
        a = np.linspace(np.pi, 0, 9)
        parts.append(steel(sweep([(-ring, 0, -.17), *[(ring * np.cos(q), 0, ring * np.sin(q)) for q in a], (ring, 0, -.17)], .008, 5).moved(0, y)))
        parts += [bolt(x * ring, y, -.1725, 'z', .016, .016, 1 if False else -1) for x in (-1, 1)]
    for x in (-.62, .62):  # 완금을 받치는 가새
        q = np.array([(x, ARM_Y - .03, -.155), (x * .10, ARM_Y - .62, -.085)])
        parts.append(steel(sweep(np.linspace(q[0], q[1], 2), .014, 4)))
    for x in (-.5, .5):
        parts.append(steel(lathe([(0, .0), (0, .03), (.012, .045), (.05, .045), (.062, .03), (.10, .03), (.10, 0)], 8, 30, 'y').moved(x, 8.337, -.135)))
    for i in range(11):  # 발 디딤 볼트
        y = 2.3 + i * .55
        side = 1 if i % 2 else -1
        parts.append(steel(sweep([(side * (r(y) - .02), y, 0), (side * (r(y) + .15), y, 0)], .009, 4)))
        parts.append(steel(rbox((.01, .035, .035), .003, 0).moved(side * (r(y) + .15), y)))
    # 통신선 걸이와 작은 단자함
    parts.append(tube([(CABLE[1] - .03, r(6.6) + .006), (CABLE[1] + .03, r(6.6) + .006)], 18, T.STEEL))
    parts.append(steel(rbox((.09, .05, .05), .006, 1).moved(-.15, CABLE[1])))
    parts.append(plain(rbox((.22, .34, .15), .015, 2).moved(0, 5.6, r(5.6) + .08), 'paint'))
    parts.append(tube([(y, r(y) + .005) for y in (5.48, 5.52)], 18, T.STEEL))
    parts.append(plain(sweep([(.05, 5.78, r(5.7) + .05), (.07, 5.95, r(6) + .03), (.05, 6.3, r(6.3) + .014), (0, 7.5, r(7.5) + .012), (0, 8.25, r(8.25) + .012)], .012, 5), 'wire'))
    return merge(parts)


def insulator(far):
    """우산처럼 겹친 사기 애자"""
    if far:
        return plain(lathe([(0, .02), (.1, .06), (.30, .03), (.30, 0)], 5, 30, 'y'), 'porcelain')
    p = [(0, .014), (.055, .014), (.06, .040)]
    for i in range(3):
        y = .075 + i * .07
        p += [(y, .070 - i * .007), (y + .014, .066 - i * .007), (y + .034, .032)]
    p += [(.275, .036), (.298, .034), (.312, .020), (.314, 0)]
    return plain(lathe(p, 12, 35, 'y'), 'porcelain')


# ---------------------------------------------------------------- 표지판
def sign_post(h, r=.0305, z=.045):
    return tube([(-.45, r), (.02, r), (h, r), (h + .006, r * .7), (h + .006, 0)], 12, T.STEEL).moved(0, 0, z)


def clamps(ys, w, z=.014):
    out = []
    for y in ys:
        out.append(steel(rbox((w, .038, .016), .003, 1).moved(0, y, z + .006)))
        a = np.linspace(0, np.pi, 7)
        out.append(steel(sweep([(.034 * np.cos(q), y, .045 + .034 * np.sin(q)) for q in a], .006, 4)))
        out += [bolt(x, y, z + .012, 'z', .010, .010) for x in (-.055, .055)]
    return out


def sign(name):
    """세모 경고 표지. 앞면이 -Z 를 본다"""
    size, cy = .95, 2.45
    rx, ry, rw, rh = T.SIGNS[name]
    pts = np.array(T.triangle_points(0, 0, size, .045)) * [1, -1] + [0, cy]
    k = 448 / .98
    front = lambda p: np.stack([rx + rw / 2 - p[:, 0] * k, ry + rh * .655 - (p[:, 1] - cy) * k], 1)
    return merge([plate(pts, .010, front), sign_post(2.78), *clamps((2.27, 2.58), .42)])


def chevron(name):
    """굽은 길 바깥에 서는 갈매기 표지. 양쪽에서 같은 쪽을 가리킨다"""
    w, h, cy = .60, .80, 1.45
    rx, ry, rw, rh = T.SIGNS[name]
    c = .035
    q = np.linspace(0, np.pi / 2, 4)
    pts = np.concatenate([[(sx * (w / 2 - c) + c * np.cos(a + o), sy * (h / 2 - c) + c * np.sin(a + o)) for a in q] for sx, sy, o in ((1, 1, 0), (-1, 1, np.pi / 2), (-1, -1, np.pi), (1, -1, np.pi * 1.5))]) + [0, cy]
    other = T.SIGNS['chev_right' if name == 'chev_left' else 'chev_left']
    img = lambda R, s: lambda p: np.stack([R[0] + R[2] / 2 - s * p[:, 0] / w * (R[2] - 2), R[1] + R[3] / 2 - (p[:, 1] - cy) / h * (R[3] - 2)], 1)
    a = plate(pts, .008, img((rx, ry, rw, rh), 1))
    # 반대편에서도 보이게 등을 맞댄 판. 그쪽에서는 좌우가 바뀌어 보인다
    b = plate(pts, .008, img(other, 1)).turned('y', 180)
    return merge([a, Part(b, b.uv).moved(0, 0, .09), sign_post(1.78), *clamps((1.2, 1.7), .36)])


MODELS = {
    'rail': rail, 'rail_far': lambda: rail(True), 'rail_b': rail_end, 'rail_a': lambda: rail_end(post=False).mirrored_z(),
    'rail_b_far': lambda: rail_end(True), 'rail_a_far': lambda: rail_end(True, False).mirrored_z(),
    'marker': marker, 'marker_far': lambda: marker(True), 'lamp': lamp, 'lamp_far': lambda: lamp(True),
    'pole': pole, 'pole_far': lambda: pole(True),
    'sign_left': lambda: sign('left'), 'sign_right': lambda: sign('right'), 'sign_rock': lambda: sign('rock'),
    'chev_left': lambda: chevron('chev_left'), 'chev_right': lambda: chevron('chev_right'),
}


def main(out, final, only):
    import bpy
    import bl
    if not only or not os.path.exists(os.path.join(bl.BUILD, 'asphalt_normal.png')):  # 일부만 볼 때는 이미 만든 그림을 쓴다
        T.atlas(); T.asphalt()
    bl.reset()
    s = bpy.context.scene
    mat = bl.pbr('roadside', (1, 1, 1))
    nt = mat.node_tree; b = nt.nodes['Principled BSDF']
    img = lambda f, c: bpy.data.images.load(os.path.join(bl.BUILD, f))
    tc, to = nt.nodes.new('ShaderNodeTexImage'), nt.nodes.new('ShaderNodeTexImage')
    tc.image = img('roadside_color.png', 1); to.image = img('roadside_orm.png', 0); to.image.colorspace_settings.name = 'Non-Color'
    sep = nt.nodes.new('ShaderNodeSeparateColor'); nt.links.new(to.outputs[0], sep.inputs[0])
    vc = nt.nodes.new('ShaderNodeVertexColor'); vc.layer_name = 'Col'
    mul = nt.nodes.new('ShaderNodeVectorMath'); mul.operation = 'MULTIPLY'
    nt.links.new(tc.outputs[0], mul.inputs[0]); nt.links.new(vc.outputs[0], mul.inputs[1])
    nt.links.new(mul.outputs[0], b.inputs['Base Color']); nt.links.new(mul.outputs[0], b.inputs['Emission Color'])
    inv = nt.nodes.new('ShaderNodeMath'); inv.operation = 'MULTIPLY_ADD'; inv.inputs[1].default_value = -6; inv.inputs[2].default_value = 6
    nt.links.new(sep.outputs[0], inv.inputs[0]); nt.links.new(inv.outputs[0], b.inputs['Emission Strength'])
    nt.links.new(sep.outputs[1], b.inputs['Roughness']); nt.links.new(sep.outputs[2], b.inputs['Metallic'])
    bl.studio()
    obs = {}
    for i, (name, make) in enumerate(MODELS.items()):
        if only and not any(name.startswith(o) for o in only): continue
        m = make()
        assert np.isfinite(m.v).all() and np.isfinite(m.uv).all(), name
        uv = np.stack([m.uv[:, 0] / T.W, 1 - m.uv[:, 1] / T.H], 1)[m.f]
        assert uv.min() >= 0 and uv.max() <= 1, (name, uv.min(), uv.max())
        ob = bl.add(name, m, mat, uv=uv, at=(0, 0, i * 30))
        print(name, len(m.f), '삼각형, 크기', np.round(m.v.max(0) - m.v.min(0), 2), flush=True)
        me = ob.data
        col = me.color_attributes.new('Col', 'FLOAT_COLOR', 'POINT')
        col.data.foreach_set('color', np.ones(len(m.v) * 4, np.float32)); me.color_attributes.active_color = col
        if final:  # 그늘(AO)을 정점 색에 굽는다
            s.world.light_settings.distance = .35
            bpy.ops.object.select_all(action='DESELECT'); ob.select_set(True); bpy.context.view_layer.objects.active = ob
            s.cycles.samples = 24
            bpy.ops.object.bake(type='AO', target='VERTEX_COLORS')
            c = np.empty(len(m.v) * 4, np.float32); col.data.foreach_get('color', c)
            c = .3 + .7 * np.clip(c, 0, 1); c[3::4] = 1
            c.reshape(-1, 4)[m.v[:, 1] < 0, :3] = .8  # 땅에 묻힌 밑동
            col.data.foreach_set('color', c)
        me.color_attributes.render_color_index = me.color_attributes.active_color_index
        obs[name] = ob
    if final and not only:
        quad = Mesh([(0, 0, 0), (1, 0, 0), (1, 0, 1), (0, 0, 1)], [(0, 2, 1), (0, 3, 2)], np.tile([0, 1., 0], (4, 1)))
        road = bl.add('asphalt', quad, bl.pbr('asphalt', (1, 1, 1)), uv=quad.v[quad.f][:, :, [0, 2]])
        at = {n: o.location.copy() for n, o in obs.items()}
        bpy.ops.object.select_all(action='DESELECT')
        for o in [*obs.values(), road]: o.location = (0, 0, 0); o.select_set(True)
        bpy.ops.export_scene.gltf(filepath=os.path.join(bl.BUILD, 'roadside_raw.glb'), use_selection=True, export_yup=True, export_vertex_color='ACTIVE', export_image_format='NONE', export_tangents=False)
        for n, o in obs.items(): o.location = at[n]
        road.hide_render = True
    if out:
        V = {'rail': [((2.6, 1.5, -2.2), (0, .5, 1.6), 50), ((3.5, .7, 2), (0, .45, 2), 50), ((-2.4, 1.3, -1.8), (-.1, .5, 1.2), 50), ((.75, 1.0, -.75), (-.05, .58, .05), 50)],
             'rail_b': [((1.9, 1.3, 2.0), (0, .5, .3), 60), ((.1, .9, 3.0), (-.1, .5, 0), 70), ((-1.9, 1.2, 1.6), (-.1, .5, .2), 60), ((2.6, .6, .3), (0, .5, .3), 60)],
             'marker': [((.7, 1.2, -1.5), (0, .5, 0), 55), ((0, .6, -1.9), (0, .5, 0), 55), ((1.9, .6, 0), (0, .5, 0), 55), ((.35, 1.15, -.45), (0, .88, 0), 50)],
             'lamp': [((-7, 2.2, -11), (-.7, 4, 0), 42), ((-3.2, 6.9, -1.9), (-2, 7.95, 0), 50), ((1.0, .9, -1.3), (0, .35, 0), 50), ((-1.2, 8.7, -2.0), (-2.2, 8.15, 0), 50)],
             'pole': [((-6, 2.2, -13), (0, 5, 0), 42), ((-2.0, 9.9, -3.0), (0, 8.95, 0), 50), ((1.6, 5.6, 2.6), (0, 6.1, 0), 50), ((1.5, 1.6, -3.4), (0, 1.4, 0), 50)],
             'sign': [((.9, 2.0, -3.2), (0, 1.6, 0), 45), ((0, 2.45, -2.1), (0, 2.4, 0), 55), ((.9, 2.5, 1.6), (0, 2.4, 0), 60), ((2.6, 1.9, .4), (0, 1.7, 0), 45)],
             'chev': [((.8, 1.5, -2.2), (0, 1.1, 0), 45), ((0, 1.45, -1.8), (0, 1.4, 0), 55), ((.8, 1.6, 1.7), (0, 1.4, 0), 55), ((1.9, 1.4, .05), (0, 1.3, 0), 55)]}
        for name, ob in obs.items():
            if name.endswith('_far') or name == 'rail_a': continue
            views = V.get(name) or V[name.split('_')[0]]
            dz = list(MODELS).index(name) * 30
            files = []
            for i, (eye, to_, lens) in enumerate(views):
                files.append(f'{out}/m{i}.png')
                bl.shot(files[-1], (eye[0], eye[1], eye[2] + dz), (to_[0], to_[1], to_[2] + dz), lens, (560, 420), 10)
            bl.sheet(files, f'{out}/rs_{name}.png', 4)


if __name__ == '__main__':
    a = sys.argv[1:]
    main(a[0] if a and a[0] != '-' else None, 'final' in a, [x for x in a[1:] if x != 'final'])
