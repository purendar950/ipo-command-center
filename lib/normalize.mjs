// Canonical normalization, date/timeline, allotment odds, and profit helpers
// synthesized from all 4 IPO repositories.

const MONTHS = { jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5, jul: 6, aug: 7, sep: 8, oct: 9, nov: 10, dec: 11 };

export const num = (v) => {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(String(v).replace(/[₹,×x%\s]/g, ''));
  return Number.isFinite(n) ? n : null;
};

export const round2 = (n) => (Number.isFinite(n) ? Math.round(n * 100) / 100 : null);

/** Canonical strict company key (matches Heda / Jigar style). */
export function nameKey(value) {
  return String(value || '')
    .toLowerCase()
    .replace(/&amp;/g, '&')
    .replace(/&/g, ' and ')
    .replace(/\s*\([oucl]\)\s*$/i, '')
    .replace(/\b(open|closed|upcoming|listed)\s*$/i, '')
    .replace(/\b(ipo|sme)\b/g, ' ')
    .replace(/\b(limited|ltd|private|pvt|public|india|indian|the|company|co|corp|corporation)\b/g, ' ')
    .replace(/[^a-z0-9]/g, '');
}

/** Looser matching key for cross-source slug matching. */
export function looseKey(value) {
  return nameKey(value)
    .replace(/(technologies|technology|tech|industries|industry|enterprises|enterprise|services|service|solutions|solution|holdings|holding|infra|infrastructures)$/g, '');
}

export function slugify(name) {
  return String(name || '')
    .toLowerCase()
    .replace(/&/g, ' ')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');
}

