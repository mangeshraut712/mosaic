#!/usr/bin/env node
'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const net = require('node:net');
const { spawn } = require('node:child_process');
const { createRequire } = require('node:module');

function options(argv) {
  const opts = { depsRoot: process.env.MOSAIC_404_DEPS_ROOT, output: undefined, mode: 'both' };
  for (let i = 0; i < argv.length; i++) {
    const key = { '--deps-root': 'depsRoot', '--output': 'output', '--mode': 'mode' }[argv[i]];
    if (!key || !argv[i + 1] || argv[i + 1].startsWith('--')) {
      throw new Error('Usage: node run.cjs --deps-root CHECKOUT [--output DIRECTORY] [--mode dev|prod|both]');
    }
    opts[key] = argv[++i];
  }
  if (!opts.depsRoot || !['dev', 'prod', 'both'].includes(opts.mode)) throw new Error('A dependency root and valid mode are required');
  opts.depsRoot = fs.realpathSync(opts.depsRoot);
  opts.output = opts.output ? path.resolve(opts.output) : fs.mkdtempSync(path.join(os.tmpdir(), 'next-404-repro-'));
  // Keep framework-generated files and build state outside the borrowed checkout.
  const relative = path.relative(opts.depsRoot, opts.output);
  if (!relative || (!relative.startsWith('..' + path.sep) && relative !== '..' && !path.isAbsolute(relative))) {
    throw new Error('--output must be outside --deps-root');
  }
  fs.mkdirSync(opts.output, { recursive: true });
  return opts;
}

async function freePort() {
  const server = net.createServer();
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  const port = server.address().port;
  await new Promise((resolve) => server.close(resolve));
  return port;
}

const active = new Set();
function launch(args, cwd, logPath, extraEnv = {}) {
  const fd = fs.openSync(logPath, 'w');
  let child;
  try {
    child = spawn(process.execPath, args, {
      cwd, env: { ...process.env, NEXT_TELEMETRY_DISABLED: '1', ...extraEnv },
      stdio: ['ignore', fd, fd]
    });
  } finally { fs.closeSync(fd); }
  child.spawnError = null;
  child.once('error', (error) => { child.spawnError = error; });
  child.finished = new Promise((resolve) => child.once('close', (code, signal) => resolve({ code, signal })));
  active.add(child);
  child.finished.then(() => active.delete(child));
  return child;
}

async function stop(child) {
  if (child.exitCode !== null || child.signalCode !== null || child.spawnError) return child.finished;
  child.kill('SIGTERM');
  const timer = setTimeout(() => child.kill('SIGKILL'), 5000);
  try { await child.finished; } finally { clearTimeout(timer); }
}

