/**
 * "Existing website of the client" (Site data): the address of the website the client already has, and what
 * to take from it: its texts (saved with the project as material the AI rewrites; they can be edited here),
 * its photos (chosen in a list, with Select all, and added to the images of the project), or both.
 * Optional: a project without it works as before.
 */
import { useState } from 'react';
import { Check, Globe, ImageDown, Trash2 } from 'lucide-react';
import { api } from '../api.js';
import { useT } from '../i18n/index.jsx';
import { useToast } from './Toast.jsx';
import { Alert, Button, Card, Field, Input, Modal, Textarea, Toggle, cx } from './ui.jsx';

const TEXT_MAX = 12000; // same limit as the API (routes/projects.js)
const PER_REQUEST = 40; // images added per request (routes/images.js)

export function ClientWebsite({ project, setProject }) {
  const { t } = useT();
  const toast = useToast();
  const [url, setUrl] = useState(project.website_url || '');
  const [texts, setTexts] = useState(true);
  const [photos, setPhotos] = useState(true);
  const [reading, setReading] = useState(false);
  const [result, setResult] = useState(null); // { pages, failed }
  const [text, setText] = useState(project.website_text || '');
  const [found, setFound] = useState(null); // photos to choose from: [{ token, width, height }]
  const [chosen, setChosen] = useState(new Set());
  const [broken, setBroken] = useState(new Set());
  const [adding, setAdding] = useState(false);

  const read = async (e) => {
    e?.preventDefault();
    setReading(true);
    setResult(null);
    try {
      const res = await api.post(`/projects/${project.id}/website/read`, { url, texts, photos });
      setUrl(res.url);
      setResult({ pages: res.pages, failed: res.failed, texts, photos, images: res.items.length });
      if (texts) setText(res.text || '');
      setProject((p) => ({ ...p, website_url: res.url, ...(texts ? { website_text: res.text || '' } : {}) }));
      if (photos && res.items.length) {
        setBroken(new Set());
        setChosen(new Set());
        setFound(res.items);
      }
    } catch (err) {
      toast(err.message, 'error');
    } finally {
      setReading(false);
    }
  };

  const saveText = async (value) => {
    try {
      setProject(await api.patch(`/projects/${project.id}`, { website_text: value }));
    } catch (err) {
      toast(err.message, 'error');
    }
  };

  const shown = (found || []).filter((i) => !broken.has(i.token));
  const picked = shown.filter((i) => chosen.has(i.token));
  const allChosen = shown.length > 0 && picked.length === shown.length;
  const toggle = (token) =>
    setChosen((old) => {
      const next = new Set(old);
      if (next.has(token)) next.delete(token);
      else next.add(token);
      return next;
    });

  const add = async () => {
    setAdding(true);
    try {
      let created = 0;
      let skipped = 0;
      const tokens = picked.map((i) => i.token);
      for (let i = 0; i < tokens.length; i += PER_REQUEST) {
        const res = await api.post(`/projects/${project.id}/images/import`, { tokens: tokens.slice(i, i + PER_REQUEST) });
        created += res.created?.length || 0;
        skipped += (res.errors?.length || 0) + (res.small || 0);
      }
      toast(skipped ? t('{n} photo(s) added, {skipped} skipped (too small or not available).', { n: created, skipped }) : t('{n} photo(s) added to the images of the project.', { n: created }), created ? 'success' : 'error');
      setFound(null);
    } catch (err) {
      toast(err.message, 'error');
    } finally {
      setAdding(false);
    }
  };

  return (
    <Card
      title={t('Existing website of the client')}
      description={t('Optional: when the client already has a website, its texts and photos can be taken from there. The AI rewrites the texts for the new site; you choose the photos.')}
      className="mt-6"
    >
      <form onSubmit={read} className="space-y-4">
        <Field label={t('Address of the website')}>
          {(id) => <Input id={id} value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://www.example.it" inputMode="url" autoComplete="off" />}
        </Field>
        <div className="grid gap-3 sm:grid-cols-2">
          <Toggle checked={texts} onChange={setTexts} label={t('Take the texts')} description={t('Who the business is, its services, its strengths: used by the AI as the source of the new texts.')} />
          <Toggle checked={photos} onChange={setPhotos} label={t('Take the photos')} description={t('The photos of its pages are listed: you choose which ones to add to the project.')} />
        </div>
        <Button type="submit" variant="primary" icon={Globe} loading={reading} disabled={!url.trim() || (!texts && !photos)}>
          {reading ? t('Reading the website…') : t('Read the website')}
        </Button>
      </form>

      {result && (
        <Alert kind={result.pages.length ? 'success' : 'warning'} className="mt-4">
          {t('{n} page(s) read.', { n: result.pages.length })}{' '}
          {result.texts && (text ? t('{n} characters of text saved: the AI uses them for the new texts.', { n: text.length.toLocaleString() }) : t('No text was found on its pages.'))}{' '}
          {result.photos && (result.images ? t('{n} photo(s) found.', { n: result.images }) : t('No photos were found on its pages.'))}
          {result.failed > 0 && ` ${t('{n} page(s) could not be opened.', { n: result.failed })}`}
        </Alert>
      )}
      {(text || project.website_text) && (
        <Field
          label={t('Texts taken from the website')}
          hint={t('Given to the AI as the facts of the business: it rewrites them, it never copies them. Delete what is wrong or out of date; empty the field to stop using them.')}
          className="mt-5"
        >
          {(id) => (
            <>
              <Textarea id={id} rows={9} value={text} onChange={(e) => setText(e.target.value)} onBlur={() => text !== (project.website_text || '') && saveText(text)} maxLength={TEXT_MAX} className="font-mono text-xs" />
              <div className="mt-2 flex items-center justify-between gap-3">
                <span className="text-xs text-slate-500">{t('{n} of {max} characters', { n: text.length.toLocaleString(), max: TEXT_MAX.toLocaleString() })}</span>
                <Button
                  size="sm"
                  icon={Trash2}
                  onClick={() => {
                    setText('');
                    saveText('');
                  }}
                >
                  {t('Do not use these texts')}
                </Button>
              </div>
            </>
          )}
        </Field>
      )}

      <Modal
        open={!!found}
        onClose={adding ? () => {} : () => setFound(null)}
        title={t('Photos of the website')}
        size="xl"
        footer={
          <>
            <Button onClick={() => setFound(null)} disabled={adding}>
              {t('Cancel')}
            </Button>
            <Button variant="primary" icon={ImageDown} onClick={add} loading={adding} disabled={!picked.length}>
              {t('Add {n} photo(s)', { n: picked.length })}
            </Button>
          </>
        }
      >
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <p className="text-sm text-slate-600">{t('{n} photo(s) found on the website: choose the ones to add to the project.', { n: shown.length })}</p>
          <Button size="sm" icon={Check} onClick={() => setChosen(allChosen ? new Set() : new Set(shown.map((i) => i.token)))}>
            {allChosen ? t('Deselect all') : t('Select all')}
          </Button>
        </div>
        <ul className="grid max-h-[55vh] grid-cols-2 gap-2 overflow-y-auto sm:grid-cols-4 lg:grid-cols-5">
          {shown.map((item) => {
            const on = chosen.has(item.token);
            return (
              <li key={item.token}>
                <button
                  type="button"
                  onClick={() => toggle(item.token)}
                  aria-pressed={on}
                  className={cx('relative block aspect-square w-full overflow-hidden rounded-lg border-2 bg-slate-100', on ? 'border-brand-600 ring-2 ring-brand-200' : 'border-transparent hover:border-slate-300')}
                >
                  <img
                    src={`/api/projects/${project.id}/images/import/preview?token=${encodeURIComponent(item.token)}`}
                    alt=""
                    loading="lazy"
                    className="size-full object-cover"
                    // An image that does not load, or an icon: out of the list
                    onError={() => setBroken((old) => new Set(old).add(item.token))}
                    onLoad={(e) => (e.currentTarget.naturalWidth < 200 || e.currentTarget.naturalHeight < 150) && setBroken((old) => new Set(old).add(item.token))}
                  />
                  {on && (
                    <span className="absolute top-1.5 right-1.5 flex size-6 items-center justify-center rounded-full bg-brand-600 text-white">
                      <Check className="size-4" />
                    </span>
                  )}
                </button>
              </li>
            );
          })}
        </ul>
      </Modal>
    </Card>
  );
}
