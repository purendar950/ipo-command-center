// Live multi-source scrapers synthesized from all 4 IPO repositories:
// 1. InvestorGain live GMP table + embedded Next.js payload (vikas + jigar + palash)
// 2. IPOWatch live GMP table / embedded initialIpos (vikas + heda)
// 3. NSE India public IPO endpoints + category-wise bids + issue terms (heda + jigar)
// 4. Yahoo Finance chart endpoint for listing-day open & CMP (jigar + heda)
// 5. Public RSS feeds (Mint, Business Standard, Economic Times) for IPO news (jigar)

import dns from 'node:dns';
import https from 'node:https';
import zlib from 'node:zlib';
import { num, parseDateAny, parsePriceBand, round2 } from './normalize.mjs';

dns.setDefaultResultOrder('ipv4first');

const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const NAMED = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', rsquo: "'", lsquo: "'", ndash: '-', mdash: '-', hellip: '...' };

export function decodeEntities(s) {
  return String(s ?? '')
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
    .replace(/&([a-z]+);/gi, (m, n) => NAMED[n.toLowerCase()] ?? m)
    .replace(/\u00a0/g, ' ');
}

export function stripHtml(html) {
  return decodeEntities(
    String(html ?? '')
      .replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/gi, ' ')
      .replace(/<br\s*\/?>/gi, ' ')
      .replace(/<[^>]+>/g, ' '),
  )
    .replace(/\s+/g, ' ')
    .trim();
}

export function decodeCfEmail(hex) {
  if (!hex || hex.length < 4) return '';
  const key = parseInt(hex.slice(0, 2), 16);
  let out = '';
  for (let i = 2; i < hex.length; i += 2) out += String.fromCharCode(parseInt(hex.slice(i, i + 2), 16) ^ key);
  return out;
}

