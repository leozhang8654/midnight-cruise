# How well does a network fitted to some of the lessons of a training do on the rest? (tools/rl/train.mjs writes every
# lesson to OUT/lessons.jsonl.) The lessons of one run in five are kept back; a fresh network is fitted to the others as
# learner_mlx.py would, and at a few points on the way it is asked about the ones kept back:
#   fit    the settings' fit on the lessons kept back, beside the same for a network that says "all settings are alike"
#          (above that: the network has learned the luck in its lessons, not the settings)
#   move   at how many of those decisions it would turn a knob (its best other setting beats the one in force by the margin)
#   gain   what those moves came to in the look-aheads kept back, a decision (0: as good as never moving; below: harm)
#   python tools/rl/fitcheck_mlx.py --lessons tools/rl/out/lessons.jsonl --heads 6,4,4,4,4 --inputs 33
#          [--try "48,48:1e-4:1;128,128,128:1e-4:1"]   (hidden layers : weight decay : learning steps for each lesson
#                                                        [: step size [: share of each step taken by the slow network]])
#          [--init FILE]   start every try from the network in FILE (a best-params.json or ckpt.json of that shape) and
#                          not from nothing: what does carrying on from it with these lessons do?
# The gain is counted on the second level's lessons only (each setting there was tried once, on the same luck: nothing
# chosen by how it did), the fit and the moves on all.
import sys, json, argparse, random, time
import mlx.core as mx
import mlx.nn as nn
import mlx.optimizers as optim

ap = argparse.ArgumentParser()
ap.add_argument('--lessons', required=True)
ap.add_argument('--heads', default='6,4,4,4,4')
ap.add_argument('--inputs', type=int, default=33)
ap.add_argument('--try', dest='tries', default='48,48:0:1;128,128,128:1e-4:1;128,128,128:1e-4:0.25;128,128,128:0.05:0.25')
ap.add_argument('--lr', type=float, default=5e-4)
ap.add_argument('--batch', type=int, default=256)
ap.add_argument('--hub', type=float, default=6.0)
ap.add_argument('--vscale', type=float, default=10.0)
ap.add_argument('--ema', type=float, default=0.005)
ap.add_argument('--cmax', type=int, default=12)
ap.add_argument('--margins', default='0,0.5,1,2')
ap.add_argument('--max', type=int, default=0)          # use only the first N lessons (0: all)
ap.add_argument('--seed', type=int, default=1)
ap.add_argument('--init', default='')
A = ap.parse_args()
HEADS = [int(v) for v in A.heads.split(',')]
OFF = [sum(HEADS[:h]) for h in range(len(HEADS))]
NQ, H = sum(HEADS), len(HEADS)
MARGINS = [float(v) for v in A.margins.split(',')]

rows = []
with open(A.lessons) as f:
    for line in f:
        line = line.strip()
        if line:
            rows.append(json.loads(line))
        if A.max and len(rows) >= A.max:
            break
runs = sorted({s['r'] for s in rows})
back = {r for i, r in enumerate(runs) if i % 5 == min(4, len(runs) - 1)}
fit_rows = [s for s in rows if s['r'] not in back]
held = [s for s in rows if s['r'] in back and len(s['c']) > 1]
multi = sum(1 for s in fit_rows if len(s['c']) > 1)
print(f"{len(rows)} lessons of {len(runs)} runs · fitted to {len(fit_rows)} ({multi} look-aheads, {len(fit_rows) - multi} of the runs' own) · kept back {len(held)} look-aheads of {len(back)} runs", flush=True)
if not held or not multi:
    sys.exit('too few lessons')


def pack(ss):
    xs, ix, gs, ws, ones = [], [], [], [], []
    for s in ss:
        n = min(len(s['c']), A.cmax)
        w = s.get('w')
        xs.append(s['x'])
        ix.append([[OFF[h] + s['c'][i][h] for h in range(H)] for i in range(n)] + [[0] * H] * (A.cmax - n))
        gs.append(list(s['g'][:n]) + [0.0] * (A.cmax - n))
        ws.append([(w[i] / 4.0 if w else 1.0) for i in range(n)] + [0.0] * (A.cmax - n))
        ones.append(1.0 if n == 1 else 0.0)
    return mx.array(xs, dtype=mx.float32), mx.array(ix, dtype=mx.int32), mx.array(gs, dtype=mx.float32), mx.array(ws, dtype=mx.float32), mx.array(ones, dtype=mx.float32)


def hub(e):
    a = mx.abs(e)
    return mx.where(a <= A.hub, 0.5 * e * e, A.hub * (a - A.hub / 2))


class Net(nn.Module):
    def __init__(self, sizes):
        super().__init__()
        self.layers = [nn.Linear(sizes[l], sizes[l + 1]) for l in range(len(sizes) - 1)]
        self.layers[-1].weight = self.layers[-1].weight * 0.0      # (a new network says "as the rules have it")
        self.layers[-1].bias = self.layers[-1].bias * 0.0

    def __call__(self, x):
        for l, lin in enumerate(self.layers):
            x = lin(x)
            if l < len(self.layers) - 1:
                x = mx.tanh(x)
        return x


def loss_fn(model, x, idx, g, w, one):      # (as in learner_mlx.py)
    o = model(x)
    adv = mx.take_along_axis(o[:, None, :], idx, axis=2).sum(axis=2)
    m = (w * g).sum(axis=1, keepdims=True) / mx.maximum(w.sum(axis=1, keepdims=True), 1e-6)
    la = (hub(adv - (g - m)) * w).sum(axis=1) / mx.maximum((w > 0).sum(axis=1), 1) * (1 - one)
    v = o[:, NQ] * A.vscale
    v = mx.stop_gradient(v) + (v - mx.stop_gradient(v)) / (A.vscale * A.vscale)
    lv = hub(v + mx.stop_gradient(adv[:, 0]) - g[:, 0]) * one
    return (la.sum() + lv.sum()) / x.shape[0]


