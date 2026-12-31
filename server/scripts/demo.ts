/**
 * Fills a new organization with made-up people and work, for app store reviewers and anyone
 * who wants to look around, and then looks after newcomers: they are added to the groups,
 * greeted in the chat and answered there.
 *
 *   node --no-warnings --loader ./test-loader.mjs server/scripts/demo.ts <folder> '<coactos://setup?... link>'
 *
 * The link is needed only the first time, and must be for a new, empty organization. Everyone
 * can join it from its public page, so never use this for a real one. The folder holds the
 * made-up people's keys and what is done already: started again, it goes on where it stopped.
 * With --once it stops when the organization is filled.
 *
 * Reports from visitors need a real person to read them. Once you have joined with the app,
 * `demo.ts <folder> --admin '<your name there>'` asks you in the app to become an admin.
 *
 * With --admins everyone who joins is asked to become an admin, so that a reviewer can see the
 * settings too. Whoever joins can then change or break anything there: give it an organization of
 * its own, tell only the reviewers its address, and never list it in the directory.
 */
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { SqliteDataSource } from '@p2p-trust-stack/core/db/sqlite-data-source.js';
import { EmbeddedVtaLayer } from '@coactos/vta-core';
import { CoactosClient, parseCoactosLink, type ChatEngine, type SkillLevel } from '@coactos/client-core';

const args = process.argv.slice(2).filter((a) => a !== '--once' && a !== '--admins');
const adminAt = args.indexOf('--admin');
const newAdmin = adminAt < 0 ? null : args.splice(adminAt, 2)[1] ?? '';
const once = process.argv.includes('--once');
const everyoneAdmin = process.argv.includes('--admins');
const [folder, link] = args;
if (!folder) {
  console.error("usage: demo <folder> ['<coactos://setup?... link>'] [--once] [--admins]");
  process.exit(2);
}
const dir = resolve(folder);
mkdirSync(dir, { recursive: true, mode: 0o700 });
chmodSync(dir, 0o700);

/** A small JSON file only this user can read, with the shape of a key-value store. */
function fileStore(name: string) {
  const path = join(dir, name);
  const all: Record<string, string> = existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : {};
  const save = () => { writeFileSync(`${path}.new`, JSON.stringify(all), { mode: 0o600 }); renameSync(`${path}.new`, path); };
  return {
    get: async (k: string) => all[k] ?? null,
    set: async (k: string, v: string) => { all[k] = v; save(); },
    delete: async (k: string) => { delete all[k]; save(); },
  };
}
const done = fileStore('done.json');
/** Does a step once, and gives back what it gave the first time. */
async function step<T>(name: string, run: () => Promise<T>): Promise<T> {
  const before = await done.get(name);
  if (before !== null) return JSON.parse(before) as T;
  const out = await run();
  await done.set(name, JSON.stringify(out ?? null));
  return out;
}

if (link) await step('instance', async () => parseCoactosLink(link).instance);
const url = await step<string>('instance', async () => {
  console.error('The first time, give the link that sets up the organization.');
  process.exit(2);
});

// ── the people ─────────────────────────────────────────────────────────────
interface Someone { name: string; about: string; color: string; skills: Array<[string, SkillLevel]> }
const PEOPLE = {
  nadia: { name: 'Nadia Okafor', about: 'I started the tool library in my garage and still open the door most Saturdays.', color: '#1267c9', skills: [['Facilitation', 'expert'], ['Volunteer coordination', 'expert']] },
  walter: { name: 'Walter Dunn', about: 'Retired machinist. If it has a motor, bring it to me.', color: '#b45300', skills: [['Small engine repair', 'expert'], ['Tool sharpening', 'expert']] },
  mei: { name: 'Mei Tanaka', about: 'I teach the first-time classes and look after the safety notes.', color: '#1d7f3e', skills: [['Woodworking', 'expert'], ['Teaching', 'mid']] },
  luis: { name: 'Luis Ortega', about: 'I keep the books and write to the people who support us.', color: '#7a35c4', skills: [['Bookkeeping', 'expert'], ['Grant writing', 'mid']] },
  priya: { name: 'Priya Raman', about: 'I built our catalog. Ask me where anything is.', color: '#c9264f', skills: [['Databases', 'expert'], ['Electronics repair', 'mid']] },
  tomas: { name: 'Tomas Lind', about: 'New here, learning as I go, usually at the front desk.', color: '#0b7285', skills: [['Customer service', 'mid'], ['Woodworking', 'learning']] },
} satisfies Record<string, Someone>;
type Who = keyof typeof PEOPLE;
const ALL = Object.keys(PEOPLE) as Who[];

