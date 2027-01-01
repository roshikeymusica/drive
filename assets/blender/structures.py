"""구조물: 터널 속(8m 조각)과 입구, 다리 상판(4m 조각)과 아치, 등대, 집 3종, 휴게소.

사용법: python structures.py look <폴더> <이름들>   여러 각도의 확인용 그림
        python structures.py export                structures_raw.glb
좌표는 길에 맞춘다: 원점이 길바닥 가운데, 앞이 +Z, 왼쪽이 +X. 집과 등대는 마당 바닥이 y=0, 앞이 +Z.
놓는 자리와 차를 막는 크기는 src/world/gen/sites.ts 에 있다.
"""
import os
import sys
import numpy as np
from surf import Mesh, lathe, rbox, sweep, unit
import structure_tex as T

L = 0  # 세밀함: 0 가까이, 1 중간, 2 멀리
WHITE = (1, 1, 1)
DARK = (.10, .105, .11)
GREEN = (.17, .24, .22)
RED = (.62, .055, .03)


class Skin:
    """점마다 그림 좌표(0..1, 가로는 넘쳐도 된다)와 색을 가진 메시"""

    def __init__(self, v, n, uv, f, tint=WHITE):
        self.v, self.n, self.uv, self.f = (np.asarray(a, t) for a, t in ((v, float), (n, float), (uv, float), (f, int)))
        self.c = np.broadcast_to(np.asarray(tint, float), (len(self.v), 3)).copy()

    def at(self, x=0, y=0, z=0):
        self.v = self.v + [x, y, z]; return self

    def turn(self, deg):
        a = np.radians(deg); m = np.array([[np.cos(a), 0, np.sin(a)], [0, 1, 0], [-np.sin(a), 0, np.cos(a)]])
        self.v = self.v @ m.T; self.n = self.n @ m.T; return self

    def copy(self):
        s = Skin(self.v, self.n, self.uv, self.f); s.c = self.c.copy(); return s

    def mirror(self):
        s = self.copy(); k = np.array([-1, 1, 1]); s.v = s.v * k; s.n = s.n * k; s.f = s.f[:, ::-1]; return s


def merge(parts):
    flat = []
    def walk(p):
        for q in p: walk(q) if isinstance(q, (list, tuple)) else flat.append(q)
    walk(parts)
    at = np.cumsum([0] + [len(p.v) for p in flat])
    s = Skin(np.concatenate([p.v for p in flat]), np.concatenate([p.n for p in flat]), np.concatenate([p.uv for p in flat]), np.concatenate([p.f + a for p, a in zip(flat, at)]))
    s.c = np.concatenate([p.c for p in flat]); return s


def cut(v, n, t, f, val, step):
    """val 이 step 의 배수인 곳마다 삼각형을 자른다. 자른 뒤 면마다 몇 번째 줄인지도 돌려준다"""
    A = np.concatenate([v, n, t, val[:, None] / step], 1)
    polys, band = [], []
    for tri in f:
        p = A[tri]; lo, hi = p[:, -1].min(), p[:, -1].max()
        k0, k1 = int(np.floor(lo + 1e-6)), int(np.ceil(hi - 1e-6))
        for k in range(k0, max(k1, k0 + 1)):
            q = p
            for edge, s in ((k, 1), (k + 1, -1)):
                d = (q[:, -1] - edge) * s; out = []
                for i in range(len(q)):
                    j = (i + 1) % len(q)
                    if d[i] >= -1e-7: out.append(q[i])
                    if d[i] * d[j] < -1e-14 and min(d[i], d[j]) < -1e-7: w = d[i] / (d[i] - d[j]); out.append(q[i] + (q[j] - q[i]) * w)
                q = np.array(out)
                if len(q) < 3: break
            if len(q) >= 3: polys.append(q); band.append(k)
    V = np.concatenate(polys); at = np.cumsum([0] + [len(p) for p in polys])
    F = np.array([(a, a + i, a + i + 1) for a, p in zip(at, polys) for i in range(1, len(p) - 1)])
    B = np.concatenate([np.full(len(p), b) for p, b in zip(polys, band)])
    return V[:, :3], unit(V[:, 3:6]), V[:, 6:8], F, B


_n = [0]


def skin(m, strip, uv, tint=WHITE, scale=1.0, loose=True):
    """uv 는 미터. 세로는 띠 높이마다 잘라 쌓는다"""
    y, h, hm, wm = T.STRIPS[strip]
    uv = np.asarray(uv, float) * scale * (2 if strip == 'asphalt' else 1)
    if loose: _n[0] += 1; uv = uv + [(_n[0] * 3.713) % wm, 0]
    v, n, t, f, b = cut(m.v, m.n, uv, m.f, uv[:, 1], hm)
    row = np.clip(t[:, 1] / hm - b, 0, 1)
    py = y + T.PAD + (1 - row) * (h - 2 * T.PAD)
    s = Skin(v, n, np.stack([t[:, 0] / wm, py / T.H], 1), f, tint)
    s.uv[:, 0] -= np.floor(s.uv[:, 0].min())
    return s


def fine(m, step):
    """그늘을 점에 구울 수 있게 큰 면을 잘게 나눈다"""
    step = step * (1, 2.2, 1e9)[L]
    v, n, f = m.v, m.n, m.f; t = np.zeros((len(v), 2))
    for a in range(3):
        lo, hi = v[:, a].min(), v[:, a].max(); k = int(np.ceil((hi - lo) / step - .01))
        if k > 1: v, n, t, f, _ = cut(v, n, t, f, v[:, a] - lo, (hi - lo) / k)
    return Mesh(v, f, n)


def project(m, swap=False):
    """면이 향한 쪽에서 본 좌표(미터). 면마다 점을 따로 쓴다"""
    fn = np.cross(m.v[m.f[:, 1]] - m.v[m.f[:, 0]], m.v[m.f[:, 2]] - m.v[m.f[:, 0]])
    a = np.argmax(np.abs(fn) + [0, 1e-9, 0], 1).repeat(3)
    v, n = m.v[m.f.ravel()], m.n[m.f.ravel()]
    u = np.where(a == 0, v[:, 2], np.where(a == 1, v[:, 2 if swap else 0], v[:, 0])); w = np.where(a == 1, v[:, 0 if swap else 2], v[:, 1])
    return Mesh(v, np.arange(len(v)).reshape(-1, 3), n), np.stack([u, w], 1)


def box(size, at, strip='concrete', tint=WHITE, r=.03, step=1.6, swap=False, scale=None, turn=0, loose=True, flat=False):
    """모서리를 둥글린 상자. at 은 밑면 가운데"""
    if L == 2 or flat or min(size) < .075: m = flatbox(size)
    else: m = rbox(size, r, 1)
    m = m.moved(0, size[1] / 2, 0)
    m, uv = project(fine(m, step), swap)
    if strip == 'wood' and size[1] > 1.5 * max(size[0], size[2]): uv = np.stack([m.v[:, 1], np.where(np.abs(m.n[:, 0]) > .7, m.v[:, 2], m.v[:, 0])], 1)  # 세운 기둥은 결도 세로
    return skin(m, strip, uv, tint, scale or (1.35 if strip == 'stone' and max(size) < 16 else 1), loose).turn(turn).at(*at)


def flatbox(size):
    v, n, f = [], [], []
    for a in range(3):
        b, c = (a + 1) % 3, (a + 2) % 3
        for s in (-1, 1):
            k = len(v)
            for p, q in ((-1, -1), (1, -1), (1, 1), (-1, 1)):
                x = [0, 0, 0]; x[a] = s * size[a] / 2; x[b] = p * size[b] / 2; x[c] = q * size[c] / 2; v.append(x); m = [0, 0, 0]; m[a] = s; n.append(m)
            f += [(k, k + 1, k + 2), (k, k + 2, k + 3)] if s > 0 else [(k, k + 2, k + 1), (k, k + 3, k + 2)]
    return Mesh(v, f, n)


