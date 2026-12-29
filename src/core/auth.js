'use strict';
// Connexion au compte Microsoft par code (« device code »), puis Xbox Live, puis Minecraft.
// Le launcher ne voit jamais le mot de passe : le joueur le saisit sur le site de Microsoft.

const OAUTH = 'https://login.microsoftonline.com/consumers/oauth2/v2.0';
const SCOPE = 'XboxLive.signin offline_access';

const XBOX_ERRORS = {
  2148916233: "Ce compte Microsoft n'a pas de profil Xbox. Crée-le sur xbox.com, puis réessaie.",
  2148916235: "Xbox Live n'est pas disponible dans le pays de ce compte.",
  2148916236: 'Ce compte doit confirmer son âge sur xbox.com.',
  2148916237: 'Ce compte doit confirmer son âge sur xbox.com.',
  2148916238: "Ce compte est celui d'un mineur : un adulte doit l'ajouter à une famille Microsoft.",
};

async function post(url, body, { form = false, token } = {}) {
  const response = await fetch(url, {
    method: 'POST',
    headers: {
      accept: 'application/json',
      'content-type': form ? 'application/x-www-form-urlencoded' : 'application/json',
      ...(token && { authorization: `Bearer ${token}` }),
    },
    body: form ? new URLSearchParams(body) : JSON.stringify(body),
    signal: AbortSignal.timeout(30000),
  });
  return { ok: response.ok, status: response.status, data: await response.json().catch(() => ({})) };
}

async function startLogin(clientId) {
  const { ok, data } = await post(`${OAUTH}/devicecode`, { client_id: clientId, scope: SCOPE }, { form: true });
  if (!ok) throw new Error(`Microsoft a refusé la demande de connexion : ${data.error_description?.split('\n')[0] ?? 'raison inconnue'}`);
  return { deviceCode: data.device_code, userCode: data.user_code, url: data.verification_uri, interval: data.interval, expiresIn: data.expires_in };
}

async function waitForLogin(clientId, login, signal) {
  let interval = login.interval;
  const deadline = Date.now() + login.expiresIn * 1000;
  while (Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, interval * 1000));
    if (signal?.aborted) return null;
    const { ok, data } = await post(
      `${OAUTH}/token`,
      { client_id: clientId, grant_type: 'urn:ietf:params:oauth:grant-type:device_code', device_code: login.deviceCode },
      { form: true },
    );
    if (signal?.aborted) return null;
    if (ok) return data;
    if (data.error === 'slow_down') interval += 5;
    else if (data.error !== 'authorization_pending') throw new Error('La connexion a été refusée ou annulée.');
  }
  throw new Error('Le code a expiré. Relance la connexion.');
}

async function refresh(clientId, refreshToken) {
  const { ok, status, data } = await post(
    `${OAUTH}/token`,
    { client_id: clientId, grant_type: 'refresh_token', refresh_token: refreshToken, scope: SCOPE },
    { form: true },
  );
  if (!ok) {
    const error = new Error('Ta session a expiré. Reconnecte-toi.');
    error.expired = status === 400;
    throw error;
  }
  return data;
}

/** Échange un jeton Microsoft contre une session Minecraft utilisable pour jouer. */
async function minecraftSession(clientId, msToken) {
  const xbox = await post('https://user.auth.xboxlive.com/user/authenticate', {
    Properties: { AuthMethod: 'RPS', SiteName: 'user.auth.xboxlive.com', RpsTicket: `d=${msToken}` },
    RelyingParty: 'http://auth.xboxlive.com',
    TokenType: 'JWT',
  });
  if (!xbox.ok) throw new Error('La connexion à Xbox Live a échoué. Réessaie dans quelques minutes.');

  const xsts = await post('https://xsts.auth.xboxlive.com/xsts/authorize', {
    Properties: { SandboxId: 'RETAIL', UserTokens: [xbox.data.Token] },
    RelyingParty: 'rp://api.minecraftservices.com/',
    TokenType: 'JWT',
  });
  if (!xsts.ok) throw new Error(XBOX_ERRORS[xsts.data.XErr] ?? 'Xbox Live a refusé ce compte.');

  const { uhs, xid } = xsts.data.DisplayClaims.xui[0];
  const minecraft = await post('https://api.minecraftservices.com/authentication/login_with_xbox', {
    identityToken: `XBL3.0 x=${uhs};${xsts.data.Token}`,
  });
  if (minecraft.status === 403) {
    throw new Error("Microsoft n'a pas encore autorisé ce launcher à utiliser l'API Minecraft (voir le guide, étape 2).");
  }
  if (!minecraft.ok) throw new Error('Les serveurs de Minecraft ont refusé la connexion. Réessaie plus tard.');

  const accessToken = minecraft.data.access_token;
  const profile = await fetch('https://api.minecraftservices.com/minecraft/profile', {
    headers: { authorization: `Bearer ${accessToken}` },
    signal: AbortSignal.timeout(30000),
  });
  if (profile.status === 404) throw new Error('Ce compte ne possède pas Minecraft Java Edition.');
  if (!profile.ok) throw new Error('Impossible de lire ton profil Minecraft. Réessaie plus tard.');
  const { id, name } = await profile.json();
  return { uuid: id, name, accessToken, xuid: xid ?? '', clientId, expiresAt: Date.now() + minecraft.data.expires_in * 1000 };
}

module.exports = { startLogin, waitForLogin, refresh, minecraftSession };
