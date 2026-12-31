import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { driverHome } from '../ui-acceptance.mjs';
import { initRun } from '../run-meta.mjs';
import { readJson, writeJson } from '../state-io.mjs';
import { buildReport } from '../build-report.mjs';

for (const protocol of ['http', 'file']) {
test(`Chromium automatically reloads the ${protocol} report and preserves the reader view`, {
  skip: process.env.MMH_REAL_BROWSER !== '1', timeout: 30000,
}, async t => {
  const { chromium } = createRequire(path.join(driverHome(), 'report-test.cjs'))('playwright');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mmh-report-browser-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.writeFileSync(path.join(root, 'spec.md'), 'Export CSV.');
  const { dir, meta } = initRun(root, { spec: 'spec.md' });
  writeJson(path.join(dir, 'TASKS.json'), { tasks: [
    { id: 'T-001', title: 'Exportação CSV', status: 'IN_PROGRESS', version: 0, worktree: 1 },
    { id: 'T-002', title: 'Outra entrega', status: 'OPEN', version: 0, worktree: 2 },
  ] });
  writeJson(path.join(dir, 'report-watch.json'), { run_id: meta.run_id, status: 'running', pid: process.pid, interval_ms: 600000 });
  buildReport(dir);
  const server = http.createServer((req, res) => {
    const name = req.url.startsWith('/report-version.js') ? 'report-version.js' : 'report.html';
    res.setHeader('Cache-Control', 'no-store'); res.setHeader('Content-Type', name.endsWith('.js') ? 'text/javascript' : 'text/html');
    res.end(fs.readFileSync(path.join(dir, name)));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const browser = await chromium.launch({ headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage(), errors = [];
  page.on('pageerror', error => errors.push(error.message));
  const url = protocol === 'file' ? pathToFileURL(path.join(dir, 'report.html')).href
    : `http://127.0.0.1:${server.address().port}`;
  const base = protocol === 'file' ? pathToFileURL(dir).href : url;
  await page.route('**/*', route => route.request().url().startsWith(base) ? route.continue() : route.abort());
  await page.addInitScript(() => {
    const original = window.setInterval;
    window.setInterval = function (fn, ms, ...args) {
      if (ms === 5000) { window.reportRefreshTick = fn; return 0; }
      return original(fn, ms, ...args);
    };
  });
  await page.goto(url);
  // Sem novidade, a página não recarrega.
  await page.evaluate(() => { window.semRecarga = true; window.reportRefreshTick(); });
  await page.waitForTimeout(400);
  assert.equal(await page.evaluate(() => window.semRecarga), true);
  await page.locator('#tab-tasks').click();
  await page.locator('#task-q').fill('Exportação');
  await page.locator('#task-status').selectOption('IN_PROGRESS');
  await page.locator('#task-wt').selectOption('1');
  await page.locator('details.task:not([hidden]) > summary').click();
  const doc = readJson(path.join(dir, 'TASKS.json'));
  doc.tasks[0].notes = 'Novos dados publicados no relatório'; writeJson(path.join(dir, 'TASKS.json'), doc);
  buildReport(dir);
  // Quem está digitando não é interrompido; a novidade espera.
  await page.locator('#task-q').focus();
  await page.evaluate(() => { window.semRecarga = true; window.reportRefreshTick(); });
  await page.waitForFunction(() => /novidades/.test(document.getElementById('report-reload').textContent));
  assert.equal(await page.evaluate(() => window.semRecarga), true);
  await page.evaluate(() => document.activeElement.blur());
  await Promise.all([page.waitForEvent('load'), page.evaluate(() => window.reportRefreshTick())]);
  assert.equal(await page.locator('#tab-tasks').getAttribute('aria-selected'), 'true');
  assert.equal(await page.locator('#task-q').inputValue(), 'Exportação');
  assert.equal(await page.locator('#task-status').inputValue(), 'IN_PROGRESS');
  assert.equal(await page.locator('#task-wt').inputValue(), '1');
  assert.equal(await page.locator('details.task:not([hidden])').getAttribute('open'), '');
  assert.match(await page.locator('details.task:not([hidden])').innerText(), /Novos dados publicados/);
  // Link da primeira tela abre a task certa, mesmo escondida pelo filtro.
  await page.locator('#tab-agora').click();
  await page.locator('#panel-agora a[href="#task-T-002"]').first().click();
  assert.equal(await page.locator('#task-T-002').getAttribute('open'), '');
  assert.equal(await page.locator('#task-T-002').isVisible(), true);
  assert.deepEqual(errors, []);
});
}

test('Chromium keeps focus, opened lists and diagram zoom, and never reloads in a loop', {
  skip: process.env.MMH_REAL_BROWSER !== '1', timeout: 30000,
}, async t => {
  const { chromium } = createRequire(path.join(driverHome(), 'report-test.cjs'))('playwright');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mmh-report-view-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.writeFileSync(path.join(root, 'spec.md'), 'Export CSV.');
  const { dir } = initRun(root, { spec: 'spec.md' });
  const files = Array.from({ length: 12 }, (_, i) => `src/${i}.mjs`);
  const save = (status, title = 'Exportar') => { writeJson(path.join(dir, 'TASKS.json'), { tasks: [{ id: 'T-001', title, status, version: 0, files }, { id: 'T-002', title: 'Outra', status: 'OPEN', version: 0 }] }); buildReport(dir); };
  fs.writeFileSync(path.join(dir, 'flow.mmd'), 'graph TD; A-->B');
  save('IN_PROGRESS');
  const browser = await chromium.launch({ headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage(), errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.route('https://cdn.jsdelivr.net/**', route => route.fulfill({
    contentType: 'text/javascript', headers: { 'access-control-allow-origin': '*' },
    body: 'export default { initialize(){}, render(){ return Promise.resolve({ svg: "<svg width=\\"300\\" height=\\"200\\"></svg>" }); } };',
  }));
  await page.addInitScript(() => {
    const original = window.setInterval;
    window.setInterval = function (fn, ms, ...args) { if (ms === 5000) { window.tick = fn; return 0; } return original(fn, ms, ...args); };
  });
  const url = pathToFileURL(path.join(dir, 'report.html')).href;
  const reloaded = () => Promise.all([page.waitForEvent('load'), page.evaluate(() => window.tick())]);

  // Endereço malformado não derruba o script.
  await page.goto(`${url}#100%`);
  assert.equal(await page.evaluate(() => typeof window.tick), 'function');

  await page.locator('#tab-plano').click();
  await page.locator('.mmd-canvas svg').waitFor();
  await page.locator('[data-zoom="in"]').click();
  const zoom = () => page.locator('.mmd-canvas').evaluate(el => el.style.transform);
  const zoomed = await zoom();
  assert.match(zoomed, /scale\(1\.25\)/);
  await page.locator('#tab-tasks').click();
  await page.locator('#task-status').selectOption('IN_PROGRESS');
  await page.locator('#task-T-001 > summary').click();
  await page.locator('#task-T-001-files > summary').click();
  await page.locator('#task-T-001-files > summary').focus();
  save('IN_PROGRESS', 'Exportar CSV');
  await reloaded();
  assert.equal(await page.locator('#task-T-001-files').getAttribute('open'), '');
  assert.equal(await page.evaluate(() => document.activeElement.parentElement.id), 'task-T-001-files');
  // Duas recargas depois, sem reabrir o plano no meio, o zoom continua lá.
  save('IN_PROGRESS', 'Exportar CSV agora');
  await reloaded();
  await page.locator('#tab-plano').click();
  await page.locator('.mmd-canvas svg').waitFor();
  assert.equal(await zoom(), zoomed);

  // O filtro sobrevive quando a situação fica vazia.
  await page.locator('#tab-tasks').click();
  save('DONE');
  await reloaded();
  assert.equal(await page.locator('#task-status').inputValue(), 'IN_PROGRESS');
  assert.equal(await page.locator('#task-none').isVisible(), true);

  // Versão anunciada que nunca chega ao HTML: recarrega uma vez, não para sempre.
  fs.writeFileSync(path.join(dir, 'report-version.js'), 'window.mmhReportVersion&&window.mmhReportVersion("2030-01-01T00:00:00.000Z");\n');
  await reloaded();
  await page.evaluate(() => { window.mesma = true; window.tick(); });
  await page.waitForTimeout(400);
  assert.equal(await page.evaluate(() => window.mesma), true);

  // Em tela estreita, as doze etapas continuam com nome para o leitor de tela, e a atual aparece.
  await page.setViewportSize({ width: 390, height: 800 });
  assert.equal(await page.locator('.step-name').evaluateAll(list => list.filter(el => getComputedStyle(el).display !== 'none').length), 12);
  assert.ok(await page.locator('.step.current .step-name').evaluate(el => el.getBoundingClientRect().width) > 20);
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  assert.deepEqual(errors, []);
});
