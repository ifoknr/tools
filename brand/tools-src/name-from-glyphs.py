# A tool name built from letters already drawn in the site's name files (Prixma Bold Italic
# outlines), for a name whose letters all appear in them, without the font itself.
# Spacing: each letter's advance as measured in the word it came from (kerning included).
# usage: name-from-glyphs.py NAMES_DIR PART1 PART2 OUT_PREFIX FILL1_DARK FILL2_DARK FILL1_LIGHT FILL2_LIGHT
import re, sys
names_dir, p1, p2, out, d1, d2, l1, l2 = sys.argv[1:9]
SOURCES = ['companion-dark.svg', 'mobile-dark.svg', 'nextwheel-dark.svg', 'nextcore-dark.svg', 'nextzygisk-dark.svg']
PAD, ASC, HEIGHT = 20, 1000, 1237  # as in wordmark2.py: 0.02 em, ascent, ascent - descent
glyphs = {}  # letter -> (path d, advance to the next letter in its source word)
for f in SOURCES:
    s = open(f'{names_dir}/{f}').read()
    word = re.search(r'<title>([^<]*)', s).group(1).replace(' ', '')
    paths = re.findall(r'transform="translate\(([-\d.]+) [-\d.]+\) scale\(1 -1\)" d="([^"]+)"', s)
    for i, (ch, (x, d)) in enumerate(zip(word, paths)):
        adv = float(paths[i + 1][0]) - float(x) if i + 1 < len(paths) else None
        if ch not in glyphs or (glyphs[ch][1] is None and adv is not None):
            glyphs[ch] = (d, adv)
ARGS = {'M': 2, 'L': 2, 'T': 2, 'H': 1, 'V': 1, 'C': 6, 'S': 4, 'Q': 4, 'A': 7, 'Z': 0}
def xbounds(d):
    # x of every point the path passes through (control points included, which can only widen
    # the box a little). H takes one x, V takes one y, A ends with x y; lower case is relative.
    toks = re.findall(r'[A-Za-z]|[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?', d)
    xs, i, cmd, cx, cy, sx, sy = [], 0, None, 0.0, 0.0, 0.0, 0.0
    while i < len(toks):
        if toks[i].isalpha():
            cmd = toks[i]; i += 1
            if cmd in 'Zz':
                cx, cy = sx, sy
                continue
        if cmd is None:
            sys.exit(f'path data starts with a number: {d[:40]}')
        n = ARGS[cmd.upper()]
        a = [float(t) for t in toks[i:i + n]]
        if len(a) < n:
            sys.exit(f'path command {cmd} is missing numbers: {d[:40]}')
        i += n
        rel, up = cmd.islower(), cmd.upper()
        if up == 'H':
            cx = a[0] + (cx if rel else 0); xs.append(cx)
        elif up == 'V':
            cy = a[0] + (cy if rel else 0)
        else:
            pts = [(a[5], a[6])] if up == 'A' else list(zip(a[0::2], a[1::2]))
            for px, py in pts:
                xs.append(px + (cx if rel else 0))
            ex, ey = pts[-1]
            cx, cy = (ex + cx, ey + cy) if rel else (ex, ey)
        if up == 'M':
            sx, sy = cx, cy
            cmd = 'l' if rel else 'L'   # numbers after a moveto are linetos
    if not xs:
        sys.exit('path has no points')
    return min(xs), max(xs)
text = p1 + p2
missing = [c for c in text if c not in glyphs]
if missing:
    sys.exit(f'letters not found in the name files: {missing}')
x, parts = 0.0, []
for i, ch in enumerate(text):
    d, adv = glyphs[ch]
    parts.append((x, i < len(p1), d))
    if i + 1 < len(text):
        x += adv
xmin = xbounds(parts[0][2])[0]
xmax = max(px + xbounds(d)[1] for px, _, d in parts)
width = xmax - xmin + 2 * PAD
for theme, f1, f2 in (('dark', d1, d2), ('light', l1, l2)):
    body = ''.join(f'<path fill="{f1 if first else f2}" transform="translate({px - xmin + PAD:.0f} {ASC}) scale(1 -1)" d="{d}"/>' for px, first, d in parts)
    open(f'{out}-{theme}.svg', 'w').write(f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {width:.0f} {HEIGHT}"><title>{text}</title>{body}</svg>')
print('width', round(width), 'letters', len(text))
