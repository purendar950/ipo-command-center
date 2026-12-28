// Transparent rule-based Listing Score and Long-Term Score
// (synthesized from vikas-ipo-tracker/lib/score.mjs + unified detail data).

import { num, round2 } from './normalize.mjs';

const clamp = (n) => Math.max(0, Math.min(100, Math.round(n)));
const pctFmt = (n) => `${n > 0 ? '+' : ''}${Math.round(n * 10) / 10}%`;
const FINANCIAL_RE = /financ|microfin|bank|capital|credit|fincorp|fintech|lending|insurance|nbfc|holdings|housing/i;

function verdictOf(score, levels) {
  for (const [min, label, tone] of levels) if (score >= min) return { label, tone };
  const [, label, tone] = levels[levels.length - 1];
  return { label, tone };
}

export function gmpTrend(history = [], nowMs = Date.now()) {
  const pts = (history || []).filter((h) => num(h.gmp) !== null);
  if (!pts.length) return null;
  const last = pts[pts.length - 1];
  const week = pts.filter((h) => {
    const ts = Date.parse(h.t || h.date);
    return Number.isFinite(ts) && nowMs - ts <= 7 * 864e5;
  });
  const peak = Math.max(...week.map((h) => num(h.gmp)), num(last.gmp));
  const before = [...pts].reverse().find((h) => {
    const ts = Date.parse(h.t || h.date);
    return Number.isFinite(ts) && nowMs - ts >= 48 * 36e5;
  });
  return {
    last: num(last.gmp),
    peak,
    twoDaysAgo: before ? num(before.gmp) : null,
    points: pts.length,
  };
}

export function computeListingScore(ipo, history = [], nowMs = Date.now()) {
  const reasons = [];
  const add = (impact, text) => reasons.push({ impact, text });

  if (ipo.bucket === 'listed') {
    return { score: null, verdict: { label: 'Listed', tone: 'muted' }, reasons: [] };
  }

  const g = num(ipo.gmpPct);
  if (g === null) {
    add(0, 'No GMP quoted yet. Check closer to opening.');
    return { score: null, verdict: { label: 'Wait', tone: 'muted' }, reasons };
  }

  let s = 50;
  if (g >= 40) (s += 35), add(35, `GMP ${pctFmt(g)} of issue price: very strong demand.`);
  else if (g >= 25) (s += 25), add(25, `GMP ${pctFmt(g)}: strong.`);
  else if (g >= 15) (s += 15), add(15, `GMP ${pctFmt(g)}: good.`);
  else if (g >= 8) (s += 5), add(5, `GMP ${pctFmt(g)}: moderate gain expectation.`);
  else if (g > 3) (s -= 5), add(-5, `GMP ${pctFmt(g)}: weak buffer against market dip.`);
  else if (g > 0) (s -= 15), add(-15, `GMP ${pctFmt(g)}: almost flat; risk of weak listing.`);
  else (s -= 30), add(-30, `GMP ${pctFmt(g)}: grey market expects flat or negative listing.`);

  const trend = gmpTrend(history, nowMs);
  if (trend && trend.peak > 0 && trend.last < trend.peak * 0.6) {
    s -= 15;
    add(-15, `GMP cooled from ₹${trend.peak} peak to ₹${trend.last} over the last 7 days.`);
  } else if (trend && trend.twoDaysAgo !== null && trend.twoDaysAgo > 0 && trend.last >= trend.twoDaysAgo * 1.2) {
    s += 5;
    add(5, `GMP rising: ₹${trend.twoDaysAgo} → ₹${trend.last}.`);
  }

  if (ipo.gmpCrossCheck != null && ipo.gmp != null && ipo.priceMax) {
    const gap = (Math.abs(ipo.gmpCrossCheck - ipo.gmp) / ipo.priceMax) * 100;
    if (gap >= 5) {
      s -= 5;
      add(-5, `GMP sources diverge (₹${ipo.gmp} vs ₹${ipo.gmpCrossCheck}).`);
    }
  }

  const sub = num(ipo.subscription?.total);
  if (sub !== null && ['open', 'closed'].includes(ipo.bucket)) {
    if (sub >= 50) (s += 15), add(15, `Subscribed ${sub}×: very high demand.`);
    else if (sub >= 10) (s += 8), add(8, `Subscribed ${sub}×: solid demand.`);
    else if (ipo.bucket === 'closed' && sub < 3) (s -= 15), add(-15, `Closed at ${sub}× subscription: tepid demand.`);
  }

  const qib = num(ipo.subscription?.qib);
  if (qib !== null && ipo.bucket !== 'upcoming') {
    if (qib >= 50) (s += 10), add(10, `QIB institutional demand ${qib}×.`);
    else if (qib >= 10) (s += 5), add(5, `QIB subscribed ${qib}×.`);
    else if (ipo.bucket === 'closed' && qib < 1) (s -= 10), add(-10, `QIB did not fill quota (${qib}×).`);
  }

  if (ipo.board === 'SME') {
    s -= 10;
    add(-10, 'SME issue: thinner liquidity, volatile GMP, larger minimum outlay.');
  }

  if (ipo.bucket === 'closed') add(0, 'Bidding closed; score is for reference only.');

  const score = clamp(s);
  const verdict = verdictOf(score, [
    [70, 'Strong', 'good'],
    [55, 'Fair', 'warn'],
    [0, 'Weak', 'bad'],
  ]);
  return { score, verdict, reasons };
}

