'use strict';
// Logt zelf in op Grafana/Zabbix, maakt schermafbeeldingen en serveert die aan de tv's.
const fs = require('fs');
const path = require('path');
const http = require('http');
const puppeteer = require('puppeteer-core');

const opt = JSON.parse(fs.readFileSync(process.env.OPTIONS || '/data/options.json', 'utf8'));
const PORT = Number(process.env.PORT || 8099);
const WIDTH = opt.width || 1920, HEIGHT = opt.height || 1080;
const REFRESH = (opt.refresh_seconds || 5) * 1000;
const RELOAD = (opt.reload_minutes || 60) * 60000;
const TV = fs.readFileSync(path.join(__dirname, 'tv.html'));
const sleep = ms => new Promise(r => setTimeout(r, ms));
const log = (...a) => console.log(new Date().toISOString(), ...a);

const screens = (opt.screens || []).map(s => ({
  ...s, seconds: s.seconds || 30, image: null, version: 0, updated: 0, error: 'Wordt geladen', page: null, loaded: 0,
}));
if (!screens.length) { log('Geen schermen ingesteld'); process.exit(1); }

let browser = null;
async function getBrowser() {
  if (browser && browser.connected) return browser;
  const args = ['--no-sandbox', '--disable-dev-shm-usage', '--hide-scrollbars', '--force-color-profile=srgb'];
  browser = await puppeteer.launch({
    executablePath: process.env.CHROMIUM || '/usr/bin/chromium',
    headless: true, args, acceptInsecureCerts: !!opt.ignore_certificate_errors,
    defaultViewport: { width: WIDTH, height: HEIGHT },
  });
  log('Browser gestart');
  return browser;
}

async function prepare(s) {
  const b = await getBrowser();
  if (s.context) await s.context.close().catch(() => {});
  s.context = await b.createBrowserContext();       // sessies van schermen blijven gescheiden
  const page = await s.context.newPage();
  await (await page.createCDPSession()).send('Emulation.setFocusEmulationEnabled', { enabled: true }); // anders pauzeert een dashboard zijn verversing
  page.on('dialog', d => d.dismiss().catch(() => {}));
  if (s.type === 'grafana' && opt.grafana_token) {
    const origin = new URL(s.url).origin;
    await page.setRequestInterception(true);
    page.on('request', r => {
      const same = new URL(r.url()).origin === origin;
      // Naar de SAML-server gestuurd = token niet geaccepteerd. Stoppen, token nooit naar buiten sturen.
      if (!same && r.isNavigationRequest() && r.frame() === page.mainFrame()) {
        s.loginRedirect = true;
        return r.abort().catch(() => {});
      }
      if (!same) return r.continue().catch(() => {});
      r.continue({ headers: { ...r.headers(), authorization: 'Bearer ' + opt.grafana_token } }).catch(() => {});
    });
  }
  return page;
}

const zabbixForm = page => page.$('form input[name="name"], form input#name')
  .then(async n => !!n && !!(await page.$('form input[name="password"]')));

async function zabbixLogin(page, s) {
  await page.goto(new URL('index.php', s.url).href, { waitUntil: 'domcontentloaded', timeout: 45000 });
  if (!(await zabbixForm(page))) return;
  await page.type('form input[name="name"]', opt.zabbix_user || '');
  await page.type('form input[name="password"]', opt.zabbix_password || '');
  await Promise.all([
    page.waitForNavigation({ waitUntil: 'domcontentloaded', timeout: 45000 }),
    page.click('form button[name="enter"], form #enter, form button[type="submit"]'),
  ]);
  if (await zabbixForm(page)) throw Object.assign(new Error('Zabbix-login geweigerd: controleer gebruiker en wachtwoord'), { auth: true });
  log(s.name + ': ingelogd op Zabbix');
}

