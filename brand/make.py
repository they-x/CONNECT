"""Logo de CONNECT. : symbole (deux anneaux liés en trame de points, jonction rouge) et logotype en capitales larges.

Même grammaire que la flamme de DISTRACT : des points ronds sur une grille, quelques-uns en rouge #E52222.
Produit brand/*.svg et, si Pillow est là, les icônes PNG de web/public.
  python3 brand/make.py
"""
import math
import os

HERE = os.path.dirname(os.path.abspath(__file__))
PUBLIC = os.path.join(HERE, '..', 'web', 'public')
RED = '#E52222'
WHITE = '#FFFFFF'

# ---------------------------------------------------------------- symbole

R = 118  # rayon des anneaux
GAP = 150  # distance entre les centres : les anneaux se croisent sans se confondre
N = 26  # points par anneau
DOT = 10.5
C1, C2 = (256 - GAP / 2, 256), (256 + GAP / 2, 256)


def symbol_dots():
    """Points répartis sur chaque cercle ; la partie d'un anneau qui passe dans l'autre est rouge (la liaison)."""
    dots = []
    for n, (c, other) in enumerate(((C1, C2), (C2, C1))):
        for k in range(N):
            # Décalage d'un demi-pas pour le second anneau : les deux trames ne tombent pas l'une sur l'autre
            a = 2 * math.pi * (k + 0.5 * n) / N
            x, y = c[0] + R * math.cos(a), c[1] + R * math.sin(a)
            inside = math.hypot(x - other[0], y - other[1]) < R - 4
            if any(math.hypot(x - dx, y - dy) < DOT * 1.9 for dx, dy, _, _ in dots):
                continue
            dots.append((x, y, DOT, inside))
    return dots


