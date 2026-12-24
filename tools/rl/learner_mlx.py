# The learning step of tools/rl/train.mjs on Apple's MLX (the Mac's GPU), for `--learner mlx`: the same network, the same
# loss and the same step as learn() there, in a process of its own, so the practice runs never wait for the fitting and a
# larger network costs nothing. Lessons come in on stdin, one JSON object a line; the network goes back on stdout.
#   in:  {"s": [{"x": [...], "c": [[choice of each knob], ...], "g": [...], "w": [...] or null}, ...]}   labelled decisions
#        {"set": [...]}                                                                                 put the network back to these numbers
#        {"stop": 1}
#   out: {"p": [...], "slow": [...], "steps": n, "loss": l}        (after every lot of lessons)
# The numbers of a network are laid out as in tools/rl/nn.mjs: for each layer its weights (row by row, one row an output),
# then its biases.
import sys, json, argparse, threading, queue, random
import mlx.core as mx
import mlx.nn as nn
import mlx.optimizers as optim

ap = argparse.ArgumentParser()
ap.add_argument('--sizes', required=True)       # 33,128,128,128,23
ap.add_argument('--heads', required=True)       # the number of choices of each knob: 5,4,4,4,5
ap.add_argument('--lr', type=float, default=5e-4)
ap.add_argument('--wd', type=float, default=0.0)
ap.add_argument('--batch', type=int, default=256)
ap.add_argument('--buf', type=int, default=80000)
ap.add_argument('--min-buf', type=int, default=400)
ap.add_argument('--ratio', type=float, default=1.0)   # learning steps for each lesson that comes in
ap.add_argument('--steps-max', type=int, default=1000000)   # … but no more than this for one lot
ap.add_argument('--hub', type=float, default=6.0)
ap.add_argument('--vscale', type=float, default=10.0)
ap.add_argument('--ema', type=float, default=0.005)
ap.add_argument('--cmax', type=int, default=12)
ap.add_argument('--seed', type=int, default=1)
A = ap.parse_args()
SIZES = [int(v) for v in A.sizes.split(',')]
HEADS = [int(v) for v in A.heads.split(',')]
OFF = [sum(HEADS[:h]) for h in range(len(HEADS))]
NQ = sum(HEADS)
random.seed(A.seed)


class Net(nn.Module):
    def __init__(self):
        super().__init__()
        self.layers = [nn.Linear(SIZES[l], SIZES[l + 1]) for l in range(len(SIZES) - 1)]

    def __call__(self, x):
        for l, lin in enumerate(self.layers):
            x = lin(x)
            if l < len(self.layers) - 1:
                x = mx.tanh(x)
        return x


net = Net()


def set_flat(p):
    i = 0
    for l, lin in enumerate(net.layers):
        n, m = SIZES[l], SIZES[l + 1]
        lin.weight = mx.array(p[i:i + n * m], dtype=mx.float32).reshape(m, n)
        i += n * m
        lin.bias = mx.array(p[i:i + m], dtype=mx.float32)
        i += m
    mx.eval(net.parameters())


def parts():
    return [a for lin in net.layers for a in (lin.weight, lin.bias)]


def flat(arrs):
    out = []
    for a in arrs:
        out += [round(v, 6) for v in a.reshape(-1).tolist()]
    return out


def loss_fn(model, x, idx, g, w, one):
    # x [B, n] · idx [B, C, H] (which output each knob's choice is) · g, w [B, C] (w 0: no setting there) · one [B] (1: a
    # run's own lesson, a single setting and what came of it)
    o = model(x)
    adv = mx.take_along_axis(o[:, None, :], idx, axis=2).sum(axis=2)

    def hub(e):
        a = mx.abs(e)
        return mx.where(a <= A.hub, 0.5 * e * e, A.hub * (a - A.hub / 2))
    # several settings tried at one decision on the same luck: each setting's share against the others' (as in train.mjs)
    m = (w * g).sum(axis=1, keepdims=True) / mx.maximum(w.sum(axis=1, keepdims=True), 1e-6)
    la = (hub(adv - (g - m)) * w).sum(axis=1) / mx.maximum((w > 0).sum(axis=1), 1) * (1 - one)
    # a run's own lesson: what the situation is worth, nothing about the setting (which is not to move for it)
    v = o[:, NQ] * A.vscale
    v = mx.stop_gradient(v) + (v - mx.stop_gradient(v)) / (A.vscale * A.vscale)
    lv = hub(v + mx.stop_gradient(adv[:, 0]) - g[:, 0]) * one
    n = mx.maximum((1 - one).sum(), 1.0)
    return (la.sum() + lv.sum()) / x.shape[0], mx.stop_gradient(la.sum() / n)


opt = optim.AdamW(learning_rate=A.lr, weight_decay=A.wd)
step_fn = nn.value_and_grad(net, loss_fn)
buf, at = [], 0
slow = None
steps = 0
H = len(HEADS)


def batch():
    xs, ix, gs, ws, ones = [], [], [], [], []
    for _ in range(A.batch):
        s = buf[random.randrange(len(buf))]
        n = min(len(s['c']), A.cmax)
        c = [[OFF[h] + s['c'][i][h] for h in range(H)] for i in range(n)] + [[0] * H] * (A.cmax - n)
        w = s.get('w')
        xs.append(s['x'])
        ix.append(c)
        gs.append(list(s['g'][:n]) + [0.0] * (A.cmax - n))
        ws.append([(w[i] / 4.0 if w else 1.0) for i in range(n)] + [0.0] * (A.cmax - n))
        ones.append(1.0 if n == 1 else 0.0)
    return mx.array(xs, dtype=mx.float32), mx.array(ix, dtype=mx.int32), mx.array(gs, dtype=mx.float32), mx.array(ws, dtype=mx.float32), mx.array(ones, dtype=mx.float32)


def learn(k):
    global steps, slow
    tot = 0.0
    for _ in range(k):
        x, idx, g, w, one = batch()
        (loss, shown), grads = step_fn(net, x, idx, g, w, one)
        grads, _ = optim.clip_grad_norm(grads, 5.0)
        opt.update(net, grads)
        mx.eval(net.parameters(), opt.state, loss, shown)
        tot += shown.item()
        steps += 1
        # (the slow-moving average of the network: what the runs and the exams are driven by)
        slow = parts() if slow is None else [a + A.ema * (b - a) for a, b in zip(slow, parts())]
        mx.eval(slow)
    return tot / max(1, k)


inbox = queue.Queue()


def reader():
    for line in sys.stdin:
        line = line.strip()
        if line:
            inbox.put(json.loads(line))
    inbox.put({'stop': 1})


threading.Thread(target=reader, daemon=True).start()
print(json.dumps({'ready': 1, 'device': str(mx.default_device())}), flush=True)
while True:
    m = inbox.get()
    if 'stop' in m:
        break
    if 'set' in m:
        set_flat(m['set'])
        slow = parts()
        if 'only' in m:
            continue
    new = 0
    for s in m.get('s', []):
        new += 1
        if len(buf) < A.buf:
            buf.append(s)
        else:
            buf[at] = s
            at = (at + 1) % A.buf
    if len(buf) < A.min_buf or not new:
        continue
    l = learn(max(2, min(A.steps_max, int(new * A.ratio))))
    print(json.dumps({'p': flat(parts()), 'slow': flat(slow), 'steps': steps, 'loss': round(l, 4)}), flush=True)
