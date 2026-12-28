#!/usr/bin/env node
// Sends Telegram notifications when an open IPO reaches APPLY or LOTTERY ("Apply · lottery").
// Deduplicated via data/notify-state.json so each IPO notifies once when it turns Apply.
//
// Usage:
//   node scripts/notify.mjs --dry-run
//   TELEGRAM_BOT_TOKEN=... TELEGRAM_CHAT_ID=... node scripts/notify.mjs

import { FILES, readJson, writeJson } from '../lib/store.mjs';

const TARGET_CALLS = new Set(['APPLY', 'LOTTERY']);
const DASHBOARD_URL = process.env.DASHBOARD_URL || 'https://ipo-dashboard-gamma.vercel.app';
const PRUNE_DAYS = 45;

const escHtml = (s) =>
  String(s ?? '').replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));

const inr = new Intl.NumberFormat('en-IN', { maximumFractionDigits: 2 });
const rupee = (v) => (v == null || !Number.isFinite(Number(v)) ? '—' : `₹${inr.format(Number(v))}`);

export function findApplyAlerts(ipos = [], state = { sent: {} }, { force = false } = {}) {
  const sent = state?.sent || {};
  const alerts = [];
  for (const ipo of ipos) {
    if (ipo.bucket !== 'open') continue;
    const label = ipo.decision?.label;
    if (!TARGET_CALLS.has(label)) continue;
    if (!force && sent[ipo.key]) continue;
    alerts.push(ipo);
  }
  return alerts;
}

export function formatTelegramMessage(ipo) {
  const d = ipo.decision || {};
  const icon = d.label === 'APPLY' ? '🟢' : '🎟️';
  const callText = d.shortLabel || d.label;
  const priceBand =
    ipo.priceMin && ipo.priceMax && ipo.priceMin !== ipo.priceMax
      ? `${rupee(ipo.priceMin)}–${inr.format(ipo.priceMax)}`
      : rupee(ipo.issuePrice ?? ipo.priceMax);

  const gmpLine =
    ipo.gmp != null
      ? `${rupee(ipo.gmp)} (${ipo.gmpPct >= 0 ? '+' : ''}${ipo.gmpPct}%)${ipo.profitPerLotGmp != null ? ` · Est. +${rupee(ipo.profitPerLotGmp)}/lot` : ''}`
      : '—';

  const rOdds = ipo.allotment?.retail;
  const subParts = [];
  if (ipo.subscription?.total != null) subParts.push(`${ipo.subscription.total}× total`);
  if (rOdds?.times != null) {
    subParts.push(rOdds.probability >= 0.99 ? 'near certain retail odds' : `~1 in ${Math.round(rOdds.times)} retail`);
  }

  const lines = [
    `${icon} <b>IPO Call: ${escHtml(callText)}</b>`,
    `<b>${escHtml(ipo.name)}</b> (${escHtml(ipo.board)})`,
    `Score: <b>${d.score ?? '—'}/100</b> (Grade ${d.grade ?? '—'}/5)`,
    `GMP: ${escHtml(gmpLine)}`,
    `Price: ${escHtml(priceBand)} · Min: ${escHtml(rupee(ipo.minInvestment))}`,
  ];
  if (subParts.length) lines.push(`Demand: ${escHtml(subParts.join(' · '))}`);
  if (d.expectedPerBid != null) lines.push(`Expected/bid: +${escHtml(rupee(d.expectedPerBid))}`);
  lines.push(ipo.closingToday ? `⏰ <b>Closes TODAY (5:00 PM IST)</b>` : `Closes: ${escHtml(ipo.closeDate || 'TBA')}`);

  const topReasons = (d.reasons || []).slice(0, 3);
  if (topReasons.length) {
    lines.push('');
    for (const r of topReasons) lines.push(`${escHtml(r.impact)} ${escHtml(r.text)}`);
  }
  lines.push('', `<a href="${escHtml(DASHBOARD_URL)}">Open IPO Command Center</a>`);
  return lines.join('\n');
}

async function sendTelegram(botToken, chatId, text) {
  const url = `https://api.telegram.org/bot${encodeURIComponent(botToken)}/sendMessage`;
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      chat_id: chatId,
      text,
      parse_mode: 'HTML',
      disable_web_page_preview: true,
    }),
    signal: AbortSignal.timeout(15000),
  });
  if (!res.ok) {
    const body = await res.text().catch(() => '');
    throw new Error(`Telegram HTTP ${res.status}: ${body.slice(0, 200)}`);
  }
  return res.json();
}

export async function runNotify({ dryRun = false, force = false, log = console.log } = {}) {
  const iposDoc = readJson(FILES.ipos, { ipos: [] });
  const state = readJson(FILES.notifyState, { sent: {} });
  state.sent ||= {};

  const alerts = findApplyAlerts(iposDoc.ipos || [], state, { force });
  if (!alerts.length) {
    log('[notify] No new APPLY / LOTTERY open IPOs to notify.');
    return { sentCount: 0, alerts: [] };
  }

  const botToken = process.env.TELEGRAM_BOT_TOKEN?.trim();
  const chatId = process.env.TELEGRAM_CHAT_ID?.trim();
  if (!dryRun && (!botToken || !chatId)) {
    log(`[notify] ${alerts.length} Apply alert(s) ready, but TELEGRAM_BOT_TOKEN / TELEGRAM_CHAT_ID not set; skipping send.`);
    return { sentCount: 0, skippedNoCreds: true, alerts: alerts.map((a) => a.name) };
  }

  let sentCount = 0;
  for (const ipo of alerts) {
    const msg = formatTelegramMessage(ipo);
    if (dryRun) {
      log(`--- DRY RUN (${ipo.key}) ---\n${msg}\n`);
      continue;
    }
    await sendTelegram(botToken, chatId, msg);
    state.sent[ipo.key] = {
      sentAt: new Date().toISOString(),
      call: ipo.decision?.label,
      closeDate: ipo.closeDate || null,
      name: ipo.name,
    };
    sentCount++;
    log(`[notify] Sent Telegram alert for ${ipo.name} (${ipo.decision?.shortLabel})`);
  }

  if (!dryRun) {
    const cutoff = Date.now() - PRUNE_DAYS * 86400000;
    for (const [k, v] of Object.entries(state.sent)) {
      if (Date.parse(v.sentAt || 0) < cutoff) delete state.sent[k];
    }
    writeJson(FILES.notifyState, state);
  }
  return { sentCount, alerts: alerts.map((a) => a.name) };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const args = new Set(process.argv.slice(2));
  runNotify({
    dryRun: args.has('--dry-run'),
    force: args.has('--force'),
  }).catch((err) => {
    console.error('[notify] fatal:', err.message);
    process.exitCode = 1;
  });
}
