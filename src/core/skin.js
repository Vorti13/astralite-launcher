'use strict';
// Skin public d'un joueur, demandé directement aux serveurs de Mojang.
const { fetchOk, fetchJson } = require('./download');

/** Renvoie l'image du skin, ou null si le joueur garde celui par défaut. */
async function fetchSkin(uuid) {
  const profile = await fetchJson(`https://sessionserver.mojang.com/session/minecraft/profile/${uuid}`, { timeout: 8000 });
  const property = profile.properties?.find((p) => p.name === 'textures');
  const url = property && JSON.parse(Buffer.from(property.value, 'base64').toString('utf8')).textures?.SKIN?.url;
  if (!url) return null;
  // Mojang donne encore des adresses en http.
  const { host, pathname } = new URL(url);
  if (host !== 'textures.minecraft.net') throw new Error('Adresse de skin inattendue.');
  return Buffer.from(await (await fetchOk(`https://${host}${pathname}`, { timeout: 8000 })).arrayBuffer());
}

module.exports = { fetchSkin };
