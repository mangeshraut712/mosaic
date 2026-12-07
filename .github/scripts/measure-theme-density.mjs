// Fork-only validation: execute the contribution's documented browser snippet.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import net from 'node:net';
import { createRequire } from 'node:module';
import { spawn, execFileSync } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';

const root = process.cwd();
const site = path.join(root, 'packages/site');
const require = createRequire(path.join(site, 'package.json'));
const artifacts =
  process.env.MOSAIC_MEASURE_ARTIFACT_DIR ?? path.join(root, '.artifacts/theme-density');
await fs.mkdir(artifacts, { recursive: true });
await fs.mkdir(path.join(root, '.tmp'), { recursive: true });
const note = await fs.readFile(path.join(root, 'scripts/measurements/theme-density.md'), 'utf8');
const snippet = note.split("<<'JS'\n")[1]?.split('\nJS\n')[0];
assert.ok(snippet, 'Documented measurement snippet not found');
const script = path.join(root, '.tmp/theme-density-ci.mjs');
await fs.writeFile(script, snippet);
const socket = net.createServer();
await new Promise(resolve => socket.listen(0, '127.0.0.1', resolve));
const port = socket.address().port;
await new Promise(resolve => socket.close(resolve));
const origin = `http://127.0.0.1:${port}`;
const options = { detached: process.platform !== 'win32', stdio: ['ignore', 'pipe', 'pipe'] };
const server = spawn(
  process.execPath,
  [
    require.resolve('next/dist/bin/next'),
    'start',
    '--hostname',
    '127.0.0.1',
    '--port',
    String(port)
  ],
  {
    ...options,
    cwd: site,
    env: {
      ...process.env,
      MOSAIC_MODE: 'snapshot-file',
      MOSAIC_SNAPSHOT_DIR: 'snapshots/latest',
      NEXT_TELEMETRY_DISABLED: '1'
    }
  }
);
let serverLog = '',
  stdout = '',
  stderr = '',
  measurement;
server.stdout.on('data', chunk => (serverLog += chunk));
server.stderr.on('data', chunk => (serverLog += chunk));
async function stop(child) {
  if (!child || child.exitCode !== null) return;
  if (process.platform === 'win32') {
    try {
      execFileSync('taskkill', ['/pid', String(child.pid), '/t', '/f'], { stdio: 'ignore' });
    } catch {}
    return;
  }
  try {
    process.kill(-child.pid, 'SIGTERM');
  } catch {}
  for (let i = 0; child.exitCode === null && i < 20; i++) await delay(100);
  if (child.exitCode === null) {
    try {
      process.kill(-child.pid, 'SIGKILL');
    } catch {}
  }
}
try {
  let ready = false;
  for (let i = 0; i < 100; i++) {
    assert.equal(server.exitCode, null, serverLog);
    try {
      if ((await fetch(`${origin}/mosaic`, { signal: AbortSignal.timeout(1000) })).ok) {
        ready = true;
        break;
      }
    } catch {}
    await delay(200);
  }
  assert.ok(ready, `Production server did not become ready\n${serverLog}`);
  measurement = spawn(process.execPath, [script], {
    ...options,
    cwd: root,
    env: { ...process.env, MOSAIC_MEASURE_URL: origin }
  });
  measurement.stdout.on('data', chunk => (stdout += chunk));
  measurement.stderr.on('data', chunk => (stderr += chunk));
  const code = await new Promise((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error('Browser measurement exceeded 120 seconds')),
      120000
    );
    measurement.once('error', error => {
      clearTimeout(timer);
      reject(error);
    });
    measurement.once('close', result => {
      clearTimeout(timer);
      resolve(result);
    });
  });
  assert.equal(code, 0, stderr);
  const rows = JSON.parse(stdout);
  assert.equal(rows.length, 12);
  for (const engine of ['chromium', 'firefox', 'webkit']) {
    const cases = rows.filter(row => row.engine === engine);
    assert.deepEqual(
      cases.map(row => row.width),
      [375, 768, 1024, 1440]
    );
    for (const row of cases) {
      const expected = row.width < 960 ? 'touch' : 'low';
      const wrong = expected === 'touch' ? 'low' : 'touch';
      const painted = row.frames.filter(
        frame => frame.mainHeight > 0 && /salt-density-(touch|low)/.test(frame.classes)
      );
      assert.ok(painted.length, `${engine}/${row.width} did not record painted content`);
      assert.ok(
        painted.every(
          frame =>
            frame.classes.includes(`salt-density-${expected}`) &&
            !frame.classes.includes(`salt-density-${wrong}`)
        ),
        `${engine}/${row.width} painted a wrong density`
      );
    }
  }
  console.log('All 12 production density cases passed; CLS is recorded only where supported.');
} finally {
  await stop(measurement);
  await stop(server);
  await fs.writeFile(path.join(artifacts, 'measurements.json'), stdout);
  await fs.writeFile(path.join(artifacts, 'browser-stderr.log'), stderr);
  await fs.writeFile(path.join(artifacts, 'server.log'), serverLog);
}
