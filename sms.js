'use strict';
// Envoi des codes de vérification par SMS. Fournisseur choisi par SMS_PROVIDER :
//   orange  : API SMS Orange (ORANGE_AUTH = en-tête « Basic … » fourni par Orange, ORANGE_SENDER = +221…)
//   twilio  : TWILIO_SID, TWILIO_TOKEN, TWILIO_FROM
//   console : affiche le SMS dans les journaux du serveur (développement et tests uniquement)
// Sans fournisseur, aucun compte ne peut être créé : c'est voulu (pas d'identité non vérifiée).

let jetonOrange = null; // { valeur, expire }

async function orange(tel, message) {
  const { ORANGE_AUTH, ORANGE_SENDER } = process.env;
  if (!ORANGE_AUTH || !ORANGE_SENDER) throw new Error('ORANGE_AUTH et ORANGE_SENDER requis.');
  if (!jetonOrange || jetonOrange.expire < Date.now()) {
    const r = await fetch('https://api.orange.com/oauth/v3/token', {
      method: 'POST',
      headers: { Authorization: ORANGE_AUTH, 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
      body: 'grant_type=client_credentials',
      signal: AbortSignal.timeout(10_000),
    });
    if (!r.ok) throw new Error(`Orange OAuth ${r.status}`);
    const j = await r.json();
    jetonOrange = { valeur: j.access_token, expire: Date.now() + (Number(j.expires_in) - 60) * 1000 };
  }
  const expediteur = `tel:${ORANGE_SENDER}`;
  const r = await fetch(`https://api.orange.com/smsmessaging/v1/outbound/${encodeURIComponent(expediteur)}/requests`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${jetonOrange.valeur}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ outboundSMSMessageRequest: {
      address: `tel:${tel}`, senderAddress: expediteur, outboundSMSTextMessage: { message },
    } }),
    signal: AbortSignal.timeout(10_000),
  });
  if (!r.ok) {
    if (r.status === 401) jetonOrange = null;
    throw new Error(`Orange SMS ${r.status}`);
  }
}

async function twilio(tel, message) {
  const { TWILIO_SID, TWILIO_TOKEN, TWILIO_FROM } = process.env;
  if (!TWILIO_SID || !TWILIO_TOKEN || !TWILIO_FROM) throw new Error('TWILIO_SID, TWILIO_TOKEN et TWILIO_FROM requis.');
  const r = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(TWILIO_SID)}/Messages.json`, {
    method: 'POST',
    headers: {
      Authorization: 'Basic ' + Buffer.from(`${TWILIO_SID}:${TWILIO_TOKEN}`).toString('base64'),
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: new URLSearchParams({ To: tel, From: TWILIO_FROM, Body: message }),
    signal: AbortSignal.timeout(10_000),
  });
  if (!r.ok) throw new Error(`Twilio ${r.status}`);
}

const FOURNISSEURS = {
  orange,
  twilio,
  console: async (tel, message) => console.log(`[SMS ${tel}] ${message}`),
};

async function envoyerSms(tel, message) {
  const f = FOURNISSEURS[process.env.SMS_PROVIDER];
  if (!f) throw new Error('Aucun fournisseur SMS configuré (SMS_PROVIDER).');
  await f(tel, message);
}

module.exports = { envoyerSms, configure: () => !!FOURNISSEURS[process.env.SMS_PROVIDER] };
