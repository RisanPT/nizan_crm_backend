import mongoose from 'mongoose';
import CommunityGroup from '../models/CommunityGroup.js';
import CommunityMessage from '../models/CommunityMessage.js';
import CommunityRead from '../models/CommunityRead.js';
import Notification from '../models/Notification.js';
import { notify, NOTIFICATION_TYPES } from '../utils/notify.js';
import { escapeRegex } from '../utils/escapeRegex.js';
import { uploadMailFile, isOurMailAttachmentUrl, COMMUNITY_FOLDER } from '../utils/mailMedia.js';
import { MAX_MAIL_ATTACHMENTS } from '../middleware/mailUpload.js';
import { streamStoredFile } from './mailController.js';
import { loadMe, loadPeople } from '../services/communityPeople.js';
import {
  canCreateGroups,
  teamsForNewGroup,
  groupMembers,
  isAutoMember,
  isMember,
  editRefusal,
  deleteRefusal,
  EDIT_WINDOW_MS,
} from '../utils/communityAccess.js';

// Community: private team groups inside the CRM.
//
// Privacy rules:
//  - Every group route starts at `openGroup`, which answers "not found" to
//    anyone who isn't a member. Admin and HR logins are NOT an exception.
//  - Membership of a team group follows the person's department, live.
//  - Alerts carry no message text (a deleted message must not live on in the
//    bell) and are sent without the usual admin copy.

const PAGE = 50;
const MAX_TEXT = 5000;
const MAX_PINS = 10;
// How far back someone who has never opened a group has "unread" messages.
const NEW_MEMBER_UNREAD_DAYS = 7;
// Re-read a little before the app's last check, so a message saved at that very
// moment isn't missed (the app merges by id).
const POLL_OVERLAP_MS = 5000;

const { ObjectId } = mongoose.Types;
const isId = (v) => mongoose.isValidObjectId(v) && String(new ObjectId(String(v))) === String(v);
const idStr = (v) => (v == null ? '' : String(v._id ?? v));

const fail = (status, message) => Object.assign(new Error(message), { status });

/// Wraps a handler so a `fail(...)` becomes a clean answer.
const handler = (fn) => async (req, res) => {
  try {
    await fn(req, res);
  } catch (err) {
    if (!err.status) throw err;
    res.status(err.status).json({ message: err.message });
  }
};

const meOf = async (req) => (req._communityMe ??= await loadMe(req.user));

/// The group, only if the caller is in it.
const openGroup = async (req) => {
  const me = await meOf(req);
  const { id } = req.params;
  const group = isId(id) ? await CommunityGroup.findOne({ _id: id, active: true }).lean() : null;
  if (!group || !isMember(group, req.user._id, me.teamIds)) {
    throw fail(404, 'This group was not found, or you are no longer in it.');
  }
  return group;
};

const membersOf = async (req, group) => {
  const me = await meOf(req);
  req._communityPeople ??= await loadPeople(me.departments);
  return groupMembers(group, req._communityPeople);
};

const isGroupAdmin = (members, userId) => members.some((m) => m.admin && m.userId === idStr(userId));

/// The group and its members, only if the caller runs it.
const openAsAdmin = async (req) => {
  const group = await openGroup(req);
  const members = await membersOf(req, group);
  if (!isGroupAdmin(members, req.user._id)) throw fail(403, "Only the group's admins can do this.");
  return { group, members };
};

const cleanName = (v) => {
  const name = String(v ?? '').trim().replace(/\s+/g, ' ');
  if (!name) throw fail(400, 'Give the group a name.');
  if (name.length > 80) throw fail(400, 'Keep the group name under 80 characters.');
  return name;
};
const cleanDescription = (v) => String(v ?? '').trim().slice(0, 500);

