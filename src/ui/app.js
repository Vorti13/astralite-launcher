'use strict';
const $ = (id) => document.getElementById(id);
let state;
let preparing = false;

function notify(text, action) {
  $('notice-text').textContent = text;
  $('notice-action').hidden = !action;
  if (action) {
    $('notice-action').textContent = action.label;
    $('notice-action').onclick = action.run;
  }
  $('notice').hidden = false;
}

const guard = (task) => async (...args) => {
  try {
    await task(...args);
  } catch (error) {
    notify(error.message);
  }
};

const selected = () => state.variants.find((v) => v.id === state.variant);

function renderVariants() {
  document.querySelectorAll('.variant').forEach((node) => node.remove());
  for (const variant of state.variants) {
    const label = document.createElement('label');
    label.className = 'variant';
    const input = Object.assign(document.createElement('input'), { type: 'radio', name: 'variant', value: variant.id });
    input.checked = variant.id === state.variant;
    input.addEventListener('change', guard(async () => {
      state.variant = variant.id;
      renderRam();
      await launcher.selectVariant(variant.id);
    }));
    const image = Object.assign(document.createElement('img'), { src: `${variant.id}.svg`, alt: '' });
    image.onerror = () => image.remove();
    const text = document.createElement('div');
    const name = Object.assign(document.createElement('strong'), { textContent: variant.name });
    const description = Object.assign(document.createElement('span'), { textContent: variant.description });
    text.append(name, description);
    label.append(input, image, text);
    $('variants').append(label);
  }
}

function renderRam() {
  const variant = selected();
  $('ram').max = state.maxRamGb;
  $('ram').value = variant.ramGb;
  $('ram-value').textContent = `${variant.ramGb} Go`;
  $('ram-hint').textContent = `Conseillé : ${variant.defaultRamGb} Go. Ton PC a ${state.totalRamGb} Go.`;
}

function renderPlay() {
  $('play').disabled = preparing;
  $('play').textContent = preparing ? 'Préparation…' : 'Jouer';
  $('ram').disabled = preparing;
  document.querySelectorAll('.variant input').forEach((input) => (input.disabled = preparing));
}

async function renderServer() {
  const line = $('server');
  if (!state.server.address) {
    line.textContent = 'Le serveur ouvrira bientôt';
    return;
  }
  const status = await launcher.ping().catch(() => ({ online: false }));
  line.className = `server ${status.online ? 'online' : 'offline'}`;
  const players = status.players > 1 ? 'joueurs' : 'joueur';
  line.textContent = status.online ? `Serveur en ligne, ${status.players} ${players} sur ${status.max}` : 'Serveur hors ligne';
}

async function renderNews() {
  const news = await launcher.news().catch(() => []);
  $('news').replaceChildren(
    ...news.map(({ title, date, text }) => {
      const article = document.createElement('article');
      const time = Object.assign(document.createElement('time'), { dateTime: date });
      time.textContent = new Date(`${date}T12:00`).toLocaleDateString('fr-FR', { day: 'numeric', month: 'long', year: 'numeric' });
      article.append(
        Object.assign(document.createElement('h3'), { textContent: title }),
        time,
        Object.assign(document.createElement('p'), { textContent: text }),
      );
      return article;
    }),
  );
  if (!news.length) $('news').textContent = 'Rien de nouveau pour le moment.';
}

$('ram').addEventListener('input', () => ($('ram-value').textContent = `${$('ram').value} Go`));
$('ram').addEventListener('change', guard(async () => {
  selected().ramGb = Number($('ram').value);
  await launcher.setRam(state.variant, $('ram').value);
}));

$('folder').addEventListener('click', guard(() => launcher.openFolder(state.variant)));
$('notice-close').addEventListener('click', () => ($('notice').hidden = true));

$('play').addEventListener('click', guard(async () => {
  $('notice').hidden = true;
  preparing = true;
  renderPlay();
  // Le panneau n'apparaît que si la préparation dure : un jeu déjà à jour ne fait pas clignoter la fenêtre.
  const waiting = setTimeout(() => showLoading(), 1200);
  try {
    await launcher.play(state.variant);
    notify("Le launcher officiel s'ouvre. Choisis le profil « Astralite » à côté du bouton Jouer, puis lance le jeu.");
  } finally {
    clearTimeout(waiting);
    await hideLoading();
    preparing = false;
    renderPlay();
  }
}));

