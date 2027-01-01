"""수식으로 만든 곡면을 다루는 도구. 좌표는 모두 게임 좌표: x 왼쪽, y 위, z 앞 (미터)."""
import numpy as np
from scipy.interpolate import CubicSpline, PchipInterpolator
from scipy.ndimage import gaussian_filter1d
from skimage.measure import marching_cubes


def curve(points, smooth=0.05):
    """점들을 지나는 매끈한 곡선. smooth 는 모서리를 푸는 길이(m)"""
    p = np.array(sorted(points), float)
    step = 0.01
    pad = 0.6
    t = np.arange(p[0, 0] - pad, p[-1, 0] + pad, step)
    v = PchipInterpolator(p[:, 0], p[:, 1])(np.clip(t, p[0, 0], p[-1, 0]))
    if smooth > 0:
        v = gaussian_filter1d(v, smooth / step, mode='nearest')
    s = CubicSpline(t, v)
    return lambda x: s(np.clip(x, t[0], t[-1]))


def smax(a, b, k):
    h = np.maximum(k - np.abs(a - b), 0) / k
    return np.maximum(a, b) + h * h * k * 0.25


def smin(a, b, k):
    return -smax(-a, -b, k)


def bump(x, center, width):
    return np.exp(-(((x - center) / width) ** 2))


def step01(a, b, x):
    t = np.clip((x - a) / (b - a), 0, 1)
    return t * t * (3 - 2 * t)


def sd_poly(px, py, poly, r=0.0):
    """다각형까지의 거리(안쪽이 음수). r 만큼 모서리를 둥글린다"""
    poly = np.array(poly, float)
    if r:
        # 안쪽으로 r 만큼 줄인 뒤 다시 부풀린다
        area = np.sum(poly[:, 0] * np.roll(poly[:, 1], -1) - np.roll(poly[:, 0], -1) * poly[:, 1])
        q = poly if area > 0 else poly[::-1]
        e1 = q - np.roll(q, 1, 0)
        e2 = np.roll(q, -1, 0) - q
        n1 = np.stack([-e1[:, 1], e1[:, 0]], 1) / np.linalg.norm(e1, axis=1)[:, None]
        n2 = np.stack([-e2[:, 1], e2[:, 0]], 1) / np.linalg.norm(e2, axis=1)[:, None]
        poly = q + (n1 + n2) * (r / (1 + np.sum(n1 * n2, 1)))[:, None]
    d = np.full(px.shape, np.inf)
    sign = np.ones(px.shape)
    n = len(poly)
    for i in range(n):
        a, b = poly[i], poly[i - 1]
        ex, ey = b - a
        wx, wy = px - a[0], py - a[1]
        t = np.clip((wx * ex + wy * ey) / (ex * ex + ey * ey), 0, 1)
        d = np.minimum(d, (wx - ex * t) ** 2 + (wy - ey * t) ** 2)
        c1, c2, c3 = py >= a[1], py < b[1], ex * wy > ey * wx
        sign = np.where((c1 & c2 & c3) | (~c1 & ~c2 & ~c3), -sign, sign)
    return sign * np.sqrt(d) - r


class Mesh:
    """삼각형 묶음. v 위치, n 법선, f 삼각형"""

    def __init__(self, v, f, n=None):
        self.v = np.asarray(v, float)
        self.f = np.asarray(f, int).reshape(-1, 3)
        self.n = vertex_normals(self.v, self.f) if n is None else np.asarray(n, float)

    def copy(self):
        return Mesh(self.v.copy(), self.f.copy(), self.n.copy())

    def compact(self):
        used, inv = np.unique(self.f, return_inverse=True)
        return Mesh(self.v[used], inv.reshape(-1, 3), self.n[used])

    def pick(self, mask):
        return Mesh(self.v, self.f[mask], self.n).compact()

    def flip(self):
        return Mesh(self.v, self.f[:, ::-1], -self.n)

    def moved(self, x=0, y=0, z=0):
        return Mesh(self.v + [x, y, z], self.f, self.n)

    def turned(self, axis, deg):
        a = np.radians(deg)
        c, s = np.cos(a), np.sin(a)
        m = {'x': [[1, 0, 0], [0, c, -s], [0, s, c]], 'y': [[c, 0, s], [0, 1, 0], [-s, 0, c]], 'z': [[c, -s, 0], [s, c, 0], [0, 0, 1]]}[axis]
        m = np.array(m)
        return Mesh(self.v @ m.T, self.f, self.n @ m.T)

    def mirrored(self):
        k = np.array([-1, 1, 1])
        return Mesh(self.v * k, self.f[:, ::-1], self.n * k)

    def both(self):
        return join([self, self.mirrored()])

    def bend(self, fn):
        """위치를 바꾸고 법선을 다시 잰다"""
        return Mesh(fn(self.v.copy()), self.f)


