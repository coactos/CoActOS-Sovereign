/** Meetings: a recurring governance meeting, its agenda, live decisions, minutes, reminders and the calendar feed. */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { InstanceClient } from '@coactos/client-core';
import { wallTime, zonedInstant } from '@coactos/client-core/meetings';
import { artifactDigest, verifySignatureCredential, verifyVtaLog } from '@coactos/vta-core';
import { deviceWithVta } from '../scripts/device-sim.ts';
import { letMembersCreateGroups, startInstance, type RunningInstance } from './helpers.ts';
import type { MeetingService } from '../src/meetings/meeting-service.ts';

let inst: RunningInstance;
type Dev = Awaited<ReturnType<typeof deviceWithVta>>;
let ada: Dev; // org admin
let grace: Dev; // runs Kitchen
let alan: Dev; // facilitator
let lin: Dev;
let mo: Dev; // not in Kitchen
let kitchen: string;
let meetingId: string;
let firstStart: Date;

const api = () => new InstanceClient(inst.url);
const tok = (d: Dev) => d.client.accessToken(inst.url);
const status = (e: unknown) => (e as { status?: number }).status;
const rejectsWith = (p: Promise<unknown>, code: number) => assert.rejects(p, (e) => status(e) === code);
const service = () => (inst.app as unknown as { meetings: MeetingService }).meetings;
const WEEK = 7 * 86_400_000;
const TZ = 'Europe/Oslo';

/** New meeting notifications for a person since the last call. */
const seen = new Map<string, number>();
async function inbox(d: Dev) {
  const { notifications } = await api().notifications(await tok(d));
  const since = seen.get(d.did) ?? 0;
  seen.set(d.did, Math.max(since, ...notifications.map((n) => n.id)));
  return notifications.filter((n) => n.id > since && n.kind.startsWith('meeting.')).reverse().map((n) => `${n.kind}: ${n.title}`);
}

/** Tuesday 19:00 Oslo time, at least a week from now. */
function nextTuesdayEvening(): Date {
  const w = wallTime(new Date(Date.now() + WEEK), TZ);
  const dow = new Date(Date.UTC(w.y, w.mo - 1, w.d)).getUTCDay();
  const d = new Date(Date.UTC(w.y, w.mo - 1, w.d + ((2 - dow + 7) % 7)));
  return zonedInstant({ y: d.getUTCFullYear(), mo: d.getUTCMonth() + 1, d: d.getUTCDate(), h: 19, mi: 0, s: 0 }, TZ);
}

before(async () => {
  inst = await startInstance('meet.example.com');
  ada = await deviceWithVta('Ada');
  await ada.client.useLink(await inst.setupLink('Acme Co-op'), 'Ada');
  const joinUrl = (await api().createInvite(await tok(ada), { maxUses: 10 })).joinUrl;
  grace = await deviceWithVta('Grace');
  alan = await deviceWithVta('Alan');
  lin = await deviceWithVta('Lin');
  mo = await deviceWithVta('Mo');
  for (const [d, n] of [[grace, 'Grace'], [alan, 'Alan'], [lin, 'Lin'], [mo, 'Mo']] as const) await d.client.useLink(joinUrl, n);
  await letMembersCreateGroups(inst, await tok(ada));
  kitchen = (await api().createCircle(await tok(grace), { name: 'Kitchen', kind: 'team' })).circle.id;
  for (const d of [alan, lin]) await api().addCircleMember(await tok(grace), kitchen, d.did);
  for (const d of [ada, grace, alan, lin, mo]) await inbox(d);
});
after(async () => { await inst.close(); });

test('who may schedule follows the rules', async () => {
  await api().setRule(await tok(ada), kitchen, 'meeting.schedule', { actor_is_group_admin: true });
  const body = { circleId: kitchen, kind: 'tactical' as const, title: 'Stand-up', startsAt: new Date(Date.now() + WEEK).toISOString(), timezone: TZ };
  await rejectsWith(api().scheduleMeeting(await tok(alan), body), 403);
  await api().setRule(await tok(ada), kitchen, 'meeting.schedule', null);
  await rejectsWith(api().scheduleMeeting(await tok(alan), { ...body, timezone: 'Mars/Olympus' }), 400);
  await rejectsWith(api().scheduleMeeting(await tok(alan), { ...body, videoLink: 'http://insecure.example' }), 400);
});