interface Person { did: string; client: CoactosClient; chat: () => Promise<ChatEngine> }
const people = {} as Record<Who, Person>;
for (const who of ALL) {
  const vta = await EmbeddedVtaLayer.open(new SqliteDataSource(join(dir, `${who}.db`)), fileStore(`${who}.keys.json`));
  const did = (await vta.getVta())?.did ?? (await vta.createVta(PEOPLE[who].name)).did;
  const client = new CoactosClient(vta);
  let engine: Promise<ChatEngine> | undefined;
  people[who] = {
    did, client,
    chat: () => (engine ??= client.chatEngine(url, fileStore(`${who}.chat.json`)).catch((e) => { engine = undefined; throw e; })),
  };
}
const api = people.nadia.client.client(url);
const as = (who: Who) => people[who].client.accessToken(url);
const did = (who: Who) => people[who].did;
const sign = (who: Who, ceremonyId: string) => people[who].client.signRequest(url, ceremonyId);

const DAY = 86_400_000;
/** The start of an hour (UTC) some days from now. */
const at = (days: number, hour: number) => { const d = new Date(Date.now() + days * DAY); d.setUTCHours(hour, 0, 0, 0); return d.toISOString(); };
const date = (days: number) => new Date(Date.now() + days * DAY).toISOString().slice(0, 10);

