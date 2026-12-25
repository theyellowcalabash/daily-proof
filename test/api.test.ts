import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { MAX_VIDEO_MB } from '../shared/api.ts';
import { pushUps, startGroup, startServer, video } from './helpers.ts';

const start = startServer;

describe('identity', () => {
  test('nothing works without a valid sign-in', async () => {
    const s = await start();
    for (const token of ['', 'forged']) assert.equal((await s.client(token).send('GET', '/me')).status, 401);
    const { status, headers } = await s.api.handle(new Request('http://test/api/me', { method: 'OPTIONS' }));
    assert.deepEqual([status, headers.get('access-control-allow-origin')], [204, '*']); // the site is on another address
  });

  test('someone keeps their profile between sign-ins, even when two requests arrive first', async () => {
    const s = await start();
    const a = s.client('Ada');
    const [first, second] = await Promise.all([a.ok('GET', '/me'), a.ok('GET', '/me')]);
    assert.deepEqual([first.id, first.name, first.welcomed], [second.id, 'Ada', false]);
    await a.ok('PATCH', '/me', { name: '  Ada   L. ' });
    const again = await a.ok('GET', '/me');
    assert.deepEqual([again.name, again.welcomed], ['Ada L.', true]);
    assert.equal((await a.send('PATCH', '/me', { name: ' ' })).status, 400);
  });
});

describe('groups', () => {
  test('people outside a group see nothing in it', async () => {
    const s = await start();
    const { g, admin, members: [bo] } = await startGroup(s, '2026-03', 'Bo');
    assert.equal(await admin.upload(`${g}/days/2026-03-02`), 200);
    const { completions: [c] } = await admin.ok('GET', `${g}/months/2026-03`);
    const eve = await s.signIn('Eve');
    for (const url of ['', '/months/2026-03', '/votes/2026-03', `/reports/${admin.id}?range=all`, `/completions/${c.id}/video`]) assert.equal((await eve.send('GET', g + url)).status, 404, url);
    assert.equal((await eve.send('POST', '/groups/join', { code: 'WRONGCODE1' })).status, 404);
    assert.equal((await bo!.send('GET', `${g}/completions/${c.id}/video`)).status, 200);
  });

  test('only admins see emails and change the group, and one admin always remains', async () => {
    const s = await start();
    const { g, admin, members: [bo], inviteCode } = await startGroup(s, '2026-03', 'Bo');
    const emails = async (c: typeof admin) => (await c.ok('GET', g)).members.filter((m: any) => m.email).length;
    assert.equal(await emails(admin), 2);
    assert.equal(await emails(bo!), 0);
    const settings = { name: 'New', timezone: 'Europe/Berlin', lateDays: 1 };
    assert.equal((await bo!.send('PATCH', g, settings)).status, 403);
    assert.equal((await admin.send('PATCH', g, { ...settings, timezone: 'Mars/Base' })).status, 400);
    await admin.ok('PATCH', g, settings);
    assert.equal((await admin.send('DELETE', `${g}/members/${admin.id}`)).status, 409);
    await admin.ok('PATCH', `${g}/members/${bo!.id}`, { role: 'admin' });
    await admin.ok('DELETE', `${g}/members/${admin.id}`);
    assert.equal((await admin.send('GET', g)).status, 404);
    await bo!.ok('POST', `${g}/invite`);
    assert.equal((await admin.send('POST', '/groups/join', { code: inviteCode })).status, 404);
  });
});

describe('live updates', () => {
  test('a change tells its own group, once it has been saved', async () => {
    const s = await start();
    const { g, admin, members: [bo] } = await startGroup(s, '2026-03', 'Bo');
    s.events.length = 0;
    assert.equal(await admin.upload(`${g}/days/2026-03-02`), 200);
    assert.equal((await bo!.send('PATCH', g, {})).status, 403); // refused, so nobody hears about it
    assert.deepEqual(s.events, [[g.split('/')[2], { kind: 'done', userId: admin.id, date: '2026-03-02' }]]);
  });
});

