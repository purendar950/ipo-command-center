#!/usr/bin/env node
// Unified Indian IPO Command Center server (Node >= 20, zero runtime dependencies)

import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { FILES, readJson } from '../lib/store.mjs';
import { runLiveFetch } from './fetch.mjs';
import { runNotify } from './notify.mjs';
import { runSyncSources } from './sync-sources.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PUBLIC_DIR = path.join(ROOT, 'public');
const PORT = Number(process.env.PORT) || 3880;
const HOST = process.env.HOST || '127.0.0.1';
const REFRESH_HOURS = Number(process.env.REFRESH_HOURS) || 3;

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
};

let refreshPromise = null;
function triggerRefresh() {
  if (!refreshPromise) {
    refreshPromise = runLiveFetch({ log: console.log })
      .then(() => runNotify({ log: console.log }))
      .catch((err) => console.error('[server] live fetch failed:', err.message))
      .finally(() => { refreshPromise = null; });
  }
  return refreshPromise;
}

function send(res, code, body, contentType = 'application/json; charset=utf-8') {
  res.writeHead(code, {
    'Content-Type': contentType,
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body));
}

function buildDashboardPayload() {
  const iposDoc = readJson(FILES.ipos, { updatedAt: null, count: 0, accuracy: { count: 0, rows: [] }, ipos: [] });
  const news = readJson(FILES.news, { updatedAt: null, items: [] });
  const market = readJson(FILES.market, null);
  const corporate = readJson(FILES.corporate, null);
  const health = readJson(FILES.health, null);
  return {
    ok: true,
    mode: 'server',
    refreshing: !!refreshPromise,
    updatedAt: iposDoc.updatedAt,
    count: iposDoc.count ?? iposDoc.ipos?.length ?? 0,
    accuracy: iposDoc.accuracy || { count: 0, rows: [] },
    ipos: iposDoc.ipos || [],
    news,
    market,
    corporate,
    health,
  };
}

export function createServer() {
  return http.createServer(async (req, res) => {
    const url = new URL(req.url, `http://${req.headers.host || '127.0.0.1'}`);
    try {
      if (req.method === 'GET' && url.pathname === '/api/health') {
        return send(res, 200, { ok: true, refreshing: !!refreshPromise, health: readJson(FILES.health, null) });
      }
      if (req.method === 'GET' && url.pathname === '/api/dashboard') {
        return send(res, 200, buildDashboardPayload());
      }
      const m = /^\/api\/ipo\/([a-z0-9-]+)$/i.exec(url.pathname);
      if (req.method === 'GET' && m) {
        const key = m[1];
        const iposDoc = readJson(FILES.ipos, { ipos: [] });
        const ipo = (iposDoc.ipos || []).find((i) => i.key === key || i.slug === key);
        if (!ipo) return send(res, 404, { ok: false, error: 'IPO not found' });
        const details = readJson(FILES.details, {});
        const history = readJson(FILES.history, {});
        return send(res, 200, {
          ok: true,
          ipo,
          detail: details[ipo.key] || null,
          history: history[ipo.key] || [],
        });
      }
      if (req.method === 'POST' && url.pathname === '/api/refresh') {
        if (req.headers['x-ipo-refresh'] !== '1') return send(res, 403, { error: 'missing header' });
        triggerRefresh();
        return send(res, 202, { ok: true, refreshing: true });
      }
      if (req.method === 'POST' && url.pathname === '/api/sync-sources') {
        if (req.headers['x-ipo-refresh'] !== '1') return send(res, 403, { error: 'missing header' });
        const out = runSyncSources();
        return send(res, 200, { ok: true, ...out });
      }
      if (req.method !== 'GET') return send(res, 405, { error: 'Method not allowed' });

      // Static files: /data/* or public/*
      if (url.pathname.startsWith('/data/')) {
        const rel = decodeURIComponent(url.pathname.slice('/data/'.length));
        const dataRoot = path.join(ROOT, 'data');
        const file = path.resolve(dataRoot, rel);
        if (!file.startsWith(dataRoot + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
          return send(res, 404, { error: 'Not found' });
        }
        return send(res, 200, fs.readFileSync(file), 'application/json; charset=utf-8');
      }

      const rel = url.pathname === '/' ? 'index.html' : decodeURIComponent(url.pathname).replace(/^\/+/, '');
      const file = path.resolve(PUBLIC_DIR, rel);
      if (!file.startsWith(PUBLIC_DIR + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
        return send(res, 404, 'Not found', 'text/plain; charset=utf-8');
      }
      return send(res, 200, fs.readFileSync(file), MIME[path.extname(file)] || 'application/octet-stream');
    } catch (err) {
      console.error('[server]', err);
      return send(res, 500, { ok: false, error: err.message });
    }
  });
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const server = createServer();
  server.listen(PORT, HOST, () => {
    console.log(`[ipo-command-center] http://${HOST}:${PORT}`);
    const iposDoc = readJson(FILES.ipos, {});
    const ageMs = Date.now() - (Date.parse(iposDoc.updatedAt || 0) || 0);
    if (!iposDoc.ipos?.length) {
      try { runSyncSources(); } catch {}
    } else if (ageMs > REFRESH_HOURS * 36e5) {
      triggerRefresh();
    }
    setInterval(triggerRefresh, REFRESH_HOURS * 36e5).unref();
  });
}
