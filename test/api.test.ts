import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import path from 'node:path';
import { after, describe, test } from 'node:test';
import { Media } from '../server/media.ts';
import { pushUps, signToken, startGroup, startServer, video, type TokenOptions } from './helpers.ts';

const servers: Awaited<ReturnType<typeof startServer>>[] = [];
const start = async (...args: Parameters<typeof startServer>) => {
  const s = await startServer(...args);
  servers.push(s);
  return s;
};
after(async () => { for (const s of servers) await s.stop(); });

describe('identity', () => {
  test('only a genuine, fresh Google token for this app signs you in', async () => {
    const s = await start();
    const attempt = async (over: Partial<TokenOptions>) => {
      const c = s.client();
      const { nonce } = await c.ok('POST', '/auth/nonce');
      return (await c.send('POST', '/auth/google', { credential: await signToken({ nonce, ...over }) })).status;
    };
    assert.equal(await attempt({}), 200);
    assert.equal(await attempt({ forged: true }), 401);
    assert.equal(await attempt({ audience: 'another-app' }), 401);
    assert.equal(await attempt({ issuer: 'https://evil.example' }), 401);
    assert.equal(await attempt({ verified: false }), 401);
    assert.equal(await attempt({ expires: '-5m' }), 401);
    assert.equal(await attempt({ nonce: 'someone-elses' }), 401);
    const noNonce = await s.client().send('POST', '/auth/google', { credential: await signToken({ nonce: '' }) });
    assert.equal(noNonce.status, 400);
  });

  test('the same Google account keeps its profile, and signing out ends the session', async () => {
    const s = await start();
    const a = await s.signIn('Ada');
    await a.ok('PATCH', '/me', { name: '  Ada   L. ' });
    const again = await s.signIn('Ada');
    assert.equal(again.id, a.id);
    assert.equal((await again.ok('GET', '/me')).name, 'Ada L.');
    const cookie = new Map(again.cookies);
    await again.ok('POST', '/auth/logout');
    again.cookies = cookie;
    assert.equal((await again.send('GET', '/me')).status, 401);
    assert.equal((await a.send('GET', '/me')).status, 200);
  });

  test('a session renews while it is being used', async () => {
    const s = await start('2026-03-02T12:00:00Z');
    const a = await s.signIn('Ada');
    for (const day of ['2026-03-25', '2026-04-20', '2026-05-15']) {
      s.setTime(`${day}T12:00:00Z`);
      assert.equal((await a.send('GET', '/me')).status, 200, day);
    }
  });

  test('requests from other sites are refused, and demo sign-in is off', async () => {
    const s = await start();
    const a = await s.signIn('Ada');
    assert.equal((await a.send('PATCH', '/me', { name: 'Hacked' }, { 'x-daily-proof': '' })).status, 403);
    assert.equal((await s.client().send('POST', '/auth/dev', { userId: a.id })).status, 401);
  });
});

