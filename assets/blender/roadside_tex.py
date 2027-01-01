"""도로 시설이 나눠 쓰는 그림 한 장(2048x1024)과 도로 포장 그림.

위치(픽셀): 도금 강철 0..256, 콘크리트 256..448, 흰 기둥과 작은 색판 448..576, 표지판 576..1024
ORM 그림의 R 은 스스로 빛나는 정도를 거꾸로 적은 값(1 이면 빛나지 않음)이다.
"""
import os
import sys
import numpy as np
from PIL import Image, ImageDraw
from scipy.ndimage import gaussian_filter
import polyhaven

W, H = 2048, 1024
BUILD = os.path.join(os.path.dirname(__file__), '..', 'build')
STEEL = (0, 0, 2048, 256)
CONCRETE = (0, 256, 2048, 192)
POST = (0, 448, 768, 128)
# 작은 색판: 이름 → (번호, 색, 거칠기, 금속, 빛)
SWATCH = {
    'amber': (0, (.95, .30, .02), .25, 0, .30), 'red': (1, (.75, .02, .02), .25, 0, .25),
    'black': (2, (.018, .018, .02), .55, 0, 0), 'porcelain': (3, (.30, .32, .33), .18, 0, 0),
    'lens': (4, (1., .80, .52), .3, 0, 1), 'paint': (5, (.25, .27, .28), .45, 0, 0),
    'white': (6, (.68, .67, .63), .4, 0, .0), 'wire': (7, (.03, .03, .032), .7, 0, 0),
}
SIGNS = {  # 이름 → 그림 안의 자리
    'left': (0, 576, 448, 448), 'right': (448, 576, 448, 448), 'rock': (896, 576, 448, 448),
    'chev_left': (1344, 576, 336, 448), 'chev_right': (1680, 576, 336, 448),
}


def swatch(name):
    return (768 + SWATCH[name][0] * 128, 448, 128, 128)


def srgb(c):
    c = np.clip(c, 0, 1)
    return np.where(c < .0031308, c * 12.92, 1.055 * np.maximum(c, 1e-6) ** (1 / 2.4) - .055)


def linear(c):
    return np.where(c < .04045, c / 12.92, ((c + .055) / 1.055) ** 2.4)


rng = np.random.default_rng(11)


def noise(h, w, sy, sx=None):
    """평균 0, 편차 1 의 부드러운 얼룩. 가로로 이어 붙여도 표가 나지 않는다"""
    g = gaussian_filter(rng.standard_normal((h, w)), (sy, sx or sy), mode='wrap')
    return g / g.std()


def mix(a, b, k):
    return a * (1 - k[..., None]) + np.asarray(b, float) * k[..., None]


def step(a, b, x):
    t = np.clip((x - a) / (b - a), 0, 1)
    return t * t * (3 - 2 * t)


def triangle_points(cx, cy, size, r):
    """모서리를 둥글린 정삼각형. size 는 한 변"""
    out = []
    R = size / np.sqrt(3) - 2 * r
    for k in range(3):
        a = -np.pi / 2 + k * 2 * np.pi / 3
        px, py = cx + R * np.cos(a), cy + R * np.sin(a)
        for t in np.linspace(-np.pi / 3, np.pi / 3, 9):
            out.append((px + r * np.cos(a + t), py + r * np.sin(a + t)))
    return out