/// Ids from the app → the active logins they belong to.
const pickPeople = async (req, raw) => {
  if (raw == null) return [];
  if (!Array.isArray(raw)) throw fail(400, 'Members must be a list.');
  const ids = [...new Set(raw.map(String))];
  const me = await meOf(req);
  req._communityPeople ??= await loadPeople(me.departments);
  const byId = new Map(req._communityPeople.map((p) => [idStr(p.user), p]));
  const people = ids.map((id) => byId.get(id));
  if (people.some((p) => !p)) throw fail(400, 'Some of these people no longer have an active CRM login.');
  return people;
};

const linkOf = (groupId) => `/community/${idStr(groupId)}`;
const systemNote = (groupId, user, text) =>
  CommunityMessage.create({ groupId, kind: 'system', senderId: user._id, senderName: user.name || '', text });

const notifyAdded = (group, user, ids) =>
  notify({
    recipients: ids,
    type: NOTIFICATION_TYPES.COMMUNITY_ADDED,
    title: `You are now in ${group.name}`,
    body: `${user.name || 'A colleague'} added you to this group.`,
    link: linkOf(group._id),
    createdBy: user._id,
    excludeUserId: user._id,
    copyAdmins: false,
  });

// ── shaping ────────────────────────────────────────────────────────────────────

const preview = (m) => {
  if (m.deletedAt) return 'This message was deleted';
  const text = String(m.text || '').replace(/\s+/g, ' ').trim().slice(0, 140);
  return text || (m.attachments?.length ? m.attachments[0].name || 'File' : '');
};

const messageOut = (m, meId, quoted) => {
  const q = m.replyTo && !m.deletedAt ? quoted?.get(idStr(m.replyTo)) : null;
  return {
    id: idStr(m._id),
    groupId: idStr(m.groupId),
    kind: m.kind,
    senderId: idStr(m.senderId),
    senderName: m.senderName,
    isMine: m.kind === 'user' && idStr(m.senderId) === meId,
    text: m.deletedAt ? '' : m.text,
    // The stored link is never sent: files open through the server, members only.
    attachments: m.deletedAt ? [] : (m.attachments || []).map((a) => ({ name: a.name, size: a.size, mime: a.mime })),
    replyTo: q ? { id: idStr(q._id), senderName: q.senderName, text: preview(q) } : null,
    edited: Boolean(m.editedAt) && !m.deletedAt,
    deleted: Boolean(m.deletedAt),
    deletedByAdmin: Boolean(m.deletedByAdmin),
    pinned: Boolean(m.pinnedAt),
    pinnedByName: m.pinnedAt ? m.pinnedByName : '',
    at: m.createdAt,
  };
};

/// Messages with the ones they reply to (read live, so a quote follows edits and deletes).
const messagesOut = async (list, meId) => {
  const ids = [...new Set(list.map((m) => idStr(m.replyTo)).filter(Boolean))];
  const quoted = ids.length
    ? await CommunityMessage.find({ _id: { $in: ids } }).select('senderName text attachments deletedAt').lean()
    : [];
  const byId = new Map(quoted.map((q) => [idStr(q), q]));
  return list.map((m) => messageOut(m, meId, byId));
};

const oneOut = async (m, meId) => (await messagesOut([m], meId))[0];

// ── groups ─────────────────────────────────────────────────────────────────────

const myGroupFilter = (userId, teamIds) => ({
  active: true,
  $or: [{ memberIds: userId }, ...(teamIds.length ? [{ departmentId: { $in: teamIds } }] : [])],
});

const unreadFilter = (groupId, userId, read) => ({
  groupId,
  kind: 'user',
  deletedAt: null,
  senderId: { $ne: userId },
  hiddenFor: { $ne: userId },
  createdAt: { $gt: read?.lastReadAt || new Date(Date.now() - NEW_MEMBER_UNREAD_DAYS * 86_400_000) },
});

