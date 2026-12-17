import http from 'node:http';
import https from 'node:https';
import dns from 'node:dns';
import { spawn, execFile } from 'node:child_process';
import { createHash, randomBytes, scryptSync, timingSafeEqual, createHmac, createCipheriv, createDecipheriv } from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { URL, fileURLToPath } from 'node:url';
import { ZipFile } from 'yazl';
import { pickDirectory } from './folder-picker.js';

const HOURS = 60 * 60 * 1000;
const LOCAL_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]']);
// api.trycloudflare.com shows up in cloudflared's own error lines; it is never a tunnel URL.
const TUNNEL_URL = /https:\/\/(?!api\.)[a-z0-9-]+\.trycloudflare\.com/i;
const MAX_TRANSFERS = 50;
// A new quick tunnel can take a minute or more before Cloudflare routes it
// (measured: DNS after ~60-80s, first page after ~70s). Shares stay
// "starting", with no link to copy, until the link really opens.
const READY_TIMEOUT_MS = 180_000;
const READY_POLL_MS = 2_000;
const READY_PATH = '/signal-ready';

/**
 * Whether the new tunnel already serves this server's pages, checked without a
 * DNS lookup of the new name: asking a public resolver too early makes it
 * remember "no such name" for a minute or more, which would break the link
 * for a recipient using that resolver. Instead connect to Cloudflare's edge
 * (where api.trycloudflare.com lives) and ask for the new name over TLS.
 */
export async function tunnelReachable(base) {
  const host = new URL(base).hostname;
  try {
    const { address } = await dns.promises.lookup('api.trycloudflare.com', { family: 4 });
    return await new Promise(resolve => {
      const req = https.request({ host: address, servername: host, port: 443, path: READY_PATH, headers: { host }, timeout: 5_000 }, res => { res.resume(); resolve(res.statusCode === 204); });
      req.on('timeout', () => req.destroy());
      req.on('error', () => resolve(false));
      req.end();
    });
  } catch { return false; }
}
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const AUTH_LIMIT = { attempts: 10, windowMs: 10 * 60 * 1000 };

// The built React dashboard (frontend/dist). When present it replaces the
// legacy inline dashboard for the local sender; otherwise we fall back to it.
const DIST_DIR = fileURLToPath(new URL('../frontend/dist', import.meta.url));
const hasBuiltFrontend = fs.existsSync(path.join(DIST_DIR, 'index.html'));
const STATIC_MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.json': 'application/json', '.woff2': 'font/woff2', '.woff': 'font/woff', '.map': 'application/json' };
function serveStatic(res, filePath) {
  const type = STATIC_MIME[path.extname(filePath).toLowerCase()] || 'application/octet-stream';
  const immutable = filePath.includes(`${path.sep}assets${path.sep}`);
  res.writeHead(200, { 'content-type': `${type}; charset=utf-8`, 'cache-control': immutable ? 'public, max-age=31536000, immutable' : 'no-store' });
  fs.createReadStream(filePath).pipe(res);
}
const MIME = { '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.gif': 'image/gif', '.webp': 'image/webp', '.mp4': 'video/mp4', '.mov': 'video/quicktime', '.mp3': 'audio/mpeg', '.pdf': 'application/pdf', '.zip': 'application/zip', '.txt': 'text/plain' };

