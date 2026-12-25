# What do a training's lessons (OUT/lessons.jsonl) say about each knob? For every setting a look-ahead tried: which knob it
# turned, from which choice to which, and how it came out against the setting in force (mean, its standard error, how many).
# Choice 0 of a knob is "as the rules have it". First the decisions the searches started from, then their second level.
#   python3 tools/rl/lessons_table.py tools/rl/out/lessons.jsonl
import sys, json, math
from collections import defaultdict
KNOBS = ['pace', 'see', 'room', 'police', 'supply']
tot = [0.0, 0.0, 0.0]
tabs = {'first level': defaultdict(list), 'second level': defaultdict(list)}
for line in open(sys.argv[1]):
    line = line.strip()
    if not line:
        continue
    s = json.loads(line)
    c, g = s['c'], s['g']
    if len(c) < 2:
        continue
    t = tabs['first level' if s.get('w') else 'second level']
    if s.get('w'):
        for i in range(1, len(c)):
            d = g[i] - g[0]
            tot[0] += s['w'][i] * d
            tot[1] += s['w'][i] * max(-6.0, min(6.0, d))
            tot[2] += s['w'][i]
    for i in range(1, len(c)):
        hs = [h for h in range(len(c[0])) if c[i][h] != c[0][h]]
        if len(hs) == 1:
            h = hs[0]
            t[(h, c[0][h], c[i][h])].append(g[i] - g[0])
            t[(h, -1, -1)].append(g[i] - g[0])
if tot[2]:
    # (a search tries again what did well, so the plain means below are pulled down for the first level; weighed by the
    # number of worlds a setting was tried in they are not. The second figure holds each setting's result to 6 either way,
    # as the fitting does: well above the first means that lucky settings are counted in full and unlucky ones held back.)
    print(f"first level, weighed by worlds: a setting tried came out {tot[0] / tot[2]:+.3f} against the one in force · held to 6 as the fitting holds it: {tot[1] / tot[2]:+.3f}")
for name, t in tabs.items():
    print(f"\n{name}")
    for key in sorted(t):
        v = t[key]
        n = len(v)
        m = sum(v) / n
        se = math.sqrt(sum((x - m) ** 2 for x in v) / max(1, n - 1) / n)
        h, a, b = key
        what = f"{KNOBS[h]:7s} any move" if a < 0 else f"{KNOBS[h]:7s} {a} → {b}"
        if n >= 20:
            print(f"  {what}: {m:+.3f} ± {se:.3f}  ({n})")
