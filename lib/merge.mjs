// Merges IPO records, GMP histories, fundamentals, AI company research, logos,
// and post-listing performance from all 4 source repos + live scrapers into
// one canonical, deduplicated dataset.

import {
  applyTimeline,
  computeAllotment,
  computeDecisionVerdict,
  computeGmpAccuracy,
  computeMath,
  computeValuationSignal,
  deriveBucket,
  looseKey,
  nameKey,
  num,
  parseDateAny,
  parsePriceBand,
  round2,
  slugify,
  todayIST,
} from './normalize.mjs';
import { computeListingScore, computeLongTermScore } from './score.mjs';

function cleanUrl(u) {
  if (!u || typeof u !== 'string') return null;
  const s = u.trim();
  return /^https?:\/\//i.test(s) ? s : null;
}

function preferNewerOrDefined(curr, next) {
  if (next === null || next === undefined || next === '') return curr;
  if (curr === null || curr === undefined || curr === '') return next;
  return curr;
}

function mergeSubscription(curr = {}, next = {}) {
  const out = { ...curr };
  for (const k of ['qib', 'nii', 'shni', 'bhni', 'retail', 'employee', 'shareholder', 'total']) {
    const c = num(out[k]);
    const n = num(next[k]);
    if (n !== null && (c === null || n > c)) out[k] = round2(n);
  }
  return out;
}

/** Ensures a canonical record exists in map, matching by symbol, strict key, or loose key. */
function findOrCreate(registry, candidate) {
  const sym = candidate.symbol ? String(candidate.symbol).toUpperCase().trim() : null;
  const strict = nameKey(candidate.name);
  const loose = looseKey(candidate.name);

  let rec =
    (sym && registry.bySymbol.get(sym)) ||
    (strict && registry.byStrict.get(strict)) ||
    (loose && loose.length >= 6 && registry.byLoose.get(loose)) ||
    null;

  if (!rec) {
    const key = strict || slugify(candidate.name) || sym?.toLowerCase();
    if (!key) return null;
    rec = {
      key,
      slug: candidate.slug || slugify(candidate.name) || key,
      name: candidate.name,
      symbol: sym,
      board: candidate.board || 'Mainboard',
      exchange: candidate.exchange || null,
      sector: null,
      industry: null,
      openDate: null,
      closeDate: null,
      allotmentDate: null,
      refundDate: null,
      listingDate: null,
      priceMin: null,
      priceMax: null,
      issuePrice: null,
      lotSize: null,
      issueSizeCr: null,
      issueType: null,
      minInvestment: null,
      gmp: null,
      gmpPct: null,
      gmpCrossCheck: null,
      gmpCrossSource: null,
      gmpUpdatedAt: null,
      gmpLow: null,
      gmpHigh: null,
      subscription: {},
      isListed: false,
      listingPrice: null,
      listingOpen: null,
      listingGainPct: null,
      cmp: null,
      currentGainPct: null,
      registrar: null,
      allotmentUrl: null,
      website: null,
      logoUrl: null,
      rhpUrl: null,
      igUrl: null,
      iwUrl: null,
      cgUrl: null,
      guruUrl: null,
      growwUrl: null,
      leadManagers: null,
      rating: null,
      brokerReviews: null,
      statusHint: null,
      sources: [],
    };
    registry.items.push(rec);
  }

  if (sym && !rec.symbol) rec.symbol = sym;
  if (rec.symbol) registry.bySymbol.set(rec.symbol, rec);
  if (strict) registry.byStrict.set(strict, rec);
  if (loose && loose.length >= 6) registry.byLoose.set(loose, rec);
  return rec;
}

function addSource(rec, src) {
  if (src && !rec.sources.includes(src)) rec.sources.push(src);
}

