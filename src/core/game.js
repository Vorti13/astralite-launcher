'use strict';
// Installation de Java, de Minecraft et de Forge, puis construction de la ligne de commande.
const fsp = require('node:fs/promises');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { fetchJson, download, downloadMissing, sizeOf } = require('./download');

const VERSIONS = 'https://piston-meta.mojang.com/mc/game/version_manifest_v2.json';
const RUNTIMES =
  'https://launchermeta.mojang.com/v1/products/java-runtime/2ec0cc96c44e5a76b9c8b7c39df7210883d12871/all.json';
const JAVA_COMPONENT = 'java-runtime-gamma'; // Java 17, exigé par Minecraft 1.20.1

const readJson = async (file) => JSON.parse(await fsp.readFile(file, 'utf8'));
const forgeId = (pack) => `${pack.minecraft}-forge-${pack.forge.version}`;

async function installJava(dir, onProgress) {
  const java = path.join(dir, 'bin', 'java.exe');
  const marker = path.join(dir, '.complet');
  if ((await sizeOf(marker)) >= 0 && (await sizeOf(java)) > 0) return java;
  const [runtime] = (await fetchJson(RUNTIMES))['windows-x64'][JAVA_COMPONENT];
  const { files } = await fetchJson(runtime.manifest.url);
  const wanted = Object.entries(files)
    .filter(([, f]) => f.type === 'file')
    .map(([name, f]) => ({ dest: path.join(dir, name), ...f.downloads.raw }));
  await downloadMissing(wanted, onProgress);
  await fsp.writeFile(marker, runtime.version.name);
  return java;
}

function ruleMatches(rule, features) {
  if (rule.os) {
    if (rule.os.name && rule.os.name !== 'windows') return false;
    if (rule.os.arch && rule.os.arch !== 'x64') return false;
  }
  return Object.entries(rule.features ?? {}).every(([key, value]) => Boolean(features[key]) === value);
}

function allowed(rules, features = {}) {
  if (!rules) return true;
  let result = false;
  for (const rule of rules) if (ruleMatches(rule, features)) result = rule.action === 'allow';
  return result;
}

function libraryFiles(version, librariesDir) {
  return version.libraries
    .filter((lib) => allowed(lib.rules) && lib.downloads?.artifact)
    .map((lib) => ({ name: lib.name, dest: path.join(librariesDir, lib.downloads.artifact.path), ...pick(lib.downloads.artifact) }));
}
const pick = ({ url, sha1, size }) => ({ url, sha1, size });

async function installMinecraft(root, pack, onProgress) {
  const id = pack.minecraft;
  const jsonFile = path.join(root, 'versions', id, `${id}.json`);
  if ((await sizeOf(jsonFile)) < 0) {
    const entry = (await fetchJson(VERSIONS)).versions.find((v) => v.id === id);
    if (!entry) throw new Error(`Minecraft ${id} est introuvable chez Mojang.`);
    await download({ url: entry.url, dest: jsonFile, sha1: entry.sha1 });
  }
  const version = await readJson(jsonFile);
  const indexFile = path.join(root, 'assets', 'indexes', `${version.assetIndex.id}.json`);
  await downloadMissing([{ dest: indexFile, ...pick(version.assetIndex) }]);
  const { objects } = await readJson(indexFile);
  const files = [
    { dest: path.join(root, 'versions', id, `${id}.jar`), ...pick(version.downloads.client) },
    ...libraryFiles(version, path.join(root, 'libraries')),
    ...Object.values(objects).map(({ hash, size }) => ({
      dest: path.join(root, 'assets', 'objects', hash.slice(0, 2), hash),
      url: `https://resources.download.minecraft.net/${hash.slice(0, 2)}/${hash}`,
      sha1: hash,
      size,
    })),
  ];
  await downloadMissing(files, onProgress, 24);
}

function run(command, args, cwd) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd, windowsHide: true });
    let tail = '';
    const keep = (data) => (tail = (tail + data).slice(-3000));
    child.stdout.on('data', keep);
    child.stderr.on('data', keep);
    child.on('error', reject);
    child.on('close', (code) => (code === 0 ? resolve() : reject(new Error(`L'installation de Forge a échoué (code ${code}).\n${tail}`))));
  });
}