/** GET /api/community/me — my team, and what I may create. */
export const getMe = handler(async (req, res) => {
  const me = await meOf(req);
  const canCreate = canCreateGroups(req.user, me.headed);
  const teams = teamsForNewGroup(req.user, me.headed, me.teamId, me.departments);
  const taken = teams.length
    ? await CommunityGroup.find({ active: true, departmentId: { $in: teams.map((t) => t._id) } }).select('departmentId').lean()
    : [];
  const takenIds = new Set(taken.map((g) => idStr(g.departmentId)));
  res.json({
    team: me.teamName,
    canCreate,
    teams: teams
      .map((t) => ({ id: idStr(t), name: t.name, hasGroup: takenIds.has(idStr(t)) }))
      .sort((a, b) => a.name.localeCompare(b.name)),
  });
});

/** GET /api/community/people — the staff list with teams, for whoever can add people. */
export const getPeople = handler(async (req, res) => {
  const me = await meOf(req);
  if (!canCreateGroups(req.user, me.headed)) {
    // Not a head, but may have been made admin of a group.
    const runs = await CommunityGroup.find(myGroupFilter(req.user._id, me.teamIds)).lean();
    let any = false;
    for (const g of runs) any = any || isGroupAdmin(await membersOf(req, g), req.user._id);
    if (!any) throw fail(403, 'Only admin, HR and team heads can add people to groups.');
  }
  const people = await loadPeople(me.departments);
  res.json(
    people
      .map((p) => ({ userId: idStr(p.user), name: p.user.name || '', role: p.user.role || '', team: p.teamName, teamIds: p.teamIds }))
      .sort((a, b) => a.name.localeCompare(b.name)),
  );
});

/** GET /api/community/unread-count — unread messages in my groups, muted ones left out (menu badge). */
export const getUnreadCount = handler(async (req, res) => {
  const me = await meOf(req);
  const groups = await CommunityGroup.find(myGroupFilter(req.user._id, me.teamIds)).select('_id').lean();
  if (!groups.length) return res.json({ count: 0 });
  const reads = await CommunityRead.find({ userId: req.user._id }).lean();
  const byGroup = new Map(reads.map((r) => [idStr(r.groupId), r]));
  const open = groups.filter((g) => !byGroup.get(idStr(g))?.muted);
  if (!open.length) return res.json({ count: 0 });
  const count = await CommunityMessage.countDocuments({
    $or: open.map((g) => unreadFilter(g._id, req.user._id, byGroup.get(idStr(g)))),
  });
  res.json({ count });
});

/** GET /api/community/groups — the groups I am in, latest message first. */
export const getGroups = handler(async (req, res) => {
  const me = await meOf(req);
  const uid = req.user._id;
  const [groups, reads] = await Promise.all([
    CommunityGroup.find(myGroupFilter(uid, me.teamIds)).lean(),
    CommunityRead.find({ userId: uid }).lean(),
  ]);
  const byGroup = new Map(reads.map((r) => [idStr(r.groupId), r]));
  const out = await Promise.all(
    groups.map(async (g) => {
      const read = byGroup.get(idStr(g));
      const [last, unread] = await Promise.all([
        CommunityMessage.findOne({ groupId: g._id, hiddenFor: { $ne: uid } }).sort({ createdAt: -1, _id: -1 }).lean(),
        CommunityMessage.countDocuments(unreadFilter(g._id, uid, read)),
      ]);
      return {
        id: idStr(g),
        name: g.name,
        isTeam: Boolean(g.departmentId),
        muted: Boolean(read?.muted),
        unread,
        lastText: last ? preview(last) : '',
        lastSender: last?.kind === 'user' ? (idStr(last.senderId) === idStr(uid) ? 'You' : last.senderName) : '',
        lastAt: last?.createdAt || g.createdAt,
      };
    }),
  );
  res.json(out.sort((a, b) => new Date(b.lastAt) - new Date(a.lastAt)));
});

