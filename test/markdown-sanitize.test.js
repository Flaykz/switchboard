// The Markdown previews in a real Chromium DOM: this file is both the test and,
// when Electron runs it, the hidden page host. The application is not started.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const publicDir = path.join(__dirname, '..', 'public');

if (process.versions.electron) runInElectron();
else defineTests();

function runInElectron() {
  const { app, BrowserWindow } = require('electron');
  const dir = process.env.SB_MARKDOWN_TEST_DIR;
  app.setPath('userData', path.join(dir, 'user-data'));
  app.disableHardwareAcceleration();
  app.whenReady().then(async () => {
    const win = new BrowserWindow({ show: false, webPreferences: { contextIsolation: true, nodeIntegration: false, backgroundThrottling: false } });
    await win.loadFile(path.join(dir, 'index.html'));
    const result = await win.webContents.executeJavaScript(`(${pageChecks})()`);
    fs.writeFileSync(path.join(dir, 'result.json'), JSON.stringify(result));
    app.exit(0);
  }).catch(err => { console.error(err); app.exit(1); });
}

// Runs in the page. Every payload sets window.fired when it executes.
async function pageChecks() {
  const attacks = {
    imgOnerror: 'Hi <img src="missing.png" onerror="window.fired = true">',
    script: '<script>window.fired = true</script>\n\ntext',
    javascriptLink: '[click](javascript:window.fired=true)',
    encodedLink: '[click](java&#115;cript:window.fired=true) <a href=" &#1;javascript:window.fired=true">x</a>',
    svg: '<svg><animate onbegin="window.fired = true" attributeName="x" dur="1s"/><script>window.fired = true</script><a xlink:href="javascript:window.fired=true"><text>x</text></a></svg>',
    unspacedImg: '<div><img/src="missing.png"/onerror="window.fired=true"></div>',
    iframe: '<iframe srcdoc="<script>parent.fired = true</script>"></iframe>',
    details: '<details open ontoggle="window.fired = true"><summary>x</summary></details>',
    overlay: '<style>* { display: none }</style><div style="position:fixed;inset:0">x</div><form action="/submit"><button>go</button></form>',
    classes: '<div class="add-project-overlay">x</div><p class="new-session-overlay language-js">y</p>',
    share: '![x](//host.invalid/share/x.png) <img src="\\\\host.invalid\\share\\y.png"> ![z](file://host.invalid/z.png)',
  };
  const legit = [
    '# Title', '', '| a | b |', '|:--|--:|', '| 1 | 2 |', '', '- [x] done', '- [ ] open', '',
    '[site](https://example.com/a?b=1&c=2) [rel](docs/x.md) [mail](mailto:a@example.com)', '',
    '![pic](images/x.png) ![data](data:image/gif;base64,R0lGODlhAQABAAAAACw=)', '',
    '```html', '<img src=x onerror=alert(1)>', '```', '', 'Some `inline <b>` and **bold**<br>next', '',
    '<details><summary>More</summary>body</details>',
  ].join('\n');

  const settle = () => new Promise(resolve => setTimeout(resolve, 60));
  const inspect = async (el) => {
    await settle();
    // Only the dangerous ones: the others would open a browser or a mail client.
    for (const link of el.querySelectorAll('a')) if (link.protocol === 'javascript:') link.click();
    await settle();
    const fired = !!window.fired;
    delete window.fired;
    const all = [...el.querySelectorAll('*')];
    return {
      fired,
      html: el.innerHTML,
      tags: [...new Set(all.map(node => node.localName))],
      classes: all.flatMap(node => [...node.classList]),
      handlers: all.some(node => [...node.attributes].some(attr => /^on|^style$/.test(attr.name))),
      urls: all.flatMap(node => ['src', 'href'].map(name => node.getAttribute(name))).filter(value => value !== null),
    };
  };
  const mount = () => document.body.appendChild(document.createElement('div'));

  const surfaces = {
    // The unfiltered rendering, to prove the payloads do fire here.
    raw: async (text) => { const el = mount(); el.innerHTML = window.marked.parse(text); return el; },
    toolbar: async (text) => {
      const previewEl = mount();
      toggleMarkdownPreview({
        editorEl: mount(), previewEl, toggleBtn: document.createElement('button'), isPreview: false,
        editorView: { state: { doc: { toString: () => text } } },
      });
      return previewEl;
    },
    panel: async (text) => {
      const panel = new window.ViewerPanel(mount(), {});
      panel.open('Plan', '/repo/plan.md', text);
      if (!panel.previewMode) panel._togglePreview();
      return panel.previewEl;
    },
    transcript: async (text) => { const el = mount(); el.innerHTML = renderJsonlText(text); return el; },
  };

  let hooks = 0;
  const addHook = window.DOMPurify.addHook;
  window.DOMPurify.addHook = (...args) => { hooks++; return addHook(...args); };
  const out = { attacks: {}, legit: {}, unfiltered: {} };
  for (const [surface, render] of Object.entries(surfaces)) {
    out.attacks[surface] = {};
    for (const [name, text] of Object.entries(attacks)) {
      // Unfiltered, this one would really look the network share up.
      if (surface === 'raw' && name === 'share') continue;
      out.attacks[surface][name] = await inspect(await render(text));
    }
    const el = await render(legit);
    out.legit[surface] = {
      ...(await inspect(el)),
      code: el.querySelector('pre code')?.textContent,
      codeClass: el.querySelector('pre code')?.className,
      boxes: [...el.querySelectorAll('input[type=checkbox]')].map(box => [box.checked, box.disabled]),
      align: el.querySelector('td:last-child')?.getAttribute('align'),
    };
  }
  for (const missing of ['DOMPurify', 'marked']) {
    const saved = window[missing];
    window[missing] = undefined;
    for (const surface of ['toolbar', 'panel', 'transcript']) {
      out.unfiltered[`${missing}/${surface}`] = { ...(await inspect(await surfaces[surface](attacks.imgOnerror))) };
    }
    window[missing] = saved;
  }
  out.hooks = hooks;
  return out;
}

