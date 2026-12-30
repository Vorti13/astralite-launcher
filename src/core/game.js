'use strict';
// Installation de Java et de Forge.
const fsp = require('node:fs/promises');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { fetchJson, downloadMissing, sha1File, sizeOf } = require('./download');

const RUNTIMES =
  'https://launchermeta.mojang.com/v1/products/java-runtime/2ec0cc96c44e5a76b9c8b7c39df7210883d12871/all.json';
const VERSIONS = 'https://piston-meta.mojang.com/mc/game/version_manifest_v2.json';
const JAVA_COMPONENT = 'java-runtime-gamma'; // Java 17, exigé par Minecraft 1.20.1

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

function run(command, args, cwd) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd, windowsHide: true });
    let tail = '';
    const keep = (data) => (tail = (tail + data).slice(-3000));
    child.stdout.on('data', keep);
    child.stderr.on('data', keep);
    child.on('error', reject);
    child.on('close', (code) => (code === 0 ? resolve() : reject(Object.assign(new Error(`${path.basename(command)} a échoué (code ${code}).`), { output: tail }))));
  });
}

async function forgeInstaller(cacheDir, pack) {
  const name = `forge-${pack.minecraft}-${pack.forge.version}-installer.jar`;
  const dest = path.join(cacheDir, name);
  const url = `https://maven.minecraftforge.net/net/minecraftforge/forge/${pack.minecraft}-${pack.forge.version}/${name}`;
  await downloadMissing([{ dest, url, sha1: pack.forge.installerSha1 }]);
  return dest;
}

/** Télécharge un fichier absent, ou dont l'empreinte est mauvaise. */
async function ensure(file) {
  if ((await sizeOf(file.dest)) >= 0 && (await sha1File(file.dest)) !== file.sha1) await fsp.rm(file.dest);
  await downloadMissing([file]);
}

/**
 * Place Minecraft dans le dossier avant de lancer l'installateur de Forge.
 * S'il le télécharge lui-même, il ne le vérifie pas, et garde pour toujours un fichier incomplet.
 */
async function installVanilla(dir, minecraft) {
  const { versions } = await fetchJson(VERSIONS);
  const { url, sha1 } = versions.find((v) => v.id === minecraft);
  const base = path.join(dir, 'versions', minecraft, minecraft);
  await ensure({ dest: `${base}.json`, url, sha1 });
  const { client } = JSON.parse(await fsp.readFile(`${base}.json`, 'utf8')).downloads;
  await ensure({ dest: `${base}.jar`, url: client.url, sha1: client.sha1, size: client.size });
}

/** Copie les fichiers absents ou de taille différente. */
async function copyTree(from, to) {
  await fsp.mkdir(to, { recursive: true });
  for (const entry of await fsp.readdir(from, { withFileTypes: true })) {
    const source = path.join(from, entry.name);
    const dest = path.join(to, entry.name);
    if (entry.isDirectory()) await copyTree(source, dest);
    else if ((await sizeOf(dest)) !== (await sizeOf(source))) await fsp.copyFile(source, dest);
  }
}

/** Installe Forge dans notre dossier, jamais directement dans .minecraft : son installateur y modifierait les profils du joueur. */
async function stageForge(root, pack, onStep) {
  const id = forgeId(pack);
  const staging = path.join(root, 'forge', id);
  const marker = path.join(staging, '.complet');
  if ((await sizeOf(marker)) < 0) {
    onStep('Installation de Java', 0);
    const java = await installJava(path.join(root, 'java'), (f, done, total) => onStep('Installation de Java', f * 0.2, done, total));
    onStep('Installation de Forge', 0.2);
    const cache = path.join(root, 'cache');
    const installer = await forgeInstaller(cache, pack);
    const attempt = async () => {
      await installVanilla(staging, pack.minecraft);
      await fsp.writeFile(path.join(staging, 'launcher_profiles.json'), '{"profiles":{}}');
      await run(java, ['-jar', installer, '--installClient', staging], cache);
    };
    try {
      await attempt();
    } catch (error) {
      if (!error.output) throw error;
      // Un autre fichier est peut-être abîmé : on repart d'un dossier vide, une seule fois.
      await fsp.rm(staging, { recursive: true, force: true });
      await attempt().catch(async (second) => {
        if (!second.output) throw second;
        const log = path.join(root, 'erreur-forge.txt');
        await fsp.writeFile(log, second.output);
        throw new Error(`L'installation de Forge a échoué deux fois. Vérifie ta connexion et qu'il reste au moins 5 Go sur ton disque, puis réessaie. Si ça continue, envoie le fichier ${log}.`);
      });
    }
    await fsp.writeFile(marker, '');
  }
  onStep('Installation de Forge', 0.35);
  return { id, dir: staging };
}

/** Installe Forge, puis le copie dans .minecraft pour le launcher officiel. */
async function installForge(root, minecraftDir, pack, onStep) {
  const { id, dir: staging } = await stageForge(root, pack, onStep);
  await copyTree(path.join(staging, 'libraries'), path.join(minecraftDir, 'libraries'));
  const version = path.join('versions', id);
  await copyTree(path.join(staging, version), path.join(minecraftDir, version));
  return id;
}

module.exports = { installForge, stageForge, installVanilla, installJava, forgeInstaller, run, copyTree };