def sheet(rows, out, strip, tint=WHITE, uv=None, scale=1.0, sharp=35, loose=True):
    """rows[i][j] 점들을 잇는 면. out(점) 은 바깥쪽. uv 를 안 주면 길이를 재서 쓴다(가로 i, 세로 j)"""
    P = np.asarray(rows, float); a, b = P.shape[:2]
    if uv is None:
        du = np.linalg.norm(np.diff(P, axis=0), axis=2).mean(1); dv = np.linalg.norm(np.diff(P, axis=1), axis=2).mean(0)
        U, V = np.meshgrid(np.concatenate([[0], np.cumsum(du)]), np.concatenate([[0], np.cumsum(dv)]), indexing='ij'); uv = np.stack([U, V], -1)
    uv = np.asarray(uv, float)
    vs, ns, ts = [], [], []
    q = np.stack([P[:-1, :-1], P[1:, :-1], P[1:, 1:], P[:-1, 1:]], 2); tq = np.stack([uv[:-1, :-1], uv[1:, :-1], uv[1:, 1:], uv[:-1, 1:]], 2)
    fn = unit(np.cross(q[:, :, 2] - q[:, :, 0], q[:, :, 3] - q[:, :, 1]))
    face = np.asarray(out(q.mean(2).reshape(-1, 3)), float).reshape(fn.shape)
    flip = np.sum(fn * face) < 0
    if flip: fn = -fn
    # 이웃한 면과 각이 작으면 법선을 섞는다
    c = np.cos(np.radians(sharp)); N = np.zeros((a - 1, b - 1, 4, 3))
    for k, (di, dj) in enumerate(((0, 0), (1, 0), (1, 1), (0, 1))):
        acc = np.zeros_like(fn)
        for oi in (di - 1, di):
            for oj in (dj - 1, dj):
                i, j = np.arange(a - 1) + oi, np.arange(b - 1) + oj
                ok = ((i >= 0) & (i < a - 1))[:, None] & ((j >= 0) & (j < b - 1))[None]
                m = fn[np.clip(i, 0, a - 2)][:, np.clip(j, 0, b - 2)]
                ok = ok & (np.sum(m * fn, -1) > c); acc += m * ok[..., None]
        N[:, :, k] = unit(acc)
    k = np.arange((a - 1) * (b - 1))[:, None] * 4
    f = np.concatenate([k + [0, 1, 2], k + [0, 2, 3]]); f = f[:, ::-1] if flip else f
    m = Mesh(q.reshape(-1, 3), f, N.reshape(-1, 3))
    area = np.linalg.norm(np.cross(m.v[f[:, 1]] - m.v[f[:, 0]], m.v[f[:, 2]] - m.v[f[:, 0]]), axis=1); m.f = f[area > 1e-9]
    return skin(m, strip, tq.reshape(-1, 2), tint, scale, loose)


def card(name, w, h, at, face='z', part=(0, 1), tint=WHITE):
    """낱장 그림 한 장. at 은 가운데 아래, face 는 향하는 쪽"""
    x, y, pw, ph = T.CARDS[name]; x, pw = x + part[0] * pw, (part[1] - part[0]) * pw
    n = {'z': (0, 0, 1), '-z': (0, 0, -1), 'x': (1, 0, 0), '-x': (-1, 0, 0), '-y': (0, -1, 0)}[face]; n = np.array(n, float)
    up = np.array([0, 1., 0]) if face != '-y' else np.array([0, 0, 1.]); right = np.cross(up, n)
    v = [np.array(at) + right * a * w / 2 + up * b * h for a, b in ((-1, 0), (1, 0), (1, 1), (-1, 1))]
    e = 3; uv = [((x + (e if a < 0 else pw - e)) / T.W, (y + (ph - e if b == 0 else e)) / T.H) for a, b in ((-1, 0), (1, 0), (1, 1), (-1, 1))]
    return Skin(v, [n] * 4, uv, [(0, 1, 2), (0, 2, 3)], tint)


def pipe(path, r, tint=DARK, seg=8, strip='metal'):
    seg = (seg, 5, 3)[L]
    m = sweep(path, r, seg); p = np.asarray(path, float); d = unit(p[-1] - p[0])
    return skin(m, strip, np.stack([m.v @ d, np.abs(m.n @ np.array([.3, .8, .5])) * .2 + .1], 1), tint)


