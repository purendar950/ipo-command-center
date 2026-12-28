import { BACKTEST_PRESETS, runBacktest } from './backtest.js';
import {
  REGISTRAR_LINKS,
  buildIcs,
  chanceText,
  crore,
  dateRange,
  esc,
  fmt,
  initials,
  num,
  oneIn,
  pct,
  resolveRegistrarUrl,
  rupee,
  shortDate,
  signedRupee,
  times,
  tone,
  whenIST,
} from './core.js';

const $ = (id) => document.getElementById(id);

const LS = {
  theme: 'icc.theme',
  watch: 'icc.watch',
  compare: 'icc.compare',
  profiles: 'icc.profiles',
  apps: 'icc.apps',
};

function readLS(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch {
    return fallback;
  }
}
function writeLS(key, val) {
  try { localStorage.setItem(key, JSON.stringify(val)); } catch {}
}

const state = {
  view: 'board',
  bucket: 'open',
  board: 'all',
  callsBoard: 'all',
  q: '',
  sort: { col: 'default', dir: -1 },
  perfQ: '',
  perfSort: 'recent',
  data: null,
  detailsCache: null,
  historyCache: null,
  archiveCache: null,
  watch: new Set(readLS(LS.watch, [])),
  compare: readLS(LS.compare, []),
  profiles: readLS(LS.profiles, [{ label: 'Primary', pan: '' }]),
  apps: readLS(LS.apps, []),
  charts: [],
  drawerCharts: [],
  activeIpoKey: null,
};

function toast(msg) {
  const el = $('toast');
  el.textContent = msg;
  el.hidden = false;
  clearTimeout(toast._t);
  toast._t = setTimeout(() => { el.hidden = true; }, 3200);
}

function logoHtml(ipo, cls = 'logo') {
  if (ipo.logoUrl) {
    return `<img class="${cls}" src="${esc(ipo.logoUrl)}" alt="" loading="lazy" onerror="this.outerHTML='<span class=\\'${cls} logo-mono\\'>${esc(initials(ipo.name))}</span>'">`;
  }
  return `<span class="${cls} logo-mono">${esc(initials(ipo.name))}</span>`;
}

// ---------------------------------------------------------------------------
// Data Loading (server API with static GitHub Pages fallback)
// ---------------------------------------------------------------------------

