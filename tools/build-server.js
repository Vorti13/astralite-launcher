'use strict';
// Prépare le dossier "serveur" : Forge, les mods communs aux deux versions et leurs configs.
// Relancer cette commande après une mise à jour du pack : le monde et les réglages sont conservés.
// Usage : npm run server
const fsp = require('node:fs/promises');
const path = require('node:path');
const { loadPack, syncPack } = require('../src/core/pack');
const { installJava, forgeInstaller, run } = require('../src/core/game');
const { sizeOf } = require('../src/core/download');

const root = path.join(__dirname, '..');
const dir = process.argv[2] ? path.resolve(process.argv[2]) : path.join(root, 'serveur');
const bundledDir = path.join(root, 'pack');
const cacheDir = path.join(root, '.cache');

const PROPERTIES = `motd=Astralite
server-port=25565
online-mode=true
white-list=true
enforce-whitelist=true
allow-flight=true
difficulty=normal
max-players=20
view-distance=8
simulation-distance=6
spawn-protection=0
max-tick-time=180000
`;

const START = `@echo off
cd /d "%~dp0"
title Serveur Astralite
if not exist java\\bin\\java.exe (
  echo Java 17 est introuvable dans le dossier "java".
  pause
  exit /b 1
)
set "PATH=%~dp0java\\bin;%PATH%"
call run.bat nogui
`;

async function writeOnce(file, text) {
  if ((await sizeOf(file)) < 0) await fsp.writeFile(file, text);
}

(async () => {
  const { pack } = await loadPack({ bundledDir, cacheDir });
  await fsp.mkdir(dir, { recursive: true });
  console.log('Java 17…');
  const java = await installJava(path.join(dir, 'java'), () => {});
  const marker = path.join(dir, '.forge');
  const installed = await fsp.readFile(marker, 'utf8').catch(() => '');
  if (installed !== pack.forge.version) {
    console.log(`Forge ${pack.forge.version}…`);
    const installer = await forgeInstaller(cacheDir, pack);
    await run(java, ['-jar', installer, '--installServer', dir], cacheDir);
    await fsp.writeFile(marker, pack.forge.version);
    await fsp.writeFile(path.join(dir, 'user_jvm_args.txt'), '-Xms4G\n-Xmx8G\n');
  }
  console.log('Mods…');
  const serverPack = { ...pack, files: pack.files.filter((f) => f.server).map((f) => ({ ...f, variants: ['serveur'] })) };
  console.log(await syncPack({ pack: serverPack, variant: 'serveur', gameDir: dir, sources: { bundledDir, cacheDir } }));
  await writeOnce(path.join(dir, 'server.properties'), PROPERTIES);
  await fsp.writeFile(path.join(dir, 'Demarrer le serveur.bat'), START.replace(/\n/g, '\r\n'));
  console.log(`Dossier prêt : ${dir}`);
})().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
