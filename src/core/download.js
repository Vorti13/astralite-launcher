'use strict';
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');

async function sha1File(file) {
  const hash = crypto.createHash('sha1');
  for await (const chunk of fs.createReadStream(file)) hash.update(chunk);
  return hash.digest('hex');
}

async function sizeOf(file) {
  try {
    const stat = await fsp.stat(file);
    return stat.isFile() ? stat.size : -1;
  } catch {
    return -1;
  }
}

async function fetchOk(url, options = {}) {
  if (!url.startsWith('https://')) throw new Error(`Adresse refusée (https obligatoire) : ${url}`);
  const response = await fetch(url, { ...options, signal: options.signal ?? AbortSignal.timeout(options.timeout ?? 120000) });
  if (!response.ok) throw new Error(`HTTP ${response.status} pour ${url}`);
  return response;
}

async function fetchJson(url, options) {
  return (await fetchOk(url, options)).json();
}

/** Télécharge un fichier et ne le met en place que si sa taille et son empreinte sont bonnes. */
async function download({ url, dest, sha1, size }, onBytes = () => {}) {
  await fsp.mkdir(path.dirname(dest), { recursive: true });
  const part = `${dest}.${process.pid}.part`;
  let lastError;
  for (let attempt = 0; attempt < 4; attempt++) {
    let received = 0;
    try {
      if (attempt) await new Promise((r) => setTimeout(r, 600 * 2 ** attempt));
      const response = await fetchOk(url);
      const hash = crypto.createHash('sha1');
      const handle = await fsp.open(part, 'w');
      try {
        for await (const chunk of response.body) {
          hash.update(chunk);
          await handle.write(chunk);
          received += chunk.length;
          onBytes(chunk.length);
        }
      } finally {
        await handle.close();
      }
      if (size != null && received !== size) throw new Error(`Taille inattendue pour ${path.basename(dest)}`);
      if (sha1 && hash.digest('hex') !== sha1) throw new Error(`Fichier corrompu : ${path.basename(dest)}`);
      await fsp.rename(part, dest);
      return;
    } catch (error) {
      lastError = error;
      onBytes(-received);
      await fsp.rm(part, { force: true });
    }
  }
  throw new Error(`Téléchargement impossible : ${path.basename(dest)} (${lastError.message})`);
}

/** Exécute `worker` sur chaque élément, avec un nombre limité de tâches simultanées. */
async function pool(items, limit, worker) {
  let next = 0;
  let failed = false;
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (next < items.length && !failed) {
        const item = items[next++];
        try {
          await worker(item);
        } catch (error) {
          failed = true;
          throw error;
        }
      }
    }),
  );
}

/** Télécharge les fichiers absents ou de mauvaise taille. onProgress reçoit une fraction de 0 à 1. */
async function downloadMissing(files, onProgress = () => {}, limit = 16) {
  const unique = [...new Map(files.map((f) => [f.dest, f])).values()];
  const missing = [];
  await pool(unique, 64, async (file) => {
    const size = await sizeOf(file.dest);
    if (size < 0 || (file.size != null && size !== file.size)) missing.push(file);
  });
  const total = missing.reduce((sum, f) => sum + (f.size ?? 0), 0);
  let done = 0;
  await pool(missing, limit, (file) =>
    download(file, (bytes) => {
      done += bytes;
      if (total) onProgress(Math.min(1, done / total), done, total);
    }),
  );
  onProgress(1);
  return missing.length;
}

module.exports = { sha1File, sizeOf, fetchOk, fetchJson, download, downloadMissing, pool };
