# @cxl/spec-runner 
	
[![npm version](https://badge.fury.io/js/%40cxl%2Fspec-runner.svg)](https://badge.fury.io/js/%40cxl%2Fspec-runner)

A test runner CLI that supports node and browser testing, baseline updates, coverage control, virtual file server, and custom server integration, with reporting and debugging support.

## Project Details

-   Branch Version: [0.5.15](https://npmjs.com/package/@cxl/spec-runner/v/0.5.15)
-   License: GPL-3.0
-   Documentation: [Link](https://cxlio.github.io/docs/@cxl/spec-runner)
-   Report Issues: [Github](https://github.com/cxlio/open/issues)

## Installation

	npm install @cxl/spec-runner

## Usage

```sh
cxl-spec [entryFile ...] [options]
```

- `entryFile` defaults to `./test.js`
- JSON report defaults to `test-report.json`

## Options

- `--concurrency <n>` Share a positive integer budget across browser tests (default: 5). Use 1 for serial execution.
- `--node` Run specs using the Node.js runner (no browser).
- `--baselinePath <dir>` Directory containing baseline files used for comparisons.
- `--updateBaselines` Overwrite baselines with current outputs.
- `--ignoreCoverage` Skip generating the coverage report.
- `--mjs` Treat spec files as ES modules (ESM) when executing.
- `--inspect` Enable the Node.js inspector for debugging.
- `--disableSecurity` Disable browser web security (e.g., CORS) for the browser runner.
- `--browserUrl <url>` Initial URL to open in the browser runner.
- `--vfsRoot <dir>` Root directory to serve via the virtual file server.
- `--reportPath <path>` Path to write the JSON test report (default: `test-report.json`).
- `--grep <pattern>` Run only tests whose full name matches the pattern. Use a plain string or `/regex/flags`.

## Examples

Run with default entry file:

```sh
cxl-spec
```

Run a specific entry file:

```sh
cxl-spec ./path/to/test.js
```

Update baselines:

```sh
cxl-spec ./test.js --baselinePath ./baselines --updateBaselines
```

Write report to a custom path:

```sh
cxl-spec ./test.js --reportPath ./artifacts/test-report.json
```

Run benchmarks directly:

```sh
cxl-spec ./test-benchmark.js --ignoreCoverage --baselinePath ./spec
```

Benchmark results are written into the JSON report. `--updateBaselines` stores
the current environment in `benchmark.json` without removing baselines recorded
for other environments.

### Feature list

- **Two execution backends**
    - **Node runner**: imports the suite and runs it.
    - **Puppeteer runner**: runs the suite in headless Chromium.

- **Coverage reporting**
    - **Node**: uses the Node inspector `Profiler.startPreciseCoverage()`.
    - **Puppeteer**: uses Chrome DevTools `Profiler.startPreciseCoverage()`.

- **Virtual file server for browser runs**
    - Resolves bare/aliased imports using `resolveImport()` and redirects to the resolved path when needed.
    - Captures served `.js` sources for coverage mapping.

- **Import maps (browser)**
    - If `--importmap` is provided, injects it as `<script type="importmap">...</script>` before importing the suite.

- **Console + page error capture (browser)**
    - Logs browser `console.*` messages (with URL/line) and prints structured values (including `Error` stacks).
    - Collects `pageerror` and `requestfailed` diagnostics and folds them into test results.

- **Visual regression testing (puppeteer)**
    - Compares to baselines in `--baselinePath` byte-for-byte (PNG decoded check).
    - `--updateBaselines` overwrites baselines.

- **Deterministic screenshot environment (browser)**
    - Fixed viewport/window size and device scale factor; disables GPU/infobars/scrollbars; stabilizes font rendering and throttling behavior; optional `--disableSecurity` to disable web security.

- **Debugging**
    - **Node**: `--inspect` opens inspector and waits for debugger attach (and optionally pauses after coverage).
    - **Browser**: runs headless with verbose runtime logging of browser-side errors/console.

- **Basic interaction commands (browser)**
    - Supports `click`, `tap`, `hover`, `type`, `press`, and a `concurrency` capability response.

## Browser concurrency

```sh
cxl-spec ./forms.js ./navigation.js ./dialogs.js --concurrency 4
```

Pass independent suites as separate entry files. The runner opens up to one
page per entry, divides the slots among those pages (2, 1, 1 above), and
reuses available pages for remaining entries. Reports follow entry order.
Ordinary tests, figures and `testElement` share the budget. A single entry
stays on one page: its figure queue still serializes screenshots. Keep tests
that share setup or DOM in one entry. Give figures unique names across
entries; duplicate output paths fail instead of overwriting another capture.

Two local runs of ten independent suites, each typing into a focused input
and capturing a figure with coverage enabled, took:

| Slots | Run 1 | Run 2 |
| --- | ---: | ---: |
| 1 | 2507 ms | 2464 ms |
| 4 | 1124 ms | 1028 ms |
| 5 | 956 ms | 926 ms |

All six runs reported 31 tests, zero failures, identical PNG hashes and
the same coverage totals. More pages consume more memory and may not help
short suites or workloads limited by CPU.
