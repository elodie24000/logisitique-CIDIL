-- Fermetures du CIDIL (vacances) et messages envoyés à tous les clients (e-mail + notification).
-- Demande d'Élodie du 22/12/2026 : fermeture du jeudi 24/12 midi au lundi 4/01 inclus, reprise des
-- livraisons le mardi 5/01 ; Atika et Amélie peuvent désormais écrire à tous les clients depuis l'appli.

create table if not exists public.fermetures (
  id bigint generated always as identity primary key,
  created_at timestamptz not null default now(),
  debut_livraison date not null,          -- premier jour SANS livraison
  fin_livraison date not null,            -- dernier jour sans livraison
  commandes_reouvrent_a timestamptz not null, -- avant ce moment, l'écran client ne propose aucun jour après la fermeture
  pause_rappels_debut timestamptz not null,   -- rappels automatiques (rappels-clients) suspendus entre ces deux moments
  pause_rappels_fin timestamptz not null,
  message text not null                    -- bandeau affiché sur l'écran de commande client
);
alter table public.fermetures enable row level security;
create policy "lecture publique fermetures" on public.fermetures for select to public using (true);

-- Garde-fou en base : aucune commande pour un jour de livraison compris dans une fermeture.
create or replace function public.refuser_commande_pendant_fermeture()
returns trigger language plpgsql set search_path to 'public' as $$
declare
  jour date;
  f record;
begin
  if NEW.semaine is null or NEW.jour_livraison is null then return NEW; end if;
  jour := NEW.semaine + (array_position(array['lundi','mardi','mercredi','jeudi','vendredi','samedi','dimanche'], lower(NEW.jour_livraison)) - 1);
  if jour is null then return NEW; end if;
  select * into f from public.fermetures where jour between debut_livraison and fin_livraison limit 1;
  if found then
    raise exception 'Le CIDIL est fermé ce jour-là : %', f.message using errcode = 'P0001';
  end if;
  return NEW;
end;
$$;
drop trigger if exists refuser_commande_pendant_fermeture on public.commandes_clients;
create trigger refuser_commande_pendant_fermeture before insert on public.commandes_clients
  for each row execute function public.refuser_commande_pendant_fermeture();

-- Messages à tous les clients (e-mail à chaque client qui a une adresse + notification aux téléphones abonnés).
create table if not exists public.messages_clients (
  id bigint generated always as identity primary key,
  created_at timestamptz not null default now(),
  auteur text not null,                    -- Atika / Amélie (depuis l'appli) ou Élodie
  sujet text not null check (length(sujet) between 3 and 150),
  texte text not null check (length(texte) between 10 and 3000),
  envoyer_a timestamptz not null default now(),
  statut text not null default 'a_envoyer', -- a_envoyer → en_cours → envoye | echec
  preparer_semaine date,                   -- si renseigné : recopie la dernière liste de légumes si cette semaine n'en a pas
  nb_emails integer, nb_push integer, erreurs text, envoye_at timestamptz
);
alter table public.messages_clients enable row level security;
create policy "lecture publique messages_clients" on public.messages_clients for select to public using (true);
-- Depuis l'appli : seules Atika et Amélie, envoi immédiat, 5 messages au plus sur 7 jours (contre les erreurs et les abus).
create policy "ajout messages_clients encadrantes" on public.messages_clients for insert to public
  with check (
    auteur in ('Atika', 'Amélie') and statut = 'a_envoyer' and preparer_semaine is null
    and envoyer_a <= now() + interval '2 minutes'
    and (select count(*) from public.messages_clients m where m.created_at > now() - interval '7 days' and m.auteur in ('Atika', 'Amélie')) < 5
  );

create or replace function public.message_clients_recu()
returns trigger language plpgsql security definer set search_path to 'public', 'extensions' as $$
begin
  perform net.http_post(
    url := 'https://ulvrwtwxzhlrplvbcsrd.supabase.co/functions/v1/message-clients',
    headers := jsonb_build_object('Content-Type', 'application/json',
      'apikey', 'sb_publishable_dxH_p3Wo4Suin-QejMzRVg_NQ_MjwfQ',
      'Authorization', 'Bearer sb_publishable_dxH_p3Wo4Suin-QejMzRVg_NQ_MjwfQ'),
    body := jsonb_build_object('id', NEW.id));
  return NEW;
exception when others then
  return NEW;
end;
$$;
drop trigger if exists message_clients_recu on public.messages_clients;
create trigger message_clients_recu after insert on public.messages_clients
  for each row execute function public.message_clients_recu();
