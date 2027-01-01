"""구조물이 나눠 쓰는 그림 한 벌(2048x3072): 색, 노멀, ORM.

가로로 이어지는 띠들을 위에서 아래로 쌓았다. 띠는 세로로도 이어져서 큰 벽은 띠를 여러 줄 쌓아 덮는다.
맨 아래는 창문, 문, 간판 같은 낱장 그림이다. ORM 의 R 은 빛나는 정도를 거꾸로 적은 값이다.
"""
import os
import numpy as np
from PIL import Image, ImageDraw
from scipy.ndimage import gaussian_filter
import polyhaven
from roadside_tex import linear, srgb, step

W, H = 2048, 3072
PAD = 8
BUILD = os.path.join(os.path.dirname(__file__), '..', 'build')
# 이름: (위치, 높이 픽셀, 덮는 높이 m, 가로 한 바퀴 m)
STRIPS = {
    'concrete': (0, 512, 3.0, 12.0), 'plaster': (512, 256, 2.0, 16.0), 'tile': (768, 320, 1.6, 10.24),
    'stone': (1088, 384, 2.0, 10.24), 'wood': (1472, 192, 1.0, 10.24), 'asphalt': (1664, 192, 1.5, 16.0),
    'metal': (1856, 96, .6, 12.8), 'panel': (1952, 288, 2.4, 16.0),
}
# 낱장: 이름 → (x, y, 너비, 높이)
CARDS = {
    'win_lit': (0, 2240, 384, 512), 'win_dark': (384, 2240, 384, 512), 'win_shut': (768, 2240, 384, 512),
    'door': (1152, 2240, 256, 512), 'door_glass': (1408, 2240, 256, 512), 'vending': (1664, 2240, 192, 384), 'sign': (1856, 2240, 192, 384),
    'shop': (0, 2752, 1024, 320), 'lantern': (1024, 2752, 320, 320), 'lamp': (1344, 2752, 128, 128), 'dark': (1344, 2880, 128, 128),
    'vent': (1472, 2752, 192, 192), 'red_lamp': (1472, 2944, 128, 128), 'exit': (1664, 2624, 384, 128),
}
rng = np.random.default_rng(31)


def noise(h, w, sy, sx=None):
    """가로세로 모두 이어지는 얼룩. 평균 0, 편차 1"""
    g = gaussian_filter(rng.standard_normal((h, w)), (sy, sx or sy), mode='wrap')
    return g / max(g.std(), 1e-9)


def normal(height, k):
    """높이(픽셀 단위) → 노멀. 가로세로 이어진다"""
    gx = (np.roll(height, -1, 1) - np.roll(height, 1, 1)) * .5 * k
    gy = (np.roll(height, -1, 0) - np.roll(height, 1, 0)) * .5 * k
    n = np.stack([-gx, gy, np.ones_like(gx)], -1)
    return n / np.linalg.norm(n, axis=-1, keepdims=True)


def rgb(c, like):
    return np.broadcast_to(np.asarray(c, float), (*like.shape, 3)).copy()


def concrete(h, w):
    stain = noise(h, w, 40, 30); streak = noise(h, w, 90, 5); fine = noise(h, w, 1.1); mid = noise(h, w, 7)
    tone = .235 + .020 * stain - .020 * np.clip(streak, -1, 2.2) + .012 * mid + .012 * fine
    hgt = .5 * fine + 1.1 * mid
    pores = np.clip(noise(h, w, 1.6) - 2.3, 0, 1); hgt -= 5 * pores; tone *= 1 - .5 * np.clip(pores, 0, .8)
    # 거푸집 이음새와 타이 구멍
    yy, xx = np.mgrid[0:h, 0:w]
    for d in (np.minimum(yy % h, h - yy % h), np.minimum(xx % 512, 512 - xx % 512)):
        line = np.exp(-(d / 1.8) ** 2); hgt -= 3.5 * line; tone *= 1 - .28 * line
    for cy in (h * .25, h * .75):
        for cx in range(128, w, 256):
            r = np.hypot(yy - cy, xx - cx); hole = 1 - step(4, 6, r); hgt -= 5 * hole; tone *= 1 - .5 * hole
            drip = np.exp(-((xx - cx) / 5) ** 2) * np.clip((yy - cy) / 90, 0, 1) * (1 - step(60, 130, yy - cy)); tone *= 1 - .18 * drip
    c = tone[..., None] * np.array([1.03, 1.0, .94])
    rust = np.clip(noise(h, w, 60, 7) - 1.6, 0, 1)[..., None]
    c = c * (1 - .5 * rust) + np.array([.20, .11, .055]) * .5 * rust
    return c, hgt, .86 + .05 * mid * .5, 0


