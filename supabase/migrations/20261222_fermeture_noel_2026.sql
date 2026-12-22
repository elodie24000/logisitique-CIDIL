-- Messages aux clients : texte court facultatif pour la notification.
alter table public.messages_clients add column if not exists texte_notification text;

-- Messages programmés : envoyés quand ils arrivent à échéance (toutes les 10 minutes).
select cron.unschedule('messages-clients-programmes') where exists (select 1 from cron.job where jobname = 'messages-clients-programmes');
select cron.schedule('messages-clients-programmes', '*/10 * * * *', $cron$
  select net.http_post(
    url := 'https://ulvrwtwxzhlrplvbcsrd.supabase.co/functions/v1/message-clients',
    headers := jsonb_build_object('Content-Type', 'application/json',
      'apikey', 'sb_publishable_dxH_p3Wo4Suin-QejMzRVg_NQ_MjwfQ',
      'Authorization', 'Bearer sb_publishable_dxH_p3Wo4Suin-QejMzRVg_NQ_MjwfQ'),
    body := '{"dus": true}'::jsonb, timeout_milliseconds := 120000)
  where exists (select 1 from public.messages_clients where statut = 'a_envoyer' and envoyer_a <= now());
$cron$);

-- Rappels automatiques (rappels-clients) suspendus pendant une fermeture.
select cron.alter_job((select jobid from cron.job where jobname = 'rappels-clients'), command := $cron$
  select net.http_post(
    url := 'https://ulvrwtwxzhlrplvbcsrd.supabase.co/functions/v1/rappels-clients',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'apikey', 'sb_publishable_dxH_p3Wo4Suin-QejMzRVg_NQ_MjwfQ',
      'Authorization', 'Bearer sb_publishable_dxH_p3Wo4Suin-QejMzRVg_NQ_MjwfQ'
    ),
    body := '{}'::jsonb,
    timeout_milliseconds := 60000
  )
  where not exists (select 1 from public.fermetures where now() between pause_rappels_debut and pause_rappels_fin);
$cron$);

-- Fermeture de Noël 2026 (demande d'Élodie du 22/12) : livraisons du jeudi 24 au matin maintenues ;
-- aucune livraison du vendredi 25/12 au lundi 4/01 ; commandes rouvertes le samedi 2/01 à 10h (Paris) ;
-- rappels suspendus du jeudi 24/12 midi au samedi 2/01 10h (pas de « légumes disponibles » le 25/12 ni le 1/01,
-- pas de « dernière chance » les 28, 29, 30/12 ; le rappel du lundi 4/01 7h part normalement).
insert into public.fermetures (debut_livraison, fin_livraison, commandes_reouvrent_a, pause_rappels_debut, pause_rappels_fin, message)
select '2026-12-25', '2027-01-04', '2027-01-02 10:00:00+01', '2026-12-24 12:00:00+01', '2027-01-02 10:00:00+01',
  'Le CIDIL est fermé du jeudi 24 décembre à midi au lundi 4 janvier inclus. Les commandes rouvrent le samedi 2 janvier à 10h, pour des livraisons à partir du mardi 5 janvier.'
where not exists (select 1 from public.fermetures where debut_livraison = '2026-12-25');
