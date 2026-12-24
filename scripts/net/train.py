"""A network that learns euchre by playing itself (deep Monte Carlo): it plays many hands at once, mostly its best move
and now and then another, and learns from how each hand came out what every choice was worth.

  python3.12 scripts/net/train.py --lib libeuchre.dylib --run <folder> --hours 8

Rules and sight come from euchre.c. Nothing here knows any euchre beyond them. Goes on from <folder>/last.pt if there is one.
"""
import argparse, ctypes, json, math, os, time
import numpy as np, torch, torch.nn as nn, torch.nn.functional as F

p = argparse.ArgumentParser()
p.add_argument("--lib", required=True); p.add_argument("--run", required=True); p.add_argument("--hours", type=float, default=8)
p.add_argument("--games", type=int, default=16384); p.add_argument("--batch", type=int, default=16384)
p.add_argument("--width", type=int, default=512); p.add_argument("--blocks", type=int, default=4)
p.add_argument("--lr", type=float, default=6e-4); p.add_argument("--rest", type=float, default=0.0, help="share of the time to leave the machine alone")
a = p.parse_args(); os.makedirs(a.run, exist_ok=True)
dev = "mps" if torch.backends.mps.is_available() else "cpu"
lib = ctypes.CDLL(a.lib); lib.make.restype = ctypes.c_void_p; P = ctypes.c_void_p
SIZE, BYTES = lib.size_bits(), lib.size_bytes(); ptr = lambda x: x.ctypes.data_as(P)

class Block(nn.Module):
    def __init__(s, w): super().__init__(); s.n = nn.LayerNorm(w); s.a = nn.Linear(w, w); s.b = nn.Linear(w, w)
    def forward(s, x): return x + s.b(F.relu(s.a(s.n(x))))
class Net(nn.Module):
    """Two answers for every choice: the points it is worth, and how likely each result is (for playing to a score)."""
    ENDS = (-4, -2, -1, 1, 2, 4)
    def __init__(s, w, k):
        super().__init__(); s.i = nn.Linear(SIZE, w); s.k = nn.ModuleList(Block(w) for _ in range(k)); s.n = nn.LayerNorm(w); s.q = nn.Linear(w, 33); s.e = nn.Linear(w, 33 * 6)
    def trunk(s, x):
        x = s.i(x)
        for b in s.k: x = b(x)
        return F.relu(s.n(x))
    def forward(s, x): return s.q(s.trunk(x))
SHIFT = torch.arange(8, device=dev, dtype=torch.uint8)
def bits(o): t = torch.from_numpy(o).to(dev); return ((t[:, :, None] >> SHIFT) & 1).reshape(len(o), -1)[:, :SIZE].float()

def export(net, path):
    """As own.ts reads it: width, blocks, then every layer in order."""
    sd = net.state_dict(); keys = ["i.weight", "i.bias"] + [f"k.{k}.{x}" for k in range(a.blocks) for x in ("n.weight", "n.bias", "a.weight", "a.bias", "b.weight", "b.bias")] + ["n.weight", "n.bias", "q.weight", "q.bias", "e.weight", "e.bias"]
    np.concatenate([np.array([a.width, a.blocks], np.float32)] + [sd[k].float().cpu().numpy().ravel() for k in keys]).tofile(path)

@torch.no_grad()
def match(one, two, pairs=16384):
    """The same deals both ways round: `one`'s points a hand more than `two`'s."""
    n = 2 * pairs; g = P(lib.make(n)); lib.pairs(g, n); who = np.zeros(n, np.int8); o = np.zeros((n, BYTES), np.uint8); m = np.zeros((n, 33), np.uint8); mine = np.r_[np.zeros(pairs), np.ones(pairs)]
    while True:
        lib.turns(g, n, ptr(who))
        if (who < 0).all(): break
        lib.look(g, n, ptr(o), ptr(m)); m[who < 0] = 1; x = bits(o); q = torch.where(torch.from_numpy((who & 1) == mine).to(dev)[:, None], one(x), two(x)) if two is not None else torch.where(torch.from_numpy((who & 1) == mine).to(dev)[:, None], one(x), torch.rand(n, 33, device=dev))
        lib.move(g, n, ptr(q.masked_fill(torch.from_numpy(m).to(dev) == 0, -1e9).argmax(1).cpu().numpy()))
    v = np.zeros(n, np.int8); lib.points(g, n, ptr(v)); lib.drop(g); d = (v[:pairs].astype(float) - v[pairs:]) / 2
    return d.mean(), d.std() / math.sqrt(pairs)

torch.manual_seed(1); net = Net(a.width, a.blocks).to(dev); best = Net(a.width, a.blocks).to(dev); best.load_state_dict(net.state_dict())  # `best`: a running average of the weights, steadier than any one moment's
opt = torch.optim.Adam(net.parameters(), lr=a.lr); steps = 0; hands = ctypes.c_int64(0); spent = 0.0; first = None
last = f"{a.run}/last.pt"
if os.path.exists(last):
    c = torch.load(last, map_location=dev, weights_only=True); net.load_state_dict(c["net"]); best.load_state_dict(c["best"]); opt.load_state_dict(c["opt"]); steps, hands.value, spent = c["steps"], c["hands"], c["spent"]