def plaster(h, w):
    fine = noise(h, w, 1.3); mid = noise(h, w, 6, 9); big = noise(h, w, 30, 60); streak = np.clip(noise(h, w, 60, 4) - .6, 0, 2)
    tone = .70 + .022 * big + .018 * mid + .012 * fine - .05 * streak
    chip = step(2.85, 3.0, noise(h, w, 5) + .25 * fine)
    c = tone[..., None] * np.array([1, .965, .90]); c = c * (1 - chip[..., None]) + np.array([.36, .30, .24]) * chip[..., None]
    return c, .6 * fine + 1.6 * mid - 3 * chip, .88 - .03 * mid, 0


def tile(h, w):
    """둥근 기와. 세로 5단, 가로 64장"""
    rows, cols = 5, 64
    yy, xx = np.mgrid[0:h, 0:w].astype(float)
    v = yy / h * rows; r = np.floor(v); fv = v - r
    u = xx / w * cols; cidx = np.floor(u); fu = u - cidx
    jit = rng.uniform(-1, 1, (rows, cols, 3))
    j = jit[r.astype(int), cidx.astype(int)]
    arc = np.sin(np.pi * fu) ** .7  # 볼록한 기와, 그 사이가 골
    wave = np.where(fu < .62, np.sin(np.pi * fu / .62), -.55 * np.sin(np.pi * (fu - .62) / .38))
    lip = step(.86, 1, fv)  # 아랫단이 윗단 밑에서 나온다
    hgt = 11 * wave + 9 * fv + j[..., 2] * 1.4
    edge = np.exp(-((1 - fv) / .045) ** 2) + np.exp(-(fv / .07) ** 2) * .8
    base = np.array([.34, .125, .06]) * (1 + .22 * j[..., :1]) + np.array([.06, .05, .03]) * np.clip(j[..., 1:2], 0, 1)
    shade = (.62 + .38 * (wave * .5 + .5)) * (1 - .55 * edge)
    lichen = np.clip(noise(h, w, 9) - .9, 0, 1)[..., None]; dirt = np.clip(noise(h, w, 24, 30), -1, 1)[..., None]
    c = base * shade[..., None] * (1 - .14 * dirt); c = c * (1 - .45 * lichen) + np.array([.25, .23, .15]) * shade[..., None] * .45 * lichen
    return c * (1 + .05 * noise(h, w, 1))[..., None], hgt + .5 * noise(h, w, 1.5), .80 + .06 * lichen[..., 0], 0


