/**
 * Project context + page plan shared by the generation runner, the exporter and the API.
 * The Elementor documents of a project are built from its template (templates/builder.js), or from
 * its Template Kit (kits/site.js).
 */
import path from 'node:path';
import { get, all, parseJson } from '../db/index.js';
import { config } from '../config.js';
import { canUseProvider } from '../lib/owner.js';
import { analyzeDocument } from '../elementor/analyze.js';
import { buildSite } from '../templates/builder.js';
import { buildKitSite, kitLayoutSignatures } from '../kits/site.js';
import { effectiveRoles } from '../kits/analysis.js';
import { loadDemoImages } from '../kits/demo-images.js';
import { sanitizeSpec } from '../templates/spec.js';
import { isValidEmail, isValidPhone, slugify, telHref } from '../lib/util.js';
import { galleryPool } from '../lib/images.js';
import { isGoogleMapsLink, siteMap } from '../lib/maps.js';
import { SOCIALS, isSocialUrl, socialLinks } from '../lib/socials.js';

/** The only pages of the site. Services are published as articles (role 'post'). */
export const SITE_PAGE_ROLES = ['home', 'about', 'services', 'gallery', 'contact'];
/** Documents built from the template: the 5 pages + the theme parts. */
export const TEMPLATE_ROLES = [...SITE_PAGE_ROLES, 'single_post', 'header', 'footer'];
const ROLE_ORDER = { home: 0, about: 1, services: 2, gallery: 3, contact: 4, post: 5, single_post: 6, header: 7, footer: 8 };

/** Page titles in the site language (slugs are derived from them: /chi-siamo/, /contatti/ ...). */
const PAGE_TITLES = {
  it: { home: 'Home', about: 'Chi Siamo', services: 'Servizi', gallery: 'Galleria', contact: 'Contatti', single_post: 'Articolo singolo', header: 'Header', footer: 'Footer' },
  en: { home: 'Home', about: 'About Us', services: 'Services', gallery: 'Gallery', contact: 'Contact', single_post: 'Single post', header: 'Header', footer: 'Footer' },
  es: { home: 'Inicio', about: 'Quiénes somos', services: 'Servicios', gallery: 'Galería', contact: 'Contacto', single_post: 'Entrada individual', header: 'Header', footer: 'Footer' },
  fr: { home: 'Accueil', about: 'À propos', services: 'Services', gallery: 'Galerie', contact: 'Contact', single_post: 'Article', header: 'Header', footer: 'Footer' },
  de: { home: 'Startseite', about: 'Über uns', services: 'Leistungen', gallery: 'Galerie', contact: 'Kontakt', single_post: 'Beitrag', header: 'Header', footer: 'Footer' },
  pt: { home: 'Início', about: 'Sobre nós', services: 'Serviços', gallery: 'Galeria', contact: 'Contactos', single_post: 'Artigo', header: 'Header', footer: 'Footer' },
};
const RIGHTS = { it: 'Tutti i diritti riservati.', en: 'All rights reserved.', es: 'Todos los derechos reservados.', fr: 'Tous droits réservés.', de: 'Alle Rechte vorbehalten.', pt: 'Todos os direitos reservados.' };
const MENU_NAME = { it: 'Menu principale', en: 'Main menu', es: 'Menú principal', fr: 'Menu principal', de: 'Hauptmenü', pt: 'Menu principal' };
const SERVICES_CATEGORY = { it: 'Servizi', en: 'Services', es: 'Servicios', fr: 'Services', de: 'Leistungen', pt: 'Serviços' };
const FORM_TITLE = { it: 'Modulo di contatto', en: 'Contact form', es: 'Formulario de contacto', fr: 'Formulaire de contact', de: 'Kontaktformular', pt: 'Formulário de contacto' };

export const pageTitle = (lang, role) => (PAGE_TITLES[lang] || PAGE_TITLES.en)[role];
export const servicesCategory = (lang) => SERVICES_CATEGORY[lang] || SERVICES_CATEGORY.en;
export const oneLine = (s) => String(s || '').replace(/\s*\n+\s*/g, ', ').trim();

