import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const DATA_DIR = process.env.IPO_DATA_DIR || path.join(ROOT, 'data');

export const FILES = {
  ipos: 'ipos.json',
  details: 'details.json',
  history: 'gmp-history.json',
  news: 'news.json',
  market: 'market.json',
  corporate: 'corporate.json',
  health: 'source-health.json',
  archive: 'backtest-archive.json',
  notifyState: 'notify-state.json',
};

export function readJson(name, fallback = null, dir = DATA_DIR) {
  try {
    return JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8'));
  } catch (err) {
    if (err.code === 'ENOENT') return fallback;
    throw new Error(`${name} is invalid JSON: ${err.message}`);
  }
}

export function writeJson(name, data, dir = DATA_DIR) {
  fs.mkdirSync(dir, { recursive: true });
  const target = path.join(dir, name);
  const tmp = `${target}.tmp-${process.pid}-${Date.now()}`;
  try {
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n', 'utf8');
    fs.renameSync(tmp, target);
  } catch (err) {
    try { fs.unlinkSync(tmp); } catch {}
    throw err;
  }
}
