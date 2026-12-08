#!/usr/bin/env python3
"""Génère l'icône de Backin-Time (app, barre des tâches, installateur). Usage : python3 scripts/make-icons.py"""
import math, os
from PIL import Image, ImageDraw, ImageFilter, ImageChops, ImageFont

ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..')
S = 2048  # supersampling puis réduction


def lerp(a, b, t):
    return tuple(int(a[i] + (b[i] - a[i]) * t) for i in range(len(a)))


def vgrad(size, top, bot):
    g = Image.new('RGBA', (1, size))
    for y in range(size):
        g.putpixel((0, y), lerp(top, bot, y / (size - 1)) + (255,))
    return g.resize((size, size))


def diag(size, c0, c1):
    """Dégradé diagonal (haut-gauche → bas-droite)."""
    g = Image.new('RGBA', (size, 1))
    for x in range(size):
        g.putpixel((x, 0), lerp(c0, c1, x / (size - 1)) + (255,))
    g = g.resize((size, size))
    return g.rotate(-45, resample=Image.BICUBIC, expand=False)


def squircle_mask(size, margin, n=5.0):
    m = Image.new('L', (size, size), 0)
    px = m.load()
    r = size / 2 - margin
    c = size / 2
    # superellipse |x|^n + |y|^n = r^n, par balayage de contour
    pts = []
    for i in range(720):
        t = 2 * math.pi * i / 720
        cs, sn = math.cos(t), math.sin(t)
        x = r * math.copysign(abs(cs) ** (2 / n), cs)
        y = r * math.copysign(abs(sn) ** (2 / n), sn)
        pts.append((c + x, c + y))
    ImageDraw.Draw(m).polygon(pts, fill=255)
    return m


def arc_ring(size, cx, cy, r, w, a0, a1, color_fn):
    """Anneau partiel dégradé : angles en degrés (0 = droite, sens horaire écran)."""
    mask = Image.new('L', (size, size), 0)
    d = ImageDraw.Draw(mask)
    ro = r + w / 2  # PIL dessine le trait vers l'intérieur de la boîte
    d.arc([cx - ro, cy - ro, cx + ro, cy + ro], a0, a1, fill=255, width=w)
    # extrémités arrondies
    x = cx + r * math.cos(math.radians(a1)); y = cy + r * math.sin(math.radians(a1))
    d.ellipse([x - w / 2, y - w / 2, x + w / 2, y + w / 2], fill=255)
    return mask


