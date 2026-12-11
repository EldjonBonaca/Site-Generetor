/**
 * WordPress plugin that builds the whole site when activated (see wp-plugin/plugin.php):
 *   <slug>/<slug>.php          plugin code (generic; only header + namespace are filled in)
 *   <slug>/data/site.json      pages, articles, images, menu, templates, contact form, template styles, admin texts
 *   <slug>/data/elementor/*.json  Elementor documents (images referenced as esg-image://<file>)
 *   <slug>/images/*            the optimized images, imported into the Media Library
 *   <slug>/plugins/*.zip       premium plugins uploaded in the app (lib/bundled-plugins.js), installed on the site
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { AdmZip, addToZip } from '../lib/zip.js';
import { mainPlace, slugify } from '../lib/util.js';
import { builtSite, contactForm, contactMenuItems, whatsappNumber } from './plan.js';
import { cf7FromTemplate } from '../kits/form-template.js';
import { LEGAL_PAGES, siteMenus } from '../templates/builder.js';
import { listBundledPlugins, bundledPluginPath } from '../lib/bundled-plugins.js';
import { socialLinks } from '../lib/socials.js';

export const PLUGIN_IMAGE_SCHEME = 'esg-image://';
const PHP_TEMPLATE = path.join(path.dirname(fileURLToPath(import.meta.url)), 'wp-plugin', 'plugin.php');

const MIME = { '.webp': 'image/webp', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.svg': 'image/svg+xml', '.avif': 'image/avif' };

const UI = {
  it: (name) => ({
    menuTitle: `Sito ${name}`,
    heading: `Crea il sito "${name}"`,
    intro: 'Questo plugin crea tutto il sito in WordPress: le immagini nella Libreria Media, le 5 pagine realizzate con Elementor, un articolo per ogni servizio, il menu, header e footer.',
    open: 'Crea il sito',
    pages: 'Pagine',
    posts: 'Articoli dei servizi (categoria "{category}")',
    images: 'Immagini',
    imagesCount: '{total} immagini, la Galleria le mostra tutte ({photos} foto)',
    templates: 'Template Elementor',
    run: 'Crea il sito',
    rerun: 'Aggiorna il sito',
    rerunNote: 'Eseguendolo di nuovo, le pagine e gli articoli creati dal plugin vengono aggiornati: le modifiche fatte in WordPress vengono sovrascritte.',
    lastRun: 'Ultima esecuzione: {date}.',
    running: 'Creazione in corso… non chiudere questa pagina.',
    setup: 'Installazione del tema e dei plugin necessari…',
    importingImages: 'Caricamento immagini {done}/{total}…',
    creatingContent: 'Creazione di pagine, articoli, menu e template…',
    stuck: 'Il caricamento delle immagini non procede.',
    done: 'Fatto! Il sito è stato creato.',
    failed: 'Errore: {message}',
    summary: '{pages} pagine, {posts} articoli, {images} immagini.',
    viewSite: 'Visita il sito',
    edit: 'modifica',
    noTemplate: 'Pagina "{title}": nessun template Elementor, la pagina è stata creata senza layout.',
    hfNotice: 'Elementor Pro non è necessario: senza Pro header e footer diventano template del plugin gratuito Ultimate Addons for Elementor (installato in automatico) e restano sul sito anche dopo aver eliminato questo plugin.',
    yoastReady: "Yoast SEO configurato: frase chiave, titolo SEO e meta description di ogni pagina e articolo, nome e logo dell'attività.",
    uaeReady: 'Header e footer creati come template di Ultimate Addons for Elementor (Aspetto → UAE → Header Footer Builder): restano sul sito anche se questo plugin viene eliminato.',
    uaeMissing: 'Ultimate Addons for Elementor non è attivo: header e footer sono mostrati da questo plugin (lascialo attivo). Installa UAE e clicca "Aggiorna il sito" per renderli indipendenti.',
    hfTheme: 'Senza Elementor Pro header e footer vengono mostrati solo con il tema Hello Elementor: attivalo e clicca "Aggiorna il sito".',
    pluginReady: 'Plugin "{name}" installato e attivato.',
    pluginRemoved: 'Plugin "{name}" eliminato.',
    seoPass: "Punteggi Yoast SEO: apertura di ogni pagina e articolo nell'editor, analisi e salvataggio ({done}/{total}) – {title}. Tieni aperta questa scheda.",
    seoPassDone: 'Punteggi Yoast SEO calcolati e salvati: {n} su {total} tra pagine e articoli.',
    seoPassFailed: 'Punteggio Yoast SEO non salvato per "{title}": aprila in modifica, attendi qualche secondo e clicca Aggiorna.',
    pluginRemoveFailed: 'Impossibile eliminare il plugin "{name}" ({error}). Eliminalo a mano da Plugin.',
    installFailed: 'Impossibile installare o attivare "{name}" ({error}). Installalo a mano da Plugin → Aggiungi nuovo, poi clicca "Aggiorna il sito".',
    themeSwitched: 'Tema "Hello Elementor" attivato: è il tema per cui è pensato il template (header e footer di Elementor).',
    conditions: 'Condizioni di visualizzazione di header/footer non aggiornate: aprile in Template → Theme Builder e ripubblicale.',
    noForm: '{plugin} non è attivo: il modulo di contatto non è stato creato. Installalo e clicca "Aggiorna il sito".',
    formCreated: 'Modulo di contatto "{title}" creato in {plugin} (le richieste arrivano a {email}).',
    formsRemoved: 'Moduli già presenti in {plugin} eliminati ({count}): resta solo quello del sito.',
    permalinks: 'Permalink impostati su "Nome articolo".',
    globalStyles: 'Colori e font del template applicati al kit Elementor del sito.',
    themesRemoved: 'Temi non usati eliminati: {names}. Resta solo Hello Elementor.',
    whatsappReady: 'Pulsante WhatsApp attivo (Joinchat) con il numero +{number}.',
    languageSet: 'WordPress impostato in italiano ({locale}).',
    languageFailed: 'Impossibile scaricare la lingua {locale}: impostala da Impostazioni → Generali → Lingua del sito.',
    defaultsRemoved: 'Contenuti di esempio di WordPress eliminati: {titles}.',
    noElementor: 'Elementor non è attivo: installalo e attivalo da Plugin → Aggiungi nuovo, poi clicca "Crea il sito".',
    themeRemoveFailed: 'Impossibile eliminare il tema "{name}" ({error}): eliminalo da Aspetto → Temi.',
    faviconSet: 'Logo impostato come icona del sito (favicon).',
    cleaning: 'Rimozione di questo plugin…',
    popupTitle: 'Il sito è pronto!',
    removed: 'Il plugin di creazione è stato disattivato ed eliminato: il sito è completo e non ne ha più bisogno.',
    deactivated: 'Il plugin di creazione è stato disattivato, ma WordPress non ha permesso di eliminarlo: eliminalo da Plugin → Plugin installati.',
    removeManual: 'Il sito è completo: ora disattiva ed elimina questo plugin da Plugin → Plugin installati.',
    keepPlugin: 'Lascia attivo questo plugin: mostra header e footer del sito perché Ultimate Addons for Elementor non è installato.',
    goPlugins: 'Vai ai Plugin',
    goDashboard: 'Vai alla Bacheca',
  }),
  en: (name) => ({
    menuTitle: `Site ${name}`,
    heading: `Create the website "${name}"`,
    intro: 'This plugin creates the whole website in WordPress: the images in the Media Library, the 5 pages built with Elementor, one article per service, the menu, header and footer.',
    open: 'Create the website',
    pages: 'Pages',
    posts: 'Service articles (category "{category}")',
    images: 'Images',
    imagesCount: '{total} images, the Gallery shows all of them ({photos} photos)',
    templates: 'Elementor templates',
    run: 'Create the website',
    rerun: 'Update the website',
    rerunNote: 'Running it again updates the pages and articles created by this plugin: changes made to them in WordPress are overwritten.',
    lastRun: 'Last run: {date}.',
    running: 'Working… do not close this page.',
    setup: 'Installing the required theme and plugins…',
    importingImages: 'Uploading images {done}/{total}…',
    creatingContent: 'Creating pages, articles, menu and templates…',
    stuck: 'The image upload is not progressing.',
    done: 'Done! The website has been created.',
    failed: 'Error: {message}',
    summary: '{pages} pages, {posts} articles, {images} images.',
    viewSite: 'View the website',
    edit: 'edit',
    noTemplate: 'Page "{title}": no Elementor template, the page was created without a layout.',
    hfNotice: 'Elementor Pro is not needed: without Pro the header and footer become templates of the free Ultimate Addons for Elementor plugin (installed automatically) and stay on the site after this plugin is deleted.',
    yoastReady: 'Yoast SEO set up: focus keyphrase, SEO title and meta description of every page and article, business name and logo.',
    uaeReady: 'Header and footer created as Ultimate Addons for Elementor templates (Appearance → UAE → Header Footer Builder): they stay on the site even if this plugin is deleted.',
    uaeMissing: 'Ultimate Addons for Elementor is not active: the header and footer are shown by this plugin (keep it active). Install UAE and click "Update the website" to make them independent.',
    hfTheme: 'Without Elementor Pro the header and footer are shown only with the Hello Elementor theme: activate it, then click "Update the website".',
    pluginReady: 'Plugin "{name}" installed and activated.',
    pluginRemoved: 'Plugin "{name}" deleted.',
    seoPass: 'Yoast SEO scores: opening every page and article in the editor, analysis and save ({done}/{total}) – {title}. Keep this tab open.',
    seoPassDone: 'Yoast SEO scores computed and saved: {n} of {total} pages and articles.',
    seoPassFailed: 'Yoast SEO score not saved for "{title}": open it in the editor, wait a few seconds and click Update.',
    pluginRemoveFailed: 'Could not delete the plugin "{name}" ({error}). Delete it from Plugins.',
    installFailed: 'Could not install or activate "{name}" ({error}). Install it from Plugins → Add New Plugin, then click "Update the website".',
    themeSwitched: 'Theme "Hello Elementor" activated: it is the theme the template is designed for (Elementor header and footer).',
    conditions: 'Display conditions of header/footer could not be refreshed: open them in Templates → Theme Builder and publish them again.',
    noForm: '{plugin} is not active: the contact form was not created. Install it, then click "Update the website".',
    formCreated: 'Contact form "{title}" created in {plugin} (messages are sent to {email}).',
    formsRemoved: 'Forms already in {plugin} deleted ({count}): only the form of the site is left.',
    permalinks: 'Permalinks set to "Post name".',
    globalStyles: 'Colors and fonts of the template applied to the Elementor site kit.',
    themesRemoved: 'Unused themes deleted: {names}. Only Hello Elementor is left.',
    whatsappReady: 'WhatsApp button on (Joinchat) with the number +{number}.',
    languageSet: 'WordPress language set to {locale}.',
    languageFailed: 'Could not download the language {locale}: set it in Settings → General → Site Language.',
    defaultsRemoved: 'Sample content of WordPress deleted: {titles}.',
    noElementor: 'Elementor is not active: install and activate it from Plugins → Add New Plugin, then click "Create the website".',
    themeRemoveFailed: 'Could not delete the theme "{name}" ({error}): delete it from Appearance → Themes.',
    faviconSet: 'Logo set as the site icon (favicon).',
    cleaning: 'Removing this plugin…',
    popupTitle: 'The website is ready!',
    removed: 'The builder plugin has been deactivated and deleted: the site is complete and does not need it any more.',
    deactivated: 'The builder plugin has been deactivated, but WordPress did not allow deleting it: delete it from Plugins → Installed Plugins.',
    removeManual: 'The site is complete: now deactivate and delete this plugin from Plugins → Installed Plugins.',
    keepPlugin: 'Keep this plugin active: it shows the header and footer of the site because Ultimate Addons for Elementor is not installed.',
    goPlugins: 'Go to Plugins',
    goDashboard: 'Go to the Dashboard',
  }),
};

/** WordPress locale of each site language (English = the default en_US, nothing to install). */
const WP_LOCALES = { it: 'it_IT', es: 'es_ES', fr: 'fr_FR', de: 'de_DE', pt: 'pt_PT', en: '' };
const IN_PLACE = { it: 'a', en: 'in', es: 'en', fr: 'à', de: 'in', pt: 'em' };

