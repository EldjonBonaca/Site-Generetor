/**
 * Prompt construction: variable substitution + automatic technical instructions
 * that force a strict JSON answer.
 */
import { LANGUAGES, placeOfPage, servicePlaces, stripHtml } from '../lib/util.js';
import { exportNames, galleryPool } from '../lib/images.js';
import { builtSite, copyrightText, projectMap } from './plan.js';
import { DEFAULT_SECTIONS, describeSections, describeSpec } from '../templates/spec.js';
import { describeKit } from '../kits/analysis.js';
import { describePageSections } from '../kits/site.js';

/** Variables available in user prompts (also shown in the UI). */
export const PROMPT_VARIABLES = [
  { name: 'site_name', alias: 'NOME_SITO', description: 'Site name' },
  { name: 'phone', alias: 'TELEFONO', description: 'Phone number' },
  { name: 'phone2', alias: 'TELEFONO_2', description: 'Second phone number (optional)' },
  { name: 'email', alias: 'EMAIL', description: 'Email' },
  { name: 'address', alias: 'INDIRIZZO', description: 'Address' },
  { name: 'address_url_encoded', alias: 'INDIRIZZO_URL_ENCODED', description: 'Address encoded for URLs (Google Maps)' },
  { name: 'google_business_url', alias: 'LINK_GOOGLE_BUSINESS', description: 'Google Business Profile link (optional)' },
  { name: 'map_url', alias: 'URL_MAPPA', description: 'Google Maps embed link of the Contact page (business listing, else the address)' },
  { name: 'copyright', alias: 'TESTO_COPYRIGHT', description: 'Copyright text (footer)' },
  { name: 'city', alias: 'CITTA', description: 'City / service area' },
  { name: 'industry', alias: 'SETTORE', description: 'Industry' },
  { name: 'client_sector', alias: 'SETTORE_CLIENTE', description: 'Sector / type of client (industry, or the template category)' },
  { name: 'language', alias: 'LINGUA', description: 'Language' },
  { name: 'services', alias: 'SERVIZI', description: 'List of services (name + description)' },
  { name: 'service_1', alias: 'SERVIZIO_1', description: 'Service #1 (also _2, _3… and _N = one line per remaining service)' },
  { name: 'service_image_1', alias: 'IMG_SERVIZIO_1', description: 'Image file of service #1 (also _2, _3… _N)' },
  { name: 'service_name', alias: 'NOME_SERVIZIO', description: 'Current service name (service pages / articles)' },
  { name: 'service_description', alias: 'DESCRIZIONE_SERVIZIO', description: 'Current service description' },
  { name: 'logo', alias: 'LOGO', description: 'Logo file name' },
  { name: 'hero_image', alias: 'IMG_HOME_HERO', description: 'Home hero image file name' },
  { name: 'subheader_image', alias: 'IMG_SUBHEADER', description: 'Subheader image file name' },
  { name: 'gallery_images', alias: 'ELENCO_IMMAGINI_GALLERIA', description: 'Gallery image file names' },
  { name: 'all_images', alias: 'ELENCO_IMMAGINI', description: 'Shared image archive: every photo (logo excluded) with its ALT text' },
  { name: 'other_images', alias: 'ALTRE_IMMAGINI', description: 'Photos without a specific use (not hero, subheader, service or logo)' },
  { name: 'template_name', alias: 'NOME_TEMPLATE', description: 'Name of the template used by the site' },
  { name: 'template_category', alias: 'CATEGORIA_TEMPLATE', description: 'Category of the template' },
  { name: 'template_style', alias: 'STILE_TEMPLATE', description: 'Design of the template: colors, fonts, layouts, tone of voice' },
  { name: 'home_sections', alias: 'SEZIONI_HOME', description: 'Sections of the Home page after the hero, in the order of the template' },
  { name: 'page_sections', alias: 'SEZIONI_PAGINA', description: 'Sections of the page being generated (Template Kit sites)' },
  { name: 'form_plugin', alias: 'PLUGIN_MODULO', description: 'Contact form plugin (Contact Form 7)' },
  { name: 'template_structure', alias: 'STRUTTURA_TEMPLATE', description: 'List of text fields to fill, extracted from the template' },
  { name: 'notes', alias: 'NOTE', description: 'Additional notes' },
  { name: 'page_title', alias: 'TITOLO_PAGINA', description: 'Title of the page being generated' },
];
const ALIASES = Object.fromEntries(PROMPT_VARIABLES.map((v) => [v.alias.toLowerCase(), v.name]));

