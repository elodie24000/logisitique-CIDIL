-- « Déclarer un problème » ouvert à Mélanie, la comptable, sur l'écran gestionnaire (décision d'Élodie du 09/12/2026).
-- Elle se connecte avec le PIN gestionnaire ; pas de « Qui êtes-vous ? » : un signalement gestionnaire = Mélanie.
-- Jetons : 10 échanges par semaine (lundi → dimanche, heure de Paris), un nouveau problème ou une réponse = 1 échange.
-- Chaque échange lance le Claude de dépannage sur l'abonnement d'Élodie : la limite évite de l'épuiser.

create or replace function public.jetons_compta_restants()
returns integer language sql stable security definer set search_path to 'public' as $$
  with debut as (
    select (date_trunc('week', now() at time zone 'Europe/Paris') at time zone 'Europe/Paris') as d
  )
  select greatest(0, 10
    - (select count(*) from public.signalements s, debut
        where s.role = 'gestionnaire' and s.qui = 'Mélanie' and s.created_at >= debut.d)
    - (select count(*) from public.signalement_messages m, debut
        where m.auteur = 'Mélanie' and m.created_at >= debut.d))::integer;
$$;
grant execute on function public.jetons_compta_restants() to anon, authenticated;

drop policy if exists "ajout signalements encadrantes" on public.signalements;
create policy "ajout signalements encadrantes et comptable" on public.signalements for insert to public
  with check (
    statut = 'nouveau' and (
      (role = 'encadrant' and qui in ('Atika', 'Amélie'))
      or (role = 'gestionnaire' and qui = 'Mélanie' and public.jetons_compta_restants() > 0)
    )
  );

drop policy if exists "ajout messages encadrantes" on public.signalement_messages;
create policy "ajout messages encadrantes et comptable" on public.signalement_messages for insert to public
  with check (
    length(texte) <= 4000 and (
      (auteur in ('Atika', 'Amélie')
        and exists (select 1 from public.signalements s where s.id = signalement_id and s.role = 'encadrant' and s.qui in ('Atika', 'Amélie')))
      or (auteur = 'Mélanie' and public.jetons_compta_restants() > 0
        and exists (select 1 from public.signalements s where s.id = signalement_id and s.role = 'gestionnaire' and s.qui = 'Mélanie'))
    )
  );
