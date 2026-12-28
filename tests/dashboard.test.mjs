import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {
  addBusinessDays,
  computeAllotment,
  computeDecisionVerdict,
  computeGmpAccuracy,
  computeMath,
  computeValuationSignal,
  deriveBucket,
  nameKey,
  parseDateAny,
} from '../lib/normalize.mjs';
import { computeListingScore, computeLongTermScore } from '../lib/score.mjs';
import { mergeAllDatasets } from '../lib/merge.mjs';
import { parseGrowwHtml, parseInvestorgainHtml, parseIpowatchGmpHtml } from '../lib/scrapers.mjs';
import { runBacktest } from '../public/backtest.js';
import { createServer } from '../scripts/server.mjs';
import { findApplyAlerts, formatTelegramMessage } from '../scripts/notify.mjs';

test('nameKey normalizes corporate suffixes and status tags', () => {
  assert.equal(nameKey('Oswal Cables Limited'), 'oswalcables');
  assert.equal(nameKey('Oswal Cables Ltd. (O)'), 'oswalcables');
  assert.equal(nameKey('Transline Technologies IPO'), 'translinetechnologies');
});

test('parseDateAny and addBusinessDays handle SEBI T+3 timeline', () => {
  assert.equal(parseDateAny('28-Dec-2026'), '2026-12-28');
  assert.equal(parseDateAny('December 28, 2026'), '2026-12-28');
  // 2026-12-30 (Wed) + 3 business days = 2027-01-04 (Mon)
  assert.equal(addBusinessDays('2026-12-30', 3), '2027-01-04');
});

test('deriveBucket classifies open, upcoming, closed, and listed accurately', () => {
  const today = '2026-12-28';
  assert.equal(deriveBucket({ openDate: '2026-12-28', closeDate: '2026-12-30' }, today), 'open');
  assert.equal(deriveBucket({ openDate: '2026-12-29', closeDate: '2026-12-31' }, today), 'upcoming');
  assert.equal(deriveBucket({ openDate: '2026-12-22', closeDate: '2026-12-24' }, today), 'closed');
  assert.equal(deriveBucket({ openDate: '2026-12-10', closeDate: '2026-12-12', isListed: true }, today), 'listed');
});

test('computeMath enforces SME 2-lot minimum when 1 lot <= 2L and computes profit per lot', () => {
  const m = computeMath({ board: 'SME', priceMax: 81, lotSize: 1600, gmp: 42 });
  assert.equal(m.minLots, 2);
  assert.equal(m.minShares, 3200);
  assert.equal(m.minInvestment, 259200);
  assert.equal(m.profitPerLotGmp, 67200);
  assert.equal(m.gmpPct, 51.85);
});

test('computeAllotment computes retail draw odds and rough fallback', () => {
  const a1 = computeAllotment({ board: 'Mainboard', subscription: { retail: 10, nii: 25, qib: 40 } });
  assert.equal(a1.rough, false);
  assert.equal(a1.retail.probability, 0.1);

  const a2 = computeAllotment({ board: 'Mainboard', subscription: { total: 4 } });
  assert.equal(a2.rough, true);
  assert.equal(a2.retail.probability, 0.25);
});

test('computeListingScore & computeLongTermScore produce transparent scores', () => {
  const ls = computeListingScore({
    name: 'Alpha Tech',
    board: 'Mainboard',
    bucket: 'open',
    priceMax: 100,
    gmp: 45,
    gmpPct: 45,
    gmpCrossCheck: 44,
    subscription: { total: 55, qib: 60 },
  });
  assert.ok(ls.score >= 85);
  assert.equal(ls.verdict.label, 'Strong');

  const lt = computeLongTermScore(
    { name: 'Alpha Tech', board: 'Mainboard', priceMax: 100, issueSizeCr: 500 },
    {
      financials: [
        { period: 'FY24', revenue: 100, pat: 10 },
        { period: 'FY25', revenue: 130, pat: 15 },
        { period: 'FY26', revenue: 170, pat: 22 },
      ],
      kpis: { roe: 22, debtEquity: 0.2, pe: 18 },
      peers: [{ name: 'Peer A', pe: 30 }],
      freshCr: 500,
      ofsCr: 0,
    },
  );
  assert.ok(lt.score >= 75);
  assert.equal(lt.verdict.label, 'Strong');
});

