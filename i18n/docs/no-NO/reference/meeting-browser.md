<!-- source: c290420a1e5b -->

# Møtenettleseren

Møtenettleseren er ett enkelt Vibe-vertet vindu: Vibes nettleserlinje (adresse, tilbake, fremover, last inn på nytt, åpne eksternt, lukk og opptakshandlingen) fyller den øverste stripen, og siden fyller resten av det samme vinduet under den. Det finnes ingen egen linje som alltid ligger øverst. Denne siden lister opp ordningene, tillatelseslisten og innstillingsveiene; [forklaringen](../explanation/meeting-browser.md) dekker hvorfor det virker slik, og [fremgangsmåten](../how-to/use-the-meeting-browser.md) dekker trinnene.

## URL-ordninger

| Ordning | Virkning |
| --- | --- |
| `zoommtg:` / `msteams:` / `teams:` / `webex:` | Åpner den tilsvarende nettadressen i nettleservinduet når verten får lastes, ellers i systemnettleseren. Slås på under **Innstillinger → Opptak → Åpne møtelenker i Vibe**; bare Windows og Linux |
| `vibe://download/?url=<model-url>` | Importerer en modell fra en egendefinert URL |

En `https`-URL som overleveres som startargument, tar samme vei: nettleservinduet når verten får lastes, ellers systemnettleseren. Vibe leverer ingen egen `vibe://open/`-lenke — det inngangspunktet ble fjernet fordi ingen møteside sender det ut; det er andre programmers møteordninger som disse sidene allerede kaller.

## Webvisninger per plattform

| Plattform | Webvisning |
| --- | --- |
| Windows | WebView2 (Chromium) |
| macOS | WKWebView |
| Linux | WebKitGTK |

Siden deler appens WebView2-miljø; WebView2 støtter ikke en andre datamappe i én prosess, og et forsøk på å bruke en er det som pleide å etterlate vinduet tomt og appen uten respons. Ingen skript injiseres i siden.

Vinduet rommer to underordnede webvisninger: Vibes nettleserlinje, som har appens tillatelser, og den eksterne siden, som ikke har noen. Dette oppsettet med flere webvisninger støttes bare på Windows og Linux på skrivebordet. På macOS faller Vibe tilbake til et vanlig `WebviewWindow` med bare siden, uten nettleserlinje i vinduet (siden lastes fortsatt i Vibe; opptak forblir i hovedvinduet, og **Åpne i systemnettleseren** er fortsatt nødutgangen).

## Tillatte domener

Den innebygde nettleseren er en tillatelsesliste. Bare verter i `browser.allowedHosts` (redigert i **Innstillinger → Opptak → Tillatte domener**) får lastes, og en vert dekker underdomenene sine over https; en `http`-URL lastes aldri. Det finnes ingen forhåndsdefinerte standarder: listen starter tom, og den tidligere verdien `meeting.browserHosts` migreres inn i den én gang ved oppstart.

Hver navigasjon på toppnivå og hver ressursforespørsel fra en opprinnelse som ikke står i listen, avvises, og opprinnelsen registreres én gang under **Blokkert**, nyeste først. Å tillate en blokkert vert legger den til i listen, fjerner den fra **Blokkert** og laster inn de åpne sidene på nytt. Hver motor håndhever ressursdelen med sin egen mekanisme — WebView2s `WebResourceRequested` på Windows, et kompilert WebKitGTK-innholdsfilter på Linux, en `WKContentRuleList` på macOS — og en motor hvis filter ikke kan installeres, rapporterer gapet og trekker tilbake `strict` for den kjøringen. Windows-behandleren spør den mellomlagrede policyen for hver forespørsel, og de kompilerte motorene bytter ut regellisten sin når policyen lagres, slik at modusen bestemmer hver forespørsel i stedet for vinduets alder.

To moduser bestemmer hvor langt det rekker, under `browser.policy` (**Innstillinger → Opptak → Blokkeringspolicy**). `strict` er standard: hver opprinnelse, enten det er en navigasjon eller en ressurs, må stå i listen. `trusted-site` lar en side som er åpnet på en tillatt vert, laste ressursene sine fra hvor som helst — nyttig når et nettsted henter skript og skrifttyper fra et CDN — mens lenker til andre domener fortsatt avvises. Navigasjon er begrenset i begge modusene; det finnes ingen modus som fjerner tillatelseslisten. Modusen mellomlagres ved oppstart og erstattes når Innstillinger lagrer den, slik at en endring gjelder for et vindu som allerede er åpent, ved dets neste forespørsel — ingen lukking og gjenåpning. Mens den strenge modusen har blokkert noe, utvider én knapp i nettleserlinjen linjen for å vise de blokkerte vertene og tillate hvilken som helst av dem på stedet, uten å besøke Innstillinger. Listen er en del av nettleserlinjens webvisning, ikke en popup: siden krymper under den, slik at ingen oppføring noensinne blir klippet.

## Innstillinger og handlinger

| Hvor | Hva |
| --- | --- |
| Hjemmeside → **Møtenettleser** | Lim inn en lenke og åpne den i det ene nettleservinduet uten å besøke Innstillinger |
| Innstillinger → Opptak → **Åpne i Vibe** | Lim inn en lenke og åpne den i det ene nettleservinduet |
| Innstillinger → Opptak → **Tillatte domener** | Legg til eller fjern domenene nettleseren får laste |
| Innstillinger → Opptak → **Blokkert** | Tillat en vert nettleseren avviste; siden lastes inn på nytt |
| Nettleserlinjen (øverst i vinduet) | Adresse, tilbake, fremover, last inn på nytt, lukk, **Åpne i systemnettleseren** |
| Nettleserlinjen (øverst i vinduet) | Mikrofon- og høyttalervelgere som skriver de samme enhetene som **Innstillinger → Opptak** |
| Nettleserlinjen (øverst i vinduet) | **Ta opp denne samtalen**, og stopp mens opptaket pågår |

Opptakeren fanger den konfigurerte mikrofonen og, når det er slått på, systemlyd-loopbacken. Velgerne i nettleserlinjen endrer samme valg som hovedvinduet bruker; mens et opptak pågår, er begge deaktivert og angir enhetene det faktisk fanger, inkludert en kilde som ikke tas opp. Å lukke vinduet mens du tar opp, spør om du vil stoppe eller fortsette opptaket i bakgrunnen.

## Begrensninger

- Bare en registrert møteordning eller et `https`-startargument kommer inn automatisk. `https`-klikk blir i nettleseren fordi Vibe ikke er standardnettleseren.
- DRM-tunge eller WebRTC-fiendtlige nettsteder kan fungere bedre i systemnettleseren; **Åpne i systemnettleseren** er den støttede fallbacken.
- Windows er den validerte plattformen først. Windows og Linux får det fulle oppsettet med ett vindu; macOS faller tilbake til et vindu med bare siden, uten nettleserlinje i vinduet, så bruk hovedvinduet til å ta opp eller systemnettleseren for samtalen.