def face(name, w, h):
    """표지판 앞면. 네 배로 그려 줄인다. 실제 제품이 아닌 흔한 경고 그림만 쓴다"""
    s = 4
    im = Image.new('RGB', (w * s, h * s), (150, 150, 150))
    d = ImageDraw.Draw(im)
    if name.startswith('chev'):
        d.rectangle((0, 0, w * s, h * s), fill=(236, 168, 18))
        d.rounded_rectangle((10 * s, 10 * s, (w - 10) * s, (h - 10) * s), 20 * s, outline=(22, 22, 24), width=7 * s)
        t, m = 105, 62
        pts = [(w - m, 48), (w - m - t, 48), (m - 14, h / 2), (w - m - t, h - 48), (w - m, h - 48), (m - 14 + t, h / 2)]
        if name == 'chev_right':
            pts = [(w - x, y) for x, y in pts]
        d.polygon([(x * s, y * s) for x, y in pts], fill=(22, 22, 24))
    else:
        cy = h * .655
        red, yellow, ink = (186, 22, 26), (240, 176, 24), (22, 22, 24)
        d.rectangle((0, 0, w * s, h * s), fill=red)
        d.polygon([(x * s, y * s) for x, y in triangle_points(w / 2, cy, 352, 14)], fill=yellow)
        if name in ('left', 'right'):
            f = (lambda x: x) if name == 'left' else (lambda x: w - x)
            # 아래에서 올라와 옆으로 굽는 굵은 화살표
            a = np.linspace(0, np.pi / 2 * .86, 24)
            cx0, cy0, R, t = 168, 354, 92, 17
            arc = [(cx0 + (R + t) * np.cos(q), cy0 - (R + t) * np.sin(q)) for q in a]
            inner = [(cx0 + (R - t) * np.cos(q), cy0 - (R - t) * np.sin(q)) for q in a[::-1]]
            d.polygon([(f(x) * s, y * s) for x, y in [(cx0 + R + t, 374), *arc, *inner, (cx0 + R - t, 374)]], fill=ink)
            q = a[-1]; ex, ey = cx0 + R * np.cos(q), cy0 - R * np.sin(q)
            tx, ty = -np.sin(q), -np.cos(q); nx, ny = -ty, tx
            d.polygon([(f(x) * s, y * s) for x, y in [(ex + nx * 42, ey + ny * 42), (ex - nx * 42, ey - ny * 42), (ex + tx * 58, ey + ty * 58)]], fill=ink)
        else:
            d.polygon([(x * s, y * s) for x, y in [(118, 374), (118, 322), (150, 262), (176, 236), (190, 282), (212, 320), (244, 374)]], fill=ink)
            for x, y, r in ((236, 262, 17), (262, 306, 20), (298, 344, 15), (316, 360, 15), (274, 360, 12)):
                d.polygon([((x + r * np.cos(k + y) * (1 + .18 * np.sin(k * 3 + x))) * s, (y + r * np.sin(k + y)) * s) for k in np.linspace(0, 2 * np.pi, 8)[:-1]], fill=ink)
    return linear(np.asarray(im.resize((w, h), Image.LANCZOS), float) / 255)