test('a recurring governance meeting invites the group; RSVPs reach the organizer', async () => {
  firstStart = nextTuesdayEvening();
  const r = await api().scheduleMeeting(await tok(grace), {
    circleId: kitchen, kind: 'governance', title: 'Kitchen governance', description: 'Roles, policies, tensions.',
    startsAt: firstStart.toISOString(), durationMinutes: 60, timezone: TZ, recurrence: { freq: 'weekly' },
    location: 'Back office', videoLink: 'https://meet.example.org/kitchen', facilitator: alan.did, reminderMinutes: 30,
  });
  meetingId = r.meeting.id;
  assert.equal(r.meeting.audience, 'group');
  assert.equal(r.meeting.facilitator?.did, alan.did);
  assert.deepEqual(r.participants.map((p) => [p.displayName, p.rsvp]), [['Alan', 'invited'], ['Grace', 'yes'], ['Lin', 'invited']]);
  assert.ok(r.upcoming.length >= 10);
  // Every occurrence stays at 19:00 Oslo time, across daylight-saving changes.
  for (const o of r.upcoming) assert.equal(wallTime(new Date(o.startsAt), TZ).h, 19);

  assert.equal((await inbox(alan))[0].startsWith('meeting.invited: Grace invited you to “Kitchen governance”'), true);
  assert.equal((await inbox(lin)).length, 1);
  assert.deepEqual(await inbox(mo), [], 'not in the group');
  await rejectsWith(api().meeting(await tok(mo), meetingId), 404);
  assert.equal((await api().meeting(await tok(ada), meetingId)).you.canRun, true, 'org admins see and run everything');

  await api().rsvp(await tok(lin), meetingId, 'no');
  await api().rsvp(await tok(alan), meetingId, 'maybe', firstStart.toISOString());
  assert.deepEqual(await inbox(grace), ['meeting.rsvp: Lin can’t come to “Kitchen governance”', 'meeting.rsvp: Alan might come to “Kitchen governance”']);
  const alanView = await api().meeting(await tok(alan), meetingId);
  assert.equal(alanView.upcoming[0].myRsvp, 'maybe', 'per-occurrence answer');
  assert.equal(alanView.you.rsvp, 'invited', 'series answer unchanged');
  assert.equal(alanView.you.canRun, true, 'the facilitator runs the meeting');
  assert.equal((await api().meeting(await tok(lin), meetingId)).you.canRun, false);

  const { occurrences } = await api().meetings(await tok(lin), { circleId: kitchen });
  // Weekly with no end, over a two-month window: 7–9 occurrences depending on the
  // day of the week `nextTuesdayEvening` lands on. Bound low so the test cannot flake.
  assert.ok(occurrences.filter((o) => o.meetingId === meetingId).length >= 6, 'weekly recurrence spans the window');
  assert.deepEqual((await api().meetings(await tok(mo))).occurrences, []);
});