export const languageName = (code) => LANGUAGES[code] || code || 'English';
const NONE = { it: '(non fornita)', en: '(not provided)' };

export function formatServices(services) {
  if (!services.length) return '(no services listed)';
  return services.map((s) => `- ${s.name}${s.description ? `: ${s.description}` : ''}`).join('\n');
}

/** Human/AI readable list of fields: id, format, length limits, hint or demo text. */
export function formatTemplateStructure(fields) {
  if (!fields.length) return '(no fields)';
  return fields
    .map((f) => {
      const demo = stripHtml(f.original || '').replace(/\s+/g, ' ').slice(0, 140);
      const limits = f.format === 'link' ? '' : `, max ~${f.maxLength || 160} chars${f.minLength ? `, min ${f.minLength} chars` : ''}`;
      const hint = [f.hint, demo && `demo ${f.format === 'link' ? 'link' : 'text'}: "${demo}"`].filter(Boolean).join(' — ');
      return `- ${f.id} [${f.format || 'text'}${limits}] ${f.label || ''}${hint ? ` — ${hint}` : ''}`;
    })
    .join('\n');
}

/**
 * Expand indexed variables:
 *  - a line containing {{SERVIZIO_N}} / {{service_N}} is repeated for every service after the
 *    highest explicit index used in the same block (e.g. 1–4 written by hand, N -> 5, 6, …)
 *  - lines referring to a service index that does not exist are removed
 */
export function expandIndexedLines(content, count) {
  const INDEXED = /\{\{\s*(servizio|img_servizio|service|service_image)_(\d+|n)\s*\}\}/gi;
  const lines = String(content || '').split('\n');
  const out = [];
  let blockMax = 0;
  for (const line of lines) {
    if (!line.trim()) blockMax = 0;
    const matches = [...line.matchAll(INDEXED)];
    if (!matches.length) {
      out.push(line);
      continue;
    }
    const explicit = matches.filter((m) => m[2].toLowerCase() !== 'n').map((m) => Number(m[2]));
    if (explicit.length) {
      blockMax = Math.max(blockMax, ...explicit);
      if (explicit.some((k) => k > count)) continue; // service does not exist
      out.push(line);
      continue;
    }
    for (let k = blockMax + 1; k <= count; k++) {
      out.push(
        line
          .replace(/_n(\s*\}\})/gi, `_${k}$1`)
          .replace(/^(\s*)\d+\./, `$1${k}.`)
          .replace(/(^|[^\w{])N(?=[^\w}]|$)/g, `$1${k}`)
      );
    }
  }
  return out.join('\n');
}

/**
 * All variables for a page. `ctx` (project context) enables image / template variables.
 */