def join(parts):
    v, f, n, at = [], [], [], 0
    for p in parts:
        v.append(p.v); n.append(p.n); f.append(p.f + at)
        at += len(p.v)
    return Mesh(np.concatenate(v), np.concatenate(f), np.concatenate(n))


def unit(a):
    return a / np.maximum(np.linalg.norm(a, axis=-1, keepdims=True), 1e-12)


def vertex_normals(v, f):
    fn = np.cross(v[f[:, 1]] - v[f[:, 0]], v[f[:, 2]] - v[f[:, 0]])
    n = np.zeros_like(v)
    for i in range(3):
        np.add.at(n, f[:, i], fn)
    return unit(n)


def grad(fn, v, e=0.003):
    g = np.zeros_like(v)
    for a in range(3):
        d = np.zeros(3); d[a] = e
        g[:, a] = (fn(v + d) - fn(v - d)) / (2 * e)
    return g


def project(fn, v, steps=3, keep_x0=False):
    for _ in range(steps):
        g = grad(fn, v)
        if keep_x0:
            g[np.abs(v[:, 0]) < 1e-6, 0] = 0
        step = g * (fn(v) / np.maximum(np.sum(g * g, 1), 1e-2))[:, None]
        size = np.linalg.norm(step, axis=1, keepdims=True)
        v = v - step * np.minimum(1, 0.006 / np.maximum(size, 1e-9))
    return v


def surface(fn, lo, hi, h, half=False):
    """fn(점) < 0 인 덩어리의 겉면. half 면 x=0 에서 열린 반쪽"""
    lo, hi = np.array(lo, float), np.array(hi, float)
    n = np.ceil((hi - lo) / h).astype(int) + 1
    axes = [lo[a] + np.arange(n[a]) * h for a in range(3)]
    val = np.empty(n, np.float32)
    yy, zz = np.meshgrid(axes[1], axes[2], indexing='ij')
    for i, x in enumerate(axes[0]):
        val[i] = fn(np.stack([np.full(yy.size, x), yy.ravel(), zz.ravel()], 1)).reshape(yy.shape)
    v, f, _, _ = marching_cubes(val, 0.0, spacing=(h, h, h), allow_degenerate=False)
    v = v.astype(float) + lo
    if half:
        v[np.abs(v[:, 0]) < h * 1e-3, 0] = 0
    v = project(fn, v, keep_x0=half)
    m = Mesh(v, f, unit(grad(fn, v)))
    if half:
        m.n[v[:, 0] == 0, 0] = 0
        m.n = unit(m.n)
    # 삼각형이 바깥을 보게
    face = np.cross(v[f[:, 1]] - v[f[:, 0]], v[f[:, 2]] - v[f[:, 0]])
    if np.sum(face * m.n[f[:, 0]]) < 0:
        m.f = m.f[:, ::-1]
    return m