test('the agenda fills from open tensions; "Decide now" opens a live consent decision; minutes are signed', async () => {
  const { tension } = await api().raiseTension(await tok(lin), { circleId: kitchen, title: 'No one owns the stock list', description: 'We keep running out of flour.' });
  await api().raiseTension(await tok(alan), { circleId: kitchen, title: 'A private matter', visibility: 'private', aboutDid: grace.did });

  const opened = await api().openMeetingSession(await tok(alan), meetingId, firstStart.toISOString());
  const sid = opened.session.id;
  assert.equal((await api().openMeetingSession(await tok(lin), meetingId, firstStart.toISOString())).session.id, sid, 'one session per occurrence');
  await rejectsWith(api().openMeetingSession(await tok(alan), meetingId, new Date(firstStart.getTime() + 3_600_000).toISOString()), 404);

  await rejectsWith(api().agendaFromTensions(await tok(lin), sid), 403);
  let s = await api().agendaFromTensions(await tok(alan), sid);
  assert.deepEqual(s.agenda.map((a) => [a.kind, a.title, a.tension?.id]), [['tension', 'No one owns the stock list', tension.id]], 'private tensions stay private');
  s = await api().agendaFromTensions(await tok(alan), sid);
  assert.equal(s.agenda.length, 1, 'not added twice');
  s = await api().addAgendaItem(await tok(lin), sid, { kind: 'check_in', title: 'Check-in round', minutes: 5 });
  s = await api().updateAgendaItem(await tok(alan), s.agenda[1].id, { move: 'up' });
  assert.deepEqual(s.agenda.map((a) => a.title), ['Check-in round', 'No one owns the stock list']);

  s = await api().meetingSessionAction(await tok(alan), sid, 'start');
  assert.equal(s.session.status, 'in_progress');
  await api().updateAgendaItem(await tok(alan), s.agenda[0].id, { status: 'done', outcome: 'Everyone is here and well.' });
  const decided = await api().decideNow(await tok(alan), s.agenda[1].id, { proposal: 'Grace keeps the stock list and orders on Mondays.' });
  const d = await api().decision(await tok(lin), decided.decisionId);
  assert.equal(d.decision.mode, 'realtime');
  assert.equal(d.decision.decisionType, 'consent');
  assert.equal(d.decision.tensionId, tension.id);
  assert.equal(d.decision.status, 'active');
  assert.deepEqual(decided.agenda[1].decision, { id: decided.decisionId, title: 'No one owns the stock list', status: 'active' });
  await rejectsWith(api().decideNow(await tok(alan), s.agenda[1].id), 409);

  await api().updateAgendaItem(await tok(alan), s.agenda[1].id, { status: 'done', outcome: 'Grace owns the stock list.' });
  s = await api().saveMeetingNotes(await tok(alan), sid, {
    notes: 'Short and good.', attendance: [grace.did, alan.did], actionItems: [{ text: 'Share the stock list', owner: grace.did }],
  });
  assert.deepEqual(s.people.filter((p) => p.attended).map((p) => p.displayName), ['Alan', 'Grace']);
  for (const d of [grace, alan, lin]) await inbox(d);

  s = await api().meetingSessionAction(await tok(alan), sid, 'end');
  assert.equal(s.session.status, 'completed');
  const minutes = s.session.minutes!;
  assert.equal(minutes.type, 'meeting-minutes');
  assert.deepEqual(minutes.attendance.map((a: { name: string }) => a.name), ['Alan', 'Grace']);
  assert.equal(minutes.agenda[1].decision.id, decided.decisionId);
  assert.equal(minutes.facilitator.did, alan.did);
  assert.match((await inbox(lin))[0], /^meeting\.minutes: Minutes of “Kitchen governance”/);
  await rejectsWith(api().saveMeetingNotes(await tok(alan), sid, { notes: 'changed later' }), 409);

  // The facilitator signs the minutes on their phone; anyone can verify it.
  const { ceremonyId } = await api().requestMinutesSignature(await tok(grace), sid);
  assert.deepEqual(await inbox(alan), ['meeting.minutes: Sign the minutes of “Kitchen governance”']);
  const signed = await alan.client.signRequest(inst.url, ceremonyId);
  assert.equal(signed.status, 'complete');
  const v = verifySignatureCredential(signed.signers[0].vc!, {
    log: verifyVtaLog(alan.did, (await api().didLog(await tok(lin), alan.did)).rotationLog).log,
    expect: { signedDigest: artifactDigest(minutes), intent: 'attest-outcome', artifactType: 'meeting-minutes' },
  });
  assert.equal(v.signerDid, alan.did);
  assert.equal((await api().meetingSession(await tok(lin), sid)).ceremony?.status, 'complete');
  assert.equal((await api().meeting(await tok(lin), meetingId)).past[0].sessionId, sid);
});

