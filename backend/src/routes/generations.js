/** Generation jobs: plan/estimate, start, poll, edit, regenerate, export, download. */
import fs from 'node:fs';
import path from 'node:path';
import { Router } from 'express';
import { all, get, run, parseJson } from '../db/index.js';
import { config } from '../config.js';
import { badRequest, notFound, HttpError, slugify } from '../lib/util.js';
import { loadContext, checkReadiness, siteLinks, hasDesign, designInfo, keyphraseKey, ownKeyphrase } from '../generation/plan.js';
import { initPages, runGeneration, regenerateField, cancelGeneration, isRunning } from '../generation/runner.js';
import { sitePromptFor } from '../generation/site-prompt.js';
import { BUILDER_VERSION } from '../templates/builder.js';
import { exportGeneration, prepareExportImages, pluginFile, staticFile } from '../generation/exporter.js';
import { buildPagePrompt, estimateTokens } from '../generation/prompt-builder.js';
import { canUseProvider } from '../lib/owner.js';
import { kitLayoutSignatures } from '../kits/site.js';

const router = Router();

function serialize(row, full = true) {
  const output = parseJson(row.output_json, { pages: [] });
  const base = {
    id: row.id,
    project_id: row.project_id,
    provider_id: row.provider_id,
    provider: row.provider_id ? get('SELECT name, model, type FROM ai_providers WHERE id = ?', row.provider_id) || null : null,
    status: row.status,
    running: isRunning(row.id),
    progress: row.progress,
    tokens_used: row.tokens_used,
    error: row.error,
    output_file: row.output_file,
    created_at: row.created_at,
    updated_at: row.updated_at,
    page_count: output.pages.length,
    pages_done: output.pages.filter((p) => p.status === 'done').length,
  };
  if (!full) return base;
  return { ...base, config: parseJson(row.config_json, {}), log: parseJson(row.log_json, []), pages: output.pages, links: output.links || [] };
}

const requireGen = (id) => {
  const row = get('SELECT * FROM generations WHERE id = ?', id);
  if (!row) throw notFound('Generation');
  return row;
};

/** Pages that would be generated + estimated tokens (shown before starting). */
router.get('/projects/:id/plan', (req, res) => {
  const ctx = loadContext(req.params.id);
  if (!ctx) throw notFound('Project');
  const readiness = checkReadiness(ctx, req.user);
  if (!hasDesign(ctx)) return res.json({ pages: [], estimatedTokens: 0, readiness });
  const links = siteLinks(ctx);
  const SITE_PROMPT = sitePromptFor(ctx);
  let total = 0;
  const pages = initPages(ctx).map((p) => {
    const aiFields = p.fields.filter((f) => f.source === 'ai');
    const service = p.serviceId ? ctx.services.find((s) => s.id === p.serviceId) : null;
    const { prompt, system } = buildPagePrompt({ promptContent: SITE_PROMPT.content, project: ctx.project, services: ctx.services, service, fields: aiFields, pageTitle: p.title, role: p.role, links, ctx });
    // input + output (values ≈ max length of each field) + SEO
    const est = estimateTokens(prompt + system) + Math.ceil(aiFields.reduce((s, f) => s + (f.maxLength || 80) + f.id.length + 6, 0) / 3.5) + 80;
    total += est;
    // keyphraseKey: where the focus keyphrase typed by the user for this page is kept (null: a page without SEO)
    return { key: p.key, title: p.title, role: p.role, keyphraseKey: keyphraseKey(p), keyphrase: ownKeyphrase(ctx, p), aiFields: aiFields.length, autoFields: p.fields.filter((f) => f.source === 'auto').length, sharedFields: p.fields.filter((f) => f.source === 'shared').length, slots: p.slotCount, prompt: SITE_PROMPT.name, estimatedTokens: est };
  });
  res.json({ pages, estimatedTokens: total, readiness, links });
});

router.get('/projects/:id/generations', (req, res) => {
  res.json(all('SELECT * FROM generations WHERE project_id = ? ORDER BY id DESC', req.params.id).map((g) => serialize(g, false)));
});

