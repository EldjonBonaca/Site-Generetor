/**
 * Templates for every category in one go: each category that has fewer templates than asked gets new ones, or
 * every category gets that many more (new designs beside the ones it has),
 * generated and saved one after the other (the same generation as "Generate template", so each template takes
 * a design direction its category does not have yet, and the one the other categories use least).
 */
import { useEffect, useRef, useState } from 'react';
import { CheckCircle2, Sparkles, Square, XCircle } from 'lucide-react';
import { api } from '../api.js';
import { useT } from '../i18n/index.jsx';
import { useToast } from './Toast.jsx';
import { Alert, Button, Field, Modal, ProgressBar, Select, Toggle } from './ui.jsx';

/** After this many failures in a row the run stops: the AI provider is not answering. */
const MAX_FAILURES_IN_A_ROW = 3;

export function BulkTemplates({ open, onClose, categories, onChanged }) {
  const { t } = useT();
  const toast = useToast();
  const [providers, setProviders] = useState(null);
  const [providerId, setProviderId] = useState('');
  const [perCategory, setPerCategory] = useState('1');
  const [mode, setMode] = useState('missing'); // 'missing': up to N per category · 'more': N new ones in every category
  const [language, setLanguage] = useState('it');
  const [shared, setShared] = useState(false);
  const [running, setRunning] = useState(false);
  const [progress, setProgress] = useState(null); // { done, total, current }
  const [results, setResults] = useState([]); // { category, name?, direction?, error? }
  const stop = useRef(false);

  useEffect(() => {
    if (!open) return;
    setProgress(null);
    setResults([]);
    api
      .get('/providers')
      .then((list) => {
        setProviders(list);
        setProviderId((id) => (list.some((p) => p.id === Number(id)) ? id : String(list[0]?.id ?? '')));
      })
      .catch((e) => toast(e.message, 'error'));
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps

  const wanted = Number(perCategory);
  const missing = (categories || []).map((c) => ({ category: c, count: mode === 'more' ? wanted : Math.max(0, wanted - c.template_count) })).filter((x) => x.count > 0);
  const total = missing.reduce((n, x) => n + x.count, 0);

  const run = async () => {
    stop.current = false;
    setRunning(true);
    setResults([]);
    let done = 0;
    let failures = 0;
    try {
      for (const { category, count } of missing) {
        for (let k = 0; k < count; k++) {
          if (stop.current || failures >= MAX_FAILURES_IN_A_ROW) return;
          setProgress({ done, total, current: category.name });
          try {
            const draft = await api.post(`/template-categories/${category.id}/templates/generate`, { providerId: Number(providerId), language });
            const tpl = await api.post(`/template-categories/${category.id}/templates`, {
              name: `${category.name} – ${t('template')} ${category.template_count + k + 1}`,
              spec: draft.spec,
              shared,
              language,
              generated_by: draft.generated_by,
              tokens_used: draft.tokens,
            });
            failures = 0;
            setResults((list) => [...list, { category: category.name, name: tpl.name, direction: draft.direction?.name }]);
          } catch (e) {
            failures++;
            setResults((list) => [...list, { category: category.name, error: e.message }]);
          }
          done++;
          setProgress({ done, total, current: category.name });
        }
      }
    } finally {
      setRunning(false);
      onChanged?.();
    }
  };

  const saved = results.filter((r) => !r.error).length;
  const failed = results.length - saved;

  return (
    <Modal
      open={open}
      onClose={running ? () => {} : onClose}
      title={t('Templates for all categories')}
      size="lg"
      footer={
        running ? (
          <Button icon={Square} onClick={() => (stop.current = true)}>
            {t('Stop after this one')}
          </Button>
        ) : (
          <>
            <Button onClick={onClose}>{t('Close')}</Button>
            <Button variant="primary" icon={Sparkles} onClick={run} disabled={!providerId || !total}>
              {t('Generate {n} template(s)', { n: total })}
            </Button>
          </>
        )
      }
    >
      <div className="space-y-4">
        <p className="text-sm text-slate-600">
          {t('Every category with fewer templates than you ask gets new ones, generated and saved one after the other. Each template takes a design its category does not have yet, and the one the other categories use least.')}
        </p>
        <Field label={t('What to generate')}>
          {(id) => (
            <Select id={id} value={mode} onChange={(e) => setMode(e.target.value)} disabled={running}>
              <option value="missing">{t('Only for the categories that have too few templates')}</option>
              <option value="more">{t('New templates for every category, beside the ones it has')}</option>
            </Select>
          )}
        </Field>
        {providers && !providers.length && <Alert kind="warning">{t('Add an AI provider first (Settings → AI Providers).')}</Alert>}
        <div className="grid gap-4 sm:grid-cols-3">
          <Field label={t('AI provider')}>
            {(id) => (
              <Select id={id} value={providerId} onChange={(e) => setProviderId(e.target.value)} disabled={running}>
                {(providers || []).map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name} · {p.model}
                  </option>
                ))}
              </Select>
            )}
          </Field>
          <Field label={t('Templates per category')}>
            {(id) => (
              <Select id={id} value={perCategory} onChange={(e) => setPerCategory(e.target.value)} disabled={running}>
                {['1', '2', '3', '4', '5'].map((n) => (
                  <option key={n} value={n}>
                    {mode === 'more' ? t('{n} new', { n }) : t('at least {n}', { n })}
                  </option>
                ))}
              </Select>
            )}
          </Field>
          <Field label={t('Language of the sample texts')}>
            {(id) => (
              <Select id={id} value={language} onChange={(e) => setLanguage(e.target.value)} disabled={running}>
                <option value="it">Italiano</option>
                <option value="en">English</option>
              </Select>
            )}
          </Field>
        </div>
        <Toggle checked={shared} onChange={setShared} label={t('Share with everyone')} description={t('The other users can use these templates too.')} />

        {!running && !results.length && (
          <Alert kind={total ? 'info' : 'success'}>
            {total
              ? mode === 'more'
                ? t('{n} new template(s) in {c} categories, in the designs made now (new page structures and Home sections). The ones you have stay. It takes about a minute each; keep this page open.', { c: missing.length, n: total })
                : t('{c} of {all} categories need templates: {n} template(s) to generate. It takes about a minute each; keep this page open.', { c: missing.length, all: categories?.length || 0, n: total })
              : t('Every category already has at least {n} template(s).', { n: wanted })}
          </Alert>
        )}

        {progress && (
          <div className="space-y-2">
            <ProgressBar value={progress.total ? (progress.done / progress.total) * 100 : 0} />
            <p className="text-sm text-slate-600">
              {running ? t('{done} of {total} · now: {name}', { done: progress.done, total: progress.total, name: progress.current }) : t('{saved} template(s) saved, {failed} failed.', { saved, failed })}
            </p>
          </div>
        )}

        {!!results.length && (
          <ul className="max-h-64 space-y-1 overflow-y-auto rounded-lg border border-slate-200 p-2 text-sm">
            {results.map((r, i) => (
              <li key={i} className="flex items-start gap-2">
                {r.error ? <XCircle className="mt-0.5 size-4 shrink-0 text-red-500" /> : <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-green-600" />}
                <span className="min-w-0">
                  <span className="font-medium text-slate-800">{r.category}</span>
                  <span className="text-slate-500"> · {r.error || (r.direction ? t(r.direction) : r.name)}</span>
                </span>
              </li>
            ))}
          </ul>
        )}
      </div>
    </Modal>
  );
}
