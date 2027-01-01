'use strict';
const { app, BrowserWindow, clipboard, ipcMain, safeStorage, shell } = require('electron');
const fsp = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const config = require('./config.json');
const auth = require('./core/auth');
const official = require('./core/official');
const { installGame, buildCommand, startGame } = require('./core/launch');
const { ping } = require('./core/ping');
const { fetchJson } = require('./core/download');
const { fetchSkin } = require('./core/skin');
const { fetchNews } = require('./core/news');
const { loadPack, syncPack } = require('./core/pack');
const { installForge } = require('./core/game');

const root = process.env.ASTRALITE_HOME || path.join(app.getPath('appData'), '.astralite');
const minecraftDir = process.env.ASTRALITE_MINECRAFT || path.join(app.getPath('appData'), '.minecraft');
app.setPath('userData', path.join(root, 'launcher'));

const sources = {
  baseUrl: config.githubRepo ? `https://raw.githubusercontent.com/${config.githubRepo}/main/pack/` : null,
  bundledDir: path.join(__dirname, '..', 'pack').replace('app.asar', 'app.asar.unpacked'),
  cacheDir: path.join(root, 'cache'),
};
// Lancement direct, sans le launcher officiel. Mojang a autorisé l'application le 31 décembre 2026.
const direct = config.directLaunch || process.env.ASTRALITE_DIRECT === '1';
const accountFile = path.join(root, 'compte.bin');
const settingsFile = path.join(root, 'reglages.json');
const totalRamGb = Math.round(os.totalmem() / 2 ** 30);
const maxRamGb = Math.max(4, totalRamGb - 4);

let window;
let pack;
let settings = { variant: null, ramGb: {} };
let busy = false;
let played = false; // « Jouer » a servi depuis l'ouverture : on ne redémarre plus sans demander
let normalBounds = null;
let account = null; // { name, uuid, refreshToken }
let session = null;
let skin = null; // image du skin, en data URL
let loginAbort = null;
let game = null;

const send = (channel, data) => {
  if (window && !window.isDestroyed()) window.webContents.send(channel, data);
};

async function saveSettings() {
  await fsp.mkdir(root, { recursive: true });
  await fsp.writeFile(settingsFile, JSON.stringify(settings, null, 2));
}

async function loadLocal() {
  try {
    settings = { ...settings, ...JSON.parse(await fsp.readFile(settingsFile, 'utf8')) };
  } catch {
    /* premier démarrage */
  }
  if (!direct) return;
  try {
    account = JSON.parse(safeStorage.decryptString(await fsp.readFile(accountFile)));
  } catch {
    account = null;
  }
  skin = account && (await fsp.readFile(skinFile(account.uuid)).then(skinUrl, () => null));
}

const skinFile = (uuid) => path.join(sources.cacheDir, `skin-${uuid}.png`);
const skinUrl = (png) => `data:image/png;base64,${png.toString('base64')}`;
const publicAccount = () => account && { name: account.name, skin };

/** Relit le skin chez Mojang ; en cas d'échec, la dernière tête connue reste affichée. */
async function refreshSkin() {
  if (!account) return;
  const { uuid } = account;
  try {
    const png = await fetchSkin(uuid);
    if (account?.uuid !== uuid) return; // déconnecté entre-temps
    skin = png && skinUrl(png);
    send('account', publicAccount());
    if (!png) return await fsp.rm(skinFile(uuid), { force: true });
    await fsp.mkdir(sources.cacheDir, { recursive: true });
    await fsp.writeFile(skinFile(uuid), png);
  } catch (error) {
    console.error('skin', error.message);
  }
}

async function saveAccount() {
  if (!account) return fsp.rm(accountFile, { force: true });
  // Sans chiffrement disponible, on redemande la connexion plutôt que d'écrire le jeton en clair.
  if (!safeStorage.isEncryptionAvailable()) return;
  await fsp.mkdir(root, { recursive: true });
  await fsp.writeFile(accountFile, safeStorage.encryptString(JSON.stringify(account)));
}

async function openSession(tokens) {
  session = await auth.minecraftSession(config.microsoftClientId, tokens.access_token);
  account = { name: session.name, uuid: session.uuid, refreshToken: tokens.refresh_token ?? account?.refreshToken };
  await saveAccount();
}

async function currentSession() {
  if (!account) throw new Error("Connecte-toi d'abord avec ton compte Microsoft.");
  if (session && session.expiresAt - Date.now() > 10 * 60 * 1000) return session;
  try {
    await openSession(await auth.refresh(config.microsoftClientId, account.refreshToken));
  } catch (error) {
    if (error.expired) {
      account = session = skin = null;
      await saveAccount();
    }
    throw error;
  }
  return session;
}

const ramFor = (variant) => Math.min(settings.ramGb[variant.id] ?? variant.ramGb, maxRamGb);

