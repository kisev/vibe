<!-- source: 02fb5ffd25c2 -->

# Oppsummer en transkripsjon

Vibe kan gjøre en ferdig transkripsjon om til et sammendrag, notater eller en oversettelse. Hver KI-funksjon bruker en tjeneste på denne maskinen — Ollama eller en OpenAI-kompatibel server på localhost — så transkripsjonen forlater aldri enheten gjennom appen. [Innstillinger og konfigurasjon](/vibe/docs#settings) lister hvor tilkoblingen lagres.

Sammendrag, spørsmål og sanntidsassistenten deler én tilkobling: endre den lokale modellen én gang, og alle tre bruker den.

## Bruk en lokal Ollama-modell

1. Installer [Ollama](https://ollama.com) og hent en modell, for eksempel `ollama pull llama3.1`.
1. Åpne **Innstillinger → KI**.
1. Sett **Plattform** til **Ollama**. Standard-URL-en er `http://localhost:11434`.
1. Velg modellnavnet.
1. Slå på **Sammendrag**, og eventuelt **Oppsummer nye transkripsjoner automatisk**.

Ollama kjører på denne maskinen, så transkripsjonen blir lokal.

## Bruk en OpenAI-kompatibel server

vLLM, LM Studio, llama.cpp-server og Ollamas egen OpenAI-API fungerer alle når de lytter på localhost.

1. Åpne **Innstillinger → KI** og velg **OpenAI-kompatibel**.
1. Sett basis-URL-en til serveren på denne maskinen, for eksempel `http://localhost:1234/v1`.
1. La API-nøkkelen stå tom med mindre den lokale serveren ber om en.
1. Velg modellnavnet.
1. Slå på **Sammendrag**.

Endepunktet må peke på localhost, 127.0.0.1 eller ::1. Vibe avviser alle andre verter, så et eksternt endepunkt kan ikke konfigureres ved en feil.

## Oppsummer

1. Fullfør en transkripsjon.
1. Åpne sammendragshandlingen i transkripsjonsvisningen.
1. Velg en forhåndsinnstilling, og rediger ledeteksten om nødvendig.
1. Kjør den; resultatet lagres med prosjektet og kan eksporteres ved siden av transkripsjonen.

Med **Oppsummer nye transkripsjoner automatisk** slått på kjøres sammendraget så snart en transkripsjon fullføres.

## Neste steg

- [Innstillinger og konfigurasjon](/vibe/docs#settings) for konfigurasjonsfilen og innstillingsseksjonene.
- [Personvern og offline-design](/vibe/docs#privacy) for hvilke tjenester som holder teksten på maskinen.