/** GET /api/community/groups/:id — one group with its members. */
export const getGroup = handler(async (req, res) => {
  const group = await openGroup(req);
  const me = await meOf(req);
  const [members, read] = await Promise.all([
    membersOf(req, group),
    CommunityRead.findOne({ groupId: group._id, userId: req.user._id }).lean(),
  ]);
  const isAdmin = isGroupAdmin(members, req.user._id);
  res.json({
    id: idStr(group),
    name: group.name,
    description: group.description,
    team: group.departmentId ? me.departments.find((d) => idStr(d) === idStr(group.departmentId))?.name || 'Team' : '',
    onlyAdminsPost: group.onlyAdminsPost,
    createdByName: group.createdByName,
    createdAt: group.createdAt,
    isAdmin,
    canPost: isAdmin || !group.onlyAdminsPost,
    // A team member leaves the group by changing team; they can mute it.
    canLeave: !isAutoMember(group, me.teamIds),
    muted: Boolean(read?.muted),
    members: members.map(({ leadership, ...m }) => m),
  });
});

/** POST /api/community/groups { name, description?, departmentId?, memberIds?, onlyAdminsPost? } */
export const createGroup = handler(async (req, res) => {
  const me = await meOf(req);
  const b = req.body || {};
  if (!canCreateGroups(req.user, me.headed)) throw fail(403, 'Only admin, HR and team heads can make a group.');
  let departmentId = null;
  if (b.departmentId) {
    const team = teamsForNewGroup(req.user, me.headed, me.teamId, me.departments).find((t) => idStr(t) === String(b.departmentId));
    if (!team) throw fail(403, 'You can only make a team group for your own team.');
    departmentId = team._id;
  }
  const picked = await pickPeople(req, b.memberIds);
  const draft = { departmentId, active: true };
  // Only people the team doesn't already bring in are stored as added by hand.
  const extra = picked.filter((p) => !isAutoMember(draft, p.teamIds)).map((p) => p.user._id);
  if (!isAutoMember(draft, me.teamIds) && !extra.some((id) => idStr(id) === idStr(req.user._id))) extra.push(req.user._id);
  let group;
  try {
    group = await CommunityGroup.create({
      name: cleanName(b.name),
      description: cleanDescription(b.description),
      departmentId,
      memberIds: extra,
      adminIds: [req.user._id],
      onlyAdminsPost: b.onlyAdminsPost === true,
      createdBy: req.user._id,
      createdByName: req.user.name || '',
    });
  } catch (err) {
    if (err?.code === 11000) throw fail(409, 'This team already has a group.');
    throw err;
  }
  await systemNote(group._id, req.user, `${req.user.name} made this group`);
  const members = await membersOf(req, group);
  await notifyAdded(group, req.user, members.map((m) => m.userId));
  res.status(201).json({ id: idStr(group) });
});

/** PATCH /api/community/groups/:id { name?, description?, onlyAdminsPost? } */
export const updateGroup = handler(async (req, res) => {
  const { group } = await openAsAdmin(req);
  const b = req.body || {};
  const set = {};
  if (b.name !== undefined) set.name = cleanName(b.name);
  if (b.description !== undefined) set.description = cleanDescription(b.description);
  if (typeof b.onlyAdminsPost === 'boolean') set.onlyAdminsPost = b.onlyAdminsPost;
  if (!Object.keys(set).length) throw fail(400, 'Nothing to change.');
  await CommunityGroup.updateOne({ _id: group._id }, { $set: set });
  if (set.name && set.name !== group.name) await systemNote(group._id, req.user, `${req.user.name} renamed the group to "${set.name}"`);
  if (set.onlyAdminsPost !== undefined && set.onlyAdminsPost !== group.onlyAdminsPost) {
    await systemNote(group._id, req.user, set.onlyAdminsPost ? 'Only group admins can send messages now' : 'Everyone in the group can send messages now');
  }
  res.json({ ok: true });
});

/** DELETE /api/community/groups/:id — takes the group away from everyone (kept in the database, not erased). */
export const deleteGroup = handler(async (req, res) => {
  const { group } = await openAsAdmin(req);
  await CommunityGroup.updateOne({ _id: group._id }, { $set: { active: false } });
  await Notification.updateMany({ link: linkOf(group._id), read: false }, { $set: { read: true, readAt: new Date() } });
  res.json({ ok: true });
});

