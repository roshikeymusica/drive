"""차의 겉모양을 정하는 수식과 그 위의 선들(창, 문, 등, 흡기구). 오리지널 쿠페."""
import numpy as np
from surf import *

AXLE = 1.30
WHEEL_Y = 0.34
ARCH = 0.374

# ---- 아래 차체
W = curve([(-2.3, .80), (-2.0, .90), (-1.35, .965), (-.75, .925), (-.1, .893), (.55, .90), (1.25, .95), (1.7, .915), (2.0, .84), (2.3, .74)], .09)
TOP = curve([(2.4, .44), (2.15, .535), (1.8, .650), (1.3, .738), (.8, .785), (.3, .81), (-.5, .835), (-1.2, .865), (-1.75, .90), (-2.08, .935), (-2.35, .945)], .07)
SIDE = curve([(.0, .11), (.12, .07), (.2, .022), (.28, .020), (.42, .034), (.56, .020), (.665, .0), (.70, .003), (.78, .030), (.90, .085), (1.05, .2)], .012)
NOSE = curve([(.0, .16), (.12, .05), (.19, .0), (.24, .008), (.36, .016), (.46, .012), (.54, .05), (.65, .17), (.9, .5)], .018)
TAIL = curve([(.0, .36), (.14, .24), (.27, .07), (.34, .02), (.42, .016), (.56, .05), (.68, .085), (.80, .065), (.88, .012), (.93, .0), (1.1, .0)], .014)


def arch_r(p):
    return np.hypot(np.abs(p[:, 2]) - AXLE, p[:, 1] - WHEEL_Y)


def lower(p):
    x, y, z = np.abs(p[:, 0]), p[:, 1], p[:, 2]
    near = bump(np.abs(z), AXLE, .52)
    side = x - W(z) + SIDE(y)
    # 문 아래쪽의 오목한 면. 바퀴 쪽으로 갈수록 사라진다
    side += .040 * bump(y, .39, .12) * (1 - near) * step01(1.6, .9, np.abs(z))
    # 바퀴 아치의 얇은 테
    r = arch_r(p)
    side -= .014 * bump(r, ARCH + .012, .035) * step01(.2, .34, y)
    top = y - TOP(z)
    top -= .078 * bump(x, .74, .15) * bump(z, 1.28, .58)  # 앞바퀴 위 볼륨
    top -= .070 * bump(x, .76, .17) * bump(z, -1.22, .62)  # 뒷바퀴 위 볼륨
    top += .035 * (x / .9) ** 2 * step01(.3, 1.2, np.abs(z))
    top -= .012 * step01(.02, .07, .40 - x - .09 * (z - 1.0)) * step01(.5, 1.0, z) * step01(2.15, 1.7, z)  # 보닛 가운데 융기
    front = z - 2.225 + .26 * (x / .85) ** 2.6 + NOSE(y)
    back = -z - 2.20 + .15 * (x / .88) ** 3 + TAIL(y)
    d = smax(side, top, .055)
    d = smax(d, front, .05)
    d = smax(d, back, .022)
    return smax(d, .135 - y, .03)


# ---- 지붕과 유리
ROOF = curve([(1.25, .58), (.92, .745), (.52, .955), (.15, 1.115), (-.15, 1.19), (-.45, 1.212), (-.8, 1.185), (-1.2, 1.095), (-1.6, .99), (-1.95, .905), (-2.3, .80)], .08)
BELT = curve([(1.2, .60), (.8, .685), (.3, .74), (-.2, .755), (-.7, .745), (-1.15, .67), (-1.6, .55), (-2.1, .42)], .10)


def upper(p):
    x, y, z = np.abs(p[:, 0]), p[:, 1], p[:, 2]
    zf = z + .30 * x * x * step01(-.3, .4, z)
    top = (y - ROOF(zf) + .10 * x * x) * .9
    side = (x - BELT(z) + .50 * (y - .84) + .22 * np.maximum(y - .84, 0) ** 2) * .88
    d = smax(smax(side, top, .085), .6 - y, .02)
    return np.maximum(d, np.maximum(z - 1.05, -1.95 - z))


def blend(p):
    return .018 + .11 * step01(-.55, -1.25, p[:, 2])


def shell(p):
    return smin(lower(p), upper(p), blend(p))


# ---- 겉면 위의 영역. 안쪽이 음수
def side_glass(p):
    x, y, z = np.abs(p[:, 0]), p[:, 1], p[:, 2]
    d = sd_poly(z, y, [(.62, .858), (.20, 1.058), (-.08, 1.118), (-.42, 1.138), (-.78, 1.108), (-1.06, 1.035), (-1.36, .945), (-1.16, .890)], .018)
    # 앞유리와의 사이에 기둥을 남긴다
    d = np.where(z > -.30, smax(d, (screen_edge(y) + .062 - x) * .8, .03), d)
    return np.maximum(d, .40 - x)


def screen_edge(y):
    return .655 - .47 * (y - .84)


def windshield(p):
    x, y, z = np.abs(p[:, 0]), p[:, 1], p[:, 2]
    zz = z + .30 * x * x
    d = smax(smax(x - screen_edge(y), .095 - zz, .05), zz - .800, .05)
    return np.maximum(d, .76 - y)


def rear_glass(p):
    x, y, z = np.abs(p[:, 0]), p[:, 1], p[:, 2]
    d = smax(smax(x - .545 + .30 * (y - .95), z + .84, .07), -1.56 - z + .10 * x * x, .07)
    return np.maximum(d, .90 - y)


def arches(p):
    return np.maximum(arch_r(p) - ARCH, .62 - np.abs(p[:, 0]))


