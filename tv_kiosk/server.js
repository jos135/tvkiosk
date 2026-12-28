'use strict';
// Logt zelf in op Grafana/Zabbix, maakt schermafbeeldingen en serveert die aan de tv's.
const fs = require('fs');
const path = require('path');
const http = require('http');
const crypto = require('crypto');
const puppeteer = require('puppeteer-core');

const opt = JSON.parse(fs.readFileSync(process.env.OPTIONS || '/data/options.json', 'utf8'));
const PORT = Number(process.env.PORT || 8099);
const WIDTH = opt.width || 1920, HEIGHT = opt.height || 1040;
const REFRESH = (opt.refresh_seconds || 5) * 1000;
const RELOAD = (opt.reload_minutes || 60) * 60000;
const TV = fs.readFileSync(path.join(__dirname, 'tv.html'));
// Nieuwste versie, ook als er nog een oud pakket naast staat.
const IPK_NAME = fs.readdirSync(__dirname).filter(f => /^org\.tvkiosk\.app_.*\.ipk$/.test(f))
  .sort((a, b) => a.localeCompare(b, 'en', { numeric: true })).pop();
const IPK = fs.readFileSync(path.join(__dirname, IPK_NAME));
const ICON = fs.readFileSync(path.join(__dirname, 'icon.png'));
// Repository voor Homebrew Channel op de tv: alleen de LG-app.
function homebrew(host) {
  const base = 'http://' + host, id = 'org.tvkiosk.app', title = 'TV Kiosk', iconUri = base + '/icon.png';
  const text = 'Toont Grafana en Zabbix afwisselend op de tv';
  const manifest = {
    id, version: IPK_NAME.split('_')[1], type: 'web', title, appDescription: text, iconUri, sourceUrl: base + '/',
    rootRequired: false, ipkUrl: base + '/' + IPK_NAME, ipkSize: IPK.length,
    ipkHash: { sha256: crypto.createHash('sha256').update(IPK).digest('hex') },
  };
  return {
    paging: { page: 1, count: 1, maxPage: 1, itemsTotal: 1 },
    packages: [{ id, title, iconUri, manifestUrl: base + '/manifest.json', shortDescription: text, manifest }],
  };
}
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
  // Zoom: pagina smaller opmaken en met meer pixels tekenen, zodat tekst groter en scherp is.
  const zoom = (s.zoom || (s.type === 'zabbix' ? 140 : 100)) / 100;
  await page.setViewport({ width: Math.round(WIDTH / zoom), height: Math.round(HEIGHT / zoom), deviceScaleFactor: zoom });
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

// Cookiemelding weigeren. Alleen knoppen in een blok dat over cookies gaat; blijft het staan, dan verbergen.
function declineCookies() {
  const labels = /^(decline|decline all|reject|reject all|weigeren|alles weigeren|only necessary|necessary only|alleen noodzakelijke?( cookies)?|(decline|reject)( all)? cookies|cookies weigeren)$/i;
  const found = [];
  const walk = root => {
    for (const b of root.querySelectorAll('button,[role="button"],a')) found.push(b);
    for (const e of root.querySelectorAll('*')) if (e.shadowRoot) walk(e.shadowRoot);
  };
  walk(document);
  for (const b of found) {
    const r = b.getBoundingClientRect();
    if (!r.width || !r.height || getComputedStyle(b).visibility === 'hidden') continue;
    if (!labels.test((b.innerText || b.getAttribute('aria-label') || '').trim())) continue;
    let box = null, fixed = null;
    for (let e = b.parentElement; e && e !== document.body; e = e.parentElement || (e.getRootNode().host || null)) {
      const t = e.innerText || '';
      if (!box && t.length < 5000 && /cookie/i.test(t)) box = e;
      if (/fixed|sticky|absolute/.test(getComputedStyle(e).position)) fixed = e;
    }
    if (!box) continue;
    if (window.__kioskCookies) { (fixed || box).style.setProperty('display', 'none', 'important'); return 'verborgen'; }
    window.__kioskCookies = true;
    b.click();
    return 'geweigerd';
  }
  return null;
}
async function cookies(s) {
  for (let i = 0; i < 2; i++) {
    const done = await s.page.evaluate(declineCookies);
    if (!done) break;
    log(s.name + ': cookiemelding ' + done);
    await sleep(700);
  }
  if (s.hide && s.hidden !== s.page) s.hidden = s.page, await s.page.addStyleTag({ content: s.hide + '{display:none!important}' });
}