def atlas():
    col, rough = np.zeros((H, W, 3)), np.full((H, W), .6)
    metal, glow = np.zeros((H, W)), np.zeros((H, W))

    # --- 도금 강철: 가로가 부재의 길이 방향
    x, y, w, h = STEEL
    big, mid, fine = noise(h, w, 22, 60), noise(h, w, 7), noise(h, w, 1.2)
    spangle = np.round(noise(h, w, 3.2) * 1.5) / 1.5
    streak = noise(h, w, 14, 1.6)
    k = .40 + .035 * big + .018 * mid + .012 * spangle + .012 * streak + .01 * fine
    c = k[..., None] * np.array([1., .985, .96])
    white = step(.6, 3., noise(h, w, 16, 9) + .35 * streak + .3 * mid)  # 백화
    c = mix(c, (.47, .465, .45), white * .35)
    # 녹은 작은 점에서 시작해 아래로 번진다
    rust = step(2.3, 3.9, noise(h, w, 5, 8) * .8 + .7 * mid + .5 * noise(h, w, 2) + .45 * streak)
    c = mix(c, np.array([.17, .068, .026]) , rust * .7)
    c = mix(c, np.array([.15, .10, .065]), np.clip(.10 + .07 * big, 0, .3))  # 흙먼지
    col[y:y + h, x:x + w] = c
    rough[y:y + h, x:x + w] = np.clip(.44 + .05 * mid + .03 * spangle + white * .12 + rust * .42, .25, .95)
    metal[y:y + h, x:x + w] = np.clip(.85 - white * .2 - rust * .85, 0, 1)

    # --- 콘크리트 전봇대: 가로가 높이(왼쪽이 바닥), 세로가 둘레
    x, y, w, h = CONCRETE
    src = linear(polyhaven.get('brushed_concrete'))
    lum = src.mean(-1); lum = lum / gaussian_filter(lum, 60, mode='wrap')
    tile = np.tile(np.rot90(lum), (1, 2))[:h * 2, :w * 1]
    tile = np.asarray(Image.fromarray(np.tile(tile, (1, 2))[:, :w * 2].astype(np.float32)).resize((w, h), Image.LANCZOS))
    up = np.linspace(0, 1, w)[None]
    run = noise(h, w, 2.2, 130)  # 빗물이 흘러내린 세로 자국
    c = (.27 * (.6 + .4 * tile) * (1 + .07 * run + .05 * noise(h, w, 16, 40)))[..., None] * np.array([1., .965, .90])
    c = mix(c, (.11, .10, .085), np.clip(step(.3, 2, run) * .35 + step(.75, 1., up) * .2, 0, .6))
    dirt = np.clip(1 - up / .09 + .2 * noise(h, w, 10, 16), 0, 1)
    c = mix(c, (.15, .10, .065), dirt * .6)
    # 차가 부딪히지 않게 감아 둔 노랑 검정 띠
    wrap = ((up > .085) & (up < .215)) * np.ones((h, 1))
    v = np.linspace(0, 1, h, endpoint=False)[:, None]
    stripe = ((up * 10.0 / .36 + v * 2) % 1) < .5
    band = np.where(stripe[..., None], (.62, .33, .02), (.022, .022, .024))
    worn = np.clip(step(1.1, 2., noise(h, w, 4, 6)) * .8 + .10, 0, 1)
    c = np.where(wrap[..., None] > 0, mix(mix(band, (.17, .12, .08), np.clip(.12 + .06 * noise(h, w, 9), 0, .4)), (.22, .19, .15), worn * .7), c)
    col[y:y + h, x:x + w] = c
    rough[y:y + h, x:x + w] = np.where(wrap > 0, .5 + worn * .3, .88)

    # --- 흰 시선유도 기둥: 가로가 높이, 세로가 둘레
    x, y, w, h = POST
    up = np.linspace(0, 1, w)[None] * np.ones((h, 1))
    c = np.ones((h, w, 3)) * np.array([.66, .645, .60])
    c = mix(c, (.02, .02, .022), step(.655, .66, up) * (1 - step(.865, .87, up)))
    grime = np.clip(step(.42, .02, up) * .55 + .09 * noise(h, w, 9, 14) + step(1., 2.4, noise(h, w, 2, 22)) * .3, 0, .85)
    c = mix(c, (.20, .145, .095), grime)
    scuff = step(1.7, 2.3, noise(h, w, 1.1, 12))
    c = mix(c, (.10, .095, .09), scuff * .55)
    col[y:y + h, x:x + w] = c
    rough[y:y + h, x:x + w] = np.clip(.42 + grime * .5, 0, 1)

    for name, (_, color, r, m, g) in SWATCH.items():
        x, y, w, h = swatch(name)
        n = noise(h, w, 12)
        c = np.ones((h, w, 3)) * np.array(color)
        if g and g < 1:  # 반사판은 벌집 무늬
            yy, xx = np.mgrid[:h, :w]
            cell = np.cos(xx * .55) + np.cos(xx * .275 + yy * .476) + np.cos(xx * .275 - yy * .476)
            c *= (.72 + .2 * cell / 1.5)[..., None]
        elif not g:
            c = mix(c * (1 + .07 * n)[..., None], (.17, .12, .08), np.clip(.08 + .06 * noise(h, w, 5), 0, .3))
        col[y:y + h, x:x + w] = c
        rough[y:y + h, x:x + w] = np.clip(r + .04 * n, .05, 1)
        metal[y:y + h, x:x + w] = m
        glow[y:y + h, x:x + w] = g

    for name, (x, y, w, h) in SIGNS.items():
        c = face(name, w, h)
        light = c.max(-1)
        fade = np.clip(.06 + .008 * noise(h, w, 30), 0, .2)  # 햇볕에 바랜 색
        c = mix(c, (.45, .40, .34), fade)
        drip = np.clip(step(.8, 2.3, noise(h, w, 50, 2.0)) * .28 + step(1.4, 2.6, noise(h, w, 5)) * .25, 0, .6)
        c = mix(c, (.13, .09, .06), drip)
        col[y:y + h, x:x + w] = c
        rough[y:y + h, x:x + w] = np.clip(.38 + drip * .6 + .02 * noise(h, w, 2), 0, 1)
        glow[y:y + h, x:x + w] = .07 * (light > .3) * (1 - drip)  # 반사 시트라 어스름에도 눈에 띈다

    out = lambda a, n: Image.fromarray((np.clip(a, 0, 1) * 255 + .5).astype(np.uint8)).save(os.path.join(BUILD, n))
    out(srgb(col), 'roadside_color.png')
    out(np.stack([1 - glow, rough, metal], -1), 'roadside_orm.png')


def asphalt():
    """도로 포장. 색은 밝기 무늬만 남기고 게임 셰이더가 차선과 함께 물들인다"""
    name = 'asphalt_pit_lane'
    d, n = (polyhaven.get(name, k) for k in ('diff', 'nor_gl'))
    lin = linear(d)
    wide = gaussian_filter(lin.mean(-1), 90, mode='wrap')
    lin = lin / wide[..., None] * .062  # 반복이 눈에 띄는 큰 얼룩을 편다
    lin = lin.mean(-1, keepdims=True) * np.array([1.03, 1., .985]) * .6 + lin * .4
    out = lambda x, f: Image.fromarray((np.clip(x, 0, 1) * 255 + .5).astype(np.uint8)).save(os.path.join(BUILD, f))
    out(srgb(lin * 3), 'asphalt_color.png')  # 어두운 색이 뭉개지지 않게 세 배로 담는다
    out(n, 'asphalt_normal.png')


if __name__ == '__main__':
    atlas()
    asphalt()
