'use strict';
// État d'un serveur Minecraft, par le protocole « Server List Ping ».
const net = require('node:net');
const dns = require('node:dns/promises');

function varint(value) {
  const bytes = [];
  let rest = value >>> 0;
  do {
    bytes.push((rest & 0x7f) | (rest > 0x7f ? 0x80 : 0));
    rest >>>= 7;
  } while (rest);
  return Buffer.from(bytes);
}

/** Renvoie [valeur, position suivante], ou null si le tampon est incomplet. */
function readVarint(buffer, offset) {
  let value = 0;
  for (let i = 0; i < 5; i++) {
    if (offset + i >= buffer.length) return null;
    const byte = buffer[offset + i];
    value |= (byte & 0x7f) << (7 * i);
    if (!(byte & 0x80)) return [value >>> 0, offset + i + 1];
  }
  throw new Error('Réponse illisible');
}

const packet = (...parts) => {
  const body = Buffer.concat(parts);
  return Buffer.concat([varint(body.length), body]);
};

function parseStatus(buffer) {
  const length = readVarint(buffer, 0);
  if (!length || buffer.length < length[1] + length[0]) return null;
  const id = readVarint(buffer, length[1]);
  const size = readVarint(buffer, id[1]);
  return JSON.parse(buffer.subarray(size[1], size[1] + size[0]).toString('utf8'));
}

function splitAddress(address) {
  const [host, port] = address.trim().split(':');
  return { host, port: port ? Number(port) : null };
}

async function resolve(address) {
  const { host, port } = splitAddress(address);
  if (port) return { host, port };
  if (!net.isIP(host)) {
    const [record] = await dns.resolveSrv(`_minecraft._tcp.${host}`).catch(() => []);
    if (record) return { host: record.name, port: record.port };
  }
  return { host, port: 25565 };
}

async function ping(address, timeout = 5000) {
  const { host, port } = await resolve(address);
  return new Promise((done) => {
    let buffer = Buffer.alloc(0);
    const socket = net.connect({ host, port });
    const finish = (result) => {
      socket.destroy();
      done(result);
    };
    socket.setTimeout(timeout, () => finish({ online: false }));
    socket.on('error', () => finish({ online: false }));
    socket.on('close', () => done({ online: false }));
    socket.on('connect', () => {
      const name = Buffer.from(host);
      const portBytes = Buffer.alloc(2);
      portBytes.writeUInt16BE(port);
      socket.write(packet(varint(0), varint(763), varint(name.length), name, portBytes, varint(1)));
      socket.write(packet(varint(0)));
    });
    socket.on('data', (chunk) => {
      buffer = Buffer.concat([buffer, chunk]);
      if (buffer.length > 4_000_000) return finish({ online: false });
      try {
        const status = parseStatus(buffer);
        if (status) finish({ online: true, players: status.players?.online ?? 0, max: status.players?.max ?? 0 });
      } catch {
        finish({ online: false });
      }
    });
  });
}

module.exports = { ping, varint, readVarint, parseStatus, packet, splitAddress };
