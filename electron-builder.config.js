'use strict';
// Le dépôt GitHub de src/config.json sert aussi à la mise à jour automatique du launcher.
const { githubRepo } = require('./src/config.json');
const [owner, repo] = githubRepo.split('/');

module.exports = {
  appId: 'fr.astralite.launcher',
  productName: 'Astralite',
  directories: { output: 'dist' },
  files: ['src/**', 'pack/**', 'package.json'],
  asarUnpack: ['pack/**'],
  win: { target: 'nsis', icon: 'src/ui/logo.ico' },
  nsis: { oneClick: true, perMachine: false, artifactName: 'Astralite-Installateur-${version}.${ext}' },
  publish: githubRepo ? [{ provider: 'github', owner, repo }] : null,
};