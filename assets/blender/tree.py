"""나무와 덤불. 수관 안에 흩뿌린 점을 향해 가지가 자라게 하고(공간 점유 방식), 끝마다 잎 뭉치를 붙인다.

좌표는 게임 좌표(y 가 위). build(이름) → 세밀함 세 단계의 Part 목록
"""
import numpy as np
from scipy.interpolate import make_interp_spline
from scipy.spatial import cKDTree
from roadside import Part, merge
from surf import Mesh, unit
import nature_tex as T


def blobs(r, spec, per):
    """타원체들 안에 점을 뿌린다. spec: (중심 x,y,z, 반지름 x,y,z)"""
    pts, own = [], []
    vol = np.array([s[3] * s[4] * s[5] for s in spec]) ** .75
    for i, s in enumerate(spec):
        n = int(per * vol[i] / vol.sum())
        d = unit(r.normal(size=(n, 3))) * r.uniform(.25, 1, (n, 1)) ** (1 / 2.2)
        pts.append(d * s[3:] + s[:3]); own += [i] * n
    return np.concatenate(pts), np.array(own)


def grow(r, trunk, targets, step, reach, kill, gravity=0.0):
    """줄기에서 시작해 점들을 향해 자란다. (점, 부모)"""
    pos = [trunk[0]]; parent = [-1]
    for a, b in zip(trunk[:-1], trunk[1:]):
        n = max(1, int(np.linalg.norm(b - a) / step))
        for k in range(1, n + 1):
            pos.append(a + (b - a) * k / n); parent.append(len(pos) - 2)
    left = targets.copy()
    for _ in range(90):
        if not len(left): break
        tree = cKDTree(np.array(pos))
        d, i = tree.query(left)
        near = d < reach if (d < reach).any() else d <= d.min() + 1e-6
        pull = {}
        for t, k in zip(left[near], i[near]):
            pull.setdefault(int(k), []).append(unit(t - pos[k]))
        new = []
        for k, v in pull.items():
            g = np.mean(v, 0)
            back = pos[k] - pos[parent[k]] if parent[k] >= 0 else np.array([0, 1, 0])
            g = unit(unit(g + 1e-6) + .45 * unit(back) + r.normal(0, .16, 3) + [0, gravity, 0])
            p = pos[k] + g * step
            if tree.query(p)[0] > step * .45: new.append((p, k))
        if not new: break
        for p, k in new: pos.append(p); parent.append(k)
        d, _ = cKDTree(np.array(pos)).query(left)
        left = left[d > kill]
    return np.array(pos), np.array(parent)


def radii(pos, parent, tip, power, base):
    """파이프 모형: 갈라진 가지들의 단면을 합치면 원래 굵기가 된다"""
    acc = np.zeros(len(pos)); kids = np.bincount(parent[parent >= 0], minlength=len(pos))
    acc[kids == 0] = tip ** power
    for i in range(len(pos) - 1, 0, -1): acc[parent[i]] += acc[i]
    r = acc ** (1 / power)
    return r * np.where(r > 0, 1, 1) * (base / r[0]) ** np.clip(r / r[0], 0, 1), kids


def chains(pos, parent, rad, least):
    """굵은 쪽을 따라 이어지는 가지로 나눈다"""
    kids = [[] for _ in pos]
    for i, p in enumerate(parent):
        if p >= 0 and rad[i] >= least: kids[p].append(i)
    out, todo = [], [(0, None)]
    while todo:
        i, start = todo.pop()
        line = [start, i] if start is not None else [i]
        while kids[i]:
            k = sorted(kids[i], key=lambda j: -rad[j])
            todo += [(j, i) for j in k[1:]]
            i = k[0]; line.append(i)
        if len(line) > 1: out.append(line)
    return out