def split(m, val, fn=None):
    """val=0 인 선을 따라 삼각형을 정확히 자른다. (val<0 쪽, val>0 쪽)"""
    val = np.where(np.abs(val) < 2e-4, 0, val)
    s = np.sign(val).astype(int)
    fs = s[m.f]
    mixed = (fs.min(1) < 0) & (fs.max(1) > 0)
    inside = [m.f[~mixed & (fs.min(1) < 0)]]
    outside = [m.f[~mixed & (fs.min(1) >= 0)]]
    tris = m.f[mixed]
    edges = np.concatenate([tris[:, [0, 1]], tris[:, [1, 2]], tris[:, [2, 0]]])
    edges = np.sort(edges[s[edges[:, 0]] * s[edges[:, 1]] < 0], 1)
    v, n = m.v, m.n
    if len(edges):
        uniq = np.unique(edges, axis=0)
        a, b = val[uniq[:, 0]], val[uniq[:, 1]]
        t = (a / (a - b))[:, None]
        nv = m.v[uniq[:, 0]] * (1 - t) + m.v[uniq[:, 1]] * t
        nn = unit(m.n[uniq[:, 0]] * (1 - t) + m.n[uniq[:, 1]] * t)
        if fn is not None:
            nv = project(fn, nv, 1, keep_x0=True)
            nn = unit(grad(fn, nv))
        key = {(int(p), int(q)): len(m.v) + i for i, (p, q) in enumerate(uniq)}
        v = np.concatenate([m.v, nv]); n = np.concatenate([m.n, nn])
        ins, out = [], []
        for tri in tris:
            poly = {-1: [], 1: []}
            for i in range(3):
                p, q = int(tri[i]), int(tri[(i + 1) % 3])
                if s[p] <= 0: poly[-1].append(p)
                if s[p] >= 0: poly[1].append(p)
                if s[p] * s[q] < 0:
                    k = key[(min(p, q), max(p, q))]
                    poly[-1].append(k); poly[1].append(k)
            for side, dst in ((-1, ins), (1, out)):
                c = poly[side]
                for i in range(1, len(c) - 1):
                    dst.append((c[0], c[i], c[i + 1]))
        inside.append(np.array(ins, int).reshape(-1, 3)); outside.append(np.array(out, int).reshape(-1, 3))
    return Mesh(v, np.concatenate(inside), n).compact(), Mesh(v, np.concatenate(outside), n).compact()


def border(m, skip_x0=True):
    """열린 가장자리의 (시작, 끝) 점"""
    e = np.concatenate([m.f[:, [0, 1]], m.f[:, [1, 2]], m.f[:, [2, 0]]])
    k = np.sort(e, 1)
    _, idx, cnt = np.unique(k, axis=0, return_index=True, return_counts=True)
    e = e[idx[cnt == 1]]
    if skip_x0:
        e = e[~((np.abs(m.v[e[:, 0], 0]) < 1e-5) & (np.abs(m.v[e[:, 1], 0]) < 1e-5))]
    return e


def walls(m, move):
    """가장자리에서 move(점, 법선) 이 정한 자리까지 벽을 세운다"""
    e = border(m)
    a, b = m.v[e[:, 0]], m.v[e[:, 1]]
    c, d = move(a, m.n[e[:, 0]]), move(b, m.n[e[:, 1]])
    k = len(e)
    v = np.concatenate([a, b, c, d])
    i = np.arange(k)
    f = np.concatenate([np.stack([i, i + k, i + 3 * k], 1), np.stack([i, i + 3 * k, i + 2 * k], 1)])
    # 같은 자리의 점끼리 법선을 섞어 벽이 부드럽게 이어지게
    fn = np.cross(b - a, d - a)
    out = Mesh(v, f, np.tile(unit(fn), (4, 1)))
    _, inv = np.unique(np.round(v, 5), axis=0, return_inverse=True)
    acc = np.zeros((inv.max() + 1, 3)); np.add.at(acc, inv.ravel(), out.n)
    soft = unit(acc[inv.ravel()])
    keep = np.sum(soft * out.n, 1) > 0.75
    out.n = np.where(keep[:, None], soft, out.n)
    return out.flip()


def rbox(size, r=0.01, seg=3):
    """모서리를 둥글린 상자(베벨)"""
    size = np.array(size, float) / 2
    r = min(r, size.min() * 0.999)
    t = np.tan(np.linspace(0, np.pi / 4, seg + 1))
    g = np.concatenate([-t[::-1], t])
    k = len(g)
    parts = []
    u, w = np.meshgrid(g, g, indexing='ij')
    inner = np.repeat([-1.0, 1.0], seg + 1)
    iu, iw = np.meshgrid(inner, inner, indexing='ij')
    idx = np.arange(k * k).reshape(k, k)
    q = np.stack([idx[:-1, :-1], idx[1:, :-1], idx[1:, 1:], idx[:-1, 1:]], -1).reshape(-1, 4)
    for a in range(3):
        b, c = (a + 1) % 3, (a + 2) % 3
        for s in (-1, 1):
            d = np.zeros((k * k, 3)); core = np.zeros((k * k, 3))
            d[:, a] = s; d[:, b] = u.ravel(); d[:, c] = w.ravel()
            core[:, a] = s; core[:, b] = iu.ravel(); core[:, c] = iw.ravel()
            n = unit(d)
            f = np.concatenate([q[:, [0, 1, 2]], q[:, [0, 2, 3]]])
            parts.append(Mesh(core * (size - r) + n * r, f if s > 0 else f[:, ::-1], n))
    return join(parts)