export function buildVariables({ project, services, service, fields, pageTitle, role = null, ctx = null }) {
  const lang = project.language;
  const none = NONE[lang] || NONE.en;
  const names = ctx ? exportNames(ctx.images, ctx.settings.image) : new Map();
  const imgName = (img) => (img ? `${names.get(img.id) || img.file_name}${img.alt_text ? ` (ALT: ${img.alt_text})` : ''}` : none);
  const byRole = (r) => ctx?.images.find((i) => i.role === r);
  const imgList = (list) => list.map(imgName).join(', ') || none;
  const photos = ctx ? galleryPool(ctx.images) : [];
  const address = String(project.address || '').replace(/\s*\n+\s*/g, ', ').trim();

  const vars = {
    site_name: project.site_name,
    phone: project.phone,
    phone2: project.phone2 || none,
    email: project.email,
    address,
    address_url_encoded: encodeURIComponent(address),
    google_business_url: project.google_business_url || none,
    map_url: projectMap(project).src || none,
    copyright: stripHtml(copyrightText(project)),
    city: project.city || '(not specified)',
    industry: project.industry || '(not specified)',
    language: languageName(lang),
    services: formatServices(services),
    service_name: service?.name || '',
    service_description: service?.description || '(not provided: write it based on the service name)',
    template_structure: formatTemplateStructure(fields || []),
    notes: project.notes || '(none)',
    page_title: pageTitle || '',
    logo: imgName(byRole('logo')),
    hero_image: imgName(byRole('hero_home')),
    subheader_image: imgName(byRole('subheader')),
    gallery_images: photos.map((i) => names.get(i.id)).join(', ') || none,
    all_images: imgList(photos),
    other_images: imgList(photos.filter((i) => !['hero_home', 'subheader', 'service'].includes(i.role))),
    client_sector: project.industry || ctx?.template?.category.name || '(not specified)',
    template_name: ctx?.template?.name || none,
    template_category: ctx?.template?.category.name || none,
    template_style: ctx?.template ? describeSpec(ctx.template.spec) : none,
    home_sections: ctx?.template ? describeSections(ctx.template.spec.sections) : describeSections(DEFAULT_SECTIONS),
    page_sections: none,
    form_plugin: 'Contact Form 7',
  };
  if (ctx?.kit) {
    // Template Kit: its name, its design (AI analysis + global styles) and the sections of each page
    const docs = builtSite(ctx).docs;
    Object.assign(vars, {
      template_name: ctx.kit.name,
      template_category: ctx.kit.analysis?.industry || none,
      template_style: describeKit(ctx.kit),
      home_sections: describePageSections(docs.home) || none,
      page_sections: (role === 'post' ? describePageSections(docs.single_post) : describePageSections(docs[role])) || none,
    });
  }
  services.forEach((s, i) => {
    vars[`service_${i + 1}`] = `${s.name}${s.description ? ` – ${s.description}` : ''}`;
    vars[`service_image_${i + 1}`] = imgName(ctx?.images.find((img) => img.role === 'service' && img.service_id === s.id));
  });
  return vars;
}

/** Replace {{ variable }} placeholders (English names or Italian aliases); unknown variables are left untouched. */
export function renderTemplate(content, vars, serviceCount = 0) {
  return expandIndexedLines(content, serviceCount).replace(/\{\{\s*([a-z0-9_]+)\s*\}\}/gi, (m, raw) => {
    let name = raw.toLowerCase();
    name = ALIASES[name] || name.replace(/^img_servizio_/, 'service_image_').replace(/^servizio_/, 'service_');
    return name in vars ? String(vars[name] ?? '') : m;
  });
}

const ROLE_DESCRIPTION = {
  home: 'home page',
  about: 'about page',
  services: 'services overview page',
  post: 'blog article (WordPress post) dedicated to one service',
  gallery: 'gallery page',
  contact: 'contact page',
  header: 'site header (shown on every page)',
  footer: 'site footer (shown on every page)',
  single_post: 'template of the single article (shared by all service articles)',
};

/**
 * The "Additional notes for the AI" of the site: instructions of the site owner that every text must
 * follow, and often the content itself (who the business is, texts about single services). Added by the
 * generator to every prompt (also when the prompt has no {{NOTE}} variable), before the output format,
 * so they always reach the AI with the priority of a requirement.
 */
export function clientInstructions(notes) {
  const text = String(notes || '').trim();
  if (!text) return '';
  return `

=== INSTRUCTIONS OF THE CLIENT (written by the site owner — mandatory) ===
${text}
=== END OF THE INSTRUCTIONS OF THE CLIENT ===
Follow every instruction of the client above in the texts you write: tone of voice, facts to mention (years of experience, strengths, areas served, certifications…), words, claims or topics to avoid, and any other request. They take priority over the tone of the template, the demo and sample texts and the general guidelines above; only the output format rules below come first. Never contradict the facts given by the client and never invent different ones.
The client may also have written there the content itself, not only instructions: who they are and their story (the "about us" texts), what a service consists of, how they work, their strengths, the areas they serve. Treat that as the SOURCE of the corresponding texts:
- the About page and every "about us" section are built on what the client wrote about the business: same facts, names, figures and meaning, never a generic presentation in its place;
- the text about a service goes into the article of that service and wherever that service is presented, not into the other services;
- correct its spelling and grammar, write it in the language and tone of the site, and expand or shorten it to fit each field; when it is longer than a field, keep what matters most there and use the rest in the other fields of the page it belongs to;
- use each piece only where it belongs, and do not repeat the same sentences on several pages.`;
}