function defineTests() {
  const test = require('node:test');
  const assert = require('node:assert/strict');
  const { spawnSync } = require('node:child_process');

  test('Markdown previews keep legitimate content and never run what a file contains', t => {
    let electron;
    try { electron = require('electron'); } catch { return t.skip('Electron is not installed'); }
    if (process.platform === 'linux' && !process.env.DISPLAY && !process.env.WAYLAND_DISPLAY) return t.skip('no display');

    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-markdown-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));
    // The bundles are not in git: build the same entry the app loads.
    require('esbuild').buildSync({
      entryPoints: [path.join(publicDir, 'codemirror-setup.js')],
      bundle: true, format: 'iife', platform: 'browser', outfile: path.join(dir, 'codemirror-bundle.js'),
    });
    for (const file of ['viewer-toolbar.js', 'viewer-panel.js', 'session-config.js', 'utils.js', 'jsonl-viewer.js']) {
      fs.copyFileSync(path.join(publicDir, file), path.join(dir, file));
    }
    fs.writeFileSync(path.join(dir, 'index.html'), `<!DOCTYPE html><meta charset="utf-8"><body>
      <script>window.api = {
        watchFile: async () => {}, unwatchFile: async () => {}, onFileChanged() {}
      };</script>
      ${['codemirror-bundle', 'viewer-toolbar', 'viewer-panel', 'session-config', 'utils', 'jsonl-viewer'].map(name => `<script src="${name}.js"></script>`).join('\n')}`);

    const env = { ...process.env, SB_MARKDOWN_TEST_DIR: dir };
    delete env.ELECTRON_RUN_AS_NODE;
    const run = spawnSync(electron, [__filename], { env, encoding: 'utf8', timeout: 90000 });
    assert.equal(run.status, 0, `${run.error || ''}${run.stderr}`);
    const result = JSON.parse(fs.readFileSync(path.join(dir, 'result.json'), 'utf8'));

    for (const name of ['imgOnerror', 'javascriptLink', 'encodedLink', 'svg', 'unspacedImg', 'iframe', 'details']) {
      assert.equal(result.attacks.raw[name].fired, true, `control: ${name} fires without the filter`);
    }
    assert.deepEqual(result.attacks.raw.classes.classes, ['add-project-overlay', 'new-session-overlay', 'language-js']);
    assert.equal(result.hooks, 1, 'the class filter is registered once');
    for (const surface of ['toolbar', 'panel', 'transcript']) {
      // The transcript escapes raw HTML before rendering it.
      assert.deepEqual(result.attacks[surface].classes.classes, surface === 'transcript' ? [] : ['language-js'], surface);
      for (const [name, seen] of Object.entries(result.attacks[surface])) {
        const where = `${surface}/${name}: ${seen.html}`;
        assert.equal(seen.fired, false, where);
        assert.equal(seen.handlers, false, where);
        assert.deepEqual(seen.tags.filter(tag => ['script', 'svg', 'iframe', 'style', 'form'].includes(tag)), [], where);
        assert.deepEqual(seen.urls.filter(url => url !== 'missing.png'), [], where);
      }
      const page = result.legit[surface];
      for (const tag of ['h1', 'table', 'th', 'td', 'ul', 'li', 'input', 'a', 'img', 'pre', 'code', 'strong']) {
        assert.ok(page.tags.includes(tag), `${surface} keeps <${tag}>`);
      }
      assert.deepEqual(page.boxes, [[true, true], [false, true]]);
      assert.equal(page.align, 'right');
      assert.deepEqual(page.urls, [
        'https://example.com/a?b=1&c=2', 'docs/x.md', 'mailto:a@example.com',
        'images/x.png', 'data:image/gif;base64,R0lGODlhAQABAAAAACw=',
      ]);
    }
    // Filtering changes nothing at all in a legitimate document.
    assert.equal(result.legit.toolbar.html, result.legit.raw.html);
    assert.equal(result.legit.panel.html, result.legit.raw.html);
    assert.equal(result.legit.panel.codeClass, 'language-html');
    assert.equal(result.legit.panel.code, '<img src=x onerror=alert(1)>\n');

    for (const [name, seen] of Object.entries(result.unfiltered)) {
      assert.equal(seen.fired, false, name);
      assert.ok(!seen.tags.includes('img'), `${name} falls back to text: ${seen.html}`);
      assert.match(seen.html, /&lt;img/);
    }
  });
}
