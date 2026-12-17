import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import os from 'node:os';
import fs from 'node:fs/promises';
import { EventEmitter } from 'node:events';
import { hashPasscode, verifyPasscode, containedPath, resolveSharedFile, ShareManager, createServer } from '../src/server.js';

const REGISTERED = ' INF Registered tunnel connection connIndex=0';
function mockTunnelManager(chunks = ['Your quick Tunnel has been created! https://verify.trycloudflare.com', REGISTERED], { probe = async () => true, readyPollMs = 5 } = {}) {
  const child = new EventEmitter(); child.stdout = new EventEmitter(); child.stderr = new EventEmitter(); child.kill = () => { child.killed = true; };
  const manager = new ShareManager({ probe, readyPollMs, spawnProcess: () => { queueMicrotask(() => chunks.forEach(chunk => child.stderr.emit('data', chunk))); return child; } });
  return { manager, child };
}

async function startTestShare(folder) {
  const { manager } = mockTunnelManager();
  const app = createServer({ manager });
  const { share } = await manager.create({ folderPath: folder, expiresInHours: 1 });
  await new Promise(resolve => app.listen(0, resolve));
  const port = app.server.address().port;
  const cookie = `share_${share.id}=${manager.signedSession(share.id)}`;
  return { app, manager, share, port, cookie };
}

test('passcodes are salted and validate without storing plaintext', () => {
  const stored = hashPasscode('ABCD-1234');
  assert.equal(verifyPasscode('ABCD-1234', stored), true);
  assert.equal(verifyPasscode('wrong', stored), false);
  assert.equal(stored.includes('ABCD-1234'), false);
});

test('containment rejects traversal paths', () => {
  const root = path.resolve('/shared');
  assert.equal(containedPath(root, path.resolve(root, 'nested/file.jpg')), true);
  assert.equal(containedPath(root, path.resolve(root, '../secret.txt')), false);
});

test('resolved files cannot escape through a symlink', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'folder-share-'));
  const outside = await fs.mkdtemp(path.join(os.tmpdir(), 'folder-share-outside-'));
  await fs.writeFile(path.join(outside, 'secret.txt'), 'secret');
  try { await fs.symlink(path.join(outside, 'secret.txt'), path.join(root, 'link.txt')); }
  catch { t.skip('Symlinks are unavailable for this user'); return; }
  await assert.rejects(resolveSharedFile({ root, rootReal: await fs.realpath(root) }, 'link.txt'));
  await fs.rm(root, { recursive: true, force: true }); await fs.rm(outside, { recursive: true, force: true });
});

test('a stopped share is immediately unavailable and terminates its tunnel', async () => {
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), 'folder-share-'));
  // URL arrives split across two stderr chunks, as cloudflared's real output can.
  const { manager, child } = mockTunnelManager(['Your quick Tunnel has been created! https://orange.', 'trycloudflare.com', REGISTERED]);
  const { share, passcode } = await manager.create({ folderPath: folder, expiresInHours: 1 });
  assert.equal(share.url, `https://orange.trycloudflare.com/s/${share.id}`);
  assert.deepEqual(manager.credentials(share.id), { url: share.url, passcode });
  assert.equal(manager.stop(share.id), true);
  assert.equal(manager.get(share.id), null);
  assert.equal(child.killed, true);
  await fs.rm(folder, { recursive: true, force: true });
});