function nextFlight(html) {
  let out = '';
  for (const m of String(html).matchAll(/self\.__next_f\.push\(\[1,("(?:[^"\\]|\\.)*")\]\)/g)) {
    try { out += JSON.parse(m[1]); } catch {}
  }
  return out;
}

function jsonArrayAfter(s, key) {
  const start = s.indexOf(`"${key}":[`);
  if (start < 0) return null;
  const from = start + key.length + 3;
  let depth = 0;
  let inStr = false;
  for (let i = from; i < s.length; i++) {
    const c = s[i];
    if (inStr) {
      if (c === '\\') i++;
      else if (c === '"') inStr = false;
    } else if (c === '"') inStr = true;
    else if (c === '[' || c === '{') depth++;
    else if (c === ']' || c === '}') {
      depth--;
      if (depth === 0) {
        try { return JSON.parse(s.slice(from, i + 1)); } catch { return null; }
      }
    }
  }
  return null;
}

function flatObjectsWith(s, key) {
  const out = [];
  for (const m of s.matchAll(/\{[^{}[\]]*\}/g)) {
    if (!m[0].includes(`"${key}":`)) continue;
    try { out.push(JSON.parse(m[0])); } catch {}
  }
  return out;
}

async function fetchWithTimeout(url, opts = {}, timeoutMs = 18000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...opts, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

async function fetchText(url, headers = {}, attempts = 2) {
  let lastErr;
  for (let i = 0; i < attempts; i++) {
    try {
      const res = await fetchWithTimeout(url, {
        headers: { 'User-Agent': UA, 'Accept-Language': 'en-IN,en;q=0.9', ...headers },
      });
      if (!res.ok) {
        const err = new Error(`HTTP ${res.status}`);
        err.status = res.status;
        throw err;
      }
      return await res.text();
    } catch (err) {
      lastErr = err;
      if (err.status && err.status !== 429 && err.status < 500) break;
      await new Promise((r) => setTimeout(r, 700 * (i + 1)));
    }
  }
  throw lastErr;
}

// ---------------------------------------------------------------------------
// 1. InvestorGain Live GMP
// ---------------------------------------------------------------------------

function gmpFromPct(pct, price) {
  if (pct == null || !price) return null;
  const v = (pct * price) / 100;
  const half = Math.round(v * 2) / 2;
  return Math.abs(v - half) < 0.05 ? half : Math.round(v * 10) / 10;
}

export function parseInvestorgainHtml(html, now = new Date()) {
  const flight = nextFlight(html);
  const embedded = new Map();
  for (const o of flatObjectsWith(flight, '~gmp_percent_calc')) {
    const id = Number(o['~id']);
    if (!id) continue;
    const pct = num(o['~gmp_percent_calc']);
    const max = num(o['~max_gmp1']);
    const quoted = (pct != null && pct !== 0) || (max != null && max !== 0);
    embedded.set(id, { pct: quoted ? pct : null, max: quoted && max ? max : null });
  }

  const STATUS_BADGE = { U: 'upcoming', O: 'open', CT: 'open', C: 'closed', ALLOTTED: 'closed' };
  const rows = [];
  for (const tr of String(html).match(/<tr[^>]*>[\s\S]*?<\/tr>/gi) || []) {
    if (!tr.includes('data-label="Name"')) continue;
    const cells = {};
    for (const m of tr.matchAll(/<td[^>]*data-label="([^"]*)"[^>]*>([\s\S]*?)<\/td>/gi)) {
      const label = decodeEntities(decodeEntities(m[1]));
      const key = /rating/i.test(label) ? 'rating' : label.replace(/\s*\(.*\)/, '').trim();
      cells[key] = m[2];
    }
    const nameHtml = cells.Name || '';
    const link = /href="(\/gmp\/([a-z0-9-]+?)(?:-ipo)?\/(\d+)\/)"[^>]*?(?:title="([^"]*)")?/i.exec(nameHtml);
    if (!link) continue;
    const name = decodeEntities(link[4] || stripHtml(/<a[^>]*>([\s\S]*?)<\/a>/i.exec(nameHtml)?.[1]));
    const badges = [...nameHtml.matchAll(/<span class="badge[^"]*"[^>]*>([^<]*)<\/span>/gi)].map((b) => b[1].trim());
    const typeBadge = badges.find((b) => /IPO|SME/i.test(b)) || 'IPO';
    const isSme = /SME/i.test(typeBadge);

    const listedSpan = /<span class='text-(?:success|danger)[^']*'>([\s\S]*?)<\/span>/i.exec(nameHtml);
    let listingPrice = null;
    let listingGainPct = null;
    if (listedSpan) {
      const cf = /data-cfemail="([0-9a-f]+)"/i.exec(listedSpan[1]);
      if (cf) listingPrice = num(decodeCfEmail(cf[1]).replace(/^L@/, ''));
      else listingPrice = num(/L@\s*([\d.]+)/.exec(stripHtml(listedSpan[1]))?.[1]);
      const p = /\(([-+]?[\d.]+)%\)/.exec(stripHtml(listedSpan[1]));
      listingGainPct = p ? Number(p[1]) : null;
    }

    let statusHint = 'upcoming';
    if (listedSpan) statusHint = 'listed';
    else {
      for (const b of badges) {
        if (STATUS_BADGE[b.toUpperCase()]) statusHint = STATUS_BADGE[b.toUpperCase()];
      }
    }

    const priceBand = parsePriceBand(stripHtml(cells.Price));
    const gmpText = stripHtml(cells.GMP);
    const gmpM = /₹\s*([-+]?[\d.]+|--)\s*\(([-+]?[\d.]+|-)%\)/.exec(gmpText);
    let gmp = gmpM && gmpM[1] !== '--' ? Number(gmpM[1]) : null;
    let gmpPct = gmp != null && gmpM && gmpM[2] !== '-' ? Number(gmpM[2]) : null;
    const e = cells.GMP === undefined ? embedded.get(Number(link[3])) : null;
    if (e && e.pct != null) {
      gmpPct = e.pct;
      gmp = gmpFromPct(e.pct, priceBand.max);
    }

    const subM = /([\d.]+)\s*x/i.exec(stripHtml(cells.Sub));
    rows.push({
      source: 'investorgain',
      igId: Number(link[3]),
      igUrl: `https://www.investorgain.com${link[1]}`,
      name,
      board: isSme ? 'SME' : 'Mainboard',
      exchange: isSme ? (/BSE/i.test(typeBadge) ? 'BSE SME' : 'NSE SME') : 'NSE & BSE',
      statusHint,
      priceMin: priceBand.min,
      priceMax: priceBand.max,
      issueSizeCr: num(stripHtml(cells['IPO Size'])),
      lotSize: num(stripHtml(cells.Lot)),
      openDate: parseDateAny(stripHtml(cells.Open).replace(/GMP:.*$/i, ''), now),
      closeDate: parseDateAny(stripHtml(cells.Close).replace(/GMP:.*$/i, ''), now),
      allotmentDate: parseDateAny(stripHtml(cells['BoA Dt']).replace(/GMP:.*$/i, ''), now),
      listingDate: parseDateAny(stripHtml(cells.Listing).replace(/GMP:.*$/i, ''), now),
      gmp,
      gmpPct,
      subTotal: subM ? Number(subM[1]) : null,
      listingPrice,
      listingGainPct,
      updatedText: stripHtml(cells['Updated-On']) || null,
    });
  }
  return rows;
}

export async function fetchInvestorgain() {
  const html = await fetchText('https://www.investorgain.com/report/ipo-gmp-live/331/', {
    Accept: 'text/html,application/xhtml+xml',
  });
  return parseInvestorgainHtml(html);
}

// ---------------------------------------------------------------------------
// 2. IPOWatch Live GMP (second source cross-check)
// ---------------------------------------------------------------------------

export function parseIpowatchGmpHtml(html) {
  const flight = nextFlight(html);
  const embedded = jsonArrayAfter(flight, 'initialIpos');
  if (Array.isArray(embedded) && embedded.length) {
    return embedded
      .filter((o) => o && o.name)
      .map((o) => {
        const quoted = o.gmpGL != null && /\d/.test(o.gmpDisplay ?? '') && typeof o.gmp === 'number';
        return {
          source: 'ipowatch',
          name: String(o.name).trim(),
          slug: o.slug ? String(o.slug).replace(/-ipo-details\/?$/, '') : null,
          board: /sme/i.test(String(o.type || '')) ? 'SME' : 'Mainboard',
          gmp: quoted ? o.gmp : null,
          gmpPct: quoted && typeof o.premiumPct === 'number' ? o.premiumPct : null,
          statusHint: String(o.issueStatus || '').toLowerCase() || null,
        };
      });
  }
  const tbl = String(html).match(/<table[\s\S]*?<\/table>/i)?.[0];
  if (!tbl) return [];
  const out = [];
  for (const tr of (tbl.match(/<tr[\s\S]*?<\/tr>/gi) || []).slice(1)) {
    const cells = [...tr.matchAll(/<t[hd][^>]*>([\s\S]*?)<\/t[hd]>/gi)].map((c) => ({
      html: c[1],
      text: stripHtml(c[1]),
    }));
    if (cells.length < 6) continue;
    const href = /href="(?:https?:\/\/ipowatch\.in)?\/([a-z0-9-]+)-ipo-details\/?"/i.exec(cells[0].html);
    const g = /([+-])?\s*₹\s*([\d.]+)/.exec(cells[1]?.text || '');
    const pctCell = cells[4]?.text || cells[2]?.text || '';
    const pctVal = /(-?[\d.]+)\s*%/.exec(pctCell);
    const typeText = cells[6]?.text || cells[5]?.text || '';
    const statusText = cells[7]?.text || '';
    if (!cells[0].text) continue;
    out.push({
      source: 'ipowatch',
      name: cells[0].text,
      slug: href ? href[1] : null,
      board: /sme/i.test(typeText) ? 'SME' : 'Mainboard',
      gmp: g ? Number(g[2]) * (g[1] === '-' ? -1 : 1) : null,
      gmpPct: pctVal ? Number(pctVal[1]) : null,
      statusHint: statusText ? statusText.toLowerCase() : null,
    });
  }
  return out;
}

export async function fetchIpowatchGmp() {
  const html = await fetchText('https://ipowatch.in/ipo-grey-market-premium-latest-ipo-gmp/', {
    Accept: 'text/html,application/xhtml+xml',
  });
  return parseIpowatchGmpHtml(html);
}

// ---------------------------------------------------------------------------
// 3. NSE India (issues + category bids)
// ---------------------------------------------------------------------------

const NSE_BASE = 'https://www.nseindia.com';
let nseCookie = '';
let nseCookieAt = 0;
let nseCookieReq = null;

function httpsGetHttp1(url, headers = {}, timeoutMs = 18000, redirects = 3) {
  return new Promise((resolve, reject) => {
    const req = https.get(url, { headers: { ...headers, 'Accept-Encoding': 'gzip, deflate, br' }, timeout: timeoutMs }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location && redirects > 0) {
        res.resume();
        const nextUrl = new URL(res.headers.location, url).toString();
        return resolve(httpsGetHttp1(nextUrl, headers, timeoutMs, redirects - 1));
      }
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        let buf = Buffer.concat(chunks);
        const enc = String(res.headers['content-encoding'] || '').toLowerCase();
        try {
          if (enc === 'gzip') buf = zlib.gunzipSync(buf);
          else if (enc === 'deflate') buf = zlib.inflateSync(buf);
          else if (enc === 'br') buf = zlib.brotliDecompressSync(buf);
          resolve({ status: res.statusCode || 0, headers: res.headers, text: buf.toString('utf8') });
        } catch (err) {
          reject(err);
        }
      });
    });
    req.on('timeout', () => req.destroy(new Error('Request timed out')));
    req.on('error', reject);
  });
}

