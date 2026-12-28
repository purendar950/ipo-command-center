#!/usr/bin/env node
// Reads already-installed local source repos under ~/ipo-sources/ (or IPO_SOURCES_DIR)
// and merges all datasets into unified data/*.json files.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { mergeAllDatasets } from '../lib/merge.mjs';
import { FILES, readJson, writeJson } from '../lib/store.mjs';

const SOURCES_ROOT = process.env.IPO_SOURCES_DIR || path.join(os.homedir(), 'ipo-sources');

function readSafe(filePath, fallback = null) {
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return fallback;
  }
}

function readDirJson(dirPath) {
  const out = {};
  try {
    for (const f of fs.readdirSync(dirPath)) {
      if (!f.endsWith('.json')) continue;
      const slug = f.replace(/\.json$/, '');
      const val = readSafe(path.join(dirPath, f));
      if (val) out[slug] = val;
    }
  } catch {}
  return out;
}

export function runSyncSources() {
  const vikasDir = path.join(SOURCES_ROOT, 'vikas-ipo-tracker', 'data');
  const palashDir = path.join(SOURCES_ROOT, 'palash-ipo-radar', 'data');
  const hedaDir = path.join(SOURCES_ROOT, 'heda-ipo-tracker', 'data');
  const jigarDir = path.join(SOURCES_ROOT, 'jigar-ipo-app', 'data');
  const djsoniDir = path.join(SOURCES_ROOT, 'djsoni-ipo-gmp-dashboard');
  const amanFile = path.join(SOURCES_ROOT, 'aman-ipo-gmp-pulse', 'public', 'data', 'live-ipos.json');

  const vikas = {
    ipos: readSafe(path.join(vikasDir, 'ipos.json'), {}),
    details: readSafe(path.join(vikasDir, 'details.json'), {}),
    history: readSafe(path.join(vikasDir, 'gmp_history.json'), {}),
  };
  const palash = {
    ipos: readSafe(path.join(palashDir, 'ipos.json'), {}),
    history: readSafe(path.join(palashDir, 'history.json'), {}),
    details: readDirJson(path.join(palashDir, 'details')),
    companies: readDirJson(path.join(palashDir, 'company')),
  };
  const heda = {
    ipos: readSafe(path.join(hedaDir, 'ipos.json'), {}),
    gmp: readSafe(path.join(hedaDir, 'gmp.json'), {}),
    history: readSafe(path.join(hedaDir, 'gmp-history.json'), {}),
    fundamentals: readSafe(path.join(hedaDir, 'fundamentals.json'), {}),
  };
  const jigar = {
    ipos: readSafe(path.join(jigarDir, 'ipos.json'), {}),
    logos: readSafe(path.join(jigarDir, 'logos.json'), {}),
  };
  const djsoni = {
    ipo: readSafe(path.join(djsoniDir, 'ipo.json'), {}),
    insights: readSafe(path.join(djsoniDir, 'insights.json'), {}),
    history: readSafe(path.join(djsoniDir, 'history.json'), {}),
  };
  const amanDoc = readSafe(amanFile, {});
  const aman = { ipos: [...(amanDoc.records || amanDoc.ipos || []), ...(amanDoc.recentListings || [])] };

  const existing = {
    details: readJson(FILES.details, {}),
    history: readJson(FILES.history, {}),
  };

  const merged = mergeAllDatasets({ vikas, palash, heda, jigar, djsoni, aman, existing });
  writeJson(FILES.ipos, merged.iposDoc);
  writeJson(FILES.details, merged.details);
  writeJson(FILES.history, merged.history);

  const archive = readSafe(path.join(djsoniDir, 'archive.json'));
  if (archive) writeJson(FILES.archive, archive);

  const news = readSafe(path.join(jigarDir, 'news.json'));
  if (news) writeJson(FILES.news, news);

  const market = readSafe(path.join(hedaDir, 'market.json'));
  if (market) writeJson(FILES.market, market);

  const corporate = readSafe(path.join(hedaDir, 'corporate.json'));
  if (corporate) writeJson(FILES.corporate, corporate);

  const health = {
    checkedAt: new Date().toISOString(),
    mode: 'sync-sources',
    sources: {
      vikas: { ok: !!(vikas.ipos?.ipos?.length), count: vikas.ipos?.ipos?.length || 0 },
      palash: { ok: !!(palash.ipos?.ipos?.length), count: palash.ipos?.ipos?.length || 0, aiCompanies: Object.keys(palash.companies).length },
      heda: { ok: !!(heda.ipos?.ipos?.length), count: heda.ipos?.ipos?.length || 0 },
      jigar: { ok: !!(jigar.ipos?.ipos?.length), count: jigar.ipos?.ipos?.length || 0, news: news?.items?.length || 0 },
      djsoni: { ok: !!(djsoni.ipo?.ipos?.length), count: djsoni.ipo?.ipos?.length || 0, archive: archive?.records?.length || 0 },
      aman: { ok: !!(aman.ipos?.length), count: aman.ipos?.length || 0 },
    },
  };
  writeJson(FILES.health, health);
  return { count: merged.iposDoc.count, health };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const res = runSyncSources();
  console.log(`[sync-sources] Merged ${res.count} unique IPOs across all installed repos.`);
  console.log(JSON.stringify(res.health.sources, null, 2));
}