lib.seed(ctypes.c_uint64(1000 + steps)); g = P(lib.make(a.games)); obs = np.zeros((a.games, BYTES), np.uint8); mask = np.zeros((a.games, 33), np.uint8); stats = np.zeros(3, np.int64)
cap = a.games * 32; oo = np.zeros((cap, BYTES), np.uint8); oa = np.zeros(cap, np.int64); ov = np.zeros(cap, np.float32)
pool_o, pool_a, pool_v, held = [], [], [], 0; ENDS = np.array(Net.ENDS); t0 = time.time() - spent; said = time.time(); loss_sum = None; n_loss = 0; kept = {"steps": steps, "sd": {k: v.clone() for k, v in best.state_dict().items()}}
total = a.hours * 3600; rng = np.random.default_rng(steps + 7); h0 = hands.value; s0 = stats.copy()
while (spent := time.time() - t0) < total:
    part = spent / total; lr = a.lr * (0.03 + 0.97 * 0.5 * (1 + math.cos(math.pi * part))) * min(1, (steps + 1) / 500); eps = 0.10 * (1 - part) + 0.015
    for q in opt.param_groups: q["lr"] = lr
    began = time.time()
    with torch.no_grad():
        lib.look(g, a.games, ptr(obs), ptr(mask)); m = torch.from_numpy(mask).to(dev) == 0; q = best(bits(obs)).masked_fill(m, -1e9)
        odd = torch.rand(a.games, 33, device=dev).masked_fill(m, -1); acts = torch.where(torch.rand(a.games, device=dev) < eps, odd.argmax(1), q.argmax(1)).cpu().numpy()
    k = lib.go(g, a.games, ptr(acts), ptr(oo), ptr(oa), ptr(ov), cap, ctypes.byref(hands), ptr(stats))
    if k: pool_o.append(oo[:k].copy()); pool_a.append(oa[:k].copy()); pool_v.append(ov[:k].copy()); held += k
    # Learnt from in a shuffled order, a good many hands together, so that no batch is all of one hand's making.
    if held >= a.batch * 16:
        O, A, V = np.concatenate(pool_o), np.concatenate(pool_a), np.concatenate(pool_v); order = rng.permutation(len(V)); pool_o, pool_a, pool_v, held = [], [], [], 0
        for i in range(0, len(order) - a.batch + 1, a.batch):
            j = order[i:i + a.batch]; x = bits(O[j]); act = torch.from_numpy(A[j]).to(dev); v = torch.from_numpy(V[j]).to(dev); end = torch.from_numpy(np.searchsorted(ENDS, V[j])).to(dev)
            h = net.trunk(x); said_v = net.q(h).gather(1, act[:, None])[:, 0]; e = net.e(h).view(-1, 33, 6)[torch.arange(len(j), device=dev), act]
            loss = F.mse_loss(said_v, v) + 0.3 * F.cross_entropy(e, end); opt.zero_grad(set_to_none=True); loss.backward(); nn.utils.clip_grad_norm_(net.parameters(), 1.0); opt.step(); steps += 1; n_loss += 1
            loss_sum = loss.detach() if loss_sum is None else loss_sum + loss.detach(); keep = min(0.998, steps / (steps + 20))
            with torch.no_grad(): torch._foreach_lerp_(list(best.parameters()), list(net.parameters()), 1 - keep)
    if a.rest: time.sleep((time.time() - began) * a.rest / (1 - a.rest))
    if time.time() - said > (60 if spent < 600 else 900):
        said = time.time(); torch.save({"net": net.state_dict(), "best": best.state_dict(), "opt": opt.state_dict(), "steps": steps, "hands": hands.value, "spent": spent, "width": a.width, "blocks": a.blocks}, last + ".new"); os.replace(last + ".new", last); export(best, f"{a.run}/own.bin")
        was = Net(a.width, a.blocks).to(dev); was.load_state_dict(kept["sd"]); d, e = match(best, was); r, _ = match(best, None, 4096); dh = hands.value - h0; ds = stats - s0
        row = dict(hours=round(spent / 3600, 2), hands=hands.value, a_second=round(dh / max(1, time.time() - t0 - (first or 0))), steps=steps, loss=round(float(loss_sum) / max(1, n_loss), 4) if loss_sum is not None else None, over_last=round(d, 4), se=round(e, 4), over_random=round(r, 3), alone=round(ds[0] / max(1, dh), 3), euchred=round(ds[1] / max(1, dh), 3), eps=round(eps, 3), lr=round(lr, 6))
        print(json.dumps(row), flush=True); open(f"{a.run}/log.jsonl", "a").write(json.dumps(row) + "\n"); kept = {"steps": steps, "sd": {k: v.clone() for k, v in best.state_dict().items()}}; first = time.time() - t0; h0, s0 = hands.value, stats.copy(); loss_sum, n_loss = None, 0
torch.save({"net": net.state_dict(), "best": best.state_dict(), "opt": opt.state_dict(), "steps": steps, "hands": hands.value, "spent": spent, "width": a.width, "blocks": a.blocks}, last); export(best, f"{a.run}/own.bin"); print("done", hands.value, "hands")