/**
 * The texts read from the website the client already has (Site data: "Existing website of the client"),
 * given to the AI as the facts of the business. They are rewritten, never copied: the same sentences on two
 * websites are duplicate content for the search engines.
 */
export function websiteMaterial(text, url = '') {
  const source = String(text || '').trim();
  if (!source) return '';
  return `

=== TEXTS OF THE WEBSITE THE CLIENT ALREADY HAS${url ? ` (${url})` : ''} ===
${source}
=== END OF THE TEXTS OF THE EXISTING WEBSITE ===
These are the texts of the current website of the business, page by page ("=== title (address) ===", headings marked "#"). Use them as the SOURCE of the facts of the new texts: who the business is and its story, what each service consists of, how it works, its strengths, the areas it serves, its figures and names.
- Rewrite everything in new words, in the language and tone of this site: never copy a sentence as it is (the same text on two websites is penalized by the search engines) and improve what is poorly written.
- Use each piece where it belongs (what it says about a service in the texts of that service, the presentation of the business in the "about us" texts) and do not invent facts that contradict it.
- Leave out what is not content: menus, buttons, cookie and privacy notices, prices and offers that may be out of date, phone numbers, email addresses and opening hours.
- When the instructions of the client or the site data say something different, they win: the old website may be out of date.`;
}

/**
 * The descriptions the user typed for the services (Services step), given to the AI as the material of
 * the texts about them, whatever the prompt of the site contains: on the article of a service its own
 * description, on the other parts of the site the descriptions of all of them.
 */
export function serviceMaterial(services = [], service = null) {
  const described = services.filter((s) => String(s.description || '').trim());
  if (service) {
    const text = String(service.description || '').trim();
    if (!text) return '';
    return `

=== WHAT THE CLIENT WROTE ABOUT THIS SERVICE ("${service.name}") ===
${text}
=== END ===
Build the texts of this service on it: keep its facts, details and meaning (corrected, in the language and tone of the site, expanded to fit the fields) and add only what is consistent with it. Never replace it with a generic description.`;
  }
  if (!described.length) return '';
  return `

=== WHAT THE CLIENT WROTE ABOUT THE SERVICES ===
${described.map((s) => `- ${s.name}: ${String(s.description).trim()}`).join('\n')}
=== END ===
Wherever one of these services is presented or mentioned, stay faithful to what the client wrote about it (same facts and meaning, corrected and adapted to the field).`;
}