function json(res, status, value) { res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }); res.end(JSON.stringify(value)); }
function html(res, status, value) { res.writeHead(status, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' }); res.end(value); }
function text(res, status, value) { res.writeHead(status, { 'content-type': 'text/plain; charset=utf-8' }); res.end(value); }
function body(req) { return new Promise((resolve, reject) => { let data = ''; req.on('data', c => { data += c; if (data.length > 100_000) req.destroy(); }); req.on('end', () => { try { resolve(data ? JSON.parse(data) : {}); } catch { reject(new Error('Invalid JSON')); } }); req.on('error', reject); }); }
function cookie(req, name) { const found = (req.headers.cookie || '').split(';').map(v => v.trim()).find(v => v.startsWith(`${name}=`)); return found?.slice(name.length + 1); }
function localRequest(req) { const host = (req.headers.host || '').replace(/:\d+$/, '').toLowerCase(); return LOCAL_HOSTS.has(host); }
// A browser tab on some other site can still send requests to 127.0.0.1; it
// can't fake the Origin header, so anything not from a local page is refused.
function localOrigin(req) { const origin = req.headers.origin; if (!origin) return true; try { return LOCAL_HOSTS.has(new URL(origin).hostname.toLowerCase()); } catch { return false; } }
function safeEqual(a, b) { const x = Buffer.from(String(a ?? '')); const y = Buffer.from(String(b ?? '')); return x.length === y.length && timingSafeEqual(x, y); }

export function hashPasscode(passcode, salt = randomBytes(16).toString('base64url')) { return `${salt}:${scryptSync(passcode, salt, 32).toString('base64url')}`; }
export function verifyPasscode(passcode, stored) { const [salt, hash] = stored.split(':'); const actual = scryptSync(passcode, salt, 32).toString('base64url'); return safeEqual(actual, hash); }
export function readablePasscode() { return randomBytes(9).toString('base64url').replace(/[-_]/g, '').slice(0, 12).replace(/(.{4})/g, '$1-').replace(/-$/, ''); }
function encryptPasscode(passcode, key) { const iv = randomBytes(12); const cipher = createCipheriv('aes-256-gcm', key, iv); const encrypted = Buffer.concat([cipher.update(passcode, 'utf8'), cipher.final()]); return `${iv.toString('base64url')}.${cipher.getAuthTag().toString('base64url')}.${encrypted.toString('base64url')}`; }
function decryptPasscode(stored, key) { const [iv, tag, encrypted] = stored.split('.').map(value => Buffer.from(value, 'base64url')); const decipher = createDecipheriv('aes-256-gcm', key, iv); decipher.setAuthTag(tag); return Buffer.concat([decipher.update(encrypted), decipher.final()]).toString('utf8'); }

export function containedPath(root, candidate) {
  const relative = path.relative(root, candidate);
  return relative === '' || (!relative.startsWith(`..${path.sep}`) && relative !== '..' && !path.isAbsolute(relative));
}

export async function resolveSharedFile(share, relative) {
  const requested = path.resolve(share.root, relative);
  if (!containedPath(share.root, requested)) throw new Error('Outside shared folder');
  const real = await fsp.realpath(requested);
  if (!containedPath(share.rootReal, real)) throw new Error('Symlink leaves shared folder');
  return real;
}

export class ShareManager {
  constructor({ spawnProcess = spawn, exec = execFile, tunnelTarget = 'http://127.0.0.1:8787', probe = tunnelReachable, readyTimeoutMs = READY_TIMEOUT_MS, readyPollMs = READY_POLL_MS } = {}) { this.shares = new Map(); this.listeners = new Set(); this.spawnProcess = spawnProcess; this.exec = exec; this.probe = probe; this.readyTimeoutMs = readyTimeoutMs; this.readyPollMs = readyPollMs; this.secret = randomBytes(32); this.tunnelTarget = tunnelTarget; this.lastEmit = new WeakMap(); }
  emit() { const snapshot = this.list(); for (const listener of this.listeners) listener(snapshot); }
  list() { return [...this.shares.values()].map(s => ({ id: s.id, name: s.name, url: s.url, expiresAt: s.expiresAt, status: s.status, transfers: [...s.transfers.values()] })); }
  async cloudflaredAvailable() { return new Promise(resolve => this.exec('cloudflared', ['--version'], { windowsHide: true }, error => resolve(!error))); }
  signedSession(id) { const expiresAt = Date.now() + 12 * HOURS; const payload = `${id}.${expiresAt}.${randomBytes(12).toString('base64url')}`; return `${payload}.${createHmac('sha256', this.secret).update(payload).digest('base64url')}`; }
  validSession(token, id) { if (!token) return false; const parts = token.split('.'); if (parts.length !== 4 || parts[0] !== id || Number(parts[1]) < Date.now()) return false; const payload = parts.slice(0, 3).join('.'); const expected = createHmac('sha256', this.secret).update(payload).digest('base64url'); return safeEqual(parts[3], expected); }
  get(id) { const share = this.shares.get(id); if (!share || share.expiresAt <= Date.now() || share.status !== 'active') { if (share) this.stop(id); return null; } return share; }
  async create({ folderPath, expiresInHours = 24 }) {
    if (!Number.isFinite(Number(expiresInHours)) || expiresInHours < 1 || expiresInHours > 168) throw new Error('Expiry must be between 1 and 168 hours');
    const root = path.resolve(folderPath); const stat = await fsp.stat(root); if (!stat.isDirectory()) throw new Error('Select a folder');
    const id = randomBytes(18).toString('base64url'); const passcode = readablePasscode();
    const share = { id, root, rootReal: await fsp.realpath(root), name: path.basename(root), passcodeHash: hashPasscode(passcode), passcodeCipher: encryptPasscode(passcode, this.secret), expiresAt: Date.now() + Number(expiresInHours) * HOURS, status: 'starting', url: null, tunnel: null, transfers: new Map(), authFailures: new Map(), stopping: false };
    this.shares.set(id, share); this.emit();
    try { const base = await this.startTunnel(share); await this.waitUntilReachable(share, base); share.url = `${base}/s/${share.id}`; share.status = 'active'; this.scheduleExpiry(share); this.emit(); return { share: this.publicShare(share), passcode }; }
    catch (error) { share.stopping = true; share.tunnel?.kill(); this.shares.delete(id); this.emit(); throw error; }
  }
  publicShare(s) { return { id: s.id, name: s.name, url: s.url, expiresAt: s.expiresAt, status: s.status, transfers: [...s.transfers.values()] }; }
  credentials(id) { const share = this.get(id); if (!share) return null; if (!share.passcodeCipher) throw new Error('This share was created before passcode recovery was available. Create a new share to copy its passcode again.'); return { url: share.url, passcode: decryptPasscode(share.passcodeCipher, this.secret) }; }
  scheduleExpiry(share) { share.timer = setTimeout(() => this.stop(share.id), Math.max(0, share.expiresAt - Date.now())); }
  // Polls until the link opens, or gives up after readyTimeoutMs and shows it
  // anyway (it usually starts working soon after). Throws if the share was
  // stopped or cloudflared exited meanwhile.
  async waitUntilReachable(share, base) {
    const deadline = Date.now() + this.readyTimeoutMs;
    while (Date.now() < deadline) {
      if (share.stopping) throw new Error('cloudflared exited before the link was ready');
      if (await this.probe(base)) return;
      await sleep(this.readyPollMs);
    }
    if (share.stopping) throw new Error('cloudflared exited before the link was ready');
  }
  // Resolves with the tunnel's base URL once cloudflared has both printed it
  // and registered a connection to Cloudflare's edge.
  startTunnel(share) { return new Promise((resolve, reject) => {
    let settled = false; let outputBuffer = ''; let base = null; let registered = false; const logs = []; const finish = (error, url) => { if (settled) return; settled = true; error ? reject(error) : resolve(url); };
    const tunnel = this.spawnProcess('cloudflared', ['tunnel', '--no-autoupdate', '--url', this.tunnelTarget], { windowsHide: true }); share.tunnel = tunnel;
    const output = chunk => { const line = String(chunk); logs.push(line); if (logs.length > 12) logs.shift(); outputBuffer = `${outputBuffer}${line}`.slice(-8_000); base ??= outputBuffer.match(TUNNEL_URL)?.[0]; registered ||= /Registered tunnel connection/.test(outputBuffer); if (base && registered) finish(null, base); };
    tunnel.stdout?.on('data', output); tunnel.stderr?.on('data', output);
    tunnel.once('error', error => finish(error));
    tunnel.once('exit', code => { if (!settled) { const lines = logs.join('').split('\n').map(l => l.trim()).filter(Boolean); const detail = (lines.findLast(l => /failed| ERR /i.test(l)) ?? lines.at(-1) ?? '').replace(/^\S+ (INF|ERR|WRN) /, ''); finish(new Error(detail || `cloudflared exited before creating a tunnel (${code ?? 'unknown'})`)); } if (!share.stopping) this.stop(share.id); });
    setTimeout(() => finish(new Error('Timed out waiting for Cloudflare Quick Tunnel. Check your internet connection or firewall.')), 30_000).unref();
  }); }
  stop(id) { const share = this.shares.get(id); if (!share) return false; share.stopping = true; clearTimeout(share.timer); this.shares.delete(id); share.tunnel?.kill(); this.emit(); return true; }
  stopAll() { for (const id of [...this.shares.keys()]) this.stop(id); }
  // Keeps at most MAX_TRANSFERS per share, dropping the oldest finished ones,
  // so a recipient looping range requests can't grow the list forever.
  addTransfer(share, transfer) {
    share.transfers.set(transfer.id, transfer);
    for (const [id, t] of share.transfers) { if (share.transfers.size <= MAX_TRANSFERS) break; if (t.status !== 'active') share.transfers.delete(id); }
    this.emit();
  }
  // Progress emits at most ~4 times a second per transfer; finishes always emit.
  updateTransfer(share, transfer, force = false) {
    const now = Date.now(); const last = this.lastEmit.get(transfer) || 0;
    if (force || now - last >= 250) { this.lastEmit.set(transfer, now); this.emit(); }
  }
}

// A folder the sender can't read (e.g. Android/data, a protected macOS dir) is
// left out rather than failing the whole listing.
async function readableEntries(directory) {
  try { return (await fsp.readdir(directory, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name)); }
  catch (error) { if (error.code === 'EACCES' || error.code === 'EPERM') return []; throw error; }
}

async function folderTree(share, directory = share.root, prefix = '') {
  const entries = await readableEntries(directory); const items = [];
  for (const entry of entries) {
    if (entry.isSymbolicLink()) continue;
    const absolute = path.join(directory, entry.name); const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) items.push({ name: entry.name, path: relative, type: 'directory', children: await folderTree(share, absolute, relative) });
    else if (entry.isFile()) { const info = await fsp.stat(absolute); items.push({ name: entry.name, path: relative, type: 'file', size: info.size }); }
  }
  return items;
}

// Flat leaf-file listing used to build a "whole folder" zip. Mirrors folderTree's
// symlink-skipping walk but returns {relative, absolute, size} instead of a tree.
async function collectFiles(directory, prefix = '') {
  const files = [];
  await collectInto(directory, prefix, files);
  return files;
}

// Expands a requested path into the concrete files to zip. A directory entry is
// walked (symlink-safe, mirroring collectFiles) so a recipient can grab a whole
// subfolder by path; a file resolves to itself; anything else is skipped. All
// checks go through resolveSharedFile so nothing can escape the shared folder.
async function expandPath(share, requested) {
  const absolute = await resolveSharedFile(share, requested);
  // Name entries by their real place in the share, so "a/../b.txt" becomes "b.txt" in the zip.
  const relative = path.relative(share.rootReal, absolute).split(path.sep).join('/');
  const stat = await fsp.stat(absolute);
  if (stat.isFile()) return [{ relative, absolute, size: stat.size }];
  if (stat.isDirectory()) {
    const files = [];
    if (!relative) { await collectInto(absolute, '', files); return files; }
    await collectInto(absolute, relative, files);
    return files;
  }
  return [];
}

async function collectInto(directory, prefix, out) {
  for (const entry of await readableEntries(directory)) {
    if (entry.isSymbolicLink()) continue;
    const absolute = path.join(directory, entry.name); const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) await collectInto(absolute, relative, out);
    else if (entry.isFile()) { const info = await fsp.stat(absolute); out.push({ relative, absolute, size: info.size }); }
  }
}

