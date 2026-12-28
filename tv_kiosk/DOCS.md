# TV Kiosk

De app logt zelf in op Grafana en Zabbix, maakt om de paar seconden een beeld en toont die
om de beurt op één webpagina. Op de tv's staan dus geen wachtwoorden en is geen SAML nodig.

## 1. Accounts
- **Grafana:** Administration > Users and access > Service accounts. Maak een account met rol
  **Viewer** en genereer een token. SAML voor gewone gebruikers blijft ongewijzigd.
- **Zabbix:** maak een gebruiker met alleen leesrechten op de benodigde hostgroepen, en deel het
  dashboard met die gebruiker. Gebruikt Zabbix standaard ook SAML, zet deze gebruiker dan in een
  groep met Frontend access = Internal.

## 2. Installeren
**Home Assistant OS, via een repository:** zet de inhoud van `tv-kiosk-repo` in een Git-repository
(`repository.yaml` in de hoofdmap). Ga naar Instellingen > Apps > App store > menu rechtsboven >
Repositories, plak de URL en installeer **TV Kiosk**.

**Home Assistant OS, lokaal:** kopieer de map `tv_kiosk` naar `local_apps` (op oudere versies
`addons`) en kies in de App store "Check for updates".

**Home Assistant Container:** heeft geen apps. Kopieer `options.example.json` naar
`data/options.json`, vul die in en start `docker compose up -d --build` op een Docker-host.

## 3. Instellingen
- `screens`: volgorde, URL en aantal seconden per scherm. Meer dan twee mag.
  Grafana: zet `&kiosk` in de URL. Zabbix: zet `&kiosk=1` in de URL.
- `refresh_seconds`: hoe vaak een nieuw beeld wordt gemaakt.
- `allowed_ips`: vul de IP-adressen van de tv's in. Leeg betekent dat **iedereen op het netwerk**
  de dashboards kan bekijken op poort 8099.
- `ignore_certificate_errors`: alleen bij een zelfondertekend certificaat. Hiermee wordt het
  certificaat van Grafana en Zabbix niet meer gecontroleerd.

## 4. Tv's
Open op de tv `http://IP-VAN-HOME-ASSISTANT:8099/`. Met `/?start=1` begint een tv bij het tweede
scherm, zodat de ene Grafana toont terwijl de andere Zabbix toont.
Druk op OK op de afstandsbediening voor volledig scherm. `homeassistant-voorbeeld.yaml` opent de
pagina automatisch.

## Problemen
Een rode balk onderin meldt een mislukte login of verouderd beeld. Details staan in het logboek
van de app. Na een geweigerde login wacht de app 5 minuten; herstart de app na een correctie.
