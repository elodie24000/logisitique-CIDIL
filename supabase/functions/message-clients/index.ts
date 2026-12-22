// Fonction Supabase Edge : envoie un message à TOUS les clients (e-mail + notification).
//
// Les messages sont rangés dans la table messages_clients :
//   - écrits par Atika ou Amélie depuis l'appli (encadré « Prévenir tous les clients », envoi immédiat),
//   - ou préparés à l'avance (envoyer_a dans le futur), par exemple la réouverture après une fermeture.
//
// { id }        : appelée par le trigger de messages_clients à chaque nouveau message (envoi s'il est dû).
// { dus: true } : appelée toutes les 10 minutes par pg_cron, envoie les messages programmés arrivés à échéance.
// { apercu: { sujet, texte } } : renvoie le rendu de l'e-mail et le nombre de destinataires, sans rien envoyer.
//
// Un message n'est envoyé qu'une fois : il est « réservé » (statut a_envoyer → en_cours) avant l'envoi.
// E-mail : un par client (jamais d'adresses visibles des autres), clients externes ayant une adresse.
// Notification : téléphones des clients abonnés (push_subscriptions.role vide), jamais ceux de l'équipe.
// preparer_semaine : si cette semaine n'a pas encore de liste de légumes, la dernière liste est recopiée
// (même règle que le message du vendredi), pour que les clients puissent commander dès la réouverture.

import webpush from 'npm:web-push@3.6.7';

const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!;
const SERVICE_ROLE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
const BREVO_API_KEY = Deno.env.get('BREVO_API_KEY')!;
const VAPID_PUBLIC_KEY = 'BCYNvEKKGUTnY12GwTJl1ChT-353ZZo7RFM6V_Xcbn2eQp_2upUP2Qo39GmdNI8FgWG11qoOHIoi_TO7w9p22Qw';
const EXPEDITEUR = { email: 'eti.maraichage1@cidil-asso.fr', name: 'CIDIL Maraîchage' };
const VAPID_SUBJECT = 'mailto:' + EXPEDITEUR.email;
const LIEN_COMMANDE = 'https://elodie24000.github.io/logisitique-CIDIL/?commande';

const H = { apikey: SERVICE_ROLE_KEY, Authorization: 'Bearer ' + SERVICE_ROLE_KEY };

