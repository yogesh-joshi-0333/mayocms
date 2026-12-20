#!/usr/bin/env node
import { spawn, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const startTime = Date.now();
const repoRoot = process.cwd();
const workDir = mkdtempSync(join(tmpdir(), 'mayo-e2e-install-'));
const packDir = join(workDir, 'tarballs');
mkdirSync(packDir, { recursive: true });
let serverChild = null;

function run(cmd, args, cwd) {
  const res = spawnSync(cmd, args, {
    cwd,
    encoding: 'utf8',
    shell: process.platform === 'win32',
  });
  if (res.status !== 0) {
    throw new Error(
      `Command failed: ${cmd} ${args.join(' ')}\nSTDOUT:\n${res.stdout}\nSTDERR:\n${res.stderr}`
    );
  }
  return res.stdout.trim();
}

async function getFreePort() {
  return new Promise((resolvePort, rejectPort) => {
    const srv = createServer();
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      const port = addr && typeof addr === 'object' ? addr.port : 0;
      srv.close((err) => (err ? rejectPort(err) : resolvePort(port)));
    });
  });
}

async function main() {
  try {
    console.log('1/6 Building packages/core...');
    run('npm', ['run', 'build'], repoRoot);

    console.log('2/6 Packing mayocms and create-mayo tarballs...');
    const coreTgzName = run(
      'npm',
      ['--workspace=packages/core', 'pack', '--pack-destination', packDir],
      repoRoot
    )
      .split('\n')
      .pop()
      .trim();
    const createTgzName = run(
      'npm',
      ['--workspace=packages/create-mayo', 'pack', '--pack-destination', packDir],
      repoRoot
    )
      .split('\n')
      .pop()
      .trim();
    const coreTgz = join(packDir, coreTgzName);
    const createTgz = join(packDir, createTgzName);

    const port = await getFreePort();
    const siteUrl = `http://127.0.0.1:${port}`;

    console.log('3/6 Scaffolding site via create-mayo tarball...');
    run(
      'npx',
      [
        '--yes',
        `--package=${createTgz}`,
        'create-mayo',
        'my-site',
        '--yes',
        '--no-install',
        '--no-git',
        '--port',
        String(port),
        '--url',
        siteUrl,
      ],
      workDir
    );

    const siteDir = join(workDir, 'my-site');
    console.log('4/6 Installing mayocms from tarball into temp site...');
    // --prefer-offline: the packages the repository install already fetched come from npm's cache.
    run('npm', ['install', '--prefer-offline', '--no-audit', '--no-fund', coreTgz], siteDir);

    console.log(`5/6 Starting mayo server on ${siteUrl}...`);
    // Run the package's CLI with node directly: `.bin/mayo` is a shell shim (mayo.cmd on Windows).
    const mayoCli = resolve(siteDir, 'node_modules', 'mayocms', 'dist', 'server', 'cli.js');
    let serverStderr = '';
    serverChild = spawn(process.execPath, [mayoCli, 'start'], {
      cwd: siteDir,
      env: {
        ...process.env,
        MAYO_SITE_DIR: siteDir,
        HOST: '127.0.0.1',
        PORT: String(port),
        SITE_URL: siteUrl,
        LOG_LEVEL: 'silent',
      },
      stdio: 'pipe',
    });
    serverChild.stderr?.on('data', (chunk) => {
      serverStderr += String(chunk);
    });

    let healthy = false;
    for (let i = 0; i < 60; i++) {
      try {
        const res = await fetch(`${siteUrl}/api/v1/setup/health`);
        if (res.status === 200) {
          healthy = true;
          break;
        }
      } catch {
        // waiting for startup
      }
      await new Promise((r) => setTimeout(r, 200));
    }
    if (!healthy) {
      throw new Error(`Server failed to become healthy within 12s.\nSTDERR:\n${serverStderr}`);
    }

    console.log('6/6 Installing via /api/v1/setup/install, logging in, and checking GET /admin...');
    // The one-time setup code a real user copies from the console, also written to data/setup-token.
    const setupCode = readFileSync(join(siteDir, 'data', 'setup-token'), 'utf8').trim();
    const installRes = await fetch(`${siteUrl}/api/v1/setup/install`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Mayo-Setup-Token': setupCode },
      body: JSON.stringify({
        siteTitle: 'Mayo E2E Site',
        adminUsername: 'admin',
        adminEmail: 'admin@example.com',
        adminPassword: 'Password123!',
      }),
    });
    if (installRes.status !== 200) {
      throw new Error(`Setup install failed: ${installRes.status} ${await installRes.text()}`);
    }

    const loginRes = await fetch(`${siteUrl}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: 'admin@example.com',
        password: 'Password123!',
      }),
    });
    if (loginRes.status !== 200) {
      throw new Error(`Login failed: ${loginRes.status} ${await loginRes.text()}`);
    }
    const setCookie = loginRes.headers.get('set-cookie') ?? '';
    const cookie = setCookie.split(';')[0];
    if (!cookie) {
      throw new Error('Login did not return a session cookie.');
    }

    const adminRes = await fetch(`${siteUrl}/admin`, {
      headers: { Cookie: cookie },
    });
    if (adminRes.status !== 200) {
      throw new Error(`GET /admin failed: ${adminRes.status}`);
    }

    const homeRes = await fetch(`${siteUrl}/`);
    if (homeRes.status !== 200) {
      throw new Error(`GET / failed: ${homeRes.status}`);
    }

    const healthRes = await fetch(`${siteUrl}/api/v1/health`);
    if (healthRes.status !== 200) {
      throw new Error(`GET /api/v1/health failed: ${healthRes.status}`);
    }

    const elapsedSec = ((Date.now() - startTime) / 1000).toFixed(2);
    console.log(`E2E_INSTALL_OK: GET /admin, /, and /api/v1/health returned 200 in ${elapsedSec}s`);
  } finally {
    if (serverChild) {
      serverChild.kill('SIGTERM');
      await new Promise((resolveExit) => {
        serverChild.once('exit', resolveExit);
        setTimeout(() => {
          if (serverChild && !serverChild.killed) serverChild.kill('SIGKILL');
          resolveExit();
        }, 1500);
      });
    }
    rmSync(workDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
}

main().catch((err) => {
  console.error('E2E_INSTALL_FAILED:', err);
  process.exit(1);
});