function publicState() {
  return {
    version: app.getVersion(),
    server: pack.server,
    minecraft: pack.minecraft,
    variants: pack.variants.map((v) => ({ ...v, ramGb: ramFor(v), defaultRamGb: v.ramGb })),
    variant: pack.variants.some((v) => v.id === settings.variant) ? settings.variant : pack.variants[0].id,
    maxRamGb,
    totalRamGb,
    busy,
    direct,
    account: publicAccount(),
    playing: Boolean(game),
  };
}

function findVariant(id) {
  const variant = pack.variants.find((v) => v.id === id);
  if (!variant) throw new Error('Version inconnue.');
  return variant;
}

/** Relit la liste des mods et signale quand elle n'a pas pu être vérifiée en ligne. */
async function refreshPack() {
  const { pack: latest, source } = await loadPack(sources);
  pack = latest;
  if (sources.baseUrl && source !== 'en ligne') send('outdated');
}

async function playDirect(variantId, report) {
  report('Connexion au compte', 0);
  const player = await currentSession();
  await refreshPack();
  const variant = findVariant(variantId);
  const gameDir = path.join(root, 'instances', variant.id);
  const files = await installGame(root, minecraftDir, pack, report);
  await syncPack({ pack, variant: variant.id, gameDir, sources, onProgress: (f, done, total) => report('Téléchargement des mods', 0.6 + 0.38 * f, done, total) });
  await official.saveServer(gameDir, pack.server);
  report('Lancement de Minecraft', 0.99);
  const args = buildCommand({ game: files, gameDir, session: player, ramMb: ramFor(variant) * 1024, launcherVersion: app.getVersion() });
  game = await startGame({
    java: files.java,
    args,
    gameDir,
    logFile: path.join(root, 'logs', 'jeu.log'),
    onExit: (code) => {
      game = null;
      send('game', { playing: false, crashed: code !== 0 });
    },
  });
  send('game', { playing: true });
}

async function play(variantId) {
  if (busy) throw new Error('Une préparation est déjà en cours.');
  if (game) throw new Error('Minecraft est déjà ouvert.');
  busy = true;
  played = true;
  const report = (label, fraction, done, total) => send('progress', { label, fraction, done, total });
  try {
    if (direct) return await playDirect(variantId, report);
    report('Recherche du launcher officiel', 0);
    const launcher = await official.findLauncher();
    if (!launcher) throw new Error("Installe d'abord le launcher officiel de Minecraft, depuis minecraft.net.");
    await refreshPack();
    const variant = findVariant(variantId);
    const gameDir = path.join(root, 'instances', variant.id);
    const versionId = await installForge(root, minecraftDir, pack, report);
    await syncPack({ pack, variant: variant.id, gameDir, sources, onProgress: (f, done, total) => report('Téléchargement des mods', 0.4 + 0.58 * f, done, total) });
    await official.saveServer(gameDir, pack.server);
    report('Création du profil', 0.99);
    await official.saveProfile({ minecraftDir, gameDir, versionId, ramGb: ramFor(variant), label: variant.name, icon: await profileIcon() });
    await official.openLauncher(launcher);
  } catch (error) {
    if (['EBUSY', 'EPERM'].includes(error.code)) throw new Error("Un fichier du jeu est utilisé. Ferme Minecraft, puis réessaie.");
    throw error;
  } finally {
    busy = false;
  }
}

async function profileIcon() {
  const image = await fsp.readFile(path.join(__dirname, 'ui', 'profil.png'));
  return `data:image/png;base64,${image.toString('base64')}`;
}

/** Petite fenêtre centrée pendant un téléchargement, puis retour à la taille d'avant. */
async function compact(on) {
  if (on && !normalBounds) {
    const maximized = window.isMaximized();
    if (maximized) window.unmaximize();
    normalBounds = { ...window.getBounds(), maximized };
    window.setMinimumSize(560, 380);
    window.setSize(560, 380);
    window.center();
  } else if (!on && normalBounds) {
    const { maximized, ...bounds } = normalBounds;
    normalBounds = null;
    window.setBounds(bounds);
    window.setMinimumSize(940, 600);
    if (maximized) window.maximize();
  }
}