def lathe(profile, seg=64, sharp=40, axis='x'):
    """(축 방향, 반지름) 윤곽을 돌린다. 꺾임이 sharp 도를 넘는 곳은 각지게"""
    p = np.array(profile, float)
    d = unit(np.diff(p, axis=0))
    sn = np.stack([-d[:, 1], d[:, 0]], 1)
    rows = []
    for i in range(len(p) - 1):
        ends = []
        for j, other in ((i, i - 1), (i + 1, i + 1)):
            n = sn[i]
            if 0 <= other < len(sn) and np.dot(sn[i], sn[other]) > np.cos(np.radians(sharp)):
                n = unit(sn[i] + sn[other])
            ends.append((p[j], n))
        rows.append(ends)
    a = np.linspace(0, 2 * np.pi, seg + 1)
    c, s = np.cos(a), np.sin(a)
    parts = []
    for (p0, n0), (p1, n1) in rows:
        ring = lambda q, n: (np.stack([np.full_like(c, q[0]), q[1] * c, q[1] * s], 1), np.stack([np.full_like(c, n[0]), n[1] * c, n[1] * s], 1))
        v0, m0 = ring(p0, n0); v1, m1 = ring(p1, n1)
        i = np.arange(seg); k = seg + 1
        f = np.concatenate([np.stack([i, i + k, i + 1], 1), np.stack([i + 1, i + k, i + k + 1], 1)])
        parts.append(Mesh(np.concatenate([v0, v1]), f, np.concatenate([m0, m1])))
    m = join(parts)
    face = np.cross(m.v[m.f[:, 1]] - m.v[m.f[:, 0]], m.v[m.f[:, 2]] - m.v[m.f[:, 0]])
    if np.sum(face * m.n[m.f[:, 0]]) < 0:
        m.f = m.f[:, ::-1]
    ok = np.linalg.norm(np.cross(m.v[m.f[:, 1]] - m.v[m.f[:, 0]], m.v[m.f[:, 2]] - m.v[m.f[:, 0]]), axis=1) > 1e-10
    m.f = m.f[ok]
    if axis == 'z':
        m = m.turned('y', -90)
    if axis == 'y':
        m = m.turned('z', 90)
    return m


def sweep(path, r, seg=8):
    """길을 따라가는 둥근 막대"""
    p = np.array(path, float)
    t = unit(np.gradient(p, axis=0))
    up = np.array([0, 1, 0.001]) if abs(t[0, 1]) < 0.9 else np.array([1, 0, 0.001])
    a = np.linspace(0, 2 * np.pi, seg, endpoint=False)
    v, n = [], []
    rr = np.broadcast_to(r, len(p))
    for i in range(len(p)):
        s = unit(np.cross(t[i], up)); u = np.cross(s, t[i]); up = u
        ring = np.cos(a)[:, None] * s + np.sin(a)[:, None] * u
        v.append(p[i] + ring * rr[i]); n.append(ring)
    f = []
    for i in range(len(p) - 1):
        for j in range(seg):
            q, w = i * seg + j, i * seg + (j + 1) % seg
            f += [(q, w, q + seg), (w, w + seg, q + seg)]
    m = Mesh(np.concatenate(v), f, np.concatenate(n))
    for end, c in ((0, p[0]), (len(p) - 1, p[-1])):
        base = end * seg
        d = -t[0] if end == 0 else t[-1]
        cap = Mesh(np.concatenate([m.v[base:base + seg], [c]]), [(j, (j + 1) % seg, seg) for j in range(seg)], np.tile(d, (seg + 1, 1)))
        if np.dot(np.cross(cap.v[1] - cap.v[0], cap.v[seg] - cap.v[0]), d) < 0:
            cap.f = cap.f[:, ::-1]
        m = join([m, cap])
    face = np.cross(m.v[m.f[:, 1]] - m.v[m.f[:, 0]], m.v[m.f[:, 2]] - m.v[m.f[:, 0]])
    bad = np.sum(face * m.n[m.f[:, 0]], 1) < 0
    m.f[bad] = m.f[bad][:, ::-1]
    return m
