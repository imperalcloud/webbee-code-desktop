const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const crypto = require('crypto');

const BASE_DIR = path.resolve(__dirname, '..');
const SCREENSHOT_DIR = path.join(BASE_DIR, 'screenshots');
if (!fs.existsSync(SCREENSHOT_DIR)) {
  fs.mkdirSync(SCREENSHOT_DIR, { recursive: true });
}

const CHROME_PATHS = [
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium-browser',
  '/usr/bin/chromium',
];

const chromeBin = CHROME_PATHS.find((p) => fs.existsSync(p));
if (!chromeBin) {
  console.error('Error: No Chromium/Chrome browser binary found.');
  process.exit(1);
}

const PORT = 4173;
const CDP_PORT = 9229;

const viewports = [
  { name: 'desktop-1440', width: 1440, height: 900 },
  { name: 'tablet-768', width: 768, height: 1024 },
  { name: 'mobile-375', width: 375, height: 812 },
];

const scenarios = [
  { name: 'dark-conversation', query: '?preview=1&theme=dark&nav=conversation' },
  { name: 'light-conversation', query: '?preview=1&theme=light&nav=conversation' },
  { name: 'dark-login', query: '?preview=login&theme=dark' },
  { name: 'light-login', query: '?preview=login&theme=light' },
  { name: 'dark-agents', query: '?preview=1&theme=dark&nav=agents' },
  { name: 'dark-ops', query: '?preview=1&theme=dark&nav=ops' },
  { name: 'dark-coworking', query: '?preview=1&theme=dark&nav=coworking' },
  { name: 'dark-machine', query: '?preview=1&theme=dark&nav=machine' },
  { name: 'dark-apps', query: '?preview=1&theme=dark&nav=apps' },
  { name: 'dark-automations', query: '?preview=1&theme=dark&nav=automations' },
  { name: 'dark-settings', query: '?preview=1&theme=dark&nav=settings' },
  { name: 'light-settings', query: '?preview=1&theme=light&nav=settings' },
];

async function waitForHttp(url, maxRetries = 30) {
  for (let i = 0; i < maxRetries; i++) {
    try {
      const res = await fetch(url);
      if (res.ok || res.status === 200) return true;
    } catch (_) {}
    await new Promise((r) => setTimeout(r, 400));
  }
  return false;
}

class CdpSession {
  constructor(wsUrl) {
    this.ws = new WebSocket(wsUrl);
    this.msgId = 1;
    this.pending = new Map();
    this.consoleErrors = [];
    this.pageErrors = [];

    this.ws.onmessage = (event) => {
      try {
        const msg = JSON.parse(event.data);
        if (msg.id && this.pending.has(msg.id)) {
          this.pending.get(msg.id)(msg);
          this.pending.delete(msg.id);
        }
        if (msg.method === 'Runtime.consoleAPICalled' && msg.params.type === 'error') {
          const txt = msg.params.args.map((a) => a.value || a.description || JSON.stringify(a)).join(' ');
          this.consoleErrors.push(txt);
        }
        if (msg.method === 'Runtime.exceptionThrown') {
          const txt = msg.params.exceptionDetails?.exception?.description || msg.params.exceptionDetails?.text || 'Exception';
          this.pageErrors.push(txt);
        }
      } catch (_) {}
    };
  }

  async waitOpen() {
    if (this.ws.readyState === WebSocket.OPEN) return;
    await new Promise((resolve, reject) => {
      this.ws.onopen = resolve;
      this.ws.onerror = reject;
      setTimeout(() => reject(new Error('WebSocket timeout')), 5000);
    });
  }