/** POST /api/community/groups/:id/members { userIds } */
export const addMembers = handler(async (req, res) => {
  const { group, members } = await openAsAdmin(req);
  const already = new Set(members.map((m) => m.userId));
  const added = (await pickPeople(req, req.body?.userIds)).filter((p) => !already.has(idStr(p.user)));
  if (!added.length) throw fail(400, 'Choose someone who is not in the group yet.');
  const ids = added.map((p) => p.user._id);
  await CommunityGroup.updateOne({ _id: group._id }, { $addToSet: { memberIds: { $each: ids } } });
  await systemNote(group._id, req.user, `${req.user.name} added ${added.map((p) => p.user.name).join(', ')}`);
  await notifyAdded(group, req.user, ids);
  res.json({ ok: true, added: ids.length });
});

const memberParam = (req, members) => {
  const m = members.find((x) => x.userId === String(req.params.userId));
  if (!m) throw fail(404, 'This person is not in the group.');
  return m;
};

/** DELETE /api/community/groups/:id/members/:userId */
export const removeMember = handler(async (req, res) => {
  const { group, members } = await openAsAdmin(req);
  const m = memberParam(req, members);
  if (m.auto) throw fail(400, `${m.name} is in this group because of their team. Change their department to take them out.`);
  if (m.userId === idStr(req.user._id)) throw fail(400, 'Use "Leave group" to leave.');
  await CommunityGroup.updateOne({ _id: group._id }, { $pull: { memberIds: m.userId, adminIds: m.userId } });
  await Notification.updateMany({ recipient: m.userId, link: linkOf(group._id), read: false }, { $set: { read: true, readAt: new Date() } });
  await systemNote(group._id, req.user, `${req.user.name} removed ${m.name}`);
  res.json({ ok: true });
});

/** PUT /api/community/groups/:id/members/:userId/admin { admin } */
export const setMemberAdmin = handler(async (req, res) => {
  const { group, members } = await openAsAdmin(req);
  const m = memberParam(req, members);
  const admin = req.body?.admin === true;
  if (admin && m.leadership) throw fail(400, 'A CEO / Executive Director login is view-only and cannot run a group.');
  if (!admin && members.filter((x) => x.admin).length === 1 && m.admin) throw fail(400, 'A group needs at least one admin.');
  await CommunityGroup.updateOne({ _id: group._id }, admin ? { $addToSet: { adminIds: m.userId } } : { $pull: { adminIds: m.userId } });
  if (!admin) {
    const after = await CommunityGroup.findById(group._id).lean();
    if (isGroupAdmin(await membersOf(req, after), m.userId)) throw fail(400, `${m.name} heads this team, so they always run its group.`);
  }
  res.json({ ok: true });
});

/** POST /api/community/groups/:id/leave */
export const leaveGroup = handler(async (req, res) => {
  const group = await openGroup(req);
  const me = await meOf(req);
  if (isAutoMember(group, me.teamIds)) throw fail(400, "This is your team's group, so you can't leave it. You can mute it.");
  await CommunityGroup.updateOne({ _id: group._id }, { $pull: { memberIds: req.user._id, adminIds: req.user._id } });
  await systemNote(group._id, req.user, `${req.user.name} left`);
  res.json({ ok: true });
});

const saveRead = async (groupId, userId, update) => {
  const run = () => CommunityRead.updateOne({ groupId, userId }, update, { upsert: true });
  // Two tabs creating the row together: the second try finds it.
  await run().catch((err) => (err?.code === 11000 ? run() : Promise.reject(err)));
};

/** PUT /api/community/groups/:id/mute { muted } */
export const muteGroup = handler(async (req, res) => {
  const group = await openGroup(req);
  await saveRead(group._id, req.user._id, { $set: { muted: req.body?.muted === true } });
  res.json({ ok: true });
});

