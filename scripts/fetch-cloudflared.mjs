// Downloads the platform cloudflared binaries used to bundle the Electron app so
// recipients never need to install cloudflared themselves. The version is pinned
// and every binary is checked against the SHA-256 Cloudflare publishes in that
// release's notes, so builds are reproducible and a swapped download fails.
// To upgrade: bump VERSION, copy the new hashes from the release notes, and
// keep scripts/build-cloudflared-android.sh on the same version.
//
// Usage: node scripts/fetch-cloudflared.mjs [win32-x64] [darwin-x64] [darwin-arm64] [linux-x64]
// With no arguments, fetches all of them.
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';

const execFileAsync = promisify(execFile);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const RESOURCES_DIR = path.join(__dirname, '..', 'electron', 'resources');
const VERSION = '2026.12.0';
const BASE = `https://github.com/cloudflare/cloudflared/releases/download/${VERSION}`;

// sha256 is of the final binary (for the macOS .tgz files, the extracted one -
// that's what Cloudflare's release notes list).
const TARGETS = {
  'win32-x64': { asset: 'cloudflared-windows-amd64.exe', kind: 'bin', binaryName: 'cloudflared.exe', sha256: 'd0e5ea55d46d0d28e5b55029f5a960b08751594634eb75e43652aeeb0082bcba' },
  'darwin-x64': { asset: 'cloudflared-darwin-amd64.tgz', kind: 'tgz', binaryName: 'cloudflared', sha256: '0a36e20797f48bf8db09baa95a99a5f1293ebdc027b46ad9bc82b3166e0d791b' },
  'darwin-arm64': { asset: 'cloudflared-darwin-arm64.tgz', kind: 'tgz', binaryName: 'cloudflared', sha256: '95b34a85e06aa1d11e3b62fc305fa41078f33db0774f9c6ef5a298f52b1ba9dc' },
  'linux-x64': { asset: 'cloudflared-linux-amd64', kind: 'bin', binaryName: 'cloudflared', sha256: '55a73f40dfac9bee4a3bde83d8e8ff9364ba35816c4921adca949dc4fb9ba3ef' },
};

async function download(url, destFile) {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`Failed to download ${url}: ${response.status}`);
  await fsp.writeFile(destFile, Buffer.from(await response.arrayBuffer()));
}

async function fetchTarget(name) {
  const target = TARGETS[name];
  if (!target) throw new Error(`Unknown target "${name}". Expected one of: ${Object.keys(TARGETS).join(', ')}`);
  const dir = path.join(RESOURCES_DIR, name);
  await fsp.mkdir(dir, { recursive: true });
  const finalPath = path.join(dir, target.binaryName);
  console.log(`Fetching ${target.asset} -> ${finalPath}`);

  if (target.kind === 'bin') {
    // chmod is a harmless no-op on Windows (it only affects the read-only bit
    // there), so one path covers both the .exe and the Unix binaries.
    await download(`${BASE}/${target.asset}`, finalPath);
    await fsp.chmod(finalPath, 0o755);
  } else {
    const tgzPath = path.join(dir, target.asset);
    await download(`${BASE}/${target.asset}`, tgzPath);
    // Run with cwd set and a bare filename, not an absolute path: GNU tar on
    // Windows misreads a "C:\..." argument as a remote-host spec (the colon).
    await execFileAsync('tar', ['-xzf', target.asset], { cwd: dir });
    await fsp.rm(tgzPath);
    await fsp.chmod(finalPath, 0o755);
  }
  const actual = createHash('sha256').update(await fsp.readFile(finalPath)).digest('hex');
  if (actual !== target.sha256) {
    await fsp.rm(finalPath);
    throw new Error(`Checksum mismatch for ${target.asset}: expected ${target.sha256}, got ${actual}`);
  }
  console.log(`  done, checksum ok (${(await fsp.stat(finalPath)).size} bytes)`);
}

const requested = process.argv.slice(2);
const names = requested.length ? requested : Object.keys(TARGETS);
for (const name of names) await fetchTarget(name);