async function fetchJson(url, opts) {
  const res = await fetch(url, { cache: 'no-store', ...opts });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

async function loadDashboard() {
  try {
    const d = await fetchJson('/api/dashboard');
    state.data = d;
    state.mode = 'server';
  } catch {
    // Static fallback (GitHub Pages / file-bundle)
    const [iposDoc, news, market, health] = await Promise.all([
      fetchJson('data/ipos.json'),
      fetchJson('data/news.json').catch(() => ({ items: [] })),
      fetchJson('data/market.json').catch(() => null),
      fetchJson('data/source-health.json').catch(() => null),
    ]);
    state.data = {
      ok: true,
      mode: 'static',
      updatedAt: iposDoc.updatedAt,
      count: iposDoc.count,
      accuracy: iposDoc.accuracy,
      ipos: iposDoc.ipos || [],
      news,
      market,
      health,
    };
    state.mode = 'static';
  }
  renderAll();
}

async function loadIpoDetail(key) {
  try {
    return await fetchJson(`/api/ipo/${encodeURIComponent(key)}`);
  } catch {
    if (!state.detailsCache) state.detailsCache = await fetchJson('data/details.json').catch(() => ({}));
    if (!state.historyCache) state.historyCache = await fetchJson('data/gmp-history.json').catch(() => ({}));
    const ipo = state.data.ipos.find((i) => i.key === key);
    return { ok: true, ipo, detail: state.detailsCache[key] || null, history: state.historyCache[key] || [] };
  }
}

// ---------------------------------------------------------------------------
// Theme & Navigation
// ---------------------------------------------------------------------------

function applyTheme(theme) {
  document.documentElement.setAttribute('data-theme', theme);
  $('theme-btn').textContent = theme === 'dark' ? '☀' : '☾';
  writeLS(LS.theme, theme);
  if (state.data) renderBoardCharts();
}

function switchView(view) {
  state.view = view;
  document.querySelectorAll('.nav-btn').forEach((b) => b.classList.toggle('active', b.dataset.view === view));
  document.querySelectorAll('.view').forEach((s) => {
    const active = s.id === `view-${view}`;
    s.hidden = !active;
    s.classList.toggle('active', active);
  });
  if (view === 'calls') renderLiveCalls();
  if (view === 'performance') renderPerformance();
  if (view === 'compare') renderCompare();
  if (view === 'portfolio') renderPortfolio();
  if (view === 'news') renderNewsAndMarket();
}

function callBadgeHtml(i) {
  const d = i.decision;
  if (!d) return '<span class="chip muted">—</span>';
  const subLine = d.score != null
    ? `<br><small class="muted num">Score ${d.score}${d.grade ? ` · Grade ${d.grade}/5` : ''}</small>`
    : '';
  return `<span class="chip ${d.tone}">${esc(d.shortLabel || d.label)}</span>${subLine}`;
}

function renderLiveCalls() {
  const CALL_RANK = { APPLY: 0, LOTTERY: 1, CONSIDER: 2, SKIP: 3, WAIT: 4, CLOSED: 5 };
  const all = (state.data?.ipos || []).filter((i) => i.bucket !== 'listed');
  $('calls-count').textContent = all.filter((i) => i.bucket === 'open' || i.bucket === 'upcoming').length;

  const rows = all
    .filter((i) => state.callsBoard === 'all' || i.board === state.callsBoard)
    .sort((a, b) => {
      const ba = a.bucket === 'closed' ? 1 : 0;
      const bb = b.bucket === 'closed' ? 1 : 0;
      if (ba !== bb) return ba - bb;
      const ra = CALL_RANK[a.decision?.label] ?? 9;
      const rb = CALL_RANK[b.decision?.label] ?? 9;
      if (ra !== rb) return ra - rb;
      return (b.decision?.score ?? -1) - (a.decision?.score ?? -1);
    });

  const openOrUp = rows.filter((i) => i.bucket !== 'closed');
  const closed = rows.filter((i) => i.bucket === 'closed');

  const rowHtml = (i) => {
    const d = i.decision || {};
    const rOdds = i.allotment?.retail;
    const oddsText = rOdds
      ? (rOdds.probability >= 0.99 ? 'Near certain' : oneIn(rOdds.times))
      : '—';
    const oddsSub = rOdds ? (i.allotment?.rough ? 'total so far' : rOdds.label.toLowerCase()) : 'sub awaited';
    const expHtml = d.expectedPerBid != null
      ? `<b class="num ${tone(d.expectedPerBid)}-t">${signedRupee(d.expectedPerBid)}</b><br><small class="muted num">on ${rupee(d.invested)}</small>`
      : `<span class="muted">—</span>${d.invested ? `<br><small class="muted num">on ${rupee(d.invested)}</small>` : ''}`;
    const caseHtml = d.basePct != null
      ? `<b class="num ${tone(d.basePct)}-t">${pct(d.basePct)}</b><br><small class="muted num">bear ${pct(d.bearPct)}</small>`
      : '<span class="muted">—</span>';

    const priceBand = i.priceMin && i.priceMax && i.priceMin !== i.priceMax ? `${rupee(i.priceMin)}–${i.priceMax}` : rupee(i.issuePrice ?? i.priceMax);
    const whenTxt = i.bucket === 'closed'
      ? `Lists ${shortDate(i.listingDate)}`
      : i.closingToday
        ? '<b class="warn-t">Closes today</b>'
        : i.closeDate
          ? `Closes ${shortDate(i.closeDate)}`
          : `Opens ${shortDate(i.openDate)}`;

    return `<tr data-key="${esc(i.key)}">
      <td>${callBadgeHtml(i)}</td>
      <td>
        <div class="co-cell">
          ${logoHtml(i)}
          <div>
            <div class="co-name">${esc(i.name)} <span class="tag ${i.board === 'SME' ? 'sme' : ''}">${esc(i.board)}</span></div>
            <div class="co-meta">${priceBand} · ${whenTxt}</div>
          </div>
        </div>
      </td>
      <td class="r">${i.gmp != null ? `<span class="chip ${tone(i.gmp)}">${rupee(i.gmp)} · ${pct(i.gmpPct)}</span>` : '<span class="muted">—</span>'}</td>
      <td class="r"><b class="num">${esc(oddsText)}</b><br><small class="muted">${esc(oddsSub)}</small></td>
      <td class="r">${expHtml}</td>
      <td class="r">${caseHtml}</td>
    </tr>`;
  };

  let html = openOrUp.map(rowHtml).join('');
  if (closed.length) {
    html += `<tr><td colspan="6" style="background:var(--surface-2);font-size:12px;color:var(--muted);font-weight:600">Bidding closed, listing soon</td></tr>`;
    html += closed.map(rowHtml).join('');
  }
  $('calls-tbody').innerHTML = html || '<tr><td colspan="6" class="empty">No active IPOs matching filter.</td></tr>';
}

// ---------------------------------------------------------------------------
// Command Board
// ---------------------------------------------------------------------------

const BUCKETS = [
  { id: 'open', label: 'Open' },
  { id: 'upcoming', label: 'Upcoming' },
  { id: 'closed', label: 'Closed' },
  { id: 'listed', label: 'Listed' },
  { id: 'all', label: 'All' },
];

function filteredIpos() {
  const q = state.q.trim().toLowerCase();
  return (state.data?.ipos || []).filter((i) => {
    if (state.board !== 'all' && i.board !== state.board) return false;
    if (q) {
      const hay = `${i.name} ${i.symbol || ''} ${i.sector || ''} ${i.industry || ''}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
}

function renderStatusPill() {
  const pill = $('status-pill');
  pill.classList.toggle('busy', !!state.data?.refreshing);
  $('status-text').textContent = state.data?.refreshing
    ? 'Refreshing feeds…'
    : `${state.data?.count || 0} IPOs · ${whenIST(state.data?.updatedAt)}`;
}

function renderClosingBanner() {
  const closing = (state.data?.ipos || []).filter((i) => i.closingToday);
  const el = $('closing-banner');
  if (!closing.length) {
    el.hidden = true;
    return;
  }
  const summaryText = closing
    .map((i) => `${i.name} (${i.board}): GMP ${i.gmp != null ? `${rupee(i.gmp)} (${pct(i.gmpPct)})` : 'N/A'}, Min ${rupee(i.minInvestment)}, Sub ${times(i.subscription?.total)}`)
    .join('\n');
  el.hidden = false;
  el.innerHTML = `
    <div>
      <b>Closing Today (5:00 PM IST cutoff):</b>
      ${closing.map((i) => `<span class="chip ${tone(i.gmp)}" style="margin-left:6px;cursor:pointer" data-open-key="${esc(i.key)}">${esc(i.name)} · ${i.gmp != null ? pct(i.gmpPct) : 'No GMP'}</span>`).join('')}
    </div>
    <button type="button" class="btn small" id="copy-closing-alert">Copy Alert</button>
  `;
  el.querySelectorAll('[data-open-key]').forEach((b) => b.addEventListener('click', () => openDrawer(b.dataset.openKey)));
  $('copy-closing-alert')?.addEventListener('click', async () => {
    try { await navigator.clipboard.writeText(summaryText); toast('Closing-today alert copied'); } catch { toast('Alert ready'); }
  });
}

function renderKpis() {
  const ipos = state.data?.ipos || [];
  const open = ipos.filter((i) => i.bucket === 'open');
  const upcoming = ipos.filter((i) => i.bucket === 'upcoming');
  const liveWithGmp = ipos.filter((i) => i.bucket !== 'listed' && i.gmpPct != null);
  const bestProfit = [...liveWithGmp].filter((i) => i.profitPerLotGmp != null).sort((a, b) => b.profitPerLotGmp - a.profitPerLotGmp)[0];
  const listed = ipos.filter((i) => i.bucket === 'listed' && i.listingGainPct != null);
  const winners = listed.filter((i) => i.listingGainPct > 0).length;
  const openCr = open.reduce((s, i) => s + (num(i.issueSizeCr) || 0), 0);
  const acc = state.data?.accuracy;

  const cards = [
    ['Open Issues', open.length, open.length ? `${crore(openCr)} total size` : 'None open today'],
    ['Upcoming Pipeline', upcoming.length, upcoming[0] ? `Next: ${upcoming[0].name} (${shortDate(upcoming[0].openDate)})` : 'No dates announced'],
    ['Top Est. Profit / Lot', bestProfit ? signedRupee(bestProfit.profitPerLotGmp) : '—', bestProfit ? `${bestProfit.name} (${pct(bestProfit.gmpPct)})` : 'No GMP quoted'],
    ['Listed Winners', listed.length ? `${winners}/${listed.length}` : '—', acc?.count ? `GMP hit rate ${acc.hitRatePct}% (${acc.count} graded)` : 'Listing-day performance'],
  ];

  $('kpi-strip').innerHTML = cards
    .map(([l, v, s]) => `<div class="kpi"><label>${l}</label><strong>${v}</strong><small title="${esc(s)}">${esc(s)}</small></div>`)
    .join('');
}

function renderBucketTabs() {
  const base = filteredIpos();
  if (!base.some((i) => i.bucket === state.bucket) && state.bucket !== 'all') {
    if (base.some((i) => i.bucket === 'open')) state.bucket = 'open';
    else state.bucket = 'all';
  }
  $('bucket-tabs').innerHTML = BUCKETS.map((b) => {
    const cnt = b.id === 'all' ? base.length : base.filter((i) => i.bucket === b.id).length;
    return `<button type="button" role="tab" data-bucket="${b.id}" aria-selected="${state.bucket === b.id}">${b.label} <span class="cnt">${cnt}</span></button>`;
  }).join('');
}

function sortRows(rows) {
  const { col, dir } = state.sort;
  if (col === 'default') return rows;
  const val = (i) => {
    if (col === 'call') return i.decision?.score ?? -1;
    if (col === 'name') return i.name.toLowerCase();
    if (col === 'price') return i.issuePrice ?? i.priceMax ?? -1;
    if (col === 'gmp') return i.gmpPct ?? -999;
    if (col === 'profit') return i.profitPerLotGmp ?? i.profitAtListing ?? -999999;
    if (col === 'sub') return i.subscription?.total ?? -1;
    if (col === 'lscore') return i.listingScore?.score ?? -1;
    if (col === 'ltscore') return i.longTermScore?.score ?? -1;
    return 0;
  };
  return [...rows].sort((a, b) => {
    const va = val(a);
    const vb = val(b);
    if (typeof va === 'string') return va.localeCompare(vb) * dir;
    return (va - vb) * dir;
  });
}

function renderTable() {
  const base = filteredIpos();
  const rows = sortRows(state.bucket === 'all' ? base : base.filter((i) => i.bucket === state.bucket));

  const cols = [
    ['call', 'Call', ''],
    ['name', 'Company', ''],
    ['dates', 'Dates', ''],
    ['price', 'Price / Min.', 'r'],
    ['gmp', 'GMP (Dual)', 'r'],
    ['profit', state.bucket === 'listed' ? 'Listing / Now' : 'Profit / Lot', 'r'],
    ['sub', 'Sub · Retail Odds', 'r'],
    ['lscore', 'List Score', 'r'],
    ['ltscore', 'Long-Term', 'r'],
    ['act', '', 'r'],
  ];

  $('ipo-thead').innerHTML = `<tr>${cols.map(([id, label, cls]) => {
    const sortable = !['dates', 'act'].includes(id);
    const arrow = state.sort.col === id ? (state.sort.dir > 0 ? ' ↑' : ' ↓') : '';
    return `<th class="${cls} ${sortable ? 'sortable' : ''}" data-sort="${id}">${label}${arrow}</th>`;
  }).join('')}</tr>`;

  $('ipo-empty').hidden = rows.length > 0;
  $('ipo-tbody').innerHTML = rows.map((i) => {
    const isWatch = state.watch.has(i.key);
    const gmpBadge = i.gmp != null
      ? `<span class="chip ${tone(i.gmp)}">${rupee(i.gmp)} · ${pct(i.gmpPct)}</span>${i.gmpCrossCheck != null ? `<br><small class="muted num">IW: ${rupee(i.gmpCrossCheck)}</small>` : ''}`
      : '<span class="muted">—</span>';

    const profitHtml = i.bucket === 'listed'
      ? `<span class="chip ${tone(i.listingGainPct)}">${pct(i.listingGainPct)}</span>${i.currentGainPct != null ? `<br><small class="num ${tone(i.currentGainPct)}-t">Now ${pct(i.currentGainPct)}</small>` : ''}`
      : i.profitPerLotGmp != null
        ? `<b class="num ${tone(i.profitPerLotGmp)}-t">${signedRupee(i.profitPerLotGmp)}</b><br><small class="muted num">${fmt(i.lotSize, ' sh')}</small>`
        : '<span class="muted">—</span>';

    const rOdds = i.allotment?.retail;
    const subHtml = i.subscription?.total != null
      ? `<span class="num">${times(i.subscription.total)}</span>${rOdds ? `<br><small class="muted num">${chanceText(rOdds.probability)} (${oneIn(rOdds.times)})</small>` : ''}`
      : '<span class="muted">—</span>';

    const ls = i.listingScore;
    const lt = i.longTermScore;
    const lsHtml = ls?.score != null ? `<span class="chip ${ls.verdict.tone}">${ls.score} · ${ls.verdict.label}</span>` : `<span class="chip muted">${ls?.verdict?.label || '—'}</span>`;
    const ltHtml = lt?.score != null ? `<span class="chip ${lt.verdict.tone}">${lt.score} · ${lt.verdict.label}</span>` : `<span class="chip muted">${lt?.verdict?.label || '—'}</span>`;

    const meta = [i.symbol, i.sector, i.valuationSignal?.label].filter(Boolean).join(' · ') || `${i.sources?.length || 1} src`;
    const dateLine = i.bucket === 'listed'
      ? `Listed ${shortDate(i.listingDate)}`
      : dateRange(i.openDate, i.closeDate);

    return `<tr data-key="${esc(i.key)}">
      <td>${callBadgeHtml(i)}</td>
      <td>
        <div class="co-cell">
          ${logoHtml(i)}
          <div>
            <div class="co-name">${esc(i.name)} <span class="tag ${i.board === 'SME' ? 'sme' : ''}">${esc(i.board)}</span>${i.hasAiResearch ? '<span class="tag src" title="AI Research available">AI</span>' : ''}</div>
            <div class="co-meta">${esc(meta)}</div>
          </div>
        </div>
      </td>
      <td><span class="num">${dateLine}</span><br><small class="muted">${i.closingToday ? '<b class="warn-t">CLOSING TODAY</b>' : esc(i.bucket)}</small></td>
      <td class="r"><span class="num">${i.priceMin && i.priceMax && i.priceMin !== i.priceMax ? `${rupee(i.priceMin)}–${i.priceMax}` : rupee(i.issuePrice ?? i.priceMax)}</span><br><small class="muted num">${rupee(i.minInvestment)}</small></td>
      <td class="r">${gmpBadge}</td>
      <td class="r">${profitHtml}</td>
      <td class="r">${subHtml}</td>
      <td class="r">${lsHtml}</td>
      <td class="r">${ltHtml}</td>
      <td class="r">
        <button class="star-btn ${isWatch ? 'on' : ''}" data-watch="${esc(i.key)}" title="Toggle watchlist" aria-label="Watchlist">${isWatch ? '★' : '☆'}</button>
      </td>
    </tr>`;
  }).join('');
}

function chartColors() {
  const dark = document.documentElement.getAttribute('data-theme') !== 'light';
  return {
    ink: dark ? '#eef0f4' : '#0f172a',
    muted: dark ? '#8b94a3' : '#64748b',
    grid: dark ? 'rgba(255,255,255,0.07)' : 'rgba(15,23,42,0.08)',
    up: dark ? '#2ee07f' : '#0e9f56',
    down: dark ? '#ff5c52' : '#d9382e',
    accent: dark ? '#f5b73b' : '#c98300',
    info: dark ? '#5aa9ff' : '#1d6fe0',
  };
}

function renderBoardCharts() {
  if (!window.Chart || !state.data) return;
  state.charts.forEach((c) => c.destroy());
  state.charts = [];
  const C = chartColors();
  const short = (s) => (s.length > 20 ? `${s.slice(0, 19)}…` : s);

  const live = state.data.ipos
    .filter((i) => i.bucket !== 'listed' && i.gmpPct != null)
    .sort((a, b) => b.gmpPct - a.gmpPct)
    .slice(0, 10);

  if (live.length) {
    $('gmp-chart-wrap').innerHTML = '<canvas id="gmp-chart"></canvas>';
    state.charts.push(new Chart($('gmp-chart'), {
      type: 'bar',
      data: {
        labels: live.map((i) => short(i.name)),
        datasets: [{
          label: 'GMP %',
          data: live.map((i) => i.gmpPct),
          backgroundColor: live.map((i) => (i.gmpPct >= 0 ? C.up : C.down)),
          borderRadius: 6,
          barThickness: 14,
        }],
      },
      options: {
        indexAxis: 'y',
        maintainAspectRatio: false,
        plugins: {
          legend: { display: false },
          tooltip: {
            callbacks: {
              label: (ctx) => {
                const i = live[ctx.dataIndex];
                return `GMP ${rupee(i.gmp)} (${pct(i.gmpPct)}) · ${signedRupee(i.profitPerLotGmp)}/lot`;
              },
            },
          },
        },
        scales: {
          x: { grid: { color: C.grid }, ticks: { color: C.muted, callback: (v) => `${v}%` } },
          y: { grid: { display: false }, ticks: { color: C.ink, font: { size: 11 } } },
        },
        onClick: (_e, el) => el[0] && openDrawer(live[el[0].index].key),
      },
    }));
  } else {
    $('gmp-chart-wrap').innerHTML = '<div class="empty">No live GMP data available.</div>';
  }

  const listed = state.data.ipos
    .filter((i) => i.bucket === 'listed' && i.listingGainPct != null)
    .sort((a, b) => (b.listingDate || '').localeCompare(a.listingDate || ''))
    .slice(0, 8);

  if (listed.length) {
    $('list-chart-wrap').innerHTML = '<canvas id="list-chart"></canvas>';
    state.charts.push(new Chart($('list-chart'), {
      type: 'bar',
      data: {
        labels: listed.map((i) => short(i.name)),
        datasets: [
          { label: 'Listing Day %', data: listed.map((i) => i.listingGainPct), backgroundColor: C.accent, borderRadius: 5 },
          { label: 'Current %', data: listed.map((i) => i.currentGainPct ?? i.listingGainPct), backgroundColor: C.info, borderRadius: 5 },
        ],
      },
      options: {
        indexAxis: 'y',
        maintainAspectRatio: false,
        plugins: { legend: { labels: { color: C.muted } } },
        scales: {
          x: { grid: { color: C.grid }, ticks: { color: C.muted, callback: (v) => `${v}%` } },
          y: { grid: { display: false }, ticks: { color: C.ink, font: { size: 11 } } },
        },
        onClick: (_e, el) => el[0] && openDrawer(listed[el[0].index].key),
      },
    }));
  } else {
    $('list-chart-wrap').innerHTML = '<div class="empty">No listed gain records yet.</div>';
  }
}

function populateCalculators() {
  const candidates = (state.data?.ipos || []).filter((i) => i.bucket !== 'listed' && (i.issuePrice || i.priceMax));
  const opts = candidates.map((i) => `<option value="${esc(i.key)}">${esc(i.name)} (${esc(i.board)}${i.gmp != null ? ` · GMP ${rupee(i.gmp)}` : ''})</option>`).join('');
  $('calc-ipo').innerHTML = opts || '<option value="">No active IPOs</option>';
  $('app-ipo').innerHTML = (state.data?.ipos || []).slice(0, 60).map((i) => `<option value="${esc(i.key)}">${esc(i.name)}</option>`).join('');
  renderCalculator();
}

function renderCalculator() {
  const key = $('calc-ipo').value;
  const ipo = (state.data?.ipos || []).find((i) => i.key === key);
  if (!ipo) {
    $('calc-results').innerHTML = '<div class="empty">Select an IPO to calculate.</div>';
    return;
  }
  const lots = Math.max(1, Number($('calc-lots').value) || 1);
  const lotSize = ipo.lotSize || 1;
  const px = ipo.issuePrice || ipo.priceMax || 0;
  const shares = lots * lotSize;
  const capital = shares * px;
  const customPct = num($('calc-custom-pct').value);
  const estGmpPerShare = customPct !== null ? (px * customPct) / 100 : (ipo.gmp ?? 0);
  const estProfit = shares * estGmpPerShare;
  const category = capital <= 200000 ? (ipo.board === 'SME' ? 'Individual (SME)' : 'Retail') : capital <= 1000000 ? 'sHNI' : 'bHNI';
  const catRow = ipo.allotment?.rows?.find((r) =>
    (category.startsWith('Retail') && r.key === 'retail') ||
    (category === 'sHNI' && (r.key === 'shni' || r.key === 'nii')) ||
    (category === 'bHNI' && (r.key === 'bhni' || r.key === 'nii')) ||
    r.key === 'retail',
  );

  $('calc-results').innerHTML = [
    ['Shares', fmt(shares), `${lots} lot(s) × ${fmt(lotSize)}`],
    ['Capital Required', rupee(capital), `Category: ${category}`],
    ['Est. Profit', signedRupee(estProfit), customPct !== null ? `At custom ${pct(customPct)}` : ipo.gmp != null ? `At GMP ${rupee(ipo.gmp)}` : 'No GMP quoted'],
    ['Allotment Odds', catRow ? chanceText(catRow.probability) : '—', catRow ? `${oneIn(catRow.times)} (${times(catRow.times)})` : 'Sub awaited'],
  ]
    .map(([l, v, s]) => `<div class="calc-box"><label>${l}</label><strong>${v}</strong><small>${esc(s)}</small></div>`)
    .join('');

  const gmpBase = ipo.gmp ?? 0;
  $('calc-scenarios').innerHTML = [
    ['Bear Scenario (-50% GMP)', gmpBase * 0.5],
    ['Base Scenario (Live GMP)', gmpBase],
    ['Bull Scenario (+50% GMP)', gmpBase * 1.5],
  ].map(([label, g]) => {
    const p = Math.round(shares * g);
    const gp = px ? (g / px) * 100 : 0;
    return `<div class="calc-box"><label>${label}</label><strong class="${tone(p)}-t">${signedRupee(p)}</strong><small>GMP ${rupee(Math.round(g * 10) / 10)} (${pct(gp)}) · ${ipo.decision?.label || '—'}</small></div>`;
  }).join('');
}

// ---------------------------------------------------------------------------
// View 2: After Listing & GMP Audit
// ---------------------------------------------------------------------------

async function renderBacktester() {
  const sel = $('bt-preset');
  if (!sel.options.length) {
    sel.innerHTML = BACKTEST_PRESETS.map((p) => `<option value="${esc(p.id)}">${esc(p.name)}</option>`).join('');
  }
  if (!state.archiveCache) {
    state.archiveCache = await fetchJson('data/backtest-archive.json').catch(() => ({ records: [] }));
  }
  const preset = BACKTEST_PRESETS.find((p) => p.id === sel.value) || BACKTEST_PRESETS[0];
  const accounts = Math.max(1, Number($('bt-accounts').value) || 1);
  const res = runBacktest(state.archiveCache?.records || state.archiveCache?.ipos || [], preset, { accounts });

  $('bt-results').innerHTML = [
    ['Eligible IPOs', res.count, `Over 13-month archive (${accounts} PAN${accounts > 1 ? 's' : ''})`],
    ['Expected Allots', res.expectedAllots, `Win rate ${res.winRatePct}% on allotted issues`],
    ['Expected Net Profit', signedRupee(res.expectedNet), 'After STT, brokerage, DP & 20.8% STCG'],
    ['Monte Carlo Range', signedRupee(res.p50), `P10 ${signedRupee(res.p10)} · P90 ${signedRupee(res.p90)}`],
  ].map(([l, v, s]) => `<div class="calc-box"><label>${l}</label><strong>${v}</strong><small>${esc(s)}</small></div>`).join('');
}

function renderPerformance() {
  renderBacktester();
  const acc = state.data?.accuracy || { count: 0, hits: 0, hitRatePct: null, meanAbsErrorPct: null };
  const listed = (state.data?.ipos || []).filter((i) => i.bucket === 'listed');
  const withReturn = listed.filter((i) => i.currentGainPct != null);
  const posNow = withReturn.filter((i) => i.currentGainPct > 0).length;

  $('perf-kpis').innerHTML = [
    ['Listed Tracked', listed.length, `${posNow}/${withReturn.length} trading above issue price`],
    ['GMP Direction Hit Rate', acc.hitRatePct != null ? `${acc.hitRatePct}%` : '—', `${acc.hits}/${acc.count} graded listings matched sign`],
    ['Mean GMP Error', acc.meanAbsErrorPct != null ? `${acc.meanAbsErrorPct}%` : '—', 'Average |Listing Gain % − GMP %|'],
  ].map(([l, v, s]) => `<div class="kpi"><label>${l}</label><strong>${v}</strong><small>${esc(s)}</small></div>`).join('');

  const q = state.perfQ.trim().toLowerCase();
  let rows = listed.filter((i) => !q || `${i.name} ${i.symbol || ''}`.toLowerCase().includes(q));
  if (state.perfSort === 'return') rows.sort((a, b) => (b.currentGainPct ?? -999) - (a.currentGainPct ?? -999));
  else if (state.perfSort === 'listing') rows.sort((a, b) => (b.listingGainPct ?? -999) - (a.listingGainPct ?? -999));
  else if (state.perfSort === 'weak') rows.sort((a, b) => (a.currentGainPct ?? 999) - (b.currentGainPct ?? 999));
  else rows.sort((a, b) => (b.listingDate || '').localeCompare(a.listingDate || ''));

  $('perf-tbody').innerHTML = rows.slice(0, 80).map((i) => `<tr data-key="${esc(i.key)}">
    <td><div class="co-cell">${logoHtml(i)}<div><div class="co-name">${esc(i.name)} <span class="tag ${i.board === 'SME' ? 'sme' : ''}">${esc(i.board)}</span></div><div class="co-meta">${esc(i.symbol || '')}</div></div></div></td>
    <td class="r num">${shortDate(i.listingDate)}</td>
    <td class="r num">${rupee(i.issuePrice ?? i.priceMax)}</td>
    <td class="r">${i.gmpPct != null ? `<span class="chip ${tone(i.gmpPct)}">${pct(i.gmpPct)}</span>` : '—'}</td>
    <td class="r">${i.listingGainPct != null ? `<span class="chip ${tone(i.listingGainPct)}">${pct(i.listingGainPct)}</span>` : '—'}</td>
    <td class="r">${i.currentGainPct != null ? `<span class="chip ${tone(i.currentGainPct)}">${pct(i.currentGainPct)}</span><br><small class="muted num">${rupee(i.cmp)}</small>` : '—'}</td>
    <td class="r num ${tone(i.profitNow ?? i.profitAtListing)}-t">${signedRupee(i.profitNow ?? i.profitAtListing)}</td>
  </tr>`).join('') || '<tr><td colspan="7" class="empty">No matching listed IPOs.</td></tr>';
}

// ---------------------------------------------------------------------------
// View 3: Compare
// ---------------------------------------------------------------------------

async function renderCompare() {
  $('compare-count').textContent = state.compare.length;
  if (!state.compare.length) {
    $('compare-grid').innerHTML = '<div class="empty">No IPOs selected for comparison. Open any IPO and click <b>⇄ Compare</b>.</div>';
    return;
  }
  const items = await Promise.all(state.compare.map((k) => loadIpoDetail(k)));
  $('compare-grid').innerHTML = items.filter((x) => x.ipo).map(({ ipo, detail }) => {
    const k = detail?.kpis || {};
    const rows = [
      ['Board', ipo.board],
      ['Price Band', ipo.priceMin && ipo.priceMax ? `${rupee(ipo.priceMin)}–${ipo.priceMax}` : rupee(ipo.issuePrice)],
      ['Min. Investment', rupee(ipo.minInvestment)],
      ['Issue Size', crore(ipo.issueSizeCr)],
      ['GMP', ipo.gmp != null ? `${rupee(ipo.gmp)} (${pct(ipo.gmpPct)})` : '—'],
      ['Profit / Lot', signedRupee(ipo.profitPerLotGmp)],
      ['Total Sub', times(ipo.subscription?.total)],
      ['Retail Odds', ipo.allotment?.retail ? `${chanceText(ipo.allotment.retail.probability)} (${oneIn(ipo.allotment.retail.times)})` : '—'],
      ['Listing Score', ipo.listingScore?.score != null ? `${ipo.listingScore.score}/100 (${ipo.listingScore.verdict.label})` : '—'],
      ['Long-Term Score', ipo.longTermScore?.score != null ? `${ipo.longTermScore.score}/100 (${ipo.longTermScore.verdict.label})` : '—'],
      ['ROE / RoNW', k.roe != null ? `${k.roe}%` : k.ronw != null ? `${k.ronw}%` : '—'],
      ['Debt / Equity', k.debtEquity != null ? `${k.debtEquity}×` : '—'],
      ['P/E', k.pe != null ? `${k.pe}×` : '—'],
    ];
    return `<div class="compare-card">
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px">
        <div class="co-cell">${logoHtml(ipo)}<div><b>${esc(ipo.name)}</b></div></div>
        <button class="btn small" data-remove-compare="${esc(ipo.key)}">✕</button>
      </div>
      ${rows.map(([a, b]) => `<div class="kv-row"><span class="muted">${a}</span><b class="num">${esc(b)}</b></div>`).join('')}
    </div>`;
  }).join('');
}

// ---------------------------------------------------------------------------
// View 4: Portfolio (Watchlist, PAN Profiles, Applications)
// ---------------------------------------------------------------------------

function renderPortfolio() {
  $('pan-list').innerHTML = state.profiles.map((p, idx) => `
    <span class="profile-chip">
      <b>${esc(p.label)}</b>${p.pan ? `<span class="mono muted">${esc(p.pan)}</span>` : ''}
      ${state.profiles.length > 1 ? `<button type="button" class="star-btn" data-del-profile="${idx}" title="Remove">✕</button>` : ''}
    </span>
  `).join('');

  $('app-profile').innerHTML = state.profiles.map((p) => `<option value="${esc(p.label)}">${esc(p.label)}</option>`).join('');

  $('registrar-links').innerHTML = Object.entries(REGISTRAR_LINKS)
    .map(([name, url]) => `<a class="link-pill" href="${esc(url)}" target="_blank" rel="noopener">${esc(name)} ↗</a>`)
    .join('');

  const watched = (state.data?.ipos || []).filter((i) => state.watch.has(i.key));
  $('watch-count').textContent = watched.length;
  $('watchlist-cards').innerHTML = watched.map((i) => `
    <div class="mini-card" data-key="${esc(i.key)}">
      <div class="co-cell">${logoHtml(i)}<div><b>${esc(i.name)}</b><div class="co-meta">${dateRange(i.openDate, i.closeDate)} · ${esc(i.bucket)}</div></div></div>
      <div class="r">
        <div class="num">${i.gmp != null ? `${rupee(i.gmp)} (${pct(i.gmpPct)})` : 'No GMP'}</div>
        <small class="muted num">${times(i.subscription?.total)} sub</small>
      </div>
    </div>
  `).join('') || '<div class="empty">Star any IPO on the Command Board to watch it here.</div>';

  const byKey = new Map((state.data?.ipos || []).map((i) => [i.key, i]));
  $('apps-list').innerHTML = state.apps.length
    ? `<table class="data-table"><thead><tr><th>IPO</th><th>Profile</th><th class="r">Lots</th><th>Status</th><th>Note</th><th class="r">Action</th></tr></thead><tbody>${state.apps.map((a, idx) => {
        const ipo = byKey.get(a.key);
        return `<tr>
          <td><b>${esc(ipo?.name || a.key)}</b></td>
          <td>${esc(a.profile)}</td>
          <td class="r num">${a.lots}</td>
          <td><span class="chip ${a.status === 'Allotted' ? 'up' : a.status === 'Not Allotted' ? 'down' : 'warn'}">${esc(a.status)}</span></td>
          <td class="muted">${esc(a.note || '—')}</td>
          <td class="r"><button class="btn small" data-del-app="${idx}">Delete</button></td>
        </tr>`;
      }).join('')}</tbody></table>`
    : '<div class="empty">No application entries saved yet.</div>';
}

// ---------------------------------------------------------------------------
// View 5: News & Market Pulse
// ---------------------------------------------------------------------------

function renderNewsAndMarket() {
  const items = state.data?.news?.items || [];
  $('news-list').innerHTML = items.map((n) => `
    <a class="news-item" href="${esc(n.url)}" target="_blank" rel="noopener">
      <b>${esc(n.title)}</b>
      <div class="news-meta">${esc(n.source)} · ${whenIST(n.publishedAt)}</div>
    </a>
  `).join('') || '<div class="empty">No IPO news fetched yet. Click Live Refresh.</div>';

  const m = state.data?.market;
  if (m) {
    $('market-sub').textContent = `${m.index || 'NIFTY 50'} · Updated ${whenIST(m.fetchedAt)}`;
    const renderCol = (title, list, cls) => `
      <div>
        <h3 style="margin-bottom:8px" class="${cls}-t">${title}</h3>
        ${(list || []).slice(0, 5).map((s) => `<div class="kv-row"><span><b>${esc(s.symbol)}</b> <small class="muted">${esc(s.industry || '')}</small></span><span class="num ${cls}-t">${pct(s.r3m)} (3M)</span></div>`).join('')}
      </div>
    `;
    $('market-breadth').innerHTML = `<div class="grid2">${renderCol('Rising Leaders', m.rising, 'up')}${renderCol('Falling Laggards', m.falling, 'down')}</div>`;
  } else {
    $('market-breadth').innerHTML = '<div class="empty">Market breadth snapshot unavailable.</div>';
  }

  const h = state.data?.health;
  if (h?.sources) {
    $('source-health').innerHTML = Object.entries(h.sources).map(([k, v]) => `
      <div class="kv-row">
        <span><b>${esc(k)}</b></span>
        <span class="chip ${v.ok ? 'up' : 'down'}">${v.ok ? `OK (${v.count ?? '—'})` : esc(v.error || 'Failed')}</span>
      </div>
    `).join('') + `<p class="muted" style="margin:10px 0 0;font-size:12px">Mode: ${esc(h.mode || '—')} · Checked ${whenIST(h.checkedAt)}</p>`;
  }
}

// ---------------------------------------------------------------------------
// Detail Drawer
// ---------------------------------------------------------------------------

async function openDrawer(key) {
  state.activeIpoKey = key;
  $('scrim').hidden = false;
  $('drawer').hidden = false;
  $('drawer-body').innerHTML = '<div class="empty">Loading detailed research, financials &amp; charts…</div>';
  state.drawerCharts.forEach((c) => c.destroy());
  state.drawerCharts = [];

  const { ipo, detail, history } = await loadIpoDetail(key);
  if (!ipo) {
    $('drawer-body').innerHTML = '<div class="empty">IPO record not found.</div>';
    return;
  }

  $('drawer-logo').innerHTML = logoHtml(ipo);
  $('drawer-title').textContent = ipo.name;
  $('drawer-badges').innerHTML = `
    <span class="tag ${ipo.board === 'SME' ? 'sme' : ''}">${esc(ipo.board)}</span>
    ${ipo.decision ? `<span class="chip ${ipo.decision.tone}">${esc(ipo.decision.label)}</span>` : ''}
    ${ipo.valuationSignal ? `<span class="tag src">${esc(ipo.valuationSignal.label)} (${esc(ipo.valuationSignal.metric)} ${ipo.valuationSignal.diffPct > 0 ? '+' : ''}${ipo.valuationSignal.diffPct}%)</span>` : ''}
    ${ipo.symbol ? `<span class="tag src">${esc(ipo.symbol)}</span>` : ''}
    ${(ipo.sources || []).map((s) => `<span class="tag src">${esc(s)}</span>`).join('')}
  `;
  updateDrawerActionButtons(ipo.key);

  const regUrl = resolveRegistrarUrl(ipo);
  const steps = [
    ['Opens', ipo.openDate],
    ['Closes', ipo.closeDate],
    ['Allotment', ipo.allotmentDate],
    ['Demat/Refund', ipo.refundDate],
    ['Listing', ipo.listingDate],
  ];
  const todayIso = new Date().toISOString().slice(0, 10);

  const allotRows = ipo.allotment?.rows || [];
  const ls = ipo.listingScore;
  const lt = ipo.longTermScore;
  const ai = detail?.aiResearch;

  $('drawer-body').innerHTML = `
    <div class="calc-results">
      <div class="calc-box">
        <label>GMP (Dual Source)</label>
        <strong class="${tone(ipo.gmp)}-t">${ipo.gmp != null ? `${rupee(ipo.gmp)} (${pct(ipo.gmpPct)})` : '—'}</strong>
        <small>${ipo.gmpCrossCheck != null ? `IPOWatch: ${rupee(ipo.gmpCrossCheck)}` : `Est. listing ${rupee(ipo.estListing)}`}</small>
      </div>
      <div class="calc-box">
        <label>${ipo.bucket === 'listed' ? 'Profit / Lot Now' : 'Profit / Lot (GMP)'}</label>
        <strong class="${tone(ipo.bucket === 'listed' ? (ipo.profitNow ?? ipo.profitAtListing) : ipo.profitPerLotGmp)}-t">${signedRupee(ipo.bucket === 'listed' ? (ipo.profitNow ?? ipo.profitAtListing) : ipo.profitPerLotGmp)}</strong>
        <small>${fmt(ipo.lotSize, ' shares')} · Min ${rupee(ipo.minInvestment)}</small>
      </div>
      <div class="calc-box">
        <label>Subscription</label>
        <strong>${times(ipo.subscription?.total)}</strong>
        <small>Size ${crore(ipo.issueSizeCr)}</small>
      </div>
      <div class="calc-box">
        <label>Rule Scores</label>
        <strong>${ls?.score ?? '—'} / ${lt?.score ?? '—'}</strong>
        <small>Listing · Long-Term</small>
      </div>
    </div>

    <div class="steps">
      ${steps.map(([l, dt]) => {
        const done = dt && dt <= todayIso;
        return `<div class="step ${done ? 'done' : ''}"><label>${l}</label><b>${shortDate(dt)}</b></div>`;
      }).join('')}
    </div>

    <div class="detail-section">
      <h3>Category Allotment Odds</h3>
      ${allotRows.length ? `
        <table class="data-table" style="min-width:0">
          <thead><tr><th>Category</th><th class="r">Subscribed</th><th class="r">Odds</th><th>Rule</th></tr></thead>
          <tbody>${allotRows.map((r) => `<tr>
            <td><b>${esc(r.label)}</b><br><small class="muted">${esc(r.range)}</small></td>
            <td class="r num">${times(r.times)}</td>
            <td class="r"><span class="chip ${r.probability >= 0.5 ? 'up' : r.probability >= 0.1 ? 'warn' : 'down'}">${chanceText(r.probability)}</span><br><small class="muted">${oneIn(r.times)}</small></td>
            <td class="muted" style="font-size:12px">${esc(r.how)}</td>
          </tr>`).join('')}</tbody>
        </table>
      ` : '<p class="muted">Category subscription not reported yet.</p>'}
    </div>

    ${ipo.decision?.reasons?.length ? `
      <div class="detail-section">
        <h3>Decision Desk Call: ${esc(ipo.decision.shortLabel || ipo.decision.label)} ${ipo.decision.score != null ? `(${ipo.decision.score}/100 · Grade ${ipo.decision.grade}/5 · ${ipo.decision.confidence}% data)` : ''}</h3>
        <ul class="reasons">${ipo.decision.reasons.map((r) => `<li><span class="pts ${r.impact === '+' ? 'up-t' : r.impact === '-' ? 'down-t' : 'muted'}">${esc(r.impact)}</span><span>${esc(r.text)}</span></li>`).join('')}</ul>
      </div>
    ` : ''}

    <div class="grid2">
      <div class="detail-section">
        <h3>Listing Score ${ls?.score != null ? `(${ls.score}/100 · ${ls.verdict.label})` : ''}</h3>
        <ul class="reasons">${(ls?.reasons || []).map((r) => `<li><span class="pts ${r.impact > 0 ? 'up-t' : r.impact < 0 ? 'down-t' : 'muted'}">${r.impact > 0 ? `+${r.impact}` : r.impact || '·'}</span><span>${esc(r.text)}</span></li>`).join('') || '<li class="muted">Already listed.</li>'}</ul>
      </div>
      <div class="detail-section">
        <h3>Long-Term Score ${lt?.score != null ? `(${lt.score}/100 · ${lt.verdict.label})` : ''}</h3>
        <ul class="reasons">${(lt?.reasons || []).map((r) => `<li><span class="pts ${r.impact > 0 ? 'up-t' : r.impact < 0 ? 'down-t' : 'muted'}">${r.impact > 0 ? `+${r.impact}` : r.impact || '·'}</span><span>${esc(r.text)}</span></li>`).join('')}</ul>
      </div>
    </div>

    ${history.length >= 2 ? `<div class="detail-section"><h3>GMP Trend History (${history.length} points)</h3><div class="chart-box" style="height:200px"><canvas id="drawer-gmp-chart"></canvas></div></div>` : ''}

    ${detail?.financials?.length ? `
      <div class="detail-section">
        <h3>Financials (₹ Cr)</h3>
        <div class="chart-box" style="height:200px;margin-bottom:12px"><canvas id="drawer-fin-chart"></canvas></div>
        <table class="data-table" style="min-width:0">
          <thead><tr><th>Period</th><th class="r">Revenue</th><th class="r">PAT</th><th class="r">Assets</th></tr></thead>
          <tbody>${detail.financials.map((f) => `<tr>
            <td><b>${esc(f.period)}</b></td>
            <td class="r num">${fmt(f.revenue)}</td>
            <td class="r num ${tone(f.pat)}-t">${fmt(f.pat)}</td>
            <td class="r num">${fmt(f.assets)}</td>
          </tr>`).join('')}</tbody>
        </table>
      </div>
    ` : ''}

    ${Object.keys(detail?.kpis || {}).length ? `
      <div class="detail-section">
        <h3>Key Ratios &amp; Valuation</h3>
        <div class="calc-results">
          ${Object.entries(detail.kpis).map(([k, v]) => `<div class="calc-box"><label>${esc(k)}</label><strong>${fmt(v)}</strong></div>`).join('')}
        </div>
      </div>
    ` : ''}

    ${ai ? `
      <div class="detail-section">
        <h3>AI RHP Health Check (${esc(ai.provider)})</h3>
        ${ai.headline ? `<p><b>${esc(ai.headline)}</b></p>` : ''}
        ${ai.about ? `<p class="muted">${esc(ai.about)}</p>` : ''}
        ${ai.strengths?.length ? `<h4 style="margin:10px 0 4px" class="up-t">Strengths</h4><ul class="bullet-list">${ai.strengths.map((s) => `<li>${esc(s)}</li>`).join('')}</ul>` : ''}
        ${ai.risks?.length ? `<h4 style="margin:10px 0 4px" class="down-t">Risks</h4><ul class="bullet-list">${ai.risks.map((s) => `<li>${esc(s)}</li>`).join('')}</ul>` : ''}
        ${ai.projects?.length ? `<h4 style="margin:10px 0 4px">Use of Proceeds / Projects</h4><ul class="bullet-list">${ai.projects.map((s) => `<li>${esc(s)}</li>`).join('')}</ul>` : ''}
      </div>
    ` : detail?.about ? `<div class="detail-section"><h3>About Company</h3><p class="muted">${esc(detail.about)}</p></div>` : ''}

    ${detail?.peers?.length ? `
      <div class="detail-section">
        <h3>Listed Peers</h3>
        <table class="data-table" style="min-width:0">
          <thead><tr><th>Company</th><th class="r">EPS</th><th class="r">P/E</th><th class="r">RoNW %</th></tr></thead>
          <tbody>${detail.peers.map((p) => `<tr><td>${esc(p.name)}</td><td class="r num">${fmt(p.eps)}</td><td class="r num">${fmt(p.pe)}</td><td class="r num">${fmt(p.ronw)}</td></tr>`).join('')}</tbody>
        </table>
      </div>
    ` : ''}

    <div class="detail-section">
      <h3>External Links &amp; Allotment Check</h3>
      <div class="link-pills">
        ${ipo.registrar ? `<span class="link-pill">Registrar: <b>${esc(ipo.registrar)}</b></span>` : ''}
        ${regUrl ? `<a class="link-pill" href="${esc(regUrl)}" target="_blank" rel="noopener">Check Allotment ↗</a>` : ''}
        ${ipo.rhpUrl ? `<a class="link-pill" href="${esc(ipo.rhpUrl)}" target="_blank" rel="noopener">RHP Document ↗</a>` : ''}
        ${ipo.igUrl ? `<a class="link-pill" href="${esc(ipo.igUrl)}" target="_blank" rel="noopener">InvestorGain ↗</a>` : ''}
        ${ipo.iwUrl ? `<a class="link-pill" href="${esc(ipo.iwUrl)}" target="_blank" rel="noopener">IPOWatch ↗</a>` : ''}
        ${ipo.cgUrl ? `<a class="link-pill" href="${esc(ipo.cgUrl)}" target="_blank" rel="noopener">Chittorgarh ↗</a>` : ''}
        ${ipo.growwUrl ? `<a class="link-pill" href="${esc(ipo.growwUrl)}" target="_blank" rel="noopener">Groww ↗</a>` : ''}
        ${ipo.guruUrl ? `<a class="link-pill" href="${esc(ipo.guruUrl)}" target="_blank" rel="noopener">IPO Guru ↗</a>` : ''}
        ${ipo.website ? `<a class="link-pill" href="${esc(ipo.website)}" target="_blank" rel="noopener">Company Website ↗</a>` : ''}
      </div>
    </div>
  `;

  if (window.Chart) {
    const C = chartColors();
    if (history.length >= 2 && $('drawer-gmp-chart')) {
      state.drawerCharts.push(new Chart($('drawer-gmp-chart'), {
        type: 'line',
        data: {
          labels: history.map((h) => shortDate(h.t)),
          datasets: [{
            label: 'GMP (₹)',
            data: history.map((h) => h.gmp),
            borderColor: C.accent,
            backgroundColor: 'rgba(245,183,59,0.15)',
            fill: true,
            tension: 0.25,
          }],
        },
        options: {
          maintainAspectRatio: false,
          plugins: { legend: { display: false } },
          scales: {
            x: { grid: { display: false }, ticks: { color: C.muted } },
            y: { grid: { color: C.grid }, ticks: { color: C.muted, callback: (v) => `₹${v}` } },
          },
        },
      }));
    }
    if (detail?.financials?.length && $('drawer-fin-chart')) {
      state.drawerCharts.push(new Chart($('drawer-fin-chart'), {
        type: 'bar',
        data: {
          labels: detail.financials.map((f) => f.period),
          datasets: [
            { label: 'Revenue', data: detail.financials.map((f) => f.revenue), backgroundColor: C.info, borderRadius: 5 },
            { label: 'PAT', data: detail.financials.map((f) => f.pat), backgroundColor: C.up, borderRadius: 5 },
          ],
        },
        options: {
          maintainAspectRatio: false,
          plugins: { legend: { labels: { color: C.muted } } },
          scales: {
            x: { grid: { display: false }, ticks: { color: C.muted } },
            y: { grid: { color: C.grid }, ticks: { color: C.muted } },
          },
        },
      }));
    }
  }
}

function closeDrawer() {
  $('scrim').hidden = true;
  $('drawer').hidden = true;
  state.activeIpoKey = null;
}

function updateDrawerActionButtons(key) {
  const watched = state.watch.has(key);
  const compared = state.compare.includes(key);
  $('drawer-watch').textContent = watched ? '★ Watching' : '☆ Watch';
  $('drawer-watch').classList.toggle('active-toggle', watched);
  $('drawer-compare').textContent = compared ? '✓ In Compare' : '⇄ Compare';
  $('drawer-compare').classList.toggle('active-toggle', compared);
}

function toggleWatch(key) {
  if (state.watch.has(key)) state.watch.delete(key);
  else state.watch.add(key);
  writeLS(LS.watch, [...state.watch]);
  renderTable();
  if (state.activeIpoKey === key) updateDrawerActionButtons(key);
  if (state.view === 'portfolio') renderPortfolio();
}

function toggleCompare(key) {
  const idx = state.compare.indexOf(key);
  if (idx >= 0) state.compare.splice(idx, 1);
  else {
    if (state.compare.length >= 3) {
      toast('Compare holds up to 3 IPOs. Remove one first.');
      return;
    }
    state.compare.push(key);
  }
  writeLS(LS.compare, state.compare);
  $('compare-count').textContent = state.compare.length;
  if (state.activeIpoKey === key) updateDrawerActionButtons(key);
  if (state.view === 'compare') renderCompare();
}

function renderAll() {
  renderStatusPill();
  renderClosingBanner();
  renderKpis();
  renderBucketTabs();
  renderTable();
  renderLiveCalls();
  renderBoardCharts();
  populateCalculators();
  $('compare-count').textContent = state.compare.length;
  if (state.view === 'performance') renderPerformance();
  if (state.view === 'compare') renderCompare();
  if (state.view === 'portfolio') renderPortfolio();
  if (state.view === 'news') renderNewsAndMarket();
}

// ---------------------------------------------------------------------------
// Event Wiring
// ---------------------------------------------------------------------------

function init() {
  applyTheme(readLS(LS.theme, 'dark'));

  $('theme-btn').addEventListener('click', () => {
    const next = document.documentElement.getAttribute('data-theme') === 'dark' ? 'light' : 'dark';
    applyTheme(next);
  });

  document.querySelectorAll('.nav-btn').forEach((btn) => {
    btn.addEventListener('click', () => switchView(btn.dataset.view));
  });

  $('bucket-tabs').addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-bucket]');
    if (!btn) return;
    state.bucket = btn.dataset.bucket;
    renderBucketTabs();
    renderTable();
  });

  $('board-filter').addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-board]');
    if (!btn) return;
    state.board = btn.dataset.board;
    $('board-filter').querySelectorAll('button').forEach((b) => b.setAttribute('aria-pressed', String(b === btn)));
    renderBucketTabs();
    renderTable();
  });

  $('search-input').addEventListener('input', (e) => {
    state.q = e.target.value;
    renderBucketTabs();
    renderTable();
  });

  $('ipo-thead').addEventListener('click', (e) => {
    const th = e.target.closest('th.sortable');
    if (!th) return;
    const col = th.dataset.sort;
    if (state.sort.col === col) state.sort.dir *= -1;
    else state.sort = { col, dir: col === 'name' ? 1 : -1 };
    renderTable();
  });

  $('ipo-tbody').addEventListener('click', (e) => {
    const star = e.target.closest('button[data-watch]');
    if (star) {
      e.stopPropagation();
      toggleWatch(star.dataset.watch);
      return;
    }
    const row = e.target.closest('tr[data-key]');
    if (row) openDrawer(row.dataset.key);
  });

  $('perf-tbody').addEventListener('click', (e) => {
    const row = e.target.closest('tr[data-key]');
    if (row) openDrawer(row.dataset.key);
  });
  $('calls-tbody').addEventListener('click', (e) => {
    const row = e.target.closest('tr[data-key]');
    if (row) openDrawer(row.dataset.key);
  });
  $('calls-board-filter').addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-cboard]');
    if (!btn) return;
    state.callsBoard = btn.dataset.cboard;
    $('calls-board-filter').querySelectorAll('button').forEach((b) => b.setAttribute('aria-pressed', String(b === btn)));
    renderLiveCalls();
  });
  $('perf-search').addEventListener('input', (e) => { state.perfQ = e.target.value; renderPerformance(); });
  $('perf-sort').addEventListener('change', (e) => { state.perfSort = e.target.value; renderPerformance(); });
  $('bt-preset').addEventListener('change', renderBacktester);
  $('bt-accounts').addEventListener('input', renderBacktester);

  $('calc-ipo').addEventListener('change', renderCalculator);
  $('calc-lots').addEventListener('input', renderCalculator);
  $('calc-custom-pct').addEventListener('input', renderCalculator);

  $('clear-compare').addEventListener('click', () => {
    state.compare = [];
    writeLS(LS.compare, []);
    renderCompare();
  });
  $('compare-grid').addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-remove-compare]');
    if (btn) toggleCompare(btn.dataset.removeCompare);
  });

  $('pan-form').addEventListener('submit', (e) => {
    e.preventDefault();
    const label = $('pan-label').value.trim();
    const pan = $('pan-code').value.trim().toUpperCase();
    if (!label) return;
    state.profiles.push({ label, pan });
    writeLS(LS.profiles, state.profiles);
    $('pan-label').value = '';
    $('pan-code').value = '';
    renderPortfolio();
  });
  $('pan-list').addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-del-profile]');
    if (!btn) return;
    state.profiles.splice(Number(btn.dataset.delProfile), 1);
    writeLS(LS.profiles, state.profiles);
    renderPortfolio();
  });

  $('watchlist-cards').addEventListener('click', (e) => {
    const card = e.target.closest('[data-key]');
    if (card) openDrawer(card.dataset.key);
  });

  $('app-form').addEventListener('submit', (e) => {
    e.preventDefault();
    state.apps.unshift({
      key: $('app-ipo').value,
      profile: $('app-profile').value,
      lots: Number($('app-lots').value) || 1,
      status: $('app-status').value,
      note: $('app-note').value.trim(),
    });
    writeLS(LS.apps, state.apps);
    $('app-note').value = '';
    renderPortfolio();
    toast('Application saved locally');
  });
  $('apps-list').addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-del-app]');
    if (!btn) return;
    state.apps.splice(Number(btn.dataset.delApp), 1);
    writeLS(LS.apps, state.apps);
    renderPortfolio();
  });
  $('export-apps').addEventListener('click', () => {
    const blob = new Blob([JSON.stringify({ profiles: state.profiles, apps: state.apps, watch: [...state.watch] }, null, 2)], { type: 'application/json' });
    const a = Object.assign(document.createElement('a'), { href: URL.createObjectURL(blob), download: 'ipo-portfolio-backup.json' });
    a.click();
  });

  $('scrim').addEventListener('click', closeDrawer);
  $('drawer-close').addEventListener('click', closeDrawer);
  $('drawer-watch').addEventListener('click', () => state.activeIpoKey && toggleWatch(state.activeIpoKey));
  $('drawer-compare').addEventListener('click', () => state.activeIpoKey && toggleCompare(state.activeIpoKey));
  $('drawer-ics').addEventListener('click', () => {
    const ipo = (state.data?.ipos || []).find((i) => i.key === state.activeIpoKey);
    if (!ipo) return;
    const blob = new Blob([buildIcs(ipo)], { type: 'text/calendar' });
    const a = Object.assign(document.createElement('a'), { href: URL.createObjectURL(blob), download: `${ipo.slug || ipo.key}.ics` });
    a.click();
  });

  $('refresh-btn').addEventListener('click', async () => {
    if (state.mode === 'static') {
      toast('Static mode: run "pnpm run fetch" or start the Node server for live refresh.');
      return;
    }
    const btn = $('refresh-btn');
    btn.classList.add('loading');
    try {
      await fetchJson('/api/refresh', { method: 'POST', headers: { 'x-ipo-refresh': '1' } });
      toast('Live refresh started across NSE, InvestorGain, IPOWatch & News…');
      setTimeout(loadDashboard, 5000);
      setTimeout(loadDashboard, 12000);
    } catch (err) {
      toast(`Refresh failed: ${err.message}`);
    } finally {
      setTimeout(() => btn.classList.remove('loading'), 1500);
    }
  });

  $('sync-sources-btn').addEventListener('click', async () => {
    if (state.mode === 'static') return;
    try {
      const res = await fetchJson('/api/sync-sources', { method: 'POST', headers: { 'x-ipo-refresh': '1' } });
      toast(`Re-synced ${res.count} IPOs from local source repos`);
      await loadDashboard();
    } catch (err) {
      toast(`Sync failed: ${err.message}`);
    }
  });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !$('drawer').hidden) closeDrawer();
  });

  loadDashboard();
}

init();
