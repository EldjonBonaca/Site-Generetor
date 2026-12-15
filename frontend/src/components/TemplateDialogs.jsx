/**
 * Template dialogs:
 *  - TemplateGenerator: the AI designs a template for a category (preview, regenerate, save);
 *  - TemplateEditor: change the design of a saved template (colors, fonts, layouts, icons, tone).
 */
import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowDown, ArrowUp, Bot, Plus, RefreshCw, Save, Shuffle, Sparkles, Undo2, Wand2, X } from 'lucide-react';
import { api } from '../api.js';
import { useT } from '../i18n/index.jsx';
import { useToast } from './Toast.jsx';
import { Alert, Badge, Button, EmptyState, Field, Input, Modal, Select, Spinner, Textarea, Toggle } from './ui.jsx';
import { TemplatePreview, TemplateSwatches, featureCount } from './TemplatePreview.jsx';
import { PALETTE_NAMES, palettes, samePalette } from '../palettes.js';

/** Sections of the Home page after the hero (spec.sections); the first five are always present. */
export const HOME_SECTION_LABELS = {
  about: 'About us',
  features: 'Why choose us',
  services: 'Services',
  gallery: 'Photo carousel',
  reviews: 'Reviews',
  cta: 'Call to action',
  stats: 'Key figures',
  process: 'How we work',
  faq: 'Frequently asked questions',
  highlights: 'Guarantees strip',
  manifesto: 'Promise of the business (one large sentence)',
  audience: 'Who we work for',
};
const REQUIRED_SECTIONS = ['about', 'features', 'services', 'gallery', 'reviews'];

