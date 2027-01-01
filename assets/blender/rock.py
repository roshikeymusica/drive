"""바위 5종과 절벽 조각 3종. 쪼개진 면과 층리를 계산해 아주 촘촘한 모양을 만들고, 줄인 모형에 굽는다.

게임 좌표. 바위는 지름 약 2m, 원점이 땅 높이. 절벽은 +Z 쪽이 드러난 면이고 뒤는 산속에 묻힌다.
"""
import numpy as np
from skimage.measure import marching_cubes
from scipy.ndimage import gaussian_filter, zoom
from scipy.sparse import coo_matrix
from scipy.sparse.csgraph import connected_components
from scipy.spatial import cKDTree
from surf import Mesh, unit


def noise(r, shape, cells):
    """부드러운 잡음 -1..1"""
    n = [max(3, int(np.ceil(c)) + 3) for c in cells]
    g = r.uniform(-1, 1, n)
    z = [(s + 2) / (k - 1) for s, k in zip(shape, [m - 1 for m in n])]
    return zoom(g, [max(a, 1.0) for a in z], order=3, mode='nearest')[:shape[0], :shape[1], :shape[2]]


def fractal(r, shape, size, scale, octaves, gain=.5):
    out = np.zeros(shape); a = 1
    for _ in range(octaves):
        out += a * noise(r, shape, [s / scale for s in size]); scale /= 2; a *= gain
    return out


def to_mesh(f, lo, step):
    v, t, _, _ = marching_cubes(f, 0)
    v = v * step + lo
    # 떨어져 나온 부스러기는 버리고 가장 큰 덩어리만 남긴다
    e = coo_matrix((np.ones(len(t) * 2), (np.concatenate([t[:, 0], t[:, 1]]), np.concatenate([t[:, 1], t[:, 2]]))), (len(v), len(v)))
    _, part = connected_components(e, False)
    t = t[part[t[:, 0]] == np.bincount(part).argmax()]
    used, inv = np.unique(t, return_inverse=True); v, t = v[used], inv.reshape(-1, 3)
    vol = np.sum(np.cross(v[t[:, 0]], v[t[:, 1]]) * v[t[:, 2]])
    return v, t if vol > 0 else t[:, ::-1]  # 면이 바깥을 보게


def normals(v, f):
    fn = np.cross(v[f[:, 1]] - v[f[:, 0]], v[f[:, 2]] - v[f[:, 0]])
    n = np.zeros_like(v)
    for k in range(3): np.add.at(n, f[:, k], fn)
    return unit(n)


def facets(r, p, cell, tilt, offset, stretch=(1, 1, 1)):
    """공간을 불규칙한 조각으로 나누고 조각마다 다른 평면으로 어긋나게 한다. 쪼개진 돌의 평평한 면이 생긴다.
    (깊이 변화, 조각 경계까지의 거리)"""
    q = np.stack([a.ravel() / k for a, k in zip(p, stretch)], 1)
    lo, hi = q.min(0), q.max(0)
    n = int(np.prod((hi - lo) / cell + 1))
    c = r.uniform(lo - cell * .5, hi + cell * .5, (n, 3))
    d, i = cKDTree(c).query(q, k=2, workers=-1)
    w = r.normal(0, tilt, (n, 3)); o = r.uniform(-offset, offset, n)
    j = i[:, 0]
    return (np.sum((q - c[j]) * w[j], 1) + o[j]).reshape(p[0].shape), (d[:, 1] - d[:, 0]).reshape(p[0].shape)


def chipped(p, r, count, depth):
    """바깥에서 평면으로 깎아 낸다"""
    d = np.full(p[0].shape, -1e9)
    k = (np.arange(count) + .5) / count  # 사방에 고르게 퍼진 방향을 조금씩 흔든다
    a = np.pi * (1 + 5 ** .5) * np.arange(count) + r.uniform(0, 6)
    n = np.stack([np.cos(a) * np.sqrt(1 - (1 - 2 * k) ** 2), 1 - 2 * k, np.sin(a) * np.sqrt(1 - (1 - 2 * k) ** 2)], 1)
    for m in unit(n + r.normal(0, .28, n.shape)):
        d = np.maximum(d, p[0] * m[0] + p[1] * m[1] + p[2] * m[2] - r.uniform(*depth))
    return d


# 이름: (씨앗, 반지름 x y z, 깎는 면 수, 층리 세기, 거칢)
ROCKS = {
    'rock_a': (11, (1.10, .78, .95), 15, .018, .050),  # 각진 덩어리
    'rock_b': (22, (1.35, .48, 1.05), 11, .050, .045),  # 납작한 판석
    'rock_c': (37, (.78, 1.25, .72), 13, .030, .055),  # 선 바위
    'rock_d': (44, (1.00, .82, 1.00), 26, .008, .035),  # 닳아서 둥근 바위
    'rock_e': (58, (1.40, .74, .90), 12, .034, .060),  # 둘로 갈라진 바위
}