test('moving and cancelling one occurrence; reminders go once, and not to those who said no', async () => {
  const second = new Date(firstStart.getTime() + WEEK);
  const third = new Date(firstStart.getTime() + 2 * WEEK);
  // Pick the real occurrence starts (a week may cross a daylight-saving change).
  const up = (await api().meeting(await tok(grace), meetingId)).upcoming;
  const [o2, o3, o4] = up.slice(1, 4).map((o) => o.occurrenceStart);
  assert.ok(Math.abs(new Date(o2).getTime() - second.getTime()) <= 3_600_000 && Math.abs(new Date(o3).getTime() - third.getTime()) <= 3_600_000);

  const s2 = (await api().openMeetingSession(await tok(grace), meetingId, o2)).session.id;
  const moved = new Date(new Date(o2).getTime() + 86_400_000); // to Wednesday
  await api().changeMeetingSession(await tok(grace), s2, { startsAt: moved.toISOString() });
  const s3 = (await api().openMeetingSession(await tok(grace), meetingId, o3)).session.id;
  await rejectsWith(api().changeMeetingSession(await tok(lin), s3, { cancel: true }), 403);
  await api().changeMeetingSession(await tok(grace), s3, { cancel: true });
  const inboxLin = await inbox(lin);
  assert.equal(inboxLin.length, 2);
  assert.match(inboxLin[0], /moved$/);
  assert.match(inboxLin[1], /is cancelled$/);

  const after = (await api().meeting(await tok(alan), meetingId)).upcoming;
  const at = (o: string) => after.find((x) => x.occurrenceStart === o)!;
  assert.equal(at(o2).startsAt, moved.toISOString());
  assert.equal(at(o3).cancelled, true);

  for (const d of [grace, alan, lin]) await inbox(d);
  // Twenty minutes before the moved occurrence: the reminder is due (30 minutes ahead).
  assert.equal(await service().tick(new Date(moved.getTime() - 20 * 60_000)), 1);
  assert.equal(await service().tick(new Date(moved.getTime() - 10 * 60_000)), 0, 'only once');
  assert.match((await inbox(grace))[0], /^meeting\.reminder: “Kitchen governance” starts/);
  assert.equal((await inbox(alan)).length, 1);
  assert.deepEqual(await inbox(lin), [], 'Lin said no');
  // A cancelled occurrence gets no reminder.
  assert.equal(await service().tick(new Date(new Date(o3).getTime() - 20 * 60_000)), 0);
  assert.equal(await service().tick(new Date(new Date(o4).getTime() - 20 * 60_000)), 1);
});

test('the private calendar feed shows the series and can be rotated or removed', async () => {
  const t = await tok(alan);
  const feed = await api().calendarFeed(t);
  assert.ok(feed.url?.startsWith(`${inst.url}/calendar/`));
  assert.equal((await api().calendarFeed(t)).url, null, 'shown once');
  const res = await fetch(feed.url!);
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type')!, /^text\/calendar/);
  const body = await res.text();
  assert.match(body, /^BEGIN:VCALENDAR\r\n/);
  assert.match(body, /X-WR-CALNAME:Acme Co-op/);
  assert.ok(body.split('BEGIN:VEVENT').length - 1 >= 20);
  assert.match(body, /SUMMARY:Kitchen governance \(Kitchen\)/);
  assert.match(body, /LOCATION:Back office/);
  assert.match(body, /STATUS:CANCELLED/);
  assert.ok(body.split('\r\n').every((l) => Buffer.byteLength(l) <= 75), 'lines folded');

  const rotated = await api().calendarFeed(t, true);
  assert.notEqual(rotated.url, feed.url);
  assert.equal((await fetch(feed.url!)).status, 404, 'the old address stops working');
  assert.equal((await fetch(rotated.url!)).status, 200);
  await api().removeCalendarFeed(t);
  assert.equal((await fetch(rotated.url!)).status, 404);

  // Mo's feed shows nothing of Kitchen's.
  const moFeed = await (await fetch((await api().calendarFeed(await tok(mo))).url!)).text();
  assert.ok(!moFeed.includes('Kitchen'));
});

test('cancelling the series tells everyone and removes it from calendars', async () => {
  for (const d of [alan, lin]) await inbox(d);
  await rejectsWith(api().cancelMeeting(await tok(lin), meetingId), 403);
  await api().cancelMeeting(await tok(grace), meetingId);
  assert.deepEqual(await inbox(lin), ['meeting.cancelled: “Kitchen governance” was cancelled']);
  assert.deepEqual((await api().meetings(await tok(alan), { circleId: kitchen })).occurrences, []);
  assert.deepEqual((await api().meeting(await tok(alan), meetingId)).upcoming, []);
});