// The recipient page is a page of the built frontend (frontend/recipient.html);
// the share's state goes in where the <!--signal:share--> marker is. "<" is
// escaped so a folder name can't close the script tag.
const RECIPIENT_HTML = hasBuiltFrontend ? fs.readFileSync(path.join(DIST_DIR, 'recipient.html'), 'utf8') : null;
function recipientPage(share, authenticated, error = '') {
  if (!RECIPIENT_HTML) return 'Recipient page not built yet. Run "npm run build", then restart.';
  const state = JSON.stringify({ id: share.id, name: share.name, authenticated, error: error || undefined }).replace(/</g, '\\u003c');
  return RECIPIENT_HTML.replace('<!--signal:share-->', `<script>window.SHARE=${state}</script>`);
}

// Serves the built frontend. /assets/ is public: the recipient page loads its
// scripts and styles from there too (they hold no secrets; the API needs the
// local token). The dashboard page itself is local-only. Returns true once it
// has written a response, so the caller knows not to try further routes.
function handleStaticAssets(res, url, isLocal) {
  if (isLocal && url.pathname === '/') {
    if (hasBuiltFrontend) serveStatic(res, path.join(DIST_DIR, 'index.html'));
    else text(res, 200, 'Dashboard not built yet. Run "npm run build", then restart.');
    return true;
  }
  if (url.pathname.startsWith('/assets/') && hasBuiltFrontend) {
    const filePath = path.join(DIST_DIR, decodeURIComponent(url.pathname.slice(1)));
    if (containedPath(DIST_DIR, filePath) && fs.existsSync(filePath) && fs.statSync(filePath).isFile()) serveStatic(res, filePath);
    else text(res, 404, 'Not found');
    return true;
  }
  return false;
}

