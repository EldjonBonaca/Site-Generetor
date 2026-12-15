import { test } from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';

process.env.STORAGE_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'esg-unit-'));
process.env.ENCRYPTION_KEY ||= 'a'.repeat(64);

const { extractJson, validateValues } = await import('../src/ai/json.js');
const { analyzeDocument } = await import('../src/elementor/analyze.js');
const { applyFieldValues, applyImages, replaceContacts, sanitizeHtml } = await import('../src/elementor/apply.js');
const { encrypt, decrypt, maskKey } = await import('../src/lib/crypto.js');
const { renderTemplate } = await import('../src/generation/prompt-builder.js');

test('extractJson handles fences, chatter and trailing commas', () => {
  assert.deepEqual(extractJson('```json\n{"a": "1",}\n```'), { a: '1' });
  assert.deepEqual(extractJson('Sure! Here it is: {"a": "x"} hope it helps'), { a: 'x' });
  assert.throws(() => extractJson('no json here'), /No JSON/);
});

test('validateValues flattens nested answers and reports missing keys', () => {
  const { values, missing } = validateValues({ home: { hero: { title: 'Hi' } }, other: 3 }, ['home.hero.title', 'home.x']);
  assert.deepEqual(values, { 'home.hero.title': 'Hi' });
  assert.deepEqual(missing, ['home.x']);
});

const sampleDoc = () => ({
  content: [
    {
      id: 'a1', elType: 'section',
      settings: { background_background: 'classic', background_image: { url: 'https://demo/hero.jpg', id: 5 }, background_image_mobile: { url: 'https://demo/hero.jpg', id: 5 } },
      elements: [
        {
          id: 'b1', elType: 'column', settings: { _column_size: 100 },
          elements: [
            { id: 'c1', elType: 'widget', widgetType: 'heading', settings: { title: 'Demo title', header_size: 'h1', title_color: '#fff' }, elements: [] },
            { id: 'c2', elType: 'widget', widgetType: 'text-editor', settings: { editor: '<p>Call hello@demo.com</p>' }, elements: [] },
            { id: 'c3', elType: 'widget', widgetType: 'button', settings: { text: 'Call now', link: { url: 'tel:+15550102030', is_external: '' } }, elements: [] },
            { id: 'c4', elType: 'widget', widgetType: 'ekit-heading', settings: { ekit_heading_title: 'Third party title', ekit_heading_title_tag: 'h2', ekit_heading_seperator_style: 'solid' }, elements: [] },
            { id: 'c5', elType: 'widget', widgetType: 'image', settings: { image: { url: 'https://demo/img.jpg', id: 9 } }, elements: [] },
            { id: 'c6', elType: 'widget', widgetType: 'icon-list', settings: { icon_list: [{ _id: 'i1', text: '+1 (555) 010-2030', link: { url: 'tel:+15550102030' } }] }, elements: [] },
          ],
        },
      ],
    },
  ],
});

test('analyzeDocument finds text fields, image slots and demo contacts', () => {
  const a = analyzeDocument(sampleDoc(), { prefix: 'home', heroName: 'hero' });
  const ids = a.fields.map((f) => f.id);
  assert.ok(ids.includes('home.hero.heading1.title'));
  assert.ok(ids.includes('home.hero.text_editor1.editor'));
  assert.ok(ids.includes('home.hero.ekit_heading1.ekit_heading_title'), 'generic 3rd-party text key');
  assert.ok(!ids.some((id) => id.includes('title_tag') || id.includes('seperator')), 'config values ignored');
  assert.equal(a.fields.find((f) => f.key === 'editor').format, 'html');
  assert.equal(a.slots.length, 2, 'responsive variant is not a separate slot');
  assert.ok(a.contacts.emails.includes('hello@demo.com'));
  assert.ok(a.contacts.phones.some((p) => p.includes('555')));
  assert.equal(a.slots[0].id, 'a1:background_image', 'slot id = element id + settings path');
  assert.equal(a.fields.find((f) => f.key === 'text' && f.widget === 'icon-list').ref, 'c6:icon_list.0.text', 'field ref = element id + settings path');
});

test('apply* functions only touch targeted values', () => {
  const doc = sampleDoc();
  const before = JSON.stringify(doc);
  const a = analyzeDocument(doc, { prefix: 'home', heroName: 'hero' });
  applyFieldValues(doc, a.fields, { 'home.hero.heading1.title': 'New <b>title</b>', 'home.hero.text_editor1.editor': '<p>Hi</p><script>x()</script>' });
  applyImages(doc, a.slots, { [a.slots[0].id]: { url: 'https://site/wp-content/uploads/hero.webp', alt: 'Hero' } });
  replaceContacts(doc, { phone: '+39 06 1234 5678', email: 'info@site.it', replacements: [{ from: '+1 (555) 010-2030', to: '+39 06 1234 5678' }] });

  const sec = doc.content[0];
  const w = sec.elements[0].elements;
  assert.equal(w[0].settings.title, 'New title', 'plain text fields drop html');
  assert.equal(w[0].settings.title_color, '#fff', 'style untouched');
  assert.equal(w[0].id, 'c1', 'ids untouched');
  assert.equal(w[1].settings.editor, '<p>Hi</p>', 'script removed');
  assert.equal(sec.settings.background_image.url, 'https://site/wp-content/uploads/hero.webp');
  assert.equal(sec.settings.background_image_mobile.url, 'https://site/wp-content/uploads/hero.webp', 'responsive variant updated');
  assert.equal(w[2].settings.link.url, 'tel:+390612345678');
  assert.equal(w[5].settings.icon_list[0].text, '+39 06 1234 5678');
  assert.notEqual(JSON.stringify(doc), before);
});

test('sanitizeHtml strips event handlers and javascript urls', () => {
  assert.equal(sanitizeHtml('<a href="javascript:alert(1)" onclick="x()">a</a>'), '<a href="#">a</a>');
});

test('encryption round-trip and masking', () => {
  const enc = encrypt('sk-ant-secret-1234abcd');
  assert.notEqual(enc, 'sk-ant-secret-1234abcd');
  assert.equal(decrypt(enc), 'sk-ant-secret-1234abcd');
  assert.equal(maskKey('sk-ant-secret-1234abcd'), 'sk-...abcd');
});

test('renderTemplate replaces known variables only', () => {
  assert.equal(renderTemplate('Hi {{site_name}} {{ city }} {{unknown}}', { site_name: 'A', city: 'B' }), 'Hi A B {{unknown}}');
});

test('a temporary provider error (503 overloaded) is retried, then explained', async () => {
  const http = await import('node:http');
  const { default: GeminiProvider } = await import('../src/ai/providers/gemini.js');
  let calls = 0;
  let failures = 2;
  const server = http.createServer((req, res) => {
    calls++;
    req.resume();
    if (failures-- > 0) {
      res.writeHead(503, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({ error: { message: 'This model is currently experiencing high demand.' } }));
    }
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ candidates: [{ content: { parts: [{ text: 'OK' }] }, finishReason: 'STOP' }], usageMetadata: {} }));
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  try {
    const provider = new GeminiProvider({ apiKey: 'k', baseUrl, model: 'gemini-test', retryDelays: [1, 1] });
    assert.equal((await provider.generate('hi')).text, 'OK');
    assert.equal(calls, 3, 'two 503 answers, then the answer');
    failures = 10;
    await assert.rejects(provider.generate('hi'), /high demand.*tried 3 times.*another model/);
  } finally {
    server.close();
  }
});