async function ensureNseCookie() {
  if (nseCookie && Date.now() - nseCookieAt < 45 * 60 * 1000) return nseCookie;
  if (nseCookieReq) return nseCookieReq;
  nseCookieReq = (async () => {
    try {
      const res = await httpsGetHttp1(`${NSE_BASE}/`, {
        'User-Agent': UA,
        Accept: 'text/html,application/xhtml+xml',
        'Accept-Language': 'en-US,en;q=0.9',
      }, 12000);
      const raw = Array.isArray(res.headers['set-cookie']) ? res.headers['set-cookie'] : [res.headers['set-cookie']].filter(Boolean);
      nseCookie = raw.map((c) => String(c).split(';')[0]).join('; ');
      nseCookieAt = Date.now();
    } catch {
      nseCookie = '';
    }
    return nseCookie;
  })().finally(() => { nseCookieReq = null; });
  return nseCookieReq;
}

async function nseJson(pathname) {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const cookie = await ensureNseCookie();
      const res = await httpsGetHttp1(`${NSE_BASE}${pathname}`, {
        'User-Agent': UA,
        Accept: 'application/json, text/plain, */*',
        'Accept-Language': 'en-US,en;q=0.9',
        Referer: `${NSE_BASE}/market-data/all-upcoming-issues-ipo`,
        ...(cookie ? { Cookie: cookie } : {}),
      }, 18000);
      if (res.status < 200 || res.status >= 300) throw new Error(`NSE ${pathname} HTTP ${res.status}`);
      return JSON.parse(res.text);
    } catch (err) {
      if (attempt === 1) throw err;
      nseCookie = '';
      nseCookieAt = 0;
      await new Promise((r) => setTimeout(r, 900));
    }
  }
}