def tube(p, r, sides, row, scale=.5, flare=0):
    """가지 하나. 그림은 가로가 길이, 세로가 둘레(접어서 이어 붙인다)"""
    n = len(p)
    t = unit(np.gradient(p, axis=0))
    ref = np.array([.31, .02, .95]); s = unit(np.cross(t, ref)); u = np.cross(s, t)
    a = np.linspace(0, 2 * np.pi, sides + 1)
    run = np.concatenate([[0], np.cumsum(np.linalg.norm(np.diff(p, axis=0), axis=1))])
    around = min(3, max(1, round(2 * np.pi * r[0] * 512 * scale / 250))) if sides % 6 == 0 else 1
    V, N, U = [], [], []
    for i in range(n):
        d = np.cos(a)[:, None] * s[i] + np.sin(a)[:, None] * u[i]
        rr = r[i] * (1 + flare * np.exp(-run[i] / .28) * (.8 + .5 * np.sin(a * 4 + 1)[:, None]))
        V.append(p[i] + d * rr); N.append(d)
        k = a / (2 * np.pi) * around * 2
        fold = np.abs((k + 1) % 2 - 1)
        U.append(np.stack([np.full(sides + 1, run[i] * 512 * scale), row + 4 + fold * min(248, 2 * np.pi * r[0] * 512 * scale / 2 / around + 40)], 1))
    k = sides + 1; i = np.arange(sides)
    f = np.concatenate([np.concatenate([np.stack([i, i + 1, i + k], 1), np.stack([i + 1, i + k + 1, i + k], 1)]) + j * k for j in range(n - 1)])
    m = Mesh(np.concatenate(V), f, np.concatenate(N))
    face = np.cross(m.v[f[:, 1]] - m.v[f[:, 0]], m.v[f[:, 2]] - m.v[f[:, 0]])
    bad = np.sum(face * m.n[f[:, 0]], 1) < 0; m.f[bad] = m.f[bad][:, ::-1]
    return Part(m, np.concatenate(U))


def thin(line, pos, rad, tol):
    """거의 곧은 곳의 점을 뺀다"""
    keep = [line[0]]
    for a, b, c in zip(line[:-2], line[1:-1], line[2:]):
        p, q = pos[keep[-1]], pos[c]
        d = q - p; e = pos[b] - p
        off = np.linalg.norm(e - d * np.dot(e, d) / max(np.dot(d, d), 1e-9))
        if off > tol or np.linalg.norm(pos[b] - p) > 1.6: keep.append(b)
    return keep + [line[-1]]


def wood(pos, parent, rad, row, least, tol, sides, flare):
    out = []
    for line in chains(pos, parent, rad, least):
        q = thin(line, pos, rad, tol)
        r = rad[q].copy()
        if line[0] != 0: r[0] = min(r[0], r[1] * 1.25)
        r[-1] *= .6
        n = next(s for lim, s in sides if r.max() >= lim)
        out.append(tube(pos[q], r, n, row, flare=flare if line[0] == 0 else 0))
    return merge(out)


def cards(r, at, along, normal, size, cells, flat=.3, droop=0.0):
    """잎 뭉치 한 장씩. at 은 가지 끝, along 은 뻗는 쪽, normal 은 수관 바깥쪽(음영용)"""
    k = len(at)
    up = unit(along + [0, -droop, 0])
    # 판의 앞면: 바깥쪽과 아무 쪽을 섞는다. flat 이 크면 위를 보고 눕는다
    face = unit(r.normal(size=(k, 3)) + normal * .5 + np.array([0, flat * 2.2, 0]))
    side = unit(np.cross(up, face))
    c = r.choice(cells, k)
    s = size * r.uniform(.8, 1.2, k)
    flip = r.choice([-1, 1], k)
    V, N, U = [], [], []
    for sx, sy in ((-1, 0), (1, 0), (1, 1), (-1, 1)):
        V.append(at + side * (sx * s / 2)[:, None] + up * ((sy - .12) * s)[:, None])
        N.append(unit(normal + side * (sx * .25) + up * ((sy - .5) * .3)))
        x0, y0 = c % 4 * 512, c // 4 * 512
        U.append(np.stack([x0 + 256 + sx * flip * 250, y0 + 506 - sy * 500], 1))
    i = np.arange(k)
    f = np.concatenate([np.stack([i, i + k, i + 2 * k], 1), np.stack([i, i + 2 * k, i + 3 * k], 1)])
    return Part(Mesh(np.concatenate(V), f, np.concatenate(N)), np.concatenate(U))


