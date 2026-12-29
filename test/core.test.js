'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const net = require('node:net');
const path = require('node:path');
const crypto = require('node:crypto');
const { syncPack, safeJoin, checkPack } = require('../src/core/pack');
const { ping, packet, varint, readVarint, splitAddress } = require('../src/core/ping');
const { allowed, libraryKey } = require('../src/core/game');

function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'astralite-'));
  const bundledDir = path.join(dir, 'pack');
  const gameDir = path.join(dir, 'jeu');
  fs.mkdirSync(bundledDir);
  const file = (name, content, extra = {}) => {
    const src = crypto.randomUUID();
    fs.writeFileSync(path.join(bundledDir, src), content);
    const sha1 = crypto.createHash('sha1').update(content).digest('hex');
    return { path: name, src, sha1, size: Buffer.byteLength(content), policy: 'sync', variants: ['a'], ...extra };
  };
  const sync = (files) =>
    syncPack({ pack: { files }, variant: 'a', gameDir, sources: { bundledDir, cacheDir: path.join(dir, 'cache') } });
  const read = (name) => fs.readFileSync(path.join(gameDir, name), 'utf8');
  const exists = (name) => fs.existsSync(path.join(gameDir, name));
  return { file, sync, read, exists, gameDir };
}

test('un mod retiré du pack est supprimé, un fichier du joueur reste', async () => {
  const t = setup();
  await t.sync([t.file('mods/un.jar', '1'), t.file('mods/deux.jar', '2')]);
  fs.writeFileSync(path.join(t.gameDir, 'mods/perso.jar'), 'x');
  const result = await t.sync([t.file('mods/un.jar', '1')]);
  assert.deepEqual(result, { installed: 0, removed: 1 });
  assert.ok(t.exists('mods/un.jar') && t.exists('mods/perso.jar') && !t.exists('mods/deux.jar'));
});

test('un fichier abîmé ou mis à jour est remplacé', async () => {
  const t = setup();
  await t.sync([t.file('mods/un.jar', 'v1')]);
  fs.writeFileSync(path.join(t.gameDir, 'mods/un.jar'), 'cassé');
  await t.sync([t.file('mods/un.jar', 'v1')]);
  assert.equal(t.read('mods/un.jar'), 'v1');
  await t.sync([t.file('mods/un.jar', 'v2')]);
  assert.equal(t.read('mods/un.jar'), 'v2');
});

test("les réglages du joueur ne sont jamais écrasés, ni recréés s'il les supprime, ni effacés", async () => {
  const t = setup();
  const options = (text) => t.file('options.txt', text, { policy: 'once' });
  await t.sync([options('défaut')]);
  fs.writeFileSync(path.join(t.gameDir, 'options.txt'), 'perso');
  await t.sync([options('nouveau défaut')]);
  assert.equal(t.read('options.txt'), 'perso');
  await t.sync([]);
  assert.equal(t.read('options.txt'), 'perso');
});

test('si un fichier manque, le dossier de jeu reste intact', async () => {
  const t = setup();
  await t.sync([t.file('mods/un.jar', 'v1')]);
  const absent = { ...t.file('mods/x.jar', 'x'), src: 'inexistant' };
  await assert.rejects(t.sync([t.file('mods/un.jar', 'v2'), absent]));
  assert.equal(t.read('mods/un.jar'), 'v1');
});

test('le pack ne peut pas écrire hors du dossier du jeu', () => {
  for (const bad of ['../x', 'mods/../../x', 'C:\\Windows\\x', '/x', '']) assert.throws(() => safeJoin('C:\\jeu', bad), bad);
  assert.equal(safeJoin('C:\\jeu', 'mods/a.jar'), 'C:\\jeu\\mods\\a.jar');
  assert.throws(() => checkPack({ formatVersion: 2 }));
});

test('le vrai pack est cohérent', () => {
  const pack = checkPack(JSON.parse(fs.readFileSync(path.join(__dirname, '../pack/pack.json'), 'utf8')));
  for (const file of pack.files) {
    assert.match(file.sha1, /^[0-9a-f]{40}$/);
    assert.ok(file.src ? fs.existsSync(path.join(__dirname, '../pack', file.src)) : file.url.startsWith('https://edge.forgecdn.net/'), file.path);
    if (file.server) assert.ok(file.variants.length === pack.variants.length, `${file.path} est sur le serveur mais pas dans toutes les versions`);
  }
});

test('ping lit une réponse découpée en morceaux, et signale un serveur éteint', async () => {
  const json = Buffer.from(JSON.stringify({ players: { online: 3, max: 20 }, description: 'é'.repeat(300) }));
  const reply = packet(varint(0), varint(json.length), json);
  const server = net.createServer((socket) => {
    socket.on('error', () => {});
    socket.once('data', () => {
      socket.write(reply.subarray(0, 1));
      setTimeout(() => socket.write(reply.subarray(1, 50)), 20);
      setTimeout(() => socket.write(reply.subarray(50)), 40);
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address();
  assert.deepEqual(await ping(`127.0.0.1:${port}`), { online: true, players: 3, max: 20 });
  await new Promise((r) => server.close(r));
  assert.deepEqual(await ping(`127.0.0.1:${port}`), { online: false });
});

test('varint, adresses, règles et bibliothèques', () => {
  for (const n of [0, 127, 128, 25565, 2097151]) assert.equal(readVarint(varint(n), 0)[0], n);
  assert.deepEqual(splitAddress('jeu.fr:25570'), { host: 'jeu.fr', port: 25570 });
  assert.equal(allowed([{ action: 'allow', os: { name: 'osx' } }]), false);
  assert.equal(allowed([{ action: 'allow' }, { action: 'disallow', os: { name: 'osx' } }]), true);
  assert.equal(allowed([{ action: 'allow', features: { is_demo_user: true } }]), false);
  assert.notEqual(libraryKey('org.lwjgl:lwjgl:3.3.1'), libraryKey('org.lwjgl:lwjgl:3.3.1:natives-windows'));
});