// ── messages ───────────────────────────────────────────────────────────────────

const findMessage = async (group, id) => {
  const msg = isId(id) ? await CommunityMessage.findOne({ _id: id, groupId: group._id }).lean() : null;
  if (!msg) throw fail(404, 'Message not found.');
  return msg;
};

/**
 * GET /api/community/groups/:id/messages
 *   (nothing)       the latest 50
 *   ?before=<id>    the 50 before that message
 *   ?since=<time>   everything new, edited, deleted or pinned since the `now` of the last answer
 *   ?q=<text>       the latest 50 that contain the text
 *   ?pinned=1       the pinned messages
 * → { messages (oldest first), hasMore, now }
 */
export const getMessages = handler(async (req, res) => {
  const now = new Date();
  const group = await openGroup(req);
  const uid = req.user._id;
  const match = { groupId: group._id, hiddenFor: { $ne: uid } };
  const { before, since } = req.query;
  const q = String(req.query.q || '').trim().slice(0, 100);
  let list;
  let hasMore = false;
  if (since) {
    const t = new Date(String(since));
    if (Number.isNaN(t.getTime())) throw fail(400, 'The time is not valid.');
    match.updatedAt = { $gte: new Date(t.getTime() - POLL_OVERLAP_MS) };
    list = await CommunityMessage.find(match).sort({ createdAt: 1, _id: 1 }).limit(500).lean();
    // More than one answer can hold (the app was asleep): it starts over from the latest page.
    hasMore = list.length === 500;
  } else {
    if (q) Object.assign(match, { kind: 'user', deletedAt: null, text: new RegExp(escapeRegex(q), 'i') });
    if (req.query.pinned) match.pinnedAt = { $ne: null };
    if (before) {
      const b = await findMessage(group, String(before));
      match.$or = [{ createdAt: { $lt: b.createdAt } }, { createdAt: b.createdAt, _id: { $lt: b._id } }];
    }
    const rows = await CommunityMessage.find(match).sort({ createdAt: -1, _id: -1 }).limit(PAGE + 1).lean();
    hasMore = rows.length > PAGE;
    list = rows.slice(0, PAGE).reverse();
  }
  res.json({ messages: await messagesOut(list, idStr(uid)), hasMore, now });
});

const cleanAttachments = (raw) => {
  if (raw == null) return [];
  if (!Array.isArray(raw)) throw fail(400, 'Attachments must be a list.');
  if (raw.length > MAX_MAIL_ATTACHMENTS) throw fail(400, `You can attach up to ${MAX_MAIL_ATTACHMENTS} files.`);
  return raw.map((a) => {
    const url = String(a?.url || '');
    if (!isOurMailAttachmentUrl(url, COMMUNITY_FOLDER)) throw fail(400, 'An attachment is not a file uploaded to Community.');
    return {
      url,
      name: String(a?.name || 'file').slice(0, 150),
      size: Math.max(0, Number(a?.size) || 0),
      mime: String(a?.mime || '').slice(0, 120),
    };
  });
};

const cleanText = (v) => {
  const text = String(v ?? '').trim();
  if (text.length > MAX_TEXT) throw fail(400, `Keep the message under ${MAX_TEXT} characters.`);
  return text;
};

/** One open alert per group and person: the next comes after they have opened the group. */
const alertMembers = async (group, members, sender) => {
  const muted = await CommunityRead.find({ groupId: group._id, muted: true }).select('userId').lean();
  const waiting = await Notification.find({
    link: linkOf(group._id),
    type: NOTIFICATION_TYPES.COMMUNITY_MESSAGE,
    read: false,
    cleared: false,
  })
    .select('recipient')
    .lean();
  const skip = new Set([...muted.map((m) => idStr(m.userId)), ...waiting.map((n) => idStr(n.recipient))]);
  await notify({
    recipients: members.map((m) => m.userId).filter((id) => !skip.has(id)),
    type: NOTIFICATION_TYPES.COMMUNITY_MESSAGE,
    title: `New message in ${group.name}`,
    body: `From ${sender.name || 'a colleague'}`,
    link: linkOf(group._id),
    createdBy: sender._id,
    excludeUserId: sender._id,
    copyAdmins: false,
  });
};