/** Start a new generation (runs in the background). */
router.post('/projects/:id/generations', (req, res) => {
  const ctx = loadContext(req.params.id);
  if (!ctx) throw notFound('Project');
  const readiness = checkReadiness(ctx, req.user);
  if (!readiness.ready) throw new HttpError(422, 'The project is not ready for generation.', readiness.items.filter((i) => i.level === 'error'));
  const active = get("SELECT id FROM generations WHERE project_id = ? AND status IN ('queued', 'running')", ctx.project.id);
  if (active && isRunning(active.id)) throw badRequest('A generation is already running for this project.');

  const gen = ctx.settings.generation;
  const pages = initPages(ctx);
  if (!pages.length) throw badRequest('No pages to generate: choose a template.');
  const { lastInsertRowid } = run(
    'INSERT INTO generations (project_id, provider_id, status, config_json, output_json) VALUES (?, ?, ?, ?, ?)',
    ctx.project.id,
    gen.providerId,
    'queued',
    JSON.stringify({ prompt: sitePromptFor(ctx).name, ...designInfo(ctx), builderVersion: BUILDER_VERSION }),
    JSON.stringify({ pages, links: siteLinks(ctx) })
  );
  runGeneration(lastInsertRowid).catch((e) => console.error('[generation]', e)); // background job
  prepareExportImages(ctx.project.id); // the photos of the export, encoded while the AI writes
  res.status(202).json(serialize(requireGen(lastInsertRowid)));
});

router.get('/generations/:gid', (req, res) => res.json(serialize(requireGen(req.params.gid))));

router.delete('/generations/:gid', (req, res) => {
  const g = requireGen(req.params.gid);
  if (isRunning(g.id)) throw badRequest('Cancel the generation first.');
  run('DELETE FROM generations WHERE id = ?', g.id);
  fs.rmSync(path.join(config.outputDir, String(g.id)), { recursive: true, force: true });
  res.status(204).end();
});

router.post('/generations/:gid/cancel', (req, res) => {
  const g = requireGen(req.params.gid);
  cancelGeneration(g.id);
  res.json({ ok: true });
});

/** Manual edits from the preview: { fields: { id: value }, seo: { keyphrase, title, description, slug } } */
router.patch('/generations/:gid/pages/:key', (req, res) => {
  const g = requireGen(req.params.gid);
  if (isRunning(g.id)) throw badRequest('Wait for the generation to finish before editing.');
  const output = parseJson(g.output_json, { pages: [] });
  const page = output.pages.find((p) => p.key === req.params.key);
  if (!page) throw notFound('Page');
  for (const [id, value] of Object.entries(req.body?.fields || {})) {
    const f = page.fields.find((x) => x.id === id);
    if (!f || f.source === 'shared' || typeof value !== 'string') continue;
    f.value = value.slice(0, 20000);
    f.source = 'manual';
  }
  if (typeof req.body?.title === 'string' && req.body.title.trim()) page.title = req.body.title.trim().slice(0, 200);
  if (req.body?.seo) {
    const s = req.body.seo;
    if (typeof s.keyphrase === 'string') page.seo.keyphrase = s.keyphrase.slice(0, 100);
    if (typeof s.title === 'string') page.seo.title = s.title.slice(0, 200);
    if (typeof s.description === 'string') page.seo.description = s.description.slice(0, 400);
    if (typeof s.slug === 'string' && page.seo.slug !== null) page.seo.slug = slugify(s.slug, 120);
  }
  run("UPDATE generations SET output_json = ?, updated_at = datetime('now') WHERE id = ?", JSON.stringify(output), g.id);
  res.json(page);
});

/** Regenerating uses the AI provider of the generation: only its owner (or shared providers) may use it. */
function ownProvider(gen, user) {
  const row = gen.provider_id ? get('SELECT id, owner FROM ai_providers WHERE id = ?', gen.provider_id) : null;
  if (row && !canUseProvider(row, user)) throw new HttpError(403, 'This generation was made with the AI provider of another user: start a new generation with one of yours.');
}

/** Regenerate a whole page (background) */
router.post('/generations/:gid/pages/:key/regenerate', (req, res) => {
  const g = requireGen(req.params.gid);
  if (isRunning(g.id)) throw badRequest('A generation is already running.');
  const output = parseJson(g.output_json, { pages: [] });
  const index = output.pages.findIndex((p) => p.key === req.params.key);
  if (index < 0) throw notFound('Page');
  ownProvider(g, req.user);
  // Template Kit: the sections of the page changed in the Template step -> its texts are made again
  // for the new sections (the other pages keep theirs)
  const ctx = loadContext(g.project_id);
  const genConfig = parseJson(g.config_json, {});
  const role = output.pages[index].role;
  if (ctx?.kit && genConfig.kitId === ctx.kit.id && ctx.kit.version === genConfig.kitVersion) {
    const now = kitLayoutSignatures(ctx.kit, ctx.settings.kitLayout);
    const before = genConfig.kitPages || kitLayoutSignatures(ctx.kit, {});
    if (role in now && before[role] !== now[role]) {
      const fresh = initPages(ctx).find((p) => p.key === req.params.key);
      if (fresh) {
        output.pages[index] = { ...fresh, title: output.pages[index].title };
        run('UPDATE generations SET output_json = ?, config_json = ? WHERE id = ?', JSON.stringify(output), JSON.stringify({ ...genConfig, kitPages: { ...before, [role]: now[role] } }), g.id);
      }
    }
  }
  runGeneration(g.id, { pageKeys: [req.params.key] }).catch((e) => console.error('[generation]', e));
  res.status(202).json({ ok: true });
});