function applyPatch(rec, patch, src) {
  addSource(rec, src);
  if (patch.name && patch.name.length > (rec.name?.length || 0) && !/\b(ipo|sme)\b/i.test(patch.name)) {
    // Keep cleaner fuller legal name when appropriate
    if (!rec.name) rec.name = patch.name;
  }
  for (const field of [
    'slug', 'exchange', 'sector', 'industry', 'openDate', 'closeDate', 'allotmentDate',
    'refundDate', 'listingDate', 'issueType', 'registrar', 'allotmentUrl', 'website',
    'logoUrl', 'rhpUrl', 'igUrl', 'iwUrl', 'cgUrl', 'guruUrl', 'growwUrl', 'leadManagers', 'statusHint',
  ]) {
    rec[field] = preferNewerOrDefined(rec[field], patch[field]);
  }
  if (patch.board && (!rec.board || patch.board === 'SME')) {
    if (rec.board !== 'SME' && patch.board === 'SME' && !rec.exchange?.includes('NSE')) rec.board = 'SME';
    else if (!rec.board) rec.board = patch.board;
  }
  for (const nf of ['priceMin', 'priceMax', 'issuePrice', 'lotSize', 'issueSizeCr', 'minInvestment', 'rating']) {
    const val = num(patch[nf]);
    if (val !== null && val > 0 && (rec[nf] === null || rec[nf] === undefined)) rec[nf] = val;
  }
  if (patch.brokerReviews && !rec.brokerReviews) rec.brokerReviews = patch.brokerReviews;
  if (patch.subscription) rec.subscription = mergeSubscription(rec.subscription, patch.subscription);
  if (patch.isListed) rec.isListed = true;

  for (const pf of ['listingPrice', 'listingOpen', 'cmp']) {
    const val = num(patch[pf]);
    if (val !== null && val > 0 && rec[pf] === null) rec[pf] = round2(val);
  }
  for (const gf of ['listingGainPct', 'currentGainPct']) {
    const val = num(patch[gf]);
    if (val !== null && rec[gf] === null) rec[gf] = round2(val);
  }

  // GMP update: prefer newer timestamp or primary InvestorGain quote; store IPOWatch/Heda as cross-check
  const patchGmp = num(patch.gmp);
  const patchGmpPct = num(patch.gmpPct);
  if (patchGmp !== null) {
    if ((src === 'ipowatch' || src === 'heda-tracker') && rec.gmp !== null && (rec.sources.includes('investorgain') || rec.sources.includes('vikas-tracker'))) {
      if (rec.gmpCrossCheck === null) {
        rec.gmpCrossCheck = round2(patchGmp);
        rec.gmpCrossSource = 'ipowatch';
      }
    } else {
      const currTs = rec.gmpUpdatedAt ? Date.parse(rec.gmpUpdatedAt) : 0;
      const nextTs = patch.gmpUpdatedAt ? Date.parse(patch.gmpUpdatedAt) : 0;
      if (rec.gmp === null || (nextTs && nextTs > currTs)) {
        rec.gmp = round2(patchGmp);
        if (patchGmpPct !== null) rec.gmpPct = round2(patchGmpPct);
        if (patch.gmpUpdatedAt) rec.gmpUpdatedAt = patch.gmpUpdatedAt;
      }
    }
  }
  if (num(patch.gmpCrossCheck) !== null && rec.gmpCrossCheck === null) {
    rec.gmpCrossCheck = round2(num(patch.gmpCrossCheck));
    rec.gmpCrossSource = patch.gmpCrossSource || 'ipowatch';
  }
  if (num(patch.gmpLow) !== null && rec.gmpLow === null) rec.gmpLow = round2(num(patch.gmpLow));
  if (num(patch.gmpHigh) !== null && rec.gmpHigh === null) rec.gmpHigh = round2(num(patch.gmpHigh));
}

function normalizeFinancialRows(rawFin) {
  if (!rawFin) return [];
  if (Array.isArray(rawFin)) {
    return rawFin.map((r) => ({
      period: r.period || r.label,
      revenue: num(r.revenue),
      expense: num(r.expense),
      pat: num(r.pat),
      assets: num(r.assets ?? r.total_assets),
      netWorth: num(r.netWorth ?? r.net_worth),
      debt: num(r.debt ?? r.total_debt),
    })).filter((r) => r.period);
  }
  if (rawFin.periods && rawFin.rows) {
    const findRow = (re) => {
      const k = Object.keys(rawFin.rows).find((x) => re.test(x));
      return k ? rawFin.rows[k] : [];
    };
    const rev = findRow(/Total Income|Revenue/i);
    const pat = findRow(/Profit After Tax|^PAT/i);
    const assets = findRow(/Assets/i);
    const nw = findRow(/Net Worth/i);
    return rawFin.periods.map((p, i) => ({
      period: p,
      revenue: num(rev[i]),
      expense: null,
      pat: num(pat[i]),
      assets: num(assets[i]),
      netWorth: num(nw[i]),
      debt: null,
    }));
  }
  return [];
}