def headlight(p):
    x, y, z = np.abs(p[:, 0]), p[:, 1], p[:, 2]
    return np.maximum(sd_poly(x, y, [(.47, .498), (.50, .528), (.88, .612), (.89, .580), (.80, .535), (.60, .488)], .008), 1.72 - z)


def grille(p):
    x, y, z = np.abs(p[:, 0]), p[:, 1], p[:, 2]
    return np.maximum(sd_poly(x, y, [(-.5, .215), (-.5, .385), (.40, .385), (.47, .215)], .02), 1.6 - z)


def side_intake(p):
    x, y, z = np.abs(p[:, 0]), p[:, 1], p[:, 2]
    return np.maximum(sd_poly(x, y, [(.575, .215), (.535, .36), (.74, .425), (.79, .39), (.755, .225)], .02), 1.55 - z)


def vent(p):
    x, y, z = np.abs(p[:, 0]), p[:, 1], p[:, 2]
    return np.maximum(sd_poly(z, y, [(.845, .40), (.80, .60), (.765, .60), (.80, .40)], .008), .5 - x)


def tail_bar(p):
    x, y, z = np.abs(p[:, 0]), p[:, 1], p[:, 2]
    return np.maximum(sd_poly(x, y, [(-.9, .704), (-.9, .742), (.60, .742), (.99, .770), (.99, .722), (.60, .704)], .008), z + 1.74 - .9 * (y - .74))


def tail_panel(p):
    x, y, z = np.abs(p[:, 0]), p[:, 1], p[:, 2]
    return np.maximum(sd_poly(x, y, [(-.9, .665), (-.9, .785), (.62, .785), (.80, .80), (.80, .67), (.62, .665)], .015), z + 1.9)


def plate(p):
    x, y, z = np.abs(p[:, 0]), p[:, 1], p[:, 2]
    return np.maximum(sd_poly(x, y, [(-.5, .435), (-.5, .585), (.29, .585), (.25, .435)], .02), z + 1.9)


def black_lower(p):
    """앞 입술, 옆 치마, 뒤 디퓨저: 도장하지 않은 검은 부분"""
    x, y, z = np.abs(p[:, 0]), p[:, 1], p[:, 2]
    line = .185 + .0 * z
    line = np.where(z < -1.6, .185 + .165 * step01(-1.72, -2.02, z), line)
    line = np.where(z > 1.75, .185 - .0 * z, line)
    return y - line


def seams():
    """문, 보닛, 범퍼 틈: (부호 있는 거리, 그 선이 살아 있는 곳) 목록"""
    def xyz(p): return np.abs(p[:, 0]), p[:, 1], p[:, 2]

    def door(p):
        x, y, z = xyz(p)
        return sd_poly(z, y, [(.66, .215), (.74, .50), (.67, .85), (.63, 1.4), (-.46, 1.4), (-.50, .885), (-.62, .60), (-.54, .215)], .045)

    def handle(p):
        x, y, z = xyz(p)
        return sd_poly(z, y, [(-.24, .722), (-.24, .748), (-.44, .752), (-.44, .726)], .008)

    def hood(p):
        x, y, z = xyz(p)
        return smax(x - .655 + .10 * (z - 1.0), smax(z + .16 * x * x - 1.90, .80 - .30 * x * x - z, .06), .06)

    def front(p):
        x, y, z = xyz(p)
        return z - 1.735 - .10 * (y - .4)

    def rear(p):
        x, y, z = xyz(p)
        return z + 1.80 + .06 * (y - .5)

    def lid(p):
        x, y, z = xyz(p)
        return smax(x - .60, smax(z + 1.62, -2.07 - z, .05), .05)

    def cap(p):
        x, y, z = xyz(p)
        return np.hypot(z + 1.02, y - .76) - .068

    def sill(p):
        return p[:, 1] - .185

    low = lambda p: upper(p) > lower(p) - .012
    return [
        (door, lambda p: (np.abs(p[:, 0]) > .55) & low(p)),
        (handle, lambda p: np.abs(p[:, 0]) > .6),
        (hood, lambda p: (p[:, 1] > .5) & (p[:, 2] > .74) & low(p)),
        (front, lambda p: (p[:, 1] < .60) & (p[:, 2] > 1.5) & (np.abs(p[:, 0]) > .5)),
        (rear, lambda p: (p[:, 1] < .675) & (p[:, 2] < -1.5) & (np.abs(p[:, 0]) > .5)),
        (lid, lambda p: (p[:, 1] > .8) & (p[:, 2] < -1.45)),
        (cap, lambda p: np.abs(p[:, 0]) > .6),
    ]


def z_at(x, y, sign=1, fn=lower):
    """(x, y) 에서 앞(+1) 또는 뒤(-1) 겉면의 z"""
    x, y = np.broadcast_arrays(np.asarray(x, float), np.asarray(y, float))
    a, b = np.full(x.shape, 1.2 * sign), np.full(x.shape, 2.5 * sign)
    for _ in range(30):
        m = (a + b) / 2
        inside = fn(np.stack([x, y, m], -1).reshape(-1, 3)).reshape(x.shape) < 0
        a, b = np.where(inside, m, a), np.where(inside, b, m)
    return a


def y_at(x, z, fn=shell):
    """(x, z) 에서 윗면의 높이"""
    x, z = np.broadcast_arrays(np.asarray(x, float), np.asarray(z, float))
    a, b = np.full(x.shape, .5), np.full(x.shape, 1.5)
    for _ in range(30):
        m = (a + b) / 2
        inside = fn(np.stack([x, m, z], -1).reshape(-1, 3)).reshape(x.shape) < 0
        a, b = np.where(inside, m, a), np.where(inside, b, m)
    return a