/**
 * Contact form: always Contact Form 7. The contact page gets a placeholder shortcode (INSERIRE_ID)
 * that the WordPress plugin replaces with the form it creates.
 */
export function contactForm(ctx) {
  const title = FORM_TITLE[ctx.project.language] || FORM_TITLE.en;
  return { plugin: 'cf7', name: 'Contact Form 7', title, placeholder: `[contact-form-7 id="INSERIRE_ID" title="${title}"]` };
}

/** Exact size (px) of the Home hero and of the page subheader images: they are cropped to it. */
// carousel: the photos of the Home carousel, all of the same size so the slides line up
export const DEFAULT_CROP_SIZES = { hero: { width: 1920, height: 1080 }, subheader: { width: 1920, height: 600 }, carousel: { width: 900, height: 640 } };

/** Longest focus keyphrase (the one of Yoast SEO fits in the SEO title of 60 characters). */
export const KEYPHRASE_MAX = 60;

/**
 * Focus keyphrases typed by the user before the generation: { home | about | services | gallery | contact |
 * "service:<id of the service>": keyphrase }. Unknown keys and empty values are dropped.
 */
export function sanitizeKeyphrases(value) {
  const out = {};
  if (!value || typeof value !== 'object') return out;
  for (const [key, text] of Object.entries(value)) {
    if (!/^(home|about|services|gallery|contact|service:\d+)$/.test(key)) continue;
    const phrase = String(text ?? '').replace(/\s+/g, ' ').trim().slice(0, KEYPHRASE_MAX);
    if (phrase) out[key] = phrase;
  }
  return out;
}

/** Key of a page in the keyphrases of the settings (null: the page has no address, so no SEO). */
export const keyphraseKey = (page) => (page.slug === null || page.slug === undefined ? null : page.role === 'post' ? (page.serviceId ? `service:${page.serviceId}` : null) : page.role);

/** The focus keyphrase the user typed for a page ('' when the AI chooses it). */
export function ownKeyphrase(ctx, page) {
  const key = keyphraseKey(page);
  return (key && ctx.settings?.keyphrases?.[key]) || '';
}

export function defaultSettings(settings = {}) {
  return {
    subheaderPerPage: false,
    mapEmbed: true,
    menuName: '',
    ...settings,
    keyphrases: sanitizeKeyphrases(settings.keyphrases),
    image: { seoRename: true, maxWidth: 1920, convertWebp: true, quality: 82, ...DEFAULT_CROP_SIZES, ...(settings.image || {}) },
    generation: { providerId: null, ...(settings.generation || {}) },
  };
}

/** A saved template with its category (null when missing). */
export function loadTemplateRow(id) {
  const row = id
    ? get(
        `SELECT t.*, c.name AS category_name, c.description AS category_description
         FROM site_templates t JOIN template_categories c ON c.id = t.category_id WHERE t.id = ?`,
        id
      )
    : null;
  if (!row) return null;
  return {
    id: row.id,
    name: row.name,
    language: row.language,
    category: { id: row.category_id, name: row.category_name, description: row.category_description },
    spec: sanitizeSpec(parseJson(row.spec_json, {})),
  };
}

/** A Template Kit with its analysis and the role of each template (null when missing). */
export function loadKitRow(id) {
  const row = id ? get('SELECT * FROM template_kits WHERE id = ?', id) : null;
  if (!row) return null;
  const info = parseJson(row.info_json, { templates: [] });
  const analysis = parseJson(row.analysis_json, null);
  return {
    id: row.id,
    name: row.name,
    version: row.updated_at,
    dir: path.join(config.storageDir, row.dir),
    info,
    analysis,
    roles: effectiveRoles(info, analysis, parseJson(row.roles_json, {})),
    // Size and transparency of the demo images (null until they are measured)
    demoImages: loadDemoImages(path.join(config.storageDir, row.dir)),
  };
}