function normalizeKpis(rawKpis = {}) {
  const out = {};
  for (const [k, v] of Object.entries(rawKpis || {})) {
    const val = num(v);
    if (val === null) continue;
    if (/^roe$/i.test(k)) out.roe = val;
    else if (/^roce$/i.test(k)) out.roce = val;
    else if (/^ronw$/i.test(k)) out.ronw = val;
    else if (/ebitda\s*margin/i.test(k) || k === 'ebitdaMargin') out.ebitdaMargin = val;
    else if (/pat\s*margin/i.test(k) || k === 'patMargin') out.patMargin = val;
    else if (/debt\s*\/?\s*equity/i.test(k) || k === 'debtEquity') out.debtEquity = val;
    else if (/^eps$/i.test(k)) out.eps = val;
    else if (/^p\/?e$/i.test(k) || k === 'pe') out.pe = val;
  }
  return out;
}

function ensureDetail(detailsMap, key) {
  return (detailsMap[key] ||= {
    about: null,
    financials: [],
    kpis: {},
    peers: [],
    anchors: null,
    shareholding: null,
    reservations: [],
    objects: [],
    lockIn: null,
    freshCr: null,
    ofsCr: null,
    aiResearch: null,
    brokerViews: null,
    listingOhlc: null,
  });
}

function addHistoryPoint(historyMap, key, pt) {
  if (!key || !pt || num(pt.gmp) === null) return;
  const arr = (historyMap[key] ||= []);
  const t = pt.t || (pt.date ? `${pt.date}T12:00:00.000Z` : null);
  if (!t) return;
  const isoDay = t.slice(0, 10);
  const existing = arr.find((x) => x.t.slice(0, 10) === isoDay && x.source === pt.source);
  if (existing) {
    existing.gmp = num(pt.gmp);
    if (num(pt.pct) !== null) existing.pct = round2(num(pt.pct));
    if (num(pt.iwGmp) !== null) existing.iwGmp = round2(num(pt.iwGmp));
    return;
  }
  arr.push({
    t,
    gmp: round2(num(pt.gmp)),
    pct: num(pt.pct) !== null ? round2(num(pt.pct)) : null,
    iwGmp: num(pt.iwGmp) !== null ? round2(num(pt.iwGmp)) : null,
    source: pt.source || 'snapshot',
  });
}

/**
 * Combines all available feeds (live + local installed repos) into unified artifacts.
 */