// ── what they did ──────────────────────────────────────────────────────────
async function fill(): Promise<{ workshop: string; desk: string; fair: string; decision: string }> {
  await step('nadia joins', () => people.nadia.client.useLink(link ?? '', PEOPLE.nadia.name));
  const invite = await step('invite', async () => (await api.createInvite(await as('nadia'), { maxUses: ALL.length, expiresInDays: 1 })).joinUrl);
  for (const who of ALL) {
    const { name, about, color, skills } = PEOPLE[who];
    if (who !== 'nadia') await step(`${who} joins`, () => people[who].client.useLink(invite, name));
    await step(`${who} profile`, async () => {
      const t = await as(who);
      await api.setIcon(t, { color });
      await api.setMyProfile(t, { revision: 1, held: [], profile: { uuid: crypto.randomUUID(), label: 'Tool library', purpose: about, details: [] } });
      await api.setMySkills(t, { revision: 1, skills: skills.map(([skill, mastery]) => ({ uuid: crypto.randomUUID(), name: skill, description: '', category: '', mastery })) });
    });
  }
  await step('organization', async () => {
    const t = await as('nadia');
    await api.setOrgLanding(t, {
      description: 'A sample organization for trying CoActOS. The people and everything they did are made up.',
      joinText: 'Anyone may join and look around. Do not put anything private here: other visitors can see it.',
      joinButton: 'join', hideName: false, hideDescription: false, showMembers: false,
    });
    await api.updatePurpose(t, {
      mission: 'Lend tools and teach people to use them, so nobody has to buy a drill for one hole.',
      vision: 'A neighborhood that repairs things together.',
      values: [
        { name: 'Share first', description: 'We look for a tool to borrow before we buy one.' },
        { name: 'Safe hands', description: 'Nobody uses a machine they have not been shown.' },
        { name: 'Open books', description: 'Every member can see where the money goes.' },
      ],
      keywords: ['tools', 'repair', 'learning'], changeReason: 'Our first version, agreed at the opening meeting.',
    });
  });

  const group = (name: string, kind: 'team' | 'project', description: string, members: Who[], more: { parentId?: string; endDate?: string } = {}) => step(`group ${name}`, async () => {
    const t = await as('nadia');
    const { id } = (await api.createCircle(t, { name, kind, description, ...more })).circle;
    if (!more.parentId) await people.nadia.client.formalizeGroup(url, id); // a Space, which the Lobby shows
    for (const who of members) if (who !== 'nadia') await api.addCircleMember(t, id, did(who));
    return id;
  });
  const workshop = await group('Workshop', 'team', 'Keeps the tools working and teaches people to use them.', ALL);
  const desk = await group('Front Desk', 'team', 'Lends tools, takes them back and welcomes people.', ['nadia', 'tomas', 'luis', 'priya']);
  const fair = await group('Repair Day', 'project', 'A Saturday when neighbors bring broken things and we fix them together.', ALL, { parentId: workshop, endDate: date(30) });
  const catalog = await group('New tool catalog', 'project', 'Every tool photographed, labeled and listed.', ['nadia', 'priya', 'tomas', 'walter'], { parentId: workshop });

  const role = (name: string, circleId: string, who: Who | null, purpose: string, responsibilities: string[], more: { spendingAuthority?: boolean; spendingCapMinor?: number } = {}) => step(`role ${name}`, async () => {
    const t = await as('nadia');
    const r = (await api.createRole(t, {
      circleId, name, purpose, responsibilities, ...more,
      ...(more.spendingAuthority ? { spendingCapCurrency: 'USD', spendingCapPeriod: 'monthly' as const } : {}),
    })).role;
    if (who) {
      const { ceremonyId } = (await api.offerRole(t, r.id, did(who))).offer;
      await sign('nadia', ceremonyId);
      await sign(who, ceremonyId);
    }
    return r.id;
  });
  const keeper = await role('Tool keeper', workshop, 'walter', 'Every tool on the shelf is safe to lend.', ['Check returned tools', 'Repair or retire broken ones', 'Order spare parts'], { spendingAuthority: true, spendingCapMinor: 20_000 });
  await role('Class host', workshop, 'mei', 'People leave a class able to work safely on their own.', ['Plan two classes a month', 'Keep the safety notes up to date']);
  await role('Desk lead', desk, 'tomas', 'Someone friendly is at the desk whenever we are open.', ['Make the desk schedule', 'Answer questions from borrowers']);
  await role('Repair Day coordinator', fair, null, 'Repair Day has enough fixers, tables and coffee.', ['Find volunteers', 'Set up the room', 'Write to the neighbors']);

  await step('agreement', async () => {
    const t = await as('nadia');
    const { id } = (await api.createAgreement(t, {
      circleId: workshop, kind: 'code_of_conduct', title: 'Workshop code of conduct',
      content: '## In the workshop\n\n- Wear eye protection at the machines.\n- Ask to be shown a machine before your first time.\n- Clean the bench you used.\n\n## With each other\n\n- Everyone was a beginner once. Answer kindly.\n- Speak up when something feels unsafe. You will be thanked for it.',
    })).agreement;
    await api.agreementAction(t, id, 'publish');
    for (const who of ALL) await people[who].client.signAgreement(url, id);
  });

  await step('documents', async () => {
    const m = await as('mei'), p = await as('priya');
    await api.createDocument(m, workshop, { title: 'Table saw: before you start', description: 'Read this before your first cut.', tags: ['safety'], content: '# Table saw: before you start\n\n1. Check that the guard is on and moves freely.\n2. Set the blade a little higher than the wood.\n3. Stand to the side of the blade, never behind it.\n4. Use the push stick for the last hand’s width.\n\nIf the saw sounds different from usual, switch it off and tell Walter.' });
    await api.createDocument(m, fair, { title: 'Repair Day plan', description: 'Who does what, and when.', tags: ['planning'], content: '# Repair Day plan\n\n**9:00** Set up tables and lights\n\n**10:00** Doors open. Everyone signs in at the desk\n\n**13:00** Lunch\n\n**16:00** Last repairs\n\n## Tables\n\n- Lamps and small electronics: Priya\n- Bikes and motors: Walter\n- Chairs and wood: Mei' });
    await api.createDocument(p, desk, { title: 'How lending works', description: 'For everyone at the desk.', tags: ['desk'], content: '# How lending works\n\n- A loan is one week. It can be extended once if nobody is waiting.\n- Look the tool over together, before and after.\n- If something broke, thank them for telling us and put a red tag on it.' });
  });

  await step('tasks', async () => {
    const t = await as('nadia');
    const add = (circleId: string, name: string, who: Who[], priority: 'low' | 'medium' | 'high', due: number, columnId?: string, description = '') =>
      api.createTask(t, circleId, { makeBoard: true, name, description, assignees: who.map(did), priority, dueDate: date(due), ...(columnId ? { columnId } : {}) });
    await add(fair, 'Ask the school for twelve tables', ['tomas'], 'high', 7, 'in-progress', 'They lent us ten last year.');
    await add(fair, 'Write to the neighbors', ['luis'], 'medium', 10);
    await add(fair, 'Collect spare plugs, fuses and bulbs', ['priya', 'walter'], 'medium', 14);
    await add(fair, 'Test the extension cords', ['walter'], 'high', 12);
    await add(workshop, 'Sharpen the chisels', ['walter'], 'low', 5, 'in-progress');
    await add(workshop, 'Replace the belt on the band saw', ['walter'], 'high', 3);
    await add(workshop, 'Plan the beginners’ class', ['mei'], 'medium', 9);
  });

  await step('money', async () => {
    const t = await as('nadia');
    const budget = (await api.createBudget(t, { circleId: workshop, name: 'Repairs and parts', amountMinor: 60_000, period: 'quarterly', category: 'Equipment' })).budget.id;
    await api.createTransaction(t, { circleId: workshop, kind: 'revenue', amountMinor: 85_000, category: 'Donations', description: 'Donations from the open house', occurredOn: date(-20) });
    await api.createTransaction(await as('walter'), { circleId: workshop, roleId: keeper, budgetId: budget, kind: 'expense', amountMinor: 4_250, category: 'Equipment', description: 'Band saw belt', occurredOn: date(-2) });
    await api.createTransaction(await as('walter'), { circleId: workshop, roleId: keeper, budgetId: budget, kind: 'expense', amountMinor: 1_890, category: 'Equipment', description: 'Sharpening stones', occurredOn: date(-9) });
  });

  await step('finished decision', async () => {
    const t = await as('mei');
    const { id } = (await api.createDecision(t, { circleId: workshop, title: 'Two people for every machine class', decisionType: 'consent', proposal: 'Every class that uses a machine has two hosts, so that one can watch while the other shows.' })).decision;
    await api.decisionAction(t, id, 'start');
    await api.decisionAction(t, id, 'advance');
    await api.addDecisionComment(await as('tomas'), id, 'I would like to be a second host. It is a good way to learn.');
    await api.decisionAction(t, id, 'advance');
    const o = (await api.raiseObjection(await as('walter'), id, 'We do not have enough hosts for this, so classes would be cancelled.')).objections[0];
    await api.amendProposal(t, id, 'Every class that uses a machine has two hosts. The second one may be a member who has taken the class.', 'So that we have enough hosts');
    await api.updateObjection(t, o.id, 'resolve', 'A member who has taken the class can be the second host.');
    for (const who of ALL) if (who !== 'mei') await api.setPosition(await as(who), id, 'no_objection');
    await api.decisionAction(t, id, 'advance');
    const d = await api.finalizeDecision(t, id, 'Every machine class has two hosts, and the second may be a member who has taken the class.', 'Nobody saw harm in it once we knew there are enough hosts. We look at it again in three months.', [{ name: 'List who has taken which class', assignees: [did('mei')], dueDate: date(14) }]);
    await sign('mei', d.record!.ceremony.id);
  });
  const decision = await step('open decision', async () => {
    const t = await as('priya');
    const { id } = (await api.createDecision(t, { circleId: workshop, title: 'Open one evening a week', decisionType: 'consent', proposal: 'We open on Wednesday evenings from 18:00 to 21:00 for two months, and then look at how many people came.' })).decision;
    await api.decisionAction(t, id, 'start');
    await api.decisionAction(t, id, 'advance');
    await api.addDecisionComment(await as('luis'), id, 'What would the extra heating cost?', { kind: 'clarification' });
    await api.addDecisionComment(await as('tomas'), id, 'Many people ask for this at the desk. I can take the first four evenings.');
    return id;
  });
  await step('vote', async () => {
    const { id } = (await api.createVote(await as('mei'), { circleId: workshop, title: 'Which class should come next?', description: 'The one with the most votes is held next month.', voteType: 'multiple_choice', options: ['Build a birdhouse', 'Sharpen your kitchen knives', 'Fix a lamp'], deadline: new Date(Date.now() + 60 * DAY).toISOString() })).vote;
    const { options } = (await api.vote(await as('mei'), id)).vote;
    for (const [who, n] of [['mei', 0], ['walter', 1], ['tomas', 1]] as const) await api.castVote(await as(who), id, options[n].id);
  });
  await step('tension', async () => api.raiseTension(await as('tomas'), { circleId: workshop, title: 'Tools come back without their parts', description: 'Three drills came back without a charger this month. A list on the box could help.', visibility: 'group' }));
  await step('meetings', async () => {
    const t = await as('nadia');
    await api.scheduleMeeting(t, { circleId: workshop, kind: 'governance', title: 'Workshop circle', description: 'Decisions, tensions and the week ahead.', startsAt: at(3, 18), durationMinutes: 60, timezone: 'UTC', recurrence: { freq: 'weekly' }, location: 'At the big bench' });
    await api.scheduleMeeting(t, { circleId: fair, kind: 'tactical', title: 'Repair Day: who does what', startsAt: at(6, 17), durationMinutes: 45, timezone: 'UTC', recurrence: { freq: 'weekly' }, location: 'Front desk' });
  });
  // Times are kept in whole seconds, and only those who were there before the end can thank each other.
  await step('finish the catalog', async () => { await new Promise((r) => setTimeout(r, 2500)); await api.updateCircle(await as('nadia'), catalog, { status: 'completed' }); });
  await step('recognition', async () => {
    const mine = await api.recognize(await as('nadia'), { kind: 'project', workId: catalog, did: did('priya'), note: 'Photographed and labeled four hundred tools, and made the rest of us enjoy it.', skill: 'Databases' });
    await api.agreeWithRecognition(await as('walter'), mine.yours[0].id);
  });
  return { workshop, desk, fair, decision };
}