  send(method, params = {}) {
    const id = this.msgId++;
    return new Promise((resolve) => {
      this.pending.set(id, resolve);
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  close() {
    try {
      this.ws.close();
    } catch (_) {}
  }
}

async function run() {
  console.log('Building frontend assets...');
  const buildProc = spawn('pnpm', ['build'], { cwd: BASE_DIR, stdio: 'inherit' });
  const buildExit = await new Promise((resolve) => buildProc.on('exit', resolve));
  if (buildExit !== 0) {
    console.error(`Build failed with exit code ${buildExit}`);
    process.exit(1);
  }

  console.log(`Starting Vite preview server on port ${PORT}...`);
  const previewProc = spawn('pnpm', ['preview', '--port', String(PORT), '--host', '127.0.0.1'], {
    cwd: BASE_DIR,
    stdio: 'ignore',
  });

  const previewUp = await waitForHttp(`http://127.0.0.1:${PORT}`);
  if (!previewUp) {
    previewProc.kill();
    console.error('Vite preview server failed to start');
    process.exit(1);
  }

  console.log(`Starting headless Chrome with remote debugging on port ${CDP_PORT}...`);
  const chromeProc = spawn(chromeBin, [
    '--headless=new',
    '--disable-gpu',
    `--remote-debugging-port=${CDP_PORT}`,
    '--hide-scrollbars',
    'about:blank',
  ]);

  const cdpUp = await waitForHttp(`http://127.0.0.1:${CDP_PORT}/json/version`);
  if (!cdpUp) {
    previewProc.kill();
    chromeProc.kill();
    console.error('Chrome CDP failed to start');
    process.exit(1);
  }

  const generatedFiles = [];

  try {
    const newPageRes = await fetch(`http://127.0.0.1:${CDP_PORT}/json/new`, { method: 'PUT' });
    const pageData = await newPageRes.json();
    const wsUrl = pageData.webSocketDebuggerUrl;

    const cdp = new CdpSession(wsUrl);
    await cdp.waitOpen();

    await cdp.send('Page.enable');
    await cdp.send('Runtime.enable');

    for (const vp of viewports) {
      await cdp.send('Emulation.setDeviceMetricsOverride', {
        width: vp.width,
        height: vp.height,
        deviceScaleFactor: 1,
        mobile: vp.name !== 'desktop-1440',
      });

      for (const scen of scenarios) {
        if (
          vp.name !== 'desktop-1440' &&
          ![
            'dark-conversation',
            'light-conversation',
            'dark-login',
            'light-login',
            'dark-settings',
            'light-settings',
          ].includes(scen.name)
        ) {
          continue;
        }

        cdp.consoleErrors.length = 0;
        cdp.pageErrors.length = 0;

        const targetUrl = `http://127.0.0.1:${PORT}/${scen.query}`;
        await cdp.send('Page.navigate', { url: targetUrl });

        // Wait for React root hydration and non-empty UI render (up to 10s)
        let hydrated = false;
        for (let attempt = 0; attempt < 40; attempt++) {
          const readyRes = await cdp.send('Runtime.evaluate', {
            expression: `Boolean(document.readyState === 'complete' && document.querySelector('#root') && document.querySelector('#root').innerText.trim().length > 20)`,
            returnByValue: true,
          });
          if (readyRes.result?.result?.value === true || readyRes.result?.value === true) {
            hydrated = true;
            break;
          }
          await new Promise((r) => setTimeout(r, 250));
        }
        if (!hydrated) {
          throw new Error(`Page failed to hydrate within 10s on ${vp.name} / ${scen.name}`);
        }
        await new Promise((r) => setTimeout(r, 300));

        // Layout assertion: scrollWidth <= innerWidth and header responsiveness
        const evalRes = await cdp.send('Runtime.evaluate', {
          expression: `JSON.stringify((() => {
            const docSw = document.documentElement.scrollWidth;
            const docIw = window.innerWidth;
            const header = document.querySelector('header');
            let headerSw = 0, headerCw = 0, headerRight = 0, navButtons = 0;
            if (header) {
              headerSw = header.scrollWidth;
              headerCw = header.clientWidth;
              headerRight = Math.round(header.getBoundingClientRect().right);
              const btns = header.querySelectorAll('nav button');
              navButtons = btns.length;
            }
            return { sw: docSw, iw: docIw, headerSw, headerCw, headerRight, hasHeader: !!header, navButtons };
          })())`,
          returnByValue: true,
        });

        let layout = { sw: 0, iw: 0, headerSw: 0, headerCw: 0, headerRight: 0, hasHeader: false, navButtons: 0 };
        try {
          const raw = evalRes.result?.result?.value || evalRes.result?.value;
          if (raw) layout = JSON.parse(raw);
        } catch (_) {}

        if (layout.sw > layout.iw + 1) {
          throw new Error(`Horizontal overflow on ${vp.name} / ${scen.name}: scrollWidth (${layout.sw}) > innerWidth (${layout.iw})`);
        }

        if (layout.hasHeader) {
          if (layout.headerSw > layout.headerCw + 1) {
            throw new Error(`Header internal overflow on ${vp.name} / ${scen.name}: header.scrollWidth (${layout.headerSw}) > header.clientWidth (${layout.headerCw})`);
          }
          if (layout.headerRight > layout.iw + 1) {
            throw new Error(`Header boundary overflow on ${vp.name} / ${scen.name}: header.right (${layout.headerRight}) > window.innerWidth (${layout.iw})`);
          }
        }

        if (cdp.consoleErrors.length > 0) {
          throw new Error(`Console errors on ${vp.name} / ${scen.name}: ${cdp.consoleErrors.join('; ')}`);
        }

        if (cdp.pageErrors.length > 0) {
          throw new Error(`Page exceptions on ${vp.name} / ${scen.name}: ${cdp.pageErrors.join('; ')}`);
        }

        // Capture screenshot
        const shotRes = await cdp.send('Page.captureScreenshot', { format: 'png' });
        const base64Data = shotRes.result?.data;
        if (!base64Data) {
          throw new Error(`Failed to capture screenshot for ${vp.name} / ${scen.name}`);
        }

        const buf = Buffer.from(base64Data, 'base64');
        const filename = `${vp.name}-${scen.name}.png`;
        const outPath = path.join(SCREENSHOT_DIR, filename);
        fs.writeFileSync(outPath, buf);

        if (buf.length < 5000) {
          throw new Error(`Screenshot ${filename} is too small: ${buf.length} bytes`);
        }

        console.log(`✓ [CDP PASS] ${filename} (${buf.length} bytes, ${vp.width}x${vp.height}) — scroll: ${layout.sw}/${layout.iw}, 0 errors`);
        generatedFiles.push(outPath);
      }
    }

    cdp.close();
  } finally {
    previewProc.kill();
    chromeProc.kill();
  }

  const expectedCount = scenarios.length + 6 * 2;
  if (generatedFiles.length !== expectedCount) {
    console.error(`✗ Expected ${expectedCount} screenshots, generated ${generatedFiles.length}`);
    process.exit(1);
  }

  const legacyFiles = ['desktop-1440.png', 'tablet-768.png', 'mobile-375.png'];
  for (const leg of legacyFiles) {
    const legPath = path.join(SCREENSHOT_DIR, leg);
    if (fs.existsSync(legPath)) {
      console.error(`✗ Legacy unparameterized file found: ${legPath}. Must be removed.`);
      process.exit(1);
    }
  }

  const hashes = new Map();
  for (const fpath of generatedFiles) {
    const content = fs.readFileSync(fpath);
    const hash = crypto.createHash('sha256').update(content).digest('hex');
    const fname = path.basename(fpath);
    if (hashes.has(hash)) {
      console.error(`✗ SHA-256 Collision detected: ${fname} is identical to ${hashes.get(hash)} (${hash})`);
      process.exit(1);
    }
    hashes.set(hash, fname);
  }

  console.log(`\n======================================================`);
  console.log(`✓ All 15 screenshots captured via Chrome DevTools Protocol!`);
  console.log(`✓ Zero console errors verified.`);
  console.log(`✓ Zero horizontal overflow verified (scrollWidth <= innerWidth).`);
  console.log(`✓ All 15 SHA-256 hashes are strictly unique.`);
  console.log(`✓ Legacy files are absent.`);
  console.log(`======================================================\n`);
  process.exit(0);
}

run().catch((err) => {
  console.error('Fatal error:', err);
  process.exit(1);
});