/** Regenerate one field (awaited) */
router.post('/generations/:gid/pages/:key/fields/regenerate', async (req, res) => {
  const g = requireGen(req.params.gid);
  if (isRunning(g.id)) throw badRequest('A generation is already running.');
  const fieldId = String(req.body?.fieldId || '');
  if (!fieldId) throw badRequest('fieldId is required');
  ownProvider(g, req.user);
  try {
    res.json(await regenerateField(g.id, req.params.key, fieldId));
  } catch (err) {
    throw new HttpError(502, err.message);
  }
});

/** The photos of the project are encoded ahead of the export (asked when the Download step opens). */
router.post('/projects/:id/export/prepare', (req, res) => {
  if (!get('SELECT id FROM projects WHERE id = ?', req.params.id)) throw notFound('Project');
  prepareExportImages(req.params.id);
  res.status(202).json({ ok: true });
});

const withLinks = (id, result) => ({ ...result, download: `/api/generations/${id}/download`, pluginDownload: `/api/generations/${id}/plugin`, staticDownload: result.static ? `/api/generations/${id}/static` : null });

/** Exports started with { background: true }: generation id -> { running, step, images, started, result, error } */
const exportJobs = new Map();
const jobState = (job) => ({
  running: job.running,
  step: job.step,
  images: job.images,
  seconds: Math.round(((job.ended || Date.now()) - job.started) / 1000),
  ...(job.result ? { result: job.result } : {}),
  ...(job.error ? { error: job.error, status: job.status } : {}),
});

/**
 * Export. Awaited by default; with { background: true } it starts and answers at once (a long export is
 * not cut by the timeout of a proxy): its progress and result are read with GET .../export.
 */
router.post('/generations/:gid/export', async (req, res) => {
  const g = requireGen(req.params.gid);
  if (isRunning(g.id)) throw badRequest('Wait for the generation to finish.');
  if (!req.body?.background) return res.json(withLinks(g.id, await exportGeneration(g.id)));
  let job = exportJobs.get(g.id);
  if (!job?.running) {
    job = { running: true, step: 'images', images: null, started: Date.now() };
    exportJobs.set(g.id, job);
    const mine = job;
    exportGeneration(g.id, { onStep: (step) => (mine.step = step), onImages: (done, total) => (mine.images = { done, total }) })
      .then((result) => {
        mine.result = withLinks(g.id, result);
        // Where the time of an export went (pm2 logs)
        console.log(`[export] generation ${g.id}: ${result.ms} ms, ${result.images} images`, JSON.stringify(result.timings));
      })
      .catch((err) => {
        mine.error = err.message || 'Export failed';
        mine.status = err.status || 500;
        if (!err.status) console.error('[export]', err);
      })
      .finally(() => {
        mine.running = false;
        mine.ended = Date.now();
        // Kept for the page that waits for it, not for ever
        setTimeout(() => exportJobs.get(g.id) === mine && exportJobs.delete(g.id), 10 * 60 * 1000).unref();
      });
  }
  res.status(202).json(jobState(job));
});

router.get('/generations/:gid/export', (req, res) => {
  const g = requireGen(req.params.gid);
  const job = exportJobs.get(g.id);
  if (!job) throw notFound('Export (not started, or the server was restarted: export again)');
  res.json(jobState(job));
});

router.get('/generations/:gid/download', (req, res) => {
  const g = requireGen(req.params.gid);
  if (!g.output_file) throw notFound('Export (run the export first)');
  const file = path.join(config.storageDir, g.output_file);
  if (!fs.existsSync(file)) throw notFound('Export file');
  res.download(file, path.basename(file));
});

/** The WordPress plugin of the last export (also included in the zip). */
router.get('/generations/:gid/plugin', (req, res) => {
  const g = requireGen(req.params.gid);
  const file = pluginFile(g.id);
  if (!file) throw notFound('WordPress plugin (run the export first)');
  res.download(file, path.basename(file));
});

/** The static website (HTML, CSS, JavaScript) of the last export. */
router.get('/generations/:gid/static', (req, res) => {
  const g = requireGen(req.params.gid);
  const file = staticFile(g.id);
  if (!file) throw notFound('Static website (run the export first)');
  res.download(file, path.basename(file));
});

export default router;