export async function fetchNseIssues() {
  await ensureNseCookie();
  const [curR, upR, pastR] = await Promise.allSettled([
    nseJson('/api/ipo-current-issue'),
    nseJson('/api/all-upcoming-issues?category=ipo'),
    nseJson('/api/public-past-issues'),
  ]);
  const current = curR.status === 'fulfilled' ? curR.value : [];
  const upcoming = upR.status === 'fulfilled' ? upR.value : [];
  const past = pastR.status === 'fulfilled' ? pastR.value : [];
  if (curR.status === 'rejected' && upR.status === 'rejected' && pastR.status === 'rejected') {
    throw curR.reason;
  }
  const asArr = (x) => (Array.isArray(x) ? x : Array.isArray(x?.data) ? x.data : []);
  const bySym = new Map();
  const put = (r) => {
    if (!r.symbol || /\b(InvIT|REIT|NCD)\b/i.test(r.name || '')) return;
    bySym.set(r.symbol, { ...(bySym.get(r.symbol) || {}), ...r });
  };

  for (const r of asArr(current)) {
    put({
      source: 'nse',
      symbol: r.symbol,
      name: r.companyName,
      board: String(r.series || '').toUpperCase() === 'SME' ? 'SME' : 'Mainboard',
      series: r.series || 'EQ',
      openDate: parseDateAny(r.issueStartDate),
      closeDate: parseDateAny(r.issueEndDate),
      priceBandText: r.issuePrice,
      ...parsePriceBand(r.issuePrice) && {
        priceMin: parsePriceBand(r.issuePrice).min,
        priceMax: parsePriceBand(r.issuePrice).max,
      },
      subTotal: num(r.noOfTime),
    });
  }
  for (const r of asArr(upcoming)) {
    put({
      source: 'nse',
      symbol: r.symbol,
      name: r.companyName,
      board: String(r.series || '').toUpperCase() === 'SME' ? 'SME' : 'Mainboard',
      series: r.series || 'EQ',
      openDate: parseDateAny(r.issueStartDate),
      closeDate: parseDateAny(r.issueEndDate),
      priceMin: parsePriceBand(r.issuePrice).min,
      priceMax: parsePriceBand(r.issuePrice).max,
    });
  }
  const cutoff = new Date(Date.now() - 90 * 86400000).toISOString().slice(0, 10);
  for (const r of asArr(past)) {
    const st = String(r.securityType || '').toUpperCase();
    if (!['EQ', 'SME', 'BE'].includes(st)) continue;
    const closeDate = parseDateAny(r.ipoEndDate);
    if (closeDate && closeDate < cutoff) continue;
    put({
      source: 'nse',
      symbol: r.symbol,
      name: r.company,
      board: st === 'SME' ? 'SME' : 'Mainboard',
      series: st,
      openDate: parseDateAny(r.ipoStartDate),
      closeDate,
      listingDate: r.listingDate && r.listingDate !== '-' ? parseDateAny(r.listingDate) : null,
      priceMin: parsePriceBand(r.priceRange).min,
      priceMax: parsePriceBand(r.priceRange).max,
    });
  }
  return [...bySym.values()];
}