export function loadContext(projectId) {
  const project = get('SELECT * FROM projects WHERE id = ?', projectId);
  if (!project) return null;
  const settings = defaultSettings(parseJson(project.settings_json, {}));
  const services = all('SELECT * FROM services WHERE project_id = ? ORDER BY position, id', projectId);
  const images = all('SELECT * FROM images WHERE project_id = ? ORDER BY id', projectId);
  // A Template Kit replaces the category template
  const kit = loadKitRow(project.template_kit_id);
  const template = kit ? null : loadTemplateRow(project.template_id);
  const menuName = settings.menuName || MENU_NAME[project.language] || MENU_NAME.en;
  return { project, settings, services, images, template, kit, menu: { name: menuName, slug: slugify(menuName) } };
}

/** Country code added to a WhatsApp number written without one (by site language). */
const COUNTRY_CODE = { it: '39', es: '34', fr: '33', de: '49', pt: '351' };

/**
 * Number of the WhatsApp button (Joinchat wants digits only, with the country code), or null when
 * the button is off or the number is not valid: "+39 333 123 4567" / "0039…" / "333 123 4567" (Italian site) -> "393331234567".
 */
export function whatsappNumber(project) {
  if (project.whatsapp_enabled !== '1' || !isValidPhone(project.whatsapp_number)) return null;
  const raw = String(project.whatsapp_number).trim();
  const digits = raw.replace(/\D/g, '');
  if (raw.startsWith('+')) return digits;
  if (digits.startsWith('00')) return digits.slice(2);
  const code = COUNTRY_CODE[project.language];
  return code && !digits.startsWith(code) ? code + digits : digits;
}

/** Credit of the agency at the start of the default copyright line. */
const CREDIT = '<a href="https://localweb.it/" target="_blank" title="Local Web – Agenzia Web Marketing Milano">Local Web – Agenzia Web Marketing Milano</a>';
const CREATED_BY = { it: 'Creato da', en: 'Created by', es: 'Creado por', fr: 'Créé par', de: 'Erstellt von', pt: 'Criado por' };
const VAT = { it: 'P.IVA', en: 'VAT', es: 'NIF', fr: 'TVA', de: 'USt-IdNr.', pt: 'NIF' };
/** P.IVA shown while the project has none: easy to spot and replace. */
export const VAT_PLACEHOLDER = '123456';