def make_app(px=2048):
    s = px
    img = Image.new('RGBA', (s, s), (0, 0, 0, 0))
    sq = squircle_mask(s, int(s * 0.045))
    # fond : indigo profond → bleu nuit, avec halo en haut à gauche
    bg = vgrad(s, (28, 24, 84), (7, 14, 44))
    glow = Image.new('RGBA', (s, s), (0, 0, 0, 0))
    gd = ImageDraw.Draw(glow)
    gd.ellipse([-s * 0.2, -s * 0.35, s * 0.85, s * 0.55], fill=(96, 84, 230, 150))
    glow = glow.filter(ImageFilter.GaussianBlur(s * 0.12))
    bg = Image.alpha_composite(bg, glow)
    img.paste(bg, (0, 0), sq)

    cx = cy = s / 2
    R = s * 0.30
    W = int(s * 0.09)

    # halo lumineux derrière l'anneau
    ring_mask = arc_ring(s, cx, cy, R, W, -58, 262, None)  # ouvert en haut à droite : le « retour en arrière »
    halo = Image.new('RGBA', (s, s), (0, 0, 0, 0))
    halo.paste(Image.new('RGBA', (s, s), (70, 220, 255, 190)), (0, 0), ring_mask)
    halo = halo.filter(ImageFilter.GaussianBlur(s * 0.03))
    img = Image.alpha_composite(img, Image.composite(halo, Image.new('RGBA', (s, s), (0, 0, 0, 0)), sq))

    # anneau dégradé cyan → violet clair
    col = diag(s, (92, 236, 255), (176, 140, 255))
    ring = Image.new('RGBA', (s, s), (0, 0, 0, 0))
    ring.paste(col, (0, 0), ring_mask)

    # pointe de flèche à l'extrémité haute-droite (-52°), orientée vers l'arrière (antihoraire)
    a = math.radians(-58)
    ex, ey = cx + R * math.cos(a), cy + R * math.sin(a)
    tx, ty = -math.sin(a) * -1, math.cos(a) * -1  # tangente (sens antihoraire)
    # tangente antihoraire à l'angle a : (sin a, -cos a)
    tx, ty = math.sin(a), -math.cos(a)
    nx, ny = math.cos(a), math.sin(a)  # radiale
    L, H = s * 0.13, s * 0.11
    ex, ey = ex - tx * s * 0.03, ey - ty * s * 0.03
    tip = (ex + tx * L, ey + ty * L)
    p1 = (ex + nx * H, ey + ny * H)
    p2 = (ex - nx * H, ey - ny * H)
    head = Image.new('L', (s, s), 0)
    ImageDraw.Draw(head).polygon([tip, p1, p2], fill=255)
    head = head.filter(ImageFilter.GaussianBlur(s * 0.004))
    ring.paste(col, (0, 0), head)
    img = Image.alpha_composite(img, ring)

    # aiguilles (blanches) + pivot
    d = ImageDraw.Draw(img)
    hw = int(s * 0.036)
    def hand(angle_deg, length, width, color):
        t = math.radians(angle_deg)
        x2, y2 = cx + length * math.cos(t), cy + length * math.sin(t)
        d.line([cx, cy, x2, y2], fill=color, width=width)
        d.ellipse([x2 - width / 2, y2 - width / 2, x2 + width / 2, y2 + width / 2], fill=color)
        d.ellipse([cx - width / 2, cy - width / 2, cx + width / 2, cy + width / 2], fill=color)
    hand(-90, R * 0.62, hw, (255, 255, 255, 255))   # grande aiguille vers 12 h
    hand(20, R * 0.46, hw, (232, 240, 255, 255))    # petite aiguille
    pv = s * 0.034
    d.ellipse([cx - pv, cy - pv, cx + pv, cy + pv], fill=(110, 240, 200, 255))

    # reflet de verre en haut
    sheen = Image.new('RGBA', (s, s), (0, 0, 0, 0))
    sd = ImageDraw.Draw(sheen)
    sd.ellipse([-s * 0.1, -s * 0.62, s * 1.1, s * 0.36], fill=(255, 255, 255, 30))
    sheen = sheen.filter(ImageFilter.GaussianBlur(s * 0.03))
    img = Image.alpha_composite(img, Image.composite(sheen, Image.new('RGBA', (s, s), (0, 0, 0, 0)), sq))

    # liseré intérieur fin
    edge = ImageChops.subtract(sq, sq.filter(ImageFilter.MinFilter(9)))
    rim = Image.new('RGBA', (s, s), (255, 255, 255, 60))
    img = Image.alpha_composite(img, Image.composite(rim, Image.new('RGBA', (s, s), (0, 0, 0, 0)), edge))
    return img


