// Shared browser helpers: INR formatting, dates, allotment odds, registrar links, and ICS calendar export.

export const REGISTRAR_LINKS = {
  'Link Intime / MUFG': 'https://in.mpms.mufg.com/Initial_Offer/public-issues.html',
  'MUFG Intime': 'https://in.mpms.mufg.com/Initial_Offer/public-issues.html',
  'Link Intime': 'https://linkintime.co.in/MIPO/Ipoallotment.html',
  'KFintech': 'https://ipostatus.kfintech.com/',
  'KFin Technologies': 'https://ipostatus.kfintech.com/',
  'Bigshare': 'https://ipo.bigshareonline.com/IPO_Status.html',
  'Skyline': 'https://www.skylinerta.com/ipo.php',
  'Purva': 'https://www.purvashare.com/queries/ipo-allotment-status/',
  'Cameo': 'https://ipostatus.cameoindia.com/',
  'Maashitla': 'https://maashitla.com/allotment-status/public-issues',
  'BSE Allotment': 'https://www.bseindia.com/investors/appli_check.aspx',
};

const inr = new Intl.NumberFormat('en-IN', { maximumFractionDigits: 2 });
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export const num = (v) => {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(String(v).replace(/[₹,×x%\s]/g, ''));
  return Number.isFinite(n) ? n : null;
};

export const esc = (s) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

export const fmt = (v, suffix = '') => {
  const n = num(v);
  return n === null ? '—' : `${inr.format(n)}${suffix}`;
};

export const rupee = (v) => {
  const n = num(v);
  if (n === null) return '—';
  return `${n < 0 ? '−' : ''}₹${inr.format(Math.abs(n))}`;
};

export const signedRupee = (v) => {
  const n = num(v);
  if (n === null) return '—';
  return `${n > 0 ? '+' : n < 0 ? '−' : ''}₹${inr.format(Math.abs(Math.round(n)))}`;
};

export const crore = (v) => {
  const n = num(v);
  return n === null ? '—' : `₹${inr.format(n)} Cr`;
};

export const times = (v) => {
  const n = num(v);
  return n === null ? '—' : `${inr.format(n)}×`;
};

export const pct = (v, sign = true) => {
  const n = num(v);
  if (n === null) return '—';
  return `${sign && n > 0 ? '+' : ''}${inr.format(n)}%`;
};

export const tone = (v) => {
  const n = num(v);
  if (n === null || n === 0) return 'flat';
  return n > 0 ? 'up' : 'down';
};

export const shortDate = (iso) => {
  if (!iso || !/^\d{4}-\d{2}-\d{2}/.test(iso)) return '—';
  const [, m, d] = iso.slice(0, 10).split('-').map(Number);
  return `${d} ${MONTHS[m - 1]}`;
};

export const dateRange = (a, b) => {
  if (!a && !b) return 'TBA';
  if (!a || !b) return `${shortDate(a)} – ${shortDate(b)}`;
  return a.slice(0, 7) === b.slice(0, 7)
    ? `${Number(a.slice(8, 10))}–${shortDate(b)}`
    : `${shortDate(a)} – ${shortDate(b)}`;
};

export const whenIST = (iso) => {
  if (!iso) return '—';
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return '—';
  return dt.toLocaleString('en-IN', {
    day: 'numeric',
    month: 'short',
    hour: 'numeric',
    minute: '2-digit',
    timeZone: 'Asia/Kolkata',
  }) + ' IST';
};

export const chanceText = (p) => {
  if (p === null || p === undefined) return '—';
  if (p >= 0.995) return '100%';
  if (p >= 0.1) return `${Math.round(p * 100)}%`;
  if (p >= 0.01) return `${(p * 100).toFixed(1)}%`;
  if (p >= 0.001) return `${(p * 100).toFixed(2)}%`;
  return '<0.1%';
};

export const oneIn = (x) => {
  const n = num(x);
  if (n === null) return '';
  if (n <= 1) return 'Full allotment';
  return `~1 in ${n < 10 ? n.toFixed(1).replace(/\.0$/, '') : inr.format(Math.round(n))}`;
};

export const initials = (name) =>
  String(name || '?').split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]).join('').toUpperCase();

export function resolveRegistrarUrl(ipo) {
  if (ipo.allotmentUrl) return ipo.allotmentUrl;
  const reg = String(ipo.registrar || '').toLowerCase();
  if (!reg) return null;
  for (const [k, url] of Object.entries(REGISTRAR_LINKS)) {
    if (reg.includes(k.toLowerCase().split(' ')[0])) return url;
  }
  return null;
}

export function buildIcs(ipo) {
  const events = [
    { kind: 'open', date: ipo.openDate, label: `${ipo.name} IPO Opens` },
    { kind: 'close', date: ipo.closeDate, label: `${ipo.name} IPO Closes (Last Day)` },
    { kind: 'allot', date: ipo.allotmentDate, label: `${ipo.name} IPO Allotment` },
    { kind: 'list', date: ipo.listingDate, label: `${ipo.name} IPO Listing` },
  ].filter((e) => /^\d{4}-\d{2}-\d{2}$/.test(e.date || ''));

  const escIcs = (s) => String(s || '').replace(/\\/g, '\\\\').replace(/\r?\n/g, '\\n').replace(/,/g, '\\,').replace(/;/g, '\\;');
  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
  const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//IPO Command Center//EN', 'CALSCALE:GREGORIAN'];
  for (const ev of events) {
    const next = new Date(`${ev.date}T00:00:00Z`);
    next.setUTCDate(next.getUTCDate() + 1);
    lines.push(
      'BEGIN:VEVENT',
      `UID:${ipo.key}-${ev.kind}-${ev.date}@ipo-command-center`,
      `DTSTAMP:${stamp}`,
      `DTSTART;VALUE=DATE:${ev.date.replace(/-/g, '')}`,
      `DTEND;VALUE=DATE:${next.toISOString().slice(0, 10).replace(/-/g, '')}`,
      `SUMMARY:${escIcs(ev.label)}`,
      'DESCRIPTION:Verify dates with issuer or registrar.',
      'END:VEVENT',
    );
  }
  lines.push('END:VCALENDAR');
  return lines.join('\r\n') + '\r\n';
}
