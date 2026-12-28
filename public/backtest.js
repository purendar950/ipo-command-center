// Pure Monte Carlo backtest engine over the 13-month historical IPO archive
// (adapted cleanly from djsoni99-ux/ipo-gmp-dashboard/backtest.js).

export const BACKTEST_PRESETS = [
  { id: 'all', name: 'Apply to all IPOs' },
  { id: 'mainboard', name: 'Mainboard only', segment: 'Mainboard' },
  { id: 'sme', name: 'SME only', segment: 'SME' },
  { id: 'gmp10', name: 'Close-day GMP >= 10%', minGmpPct: 10 },
  { id: 'gmp20', name: 'Close-day GMP >= 20%', minGmpPct: 20 },
  { id: 'gmp20_sub10', name: 'GMP >= 20% & Sub >= 10x', minGmpPct: 20, minSub: 10 },
];

export const BACKTEST_DEFAULTS = {
  ticket: { Mainboard: 15000, SME: 120000 },
  accounts: 1,
  allot: { Mainboard: 0.25, SME: 0.08 },
  useSub: true,
  allowPost: false,
  slippagePct: { Mainboard: 0.5, SME: 2 },
  brokerage: 20,
  dpCharge: 15.93,
  sttPct: 0.1,
  exchPct: 0.00325,
  sebiPct: 0.0001,
  gstPct: 18,
  applyTax: true,
  taxPct: 20.8,
  mcRuns: 1500,
  seed: 42,
};

const DAY = 864e5;
const dn = (s) => Date.UTC(+s.slice(0, 4), +s.slice(5, 7) - 1, +s.slice(8, 10)) / DAY;
const iso = (n) => new Date(n * DAY).toISOString().slice(0, 10);
function addWd(s, n) {
  let d = dn(s);
  while (n > 0) {
    d++;
    const w = new Date(d * DAY).getUTCDay();
    if (w !== 0 && w !== 6) n--;
  }
  return iso(d);
}
function fyOf(s) {
  const y = +s.slice(0, 4);
  const a = +s.slice(5, 7) >= 4 ? y : y - 1;
  return `FY${String(a).slice(2)}-${String(a + 1).slice(2)}`;
}
const quantile = (sorted, p) => (sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))] : 0);

export function buildLedger(records, cfg = {}) {
  const c = { ...BACKTEST_DEFAULTS, ...cfg };
  const rows = [];
  for (const r of records || []) {
    if (r.listing_price == null || !r.price || !(r.close || r.listing)) continue;
    const seg = r.segment === 'SME' ? 'SME' : 'Mainboard';
    const bid = r.close || addWd(r.listing, -3);
    const listing = r.listing || addWd(bid, 3);
    const shares = Math.max(1, Math.floor(c.ticket[seg] / r.price));
    const invested = shares * r.price;
    const slip = typeof c.slippagePct === 'object' ? c.slippagePct[seg] : c.slippagePct;
    const sell = shares * r.listing_price * (1 - slip / 100);
    const exch = (sell * c.exchPct) / 100;
    const sebi = (sell * c.sebiPct) / 100;
    const charges =
      c.brokerage + exch + sebi + ((c.brokerage + exch + sebi) * c.gstPct) / 100 +
      (sell * c.sttPct) / 100 + c.dpCharge;
    const known = c.useSub && r.sub_final > 0;
    const sigKind = r.gmp_close != null ? 'close' : c.allowPost && r.gmp_post != null ? 'post' : null;
    const sig = sigKind === 'close' ? r.gmp_close : sigKind === 'post' ? r.gmp_post : null;
    rows.push({
      id: r.id,
      name: r.name,
      segment: seg,
      bid,
      listing,
      fy: fyOf(listing),
      price: r.price,
      invested,
      netAllot: sell - invested - charges,
      gainPct: r.listing_gain_pct,
      p: known ? Math.min(1, 1 / r.sub_final) : c.allot[seg],
      sigKind,
      gmpPct: sig == null ? null : (sig / r.price) * 100,
      subClose: r.sub_final ?? r.sub_close ?? null,
    });
  }
  return rows.sort((a, b) => (a.bid < b.bid ? -1 : 1));
}

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function runBacktest(records, preset = {}, cfg = {}) {
  const c = { ...BACKTEST_DEFAULTS, ...cfg };
  const rows = buildLedger(records, c).filter((r) => {
    if (preset.segment && r.segment !== preset.segment) return false;
    if (preset.minGmpPct != null && (r.sigKind == null || r.gmpPct < preset.minGmpPct)) return false;
    if (preset.minSub != null && !(r.subClose >= preset.minSub)) return false;
    return true;
  });

  if (!rows.length) {
    return { count: 0, expectedAllots: 0, expectedNet: 0, winRatePct: 0, p10: 0, p50: 0, p90: 0, avgInvested: 0 };
  }

  const N = Math.max(1, Number(c.accounts) || 1);
  const expectedAllots = rows.reduce((s, r) => s + r.p * N, 0);
  const grossExp = rows.reduce((s, r) => s + r.p * N * r.netAllot, 0);
  const expectedNet = c.applyTax && grossExp > 0 ? grossExp * (1 - c.taxPct / 100) : grossExp;
  const winCount = rows.filter((r) => r.netAllot > 0).length;

  const rand = mulberry32(c.seed);
  const sims = [];
  for (let i = 0; i < c.mcRuns; i++) {
    const byFy = {};
    for (const r of rows) {
      let k = 0;
      for (let a = 0; a < N; a++) if (rand() < r.p) k++;
      if (k) byFy[r.fy] = (byFy[r.fy] || 0) + k * r.netAllot;
    }
    let total = 0;
    for (const v of Object.values(byFy)) {
      total += v - (c.applyTax && v > 0 ? (v * c.taxPct) / 100 : 0);
    }
    sims.push(total);
  }
  sims.sort((a, b) => a - b);

  return {
    count: rows.length,
    expectedAllots: Math.round(expectedAllots * 10) / 10,
    expectedNet: Math.round(expectedNet),
    winRatePct: Math.round((winCount / rows.length) * 1000) / 10,
    p10: Math.round(quantile(sims, 0.1)),
    p50: Math.round(quantile(sims, 0.5)),
    p90: Math.round(quantile(sims, 0.9)),
    avgInvested: Math.round(rows.reduce((s, r) => s + r.invested, 0) / rows.length),
  };
}
