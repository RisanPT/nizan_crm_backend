// What the bot may do to a lead: node --test tests/botLeads.test.js
import test from 'node:test';
import assert from 'node:assert/strict';
import { botPhone, leadUpdates, newLeadFields, nextStatus, originOf, validateUpsert } from '../utils/botLeads.js';

const valid = (extra = {}) => validateUpsert({ phone: '+91 98765 43210', source: 'WhatsApp (Organic)', ...extra });

test('the phone is the last 10 digits, whatever way it was typed; anything that is not a mobile is refused', () => {
  for (const p of ['+91 98765 43210', '919876543210', '09876543210', '98765-43210', ' 9876543210 ']) assert.equal(botPhone(p), '9876543210', p);
  for (const p of ['12345', '', null, '5876543210', 'abc']) assert.equal(botPhone(p), '', String(p));
  assert.equal(valid().ok, true);
  assert.equal(valid({ phone: '12345' }).ok, false);
});

test('a status is never lowered, and the bot can only raise it up to Qualified', () => {
  assert.equal(nextStatus('Contacted', 'New'), 'Contacted');
  assert.equal(nextStatus('New', 'Qualified'), 'Qualified');
  assert.equal(nextStatus('Qualified', 'Contacted'), 'Qualified');
  for (const s of ['Follow-up', 'Pending Lost Approval', 'Lost', 'Converted']) {
    assert.equal(nextStatus(s, 'New'), s);
    assert.equal(nextStatus(s, 'Qualified'), s);
  }
  assert.equal(nextStatus('New', 'Converted'), 'New'); // the bot cannot convert or lose a lead
  assert.equal(nextStatus('New', 'Lost'), 'New');
  assert.equal(nextStatus(undefined, undefined), 'New');
  assert.equal(valid({ status: 'Converted' }).ok, false);
});

test('source and event date are checked; a missing name is not made up', () => {
  assert.equal(valid({ source: ' ' }).ok, false);
  assert.equal(valid({ eventDate: '2026-02-31' }).ok, false);
  assert.equal(valid({ eventDate: '12/05/2027' }).ok, false);
  assert.equal(valid({ market: 'delhi' }).ok, false);
  assert.equal(valid({ eventDate: '2027-05-12', market: 'Bangalore' }).value.market, 'bangalore');
  assert.equal(newLeadFields(valid().value, 'AI bot (x)').name, 'Unknown (AI chat)');
});

test('a new lead takes the origin from the source, the event date as the probable date, and the bot as its creator', () => {
  assert.equal(originOf('WhatsApp (Organic)'), 'whatsapp');
  assert.equal(originOf('Website'), 'website');
  assert.equal(originOf('Instagram'), '');
  const f = newLeadFields(valid({ name: 'Test Bride', eventDate: '2027-05-12', location: 'Indiranagar', language: 'Kannada', remarks: 'asked for HD makeup' }).value, 'AI bot (WhatsApp)', new Date('2026-12-08T10:00:00Z'));
  assert.equal(f.phone, '9876543210');
  assert.equal(f.origin, 'whatsapp');
  assert.equal(f.status, 'New');
  assert.equal(f.createdByName, 'AI bot (WhatsApp)');
  assert.equal(f.probableDate.toISOString(), '2027-05-11T18:30:00.000Z'); // 12 May, IST midnight
  assert.equal(f.enquiryDate.toISOString(), '2026-12-08T10:00:00.000Z');
});

test('an existing lead is only added to: filled blanks, one more remark, a higher status; staff edits are kept', () => {
  const existing = { name: 'Priya (staff typed)', location: 'Whitefield', language: '', remarks: 'Call after 6pm', status: 'Qualified', probableDate: null };
  const v = valid({ name: 'Someone Else', location: 'Indiranagar', language: 'Kannada', eventDate: '2027-05-12', remarks: 'wants a trial', status: 'Contacted' }).value;
  const { set, changed } = leadUpdates(existing, v);
  assert.equal(set.name, undefined);
  assert.equal(set.location, undefined);
  assert.equal(set.status, undefined); // Contacted is below Qualified
  assert.equal(set.language, 'Kannada');
  assert.equal(set.remarks, 'Call after 6pm\nwants a trial');
  assert.ok(set.probableDate instanceof Date);
  assert.deepEqual(changed.sort(), ['language', 'probableDate', 'remarks']);
});

test('the same call again changes nothing (idempotent), and a placeholder name is replaced by a real one', () => {
  const v = valid({ name: 'Test Bride', location: 'Indiranagar', remarks: 'wants a trial' }).value;
  const once = { name: 'Unknown (AI chat)', location: '', language: '', remarks: '', status: 'New', probableDate: null };
  const first = leadUpdates(once, v);
  assert.deepEqual(first.changed.sort(), ['location', 'name', 'remarks']);
  const after = { ...once, ...first.set };
  assert.deepEqual(leadUpdates(after, v), { set: {}, changed: [] });
});