describe('voting', () => {
  test('the most votes wins when the month begins', async () => {
    const s = await start('2026-03-20T12:00:00Z');
    const { g, admin, members: [bo, cy] } = await startGroup(s, '2026-03', 'Bo', 'Cy');
    const v = `${g}/votes/2026-04`;
    const { id: first } = await admin.ok('POST', `${v}/nominations`, pushUps(10));
    const { id: second } = await bo!.ok('POST', `${v}/nominations`, { plan: { format: 'rising', exerciseId: 'plank', goal: { type: 'time', target: 30 }, endTarget: 120 } });
    await cy!.ok('PUT', v, { nominationId: first });
    await cy!.ok('PUT', v, { nominationId: second }); // changed their mind
    const open = await cy!.ok('GET', v);
    assert.deepEqual([open.status, open.closesOn, open.nominations[0].id, open.nominations[0].voters.length], ['open', '2026-04-01', second, 2]);
    assert.equal((await admin.ok('GET', `${g}/months/2026-04`)).challenge, null);
    s.setTime('2026-04-01T00:00:01Z');
    const { challenge } = await admin.ok('GET', `${g}/months/2026-04`);
    assert.equal(challenge.title, 'Plank');
    assert.equal(challenge.days.length, 30);
    assert.equal((await cy!.send('PUT', v, { nominationId: first })).status, 409);
  });

  test('a tie goes to the earlier nomination', async () => {
    const s = await start('2026-03-20T12:00:00Z');
    const { g, admin, members: [bo] } = await startGroup(s, '2026-03', 'Bo');
    await admin.ok('POST', `${g}/votes/2026-04/nominations`, pushUps(11));
    s.clock.now += 1000;
    await bo!.ok('POST', `${g}/votes/2026-04/nominations`, pushUps(22));
    s.setTime('2026-05-02T00:00:00Z'); // nobody opened the app all April
    await Promise.all([admin.ok('GET', g), bo!.ok('GET', g), admin.ok('GET', `${g}/months/2026-04`)]); // then everyone at once
    assert.equal((await bo!.ok('GET', `${g}/months/2026-04`)).challenge.days[0].goal.target, 11);
  });

  test('a challenge started mid-month begins today, and can be reopened until someone logs proof', async () => {
    const s = await start('2026-03-10T12:00:00Z');
    const { g, admin, members: [bo] } = await startGroup(s, '2026-03', 'Bo');
    const v = `${g}/votes/2026-03`;
    assert.equal((await admin.ok('GET', `${g}/months/2026-03`)).challenge.days[0].date, '2026-03-10');
    assert.equal((await bo!.send('POST', `${v}/reopen`)).status, 403);
    await admin.ok('POST', `${v}/reopen`);
    assert.equal((await admin.ok('GET', v)).status, 'open');
    assert.equal((await bo!.send('POST', `${v}/close`)).status, 403);
    await admin.ok('POST', `${v}/close`);
    await bo!.ok('POST', `${g}/days/2026-03-10/request`);
    assert.equal((await admin.send('POST', `${v}/reopen`)).status, 409);
  });

  test('nominations are limited, checked and removable only by their author or an admin', async () => {
    const s = await start();
    const { g, admin, members: [bo, cy] } = await startGroup(s, '2026-03', 'Bo', 'Cy');
    const v = `${g}/votes/2026-04`;
    const { id } = await bo!.ok('POST', `${v}/nominations`, pushUps(1));
    await bo!.ok('POST', `${v}/nominations`, pushUps(2));
    await bo!.ok('POST', `${v}/nominations`, pushUps(3));
    assert.equal((await bo!.send('POST', `${v}/nominations`, pushUps(4))).status, 409);
    assert.equal((await admin.send('POST', `${v}/nominations`, pushUps(0))).status, 400);
    assert.equal((await admin.send('POST', `${g}/votes/2026-07/nominations`, pushUps())).status, 409);
    assert.equal((await cy!.send('DELETE', `${v}/nominations/${id}`)).status, 403);
    await bo!.ok('DELETE', `${v}/nominations/${id}`);
    assert.equal((await admin.ok('GET', v)).nominations.length, 2);
  });
});