test('the zip endpoint bundles a whole folder or an explicit file selection into one download', async () => {
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), 'folder-share-'));
  await fs.mkdir(path.join(folder, 'Season 1'));
  await fs.writeFile(path.join(folder, 'Season 1', 'ep1.txt'), 'episode one');
  await fs.writeFile(path.join(folder, 'Season 1', 'ep2.txt'), 'episode two');
  await fs.writeFile(path.join(folder, 'readme.txt'), 'top level file');
  const { app, share, port, cookie } = await startTestShare(folder);

  const unauthed = await fetch(`http://127.0.0.1:${port}/s/${share.id}/zip`);
  assert.equal(unauthed.status, 401);

  const whole = await fetch(`http://127.0.0.1:${port}/s/${share.id}/zip`, { headers: { cookie } });
  assert.equal(whole.status, 200);
  assert.equal(whole.headers.get('content-type'), 'application/zip');
  assert.match(whole.headers.get('content-disposition'), /attachment/);
  const wholeBytes = Buffer.from(await whole.arrayBuffer());
  assert.equal(wholeBytes.subarray(0, 2).toString(), 'PK'); // zip local file header signature
  // roughly: 3 files' bytes plus zip framing overhead, well under a naive re-download of everything twice
  assert.ok(wholeBytes.length > 'episode oneepisode twotop level file'.length);

  const selectedPaths = JSON.stringify(['Season 1/ep1.txt', 'readme.txt']);
  const partial = await fetch(`http://127.0.0.1:${port}/s/${share.id}/zip?paths=${encodeURIComponent(selectedPaths)}`, { headers: { cookie } });
  assert.equal(partial.status, 200);
  const partialBytes = Buffer.from(await partial.arrayBuffer());
  assert.ok(partialBytes.length < wholeBytes.length); // excludes ep2.txt, so it must be smaller

  await app.close();
  await fs.rm(folder, { recursive: true, force: true });
});

test('the zip endpoint can bundle a whole subfolder passed as a single directory path', async () => {
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), 'folder-share-'));
  await fs.mkdir(path.join(folder, 'Season 1'));
  await fs.writeFile(path.join(folder, 'Season 1', 'ep1.txt'), 'episode one');
  await fs.writeFile(path.join(folder, 'Season 1', 'ep2.txt'), 'episode two');
  await fs.writeFile(path.join(folder, 'readme.txt'), 'top level file');
  const { app, share, port, cookie } = await startTestShare(folder);

  // Pass the directory itself, not its files.
  const subfolder = await fetch(`http://127.0.0.1:${port}/s/${share.id}/zip?paths=${encodeURIComponent(JSON.stringify(['Season 1']))}`, { headers: { cookie } });
  assert.equal(subfolder.status, 200);
  const bytes = Buffer.from(await subfolder.arrayBuffer());
  assert.equal(bytes.subarray(0, 2).toString(), 'PK');
  // Contains both nested files but excludes the top-level readme.
  assert.ok(bytes.includes(Buffer.from('episode one')));
  assert.ok(bytes.includes(Buffer.from('episode two')));
  assert.equal(bytes.includes(Buffer.from('top level file')), false);

  // Overlapping selection (folder + one of its files) is de-duplicated, not doubled.
  const overlap = await fetch(`http://127.0.0.1:${port}/s/${share.id}/zip?paths=${encodeURIComponent(JSON.stringify(['Season 1', 'Season 1/ep1.txt']))}`, { headers: { cookie } });
  assert.equal(overlap.status, 200);
  const overlapBytes = Buffer.from(await overlap.arrayBuffer());
  assert.equal(overlapBytes.length, bytes.length);

  await app.close();
  await fs.rm(folder, { recursive: true, force: true });
});

test('a path-traversal attempt on /zip or /file is rejected without crashing the server', async () => {
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), 'folder-share-'));
  await fs.writeFile(path.join(folder, 'safe.txt'), 'safe contents');
  const { app, share, port, cookie } = await startTestShare(folder);

  const traversalPaths = encodeURIComponent(JSON.stringify(['../outside.txt']));
  const zipTraversal = await fetch(`http://127.0.0.1:${port}/s/${share.id}/zip?paths=${traversalPaths}`, { headers: { cookie } });
  assert.equal(zipTraversal.status, 400);

  const fileTraversal = await fetch(`http://127.0.0.1:${port}/s/${share.id}/file/..%2Foutside.txt`, { headers: { cookie } });
  assert.equal(fileTraversal.status, 400);

  // The server must still be alive and serving requests after both rejected attempts.
  const stillAlive = await fetch(`http://127.0.0.1:${port}/s/${share.id}/file/safe.txt`, { headers: { cookie } });
  assert.equal(stillAlive.status, 200);
  assert.equal(await stillAlive.text(), 'safe contents');

  await app.close();
  await fs.rm(folder, { recursive: true, force: true });
});

