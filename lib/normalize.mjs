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

/** Decision Desk verdict + Bear / Base / Bull per-lot scenarios (djsoni + aman). */
export function computeDecisionVerdict(ipo) {
  if (ipo.bucket === 'listed') return { label: 'LISTED', tone: 'muted', scenarios: null };
  if (ipo.bucket === 'closed') return { label: 'CLOSED', tone: 'muted', scenarios: null };

  const gmpPct = num(ipo.gmpPct);
  const gmp = num(ipo.gmp);
  const lot = num(ipo.lotSize);
  const ls = ipo.listingScore?.score;
  const retailProb = ipo.allotment?.retail?.probability;

  const scenarios = (gmp !== null && lot)
    ? {
        bear: { label: 'Bear (-50%)', gmp: round2(gmp * 0.5), profit: Math.round(gmp * 0.5 * lot) },
        base: { label: 'Base (Live)', gmp: round2(gmp), profit: Math.round(gmp * lot) },
        bull: { label: 'Bull (+50%)', gmp: round2(gmp * 1.5), profit: Math.round(gmp * 1.5 * lot) },
      }
    : null;

  if (gmpPct === null) return { label: 'WAIT', tone: 'muted', scenarios };
  if (gmpPct <= 3 || (ls !== null && ls < 45)) return { label: 'SKIP', tone: 'down', scenarios };
  if ((gmpPct >= 20 || (ls !== null && ls >= 70)) && retailProb !== null && retailProb < 0.2) {
    return { label: 'LOTTERY', tone: 'warn', scenarios };
  }
  if (gmpPct >= 15 && (ls === null || ls >= 60)) return { label: 'APPLY', tone: 'up', scenarios };
  return { label: 'CONSIDER', tone: 'warn', scenarios };
}

