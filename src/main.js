'use strict';
const { app, BrowserWindow, ipcMain, shell } = require('electron');
const fsp = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const config = require('./config.json');
const official = require('./core/official');
const { ping } = require('./core/ping');
const { fetchJson } = require('./core/download');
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
const settingsFile = path.join(root, 'reglages.json');
const totalRamGb = Math.round(os.totalmem() / 2 ** 30);
const maxRamGb = Math.max(4, totalRamGb - 4);

let window;
let pack;
let settings = { variant: null, ramGb: {} };
let busy = false;
let played = false; // « Jouer » a servi depuis l'ouverture : on ne redémarre plus sans demander
let normalBounds = null;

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
  };
}

function findVariant(id) {
  const variant = pack.variants.find((v) => v.id === id);
  if (!variant) throw new Error('Version inconnue.');
  return variant;
}

async function play(variantId) {
  if (busy) throw new Error('Une préparation est déjà en cours.');
  busy = true;
  played = true;
  const report = (label, fraction, done, total) => send('progress', { label, fraction, done, total });
  try {
    report('Recherche du launcher officiel', 0);
    const launcher = await official.findLauncher();
    if (!launcher) throw new Error("Installe d'abord le launcher officiel de Minecraft, depuis minecraft.net.");
    ({ pack } = await loadPack(sources));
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
  play,
  ping: async () => (pack.server.address ? ping(pack.server.address) : null),
  news: async () => {
    const local = async () => JSON.parse(await fsp.readFile(path.join(sources.bundledDir, 'news.json'), 'utf8'));
    return sources.baseUrl ? fetchJson(`${sources.baseUrl}news.json`, { timeout: 8000 }).catch(local) : local();
  },
  openFolder: async (what) => {
    const dir = path.join(root, 'instances', findVariant(what).id);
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
    backgroundColor: '#12102a',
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
