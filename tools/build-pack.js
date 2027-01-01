'use strict';
// Fabrique pack/pack.json à partir de l'instance CurseForge de référence.
// Usage : npm run pack            (réglages dans tools/pack.config.json)
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const root = path.join(__dirname, '..');
const config = JSON.parse(fs.readFileSync(path.join(__dirname, 'pack.config.json'), 'utf8'));
const instance = config.instance.replace('%USERPROFILE%', process.env.USERPROFILE);
const out = path.join(root, 'pack');
const instanceJson = JSON.parse(fs.readFileSync(path.join(instance, 'minecraftinstance.json'), 'utf8').replace(/^\uFEFF/, ''));

const sha1 = (data) => crypto.createHash('sha1').update(data).digest('hex');
const all = config.variants.map((v) => v.id);
const matches = (list, name) => list.some((prefix) => name.toLowerCase().startsWith(prefix.toLowerCase()));

fs.rmSync(path.join(out, 'files'), { recursive: true, force: true });

const files = [];
function addLocal(relative, data, extra) {
  const src = `files/${extra.folder ?? 'commun'}/${relative}`;
  delete extra.folder;
  fs.mkdirSync(path.dirname(path.join(out, src)), { recursive: true });
  fs.writeFileSync(path.join(out, src), data);
  files.push({ path: relative, src, sha1: sha1(data), size: data.length, ...extra });
}

const addons = new Map(instanceJson.installedAddons.map((a) => [a.installedFile.fileName, a]));
const warnings = [];
for (const folder of ['mods', 'resourcepacks', 'shaderpacks']) {
  // Les mods faits maison viennent de leur propre dossier, où leurs nouvelles versions arrivent en premier.
  const own = folder === 'mods' && config.ownModsDir?.replace('%USERPROFILE%', process.env.USERPROFILE);
  const names = new Map(fs.readdirSync(path.join(instance, folder)).map((n) => [n, path.join(instance, folder)]));
  if (own) {
    for (const name of names.keys()) if (matches(config.ownFiles, name)) names.delete(name);
    for (const name of fs.readdirSync(own)) if (matches(config.ownFiles, name)) names.set(name, own);
  }
  for (const name of [...names.keys()].sort()) {
    if (!/\.(jar|zip)$/i.test(name) || matches(config.ignore, name)) continue;
    const data = fs.readFileSync(path.join(names.get(name), name));
    // Les shaders sont proposés partout ; Soft les laisse éteints au départ.
    const visual = folder === 'resourcepacks' || matches(config.detailOnly, name);
    const extra = {
      policy: 'sync',
      variants: visual ? all.filter((id) => id !== 'soft') : all,
      server: folder === 'mods' && !visual && !matches(config.clientOnly, name),
    };
    const addon = addons.get(name);
    const url = addon?.installedFile.downloadUrl ?? config.links[name];
    if (url) {
      files.push({ path: `${folder}/${name}`, url, sha1: sha1(data), size: data.length, ...extra });
    } else if (matches(config.ownFiles, name)) {
      addLocal(`${folder}/${name}`, data, extra);
    } else {
      warnings.push(`${name} n'a pas de lien CurseForge et n'est ni dans "links" ni dans "ownFiles" : ignoré.`);
    }
  }
}

// Mods téléchargés par leur lien, absents de l'instance CurseForge.
for (const { name, url, sha1, size, server } of config.downloads) {
  files.push({ path: `mods/${name}`, url, sha1, size, policy: 'sync', variants: all, server });
}

// Mods fabriqués pour ce pack, absents de l'instance CurseForge.
for (const name of config.clientExtras) {
  addLocal(`mods/${name}`, fs.readFileSync(path.join(root, 'mods-maison', name)), { policy: 'sync', variants: all, server: false });
}

for (const relative of config.configs.sync) {
  addLocal(`config/${relative}`, fs.readFileSync(path.join(instance, 'config', relative)), { policy: 'sync', variants: all, server: true });
}
for (const relative of config.configs.once) {
  addLocal(`config/${relative}`, fs.readFileSync(path.join(instance, 'config', relative)), { policy: 'once', variants: all, server: false });
}
// Réglages imposés aux joueurs, écrits dans tools/pack.config.json.
// dynamic_fps : sous 15 images/s, le mod saute des images et la fenêtre fait des flashs blancs hors focus.
for (const [relative, lines] of Object.entries(config.clientFiles)) {
  addLocal(relative, Buffer.from(lines.join('\n') + '\n'), { policy: 'sync', variants: all, server: false });
}
for (const variant of config.variants) {
  for (const [relative, lines] of Object.entries(variant.defaults)) {
    addLocal(relative, Buffer.from(lines.join('\n') + '\n'), { folder: variant.id, policy: 'once', variants: [variant.id], server: false });
  }
}

const pack = {
  formatVersion: 1,
  minecraft: instanceJson.gameVersion,
  forge: { version: instanceJson.baseModLoader.name.replace('forge-', ''), installerSha1: config.forgeInstallerSha1 },
  server: config.server,
  variants: config.variants.map(({ defaults, ...variant }) => variant),
  files,
};
fs.writeFileSync(path.join(out, 'pack.json'), JSON.stringify(pack, null, 1));

for (const id of all) {
  const list = files.filter((f) => f.variants.includes(id));
  const mo = Math.round(list.reduce((s, f) => s + f.size, 0) / 1e6);
  console.log(`${id} : ${list.filter((f) => f.path.startsWith('mods/')).length} mods, ${list.length} fichiers, ${mo} Mo`);
}
console.log(`serveur : ${files.filter((f) => f.server && f.path.startsWith('mods/')).length} mods`);
warnings.forEach((w) => console.warn('ATTENTION :', w));