async function sbGet(path: string) {
  const res = await fetch(`${SUPABASE_URL}/rest/v1/${path}`, { headers: H });
  if (!res.ok) throw new Error(`${path} : ${res.status} ${await res.text()}`);
  return res.json();
}
async function sbPatch(path: string, body: unknown, retour = false) {
  const res = await fetch(`${SUPABASE_URL}/rest/v1/${path}`, {
    method: 'PATCH',
    headers: { ...H, 'Content-Type': 'application/json', Prefer: retour ? 'return=representation' : 'return=minimal' },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`${path} : ${res.status} ${await res.text()}`);
  return retour ? res.json() : null;
}
async function sbPost(path: string, body: unknown) {
  const res = await fetch(`${SUPABASE_URL}/rest/v1/${path}`, {
    method: 'POST', headers: { ...H, 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`${path} : ${res.status} ${await res.text()}`);
}

function echapper(t: string) {
  return String(t ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}
// Texte simple → HTML : paragraphes séparés par une ligne vide, **gras** permis.
function enHtml(texte: string) {
  return echapper(texte).split(/\n\s*\n/).map((p) =>
    `<p style="margin:0 0 14px;line-height:1.5;">${p.replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>').replace(/\n/g, '<br>')}</p>`
  ).join('');
}
function gabarit(sujet: string, texte: string) {
  return `
    <div style="font-family:Arial,sans-serif;max-width:480px;margin:0 auto;color:#1c2b22;">
      <div style="background:#2e8650;padding:24px;text-align:center;border-radius:12px 12px 0 0;">
        <h1 style="color:#fff;font-size:20px;margin:0;">CIDIL Maraîchage</h1>
      </div>
      <div style="padding:24px;background:#f7f6f2;border-radius:0 0 12px 12px;">
        <h2 style="font-size:17px;margin:0 0 16px;">${echapper(sujet)}</h2>
        ${enHtml(texte)}
        <p style="text-align:center;margin:28px 0 8px;">
          <a href="${LIEN_COMMANDE}" style="background:#2e8650;color:#fff;padding:14px 28px;
          border-radius:10px;text-decoration:none;font-weight:bold;display:inline-block;">Passer ma commande</a>
        </p>
      </div>
    </div>`;
}

type Client = { id: number; nom: string; email: string };
async function clientsAvecEmail(): Promise<Client[]> {
  const rows = await sbGet('clients?select=id,nom,email&email=not.is.null&cat=neq.Interne');
  return rows.filter((c: Client) => /\S+@\S+\.\S+/.test(c.email || ''));
}

async function envoyerEmails(sujet: string, html: string) {
  const clients = await clientsAvecEmail();
  let ok = 0; const echecs: string[] = [];
  for (const c of clients) {
    const res = await fetch('https://api.brevo.com/v3/smtp/email', {
      method: 'POST',
      headers: { 'api-key': BREVO_API_KEY, 'Content-Type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({ sender: EXPEDITEUR, to: [{ email: c.email.trim(), name: c.nom }], subject: sujet, htmlContent: html }),
    });
    if (res.ok) ok++; else echecs.push(`${c.nom} (${res.status})`);
  }
  return { ok, echecs };
}

async function envoyerPush(titre: string, corps: string, tag: string) {
  const r = await fetch(`${SUPABASE_URL}/rest/v1/rpc/vapid_private_key`, {
    method: 'POST', headers: { ...H, 'Content-Type': 'application/json' }, body: '{}',
  });
  const cle = r.ok ? await r.json() : null;
  if (!cle) return { ok: 0, echecs: 1 };
  webpush.setVapidDetails(VAPID_SUBJECT, VAPID_PUBLIC_KEY, cle);
  const subs = await sbGet('push_subscriptions?select=id,subscription&role=is.null');
  const payload = JSON.stringify({ title: titre, body: corps, tag, url: LIEN_COMMANDE });
  const vus = new Set<string>();
  let ok = 0, echecs = 0;
  for (const s of subs) {
    let info;
    try { info = JSON.parse(s.subscription); } catch { continue; }
    if (!info?.endpoint || vus.has(info.endpoint)) continue;
    vus.add(info.endpoint);
    try { await webpush.sendNotification(info, payload, { TTL: 24 * 3600, urgency: 'high' }); ok++; }
    catch (e) {
      echecs++;
      const code = (e as { statusCode?: number }).statusCode;
      if (code === 404 || code === 410) {
        await fetch(`${SUPABASE_URL}/rest/v1/push_subscriptions?id=eq.${s.id}`, { method: 'DELETE', headers: H }).catch(() => {});
      }
    }
  }
  return { ok, echecs };
}

// Si la semaine n'a pas de liste de légumes, recopie la dernière liste saisie.
async function preparerSemaine(semaine: string) {
  const existe = await sbGet(`legumes?semaine=eq.${semaine}&select=id&limit=1`);
  if (existe.length) return 0;
  const prev = await sbGet(`legumes?semaine=lt.${semaine}&order=semaine.desc&limit=80&select=nom,kg_dispo,prix_kg,unite,famille,semaine`);
  if (!prev.length) return 0;
  const derniere = prev.filter((r: { semaine: string }) => r.semaine === prev[0].semaine);
  await sbPost('legumes', derniere.map((l: Record<string, unknown>) => ({
    nom: l.nom, kg_dispo: l.kg_dispo, prix_kg: l.prix_kg, semaine, unite: l.unite || 'kg', famille: l.famille || '',
  })));
  return derniere.length;
}

async function envoyerMessage(id: number) {
  // Réservation : un seul envoi, même si deux appels arrivent en même temps.
  const maintenant = new Date(Date.now() + 2 * 60 * 1000).toISOString();
  const reserve = await sbPatch(`messages_clients?id=eq.${id}&statut=eq.a_envoyer&envoyer_a=lte.${maintenant}`,
    { statut: 'en_cours' }, true);
  if (!reserve.length) return { skipped: true };
  const m = reserve[0];
  try {
    const recopies = m.preparer_semaine ? await preparerSemaine(m.preparer_semaine) : 0;
    const emails = await envoyerEmails(m.sujet, gabarit(m.sujet, m.texte));
    const corpsPush = (m.texte_notification || m.texte).replace(/\*\*/g, '').replace(/\s+/g, ' ').slice(0, 180);
    const push = await envoyerPush(m.sujet, corpsPush, `cidil-message-${m.id}`);
    await sbPatch(`messages_clients?id=eq.${m.id}`, {
      statut: 'envoye', envoye_at: new Date().toISOString(), nb_emails: emails.ok, nb_push: push.ok,
      erreurs: [emails.echecs.length ? 'E-mails en échec : ' + emails.echecs.join(', ') : '',
        push.echecs ? `${push.echecs} notification(s) en échec` : '',
        recopies ? `${recopies} légume(s) recopié(s) pour la semaine du ${m.preparer_semaine}` : ''].filter(Boolean).join(' · ') || null,
    });
    await sbPost('activity_log', {
      type: 'message_clients', role: ['Atika', 'Amélie'].includes(m.auteur) ? 'encadrant' : 'systeme',
      qui: ['Atika', 'Amélie'].includes(m.auteur) ? m.auteur : null,
      details: `« ${m.sujet} » : ${emails.ok} e-mail(s), ${push.ok} notification(s)`,
    }).catch(() => {});
    return { ok: true, emails: emails.ok, echecs: emails.echecs, push: push.ok };
  } catch (e) {
    await sbPatch(`messages_clients?id=eq.${m.id}`, { statut: 'echec', erreurs: String(e).slice(0, 500) }).catch(() => {});
    throw e;
  }
}

Deno.serve(async (req) => {
  const repondre = (data: unknown, status = 200) =>
    new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } });
  try {
    const body = await req.json();
    if (body.apercu) {
      const clients = await clientsAvecEmail();
      const push = await sbGet('push_subscriptions?select=id&role=is.null');
      return repondre({ destinataires_email: clients.length, telephones: push.length, html: gabarit(body.apercu.sujet || '', body.apercu.texte || '') });
    }
    if (body.dus) {
      const dus = await sbGet(`messages_clients?statut=eq.a_envoyer&envoyer_a=lte.${new Date().toISOString()}&select=id&order=envoyer_a.asc`);
      const r = [];
      for (const d of dus) r.push(await envoyerMessage(d.id));
      return repondre({ envoyes: r });
    }
    return repondre(await envoyerMessage(Number(body.id)));
  } catch (e) {
    console.error(e);
    return repondre({ error: String(e) }, 500);
  }
});