/** Order of the Home sections: move them, add or remove the optional ones. */
function SectionsEditor({ value, onChange }) {
  const { t } = useT();
  const move = (i, d) => {
    const next = [...value];
    [next[i], next[i + d]] = [next[i + d], next[i]];
    onChange(next);
  };
  const missing = Object.keys(HOME_SECTION_LABELS).filter((s) => !value.includes(s));
  return (
    <div>
      <p className="mb-1 text-sm font-medium text-slate-700">{t('Home sections')}</p>
      <p className="mb-2 text-xs text-slate-500">{t('After the hero, in this order. About us, Why choose us, Services, Photo carousel and Reviews are always present.')}</p>
      <ol className="space-y-1">
        {value.map((s, i) => (
          <li key={s} className="flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2 py-1 text-xs text-slate-700">
            <span className="w-4 text-slate-400 tabular-nums">{i + 1}</span>
            <span className="flex-1">{t(HOME_SECTION_LABELS[s] || s)}</span>
            <button type="button" className="rounded p-0.5 text-slate-400 hover:text-slate-700 disabled:opacity-30" onClick={() => move(i, -1)} disabled={i === 0} aria-label={t('Move up')}>
              <ArrowUp className="size-3.5" />
            </button>
            <button type="button" className="rounded p-0.5 text-slate-400 hover:text-slate-700 disabled:opacity-30" onClick={() => move(i, 1)} disabled={i === value.length - 1} aria-label={t('Move down')}>
              <ArrowDown className="size-3.5" />
            </button>
            {!REQUIRED_SECTIONS.includes(s) && (
              <button type="button" className="rounded p-0.5 text-slate-400 hover:text-red-600" onClick={() => onChange(value.filter((x) => x !== s))} aria-label={t('Remove')}>
                <X className="size-3.5" />
              </button>
            )}
          </li>
        ))}
      </ol>
      {!!missing.length && (
        <div className="mt-2 flex flex-wrap gap-1">
          {missing.map((s) => (
            <button key={s} type="button" onClick={() => onChange([...value, s])} className="inline-flex items-center gap-1 rounded-full border border-dashed border-slate-300 px-2 py-0.5 text-xs text-slate-600 hover:border-brand-400 hover:text-brand-700">
              <Plus className="size-3" />
              {t(HOME_SECTION_LABELS[s])}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

export const SECTION_LABELS = {
  header: 'Header',
  hero: 'Hero (Home)',
  heroButtons: 'Hero buttons',
  heroHeight: 'Hero height',
  heroPhrases: 'Under the hero title',
  divider: 'Edge of the hero and banners',
  about: 'About section',
  features: 'Why choose us',
  featureCount: 'Strengths (why choose us)',
  cta: 'Call to action',
  services: 'Services',
  testimonials: 'Reviews',
  homeGallery: 'Home photos',
  footerCta: 'Top of the footer',
  contact: 'Contact page',
  footer: 'Footer',
  footerLayout: 'Footer layout',
  gallery: 'Gallery',
  subheader: 'Page banners',
  stats: 'Key numbers',
  process: 'How we work',
  highlights: 'Strip of guarantees',
  faq: 'Frequently asked questions',
  manifesto: 'Promise of the business',
  audience: 'Who we work for',
  aboutPage: "About page: presentation",
  aboutFlow: "About page: sections after it",
  servicesPage: "Services page: sections",
  galleryPage: "Gallery page: sections",
  contactPage: "Contact page: after the form",
};

const VARIANT_LABELS = {
  'header.classic': 'Logo, menu on the right and button',
  'header.centered': 'Logo, centered menu and button',
  'header.topbar': 'Top bar (phone, email) + logo, menu and button',
  'header.bold': 'Colored header',
  'header.transparent': 'Transparent over the photos',
  'hero.slideshow': 'Centered text over a slideshow',
  'about.collage': 'Two overlapping photos',
  'features.bento': 'One large tile over a photo + three small',
  'heroButtons.two': 'Two buttons (contact + call)',
  'heroButtons.one': 'One button',
  'heroButtons.link': 'One button + a link to call',
  'heroHeight.auto': 'As the layout',
  'heroHeight.full': 'Full screen, with an arrow down',
  'heroHeight.compact': 'Lower',
  'about.triptych': 'Text between two photos',
  'about.stacked': 'Title beside the text, wide photo below',
  'about.sandwich': 'Text, photo, key points',
  'header.split': 'Logo in the middle, menu on both sides',
  'footerCta.none': 'Columns only',
  'footerCta.large': 'Opens with a large invitation to get in touch',
  'cta.phone': 'Colored band with the phone number',
  'cta.photo-split': 'Photo beside a colored panel',
  'testimonials.side': 'Beside the title, one under the other',
  'homeGallery.carousel': 'Carousel',
  'homeGallery.mosaic': 'One large photo + four small',
  'homeGallery.strip': 'Strip across the whole width',
  'homeGallery.masonry': 'Columns of staggered photos',
  'heroPhrases.none': 'Nothing more',
  'heroPhrases.rotating': 'Three phrases taking turns',
  'features.split': 'List beside a large photo',
  'features.center': 'Photo in the middle, strengths around it',
  'featureCount.3': '3 strengths',
  'featureCount.4': '4 strengths',
  'featureCount.5': '5 strengths',
  'featureCount.6': '6 strengths',
  'hero.center': 'Centered text over a photo',
  'hero.left': 'Left text over a photo',
  'hero.split': 'Text beside a photo',
  'hero.card': 'Text in a card over a photo',
  'hero.bottom': 'Big title at the bottom of a photo',
  'hero.editorial': 'Big centered title above a wide photo',
  'hero.color': 'Text on the brand color, photo beside it',
  'hero.bento': 'Text in a tile beside a grid of photos',
  'hero.mesh': 'Big title on a soft color gradient, photos below',
  'divider.curve': 'Curve',
  'divider.tilt': 'Slant',
  'divider.waves': 'Waves',
  'divider.none': 'Straight',
  'divider.curve-asymmetrical': 'Asymmetric curve',
  'divider.opacity-tilt': 'Layered slant',
  'divider.wave-brush': 'Brush wave',
  'divider.mountains': 'Mountains',
  'divider.triangle': 'Notch',
  'divider.arrow': 'Small arrow',
  'divider.zigzag': 'Zigzag',
  'about.image-left': 'Image on the left',
  'about.image-right': 'Image on the right',
  'about.wide': 'Text above a wide photo',
  'about.badge': 'Photo with a key figure badge',
  'features.icons': 'Cards on a light background',
  'features.cards': 'Cards over a photo',
  'features.list': 'List in two columns beside the title',
  'cta.banner': 'Banner over a photo',
  'cta.split': 'Rounded colored band with a button',
  'services.cards': 'Outlined cards',
  'services.boxed': 'Boxed cards on a tinted background',
  'services.overlay': 'Text over the photos',
  'services.list': 'Numbered rows with photo',
  'testimonials.cards': 'Cards',
  'testimonials.minimal': 'Minimal',
  'testimonials.band': 'Colored band',
  'testimonials.quote': 'One big quote + two small',
  'contact.split': 'Details beside the form',
  'contact.stacked': 'Details above the form',
  'footer.dark': 'Dark',
  'footer.light': 'Light',
  'footer.brand': 'Brand color',
  'gallery.3': '3 columns',
  'gallery.4': '4 columns',
  'subheader.photo': 'Title over a photo',
  'subheader.plain': 'Title on a tinted band, no photo',
  'subheader.split': 'Title beside a photo',
  'stats.band': 'Colored band',
  'stats.inline': 'Large figures under thin lines',
  'stats.cards': 'Cards',
  'process.cards': 'Numbered cards',
  'process.timeline': 'Horizontal timeline',
  'process.vertical': 'Vertical timeline beside the title',
  'highlights.strip': 'Centered strip',
  'highlights.marquee': 'Scrolling strip',
  'cta.minimal': 'Large invitation between two thin lines',
  'cta.card': 'Light card over a photo',
  'services.compact': 'Compact cards with a small photo',
  'services.framed': 'Tall photo with a card over its edge',
  'services.duo': 'Two large cards per row',
  'services.plain': 'Photo with title and text, no card',
  'footerLayout.columns': 'Four columns',
  'footerLayout.centered': 'Centered: logo, pages and contacts on lines',
  'footerLayout.split': 'Brand and contacts left, menus right',
  'contact.panel': 'Details on a colored panel beside the form',
  'faq.accordion': 'Accordion',
  'manifesto.plain': 'Centered on the page color',
  'manifesto.photo': 'Over a wide photo',
  'manifesto.split': 'Beside a tall photo',
  'audience.cards': 'Three cards',
  'audience.rows': 'Title beside three rows',
  'aboutPage.rows': "Two rows: text and photo, photo and text",
  'aboutPage.lead': "Title and text above a wide photo, then a photo with a key figure",
  'aboutPage.columns': "Title and photo in a side column, texts beside, three photos below",
  'aboutPage.collage': "Collage of two photos, then the text between two photos",
  'aboutFlow.proof': "Numbers, strengths, call to action, reviews",
  'aboutFlow.voices': "Reviews first, then numbers and strengths",
  'aboutFlow.method': "Strengths, how we work, numbers, reviews",
  'aboutFlow.gallery': "Numbers, strengths, photos, reviews",
  'servicesPage.grid': "Services, how we work",
  'servicesPage.guided': "Services, how we work, why choose us, questions",
  'servicesPage.trust': "Guarantees, services, numbers, reviews",
  'galleryPage.grid': "Photos only",
  'galleryPage.voices': "Photos, then the reviews",
  'galleryPage.proof': "Guarantees, photos, numbers",
  'contactPage.form': "Details, form and map",
  'contactPage.answers': "Questions (or guarantees) after the form",
  'contactPage.voices': "Reviews after the form",
  'faq.cards': 'Answers visible in two columns of cards',
};

/** Look of the whole site (spec.style options). */
export const STYLE_LABELS = { theme: 'Theme', buttons: 'Buttons', cards: 'Cards', titles: 'Section titles', align: 'Title alignment', scale: 'Title size', images: 'Images', titleCase: 'Title case', kicker: 'Labels above titles', fill: 'Colored bands', motion: 'Entrance animation', hover: 'Card hover', edges: 'Shaped edges', rhythm: 'Section backgrounds', highlight: 'Highlighted word', decor: 'Signature detail', photoTone: 'Photos', photoRatio: 'Main photos', signature: 'Signature element' };
const STYLE_VALUE_LABELS = {
  'theme.light': 'Light pages',
  'theme.dark': 'Dark pages',
  'buttons.rounded': 'Rounded',
  'buttons.pill': 'Pill',
  'buttons.square': 'Square',
  'cards.shadow': 'With shadow',
  'cards.outline': 'Outlined',
  'cards.tinted': 'Tinted background',
  'cards.accent': 'Colored top border',
  'titles.line': 'Accent line below',
  'titles.bar': 'Colored bar on the left',
  'titles.plain': 'Plain',
  'align.center': 'Centered',
  'align.left': 'Left',
  'scale.normal': 'Normal',
  'scale.large': 'Large',
  'scale.xl': 'Very large',
  'images.rounded': 'Rounded corners',
  'images.square': 'Square corners',
  'images.framed': 'Offset color frame',
  'images.arch': 'Arch (rounded top)',
  'titleCase.normal': 'Normal',
  'titleCase.upper': 'Uppercase',
  'kicker.plain': 'Plain text',
  'kicker.pill': 'Pill',
  'kicker.dash': 'With a thin line',
  'fill.gradient': 'Gradient',
  'fill.flat': 'Solid brand color',
  'fill.deep': 'Deep dark',
  'fill.radial': 'Radial glow',
  'motion.rise': 'Rise',
  'motion.fade': 'Slow fade',
  'motion.slide': 'Slide from the side',
  'motion.zoom': 'Zoom',
  'motion.none': 'None',
  'hover.lift': 'Rise',
  'hover.glow': 'Colored ring',
  'hover.underline': 'Colored bar below',
  'hover.still': 'Still',
  'edges.hero': 'Hero and banners only',
  'edges.all': 'Also the colored bands',
  'rhythm.fixed': 'As each section layout',
  'rhythm.alternate': 'Light and tinted alternating',
  'rhythm.lines': 'All light, thin lines between',
  'highlight.none': 'None',
  'highlight.italic': 'Last word in italic',
  'highlight.color': 'Last word in the accent color',
  'highlight.marker': 'Last word under a marker stroke',
  'highlight.outline': 'Last word outlined',
  'decor.none': 'None',
  'decor.grid': 'Fine grid + corner brackets on photos',
  'decor.frame': 'Thin frame inside the photos',
  'decor.blob': 'Soft shape behind the photos',
  'decor.dropcap': 'Drop cap on the About text',
  'decor.wordmark': 'Huge business name in the footer',
  'decor.dots': 'Light dots on the tinted sections',
  'decor.lines': 'Light diagonal lines on the tinted sections',
  'photoTone.natural': 'Natural colors',
  'photoTone.mono': 'Black and white (colors under the mouse)',
  'photoTone.duotone': 'Duotone in the brand colors',
  'photoTone.faded': 'Faded colors',
  'signature.none': 'None',
  'signature.numbers': 'Large numbers above the section titles',
  'signature.tilted': 'Main photos slightly tilted',
  'signature.vertical': 'Vertical labels beside the titles',
  'signature.stamp': 'Round turning stamp in the hero',
  'photoRatio.standard': 'As each layout',
  'photoRatio.tall': 'Taller',
  'photoRatio.wide': 'Wider',
};
export const styleLabel = (t, key, value) => t(STYLE_VALUE_LABELS[`${key}.${value}`] || value);

const COLOR_LABELS = { primary: 'Primary', secondary: 'Secondary (buttons)', accent: 'Accent', heading: 'Titles', text: 'Text', background: 'Light background', dark: 'Dark (footer, overlays)' };
const SPACING_LABELS = { compact: 'Compact', normal: 'Normal', airy: 'Airy' };
export const LANGUAGE_OPTIONS = { it: 'Italiano', en: 'English', es: 'Español', fr: 'Français', de: 'Deutsch', pt: 'Português' };

export const variantLabel = (t, section, value) => t(VARIANT_LABELS[`${section}.${value}`] || value);

/** "#abc", "abc", "#AABBCC" or "aabbcc" -> "#AABBCC"; anything else -> null. */
export function normalizeHex(v) {
  const m = /^#?([0-9a-f]{6}|[0-9a-f]{3})$/i.exec(String(v || '').trim());
  if (!m) return null;
  return `#${(m[1].length === 3 ? m[1].replace(/./g, '$&$&') : m[1]).toUpperCase()}`;
}

/**
 * A color: the picker and its hex code, which can be typed or pasted (e.g. the brand color of the
 * client). optional: the color can be left empty (the AI chooses it).
 */
function ColorCode({ label, value, onChange, optional = false, disabled = false }) {
  const { t } = useT();
  const [code, setCode] = useState(value || '');
  useEffect(() => setCode(value || ''), [value]);
  // While typing only full codes apply (#abc is expanded when leaving the field)
  const typed = (v) => {
    setCode(v);
    if (/^#?[0-9a-f]{6}$/i.test(v.trim())) onChange(normalizeHex(v));
    else if (optional && !v.trim()) onChange('');
  };
  const left = () => {
    const hex = normalizeHex(code);
    if (hex && hex !== value) onChange(hex);
    setCode(hex || value || '');
  };
  const invalid = code.trim() && !normalizeHex(code);
  return (
    <div className="flex items-center gap-2 text-xs text-slate-600">
      <input type="color" value={value || '#FFFFFF'} onChange={(e) => onChange(e.target.value.toUpperCase())} disabled={disabled} className="h-8 w-9 shrink-0 cursor-pointer rounded border border-slate-300" />
      <span className="min-w-0 flex-1">
        <span className="block truncate">{label}</span>
        <input
          value={code}
          onChange={(e) => typed(e.target.value)}
          onBlur={left}
          placeholder={optional ? t('Automatic') : '#RRGGBB'}
          maxLength={7}
          disabled={disabled}
          className={`mt-0.5 w-full rounded border px-1.5 py-0.5 font-mono text-[11px] uppercase ${invalid ? 'border-red-400 text-red-600' : 'border-slate-200 text-slate-700'}`}
        />
      </span>
      {optional && value && !disabled && (
        <button type="button" onClick={() => onChange('')} className="shrink-0 rounded p-0.5 text-slate-400 hover:text-slate-700" title={t('Remove')}>
          <X className="h-3.5 w-3.5" />
        </button>
      )}
    </div>
  );
}

/** Colors the user can impose on a generated template (the AI designs the others around them). */
const BRAND_COLOR_KEYS = ['primary', 'secondary', 'accent', 'dark'];

/** Generate a template for `category` with the AI, then save it. `project`: the site it is generated for (optional). */
export function TemplateGenerator({ open, onClose, category, onSaved, onAnalyzed, project = null }) {
  const { t } = useT();
  const toast = useToast();
  const [providers, setProviders] = useState(null);
  const [providerId, setProviderId] = useState('');
  const [instructions, setInstructions] = useState('');
  const [language, setLanguage] = useState('it');
  const [busy, setBusy] = useState(false);
  const [draft, setDraft] = useState(null);
  const [name, setName] = useState('');
  const [shared, setShared] = useState(false);
  const [directions, setDirections] = useState([]);
  const [direction, setDirection] = useState('');
  // Drafts discarded in this dialog: a new generation avoids their direction and colors
  const [discarded, setDiscarded] = useState([]);
  // Colors typed by the user (e.g. the brand of the client): empty = chosen by the AI
  const [useBrand, setUseBrand] = useState(false);
  const [brand, setBrand] = useState({});
  const brandColors = useBrand ? Object.fromEntries(Object.entries(brand).filter(([, v]) => v)) : {};

  useEffect(() => {
    if (!open) return;
    setDraft(null);
    setDiscarded([]);
    setInstructions('');
    setUseBrand(false);
    setBrand({});
    api.get('/template-options').then((o) => setDirections(o.directions || [])).catch(() => {});
    api
      .get('/providers')
      .then((list) => {
        setProviders(list);
        setProviderId((id) => (list.some((p) => p.id === Number(id)) ? id : String(list[0]?.id ?? '')));
      })
      .catch((e) => toast(e.message, 'error'));
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps

  const generate = async () => {
    setBusy(true);
    try {
      const previous = draft ? [...discarded, draft] : discarded;
      const res = await api.post(`/template-categories/${category.id}/templates/generate`, {
        providerId: Number(providerId),
        instructions,
        language,
        direction,
        exclude: direction ? [] : previous.map((d) => d.direction.id),
        avoidColors: previous.map((d) => d.spec.style.colors.primary),
        ...(Object.keys(brandColors).length ? { colors: brandColors } : {}),
        // Generated from a project: the AI also follows the notes for the AI of the site
        ...(project ? { projectId: project.id } : {}),
      });
      setDiscarded(previous);
      setDraft(res);
      if (res.analyzed) {
        toast(t('The AI analyzed the industry of the category first.'));
        onAnalyzed?.();
      }
      setName((n) => n || `${category.name} – ${t('template')} ${category.template_count + 1}`);
    } catch (e) {
      toast(e.message, 'error');
    } finally {
      setBusy(false);
    }
  };

  const save = async () => {
    setBusy(true);
    try {
      const tpl = await api.post(`/template-categories/${category.id}/templates`, { name, spec: draft.spec, shared, instructions, language, generated_by: draft.generated_by, tokens_used: draft.tokens });
      toast(t('Template "{name}" saved', { name: tpl.name }));
      onSaved?.(tpl);
      onClose();
    } catch (e) {
      toast(e.message, 'error');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal open={open} onClose={busy ? undefined : onClose} title={t('Generate a template for "{name}"', { name: category?.name || '' })} size={draft ? 'xl' : 'md'}>
      {!providers ? (
        <div className="flex justify-center py-10">
          <Spinner />
        </div>
      ) : !providers.length ? (
        <EmptyState
          icon={Bot}
          title={t('No AI provider connected')}
          description={t('Add Claude, ChatGPT, Gemini or any OpenAI-compatible service with your API key.')}
          action={
            <Link to="/settings/providers">
              <Button variant="primary">{t('Connect a provider')}</Button>
            </Link>
          }
        />
      ) : (
        <div className={draft ? 'grid gap-6 lg:grid-cols-[minmax(0,1fr)_360px]' : ''}>
          {draft && (
            <div className="order-2 min-w-0 lg:order-1">
              <TemplatePreview spec={draft.spec} />
            </div>
          )}
          <div className="order-1 space-y-4 lg:order-2">
            <p className="text-sm text-slate-600">
              {t('The AI designs colors, fonts, the layout of every section, icons, tone of voice and sample texts for the businesses of this category. The structure of the site is always the one of the prompt.')}
            </p>
            <Field label={t('AI provider')}>
              {(id) => (
                <Select id={id} value={providerId} onChange={(e) => setProviderId(e.target.value)} disabled={busy}>
                  {providers.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name} · {p.model}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
            <Field
              label={t('Style instructions (optional)')}
              hint={
                project?.notes?.trim()
                  ? t('E.g. "elegant, dark colors, serif titles". The notes for the AI of "{site}" are followed too.', { site: project.site_name || t('this site') })
                  : t('E.g. "elegant, dark colors, serif titles" or "bright and friendly".')
              }
            >
              {(id) => <Textarea id={id} rows={3} value={instructions} onChange={(e) => setInstructions(e.target.value)} maxLength={2000} disabled={busy} />}
            </Field>
            <Field label={t('Design direction')} hint={t('Automatic: a style that no other template of this category uses yet, so every template looks different.')}>
              {(id) => (
                <Select id={id} value={direction} onChange={(e) => setDirection(e.target.value)} disabled={busy}>
                  <option value="">{t('Automatic (different from the other templates)')}</option>
                  {directions.map((d) => (
                    <option key={d.id} value={d.id}>
                      {t(d.name)}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
            <div className="space-y-2">
              <Toggle checked={useBrand} onChange={setUseBrand} label={t('Use my colors')} description={t('Type or paste the color codes (e.g. the brand of the client): the AI keeps them and designs the other colors around them.')} />
              {useBrand && (
                <div className="grid grid-cols-2 gap-3 rounded-lg border border-slate-200 p-3">
                  {BRAND_COLOR_KEYS.map((k) => (
                    <ColorCode key={k} label={t(COLOR_LABELS[k])} value={brand[k] || ''} onChange={(v) => setBrand((b) => ({ ...b, [k]: v }))} optional disabled={busy} />
                  ))}
                </div>
              )}
            </div>
            <Field label={t('Language of the sample texts')}>
              {(id) => (
                <Select id={id} value={language} onChange={(e) => setLanguage(e.target.value)} disabled={busy}>
                  {Object.entries(LANGUAGE_OPTIONS).map(([code, label]) => (
                    <option key={code} value={code}>
                      {label}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
            {draft && (
              <div className="space-y-3 rounded-lg border border-slate-200 bg-slate-50/60 p-3">
                <p className="text-sm font-medium text-slate-800">
                  {t('Direction')}: {t(draft.direction.name)}
                </p>
                <p className="text-xs text-slate-500">{t(draft.direction.summary)}</p>
                <p className="text-xs text-slate-600">
                  <span className="font-medium">{t('Home sections')}:</span> {draft.spec.sections.map((s) => t(HOME_SECTION_LABELS[s] || s)).join(' · ')}
                </p>
                <TemplateSwatches spec={draft.spec} />
                {draft.spec.description && <p className="text-xs text-slate-600">{draft.spec.description}</p>}
                <p className="text-xs text-slate-500">
                  {draft.generated_by} · {t('{n} tokens', { n: draft.tokens.toLocaleString() })}
                </p>
                <Field label={t('Template name')}>{(id) => <Input id={id} value={name} onChange={(e) => setName(e.target.value)} maxLength={120} />}</Field>
                <Toggle checked={shared} onChange={setShared} label={t('Share with everyone')} description={t('The other users see it and can use it in their projects. Only you can change or delete it.')} />
              </div>
            )}
            <div className="flex flex-wrap justify-end gap-2">
              {draft ? (
                <>
                  <Button icon={RefreshCw} onClick={generate} loading={busy} disabled={!providerId}>
                    {t('Regenerate')}
                  </Button>
                  <Button variant="primary" icon={Save} onClick={save} disabled={busy || !name.trim()}>
                    {t('Save template')}
                  </Button>
                </>
              ) : (
                <Button variant="primary" icon={Sparkles} onClick={generate} loading={busy} disabled={!providerId}>
                  {busy ? t('Designing…') : t('Generate')}
                </Button>
              )}
            </div>
            {busy && <p className="text-right text-xs text-slate-500">{category?.profile ? t('This can take up to a minute.') : t('The AI first analyzes the industry of the category, then designs the template: this can take up to two minutes.')}</p>}
          </div>
        </div>
      )}
    </Modal>
  );
}

/**
 * Edit the design of a saved template. "Make it more different" asks the server for a new design,
 * as different as possible from the other templates of the category (same palette, texts and
 * sections), shown in the preview until saved; diversifyOnOpen: ask for it as soon as it opens.
 */
export function TemplateEditor({ template, onClose, onSaved, diversifyOnOpen = false }) {
  const { t } = useT();
  const toast = useToast();
  const [options, setOptions] = useState(null);
  const [name, setName] = useState(template?.name || '');
  const [spec, setSpec] = useState(template?.spec || null);
  const [saving, setSaving] = useState(false);
  const [diversifying, setDiversifying] = useState(false);
  const [history, setHistory] = useState([]); // designs before each "Make it more different", for Undo
  const [newDirection, setNewDirection] = useState('');
  // Ready-made palettes around the main color of the saved template; "Other palettes" rotates its hue
  const [hueShift, setHueShift] = useState(0);
  const original = template?.spec.style.colors;
  const choices = useMemo(() => (original ? palettes(original.primary, hueShift) : []), [original, hueShift]);

  useEffect(() => {
    if (!template) return;
    setName(template.name);
    setSpec(structuredClone(template.spec));
    setHueShift(0);
    setHistory([]);
    setNewDirection('');
    api.get('/template-options').then(setOptions).catch((e) => toast(e.message, 'error'));
    if (diversifyOnOpen) diversify(template.spec);
  }, [template]); // eslint-disable-line react-hooks/exhaustive-deps

  const diversify = async (current) => {
    setDiversifying(true);
    try {
      const res = await api.post(`/templates/${template.id}/diversify`, { spec: current });
      setHistory((h) => [...h, current]);
      setSpec(res.spec);
      setNewDirection(res.direction.name);
    } catch (e) {
      toast(e.message, 'error');
    } finally {
      setDiversifying(false);
    }
  };
  const undo = () => {
    setSpec(history.at(-1));
    setHistory((h) => h.slice(0, -1));
    if (history.length === 1) setNewDirection('');
  };

  const setStyle = (patch) => setSpec((s) => ({ ...s, style: { ...s.style, ...patch } }));
  const setColor = (key, value) => setSpec((s) => ({ ...s, style: { ...s.style, colors: { ...s.style.colors, [key]: value } } }));
  const setColors = (colors) => setSpec((s) => ({ ...s, style: { ...s.style, colors: { ...colors } } }));
  const setLayout = (key, value) => setSpec((s) => ({ ...s, layout: { ...s.layout, [key]: value } }));

  const save = async () => {
    setSaving(true);
    try {
      const updated = await api.patch(`/templates/${template.id}`, { name, spec });
      toast(t('Template saved'));
      onSaved?.(updated);
      onClose();
    } catch (e) {
      toast(e.message, 'error');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      open={!!template}
      onClose={onClose}
      title={t('Edit template')}
      size="xl"
      footer={
        <>
          <div className="mr-auto flex gap-2">
            <Button icon={Wand2} onClick={() => diversify(spec)} loading={diversifying} disabled={!spec} title={t('A new layout and look, as different as possible from the other templates of the category. Palette, texts and sections stay.')}>
              {t('Make it more different')}
            </Button>
            {history.length > 0 && (
              <Button icon={Undo2} onClick={undo} disabled={diversifying}>
                {t('Undo')}
              </Button>
            )}
          </div>
          <Button onClick={onClose}>{t('Cancel')}</Button>
          <Button variant="primary" icon={Save} onClick={save} loading={saving} disabled={!name.trim()}>
            {t('Save')}
          </Button>
        </>
      }
    >
      {!options || !spec ? (
        <div className="flex justify-center py-10">
          <Spinner />
        </div>
      ) : (
        <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_340px]">
          <div className="order-2 min-w-0 lg:order-1">
            {newDirection && (
              <p className="mb-2 rounded-lg bg-brand-50 px-3 py-2 text-xs text-brand-800">
                {t('New design in the "{direction}" direction: palette, texts and sections are the same. Save to keep it.', { direction: t(newDirection) })}
              </p>
            )}
            <TemplatePreview spec={spec} />
            <p className="mt-2 text-xs text-slate-500">{t('Sketch of the Home page: the site uses your photos and the texts written for each project.')}</p>
          </div>
          <div className="order-1 space-y-5 lg:order-2">
            <Field label={t('Template name')}>{(id) => <Input id={id} value={name} onChange={(e) => setName(e.target.value)} maxLength={120} />}</Field>

            <div>
              <div className="mb-2 flex items-center justify-between gap-2">
                <p className="text-sm font-medium text-slate-700">{t('Colors')}</p>
                <button
                  type="button"
                  onClick={() => setHueShift((h) => (h + 60 + Math.floor(Math.random() * 240)) % 360)}
                  className="inline-flex items-center gap-1 rounded text-xs font-medium text-brand-600 hover:text-brand-800"
                >
                  <Shuffle className="size-3.5" />
                  {t('Other palettes')}
                </button>
              </div>
              <div className="mb-3 grid grid-cols-3 gap-2">
                {[...(original ? [{ id: 'original', colors: original }] : []), ...choices].map((p) => {
                  const active = samePalette(p.colors, spec.style.colors);
                  return (
                    <button
                      key={p.id}
                      type="button"
                      onClick={() => setColors(p.colors)}
                      aria-pressed={active}
                      className={`rounded-lg border p-1.5 text-left transition ${active ? 'border-brand-500 ring-2 ring-brand-200' : 'border-slate-200 hover:border-slate-400'}`}
                    >
                      <span className="flex h-6 overflow-hidden rounded">
                        {['primary', 'secondary', 'accent', 'heading', 'background'].map((k) => (
                          <span key={k} className="flex-1" style={{ background: p.colors[k] }} />
                        ))}
                      </span>
                      <span className="mt-1 block truncate text-[11px] text-slate-600">{t(p.id === 'original' ? 'Original' : PALETTE_NAMES[p.id])}</span>
                    </button>
                  );
                })}
              </div>
              <p className="mb-2 text-xs text-slate-500">{t('Or change the colors one by one:')}</p>
              <div className="grid grid-cols-2 gap-2">
                {options.colorKeys.map((k) => (
                  <ColorCode key={k} label={t(COLOR_LABELS[k] || k)} value={spec.style.colors[k]} onChange={(v) => setColor(k, v)} />
                ))}
              </div>
            </div>

            <div className="grid grid-cols-2 gap-3">
              {['heading', 'body'].map((k) => (
                <Field key={k} label={k === 'heading' ? t('Title font') : t('Text font')}>
                  {(id) => (
                    <Select id={id} value={spec.style.fonts[k]} onChange={(e) => setStyle({ fonts: { ...spec.style.fonts, [k]: e.target.value } })}>
                      {options.fonts.map((f) => (
                        <option key={f} value={f}>
                          {f}
                        </option>
                      ))}
                    </Select>
                  )}
                </Field>
              ))}
              <Field label={t('Title weight')}>
                {(id) => (
                  <Select id={id} value={spec.style.headingWeight} onChange={(e) => setStyle({ headingWeight: e.target.value })}>
                    {options.weights.map((w) => (
                      <option key={w} value={w}>
                        {w}
                      </option>
                    ))}
                  </Select>
                )}
              </Field>
              <Field label={t('Spacing')}>
                {(id) => (
                  <Select id={id} value={spec.style.spacing} onChange={(e) => setStyle({ spacing: e.target.value })}>
                    {options.spacings.map((s) => (
                      <option key={s} value={s}>
                        {t(SPACING_LABELS[s] || s)}
                      </option>
                    ))}
                  </Select>
                )}
              </Field>
            </div>
            <Field label={`${t('Corner radius')}: ${spec.style.radius}px`}>
              {(id) => <input id={id} type="range" min="0" max="30" value={spec.style.radius} onChange={(e) => setStyle({ radius: Number(e.target.value) })} className="w-full accent-brand-600" />}
            </Field>
            <Toggle checked={spec.style.uppercase} onChange={(v) => setStyle({ uppercase: v })} label={t('Uppercase buttons and labels')} />

            <SectionsEditor value={spec.sections} onChange={(sections) => setSpec((s) => ({ ...s, sections }))} />

            <div>
              <p className="mb-1 text-sm font-medium text-slate-700">{t('Look of the site')}</p>
              {template?.direction_name && <p className="mb-2 text-xs text-slate-500">{t('Direction')}: {t(template.direction_name)}</p>}
              <div className="space-y-2">
                {Object.entries(options.styleOptions || {}).map(([key, values]) => (
                  <label key={key} className="grid grid-cols-[110px_1fr] items-center gap-2 text-xs text-slate-600">
                    {t(STYLE_LABELS[key] || key)}
                    <Select value={spec.style[key]} onChange={(e) => setStyle({ [key]: e.target.value })} className="py-1.5 text-xs">
                      {values.map((v) => (
                        <option key={v} value={v}>
                          {styleLabel(t, key, v)}
                        </option>
                      ))}
                    </Select>
                  </label>
                ))}
              </div>
            </div>

            <div>
              <p className="mb-2 text-sm font-medium text-slate-700">{t('Layout of the sections')}</p>
              <div className="space-y-2">
                {Object.entries(options.layouts).map(([section, values]) => (
                  <label key={section} className="grid grid-cols-[110px_1fr] items-center gap-2 text-xs text-slate-600">
                    {t(SECTION_LABELS[section] || section)}
                    <Select value={spec.layout[section]} onChange={(e) => setLayout(section, e.target.value)} className="py-1.5 text-xs">
                      {values.map((v) => (
                        <option key={v} value={v}>
                          {variantLabel(t, section, v)}
                        </option>
                      ))}
                    </Select>
                  </label>
                ))}
              </div>
            </div>

            <div>
              <p className="mb-2 text-sm font-medium text-slate-700">{t('Icons of "Why choose us"')}</p>
              <div className="grid grid-cols-2 gap-2">
                {spec.icons.slice(0, featureCount(spec.layout)).map((icon, i) => (
                  <Select key={i} value={icon} onChange={(e) => setSpec((s) => ({ ...s, icons: s.icons.map((x, j) => (j === i ? e.target.value : x)) }))} className="py-1.5 text-xs" aria-label={`${t('Icon')} ${i + 1}`}>
                    {options.icons.map((ic) => (
                      <option key={ic} value={ic}>
                        {ic.replace('fas fa-', '')}
                      </option>
                    ))}
                  </Select>
                ))}
              </div>
            </div>

            <Field label={t('Tone of voice')} hint={t('Given to the AI when it writes the texts of each site.')}>
              {(id) => <Input id={id} value={spec.tone} onChange={(e) => setSpec((s) => ({ ...s, tone: e.target.value }))} maxLength={300} />}
            </Field>
            {template?.generated_by && (
              <Alert kind="info">
                {t('Generated by {provider}', { provider: template.generated_by })}
                {template.instructions ? ` · “${template.instructions}”` : ''}
              </Alert>
            )}
            <Badge>{t('Sample texts: {lang}', { lang: LANGUAGE_OPTIONS[template?.language] || template?.language })}</Badge>
          </div>
        </div>
      )}
    </Modal>
  );
}