def stone(h, w):
    """불규칙한 막돌 쌓기. 바위 질감은 Poly Haven 것을 쓴다"""
    rock = polyhaven.get('rock_face_03', 'diff', '1k'); g = np.tile(np.asarray(Image.fromarray((rock * 255).astype(np.uint8)).resize((1024, 1024))) / 255., (1, 2, 1))[:h, :w]
    g = linear(g); g = g / g.mean(); g = g * .35 + g.mean(-1, keepdims=True) * .65
    # 세로 경계를 없애려고 위아래를 섞는다
    k = np.minimum(np.arange(h), h - 1 - np.arange(h)) / 40; k = np.clip(k, 0, 1)[:, None, None]; g = g * k + np.roll(g, h // 2, 0) * (1 - k)
    yy, xx = np.mgrid[0:h, 0:w].astype(float)
    wx, wy = xx + 9 * noise(h, w, 16), yy + 6 * noise(h, w, 16)
    best = np.full((h, w), 1e9); sec = best.copy(); idx = np.zeros((h, w), int)
    rows = 6
    pts = []
    for r in range(rows):
        cx = rng.uniform(0, 60)
        while cx < w - 50:
            ww = rng.uniform(48, 128); pts.append((cx + ww / 2, (r + .5 + rng.uniform(-.16, .16)) * h / rows, ww)); cx += ww
    for i, (cx, cy, ww) in enumerate(pts):
        dx = np.abs((wx - cx + w / 2) % w - w / 2) / (ww / 2); dy = np.abs((wy - cy + h / 2) % h - h / 2) / (h / rows / 2)
        d = (dx ** 4 + dy ** 4) ** .25
        near = d < best; sec = np.where(near, best, np.minimum(sec, d)); idx = np.where(near, i, idx); best = np.where(near, d, best)
    gap = step(.0, .22, sec - best)
    tint = rng.uniform(.72, 1.28, (len(pts), 1)) * (1 + rng.uniform(-.09, .09, (len(pts), 3)) * [1, .3, -1])
    c = np.array([.235, .212, .182]) * tint[idx] * (g ** .8) * (.55 + .45 * gap[..., None])
    mortar = (1 - step(.02, .12, sec - best))[..., None]
    c = c * (1 - mortar) + np.array([.30, .26, .21]) * (.8 + .1 * noise(h, w, 2)[..., None]) * mortar
    return c, 11 * gap + 2.5 * (g.mean(-1) - 1) * gap, .9 - .04 * gap, 0


def wood(h, w):
    """세로로 세운 널빤지가 아니라 가로로 이어진 널. 다섯 줄"""
    rows = 5; yy, xx = np.mgrid[0:h, 0:w].astype(float); v = yy / h * rows; r = np.floor(v).astype(int); f = v - r
    grain = noise(h, w, .9, 70); big = noise(h, w, 4, 160); j = rng.uniform(.75, 1.25, rows)[r]
    seam = np.exp(-(np.minimum(f, 1 - f) / .035) ** 2)
    off = (rng.integers(0, 8, rows) * 256 // 2)[r]; cut = np.minimum((xx + off) % 683, 683 - (xx + off) % 683); seam = np.maximum(seam, np.exp(-(cut / 1.5) ** 2))
    tone = (.17 + .022 * grain + .02 * big) * j
    grey = np.clip(.5 + .3 * noise(h, w, 10, 60), 0, 1)[..., None]
    c = tone[..., None] * (np.array([1.35, .86, .50]) * (1 - grey * .6) + np.array([1.05, 1.0, .92]) * grey * .6) * (1 - .75 * seam[..., None])
    return c, 1.1 * grain - 6 * seam, .74 + .05 * grain * .5, 0


def asphalt(h, w):
    fine = noise(h, w, .8); mid = noise(h, w, 2.2); big = noise(h, w, 34, 60)
    tone = .058 + .012 * fine + .006 * big + .006 * mid
    crack = np.abs(noise(h, w, 26, 40)); crack = np.exp(-(crack / .018) ** 2)
    return np.clip(tone, .015, 1)[..., None] * np.array([1.04, 1, .98]) * (1 - .6 * crack[..., None]), 1.5 * fine - 3 * crack, .88 - .04 * big * .5, 0


def metal(h, w):
    """칠한 강철. 색은 정점 색으로 입힌다"""
    fine = noise(h, w, .8, 6); big = noise(h, w, 12, 40)
    rust = step(2.5, 3.1, noise(h, w, 2.2, 3.5) + .3 * noise(h, w, 1.4))
    tone = .62 + .03 * big + .01 * fine
    c = tone[..., None] * np.ones(3); c = c * (1 - rust[..., None]) + np.array([.17, .075, .03]) * rust[..., None]
    return c, .25 * fine - 1.5 * rust, .42 + .05 * big + .4 * rust, .25 * (1 - rust)


def panel(h, w):
    """터널 벽의 법랑 판. 2m 마다 이음새, 아래쪽은 매연에 검다"""
    yy, xx = np.mgrid[0:h, 0:w].astype(float); d = np.minimum(xx % 256, 256 - xx % 256); e = np.minimum(yy, h - 1 - yy)
    seam = np.maximum(np.exp(-(d / 1.6) ** 2), np.exp(-(e / 1.6) ** 2)); j = rng.uniform(.93, 1.05, 8)[(xx // 256).astype(int)]
    soot = (yy / h) ** 2.2 * (.6 + .16 * noise(h, w, 20, 50)) + .07 * np.clip(noise(h, w, 50, 3), 0, 2)
    tone = .60 * j * (1 - .62 * np.clip(soot, 0, 1)) * (1 - .8 * seam)
    for cx in range(20, w, 256):
        for x in (cx, cx + 216):
            for y in (20, h - 20): tone *= 1 - .5 * np.exp(-(np.hypot(xx - x, yy - y) / 3) ** 2)
    return tone[..., None] * np.array([.98, 1, .95]), -4 * seam + .25 * noise(h, w, 30), .34 + .35 * np.clip(soot, 0, 1), 0


def cards(color, orm, hgt):
    """창문, 문, 간판. 네 배로 그려 줄인다"""
    S = 3
    def put(name, draw):
        x, y, w, h = CARDS[name]
        layers = {k: Image.new('RGB' if k == 'c' else 'L', (w * S, h * S), v) for k, v in dict(c=(128, 128, 128), r=140, g=255, z=128).items()}
        D = {k: ImageDraw.Draw(v) for k, v in layers.items()}
        draw(D, w * S, h * S)
        get = lambda k: np.asarray(layers[k].resize((w, h), Image.LANCZOS), float) / 255
        s = np.s_[y:y + h, x:x + w]
        dirt = 1 + .05 * noise(h, w, 3) + .04 * noise(h, w, 18)
        color[s] = linear(get('c')) * dirt[..., None]; orm[s][..., 1] = get('r'); orm[s][..., 0] = get('g'); hgt[s] = (get('z') - .5) * 40
    def rect(D, box, c=None, r=None, g=None, z=None):
        for k, v in dict(c=c, r=r, g=g, z=z).items():
            if v is not None: D[k].rectangle([int(q) for q in box], fill=v)
    def window(lit, shut):
        def draw(D, w, h):
            rect(D, (0, 0, w, h), (196, 190, 176), 130, 255, 150)
            f = .075 * w
            warm = (255, 196, 118) if lit else (30, 36, 46)
            rect(D, (f, f, w - f, h - f), warm, 40 if not lit else 90, 75 if lit else 255, 90)
            if lit:  # 커튼과 방 안의 어렴풋한 그림자
                for i in range(40):
                    t = i / 40; D['c'].rectangle([int(f), int(f + (h - 2 * f) * t), int(w - f), int(f + (h - 2 * f) * (t + .03))], fill=(int(255 - 70 * t), int(200 - 78 * t), int(124 - 62 * t)))
                for sx in (0, 1):
                    for i in range(7):
                        x0 = f + i * .035 * w if sx == 0 else w - f - (i + 1) * .035 * w
                        D['c'].rectangle([int(x0), int(f), int(x0 + .035 * w), int(h - f)], fill=(226 - i % 2 * 34, 160 - i % 2 * 30, 98 - i % 2 * 24))
                rect(D, (w * .30, h * .66, w * .46, h - f), (120, 72, 44)); D['c'].ellipse([int(w * .56), int(h * .56), int(w * .70), int(h * .68)], fill=(255, 226, 170))
            else:
                D['c'].polygon([(int(f), int(h * .6)), (int(w * .7), int(f)), (int(w - f), int(f)), (int(w - f), int(h * .2)), (int(f), int(h * .85))], fill=(52, 56, 66))
            for x0 in (w / 2 - .022 * w,): rect(D, (x0, 0, x0 + .044 * w, h), (190, 184, 170), 130, 255, 150)
            for y0 in (h * .36, h * .68): rect(D, (f, y0, w - f, y0 + .016 * h), (190, 184, 170), 130, 255, 140)
            if shut:
                rect(D, (0, 0, w, h), (62, 92, 98), 150, 255, 140)
                for sx in (0, 1):
                    a = sx * w / 2; rect(D, (a + .02 * w, .02 * h, a + w / 2 - .02 * w, .98 * h), (70, 104, 110), 150, 255, 150)
                    for i in range(22):
                        y0 = h * (.05 + i * .0415)
                        if 10 <= i <= 11: continue
                        rect(D, (a + .06 * w, y0, a + w / 2 - .06 * w, y0 + .026 * h), (78, 114, 120), None, None, 175); rect(D, (a + .06 * w, y0 + .026 * h, a + w / 2 - .06 * w, y0 + .0415 * h), (28, 44, 48), None, None, 95)
                rect(D, (w / 2 - .006 * w, 0, w / 2 + .006 * w, h), (22, 32, 34), None, None, 80)
        return draw
    put('win_lit', window(True, False)); put('win_dark', window(False, False)); put('win_shut', window(False, True))

    def door(D, w, h):
        rect(D, (0, 0, w, h), (188, 180, 164), 130, 255, 140); f = .07 * w
        rect(D, (f, f, w - f, h), (70, 82, 78), 120, 255, 130)
        for y0, y1 in ((.07, .36), (.42, .62), (.67, .94)):
            for x0 in (.15, .54): rect(D, (x0 * w, y0 * h, (x0 + .31) * w, y1 * h), (52, 62, 60), None, None, 95); rect(D, ((x0 + .03) * w, (y0 + .014) * h, (x0 + .28) * w, (y1 - .014) * h), (76, 88, 84), None, None, 140)
        D['c'].ellipse([int(.80 * w), int(.53 * h), int(.87 * w), int(.565 * h)], fill=(190, 160, 100))
    put('door', door)

    def glass_door(D, w, h):
        rect(D, (0, 0, w, h), (52, 52, 54), 100, 255, 150); f = .06 * w
        rect(D, (f, f, w - f, h - f * 1.4), (255, 206, 138), 60, 85, 100)
        rect(D, (f, h * .60, w - f, h - f * 1.4), (196, 140, 84)); rect(D, (w * .49, 0, w * .51, h), (44, 44, 46), 100, 255, 150)
        for x0 in (.43, .55): rect(D, (x0 * w, h * .42, (x0 + .02) * w, h * .62), (200, 200, 200), 60, 255, 180)
    put('door_glass', glass_door)

    def shop(D, w, h):
        rect(D, (0, 0, w, h), (48, 48, 50), 110, 255, 150); n = 4
        for i in range(n):
            a, b = (i + .03) * w / n, (i + .97) * w / n
            rect(D, (a, .05 * h, b, .96 * h), (255, 208, 142), 50, 80, 100); rect(D, (a, .05 * h, b, .16 * h), (255, 232, 190)); rect(D, (a, .70 * h, b, .96 * h), (150, 98, 58))
            r = np.random.default_rng(i)
            for row in (.34, .52, .70):  # 선반과 물건
                rect(D, (a + .02 * w, row * h, b - .02 * w, (row + .02) * h), (96, 64, 42))
                x = a + .03 * w
                while x < b - .05 * w:
                    ww = r.uniform(.008, .022) * w; hh = r.uniform(.05, .13) * h; rect(D, (x, row * h - hh, x + ww, row * h), tuple(int(v) for v in r.integers(70, 225, 3) * [1, .8, .62])); x += ww + r.uniform(.002, .012) * w
    put('shop', shop)

    def vending(D, w, h):
        rect(D, (0, 0, w, h), (196, 200, 204), 80, 255, 150); rect(D, (.08 * w, .07 * h, .92 * w, .60 * h), (232, 240, 255), 60, 95, 110)
        r = np.random.default_rng(3)
        for row in range(3):
            for i in range(6):
                x = (.13 + i * .128) * w; y = (.12 + row * .155) * h; rect(D, (x, y, x + .075 * w, y + .105 * h), tuple(int(v) for v in r.integers(40, 235, 3))); rect(D, (x, y + .12 * h, x + .075 * w, y + .13 * h), (255, 70, 40))
        rect(D, (.12 * w, .78 * h, .72 * w, .90 * h), (30, 30, 34), None, None, 70); rect(D, (.78 * w, .64 * h, .88 * w, .74 * h), (40, 40, 44), None, None, 90)
    put('vending', vending)

    def sign(D, w, h):
        rect(D, (0, 0, w, h), (24, 74, 92), 110, 150, 128); D['c'].rectangle([int(.05 * w), int(.03 * h), int(.95 * w), int(.97 * h)], outline=(238, 234, 222), width=int(.02 * w))
        ink = (240, 236, 224)
        # 찻잔, 나무와 탁자. 글자 없이 그림으로만 알린다
        D['c'].rounded_rectangle([int(.24 * w), int(.17 * h), int(.64 * w), int(.33 * h)], int(.05 * w), fill=ink); D['c'].arc([int(.56 * w), int(.19 * h), int(.80 * w), int(.30 * h)], -90, 90, fill=ink, width=int(.05 * w)); rect(D, (.18 * w, .36 * h, .72 * w, .38 * h), ink)
        for x in (.34, .46, .58): D['c'].line([(int(x * w), int(.15 * h)), (int((x + .03) * w), int(.11 * h)), (int(x * w), int(.07 * h))], fill=ink, width=int(.022 * w))
        D['c'].polygon([(int(.26 * w), int(.74 * h)), (int(.40 * w), int(.50 * h)), (int(.54 * w), int(.74 * h))], fill=ink); rect(D, (.38 * w, .74 * h, .42 * w, .84 * h), ink)
        rect(D, (.58 * w, .70 * h, .86 * w, .725 * h), ink); rect(D, (.64 * w, .725 * h, .665 * w, .84 * h), ink); rect(D, (.775 * w, .725 * h, .80 * w, .84 * h), ink); rect(D, (.18 * w, .845 * h, .86 * w, .86 * h), ink)
    put('sign', sign)

    def lantern(D, w, h):
        rect(D, (0, 0, w, h), (255, 222, 160), 40, 30, 128)
        for i in range(14): rect(D, (0, i * h / 14, w, (i + .22) * h / 14), (220, 160, 92), None, 95, 110)
    put('lantern', lantern)
    put('lamp', lambda D, w, h: rect(D, (0, 0, w, h), (255, 214, 160), 80, 0, 128))
    put('red_lamp', lambda D, w, h: rect(D, (0, 0, w, h), (255, 30, 16), 80, 40, 128))
    put('dark', lambda D, w, h: rect(D, (0, 0, w, h), (34, 34, 36), 190, 255, 128))

    def vent(D, w, h):
        rect(D, (0, 0, w, h), (120, 118, 112), 130, 255, 140)
        for i in range(9): rect(D, (.1 * w, (.1 + i * .09) * h, .9 * w, (.15 + i * .09) * h), (26, 26, 28), None, None, 80)
    put('vent', vent)

    def exit_(D, w, h):
        rect(D, (0, 0, w, h), (18, 128, 74), 90, 90, 128); ink = (240, 250, 240)
        D['c'].ellipse([int(.20 * w), int(.12 * h), int(.25 * w), int(.27 * h)], fill=ink)
        for a, b in (((.235, .30), (.21, .58)), ((.21, .58), (.26, .72)), ((.26, .72), (.245, .9)), ((.21, .58), (.17, .74)), ((.17, .74), (.12, .78)), ((.235, .34), (.28, .46)), ((.28, .46), (.32, .42)), ((.235, .34), (.18, .42)), ((.18, .42), (.17, .54))): D['c'].line([(int(a[0] * w), int(a[1] * h)), (int(b[0] * w), int(b[1] * h))], fill=ink, width=int(.022 * w))
        D['c'].polygon([(int(.52 * w), int(.42 * h)), (int(.76 * w), int(.42 * h)), (int(.76 * w), int(.2 * h)), (int(.92 * w), int(.5 * h)), (int(.76 * w), int(.8 * h)), (int(.76 * w), int(.58 * h)), (int(.52 * w), int(.58 * h))], fill=ink)
    put('exit', exit_)


def main():
    color = np.zeros((H, W, 3)); orm = np.zeros((H, W, 3)); orm[..., 0] = 1; nrm = np.zeros((H, W, 3)); nrm[..., 2] = 1
    bump = dict(concrete=.22, plaster=.35, tile=.42, stone=.42, wood=.3, asphalt=.2, metal=.3, panel=.4)
    for name, (y, h, _, _) in STRIPS.items():
        n = h - 2 * PAD
        c, z, r, m = globals()[name](n, W)
        idx = np.arange(-PAD, n + PAD) % n  # 띠의 위아래를 이어 붙인 여백
        color[y:y + h] = c[idx]; nrm[y:y + h] = normal(z, bump[name])[idx]
        orm[y:y + h, :, 1] = np.broadcast_to(r, (n, W))[idx]; orm[y:y + h, :, 2] = np.broadcast_to(np.asarray(m, float), (n, W))[idx]
    hgt = np.zeros((H, W)); cards(color, orm, hgt)
    top = min(y for _, y, _, _ in CARDS.values()); nrm[top:] = normal(gaussian_filter(hgt, .8), .3)[top:]
    save = lambda a, f: Image.fromarray((np.clip(a, 0, 1) * 255 + .5).astype(np.uint8)).save(os.path.join(BUILD, f))
    save(srgb(color), 'structure_color.png'); save(orm[::2, ::2], 'structure_orm.png'); save(nrm * .5 + .5, 'structure_normal.png')


if __name__ == '__main__':
    main()