def rock(name, n=112):
    seed, size, cuts, strata, rough = ROCKS[name]
    r = np.random.default_rng(seed)
    ext = np.array(size) * 1.32; step = ext.max() * 2 / n
    shape = tuple(np.ceil(ext * 2 / step).astype(int) + 4); lo = -ext - step * 2
    ax = [lo[i] + np.arange(shape[i]) * step for i in range(3)]
    x, y, z = np.meshgrid(*ax, indexing='ij')
    q = (x / size[0], y / size[1], z / size[2])
    worn = name == 'rock_d'
    p = [a + .07 * fractal(r, shape, ext * 2, .8, 3) for a in q]
    d = np.maximum(chipped(p, r, cuts, (.62, .92)), np.sqrt(q[0] ** 2 + q[1] ** 2 + q[2] ** 2) - 1.06) * min(size)
    a, e = facets(r, (x, y, z), .70, .075, .020, (1.2, .8, 1.2))
    b, g = facets(r, (x, y, z), .26, .085, .006, (1.2, .8, 1.2))
    k = .45 if worn else 1
    d += k * (a + b) + k * .012 * np.exp(-(e / .03) ** 2)  # 조각 사이의 금
    if name == 'rock_e':  # 갈라진 틈
        a = x * .93 + z * .36 + .10 * np.sin(y * 4) + .06 * noise(r, shape, [6, 6, 6])
        d = np.maximum(d, .055 + .05 * y - np.abs(a - .12))
    bed = y + .28 * x + .12 * z + .06 * fractal(r, shape, ext * 2, .9, 2)
    lay = np.interp(np.mod(bed * 7.3, 1), [0, .12, .2, 1], [1, .2, -.3, -.1]) * (.5 + .5 * noise(r, shape, [3, 8, 3]))
    d += strata * lay + rough * .55 * fractal(r, shape, ext * 2, .30, 3, .6)
    soft = .55 if not worn else 1.7
    d = gaussian_filter(d, soft)
    v, f = to_mesh(d, lo, step)
    v[:, 1] += size[1] * .55  # 아래 45% 는 땅속
    return Mesh(v, f, normals(v, f))


# 이름: (씨앗, 너비, 높이, 두께, 층 기울기)
CLIFFS = {'cliff_a': (71, 9.0, 7.0, 3.4, .10), 'cliff_b': (83, 12.0, 5.0, 3.0, -.14), 'cliff_c': (95, 6.5, 9.0, 3.6, .05)}


def cliff(name, step=.085):
    seed, W, H, D, tilt = CLIFFS[name]
    r = np.random.default_rng(seed)
    size = np.array([W + 1.6, H + 1.6, D + 2.4])
    shape = tuple((size / step).astype(int)); lo = np.array([-size[0] / 2, -1.2, -D])
    ax = [lo[i] + np.arange(shape[i]) * step for i in range(3)]
    x, y, z = np.meshgrid(*ax, indexing='ij')
    big = fractal(r, shape, size, 4.5, 3)
    bed = y + x * tilt + .22 * big
    wx, wy = x + .45 * big + .2 * fractal(r, shape, size, 1.4, 2), y + x * tilt + .35 * big
    # 지층을 따라 옆으로 긴 덩이들이 들쭉날쭉 튀어나온다. 큰 덩이, 작은 덩이
    a, e = facets(r, (wx, wy, z), 1.9, .20, .50, (1.5, .80, 1.3))
    b, g = facets(r, (wx, wy, z), .72, .24, .11, (1.4, .75, 1.2))
    c = r.uniform(-.28, .28, 64)
    strata = np.interp(wy * 1.7 + 6, np.arange(64), c) * (.6 + .4 * big)
    # 가장자리로 갈수록 산속으로 들어가서 네모난 윤곽이 보이지 않는다
    rim = np.sqrt((x / (W * .5)) ** 2 + (np.maximum(y - H * .30, (y - H * .30) * .45) / (H * .70)) ** 2) + .16 * big
    face = 1.25 + .55 * big + a + b + strata - (D + 1.4) * np.clip((rim - .48) / .62, 0, 1.3) ** 1.7 - .10 * (y - H / 2)
    d = (z - face) * .8 + .16 * np.exp(-(e / .05) ** 2) + .06 * np.exp(-(g / .035) ** 2)
    d = np.maximum(d, -D + .3 - z); d = np.maximum(d, -1 - y)
    d += .075 * fractal(r, shape, size, .55, 3, .6)
    d = gaussian_filter(d, .6)
    v, f = to_mesh(d, lo, step)
    return Mesh(v, f, normals(v, f))


def build(name):
    return rock(name) if name in ROCKS else cliff(name)


NAMES = [*ROCKS, *CLIFFS]

if __name__ == '__main__':
    import time
    for n in NAMES:
        t = time.time(); m = build(n); print(n, len(m.f), np.round(m.v.min(0), 2), np.round(m.v.max(0), 2), round(time.time() - t, 1), flush=True)