def round_(profile, seg, strip, tint=WHITE, sharp=35, scale=1.0):
    """세운 회전체. profile: (높이, 반지름)"""
    seg = (seg, seg // 2, max(6, seg // 4))[L]
    a = np.linspace(0, 2 * np.pi, seg + 1); p = np.asarray(profile, float)
    rows = np.stack([np.stack([r * np.cos(a), np.full_like(a, y), r * np.sin(a)], 1) for y, r in p], 1)
    R = max(p[:, 1].max(), .05); run = np.concatenate([[0], np.cumsum(np.linalg.norm(np.diff(p, axis=0), axis=1))])
    wm = T.STRIPS[strip][3]; turn = max(1, round(2 * np.pi * R * scale / wm)) * wm / scale if 2 * np.pi * R * scale > wm * .5 else 2 * np.pi * R
    U, V = np.meshgrid(a / (2 * np.pi) * turn, run + (p[0, 0] if p[0, 0] > -50 else 0), indexing='ij')
    mid = np.array([0, p[:, 0].mean(), 0])
    d = unit(np.diff(p, axis=0))
    def out(q):
        rad = np.stack([q[:, 0], 0 * q[:, 0], q[:, 2]], 1); rad = unit(rad); nr = np.stack([d[:, 0], -d[:, 1]], 1); nn = np.tile(nr, (seg, 1)); return rad * nn[:, :1] + np.array([0, 1, 0]) * nn[:, 1:]
    return sheet(rows, out, strip, tint, np.stack([U, V], -1), scale, sharp)


# ---------------------------------------------------------------- 터널
# 폭은 src/world/gen/width.ts 와 맞춘다. WALL = INSIDE_HALF, SPRING + RISE = BORE_TOP
WALL, SPRING, RISE = 13.0, 3.0, 7.6
LAMP = 6.3  # 조명의 좌우 자리


def ceiling(y):
    """높이 y 에서 벽까지의 거리"""
    return WALL * np.sqrt(1 - ((y - SPRING) / RISE) ** 2)


def arch_line(n, grow=0.0, low=0.0):
    """왼쪽 바닥에서 천장을 넘어 오른쪽 바닥까지"""
    a = np.linspace(0, np.pi, n)
    p = np.stack([(WALL + grow) * np.cos(a), SPRING + (RISE + grow) * np.sin(a)], 1)
    return np.concatenate([[[WALL + grow, low]], p, [[-WALL - grow, low]]])


def bore():
    n = (25, 15, 9)[L]; out = []
    inward = lambda q: np.stack([-q[:, 0], 4 - q[:, 1], 0 * q[:, 0]], 1)
    line = arch_line(n)
    zs = np.linspace(0, 8, (5, 3, 2)[L])
    out.append(sheet([[(x, y, z) for x, y in line] for z in zs], inward, 'concrete', (.80, .78, .74), loose=False))
    if L < 2:  # 8m 마다 두르는 갈비뼈
        rib = arch_line(n, -.16); z0, z1 = 7.72, 8.0
        for z2, z3 in ((0, .28), (7.72, 8.0)):
            out.append(sheet([[(x, y, z) for x, y in rib] for z in (z2, z3)], inward, 'concrete', (.70, .69, .66)))
        for z, s in ((.28, 1), (7.72, -1)):
            out.append(sheet([[(x, y, z) for x, y in q] for q in (rib, line)], lambda q, s=s: np.tile([0, 0, s], (len(q), 1)), 'concrete', (.6, .59, .57)))
    for s in (1, -1):
        # 밝은 법랑 판, 그 위의 마감, 보도와 연석
        x = (WALL - .27) * s
        out.append(sheet([[(x, .14, z), (x, 2.54, z)] for z in zs], lambda q: np.tile([-s, 0, 0], (len(q), 1)), 'panel', (1, .99, .95), np.array([[(z, 0), (z, 2.4 - 1e-4)] for z in zs]), loose=False))
        out.append(box((.30, .09, 8), ((WALL - .13) * s, 2.54, 4), 'metal', (.5, .5, .5), .01, 9))
        out.append(box((1.30, .5, 8), ((WALL - .80) * s, -.36, 4), 'concrete', (.9, .9, .88), .025, 9, swap=True))
        if L < 2: out.append(box((.14, .30, 8), ((WALL - 1.43) * s, -.14, 4), 'concrete', (1.25, 1.22, 1.12), .03, 9, swap=True))
        # 조명
        lx, ly = LAMP * s, SPRING + RISE * np.sqrt(1 - (LAMP / WALL) ** 2) - .175
        if L < 2: out.append(box((.42, .16, 1.7), (lx, ly, 4), 'metal', (.32, .33, .34), .02, 9))
        out.append(card('lamp', 1.5, .30, (lx, ly - .012, 4 - .15), '-y'))
        if L == 0:
            for z in (3.4, 4.6): out.append(box((.05, .5, .05), (lx, ly + .1, z), 'metal', DARK, .01, 9))
    if L < 2:
        for y, r in ((4.55, .055), (4.38, .035), (4.28, .035)):
            x = ceiling(y) - .14; out.append(pipe([(x, y, 0), (x, y, 8)], r, (.20, .20, .21), 6))
    if L == 0:
        for z in (2, 6): out.append(box((.30, .05, .05), (ceiling(4.2) - .2, 4.2, z), 'metal', (.25, .25, .26), .01, 9))
        x = -WALL + .32
        out.append(box((.08, .36, .98), (x - .03, 1.72, 5.5), 'metal', (.4, .42, .4), .01, 9)); out.append(card('exit', .92, .31, (x + .02, 1.745, 5.5), 'x'))
        out.append(box((.18, .75, .55), (-WALL + .34, .55, 1.6), 'metal', RED, .02, 9))
    return merge(out)


def portal():
    """앞(+Z)이 터널 밖. 막돌로 쌓은 벽에 콘크리트 아치를 두른다"""
    out = []; n = (29, 17, 11)[L]
    line = arch_line(n, .55, -1.5); X = 18.9
    top = lambda x: 12.95 - 1.1 * (np.abs(x) / X) ** 2
    def edge(p):  # 아치 둘레의 점에서 벽 바깥 둘레로
        x, y = p; d = np.array([x, max(y - 1.5, 0)]) + 1e-9; k = 1e9
        if abs(d[0]) > 1e-6: k = min(k, (X - abs(x)) / abs(d[0]))
        for _ in range(1):
            lo, hi = 0, 20
            for _ in range(40):
                m = (lo + hi) / 2; q = np.array(p) + d * m
                if q[1] < top(min(abs(q[0]), X)): lo = m
                else: hi = m
            k = min(k, lo)
        return np.array(p) + d * k
    outer = np.array([edge(p) for p in line]); outer[0], outer[-1] = (X, -1.5), (-X, -1.5)
    steps = np.linspace(0, 1, (6, 4, 2)[L])
    rows = [[(*(a * (1 - t) + b * t), 0) for t in steps] for a, b in zip(line, outer)]
    # 모서리가 비지 않게 위쪽 귀퉁이를 메운다
    uv = [[(p[0], p[1]) for p in r] for r in rows]
    front = lambda q: np.tile([0, 0, 1.], (len(q), 1))
    out.append(sheet(rows, front, 'stone', (1.0, .98, .95), uv))
    corner = np.array([X, top(X)])
    for s in (1, -1):
        pts = outer[outer[:, 0] * s > 0]; flat = pts[np.abs(np.abs(pts[:, 0]) - X) < 1e-6]; hi = pts[np.abs(np.abs(pts[:, 0]) - X) >= 1e-6]
        a = flat[np.argmax(flat[:, 1])]; b = hi[np.argmax(np.abs(hi[:, 0]))]; c = corner * [s, 1]
        tri = [[(*a, 0), (*a, 0)], [(*b, 0), (*c, 0)]]
        out.append(sheet(tri, front, 'stone', (1.0, .98, .95), [[(p[0], p[1]) for p in r] for r in tri]))
    # 아치 테두리: 앞으로 30cm 나온 콘크리트
    a0, a1 = arch_line(n, 0, -1), arch_line(n, .95, -1)
    conc = (1.22, 1.18, 1.10)
    out.append(sheet([[(*p, .32), (*q, .32)] for p, q in zip(a0, a1)], front, 'concrete', conc, sharp=60))
    out.append(sheet([[(*p, .32), (*p, -.4)] for p in a0], lambda q: np.stack([-q[:, 0], 4 - q[:, 1], 0 * q[:, 0]], 1), 'concrete', conc))
    out.append(sheet([[(*p, .32), (*p, -.1)] for p in a1], lambda q: np.stack([q[:, 0], q[:, 1] - 4, 0 * q[:, 0]], 1), 'concrete', conc))
    if L == 0:  # 아치돌 이음새
        for p, q in list(zip(a0, a1))[2:-2:2]:
            d = unit(q - p); t = np.array([-d[1], d[0]]) * .012
            out.append(sheet([[(*(p + t), .326), (*(q + t), .326)], [(*(p - t), .326), (*(q - t), .326)]], front, 'concrete', (.25, .24, .22)))
    # 벽 위의 갓돌
    xs = np.linspace(-X - .15, X + .15, (19, 11, 7)[L]); prof = [(-.9, 0), (-.9, .42), (.38, .42), (.38, .06), (.28, 0), (-.9, 0)]
    out.append(sheet([[(x, top(min(abs(x), X)) + dy, dz) for dz, dy in prof] for x in xs], lambda q: np.stack([0 * q[:, 0], q[:, 1] - top(np.minimum(np.abs(q[:, 0]), X)) - .2, (q[:, 2] + .26) * .5], 1), 'concrete', conc, sharp=30))
    for s in (1, -1):
        out.append(box((1.0, 14.2, .55), (15.15 * s, -1.5, .18), 'concrete', conc, .05))
        out.append(box((1.35, .35, .85), (15.15 * s, 12.7, .2), 'concrete', conc, .04))
        out.append(box((3.5, 2.1, .35), (17.4 * s, -1.5, .12), 'concrete', (1.0, .98, .94), .04))
        out.append(box((.7, 14.0, 10.5), (18.6 * s, -1.5, -5.32), 'stone', (.9, .88, .86), .05))
        out.append(box((.95, .35, 10.6), (18.6 * s, 12.3, -5.3), 'concrete', conc, .04))
        out.append(card('lamp', .8, .22, (8.5 * s, 11.13, .62), '-y'))
        if L < 2: out.append(box((.95, .16, .36), (8.5 * s, 11.15, .6), 'metal', DARK, .02, 9)); out.append(pipe([(8.5 * s, 11.3, .5), (8.5 * s, 11.75, .3), (8.5 * s, 11.8, 0)], .035))
        if L == 0: out.append(pipe([(17.0 * s, 11.6, .14), (17.0 * s, .6, .14)], .07, (.3, .29, .28)))
    out.append(box((37.8, 1.9, .2), (0, 10.95, -1.0), 'concrete', (.3, .3, .3), .01, 9))  # 뒤가 비치지 않게
    return merge(out)


# ---------------------------------------------------------------- 다리
def deck():
    out = []; zs = np.linspace(0, 4, (3, 2, 2)[L])
    half = [(12.12, -.08), (12.12, .34), (12.16, .38), (12.75, .38), (13.02, .38), (13.06, .34), (13.06, -.50), (13.0, -.56), (10.75, -.74), (10.5, -.80), (9.95, -1.66), (9.8, -1.72), (0, -1.72)]
    for s in (1, -1):
        out.append(sheet([[(x * s, y, z) for x, y in half] for z in zs], lambda q: np.where((q[:, 1] < -.57)[:, None], np.stack([q[:, 0] * .2, -np.ones(len(q)), 0 * q[:, 0]], 1), np.where((np.abs(q[:, 0]) > 13.0)[:, None], [s, 0, 0], np.where((q[:, 1] > .37)[:, None], [0, 1, 0], [-s, 0, 0]))), 'concrete', (1.08, 1.05, .99), loose=False))
    out.append(sheet([[(x, -.05, z) for x in (-12.14, 0, 12.14)] for z in zs], lambda q: np.tile([0, 1, 0], (len(q), 1)), 'concrete', (.7, .69, .66)))
    for s in (1, -1):
        x = 12.6 * s
        for z in (1, 3) if L < 2 else (): out.append(box((.13, .80, .16), (x, .36, z), 'metal', GREEN, .015, 9))
        for y, w in ((.60, .07), (.84, .07), (1.10, .11)) if L < 2 else ((.85, .5),):
            out.append(box((.09 if L < 2 else .05, w, 4), (x, y, 2), 'metal', GREEN, .015, 9))
        if L == 0:
            for z in (1, 3): out.append(box((.26, .03, .30), (x, .375, z), 'metal', (.3, .3, .3), .005, 9))
            out.append(box((.10, .35, .10), (12.85 * s, -.86, 2), 'metal', (.25, .24, .22), .01, 9))
    return merge(out)


RIB = lambda z: -2.62 - 11.6 * (np.abs(z) / 41) ** 2


def arch():
    out = []; zs = np.linspace(-41.5, 41.5, (23, 15, 9)[L]); w = .8
    deep = lambda z: .62 + .32 * (np.abs(z) / 41) ** 1.5
    for cx in (8.6, 0, -8.6):
        b = .06
        sec = lambda z: [(-w, -1 + b), (-w, 1 - b), (-w + b, 1), (w - b, 1), (w, 1 - b), (w, -1 + b), (w - b, -1), (-w + b, -1), (-w, -1 + b)]
        rows = []
        for z in zs:
            e = .05; d = unit(np.array([0, RIB(z + e) - RIB(z - e), 2 * e])); up = np.array([0, d[2], -d[1]])
            rows.append([np.array([cx + x, RIB(z), z]) + up * y * deep(z) for x, y in sec(z)])
        R = np.array(rows); mid = R.mean(1)
        out.append(sheet(R, lambda q: (q.reshape(len(zs) - 1, 8, 3) - ((mid[1:] + mid[:-1]) / 2)[:, None]).reshape(-1, 3), 'concrete', (1.12, 1.09, 1.02)))
        for z in (-40, -32, -24, -16, 16, 24, 32, 40):
            y0 = RIB(z); out.append(box((.85, -1.72 - y0, .7), (cx, y0, z), 'concrete', (1.1, 1.07, 1.0), .05, 9, flat=cx == 0))  # 가운데 줄은 상판에 가려 둥근 모서리가 안 보인다
        out.append(box((1.1, 1.15, 21), (cx, -2.8, 0), 'concrete', (1.08, 1.05, .98), .05, 11))
        for s in (1, -1):
            out.append(box((2.5, 15, 6), (cx, -27.5, 42 * s), 'concrete', (.95, .92, .86), .12, 8))
            out.append(box((3.0, 1.0, 6.8), (cx, -13.2, 42.2 * s), 'concrete', (1.0, .97, .91), .08, 9))
    for z in (-40, -32, -24, -16, 16, 24, 32, 40): out.append(box((20.4, .55, .95), (0, -2.26, z), 'concrete', (1.1, 1.07, 1.0), .05, 9))
    for z in (-33, -24, -14, 0, 14, 24, 33): out.append(box((16.4, .75, .6), (0, RIB(z) - .4, z), 'concrete', (1.02, .99, .93), .05, 9, flat=True))
    for s in (1, -1):
        out.append(box((25.4, 24, 7.5), (0, -25.75, 48.2 * s), 'stone', (.95, .92, .88), .08, 13))
        out.append(box((26.0, .7, 8.2), (0, -2.5, 48.0 * s), 'concrete', (1.05, 1.02, .95), .06, 9))
        for t in (1, -1): out.append(box((.8, 9.2, 9), (12.5 * t, -9.35, 52.5 * s), 'stone', (.92, .9, .86), .06, 9))
    return merge(out)


# ---------------------------------------------------------------- 집의 부품
def window(x, y, w, h, z, face, kind='win_lit', shutters=True, wall=(0.,)):
    """벽면에 붙는 창문. face 쪽 벽의 좌표 z 에 놓는다. (x, y) 는 아래 가운데"""
    p = [card(kind, w, h, (0, 0, .03), 'z')]
    if L < 2:
        f = (.86, .83, .76)
        p += [box((w + .24, .09, .20), (0, -.09, .08), 'concrete', (1.9, 1.85, 1.7), .012, 9), box((w + .2, .10, .14), (0, h, .05), 'concrete', (1.8, 1.75, 1.6), .012, 9)]
        if L == 0: p += [box((.07, h, .10), (s * (w / 2 + .02), 0, .04), 'metal', f, .01, 9) for s in (1, -1)]
        if shutters:
            for s, part in ((1, (.5, 1)), (-1, (0, .5))):
                sx = s * (w * .75 + .08); p += [box((w / 2, h, .045), (sx, 0, .04), 'metal', (.10, .17, .18), .01, 9), card('win_shut', w / 2 - .01, h, (sx, 0, .068), 'z', part)]
    return place(merge(p), x, y, z, face)


def place(s, x, y, z, face):
    """+Z 를 보는 부품을 벽에 붙인다. x 는 벽을 따라, z 는 벽까지의 거리"""
    s = s.at(x, y, z); return s.turn({'z': 0, 'x': 90, '-z': 180, '-x': -90}[face])


def door(x, y, z, face, w=1.05, h=2.15, kind='door'):
    p = [card(kind, w, h, (0, 0, .03), 'z'), box((w + .3, .14, .18), (0, h, .05), 'concrete', (1.8, 1.75, 1.6), .012, 9)]
    if L < 2: p += [box((w + .5, .16, .7), (0, -.16, .30), 'stone', (1, .96, .9), .02, 9)] + [box((.12, h, .14), (s * (w / 2 + .05), 0, .04), 'concrete', (1.8, 1.75, 1.6), .012, 9) for s in (1, -1)]
    return place(merge(p), x, y, z, face)


def lamp(x, y, z, face):
    return place(merge([box((.16, .26, .16), (0, 0, .14), 'metal', DARK, .01, 9), card('lamp', .15, .15, (0, .05, .235), 'z'), card('lamp', .12, .12, (0, -.006, .08), '-y')]), x, y, z, face) if L < 2 else place(merge([card('lamp', .2, .25, (0, 0, .2), 'z')]), x, y, z, face)


def roof(w, d, y, h, over=.45, hip=0.0, tint=WHITE, axis='x'):
    """기와지붕. w 는 용마루 방향 길이, hip 은 양 끝이 안으로 기운 정도(0 이면 박공)"""
    X, Z = w / 2 + over, d / 2 + over; drop = h * over / (d / 2); R = X - hip * (d / 2 + over)
    yb, yt = y - drop, y + h; out = []; slope = np.hypot(Z, yt - yb); n = (6, 3, 2)[L]
    def slab(a, b, c, e, outward):  # a,b 처마 양 끝, c,e 용마루 양 끝
        t = np.linspace(0, 1, n); a, b, c, e = (np.array(q, float) for q in (a, b, c, e)); u0 = unit(b - a); sl = unit(np.cross(np.cross(u0, (c - a)), u0))
        rows = [[(a + (b - a) * i) * (1 - j) + (c + (e - c) * i) * j for j in t] for i in t]
        uv = [[((p - a) @ u0, (p - a) @ sl) for p in r] for r in rows]
        return sheet(rows, lambda q: np.tile(outward, (len(q), 1)), 'tile', tint, uv)
    for s in (1, -1):
        out.append(slab((-X, yb, Z * s), (X, yb, Z * s), (-R, yt, 0), (R, yt, 0), (0, 1, .3 * s)))
        if hip: out.append(slab((X * s, yb, -Z), (X * s, yb, Z), (R * s, yt, 0), (R * s, yt, 0), (.3 * s, 1, 0)))
        else:  # 박공 벽과 옆 마감
            gx = w / 2 * s; out.append(sheet([[(gx, y, -d / 2), (gx, y, -d / 2)], [(gx, y, 0), (gx, yt - .06, 0)], [(gx, y, d / 2), (gx, y, d / 2)]], lambda q: np.tile([s, 0, 0], (len(q), 1)), 'plaster', WHITE, [[(-d / 2, y), (-d / 2, y)], [(0, y), (0, yt)], [(d / 2, y), (d / 2, y)]]))
            for k in (1, -1): out.append(pipe([(X * s, yb, Z * k), (X * s, yt + .02, 0)], .085, (.42, .16, .08), 6))
        # 처마 밑
        out.append(sheet([[(-X, yb - .02, (d / 2 - .1) * s), (-X, yb - .02, Z * s)], [(X, yb - .02, (d / 2 - .1) * s), (X, yb - .02, Z * s)]], lambda q: np.tile([0, -1, 0], (len(q), 1)), 'wood', (.9, .85, .8)))
        if L < 2: out.append(pipe([(-X, yb - .01, (Z + .05) * s), (X, yb - .01, (Z + .05) * s)], .075, (.30, .26, .22), 6))
    out.append(pipe([(-R - .05, yt + .01, 0), (R + .05, yt + .01, 0)], .13, (.45, .17, .085), 8))
    if hip and L < 2:
        for a in (1, -1):
            for b in (1, -1): out.append(pipe([(X * a, yb + .02, Z * b), (R * a, yt + .02, 0)], .10, (.45, .17, .085), 6))
    m = merge(out); return m.turn(90) if axis == 'z' else m


def chimney(x, z, y0, y1):
    return merge([box((.7, y1 - y0, .55), (x, y0, z), 'plaster', (.95, .93, .9), .03, 2), box((.86, .12, .71), (x, y1, z), 'stone', WHITE, .02, 9), box((.5, .25, .35), (x, y1 + .12, z), 'metal', (.42, .16, .08), .03, 9)])


def stairs(x, z, n, w, top, face='z'):
    """top 높이에서 앞으로 내려오는 계단"""
    return [place(box((w, top + .6 - .17 * (i + 1), .32), (0, -.6, .15 + i * .30), 'stone', (1, .97, .92), .02, 9), x, 0, z, face) for i in range(n)]


def railing(path, h=1.0, step=1.1, tint=DARK):
    """난간: 기둥과 가로대 셋"""
    p = [np.array(q, float) for q in path]; out = []
    for a, b in zip(p[:-1], p[1:]):
        n = max(1, int(round(np.linalg.norm(b - a) / step)))
        for y in (h, h * .66, h * .33) if L < 2 else (h,): out.append(pipe([a + [0, y, 0], b + [0, y, 0]], .028 if y == h else .014, tint, 6))
        if L < 2:
            for i in range(n + 1): q = a + (b - a) * i / n; out.append(pipe([q, q + [0, h, 0]], .022, tint, 5))
    return out


def house_a():
    """이층집: 모임지붕, 아래층은 막돌"""
    w, d = 10, 8; c = (1.0, .97, .90); o = [box((w + .16, 5.2, d + .16), (0, -2.6, 0), 'stone', WHITE, .05), box((w, 3.2, d), (0, 2.6, 0), 'plaster', c, .04), box((w + .26, .16, d + .26), (0, 2.58, 0), 'concrete', (1.6, 1.55, 1.42), .02, 3)]
    o += [roof(w, d, 5.8, 2.1, .55, .9), chimney(2.8, -1.4, 6.6, 8.5)]
    o += [door(-1.2, .16, 4.08, 'z'), lamp(-.2, 2.15, 4.08, 'z'), window(-3.5, .9, 1.1, 1.35, 4.08, 'z'), window(2.6, .9, 1.9, 1.35, 4.08, 'z', shutters=False)]
    o += [window(x, 3.55, 1.05, 1.4, 4.0, 'z', k) for x, k in ((-3.3, 'win_dark'), (0, 'win_lit'), (3.3, 'win_lit'))]
    o += [window(x, 3.55, 1.05, 1.4, 4.0, '-z', k) for x, k in ((-3, 'win_lit'), (0, 'win_shut'), (3, 'win_dark'))] + [window(x, .9, 1.3, 1.35, 4.08, '-z', k) for x, k in ((-2.6, 'win_lit'), (2.2, 'win_lit'))]
    for f in ('x', '-x'): o += [window(-1.7, 3.55, 1.0, 1.4, 5.0, f, 'win_lit'), window(1.7, 3.55, 1.0, 1.4, 5.0, f, 'win_shut', False), window(0, .9, 1.2, 1.3, 5.08, f, 'win_dark')]
    # 현관 포치
    o += [box((.28, 2.45, .28), (x, .05, 6.0), 'wood', (1, .95, .9), .02, 9) for x in (-3.0, .6)] + [box((4.2, .2, .24), (-1.2, 2.5, 6.0), 'wood', WHITE, .02, 9)]
    o += [sheet([[(x, 2.62, 6.35), (x, 3.25, 4.05)] for x in (-3.4, 1.0)], lambda q: np.tile([0, 1, .2], (len(q), 1)), 'tile'), sheet([[(x, 2.58, 6.35), (x, 3.2, 4.05)] for x in (-3.4, 1.0)], lambda q: np.tile([0, -1, -.2], (len(q), 1)), 'wood', (.9, .85, .8)), box((4.6, 2.4, 2.6), (-1.2, -2.25, 5.35), 'stone', (1.05, 1, .95), .04)]
    return merge(o)


def balcony(w, d, y, z, face='z'):
    p = [box((w, .2, d), (0, 0, d / 2), 'concrete', (1.5, 1.45, 1.35), .03, 2)] + railing([(-w / 2 + .06, .2, 0), (-w / 2 + .06, .2, d - .06), (w / 2 - .06, .2, d - .06), (w / 2 - .06, .2, 0)])
    if L < 2: p += [box((.16, .5, .7), (x, -.5, .35), 'wood', WHITE, .02, 9) for x in (-w / 2 + .5, w / 2 - .5)]
    return place(merge(p), 0, y, z, face)


def house_b():
    """좁고 높은 박공집. 바다 쪽(뒤)에 발코니"""
    w, d = 7, 8; c = (.98, .80, .60); o = [box((d + .14, 3.0, w + .14), (0, -2.4, 0), 'stone', WHITE, .05), box((d, 5.4, w), (0, .55, 0), 'plaster', c, .04), roof(d, w, 5.95, 2.5, .45, 0), chimney(-2.3, 1.2, 7.0, 9.0)]
    o += [door(1.9, .62, 3.5, 'z'), lamp(1.0, 2.6, 3.5, 'z'), *stairs(1.9, 3.85, 3, 1.7, .5)]
    o += [window(x, y, 1.0, 1.4, 3.5, 'z', k) for x, y, k in ((-2.6, 1.2, 'win_lit'), (-2.6, 3.9, 'win_dark'), (0, 3.9, 'win_lit'), (2.6, 3.9, 'win_lit'))] + [window(-.35, 1.2, 1.0, 1.4, 3.5, 'z', 'win_lit', False)]
    o += [balcony(5.4, 1.35, 3.2, 3.5, '-z'), door(0, 3.42, 3.5, '-z', 1.5, 2.15, 'door_glass'), window(-2.6, 3.9, .95, 1.4, 3.5, '-z', 'win_lit', False), window(2.6, 3.9, .95, 1.4, 3.5, '-z', 'win_lit', False), window(-1.8, 1.1, 1.5, 1.4, 3.5, '-z', 'win_lit', False), window(1.8, 1.1, 1.5, 1.4, 3.5, '-z', 'win_dark', False)]
    for f in ('x', '-x'): o += [window(0, 6.15, .8, 1.0, 4.0, f, 'win_lit', False), window(-1.6, 3.7, 1.0, 1.4, 4.0, f, 'win_lit'), window(1.6, 3.7, 1.0, 1.4, 4.0, f, 'win_dark'), window(0, 1.2, 1.1, 1.4, 4.0, f, 'win_shut', False)]
    return merge(o)


def house_c():
    """낮은 흰 집: 평지붕과 옥상 난간벽, 나무 퍼걸러"""
    w, d = 12, 7.2; c = (1.08, 1.05, 1.0); o = [box((w + .14, 2.9, d + .14), (0, -2.5, 0), 'stone', WHITE, .05), box((w, 3.35, d), (0, .4, 0), 'plaster', c, .06), box((4.6, 2.5, 4.4), (-3.5, 3.7, -1.2), 'plaster', c, .06)]
    for a, b in (((w, .55, .28), (0, 3.75, d / 2 - .14)), ((w, .55, .28), (0, 3.75, -d / 2 + .14)), ((.28, .55, d - .55), (w / 2 - .14, 3.75, 0)), ((.28, .55, d - .55), (-w / 2 + .14, 3.75, 0))): o.append(box(a, b, 'plaster', c, .05))
    o += [box((4.9, .2, 4.7), (-3.5, 6.2, -1.2), 'concrete', (1.7, 1.66, 1.55), .03, 3), window(-3.5, 4.5, 1.6, 1.1, 1.0, 'z', 'win_lit', False), door(-4.2 + 3, 3.8, -1.15 + 0, 'x', .95, 2.05) if False else window(1.2, 4.5, 1.2, 1.1, -1.2, 'x', 'win_lit', False)]
    o += [door(.4, .45, 3.6, 'z', 1.05), lamp(-.5, 2.3, 3.6, 'z'), window(-3.6, .95, 2.5, 1.6, 3.6, 'z', 'win_lit', False), window(3.4, 1.0, 1.3, 1.45, 3.6, 'z', 'win_lit'), window(-3.4, 1.0, 1.3, 1.45, 3.6, '-z', 'win_dark'), window(.2, .95, 2.2, 1.6, 3.6, '-z', 'win_lit', False), window(3.8, 1.0, 1.3, 1.45, 3.6, '-z', 'win_shut', False)]
    for f in ('x', '-x'): o += [window(-1.6, 1.0, 1.2, 1.45, 6.0, f, 'win_lit'), window(1.6, 1.0, 1.2, 1.45, 6.0, f, 'win_dark')]
    o += [box((12.0, 2.45, 2.5), (0, -2.1, 4.8), 'stone', (1.05, 1, .95), .04)]
    for x in (-5.6, -1.6): o.append(box((.2, 2.5, .2), (x, .35, 5.8), 'wood', WHITE, .02, 9))
    o += [box((4.6, .2, .16), (-3.6, 2.85, 5.8), 'wood', WHITE, .02, 9), box((4.6, .2, .16), (-3.6, 2.85, 3.75), 'wood', WHITE, .02, 9)]
    if L < 2: o += [box((.09, .14, 2.9), (x, 3.05, 4.8), 'wood', (1.05, 1, .95), .01, 9) for x in np.linspace(-5.7, -1.5, 9 if L == 0 else 5)]
    o += [box((.55, .5, .55), (x, .35, 5.5), 'stone', (1.2, .8, .6), .05, 9) for x in (1.4, 5.3)]
    return merge(o)


# ---------------------------------------------------------------- 등대
def lighthouse():
    o = [round_([(-2.5, 3.5), (.5, 3.5), (.62, 3.4), (.62, 2.2)], 40, 'stone')]
    y = np.linspace(.6, 14.2, (9, 5, 3)[L]); R = lambda y: 2.45 - .85 * ((y - .6) / 13.6) ** .85
    o.append(round_([(a, R(a)) for a in y], 40, 'plaster', (1.1, 1.08, 1.04)))
    for a, b in ((4.3, 6.1), (9.6, 11.3)): o.append(round_([(a, R(a) + .012), ((a + b) / 2, R((a + b) / 2) + .012), (b, R(b) + .012)], 40, 'plaster', (.80, .10, .055)))
    o += [round_([(13.5, 1.66), (13.9, 1.85), (14.2, 2.35), (14.25, 2.45), (14.45, 2.45), (14.5, 2.4), (14.5, 1.0)], 40, 'concrete', (1.7, 1.66, 1.56), 30)]
    k = (17, 9, 7)[L]; a = np.linspace(0, 2 * np.pi, k); rim = [(2.32 * np.cos(t), 14.5, 2.32 * np.sin(t)) for t in a]
    for h in (1.05, .7, .35) if L < 2 else (1.05,): o.append(pipe([(x, y0 + h, z) for x, y0, z in rim], .03 if h > 1 else .016, DARK, 6))
    if L < 2: o += [pipe([p, (p[0], p[1] + 1.05, p[2])], .025, DARK, 5) for p in rim[:-1]]
    o += [round_([(14.5, 1.45), (15.25, 1.45), (15.3, 1.5), (15.35, 1.35)], 24, 'metal', (.75, .74, .70))]
    g = 8 if L < 2 else 6
    for i in range(g):  # 등롱: 빛나는 유리와 살
        t0, t1 = 2 * np.pi * i / g, 2 * np.pi * (i + 1) / g; m = (t0 + t1) / 2; r = 1.3; wd = 2 * r * np.sin(np.pi / g)
        o.append(card('lantern', wd, 1.9, (0, 15.35, r * np.cos(np.pi / g)), 'z').turn(np.degrees(m)))
        if L < 2: o.append(pipe([(r * np.sin(t0), 15.3, r * np.cos(t0)), (r * np.sin(t0), 17.3, r * np.cos(t0))], .045, (.5, .05, .03), 6))
    o.append(round_([(17.2, 1.3), (17.2, 1.62), (17.28, 1.66), (17.75, 1.3), (18.15, .75), (18.35, .28), (18.45, .2), (18.6, .24), (18.75, .12), (18.8, .03), (20.0, .02)], 24, 'metal', RED, 40))
    o += [door(0, .64, 2.48, 'z', 1.1, 2.2), *stairs(0, 3.4, 4, 1.9, .62)]
    o += [window(0, y0, .6, .95, R(y0 + .5) - .0, f, 'win_lit', False) for y0, f in ((6.9, 'z'), (3.1, 'x'), (8.0, '-x'), (12.0, '-z'), (4.0, '-z'), (11.9, 'z'))]
    # 곁에 붙은 작은 창고
    o += [box((4.2, 5.0, 3.4), (0, -2.2, -3.9), 'plaster', (1.05, 1.03, .98), .04), merge([roof(4.2, 3.4, 2.8, 1.1, .3, 0)]).at(0, 0, -3.9), window(0, .9, .9, 1.1, 2.1, 'x', 'win_lit', False).at(0, 0, -3.9), window(0, .9, .9, 1.1, 2.1, '-x', 'win_dark', False).at(0, 0, -3.9)]
    return merge(o)


# ---------------------------------------------------------------- 휴게소
def ground_sheet(x0, x1, z0, z1, y, strip, tint=WHITE, step=12):
    nx, nz = (max(2, int(np.ceil(abs(b - a) / step)) + 1) for a, b in ((x0, x1), (z0, z1)))
    return sheet([[(x, y, z) for x in np.linspace(x0, x1, nx)] for z in np.linspace(z0, z1, nz)], lambda q: np.tile([0, 1, 0], (len(q), 1)), strip, tint)


def table(x, z):
    o = [box((.85, .07, 2.0), (x, .68, z), 'wood', (1.15, 1.08, 1), .015, 9), box((.1, .68, 1.2), (x, 0, z), 'metal', DARK, .01, 9)]
    return o + [box((.34, .06, 2.0), (x + s * .78, .40, z), 'wood', (1.15, 1.08, 1), .015, 9) for s in (1, -1)] + [box((1.7, .07, .09), (x, .33, z + s * .55), 'metal', DARK, .01, 9) for s in (1, -1)]


def rest():
    """길의 바다 쪽 쉼터. 왼쪽(+X)이 길, 오른쪽이 바다"""
    o = [ground_sheet(-35.2, -6.3, -33.5, 33.5, -.045, 'asphalt', (1.25, 1.22, 1.18))]
    line = (1.35, 1.32, 1.24)
    # 길과 마당 사이의 화단. 양 끝으로 드나든다
    o += [box((3.4, .9, 29), (-10.2, -.72, 0), 'concrete', (1.25, 1.22, 1.14), .06, 7, swap=True), box((3.0, .1, 28.6), (-10.2, .14, 0), 'stone', (.55, .55, .42), .05, 7, swap=True)]
    for i in range(9): o.append(ground_sheet(-17.0, -12.2, -13.255 + i * 2.9, -13.145 + i * 2.9, -.036, 'metal', line))
    if L < 2:
        for i in range(8): o.append(box((.2, .12, 1.7), (-12.5, -.05, -11.75 + i * 2.9), 'concrete', (1.3, 1.27, 1.18), .03, 9))
    # 바다 쪽 보도와 난간
    o += [box((5.4, .5, 66), (-32.3, -.38, 0), 'concrete', (1.25, 1.21, 1.12), .03, 14, swap=True), box((.35, 3.4, 67), (-35.1, -3.3, 0), 'stone', WHITE, .04, 12)]
    o += railing([(-34.9, .12, -33), (-34.9, .12, 33)], 1.05, 3.0, GREEN)
    # 건물: 큰 유리와 나무 살, 넓은 평지붕
    bx, bz = -27.5, 12
    o += [box((8.4, .5, 16), (bx, -.3, bz), 'concrete', (1.2, 1.17, 1.1), .03, 8), box((7.8, 3.2, 15.4), (bx, .18, bz), 'plaster', (.92, .88, .80), .03, 2.2), box((10.6, .34, 18), (bx + .5, 3.38, bz), 'metal', (.17, .17, .18), .04, 6), box((10.3, .06, 17.7), (bx + .5, 3.33, bz), 'wood', (1.2, 1.1, 1), .01, 7, swap=True), box((7, .5, 14), (bx, 3.7, bz), 'metal', (.34, .34, .35), .05, 8)]
    fx = bx + 3.9
    o += [card('shop', 7.0, 2.6, (fx + .04, .3, bz - 1.2), 'x'), card('door_glass', 1.8, 2.5, (fx + .05, .2, bz - 5.8), 'x'), card('shop', 9, 2.3, (bx - 3.94, .5, bz), '-x'), card('door', 1.0, 2.1, (fx + .05, .2, bz + 4.1), 'x'), card('door', 1.0, 2.1, (fx + .05, .2, bz + 6.2), 'x')]
    o += [card('win_lit', 1.6, 1.4, (bx + s, 1.1, bz + 7.74), 'z') for s in (-2, 2)] + [card('vent', .8, .8, (bx, 1.9, bz - 7.74), '-z')]
    if L < 2:
        o += [box((.07, 3.1, .16), (fx + .06, .2, bz + 2.55 + i * .2), 'wood', (1.2, 1.05, .95), .01, 9) for i in range(5)] + [box((.07, 3.1, .16), (fx + .06, .2, bz + 7.0 + i * .2), 'wood', (1.2, 1.05, .95), .01, 9) for i in range(4)]
        o += [box((.14, 3.2, .14), (fx + 1.7, .15, z), 'metal', DARK, .01, 9) for z in (bz - 8.3, bz - 2.8, bz + 2.8, bz + 8.3)] + [card('lamp', .5, .16, (fx + 1.0, 3.31, z), '-y') for z in np.linspace(bz - 7, bz + 7, 6)]
        o += [box((.72, 1.85, .95), (fx + .45, .18, bz - 8.2 + i * 1.02), 'metal', (.9, .92, .95) if i else (.75, .12, .08), .03, 9) for i in (0, 1)] + [card('vending', .9, 1.8, (fx + .82, .2, bz - 8.2 + i * 1.02), 'x') for i in (0, 1)]
    # 정자와 탁자
    for z in (-20, -28):
        o += table(-24, z)
        if L < 2: o += [box((.14, 2.35, .14), (-24 + a * 1.5, -.05, z + b * 1.7), 'wood', WHITE, .015, 9) for a in (1, -1) for b in (1, -1)]
        o += [merge([roof(3.6, 3.2, 2.3, .8, .25, .99)]).turn(90).at(-24, 0, z)]
    if L < 2:
        for z in (-25, -12, -2, 26): o += [box((.42, .07, 1.7), (-32.6, .5, z), 'wood', (1.1, 1.05, 1), .012, 9), box((.06, .45, 1.7), (-32.38, .62, z), 'wood', (1.1, 1.05, 1), .012, 9), box((.34, .45, .1), (-32.6, .1, z - .6), 'metal', DARK, .01, 9), box((.34, .45, .1), (-32.6, .1, z + .6), 'metal', DARK, .01, 9)]
        for z in (-16, 0): o += [pipe([(-34.3, .1, z), (-34.3, 1.15, z)], .05, DARK), box((.5, .2, .18), (-34.35, 1.15, z), 'metal', (.25, .36, .42), .05, 9)]
        for z in (2.2, 21.5): o.append(round_([(.1, .22), (.95, .24), (1.0, .2), (1.0, .05)], 12, 'metal', GREEN).at(-22.5, 0, z))
    # 표지와 조명
    o += [box((.22, 4.1, .22), (-12, -.1, 20), 'metal', DARK, .02, 9), box((.16, 3.3, 1.7), (-12, 2.5, 20), 'metal', (.08, .22, .27), .03, 9), card('sign', 1.6, 3.2, (-11.91, 2.55, 20), 'x'), card('sign', 1.6, 3.2, (-12.09, 2.55, 20), '-x')]
    for z in (-24, 0):
        o += [pipe([(-19.5, -.1, z), (-19.5, 5.2, z)], .06, DARK), box((.9, .08, .28), (-19.5, 5.2, z), 'metal', DARK, .02, 9), card('lamp', .8, .22, (-19.5, 5.19, z - .11), '-y')]
    return merge(o).at(-5.4, 0, 0)  # 위의 숫자는 2차선 길에 맞춘 것이라, 넓어진 만큼 바다 쪽으로 옮긴다


MODELS = {'bore': bore, 'portal': portal, 'deck': deck, 'arch': arch, 'rest': rest, 'lighthouse': lighthouse, 'house_a': house_a, 'house_b': house_b, 'house_c': house_c}


def build(name, lod=0):
    global L
    L = lod; _n[0] = 0
    m = MODELS[name](); assert np.isfinite(m.v).all() and np.isfinite(m.uv).all() and np.isfinite(m.n).all(), name
    m.n = unit(m.n); return m


def material(bl, bpy):
    mat = bl.pbr('structure', (1, 1, 1)); nt = mat.node_tree; b = nt.nodes['Principled BSDF']
    def img(f, data):
        t = nt.nodes.new('ShaderNodeTexImage'); t.image = bpy.data.images.load(os.path.join(bl.BUILD, f))
        if data: t.image.colorspace_settings.name = 'Non-Color'
        return t
    c, o, n = img('structure_color.png', 0), img('structure_orm.png', 1), img('structure_normal.png', 1)
    vc = nt.nodes.new('ShaderNodeVertexColor'); vc.layer_name = 'Col'; mul = nt.nodes.new('ShaderNodeVectorMath'); mul.operation = 'MULTIPLY'
    nt.links.new(c.outputs[0], mul.inputs[0]); nt.links.new(vc.outputs[0], mul.inputs[1]); nt.links.new(mul.outputs[0], b.inputs['Base Color']); nt.links.new(c.outputs[0], b.inputs['Emission Color'])
    sep = nt.nodes.new('ShaderNodeSeparateColor'); nt.links.new(o.outputs[0], sep.inputs[0]); nt.links.new(sep.outputs[1], b.inputs['Roughness']); nt.links.new(sep.outputs[2], b.inputs['Metallic'])
    e = nt.nodes.new('ShaderNodeMath'); e.operation = 'MULTIPLY_ADD'; e.inputs[1].default_value = -4; e.inputs[2].default_value = 4; nt.links.new(sep.outputs[0], e.inputs[0]); nt.links.new(e.outputs[0], b.inputs['Emission Strength'])
    nm = nt.nodes.new('ShaderNodeNormalMap'); nt.links.new(n.outputs[0], nm.inputs['Color']); nt.links.new(nm.outputs[0], b.inputs['Normal'])
    return mat


def put(bl, name, m, mat, at=(0, 0, 0)):
    uv = m.uv.copy(); uv[:, 1] = 1 - uv[:, 1]
    ob = bl.add(name, Mesh(m.v, m.f, m.n), mat, uv=uv[m.f], at=at); me = ob.data
    col = me.color_attributes.new('Col', 'FLOAT_COLOR', 'POINT')
    col.data.foreach_set('color', np.concatenate([m.c, np.ones((len(m.v), 1))], 1).astype(np.float32).ravel()); me.color_attributes.active_color = col
    return ob


def bake(bpy, ob, m, far, floor=True):
    """그늘(AO)을 점에 구워 색에 곱한다"""
    s = bpy.context.scene; s.world.light_settings.distance = far; s.cycles.samples = 32
    me = ob.data; ao = me.color_attributes.new('AO', 'FLOAT_COLOR', 'POINT'); ao.data.foreach_set('color', np.ones(len(m.v) * 4, np.float32)); me.color_attributes.active_color = ao
    bpy.ops.object.select_all(action='DESELECT'); ob.select_set(True); bpy.context.view_layer.objects.active = ob
    bpy.ops.object.bake(type='AO', target='VERTEX_COLORS')
    c = np.empty(len(m.v) * 4, np.float32); ao.data.foreach_get('color', c); k = .25 + .75 * np.clip(c.reshape(-1, 4)[:, 0], 0, 1)
    m.c = m.c * k[:, None]; me.color_attributes.remove(me.color_attributes['AO'])
    col = me.color_attributes['Col']; col.data.foreach_set('color', np.concatenate([m.c, np.ones((len(m.v), 1))], 1).astype(np.float32).ravel()); me.color_attributes.active_color = col


VIEWS = {
    'bore': [((0, 1.6, -10), (0, 2.6, 8), 26), ((2.5, 1.5, 1), (-7, 2.2, 6), 24), ((-3, 2, 0), (3.7, 6.8, 5), 24), ((4, 1.2, 1), (7, .6, 5), 30)],
    'portal': [((0, 2, 36), (0, 5, 0), 30), ((22, 3, 24), (0, 5, 0), 30), ((11, 1.7, 10), (15, 6, 0), 28), ((32, 12, -3), (8, 6, -2), 32)],
    'deck': [((3, 1.6, -5), (4, 0, 8), 26), ((18, 2.5, -3), (11, 0, 4), 35), ((18, -5, -2), (8, -1, 5), 32), ((11, 1.2, .5), (12.6, .6, 3), 30)],
    'arch': [((70, -4, 0), (0, -10, 0), 30), ((40, 4, -55), (0, -8, 0), 30), ((16, -22, -20), (0, -6, 10), 26), ((22, -3, 30), (0, -10, 46), 30)],
    'rest': [((-8, 2, -38), (-27, 1, 5), 26), ((-10, 3, 4), (-32, 1.8, 12), 28), ((-65, 9, -14), (-29, 0, 4), 30), ((-19, 1.7, -14), (-30, 1.2, -25), 28)],
    'lighthouse': [((9, 2, 27), (0, 9, 0), 32), ((-24, 4, 6), (0, 9, 0), 32), ((6, 14, 9), (0, 15.6, 0), 35), ((5, 1.8, 8), (0, 2, 0), 30)],
}
VIEWS.update({h: [((0, 3, 20), (0, 3, 0), 34), ((15, 3, 14), (0, 2.8, 0), 34), ((-14, 4, -15), (0, 2.8, 0), 34), ((5, 1.8, 9), (-.5, 2.2, 3.5), 30)] for h in ('house_a', 'house_b', 'house_c')})
AO = {'bore': 2.0, 'portal': 2.5, 'deck': 1.2, 'arch': 4, 'rest': 1.6, 'lighthouse': 1.5}


def look(out, names):
    import bpy
    import bl
    bl.reset(); bl.studio(10); mat = material(bl, bpy)
    for name in names:
        m = build(name); print(name, len(m.f), [len(build(name, k).f) for k in (1, 2)], '크기', np.round(m.v.min(0), 1), np.round(m.v.max(0), 1), flush=True)
        L0 = build(name); ob = put(bl, name, L0, mat); extra = []
        bpy.data.objects['floor'].location.z = {'arch': -24, 'deck': -24}.get(name, -.08)
        bake(bpy, ob, L0, AO.get(name, 1.2))
        if name in ('bore', 'deck'):
            for k in (-1, 1, 2): e = put(bl, name, L0, mat, (0, 0, k * (8 if name == 'bore' else 4))); extra.append(e)
        files = []
        for i, (eye, to, lens) in enumerate(VIEWS[name]): files.append(f'{out}/{name}_{i}.png'); bl.shot(files[-1], eye, to, lens, (640, 420), 12)
        bl.sheet(files, f'{out}/{name}.png', 2)
        for o in [ob, *extra]: bpy.data.objects.remove(o)


def export():
    import bpy
    import bl
    bl.reset(); bl.studio(); mat = material(bl, bpy); obs = []
    for name in MODELS:
        for k, tail in enumerate(('', '_mid', '_far')):
            m = build(name, k); ob = put(bl, name + tail, m, mat)
            f = bpy.data.objects['floor']; f.location.z = -200 if name in ('arch', 'deck', 'bore') else -.1
            bake(bpy, ob, m, AO.get(name, 1.2)); ob.hide_render = True; obs.append(ob)
            print(name + tail, len(m.f), np.round(m.v.min(0), 1), np.round(m.v.max(0), 1), flush=True)
    bpy.ops.object.select_all(action='DESELECT')
    for o in obs: o.hide_render = False; o.select_set(True)
    bpy.ops.export_scene.gltf(filepath=os.path.join(bl.BUILD, 'structures_raw.glb'), use_selection=True, export_yup=True, export_vertex_color='ACTIVE', export_image_format='NONE', export_tangents=False)


if __name__ == '__main__':
    if sys.argv[1] == 'look': look(sys.argv[2], sys.argv[3:])
    else: export()
