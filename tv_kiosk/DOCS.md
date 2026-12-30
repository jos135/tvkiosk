# KjosK

De app logt zelf in op Grafana en Zabbix, maakt om de paar seconden een beeld en toont die
om de beurt op één webpagina. Op de tv's staan dus geen wachtwoorden en is geen SAML nodig.

## 1. Accounts
- **Grafana:** Administration > Users and access > Service accounts. Maak een account met rol
  **Viewer** en genereer een token. SAML voor gewone gebruikers blijft ongewijzigd.
  Bij Amazon Managed Grafana is een token maximaal 30 dagen geldig.
- **Zabbix:** maak een gebruiker met alleen leesrechten op de benodigde hostgroepen, en deel het
  dashboard met die gebruiker. Gebruikt Zabbix standaard ook SAML, zet deze gebruiker dan in een
  groep met Frontend access = Internal.

## 2. Installeren
**Home Assistant OS, via een repository:** zet de inhoud van dit project in een Git-repository
(`repository.yaml` in de hoofdmap). Ga naar Instellingen > Apps > App store > menu rechtsboven >
Repositories, plak de URL en installeer **KjosK**.

**Home Assistant OS, lokaal:** kopieer de map `tv_kiosk` naar `local_apps` (op oudere versies
`addons`) en kies in de App store "Check for updates".

**Home Assistant Container:** heeft geen apps. Kopieer `options.example.json` naar
`data/options.json`, vul die in en start `docker compose up -d --build` op een Docker-host.

## 3. Instellingen
- `screens`: volgorde, URL en aantal seconden per scherm. Meer dan twee mag.
  Grafana: zet `&kiosk` in de URL. Zabbix: zet `&kiosk=1` in de URL.
- `zoom` (per scherm, in procenten): hoger is grotere tekst. Zonder waarde: Zabbix 140, de rest 100.
- `hide` (per scherm, optioneel): CSS-selector van een onderdeel dat niet in beeld mag, bijvoorbeeld
  `#banner`. Cookiemeldingen weigert de app zelf.
- `refresh_seconds`: hoe vaak een nieuw beeld wordt gemaakt.
- `allowed_ips`: vul de IP-adressen van de tv's in. Leeg betekent dat **iedereen op het netwerk**
  de dashboards kan bekijken op poort 8099.
- `music`: toont linksonder wat er in Music Assistant speelt. De app heeft hiervoor toegang tot de
  Home Assistant-API en leest daar alleen de spelers en de hoes.
- `ha_url` en `ha_token`: alleen nodig als Music Assistant aan een **andere** Home Assistant is gekoppeld dan die waarop
  deze app draait, of bij `docker compose`. Vul het adres in, bijvoorbeeld `http://192.168.1.20:8123`, en een token van die
  Home Assistant (je profiel > Beveiliging > Langdurige toegangstokens). De gebruiker moet beheerder zijn.
- `music_players`: welke spelers meetellen, bijvoorbeeld `media_player.keuken`. Speelt er meer dan één, dan wint de
  bovenste. Leeg: alle spelers van Music Assistant, met groepen achteraan.
- `snow`: toont onderin het midden sneeuwhoogtes in Oostenrijk, van GeoSphere Austria (CC BY 4.0). De app heeft
  hiervoor internet nodig en ververst elk half uur.
- `snow_places`: de plaatsen, maximaal 10, in de volgorde op het scherm. `info` is de grijze tekst achter de naam.
  - met `station`: gemeten waarde van dat weerstation. De nummers staan in
    `https://dataset.api.hub.geosphere.at/v1/station/current/tawes-v1-10min/metadata`; niet elk station meet sneeuw.
  - met `lat` en `lon`: berekende waarde voor die vierkante kilometer, meestal van gisteren.
  - een streepje betekent dat er geen recente waarde is.
- `ignore_certificate_errors`: alleen bij een zelfondertekend certificaat. Hiermee wordt het
  certificaat van Grafana en Zabbix niet meer gecontroleerd.

## 4. Tv's
**Met de LG-app (geroote tv):** open Homebrew Channel, kies Settings > Add
repository, vul `http://IP-VAN-HOME-ASSISTANT:8099/apps.json` in en installeer **KjosK** uit de lijst.
De tv haalt de app rechtstreeks bij deze Home Assistant-app op.
Vul bij de eerste start het adres in, bijvoorbeeld `192.168.1.10:8099`, of laat Home Assistant dit
meegeven (zie `homeassistant-voorbeeld.yaml`). Afstandsbediening:
- links/rechts: ander scherm, dat blijft staan
- OK: vastzetten of weer afwisselen
- blauwe knop: instellingen

Parameters: `server`, `start` (1 = eerste scherm, 2 = tweede) en `bar` (0 = zonder balk onderin; zet
dan `height` op 1080).

**Zonder LG-app:** open `http://IP-VAN-HOME-ASSISTANT:8099/` in de browser van de tv, of `/?start=2`
om bij het tweede scherm te beginnen. Druk op OK voor volledig scherm.

Linksonder staat de muziek die speelt, met kamer, titel, artiest en hoes. Lange teksten schuiven heen en weer.
Zonder muziek is het blokje weg.
Rechtsonder staat een analoge klok over het dashboard heen. De klok gebruikt de tijd van de tv.
Na een update van de LG-app: werk **KjosK** ook op de tv bij via Homebrew Channel.

## Problemen
Een rode balk onderin meldt een mislukte login of verouderd beeld. Details staan in het logboek
van de app. Na een geweigerde login wacht de app 5 minuten; herstart de app na een correctie.
