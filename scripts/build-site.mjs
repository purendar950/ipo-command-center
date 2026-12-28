#!/usr/bin/env node
// Builds a static deployable bundle into site/ (for GitHub Pages / Vercel).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SITE = path.join(ROOT, 'site');

fs.rmSync(SITE, { recursive: true, force: true });
fs.mkdirSync(SITE, { recursive: true });
fs.cpSync(path.join(ROOT, 'public'), SITE, { recursive: true });
fs.cpSync(path.join(ROOT, 'data'), path.join(SITE, 'data'), { recursive: true });

console.log(`[build] Static site written to ${SITE}`);
