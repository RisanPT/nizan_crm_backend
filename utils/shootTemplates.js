// Shoot templates (models/ShootTemplate.js): what may be saved, the five starting templates, and a shoot → a template. Pure.
import { OUTPUT_KEYS } from '../models/MarketingShoot.js';
import { TEMPLATE_KINDS } from '../models/ShootTemplate.js';

const text = (v, max) => String(v ?? '').trim().slice(0, max);
const n = (v, max) => Math.min(Math.max(Math.floor(Number(v) || 0), 0), max);
const TALENT = ['bride', 'model', 'celebrity', 'influencer', 'other'];

/** A template from the form → the fields, or why not. */
export const cleanTemplate = (b = {}) => {
  const name = text(b.name, 80);
  if (!name) return { ok: false, message: 'Name the template.' };
  const kind = TEMPLATE_KINDS.includes(b.kind) ? b.kind : 'other';
  const planned = Object.fromEntries(OUTPUT_KEYS.map((k) => [k, n(b.planned?.[k], 200)]));
  const list = (v, max, len) => (Array.isArray(v) ? v : []).map((x) => text(x, len)).filter(Boolean).slice(0, max);
  return {
    ok: true,
    value: {
      name,
      kind,
      category: text(b.category, 80),
      shootType: text(b.shootType, 60),
      pillar: text(b.pillar, 120),
      brief: { objective: text(b.brief?.objective, 1000), audience: text(b.brief?.audience, 300), notes: text(b.brief?.notes, 2000) },
      planned,
      checklist: list(b.checklist, 40, 160),
      storyboard: (Array.isArray(b.storyboard) ? b.storyboard : []).map((f) => ({ description: text(f?.description, 500), shotType: text(f?.shotType, 60), durationSec: n(f?.durationSec, 3600) })).filter((f) => f.description).slice(0, 60),
      crewRoles: list(b.crewRoles, 20, 80),
      costLines: (Array.isArray(b.costLines) ? b.costLines : []).map((c) => ({ label: text(c?.label, 120), category: text(c?.category, 40) || 'other', amount: n(c?.amount, 1e8) })).filter((c) => c.label).slice(0, 30),
      talentKinds: (Array.isArray(b.talentKinds) ? b.talentKinds : []).filter((k) => TALENT.includes(k)).slice(0, 20),
      editDays: b.editDays == null || b.editDays === '' ? null : Math.min(Math.max(n(b.editDays, 30), 1), 30),
      isDefault: b.isDefault === true,
    },
  };
};

/** A shoot as a template (its plan, never its people, dates or money paid). */
export const templateFromShoot = (shoot, name) => ({
  name: text(name || `${shoot.title} (template)`, 80),
  kind: 'other',
  category: shoot.category ?? '',
  shootType: shoot.shootType ?? '',
  pillar: shoot.pillar ?? '',
  brief: { objective: shoot.brief?.objective ?? '', audience: shoot.brief?.audience ?? '', notes: shoot.brief?.notes ?? '' },
  planned: Object.fromEntries(OUTPUT_KEYS.map((k) => [k, Number(shoot.planned?.[k]) || 0])),
  checklist: (shoot.logistics?.checklist ?? []).map((c) => c.text).filter(Boolean).slice(0, 40),
  storyboard: (shoot.storyboard ?? []).map((f) => ({ description: f.description, shotType: f.shotType ?? '', durationSec: f.durationSec ?? 0 })).slice(0, 60),
  crewRoles: [...new Set((shoot.crew ?? []).map((c) => c.role).filter(Boolean))].slice(0, 20),
  costLines: (shoot.costLines ?? []).map((c) => ({ label: c.label ?? c.name ?? '', category: c.category ?? 'other', amount: Number(c.amount) || 0 })).filter((c) => c.label).slice(0, 30),
  talentKinds: (shoot.talent ?? []).map((t) => t.kind).filter((k) => TALENT.includes(k)).slice(0, 20),
});

/** The five templates the team starts with (made once, when there are none). */
export const STARTER_TEMPLATES = [
  {
    name: 'Bridal (client)', kind: 'bridal', category: 'Bridal Makeup', shootType: 'Quick', pillar: 'Bridal · Transformation · Trust',
    planned: { reels: 3, stills: 6, storyFrames: 3 },
    checklist: ['Bride\'s OK to post asked', 'Getting-ready shots', 'Final look — front, side, details', 'Jewellery close-ups', 'Before / after'],
    crewRoles: ['Photographer', 'Videographer', 'Editor'], talentKinds: ['bride'],
  },
  {
    name: 'Model shoot', kind: 'model', category: 'Brand Content', shootType: 'Full Shoot', pillar: 'Looks · Artistry',
    planned: { reels: 4, stills: 10, carousels: 1 },
    checklist: ['Model release signed', 'Outfits and jewellery ready', 'Lights and backdrop', 'Hair and makeup timing'],
    crewRoles: ['Photographer', 'Videographer', 'Editor', 'Stylist'], talentKinds: ['model'],
  },
  {
    name: 'Celebrity shoot', kind: 'celebrity', category: 'Celebrity', shootType: 'Full Shoot', pillar: 'Trust · Social proof',
    planned: { reels: 2, stills: 8, storyFrames: 4 },
    checklist: ['Agreement signed', 'Their approval before posting', 'Collab post details agreed', 'Manager\'s contact on the day'],
    crewRoles: ['Photographer', 'Videographer', 'Editor'], talentKinds: ['celebrity'],
  },
  {
    name: 'Influencer collab', kind: 'influencer', category: 'Influencer', shootType: 'Quick', pillar: 'Reach · Social proof',
    planned: { reels: 2, storyFrames: 4 },
    checklist: ['Agreement / release signed', 'Collab post and stories agreed', 'Hashtags and tags shared'],
    crewRoles: ['Videographer', 'Editor'], talentKinds: ['influencer'],
  },
  {
    name: 'Brand / product', kind: 'brand', category: 'Brand Content', shootType: 'Full Shoot', pillar: 'Brand',
    planned: { reels: 2, stills: 6, decks: 1 },
    checklist: ['Products listed', 'Brand colours and logo', 'Shot list agreed'],
    crewRoles: ['Photographer', 'Videographer', 'Editor'], talentKinds: [],
  },
];
