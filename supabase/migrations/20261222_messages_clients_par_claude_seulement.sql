-- Élodie (22/12) : pas d'encadré « Prévenir tous les clients » dans l'appli. Atika et Amélie demandent l'envoi au
-- Claude de dépannage (sur les jetons qu'Élodie leur accorde) ; le workflow insère le message avec la clé service.
drop policy if exists "ajout messages_clients encadrantes" on public.messages_clients;