export function todayIST(now = new Date()) {
  const parts = new Intl.DateTimeFormat('en', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(now);
  const get = (t) => parts.find((p) => p.type === t).value;
  return `${get('year')}-${get('month')}-${get('day')}`;
}

export function parseDateAny(raw, now = new Date()) {
  if (!raw) return null;
  const s = String(raw).trim();
  if (/^\d{4}-\d{2}-\d{2}/.test(s)) return s.slice(0, 10);

  // "15-Dec-2026" or "15 Dec 2026"
  let m = s.match(/^(\d{1,2})[-\s]([A-Za-z]{3})[-\s,]*(20\d{2})$/);
  if (m && MONTHS[m[2].toLowerCase()] !== undefined) {
    const mm = String(MONTHS[m[2].toLowerCase()] + 1).padStart(2, '0');
    return `${m[3]}-${mm}-${m[1].padStart(2, '0')}`;
  }

  // "December 28, 2026" or "Dec 28, 2026"
  m = s.match(/^([A-Za-z]{3,9})\s+(\d{1,2}),?\s+(20\d{2})$/);
  if (m) {
    const mon = MONTHS[m[1].slice(0, 3).toLowerCase()];
    if (mon !== undefined) {
      return `${m[3]}-${String(mon + 1).padStart(2, '0')}-${m[2].padStart(2, '0')}`;
    }
  }

  // "28 Dec" / "28-Dec" without year -> nearest year
  m = s.match(/^(\d{1,2})[-\s]([A-Za-z]{3})$/);
  if (m && MONTHS[m[2].toLowerCase()] !== undefined) {
    const mon = MONTHS[m[2].toLowerCase()];
    const day = Number(m[1]);
    let year = now.getFullYear();
    const cand = new Date(year, mon, day);
    const diffDays = (cand - now) / 86400000;
    if (diffDays > 180) year -= 1;
    else if (diffDays < -180) year += 1;
    return `${year}-${String(mon + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
  }
  return null;
}

export function addBusinessDays(iso, days) {
  if (!iso || !/^\d{4}-\d{2}-\d{2}$/.test(iso)) return null;
  const [y, m, d] = iso.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  let left = days;
  while (left > 0) {
    dt.setUTCDate(dt.getUTCDate() + 1);
    const wd = dt.getUTCDay();
    if (wd !== 0 && wd !== 6) left -= 1;
  }
  return dt.toISOString().slice(0, 10);
}

export function parsePriceBand(text) {
  const nums = (String(text || '').replace(/,/g, '').match(/\d+(?:\.\d+)?/g) || []).map(Number).filter((x) => x > 0);
  if (!nums.length) return { min: null, max: null };
  return { min: Math.min(...nums), max: Math.max(...nums) };
}

export function deriveBucket(ipo, today = todayIST()) {
  if (ipo.isListed || ipo.listingPrice != null || ipo.cmp != null) return 'listed';
  if (ipo.listingDate && ipo.listingDate <= today && ipo.closeDate && ipo.closeDate < today) {
    return ipo.statusHint === 'closed' && !ipo.listingPrice ? 'closed' : 'listed';
  }
  const s = String(ipo.statusHint || '').toLowerCase();
  if (ipo.openDate && ipo.closeDate) {
    if (today < ipo.openDate) return 'upcoming';
    if (today <= ipo.closeDate) return 'open';
    return 'closed';
  }
  if (ipo.openDate && !ipo.closeDate) {
    return today < ipo.openDate ? 'upcoming' : 'open';
  }
  if (s === 'open' || s === 'live') return 'open';
  if (s === 'closed' || s === 'allotted') return 'closed';
  if (s === 'listed') return 'listed';
  return 'upcoming';
}

export function applyTimeline(ipo) {
  if (!ipo.closeDate) return ipo;
  if (!ipo.allotmentDate) ipo.allotmentDate = addBusinessDays(ipo.closeDate, 1);
  if (!ipo.refundDate) ipo.refundDate = addBusinessDays(ipo.closeDate, 2);
  if (!ipo.listingDate) ipo.listingDate = addBusinessDays(ipo.closeDate, 3);
  return ipo;
}

/** Category-wise allotment odds (Palash + Heda math). */
export function computeAllotment(ipo) {
  const sub = ipo.subscription || {};
  const sme = ipo.board === 'SME';
  const rows = [];

  const add = (key, label, range, times, how, kind = 'draw') => {
    const t = num(times);
    if (t === null || t < 0) return;
    const prob = t <= 1 ? 1 : 1 / t;
    rows.push({ key, label, range, times: round2(t), probability: prob, how, kind });
  };

  const hasCats = [sub.retail, sub.nii, sub.qib, sub.shni, sub.bhni].some((v) => num(v) !== null);
  if (hasCats) {
    add(
      'retail',
      sme ? 'Individual (Retail)' : 'Retail',
      sme ? 'Min. application (2 lots)' : 'Up to ₹2 L',
      sub.retail,
      'Draw. Each winning PAN gets one minimum application; extra lots do not raise odds.',
    );
    if (sub.shni != null || sub.bhni != null) {
      if (sub.shni != null) add('shni', 'sHNI', '₹2 L – ₹10 L', sub.shni, 'Separate lottery draw among sHNI applicants.');
      if (sub.bhni != null) add('bhni', 'bHNI', 'Above ₹10 L', sub.bhni, 'Separate lottery draw among bHNI applicants.');
    } else {
      add(
        'nii',
        'HNI / NII',
        sme ? 'Above min. application' : 'Above ₹2 L',
        sub.nii,
        sme
          ? 'Allotment by draw/proportion per issue terms; overall NII figure shown.'
          : 'Combined NII subscription (sHNI ₹2–10L and bHNI >₹10L have separate draws).',
      );
    }
    if ((num(sub.employee) ?? 0) > 0) add('employee', 'Employee', 'Eligible staff', sub.employee, 'Reserved employee quota.');
    if ((num(sub.shareholder) ?? 0) > 0) add('shareholder', 'Shareholder', 'Parent shareholders', sub.shareholder, 'Reserved shareholder quota.');
    add('qib', 'QIB', 'Institutions', sub.qib, 'Proportional allotment (no lottery draw).', 'prop');
  } else if (num(sub.total) !== null) {
    add(
      'retail',
      sme ? 'Individual (Retail)' : 'Retail (rough)',
      sme ? 'Min. application' : 'Up to ₹2 L',
      sub.total,
      'Rough estimate from overall subscription; category split not reported yet.',
      'rough',
    );
  }

  return {
    rows,
    rough: !hasCats && rows.length > 0,
    retail: rows.find((r) => r.key === 'retail') || null,
    hni: rows.find((r) => r.key === 'nii' || r.key === 'shni') || null,
  };
}

/** Profit-per-lot and investment sizing across Mainboard & SME rules. */
export function computeMath(ipo) {
  const px = num(ipo.issuePrice) ?? num(ipo.priceMax) ?? num(ipo.priceMin);
  const lot = num(ipo.lotSize);
  const gmp = num(ipo.gmp);
  const sme = ipo.board === 'SME';

  // SEBI SME individual minimum is 2 lots when 1 lot <= ₹2L
  let minLots = 1;
  if (sme && px && lot && px * lot * 2 > 200000 && px * lot <= 200000) minLots = 2;
  const minShares = lot ? lot * minLots : null;
  const minInvestment = px && minShares ? Math.round(px * minShares) : num(ipo.minInvestment);

  const gmpPct = gmp !== null && px ? round2((gmp / px) * 100) : num(ipo.gmpPct);
  const estListing = gmp !== null && px ? round2(px + gmp) : null;
  const profitPerLotGmp = gmp !== null && lot ? Math.round(gmp * lot) : null;
  const minProfitGmp = gmp !== null && minShares ? Math.round(gmp * minShares) : profitPerLotGmp;

  const listPx = num(ipo.listingOpen) ?? num(ipo.listingPrice);
  const listGainPct =
    num(ipo.listingGainPct) ??
    (listPx !== null && px ? round2(((listPx - px) / px) * 100) : null);
  const profitAtListing =
    listGainPct !== null && px && lot ? Math.round(((px * listGainPct) / 100) * lot) : null;

  const cmp = num(ipo.cmp);
  const currentGainPct =
    num(ipo.currentGainPct) ??
    (cmp !== null && px ? round2(((cmp - px) / px) * 100) : null);
  const profitNow =
    currentGainPct !== null && px && lot ? Math.round(((px * currentGainPct) / 100) * lot) : null;

  return {
    issuePrice: px,
    minLots,
    minShares,
    minInvestment,
    gmpPct,
    estListing,
    profitPerLotGmp,
    minProfitGmp,
    listGainPct,
    profitAtListing,
    currentGainPct,
    profitNow,
  };
}

/**
 * Computes GMP prediction accuracy across listed IPOs that have both pre-listing GMP%
 * and actual listing-day gain%.
 */
export function computeGmpAccuracy(ipos, historyMap = {}) {
  const graded = [];
  for (const ipo of ipos) {
    if (ipo.bucket !== 'listed' && !ipo.isListed) continue;
    const actual = num(ipo.listingGainPct);
    if (actual === null) continue;
    let predPct = num(ipo.gmpPct);
    if (predPct === null) {
      const hist = historyMap[ipo.key] || [];
      const lastWithPct = [...hist].reverse().find((p) => num(p.pct) !== null);
      if (lastWithPct) predPct = num(lastWithPct.pct);
    }
    if (predPct === null) continue;
    const sameSign = (predPct > 0 && actual > 0) || (predPct <= 0 && actual <= 0);
    graded.push({
      key: ipo.key,
      name: ipo.name,
      board: ipo.board,
      listingDate: ipo.listingDate,
      predictedPct: round2(predPct),
      actualPct: round2(actual),
      diffPct: round2(actual - predPct),
      directionMatch: sameSign,
    });
  }
  const hits = graded.filter((g) => g.directionMatch).length;
  const mae = graded.length
    ? round2(graded.reduce((s, g) => s + Math.abs(g.diffPct), 0) / graded.length)
    : null;
  return {
    count: graded.length,
    hits,
    hitRatePct: graded.length ? round2((hits / graded.length) * 100) : null,
    meanAbsErrorPct: mae,
    rows: graded.sort((a, b) => (b.listingDate || '').localeCompare(a.listingDate || '')),
  };
}

/** Peer P/B or P/E valuation signal (from aman-ipo-gmp-pulse + djsoni). */
export function computeValuationSignal(ipo, detail = {}) {
  const kpis = detail.kpis || {};
  const pb = num(kpis.pb ?? kpis.postIssuePB);
  const peerPb = num(kpis.peerAvgPB);
  if (pb !== null && peerPb !== null && pb > 0 && peerPb > 0) {
    const diffPct = round2(((pb - peerPb) / peerPb) * 100);
    const label = diffPct <= -5 ? 'Discount to Peers' : diffPct >= 10 ? 'Premium / Stretched' : 'Fairly Priced';
    return { metric: 'P/B', value: pb, peerAvg: peerPb, diffPct, label };
  }
  const pe = num(kpis.pe);
  const peerPes = (detail.peers || []).map((p) => num(p.pe)).filter((v) => v !== null && v > 0).sort((a, b) => a - b);
  if (pe !== null && pe > 0 && peerPes.length) {
    const mid = Math.floor(peerPes.length / 2);
    const median = round2(peerPes.length % 2 ? peerPes[mid] : (peerPes[mid - 1] + peerPes[mid]) / 2);
    if (median > 0) {
      const diffPct = round2(((pe - median) / median) * 100);
      const label = diffPct <= -10 ? 'Discount to Peers' : diffPct >= 25 ? 'Premium / Stretched' : 'Fairly Priced';
      return { metric: 'P/E', value: pe, peerAvg: median, diffPct, label };
    }
  }
  return null;
}

/**
 * 6-factor Decision Desk verdict + Grade (1-5) + Expected ₹/bid + Base/Bear cases
 * (synthesizing djsoni99-ux/decide.js + aman-ipo-gmp-pulse + vikas score).
 */
export function computeDecisionVerdict(ipo, detail = {}, listedRows = []) {
  const px = num(ipo.issuePrice) ?? num(ipo.priceMax) ?? 0;
  const lot = num(ipo.lotSize) ?? 0;
  const sme = ipo.board === 'SME';
  const minLots = ipo.minLots || (sme && px && lot && px * lot * 2 > 200000 && px * lot <= 200000 ? 2 : 1);
  const minShares = lot ? lot * minLots : 0;
  const invested = px && minShares ? Math.round(px * minShares) : num(ipo.minInvestment);

  const gmp = num(ipo.gmp);
  const gmpPct = num(ipo.gmpPct);
  const scenarios = (gmp !== null && lot)
    ? {
        bear: { label: 'Bear (-50%)', gmp: round2(gmp * 0.5), profit: Math.round(gmp * 0.5 * lot) },
        base: { label: 'Base (Live)', gmp: round2(gmp), profit: Math.round(gmp * lot) },
        bull: { label: 'Bull (+50%)', gmp: round2(gmp * 1.5), profit: Math.round(gmp * 1.5 * lot) },
      }
    : null;

  if (ipo.bucket === 'listed') {
    return {
      label: 'LISTED',
      shortLabel: 'Listed',
      tone: 'muted',
      score: null,
      grade: null,
      confidence: 0,
      expectedPerBid: null,
      invested,
      basePct: num(ipo.listingGainPct),
      bearPct: null,
      reasons: [],
      scenarios: null,
    };
  }

  // 6 weighted factors (renormalized over available factors, djsoni style)
  const W = { signal: 30, history: 20, demand: 20, valuation: 15, fundamentals: 10, structure: 5 };
  const factors = {};
  const reasons = [];
  const clamp01 = (x) => Math.max(0, Math.min(1, x));

  // 1. Signal (GMP %)
  if (gmpPct !== null) {
    factors.signal = clamp01(gmpPct / 30);
    if (gmpPct >= 25) reasons.push({ impact: '+', text: `GMP +${round2(gmpPct)}% implies strong listing demand.` });
    else if (gmpPct >= 10) reasons.push({ impact: '+', text: `GMP +${round2(gmpPct)}% provides moderate listing cushion.` });
    else if (gmpPct <= 0) reasons.push({ impact: '-', text: 'No positive grey-market premium quoted.' });
    else reasons.push({ impact: '-', text: `Thin GMP (+${round2(gmpPct)}%) after listing costs & slippage.` });
  }

  // 2. Similar historical IPOs in same segment & GMP band
  if (gmpPct !== null && listedRows.length) {
    const segRows = listedRows.filter((r) => r.board === ipo.board && num(r.listingGainPct) !== null && num(r.gmpPct) !== null);
    const similar = segRows.filter((r) => Math.abs(r.gmpPct - gmpPct) <= 12);
    const pool = similar.length >= 3 ? similar : segRows;
    if (pool.length >= 3) {
      const posRate = pool.filter((r) => r.listingGainPct > 0).length / pool.length;
      const avgGain = pool.reduce((s, r) => s + r.listingGainPct, 0) / pool.length;
      factors.history = clamp01(0.5 * posRate + 0.5 * clamp01((avgGain + 10) / 40));
      reasons.push({
        impact: posRate >= 0.7 ? '+' : posRate < 0.5 ? '-' : '·',
        text: `${Math.round(posRate * 100)}% of ${pool.length} comparable ${ipo.board} IPOs listed positive (avg ${round2(avgGain)}%).`,
      });
    }
  }

  // 3. Demand (QIB / NII / Retail / Total)
  const sub = ipo.subscription || {};
  const qib = num(sub.qib);
  const nii = num(sub.nii);
  const tot = num(sub.total);
  const lg = (x, top) => clamp01(Math.log10(Math.max(0, x) + 1) / Math.log10(top + 1));
  if (tot !== null || qib !== null) {
    let s = qib !== null && !sme ? 0.6 * lg(qib, 50) + 0.4 * lg(nii ?? 0, 50) : 0.5 * lg(tot ?? 0, 100) + 0.5 * lg(nii ?? tot ?? 0, 100);
    if (ipo.bucket === 'open' && !ipo.closingToday) s = 0.5 + (s - 0.5) * 0.5;
    factors.demand = clamp01(s);
    if (qib !== null && qib >= 20) reasons.push({ impact: '+', text: `Institutional (QIB) demand strong at ${qib}×.` });
    else if (qib !== null && qib < 1 && ipo.bucket === 'closed') reasons.push({ impact: '-', text: `QIB undersubscribed (${qib}×).` });
  }

  // 4. Valuation vs peers
  const kpis = detail.kpis || {};
  const pe = num(kpis.pe);
  const peerPes = (detail.peers || []).map((p) => num(p.pe)).filter((v) => v !== null && v > 0).sort((a, b) => a - b);
  if (pe !== null) {
    if (pe <= 0) {
      factors.valuation = 0.15;
      reasons.push({ impact: '-', text: 'Negative earnings (loss-making).' });
    } else if (peerPes.length >= 2) {
      const mid = Math.floor(peerPes.length / 2);
      const med = peerPes.length % 2 ? peerPes[mid] : (peerPes[mid - 1] + peerPes[mid]) / 2;
      const ratio = pe / med;
      factors.valuation = ratio <= 0.85 ? 1 : ratio <= 1.15 ? 0.65 : ratio <= 1.5 ? 0.35 : 0.15;
      if (ratio <= 0.85) reasons.push({ impact: '+', text: `Priced at discount (P/E ${pe}× vs ${round2(med)}× peer median).` });
      else if (ratio > 1.5) reasons.push({ impact: '-', text: `Rich valuation (P/E ${pe}× vs ${round2(med)}× peer median).` });
    } else {
      factors.valuation = pe < 20 ? 0.8 : pe < 40 ? 0.6 : pe < 70 ? 0.35 : 0.15;
    }
  }

  // 5. Fundamentals
  const fin = Array.isArray(detail.financials) ? detail.financials : [];
  if (fin.length >= 2) {
    const sorted = [...fin].sort((a, b) => String(a.period).localeCompare(String(b.period)));
    const prev = sorted[sorted.length - 2];
    const last = sorted[sorted.length - 1];
    const growth = prev.revenue > 0 && last.revenue != null ? (last.revenue / prev.revenue - 1) * 100 : null;
    const margin = last.revenue > 0 && last.pat != null ? (last.pat / last.revenue) * 100 : null;
    const roe = num(kpis.roe ?? kpis.ronw);
    const parts = [
      growth === null ? null : growth >= 20 ? 1 : growth >= 0 ? 0.6 : 0.2,
      margin === null ? null : margin >= 10 ? 1 : margin >= 0 ? 0.5 : 0,
      roe === null ? null : roe >= 15 ? 1 : roe >= 8 ? 0.6 : 0.3,
    ].filter((x) => x !== null);
    if (parts.length) factors.fundamentals = parts.reduce((a, b) => a + b, 0) / parts.length;
  }

  // 6. Structure (fresh vs OFS & size)
  const size = num(ipo.issueSizeCr);
  if (size) {
    const freshShare = detail.freshCr != null ? detail.freshCr / size : detail.ofsCr != null ? 1 - detail.ofsCr / size : null;
    let s = freshShare === null ? 0.5 : freshShare >= 0.5 ? 1 : freshShare >= 0.25 ? 0.6 : 0.3;
    if (sme && size < 25) s = Math.max(0.1, s - 0.2);
    factors.structure = clamp01(s);
    if (freshShare !== null && freshShare < 0.1) reasons.push({ impact: '-', text: 'Pure OFS: proceeds go to existing sellers.' });
  }

  let wSum = 0;
  let sSum = 0;
  for (const [k, w] of Object.entries(W)) {
    if (factors[k] !== undefined) {
      wSum += w;
      sSum += w * factors[k];
    }
  }
  const score = wSum ? Math.round((sSum / wSum) * 100) : null;
  const grade = score !== null ? Math.max(1, Math.min(5, Math.ceil(score / 20))) : null;
  const confidence = Math.round(wSum);

  // Expected net Rs per bid (after ~0.5% MB / 2% SME exit slippage + ₹55 flat brokerage/DP/STT estimate)
  const slip = sme ? 2 : 0.5;
  const basePct = gmpPct !== null ? round2(gmpPct - slip) : null;
  const bearPct = gmpPct !== null ? round2(gmpPct * 0.5 - (sme ? 15 : 8)) : (sme ? -15 : -8);
  const prob = ipo.allotment?.retail?.probability ?? (sme ? 0.08 : 0.25);
  let expectedPerBid = null;
  if (invested && gmpPct !== null) {
    const estExit = invested * (1 + gmpPct / 100) * (1 - slip / 100);
    const fees = 55 + estExit * 0.0011;
    const netIfAllotted = estExit - invested - fees;
    expectedPerBid = Math.round(prob * netIfAllotted);
  }

  let label = 'WAIT';
  let shortLabel = 'Wait';
  let tone = 'muted';
  if (ipo.bucket === 'closed') {
    label = 'CLOSED';
    shortLabel = 'Closed';
  } else if (gmpPct === null || score === null) {
    label = 'WAIT';
    shortLabel = 'Wait';
  } else if (gmpPct <= 3 || score < 42) {
    label = 'SKIP';
    shortLabel = 'Skip';
    tone = 'down';
  } else if (score >= 62 && gmpPct >= 15 && prob < 0.25) {
    label = 'LOTTERY';
    shortLabel = 'Apply · lottery';
    tone = 'warn';
  } else if (score >= 62 && gmpPct >= 12) {
    label = 'APPLY';
    shortLabel = 'Apply';
    tone = 'up';
  } else {
    label = 'CONSIDER';
    shortLabel = 'Consider';
    tone = 'warn';
  }

  return {
    label,
    shortLabel,
    tone,
    score,
    grade,
    confidence,
    expectedPerBid,
    invested,
    basePct,
    bearPct,
    reasons,
    scenarios,
  };
}

