// The TEMPORARY ARTIST LOGIN: given, renewed and ended by admin / manager / HR / CRM from the artist's staff page (rules and what it
// may open: utils/temporaryArtist.js). Same sign-in as a temporary driver's: a mobile number (or an email), a password, an end date.
import mongoose from 'mongoose';
import User from '../models/User.js';
import Employee from '../models/Employee.js';
import { loginEmailFor, loginIdOf, expiryFromDay, loginExpired, phoneDigits } from '../utils/driverLogin.js';
import { artistLoginBlock, canUseArtistAccount, isTemporaryArtist, mayGiveArtistLogin } from '../utils/temporaryArtist.js';
import { logChange } from '../utils/audit.js';

const NOT_ALLOWED = 'Only an administrator, a manager, HR or the CRM team can give an artist a temporary login.';
const NO_END_DAY = 'Pick the last day the login should work.';
const MIN_PASSWORD = 6;

const summary = (user) => ({
  id: String(user._id),
  loginId: loginIdOf(user.email), // what the artist types to sign in
  active: user.active !== false,
  accessExpiresAt: user.accessExpiresAt ?? null,
  ended: loginExpired(user) || user.active === false,
});

/** This artist's own artist account: a normal one first (it rules a temporary one out), else her temporary one. */
const accountOf = async (employeeId) => {
  const all = await User.find({ employeeId, role: 'artist' }).sort({ createdAt: -1 });
  return all.find((u) => !u.accessExpiresAt) ?? all[0] ?? null;
};

/** The staff record asked about, or null when the request has been answered. */
const employeeOf = async (req, res, id) => {
  if (!mayGiveArtistLogin(req.user)) {
    res.status(403).json({ message: NOT_ALLOWED });
    return null;
  }
  const employee = mongoose.isValidObjectId(id) ? await Employee.findById(id).select('name phone email artistRole status employmentStatus type') : null;
  if (!employee) res.status(404).json({ message: 'Staff member not found.' });
  return employee;
};

const log = (req, user, action, before, note) =>
  logChange({
    req,
    entity: 'User',
    entityId: user._id,
    employeeId: user.employeeId || null,
    action,
    before,
    after: { active: user.active, accessExpiresAt: user.accessExpiresAt, email: user.email },
    fields: ['active', 'accessExpiresAt', 'email'],
    note,
    always: true,
  });

const lastDay = (at) => new Date(new Date(at).getTime() + 330 * 60 * 1000).toISOString().slice(0, 10);

// @route GET /api/auth/users/artist-login/:employeeId → { state: 'none'|'temporary'|'permanent', login, block }
export const getArtistLogin = async (req, res) => {
  try {
    const employee = await employeeOf(req, res, req.params.employeeId);
    if (!employee) return undefined;
    const user = await accountOf(employee._id);
    const state = !user ? 'none' : isTemporaryArtist(user) ? 'temporary' : 'permanent';
    return res.json({ state, login: user ? summary(user) : null, block: artistLoginBlock(employee) });
  } catch (error) {
    return res.status(500).json({ message: error.message });
  }
};

// @route POST /api/auth/users/artist-login { employeeId, loginId (mobile number or email; none = the number on the staff record), password, expiresOn }
// Gives the login, or gives it again (new password, new end day) when she already has a temporary one.
export const grantArtistLogin = async (req, res) => {
  try {
    const employee = await employeeOf(req, res, req.body?.employeeId);
    if (!employee) return undefined;
    const block = artistLoginBlock(employee);
    if (block) return res.status(400).json({ message: block });

    const typed = String(req.body.loginId ?? '').trim();
    const email = typed ? loginEmailFor(typed) : phoneDigits(employee.phone) ? loginEmailFor(employee.phone) : null;
    if (!email) return res.status(400).json({ message: "Type the artist's 10-digit mobile number (or an email address) to sign in with." });
    const password = String(req.body.password ?? '').trim();
    if (password.length < MIN_PASSWORD) return res.status(400).json({ message: `The login password needs at least ${MIN_PASSWORD} characters.` });
    const expiry = expiryFromDay(req.body.expiresOn);
    if (expiry.error || !expiry.at) return res.status(400).json({ message: expiry.error || NO_END_DAY }); // never without an end: that would open everything

    const [byId, mine] = await Promise.all([User.findOne({ email }), accountOf(employee._id)]);
    const allowed = canUseArtistAccount({ byId, mine, employeeId: String(employee._id) });
    if (allowed.error) return res.status(409).json({ message: allowed.error });

    const user = byId ?? mine;
    if (user) {
      const before = { active: user.active, accessExpiresAt: user.accessExpiresAt, email: user.email };
      user.set({ email, password, active: true, accessExpiresAt: expiry.at }); // the password is hashed by the pre-save hook
      await user.save();
      await log(req, user, 'temporary artist login given again', before, `${employee.name}, until ${lastDay(expiry.at)}`);
      return res.json({ state: 'temporary', login: summary(user), block: '', message: 'Temporary login updated' });
    }
    // the staff record is hers already: it is only linked, nothing on it is changed
    const made = await User.create({ name: employee.name, email, password, role: 'artist', active: true, employeeId: employee._id, accessExpiresAt: expiry.at });
    await log(req, made, 'temporary artist login given', null, `${employee.name}, until ${lastDay(expiry.at)}`);
    return res.status(201).json({ state: 'temporary', login: summary(made), block: '', message: 'Temporary login created' });
  } catch (error) {
    return res.status(500).json({ message: error.message });
  }
};

// @route PUT /api/auth/users/artist-login/:employeeId { expiresOn?: 'YYYY-MM-DD', active?: bool } — renew / shorten, or end it now
export const setArtistLogin = async (req, res) => {
  try {
    const employee = await employeeOf(req, res, req.params.employeeId);
    if (!employee) return undefined;
    const user = await accountOf(employee._id);
    if (!user) return res.status(404).json({ message: 'This artist has no temporary login yet.' });
    if (!isTemporaryArtist(user)) return res.status(409).json({ message: 'This artist has a normal login. Change it in Settings → Users.' });

    const before = { active: user.active, accessExpiresAt: user.accessExpiresAt, email: user.email };
    if (req.body?.expiresOn !== undefined) {
      const expiry = expiryFromDay(req.body.expiresOn);
      if (expiry.error || !expiry.at) return res.status(400).json({ message: expiry.error || NO_END_DAY });
      user.accessExpiresAt = expiry.at;
    }
    if (req.body?.active !== undefined) user.active = Boolean(req.body.active);
    // turning it on (or giving it more days) is giving it again: not to someone who has left or is Inactive
    const block = user.active && !loginExpired(user) ? artistLoginBlock(employee) : '';
    if (block) return res.status(400).json({ message: block });
    await user.save();
    await log(req, user, user.active ? 'temporary artist login renewed' : 'temporary artist login ended', before, `${employee.name}, until ${lastDay(user.accessExpiresAt)}`);
    return res.json({ state: 'temporary', login: summary(user), block: '', message: user.active ? 'Temporary login renewed' : 'Temporary login ended' });
  } catch (error) {
    return res.status(500).json({ message: error.message });
  }
};