async function load(s) {
  s.loginRedirect = false;
  s.page = await prepare(s);
  if (s.type === 'zabbix') await zabbixLogin(s.page, s);
  const res = await s.page.goto(s.url, { waitUntil: 'domcontentloaded', timeout: 45000 }).catch(e => {
    if (!s.loginRedirect) throw e;
  });
  await s.page.waitForNetworkIdle({ idleTime: 1000, timeout: 15000 }).catch(() => {});
  if (res && res.status() >= 400) throw new Error('HTTP ' + res.status());
  await verify(s);
  s.loaded = Date.now();
}

async function verify(s) {
  if (s.type === 'grafana' && (s.loginRedirect || /\/login(\/|\?|$)/.test(new URL(s.page.url()).pathname)))
    throw Object.assign(new Error('Grafana vraagt om inloggen: token ontbreekt, is ongeldig of verlopen'), { auth: true });
  if (s.type === 'zabbix' && await zabbixForm(s.page)) throw new Error('Zabbix-sessie verlopen');
}

async function run(s) {
  let fails = 0;
  for (;;) {
    try {
      if (!s.page || s.page.isClosed() || !s.page.browser().connected || Date.now() - s.loaded > RELOAD) await load(s);
      await verify(s);
      s.image = Buffer.from(await s.page.screenshot({ type: 'jpeg', quality: 88 }));
      s.updated = Date.now(); s.version++;
      if (s.error) log(s.name + ': beeld ok');
      s.error = null; fails = 0;
      await sleep(REFRESH);
    } catch (e) {
      s.error = String(e.message).split('\n')[0];
      s.page = null; fails++;
      log(s.name + ': ' + s.error);
      // Bij geweigerde login lang wachten, zodat het Zabbix-account niet geblokkeerd raakt.
      await sleep(e.auth ? 300000 : Math.min(60000, 5000 * fails));
    }
  }
}

const total = screens.reduce((n, s) => n + s.seconds, 0) * 1000;
function current(shift) {                           // klok van de server: alle tv's lopen gelijk
  let t = Date.now() % total, i = 0;
  while (t >= screens[i].seconds * 1000) t -= screens[i++].seconds * 1000;
  return (i + shift) % screens.length;
}

const allowed = (opt.allowed_ips || []).filter(Boolean);
http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x');
  const send = (code, type, body) => { res.writeHead(code, { 'Content-Type': type, 'Cache-Control': 'no-store' }); res.end(body); };
  if (u.pathname === '/health') {
    const ok = !!browser && browser.connected;
    return send(ok ? 200 : 503, 'text/plain', ok ? 'ok' : 'browser niet actief');
  }
  const ip = (req.socket.remoteAddress || '').replace(/^::ffff:/, '');
  if (allowed.length && !allowed.includes(ip)) { log('Geweigerd: ' + ip); return send(403, 'text/plain', 'Geen toegang voor ' + ip); }
  if (u.pathname === '/') return send(200, 'text/html; charset=utf-8', TV);
  if (u.pathname === '/state') {
    const i = current(Math.abs(parseInt(u.searchParams.get('start'), 10)) || 0), s = screens[i];
    return send(200, 'application/json', JSON.stringify({
      index: i, name: s.name, version: s.version, error: s.error,
      age: s.updated ? Math.round((Date.now() - s.updated) / 1000) : null, maxAge: Math.max(30, REFRESH / 1000 * 4),
    }));
  }
  const m = u.pathname.match(/^\/shot\/(\d+)\.jpg$/);
  if (m && screens[m[1]] && screens[m[1]].image) return send(200, 'image/jpeg', screens[m[1]].image);
  send(404, 'text/plain', 'Niet gevonden');
}).listen(PORT, () => log('Luistert op poort ' + PORT));

(async () => {
  while (!browser) await getBrowser().catch(async e => { log('Browser start niet: ' + e.message); await sleep(10000); });
  screens.forEach((s, i) => setTimeout(() => run(s), i * 1000));
})();
for (const sig of ['SIGTERM', 'SIGINT']) process.on(sig, async () => { if (browser) await browser.close().catch(() => {}); process.exit(0); });