test('mergeAllDatasets deduplicates across sources and computes GMP cross-check & accuracy', () => {
  const out = mergeAllDatasets({
    live: {
      investorgain: [{
        name: 'Beta Systems Ltd',
        board: 'Mainboard',
        openDate: '2026-12-28',
        closeDate: '2026-12-30',
        priceMin: 95,
        priceMax: 100,
        lotSize: 150,
        gmp: 30,
        gmpPct: 30,
      }],
      ipowatch: [{
        name: 'Beta Systems',
        board: 'Mainboard',
        gmp: 26,
        gmpPct: 26,
      }],
      nse: [{
        symbol: 'BETASYS',
        name: 'Beta Systems Limited',
        board: 'Mainboard',
        subscription: { retail: 4.5, qib: 12, total: 8.2 },
      }],
    },
  });
  assert.equal(out.iposDoc.count, 1);
  const b = out.iposDoc.ipos[0];
  assert.equal(b.symbol, 'BETASYS');
  assert.equal(b.gmp, 30);
  assert.equal(b.gmpCrossCheck, 26);
  assert.equal(b.subscription.retail, 4.5);

  const acc = computeGmpAccuracy([
    { key: 'a', name: 'A', board: 'Mainboard', bucket: 'listed', isListed: true, gmpPct: 20, listingGainPct: 25 },
    { key: 'b', name: 'B', board: 'Mainboard', bucket: 'listed', isListed: true, gmpPct: 10, listingGainPct: -2 },
  ]);
  assert.equal(acc.count, 2);
  assert.equal(acc.hits, 1);
  assert.equal(acc.hitRatePct, 50);
});

test('scrapers parse embedded Next.js GMP payloads', () => {
  const igHtml = `
    <script>self.__next_f.push([1,${JSON.stringify(JSON.stringify({ '~id': 1942, '~gmp_percent_calc': '10.38', '~max_gmp1': '15' }))}])</script>
    <table><tr>
      <td data-label="Name"><a href="/gmp/oswal-cables-ipo/1942/" title="Oswal Cables">Oswal Cables</a><span class="badge">IPO</span><span class="badge">O</span></td>
      <td data-label="Price">106</td>
      <td data-label="IPO Size">435</td>
      <td data-label="Lot">141</td>
      <td data-label="Open">28-Dec</td>
      <td data-label="Close">30-Dec</td>
      <td data-label="BoA Dt">31-Dec</td>
      <td data-label="Listing">04-Jan</td>
      <td data-label="Sub">0.15x</td>
    </tr></table>`;
  const ig = parseInvestorgainHtml(igHtml, new Date('2026-12-28T06:00:00Z'));
  assert.equal(ig.length, 1);
  assert.equal(ig[0].gmp, 11);
  assert.equal(ig[0].gmpPct, 10.38);

  const iwHtml = `<script>self.__next_f.push([1,${JSON.stringify('{"initialIpos":[{"name":"Oswal Cables","slug":"oswal-cables-ipo-details","gmp":7,"premiumPct":6.6,"gmpGL":"gain","gmpDisplay":"₹7.00","type":"Mainboard","issueStatus":"Open"}]}')}])</script>`;
  const iw = parseIpowatchGmpHtml(iwHtml);
  assert.equal(iw.length, 1);
  assert.equal(iw[0].gmp, 7);
});

