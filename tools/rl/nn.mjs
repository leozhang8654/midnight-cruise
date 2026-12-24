// A small neural network with its own training step (plain JavaScript, no libraries): what tools/rl/train.mjs learns with.
export const rng32 = (a) => () => { a |= 0; a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };

export class MLP {
  // sizes: [inputs, hidden…, outputs]; tanh between layers, the last layer is linear (scaled by outScale at the start)
  constructor(sizes, rnd = Math.random, outScale = 1) {
    this.sizes = sizes; let n = 0; this.off = [];
    for (let l = 0; l + 1 < sizes.length; l++) { this.off.push(n); n += sizes[l] * sizes[l + 1] + sizes[l + 1]; }
    this.p = new Float64Array(n);
    for (let l = 0; l + 1 < sizes.length; l++) { const a = Math.sqrt(6 / (sizes[l] + sizes[l + 1])) * (l + 2 === sizes.length ? outScale : 1), k = sizes[l] * sizes[l + 1]; for (let i = 0; i < k; i++) this.p[this.off[l] + i] = (rnd() * 2 - 1) * a; }
  }
  // → the outputs; acts (if given) receives every layer's activations, for backward
  forward(x, acts = null) {
    let a = x; const S = this.sizes, p = this.p; if (acts) acts.push(a);
    for (let l = 0; l + 1 < S.length; l++) {
      const n = S[l], m = S[l + 1], w = this.off[l], b = w + n * m, o = new Float64Array(m), lin = l + 2 === S.length;
      for (let i = 0; i < m; i++) { let v = p[b + i]; for (let j = 0, k = w + i * n; j < n; j++) v += p[k + j] * a[j]; o[i] = lin ? v : Math.tanh(v); }
      a = o; if (acts) acts.push(a);
    }
    return a;
  }
  // adds to grad the gradient of a loss whose gradient at the outputs is dOut
  backward(acts, dOut, grad) {
    const S = this.sizes, p = this.p; let d = dOut;
    for (let l = S.length - 2; l >= 0; l--) {
      const n = S[l], m = S[l + 1], w = this.off[l], b = w + n * m, a = acts[l], prev = l ? new Float64Array(n) : null;
      for (let i = 0; i < m; i++) { const di = d[i]; if (!di) continue; grad[b + i] += di; for (let j = 0, k = w + i * n; j < n; j++) { grad[k + j] += di * a[j]; if (prev) prev[j] += di * p[k + j]; } }
      if (prev) { for (let j = 0; j < n; j++) prev[j] *= 1 - a[j] * a[j]; d = prev; }
    }
  }
  toJSON(digits = 4) { const S = this.sizes, r = (v) => +v.toFixed(digits); return { layers: S.slice(0, -1).map((n, l) => { const m = S[l + 1], w = this.off[l]; return { n, m, w: Array.from(this.p.subarray(w, w + n * m), r), b: Array.from(this.p.subarray(w + n * m, w + n * m + m), r) }; }) }; }
}

export class Adam {
  constructor(n, lr) { this.m = new Float64Array(n); this.v = new Float64Array(n); this.t = 0; this.lr = lr; }
  // (wd: weight decay, apart from the gradient step: what keeps a larger network from fitting the luck in its lessons)
  step(p, g, clip = 0.5, wd = 0) {
    let norm = 0; for (let i = 0; i < g.length; i++) norm += g[i] * g[i]; norm = Math.sqrt(norm); const s = norm > clip ? clip / norm : 1;
    this.t++; const b1 = 0.9, b2 = 0.999, c1 = 1 - b1 ** this.t, c2 = 1 - b2 ** this.t;
    for (let i = 0; i < p.length; i++) { const gi = g[i] * s; this.m[i] = b1 * this.m[i] + (1 - b1) * gi; this.v[i] = b2 * this.v[i] + (1 - b2) * gi * gi; p[i] -= this.lr * ((this.m[i] / c1) / (Math.sqrt(this.v[i] / c2) + 1e-8) + wd * p[i]); }
  }
}
export const softmax3 = (z, o) => { const m = Math.max(z[o], z[o + 1], z[o + 2]), a = Math.exp(z[o] - m), b = Math.exp(z[o + 1] - m), c = Math.exp(z[o + 2] - m), s = a + b + c; return [a / s, b / s, c / s]; };