// The two routes that operate on one existing share by id: reading back its
// credentials and stopping it. Grouped together since both match against
// "/api/shares/<id>/..." rather than an exact pathname.
function handleShareIdApiRoute(req, res, url, manager) {
  const credentialMatch = url.pathname.match(/^\/api\/shares\/([^/]+)\/credentials$/);
  if (credentialMatch && req.method === 'GET') {
    const credentials = manager.credentials(credentialMatch[1]);
    credentials ? json(res, 200, credentials) : json(res, 404, { error: 'Share not found' });
    return true;
  }
  if (url.pathname.startsWith('/api/shares/') && req.method === 'DELETE') {
    const stopped = manager.stop(url.pathname.split('/').pop());
    json(res, stopped ? 200 : 404, { stopped });
    return true;
  }
  return false;
}

// The local-only sender API (folder picking, share CRUD, live event stream).
// Every route here requires isLocal, checked once up front rather than on
// every branch. Returns true once it has written a response.
async function handleApi(req, res, url, isLocal, manager, options) {
  if (!isLocal) return false;
  if (url.pathname === '/api/health') { json(res, 200, { cloudflared: await manager.cloudflaredAvailable() }); return true; }
  if (url.pathname === '/api/select-folder' && req.method === 'POST') { json(res, 200, { folderPath: await (options.pickDirectory || pickDirectory)() }); return true; }
  if (url.pathname === '/api/shares' && req.method === 'GET') { json(res, 200, manager.list()); return true; }
  if (handleShareIdApiRoute(req, res, url, manager)) return true;
  if (url.pathname === '/api/shares' && req.method === 'POST') { const result = await manager.create(await body(req)); json(res, 201, result); return true; }
  if (url.pathname === '/api/events') {
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' });
    const listener = data => res.write(`data: ${JSON.stringify(data)}\n\n`);
    manager.listeners.add(listener); listener(manager.list());
    req.on('close', () => manager.listeners.delete(listener));
    return true;
  }
  return false;
}

