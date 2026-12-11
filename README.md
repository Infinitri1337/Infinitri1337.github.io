# Durak

Das russische Kartenspiel als Web-App fürs Handy.

**Spielen:** https://infinitri1337.github.io/durak/

- Gegen den Computer mit 1–3 Gegnern (Locker, Normal, Profi) – funktioniert auch offline
- Online mit 2–4 Leuten per Einladungslink, freie Plätze mit Computern auffüllbar
- Schummelschutz: Der Server (Supabase Edge Function `durak`) verteilt die Karten; jeder sieht nur seine eigene Hand
- Profile, Rangliste und Bilanz gegen jeden Freund

`durak/engine.js` ist der gemeinsame Regelkern für App und Server. Der Server-Code liegt zur Ansicht in `server/`.

Kartengeräusche: „Casino Audio“ von Kenney (www.kenney.nl), Lizenz CC0.