describe('proof', () => {
  test('a video completes the day straight away and the group can watch it', async () => {
    const s = await start();
    const { g, admin, members: [bo] } = await startGroup(s, '2026-03', 'Bo');
    assert.equal(await admin.upload(`${g}/days/2026-03-02`), 200);
    const { completions: [c] } = await bo!.ok('GET', `${g}/months/2026-03`);
    assert.deepEqual([c.done, c.hasVideo, c.canWatch, c.verifiedBy], [true, true, true, null]);
    const { url } = await bo!.ok('GET', `${g}/completions/${c.id}/video`);
    assert.deepEqual(s.stored.get(url.replace('/files/', '')), video);
  });

  test('files that are not videos, are too large, or never arrive do not count', async () => {
    const s = await start();
    const { g, admin } = await startGroup(s, '2026-03');
    const day = `${g}/days/2026-03-02`;
    assert.equal(await admin.upload(day, Buffer.from('<script>alert(1)</script>'.repeat(9))), 415);
    assert.equal(await admin.upload(day, Buffer.from('tiny')), 415);
    assert.equal((await admin.send('POST', `${day}/upload`, { size: MAX_VIDEO_MB * 1048576 + 1 })).status, 413);
    const { path } = await admin.ok('POST', `${day}/upload`, { size: 100 });
    assert.equal((await admin.send('PUT', `${day}/video`, { path })).status, 404);
    assert.equal((await admin.ok('GET', `${g}/months/2026-03`)).completions.length, 0);
    s.setTime('2026-03-03T12:00:01Z');
    await s.api.cleanUp();
    assert.equal(s.stored.size, 0);
  });

  test("a video can only be used once, by the person who uploaded it, for that day", async () => {
    const s = await start('2026-03-02T12:00:00Z');
    const { g, admin, members: [bo] } = await startGroup(s, '2026-03', 'Bo');
    s.setTime('2026-03-03T10:00:00Z');
    const { path } = await admin.ok('POST', `${g}/days/2026-03-03/upload`, { size: video.length });
    s.stored.set(path, video);
    assert.equal((await bo!.send('PUT', `${g}/days/2026-03-03/video`, { path })).status, 404);
    assert.equal((await admin.send('PUT', `${g}/days/2026-03-02/video`, { path })).status, 404);
    await admin.ok('PUT', `${g}/days/2026-03-03/video`, { path });
    assert.equal((await admin.send('PUT', `${g}/days/2026-03-03/video`, { path })).status, 404);
  });

  test('videos are deleted after 14 days, but the day stays done', async () => {
    const s = await start('2026-03-02T12:00:00Z');
    const { g, admin, members: [bo] } = await startGroup(s, '2026-03', 'Bo');
    assert.equal(await admin.upload(`${g}/days/2026-03-02`), 200);
    const look = async () => (await bo!.ok('GET', `${g}/months/2026-03`)).completions[0];
    s.setTime('2026-03-16T11:59:00Z');
    await s.api.cleanUp();
    assert.deepEqual([(await look()).canWatch, s.stored.size], [true, 1]);
    s.setTime('2026-03-16T12:01:00Z');
    const c = await look();
    assert.deepEqual([c.done, c.hasVideo, c.canWatch, s.stored.size], [true, true, false, 1]); // out of reach even before it is deleted
    assert.equal((await bo!.send('GET', `${g}/completions/${c.id}/video`)).status, 404);
    const daily = await s.api.handle(new Request('http://test/api/cleanup', { method: 'POST' })); // what the scheduler sends
    assert.deepEqual([await daily.json(), s.stored.size], [{ removed: 1 }, 0]);
    assert.deepEqual([(await look()).done, (await look()).hasVideo], [true, true]);
    assert.equal((await bo!.ok('GET', `${g}/reports/${admin.id}?range=all`)).byVideo, 1);
  });

  test('uploads stop before the free storage runs out', async () => {
    const s = await start();
    const { g, admin } = await startGroup(s, '2026-03');
    await s.db.query("INSERT INTO videos VALUES ('others', $1, $2)", [940 * 1048576, s.clock.now + 1e9]);
    const ask = async (mb: number) => (await admin.send('POST', `${g}/days/2026-03-02/upload`, { size: mb * 1048576 })).status;
    assert.deepEqual([await ask(5), await ask(20)], [200, 507]);
  });

  test('replacing or removing a video deletes the old file', async () => {
    const s = await start();
    const { g, admin, members: [bo] } = await startGroup(s, '2026-03', 'Bo');
    assert.equal(await admin.upload(`${g}/days/2026-03-02`), 200);
    assert.equal(await admin.upload(`${g}/days/2026-03-02`), 200);
    assert.equal(s.stored.size, 1);
    const { completions: [c] } = await admin.ok('GET', `${g}/months/2026-03`);
    assert.equal((await bo!.send('DELETE', `${g}/completions/${c.id}`)).status, 403);
    await admin.ok('DELETE', `${g}/completions/${c.id}`);
    assert.equal(s.stored.size, 0);
  });

  test('someone else can verify a request, but you can never verify yourself', async () => {
    const s = await start();
    const { g, admin, members: [bo] } = await startGroup(s, '2026-03', 'Bo');
    const day = `${g}/days/2026-03-02`;
    await bo!.ok('POST', `${day}/request`, { note: 'At the park' });
    assert.equal((await bo!.send('POST', `${day}/verify`, { userId: bo!.id })).status, 403);
    assert.equal((await admin.ok('GET', g)).pending.length, 1);
    assert.equal((await bo!.ok('GET', g)).pending.length, 0);
    await admin.ok('POST', `${day}/verify`, { userId: bo!.id });
    assert.deepEqual((await bo!.ok('GET', g)).uncelebrated, ['2026-03-02']);
    await bo!.ok('POST', `${g}/celebrated`);
    assert.deepEqual((await bo!.ok('GET', g)).uncelebrated, []);
    const { completions: [c] } = await bo!.ok('GET', `${g}/months/2026-03`);
    assert.deepEqual([c.done, c.verifiedBy, c.note], [true, admin.id, 'At the park']);
    assert.equal((await bo!.send('DELETE', `${g}/completions/${c.id}/verification`)).status, 403);
    await admin.ok('DELETE', `${g}/completions/${c.id}/verification`);
    assert.equal((await admin.ok('GET', g)).pending.length, 1);
  });

  test('you can vouch for someone who has not asked yet', async () => {
    const s = await start();
    const { g, admin, members: [bo] } = await startGroup(s, '2026-03', 'Bo');
    await admin.ok('POST', `${g}/days/2026-03-02/verify`, { userId: bo!.id });
    const { completions } = await bo!.ok('GET', `${g}/months/2026-03`);
    assert.equal(completions[0].done, true);
    assert.equal((await admin.send('POST', `${g}/days/2026-03-02/verify`, { userId: bo!.id })).status, 409);
    await admin.ok('DELETE', `${g}/completions/${completions[0].id}/verification`);
    assert.equal((await bo!.ok('GET', `${g}/months/2026-03`)).completions.length, 0);
  });

  test('proof is accepted up to two days late, never early, and never from before joining', async () => {
    const s = await start('2026-03-02T12:00:00Z');
    const { g, admin, inviteCode } = await startGroup(s, '2026-03');
    s.setTime('2026-03-06T12:00:00Z');
    const log = async (c: typeof admin, date: string) => (await c.send('POST', `${g}/days/${date}/request`)).status;
    assert.equal(await log(admin, '2026-03-07'), 409);
    assert.equal(await log(admin, '2026-03-06'), 200);
    assert.equal(await log(admin, '2026-03-04'), 200);
    assert.equal(await log(admin, '2026-03-03'), 409);
    assert.equal(await log(admin, '2026-03-01'), 404); // the challenge began on the 2nd
    assert.equal(await log(admin, '2026-02-31'), 400);
    const late = await s.signIn('Late');
    await late.ok('POST', '/groups/join', { code: inviteCode });
    assert.equal(await log(late, '2026-03-05'), 409);
    assert.equal(await log(late, '2026-03-06'), 200);
  });

  test('days follow the time zone of the group', async () => {
    const s = await start('2026-03-02T12:00:00Z');
    const { g, admin } = await startGroup(s, '2026-03');
    await admin.ok('PATCH', g, { name: 'Tokyo', timezone: 'Asia/Tokyo', lateDays: 0 });
    s.setTime('2026-03-02T15:30:00Z'); // already 3 March in Tokyo
    assert.equal((await admin.ok('GET', g)).today, '2026-03-03');
    assert.equal((await admin.send('POST', `${g}/days/2026-03-02/request`)).status, 409);
    assert.equal((await admin.send('POST', `${g}/days/2026-03-03/request`)).status, 200);
  });

  test('the report matches what was logged', async () => {
    const s = await start('2026-03-02T09:00:00Z');
    const { g, admin, members: [bo] } = await startGroup(s, '2026-03', 'Bo');
    assert.equal(await admin.upload(`${g}/days/2026-03-02`), 200);
    s.setTime('2026-03-04T09:00:00Z');
    await bo!.ok('POST', `${g}/days/2026-03-03/verify`, { userId: admin.id });
    const r = await bo!.ok('GET', `${g}/reports/${admin.id}?range=2026-03`);
    assert.deepEqual([r.done, r.elapsed, r.currentStreak, r.byVideo, r.byPeer, r.late], [2, 2, 2, 1, 1, 1]);
    assert.equal((await bo!.ok('GET', `${g}/reports/${bo!.id}?range=all`)).verifiedOthers, 1);
    assert.equal((await bo!.send('GET', `${g}/reports/${admin.id}?range=soon`)).status, 400);
  });
});

test('profile pictures are visible to your groups and nobody else', async () => {
  const s = await start();
  const { admin, members: [bo] } = await startGroup(s, '2026-03', 'Bo');
  const image = `data:image/jpeg;base64,${Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(200)]).toString('base64')}`;
  for (const bad of ['data:image/svg+xml;base64,PHN2Zz4=', `${image}" onerror="alert(1)`, 'https://evil.example/x.jpg']) assert.equal((await admin.send('PUT', '/me/avatar', { image: bad })).status, 415);
  const { avatar } = await admin.ok('PUT', '/me/avatar', { image });
  assert.equal((await bo!.ok('GET', `/avatars/${avatar}`)).image, image);
  assert.equal((await (await s.signIn('Eve')).send('GET', `/avatars/${avatar}`)).status, 404);
  assert.equal((await admin.ok('DELETE', '/me/avatar')).avatar, null);
  assert.equal((await bo!.send('GET', `/avatars/${avatar}`)).status, 404);
});
