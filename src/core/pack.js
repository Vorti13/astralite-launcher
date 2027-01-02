'use strict';
// Lecture du pack (en ligne ou intégré) et synchronisation des fichiers d'une version.
const fsp = require('node:fs/promises');
const path = require('node:path');
const { fetchOk, download, sha1File, sizeOf, pool } = require('./download');

const STATE = '.astralite.json';

/** Refuse tout chemin qui sortirait du dossier du jeu. */
function safeJoin(base, relative) {
  const target = path.resolve(base, relative);
  if (typeof relative !== 'string' || !target.startsWith(path.resolve(base) + path.sep)) {
    throw new Error(`Chemin de fichier refusé dans le pack : ${relative}`);
  }
  return target;
}

function checkPack(pack) {
  if (pack?.formatVersion !== 1) throw new Error('Ce pack demande une version plus récente du launcher.');
  if (!Array.isArray(pack.files) || !pack.variants?.length) throw new Error('Le fichier pack.json est incomplet.');
  return pack;
}

/** Cherche le pack en ligne, puis la dernière copie connue, puis celle livrée avec le launcher. */
async function loadPack({ baseUrl, bundledDir, cacheDir }) {
  const cached = path.join(cacheDir, 'pack.json');
  if (baseUrl) {
    try {
      const text = await (await fetchOk(`${baseUrl}pack.json`, { timeout: 8000, cache: 'no-store' })).text();
      const pack = checkPack(JSON.parse(text));
      await fsp.mkdir(cacheDir, { recursive: true });
      await fsp.writeFile(cached, text);
      return { pack, source: 'en ligne' };
    } catch {
      try {
        return { pack: checkPack(JSON.parse(await fsp.readFile(cached, 'utf8'))), source: 'cache' };
      } catch {
        /* pas encore de copie locale */
      }
    }
  }
  return { pack: checkPack(JSON.parse(await fsp.readFile(path.join(bundledDir, 'pack.json'), 'utf8'))), source: 'intégré' };
}

async function readState(gameDir) {
  try {
    return JSON.parse(await fsp.readFile(path.join(gameDir, STATE), 'utf8'));
  } catch {
    return { files: {} };
  }
}

/**
 * Dit si le pack a changé depuis la dernière installation de cette version. Une version jamais installée n'est pas « à mettre à jour ».
 * On compare les listes, pas le disque : le jeu réécrit certaines configs, et Jouer les remet en place tout seul.
 */
async function needsUpdate({ pack, variant, gameDir }) {
  const { files } = await readState(gameDir);
  if (!Object.keys(files).length) return false;
  const wanted = new Map(pack.files.filter((f) => f.variants.includes(variant)).map((f) => [f.path, f]));
  const changed = ([name, file]) => !files[name] || (file.policy !== 'once' && files[name].sha1 !== file.sha1);
  return [...wanted].some(changed) || Object.entries(files).some(([name, entry]) => !entry.once && !wanted.has(name));
}

/** Place dans le cache le contenu d'un fichier du pack et renvoie son chemin. */
async function obtain(file, { baseUrl, bundledDir, cacheDir }, onBytes) {
  const cached = path.join(cacheDir, 'files', file.sha1);
  if ((await sizeOf(cached)) === file.size) {
    onBytes(file.size);
    return cached;
  }
  if (file.src) {
    const local = safeJoin(bundledDir, file.src);
    if ((await sizeOf(local)) === file.size && (await sha1File(local)) === file.sha1) {
      onBytes(file.size);
      return local;
    }
    if (!baseUrl) throw new Error(`Fichier absent du launcher : ${file.path}`);
  }
  const url = file.url ?? baseUrl + file.src.split('/').map(encodeURIComponent).join('/');
  await download({ url, dest: cached, sha1: file.sha1, size: file.size }, onBytes);
  return cached;
}

/**
 * Aligne le dossier de jeu sur le pack.
 *  - policy "sync" : le fichier est toujours remis à l'identique, et supprimé s'il quitte le pack ;
 *  - policy "once" : le fichier est posé une seule fois, puis appartient au joueur.
 * Un fichier que le launcher n'a pas posé lui-même n'est jamais supprimé.
 */
async function syncPack({ pack, variant, gameDir, sources, onProgress = () => {} }) {
  const wanted = pack.files.filter((f) => f.variants.includes(variant));
  const previous = await readState(gameDir);
  const state = { files: {} };
  const todo = [];

  await pool(wanted, 8, async (file) => {
    const dest = safeJoin(gameDir, file.path);
    const known = previous.files[file.path];
    const stat = await fsp.stat(dest).catch(() => null);
    if (file.policy === 'once') {
      if (known || stat) state.files[file.path] = { once: true };
      else todo.push({ file, dest });
      return;
    }
    const untouched = known && stat && known.sha1 === file.sha1 && known.size === stat.size && known.mtime === stat.mtimeMs;
    if (untouched || (stat?.size === file.size && (await sha1File(dest)) === file.sha1)) {
      state.files[file.path] = { sha1: file.sha1, size: stat.size, mtime: stat.mtimeMs };
    } else {
      todo.push({ file, dest });
    }
  });

  const total = todo.reduce((sum, { file }) => sum + file.size, 0);
  let done = 0;
  const ready = [];
  // On obtient tout avant de toucher au dossier de jeu : une coupure réseau ne laisse pas un pack à moitié changé.
  await pool(todo, 8, async (entry) => {
    const source = await obtain(entry.file, sources, (bytes) => {
      done += bytes;
      if (total) onProgress(Math.min(1, done / total), done, total);
    });
    ready.push({ ...entry, source });
  });

  const paths = new Set(wanted.map((f) => f.path));
  let removed = 0;
  for (const [relative, entry] of Object.entries(previous.files)) {
    if (paths.has(relative) || entry.once) continue;
    await fsp.rm(safeJoin(gameDir, relative), { force: true });
    removed++;
  }
  for (const { file, dest, source } of ready) {
    await fsp.mkdir(path.dirname(dest), { recursive: true });
    await fsp.rm(dest, { force: true });
    // Un lien évite de stocker deux fois les mods ; les configs sont copiées car le jeu les modifie.
    if (file.path.startsWith('mods/')) await fsp.link(source, dest).catch(() => fsp.copyFile(source, dest));
    else await fsp.copyFile(source, dest);
    const stat = await fsp.stat(dest);
    state.files[file.path] = file.policy === 'once' ? { once: true } : { sha1: file.sha1, size: stat.size, mtime: stat.mtimeMs };
  }
  await fsp.mkdir(gameDir, { recursive: true });
  await fsp.writeFile(path.join(gameDir, STATE), JSON.stringify(state));
  onProgress(1);
  return { installed: ready.length, removed };
}

module.exports = { loadPack, syncPack, needsUpdate, obtain, safeJoin, checkPack };