// ── looking after newcomers ────────────────────────────────────────────────
const refused = (e: unknown) => { const s = (e as { status?: number }).status ?? 0; return s >= 400 && s < 500 && s !== 401 && s !== 429; };
/** What the server refuses for good (someone left, or blocked them) is left alone; anything else is tried again. */
const attempt = (name: string, run: () => Promise<unknown>) => step(name, async () => { try { await run(); } catch (e) { if (!refused(e)) throw e; } });

async function welcome(groups: Awaited<ReturnType<typeof fill>>): Promise<void> {
  const t = await as('nadia');
  const ours = new Set(ALL.map(did));
  for (const m of (await api.members(t)).members) {
    if (ours.has(m.did) || m.agent) continue;
    for (const id of [groups.workshop, groups.fair, groups.desk]) await attempt(`${m.did} in ${id}`, () => api.addCircleMember(t, id, m.did));
    await attempt(`${m.did} takes part`, async () => api.setDecisionParticipant(await as('priya'), groups.decision, m.did));
    if (everyoneAdmin) await attempt(`${m.did} asked to be an admin`, async () => sign('nadia', (await api.startAdminChange(t, { change: 'add', did: m.did })).ceremonyId));
    await attempt(`${m.did} greeted by the group`, async () => {
      const chat = (await api.conversations(await as('mei'))).conversations.find((c) => c.circleId === groups.workshop);
      if (!chat) return;
      await (await people.mei.chat()).send(chat.id, { t: 'text', body: `Welcome, ${m.displayName}! We are deciding whether to open one evening a week. Have a look and say what you think.` });
      await (await people.walter.chat()).send(chat.id, { t: 'text', body: 'Hello! There is also a vote on the next class. I hope for the kitchen knives.' });
    });
    await attempt(`${m.did} greeted`, async () => {
      const { id } = await api.startConversation(t, { kind: 'direct', did: m.did });
      await (await people.nadia.chat()).send(id, { t: 'text', body: 'Welcome! This is a sample organization. Everyone here but the visitors is made up, and answers automatically. You are in the Workshop and Front Desk Spaces now, so look around and try anything. Write back to see how chat works.' + (everyoneAdmin ? ' To see the admin settings as well, open “For you” in the Lobby and accept becoming an admin.' : '') });
    });
  }
}