// Verifies the posted passcode and, on success, sets the signed session cookie
// that every other /s/<id>/* route checks.
// Failed attempts are limited per visitor IP (cloudflared passes the real one
// in cf-connecting-ip), so a wrong-guessing stranger can't lock out the recipient.
async function handleAuth(req, res, share, manager) {
  const visitor = req.headers['cf-connecting-ip'] || req.socket.remoteAddress || 'unknown';
  const now = Date.now(); let failures = share.authFailures.get(visitor);
  if (!failures || failures.resetAt <= now) failures = { count: 0, resetAt: now + AUTH_LIMIT.windowMs };
  if (failures.count >= AUTH_LIMIT.attempts) return html(res, 429, recipientPage(share, false, 'Too many attempts. Try again in a few minutes.'));
  const raw = await new Promise((resolve, reject) => { let d = ''; req.on('data', c => { d += c; if (d.length > 10_000) { req.destroy(); reject(new Error('Request too large')); } }); req.on('end', () => resolve(new URLSearchParams(d))); req.on('error', reject); });
  if (!verifyPasscode(raw.get('passcode') || '', share.passcodeHash)) {
    failures.count += 1; share.authFailures.set(visitor, failures);
    return html(res, 401, recipientPage(share, false, 'Incorrect passcode. Please try again.'));
  }
  share.authFailures.delete(visitor);
  const token = manager.signedSession(share.id);
  res.writeHead(303, { location: `/s/${share.id}`, 'set-cookie': `share_${share.id}=${token}; Path=/s/${share.id}; HttpOnly; SameSite=Lax; Max-Age=${12 * 60 * 60}` });
  res.end();
}