async function waitReady(child, origin) {
  const deadline = Date.now() + 90000;
  while (Date.now() < deadline) {
    if (child.spawnError) throw child.spawnError;
    if (child.exitCode !== null || child.signalCode !== null) throw new Error('Next server exited before readiness; inspect server log');
    try {
      const response = await fetch(origin + '/', { signal: AbortSignal.timeout(1500) });
      if (response.ok) { await response.arrayBuffer(); return; }
      await response.arrayBuffer();
    } catch {}
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error('Next readiness exceeded 90 seconds; inspect server log');
}

async function inspect(browser, origin, route, label, output) {
  const response = await fetch(origin + route, { signal: AbortSignal.timeout(30000) });
  const html = await response.text();
  const htmlFile = label + route.replaceAll('/', '_') + '.html';
  fs.writeFileSync(path.join(output, htmlFile), html);
  const row = {
    label, route, status: response.status, htmlFile,
    // Exact HTML markup, not marker occurrences in scripts/RSC payloads.
    ssr404Element: html.includes('<main id="visible404">VISIBLE_404_MARKER</main>'),
    errorShell: html.includes('__next_error__')
  };
  for (const javaScriptEnabled of [false, true]) {
    const context = await browser.newContext({ javaScriptEnabled });
    try {
      const page = await context.newPage();
      const errors = [];
      page.on('pageerror', (error) => errors.push(String(error)));
      await page.goto(origin + route, { waitUntil: 'networkidle', timeout: 30000 });
      row[javaScriptEnabled ? 'hydrated' : 'noJavaScript'] = {
        bodyText: await page.locator('body').innerText(),
        markerVisible: await page.locator('#visible404').isVisible(), errors
      };
    } finally { await context.close(); }
  }
  return row;
}

async function main() {
  const opts = options(process.argv.slice(2));
  const requireFromDeps = createRequire(path.join(opts.depsRoot, 'package.json'));
  const packageInfo = (name) => requireFromDeps(name + '/package.json');
  const nextRoot = path.dirname(requireFromDeps.resolve('next/package.json'));
  const next = path.join(nextRoot, 'dist/bin/next');
  const { chromium } = requireFromDeps('@playwright/test');
  const versions = {
    node: process.version, next: packageInfo('next').version, react: packageInfo('react').version,
    reactDom: packageInfo('react-dom').version, playwright: packageInfo('@playwright/test').version
  };
  const launchOptions = { headless: true };
  if (process.env.MOSAIC_404_BROWSER_EXECUTABLE) launchOptions.executablePath = process.env.MOSAIC_404_BROWSER_EXECUTABLE;
  const browser = await chromium.launch(launchOptions);
  versions.browser = browser.version();
  const results = [];
  const failures = [];
  const modes = opts.mode === 'both' ? ['dev', 'prod'] : [opts.mode];
  const runDir = fs.mkdtempSync(path.join(opts.output, 'fixtures-'));
  const evidence = { versions, depsRoot: opts.depsRoot, runDir, frameworkFixtureOnly: true, results, failures };
  const save = () => fs.writeFileSync(path.join(opts.output, 'results.json'), JSON.stringify(evidence, null, 2) + '\n');
  save();
  console.log(JSON.stringify({ versions, output: opts.output, runDir }));
  try {
    for (const single of [false, true]) {
      const host = single ? 'single' : 'no-single';
      const fixture = path.join(runDir, host);
      fs.cpSync(path.join(__dirname, 'fixture'), fixture, { recursive: true });
      const singlePage = path.join(fixture, 'single-page.js');
      if (single) fs.copyFileSync(singlePage, path.join(fixture, 'app', '[namespace]', 'page.js'));
      fs.unlinkSync(singlePage);
      fs.writeFileSync(path.join(fixture, 'package.json'), JSON.stringify({ private: true, dependencies: {
        next: versions.next, react: versions.react, 'react-dom': versions.reactDom
      } }, null, 2));
      // Borrow installed dependencies only; no install or checkout mutation.
      fs.symlinkSync(path.join(opts.depsRoot, 'node_modules'), path.join(fixture, 'node_modules'), process.platform === 'win32' ? 'junction' : 'dir');
      for (const mode of modes) {
        if (mode === 'prod') {
          const buildLog = path.join(opts.output, host + '-build.log');
          const build = launch([next, 'build', '--webpack'], fixture, buildLog, { SALT_PROXY: '0' });
          const timer = setTimeout(() => { void stop(build); }, 180000);
          let outcome;
          try { outcome = await build.finished; } finally { clearTimeout(timer); }
          assert.equal(outcome.code, 0, 'Next build failed; see ' + buildLog);
        }
        for (const proxy of [false, true]) {
          const label = [host, proxy ? 'salt' : 'plain', mode].join('-');
          const port = await freePort();
          const origin = 'http://127.0.0.1:' + port;
          const command = mode === 'dev' ? ['dev', '--webpack'] : ['start'];
          const child = launch([next, ...command, '--hostname', '127.0.0.1', '--port', String(port)], fixture,
            path.join(opts.output, label + '.log'), { SALT_PROXY: proxy ? '1' : '0' });
          try {
            await waitReady(child, origin);
            for (const route of ['/docs/exists', '/docs/missing', '/_not-found']) {
              const row = await inspect(browser, origin, route, label, opts.output);
              row.expected404 = route !== '/docs/exists';
              row.expectedSsr404 = row.expected404 && ((route === '/_not-found' || proxy) && (mode === 'prod' || !single));
              results.push(row);
              try {
                assert.equal(row.status, row.expected404 ? 404 : 200, label + route + ': HTTP status');
                assert.equal(row.ssr404Element, row.expectedSsr404, label + route + ': raw SSR element');
                assert.equal(row.noJavaScript.markerVisible, row.expectedSsr404, label + route + ': no-JS visible marker');
                assert.equal(row.hydrated.markerVisible, row.expected404, label + route + ': hydrated marker');
                assert.deepEqual(row.hydrated.errors, [], label + route + ': browser errors');
                if (!row.expected404) {
                  assert.match(row.noJavaScript.bodyText, /EXISTS_MARKER/);
                  assert.match(row.hydrated.bodyText, /EXISTS_MARKER/);
                }
              } catch (error) { failures.push(error.message); }
              save();
              console.log(JSON.stringify({ label, route, status: row.status, ssr404: row.ssr404Element,
                noJavaScript404: row.noJavaScript.markerVisible, hydrated404: row.hydrated.markerVisible }));
            }
          } finally { await stop(child); }
        }
      }
    }
  } finally {
    await Promise.all([...active].map(stop));
    await browser.close();
    save();
  }
  assert.equal(failures.length, 0, failures.join('\n'));
  console.log('PASS: ' + results.length + ' route/control cases matched the documented framework matrix.');
}

for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => {
  Promise.all([...active].map(stop)).finally(() => process.exit(signal === 'SIGINT' ? 130 : 143));
});
main().catch(async (error) => {
  await Promise.all([...active].map(stop));
  console.error(error);
  process.exitCode = 1;
});
