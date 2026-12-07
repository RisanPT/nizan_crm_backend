/**
 * ONE CAPACITY TRUTH (booking intelligence, 2026-12-02): free artist slots per day, region and half, counted from the artist TEAMS — each
 * team's morning / evening slots minus leave — against every package on every date of the bookings (plus trials with a team's main
 * artist, and the client app's live slot holds). The studio-wide 3 + 3 count (controllers/slotController.js) is NOT used here; a dated
 * HR cap (SlotCapacity with a date) only lowers the all-regions total, and a blocked date is 0.
 *
 * Read-only. Built on the allocation's state (services/artistAllocation.js loadAllocationState), cached a minute per date range and
 * dropped whenever a booking changes (bumpCapacity).
 *   A work's region = its venue's region (the pincode fixed in Geography); with no place known, its team's region; else '' (unknown).
 *   A work led by someone outside the teams (an associate / outsource artist) is counted as outsourced, not against a team's slots.
 */
import mongoose from 'mongoose';
import BlockedDate from '../models/BlockedDate.js';
import Region from '../models/Region.js';
import SlotCapacity from '../models/SlotCapacity.js';
import SlotHold from '../models/SlotHold.js';
import Trial from '../models/Trial.js';
import * as A from '../utils/artistAllocation.js';
import { leadOf } from '../utils/bookingStaff.js';
import { addDays } from '../utils/istDate.js';
import { dayKey, dayWindow } from '../utils/slots.js';
import { loadAllocationState } from './artistAllocation.js';

const HALVES = ['morning', 'evening'];
const idOf = (v) => (v == null ? '' : String(v?._id ?? v));
const DAY = /^\d{4}-\d{2}-\d{2}$/;
export const MAX_GRID_DAYS = 120;

/** The days from [from] to [to] ('YYYY-MM-DD', both included), at most MAX_GRID_DAYS. */
export const dayRange = (from, to) => {
  if (!DAY.test(String(from)) || !DAY.test(String(to)) || to < from) return [];
  const out = [];
  for (let d = from; d <= to && out.length < MAX_GRID_DAYS; d = addDays(d, 1)) out.push(d);
  return out;
};

const dayStr = (d) => {
  const k = dayKey(d);
  return Number.isNaN(k.getTime()) ? '' : k.toISOString().slice(0, 10);
};
const cell = (planned = 0, booked = 0) => ({ planned, booked, free: Math.max(0, planned - booked), over: Math.max(0, booked - planned) });
const add = (a, b) => cell(a.planned + b.planned, a.booked + b.booked);
const holdHalves = (slot) => {
  const s = String(slot ?? '').toLowerCase();
  if (s.includes('full')) return HALVES;
  return [s.includes('even') ? 'evening' : 'morning'];
};

let cache = { key: '', at: 0, value: null };
let version = 0;
/** Drop the cached grid (a booking, trial or team changed). */
export const bumpCapacity = () => {
  version += 1;
  cache = { key: '', at: 0, value: null };
};

/**
 * → { from, to, regions: [{ id, name }], days: [{ day, blocked, hrCap, holds, trials, outsourced,
 *     all: { morning, evening, total }, regions: [{ regionId, regionName, morning, evening, total }],
 *     teams: [{ id, name, regionId, regionName, leave, morning: { of, used, free }, evening }] }] }
 *   where morning / evening / total = { planned, booked, free, over }.
 */