// Routes reachable only once the recipient has the session cookie from
// handleAuth: browsing the tree and the actual file/zip downloads.
async function handleAuthedShareContent(req, res, url, share, rest, manager) {
  if (rest === 'tree' && req.method === 'GET') return json(res, 200, await folderTree(share));
  if (rest.startsWith('file/') && (req.method === 'GET' || req.method === 'HEAD')) return await streamFile(req, res, share, decodeURIComponent(rest.slice(5)), manager);
  if (rest === 'zip' && req.method === 'GET') return await streamZip(res, share, url.searchParams.get('paths'), manager);
  return text(res, 404, 'Not found');
}

// The public recipient surface: the passcode gate/file browser page and auth
// are reachable unauthenticated; everything past that needs the session
// handleAuth sets.
async function handleShareRequest(req, res, url, match, manager) {
  const share = manager.get(match[1]); if (!share) return text(res, 404, 'This share is no longer available.');
  const rest = match[2] || ''; const authed = manager.validSession(cookie(req, `share_${share.id}`), share.id);
  if (rest === '' && req.method === 'GET') return html(res, 200, recipientPage(share, authed));
  if (rest === 'auth' && req.method === 'POST') return handleAuth(req, res, share, manager);
  if (!authed) return text(res, 401, 'Passcode required');
  return handleAuthedShareContent(req, res, url, share, rest, manager);
}

/**
 * The sender's dashboard and /api answer only local requests carrying the
 * per-launch `signal_local` cookie. Other local processes and other users on
 * the machine can reach 127.0.0.1 too, and must not be able to share folders.
 * The cookie is set by opening `/?token=<localToken>` once (Electron does it;
 * the CLI prints that link).
 */
export function createServer(options = {}) {
  const manager = options.manager || new ShareManager(options);
  const localToken = options.localToken || randomBytes(24).toString('base64url');
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://local'); const local = localRequest(req) && localOrigin(req);
    const isLocal = local && safeEqual(cookie(req, 'signal_local'), localToken);
    try {
      if (local && url.pathname === '/' && url.searchParams.has('token')) {
        if (!safeEqual(url.searchParams.get('token'), localToken)) return text(res, 401, 'Invalid dashboard link.');
        res.writeHead(302, { location: '/', 'set-cookie': `signal_local=${localToken}; Path=/; HttpOnly; SameSite=Strict` }); return res.end();
      }
      // Answers the readiness probe (tunnelReachable) through the tunnel; says nothing else.
      if (url.pathname === READY_PATH) { res.writeHead(204); return res.end(); }
      if (local && !isLocal && url.pathname === '/') return text(res, 401, 'Open the dashboard from the link Signal printed when it started (it includes an access token).');
      if (handleStaticAssets(res, url, isLocal)) return;
      if (await handleApi(req, res, url, isLocal, manager, options)) return;
      const match = url.pathname.match(/^\/s\/([^/]+)(?:\/(.*))?$/); if (!match) return text(res, 404, 'Not found');
      return await handleShareRequest(req, res, url, match, manager);
    } catch (error) {
      if (res.headersSent) { res.destroy(); return; }
      if (error.code === 'ENOENT') return text(res, 404, 'File not found');
      console.error(error);
      // Recipients get a generic message: errors can contain the sender's local paths.
      return json(res, 400, { error: isLocal ? error.message || 'Request failed' : 'Request failed' });
    }
  });
  const listen = (...args) => {
    const callback = typeof args.at(-1) === 'function' ? args.pop() : undefined;
    return server.listen(...args, () => {
      const address = server.address();
      if (address && typeof address === 'object') manager.tunnelTarget = `http://127.0.0.1:${address.port}`;
      callback?.();
    });
  };
  const dashboardUrl = () => `http://127.0.0.1:${server.address().port}/?token=${localToken}`;
  // closeAllConnections: the dashboard's SSE stream would otherwise keep close() waiting forever.
  return { manager, server, listen, localToken, dashboardUrl, close: async () => { manager.stopAll(); const closed = new Promise(resolve => server.close(resolve)); server.closeAllConnections(); await closed; } };
}