test('an overloaded model hands over to the other models of the provider', async () => {
  const http = await import('node:http');
  const { createProvider } = await import('../src/ai/registry.js');
  const seen = [];
  const server = http.createServer((req, res) => {
    req.resume();
    const model = decodeURIComponent(req.url.match(/models\/([^:]+):/)[1]);
    seen.push(model);
    const send = (status, body) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(body));
    };
    if (model === 'busy-model') return send(503, { error: { message: 'high demand' } });
    if (model === 'old-model') return send(404, { error: { message: 'not found' } });
    send(200, { candidates: [{ content: { parts: [{ text: `OK from ${model}` }] }, finishReason: 'STOP' }], usageMetadata: {} });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  try {
    const provider = createProvider({ type: 'gemini', encrypted_api_key: '', base_url: `http://127.0.0.1:${server.address().port}`, model: 'busy-model', models_json: JSON.stringify(['busy-model', 'old-model', 'free-model']) });
    provider.retryDelays = [1];
    provider.fallbackRetryDelays = [1];
    assert.equal((await provider.generate('hi')).text, 'OK from free-model');
    assert.deepEqual(seen, ['busy-model', 'busy-model', 'old-model', 'free-model']);
    assert.equal(provider.model, 'free-model', 'the next calls use the model that answers');
  } finally {
    server.close();
  }
});

test('copyright line: agency credit by default, links only in the one typed by the user', async () => {
  const { copyrightText, sanitizeCopyright } = await import('../src/generation/plan.js');
  const year = new Date().getFullYear();
  assert.equal(
    copyrightText({ language: 'it', site_name: 'Edil Rossi & Figli', vat_number: '01234567890', copyright: '' }),
    `Creato da <a style="color:var(--e-global-color-primary);font-weight:600" href="https://localweb.it/" target="_blank" title="Local Web – Agenzia Web Marketing Milano">Local Web – Agenzia Web Marketing Milano</a> Copyrights © ${year} Edil Rossi &amp; Figli - P.IVA 01234567890 | Tutti i diritti riservati.`
  );
  assert.match(copyrightText({ language: 'it', site_name: 'Edil', vat_number: '', copyright: '' }), /- P\.IVA 123456 \|/, 'placeholder until the P.IVA is set');
  assert.equal(
    sanitizeCopyright('By <a href="https://x.it/" target="_blank" onclick="evil()">X</a> <script>alert(1)</script>© 2026 A&B <a href="javascript:alert(1)">bad</a>'),
    'By <a href="https://x.it/" target="_blank" rel="noopener">X</a> alert(1)© 2026 A&amp;B bad'
  );
});

test('WhatsApp number for Joinchat: digits with the country code, only when the button is on', async () => {
  const { whatsappNumber } = await import('../src/generation/plan.js');
  const p = (whatsapp_number, language = 'it', whatsapp_enabled = '1') => whatsappNumber({ whatsapp_enabled, whatsapp_number, language });
  assert.equal(p('+39 333 123 4567'), '393331234567');
  assert.equal(p('0039 333 1234567'), '393331234567');
  assert.equal(p('333 123 4567'), '393331234567', 'Italian site: +39 added');
  assert.equal(p('06 1234 5678'), '390612345678', 'landline keeps its 0');
  assert.equal(p('+44 7700 900123', 'en'), '447700900123');
  assert.equal(p('333 123 4567', 'it', ''), null, 'button off');
  assert.equal(p('abc'), null, 'not a number');
});

test('SEO score with the checks of Yoast: green page, thin page, docToHtml of Elementor widgets', async () => {
  const { seoScore, docToHtml } = await import('../src/generation/seo-score.js');
  const filler = 'Lavoriamo con cura e attenzione per ogni cliente della zona, con materiali certificati e tempi chiari. ';
  const body = Array.from({ length: 30 }, () => filler).join('');
  const kp = 'galleria lavori idraulico Roma';
  const html = [
    '<h1>Galleria</h1>',
    `<p>Benvenuti nella galleria lavori idraulico Roma: le foto dei nostri interventi.</p>`,
    `<h2>La nostra galleria lavori idraulico Roma</h2>`,
    `<p>${body} Nella galleria lavori idraulico Roma trovi bagni e caldaie. ${body}</p>`,
    '<h3>Bagni rinnovati</h3>',
    '<img src="a.webp" alt="galleria lavori idraulico Roma bagno"><img src="b.webp" alt="caldaia">',
    '<p><a href="/contatti/">Contattaci</a> <a href="https://www.google.com/maps/search/?api=1&query=Roma">Apri in Google Maps</a></p>',
  ].join('\n');
  const good = seoScore({ html, keyphrase: kp, title: 'Galleria lavori idraulico Roma | Rossi Idraulica', description: 'Galleria lavori idraulico Roma: guarda le foto di bagni, caldaie e impianti realizzati da Rossi Idraulica in città e provincia, con cura.', slug: 'galleria', otherKeyphrases: ['idraulico Roma'] });
  assert.equal(good.rating, 'good', JSON.stringify(good.checks.filter((c) => c.score < 9)));
  assert.ok(good.score >= 85, `score ${good.score}`);

  const thin = seoScore({ html: '<h1>Galleria</h1><p>Le nostre foto.</p><img src="a.webp" alt="">', keyphrase: kp, title: 'Galleria', description: 'Foto', slug: 'galleria', otherKeyphrases: [kp] });
  assert.equal(thin.rating, 'bad');
  assert.ok(thin.checks.some((c) => c.id === 'textLength' && c.score < 0));
  assert.ok(thin.checks.some((c) => c.id === 'previouslyUsed' && c.score < 9));

  const doc = { content: [{ elType: 'container', elements: [
    { elType: 'widget', widgetType: 'heading', settings: { title: 'Chi Siamo', header_size: 'h1' }, elements: [] },
    { elType: 'widget', widgetType: 'text-editor', settings: { editor: '<p>Primo paragrafo.</p>' }, elements: [] },
    { elType: 'widget', widgetType: 'image', settings: { image: { url: 'x.webp', alt: 'Foto <bella>' } }, elements: [] },
    { elType: 'widget', widgetType: 'button', settings: { text: 'Contatti', link: { url: '/contatti/' } }, elements: [] },
    { elType: 'widget', widgetType: 'html', settings: { html: '<style>.a{}</style><p>Testo</p>' }, elements: [] },
  ] }] };
  assert.equal(docToHtml(doc), '<h1>Chi Siamo</h1>\n<p>Primo paragrafo.</p>\n<img src="x.webp" alt="Foto &lt;bella>">\n<p><a href="/contatti/">Contatti</a></p>\n<p>Testo</p>');
});

test('reviews of addon widgets (Template Kits) are texts for the AI', () => {
  const doc = { content: [{ id: 'c1', elType: 'container', settings: {}, elements: [
    { id: 'w1', elType: 'widget', widgetType: 'elementskit-testimonial', settings: { ekit_testimonial_data: [{ _id: 'a1', client_name: 'John Carter', designation: 'Manager', review: 'Great service, fast and friendly team.', rating: '5' }] }, elements: [] },
  ] }] };
  const keys = analyzeDocument(doc, { prefix: 'home' }).fields.map((f) => f.key);
  assert.ok(keys.includes('review'), keys.join(','));
  assert.ok(keys.includes('client_name') && keys.includes('designation'));
  assert.ok(!keys.includes('rating'));
});

test('Contact page: the AI gets the presentation written on the About page', async () => {
  const { relatedContext } = await import('../src/generation/runner.js');
  const long = 'Siamo una ditta di famiglia attiva dal 1985 a Bergamo, specializzata in ristrutturazioni di case e appartamenti con materiali di qualità.';
  const pages = [
    { key: 'about', role: 'about', fields: [{ id: 'a', value: `<p>${long}</p>`, source: 'ai' }, { id: 'b', value: 'Chi siamo', source: 'ai' }] },
    { key: 'contact', role: 'contact', fields: [] },
  ];
  const note = relatedContext(pages, pages[1]);
  assert.ok(note.includes(long) && !note.includes('<p>'));
  assert.equal(relatedContext(pages, pages[0]), '');
});