export function computeLongTermScore(ipo, detail = {}) {
  const reasons = [];
  const add = (impact, text) => reasons.push({ impact, text });
  const financials = Array.isArray(detail.financials) ? detail.financials : [];
  const kpis = detail.kpis || {};

  if (!financials.length && !Object.keys(kpis).length) {
    add(0, 'No audited financial statements parsed yet.');
    return { score: null, verdict: { label: 'No data', tone: 'muted' }, reasons };
  }

  // Annual rows only (exclude 6M / 9M interim periods when comparing full years)
  const annual = financials
    .filter((f) => !/^\d+M|interim|sep|dec|jun/i.test(String(f.period || '')) || /mar|fy\d{2}$/i.test(String(f.period || '')))
    .slice()
    .sort((a, b) => String(a.period).localeCompare(String(b.period)));

  let s = 40;
  add(0, 'Base 40: issuers time listings around peak cycles and set the offer price.');

  const pats = annual.filter((r) => num(r.pat) !== null);
  if (pats.length) {
    const latest = pats[pats.length - 1];
    if (latest.pat > 0) (s += 10), add(10, `Profitable: PAT ₹${latest.pat} Cr in ${latest.period}.`);
    else (s -= 20), add(-20, `Loss-making: PAT ₹${latest.pat} Cr in ${latest.period}.`);

    if (pats.length >= 2) {
      const prev = pats[pats.length - 2];
      const strictlyGrowing = pats.every((x) => x.pat > 0) && pats.every((x, i) => i === 0 || x.pat >= pats[i - 1].pat);
      if (strictlyGrowing) (s += 10), add(10, 'Profit after tax grew every reported full year.');
      else if (latest.pat < prev.pat) (s -= 10), add(-10, `PAT declined: ₹${prev.pat} Cr → ₹${latest.pat} Cr.`);
      if (prev.pat > 0 && latest.pat > prev.pat * 2) {
        s -= 5;
        add(-5, `PAT more than doubled in latest year (₹${prev.pat} → ₹${latest.pat} Cr); verify sustainability.`);
      }
    }
  }

  const revs = annual.filter((r) => num(r.revenue) !== null && r.revenue > 0);
  if (revs.length >= 2) {
    const first = revs[0];
    const last = revs[revs.length - 1];
    const yrs = revs.length - 1;
    const cagr = (Math.pow(last.revenue / first.revenue, 1 / yrs) - 1) * 100;
    if (cagr >= 20) (s += 10), add(10, `Revenue CAGR ${pctFmt(cagr)} over ${yrs} yrs.`);
    else if (cagr >= 10) (s += 5), add(5, `Revenue CAGR ${pctFmt(cagr)} over ${yrs} yrs.`);
    else if (cagr < 0) (s -= 10), add(-10, `Revenue shrank (${pctFmt(cagr)} CAGR).`);
    else add(0, `Modest revenue CAGR (${pctFmt(cagr)}).`);
  }

  const patMargin = num(kpis.patMargin);
  if (patMargin !== null && patMargin > 0 && patMargin < 3) {
    s -= 5;
    add(-5, `Thin net margin (${patMargin}%).`);
  }

  const roe = num(kpis.roe ?? kpis.ronw);
  if (roe !== null) {
    if (roe >= 20) (s += 10), add(10, `Strong ROE/RoNW (${roe}%).`);
    else if (roe >= 15) (s += 5), add(5, `Healthy ROE/RoNW (${roe}%).`);
    else if (roe < 10) (s -= 10), add(-10, `Weak ROE/RoNW (${roe}%).`);
  }

  const de = num(kpis.debtEquity);
  if (FINANCIAL_RE.test(ipo.name)) {
    add(0, 'Financial/NBFC business: debt/equity not penalized.');
  } else if (de !== null) {
    if (de <= 0.5) (s += 5), add(5, `Conservative leverage (D/E ${de}×).`);
    else if (de > 1.5) (s -= 10), add(-10, `Elevated leverage (D/E ${de}×).`);
  }

  let pe = num(kpis.pe);
  const eps = num(kpis.eps);
  if (pe === null && eps && eps > 0 && ipo.priceMax) pe = round2(ipo.priceMax / eps);
  const peerPes = (detail.peers || []).map((p) => num(p.pe)).filter((v) => v !== null && v > 0).sort((a, b) => a - b);
  if (pe !== null && pe <= 0) {
    add(0, 'P/E not meaningful (negative earnings).');
  } else if (pe !== null && peerPes.length) {
    const mid = Math.floor(peerPes.length / 2);
    const median = round2(peerPes.length % 2 ? peerPes[mid] : (peerPes[mid - 1] + peerPes[mid]) / 2);
    const ratio = pe / median;
    if (ratio <= 0.8) (s += 10), add(10, `Valuation discount: P/E ${pe}× vs peer median ${median}×.`);
    else if (ratio > 1.5) (s -= 10), add(-10, `Valuation premium: P/E ${pe}× vs peer median ${median}×.`);
    else add(0, `Priced inline with peers (P/E ${pe}× vs ${median}× median).`);
  } else if (pe !== null) {
    add(0, `P/E ${pe}× (no listed peers for comparison).`);
  }

  const fresh = num(detail.freshCr);
  const ofs = num(detail.ofsCr);
  const size = num(ipo.issueSizeCr) ?? (fresh !== null && ofs !== null ? fresh + ofs : null);
  if (size && ofs !== null && size > 0) {
    const ofsShare = ofs / size;
    if (ofsShare >= 0.75) (s -= 10), add(-10, `${Math.round(ofsShare * 100)}% OFS: proceeds go mostly to exiting holders.`);
    else if (ofsShare >= 0.5) (s -= 5), add(-5, `${Math.round(ofsShare * 100)}% OFS.`);
    else if (ofsShare === 0) (s += 5), add(5, '100% fresh issue: all capital goes into the business.');
  }

  if (ipo.board === 'SME') {
    s -= 15;
    add(-15, 'SME board: higher business concentration and post-listing liquidity risk.');
  }

  const score = clamp(s);
  const verdict = verdictOf(score, [
    [75, 'Strong', 'good'],
    [50, 'Fair', 'warn'],
    [0, 'Weak', 'bad'],
  ]);
  return { score, verdict, reasons };
}