test('an empty file downloads instead of crashing the server', async () => {
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), 'folder-share-'));
  await fs.writeFile(path.join(folder, '.gitkeep'), '');
  await fs.writeFile(path.join(folder, 'data.txt'), '0123456789');
  const { app, share, port, cookie } = await startTestShare(folder);
  const empty = await fetch(`http://127.0.0.1:${port}/s/${share.id}/file/.gitkeep`, { headers: { cookie } });
  assert.equal(empty.status, 200);
  assert.equal(await empty.text(), '');
  // "bytes=-3" is the last three bytes.
  const tail = await fetch(`http://127.0.0.1:${port}/s/${share.id}/file/data.txt`, { headers: { cookie, range: 'bytes=-3' } });
  assert.equal(tail.status, 206);
  assert.equal(await tail.text(), '789');
  await app.close();
  await fs.rm(folder, { recursive: true, force: true });
});

test('the local api needs the per-launch token cookie and a local origin', async () => {
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), 'folder-share-'));
  const { app, port } = await startTestShare(folder);
  assert.equal((await fetch(`http://127.0.0.1:${port}/api/shares`)).status, 404);
  assert.equal((await fetch(`http://127.0.0.1:${port}/?token=wrong`)).status, 401);
  const login = await fetch(app.dashboardUrl(), { redirect: 'manual' });
  assert.equal(login.status, 302);
  const local = login.headers.get('set-cookie').split(';')[0];
  assert.equal((await fetch(`http://127.0.0.1:${port}/api/shares`, { headers: { cookie: local } })).status, 200);
  const crossSite = await fetch(`http://127.0.0.1:${port}/api/shares`, { method: 'POST', headers: { cookie: local, origin: 'https://evil.example', 'content-type': 'text/plain' }, body: JSON.stringify({ folderPath: folder }) });
  assert.equal(crossSite.status, 404);
  await app.close();
  await fs.rm(folder, { recursive: true, force: true });
});

test('cloudflared error lines naming api.trycloudflare.com are not taken as the tunnel url', async () => {
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), 'folder-share-'));
  const { manager } = mockTunnelManager(['failed to request quick Tunnel: Post "https://api.trycloudflare.com/tunnel"', ' then https://real-one.trycloudflare.com', REGISTERED]);
  const { share } = await manager.create({ folderPath: folder, expiresInHours: 1 });
  assert.equal(share.url, `https://real-one.trycloudflare.com/s/${share.id}`);
  manager.stopAll();
  await fs.rm(folder, { recursive: true, force: true });
});

test('close() returns even while the dashboard event stream is open', async () => {
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), 'folder-share-'));
  const { app, port } = await startTestShare(folder);
  const login = await fetch(app.dashboardUrl(), { redirect: 'manual' });
  const events = await fetch(`http://127.0.0.1:${port}/api/events`, { headers: { cookie: login.headers.get('set-cookie').split(';')[0] } });
  assert.equal(events.status, 200);
  const closed = await Promise.race([app.close().then(() => true), new Promise(resolve => setTimeout(() => resolve(false), 2000))]);
  assert.equal(closed, true);
  await fs.rm(folder, { recursive: true, force: true });
});