def symbol_svg(dots, size=512, bg=None, pad=0):
    s = size / 512
    out = [f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {size} {size}" width="{size}" height="{size}">']
    if bg:
        out.append(f'<rect width="{size}" height="{size}" rx="{size * 0.22:.1f}" fill="{bg}"/>')
    k = (size - 2 * pad) / size
    for x, y, r, red in dots:
        cx, cy = pad + x * s * k, pad + y * s * k
        out.append(f'<circle cx="{cx:.1f}" cy="{cy:.1f}" r="{r * s * k:.2f}" fill="{RED if red else WHITE}"/>')
    out.append('</svg>')
    return '\n'.join(out)


# ---------------------------------------------------------------- logotype 5×7

FONT = {
    'C': ['.###.', '#...#', '#....', '#....', '#....', '#...#', '.###.'],
    'O': ['.###.', '#...#', '#...#', '#...#', '#...#', '#...#', '.###.'],
    'N': ['#...#', '##..#', '#.#.#', '#.#.#', '#.#.#', '#..##', '#...#'],
    'E': ['#####', '#....', '#....', '####.', '#....', '#....', '#####'],
    'T': ['#####', '..#..', '..#..', '..#..', '..#..', '..#..', '..#..'],
    '.': ['.', '.', '.', '.', '.', '.', '#'],
}


# Capitales vectorielles de substitution dessinées aux proportions de la référence
# Horizon (Canva) de DISTRACT. La matrice historique reste réservée à la carte sociale.
def wordmark_svg(text="CONNECT.", color=WHITE):
    glyphs = {
        'C': (136,'M135 40H93Q90 26 70 26Q42 26 42 50T70 74Q90 74 93 60H135Q131 100 70 100Q0 100 0 50T70 0Q131 0 135 40Z'),
        'O': (140,'M0 50Q0 0 70 0T140 50T70 100T0 50ZM42 50Q42 74 70 74T98 50T70 26T42 50Z'),
        'N': (138,'M0 100V0H52L98 55V0H138V100H88L40 44V100Z'),
        'E': (117,'M0 0H117V26H42V38H111V61H42V74H117V100H0Z'),
        'T': (130,'M0 0H130V29H86V100H44V29H0Z'),
        'R': (136,'M0 100V0H87Q134 0 134 34Q134 54 112 61L137 100H89L70 68H42V100ZM42 26V43H78Q92 43 92 34Q92 26 78 26Z'),
        'G': (140,'M138 34H94Q89 25 70 25Q42 25 42 50T70 75Q93 75 96 63H67V43H139V100H111L108 92Q92 100 64 100Q0 100 0 50T70 0Q130 0 138 34Z'),
        'A': (150,'M0 100L48 0H102L150 100H104L98 85H52L46 100ZM62 61H88L75 28Z'),
        'I': (42,'M0 0H42V100H0Z'),
        'Z': (125,'M0 0H125V27L62 73H125V100H0V73L62 27H0Z'),
        '.': (32,'M0 84A16 16 0 1 1 32 84A16 16 0 1 1 0 84Z'),
    }
    x, paths = 0, []
    for ch in text:
        width, path = glyphs[ch]
        fill = RED if ch == '.' else color
        paths.append(f'<path transform="translate({x})" fill="{fill}" fill-rule="evenodd" d="{path}"/>')
        x += width + 6
    return f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {x-6} 100" width="{x-6}" height="100">' + ''.join(paths) + '</svg>'


def main():
    dots = symbol_dots()
    os.makedirs(PUBLIC, exist_ok=True)
    files = {
        os.path.join(HERE, 'symbol.svg'): symbol_svg(dots),
        os.path.join(HERE, 'wordmark.svg'): wordmark_svg(),
        os.path.join(HERE, 'wordmark-dark.svg'): wordmark_svg(color='#0A0A0A'),
        os.path.join(PUBLIC, 'favicon.svg'): symbol_svg(dots, bg='#0A0A0A', pad=40),
        os.path.join(PUBLIC, 'symbol.svg'): symbol_svg(dots),
        os.path.join(PUBLIC, 'wordmark.svg'): wordmark_svg(),
    }
    for path, svg in files.items():
        with open(path, 'w', encoding='utf8') as f:
            f.write(svg + '\n')
    print(f'{len(dots)} points, dont {sum(1 for d in dots if d[3])} rouges')
    try:
        from PIL import Image, ImageDraw
    except ImportError:
        print('Pillow absent : icônes PNG non générées')
        return

    def png(size, bg, pad, name, rounded=True):
        k = 4  # suréchantillonnage
        S = size * k
        img = Image.new('RGBA', (S, S), (0, 0, 0, 0))
        d = ImageDraw.Draw(img)
        if bg:
            if rounded:
                d.rounded_rectangle([0, 0, S - 1, S - 1], radius=int(S * 0.22), fill=bg)
            else:
                d.rectangle([0, 0, S, S], fill=bg)
        sc = (S - 2 * pad * k) / 512
        for x, y, r, red in dots:
            cx, cy, rr = pad * k + x * sc, pad * k + y * sc, r * sc
            d.ellipse([cx - rr, cy - rr, cx + rr, cy + rr], fill=RED if red else WHITE)
        img.resize((size, size), Image.LANCZOS).save(os.path.join(PUBLIC, name))

    png(180, '#0A0A0A', 22, 'apple-touch-icon.png', rounded=False)
    png(192, '#0A0A0A', 24, 'icon-192.png')
    png(512, '#0A0A0A', 64, 'icon-512.png')
    png(32, '#0A0A0A', 2, 'favicon-32.png')
    # Aperçu pour les liens partagés (1200×630) : symbole + logotype
    W, H, k = 1200, 630, 2
    img = Image.new('RGB', (W * k, H * k), '#000000')
    d = ImageDraw.Draw(img)
    for gy in range(0, H * k, 22 * k):
        for gx in range(0, W * k, 22 * k):
            d.ellipse([gx - k, gy - k, gx + k, gy + k], fill=(26, 26, 26))
    sc = 330 * k / 512
    ox, oy = 90 * k, (315 - 165) * k
    for x, y, r, red in dots:
        cx, cy, rr = ox + x * sc, oy + y * sc, r * sc
        d.ellipse([cx - rr, cy - rr, cx + rr, cy + rr], fill=RED if red else WHITE)
    cell = 13 * k
    x0, y0 = 470 * k, int(315 * k - 3.5 * cell)
    for ch in 'CONNECT.':
        g = FONT[ch]
        for j, row in enumerate(g):
            for i, c in enumerate(row):
                if c == '#':
                    cx, cy, rr = x0 + i * cell + cell / 2, y0 + j * cell + cell / 2, cell * 0.42
                    d.ellipse([cx - rr, cy - rr, cx + rr, cy + rr], fill=RED if ch == '.' else WHITE)
        x0 += (len(g[0]) + 1) * cell
    img.resize((W, H), Image.LANCZOS).save(os.path.join(PUBLIC, 'og.png'))
    print('icônes PNG écrites dans web/public')


if __name__ == '__main__':
    main()