test('SVG logos: editor exports are cleaned and measured, active content is rejected', async () => {
  const { inspectImage, prepareUpload } = await import('../src/lib/upload.js');
  // Typical Illustrator export: XML prolog, comment, DOCTYPE with entities, foreignObject fallback, i:pgf data
  const illustrator = `﻿<?xml version="1.0" encoding="utf-8"?>
<!-- Generator: Adobe Illustrator 27.0.0, SVG Export Plug-In -->
<!DOCTYPE svg PUBLIC "-//W3C//DTD SVG 1.1//EN" "http://www.w3.org/Graphics/SVG/1.1/DTD/svg11.dtd" [
  <!ENTITY ns_ai "http://ns.adobe.com/AdobeIllustrator/10.0/">
]>
<svg version="1.1" xmlns="http://www.w3.org/2000/svg" xmlns:i="&ns_ai;" x="0px" y="0px" viewBox="0 0 400 120" xml:space="preserve">
<switch><foreignObject requiredExtensions="&ns_ai;" x="0" y="0" width="1" height="1"></foreignObject>
<g i:extraneous="self"><path fill="#C8102E" d="M0 0h400v120H0z"/><text x="10" y="80" font-family="'Montserrat'">Logo on top</text></g></switch>
<i:pgf id="adobe_illustrator_pgf"><![CDATA[eJzs]]></i:pgf>
</svg>`;
  const info = await inspectImage(Buffer.from(illustrator), 'logo.svg');
  assert.equal(info.mime, 'image/svg+xml');
  assert.deepEqual([info.width, info.height], [400, 120]);
  const clean = info.buffer.toString('utf8');
  assert.doesNotMatch(clean, /foreignObject|ENTITY|i:pgf|<!--/);
  assert.match(clean, /<path fill="#C8102E"/);

  const up = await prepareUpload({ buffer: Buffer.from(illustrator), originalname: 'Logo Azienda.SVG' });
  assert.equal(up.info.mime, 'image/svg+xml');
  assert.equal(up.info.width, 400);
  assert.doesNotMatch(up.buffer.toString('utf8'), /foreignObject/);

  const sized = await inspectImage(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="180px" viewBox="0 0 360 90"/>'), 'a.svg');
  assert.deepEqual([sized.width, sized.height], [180, 45]);

  for (const bad of [
    '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>',
    '<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"/>',
    '<svg xmlns="http://www.w3.org/2000/svg"><a href="javascript:alert(1)"><rect/></a></svg>',
    '<svg xmlns="http://www.w3.org/2000/svg"><foreignObject><body xmlns="http://www.w3.org/1999/xhtml"><iframe/></body></foreignObject></svg>'.replace('</foreignObject>', ''),
  ]) {
    await assert.rejects(inspectImage(Buffer.from(bad), 'x.svg'), /active content|not a valid/);
  }
});

test('site icon from the logo: square PNG, the symbol of a wide logo, SVG logos too', async () => {
  const { default: sharp } = await import('sharp');
  const { siteIconFromLogo, ICON_SIZE } = await import('../src/lib/site-icon.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'esg-icon-'));
  // Wide logo: a red square symbol (100 px), a gap, then the name (a dark bar), on a transparent background
  const wide = path.join(dir, 'wide.svg');
  fs.writeFileSync(wide, '<svg xmlns="http://www.w3.org/2000/svg" width="600" height="140"><rect x="10" y="20" width="100" height="100" fill="#ff0000"/><rect x="160" y="50" width="420" height="40" fill="#222222"/></svg>');
  const icon = await siteIconFromLogo(wide, 'image/svg+xml');
  const meta = await sharp(icon).metadata();
  assert.deepEqual([meta.format, meta.width, meta.height, meta.hasAlpha], ['png', ICON_SIZE, ICON_SIZE, true]);
  const { data, info } = await sharp(icon).raw().toBuffer({ resolveWithObject: true });
  const at = (x, y) => [...data.subarray((y * info.width + x) * 4, (y * info.width + x) * 4 + 4)];
  const center = at(256, 256);
  assert.ok(center[0] > 200 && center[1] < 60 && center[3] > 200, `the symbol fills the icon: ${center}`);
  assert.equal(at(4, 4)[3], 0, 'transparent margin');

  // Square-ish PNG logo: the whole logo, centered
  const square = path.join(dir, 'square.png');
  await sharp({ create: { width: 300, height: 260, channels: 4, background: { r: 0, g: 0, b: 255, alpha: 1 } } }).png().toFile(square);
  const sq = await siteIconFromLogo(square, 'image/png');
  const s = await sharp(sq).raw().toBuffer({ resolveWithObject: true });
  const c = [...s.data.subarray((256 * 512 + 256) * 4, (256 * 512 + 256) * 4 + 4)];
  assert.ok(c[2] > 200 && c[3] > 200);
});

test('site icon: a logo made only of words keeps all of it', async () => {
  const { symbolColumns } = await import('../src/lib/site-icon.js');
  // 400 x 50: a first word 150 px wide, a 20 px gap, a second word (a symbol is about square, a word is not)
  const w = 400, h = 50, data = Buffer.alloc(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (x < 150 || x >= 170) data[(y * w + x) * 4 + 3] = 255;
  assert.equal(symbolColumns(data, w, h, 4, [0, 0, 0, 0]), null);
  for (let y = 0; y < h; y++) for (let x = 50; x < 150; x++) data[(y * w + x) * 4 + 3] = 0; // now a 50 px square on the left
  assert.deepEqual(symbolColumns(data, w, h, 4, [0, 0, 0, 0]), [0, 50]);
});

test('key figures: 1200 years of experience or 300% are corrected, believable figures stay', async () => {
  const { believableFigure } = await import('../src/templates/spec.js');
  const { fixKeyFigures } = await import('../src/generation/runner.js');
  assert.equal(believableFigure('1200+', 'Anni di esperienza'), '25+');
  assert.equal(believableFigure('1.200', 'Years of experience'), '25');
  assert.equal(believableFigure('1200', 'Anni di esperienza', true), '25');
  assert.equal(believableFigure('30+', 'Anni di esperienza'), null);
  assert.equal(believableFigure('1200+', 'Clienti soddisfatti'), null, 'customers can be many');
  assert.equal(believableFigure('300%', 'Clienti soddisfatti'), '100%');
  assert.equal(believableFigure('24h', 'Tempo di risposta'), null);

  const page = {
    fields: [
      { id: 'a', share: 'stat1.value', value: '1200+', source: 'ai' },
      { id: 'b', share: 'stat1.label', value: 'Anni di esperienza', source: 'ai' },
      { id: 'c', share: 'stat2.value', value: '850', source: 'ai' },
      { id: 'd', share: 'stat2.label', value: 'Lavori completati', source: 'ai' },
      { id: 'k1', widget: 'counter', key: 'ending_number', ref: 'x1:ending_number', format: 'number', value: '1500', source: 'ai' },
      { id: 'k2', widget: 'counter', key: 'title', ref: 'x1:title', value: 'Anni nel settore', source: 'ai' },
    ],
  };
  assert.equal(fixKeyFigures(page), 2);
  assert.deepEqual(page.fields.map((f) => f.value), ['25+', 'Anni di esperienza', '850', 'Lavori completati', '25', 'Anni nel settore']);
});

test('WordPress plugin: Akismet installed or only activated, Hello Dolly deleted', () => {
  const php = fs.readFileSync(new URL('../src/generation/wp-plugin/plugin.php', import.meta.url), 'utf8');
  assert.match(php, /array\('slug' => 'akismet', 'file' => 'akismet\/akismet\.php'/);
  assert.match(php, /remove_hello_dolly\(\$messages\);\s+foreach \(SITE_PLUGINS as \$plugin\)/, 'before the plugins of the site are installed');
  assert.match(php, /\$file === 'hello\.php' \|\| \$file === 'hello-dolly\/hello\.php'/);
  assert.match(php, /deactivate_plugins\(\$found, true\);\s+\$result = delete_plugins\(\$found\);/);
  // ensure_plugin: a plugin whose folder exists is not downloaded again, only activated
  assert.match(php, /if \(!file_exists\(WP_PLUGIN_DIR \. '\/' \. \$plugin\['file'\]\) && !\(\$folder && is_dir\(WP_PLUGIN_DIR \. '\/' \. \$folder\)\)\) \{/);
});

test('WordPress plugin: Yoast SEO scores, every page and article opened in the editor, analyzed, then saved', () => {
  const php = fs.readFileSync(new URL('../src/generation/wp-plugin/plugin.php', import.meta.url), 'utf8');
  // The server gives the list only with Yoast SEO, after the content is created
  assert.match(php, /\$result\['seo'\] = seo_pass_items\(state\(\)\);/);
  assert.match(php, /function seo_pass_items\(array \$state\) \{\s+if \(!defined\('WPSEO_VERSION'\)\) \{\s+return array\(\);/);
  // The page: at least 5 seconds, then until the score of Yoast is set, then saved; before the plugin removes itself
  assert.match(php, /return wait\(5000\);\s+\}\)\.then\(function \(\) \{\s+return until\(scored, 30000\)/);
  // A tab in the background does not use up the waits; a second try; the reason in the message
  assert.match(php, /spent \+= Math\.min\(now - last, 1000\);/);
  assert.match(php, /return openAndSave\(items\[i\], i\)\.catch\(function \(err\) \{\s+if \(err && err\.message === NO_FRAME\) throw err;\s+return openAndSave\(items\[i\], i\);/);
  // The editor does the work itself and tells the page (nothing of it is read from outside); when the site forbids
  // frames the editors are opened one after the other in the tab, which comes back to the page of the plugin
  assert.match(php, /add_action\('admin_print_footer_scripts', __NAMESPACE__ \. '\\\\seo_editor_script', PHP_INT_MAX\);/);
  assert.match(php, /wp_verify_nonce\(sanitize_text_field\(wp_unslash\(\$_GET\['esg_seo'\]\)\), PAGE\)/);
  assert.match(php, /say\(\{ esgSeo: err \? 'failed' : 'saved'/);
  assert.match(php, /if \(err && err\.message === NO_FRAME\) return inThisTab\(i\);/);
  assert.match(php, /location\.replace\(\(cfg\.next \|\| cfg\.back\)/);
  assert.match(php, /if \(cfg\.seoDone\) afterEditors\(\);/);
  for (const m of php.matchAll(/<script>\s*(\(function \(\) \{[\s\S]*?\}\)\(\);)\s*<\/script>/g)) {
    assert.doesNotThrow(() => new Function(m[1].replace(/<\?php echo wp_json_encode\(\$config\); \?>/, '{}')));
  }
  assert.equal([...php.matchAll(/<script>/g)].length, 2);
  assert.match(php, /getElementById\('yoast_wpseo_linkdex'\)/);
  assert.match(php, /dispatch\('core\/editor'\)\.savePost\(\)/);
  assert.match(php, /getElementById\('publish'\)/);
  assert.ok(php.indexOf('return seoPass(r.seo);') < php.indexOf('return cleanup();'), 'the SEO pass runs before the plugin removes itself');
  // The admin script is valid JavaScript
  const js = /<script>\s*(\(function \(\) \{[\s\S]*?\}\)\(\);)\s*<\/script>/.exec(php)[1].replace(/<\?php echo wp_json_encode\(\$config\); \?>/, '{}');
  assert.doesNotThrow(() => new Function(js));
});

test('service names: capital letter, spelling corrected by the AI, other changes ignored', async () => {
  const { capitalizeFirst, isSpellingFix, tidyServiceNames } = await import('../src/generation/service-names.js');
  const { all, run } = await import('../src/db/index.js');
  assert.equal(capitalizeFirst('  riparazione   caldaie '), 'Riparazione caldaie');
  assert.equal(capitalizeFirst('SEO e marketing'), 'SEO e marketing');
  assert.equal(capitalizeFirst('24h pronto intervento'), '24h pronto intervento', 'a name starting with a figure stays as typed');
  assert.equal(capitalizeFirst('élagage'), 'Élagage');
  assert.ok(isSpellingFix('riparzione caldaie', 'Riparazione caldaie'));
  assert.ok(isSpellingFix('pulizia citta', 'Pulizia città'), 'a missing accent');
  assert.ok(!isSpellingFix('riparazione caldaie', 'Riparazione e manutenzione caldaie'), 'added words');
  assert.ok(!isSpellingFix('bagni', 'Cucine'), 'another word');
  assert.ok(!isSpellingFix('bagni', '<b>Bagni</b>'));

  const { lastInsertRowid: pid } = run('INSERT INTO projects (site_name, language, platform) VALUES (?, ?, ?)', 'Prova', 'it', 'wordpress');
  const add = (name, slug, position) => Number(run('INSERT INTO services (project_id, name, description, slug, position) VALUES (?, ?, ?, ?, ?)', pid, name, '', slug, position).lastInsertRowid);
  const a = add('riparzione caldaie', 'riparzione-caldaie', 0);
  const b = add('bagni su misura', 'bagni', 1);
  const c = add('Impianti', 'impianti', 2);
  let asked = '';
  const changed = await tidyServiceNames(Number(pid), { language: 'it', industry: 'Idraulico' }, async (prompt, options) => {
    asked = prompt;
    assert.equal(options.task, 'service-names');
    return { text: JSON.stringify({ [`s${a}`]: 'Riparazione caldaie', [`s${b}`]: 'Bagni e cucine su misura per tutti', [`s${c}`]: 'Impianti' }) };
  });
  assert.match(asked, /"s\d+": "riparzione caldaie"/);
  assert.deepEqual(changed.map((x) => [x.from, x.to]), [['riparzione caldaie', 'Riparazione caldaie'], ['bagni su misura', 'Bagni su misura']]);
  const rows = all('SELECT name, slug FROM services WHERE project_id = ? ORDER BY position', Number(pid));
  assert.deepEqual(rows.map((r) => ({ ...r })), [
    { name: 'Riparazione caldaie', slug: 'riparazione-caldaie' }, // the automatic address follows the corrected name
    { name: 'Bagni su misura', slug: 'bagni' }, // rewritten by the AI: only the capital letter; the address typed by the user stays
    { name: 'Impianti', slug: 'impianti' },
  ]);
  // The AI fails: the names keep what the user typed, with the capital letter
  add('pronto intervento', 'pronto-intervento', 3);
  const again = await tidyServiceNames(Number(pid), { language: 'it' }, async () => { throw new Error('offline'); });
  assert.deepEqual(again.map((x) => x.to), ['Pronto intervento']);
});

test('texts of the client (notes, service descriptions) reach every prompt as the source of the pages', async () => {
  const { buildPagePrompt, serviceMaterial } = await import('../src/generation/prompt-builder.js');
  const services = [
    { id: 1, name: 'Riparazione caldaie', description: 'Interveniamo in giornata su caldaie a condensazione di ogni marca.', slug: 'riparazione-caldaie' },
    { id: 2, name: 'Bagni', description: '', slug: 'bagni' },
  ];
  const project = { site_name: 'Rossi', language: 'it', phone: '', email: '', address: '', notes: 'Chi siamo: azienda di famiglia nata nel 1998 a Roma, tre generazioni di idraulici.' };
  const fields = [{ id: 'about.text', format: 'html', hint: 'presentation', max: 600 }];
  const about = buildPagePrompt({ promptContent: 'Scrivi i testi.', project, services, service: null, fields, pageTitle: 'Chi siamo', role: 'about' }).prompt;
  assert.ok(about.includes('azienda di famiglia nata nel 1998'), 'the notes of the site');
  assert.match(about, /About page and every "about us" section are built on what the client wrote/);
  assert.ok(about.includes('- Riparazione caldaie: Interveniamo in giornata'), 'what the client wrote about the services');
  assert.ok(!about.includes('- Bagni:'), 'a service without description is not listed there');
  const article = buildPagePrompt({ promptContent: 'Scrivi i testi.', project, services, service: services[0], fields, pageTitle: 'Riparazione caldaie', role: 'post' }).prompt;
  assert.match(article, /WHAT THE CLIENT WROTE ABOUT THIS SERVICE \("Riparazione caldaie"\)/);
  assert.ok(article.includes('Interveniamo in giornata su caldaie a condensazione'));
  assert.equal(serviceMaterial(services, services[1]), '', 'nothing written about this service');
  assert.equal(serviceMaterial([services[1]]), '');
  // The City / service area of the site data is the place of the focus keyphrases (not the town of the address)
  const withCity = buildPagePrompt({ promptContent: 'Scrivi.', project: { ...project, city: 'Bergamo e provincia', address: 'Via Roma 1, Milano' }, services, service: null, fields, pageTitle: 'Home', role: 'home' }).prompt;
  assert.ok(withCity.includes('The place of THIS page is "Bergamo e provincia" (from the "City / service area" of the site data)'));
  assert.ok(withCity.includes('never take the place from the street address'));
  assert.ok(!withCity.includes('The business serves'), 'one place: nothing about other places');

  // Several places: the first is the main one, the service pages take them in turn
  const { servicePlaces, mainPlace, placeOfPage } = await import('../src/lib/util.js');
  assert.deepEqual(servicePlaces(' Milano,  Monza ; Bergamo\nmilano,, '), ['Milano', 'Monza', 'Bergamo']);
  assert.equal(mainPlace('Bergamo, provincia di Bergamo, Lombardia'), 'Bergamo');
  assert.equal(mainPlace(''), '');
  assert.deepEqual([-1, 0, 1, 2, 3].map((i) => placeOfPage('Milano, Monza, Bergamo', i)), ['Milano', 'Milano', 'Monza', 'Bergamo', 'Milano']);
  const many = { ...project, city: 'Milano, Monza, Bergamo' };
  const three = [...services, { id: 3, name: 'Impianti', description: '', slug: 'impianti' }];
  const homePrompt = buildPagePrompt({ promptContent: 'Scrivi.', project: many, services: three, service: null, fields, pageTitle: 'Home', role: 'home' }).prompt;
  assert.ok(homePrompt.includes('The place of THIS page is "Milano"'), 'main pages: the main place');
  assert.ok(homePrompt.includes('The business serves "Milano", "Monza", "Bergamo"'), 'the whole area is named in the texts');
  const placeOf = (service) => /The place of THIS page is "([^"]+)"/.exec(buildPagePrompt({ promptContent: 'Scrivi.', project: many, services: three, service, fields, pageTitle: service.name, role: 'post' }).prompt)[1];
  assert.deepEqual(three.map(placeOf), ['Milano', 'Monza', 'Bergamo'], 'each service page aims at the next place');
  assert.ok(!about.includes('City / service area'), 'no city in the site data: the general rule');
});

test('photos found elsewhere: images of a public page, signed tokens, Google Maps listing, other formats converted', async () => {
  const { imagesOfPage, tokenFor, urlOfToken, scanGooglePlace, isPlacesPhoto, fetchFound } = await import('../src/lib/photo-import.js');
  const html = '<html><head><meta property="og:image" content="/img/cover.jpg"></head><body>' +
    '<img src="/img/logo.png" width="180"><img src="/blank.gif" data-wpfc-original-src="/img/team-300x200.jpg" srcset="/img/team-300x200.jpg 300w, /img/team.jpg 1200w">' +
    '<img src="/img/icon-phone.png"><img src="/img/thumb.jpg" width="80" height="80"><a href="/gallery/work-1.JPG">apri</a><div style="background-image:url(\'/img/hero.webp\')"></div>' +
    '<script>var g = {"photos":["https:\\/\\/cdn.example\\/p\\/a1.jpg?w=1600\\u0026q=80","https:\\/\\/cdn.example\\/p\\/a1.jpg?w=400"]}</script><img src="/img/cover.jpg"></body></html>';
  const urls = imagesOfPage(html, 'https://ref.example/chi-siamo/').map((i) => i.url);
  assert.deepEqual(urls, [
    'https://ref.example/img/cover.jpg', // the page image, listed once
    'https://ref.example/img/team.jpg', // the largest version of a lazy-loaded photo
    'https://ref.example/gallery/work-1.JPG', // a photo opened by a link
    'https://ref.example/img/hero.webp', // a background photo
    'https://cdn.example/p/a1.jpg?w=1600&q=80', // an address in the data of the page, once
  ]);
  assert.ok(!urls.some((u) => /logo|icon|thumb|blank/.test(u)), 'no logo, icon, thumbnail or placeholder');

  // Tokens: only an address this app listed can be fetched
  const token = tokenFor('https://ref.example/img/team.jpg');
  assert.equal(urlOfToken(token), 'https://ref.example/img/team.jpg');
  for (const bad of ['', 'abc', token.replace(/.$/, (c) => (c === 'A' ? 'B' : 'A')), Buffer.from('http://127.0.0.1/admin').toString('base64url') + '.' + token.split('.')[1]]) assert.throws(() => urlOfToken(bad), /not one of the images found/);
  await assert.rejects(fetchFound('http://127.0.0.1:1/x.jpg', { maxBytes: 1000 }), /local network/, 'the server never fetches a local address');

  // Google Maps: the official Places API, with the key of the app (never part of the listed addresses)
  await assert.rejects(scanGooglePlace('Rossi, Via Roma 1', ''), /GOOGLE_MAPS_API_KEY/);
  let asked = null;
  const places = async (url, init) => {
    asked = { url, init };
    return new Response(JSON.stringify({ places: [{ id: 'P1', displayName: { text: 'Rossi Impianti' }, formattedAddress: 'Via Roma 1, Roma', photos: [{ name: 'places/P1/photos/AAA', widthPx: 4000, heightPx: 3000 }, { name: 'places/P1/photos/BBB', widthPx: 1200, heightPx: 900 }, { name: 'bad name' }] }] }), { headers: { 'content-type': 'application/json' } });
  };
  const g = await scanGooglePlace('Rossi Impianti, Via Roma 1, Roma', 'KEY-123', { fetchImpl: places });
  assert.equal(asked.url, 'https://places.googleapis.com/v1/places:searchText');
  assert.equal(asked.init.headers['X-Goog-Api-Key'], 'KEY-123');
  assert.match(asked.init.headers['X-Goog-FieldMask'], /places\.photos/);
  assert.equal(g.place, 'Rossi Impianti – Via Roma 1, Roma');
  assert.deepEqual(g.images.map((i) => i.url), ['https://places.googleapis.com/v1/places/P1/photos/AAA/media?maxWidthPx=2400', 'https://places.googleapis.com/v1/places/P1/photos/BBB/media?maxWidthPx=1200']);
  assert.ok(g.images.every((i) => isPlacesPhoto(i.url) && !i.url.includes('KEY-123')));
  await assert.rejects(scanGooglePlace('x', 'KEY', { fetchImpl: async () => new Response(JSON.stringify({ error: { message: 'API key not valid' } }), { status: 400 }) }), /API key not valid/);
  await assert.rejects(scanGooglePlace('x', 'KEY', { fetchImpl: async () => new Response('{}') }), /not found on Google Maps/);

  // Upload: a JFIF / GIF / AVIF / TIFF file becomes WEBP, a JPG stays a JPG
  const sharp = (await import('sharp')).default;
  const { prepareUpload } = await import('../src/lib/upload.js');
  const base = sharp({ create: { width: 640, height: 400, channels: 3, background: { r: 200, g: 80, b: 40 } } });
  for (const [name, buffer, ext] of [['a.jfif', await base.clone().jpeg().toBuffer(), '.webp'], ['a.gif', await base.clone().gif().toBuffer(), '.webp'], ['a.tiff', await base.clone().tiff().toBuffer(), '.webp'], ['a.jpg', await base.clone().jpeg().toBuffer(), '.jpg']]) {
    const up = await prepareUpload({ buffer, originalname: name });
    assert.equal(up.info.ext, ext, name);
    assert.equal((await sharp(up.buffer).metadata()).format, ext === '.webp' ? 'webp' : 'jpeg', name);
    assert.deepEqual([up.info.width, up.info.height], [640, 400]);
  }
  await assert.rejects(prepareUpload({ buffer: Buffer.from('not an image'), originalname: 'x.heic' }), /not a valid image/);
});

test('addresses of photos pasted by the user (copied in their own browser): each photo once, in its larger version', async () => {
  const { imagesOfList } = await import('../src/lib/photo-import.js');
  const text = [
    'https://scontent.cdninstagram.com/v/t51.2885-15/123_n.jpg?stp=dst-jpg_e35_s1080x1080&_nc_ht=x&oh=aa',
    'https://scontent.cdninstagram.com/v/t51.2885-15/123_n.jpg?stp=dst-jpg_e35_s640x640&_nc_ht=x&oh=bb', // the same photo, smaller
    'https://scontent.cdninstagram.com/v/t51.2885-19/999_n.jpg?stp=dst-jpg_s150x150&oh=cc', // a profile picture
    'https://lh3.googleusercontent.com/p/AF1QipAbc=w203-h152-k-no https://lh3.googleusercontent.com/p/AF1QipXyz=s400',
    'https://static.xx.fbcdn.net/rsrc.php/v3/y4/r/icon.png',
    'https://scontent.fmxp1-1.fna.fbcdn.net/v/t39.30808-6/456_n.jpg?_nc_cat=1&oh=dd,',
    'testo qualsiasi senza indirizzi',
  ].join('\n');
  assert.deepEqual(imagesOfList(text).map((i) => i.url), [
    'https://scontent.cdninstagram.com/v/t51.2885-15/123_n.jpg?stp=dst-jpg_e35_s1080x1080&_nc_ht=x&oh=aa',
    'https://lh3.googleusercontent.com/p/AF1QipAbc=w1600',
    'https://lh3.googleusercontent.com/p/AF1QipXyz=w1600',
    'https://scontent.fmxp1-1.fna.fbcdn.net/v/t39.30808-6/456_n.jpg?_nc_cat=1&oh=dd',
  ]);
  assert.deepEqual(imagesOfList('nessun indirizzo'), []);
});

test('links to a profile: the public embed page of the network is read; a Google Maps link is told apart', async () => {
  const { embedPageOf, imagesOfPage, isMapsLink, placeNameOfLink, scanPage } = await import('../src/lib/photo-import.js');
  const embed = (u) => embedPageOf(new URL(u))?.href || null;
  assert.equal(embed('https://www.instagram.com/rossi.impianti/'), 'https://www.instagram.com/rossi.impianti/embed/');
  assert.equal(embed('https://instagram.com/rossi.impianti?igsh=abc'), 'https://www.instagram.com/rossi.impianti/embed/');
  assert.equal(embed('https://www.instagram.com/p/Cabc123/?img_index=1'), 'https://www.instagram.com/p/Cabc123/embed/');
  assert.equal(embed('https://www.instagram.com/explore/'), null);
  assert.equal(embed('https://www.instagram.com/rossi/embed/'), null, 'already the embed page');
  assert.match(embed('https://www.facebook.com/RossiImpianti/'), /^https:\/\/www\.facebook\.com\/plugins\/page\.php\?tabs=timeline.*href=https%3A%2F%2Fwww\.facebook\.com%2FRossiImpianti$/);
  assert.equal(embed('https://www.facebook.com/login/'), null);
  assert.equal(embed('https://www.rossi.it/instagram/'), null, 'another website is read as it is');

  // The embed page holds the photos in its data, escaped several times, in several sizes: each photo once, the largest
  const html = '<script>{"contextJSON":"{\\"display_url\\":\\"https:\\\\\\/\\\\\\/scontent.cdninstagram.com\\\\\\/v\\\\\\/t51.2885-15\\\\\\/111_n.jpg?stp=dst-jpg_e35_p640x640\\\\u0026oh=aa\\",\\"big\\":\\"https:\\\\\\/\\\\\\/scontent.cdninstagram.com\\\\\\/v\\\\\\/t51.2885-15\\\\\\/111_n.jpg?stp=dst-jpg_e35_p1080x1080\\\\u0026oh=bb\\",\\"pic\\":\\"https:\\\\\\/\\\\\\/scontent.cdninstagram.com\\\\\\/v\\\\\\/t51.2885-19\\\\\\/999_n.jpg?stp=dst-jpg_s150x150\\\\u0026oh=cc\\"}"}</script>';
  assert.deepEqual(imagesOfPage(html, 'https://www.instagram.com/rossi/embed/').map((i) => i.url), ['https://scontent.cdninstagram.com/v/t51.2885-15/111_n.jpg?stp=dst-jpg_e35_p1080x1080&oh=bb']);

  // scanPage asks the embed page and reports the profile the user gave
  let fetched = '';
  const fetchImpl = async (url) => {
    fetched = url;
    return new Response(html, { headers: { 'content-type': 'text/html' } });
  };
  const lookup = async () => [{ address: '93.184.216.34', family: 4 }];
  const res = await scanPage('instagram.com/rossi/', { fetchImpl, lookup });
  assert.equal(fetched, 'https://www.instagram.com/rossi/embed/');
  assert.deepEqual([res.page, res.images.length, res.latestOnly, res.loginOnly], ['https://instagram.com/rossi/', 1, true, true]);

  for (const u of ['https://maps.app.goo.gl/pkGDp', 'https://www.google.com/maps/place/LocalWeb/@45.4,9.1,17z', 'https://www.google.it/maps/place/X', 'g.page/rossi', 'https://goo.gl/maps/abc']) assert.ok(isMapsLink(u), u);
  for (const u of ['https://www.rossi.it/maps', 'https://www.instagram.com/maps']) assert.ok(!isMapsLink(u), u);
  assert.equal(placeNameOfLink('https://www.google.com/maps/place/Rossi+Impianti+S.r.l./@45,9,17z/data=x'), 'Rossi Impianti S.r.l.');
  assert.equal(placeNameOfLink('https://maps.app.goo.gl/pkGDp'), '');
});

test('existing website of the client: texts of its main pages (without menus, forms, repeated lines), its photos, and the prompt', async () => {
  const { readClientSite, textOfPage, internalLinks, MAX_SITE_TEXT } = await import('../src/lib/client-site.js');
  const { buildPagePrompt, websiteMaterial } = await import('../src/generation/prompt-builder.js');
  const shell = (title, body) => '<html><head><title>' + title + '</title><style>p{color:red}</style></head><body><header><nav><a href="/">Home</a><a href="/chi-siamo/">Chi siamo</a><a href="/servizi/">Servizi</a><a href="/privacy-policy/">Privacy</a><a href="/blog/2020/vecchio-articolo/">Articolo</a><a href="https://altro.example/">Altro</a><a href="/listino.pdf">Listino</a></nav></header><main>' + body + '</main><footer><p>Rossi Impianti S.r.l. tutti i diritti riservati, sede di Roma.</p></footer><script>var x = "<p>non un testo del sito, solo codice</p>";</script></body></html>';
  const pages = {
    'https://rossi.example/': shell('Rossi Impianti', '<h1>Idraulici a Roma dal 1998</h1><p>Siamo un&#39;azienda di famiglia: tre generazioni di idraulici al servizio di Roma e provincia.</p><img src="/foto/squadra.jpg" width="1200" height="800"><img src="/icone/logo.svg"><form><p>Compila il modulo per essere richiamato da un nostro tecnico.</p></form><p>Leggi di più</p>'),
    'https://rossi.example/chi-siamo/': shell('Chi siamo', '<h2>La nostra storia</h2><p>Nel 1998 Mario Rossi apre la prima officina in via Appia con due collaboratori.</p><p>Siamo un&#39;azienda di famiglia: tre generazioni di idraulici al servizio di Roma e provincia.</p><h2>Titolo senza testo</h2>'),
    'https://rossi.example/servizi/': shell('Servizi', '<h2>Riparazione caldaie</h2><ul><li>Interveniamo in giornata su caldaie a condensazione di ogni marca.</li></ul><img src="https://rossi.example/foto/caldaia.jpg"><img src="/foto/squadra.jpg">'),
  };
  const asked = [];
  const fetchImpl = async (url) => {
    asked.push(url);
    return pages[url] ? new Response(pages[url], { headers: { 'content-type': 'text/html; charset=utf-8' } }) : new Response('no', { status: 404 });
  };
  const lookup = async () => [{ address: '93.184.216.34', family: 4 }];

  assert.deepEqual(internalLinks(pages['https://rossi.example/'], 'https://rossi.example/'), ['https://rossi.example/chi-siamo/', 'https://rossi.example/servizi/'], 'pages of the site only: no privacy, old article, file or other site');
  const home = textOfPage(pages['https://rossi.example/']);
  assert.equal(home.title, 'Idraulici a Roma dal 1998');
  assert.equal(home.text, "# Idraulici a Roma dal 1998\nSiamo un'azienda di famiglia: tre generazioni di idraulici al servizio di Roma e provincia.", 'no menu, form, footer, script or "read more"');

  const site = await readClientSite('rossi.example', { fetchImpl, lookup });
  assert.deepEqual(site.pages.map((p) => new URL(p.url).pathname), ['/', '/chi-siamo/', '/servizi/']);
  assert.match(site.text, /=== Chi siamo \(\/chi-siamo\/\) ===\n# La nostra storia\nNel 1998 Mario Rossi apre/);
  assert.equal(site.text.match(/tre generazioni di idraulici/g).length, 1, 'a sentence repeated on another page is kept once');
  assert.doesNotMatch(site.text, /Titolo senza testo|tutti i diritti|Compila il modulo|non un testo/);
  assert.match(site.text, /# Riparazione caldaie\nInterveniamo in giornata/);
  assert.deepEqual(site.images.map((i) => i.url), ['https://rossi.example/foto/squadra.jpg', 'https://rossi.example/foto/caldaia.jpg'], 'each photo once, no logo');
  assert.ok(site.text.length <= MAX_SITE_TEXT);
  // Only what is asked for
  const onlyPhotos = await readClientSite('https://rossi.example/', { texts: false, photos: true, fetchImpl, lookup });
  assert.equal(onlyPhotos.text, '');
  assert.equal(onlyPhotos.images.length, 2);
  assert.equal((await readClientSite('https://rossi.example/', { texts: true, photos: false, fetchImpl, lookup })).images.length, 0);
  // Never a private address
  await assert.rejects(readClientSite('http://127.0.0.1/', { fetchImpl }), /./);

  // The prompt: the texts as facts to rewrite, after the instructions of the client; nothing without them
  const project = { site_name: 'Rossi', language: 'it', phone: '', email: '', address: '', notes: '', website_url: site.url, website_text: site.text };
  const fields = [{ id: 'about.text', format: 'html', hint: 'presentation', max: 600 }];
  const prompt = buildPagePrompt({ promptContent: 'Scrivi i testi.', project, services: [], service: null, fields, pageTitle: 'Chi siamo', role: 'about' }).prompt;
  assert.match(prompt, /=== TEXTS OF THE WEBSITE THE CLIENT ALREADY HAS \(https:\/\/rossi\.example\/\) ===/);
  assert.match(prompt, /Nel 1998 Mario Rossi apre/);
  assert.match(prompt, /never copy a sentence as it is/);
  assert.equal(websiteMaterial(''), '');
  assert.doesNotMatch(buildPagePrompt({ promptContent: 'Scrivi i testi.', project: { ...project, website_text: '' }, services: [], service: null, fields, pageTitle: 'Chi siamo', role: 'about' }).prompt, /WEBSITE THE CLIENT ALREADY HAS/);
});

test('structure of the inner pages: each template has its own (About, Services, Gallery, Contact), saved templates keep theirs', async () => {
  const { buildSite } = await import('../src/templates/builder.js');
  const { DEFAULT_SPEC, LAYOUTS, sanitizeSpec } = await import('../src/templates/spec.js');
  const site = {
    lang: 'it', siteName: 'Rossi', phone: '+39 06 1234 5678', phone2: '', email: 'info@rossi.it', address: 'Via Roma 1, Roma', copyright: '© Rossi', hasLogo: true, mapEmbed: false,
    contactShortcode: '[contact-form-7 id="1"]', menuSlug: 'menu', socials: [],
    pages: { home: { title: 'Home', url: '/' }, about: { title: 'Chi siamo', url: '/chi-siamo/' }, services: { title: 'Servizi', url: '/servizi/' }, gallery: { title: 'Galleria', url: '/galleria/' }, contact: { title: 'Contatti', url: '/contatti/' } },
    services: [{ name: 'Caldaie', url: '/caldaie/' }, { name: 'Bagni', url: '/bagni/' }],
  };
  const all = ['about', 'stats', 'features', 'services', 'process', 'gallery', 'reviews', 'faq', 'highlights', 'cta'];
  const page = (role, layout, sections = all) => buildSite(sanitizeSpec({ ...DEFAULT_SPEC, sections, layout: { ...DEFAULT_SPEC.layout, ...layout } }), site).docs[role];
  // What a section is, from its widgets
  const kind = (section) => {
    const json = JSON.stringify(section);
    const has = (w) => json.includes('"widgetType":"' + w + '"');
    if (has('testimonial')) return 'reviews';
    if (has('counter') || /"stat\d\.value"/.test(json)) return 'stats';
    if (has('image-gallery')) return 'photos';
    if (has('shortcode')) return 'form';
    if (has('accordion') || has('toggle')) return 'faq';
    return 'other';
  };
  const kinds = (role, layout, sections) => page(role, layout, sections).doc.content.map(kind);
  const count = (role, layout, sections) => page(role, layout, sections).doc.content.length;

  // A template saved before these structures has none of the keys: it gets the first value of each, the pages it always had
  const old = sanitizeSpec({ ...DEFAULT_SPEC, layout: { hero: 'center' } }).layout;
  assert.deepEqual([old.aboutPage, old.aboutFlow, old.servicesPage, old.galleryPage, old.contactPage], ['rows', 'proof', 'grid', 'grid', 'form']);
  assert.equal(count('services', {}, DEFAULT_SPEC.sections), 3, 'banner, services, call to action');
  assert.equal(count('gallery', {}, DEFAULT_SPEC.sections), 3, 'banner, photos, call to action');
  assert.equal(count('contact', {}, DEFAULT_SPEC.sections), 2, 'banner, details + form');

  // About: every presentation holds the same two texts and the title, in another arrangement
  const texts = (doc) => [...doc.marks.values()].filter((m) => /presentation/.test(m.hint || '')).length;
  const shapes = new Set();
  for (const aboutPage of LAYOUTS.aboutPage) {
    const doc = page('about', { aboutPage });
    assert.equal(texts(doc), 3, aboutPage + ': title, first text, second text');
    shapes.add(JSON.stringify(doc.doc.content.slice(1, 3).map((s) => [s.settings.flex_direction, s.elements.length, (JSON.stringify(s).match(/"widgetType":"image"/g) || []).length])));
  }
  assert.equal(shapes.size, LAYOUTS.aboutPage.length, 'four different arrangements');
  // ...and what follows it
  assert.equal(kinds('about', { aboutFlow: 'voices' })[3], 'reviews', 'the reviews first');
  assert.equal(kinds('about', { aboutFlow: 'proof' }).at(-1), 'reviews');
  assert.ok(count('about', { aboutFlow: 'method' }) > count('about', { aboutFlow: 'proof' }), 'how we work is added');
  assert.equal(count('about', { aboutFlow: 'method' }, DEFAULT_SPEC.sections), count('about', { aboutFlow: 'proof' }, DEFAULT_SPEC.sections), 'only sections the template has');

  // Services, Gallery, Contact
  assert.ok(kinds('services', { servicesPage: 'trust' }).includes('reviews'));
  assert.ok(kinds('services', { servicesPage: 'guided' }).includes('faq'));
  assert.ok(!kinds('services', { servicesPage: 'guided' }, DEFAULT_SPEC.sections).includes('faq'), 'no questions in a template without them');
  assert.deepEqual(kinds('gallery', { galleryPage: 'voices' }).slice(1, 3), ['photos', 'reviews']);
  assert.equal(kinds('gallery', { galleryPage: 'proof' })[2], 'photos', 'the guarantees come before the photos');
  assert.equal(kinds('contact', { contactPage: 'answers' }).at(-1), 'faq');
  assert.equal(kinds('contact', { contactPage: 'voices' }, DEFAULT_SPEC.sections).at(-1), 'reviews');
  assert.equal(count('contact', { contactPage: 'answers' }, DEFAULT_SPEC.sections), 2, 'neither questions nor guarantees in the template: nothing added');
});

test('Home sections chosen for the category: the promise of the business and who it works for', async () => {
  const { buildSite } = await import('../src/templates/builder.js');
  const { DEFAULT_SPEC, LAYOUTS, OPTIONAL_SECTIONS, sanitizeSpec, sanitizeSections } = await import('../src/templates/spec.js');
  const { withSuitedSections, sanitizeProfile } = await import('../src/templates/industry.js');
  const { designPlan, DIRECTIONS } = await import('../src/templates/directions.js');
  const { technicalInstructions } = await import('../src/templates/generate.js');
  const site = {
    lang: 'it', siteName: 'Studio Bianchi', phone: '+39 06 1234 5678', phone2: '', email: 'info@bianchi.it', address: 'Via Roma 1, Roma', copyright: '© Bianchi', hasLogo: true, mapEmbed: false,
    contactShortcode: '[contact-form-7 id="1"]', menuSlug: 'menu', socials: [],
    pages: { home: { title: 'Home', url: '/' }, about: { title: 'Chi siamo', url: '/chi-siamo/' }, services: { title: 'Servizi', url: '/servizi/' }, gallery: { title: 'Galleria', url: '/galleria/' }, contact: { title: 'Contatti', url: '/contatti/' } },
    services: [{ name: 'Consulenza', url: '/consulenza/' }],
  };
  assert.ok(OPTIONAL_SECTIONS.includes('manifesto') && OPTIONAL_SECTIONS.includes('audience'));
  assert.deepEqual(sanitizeSections(['about', 'manifesto', 'features', 'audience', 'services', 'gallery', 'reviews']).slice(1, 4), ['manifesto', 'features', 'audience']);
  const home = (layout, sections) => buildSite(sanitizeSpec({ ...DEFAULT_SPEC, sections, layout: { ...DEFAULT_SPEC.layout, ...layout } }), site).docs.home;
  const hints = (doc) => [...doc.marks.values()].map((m) => m.hint || '');
  const sections = ['about', 'manifesto', 'features', 'audience', 'services', 'gallery', 'reviews'];

  // The promise: one sentence written by the AI, signed with the name of the business (fixed), in three forms
  for (const manifesto of LAYOUTS.manifesto) {
    const doc = home({ manifesto }, sections);
    assert.equal(doc.doc.content.length, 8, manifesto + ': the hero and seven sections');
    assert.equal(hints(doc).filter((h) => /promise of the business in ONE sentence/.test(h)).length, 1, manifesto);
    const block = JSON.stringify(doc.doc.content[2]);
    assert.ok(block.includes('"title":"Studio Bianchi"'), manifesto + ': signed with the business name');
    assert.equal(/"background_image"/.test(block), manifesto === 'photo', manifesto + ': a photo behind it only in "photo"');
    assert.equal(/"widgetType":"image"/.test(block), manifesto === 'split', manifesto + ': a photo beside it only in "split"');
  }
  // Who we work for: three kinds of customers, each a title and a text
  for (const audience of LAYOUTS.audience) {
    const doc = home({ audience }, sections);
    assert.equal(hints(doc).filter((h) => /kind of customer \d of 3/.test(h)).length, 3, audience);
    assert.equal((JSON.stringify(doc.doc.content[4]).match(/"widgetType":"icon-box"/g) || []).length, 3, audience);
  }
  // A template without them: nothing of them on the Home page, nothing asked to the AI
  assert.ok(!hints(home({}, DEFAULT_SPEC.sections)).some((h) => /promise of the business in ONE sentence|kind of customer/.test(h)));
  assert.doesNotMatch(technicalInstructions('Italian', DEFAULT_SPEC.sections), /manifestoText|"audience"/);
  assert.match(technicalInstructions('Italian', sections), /"manifestoText"[\s\S]*"audience": \[3 ×/);

  // Categories analysed before these sections existed: the ones that suit their name, at their natural place
  const profile = sanitizeProfile({ business: 'x', sections: ['about', 'stats', 'features', 'cta', 'services', 'gallery', 'reviews'] });
  const suited = (name) => withSuitedSections(profile, { name }).sections;
  assert.deepEqual(suited('Avvocati').slice(0, 5), ['about', 'manifesto', 'stats', 'features', 'audience'], 'a law firm: its promise, and who it works for');
  assert.ok(suited('Ristoranti e pizzerie').includes('manifesto') && !suited('Ristoranti e pizzerie').includes('audience'));
  assert.ok(suited('Idraulici').includes('audience') && !suited('Idraulici').includes('manifesto'));
  assert.ok(suited('Categoria sconosciuta').includes('audience'), 'nothing recognised: who we work for');
  assert.equal(withSuitedSections(null, { name: 'Idraulici' }), null);
  const analysed = { ...profile, sections: ['about', 'manifesto', 'features', 'services', 'gallery', 'reviews'] };
  assert.equal(withSuitedSections(analysed, { name: 'Idraulici' }), analysed, 'an analysis that knows them is not changed');

  // The planner gives them to templates of the category, and the templates of a category take different forms of them
  let seed = 5;
  const rng = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
  const saved = [];
  for (let i = 0; i < 4; i++) {
    const plan = designPlan(DIRECTIONS[i], saved, rng, withSuitedSections(profile, { name: 'Avvocati' }));
    saved.push({ style: { ...plan.style, fonts: plan.fonts }, layout: plan.layout, sections: plan.sections });
  }
  assert.ok(saved.some((x) => x.sections.includes('manifesto')) && saved.some((x) => x.sections.includes('audience')));
  assert.equal(new Set(saved.slice(0, 3).map((x) => x.layout.manifesto)).size, 3, 'three templates, three forms of the promise');
  assert.equal(new Set(saved.map((x) => x.layout.aboutPage)).size, 4, 'four templates, four About pages');
});