export async function fetchNseDetail(symbol, series = 'EQ') {
  const j = await nseJson(`/api/ipo-detail?symbol=${encodeURIComponent(symbol)}&series=${encodeURIComponent(series)}`);
  const rows = Array.isArray(j.bidDetails) ? j.bidDetails : [];
  const bySr = new Map(rows.map((r) => [String(r.srNo ?? '').trim(), r]));
  const sub = {
    qib: num(bySr.get('1')?.noOfTime),
    nii: num(bySr.get('2')?.noOfTime),
    bhni: num(bySr.get('2.1')?.noOfTime),
    shni: num(bySr.get('2.2')?.noOfTime),
    retail: num(bySr.get('3')?.noOfTime),
    employee: num(bySr.get('4')?.noOfTime),
  };
  const totalRow = rows.find((r) => /^total$/i.test(String(r.category || '').trim()));
  if (totalRow) sub.total = num(totalRow.noOfTime);

  const infoList = Array.isArray(j.issueInfo?.dataList) ? j.issueInfo.dataList : [];
  const getInfo = (re) => {
    const row = infoList.find((d) => d.title && re.test(String(d.title)));
    return row ? String(row.value ?? '').replace(/^"|"$/g, '').trim() : null;
  };
  const lotSize = num(getInfo(/^Bid Lot/i) || getInfo(/^Lot Size/i) || getInfo(/^Minimum Order Quantity/i));
  const registrar = getInfo(/^Name of the Registrar/i);
  const leadManagers = getInfo(/^Book Running Lead Managers/i);
  const issueType = getInfo(/^Issue Type/i);
  const faceValue = num(getInfo(/^Face Value/i));
  const rhpUrl = getInfo(/^Red Herring Prospectus/i);

  return {
    subscription: sub,
    lotSize,
    registrar,
    leadManagers,
    issueType,
    faceValue,
    rhpUrl: rhpUrl && /^https?:\/\//.test(rhpUrl) ? rhpUrl : null,
  };
}

// ---------------------------------------------------------------------------
// 4. Yahoo Finance Quote (Listing Open + Current Price for Listed NSE Issues)
// ---------------------------------------------------------------------------