/** POST /api/community/groups/:id/messages { text, attachments?, replyTo?, clientId? } */
export const sendMessage = handler(async (req, res) => {
  const group = await openGroup(req);
  const uid = req.user._id;
  const members = await membersOf(req, group);
  if (group.onlyAdminsPost && !isGroupAdmin(members, uid)) throw fail(403, 'Only group admins can send messages here.');
  const b = req.body || {};
  const text = cleanText(b.text);
  const attachments = cleanAttachments(b.attachments);
  if (!text && !attachments.length) throw fail(400, 'Write a message or attach a file.');
  let replyTo = null;
  if (b.replyTo) {
    const original = await findMessage(group, String(b.replyTo));
    if (original.kind !== 'user' || original.deletedAt) throw fail(400, 'The message you are replying to was deleted.');
    replyTo = original._id;
  }
  const clientId = b.clientId ? String(b.clientId).slice(0, 60) : undefined;
  let msg;
  try {
    msg = await CommunityMessage.create({ groupId: group._id, senderId: uid, senderName: req.user.name || '', text, attachments, replyTo, clientId });
  } catch (err) {
    if (err?.code !== 11000 || !clientId) throw err;
    // The app retried a send that had worked.
    const saved = await CommunityMessage.findOne({ groupId: group._id, senderId: uid, clientId }).lean();
    return res.json(await oneOut(saved, idStr(uid)));
  }
  await alertMembers(group, members, req.user);
  res.status(201).json(await oneOut(msg.toObject(), idStr(uid)));
});

/** PATCH /api/community/groups/:id/messages/:messageId { text } — own message, within 15 minutes. */
export const editMessage = handler(async (req, res) => {
  const group = await openGroup(req);
  const msg = await findMessage(group, req.params.messageId);
  const no = editRefusal(msg, req.user._id);
  if (no) throw fail(no.status, no.message);
  const text = cleanText(req.body?.text);
  if (!text && !msg.attachments?.length) throw fail(400, 'The message is empty. Delete it instead.');
  const updated =
    text === msg.text
      ? msg
      : await CommunityMessage.findOneAndUpdate(
          { _id: msg._id, deletedAt: null, createdAt: { $gte: new Date(Date.now() - EDIT_WINDOW_MS) } },
          { $set: { text, editedAt: new Date() } },
          { new: true },
        ).lean();
  if (!updated) throw fail(400, 'This message can no longer be edited.');
  res.json(await oneOut(updated, idStr(req.user._id)));
});

/** DELETE /api/community/groups/:id/messages/:messageId?for=me|everyone */
export const deleteMessage = handler(async (req, res) => {
  const group = await openGroup(req);
  const msg = await findMessage(group, req.params.messageId);
  const uid = req.user._id;
  if (req.query.for !== 'everyone') {
    // Not a change for the others: leave updatedAt alone so their apps don't re-read it.
    await CommunityMessage.updateOne({ _id: msg._id }, { $addToSet: { hiddenFor: uid } }, { timestamps: false });
    return res.json({ ok: true });
  }
  const mine = idStr(msg.senderId) === idStr(uid);
  const admin = isGroupAdmin(await membersOf(req, group), uid);
  const no = deleteRefusal(msg, uid, admin);
  if (no) throw fail(no.status, no.message);
  const updated = await CommunityMessage.findOneAndUpdate(
    { _id: msg._id },
    { $set: { text: '', attachments: [], deletedAt: msg.deletedAt || new Date(), deletedByAdmin: msg.deletedAt ? msg.deletedByAdmin : !mine, pinnedAt: null, pinnedByName: '' } },
    { new: true },
  ).lean();
  res.json(await oneOut(updated, idStr(uid)));
});

