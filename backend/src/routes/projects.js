/** Projects (one project = one site) + services. */
import fs from 'node:fs';
import path from 'node:path';
import { Router } from 'express';
import { all, get, run, tx, parseJson } from '../db/index.js';
import { config } from '../config.js';
import { badRequest, notFound, pick, slugify, LANGUAGES } from '../lib/util.js';
import { loadContext, checkReadiness, defaultSettings, sanitizeKeyphrases } from '../generation/plan.js';
import { resolveMapsLink } from '../lib/maps.js';
import { capitalizeFirst } from '../generation/service-names.js';
import { SOCIAL_KEYS } from '../lib/socials.js';

const router = Router();

/** What a project is exported as: a WordPress site (plugin) or a static website (HTML, CSS, JavaScript). */
const PLATFORMS = ['wordpress', 'code'];
const PROJECT_FIELDS = ['platform', 'site_name', 'phone', 'phone2', 'email', 'address', 'google_business_url', 'city', 'industry', 'language', 'notes', 'website_url', 'website_text', 'image_base_url', 'copyright', 'vat_number', 'whatsapp_enabled', 'whatsapp_number', ...SOCIAL_KEYS];
const MAX_LEN = { platform: 20, site_name: 200, phone: 40, phone2: 40, email: 200, address: 1000, google_business_url: 2000, city: 500, industry: 200, notes: 15000, website_url: 500, website_text: 12000, image_base_url: 500, copyright: 600, vat_number: 40, whatsapp_enabled: 1, whatsapp_number: 40, ...Object.fromEntries(SOCIAL_KEYS.map((k) => [k, 500])) };

export function serializeProject(row) {
  const { settings_json, ...rest } = row;
  return { ...rest, settings: defaultSettings(parseJson(settings_json, {})) };
}

function requireProject(id) {
  const row = get('SELECT * FROM projects WHERE id = ?', id);
  if (!row) throw notFound('Project');
  return row;
}

/** Slug unique within the project. */
function uniqueSlug(projectId, wanted, exceptId = null) {
  const base = slugify(wanted) || 'service';
  let slug = base;
  for (let n = 2; get('SELECT id FROM services WHERE project_id = ? AND slug = ? AND id IS NOT ?', projectId, slug, exceptId); n++) {
    slug = `${base}-${n}`;
  }
  return slug;
}

// ---------------------------------------------------------------- projects --

router.get('/projects', (req, res) => {
  const rows = all(`
    SELECT p.*,
      (SELECT COUNT(*) FROM services s WHERE s.project_id = p.id) AS service_count,
      (SELECT COUNT(*) FROM images i WHERE i.project_id = p.id) AS image_count,
      (SELECT g.status FROM generations g WHERE g.project_id = p.id ORDER BY g.id DESC LIMIT 1) AS last_generation_status
    FROM projects p ORDER BY p.updated_at DESC, p.id DESC`);
  res.json(rows.map(serializeProject));
});

router.post('/projects', (req, res) => {
  const name = String(req.body?.site_name || '').trim().slice(0, 200);
  // New sites default to Italian (DEFAULT_LANGUAGE in .env to change it)
  const language = LANGUAGES[process.env.DEFAULT_LANGUAGE] ? process.env.DEFAULT_LANGUAGE : 'it';
  const platform = PLATFORMS.includes(req.body?.platform) ? req.body.platform : 'wordpress';
  const { lastInsertRowid } = run('INSERT INTO projects (site_name, language, platform) VALUES (?, ?, ?)', name, language, platform);
  res.status(201).json(serializeProject(requireProject(lastInsertRowid)));
});

router.get('/projects/:id', (req, res) => {
  const ctx = loadContext(req.params.id);
  if (!ctx) throw notFound('Project');
  res.json({
    ...serializeProject(ctx.project),
    services: ctx.services,
    readiness: checkReadiness(ctx, req.user),
  });
});