const handlers = {
  compact: async (on) => compact(Boolean(on)),
  state: async () => publicState(),
  selectVariant: async (id) => {
    settings.variant = findVariant(id).id;
    await saveSettings();
  },
  setRam: async (id, value) => {
    const variant = findVariant(id);
    const ram = Math.round(Number(value));
    if (!(ram >= 3 && ram <= maxRamGb)) throw new Error('Quantité de RAM invalide.');
    settings.ramGb[variant.id] = ram;
    await saveSettings();
  },
  login: async () => {
    if (!direct) throw new Error("La connexion n'est pas activée dans cette version.");
    played = true; // pas de redémarrage automatique au milieu d'une connexion
    loginAbort?.abort();
    const abort = (loginAbort = new AbortController());
    const login = await auth.startLogin(config.microsoftClientId);
    if (abort.signal.aborted) return null;
    send('login-code', { code: login.userCode });
    clipboard.writeText(login.userCode);
    if (/^https:\/\/([\w-]+\.)*(microsoft|microsoftonline)\.com\//.test(login.url)) shell.openExternal(login.url);
    const tokens = await auth.waitForLogin(config.microsoftClientId, login, abort.signal);
    if (!tokens) return null;
    await openSession(tokens);
    refreshSkin();
    return publicState();
  },
  cancelLogin: async () => loginAbort?.abort(),
  logout: async () => {
    if (account) await fsp.rm(skinFile(account.uuid), { force: true });
    account = session = skin = null;
    await saveAccount();
    return publicState();
  },
  play,
  ping: async () => (pack.server.address ? ping(pack.server.address) : null),
  news: async () => {
    // Les photos sont à côté de news.json, en ligne comme dans le launcher.
    const withImages = (news, base) =>
      news.map((entry) => ({ ...entry, items: (entry.items ?? []).map((item) => ({ ...item, image: new URL(item.image, base).href })) }));
    const local = async () =>
      withImages(JSON.parse(await fsp.readFile(path.join(sources.bundledDir, 'news.json'), 'utf8')), pathToFileURL(path.join(sources.bundledDir, 'news.json')));
    if (!sources.baseUrl) return local();
    const [written, automatic] = await Promise.all([
      fetchJson(`${sources.baseUrl}news.json`, { timeout: 8000 }).then((news) => withImages(news, sources.baseUrl)).catch(local),
      fetchNews(config.githubRepo, sources.cacheDir),
    ]);
    // Le tri garde l'ordre des articles d'un même jour : ceux écrits à la main passent devant.
    return [...written, ...automatic].sort((a, b) => b.date.localeCompare(a.date));
  },
  openFolder: async (what) => {
    const dir = what === 'logs' ? path.join(root, 'logs') : path.join(root, 'instances', findVariant(what).id);
    await fsp.mkdir(dir, { recursive: true });
    await shell.openPath(dir);
  },
};

for (const [name, handler] of Object.entries(handlers)) {
  ipcMain.handle(name, async (event, ...args) => {
    try {
      return { value: await handler(...args) };
    } catch (error) {
      console.error(name, error);
      return { error: error.message };
    }
  });
}

function checkForUpdates() {
  if (!app.isPackaged || !config.githubRepo) return;
  const { autoUpdater } = require('electron-updater');
  let version;
  // Une version dont l'installation automatique a déjà été tentée est seulement proposée, pour ne pas boucler.
  const automatic = () => !played && settings.updateTried !== version;
  autoUpdater.on('update-available', (info) => {
    version = info.version;
    if (automatic()) send('update', { phase: 'download', version, fraction: 0 });
  });
  autoUpdater.on('download-progress', (p) => {
    if (automatic()) send('update', { phase: 'download', version, fraction: p.percent / 100, done: p.transferred, total: p.total });
  });
  autoUpdater.on('update-downloaded', async () => {
    if (!automatic()) return send('update', { phase: 'ready', version });
    send('update', { phase: 'install', version });
    settings.updateTried = version;
    await saveSettings().catch(() => {});
    setTimeout(() => autoUpdater.quitAndInstall(true, true), 2000);
  });
  autoUpdater.on('error', (error) => {
    console.error('mise à jour', error.message);
    send('update', { phase: 'error', version });
  });
  autoUpdater.checkForUpdates().catch(() => {});
  ipcMain.handle('installUpdate', () => {
    autoUpdater.quitAndInstall();
    return {};
  });
}

function createWindow() {
  window = new BrowserWindow({
    width: 1120,
    height: 680,
    minWidth: 940,
    minHeight: 600,
    show: false,
    backgroundColor: '#0f0e1a',
    title: 'Astralite',
    icon: path.join(__dirname, 'ui', 'logo.ico'),
    titleBarStyle: 'hidden',
    titleBarOverlay: { color: '#00000000', symbolColor: '#ffffff', height: 40 },
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, sandbox: true, nodeIntegration: false },
  });
  window.removeMenu();
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.webContents.on('will-navigate', (event) => event.preventDefault());
  window.once('ready-to-show', () => window.show());
  window.loadFile(path.join(__dirname, 'ui', 'index.html'));
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (window?.isMinimized()) window.restore();
    window?.focus();
  });
  app.whenReady().then(async () => {
    await loadLocal();
    ({ pack } = await loadPack(sources));
    createWindow();
    window.webContents.once('did-finish-load', refreshSkin);
    checkForUpdates();
  });
  app.on('window-all-closed', () => app.quit());
}
