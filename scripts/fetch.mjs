#!/usr/bin/env node
// Live multi-source fetch: pulls InvestorGain GMP, IPOWatch GMP, NSE issues + category bids,
// Groww IPO pipeline, Chittorgarh JSON API, Yahoo Finance listing quotes, and IPO RSS news.

import { mergeAllDatasets } from '../lib/merge.mjs';
import {
  fetchChittorgarhJson,
  fetchGrowwIpos,
  fetchInvestorgain,
  fetchIpoNews,
  fetchIpowatchGmp,
  fetchNseDetail,
  fetchNseIssues,
  fetchYahooListingQuote,
} from '../lib/scrapers.mjs';
import { FILES, readJson, writeJson } from '../lib/store.mjs';

export async function runLiveFetch({ log = console.log } = {}) {
  const startedAt = new Date().toISOString();
  const health = {
    checkedAt: startedAt,
    mode: 'live',
    sources: {},
  };

  const [igRes, iwRes, nseRes, growwRes, cgRes] = await Promise.allSettled([
    fetchInvestorgain(),
    fetchIpowatchGmp(),
    fetchNseIssues(),
    fetchGrowwIpos(),
    fetchChittorgarhJson(),
  ]);

  const investorgain = igRes.status === 'fulfilled' ? igRes.value : [];
  const ipowatch = iwRes.status === 'fulfilled' ? iwRes.value : [];
  const nse = nseRes.status === 'fulfilled' ? nseRes.value : [];
  const groww = growwRes.status === 'fulfilled' ? growwRes.value : [];
  const chittorgarh = cgRes.status === 'fulfilled' ? cgRes.value : [];

  const record = (name, res, arr) => {
    health.sources[name] = res.status === 'fulfilled'
      ? { ok: true, count: arr.length, updatedAt: startedAt }
      : { ok: false, error: res.reason?.message };
  };
  record('investorgain', igRes, investorgain);
  record('ipowatch', iwRes, ipowatch);
  record('nse', nseRes, nse);
  record('groww', growwRes, groww);
  record('chittorgarh', cgRes, chittorgarh);

  log(`[fetch] IG=${investorgain.length} IW=${ipowatch.length} NSE=${nse.length} Groww=${groww.length} CG=${chittorgarh.length}`);

  // Enrich active/recent NSE symbols with category-wise subscription & registrar info
  const today = new Date().toISOString().slice(0, 10);
  const recent = new Date(Date.now() - 10 * 86400000).toISOString().slice(0, 10);
  for (const row of nse) {
    if (!row.symbol || !row.openDate || (row.closeDate && row.closeDate < recent)) continue;
    try {
      const det = await fetchNseDetail(row.symbol, row.series || 'EQ');
      row.subscription = det.subscription;
      if (det.lotSize) row.lotSize = det.lotSize;
      if (det.registrar) row.registrar = det.registrar;
      if (det.issueType) row.issueType = det.issueType;
      if (det.rhpUrl) row.rhpUrl = det.rhpUrl;
    } catch {}
  }

  // Enrich recently listed NSE issues with Yahoo Finance opening + CMP quotes
  const recentListed = nse.filter((r) => r.symbol && r.listingDate && r.listingDate <= today).slice(0, 12);
  for (const row of recentListed) {
    const q = await fetchYahooListingQuote(row.symbol, row.board, row.listingDate);
    if (q) {
      if (q.listingOpen != null) row.listingOpen = q.listingOpen;
      if (q.cmp != null) row.cmp = q.cmp;
      row.isListed = true;
    }
  }

  const prevIposDoc = readJson(FILES.ipos, { ipos: [] });
  const existingDetails = readJson(FILES.details, {});
  const existingHistory = readJson(FILES.history, {});

  const merged = mergeAllDatasets({
    live: { investorgain, ipowatch, nse, groww, chittorgarh },
    existing: {
      ipos: prevIposDoc.ipos || [],
      details: existingDetails,
      history: existingHistory,
    },
  });

  writeJson(FILES.ipos, merged.iposDoc);
  writeJson(FILES.details, merged.details);
  writeJson(FILES.history, merged.history);

  const prevNews = readJson(FILES.news, { items: [] });
  const news = await fetchIpoNews(prevNews.items || []);
  if (news.ok || !prevNews.items?.length) writeJson(FILES.news, news);
  health.sources.news = { ok: news.ok, count: news.items.length, updatedAt: news.updatedAt };

  writeJson(FILES.health, health);
  log(`[fetch] Saved ${merged.iposDoc.count} IPOs, ${news.items.length} news items.`);
  return { count: merged.iposDoc.count, health };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  runLiveFetch().catch((err) => {
    console.error('[fetch] fatal:', err);
    process.exitCode = 1;
  });
}
