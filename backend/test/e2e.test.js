/**
 * End-to-end flow through the HTTP API with the offline mock provider:
 * project -> services -> images -> template category -> generated template (saved, edited)
 * -> provider -> generation -> edit -> export -> inspect zip.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';

const storage = fs.mkdtempSync(path.join(os.tmpdir(), 'esg-e2e-'));
process.env.STORAGE_DIR = storage;
process.env.ENCRYPTION_KEY ||= 'b'.repeat(64);

const { default: app } = await import('../src/app.js');
const { default: sharp } = await import('sharp');
const { AdmZip } = await import('../src/lib/zip.js');

let server;
let base;

before(async () => {
  await new Promise((r) => (server = app.listen(0, '127.0.0.1', r)));
  base = `http://127.0.0.1:${server.address().port}/api`;
});
after(() => server?.close());

async function api(method, url, body) {
  const isForm = body instanceof FormData;
  const res = await fetch(base + url, {
    method,
    headers: body && !isForm ? { 'content-type': 'application/json' } : {},
    body: body ? (isForm ? body : JSON.stringify(body)) : undefined,
  });
  const text = await res.text();
  const data = text ? (res.headers.get('content-type')?.includes('json') ? JSON.parse(text) : text) : null;
  if (!res.ok) throw new Error(`${method} ${url} -> ${res.status}: ${text}`);
  return data;
}

const png = (color) => sharp({ create: { width: 2400, height: 1200, channels: 3, background: color } }).png().toBuffer();

async function waitFor(gen) {
  for (let i = 0; i < 150 && ['queued', 'running'].includes(gen.status); i++) {
    await new Promise((r) => setTimeout(r, 150));
    gen = await api('GET', `/generations/${gen.id}`);
  }
  return gen;
}

test('templates: categories, AI generation, save, edit, duplicate, delete', async () => {
  const cat = await api('POST', '/template-categories', { name: 'Plumbers', description: 'Plumbing repairs and bathroom installations' });
  assert.equal(cat.template_count, 0);
  await assert.rejects(api('POST', '/template-categories', { name: 'plumbers' }), /already exists/);
  await assert.rejects(api('POST', '/template-categories', { name: ' ' }), /400/);
  const renamed = await api('PATCH', `/template-categories/${cat.id}`, { name: 'Plumbers & heating' });
  assert.equal(renamed.name, 'Plumbers & heating');

  // The template prompt is built in and read-only
  const tplPrompt = await api('GET', '/prompts/template');
  assert.equal(tplPrompt.name, 'Template per categoria (IT)');
  assert.match(tplPrompt.content, /\{\{CATEGORIA\}\}/);
  const options = await api('GET', '/template-options');
  assert.ok(options.fonts.includes('Poppins') && options.layouts.hero.includes('split'));

  // Generation needs a provider; it returns a spec without saving it
  await assert.rejects(api('POST', `/template-categories/${cat.id}/templates/generate`, {}), /Select an AI provider/);
  const provider = await api('POST', '/providers', { type: 'mock', name: 'Demo' });
  const draft = await api('POST', `/template-categories/${cat.id}/templates/generate`, { providerId: provider.id, instructions: 'fresh colors', language: 'en' });
  assert.ok(draft.tokens > 0);
  assert.equal(draft.generated_by, 'Demo · mock-1');
  assert.match(draft.spec.copy.heroTitle, /Plumbers & heating/);
  assert.match(draft.spec.style.colors.primary, /^#[0-9A-F]{6}$/);
  assert.equal((await api('GET', `/templates?category=${cat.id}`)).length, 0, 'not saved yet');

  // Save, edit (invalid values are sanitized), duplicate, delete
  await assert.rejects(api('POST', `/template-categories/${cat.id}/templates`, { name: 'x' }), /Generate the template first/);
  const tpl = await api('POST', `/template-categories/${cat.id}/templates`, { name: 'Blue classic', spec: draft.spec, instructions: 'fresh colors', language: 'en', generated_by: draft.generated_by, tokens_used: draft.tokens });
  assert.equal(tpl.category_name, 'Plumbers & heating');
  assert.equal(tpl.used_by, 0);
  const edited = await api('PATCH', `/templates/${tpl.id}`, { name: 'Blue classic v2', spec: { ...tpl.spec, style: { ...tpl.spec.style, colors: { ...tpl.spec.style.colors, primary: '#123abc', text: 'blue' } } } });
  assert.equal(edited.name, 'Blue classic v2');
  assert.equal(edited.spec.style.colors.primary, '#123ABC');
  assert.match(edited.spec.style.colors.text, /^#[0-9A-F]{6}$/, 'invalid color replaced');
  const copy = await api('POST', `/templates/${tpl.id}/duplicate`);
  assert.equal(copy.name, 'Blue classic v2 (copy)');
  assert.equal((await api('GET', '/template-categories')).find((c) => c.id === cat.id).template_count, 2);
  // Compare: the copy is identical; "make it more different" returns a new design (not saved) with the same palette
  const { pairs } = await api('GET', `/template-categories/${cat.id}/compare`);
  assert.deepEqual(pairs.map(({ a, b, likeness }) => [a, b, likeness]), [[tpl.id, copy.id, 100]]);
  const more = await api('POST', `/templates/${copy.id}/diversify`, { spec: copy.spec });
  assert.deepEqual(more.spec.style.colors, copy.spec.style.colors);
  assert.ok(more.direction.name);
  assert.ok((await api('GET', `/template-categories/${cat.id}/compare`)).pairs[0].likeness === 100, 'not saved');
  await api('DELETE', `/templates/${copy.id}`);
  assert.equal((await api('GET', `/templates?category=${cat.id}`)).length, 1);
});

test('full generation flow (English, template, WordPress plugin)', async () => {
  // 1. Project + site data
  const project = await api('POST', '/projects', { site_name: 'Rossi Idraulica' });
  const pid = project.id;
  let p = await api('PATCH', `/projects/${pid}`, {
    phone: '+39 06 1234 5678',
    email: 'info@rossi-idraulica.it',
    address: 'Via Roma 1, Roma',
    city: 'Roma',
    industry: 'Plumber',
    language: 'en',
    image_base_url: 'https://rossi-idraulica.it/wp-content/uploads/2026/10',
    facebook_url: 'https://www.facebook.com/rossi.idraulica',
    instagram_url: 'https://www.instagram.com/rossi_idraulica',
    x_url: 'not a link',
    whatsapp_enabled: '1',
    whatsapp_number: '',
  });
  assert.ok(p.readiness.items.some((i) => /WhatsApp number/.test(i.message)), 'WhatsApp on needs a number');
  assert.equal(p.readiness.ready, false, 'no template/provider yet');
  assert.ok(p.readiness.items.some((i) => i.step === 'site' && /X \(Twitter\) link is not valid/.test(i.message)), 'a social link must be a URL');
  p = await api('PATCH', `/projects/${pid}`, { x_url: '', whatsapp_number: '+39 333 123 4567' });
  assert.ok(!p.readiness.items.some((i) => /WhatsApp number/.test(i.message)));
  assert.ok(!p.readiness.items.some((i) => /link is not valid/.test(i.message)));

  // Premium plugin uploaded once: bundled in every exported WordPress plugin (a zip without a plugin is refused)
  const pluginZip = (php) => {
    const z = new AdmZip();
    z.addFile('wp-fastest-cache-premium/wpFastestCachePremium.php', Buffer.from(php));
    z.addFile('wp-fastest-cache-premium/inc/x.php', Buffer.from('<?php'));
    return new Blob([z.toBuffer()], { type: 'application/zip' });
  };
  const bad = new FormData();
  bad.append('file', pluginZip('<?php // nothing'), 'notaplugin.zip');
  await assert.rejects(api('POST', '/bundled-plugins', bad), /not a WordPress plugin/);
  const good = new FormData();
  good.append('file', pluginZip("<?php\n/*\nPlugin Name: WP Fastest Cache Premium\nVersion: 1.7.4\n*/"), 'wp-fastest-cache-premium.zip');
  const premium = await api('POST', '/bundled-plugins', good);
  assert.deepEqual([premium.zip, premium.file, premium.name, premium.version], ['wp-fastest-cache-premium.zip', 'wp-fastest-cache-premium/wpFastestCachePremium.php', 'WP Fastest Cache Premium', '1.7.4']);
  assert.equal((await api('GET', '/bundled-plugins')).length, 1);
  assert.ok(p.readiness.items.some((i) => i.step === 'template' && i.level === 'error'));

  // 2. Services
  const s1 = await api('POST', `/projects/${pid}/services`, { name: 'Riparazione caldaie', description: 'Riparazioni rapide' });
  const s2 = await api('POST', `/projects/${pid}/services`, { name: 'Bagni su misura' });
  assert.equal(s1.slug, 'riparazione-caldaie');

  // 3. Images (one invalid file must be rejected)
  const form = new FormData();
  for (const [name, color] of [['hero.png', '#f00'], ['sub.png', '#0f0'], ['s1.png', '#00f'], ['s2.png', '#ff0'], ['logo.png', '#000'], ['team.png', '#0ff']]) {
    form.append('files', new Blob([await png(color)], { type: 'image/png' }), name);
  }
  form.append('files', new Blob(['not an image'], { type: 'image/png' }), 'fake.png');
  const up = await (await fetch(`${base}/projects/${pid}/images`, { method: 'POST', body: form })).json();
  assert.equal(up.created.length, 6);
  assert.equal(up.errors.length, 1);
  const [hero, sub, i1, i2, logo] = up.created;
  await api('PATCH', `/images/${hero.id}`, { role: 'hero_home', alt_text: 'Idraulico a Roma' });
  await api('PATCH', `/images/${sub.id}`, { role: 'subheader' });
  await api('PATCH', `/images/${i1.id}`, { role: `service:${s1.slug}` });
  await api('PATCH', `/images/${i2.id}`, { role: 'service', service_id: s2.id });
  await api('PATCH', `/images/${logo.id}`, { role: 'logo' });
  const renamed = await api('POST', `/projects/${pid}/images/seo-rename`);
  assert.ok(renamed.find((i) => i.id === i1.id).file_name.startsWith('plumber-roma-riparazione-caldaie'));

  // Download all the uploaded images (originals, current names)
  const imgRes = await fetch(`${base}/projects/${pid}/images/download`);
  assert.equal(imgRes.status, 200);
  assert.match(imgRes.headers.get('content-disposition'), /rossi-idraulica-images\.zip/);
  const imgZip = new AdmZip(Buffer.from(await imgRes.arrayBuffer()));
  assert.equal(imgZip.getEntries().length, 6);
  assert.equal((await sharp(imgZip.readFile('plumber-roma-riparazione-caldaie.png')).metadata()).width, 2400, 'original file, not resized');

  // 4. Template: category + generated template, chosen by the project
  const provider = await api('POST', '/providers', { type: 'mock', name: 'Demo' });
  assert.equal(provider.has_key, false);
  assert.equal((await api('POST', `/providers/${provider.id}/test`)).ok, true);
  const real = await api('POST', '/providers', { type: 'anthropic', api_key: 'sk-ant-test-key-9876', model: 'claude-sonnet-5' });
  assert.equal(real.key_hint, 'sk-...9876');
  assert.ok(!JSON.stringify(await api('GET', '/providers')).includes('test-key'), 'key never returned');

  const cat = await api('POST', '/template-categories', { name: 'Idraulici' });
  const draft = await api('POST', `/template-categories/${cat.id}/templates/generate`, { providerId: provider.id, language: 'en' });
  // Layout and title highlight fixed: the random design direction may have none (the checks below need it)
  const spec = { ...draft.spec, sections: ['about', 'features', 'cta', 'services', 'gallery', 'reviews'], style: { ...draft.spec.style, highlight: 'color' }, layout: { ...draft.spec.layout, hero: 'center', heroButtons: 'two', homeGallery: 'carousel', cta: 'banner', contact: 'split', header: 'classic', subheader: 'photo' } };
  const tpl = await api('POST', `/template-categories/${cat.id}/templates`, { name: 'Plumber blue', spec });
  await assert.rejects(api('PUT', `/projects/${pid}/template`, { template_id: 9999 }), /404/);
  await api('PUT', `/projects/${pid}/template`, { template_id: tpl.id });

  p = await api('PATCH', `/projects/${pid}`, { settings: { generation: { providerId: provider.id } } });
  assert.equal(p.readiness.ready, true, JSON.stringify(p.readiness.items));
  assert.equal((await api('GET', `/templates/${tpl.id}`)).used_by, 1);

  // One built-in prompt for every site: it cannot be uploaded, created or chosen
  const sitePrompt = await api('GET', '/prompts/site');
  assert.equal(sitePrompt.name, 'Sito completo Elementor (IT)');
  for (const [method, url] of [['GET', '/prompts'], ['POST', '/prompts'], ['GET', '/kits'], ['POST', '/kits']]) {
    assert.equal((await fetch(base + url, { method })).status, 404, `${method} ${url} is gone`);
  }
  const preview = await api('POST', '/prompts/preview', { projectId: pid, content: 'Hello {{site_name}}' });
  assert.match(preview.prompt, /^# Prompt – Creazione sito web WordPress con Elementor\n/, 'custom content is ignored');
  assert.match(preview.prompt, /\| Nome sito \| `Rossi Idraulica` \|/);
  assert.match(preview.prompt, /\| Settore \/ tipo di cliente \| `Plumber` \|/);
  assert.match(preview.prompt, /template Elementor `Plumber blue` della categoria `Idraulici`/);
  assert.match(preview.prompt, new RegExp(`Font: ${spec.style.fonts.heading} \\(titoli\\)`), 'template style described');
  assert.match(preview.prompt, /realizzato con \*\*Contact Form 7\*\*/);
  assert.match(preview.prompt, /\| Altre immagini \| `rossi-idraulica-roma-6\.webp` \|/, 'images without a specific use, named after the client');
  assert.doesNotMatch(preview.prompt, /\{\{[A-Z_]+\}\}/, 'no unresolved variable');
  assert.doesNotMatch(preview.prompt, /Template Kit/);
  assert.match(preview.prompt, /OUTPUT FORMAT/);
  assert.match(preview.prompt, /Values: strings written in English/, 'the site language wins over the Italian text of the prompt');

  const plan = await api('GET', `/projects/${pid}/plan`);
  assert.deepEqual(
    plan.pages.map((pg) => pg.key),
    ['home', 'about', 'services', 'gallery', 'contact', `post-${s1.slug}`, `post-${s2.slug}`, 'single-post', 'header', 'footer']
  );
  assert.ok(plan.estimatedTokens > 0);
  assert.equal(plan.pages.find((pg) => pg.key === 'header').aiFields, 1, 'header: only the button text is written by the AI');
  assert.equal(plan.pages.find((pg) => pg.key === 'about').sharedFields, 9, 'the 3 reviews of About are the ones of Home');

  // Focus keyphrases typed by the user before the generation (optional): kept as typed, the others chosen by the AI
  assert.deepEqual(plan.pages.map((pg) => pg.keyphraseKey), ['home', 'about', 'services', 'gallery', 'contact', `service:${s1.id}`, `service:${s2.id}`, null, null, null]);
  const typed = await api('PATCH', `/projects/${pid}`, { settings: { keyphrases: { about: '  plumbing company   Rome ', [`service:${s2.id}`]: 'emergency plumber Rome', gallery: '', footer: 'no', 'service:x': 'no' } } });
  assert.deepEqual(typed.settings.keyphrases, { about: 'plumbing company Rome', [`service:${s2.id}`]: 'emergency plumber Rome' }, 'tidied; empty and unknown ones dropped');
  assert.equal((await api('GET', `/projects/${pid}/plan`)).pages.find((pg) => pg.key === 'about').keyphrase, 'plumbing company Rome');

  // 5. Generation
  let gen = await waitFor(await api('POST', `/projects/${pid}/generations`));
  assert.equal(gen.status, 'completed', gen.error || '');
  assert.equal(gen.pages_done, 10);
  assert.equal(gen.pages.find((pg) => pg.key === 'about').seo.keyphrase, 'plumbing company Rome', 'the keyphrase of the user is kept');
  assert.equal(gen.pages.find((pg) => pg.key === `post-${s2.slug}`).seo.keyphrase, 'emergency plumber Rome');
  assert.ok(gen.pages.find((pg) => pg.key === 'gallery').seo.keyphrase, 'a page left empty: the AI chooses');
  assert.ok(gen.pages.find((pg) => pg.key === 'about').seo.title, 'the SEO title is still written');
  const home = gen.pages.find((pg) => pg.key === 'home');
  assert.ok(home.seo.title);
  assert.ok(home.seo.keyphrase, 'Yoast focus keyphrase written with the SEO fields');
  assert.ok(!home.fields.some((f) => /hfe_basic_posts/.test(f.id) && f.source === 'ai'), 'the services are shown by the posts widget (the articles themselves): no card text to write');
  const about = gen.pages.find((pg) => pg.key === 'about');
  assert.ok(about.fields.some((f) => /^about\.intro\.heading\d\.title$/.test(f.id) && f.value === 'About Us'), 'subheader title = page title');
  const shared = about.fields.filter((f) => f.source === 'shared');
  assert.equal(shared.length, 9);
  assert.ok(shared.every((f) => f.sharedFrom.page === 'home' && f.value === null));
  for (const pg of gen.pages) for (const f of pg.fields.filter((x) => x.format === 'link')) {
    assert.ok(gen.links.some((l) => l.url === f.value), `${f.id}: ${f.value} is a site link`);
  }

  // 6. Manual edit + single field regeneration (shared texts are edited on their first page)
  const titleField = home.fields.find((f) => f.id === 'home.hero.heading2.title');
  await api('PATCH', `/generations/${gen.id}/pages/home`, { fields: { [titleField.id]: 'Idraulico a Roma 24/7', 'home.s7.testimonial1.testimonial_name': 'Anna Neri' } });
  await api('PATCH', `/generations/${gen.id}/pages/about`, { fields: { [shared[0].id]: 'ignored' } });
  const regen = await api('POST', `/generations/${gen.id}/pages/about/fields/regenerate`, { fieldId: 'about.s2.heading1.title' });
  assert.ok(regen.fields.find((f) => f.id === 'about.s2.heading1.title').value);
  await assert.rejects(api('POST', `/generations/${gen.id}/pages/about/fields/regenerate`, { fieldId: shared[0].id }), /same as on another page/);

  // 7. Export + inspect
  const exp = await api('POST', `/generations/${gen.id}/export`);
  assert.equal(exp.pages, 8, '5 pages, single post, header, footer');
  // The same export in the background (what the Download step does): started, asked how far it is, same result;
  // the photos encoded ahead
  assert.equal((await api('POST', `/projects/${pid}/export/prepare`)).ok, true);
  await assert.rejects(api('GET', `/generations/${gen.id}/export`), /404/);
  let job = await api('POST', `/generations/${gen.id}/export`, { background: true });
  assert.equal(job.running, true);
  assert.equal(job.step, 'images');
  for (let i = 0; i < 400 && job.running; i++) {
    await new Promise((r) => setTimeout(r, 50));
    job = await api('GET', `/generations/${gen.id}/export`);
  }
  assert.equal(job.error, undefined);
  assert.equal(job.result.pages, 8);
  assert.equal(job.result.download, exp.download);
  assert.deepEqual(Object.keys(job.result.timings), ['images', 'crops', 'pages', 'plugin', 'static', 'zip']);
  assert.ok(job.result.timings.images < exp.timings.images + 1000, 'the photos encoded by the first export are reused');
  assert.equal(exp.posts, 2);
  assert.equal(exp.plugin, 'rossi-idraulica-site.zip');
  assert.ok(!exp.checks.some((c) => c.level === 'error'), JSON.stringify(exp.checks));
  const zipRes = await fetch(base.replace('/api', '') + exp.download);
  const zip = new AdmZip(Buffer.from(await zipRes.arrayBuffer()));
  const names = zip.getEntries().map((e) => e.entryName);
  const root = 'output-rossi-idraulica/';
  for (const f of ['rossi-idraulica-site.zip', 'content.md', 'seo.csv', 'INSTRUCTIONS.md', 'CHECKS.md', 'menu.md', 'wordpress-import.xml', 'templates/home.json', 'templates/header.json', 'templates/single-post.json']) {
    assert.ok(names.includes(root + f), `missing ${f}`);
  }
  assert.ok(!names.includes(root + 'elementor-kit.zip'), 'no kit anymore');

  // Static website (HTML, CSS, JavaScript): the same pages without WordPress
  assert.equal(exp.static, 'rossi-idraulica-html.zip');
  assert.deepEqual(exp.staticNotes, [], 'every widget of the templates is rendered');
  const staticBuffer = Buffer.from(await (await fetch(base.replace('/api', '') + exp.staticDownload)).arrayBuffer());
  if (process.env.ESG_KEEP_STATIC) fs.writeFileSync(process.env.ESG_KEEP_STATIC, staticBuffer);
  const st = new AdmZip(staticBuffer);
  const stNames = st.getEntries().map((e) => e.entryName);
  const sr = 'rossi-idraulica-html/';
  for (const f of ['index.html', 'about-us/index.html', 'services/index.html', 'gallery/index.html', 'contact/index.html', 'riparazione-caldaie/index.html', 'bagni-su-misura/index.html', 'cookie-policy/index.html', 'assets/css/site.css', 'assets/js/site.js', 'send.php', 'LEGGIMI.txt']) {
    assert.ok(stNames.includes(sr + f), `static site: missing ${f} in ${stNames.filter((n) => n.endsWith('index.html')).join(', ')}`);
  }
  assert.ok(stNames.filter((n) => n.startsWith(sr + 'assets/img/')).length >= 14, 'the images of the project');
  const homeHtml = st.readAsText(sr + 'index.html');
  const aboutHtml = st.readAsText(sr + 'about-us/index.html');
  assert.match(homeHtml, /<html lang="en">/);
  assert.match(homeHtml, /<link rel="stylesheet" href="assets\/css\/site\.css">/);
  assert.match(aboutHtml, /<link rel="stylesheet" href="\.\.\/assets\/css\/site\.css">/);
  // The menu of the site, the current page marked; links and images relative to each page
  assert.match(homeHtml, /<li class="menu-item current-menu-item"><a class="hfe-menu-item" href="index\.html" aria-current="page">Home<\/a><\/li><li class="menu-item"><a class="hfe-menu-item" href="about-us\/index\.html">/);
  assert.match(aboutHtml, /<a class="hfe-menu-item" href="\.\.\/index\.html">Home<\/a>/);
  assert.match(aboutHtml, /src="\.\.\/assets\/img\/[a-z0-9-]+\.webp"/);
  for (const html of [homeHtml, aboutHtml]) {
    assert.doesNotMatch(html, /esg-image:\/\/|href="\/[a-z]|\{\{esg:|\[contact-form-7/, 'no WordPress placeholder or root address left');
    assert.match(html, /<h1 class="elementor-heading-title/);
  }
  // The contact form posts to send.php (the address of the business), no WordPress shortcode
  const contactHtml = st.readAsText(sr + 'contact/index.html');
  assert.match(contactHtml, /<form class="wpcf7-form esg-contact-form" action="\.\.\/send\.php" method="post"/);
  assert.match(st.readAsText(sr + 'send.php'), /\$to = "info@rossi-idraulica\.example";|\$to = "[^"]+@[^"]+";/);
  // The CSS: base layout, global colors, the rules of the elements, the site CSS of the template
  const stCss = st.readAsText(sr + 'assets/css/site.css');
  assert.match(stCss, /\.e-con\{--display:flex/);
  assert.match(stCss, /:root\{--e-global-color-primary:#[0-9A-F]{6}/i);
  assert.match(stCss, /\.esg-header\{position:relative;z-index:100\}/);
  assert.doesNotMatch(stCss, /esg-image:\/\//);
  assert.match(homeHtml, /<style>\n\.elementor-element-[0-9a-f]{7}\{--flex-direction:/);
  const instructions = zip.readAsText(root + 'INSTRUCTIONS.md');
  assert.match(instructions, /Upload Plugin\*\* → choose `rossi-idraulica-site\.zip`/);
  assert.match(instructions, /template \*\*Plumber blue\*\* \(category \*Idraulici\*\)/);
  assert.match(instructions, /\*\*Contact Form 7\*\*/);
  assert.match(instructions, /without Pro it creates the header and footer as UAE templates/);
  const webp = names.filter((n) => n.startsWith(root + 'images/') && n.endsWith('.webp'));
  assert.equal(webp.filter((n) => !/-(hero|subheader|carousel)\.webp$/.test(n)).length, 6, '6 images');
  assert.equal(webp.filter((n) => /-(hero|subheader)\.webp$/.test(n)).length, 2, 'hero and subheader crops');
  assert.ok(webp.some((n) => /-carousel\.webp$/.test(n)), 'photos of the Home carousel cropped to the same size');
  for (const [file, width, height] of [['plumber-roma-home-hero.webp', 1920, 1080], ['plumber-roma-banner-subheader.webp', 1920, 600]]) {
    const meta = await sharp(zip.readFile(root + 'images/' + file)).metadata();
    assert.deepEqual([meta.width, meta.height], [width, height], file);
  }
  assert.equal((await sharp(zip.readFile(root + 'images/plumber-roma-home.webp')).metadata()).height, 960, 'the full photo is kept for the gallery');

  const homeJson = zip.readAsText(root + 'templates/home.json');
  const homeDoc = JSON.parse(homeJson);
  assert.equal(homeDoc.type, 'page');
  assert.equal(homeDoc.title, 'Home');
  const baseUrl = 'https://rossi-idraulica.it/wp-content/uploads/2026/10/';
  assert.equal(homeDoc.content[0].settings.background_image.url, `${baseUrl}plumber-roma-home-hero.webp`);
  const aboutDoc = JSON.parse(zip.readAsText(root + 'templates/about.json'));
  assert.equal(aboutDoc.content[0].settings.background_image.url, `${baseUrl}plumber-roma-banner-subheader.webp`);
  assert.match(homeJson, /Idraulico a Roma <span class=\\"esg-hl-w\\">24\/7<\/span>/, 'hero title with its last word highlighted (no script on the site)');
  assert.match(homeJson, /tel:\+390612345678/);
  // The services of the Home page are the articles (posts widget): the photo of a service is the featured image of its
  // article (checked with the plugin data below), not an image of the page
  assert.match(JSON.stringify(JSON.parse(homeJson)), /"widgetType":"hfe-basic-posts"/);
  for (const f of names.filter((n) => n.startsWith(root + 'templates/'))) {
    const urls = [...JSON.stringify(JSON.parse(zip.readAsText(f))).matchAll(/"url":"([^"]*)"/g)].map((m) => m[1]).filter((u) => /\.(jpe?g|png|webp)$/.test(u));
    for (const u of urls) assert.ok(u.startsWith(baseUrl), `${f}: placeholder image ${u}`);
  }
  // The 3 reviews of About are the ones of Home (including manual edits)
  const reviewsOf = (doc) => JSON.stringify(doc).match(/"testimonial_(content|name|job)":"[^"]*"/g);
  assert.deepEqual(reviewsOf(aboutDoc), reviewsOf(homeDoc));
  assert.match(JSON.stringify(aboutDoc), /"testimonial_name":"Anna Neri"/);
  // Header: logo + the WordPress menu of the site; footer: services + contacts + copyright
  const header = zip.readAsText(root + 'templates/header.json');
  assert.equal(JSON.parse(header).type, 'header');
  // The logo is the one of the site (Customizer), shown by the Site Logo widget: no image file in the header
  assert.match(JSON.stringify(JSON.parse(header)), /"widgetType":"site-logo","settings":\{"site_logo_fallback":"no"/);
  assert.doesNotMatch(header, /rossi-idraulica-logo\.webp/);
  assert.match(JSON.stringify(JSON.parse(header)), /"widgetType":"navigation-menu","settings":\{"menu":"main-menu"/, 'header menu: the WordPress menu (UAE Navigation Menu), not HTML links');
  assert.doesNotMatch(header, /<script|<style/, 'no code in the header');
  // The CSS of the whole site: a file for the manual import, the Additional CSS with the plugin
  assert.match(zip.readAsText(root + 'additional-css.css'), /\.esg-header\{position:relative;z-index:100\}/);
  assert.doesNotMatch(header, /<li><a href=/, 'no menu written in HTML');
  const footer = zip.readAsText(root + 'templates/footer.json');
  for (const t of ['"esg_menu":"services"', '"esg_menu":"contacts"', `Copyright © ${new Date().getFullYear()} Rossi Idraulica - VAT 123456 | All rights reserved.`]) assert.ok(JSON.stringify(JSON.parse(footer)).includes(t), `footer: ${t}`);
  // Default copyright: credit of the agency, with its link
  assert.ok(footer.includes('Created by <a style=\\"color:var(--e-global-color-primary);font-weight:600\\" href=\\"https://localweb.it/\\" target=\\"_blank\\" title=\\"Local Web – Agenzia Web Marketing Milano\\">Local Web – Agenzia Web Marketing Milano</a> Copyright'), 'footer: agency credit');
  // Legal pages created later by the site owner
  assert.ok(footer.includes('<a href=\\"/cookie-policy\\"'), 'footer: Cookie Policy link');
  assert.ok(footer.includes('<a href=\\"/informativa-sul-trattamento-dei-dati-personali\\"'), 'footer: Privacy Policy link');
  const contact = zip.readAsText(root + 'templates/contact.json');
  assert.ok(contact.includes('[contact-form-7 id=\\"INSERIRE_ID\\" title=\\"Contact form\\"]'));
  assert.match(contact, /"css_classes":\s*"esg-form"/, 'Contact Form 7 styled by the template');
  assert.doesNotMatch(contact, /<style/, 'no CSS on the page: the form CSS is in the Additional CSS');

  const csv = zip.readAsText(root + 'seo.csv');
  assert.match(csv, /"\/riparazione-caldaie\/"/);

  // WordPress plugin: same file in the zip and from its own download link
  const pluginRes = await fetch(base.replace('/api', '') + exp.pluginDownload);
  assert.equal(pluginRes.status, 200);
  const plugin = new AdmZip(Buffer.from(await pluginRes.arrayBuffer()));
  const entryNames = (z) => z.getEntries().map((e) => e.entryName).sort();
  assert.deepEqual(entryNames(plugin), entryNames(new AdmZip(zip.readFile(root + 'rossi-idraulica-site.zip'))));
  const pr = 'rossi-idraulica-site/';
  const php = plugin.readAsText(pr + 'rossi-idraulica-site.php');
  assert.match(php, /Plugin Name: Rossi Idraulica – Site builder/);
  // Elementor is installed and activated by the plugin itself (it can be activated on a fresh WordPress)
  assert.doesNotMatch(php, /Requires Plugins:/);
  assert.ok(php.includes("'slug' => 'elementor', 'file' => 'elementor/elementor.php'"));
  const setup = php.slice(php.indexOf('function setup_dependencies()'));
  assert.ok(setup.indexOf('set_language($messages)') < setup.indexOf('remove_default_content($messages)') && setup.indexOf('remove_default_content($messages)') < setup.indexOf('ensure_plugin(ELEMENTOR, $messages)'), 'language, then sample content removed, then Elementor');
  assert.ok(setup.indexOf('ensure_plugin(ELEMENTOR, $messages)') < setup.indexOf('ensure_theme($messages)'), 'Elementor before everything else');
  // Italian WordPress, tagline, pages saved like in the Elementor editor (Yoast reads their text), SEO score
  assert.match(php, /update_option\('WPLANG', \$locale\)/);
  assert.match(php, /update_option\('blogdescription'/);
  assert.match(php, /'hello-world', 'ciao-mondo'/);
  assert.match(php, /\$document->save\(array\('elements' => \$document->get_elements_data\(\)\)\)/);
  assert.match(php, /'_yoast_wpseo_linkdex'/);
  assert.match(php, /^namespace ESG\\Site_[0-9a-f]{8};$/m);
  assert.doesNotMatch(php, /\{\{[A-Z_]+\}\}/, 'no unfilled placeholder');
  // Without Elementor Pro the header/footer are UAE templates (they survive the deletion of this plugin)
  assert.match(php, /'slug' => 'header-footer-elementor'/);
  assert.match(php, /'post_type' => 'elementor-hf'/);
  assert.ok(php.includes("'ehf_template_type', $tpl['role'] === 'header' ? 'type_header' : 'type_footer'"), 'UAE header / footer type');
  assert.ok(php.includes("array('rule' => array('basic-global')"), 'shown on the entire site');
  assert.ok(!php.includes("'metform") && !php.includes('metform-form') && !php.includes('[metform'), 'Contact Form 7 only');
  const site = JSON.parse(plugin.readAsText(pr + 'data/site.json'));
  assert.equal(site.site.locale, '', 'English site: default WordPress language');
  // Menus of the lists of the templates: the services (filled with the articles by the plugin) and the contacts
  assert.deepEqual(site.menus.services, { name: 'Services' });
  assert.equal(site.menus.contacts.name, 'Contact');
  assert.ok(site.menus.contacts.items.some((i) => i.url === 'mailto:info@rossi-idraulica.it' && i.classes === 'esg-mi esg-mi-email'), 'e-mail item with its icon class');
  assert.ok(site.menus.contacts.items.some((i) => i.url.startsWith('tel:') && i.classes === 'esg-mi esg-mi-phone'), 'phone item with its icon class');
  assert.match(php, /function add_menu_items/);
  assert.match(php, /'post_type' => 'wpcf7_contact_form', 'post_status' => 'any'/, 'the forms already on the site are deleted before ours is created');
  assert.match(php, /'post_date_gmt' => \$date_gmt/, 'services dated in the order of the project');
  assert.equal(site.site.tagline, 'Riparazione caldaie in Roma', 'tagline: main service + city');
  // Login protection, cache, SSL; the premium plugin from the bundled zip; only Hello Elementor; favicon; self-removal
  for (const slug of ['lw-all-in-one', 'loginizer', 'wp-fastest-cache', 'really-simple-ssl']) assert.ok(php.includes(`'slug' => '${slug}'`), slug);
  assert.deepEqual(site.bundledPlugins, [{ zip: 'wp-fastest-cache-premium.zip', file: 'wp-fastest-cache-premium/wpFastestCachePremium.php', name: 'WP Fastest Cache Premium' }]);
  assert.ok(plugin.getEntry(pr + 'plugins/wp-fastest-cache-premium.zip'), 'premium zip bundled');
  assert.match(php, /function remove_other_themes/);
  assert.match(php, /update_option\('site_icon'/);
  assert.match(php, /function remove_self\(\)[\s\S]*deactivate_plugins\(\$basename, true\)[\s\S]*delete_plugins/);
  // Social networks: icons in the footer, profiles for Yoast
  assert.deepEqual(site.socials.map((s) => s.key), ['facebook_url', 'instagram_url']);
  // WhatsApp button: Joinchat with the number
  assert.equal(site.whatsapp, '393331234567');
  assert.ok(php.includes("'slug' => 'creame-whatsapp-me', 'file' => 'creame-whatsapp-me/joinchat.php'"));
  assert.ok(php.includes("$joinchat['telephone'] = $data['whatsapp'];"));
  const footerDoc = plugin.readAsText(pr + 'data/' + site.templates.find((t) => t.role === 'footer').elementor);
  assert.match(footerDoc, /"widgetType":"social-icons"/);
  assert.match(footerDoc, /"url":"https:\/\/www\.facebook\.com\/rossi\.idraulica"/);
  assert.match(footerDoc, /"value":"fab fa-instagram"/);
  // The legal links of the copyright stay relative
  assert.deepEqual(site.relativeLinks, ['/cookie-policy', '/informativa-sul-trattamento-dei-dati-personali']);
  assert.ok(php.includes("in_array($m[2], $r['relative'], true)"), 'relative legal links');
  // Header menu = UAE Navigation Menu: UAE installed also with Elementor Pro, the WordPress Menu widget if UAE is missing
  assert.equal(site.uaeWidgets, true);
  assert.ok(php.includes("!empty($data['uaeWidgets'])") && php.includes("$node['widgetType'] === 'navigation-menu' && empty($r['uae_widgets'])"), 'UAE for the menu, fallback without it');
  // The CSS of the whole site goes to the Additional CSS of the theme, between markers (the owner's CSS stays)
  assert.match(site.siteCss, /\.esg-header\{position:relative;z-index:100\}/);
  assert.match(site.siteCss, /\.esg-form input\[type=submit\]\{width:100%[^}]*background:var\(--e-global-color-primary,#[0-9A-F]{6}\)/, 'form CSS in the Additional CSS, in the global primary color');
  assert.ok(php.includes('wp_update_custom_css_post(') && php.includes("':start */'"), 'Additional CSS');
  assert.deepEqual(site.pages.map((x) => [x.role, x.title, x.slug]), [
    ['home', 'Home', 'home'],
    ['about', 'About Us', 'about-us'],
    ['services', 'Services', 'services'],
    ['gallery', 'Gallery', 'gallery'],
    ['contact', 'Contact', 'contact'],
  ]);
  assert.ok(site.pages.every((x) => x.elementor), 'every page has its Elementor layout');
  assert.deepEqual(site.posts.map((x) => [x.title, x.slug, x.image]), [
    ['Riparazione caldaie', 'riparazione-caldaie', 'plumber-roma-riparazione-caldaie.webp'],
    ['Bagni su misura', 'bagni-su-misura', 'plumber-roma-bagni-su-misura.webp'],
  ]);
  assert.ok(site.posts.every((x) => x.content.length > 100 && x.seo));
  // Yoast SEO: installed by the plugin, focus keyphrase / title / description on pages and articles
  assert.ok(site.posts.every((x) => x.seo.keyphrase) && site.pages.every((x) => x.seo.keyphrase), 'every page and article has a focus keyphrase');
  assert.ok(php.includes("'slug' => 'wordpress-seo'") && php.includes("'_yoast_wpseo_focuskw'") && php.includes("'wpseo_titles'"), 'Yoast SEO installed and filled in');
  assert.equal(site.images.length, 14, '6 images + hero / subheader crops + 5 carousel crops + the site icon');
  assert.equal(site.siteIcon, site.logo.replace(/\.[^.]+$/, '-icon.png'), 'site icon (favicon) made from the logo');
  assert.ok(site.images.some((i) => i.file === site.siteIcon && i.mime === 'image/png'));
  assert.equal(site.images.filter((i) => i.photo).length, 5, 'every image except the logo is a gallery photo');
  assert.equal(site.logo, site.images.find((i) => !i.photo && !/-(hero|subheader|carousel)\./.test(i.file)).file);
  // Each article is designed: hero with its featured image, its content, the services and contacts menus in the sidebar, no comments
  for (const post of site.posts) {
    const doc = JSON.parse(plugin.readAsText(pr + 'data/' + post.elementor));
    const json = JSON.stringify(doc);
    assert.ok(json.includes(`"url":"esg-image://${post.image}"`), `${post.title}: featured image in the hero`);
    assert.ok(json.includes(`"title":"${post.title}"`), `${post.title}: title`);
    assert.doesNotMatch(json, /theme-post-|__dynamic__/, 'no Elementor Pro widget or dynamic tag');
    assert.ok(json.includes('"esg_menu":"services"') && json.includes('"esg_menu":"contacts"'), `${post.title}: the services and contacts menus in the sidebar`);
    assert.doesNotMatch(json, /post-comments|comments/i);
  }
  const pluginPhp = plugin.readAsText(plugin.getEntries().find((e) => e.entryName.endsWith('.php')).entryName);
  assert.match(pluginPhp, /add_filter\('comments_open'/, 'comments closed by the plugin');
  assert.match(pluginPhp, /'comment_status' => 'closed'/);
  for (const img of site.images) assert.ok(plugin.getEntry(pr + 'images/' + img.file), `bundled ${img.file}`);
  assert.deepEqual(site.templates.map((x) => [x.role, x.type]), [['header', 'header'], ['footer', 'footer'], ['single_post', 'single-post']]);
  assert.equal(site.headerFooter, true);
  assert.equal(site.globalStyles.system_colors[0].color, spec.style.colors.primary, 'template colors -> Elementor global colors');
  assert.equal(site.globalStyles.system_typography[0].typography_font_family, spec.style.fonts.heading);
  assert.equal(site.contactForm.plugin, 'cf7');
  assert.equal(site.contactForm.placeholder, '[contact-form-7 id="INSERIRE_ID" title="Contact form"]');
  assert.equal(site.contactForm.recipient, 'info@rossi-idraulica.it');
  // Same fields as before: name, email, phone, message, privacy consent; reply goes to the visitor
  for (const tag of ['[text* your-name', '[email* your-email', '[tel your-phone', '[textarea* your-message', '[acceptance your-consent]', '[submit "Send message"]']) assert.ok(site.contactForm.form.includes(tag), tag);
  assert.match(site.contactForm.body, /Phone: \[your-phone\]/);
  assert.equal(site.contactForm.replyTo, 'Reply-To: [your-name] <[your-email]>');
  assert.equal(site.menu.slug, 'main-menu');
  assert.equal(site.ui.run, 'Create the website');
  const pluginHome = plugin.readAsText(pr + 'data/elementor/home.json');
  assert.match(pluginHome, /"url":"esg-image:\/\/plumber-roma-home[^"]*\.webp"/, 'images point to the bundled files');
  assert.doesNotMatch(pluginHome, /rossi-idraulica\.it\/wp-content|template\.invalid/, 'no base URL / placeholder image in the plugin');
  assert.match(pluginHome, /Idraulico a Roma <span class=\\"esg-hl-w\\">24\/7<\/span>/);

  // 9. Another template: the old generation cannot be exported with it
  const other = await api('POST', `/template-categories/${cat.id}/templates`, { name: 'Other', spec: draft.spec });
  await api('PUT', `/projects/${pid}/template`, { template_id: other.id });
  await assert.rejects(api('POST', `/generations/${gen.id}/export`), /400.*made with another template/);

  // 10. Duplicate keeps the template; deleting the category leaves the project without one
  const copy = await api('POST', `/projects/${pid}/duplicate`);
  assert.equal(copy.site_name, 'Rossi Idraulica (copy)');
  assert.equal(copy.template_id, other.id);
  await api('DELETE', `/template-categories/${cat.id}`);
  const after = await api('GET', `/projects/${pid}`);
  assert.equal(after.template_id, null);
  assert.ok(after.readiness.items.some((i) => i.step === 'template' && i.level === 'error'));
  await api('DELETE', `/projects/${copy.id}`);
});

test('Gallery library: categories, upload, pick images in a project', async () => {
  const kitchens = await api('POST', '/library/categories', { name: 'Kitchens' });
  const baths = await api('POST', '/library/categories', { name: 'Bathrooms' });
  await assert.rejects(api('POST', '/library/categories', { name: 'kitchens' }), /already exists/);
  await assert.rejects(api('POST', '/library/categories', { name: '  ' }), /400/);

  const upload = async (category, names) => {
    const form = new FormData();
    if (category) form.append('category_id', String(category));
    for (const n of names) form.append('files', new Blob([await png('#336699')]), n);
    return api('POST', '/library/images', form);
  };
  const k = await upload(kitchens.id, ['Kitchen One.png', 'kitchen-two.png']);
  assert.equal(k.created.length, 2);
  assert.equal(k.created[0].file_name, 'kitchen-one.png');
  assert.equal(k.created[0].category_id, kitchens.id);
  const loose = await upload(null, ['misc.png']);
  assert.equal(loose.created[0].category_id, null);

  let cats = await api('GET', '/library/categories');
  assert.equal(cats.total, 3);
  assert.equal(cats.uncategorized, 1);
  assert.deepEqual(cats.categories.map((c) => [c.name, c.image_count]), [['Bathrooms', 0], ['Kitchens', 2]]);
  assert.equal((await api('GET', `/library/images?category=${kitchens.id}`)).length, 2);
  assert.equal((await api('GET', '/library/images?category=none')).length, 1);

  // Move to another category, edit ALT; the file is served
  const moved = await api('PATCH', `/library/images/${loose.created[0].id}`, { category_id: baths.id, alt_text: 'Modern bathroom' });
  assert.equal(moved.category_id, baths.id);
  assert.equal((await fetch(`${base}/library/images/${moved.id}/file`)).headers.get('content-type'), 'image/png');

  // Pick from the Gallery in a new project: copied with ALT text, duplicates skipped
  const p = await api('POST', '/projects', { site_name: 'Library Test' });
  const ids = [k.created[0].id, moved.id];
  const added = await api('POST', `/projects/${p.id}/images/from-library`, { ids });
  assert.equal(added.created.length, 2);
  assert.deepEqual(added.created.map((i) => i.file_name), ['library-test-1.png', 'library-test-2.png'], 'Gallery photos renamed after the client');
  assert.equal(added.created[1].alt_text, 'Modern bathroom');
  assert.equal(added.created[1].library_image_id, moved.id);
  assert.equal(added.created[0].width, 2400);
  const again = await api('POST', `/projects/${p.id}/images/from-library`, { ids: [...ids, k.created[1].id] });
  assert.deepEqual([again.created.length, again.skipped], [1, 2]);
  assert.equal(again.created[0].file_name, 'library-test-3.png', 'numbering continues');

  // Deleting from the Gallery (or a category) leaves the project's copy intact
  await api('DELETE', `/library/images/${moved.id}`);
  await api('DELETE', `/library/categories/${kitchens.id}`);
  cats = await api('GET', '/library/categories');
  assert.deepEqual([cats.total, cats.uncategorized], [2, 2]);
  const projImages = await api('GET', `/projects/${p.id}/images`);
  assert.equal(projImages.length, 3);
  for (const img of projImages) assert.equal((await fetch(`${base}/images/${img.id}/file`)).status, 200);
});

test('projects of the two sections: WordPress (default) and code (static website)', async () => {
  const wp = await api('POST', '/projects', {});
  const code = await api('POST', '/projects', { platform: 'code' });
  assert.equal(wp.platform, 'wordpress');
  assert.equal(code.platform, 'code');
  const list = await api('GET', '/projects');
  assert.equal(list.find((p) => p.id === code.id).platform, 'code');
  // A project can be moved to the other section; anything else is refused
  assert.equal((await api('PATCH', `/projects/${wp.id}`, { platform: 'code' })).platform, 'code');
  await assert.rejects(api('PATCH', `/projects/${wp.id}`, { platform: 'joomla' }), /400.*platform/);
  // A copy stays in the section of the original
  await api('POST', `/projects/${code.id}/duplicate`);
  assert.equal((await api('GET', '/projects')).filter((p) => p.platform === 'code').length, 3);
});
