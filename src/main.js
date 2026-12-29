'use strict';
const { app, BrowserWindow, clipboard, ipcMain, safeStorage, shell } = require('electron');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const config = require('./config.json');
const auth = require('./core/auth');
const { ping } = require('./core/ping');
const { fetchJson } = require('./core/download');
const { loadPack, syncPack } = require('./core/pack');
const { installGame, buildCommand } = require('./core/game');

const root = process.env.ASTRALITE_HOME || path.join(app.getPath('appData'), '.astralite');
app.setPath('userData', path.join(root, 'launcher'));

const sources = {
  baseUrl: config.githubRepo ? `https://raw.githubusercontent.com/${config.githubRepo}/main/pack/` : null,
  bundledDir: path.join(__dirname, '..', 'pack').replace('app.asar', 'app.asar.unpacked'),
  cacheDir: path.join(root, 'cache'),
};
const settingsFile = path.join(root, 'reglages.json');
const accountFile = path.join(root, 'compte.bin');
const totalRamGb = Math.round(os.totalmem() / 2 ** 30);
const maxRamGb = Math.max(4, totalRamGb - 4);

let window;
let pack;
let settings = { variant: null, ramGb: {} };
let account = null; // { name, uuid, refreshToken }
let session = null;
let loginAbort = null;
let busy = false;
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
  try {
    account = JSON.parse(safeStorage.decryptString(await fsp.readFile(accountFile)));
  } catch {
    account = null;
  }
}

async function saveAccount() {
  if (!account) return fsp.rm(accountFile, { force: true });
  // Sans chiffrement disponible, on préfère redemander la connexion que d'écrire le jeton en clair.
  if (!safeStorage.isEncryptionAvailable()) return;
  await fsp.mkdir(root, { recursive: true });
  await fsp.writeFile(accountFile, safeStorage.encryptString(JSON.stringify(account)));
}

const ramFor = (variant) => Math.min(settings.ramGb[variant.id] ?? variant.ramGb, maxRamGb);

function publicState() {
  return {
    version: app.getVersion(),
    loginReady: Boolean(config.microsoftClientId),
    account: account && { name: account.name },
    server: pack.server,
    minecraft: pack.minecraft,
    variants: pack.variants.map((v) => ({ ...v, ramGb: ramFor(v), defaultRamGb: v.ramGb })),
    variant: pack.variants.some((v) => v.id === settings.variant) ? settings.variant : pack.variants[0].id,
    maxRamGb,
    totalRamGb,
    playing: Boolean(game),
    busy,
  };
}

function findVariant(id) {
  const variant = pack.variants.find((v) => v.id === id);
  if (!variant) throw new Error('Version inconnue.');
  return variant;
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
      account = session = null;
      await saveAccount();
    }
    throw error;
  }
  return session;
}

async function play(variantId) {
  if (busy || game) throw new Error('Le jeu est déjà lancé ou en préparation.');
  busy = true;
  const report = (label, fraction) => send('progress', { label, fraction });
  try {
    report('Connexion au compte', 0);
    const player = await currentSession();
    ({ pack } = await loadPack(sources));
    const variant = findVariant(variantId);
    const gameDir = path.join(root, 'instances', variant.id);
    const java = await installGame(root, pack, report);
    await syncPack({ pack, variant: variant.id, gameDir, sources, onProgress: (f) => report('Téléchargement des mods', 0.7 + 0.28 * f) });
    report('Lancement de Minecraft', 0.99);
    const args = await buildCommand({
      root,
      pack,
      gameDir,
      session: player,
      ramMb: ramFor(variant) * 1024,
      server: pack.server.address || null,
      launcherVersion: app.getVersion(),
    });
    await startGame(java, args, gameDir);
  } finally {
    busy = false;
  }
}

async function startGame(java, args, gameDir) {
  await fsp.mkdir(path.join(root, 'logs'), { recursive: true });
  // Écrire dans un fichier plutôt qu'un tube : le jeu continue si le launcher est fermé.
  const log = fs.openSync(path.join(root, 'logs', 'jeu.log'), 'w');
  const child = spawn(java.replace(/java\.exe$/, 'javaw.exe'), args, { cwd: gameDir, detached: true, stdio: ['ignore', log, log] });
  fs.closeSync(log);
  await new Promise((resolve, reject) => {
    child.once('spawn', resolve);
    child.once('error', reject);
  });
  child.unref();
  game = child;
  send('game', { playing: true });
  child.on('exit', (code) => {
    game = null;
    send('game', { playing: false, crashed: code !== 0 });
  });
}

const handlers = {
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
    if (!config.microsoftClientId) {
      throw new Error("La connexion Microsoft n'est pas encore configurée dans ce launcher.");
    }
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
    return publicState();
  },
  cancelLogin: async () => loginAbort?.abort(),
  logout: async () => {
    account = session = null;
    await saveAccount();
    return publicState();
  },
  play,
  ping: async () => (pack.server.address ? ping(pack.server.address) : null),
  news: async () => {
    const local = async () => JSON.parse(await fsp.readFile(path.join(sources.bundledDir, 'news.json'), 'utf8'));
    return sources.baseUrl ? fetchJson(`${sources.baseUrl}news.json`, { timeout: 8000 }).catch(local) : local();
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
  autoUpdater.on('update-downloaded', ({ version }) => send('update', { version }));
  autoUpdater.on('error', (error) => console.error('mise à jour', error.message));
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
    backgroundColor: '#14112b',
    title: 'Astralite',
    icon: path.join(__dirname, 'ui', 'logo.png'),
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
    checkForUpdates();
  });
  app.on('window-all-closed', () => app.quit());
}