def tray(px, color, spin=0.0, bg=((28, 24, 84), (7, 14, 44))):
    """Icône de zone de notification : comme l'icône de l'application (pastille bleu nuit + symbole clair), lisible sur toute barre des tâches."""
    s = px * 8
    img = Image.new('RGBA', (s, s), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    cx = cy = s / 2
    R = s * 0.29
    W = int(s * 0.10)
    a0, a1 = -52 + spin, 262 + spin
    Ro = R + W / 2
    d.arc([cx - Ro, cy - Ro, cx + Ro, cy + Ro], a0, a1, fill=color, width=W)
    for a in (a0, a1):
        x = cx + R * math.cos(math.radians(a)); y = cy + R * math.sin(math.radians(a))
        d.ellipse([x - W / 2, y - W / 2, x + W / 2, y + W / 2], fill=color)
    a = math.radians(a0)
    ex, ey = cx + R * math.cos(a), cy + R * math.sin(a)
    tx, ty = math.sin(a), -math.cos(a)
    nx, ny = math.cos(a), math.sin(a)
    L, H = s * 0.17, s * 0.15
    d.polygon([(ex + tx * L, ey + ty * L), (ex + nx * H, ey + ny * H), (ex - nx * H, ey - ny * H)], fill=color)
    hw = int(s * 0.08)
    d.line([cx, cy, cx, cy - R * 0.58], fill=color, width=hw)
    d.line([cx, cy, cx + R * 0.42 * math.cos(math.radians(20)), cy + R * 0.42 * math.sin(math.radians(20))], fill=color, width=hw)
    d.ellipse([cx - hw * .7, cy - hw * .7, cx + hw * .7, cy + hw * .7], fill=color)
    base = Image.new('RGBA', (s, s), (0, 0, 0, 0))
    base.paste(vgrad(s, bg[0], bg[1]), (0, 0), squircle_mask(s, int(s * 0.03)))
    # fin liseré clair : la pastille reste visible même sur une barre des tâches sombre
    ring = ImageChops.subtract(squircle_mask(s, int(s * 0.03)), squircle_mask(s, int(s * 0.07)))
    base.paste(Image.new('RGBA', (s, s), (150, 170, 230, 150)), (0, 0), ring)
    return Image.alpha_composite(base, img).resize((px, px), Image.LANCZOS)


def main():
    app = make_app(S)
    big = app.resize((1024, 1024), Image.LANCZOS)
    big.save(os.path.join(ROOT, 'build', 'icon.png'))
    app.resize((512, 512), Image.LANCZOS).save(os.path.join(ROOT, 'assets', 'icons', 'app.png'))
    ic = os.path.join(ROOT, 'assets', 'icons')
    tray(32, (190, 195, 204, 255), bg=((78, 82, 92), (46, 49, 58))).save(os.path.join(ic, 'tray-off.png'))
    tray(32, (120, 215, 255, 255)).save(os.path.join(ic, 'tray-idle.png'))
    for i in range(12):
        tray(32, (110, 205, 255, 255), spin=i * 30).save(os.path.join(ic, f'tray-sync-{i:02d}.png'))


if __name__ == '__main__':
    main()


def installer_images():
    """Bandeau latéral et en-tête de l'installateur (BMP 24 bits)."""
    from PIL import ImageEnhance
    fb = '/usr/share/fonts/opentype/inter/Inter-Bold.otf'
    fm = '/usr/share/fonts/opentype/inter/Inter-Medium.otf'
    icon = Image.open(os.path.join(ROOT, 'build', 'icon.png')).convert('RGBA')
    bg = Image.open(os.path.join(ROOT, 'assets', 'skins', 'aurore.jpg')).convert('RGB')
    for name in ('installerSidebar', 'uninstallerSidebar'):
        W, H = 164, 314
        k = H / bg.height
        b = bg.resize((int(bg.width * k), H), Image.LANCZOS)
        b = b.crop(((b.width - W) // 2, 0, (b.width - W) // 2 + W, H))
        b = ImageEnhance.Brightness(b).enhance(0.8).convert('RGBA')
        ic = icon.resize((84, 84), Image.LANCZOS)
        b.alpha_composite(ic, ((W - 84) // 2, 36))
        d = ImageDraw.Draw(b)
        f1 = ImageFont.truetype(fb, 19); f2 = ImageFont.truetype(fm, 11)
        for txt, f, y, col in (('Backin-Time', f1, 140, (255, 255, 255)), ('Revenez dans le temps', f2, 168, (210, 225, 255))):
            w = d.textlength(txt, font=f)
            d.text(((W - w) / 2 + 1, y + 1), txt, font=f, fill=(0, 0, 20, 150))
            d.text(((W - w) / 2, y), txt, font=f, fill=col)
        b.convert('RGB').save(os.path.join(ROOT, 'build', name + '.bmp'))
    h = Image.new('RGB', (150, 57), (255, 255, 255)).convert('RGBA')
    h.alpha_composite(icon.resize((46, 46), Image.LANCZOS), (96, 5))
    h.convert('RGB').save(os.path.join(ROOT, 'build', 'installerHeader.bmp'))


if __name__ == '__main__':
    installer_images()