test('server serves dashboard and health endpoints', async () => {
  const server = createServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  try {
    const res = await new Promise((resolve, reject) => {
      http.get(`http://127.0.0.1:${port}/api/dashboard`, (r) => {
        let body = '';
        r.on('data', (c) => (body += c));
        r.on('end', () => resolve({ status: r.statusCode, body: JSON.parse(body) }));
      }).on('error', reject);
    });
    assert.equal(res.status, 200);
    assert.equal(res.body.ok, true);
    assert.ok(Array.isArray(res.body.ipos));
  } finally {
    server.close();
  }
});

test('parseGrowwHtml, valuation signal, decision verdict, and Monte Carlo backtester work', () => {
  const growwHtml = `<script id="__NEXT_DATA__" type="application/json">${JSON.stringify({
    props: {
      pageProps: {
        openDataList: [{
          companyName: 'Oswal Cables Ltd',
          isSme: false,
          bidStartTimestamp: Date.UTC(2026, 11, 28, 4, 30),
          bidEndTimestamp: Date.UTC(2026, 11, 30, 11, 30),
          overallSubscription: 0.25,
          searchId: 'oswal-cables-ipo',
          categories: [{ category: 'IND', minPrice: 100, maxPrice: 106, lotSize: 141 }],
        }],
      },
    },
  })}</script>`;
  const g = parseGrowwHtml(growwHtml);
  assert.equal(g.length, 1);
  assert.equal(g[0].closeDate, '2026-12-30');
  assert.equal(g[0].lotSize, 141);

  const sig = computeValuationSignal({}, { kpis: { pb: 3.0, peerAvgPB: 4.0 } });
  assert.equal(sig.label, 'Discount to Peers');
  assert.equal(sig.diffPct, -25);

  const dec = computeDecisionVerdict({
    bucket: 'open',
    board: 'Mainboard',
    priceMax: 100,
    gmp: 40,
    gmpPct: 40,
    lotSize: 100,
    subscription: { total: 45, qib: 50 },
    allotment: { retail: { probability: 0.05 } },
  });
  assert.equal(dec.label, 'LOTTERY');
  assert.equal(dec.shortLabel, 'Apply · lottery');
  assert.ok(dec.score >= 62);
  assert.equal(dec.scenarios.bull.profit, 6000);

  const bt = runBacktest([
    { id: 1, segment: 'Mainboard', price: 100, listing_price: 130, listing_gain_pct: 30, sub_final: 5, gmp_close: 25, close: '2026-10-10', listing: '2026-10-15' },
  ], { minGmpPct: 20 });
  assert.equal(bt.count, 1);
  assert.equal(bt.winRatePct, 100);
});

test('notify filters only open APPLY and LOTTERY calls and deduplicates sent alerts', () => {
  const ipos = [
    { key: 'a', name: 'Alpha', board: 'Mainboard', bucket: 'open', priceMax: 100, minInvestment: 15000, gmp: 30, gmpPct: 30, decision: { label: 'APPLY', shortLabel: 'Apply', score: 78, grade: 4, reasons: [] } },
    { key: 'b', name: 'Beta', board: 'SME', bucket: 'open', priceMax: 80, minInvestment: 256000, gmp: 40, gmpPct: 50, decision: { label: 'LOTTERY', shortLabel: 'Apply · lottery', score: 72, grade: 4, reasons: [] } },
    { key: 'c', name: 'Gamma', board: 'Mainboard', bucket: 'open', decision: { label: 'CONSIDER', shortLabel: 'Consider', score: 50 } },
    { key: 'd', name: 'Delta', board: 'Mainboard', bucket: 'upcoming', decision: { label: 'APPLY', shortLabel: 'Apply', score: 80 } },
  ];
  const alerts1 = findApplyAlerts(ipos, { sent: {} });
  assert.deepEqual(alerts1.map((x) => x.key), ['a', 'b']);

  const alerts2 = findApplyAlerts(ipos, { sent: { a: { sentAt: '2026-12-28T08:00:00Z' } } });
  assert.deepEqual(alerts2.map((x) => x.key), ['b']);

  const html = formatTelegramMessage(ipos[1]);
  assert.ok(html.includes('Apply · lottery'));
  assert.ok(html.includes('Beta'));
});
