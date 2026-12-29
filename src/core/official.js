'use strict';
// Intégration au launcher officiel de Minecraft : profil, liste des serveurs et ouverture.
const fsp = require('node:fs/promises');
const path = require('node:path');
const { spawn, execFile } = require('node:child_process');
const { sizeOf } = require('./download');

const PROFILE = 'astralite';
const PROFILE_FILES = ['launcher_profiles.json', 'launcher_profiles_microsoft_store.json'];
const STORE_PACKAGE = 'Microsoft.4297127D64EC6_8wekyb3d8bbwe';
const PROCESSES = ['minecraft.exe', 'minecraftlauncher.exe'];
// Arguments par défaut du launcher officiel, dont seule la mémoire change.
const JAVA_ARGS =
  '-XX:+UnlockExperimentalVMOptions -XX:+UseG1GC -XX:G1NewSizePercent=20 -XX:G1ReservePercent=20 -XX:MaxGCPauseMillis=50 -XX:G1HeapRegionSize=32M';

const isDir = (dir) => fsp.stat(dir).then((s) => s.isDirectory(), () => false);

/** Trouve le launcher officiel installé, ou renvoie null. */
async function findLauncher(env = process.env) {
  for (const base of [env['ProgramFiles(x86)'], env.ProgramFiles]) {
    const exe = base && path.join(base, 'Minecraft Launcher', 'MinecraftLauncher.exe');
    if (exe && (await sizeOf(exe)) > 0) return { command: exe, args: [] };
  }
  if (env.LOCALAPPDATA && (await isDir(path.join(env.LOCALAPPDATA, 'Packages', STORE_PACKAGE)))) {
    return { command: 'explorer.exe', args: [`shell:AppsFolder\\${STORE_PACKAGE}!Minecraft`] };
  }
  return null;
}

function launcherRunning() {
  return new Promise((resolve) => {
    execFile('tasklist', ['/fo', 'csv', '/nh'], { windowsHide: true, maxBuffer: 1 << 24 }, (error, output) => {
      const names = (output ?? '').split('\n').map((line) => line.split('","')[0].replace('"', '').toLowerCase());
      resolve(!error && names.some((name) => PROCESSES.includes(name)));
    });
  });
}

const sameProfile = (a, b) => a && ['name', 'gameDir', 'javaArgs', 'lastVersionId'].every((key) => a[key] === b[key]);

/** Lit les fichiers de profils existants. Un fichier illisible arrête tout : on ne l'écrase jamais. */
async function readProfileFiles(minecraftDir) {
  const found = [];
  for (const name of PROFILE_FILES) {
    const file = path.join(minecraftDir, name);
    if ((await sizeOf(file)) < 0) continue;
    const text = await fsp.readFile(file, 'utf8');
    let data;
    try {
      data = JSON.parse(text.replace(/^\uFEFF/, ''));
    } catch {
      throw new Error(`Le fichier ${name} du launcher officiel est illisible. Ouvre le launcher officiel une fois, puis réessaie.`);
    }
    found.push({ file, text, data });
  }
  if (!found.length) throw new Error('Ouvre une première fois le launcher officiel de Minecraft et connecte-toi, puis réessaie.');
  return found;
}

/** Ajoute ou met à jour le profil Astralite, sans toucher aux autres. */
async function saveProfile({ minecraftDir, gameDir, versionId, ramGb, label, icon, isRunning = launcherRunning }) {
  const now = new Date().toISOString();
  const wanted = {
    name: `Astralite (${label})`,
    type: 'custom',
    icon,
    gameDir,
    javaArgs: `-Xmx${ramGb}G ${JAVA_ARGS}`,
    lastVersionId: versionId,
  };
  const files = await readProfileFiles(minecraftDir);
  if (files.every(({ data }) => sameProfile(data.profiles?.[PROFILE], wanted))) return false;
  // Ouvert, le launcher officiel garde ses profils en mémoire et effacerait ce changement.
  if (await isRunning()) {
    throw new Error("Ferme d'abord le launcher officiel de Minecraft, puis clique à nouveau sur Jouer.");
  }
  for (const { file, text, data } of files) {
    const backup = `${file}.avant-astralite`;
    if ((await sizeOf(backup)) < 0) await fsp.writeFile(backup, text);
    const old = data.profiles?.[PROFILE];
    data.profiles = { ...data.profiles, [PROFILE]: { ...old, created: old?.created ?? now, ...wanted, lastUsed: now } };
    await fsp.writeFile(`${file}.tmp`, JSON.stringify(data, null, 2));
    await fsp.rename(`${file}.tmp`, file);
  }
  return true;
}

const nbtString = (text) => {
  const bytes = Buffer.from(text);
  const length = Buffer.alloc(2);
  length.writeUInt16BE(bytes.length);
  return Buffer.concat([length, bytes]);
};
const nbtField = (key, value) => Buffer.concat([Buffer.from([8]), nbtString(key), nbtString(value)]);
const LIST_HEADER = Buffer.concat([Buffer.from([9]), nbtString('servers'), Buffer.from([10])]);

/** Ajoute un serveur en tête d'un fichier servers.dat (NBT non compressé), en gardant les autres. */
function addServer(existing, { name, address }) {
  if (existing?.includes(nbtField('ip', address))) return existing;
  const entry = Buffer.concat([nbtField('name', name), nbtField('ip', address), Buffer.from([0])]);
  const at = existing ? existing.indexOf(LIST_HEADER) : -1;
  if (at >= 0) {
    const start = at + LIST_HEADER.length;
    const count = Buffer.alloc(4);
    count.writeInt32BE(existing.readInt32BE(start) + 1);
    return Buffer.concat([existing.subarray(0, start), count, entry, existing.subarray(start + 4)]);
  }
  return Buffer.concat([Buffer.from([10, 0, 0]), LIST_HEADER, Buffer.from([0, 0, 0, 1]), entry, Buffer.from([0])]);
}

async function saveServer(gameDir, server) {
  if (!server.address) return;
  const file = path.join(gameDir, 'servers.dat');
  const existing = await fsp.readFile(file).catch(() => null);
  const next = addServer(existing, server);
  if (next !== existing) await fsp.writeFile(file, next);
}

function openLauncher({ command, args }) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { detached: true, stdio: 'ignore' });
    child.once('error', reject);
    child.once('spawn', () => {
      child.unref();
      resolve();
    });
  });
}

module.exports = { findLauncher, launcherRunning, saveProfile, addServer, saveServer, openLauncher };
