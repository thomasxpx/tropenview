# An independent calculation of the liquidation heatmap over the same bars and open interest, compared with the app's
# field (the dump comes from scripts/scenarios/liqmap-dump.mjs; default settings, 1h bars).
import json, math, sys
d = json.load(open(sys.argv[1]))
bars, st, rows = d['bars'], d['state'], d['oi']['rows']
IV = 3600000
TIERS = [(10, 0.30), (25, 0.30), (50, 0.25), (100, 0.15)]
MMR = 0.005

def oi_at(t):
    if t < rows[0][0]:
        return None
    k = 0
    for i, r in enumerate(rows):          # plain scan: no cleverness to share a bug with
        if r[0] <= t:
            k = i
        else:
            break
    if k == len(rows) - 1 or rows[k][0] == t:
        return rows[k][1]
    (t0, v0), (t1, v1) = rows[k], rows[k + 1]
    return v0 + (v1 - v0) * (t - t0) / (t1 - t0)

oi = [oi_at(b[0] + IV) for b in bars]
n = len(bars)
start = next(i for i in range(1, n) if oi[i - 1] is not None and oi[i] is not None)

# the grid, worked out again
lo = min(b[3] for b in bars[start:]); hi = max(b[2] for b in bars[start:])
reach = max(1 / lev - MMR for lev, _ in TIERS)
rng = sorted(b[2] - b[3] for b in bars[start:])
m = len(rng)
median = rng[m // 2] if m % 2 else (rng[m // 2 - 1] + rng[m // 2]) / 2
def nice(x):
    p = 10 ** math.floor(math.log10(x)); q = x / p
    return (1 if q <= 1 else 2 if q <= 2 else 2.5 if q <= 2.5 else 5 if q <= 5 else 10) * p
bottom, top = lo * (1 - reach), hi * (1 + reach)
step = nice(max(0.08 * median, (top - bottom) / (1000 - 2)))
price_min = math.floor(bottom / step) * step
nrows = math.ceil((top - price_min) / step) + 1
print('grid: start', start, 'step', step, 'priceMin', price_min, 'rows', nrows, '| app:', st['start'], st['step'], st['priceMin'], st['rows'])
assert (start, step, price_min, nrows) == (st['start'], st['step'], st['priceMin'], st['rows']), 'the grid differs'

row_of = lambda p: min(nrows - 1, max(0, math.floor((p - price_min) / step)))
long, short = {}, {}
opened = liquidated = closed = unplaced = 0.0
cols = {}
for i in range(start, n):
    t, o, h, l, c = bars[i][:5]
    pc = bars[i - 1][4]
    r0, r1 = row_of(min(l, pc)), row_of(max(h, pc))
    swept_units = 0.0
    for book in (long, short):
        for r in [r for r in book if r0 <= r <= r1]:
            liquidated += book[r]
            swept_units += book[r] / (price_min + (r + 0.5) * step)
            del book[r]
    delta = oi[i] - oi[i - 1]
    if delta > 0:
        entry = (h + l + c) / 3
        for lev, w in TIERS:
            usd = delta * entry * 0.5 * w
            la, sa = entry * (1 - 1 / lev + MMR), entry * (1 + 1 / lev - MMR)
            if la < c:
                long[row_of(la)] = long.get(row_of(la), 0) + usd; opened += usd
            else:
                unplaced += usd
            if sa > c:
                short[row_of(sa)] = short.get(row_of(sa), 0) + usd; opened += usd
            else:
                unplaced += usd
    elif delta < 0:
        units = -delta - swept_units
        if units > 0:
            f = max(0.0, 1 - units / oi[i - 1])
            for book in (long, short):
                for r in book:
                    closed += book[r] * (1 - f); book[r] *= f
    if str(i) in d['columns']:
        col = [0.0] * nrows
        for book in (long, short):
            for r, v in book.items():
                col[r] += v
        cols[i] = col

worst = 0.0; cells = 0; nonzero = 0
for key, app in d['columns'].items():
    mine = cols[int(key)]
    assert len(app) == len(mine)
    for r, (a, b) in enumerate(zip(app, mine)):
        cells += 1
        if a == 0 and b == 0:
            continue
        nonzero += 1
        err = abs(a - b) / max(abs(a), abs(b))
        worst = max(worst, err)
        if err > 2e-6:
            print('MISMATCH bar', key, 'row', r, 'price', price_min + (r + 0.5) * step, 'app', a, 'python', b); sys.exit(1)
print('columns', sorted(int(k) for k in d['columns']), ':', cells, 'cells,', nonzero, 'with heat, worst relative difference', worst, '(the field is kept in 32 bit floats)')
for name, mine in (('opened', opened), ('liquidated', liquidated), ('closed', closed), ('unplaced', unplaced)):
    app = st['totals'][name]
    print(f'{name}: app {app:.2f}  python {mine:.2f}  rel {abs(app - mine) / max(1, abs(mine)):.2e}')
    assert abs(app - mine) <= 1e-9 * max(1, abs(mine)), name
print('largest cell: app', st['max'])
print('OK')