/** Instructions appended after the user prompt so the output is machine-readable. */
export function technicalInstructions({ fields, languageLabel, pageTitle, role, links = [], includeStructure, extra = '', kit = false, notes = '', city = '', areas = [] }) {
  // The place of the focus keyphrase: one of the places of the "City / service area" of the site data (the main
  // one; a service page takes them in turn: placeOfPage), never the town of the street address
  const area = String(city || '').replace(/\s+/g, ' ').trim();
  const others = areas.filter((a) => a !== area);
  const place = area
    ? `the place. The place of THIS page is "${area}" (from the "City / service area" of the site data): use it, written exactly like that, as the place of its focus keyphrase, of its SEO title and of its texts; never take the place from the street address, which is only shown in the contact details${
        others.length
          ? `. The business serves ${areas.map((a) => `"${a}"`).join(', ')}: the other pages of the site aim at the other places, so do not put them in the keyphrase of this page; name the whole area served once where it is natural (who we are, where we work, the contact page), as a sentence, never as a list of keywords`
          : ''
      }`
    : 'the city';
  const shape = `{\n${fields.map((f) => `  ${JSON.stringify(f.id)}: "..."`).join(',\n')}\n}`;
  const hasLinks = fields.some((f) => f.format === 'link');
  const kitRules = kit
    ? `\n- The page comes from an Elementor Template Kit made for another business. The "demo text" of a field only shows its role and length: write completely new content for this business. Never reuse, translate or paraphrase demo texts, and never keep demo brand names, people, prices, figures, dates, addresses, emails or phone numbers.`
    : '';
  const numbers = fields.some((f) => f.format === 'number') ? '\n- Fields marked [number] contain only digits (e.g. "250"): no words, units or symbols.' : '';
  const pages = links.filter((l) => !['phone', 'email', 'social', 'map'].includes(l.role));
  const client = String(notes || '').trim() ? '\n- Respect the INSTRUCTIONS OF THE CLIENT given above in every field (where they concern this part of the site).' : '';
  return `

=== OUTPUT FORMAT (added automatically by the generator — it overrides any output format requested above) ===
The generator itself builds the Elementor JSON templates, header/footer, the articles XML, the menu and the import guide.
Your only task now is to write the texts of ONE part of the site: "${pageTitle}" (${ROLE_DESCRIPTION[role] || 'page'}).
${pages.length ? `Site structure: ${pages.map((l) => `${l.label} (${l.url})`).join(', ')}.\n` : ''}Reply with ONLY one valid JSON object: no markdown, no code fences, no comments, no text before or after it.
- Keys: exactly the field ids listed below — all of them and no others.
- Values: strings written in ${languageLabel}.
- Fields marked [html] may use simple HTML only (<p>, <h2>, <h3>, <strong>, <em>, <ul>, <li>, <br>, <a>). Fields marked [text] are plain text without HTML.
- Stay within the indicated maximum length of each field so the design does not break; respect the minimum length when indicated.
- Never write a phone number or an e-mail address in any text, not even the real ones of the business: the site already shows them in its own elements (header, footer, contact page, buttons). To invite people to get in touch, name the action ("contact us", "ask for a quote", "call us") without the number or the address. Use the real business name and place where they are needed. Never output placeholders like "Lorem ipsum" or "[your phone]".${client}${kitRules}${numbers}${
    hasLinks
      ? `\n- Fields marked [link]: the value must be exactly one of these URLs (choose the one matching the button/link text): ${links.map((l) => l.url).join(' , ')}`
      : ''
  }
- SEO (Yoast SEO must rate every page green). "_seo.keyphrase" (if present): the focus keyphrase, the 2–4 word search that should find this page, in ${languageLabel}: the main word of the page or its service + the business type or service + ${place} (e.g. "galleria lavori idraulico Roma", "contatti idraulico Roma"); never the same keyphrase on two pages. Use the EXACT keyphrase (same words, same order):
  · at the beginning of "_seo.title" (40–60 characters) and once in "_seo.description" (120–156 characters);
  · in the short sentence under the page title in the banner (it is the first paragraph of the page) and in the first sentence of each long text;
  · in at least one subheading (the titles of the sections, h2/h3) but not in all of them;
  · 2–4 times in the long texts of the page in total (about 1 time every 100 words), always naturally — never a list of keywords.${extra}
${includeStructure ? `\nFields:\n${formatTemplateStructure(fields)}\n` : ''}
Expected JSON shape:
${shape}`;
}

export const SYSTEM_PROMPT =
  'You are a professional website copywriter working inside an automated site generator. ' +
  'You always answer with a single valid JSON object exactly as requested, without any extra text.';
/** Added to the system prompt when the site has notes for the AI. */
export const CLIENT_SYSTEM = 'The request contains instructions of the client (the site owner): they are requirements, follow them in every text you write.';

/**
 * Build the final prompt for (a chunk of) a page.
 * @returns {{ prompt: string, system: string, vars: object }}
 */
export function buildPagePrompt({ promptContent, project, services, service, fields, pageTitle, role = 'generic', links = [], ctx = null, extra }) {
  const vars = buildVariables({ project, services, service, fields, pageTitle, role, ctx });
  const userPart = renderTemplate(promptContent, vars, services.length);
  const usesStructure = /\{\{\s*(template_structure|STRUTTURA_TEMPLATE)\s*\}\}/i.test(promptContent || '');
  const notes = project.notes || '';
  const prompt =
    userPart +
    clientInstructions(notes) +
    websiteMaterial(project.website_text, project.website_url) +
    serviceMaterial(services, service) +
    technicalInstructions({ fields, languageLabel: vars.language, pageTitle, role, links, includeStructure: !usesStructure, extra, kit: Boolean(ctx?.kit), notes, city: placeOfPage(project.city, service ? services.findIndex((s) => s === service || (s.id != null && s.id === service.id)) : -1), areas: servicePlaces(project.city) });
  return { prompt, system: notes.trim() ? `${SYSTEM_PROMPT} ${CLIENT_SYSTEM}` : SYSTEM_PROMPT, vars };
}

/** Rough token estimate (≈ 4 characters per token for Latin languages). */
export const estimateTokens = (text) => Math.ceil(String(text || '').length / 4);