export const capacityGrid = async ({ from, to, countTrials = true, fresh = false } = {}) => {
  const days = dayRange(from, to);
  if (!days.length) return { from, to, regions: [], days: [] };
  const key = `${days[0]}|${days.at(-1)}|${countTrials ? 1 : 0}`;
  if (!fresh && cache.key === key && Date.now() - cache.at < 60_000) return cache.value;
  const started = version;
  const dayset = new Set(days);
  const win = dayWindow(dayKey(`${days[0]}T00:00:00+05:30`), dayKey(`${addDays(days.at(-1), 1)}T00:00:00+05:30`));
  const [loaded, regionRows, blockedRows, capRows, holds, trials] = await Promise.all([
    loadAllocationState({ days, hot: true }),
    Region.find({}).select('name').lean(),
    BlockedDate.find({ active: { $ne: false }, date: win }).select('date').lean(),
    SlotCapacity.find({ date: { $ne: null, ...win } }).select('date morning evening').lean(),
    SlotHold.find({ status: 'active', expiresAt: { $gt: new Date() }, dateStr: { $in: days } }).select('dateStr slot').lean(),
    countTrials ? Trial.find({ trialDate: { $in: days }, status: 'scheduled' }).select('trialDate startTime assignedStaff').lean() : [],
  ]);
  const { settings, teams, state, ctx, bookings } = loaded;
  const regionName = new Map(regionRows.map((r) => [idOf(r), r.name ?? '']));
  const blocked = new Set(blockedRows.map((b) => dayStr(b.date)));
  const caps = new Map(capRows.map((c) => [dayStr(c.date), { morning: Number(c.morning) || 0, evening: Number(c.evening) || 0 }]));
  const teamOfLead = new Map(teams.map((t) => [t.lead.id, t]));
  const teamOfMember = new Map();
  for (const t of teams) for (const id of [t.lead.id, ...t.assistants.map((a) => a.id)]) if (!teamOfMember.has(id)) teamOfMember.set(id, t);

  // the booked works: day → region → half
  const booked = new Map();
  const bump = (day, region, half, n = 1) => {
    const k = `${day}|${region}|${half}`;
    booked.set(k, (booked.get(k) ?? 0) + n);
  };
  const outsourced = new Map();
  for (const b of bookings) {
    for (const u of A.workUnits(b, ctx, settings)) {
      const lead = leadOf(u.staff);
      const leadId = lead ? idOf(lead.employeeId) : '';
      const team = leadId ? teamOfLead.get(leadId) : null;
      for (const d of u.days) {
        if (!dayset.has(d.day)) continue;
        if (leadId && !team) {
          outsourced.set(d.day, (outsourced.get(d.day) ?? 0) + 1);
          continue;
        }
        bump(d.day, d.place?.regionId || team?.regionId || '', d.half);
      }
    }
  }
  // trials with artists: the region of the team of the first artist on it; a slot of that team when its main artist does it
  const trialUsed = new Map(); // `${teamId}|${day}|${half}` → n
  const trialCount = new Map();
  for (const t of trials) {
    const ids = (t.assignedStaff ?? []).map((s) => idOf(s.employeeId)).filter(Boolean);
    if (!ids.length) continue;
    const team = ids.map((id) => teamOfMember.get(id)).find(Boolean) ?? null;
    const half = A.halfOf({ start: t.startTime, timeSet: !!t.startTime }, settings?.eveningCutoff ?? '14:00');
    bump(t.trialDate, team?.regionId || '', half);
    trialCount.set(t.trialDate, (trialCount.get(t.trialDate) ?? 0) + 1);
    if (team && ids.includes(team.lead.id)) {
      const k = `${team.id}|${t.trialDate}|${half}`;
      trialUsed.set(k, (trialUsed.get(k) ?? 0) + 1);
    }
  }
  const holdCount = new Map();
  for (const h of holds) {
    for (const half of holdHalves(h.slot)) bump(h.dateStr, '', half);
    holdCount.set(h.dateStr, (holdCount.get(h.dateStr) ?? 0) + 1);
  }

  const regionIds = [...new Set([...teams.map((t) => t.regionId || ''), ...[...booked.keys()].map((k) => k.split('|')[1])])].sort((a, b) =>
    a === '' ? 1 : b === '' ? -1 : (regionName.get(a) ?? '').localeCompare(regionName.get(b) ?? ''),
  );

  const out = days.map((day) => {
    const isBlocked = blocked.has(day);
    const teamRows = teams.map((t) => {
      const leave = (state.leaves.get(t.lead.id) ?? []).find((l) => l.fromDay <= day && day <= l.toDay) ?? null;
      const off = (half) => isBlocked || (leave && (!leave.halfDay || leave.halfDay === 'none' || (leave.halfDay === 'first' && half === 'morning') || (leave.halfDay === 'second' && half === 'evening')));
      const jobs = state.jobs.get(t.lead.id)?.get(day) ?? [];
      const row = { id: t.id, name: t.name, regionId: t.regionId || '', regionName: t.regionName || regionName.get(t.regionId) || '', leave: leave ? leave.halfDay || 'none' : null };
      for (const half of HALVES) {
        const of = off(half) ? 0 : Number(t.slots?.[half] ?? 0);
        const used = jobs.filter((j) => j.holdsSlot && j.half === half).length + (trialUsed.get(`${t.id}|${day}|${half}`) ?? 0);
        row[half] = { of, used, free: Math.max(0, of - used) };
      }
      return row;
    });
    const regions = regionIds.map((rid) => {
      const r = { regionId: rid, regionName: rid ? regionName.get(rid) ?? '' : '' };
      for (const half of HALVES) {
        const planned = teamRows.filter((t) => t.regionId === rid).reduce((n, t) => n + t[half].of, 0);
        r[half] = cell(planned, booked.get(`${day}|${rid}|${half}`) ?? 0);
      }
      r.total = add(r.morning, r.evening);
      return r;
    });
    const all = {};
    const cap = caps.get(day) ?? null;
    for (const half of HALVES) {
      const sum = regions.reduce((acc, r) => add(acc, r[half]), cell());
      all[half] = cap ? cell(Math.min(sum.planned, cap[half]), sum.booked) : sum;
    }
    all.total = add(all.morning, all.evening);
    return { day, blocked: isBlocked, hrCap: cap, holds: holdCount.get(day) ?? 0, trials: trialCount.get(day) ?? 0, outsourced: outsourced.get(day) ?? 0, all, regions, teams: teamRows };
  });
  const value = { from: days[0], to: days.at(-1), regions: regionIds.map((id) => ({ id, name: id ? regionName.get(id) ?? '' : '' })), days: out };
  if (started === version) cache = { key, at: Date.now(), value };
  return value;
};

/** The ids of [rows] that are valid object ids. */
export const validIds = (rows) => rows.map(idOf).filter((x) => mongoose.isValidObjectId(x));
