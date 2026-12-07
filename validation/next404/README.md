# Next matched-route 404 reproduction

This dependency-free runner creates two small, original App Router fixtures outside a borrowed checkout. It compares a matched page calling `notFound()` with the missing-content rewrite used by Salt. It is a **framework routing reproduction**, not a test of Mosaic or Salt content resolution and not a reusable proxy implementation.

Read the installed Next guides before changing the fixtures, in particular `next/dist/docs/01-app/03-api-reference/03-file-conventions/{not-found,proxy}.md` and `04-functions/not-found.md`.

## Run

Use Node 24 and a dependency root with `next`, `react`, `react-dom`, and `@playwright/test` already installed. The runner resolves those packages from that root; it installs nothing and does not edit the checkout. Framework build state and generated agent files stay in temporary fixture directories.

```sh
node portable/run.cjs --deps-root "$DEPS_ROOT"
```

Alternatively set `MOSAIC_404_DEPS_ROOT`. Optional arguments:

```sh
node portable/run.cjs --deps-root "$DEPS_ROOT" --output "$RUNNER_TEMP/next-404-results" --mode both
```

`--mode` accepts `dev`, `prod`, or `both` (default). Output must be outside the dependency checkout. Without `--output`, the runner creates a directory in the operating system's temporary directory. It retains artifacts for inspection and prints their path. Each invocation creates fresh fixture directories.

Use Playwright's normal browser installation for cloud validation. For example, after the repository's locked dependency install:

```sh
node "$DEPS_ROOT/node_modules/playwright/cli.js" install --with-deps chromium
node portable/run.cjs --deps-root "$DEPS_ROOT" --output "$RUNNER_TEMP/next-404-results"
```

`MOSAIC_404_BROWSER_EXECUTABLE` is an optional local-only executable override for cache mismatches. It has no default path. Do not set it in cloud validation; use the browser revision installed by the locked Playwright package.

## What is exercised

Both hosts have a root layout, root `not-found`, home page, and `[namespace]/[...route]` page. The second also has `[namespace]/page`, matching Mosaic's route shape. A synthetic content decision treats `/docs/exists` as present and `/docs/missing` as missing. The latter calls `notFound()` after an awaited delay.

Proxy mode switches only the missing path to `NextResponse.rewrite(new URL('/_not-found', request.url), { status: 404 })`. Plain mode delegates to the page. The original Salt proxy was inspected at [commit 4f5faa38](https://github.com/jpmorganchase/salt-ds/blob/4f5faa38f8c326d3459cbeb19b1b7d64a870fd22/site/src/proxy.ts); its resolver, inventory optimization, legacy routes and Markdown handling are deliberately outside these fixtures.

For every host/proxy/mode combination the runner checks `/docs/exists`, `/docs/missing`, and `/_not-found` directly. It records:

- HTTP status and complete raw response HTML;
- an exact server-rendered `<main id="visible404">` element, not marker occurrences in scripts or RSC strings;
- visible body text and marker visibility in a JavaScript-disabled browser;
- marker visibility, body text, and page errors after hydration.

Existing-page controls must return 200 and visible content with and without JavaScript. All missing routes must return 404 and render the marker after hydration. Browser contexts and servers are closed in `finally`; server shutdown escalates to SIGKILL after five seconds. SIGINT/SIGTERM also stop managed servers. Builds use a three-minute limit; readiness is bounded to 90 seconds.

## Observed and asserted matrix

Observed locally with Node 24.22.0, Next 16.4.6, React/React DOM 19.3.1, Playwright 1.65.0. The local optional executable override used preinstalled Chromium 159.0.8154.6 because Playwright's expected browser revision was absent. The runner reports its actual dependency and browser versions in `results.json`.

| Host | Plain missing page: dev | Salt rewrite: dev | Plain missing page: production | Salt rewrite: production |
| --- | --- | --- | --- | --- |
| Catch-all only | 404, no visible SSR body | 404, visible SSR marker | 404, no visible SSR body | 404, visible SSR marker |
| Catch-all and single segment | 404, no visible SSR body | 404, no visible SSR body | 404, no visible SSR body | 404, visible SSR marker |

Direct `/_not-found` has visible server HTML except in the single-segment development host. Hydrated missing pages show the marker in every case. The production route inventories include a static internal `/_not-found` route. The runner asserts this observed matrix; a framework behavior change should fail the fixture and trigger inspection rather than silently rewriting the expected results.

This establishes that Salt's development caveat is observable when the host has a single-segment page. It does **not** establish a universal proxy contract. It does not exercise actual Mosaic resolution, HEAD requests, client-side link navigation, Turbopack, static export, authentication, or deployed infrastructure. No paid API, external content service, or native-app automation is involved.

## Artifacts and exit behavior

`results.json` contains versions, expectations, measured results, browser errors and assertion failures. Raw HTML and server/build logs are adjacent. The generated fixtures are retained under `fixtures-*`. All 24 route/control cases must match for the default run to print `PASS` and exit zero; mismatches, startup/build/browser failures exit nonzero. The caller may archive this output directory as a validation artifact, separate from the source checkout.
