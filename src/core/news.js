'use strict';
// Nouveautés tirées toutes seules de GitHub : les envois qui changent le pack, et les versions publiées du launcher.
const fsp = require('node:fs/promises');
const path = require('node:path');
const { fetchJson } = require('./download');

// Avant cette date, les nouveautés sont écrites à la main dans pack/news.json.
const SINCE = '2026-12-31T00:00:00Z';

const day = (at) => new Date(at).toLocaleDateString('sv-SE'); // AAAA-MM-JJ, à l'heure du joueur

/** « Pack : ajout de JEI » devient « Ajout de JEI ». */
function packLine(message) {
  const text = message.split('\n')[0].trim().replace(/^pack\s*:\s*/i, '');
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** Les lignes de la note de version, sans la mise en forme ni la consigne d'installation de la fin. */
function releaseLines(body) {
  const lines = (body ?? '').split('\n').map((line) => line
    .trim()
    .replace(/^([-*]|#+)\s+/, '')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/\*\*|`/g, ''));
  const end = lines.findIndex((line) => /^(installation|télécharge)(?!\p{L})/iu.test(line));
  return (end < 0 ? lines : lines.slice(0, end)).filter(Boolean);
}

/** Un article par jour pour le modpack et un par version du launcher, du plus récent au plus ancien. */
function buildNews(packCommits, releases) {
  const days = new Map();
  const commits = packCommits.map(({ commit }) => ({ at: Date.parse(commit.committer.date), message: commit.message }));
  for (const { at, message } of commits.sort((a, b) => b.at - a.at)) {
    const date = day(at);
    if (!days.has(date)) days.set(date, { title: 'Modpack', date, at, items: [] });
    days.get(date).items.push({ text: packLine(message) });
  }
  const versions = releases
    .filter((r) => !r.draft && !r.prerelease && r.published_at >= SINCE)
    .map((r) => {
      const at = Date.parse(r.published_at);
      return { title: `Launcher ${r.tag_name.replace(/^v/, '')}`, date: day(at), at, items: releaseLines(r.body).map((text) => ({ text })) };
    });
  return [...days.values(), ...versions]
    .sort((a, b) => b.at - a.at)
    .map(({ at, ...article }) => ({ ...article, summary: article.items[0]?.text ?? article.title }));
}

/** Lit GitHub ; sans réseau, ou si GitHub limite les demandes, reprend la dernière liste connue. */
async function fetchNews(repo, cacheDir) {
  const cached = path.join(cacheDir, 'nouveautes.json');
  try {
    const get = (query) => fetchJson(`https://api.github.com/repos/${repo}/${query}`, { timeout: 8000 });
    const news = buildNews(...await Promise.all([
      get(`commits?path=pack/pack.json&since=${SINCE}&per_page=100`),
      get('releases?per_page=100'),
    ]));
    await fsp.mkdir(cacheDir, { recursive: true });
    await fsp.writeFile(cached, JSON.stringify(news));
    return news;
  } catch (error) {
    console.error('nouveautés', error.message);
    return fsp.readFile(cached, 'utf8').then(JSON.parse).catch(() => []);
  }
}

module.exports = { buildNews, fetchNews };