def solid(r, at, along, normal, size):
    """그림자용 잎 뭉치. 구멍 뚫린 그림 대신 삐죽한 도형(삼각형 4개)이라 그림자 지도를 그리는 값이 싸다"""
    k = len(at); up = unit(along); face = unit(r.normal(size=(k, 3)) + normal * .3); side = unit(np.cross(up, face))
    V, F = [], []
    for j, (x0, y0, x1, y1, x2, y2) in enumerate(((-.05, -.1, .12, .1, .46, .62), (-.05, .1, .02, -.1, -.45, .58), (-.14, .2, .16, .2, .05, .98), (-.3, .25, .3, .22, .02, .62))):
        for x, y in ((x0, y0), (x1, y1), (x2, y2)): V.append(at + side * (x * size) + up * (y * size))
        F.append(np.arange(k)[:, None] + k * np.array([3 * j, 3 * j + 1, 3 * j + 2]))
    v = np.concatenate(V); return Part(Mesh(v, np.concatenate(F), np.tile([0, 1., 0], (len(v), 1))), np.zeros((len(v), 2)))


def spread(pts, k):
    """서로 가장 먼 점부터 k 개 고른다"""
    if k >= len(pts): return np.arange(len(pts))
    pick = [int(np.argmax(pts[:, 1]))]; d = np.linalg.norm(pts - pts[pick[0]], axis=1)
    for _ in range(k - 1):
        pick.append(int(np.argmax(d))); d = np.minimum(d, np.linalg.norm(pts - pts[pick[-1]], axis=1))
    return np.array(pick)


def shade(m, points, reach, floor):
    """수관 속 그늘: 위와 바깥을 잎이 많이 가릴수록 어둡다"""
    tree = cKDTree(points)
    q, inv = np.unique(np.round(m.v, 2), axis=0, return_inverse=True)
    up = np.array([-.25, .8, -.2])
    n = np.array([len(x) for x in tree.query_ball_point(q + up * reach * .75, reach)], float)
    k = np.exp(-n / max(np.percentile(n, 90), 1) * 1.5)
    return np.clip(floor + (1 - floor) * k, 0, 1)[inv.ravel()]