describe('groups', () => {
  test('people outside a group see nothing in it', async () => {
    const s = await start();
    const { g, admin, members: [bo] } = await startGroup(s, '2026-03', 'Bo');
    await admin.ok('PUT', `${g}/days/2026-03-02/video`, video);
    const { completions: [c] } = await admin.ok('GET', `${g}/months/2026-03`);
    const eve = await s.signIn('Eve');
    for (const url of ['', '/months/2026-03', '/votes/2026-03', `/reports/${admin.id}?range=all`, `/completions/${c.id}/video`, '/events']) assert.equal((await eve.send('GET', g + url)).status, 404, url);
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
  test('members hear about changes, and removing someone who is connected is safe', async () => {
    const s = await start();
    const { g, admin, members: [bo] } = await startGroup(s, '2026-03', 'Bo');
    const stream = bo!.send('GET', `${g}/events`); // resolves when the server ends the stream
    await new Promise((r) => setTimeout(r, 100));
    await admin.ok('PUT', `${g}/days/2026-03-02/video`, video);
    await admin.ok('DELETE', `${g}/members/${bo!.id}`);
    const text = (await stream).body.toString();
    assert.match(text, /"kind":"done"/);
    assert.ok(text.includes(admin.id));
    assert.equal((await admin.send('GET', g)).status, 200); // still running
    assert.equal((await bo!.send('GET', `${g}/events`)).status, 404);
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
    assert.equal((await bo!.send('GET', '/me')).status, 401); // and the old session has expired
    const back = await s.signIn('Bo');
    assert.equal((await back.ok('GET', `${g}/months/2026-04`)).challenge.days[0].goal.target, 11);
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
  test('a video completes the day straight away and can be streamed in ranges', async () => {
    const s = await start();
    const { g, admin } = await startGroup(s, '2026-03');
    await admin.ok('PUT', `${g}/days/2026-03-02/video`, video);
    const { completions: [c] } = await admin.ok('GET', `${g}/months/2026-03`);
    assert.deepEqual([c.done, c.hasVideo, c.verifiedBy], [true, true, null]);
    const part = await admin.send('GET', `${g}/completions/${c.id}/video`, undefined, { range: 'bytes=0-99' });
    assert.deepEqual([part.status, part.body.length, part.headers.get('content-type')], [206, 100, 'video/mp4']);
  });

  test('files that are not videos, or are too large, are refused and not kept', async () => {
    const s = await start(undefined, { maxUploadBytes: video.length });
    const { g, admin } = await startGroup(s, '2026-03');
    const url = `${g}/days/2026-03-02/video`;
    assert.equal((await admin.send('PUT', url, Buffer.from('<script>alert(1)</script>'.repeat(9)))).status, 415);
    assert.equal((await admin.send('PUT', url, Buffer.from('tiny'))).status, 415);
    assert.equal((await admin.send('PUT', url, Buffer.concat([video, Buffer.from('x')]))).status, 413);
    for (const dir of ['videos', 'tmp']) assert.deepEqual(readdirSync(path.join(s.dataDir, dir)), []);
    assert.equal((await admin.ok('GET', `${g}/months/2026-03`)).completions.length, 0);
  });

  test('replacing or removing a video deletes the old file', async () => {
    const s = await start();
    const { g, admin, members: [bo] } = await startGroup(s, '2026-03', 'Bo');
    const files = () => readdirSync(path.join(s.dataDir, 'videos')).length;
    await admin.ok('PUT', `${g}/days/2026-03-02/video`, video);
    await admin.ok('PUT', `${g}/days/2026-03-02/video`, video);
    assert.equal(files(), 1);
    const { completions: [c] } = await admin.ok('GET', `${g}/months/2026-03`);
    assert.equal((await bo!.send('DELETE', `${g}/completions/${c.id}`)).status, 403);
    await admin.ok('DELETE', `${g}/completions/${c.id}`);
    assert.equal(files(), 0);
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
    assert.equal(await log(admin, '2026-03-06'), 201);
    assert.equal(await log(admin, '2026-03-04'), 201);
    assert.equal(await log(admin, '2026-03-03'), 409);
    assert.equal(await log(admin, '2026-03-01'), 404); // the challenge began on the 2nd
    assert.equal(await log(admin, '2026-02-31'), 400);
    const late = await s.signIn('Late');
    await late.ok('POST', '/groups/join', { code: inviteCode });
    assert.equal(await log(late, '2026-03-05'), 409);
    assert.equal(await log(late, '2026-03-06'), 201);
  });

  test('days follow the time zone of the group', async () => {
    const s = await start('2026-03-02T12:00:00Z');
    const { g, admin } = await startGroup(s, '2026-03');
    await admin.ok('PATCH', g, { name: 'Tokyo', timezone: 'Asia/Tokyo', lateDays: 0 });
    s.setTime('2026-03-02T15:30:00Z'); // already 3 March in Tokyo
    assert.equal((await admin.ok('GET', g)).today, '2026-03-03');
    assert.equal((await admin.send('POST', `${g}/days/2026-03-02/request`)).status, 409);
    assert.equal((await admin.send('POST', `${g}/days/2026-03-03/request`)).status, 201);
  });

  test('the report matches what was logged', async () => {
    const s = await start('2026-03-02T09:00:00Z');
    const { g, admin, members: [bo] } = await startGroup(s, '2026-03', 'Bo');
    await admin.ok('PUT', `${g}/days/2026-03-02/video`, video);
    s.setTime('2026-03-04T09:00:00Z');
    await bo!.ok('POST', `${g}/days/2026-03-03/verify`, { userId: admin.id });
    const r = await bo!.ok('GET', `${g}/reports/${admin.id}?range=2026-03`);
    assert.deepEqual([r.done, r.elapsed, r.currentStreak, r.byVideo, r.byPeer, r.late], [2, 2, 2, 1, 1, 1]);
    assert.equal((await bo!.ok('GET', `${g}/reports/${bo!.id}?range=all`)).verifiedOthers, 1);
    assert.equal((await bo!.send('GET', `${g}/reports/${admin.id}?range=soon`)).status, 400);
  });
});

describe('media', () => {
  test('videos are compressed and lose their location data', async (t) => {
    const s = await start(undefined, { compressVideos: true });
    if (!s.media.compresses) return t.skip('ffmpeg is not installed');
    const { execFileSync } = await import('node:child_process');
    const source = path.join(s.dataDir, 'phone.mov');
    execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc=s=2560x1440:d=1', '-metadata', 'location=+52.5200+013.4050/', '-c:v', 'libx264', '-preset', 'ultrafast', source]);
    const { readFileSync } = await import('node:fs');
    const { g, admin } = await startGroup(s, '2026-03');
    await admin.ok('PUT', `${g}/days/2026-03-02/video`, readFileSync(source));
    await s.media.idle();
    const files = readdirSync(path.join(s.dataDir, 'videos'));
    assert.equal(files.length, 1);
    const info = JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-show_format', '-show_streams', '-of', 'json', path.join(s.dataDir, 'videos', files[0]!)]).toString());
    assert.deepEqual([info.streams[0].codec_name, info.streams[0].width, info.streams[0].height], ['h264', 1280, 720]);
    assert.ok(!JSON.stringify(info).includes('52.52'));
    const { completions: [c] } = await admin.ok('GET', `${g}/months/2026-03`);
    assert.equal((await admin.send('GET', `${g}/completions/${c.id}/video`)).headers.get('content-type'), 'video/mp4');
  });

  test('a video that cannot be converted is kept as it was', async (t) => {
    const s = await start(undefined, { compressVideos: true });
    if (!s.media.compresses) return t.skip('ffmpeg is not installed');
    const { g, admin } = await startGroup(s, '2026-03');
    await admin.ok('PUT', `${g}/days/2026-03-02/video`, video.subarray(0, 600));
    await s.media.idle();
    assert.equal(readdirSync(path.join(s.dataDir, 'videos')).length, 1);
    assert.equal((s.db.prepare('SELECT video_ready AS r FROM completions').get() as { r: number }).r, 1);
  });

  test('a video that was converting when the server died is not converted again', async (t) => {
    const s = await start();
    const { g, admin } = await startGroup(s, '2026-03');
    const { execFileSync } = await import('node:child_process');
    const { readFileSync, writeFileSync } = await import('node:fs');
    if (!new Media(s.dataDir, s.db, true).compresses) return t.skip('ffmpeg is not installed');
    const source = path.join(s.dataDir, 'phone.mov');
    execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc=s=1920x1080:d=1', '-metadata', 'location=+52.5200+013.4050/', '-c:v', 'libx264', '-preset', 'ultrafast', source]);
    await admin.ok('PUT', `${g}/days/2026-03-02/video`, readFileSync(source));
    s.db.exec('UPDATE completions SET video_ready = 0');
    const [name] = readdirSync(path.join(s.dataDir, 'videos'));
    writeFileSync(path.join(s.dataDir, 'tmp', `${name}.mp4`), 'half finished');

    await new Media(s.dataDir, s.db, true).idle();
    const [kept, ...others] = readdirSync(path.join(s.dataDir, 'videos'));
    assert.equal(others.length, 0);
    const info = JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-show_format', '-show_streams', '-of', 'json', path.join(s.dataDir, 'videos', kept!)]).toString());
    assert.equal(info.streams[0].width, 1920); // copied, not converted
    assert.ok(!JSON.stringify(info).includes('52.52'));
    assert.deepEqual(readdirSync(path.join(s.dataDir, 'tmp')), []);
    assert.equal((s.db.prepare('SELECT video_ready AS r FROM completions').get() as { r: number }).r, 1);
  });

  test('a conversion interrupted by a normal restart starts over', async (t) => {
    const s = await start(undefined, { compressVideos: true });
    if (!s.media.compresses) return t.skip('ffmpeg is not installed');
    const { g, admin } = await startGroup(s, '2026-03');
    await admin.ok('PUT', `${g}/days/2026-03-02/video`, video);
    s.media.stop();
    await s.media.idle();
    const row = () => s.db.prepare('SELECT video, video_ready AS ready FROM completions').get() as { video: string; ready: number };
    assert.equal(row().ready, 0);
    assert.deepEqual(readdirSync(path.join(s.dataDir, 'tmp')), []);
    await new Media(s.dataDir, s.db, true).idle();
    assert.equal(row().ready, 1);
    assert.deepEqual(readdirSync(path.join(s.dataDir, 'videos')), [row().video]);
  });

  test('profile pictures are visible to your groups and nobody else', async () => {
    const s = await start();
    const { admin, members: [bo] } = await startGroup(s, '2026-03', 'Bo');
    const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(200)]);
    assert.equal((await admin.send('PUT', '/me/avatar', Buffer.from('<svg onload=alert(1)>'))).status, 415);
    const { avatar } = await admin.ok('PUT', '/me/avatar', jpeg);
    assert.equal((await bo!.send('GET', `/avatars/${avatar}`)).status, 200);
    assert.equal((await (await s.signIn('Eve')).send('GET', `/avatars/${avatar}`)).status, 404);
    await admin.ok('DELETE', '/me/avatar');
    assert.deepEqual(readdirSync(path.join(s.dataDir, 'avatars')), []);
  });
});