const escapeText = (s) => String(s).replace(/&(?!#?\w+;)/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/**
 * Copyright typed by the user, as HTML: plain text plus links (<a href="https://…">, with target and
 * title); any other tag is removed, so the footer can show it as it is.
 */
export function sanitizeCopyright(text) {
  let open = false;
  return String(text)
    .split(/(<\/?a\b[^>]*>)/i)
    .map((part) => {
      if (/^<\/a/i.test(part)) {
        const out = open ? '</a>' : '';
        open = false;
        return out;
      }
      if (/^<a\b/i.test(part)) {
        const attr = (name) => part.match(new RegExp(`\\s${name}\\s*=\\s*("([^"]*)"|'([^']*)')`, 'i'))?.slice(2).find((v) => v !== undefined);
        const href = attr('href');
        if (open || !href || !/^https?:\/\//i.test(href)) return '';
        open = true;
        const title = attr('title');
        return `<a href="${escapeText(href).replace(/"/g, '&quot;')}"${attr('target') === '_blank' ? ' target="_blank" rel="noopener"' : ''}${title ? ` title="${escapeText(title).replace(/"/g, '&quot;')}"` : ''}>`;
      }
      return escapeText(part.replace(/<[^>]*>/g, ''));
    })
    .join('')
    .concat(open ? '</a>' : '')
    .trim();
}

/**
 * Copyright line (HTML): the one set by the user, or "Creato da Local Web… Copyrights © <year>
 * <site> - P.IVA <vat> | Tutti i diritti riservati." in the site language.
 */
export function copyrightText(project) {
  if (project.copyright?.trim()) return colorAgencyLink(sanitizeCopyright(project.copyright.trim()));
  const lang = project.language;
  const name = escapeText(project.site_name || '');
  const vat = escapeText(project.vat_number?.trim() || VAT_PLACEHOLDER);
  return colorAgencyLink(`${CREATED_BY[lang] || CREATED_BY.en} ${CREDIT} ${lang === 'it' ? 'Copyrights' : 'Copyright'} © ${new Date().getFullYear()} ${name} - ${VAT[lang] || VAT.en} ${vat} | ${RIGHTS[lang] || RIGHTS.en}`);
}

/**
 * The link to Local Web in the copyright takes the primary color of the site: the Elementor global
 * color "Primary", set by the generated templates and by the Template Kits alike.
 */
const AGENCY_LINK_STYLE = 'color:var(--e-global-color-primary);font-weight:600';
function colorAgencyLink(html) {
  return html.replace(/<a (href="https?:\/\/(?:www\.)?localweb\.it[^"]*")/gi, `<a style="${AGENCY_LINK_STYLE}" $1`);
}

/** Slug of a site page in the site language ('' for the home page). */
export const pageSlug = (lang, role) => (role === 'home' ? '' : slugify(pageTitle(lang, role)));

/** Data of the site the template is applied to (input of templates/builder.js). */
export function siteInfo(ctx) {
  const { project } = ctx;
  const lang = project.language;
  return {
    lang,
    siteName: project.site_name,
    phone: project.phone,
    phone2: project.phone2 || '',
    email: project.email,
    address: oneLine(project.address),
    // Map of the Contact page: the Google Business Profile listing, else the address (lib/maps.js)
    map: projectMap(project),
    mapLink: mapLink(project),
    copyright: copyrightText(project),
    hasLogo: ctx.images.some((i) => i.role === 'logo'),
    mapEmbed: ctx.settings.mapEmbed !== false,
    contactShortcode: contactForm(ctx).placeholder,
    menuSlug: ctx.menu.slug,
    // Filled social networks: icons in the footer, links of the social icons of a Template Kit
    socials: socialLinks(project),
    pages: Object.fromEntries(SITE_PAGE_ROLES.map((r) => [r, { title: pageTitle(lang, r), url: r === 'home' ? '/' : `/${pageSlug(lang, r)}/` }])),
    services: ctx.services.map((s) => ({ name: s.name || s.slug, url: `/${s.slug}/` })),
  };
}

/** Map of the site: { src (iframe link), query (text searched on the map), fromListing }. */
export const projectMap = (project) =>
  siteMap({ businessUrl: project.google_business_url, resolvedUrl: project.map_resolved_url, siteName: project.site_name, address: project.address });

/** Link "Open in Google Maps" of the Contact page: the Google Business Profile, else a search of the place ('' without data). */
export function mapLink(project) {
  if (project.google_business_url?.trim() && isGoogleMapsLink(project.google_business_url) && !/<iframe/i.test(project.google_business_url)) return project.google_business_url.trim();
  const query = projectMap(project).query;
  return query ? `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(query)}` : '';
}

/**
 * Items of the contacts menu of the site (footer, article sidebar): phone(s), e-mail and address, each
 * with the kind of its icon. The address leads to the place on Google Maps.
 */
export function contactMenuItems(project) {
  const phone2 = project.phone2 && telHref(project.phone2) !== telHref(project.phone) ? project.phone2 : '';
  const address = oneLine(project.address || '');
  return [
    project.phone ? { type: 'phone', title: project.phone, url: `tel:${telHref(project.phone)}` } : null,
    phone2 ? { type: 'phone', title: phone2, url: `tel:${telHref(phone2)}` } : null,
    project.email ? { type: 'email', title: project.email, url: `mailto:${project.email}` } : null,
    address ? { type: 'address', title: address, url: mapLink(project) || `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(address)}` } : null,
  ].filter(Boolean);
}

/** The Elementor documents of the project (built once per context), from its template or its Template Kit. */
export function builtSite(ctx) {
  // Kit: the sections chosen in the project for each page (settings.kitLayout)
  if (ctx.kit) ctx.built ||= buildKitSite(ctx.kit, siteInfo(ctx), ctx.settings.kitLayout);
  else if (ctx.template) ctx.built ||= buildSite(ctx.template.spec, siteInfo(ctx));
  return ctx.built || null;
}

/** Does the project have a design (a category template or a Template Kit)? */
export const hasDesign = (ctx) => Boolean(ctx.template || ctx.kit);

/** What a generation is made with: the export checks that the project still uses the same design. */
export function designInfo(ctx) {
  // Kit: also the sections of each page (a page whose sections change must be generated again)
  if (ctx.kit) return { kitId: ctx.kit.id, kitName: ctx.kit.name, kitVersion: ctx.kit.version, kitPages: kitLayoutSignatures(ctx.kit, ctx.settings.kitLayout) };
  return ctx.template ? { templateId: ctx.template.id, templateName: ctx.template.name } : {};
}

/** Where a kit page comes from (shown in the preview). */
function kitPageTitle(kit, entry) {
  if (entry?.source === 'kit') return `${kit.name} – ${entry.templateTitle}`;
  if (entry?.source === 'custom') return `${kit.name} – sections chosen for this site`;
  if (entry?.source === 'composed') return `${kit.name} – composed from its sections`;
  return `${kit.name} – built with the kit colors`;
}

/** The pages to generate: the template documents (5 pages, single post, header, footer) + one article per service. */
export function buildPages(ctx) {
  if (!hasDesign(ctx)) return [];
  const docs = ctx.kit ? builtSite(ctx).docs : null;
  const lang = ctx.project.language;
  const pages = TEMPLATE_ROLES.map((role) => {
    const key = role.replace('_', '-');
    const noUrl = role === 'header' || role === 'footer' || role === 'single_post';
    return {
      key,
      role,
      title: pageTitle(lang, role),
      templateId: ctx.kit ? `kit-${ctx.kit.id}` : ctx.template.id,
      templateTitle: ctx.kit ? kitPageTitle(ctx.kit, docs[role]) : ctx.template.name,
      serviceId: null,
      prefix: key.replace(/-/g, '_'),
      slug: noUrl ? null : pageSlug(lang, role),
    };
  });
  for (const s of ctx.services) {
    pages.push({ key: `post-${s.slug || s.id}`, role: 'post', title: s.name, templateId: null, templateTitle: null, serviceId: s.id, prefix: 'post', slug: s.slug });
  }
  return pages.sort((a, b) => ROLE_ORDER[a.role] - ROLE_ORDER[b.role]);
}

/** Internal links the AI may use (and the export checks against). */
export function siteLinks(ctx, pages = buildPages(ctx)) {
  const links = [];
  for (const p of pages) {
    if (p.slug === null || p.role === 'post') continue;
    links.push({ url: p.slug ? `/${p.slug}/` : '/', label: p.title, role: p.role });
  }
  for (const s of ctx.services) links.push({ url: `/${s.slug}/`, label: s.name, role: 'service', serviceId: s.id });
  if (ctx.project.phone) links.push({ url: `tel:${telHref(ctx.project.phone)}`, label: ctx.project.phone, role: 'phone' });
  if (ctx.project.phone2 && telHref(ctx.project.phone2) !== telHref(ctx.project.phone)) {
    links.push({ url: `tel:${telHref(ctx.project.phone2)}`, label: ctx.project.phone2, role: 'phone' });
  }
  if (ctx.project.email) links.push({ url: `mailto:${ctx.project.email}`, label: ctx.project.email, role: 'email' });
  for (const s of socialLinks(ctx.project)) links.push({ url: s.url, label: s.name, role: 'social' });
  const map = mapLink(ctx.project);
  if (map) links.push({ url: map, label: 'Google Maps', role: 'map' });
  return links;
}

/** Best internal URL for a link / button text when no valid one is available. */
export function fallbackLink(text, links) {
  const s = String(text || '').toLowerCase();
  const find = (role) => links.find((l) => l.role === role)?.url;
  if (/contact|contatt|preventiv|quote|book|prenot|chiam|call/.test(s)) return find('contact') || '/';
  if (/about|chi[\s-]?siamo|who|storia|story|team/.test(s)) return find('about') || '/';
  if (/galler|portfolio|foto|photo|lavori|works|project/.test(s)) return find('gallery') || '/';
  if (/servic|serviz/.test(s)) return find('services') || '/';
  return find('home') || '/';
}

export const contactUrl = (ctx, pages) => siteLinks(ctx, pages).find((l) => l.role === 'contact')?.url || '/';

/** Virtual fields of a service article (no template). */
function postFields(ctx) {
  const cUrl = contactUrl(ctx);
  return [
    {
      id: 'post.content',
      path: null,
      original: '',
      format: 'html',
      widget: 'post',
      key: 'content',
      section: 0,
      label: 'Article text',
      maxLength: 2500,
      minLength: 300,
      hint: `full article about the service: what it includes, who it is for, benefits (SEO). At least 300 characters of text (ideally 1200–2000). HTML with <h2>, <p>, <ul>/<li>. The last paragraph is a call to action linking to the contact page: <a href="${cUrl}">…</a>`,
    },
    { id: 'post.excerpt', path: null, original: '', format: 'text', widget: 'post', key: 'excerpt', section: 0, label: 'Excerpt', maxLength: 160, hint: 'short summary of the article (used in service grids)' },
  ];
}

/**
 * Build and analyse the document of a page. Returns a fresh document every call, its fields
 * (with the builder marks: fixed / hint / limits / share) and the role of each image slot.
 */
export function analyzePage(ctx, page) {
  if (!page.templateId) return { doc: null, fields: postFields(ctx), slots: [], slotRoles: {}, widgets: {}, contacts: { emails: [], phones: [] } };
  const entry = builtSite(ctx)?.docs[page.role];
  if (!entry) throw new Error(`The template has no "${page.role}" document.`);
  const doc = structuredClone(entry.doc);
  const heroName = page.role === 'home' ? 'hero' : ['header', 'footer', 'single_post'].includes(page.role) ? null : 'intro';
  // Kit projects: the texts of HTML widgets, counters and prices are fields too (also in the fallback builder documents)
  const analysis = analyzeDocument(doc, { prefix: page.prefix, heroName, ...(builtSite(ctx).analyzeOptions || {}) });
  for (const f of analysis.fields) {
    const m = entry.marks.get(f.ref) || {};
    if (m.fixed) f.fixed = true;
    if (m.hint) f.hint = m.hint;
    if (m.max) f.maxLength = m.max;
    if (m.min) f.minLength = m.min;
    if (m.share) f.share = m.share;
  }
  const slotRoles = {};
  for (const s of analysis.slots) {
    const m = entry.marks.get(s.id) || {};
    slotRoles[s.id] = m.slot || 'photo';
    if (m.service != null) s.service = m.service;
    // Template Kit: size of the demo photo (crop), demo graphics kept
    if (m.crop) s.crop = m.crop;
    if (m.urls) s.urls = m.urls;
  }
  return { doc, ...analysis, slotRoles };
}

/**
 * Fields the template builder already filled with their final value (page titles, menus, service
 * names, contact data, copyright, links) are not sent to the AI.
 * Returns { source: 'auto', value } or { source: 'ai' }.
 */
export function classifyField(field) {
  if (field.fixed) return { source: 'auto', value: field.original };
  return { source: 'ai' };
}

/** What is missing before generation? Errors block generation, warnings don't. */
export function checkReadiness(ctx, user = null) {
  const items = [];
  const add = (step, level, message) => items.push({ step, level, message });
  const p = ctx.project;

  if (!p.site_name.trim()) add('site', 'error', 'Site name is required.');
  if (!isValidPhone(p.phone)) add('site', 'error', 'A valid phone number is required.');
  if (!isValidEmail(p.email)) add('site', 'error', 'A valid email is required.');
  if (p.phone2?.trim() && !isValidPhone(p.phone2)) add('site', 'error', 'The second phone number is not valid.');
  if (!p.address.trim()) add('site', 'error', 'Address is required.');
  for (const s of SOCIALS) if (p[s.key]?.trim() && !isSocialUrl(p[s.key])) add('site', 'error', `The ${s.name} link is not valid: it must start with https://`);
  if (p.whatsapp_enabled === '1' && !isValidPhone(p.whatsapp_number)) add('site', 'error', 'The WhatsApp button is on: enter a valid WhatsApp number (with the country code, e.g. +39).');
  if (!p.copyright?.trim() && !p.vat_number?.trim()) add('site', 'warning', `No P.IVA: the copyright of the footer shows "P.IVA ${VAT_PLACEHOLDER}". Add it in Site data.`);
  if (p.google_business_url?.trim() && !isGoogleMapsLink(p.google_business_url)) {
    add('site', 'warning', 'The Google Business Profile link is not a Google Maps link: the map of the Contact page shows the business name and address instead.');
  }

  if (!ctx.services.length) add('services', 'warning', 'No services added: no service articles will be generated.');
  ctx.services.forEach((s, i) => {
    if (!s.name.trim()) add('services', 'error', `Service #${i + 1} has no name.`);
  });
  const slugs = ctx.services.map((s) => s.slug);
  if (new Set(slugs).size !== slugs.length) add('services', 'error', 'Two services have the same slug.');

  const byRole = (r) => ctx.images.filter((i) => i.role === r);
  if (!byRole('hero_home').length) add('images', 'warning', 'Home hero image (hero_home) is missing.');
  // The "plain" page banner of a template has no photo
  if (!byRole('subheader').length && ctx.template?.spec?.layout?.subheader !== 'plain') add('images', 'warning', 'Subheader image is missing.');
  if (!byRole('logo').length) {
    add('images', 'warning', ctx.kit ? 'Logo is missing: the logo of the kit header and footer stays empty.' : 'Logo is missing: header and footer show the site name instead.');
  }
  for (const s of ctx.services) {
    if (!ctx.images.some((i) => i.role === 'service' && i.service_id === s.id)) add('images', 'warning', `Service "${s.name || '?'}" has no image.`);
  }
  if (ctx.images.some((i) => i.role && !i.alt_text.trim())) add('images', 'warning', 'Some assigned images have no ALT text.');
  if (!galleryPool(ctx.images).length) add('images', 'warning', 'Upload some photos: the Gallery page shows all of them and they fill the images of every section.');
  for (const [role, kind, label] of [['hero_home', 'hero', 'Home hero'], ['subheader', 'subheader', 'Subheader']]) {
    const { width, height } = { ...DEFAULT_CROP_SIZES[kind], ...ctx.settings.image[kind] };
    for (const img of byRole(role).filter((i) => i.mime !== 'image/svg+xml' && i.width && (i.width < width || i.height < height))) {
      add('images', 'warning', `${label} image "${img.file_name}" is ${img.width}×${img.height}px: it is cropped to ${width}×${height}px, so it will be enlarged and may look blurry. Use a photo of at least ${width}×${height}px.`);
    }
  }

  if (!hasDesign(ctx)) add('template', 'error', 'Choose a category and one of its saved templates (or generate a new one), or a Template Kit.');
  if (ctx.kit) {
    // The demo of the kit is about another business: the AI needs the business category of the site
    if (!p.industry.trim()) add('site', 'error', 'Industry is required with a Template Kit: the AI rewrites every text of the kit for this business category.');
    if (!ctx.kit.analysis?.ai) add('template', 'warning', 'The Template Kit has not been analyzed by the AI yet: analyze it in Template Kit, so the texts fit each section better.');
    if (!Object.values(ctx.kit.roles).includes('home')) add('template', 'warning', 'No template of the kit is used as Home page: the Home page is composed from the sections of the kit.');
  }

  // Each user generates with their own AI provider (the project is shared, the API keys are not)
  const providerId = ctx.settings.generation.providerId;
  const provider = providerId ? get('SELECT id, owner FROM ai_providers WHERE id = ?', providerId) : null;
  if (!provider) add('ai', 'error', 'Select an AI provider (Settings → AI Providers to add one).');
  else if (!canUseProvider(provider, user)) add('ai', 'error', 'The AI provider of this project belongs to another user: choose one of yours in the AI step.');

  return { ready: !items.some((i) => i.level === 'error'), items };
}
