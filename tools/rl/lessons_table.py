# What do a training's lessons (OUT/lessons.jsonl) say about each knob? For every setting a look-ahead tried: which knob it
# turned, from which choice to which, and how it came out against the setting in force (mean, its standard error, how many).
# Choice 0 of a knob is "as the rules have it". First the decisions the searches started from, then their second level.
#   python3 tools/rl/lessons_table.py tools/rl/out/lessons.jsonl
import sys, json, math
from collections import defaultdict
KNOBS = ['pace', 'see', 'room', 'police', 'supply']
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
    for i in range(1, len(c)):
        hs = [h for h in range(len(c[0])) if c[i][h] != c[0][h]]
        if len(hs) == 1:
            h = hs[0]
            t[(h, c[0][h], c[i][h])].append(g[i] - g[0])
            t[(h, -1, -1)].append(g[i] - g[0])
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