async function run(s) {
  let fails = 0;
  for (;;) {
    try {
      if (!s.page || s.page.isClosed() || !s.page.browser().connected || Date.now() - s.loaded > RELOAD) await load(s);
      await verify(s);
      await cookies(s);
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
  return { i: (i + shift) % screens.length, seconds: screens[i].seconds, remaining: Math.round(screens[i].seconds - t / 1000) };
}

// Muziek uit Music Assistant, via de API van Home Assistant. Het token blijft op de server.
// Zonder ha_url is dat de Home Assistant waarop deze app draait.
const HA = opt.ha_url ? opt.ha_url.replace(/\/+$/, '') + '/api' : 'http://supervisor/core/api';
const HA_TOKEN = opt.ha_url ? opt.ha_token : process.env.SUPERVISOR_TOKEN;
const players = (opt.music_players || []).filter(p => /^media_player\.[a-z0-9_]+$/.test(p));
const MUSIC_TEMPLATE = `{% set w = ${JSON.stringify(players)} %}{% set ns = namespace(r=[]) %}
{% for s in states.media_player if s.state == 'playing' and (s.entity_id in w or (not w and s.attributes.get('mass_player_type'))) %}
{% set a = s.attributes %}{% set ns.r = ns.r + [{'id': s.entity_id, 'group': a.get('mass_player_type') == 'group',
'room': area_name(s.entity_id) or s.name, 'title': a.get('media_title') or a.get('media_channel'), 'artist': a.get('media_artist'),
'picture': a.get('entity_picture_local') or a.get('entity_picture')}] %}{% endfor %}{{ ns.r | to_json }}`;
let music = null, cover = null;                     // cover: { key, type, body }

const ha = (url, init = {}) => fetch(url, {
  ...init, redirect: 'error', signal: AbortSignal.timeout(5000), headers: { ...init.headers, Authorization: 'Bearer ' + HA_TOKEN },
}).then(r => { if (!r.ok) throw new Error('HTTP ' + r.status); return r; });

async function getCover(picture) {
  if (!picture || !picture.startsWith('/api/')) return null;   // token alleen naar Home Assistant zelf
  const key = crypto.createHash('sha1').update(picture).digest('hex').slice(0, 16);
  if (cover && cover.key === key) return cover;
  const r = await ha(HA + picture.slice(4)), type = (r.headers.get('content-type') || '').split(';')[0];
  if (!/^image\/(jpeg|png|webp|gif)$/.test(type)) return null;
  return { key, type, body: Buffer.from(await r.arrayBuffer()) };
}

async function updateMusic() {
  const r = await ha(HA + '/template', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ template: MUSIC_TEMPLATE }),
  });
  // Volgorde uit de instellingen; zonder lijst alfabetisch met groepen achteraan.
  const rank = p => (players.length ? players.indexOf(p.id) : p.group ? 1 : 0);
  const p = JSON.parse(await r.text()).filter(x => x.title).sort((a, b) => rank(a) - rank(b) || (a.id < b.id ? -1 : 1))[0];
  if (!p) { music = null; return; }
  const c = await getCover(p.picture).catch(() => null);
  if (c) cover = c;
  const room = String(p.room || '').replace(/_/g, ' ');
  music = { room: room.charAt(0).toUpperCase() + room.slice(1), title: p.title, artist: p.artist || '', cover: c ? c.key : null };
}

async function runMusic() {
  if (opt.music === false) return;
  if (!HA_TOKEN) return log('Muziek: geen toegang tot Home Assistant, blokje blijft uit');
  let last = '';
  for (;;) {
    let error = '';
    try { await updateMusic(); } catch (e) { error = String(e.message).split('\n')[0]; music = null; }
    if (error !== last) log('Muziek: ' + (error || 'verbinding met Home Assistant hersteld'));
    last = error;
    await sleep(error ? 15000 : 3000);
  }
}

// Sneeuwhoogtes van GeoSphere Austria (CC BY 4.0). Met station: gemeten. Met lat/lon: dagelijks berekend per km2.
const GEO = process.env.GEOSPHERE || 'https://dataset.api.hub.geosphere.at/v1';
const DAY = 86400000;
const places = (opt.snow_places || []).slice(0, 10).map(p => ({ ...p, cm: null, at: 0 }));
let snowTime = 0;