// Parses a "Range: bytes=..." header against a known file size. Returns
// {start, end, status} - status 200 for the whole file (no header sent), 206
// for a satisfiable partial range - or null if the header is malformed or the
// range doesn't fit, in which case the caller responds 416.
function parseRange(rangeHeader, size) {
  if (!rangeHeader) return { start: 0, end: size - 1, status: 200 };
  const m = rangeHeader.match(/^bytes=(\d*)-(\d*)$/);
  if (!m) return null;
  const start = m[1] ? Number(m[1]) : Math.max(0, size - Number(m[2]));
  if (!m[1] && !m[2]) return null;
  // "bytes=-N" means the last N bytes, so it always runs to the end.
  const end = m[1] && m[2] ? Math.min(Number(m[2]), size - 1) : size - 1;
  if (start > end || start >= size) return null;
  return { start, end, status: 206 };
}

async function streamFile(req, res, share, relative, manager) {
  const file = await resolveSharedFile(share, relative); const stat = await fsp.stat(file); if (!stat.isFile()) return text(res, 404, 'Not a file');
  const name0 = path.basename(file);
  if (stat.size === 0) { res.writeHead(200, { 'content-type': MIME[path.extname(name0).toLowerCase()] || 'application/octet-stream', 'content-length': 0, 'content-disposition': `attachment; filename*=UTF-8''${encodeURIComponent(name0)}` }); return res.end(); }
  const range = parseRange(req.headers.range, stat.size);
  if (!range) { res.writeHead(416, { 'content-range': `bytes */${stat.size}` }); return res.end(); }
  const { start, end, status } = range;
  const length = end - start + 1; const name = name0; const headers = { 'content-type': MIME[path.extname(name).toLowerCase()] || 'application/octet-stream', 'content-length': length, 'accept-ranges': 'bytes', 'content-disposition': `attachment; filename*=UTF-8''${encodeURIComponent(name)}` }; if (status === 206) headers['content-range'] = `bytes ${start}-${end}/${stat.size}`; res.writeHead(status, headers); if (req.method === 'HEAD') return res.end();
  const transfer = { id: randomBytes(9).toString('base64url'), file: relative, size: stat.size, bytesSent: 0, percent: 0, speed: 0, status: 'active', startedAt: Date.now() }; manager.addTransfer(share, transfer);
  const source = fs.createReadStream(file, { start, end }); let settled = false;
  const finish = state => { if (settled) return; settled = true; transfer.status = state; transfer.percent = Math.min(100, Math.round((transfer.bytesSent / length) * 100)); manager.updateTransfer(share, transfer, true); };
  source.on('data', chunk => { if (settled) return; transfer.bytesSent += chunk.length; transfer.percent = Math.min(100, Math.round((transfer.bytesSent / length) * 100)); transfer.speed = Math.round(transfer.bytesSent / Math.max(1, (Date.now() - transfer.startedAt) / 1000)); manager.updateTransfer(share, transfer); });
  source.on('end', () => finish('completed')); source.on('error', () => { finish('cancelled'); res.destroy(); }); res.on('close', () => { if (!settled && transfer.bytesSent < length) source.destroy(); finish(transfer.bytesSent >= length ? 'completed' : 'cancelled'); }); source.pipe(res);
}