async function forgeInstaller(cacheDir, pack) {
  const name = `forge-${pack.minecraft}-${pack.forge.version}-installer.jar`;
  const dest = path.join(cacheDir, name);
  const url = `https://maven.minecraftforge.net/net/minecraftforge/forge/${pack.minecraft}-${pack.forge.version}/${name}`;
  await downloadMissing([{ dest, url, sha1: pack.forge.installerSha1 }]);
  return dest;
}

async function installForge(root, pack, java, onProgress) {
  const id = forgeId(pack);
  const dir = path.join(root, 'versions', id);
  const jsonFile = path.join(dir, `${id}.json`);
  const marker = path.join(dir, '.complet');
  if ((await sizeOf(marker)) < 0) {
    const installer = await forgeInstaller(path.join(root, 'cache'), pack);
    // L'installateur de Forge refuse de travailler sans ce fichier du launcher officiel.
    const profiles = path.join(root, 'launcher_profiles.json');
    if ((await sizeOf(profiles)) < 0) await fsp.writeFile(profiles, '{"profiles":{}}');
    await run(java, ['-jar', installer, '--installClient', root], path.join(root, 'cache'));
    await fsp.writeFile(marker, '');
  }
  const version = await readJson(jsonFile);
  const files = libraryFiles(version, path.join(root, 'libraries')).filter((f) => f.url);
  await downloadMissing(files, onProgress);
  // Forge attend le jar du jeu sous le nom de sa propre version (voir ignoreList dans ses arguments).
  const jar = path.join(dir, `${id}.jar`);
  if ((await sizeOf(jar)) <= 0) await fsp.copyFile(path.join(root, 'versions', pack.minecraft, `${pack.minecraft}.jar`), jar);
}

const libraryKey = (name) => {
  const [group, artifact, , classifier = ''] = name.split(':');
  return `${group}:${artifact}:${classifier}`;
};

async function buildCommand({ root, pack, gameDir, session, ramMb, server, launcherVersion }) {
  const id = forgeId(pack);
  const vanilla = await readJson(path.join(root, 'versions', pack.minecraft, `${pack.minecraft}.json`));
  const forge = await readJson(path.join(root, 'versions', id, `${id}.json`));
  const libraries = path.join(root, 'libraries');
  const natives = path.join(root, 'natives');
  await fsp.mkdir(natives, { recursive: true });
  await fsp.mkdir(gameDir, { recursive: true });

  const byKey = new Map();
  for (const lib of [...libraryFiles(forge, libraries), ...libraryFiles(vanilla, libraries)]) {
    if (!byKey.has(libraryKey(lib.name))) byKey.set(libraryKey(lib.name), lib.dest);
  }
  const classpath = [...byKey.values(), path.join(root, 'versions', id, `${id}.jar`)].join(path.delimiter);
  const features = { is_quick_play_multiplayer: Boolean(server) };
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
    assets_root: path.join(root, 'assets'),
    assets_index_name: vanilla.assetIndex.id,
    natives_directory: natives,
    library_directory: libraries,
    classpath_separator: path.delimiter,
    classpath,
    launcher_name: 'Astralite',
    launcher_version: launcherVersion,
    quickPlayMultiplayer: server ?? '',
  };
  const expand = (list) =>
    list
      .flatMap((arg) => (typeof arg === 'string' ? arg : allowed(arg.rules, features) ? arg.value : []))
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

async function installGame(root, pack, onStep) {
  const step = (label, from, to) => {
    onStep(label, from);
    return (fraction) => onStep(label, from + (to - from) * fraction);
  };
  const java = await installJava(path.join(root, 'java'), step('Installation de Java', 0, 0.15));
  await installMinecraft(root, pack, step('Téléchargement de Minecraft', 0.15, 0.6));
  await installForge(root, pack, java, step('Installation de Forge', 0.6, 0.7));
  return java;
}

module.exports = { installGame, installJava, forgeInstaller, buildCommand, run, allowed, libraryKey };