export function mergeAllDatasets({
  vikas = {},
  palash = {},
  heda = {},
  jigar = {},
  djsoni = {},
  aman = {},
  live = {},
  existing = {},
} = {}) {
  const registry = {
    items: [],
    bySymbol: new Map(),
    byStrict: new Map(),
    byLoose: new Map(),
  };
  const detailsMap = structuredClone(existing.details || {});
  const historyMap = {};

  // Seed existing unified history first
  for (const [k, pts] of Object.entries(existing.history || {})) {
    for (const p of pts || []) addHistoryPoint(historyMap, k, p);
  }

  // Seed existing unified IPO records so live partial updates never drop prior enrichment
  for (const prev of existing.ipos || []) {
    const rec = findOrCreate(registry, prev);
    if (!rec) continue;
    applyPatch(rec, prev, prev.sources?.[0] || 'snapshot');
    for (const s of prev.sources || []) addSource(rec, s);
  }

  // Logo lookup from jigar logos.json (website -> logoUrl)
  const logoBySite = new Map();
  for (const [site, info] of Object.entries(jigar.logos || {})) {
    const u = cleanUrl(info?.logoUrl || info?.iconUrl);
    if (u) logoBySite.set(site.replace(/\/+$/, '').toLowerCase(), u);
  }

  // 1. Live scraped rows (highest priority for fresh GMP & live dates)
  for (const row of live.investorgain || []) {
    const rec = findOrCreate(registry, row);
    if (!rec) continue;
    applyPatch(rec, { ...row, subscription: row.subTotal != null ? { total: row.subTotal } : undefined, gmpUpdatedAt: new Date().toISOString() }, 'investorgain');
    if (row.gmp != null) {
      addHistoryPoint(historyMap, rec.key, { t: new Date().toISOString(), gmp: row.gmp, pct: row.gmpPct, source: 'investorgain' });
    }
  }

  for (const row of live.nse || []) {
    const rec = findOrCreate(registry, row);
    if (!rec) continue;
    const sub = row.subscription
      ? { ...row.subscription, ...(row.subTotal != null ? { total: row.subTotal } : {}) }
      : (row.subTotal != null ? { total: row.subTotal } : undefined);
    applyPatch(rec, { ...row, subscription: sub }, 'nse');
  }

  for (const row of live.ipowatch || []) {
    const rec = findOrCreate(registry, row);
    if (!rec) continue;
    applyPatch(rec, { ...row, gmpUpdatedAt: new Date().toISOString() }, 'ipowatch');
  }

  for (const row of live.groww || []) {
    const rec = findOrCreate(registry, row);
    if (!rec) continue;
    applyPatch(rec, { ...row, subscription: row.subTotal != null ? { total: row.subTotal } : undefined }, 'groww');
  }

  for (const row of live.chittorgarh || []) {
    const rec = findOrCreate(registry, row);
    if (!rec) continue;
    applyPatch(rec, row, 'chittorgarh');
    if (row.freshCr != null || row.ofsCr != null) {
      const d = ensureDetail(detailsMap, rec.key);
      if (row.freshCr != null && d.freshCr === null) d.freshCr = row.freshCr;
      if (row.ofsCr != null && d.ofsCr === null) d.ofsCr = row.ofsCr;
    }
  }

  // 2. Vikas repo (InvestorGain + IPOWatch + Chittorgarh live fetch)
  for (const row of vikas.ipos?.ipos || []) {
    const rec = findOrCreate(registry, { name: row.name, symbol: row.nseSymbol, board: row.segment === 'sme' ? 'SME' : 'Mainboard' });
    if (!rec) continue;
    applyPatch(rec, {
      slug: row.id,
      symbol: row.nseSymbol,
      board: row.segment === 'sme' ? 'SME' : 'Mainboard',
      exchange: row.exchange,
      openDate: row.open,
      closeDate: row.close,
      allotmentDate: row.allotment,
      listingDate: row.listing,
      priceMin: row.priceLow,
      priceMax: row.priceHigh,
      lotSize: row.lot,
      issueSizeCr: row.sizeCr,
      gmp: row.gmp,
      gmpPct: row.gmpPct,
      gmpCrossCheck: row.iwGmp,
      gmpCrossSource: row.iwGmp != null ? 'ipowatch' : null,
      gmpLow: row.gmpLow,
      gmpHigh: row.gmpHigh,
      gmpUpdatedAt: vikas.ipos?.fetchedAt,
      subscription: { ...(row.subCat || {}), total: row.subNse ?? row.sub ?? row.subCat?.total },
      isListed: row.status === 'listed',
      listingPrice: row.listingPrice,
      listingGainPct: row.listingGainPct,
      igUrl: row.igUrl,
      iwUrl: row.iwUrl,
      cgUrl: row.cgUrl,
      rating: row.rating,
      brokerReviews: row.brokerReviews,
      statusHint: row.status,
    }, 'vikas-tracker');

    const hist = vikas.history?.[row.id] || [];
    for (const pt of hist) {
      addHistoryPoint(historyMap, rec.key, { t: pt.t, gmp: pt.gmp, pct: pt.pct, iwGmp: pt.iwGmp, source: 'vikas-snapshot' });
    }
  }

  for (const [slug, det] of Object.entries(vikas.details || {})) {
    const rec = registry.items.find((r) => r.slug === slug || r.key === nameKey(slug.replace(/-/g, ' ')));
    const key = rec ? rec.key : nameKey(slug);
    const d = ensureDetail(detailsMap, key);
    const vd = det?.data || {};
    if (vd.financials && !d.financials.length) d.financials = normalizeFinancialRows(vd.financials);
    if (vd.kpis) d.kpis = { ...normalizeKpis(vd.kpis), ...d.kpis };
    if (Array.isArray(vd.peers) && vd.peers.length && !d.peers.length) d.peers = vd.peers;
    if (vd.anchors && !d.anchors) d.anchors = vd.anchors;
    if (vd.shareholding && !d.shareholding) d.shareholding = vd.shareholding;
    if (Array.isArray(vd.reservation) && vd.reservation.length && !d.reservations.length) d.reservations = vd.reservation;
    if (vd.summary?.freshCr != null && d.freshCr === null) d.freshCr = vd.summary.freshCr;
    if (vd.summary?.ofsCr != null && d.ofsCr === null) d.ofsCr = vd.summary.ofsCr;
    if (det?.cg?.ohlc && !d.listingOhlc) d.listingOhlc = det.cg.ohlc;
    if (det?.cg?.brokerViews && !d.brokerViews) d.brokerViews = det.cg.brokerViews;
    const gmpPts = Array.isArray(det?.gmpPage) ? det.gmpPage : det?.gmpPage?.points || [];
    for (const pt of gmpPts) {
      addHistoryPoint(historyMap, key, { t: pt.t, gmp: pt.gmp, pct: pt.pct, source: 'ipowatch-page' });
    }
  }

  // 3. Palash repo (IPO Guru + AI company health checks + 3yr financials)
  for (const row of palash.ipos?.ipos || []) {
    const rec = findOrCreate(registry, {
      name: row.display_name || row.name,
      slug: row.slug,
      board: row.type === 'SME' ? 'SME' : 'Mainboard',
    });
    if (!rec) continue;
    const band = parsePriceBand(row.price_band);
    applyPatch(rec, {
      slug: row.slug,
      sector: row.sector,
      industry: row.industry,
      board: row.type === 'SME' ? 'SME' : 'Mainboard',
      openDate: row.open_date,
      closeDate: row.close_date,
      allotmentDate: row.allotment_date,
      listingDate: row.listing_date,
      priceMin: row.price_min ?? band.min,
      priceMax: row.price_max ?? band.max,
      issuePrice: row.issue_price,
      lotSize: row.lot_size,
      minInvestment: row.min_investment,
      issueSizeCr: row.issue_size,
      gmp: row.gmp?.price,
      gmpPct: row.gmp?.percentage,
      gmpUpdatedAt: row.gmp?.updated_at,
      subscription: { total: row.subscription_total },
      isListed: !!row.is_listed,
      listingPrice: row.listing_price,
      listingGainPct: row.listing_gain_percent,
      cmp: row.cmp,
      currentGainPct: row.current_gain_percent,
      logoUrl: cleanUrl(row.logo),
      guruUrl: cleanUrl(row.web_url),
      statusHint: row.status,
    }, 'palash-radar');

    for (const pt of palash.history?.[row.slug] || []) {
      addHistoryPoint(historyMap, rec.key, { t: pt.t, gmp: pt.gmp, pct: pt.pct, source: 'palash-radar' });
    }

    const pDet = palash.details?.[row.slug]?.data;
    if (pDet) {
      if (pDet.subscription_summary) {
        rec.subscription = mergeSubscription(rec.subscription, pDet.subscription_summary);
      }
      const d = ensureDetail(detailsMap, rec.key);
      if (pDet.company?.financials && !d.financials.length) {
        d.financials = normalizeFinancialRows(pDet.company.financials);
      }
      if (pDet.company?.ratios && !Object.keys(d.kpis).length) {
        d.kpis = normalizeKpis(pDet.company.ratios);
      }
      if (pDet.company?.about && !d.about) d.about = pDet.company.about;
    }

    const ai = palash.companies?.[row.slug];
    if (ai?.data) {
      const d = ensureDetail(detailsMap, rec.key);
      d.aiResearch = {
        provider: ai.provider || 'AI',
        model: ai.model || null,
        fetchedAt: ai.fetched_at || null,
        about: ai.data.about || null,
        business: ai.data.business || [],
        founded: ai.data.founded || null,
        location: ai.data.location || null,
        promoters: ai.data.promoters || null,
        promoterPre: ai.data.promoter_holding_pre ?? null,
        promoterPost: ai.data.promoter_holding_post ?? null,
        projects: ai.data.projects || [],
        objects: ai.data.objects || [],
        strengths: ai.data.strengths || [],
        risks: ai.data.risks || [],
        headline: ai.data.headline || null,
        verdict: ai.data.verdict || null,
        sources: ai.data.sources || [],
      };
      if (ai.data.issue?.fresh_cr != null && d.freshCr === null) d.freshCr = num(ai.data.issue.fresh_cr);
      if (ai.data.issue?.ofs_cr != null && d.ofsCr === null) d.ofsCr = num(ai.data.issue.ofs_cr);
      if (Array.isArray(ai.data.financials?.periods) && !d.financials.length) {
        d.financials = normalizeFinancialRows(ai.data.financials.periods);
      }
    }
  }

  // Also attach any remaining AI company files whose slug didn't appear in palash ipos.json
  for (const [slug, ai] of Object.entries(palash.companies || {})) {
    const key = nameKey(slug.replace(/-sme-ipo$|-ipo$/i, '').replace(/-/g, ' '));
    const d = ensureDetail(detailsMap, key);
    if (!d.aiResearch && ai?.data) {
      d.aiResearch = {
        provider: ai.provider || 'AI',
        model: ai.model || null,
        fetchedAt: ai.fetched_at || null,
        about: ai.data.about || null,
        business: ai.data.business || [],
        founded: ai.data.founded || null,
        location: ai.data.location || null,
        promoters: ai.data.promoters || null,
        projects: ai.data.projects || [],
        objects: ai.data.objects || [],
        strengths: ai.data.strengths || [],
        risks: ai.data.risks || [],
        headline: ai.data.headline || null,
        verdict: ai.data.verdict || null,
        sources: ai.data.sources || [],
      };
    }
  }

  // 4. Heda repo (NSE + IPOWatch + post-listing quotes + fundamentals + GMP history)
  const hedaGmpByKey = new Map((heda.gmp?.gmp || []).map((g) => [nameKey(g.name), g]));
  for (const row of heda.ipos?.ipos || []) {
    const rec = findOrCreate(registry, {
      name: row.company,
      symbol: row.symbol,
      board: row.board === 'SME' ? 'SME' : 'Mainboard',
    });
    if (!rec) continue;
    const band = parsePriceBand(row.priceBand);
    const cats = {};
    for (const c of row.categories || []) {
      if (c.key && num(c.times) !== null) cats[c.key] = num(c.times);
    }
    if (num(row.subscription) !== null) cats.total = num(row.subscription);
    const g = hedaGmpByKey.get(nameKey(row.company));

    applyPatch(rec, {
      symbol: row.symbol,
      board: row.board === 'SME' ? 'SME' : 'Mainboard',
      openDate: row.start,
      closeDate: row.end,
      allotmentDate: row.allotmentDate,
      listingDate: row.listingDate,
      priceMin: band.min,
      priceMax: band.max,
      issuePrice: row.listing?.issuePrice,
      lotSize: row.info?.lotSize,
      issueSizeCr: num(row.issueSize),
      issueType: row.info?.issueType,
      registrar: row.info?.registrar,
      rhpUrl: row.info?.rhpUrl,
      iwUrl: row.sourceUrl,
      subscription: cats,
      gmp: g?.gmp,
      gmpPct: g?.estGainPct,
      gmpUpdatedAt: g ? heda.gmp?.fetchedAt : null,
      isListed: !!(row.listing?.cmp || row.listing?.listingClose || row.listing?.listingOpen),
      listingPrice: row.listing?.listingClose ?? row.listing?.listPrice,
      listingOpen: row.listing?.listingOpen,
      cmp: row.listing?.cmp,
      statusHint: row.statusHint,
    }, 'heda-tracker');
  }

  for (const [hKey, fund] of Object.entries(heda.fundamentals || {})) {
    const d = ensureDetail(detailsMap, hKey);
    if (fund.about && !d.about) d.about = fund.about;
    if (Array.isArray(fund.financials) && fund.financials.length && !d.financials.length) {
      d.financials = normalizeFinancialRows(fund.financials);
    }
    if (fund.kpis) d.kpis = { ...normalizeKpis(fund.kpis), ...d.kpis };
    if (Array.isArray(fund.peers) && fund.peers.length && !d.peers.length) d.peers = fund.peers;
    if (Array.isArray(fund.objects) && fund.objects.length && !d.objects.length) d.objects = fund.objects;
    if (Array.isArray(fund.reservations) && fund.reservations.length && !d.reservations.length) d.reservations = fund.reservations;
    if (fund.lockIn && !d.lockIn) d.lockIn = fund.lockIn;
    if (Array.isArray(fund.shareholding) && fund.shareholding.length && !d.shareholding) {
      const prom = fund.shareholding.find((s) => /promoter/i.test(s.who || ''));
      if (prom) d.shareholding = { prePromoterPct: prom.prePct, postPromoterPct: prom.postPct };
    }
  }

  for (const [hKey, entry] of Object.entries(heda.history || {})) {
    const pts = Array.isArray(entry) ? entry : entry?.points || [];
    for (const pt of pts) {
      addHistoryPoint(historyMap, hKey, { t: pt.t || pt.date, gmp: pt.gmp, pct: pt.pct, source: 'heda-history' });
    }
  }

  // 5. Jigar repo (NSE + InvestorGain + websites + logos + registrar)
  for (const row of jigar.ipos?.ipos || []) {
    const rec = findOrCreate(registry, {
      name: row.name,
      symbol: row.symbol,
      board: row.category === 'SME' ? 'SME' : 'Mainboard',
    });
    if (!rec) continue;
    const siteKey = row.website ? row.website.replace(/\/+$/, '').toLowerCase() : null;
    applyPatch(rec, {
      symbol: row.symbol,
      board: row.category === 'SME' ? 'SME' : 'Mainboard',
      exchange: row.exchange,
      openDate: row.openDate,
      closeDate: row.closeDate,
      allotmentDate: row.allotmentDate,
      refundDate: row.refundDate,
      listingDate: row.listingDate,
      priceMin: row.priceBandMin,
      priceMax: row.priceBandMax,
      lotSize: row.lotSize,
      issueSizeCr: row.issueSizeCr,
      issueType: row.issueType,
      subscription: row.subscription,
      gmp: row.gmp?.value,
      gmpUpdatedAt: row.gmp?.updatedAt,
      registrar: row.registrar,
      allotmentUrl: row.allotmentUrl,
      website: cleanUrl(row.website),
      logoUrl: cleanUrl(row.logoUrl || row.iconUrl) || (siteKey ? logoBySite.get(siteKey) : null),
      listingPrice: row.listingPrice,
      isListed: row.listingPrice != null,
    }, 'jigar-app');

    for (const pt of row.gmp?.history || []) {
      addHistoryPoint(historyMap, rec.key, { date: pt.date, gmp: pt.value, source: 'jigar-gmp' });
    }
  }

  // 6. Djsoni repo (InvestorGain + Chittorgarh JSON + rich insights/anchor/precedents)
  const djInsights = djsoni.insights?.ipos || {};
  for (const row of djsoni.ipo?.ipos || []) {
    const rec = findOrCreate(registry, {
      name: row.name,
      board: row.segment === 'SME' ? 'SME' : 'Mainboard',
    });
    if (!rec) continue;
    const gmpCalc = row.gmp > 0 ? row.gmp : (row.gmp_pct && row.price ? round2((row.gmp_pct * row.price) / 100) : null);
    applyPatch(rec, {
      board: row.segment === 'SME' ? 'SME' : 'Mainboard',
      exchange: row.exchange || row.venue,
      openDate: row.open,
      closeDate: row.close,
      allotmentDate: row.allotment,
      listingDate: row.listing,
      priceMin: row.price_low,
      priceMax: row.price_high ?? row.price,
      lotSize: row.lot,
      issueSizeCr: row.issue_size_cr,
      issueType: row.pricing,
      subscription: row.subscription_x != null ? { total: row.subscription_x } : undefined,
      gmp: gmpCalc,
      gmpPct: row.gmp_pct,
      igUrl: cleanUrl(row.ig_url),
      cgUrl: cleanUrl(row.ch_url),
      leadManagers: row.lead_manager,
      rating: row.rating,
      listingPrice: row.listing_price,
      listingGainPct: row.listing_gain_pct,
      isListed: row.listing_price != null,
      statusHint: row.status,
    }, 'djsoni-desk');

    const ins = row.ch_id ? djInsights[String(row.ch_id)] : null;
    if (ins) {
      const d = ensureDetail(detailsMap, rec.key);
      if (ins.sub) rec.subscription = mergeSubscription(rec.subscription, ins.sub);
      if (ins.fresh_cr != null && d.freshCr === null) d.freshCr = num(ins.fresh_cr);
      if (ins.ofs_cr != null && d.ofsCr === null) d.ofsCr = num(ins.ofs_cr);
      if (ins.kpi_fy || ins.kpi) {
        const ksrc = ins.kpi_fy || ins.kpi;
        d.kpis = { ...normalizeKpis(ksrc), ...d.kpis };
        if (num(ksrc['P/B (x)']) !== null && d.kpis.pb == null) d.kpis.pb = num(ksrc['P/B (x)']);
        if (ins.pe_post > 0 && d.kpis.pe == null) d.kpis.pe = round2(ins.pe_post);
      }
      if (ins.anchor_book && !d.anchors) {
        d.anchors = {
          count: ins.anchor_book.n,
          mfPct: ins.anchor_book.mf_pct,
          insurancePct: ins.anchor_book.insurance_pct,
          foreignPct: ins.anchor_book.foreign_pct,
          top: (ins.anchor_book.top || []).map((t) => ({ name: t.name, pct: t.pct })),
        };
      }
      if (ins.reviews && !d.brokerViews) d.brokerViews = ins.reviews;
      if (Array.isArray(ins.precedents) && ins.precedents.length && !d.peers.length) {
        d.peers = ins.precedents.map((p) => ({ name: p.name, pe: p.pe, listingGainPct: p.listing_gain_pct }));
      }
    }
  }

  for (const [key, pts] of Object.entries(djsoni.history || {})) {
    if (!Array.isArray(pts)) continue;
    for (const pt of pts) {
      addHistoryPoint(historyMap, nameKey(key), { t: pt.t || pt.ts, gmp: pt.gmp, pct: pt.pct, source: 'djsoni-history' });
    }
  }

  // 7. Aman repo (ipo-gmp-pulse: P/B peer valuation multiples + ROE)
  for (const row of aman.ipos || []) {
    const rec = findOrCreate(registry, {
      name: row.name,
      board: row.category === 'SME' ? 'SME' : 'Mainboard',
    });
    if (!rec) continue;
    applyPatch(rec, {
      board: row.category === 'SME' ? 'SME' : 'Mainboard',
      priceMax: row.issuePrice,
      lotSize: row.lotSize,
      issueSizeCr: row.issueSizeCr,
      openDate: row.openDate,
      closeDate: row.closeDate,
      allotmentDate: row.allotmentDate,
      listingDate: row.listingDate,
      gmp: row.currentGmp,
      subscription: row.subscriptionX != null ? { total: row.subscriptionX } : undefined,
      statusHint: row.status ? String(row.status).toLowerCase() : null,
    }, 'aman-pulse');

    if (row.valuation) {
      const d = ensureDetail(detailsMap, rec.key);
      if (num(row.valuation.postIssuePB) !== null) d.kpis.pb = num(row.valuation.postIssuePB);
      if (num(row.valuation.peerAvgPB) !== null) d.kpis.peerAvgPB = num(row.valuation.peerAvgPB);
      if (num(row.valuation.roePct) !== null && d.kpis.roe == null) d.kpis.roe = num(row.valuation.roePct);
      if (num(row.valuation.peRatio) !== null && d.kpis.pe == null) d.kpis.pe = num(row.valuation.peRatio);
    }
  }

  // Finalize derived metrics, timelines, allotment odds, and rule-based scores
  const today = todayIST();
  for (const arr of Object.values(historyMap)) {
    arr.sort((a, b) => a.t.localeCompare(b.t));
  }

  const enriched = registry.items.map((ipo) => {
    applyTimeline(ipo);
    ipo.bucket = deriveBucket(ipo, today);
    const math = computeMath(ipo);
    ipo.issuePrice = math.issuePrice;
    ipo.minInvestment = math.minInvestment;
    ipo.gmpPct = math.gmpPct;
    ipo.estListing = math.estListing;
    ipo.profitPerLotGmp = math.profitPerLotGmp;
    ipo.minProfitGmp = math.minProfitGmp;
    ipo.listingGainPct = math.listGainPct;
    ipo.profitAtListing = math.profitAtListing;
    ipo.currentGainPct = math.currentGainPct;
    ipo.profitNow = math.profitNow;
    ipo.minLots = math.minLots;
    ipo.minShares = math.minShares;

    ipo.allotment = computeAllotment(ipo);
    const det = detailsMap[ipo.key] || {};
    ipo.listingScore = computeListingScore(ipo, historyMap[ipo.key] || []);
    ipo.longTermScore = computeLongTermScore(ipo, det);
    ipo.valuationSignal = computeValuationSignal(ipo, det);
    ipo.closingToday = ipo.bucket === 'open' && ipo.closeDate === today;
    ipo.hasDetail = !!(det.financials?.length || Object.keys(det.kpis || {}).length || det.aiResearch);
    ipo.hasAiResearch = !!det.aiResearch;
    return ipo;
  });

  const listedRows = enriched.filter((i) => i.bucket === 'listed');
  for (const ipo of enriched) {
    ipo.decision = computeDecisionVerdict(ipo, detailsMap[ipo.key] || {}, listedRows);
  }

  // Sort: open first (highest GMP%), upcoming (soonest open), closed (soonest listing), listed (most recent)
  const rank = { open: 0, upcoming: 1, closed: 2, listed: 3 };
  enriched.sort((a, b) => {
    const r = (rank[a.bucket] ?? 9) - (rank[b.bucket] ?? 9);
    if (r !== 0) return r;
    if (a.bucket === 'open') return (b.gmpPct ?? -999) - (a.gmpPct ?? -999);
    if (a.bucket === 'upcoming') return (a.openDate || '9999').localeCompare(b.openDate || '9999');
    return (b.listingDate || b.closeDate || '').localeCompare(a.listingDate || a.closeDate || '');
  });

  const accuracy = computeGmpAccuracy(enriched, historyMap);

  return {
    iposDoc: {
      updatedAt: new Date().toISOString(),
      count: enriched.length,
      accuracy,
      ipos: enriched,
    },
    details: detailsMap,
    history: historyMap,
  };
}