SPEC = {
    # 바닷바람에 기운 해송: 휜 줄기 위에 납작한 잎 구름
    'pine': dict(seed=21, cell='pine', bark='pine', base=.27, tip=.011, step=.26, taper=.45, power=2.25, points=1500,
                 trunk=[(0, -.5, 0), (.02, 1.2, .03), (.22, 2.6, .1), (.62, 4.0, .05), (.95, 5.2, -.1), (1.15, 6.2, -.1)],
                 crown=[(1.5, 7.5, 0, 2.1, .55, 1.9), (-.4, 6.9, .9, 1.6, .45, 1.4), (3.0, 6.5, -.9, 1.5, .42, 1.3), (1.2, 6.5, -2.0, 1.5, .42, 1.2),
                        (-.9, 5.7, -.6, 1.25, .36, 1.1), (2.3, 5.7, 1.6, 1.35, .38, 1.2), (.5, 8.1, .3, 1.1, .4, 1.1)],
                 leaves=(2500, 700, 150), size=(.50, .82, 1.60), flat=.75, droop=-.35, up=.6),
    # 곧게 선 키 큰 소나무: 층층이 뻗은 가지
    'pine_b': dict(seed=33, cell='pine', bark='pine', base=.25, tip=.010, step=.27, taper=.55, power=2.3, points=1600,
                   trunk=[(0, -.5, 0), (-.04, 2, .05), (.06, 4, 0), (-.03, 6, -.06), (.05, 8, .02), (.02, 9.6, 0)],
                   crown=[(.1, 10.1, 0, .85, .75, .85), (.9, 9.0, .5, 1.2, .5, 1.0), (-1.0, 8.5, -.3, 1.25, .5, 1.1), (.3, 7.9, -1.3, 1.3, .48, 1.1), (1.5, 7.3, .6, 1.35, .45, 1.1),
                          (-.7, 7.0, 1.3, 1.4, .45, 1.1), (-1.7, 6.2, -.7, 1.35, .42, 1.1), (1.1, 5.8, -1.5, 1.35, .4, 1.0), (.9, 5.2, 1.6, 1.1, .35, .9)],
                   leaves=(2500, 700, 150), size=(.47, .80, 1.55), flat=.6, droop=-.3, up=.5),
    # 사이프러스: 불꽃처럼 좁고 빽빽한 기둥
    'cypress': dict(seed=45, cell='cypress', bark='grey', base=.20, tip=.012, step=.30, taper=.7, power=2.2, points=900,
                    trunk=[(0, -.5, 0), (.02, 2, .02), (-.02, 5, 0), (.02, 8, 0), (0, 9.2, 0)],
                    crown=[(0, 1.9, 0, .62, 1.1, .62), (0, 3.4, 0, .82, 1.5, .82), (.03, 5.2, 0, .74, 1.6, .74), (0, 7.0, 0, .54, 1.5, .54), (0, 8.7, 0, .28, 1.3, .28)],
                    leaves=(1900, 560, 130), size=(.54, .90, 1.7), flat=-.2, droop=-2.2, up=.1),
    # 둥글고 넓은 상록 참나무
    'oak': dict(seed=58, cell='oak', bark='grey', base=.30, tip=.011, step=.25, taper=.2, power=2.3, points=1700,
                trunk=[(0, -.5, 0), (.05, .8, .02), (-.08, 1.7, .08), (.05, 2.5, .05)],
                crown=[(.1, 5.3, 0, 1.7, 1.15, 1.7), (1.7, 4.3, .5, 1.45, 1.0, 1.4), (-1.6, 4.4, -.5, 1.5, 1.0, 1.4), (.2, 4.1, -1.8, 1.4, .95, 1.3), (-.3, 4.2, 1.8, 1.4, .95, 1.3),
                       (-1.4, 3.3, 1.2, 1.1, .7, 1.0), (1.5, 3.2, -1.2, 1.1, .7, 1.0)],
                leaves=(2500, 700, 150), size=(.48, .84, 1.70), flat=.1, droop=-.2, up=.35),
}