// Bundles the requested files (or the whole share, if pathsParam is empty) into a
// single streamed ZIP. A single archive is one HTTP request and one browser
// download, which sidesteps the "multiple automatic downloads" block that
// silently drops all but the first file when several are downloaded individually
// in a row without their own user gesture.
// Resolves which files a zip request should contain: every file in the share
// when pathsParam is empty, or the expansion of an explicit JSON list of
// relative paths (a directory in that list is walked; overlapping selections
// are de-duped). Returns {entries} or {error} for the caller to send as 400.
async function resolveZipEntries(share, pathsParam) {
  if (!pathsParam) return { entries: await collectFiles(share.root) };
  let requested;
  try { requested = JSON.parse(pathsParam); } catch { return { error: 'Invalid paths parameter' }; }
  if (!Array.isArray(requested) || requested.length === 0 || requested.some(p => typeof p !== 'string')) {
    return { error: 'Invalid paths parameter' };
  }
  const entries = [];
  for (const relative of requested) {
    for (const entry of await expandPath(share, relative)) entries.push(entry);
  }
  const seen = new Set();
  return { entries: entries.filter(entry => seen.has(entry.absolute) ? false : (seen.add(entry.absolute), true)) };
}

async function streamZip(res, share, pathsParam, manager) {
  const { entries, error } = await resolveZipEntries(share, pathsParam);
  if (error) return json(res, 400, { error });
  if (!entries.length) return text(res, 404, 'No files to download');

  const zipName = `${share.name}.zip`;
  const totalSize = entries.reduce((sum, e) => sum + e.size, 0);
  // Files open one at a time as the zip reaches them; `current` is the open one,
  // so a cancelled download can close it instead of leaking the descriptor.
  const zipfile = new ZipFile(); let current = null;
  const transfer = { id: randomBytes(9).toString('base64url'), file: zipName, size: totalSize, bytesSent: 0, percent: 0, speed: 0, status: 'active', startedAt: Date.now() };
  manager.addTransfer(share, transfer);
  let settled = false;
  const finish = state => { if (settled) return; settled = true; transfer.status = state; if (state === 'completed') transfer.percent = 100; manager.updateTransfer(share, transfer, true); };
  const abort = () => { finish('cancelled'); current?.destroy(); zipfile.outputStream.unpipe(res); zipfile.outputStream.destroy(); res.destroy(); };
  // A file that turns unreadable mid-zip: abort the connection so the recipient
  // sees a failed download, not a silently truncated zip.
  zipfile.on('error', abort);
  // yazl opens the first file as soon as it is added, so this comes after abort exists.
  try {
    for (const entry of entries) {
      zipfile.addReadStreamLazy(entry.relative, { compress: false, size: entry.size }, cb => { current = fs.createReadStream(entry.absolute); current.on('error', abort); cb(null, current); });
    }
  } catch (error) { finish('cancelled'); throw error; } // don't leave a phantom "active" transfer

  zipfile.end({}, calculatedTotalSize => {
    const headers = { 'content-type': 'application/zip', 'content-disposition': `attachment; filename*=UTF-8''${encodeURIComponent(zipName)}`, 'cache-control': 'no-store' };
    if (calculatedTotalSize >= 0) { headers['content-length'] = calculatedTotalSize; transfer.size = calculatedTotalSize; }
    res.writeHead(200, headers);
    zipfile.outputStream.on('data', chunk => {
      if (settled) return;
      transfer.bytesSent += chunk.length;
      transfer.percent = transfer.size > 0 ? Math.min(99, Math.round((transfer.bytesSent / transfer.size) * 100)) : 0;
      transfer.speed = Math.round(transfer.bytesSent / Math.max(1, (Date.now() - transfer.startedAt) / 1000));
      manager.updateTransfer(share, transfer);
    });
    zipfile.outputStream.on('end', () => finish('completed'));
    zipfile.outputStream.on('error', () => finish('cancelled'));
    res.on('close', () => { if (!settled && transfer.bytesSent < transfer.size) abort(); else finish('completed'); });
    zipfile.outputStream.pipe(res);
  });
}
