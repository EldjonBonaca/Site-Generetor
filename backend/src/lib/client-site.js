/**
 * The website a client already has, read as material for the new one: the texts of its main pages (who
 * the business is, what each service consists of…), which the AI rewrites, and the photos it shows, which
 * the user chooses from. Only public pages of that one site are read (safeGet: no private addresses), a
 * few of them, the ones a visitor reaches from its Home page.
 */
import { parse } from 'node-html-parser';
import { referenceUrl, safeGet } from '../templates/reference.js';
import { badRequest } from './util.js';
import { imagesOfPage, MAX_FOUND } from './photo-import.js';

/** Pages read at most (the Home page + the ones linked from it). */
export const MAX_SITE_PAGES = 8;
/** Text kept: of one page, and of the whole site (it is sent to the AI with every page it writes). */
export const MAX_PAGE_TEXT = 2500;
export const MAX_SITE_TEXT = 12000;
const MAX_PAGE_BYTES = 3_000_000;

/** Pages worth reading first: who the business is, its services, its contacts (Italian and English names). */
const USEFUL = /chi-?siamo|about|azienda|storia|team|staff|studio|serviz|service|prodott|product|lavori|attivit|trattament|special|contatt|contact|dove-?siamo/i;
/** Pages that hold nothing about the business. */
const USELESS = /privacy|cookie|informativa|trattamento-dati|gdpr|category|categoria|blog|news|termini|terms|condizioni|legal|login|wp-admin|wp-login|carrello|cart|checkout|account|feed|tag\/|author\/|\?|#|\.(pdf|jpe?g|png|webp|gif|svg|zip|docx?|xlsx?)$/i;
/** Parts of a page that are not its text. */
const CHROME = 'script, style, noscript, template, svg, iframe, form, nav, header, footer, aside, select, button, [role="navigation"], [role="banner"], [role="contentinfo"], [aria-hidden="true"], .cookie, .cookies, #cookie-notice, .menu, .breadcrumb, .breadcrumbs';
const TEXT_BLOCKS = 'h1, h2, h3, h4, p, li, blockquote, dt, dd, figcaption, td';

const clean = (text) =>
  String(text || '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&#0?39;|&apos;|&rsquo;|&lsquo;/gi, "'")
    .replace(/&quot;|&ldquo;|&rdquo;/gi, '"')
    .replace(/&[a-z]+;|&#\d+;/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();

/** Lines that are interface, not content (cookie banners, "read more", copyright lines). */
const NOISE = /^(leggi (di più|tutto)|read more|scopri di più|continua|menu|home|cerca|search|accetta|accept|rifiuta|chiudi|close|©|copyright|tutti i diritti|all rights reserved|p\.? ?iva|cookie|privacy)/i;

/**
 * The text of a page: its title and, in order, its headings (marked "#") and paragraphs, without menus,
 * forms, header and footer. A line already seen (on this or another page: `seen`) is left out.
 */
export function textOfPage(html, seen = new Set()) {
  const root = parse(html);
  const title = clean(root.querySelector('h1')?.text || root.querySelector('title')?.text || '').slice(0, 120);
  for (const el of root.querySelectorAll(CHROME)) el.remove();
  const lines = [];
  for (const el of root.querySelectorAll(TEXT_BLOCKS)) {
    // A block that holds other blocks (a list item with paragraphs) is read through them
    if (el.querySelector(TEXT_BLOCKS)) continue;
    const text = clean(el.text);
    const heading = /^h[1-4]$/i.test(el.tagName);
    if (text.length < (heading ? 3 : 25) || NOISE.test(text)) continue;
    const key = text.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    lines.push(heading ? `# ${text}` : text);
  }
  // Headings left without text under them say nothing
  const kept = lines.filter((line, i) => !line.startsWith('# ') || (lines[i + 1] && !lines[i + 1].startsWith('# ')));
  return { title, text: kept.join('\n').slice(0, MAX_PAGE_TEXT) };
}

/** Links of a page to other pages of the same site: the useful ones first, each once, in the order of the page. */
export function internalLinks(html, base) {
  const root = parse(html);
  const home = new URL(base);
  const host = home.hostname.replace(/^www\./, '');
  const found = new Map();
  for (const a of root.querySelectorAll('a[href]')) {
    let url;
    try {
      url = new URL(a.getAttribute('href').trim(), base);
    } catch {
      continue;
    }
    if (!/^https?:$/.test(url.protocol) || url.hostname.replace(/^www\./, '') !== host) continue;
    const path = url.pathname.replace(/\/+$/, '') || '/';
    if (path === '/' || path === (home.pathname.replace(/\/+$/, '') || '/') || USELESS.test(url.pathname + url.search + url.hash)) continue;
    // Pages deep in the site (single articles, products) are not the presentation of the business
    if (path.split('/').filter(Boolean).length > 2) continue;
    if (!found.has(path)) found.set(path, { url: `${url.origin}${url.pathname}`, useful: USEFUL.test(path) || USEFUL.test(clean(a.text)) });
  }
  const list = [...found.values()];
  return [...list.filter((l) => l.useful), ...list.filter((l) => !l.useful)].map((l) => l.url);
}

/**
 * Read the website of a client.
 * @param {string} address  its address (the Home page)
 * @param {{ texts?: boolean, photos?: boolean, fetchImpl?, lookup? }} opts  what to take
 * @returns {Promise<{ url, pages: [{ url, title, chars }], text, images: [{ url, width, height }], failed: number }>}
 */
export async function readClientSite(address, { texts = true, photos = true, ...net } = {}) {
  const start = referenceUrl(address);
  const get = (url) => safeGet(url, { ...net, maxBytes: MAX_PAGE_BYTES, accept: 'text/html,application/xhtml+xml' });
  const first = await get(start);
  if (!/html/i.test(first.type || 'text/html')) throw badRequest('This address is not a web page.');
  const queue = internalLinks(first.text, first.url.href).slice(0, MAX_SITE_PAGES - 1);
  const loaded = [{ url: first.url.href, html: first.text }];
  let failed = 0;
  // A few at a time: a small site is not put under load
  for (let i = 0; i < queue.length; i += 3) {
    const batch = await Promise.all(
      queue.slice(i, i + 3).map((url) =>
        get(new URL(url))
          .then((res) => (/html/i.test(res.type || 'text/html') ? { url: res.url.href, html: res.text } : null))
          .catch(() => null)
      )
    );
    for (const page of batch) {
      if (page && !loaded.some((p) => p.url === page.url)) loaded.push(page);
      else if (!page) failed++;
    }
  }

  const pages = [];
  const parts = [];
  const seen = new Set();
  const found = new Map();
  for (const page of loaded) {
    let chars = 0;
    let title = '';
    if (texts) {
      const read = textOfPage(page.html, seen);
      title = read.title;
      chars = read.text.length;
      if (read.text) parts.push(`=== ${read.title || 'Page'} (${new URL(page.url).pathname}) ===\n${read.text}`);
    }
    if (photos) for (const img of imagesOfPage(page.html, page.url)) if (!found.has(img.url)) found.set(img.url, img);
    pages.push({ url: page.url, title, chars });
  }
  return { url: first.url.href, pages, text: parts.join('\n\n').slice(0, MAX_SITE_TEXT), images: [...found.values()].slice(0, MAX_FOUND), failed };
}