def tree(name):
    k = SPEC[name]; r = np.random.default_rng(k['seed'])
    trunk = np.array(k['trunk'], float)
    q = np.linspace(0, len(trunk) - 1, 22)  # 줄기를 부드러운 곡선으로
    trunk = make_interp_spline(np.arange(len(trunk)), trunk, 2)(q)
    crown = np.array(k['crown'], float)
    t, _ = blobs(r, crown, k['points'])
    pos, par = grow(r, trunk, t, k['step'], 2.2, k['step'] * 1.25, .06)
    rad, kids = radii(pos, par, k['tip'], k['power'], k['base'])
    high = np.clip(pos[:, 1] / trunk[-1, 1], 0, 1)
    rad = np.where(rad > k['tip'] * 3, np.maximum(rad * (1 - k['taper'] * high), k['tip'] * 3), rad)  # 줄기는 위로 갈수록 가늘다
    # 잎은 가는 가지에 붙는다
    ends = np.where((rad < k['tip'] * 2.4) & (par >= 0) & (pos[:, 1] > crown[:, 1].min() - crown[:, 4].max()))[0]
    way = unit(pos[ends] - pos[par[ends]])
    # 가지 끝이 모자라면 점 가까이에도 붙인다
    d, near = cKDTree(pos).query(t)
    extra = d < k['step'] * 2
    at = np.concatenate([pos[ends], t[extra] * .75 + pos[near[extra]] * .25]); way = np.concatenate([way, unit(t[extra] - pos[near[extra]] + 1e-4)])
    c = crown[:, :3]; rr = crown[:, 3:]
    q = ((at[:, None] - c[None]) / rr[None]); own = np.argmin(np.sum(q * q, 2), 1)
    out = unit(q[np.arange(len(at)), own] / rr[own] + 1e-5)
    whole = unit((at - crown[:, :3].mean(0)) / (at.max(0) - at.min(0)))
    normal = unit(out * .7 + whole * .5 + [0, k['up'], 0])
    levels = []
    row = T.BARK[k['bark']]
    woods = [(.0125, .05, [(.14, 12), (.06, 8), (.028, 4), (0, 3)], .55), (.032, .12, [(.14, 8), (.05, 4), (0, 3)], .3), (.075, .3, [(.1, 4), (0, 3)], 0)]
    for lv in range(3):
        least, tol, sides, flare = woods[lv]
        w = wood(pos, par, rad, row, least * k['base'] / .27, tol, sides, flare)
        i = spread(at, k['leaves'][lv])
        g = cards(r, at[i], unit(way[i] + normal[i] * .5), normal[i], k['size'][lv], T.CELLS[k['cell']], k['flat'], k['droop'])
        col = np.concatenate([shade(w, at, .9, .45) * np.clip(.55 + w.v[:, 1] * .5, .55, 1), shade(g, at, .9, .48)])
        m = merge([w, g]); m.shade = col; m.leaf = len(w.f)
        levels.append(m)
    i = spread(at, 115)
    w = wood(pos, par, rad, row, .05, .2, [(0, 3)], 0)
    levels.append(merge([w, solid(r, at[i], unit(way[i] + normal[i] * .5), normal[i], k['size'][1] * 1.3)]))
    return levels


def bush(seed, tall, wide, count=170):
    r = np.random.default_rng(seed)
    row = T.BARK['grey']
    levels = []
    d = unit(r.normal(size=(1400, 3)) * [1, 1, 1]); d[:, 1] = np.abs(d[:, 1])
    lump = 1 + .22 * np.sin(d[:, 0] * 5 + seed) * np.cos(d[:, 2] * 4 + seed * 2)
    at = d * (r.uniform(.35, 1, (1400, 1)) ** .5) * lump[:, None] * [wide, tall, wide] * .82
    normal = unit(d + [0, .5, 0])
    for lv, (n, size, stems) in enumerate(((count, .46, 9), (46, .80, 0), (12, 1.45, 0))):
        parts = []
        for j in range(stems):
            e = at[j * 7]
            p = np.array([[e[0] * .08, -.15, e[2] * .08], e * [.45, .5, .45], e])
            parts.append(tube(p, np.array([.022, .014, .006]), 3, row))
        i = spread(at, n)
        g = cards(r, at[i] * .86, unit(d[i] + [0, .5, 0] + r.normal(0, .25, (n, 3))), normal[i], size, T.CELLS['bush'], .15, 0)
        parts.append(g); m = merge(parts)
        m.shade = np.clip(.45 + .55 * np.clip(np.linalg.norm(m.v / [wide, tall, wide], axis=1), 0, 1) ** 1.5 * np.clip(.5 + m.v[:, 1] / tall, .35, 1), 0, 1)
        m.v[:, 1] = np.maximum(m.v[:, 1], -.15); m.leaf = len(m.f) - len(g.f)
        levels.append(m)
    i = spread(at, 34); levels.append(solid(r, at[i] * .8, unit(d[i] + [0, .5, 0]), normal[i], .8))
    return levels


BUSH = {'bush': (3, .95, .95), 'bush_b': (8, .60, 1.15)}


def build():
    return {**{name: tree(name) for name in SPEC}, **{name: bush(*a) for name, a in BUSH.items()}}


if __name__ == '__main__':
    import time
    t = time.time()
    for n, l in build().items():
        print(n, [len(m.f) for m in l], np.round(l[0].v.max(0), 1), np.round(l[0].v.min(0), 1), round(time.time() - t, 1))
