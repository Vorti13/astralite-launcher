'use strict';
// Lancement direct de Minecraft : fichiers du jeu, puis ligne de commande.
const fsp = require('node:fs/promises');
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { downloadMissing, sizeOf } = require('./download');
const { installJava, installVanilla, stageForge } = require('./game');

const readJson = async (file) => JSON.parse(await fsp.readFile(file, 'utf8'));
const pick = ({ url, sha1, size }) => ({ url, sha1, size });

function ruleMatches(rule, features) {
  if (rule.os) {
    if (rule.os.name && rule.os.name !== 'windows') return false;
    if (rule.os.arch && rule.os.arch !== 'x64') return false;
  }
  return Object.entries(rule.features ?? {}).every(([key, value]) => Boolean(features[key]) === value);
}

/** Applique les règles d'un argument ou d'une bibliothèque : la dernière qui correspond l'emporte. */
function allowed(rules, features = {}) {
  if (!rules) return true;
  let result = false;
  for (const rule of rules) if (ruleMatches(rule, features)) result = rule.action === 'allow';
  return result;
}

function libraryFiles(version, dir) {
  return version.libraries
    .filter((lib) => allowed(lib.rules) && lib.downloads?.artifact)
    .map((lib) => ({ name: lib.name, dest: path.join(dir, lib.downloads.artifact.path), ...pick(lib.downloads.artifact) }));
}

const libraryKey = (name) => {
  const [group, artifact, , classifier = ''] = name.split(':');
  return `${group}:${artifact}:${classifier}`;
};

/**
 * Prépare tout ce qu'il faut pour lancer le jeu sans le launcher officiel.
 * Les sons et textures vont dans .minecraft/assets, partagé avec le launcher officiel, pour ne pas les stocker deux fois.
 */
async function installGame(root, minecraftDir, pack, onStep) {
  const { id, dir } = await stageForge(root, pack, onStep);
  const java = await installJava(path.join(root, 'java'));
  const base = path.join(dir, 'versions', pack.minecraft, pack.minecraft);
  if ((await sizeOf(`${base}.json`)) < 0 || (await sizeOf(`${base}.jar`)) < 0) await installVanilla(dir, pack.minecraft);
  const vanilla = await readJson(`${base}.json`);
  const forge = await readJson(path.join(dir, 'versions', id, `${id}.json`));

  const assetsDir = path.join(minecraftDir, 'assets');
  const indexFile = path.join(assetsDir, 'indexes', `${vanilla.assetIndex.id}.json`);
  await downloadMissing([{ dest: indexFile, ...pick(vanilla.assetIndex) }]);
  const { objects } = await readJson(indexFile);
  const libraries = path.join(dir, 'libraries');
  const files = new Map();
  for (const file of [
    ...libraryFiles(vanilla, libraries),
    ...libraryFiles(forge, libraries).filter((f) => f.url),
    ...Object.values(objects).map(({ hash, size }) => ({
      dest: path.join(assetsDir, 'objects', hash.slice(0, 2), hash),
      url: `https://resources.download.minecraft.net/${hash.slice(0, 2)}/${hash}`,
      sha1: hash,
      size,
    })),
  ]) files.set(file.dest, file); // deux sons identiques partagent le même fichier
  const label = 'Téléchargement de Minecraft';
  onStep(label, 0.35);
  await downloadMissing([...files.values()], (f, done, total) => onStep(label, 0.35 + 0.25 * f, done, total), 24);
  // Forge attend le jar du jeu sous le nom de sa propre version (voir ignoreList dans ses arguments).
  const jar = path.join(dir, 'versions', id, `${id}.jar`);
  if ((await sizeOf(jar)) !== (await sizeOf(`${base}.jar`))) await fsp.copyFile(`${base}.jar`, jar);
  return { java, id, dir, assetsDir, jar, vanilla, forge };
}

/** Construit les arguments de Java à partir des fichiers de version de Minecraft et de Forge. */
function buildCommand({ game, gameDir, session, ramMb, launcherVersion }) {
  const { id, dir, assetsDir, jar, vanilla, forge } = game;
  const libraries = path.join(dir, 'libraries');
  const byKey = new Map();
  for (const lib of [...libraryFiles(forge, libraries), ...libraryFiles(vanilla, libraries)]) {
    if (!byKey.has(libraryKey(lib.name))) byKey.set(libraryKey(lib.name), lib.dest);
  }
  const values = {
    auth_player_name: session.name,
    auth_uuid: session.uuid,
    auth_access_token: session.accessToken,
    auth_xuid: session.xuid ?? '',
    clientid: session.clientId ?? '',
    user_type: 'msa',
    version_name: id,
    version_type: 'release',
    game_directory: gameDir,
    assets_root: assetsDir,
    assets_index_name: vanilla.assetIndex.id,
    natives_directory: path.join(dir, 'natives'),
    library_directory: libraries,
    classpath_separator: path.delimiter,
    classpath: [...byKey.values(), jar].join(path.delimiter),
    launcher_name: 'Astralite',
    launcher_version: launcherVersion,
  };
  const expand = (list) =>
    list
      .flatMap((arg) => (typeof arg === 'string' ? arg : allowed(arg.rules) ? arg.value : []))
      .map((arg) => arg.replace(/\$\{(\w+)\}/g, (whole, key) => values[key] ?? whole));
  return [
    `-Xms${Math.min(2048, ramMb)}m`,
    `-Xmx${ramMb}m`,
    '-XX:+UseG1GC',
    '-XX:+ParallelRefProcEnabled',
    '-XX:MaxGCPauseMillis=50',
    ...expand([...vanilla.arguments.jvm, ...forge.arguments.jvm]),
    forge.mainClass,
    ...expand([...vanilla.arguments.game, ...forge.arguments.game]),
  ];
}

/** Lance le jeu. onExit reçoit le code de sortie. */
async function startGame({ java, args, gameDir, logFile, onExit }) {
  await fsp.mkdir(path.dirname(logFile), { recursive: true });
  await fsp.mkdir(gameDir, { recursive: true });
  // Un fichier plutôt qu'un tube : le jeu continue si le launcher est fermé.
  const log = fs.openSync(logFile, 'w');
  const child = spawn(java.replace(/java\.exe$/, 'javaw.exe'), args, { cwd: gameDir, detached: true, stdio: ['ignore', log, log] });
  fs.closeSync(log);
  await new Promise((resolve, reject) => {
    child.once('spawn', resolve);
    child.once('error', reject);
  });
  child.unref();
  child.once('exit', onExit);
  return child;
}

module.exports = { installGame, buildCommand, startGame, allowed, libraryKey };