export async function fetchYahooListingQuote(symbol, board, listingDate) {
  if (!symbol || !listingDate) return null;
  const suffix = board === 'SME' ? '-SM.NS' : '.NS';
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol + suffix)}?range=3mo&interval=1d`;
  try {
    const txt = await fetchText(url, { Accept: 'application/json' }, 1);
    const j = JSON.parse(txt);
    const res = j?.chart?.result?.[0];
    if (!res) return null;
    const meta = res.meta || {};
    const ts = res.timestamp || [];
    const opens = res.indicators?.quote?.[0]?.open || [];
    let listingOpen = null;
    for (let i = 0; i < ts.length; i++) {
      const iso = new Date(ts[i] * 1000).toISOString().slice(0, 10);
      if (iso >= listingDate && Number.isFinite(opens[i]) && opens[i] > 0) {
        listingOpen = round2(opens[i]);
        break;
      }
    }
    const cmp = Number.isFinite(meta.regularMarketPrice) ? round2(meta.regularMarketPrice) : null;
    return { listingOpen, cmp };
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// 5. IPO News RSS (Mint, Business Standard, Economic Times)
// ---------------------------------------------------------------------------

const NEWS_FEEDS = [
  { source: 'Business Standard', url: 'https://www.business-standard.com/rss/markets/ipos-10601.rss' },
  { source: 'Business Standard', url: 'https://www.business-standard.com/rss/markets-106.rss' },
  { source: 'Economic Times', url: 'https://economictimes.indiatimes.com/markets/rssfeeds/1977021501.cms' },
  { source: 'Mint', url: 'https://www.livemint.com/rss/markets' },
];
const IPO_NEWS_RE = /\b(ipos?|gmp|grey[- ]market|drhp|rhp|public issue|anchor investors?|sme platform|allotment|listing)\b/i;

function xmlTag(xml, name) {
  const m = xml.match(new RegExp(`<${name}[^>]*>([\\s\\S]*?)<\\/${name}>`, 'i'));
  if (!m) return '';
  let v = m[1].trim();
  const cdata = v.match(/^<!\[CDATA\[([\s\S]*?)\]\]>$/);
  v = cdata ? cdata[1] : decodeEntities(v);
  return v.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
}

export async function fetchIpoNews(previousItems = []) {
  const all = [];
  let okCount = 0;
  for (const feed of NEWS_FEEDS) {
    try {
      const xml = await fetchText(feed.url, { Accept: 'application/rss+xml, text/xml, */*' }, 1);
      okCount++;
      for (const m of xml.matchAll(/<item[\s>][\s\S]*?<\/item>/gi)) {
        const block = m[0];
        const title = xmlTag(block, 'title');
        const url = xmlTag(block, 'link') || xmlTag(block, 'guid');
        const dt = new Date(xmlTag(block, 'pubDate'));
        const summary = xmlTag(block, 'description');
        if (!title || !/^https?:\/\//i.test(url) || Number.isNaN(dt.getTime())) continue;
        if (!IPO_NEWS_RE.test(`${title} ${summary}`)) continue;
        all.push({ title, source: feed.source, url, publishedAt: dt.toISOString() });
      }
    } catch {
      // keep going if one feed fails
    }
  }
  for (const prev of previousItems) {
    if (prev?.title && prev?.url && prev?.publishedAt) all.push(prev);
  }
  const cutoff = Date.now() - 14 * 86400000;
  const seenUrl = new Set();
  const seenTitle = new Set();
  const items = all
    .filter((i) => Date.parse(i.publishedAt) >= cutoff)
    .sort((a, b) => b.publishedAt.localeCompare(a.publishedAt))
    .filter((i) => {
      const norm = i.title.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
      if (seenUrl.has(i.url) || seenTitle.has(norm)) return false;
      seenUrl.add(i.url);
      seenTitle.add(norm);
      return true;
    })
    .slice(0, 60)
    .map((item, idx) => ({ id: String(idx + 1), ...item }));
  return { ok: okCount > 0, updatedAt: new Date().toISOString(), items };
}

// ---------------------------------------------------------------------------
// 6. Groww IPO Page (__NEXT_DATA__ — adapted from ganeshrevadi/forgottoapplyipo)
// ---------------------------------------------------------------------------

function msToIstDate(ms) {
  if (!Number.isFinite(ms)) return null;
  const ist = new Date(ms + 330 * 60000);
  return ist.toISOString().slice(0, 10);
}

export function parseGrowwHtml(html) {
  const m = /<script[^>]*id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/i.exec(String(html));
  if (!m) return [];
  let data;
  try {
    data = JSON.parse(m[1]);
  } catch {
    return [];
  }
  const page = data?.props?.pageProps;
  if (!page) return [];
  const out = [];

  for (const item of page.openDataList || []) {
    if (!item?.companyName) continue;
    const cats = Array.isArray(item.categories) ? item.categories : [];
    const reg = cats.find((c) => c.category === 'IND') || cats[0];
    out.push({
      source: 'groww',
      name: String(item.companyName).trim(),
      board: item.isSme ? 'SME' : 'Mainboard',
      openDate: msToIstDate(item.bidStartTimestamp),
      closeDate: msToIstDate(item.bidEndTimestamp),
      priceMin: num(reg?.minPrice),
      priceMax: num(reg?.maxPrice),
      lotSize: num(reg?.lotSize),
      subTotal: num(item.overallSubscription),
      growwUrl: item.searchId ? `https://groww.in/ipo/${item.searchId}` : null,
      statusHint: 'open',
    });
  }
  for (const item of page.upcomingDataList || []) {
    if (!item?.companyName) continue;
    const cats = Array.isArray(item.categories) ? item.categories : [];
    const reg = cats.find((c) => c.category === 'IND') || cats[0];
    out.push({
      source: 'groww',
      name: String(item.companyName).trim(),
      board: item.isSme ? 'SME' : 'Mainboard',
      openDate: parseDateAny(item.biddingStartDate) || msToIstDate(item.bidStartTimestamp),
      closeDate: parseDateAny(item.biddingEndDate) || msToIstDate(item.bidEndTimestamp),
      priceMin: num(reg?.minPrice ?? item.minPrice),
      priceMax: num(reg?.maxPrice ?? item.maxPrice),
      lotSize: num(reg?.lotSize ?? item.lotSize),
      growwUrl: item.searchId ? `https://groww.in/ipo/${item.searchId}` : null,
      statusHint: 'upcoming',
    });
  }
  for (const item of (page.closedDataList || []).slice(0, 30)) {
    if (!item?.companyName) continue;
    out.push({
      source: 'groww',
      name: String(item.companyName).trim(),
      board: item.isSme ? 'SME' : 'Mainboard',
      closeDate: parseDateAny(item.closingDate),
      listingDate: parseDateAny(item.listingDate),
      priceMax: num(item.issuePrice),
      subTotal: num(item.overallSubscription),
      growwUrl: item.searchId ? `https://groww.in/ipo/${item.searchId}` : null,
      statusHint: 'closed',
    });
  }
  return out;
}