// Panneau de téléchargement, commun à l'installation du jeu et à la mise à jour du launcher.
const loading = { title: 'Préparation du jeu', step: '', fraction: 0, done: 0, total: 0 };
let sample; // début de l'étape en cours, pour estimer le temps restant

function remaining({ step, done, total }) {
  if (!total || done >= total) return '';
  if (sample?.step !== step || sample.total !== total) sample = { step, total, done, at: Date.now() };
  const mo = (bytes) => Math.round(bytes / 2 ** 20);
  const size = `${mo(done)} Mo sur ${mo(total)} Mo`;
  const seconds = (Date.now() - sample.at) / 1000;
  if (seconds < 2 || done <= sample.done) return size;
  const left = ((total - done) * seconds) / (done - sample.done);
  return `${size}, encore ${left < 90 ? `${Math.max(5, Math.ceil(left / 5) * 5)} secondes` : `${Math.ceil(left / 60)} minutes`} environ`;
}

function renderLoading() {
  if (!$('blocks').children.length) $('blocks').append(...Array.from({ length: 20 }, () => document.createElement('i')));
  const percent = Math.floor(loading.fraction * 100);
  $('loading-title').textContent = loading.title;
  $('loading-percent').textContent = `${percent} %`;
  $('blocks').setAttribute('aria-valuenow', percent);
  [...$('blocks').children].forEach((block, i) => block.classList.toggle('posed', i < Math.floor(percent / 5)));
  $('loading-step').textContent = loading.step;
  $('loading-detail').textContent = remaining(loading);
}

function showLoading() {
  if (!$('loading').hidden) return;
  document.body.classList.add('busy');
  $('loading').hidden = false;
  renderLoading();
  launcher.compact(true).catch(() => {});
}

async function hideLoading() {
  Object.assign(loading, { title: 'Préparation du jeu', step: '', fraction: 0, done: 0, total: 0 });
  if ($('loading').hidden) return;
  $('loading').hidden = true;
  document.body.classList.remove('busy');
  await launcher.compact(false).catch(() => {});
}

launcher.on('progress', ({ label, fraction, done, total }) => {
  Object.assign(loading, { step: label, fraction, done, total });
  renderLoading();
});

launcher.on('update', guard(async ({ phase, version, fraction, done, total }) => {
  const offer = () => notify(`La version ${version} du launcher est prête.`, { label: 'Redémarrer et installer', run: guard(() => launcher.installUpdate()) });
  if (phase === 'ready') return offer();
  if (preparing) return;
  if (phase === 'error') {
    if ($('loading').hidden) return;
    await hideLoading();
    return notify("La mise à jour n'a pas abouti. Elle sera réessayée au prochain démarrage.");
  }
  Object.assign(loading, phase === 'install'
    ? { step: 'Installation, le launcher va redémarrer', fraction: 1, done: 0, total: 0 }
    : { step: 'Téléchargement de la nouvelle version', fraction, done, total });
  loading.title = `Mise à jour ${version}`;
  showLoading();
  renderLoading();
}));

guard(async () => {
  state = await launcher.state();
  renderVariants();
  renderRam();
  $('version').textContent = `Launcher ${state.version}, Minecraft ${state.minecraft}`;
  renderPlay();
  renderServer();
  renderNews();
  setInterval(renderServer, 60000);
})();

// La vidéo et les étoiles s'arrêtent dès que la fenêtre n'est plus au premier plan, pour laisser le PC au jeu.
const reduced = matchMedia('(prefers-reduced-motion: reduce)');
function animate() {
  const moving = document.hasFocus() && !reduced.matches;
  document.body.classList.toggle('calme', !moving);
  if (moving) $('fond').play().catch(() => {});
  else $('fond').pause();
}
for (const event of ['focus', 'blur']) window.addEventListener(event, animate);
reduced.addEventListener('change', animate);
animate();
