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
    const image = Object.assign(document.createElement('img'), { src: `${variant.id}.png`, alt: '' });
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
  const locked = preparing || state.playing;
  $('play').disabled = locked;
  $('play').textContent = state.playing ? 'Jeu en cours' : preparing ? 'Préparation…' : 'Jouer';
  $('progress').hidden = !preparing;
  $('ram').disabled = locked;
  document.querySelectorAll('.variant input').forEach((input) => (input.disabled = locked));
}

function renderAccount() {
  $('account-name').textContent = state.account ? state.account.name : '';
  $('login').hidden = Boolean(state.account);
  $('logout').hidden = !state.account;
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

async function login() {
  $('login').disabled = true;
  try {
    const next = await launcher.login();
    if (next) state = next;
  } finally {
    $('login').disabled = false;
    if ($('login-dialog').open) $('login-dialog').close();
    renderAccount();
  }
}

$('login').addEventListener('click', guard(login));
$('login-cancel').addEventListener('click', () => $('login-dialog').close());
$('login-dialog').addEventListener('close', () => launcher.cancelLogin());
$('logout').addEventListener('click', guard(async () => {
  state = await launcher.logout();
  renderAccount();
}));

$('ram').addEventListener('input', () => ($('ram-value').textContent = `${$('ram').value} Go`));
$('ram').addEventListener('change', guard(async () => {
  selected().ramGb = Number($('ram').value);
  await launcher.setRam(state.variant, $('ram').value);
}));

$('folder').addEventListener('click', guard(() => launcher.openFolder(state.variant)));
$('notice-close').addEventListener('click', () => ($('notice').hidden = true));

$('play').addEventListener('click', guard(async () => {
  $('notice').hidden = true;
  if (!state.account) await login();
  if (!state.account) return;
  preparing = true;
  renderPlay();
  try {
    await launcher.play(state.variant);
  } finally {
    preparing = false;
    // La session a pu expirer pendant la préparation : on relit l'état réel.
    state = await launcher.state();
    renderAccount();
    renderPlay();
  }
}));

launcher.on('progress', ({ label, fraction }) => {
  $('bar').style.width = `${Math.round(fraction * 100)}%`;
  $('progress-label').textContent = `${label}, ${Math.round(fraction * 100)} %`;
});
launcher.on('login-code', ({ code }) => {
  $('login-code').textContent = code;
  if (!$('login-dialog').open) $('login-dialog').showModal();
});
launcher.on('game', ({ playing, crashed }) => {
  state.playing = playing;
  renderPlay();
  if (crashed) {
    notify("Minecraft s'est fermé à cause d'une erreur. Le journal aide à trouver la cause.", {
      label: 'Ouvrir le journal',
      run: guard(() => launcher.openFolder('logs')),
    });
  }
});
launcher.on('update', ({ version }) => {
  notify(`La version ${version} du launcher est prête.`, { label: 'Redémarrer et installer', run: guard(() => launcher.installUpdate()) });
});

guard(async () => {
  state = await launcher.state();
  renderVariants();
  renderRam();
  renderAccount();
  renderPlay();
  renderServer();
  renderNews();
  setInterval(renderServer, 60000);
})();