/**
 * Tagline of the site (Settings → General): the main service and the place, e.g. "Idraulico a Roma"
 * (the first service, else the business type; the city, when known).
 */
export function siteTagline(ctx) {
  const { project, services } = ctx;
  const main = (services?.[0]?.name || project.industry || '').trim();
  const city = mainPlace(project.city);
  if (!main) return city ? `${project.site_name} – ${city}` : '';
  return city ? `${main} ${IN_PLACE[project.language] || IN_PLACE.en} ${city}` : main;
}

/** Folder / zip name of the plugin, e.g. "edil-bianchi-site". */
export const pluginSlug = (project) => `${slugify(project.site_name, 40) || 'website'}-site`;

/** Text safe inside the PHP comment header (one line, no comment terminator). */
const headerText = (s) => String(s).replace(/[\r\n]+/g, ' ').replace(/\*\//g, '* /');

/** Fields of the contact form required by the prompt (name, email, phone, message, privacy consent). */
const FORM_TEXTS = {
  it: {
    name: ['Nome e cognome', 'Il tuo nome'],
    email: ['Email', 'La tua email'],
    phone: ['Telefono', 'Il tuo numero di telefono'],
    message: ['Messaggio', 'Come possiamo aiutarti?'],
    consent: "Ho letto l'informativa sulla privacy e acconsento al trattamento dei miei dati personali.",
    submit: 'Invia messaggio',
    subject: 'Nuovo messaggio dal sito',
    success: 'Grazie! Il tuo messaggio è stato inviato: ti risponderemo al più presto.',
  },
  en: {
    name: ['Full name', 'Your name'],
    email: ['Email', 'Your email'],
    phone: ['Phone', 'Your phone number'],
    message: ['Message', 'How can we help you?'],
    consent: 'I have read the privacy policy and I consent to the processing of my personal data.',
    submit: 'Send message',
    subject: 'New message from the website',
    success: 'Thank you! Your message has been sent: we will reply as soon as possible.',
  },
};

/** Text inside a Contact Form 7 tag option ("…"): no quotes or brackets. */
const cf7Text = (v) => String(v).replace(/["[\]]/g, '');

/**
 * Contact Form 7 form: its fields (form tags) and the email sent to the site owner. The field
 * names are used in the email body; Reply-To is the visitor, so answering the email reaches them.
 */
function cf7Form(texts) {
  const field = (tag, [label, placeholder]) => `<label> ${label}\n    [${tag} placeholder "${cf7Text(placeholder)}"] </label>`;
  const form = [
    field('text* your-name autocomplete:name', texts.name),
    field('email* your-email autocomplete:email', texts.email),
    field('tel your-phone autocomplete:tel', texts.phone),
    field('textarea* your-message', texts.message),
    `[acceptance your-consent] ${texts.consent} [/acceptance]`,
    `[submit "${cf7Text(texts.submit)}"]`,
  ].join('\n\n');
  const body = [
    `${texts.name[0]}: [your-name]`,
    `${texts.email[0]}: [your-email]`,
    `${texts.phone[0]}: [your-phone]`,
    '',
    `${texts.message[0]}:`,
    '[your-message]',
  ].join('\n');
  return { form, body, replyTo: 'Reply-To: [your-name] <[your-email]>' };
}

/**
 * Contact form the plugin creates (Contact Form 7). The contact page
 * contains its placeholder shortcode (id INSERIRE_ID), replaced by the shortcode of the created form.
 */
function contactFormInfo(ctx) {
  const form = contactForm(ctx);
  const texts = FORM_TEXTS[ctx.project.language] || FORM_TEXTS.en;
  const template = ctx.kit ? builtSite(ctx)?.formTemplate : null;
  return {
    plugin: form.plugin,
    name: form.name,
    placeholder: form.placeholder,
    title: form.title,
    recipient: ctx.project.email,
    subject: `${texts.subject} – ${ctx.project.site_name}`,
    success: texts.success,
    // A site copied from a website: the form keeps the markup of the form of that page (its CSS styles it)
    ...(template ? cf7FromTemplate(template, texts) : cf7Form(texts)),
  };
}

/**
 * @param {object} p
 *   ctx, pages: [{ key, role, title, slug, seo, doc }] (the 5 site pages, doc = importable template or null),
 *   templates: [{ key, role, title, type, doc }], posts: [{ key, title, slug, content, excerpt, image, seo, doc }]
 *   (doc = Elementor document of the article, designed like the single post template),
 *   images: [{ file, alt, photo, logo }], imagesDir, category, globalStyles (template colors and fonts),
 *   requiredPlugins: [{ slug, file, name }] (free plugins a Template Kit needs, installed from wordpress.org),
 *   siteCss (CSS of the whole site, saved in the Additional CSS of WordPress)
 * @returns {{ fileName: string, buffer: Buffer }}
 */
export function buildPlugin({ ctx, pages, templates, posts, images, imagesDir, category, globalStyles, requiredPlugins = [], siteCss = '', siteIcon = null }) {
  const { project } = ctx;
  const slug = pluginSlug(project);
  const hash = crypto.createHash('md5').update(`${project.id}:${slug}`).digest('hex').slice(0, 8);
  const ui = (UI[project.language] || UI.en)(project.site_name);
  const zip = new AdmZip();
  const add = (rel, data) => addToZip(zip, `${slug}/${rel}`, Buffer.isBuffer(data) ? data : Buffer.from(data));
  const addDoc = (key, doc) => {
    if (!doc) return null;
    add(`data/elementor/${key}.json`, JSON.stringify(doc));
    return `elementor/${key}.json`;
  };

  // The site icon (square PNG made from the logo) is imported with the other images
  const all = siteIcon ? [...images, { file: siteIcon, alt: '', photo: false }] : images;
  const imageEntries = all.map((img) => {
    const buffer = fs.readFileSync(path.join(imagesDir, img.file));
    add(`images/${img.file}`, buffer);
    return {
      file: img.file,
      title: img.file.replace(/\.[^.]+$/, ''),
      alt: img.alt || '',
      mime: MIME[path.extname(img.file).toLowerCase()] || 'image/jpeg',
      hash: crypto.createHash('md5').update(buffer).digest('hex'),
      photo: img.photo,
    };
  });

  const allDocs = [...templates, ...pages, ...posts].map((t) => JSON.stringify(t.doc || {})).join('\n');
  const usesMenu = (role) => allDocs.includes(`"esg_menu":"${role}"`);
  const site = {
    // WordPress in the language of the site; tagline = main service + place
    site: { name: project.site_name, language: project.language, locale: WP_LOCALES[project.language] || '', tagline: siteTagline(ctx) },
    ui,
    images: imageEntries,
    logo: images.find((i) => i.logo)?.file || null,
    siteIcon,
    category,
    menu: ctx.menu,
    // Menus shown as lists by the templates (footer, article sidebar): the services (one item per article, added
    // by the plugin) and the contacts (phone, e-mail, address: the class of each item gives it its icon)
    // Only the menus the documents show (a Template Kit keeps its own lists)
    menus: {
      ...(usesMenu('services') ? { services: { name: siteMenus(project.language).services.name } } : {}),
      ...(usesMenu('contacts')
        ? { contacts: { name: siteMenus(project.language).contacts.name, items: contactMenuItems(project).map((i) => ({ title: i.title, url: i.url, classes: `esg-mi esg-mi-${i.type}` })) } }
        : {}),
    },
    // Links that stay site-relative (Cookie / Privacy Policy of the copyright line): every other internal link becomes absolute
    relativeLinks: LEGAL_PAGES.map((p) => p.url),
    contactForm: contactFormInfo(ctx),
    pages: pages.map((p) => ({ key: p.key, role: p.role, title: p.title, slug: p.slug, seo: p.seo || null, elementor: addDoc(p.key, p.doc) })),
    posts: posts.map(({ doc, ...p }) => ({ ...p, elementor: doc ? addDoc(p.key, doc) : null })),
    templates: templates.map((t) => ({ key: t.key, role: t.role, title: t.title, type: t.type, elementor: addDoc(t.key, t.doc) })),
    globalStyles: globalStyles || null,
    siteCss: siteCss || '',
    requiredPlugins: requiredPlugins.map(({ slug, file, name }) => ({ slug, file, name })),
    // Premium plugins uploaded in the app: installed from plugins/<zip> after the free ones
    bundledPlugins: listBundledPlugins().map((p) => {
      add(`plugins/${p.zip}`, fs.readFileSync(bundledPluginPath(p.zip)));
      return { zip: p.zip, file: p.file, name: p.name };
    }),
    // WhatsApp button: Joinchat installed and activated with this number (digits, with the country code)
    whatsapp: whatsappNumber(project),
    // Social networks of the business: Yoast SEO organization profiles
    socials: socialLinks(project).map((s) => ({ key: s.key, url: s.url })),
    // The menu of the header is the Navigation Menu widget of UAE: installed also with Elementor Pro
    uaeWidgets: /"widgetType":"(navigation-menu|hfe-basic-posts|site-logo)"/.test(allDocs),
    // Without Elementor Pro the plugin itself displays the header and footer (no other addon needed)
    headerFooter: templates.some((t) => t.role === 'header' || t.role === 'footer'),
  };
  add('data/site.json', JSON.stringify(site, null, 1));

  const d = new Date();
  const version = `1.${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}.${d.getHours() * 100 + d.getMinutes()}`;
  const php = fs
    .readFileSync(PHP_TEMPLATE, 'utf8')
    .replaceAll('{{PLUGIN_NAME}}', headerText(`${project.site_name} – Site builder`))
    .replaceAll('{{PLUGIN_DESCRIPTION}}', headerText(ui.intro))
    .replaceAll('{{MENU_TITLE}}', headerText(ui.menuTitle))
    .replaceAll('{{VERSION}}', version)
    .replaceAll('{{HASH}}', hash);
  add(`${slug}.php`, php);

  return { fileName: `${slug}.zip`, buffer: zip.toBuffer() };
}