const ANSWER = 'Thank you, your message arrived. I am a made-up member, so this is an automatic answer. You can report a message or block me to see how that works.';
async function answer(who: Who): Promise<void> {
  const t = await as(who);
  for (const c of (await api.conversations(t)).conversations) {
    if (c.kind !== 'direct' || !c.unread) continue;
    const chat = await people[who].chat();
    const { messages } = await api.chatMessages(t, c.id, Math.max(0, c.lastSeq - c.unread));
    if (messages.some((m) => m.senderDid !== did(who))) await chat.send(c.id, { t: 'text', body: ANSWER }).catch((e) => { if (!refused(e)) throw e; });
    await api.markChatRead(t, c.id, c.lastSeq);
  }
}

// Only looked up when asked, and only for a name nobody else has: anyone can join and choose any name.
if (newAdmin !== null) {
  const t = await as('nadia');
  const ours = new Set(ALL.map(did));
  const found = (await api.members(t)).members.filter((m) => !m.agent && !ours.has(m.did) && m.displayName.trim().toLowerCase() === newAdmin.trim().toLowerCase());
  if (found.length !== 1) {
    console.error(found.length ? `${found.length} members are called “${newAdmin}”. Give yourself another name in the organization, and try again.` : `No visitor here is called “${newAdmin}”. Join with the app first, and use the name you have there.`);
    process.exit(1);
  }
  await sign('nadia', (await api.startAdminChange(t, { change: 'add', did: found[0].did })).ceremonyId);
  console.log(`${found[0].displayName}, member since ${found[0].joinedAt.slice(0, 16).replace('T', ' ')} UTC, is asked in the app to become an admin.`);
  process.exit(0);
}

const groups = await fill();
console.log(`The organization is filled. Anyone can join it at ${url}/join`);
if (!once) {
  console.log('Looking after newcomers until this is stopped.');
  let said = '';
  for (;;) {
    try {
      await welcome(groups);
      for (const who of ALL) await answer(who);
      said = '';
    } catch (e) {
      const now = (e as Error).message; // the server may be updating: say it once and try again
      if (now !== said) console.error(new Date().toISOString(), said = now);
    }
    await new Promise((r) => setTimeout(r, 5000));
  }
}