async function geo(url) {
  const r = await fetch(GEO + url, { signal: AbortSignal.timeout(30000) });
  if (!r.ok) throw new Error('HTTP ' + r.status);
  return r.json();
}
// Laatste echte waarde van een meetreeks, met tijdstip.
function latest(d, feature, name) {
  const data = feature.properties.parameters[name].data;
  for (let i = data.length - 1; i >= 0; i--) if (typeof data[i] === 'number') return { value: data[i], at: Date.parse(d.timestamps[i].replace(/T(\d\d:\d\d)\+/, 'T$1:00+')) };
  return null;
}
async function updateStations() {
  const list = places.filter(p => p.station);
  if (!list.length) return;
  const d = await geo('/station/current/tawes-v1-10min?parameters=SCHNEE&station_ids=' + list.map(p => encodeURIComponent(p.station)).join(','));
  for (const f of d.features) {
    const v = latest(d, f, 'SCHNEE');
    if (!v) continue;
    for (const p of list) if (String(p.station) === String(f.properties.station) && v.at >= p.at) { p.cm = Math.max(0, Math.round(v.value)); p.at = v.at; }
    snowTime = Math.max(snowTime, v.at);
  }
}
async function updateGrid() {
  const list = places.filter(p => !p.station && typeof p.lat === 'number' && typeof p.lon === 'number');
  if (!list.length) return;
  const day = t => new Date(t).toISOString().slice(0, 10);
  const d = await geo(`/timeseries/historical/snowgrid_cl-v2-1d-1km?parameters=snow_depth&output_format=geojson&start=${day(Date.now() - 5 * DAY)}&end=${day(Date.now())}`
    + list.map(p => `&lat_lon=${p.lat},${p.lon}`).join(''));
  for (const p of list) for (const f of d.features) {
    const [lon, lat] = f.geometry.coordinates;
    if (Math.abs(lon - p.lon) > 0.01 || Math.abs(lat - p.lat) > 0.01) continue;
    const v = latest(d, f, 'snow_depth');
    if (v) { p.cm = Math.round(v.value * 100); p.at = v.at; snowTime = snowTime || v.at; }
  }
}
function snow() {
  if (!snowTime) return null;
  const t = new Date(snowTime), two = n => String(n).padStart(2, '0');
  const today = t.toDateString() === new Date().toDateString();
  return {
    time: (today ? '' : two(t.getDate()) + '-' + two(t.getMonth() + 1) + ' ') + two(t.getHours()) + ':' + two(t.getMinutes()),
    // Te oude waarde liever niet tonen: station 1 dag, berekening 5 dagen.
    places: places.map(p => ({ name: p.name, info: p.info || '', cm: Date.now() - p.at < (p.station ? 1 : 5) * DAY ? p.cm : null })),
  };
}
async function runSnow() {
  if (opt.snow === false || !places.length) return;
  for (;;) {
    let ok = true;
    for (const f of [updateStations, updateGrid]) await f().catch(e => { ok = false; log('Sneeuw: ' + String(e.message).split('\n')[0]); });
    await sleep(ok ? 1800000 : 300000);
  }
}

const allowed = (opt.allowed_ips || []).filter(Boolean);
http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x');
  const send = (code, type, body) => { res.writeHead(code, { 'Content-Type': type, 'Cache-Control': 'no-store', 'Access-Control-Allow-Origin': '*' }); res.end(body); };
  if (u.pathname === '/health') {
    const ok = !!browser && browser.connected;
    return send(ok ? 200 : 503, 'text/plain', ok ? 'ok' : 'browser niet actief');
  }
  const ip = (req.socket.remoteAddress || '').replace(/^::ffff:/, '');
  if (allowed.length && !allowed.includes(ip)) { log('Geweigerd: ' + ip); return send(403, 'text/plain', 'Geen toegang voor ' + ip); }
  if (u.pathname === '/') return send(200, 'text/html; charset=utf-8', TV);
  if (u.pathname === '/apps.json' || u.pathname === '/manifest.json') {
    const host = req.headers.host || '';
    if (!/^[\w.\-\[\]:]+$/.test(host)) return send(400, 'text/plain', 'Ongeldig adres');
    const repo = homebrew(host);
    return send(200, 'application/json', JSON.stringify(u.pathname === '/apps.json' ? repo : repo.packages[0].manifest));
  }
  if (u.pathname === '/icon.png') return send(200, 'image/png', ICON);
  if (u.pathname === '/' + IPK_NAME) return send(200, 'application/octet-stream', IPK);
  if (u.pathname === '/state') {
    const c = current(Math.abs(parseInt(u.searchParams.get('start'), 10)) || 0);
    const fixed = parseInt(u.searchParams.get('screen'), 10);
    const i = screens[fixed] ? fixed : c.i, s = screens[i];
    return send(200, 'application/json', JSON.stringify({
      index: i, name: s.name, names: screens.map(x => x.name), seconds: c.seconds, remaining: c.remaining, version: s.version, error: s.error,
      age: s.updated ? Math.round((Date.now() - s.updated) / 1000) : null, maxAge: Math.max(30, REFRESH / 1000 * 4), music, snow: snow(),
    }));
  }
  const k = u.pathname.match(/^\/cover\/([0-9a-f]{16})$/);
  if (k && cover && cover.key === k[1]) return send(200, cover.type, cover.body);
  const m = u.pathname.match(/^\/shot\/(\d+)\.jpg$/);
  if (m && screens[m[1]] && screens[m[1]].image) return send(200, 'image/jpeg', screens[m[1]].image);
  send(404, 'text/plain', 'Niet gevonden');
}).listen(PORT, () => log('Luistert op poort ' + PORT));

runMusic();
runSnow();
(async () => {
  while (!browser) await getBrowser().catch(async e => { log('Browser start niet: ' + e.message); await sleep(10000); });
  screens.forEach((s, i) => setTimeout(() => run(s), i * 1000));
})();
for (const sig of ['SIGTERM', 'SIGINT']) process.on(sig, async () => { if (browser) await browser.close().catch(() => {}); process.exit(0); });