export async function fetchGrowwIpos() {
  const html = await fetchText('https://groww.in/ipo', {
    Accept: 'text/html,application/xhtml+xml',
    'Cache-Control': 'no-cache',
  });
  return parseGrowwHtml(html);
}

// ---------------------------------------------------------------------------
// 7. Chittorgarh JSON API (adapted from djsoni99-ux/ipo-gmp-dashboard)
// ---------------------------------------------------------------------------

export async function fetchChittorgarhJson(now = new Date()) {
  const ist = new Date(now.getTime() + 330 * 60000);
  const month = ist.getUTCMonth() + 1;
  const year = ist.getUTCFullYear();
  const fyStart = month >= 4 ? year : year - 1;
  const fy = `${fyStart}-${String(fyStart + 1).slice(2)}`;
  const url = `https://webnodejs.chittorgarh.com/cloud/report/data-read/82/1/${month}/${year}/${fy}/0/all?search=&v=1`;
  const txt = await fetchText(url, {
    Accept: 'application/json, */*',
    Referer: 'https://www.chittorgarh.com/',
  });
  const doc = JSON.parse(txt);
  if (doc.msg === -1) return [];
  if (doc.msg !== 1 || !Array.isArray(doc.reportTableData)) {
    throw new Error('Unexpected Chittorgarh JSON response');
  }
  const rows = [];
  for (const r of doc.reportTableData) {
    const a = /<a[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/i.exec(r.Company || '');
    if (!a) continue;
    const band = parsePriceBand(r['Issue Price (Rs.)']);
    rows.push({
      source: 'chittorgarh',
      name: stripHtml(a[2]),
      cgUrl: a[1],
      board: r['Issue Category'] === 'SME' ? 'SME' : 'Mainboard',
      priceMin: band.min,
      priceMax: band.max,
      issueSizeCr: num(r['Issue Amount (Rs.cr.)']),
      freshCr: num(r['Fresh Capital (Rs.cr.)']),
      ofsCr: num(r['Offer for sale (Rs.cr.)']),
      issueType: r['Pricing Method'] || null,
      exchange: r['Listing at'] || null,
      leadManagers: stripHtml(r['Left Lead Manager']) || null,
      openDate: parseDateAny(r['~Issue_Open_Date']),
      closeDate: parseDateAny(r['~IssueCloseDate']),
      listingDate: parseDateAny(r['~ListingDate']),
    });
  }
  return rows;
}