/** PUT /api/community/groups/:id/messages/:messageId/pin { pinned } — group admins. */
export const pinMessage = handler(async (req, res) => {
  const { group } = await openAsAdmin(req);
  const msg = await findMessage(group, req.params.messageId);
  const pinned = req.body?.pinned === true;
  if (pinned) {
    if (msg.kind !== 'user' || msg.deletedAt) throw fail(400, 'This message cannot be pinned.');
    if (!msg.pinnedAt && (await CommunityMessage.countDocuments({ groupId: group._id, pinnedAt: { $ne: null } })) >= MAX_PINS) {
      throw fail(400, `A group can have ${MAX_PINS} pinned messages. Unpin one first.`);
    }
  }
  const updated = await CommunityMessage.findOneAndUpdate(
    { _id: msg._id, ...(pinned ? { deletedAt: null } : {}) },
    { $set: { pinnedAt: pinned ? new Date() : null, pinnedByName: pinned ? req.user.name || '' : '' } },
    { new: true },
  ).lean();
  if (!updated) throw fail(400, 'This message was deleted.');
  res.json(await oneOut(updated, idStr(req.user._id)));
});

/** POST /api/community/groups/:id/read { messageId } — I have seen everything up to this message. */
export const markRead = handler(async (req, res) => {
  const group = await openGroup(req);
  const msg = await findMessage(group, String(req.body?.messageId || ''));
  await saveRead(group._id, req.user._id, { $max: { lastReadAt: msg.createdAt } });
  await Notification.updateMany(
    { recipient: req.user._id, link: linkOf(group._id), read: false },
    { $set: { read: true, readAt: new Date() } },
  );
  res.json({ ok: true });
});

/** GET /api/community/groups/:id/messages/:messageId/seen — who has read my message. */
export const getSeen = handler(async (req, res) => {
  const group = await openGroup(req);
  const msg = await findMessage(group, req.params.messageId);
  if (idStr(msg.senderId) !== idStr(req.user._id)) throw fail(403, 'Only the sender can see who has read a message.');
  const members = (await membersOf(req, group)).filter((m) => m.userId !== idStr(req.user._id));
  const reads = await CommunityRead.find({ groupId: group._id, lastReadAt: { $gte: msg.createdAt } }).select('userId').lean();
  const seen = new Set(reads.map((r) => idStr(r.userId)));
  const out = (m) => ({ userId: m.userId, name: m.name });
  res.json({ seen: members.filter((m) => seen.has(m.userId)).map(out), notYet: members.filter((m) => !seen.has(m.userId)).map(out) });
});

// ── files ──────────────────────────────────────────────────────────────────────

/// Before the upload is read: only members may make the server take a file.
export const requireMember = async (req, res, next) => {
  try {
    await openGroup(req);
  } catch (err) {
    if (!err.status) throw err;
    return res.status(err.status).json({ message: err.message });
  }
  next();
};

/** POST /api/community/groups/:id/attachments (multipart, field `file`) → { url, name, size, mime } */
export const uploadAttachment = async (req, res) => {
  try {
    res.status(201).json(await uploadMailFile(req.file, COMMUNITY_FOLDER));
  } catch (err) {
    console.warn('[Community] attachment upload failed:', err?.message || err);
    res.status(502).json({ message: 'The file could not be uploaded. Please try again.' });
  }
};

/** GET /api/community/groups/:id/messages/:messageId/files/:index[?download=1] — members only. */
export const downloadAttachment = handler(async (req, res) => {
  const group = await openGroup(req);
  const msg = await findMessage(group, req.params.messageId);
  const att = /^\d+$/.test(req.params.index) ? msg.attachments?.[Number(req.params.index)] : null;
  if (!att || !isOurMailAttachmentUrl(att.url, COMMUNITY_FOLDER)) throw fail(404, 'File not found.');
  await streamStoredFile(req, res, att, 'Community');
});