HX, HI, HG, HW, _ = pack(held)
SL = mx.array([0.0 if s.get('w') else 1.0 for s in held], dtype=mx.float32)      # (1: a lesson of the second level)
NSL = max(1.0, SL.sum().item())
HM = (HW * HG).sum(axis=1, keepdims=True) / mx.maximum(HW.sum(axis=1, keepdims=True), 1e-6)
HN = mx.maximum((HW > 0).sum(axis=1), 1)
flat_fit = ((hub(-(HG - HM)) * HW).sum(axis=1) / HN).mean().item()      # a network that says "all alike"


def ask(model):
    o = model(HX)
    adv = mx.take_along_axis(o[:, None, :], HI, axis=2).sum(axis=2)
    fit = ((hub(adv - (HG - HM)) * HW).sum(axis=1) / HN).mean().item()
    p = mx.where(HW > 0, adv - adv[:, :1], -1e9)                         # each tried setting against the one in force
    p = mx.concatenate([mx.full((p.shape[0], 1), -1e9), p[:, 1:]], axis=1)
    top = mx.argmax(p, axis=1)
    pt = mx.take_along_axis(p, top[:, None], axis=1)[:, 0]
    lt = mx.take_along_axis(HG - HG[:, :1], top[:, None], axis=1)[:, 0]
    out = []
    for c in MARGINS:
        mv = (pt > c)
        out.append((mv.astype(mx.float32).mean().item(), (lt * mv * SL).sum().item() / NSL))
    return fit, out


# what the look-aheads kept back themselves say: how the settings tried came out against the one in force
dl = (HG - HG[:, :1]) * (HW > 0)
cnt = mx.maximum(((HW > 0).sum(axis=1) - 1), 1)
print(f"kept back: a setting tried came out {(dl.sum(axis=1) / cnt).mean().item():+.3f} against the one in force on average · \"all settings alike\" fits them to {flat_fit:.3f}", flush=True)
print('margins ' + ' · '.join(str(c) for c in MARGINS), flush=True)

for t in A.tries.split(';'):
    f = t.split(':')
    hid, wd, ratio = f[0], f[1], f[2]
    lr = float(f[3]) if len(f) > 3 else A.lr
    ema = float(f[4]) if len(f) > 4 else A.ema
    sizes = [A.inputs] + [int(v) for v in hid.split(',')] + [NQ + 1]
    random.seed(A.seed)
    mx.random.seed(A.seed)
    net = Net(sizes)
    if A.init:
        raw = json.load(open(A.init))
        p0 = raw if isinstance(raw, list) else raw.get('slow') or raw['params']
        i = 0
        for l, lin in enumerate(net.layers):
            n, m = sizes[l], sizes[l + 1]
            lin.weight = mx.array(p0[i:i + n * m], dtype=mx.float32).reshape(m, n)
            i += n * m
            lin.bias = mx.array(p0[i:i + m], dtype=mx.float32)
            i += m
        if i != len(p0):
            sys.exit(f"the network in {A.init} is not of the shape {sizes}")
    opt = optim.AdamW(learning_rate=lr, weight_decay=float(wd))
    step_fn = nn.value_and_grad(net, loss_fn)
    slow = [a for lin in net.layers for a in (lin.weight, lin.bias)] if A.init else None
    total = int(len(fit_rows) * float(ratio))
    marks = sorted({max(1, int(total * f)) for f in (0.05, 0.1, 0.2, 0.4, 0.7, 1.0)})
    print(f"\n{hid} · weight decay {wd} · {ratio} steps a lesson ({total} steps) · step size {lr} · slow share {ema}" + (f" · from {A.init}" if A.init else ''), flush=True)
    t0 = time.time()
    fit, out = ask(net)
    print(f"  step {0:6d}: fit {fit:.3f} (alike {flat_fit:.3f}) · move " + ' '.join(f"{100 * m:3.0f}%" for m, _ in out) + ' · gain ' + ' '.join(f"{g:+.3f}" for _, g in out), flush=True)
    for step in range(1, total + 1):
        # (as in training: the lessons come in one by one, and a step draws from those in so far)
        upto = max(A.batch, int(len(fit_rows) * step / total))
        b = pack([fit_rows[random.randrange(upto)] for _ in range(A.batch)])
        loss, grads = step_fn(net, *b)
        grads, _ = optim.clip_grad_norm(grads, 5.0)
        opt.update(net, grads)
        mx.eval(net.parameters(), opt.state, loss)
        cur = [a for lin in net.layers for a in (lin.weight, lin.bias)]
        slow = cur if slow is None else [a + ema * (b2 - a) for a, b2 in zip(slow, cur)]
        mx.eval(slow)
        if step in marks:
            keep = cur
            for l, lin in enumerate(net.layers):
                lin.weight, lin.bias = slow[2 * l], slow[2 * l + 1]
            fit, out = ask(net)
            for l, lin in enumerate(net.layers):
                lin.weight, lin.bias = keep[2 * l], keep[2 * l + 1]
            print(f"  step {step:6d}: fit {fit:.3f} (alike {flat_fit:.3f}) · move " + ' '.join(f"{100 * m:3.0f}%" for m, _ in out) + ' · gain ' + ' '.join(f"{g:+.3f}" for _, g in out) + f" · {time.time() - t0:.0f} s", flush=True)