test('an unreadable file aborts the zip download without crashing the server', async t => {
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), 'folder-share-'));
  await fs.writeFile(path.join(folder, 'a.txt'), 'aaaa');
  await fs.writeFile(path.join(folder, 'b.txt'), 'bbbb');
  await fs.chmod(path.join(folder, 'b.txt'), 0o000); // stat works, open fails
  if (process.getuid?.() === 0) { t.skip('root can read anything'); return; }
  const { app, share, port, cookie } = await startTestShare(folder);
  const zip = await fetch(`http://127.0.0.1:${port}/s/${share.id}/zip`, { headers: { cookie } });
  await assert.rejects(zip.arrayBuffer()); // connection aborted, not a clean truncated zip
  const alive = await fetch(`http://127.0.0.1:${port}/s/${share.id}/file/a.txt`, { headers: { cookie } });
  assert.equal(alive.status, 200);
  await app.close();
  await fs.chmod(path.join(folder, 'b.txt'), 0o644);
  await fs.rm(folder, { recursive: true, force: true });
});

test('the recipient page carries the share state, with the folder name escaped', async t => {
  if (!(await fs.access(new URL('../frontend/dist/recipient.html', import.meta.url)).then(() => true, () => false))) { t.skip('frontend not built'); return; }
  const parent = await fs.mkdtemp(path.join(os.tmpdir(), 'folder-share-'));
  const folder = path.join(parent, '<script>x');
  await fs.mkdir(folder);
  const { app, share, port, cookie } = await startTestShare(folder);
  const gate = await (await fetch(`http://127.0.0.1:${port}/s/${share.id}`)).text();
  assert.match(gate, /window\.SHARE=\{"id":"[^"]+","name":"\\u003cscript>x","authenticated":false\}/);
  assert.equal(gate.includes('<script>x'), false);
  const unlocked = await (await fetch(`http://127.0.0.1:${port}/s/${share.id}`, { headers: { cookie } })).text();
  assert.match(unlocked, /"authenticated":true/);
  // Its scripts come from /assets/, which recipients must be able to load.
  const asset = unlocked.match(/src="(\/assets\/[^"]+\.js)"/)[1];
  assert.equal((await fetch(`http://127.0.0.1:${port}${asset}`)).status, 200);
  await app.close();
  await fs.rm(parent, { recursive: true, force: true });
});

test('a share shows no link until the tunnel is registered and actually reachable', async () => {
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), 'folder-share-'));
  let probes = 0; const seen = [];
  const { manager } = mockTunnelManager(undefined, { probe: async base => { probes++; seen.push(base); return probes >= 3; } });
  const snapshots = []; manager.listeners.add(list => snapshots.push(list[0]));
  const { share } = await manager.create({ folderPath: folder, expiresInHours: 1 });
  assert.equal(probes, 3);
  assert.deepEqual(new Set(seen), new Set(['https://verify.trycloudflare.com']));
  assert.equal(share.url, `https://verify.trycloudflare.com/s/${share.id}`);
  // While it was being checked, the dashboard saw a starting share with no link.
  assert.ok(snapshots.some(s => s && s.status === 'starting' && s.url === null));
  manager.stopAll();
  await fs.rm(folder, { recursive: true, force: true });
});

test('the tunnel is not used before cloudflared registers a connection', async () => {
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), 'folder-share-'));
  const { manager, child } = mockTunnelManager(['Your quick Tunnel has been created! https://verify.trycloudflare.com']);
  const created = manager.create({ folderPath: folder, expiresInHours: 1 });
  let done = false; created.then(() => { done = true; }, () => { done = true; });
  await new Promise(resolve => setTimeout(resolve, 50));
  assert.equal(done, false);
  child.stderr.emit('data', REGISTERED);
  const { share } = await created;
  assert.equal(share.status, 'active');
  manager.stopAll();
  await fs.rm(folder, { recursive: true, force: true });
});

test('the readiness path answers 204 through any host', async () => {
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), 'folder-share-'));
  const { app, port } = await startTestShare(folder);
  const res = await fetch(`http://127.0.0.1:${port}/signal-ready`, { headers: { host: 'x.trycloudflare.com' } });
  assert.equal(res.status, 204);
  await app.close();
  await fs.rm(folder, { recursive: true, force: true });
});