router.patch('/projects/:id', async (req, res) => {
  let row = requireProject(req.params.id);
  const data = pick(req.body, PROJECT_FIELDS);
  for (const [k, v] of Object.entries(data)) {
    if (typeof v !== 'string') throw badRequest(`"${k}" must be a string`);
    if (v.length > MAX_LEN[k]) throw badRequest(`"${k}" is too long (max ${MAX_LEN[k]})`);
  }
  if (data.language && !LANGUAGES[data.language]) throw badRequest('Unsupported language');
  if (data.platform !== undefined && !PLATFORMS.includes(data.platform)) throw badRequest('"platform" must be "wordpress" or "code"');
  if (data.whatsapp_enabled !== undefined && !['', '1'].includes(data.whatsapp_enabled)) throw badRequest('"whatsapp_enabled" must be "1" or ""');
  if (data.image_base_url && !/^https?:\/\//i.test(data.image_base_url.trim())) throw badRequest('Image base URL must start with http:// or https://');

  // Google Business Profile: a short link is expanded now, so the map knows the place (lib/maps.js)
  if (data.google_business_url !== undefined && data.google_business_url.trim() !== row.google_business_url) {
    const before = row.google_business_url;
    data.map_resolved_url = await resolveMapsLink(data.google_business_url);
    row = requireProject(req.params.id); // read again: other changes may have been saved meanwhile
    // A newer link was saved while this one was being expanded: keep the newer one
    if (row.google_business_url !== before) {
      delete data.google_business_url;
      delete data.map_resolved_url;
    }
  }

  let settings = parseJson(row.settings_json, {});
  if (req.body?.settings && typeof req.body.settings === 'object') {
    const s = req.body.settings;
    settings = {
      ...settings,
      ...pick(s, ['subheaderPerPage', 'mapEmbed', 'menuName']),
      image: { ...(settings.image || {}), ...(s.image || {}) },
      generation: { ...(settings.generation || {}), ...(s.generation || {}) },
      // Focus keyphrases typed by the user: the whole list is sent each time
      ...(s.keyphrases && typeof s.keyphrases === 'object' ? { keyphrases: sanitizeKeyphrases(s.keyphrases) } : {}),
    };
    if (typeof settings.menuName === 'string') settings.menuName = settings.menuName.slice(0, 100);
  }

  const sets = Object.keys(data).map((k) => `${k} = ?`);
  run(
    `UPDATE projects SET ${[...sets, 'settings_json = ?', "updated_at = datetime('now')"].join(', ')} WHERE id = ?`,
    ...Object.values(data).map((v) => v.trim?.() ?? v),
    JSON.stringify(settings),
    row.id
  );
  const ctx = loadContext(row.id);
  res.json({ ...serializeProject(ctx.project), services: ctx.services, readiness: checkReadiness(ctx, req.user) });
});

router.post('/projects/:id/duplicate', (req, res) => {
  const src = requireProject(req.params.id);
  const newId = tx(() => {
    const { lastInsertRowid: id } = run(
      `INSERT INTO projects (${PROJECT_FIELDS.join(', ')}, map_resolved_url, template_id, template_kit_id, settings_json)
       SELECT ${PROJECT_FIELDS.map((f) => (f === 'site_name' ? "site_name || ' (copy)'" : f)).join(', ')}, map_resolved_url, template_id, template_kit_id, settings_json FROM projects WHERE id = ?`,
      src.id
    );
    const serviceMap = new Map();
    for (const s of all('SELECT * FROM services WHERE project_id = ?', src.id)) {
      const r = run('INSERT INTO services (project_id, name, description, slug, position) VALUES (?, ?, ?, ?, ?)', id, s.name, s.description, s.slug, s.position);
      serviceMap.set(s.id, Number(r.lastInsertRowid));
    }
    // Copy image files
    const destDir = path.join(config.imagesDir, String(id));
    fs.mkdirSync(destDir, { recursive: true });
    for (const img of all('SELECT * FROM images WHERE project_id = ?', src.id)) {
      const from = path.join(config.storageDir, img.file_path);
      if (!fs.existsSync(from)) continue;
      const relPath = path.join('images', String(id), path.basename(img.file_path)).replace(/\\/g, '/');
      fs.copyFileSync(from, path.join(config.storageDir, relPath));
      run(
        `INSERT INTO images (project_id, file_path, file_name, original_name, mime, width, height, size, role, service_id, target_page, alt_text, library_image_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        id, relPath, img.file_name, img.original_name, img.mime, img.width, img.height, img.size, img.role,
        img.service_id ? serviceMap.get(img.service_id) ?? null : null, img.target_page, img.alt_text, img.library_image_id
      );
    }
    // Saved generation choices refer to the original project's provider/prompts: keep them.
    return id;
  });
  res.status(201).json(serializeProject(requireProject(newId)));
});

router.delete('/projects/:id', (req, res) => {
  const row = requireProject(req.params.id);
  const gens = all('SELECT id FROM generations WHERE project_id = ?', row.id);
  run('DELETE FROM projects WHERE id = ?', row.id);
  fs.rmSync(path.join(config.imagesDir, String(row.id)), { recursive: true, force: true });
  for (const g of gens) fs.rmSync(path.join(config.outputDir, String(g.id)), { recursive: true, force: true });
  res.status(204).end();
});

router.get('/projects/:id/readiness', (req, res) => {
  const ctx = loadContext(req.params.id);
  if (!ctx) throw notFound('Project');
  res.json(checkReadiness(ctx, req.user));
});

router.get('/languages', (req, res) => res.json(LANGUAGES));

// ---------------------------------------------------------------- services --

router.post('/projects/:id/services', (req, res) => {
  const p = requireProject(req.params.id);
  const name = capitalizeFirst(String(req.body?.name || '').slice(0, 200));
  const description = String(req.body?.description || "").slice(0, 6000);
  const { max } = get('SELECT COALESCE(MAX(position), -1) AS max FROM services WHERE project_id = ?', p.id);
  const slug = uniqueSlug(p.id, req.body?.slug || name || 'service');
  const { lastInsertRowid } = run(
    'INSERT INTO services (project_id, name, description, slug, position) VALUES (?, ?, ?, ?, ?)',
    p.id, name, description, slug, max + 1
  );
  touch(p.id);
  res.status(201).json(get('SELECT * FROM services WHERE id = ?', lastInsertRowid));
});

router.patch('/services/:sid', (req, res) => {
  const s = get('SELECT * FROM services WHERE id = ?', req.params.sid);
  if (!s) throw notFound('Service');
  // First letter uppercase (nothing else changes while the name is being typed: no trimming here)
  const name = req.body?.name !== undefined ? String(req.body.name).slice(0, 200).replace(/^\p{Ll}/u, (c) => c.toLocaleUpperCase()) : s.name;
  const description = req.body?.description !== undefined ? String(req.body.description).slice(0, 6000) : s.description;
  let slug = s.slug;
  if (req.body?.slug !== undefined && req.body.slug !== s.slug) slug = uniqueSlug(s.project_id, req.body.slug || name, s.id);
  else if (req.body?.name !== undefined && s.slug === uniqueSlug(s.project_id, s.name, s.id)) {
    // Slug was still the automatic one: keep it in sync with the name.
    slug = uniqueSlug(s.project_id, name || 'service', s.id);
  }
  run('UPDATE services SET name = ?, description = ?, slug = ? WHERE id = ?', name, description, slug, s.id);
  touch(s.project_id);
  res.json(get('SELECT * FROM services WHERE id = ?', s.id));
});

router.delete('/services/:sid', (req, res) => {
  const s = get('SELECT * FROM services WHERE id = ?', req.params.sid);
  if (!s) throw notFound('Service');
  run("UPDATE images SET role = '', service_id = NULL WHERE service_id = ?", s.id);
  run('DELETE FROM services WHERE id = ?', s.id);
  touch(s.project_id);
  res.status(204).end();
});

router.put('/projects/:id/services/order', (req, res) => {
  const p = requireProject(req.params.id);
  const ids = Array.isArray(req.body?.ids) ? req.body.ids.map(Number) : null;
  if (!ids) throw badRequest('ids must be an array');
  tx(() => ids.forEach((sid, i) => run('UPDATE services SET position = ? WHERE id = ? AND project_id = ?', i, sid, p.id)));
  touch(p.id);
  res.json(all('SELECT * FROM services WHERE project_id = ? ORDER BY position, id', p.id));
});

export function touch(projectId) {
  run("UPDATE projects SET updated_at = datetime('now') WHERE id = ?", projectId);
}

export default router;
