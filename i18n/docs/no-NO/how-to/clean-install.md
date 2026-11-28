<!-- source: 3bdf256fcf92 -->

# Ren installasjon eller ren avinstallering

En ren start sletter Vibes egne data — utdaterte innstillinger, modeller fra utgåtte formater, cacher, logger — uten å røre det eneste som aldri må gå tapt: de lagrede møtene og transkripsjonene. Den samme oppryddingen tilbys ved avinstallering, ved installasjon over en gammel versjon og manuelt på Linux og macOS.

## Hva som slettes, og hva som beholdes

En ren installasjon eller avinstallering sletter appens data på tre steder den eier:

| Data | Windows | Linux | macOS |
| ------------------------- | -------------------------------------------- | ----------------------------------------------- | -------------------------------------------------------- |
| Innstillingslager, stemmeprofiler, logger | `%appdata%\github.com.thewh1teagle.vibe` | `~/.config/github.com.thewh1teagle.vibe` | `~/Library/Application Support/github.com.thewh1teagle.vibe` |
| Standardmappe for modeller, servercache, yt-dlp | `%localappdata%\github.com.thewh1teagle.vibe` | `~/.local/share/github.com.thewh1teagle.vibe` | *(samme mappe som ovenfor)* |
| Midlertidige filer | `%temp%\vibe_temp_*`, `%temp%\vibe*-updater*` | `/tmp/vibe_temp_*`, `/tmp/vibe*-updater*` | `vibe_temp_*` og `vibe*-updater*` i mappen for midlertidige filer |

På macOS faller de to datarøttene sammen i én mappe, så oppryddingen sletter den én gang.

Beholdes, alltid:

- **Dine møter og transkripsjoner** — prosjektmappen, `Documents/Vibe` som standard eller dit du flyttet den. Oppryddingen slår opp plasseringen i innstillingene før noe som helst slettes, så en flyttet katalog overlever også.
- **En modellmappe du har lagt et annet sted.** Bare standardplasseringen ovenfor er appdata; en egendefinert modellmappe er dine data.

Oppregningen er appens egen: installasjonsprogrammet og avinstalleringsprogrammet kaller den installerte binærfilens `clean-data`-kommando, som leser innstillingene for prosjektmappen og modellmappen før noe som helst slettes. Hvis innstillingsfilen finnes, men ikke kan leses, nekter kommandoen å slette fremfor å gjette.

## Windows

Avinstalleringsprogrammet avslutter med siden **Clean uninstall**: en avkrysningsboks (umerket som standard) som sletter dataene ovenfor når programfilene er fjernet. La den stå umerket, så forsvinner bare programfilene.

Installasjonsprogrammet viser den tilsvarende siden **Clean install** bare når det finner data fra en tidligere installasjon — en første installasjon ser den aldri. Krysser du den av, blir den samme slettingen utført før den nye versjonens første oppstart, slik at den ferske installasjonen starter med ferske standardverdier.

Begge sidene kjører oppryddingen gjennom den installerte binærfilen, så egendefinerte mapper beskyttes av de samme reglene. Kommandoen kan også kjøres manuelt fra en terminal:

```console
vibe clean-data list
vibe clean-data delete
```

`list` skriver ut slettelisten og unntakene; `delete` kjører den.

## Linux

Fjerning av pakken beholder dataene; fullstendig fjerning sletter dem:

```console
sudo apt remove vibe    # dataene blir igjen
sudo apt purge vibe     # dataene ovenfor slettes, prosjektmappen beholdes
```

På rpm-distribusjoner beholder også en enkel fjerning dataene; motstykket til purge er det eksplisitte samtykket:

```console
sudo VIBE_PURGE=1 dnf remove vibe
```

Vedlikeholderskriptene speiler den samme oppregningen: de leser hver brukers innstillinger for prosjektmappen og en egendefinert modellmappe før sletting, så en flyttet katalog overlever også der. XDG-flyttinger av konfigurasjons- eller datarøttene løses ikke opp av skriptene — slike mapper beholdes og slettes aldri feilaktig.

## macOS

Diskbildet har ingen installasjonssider, så oppryddingen er manuell. Hvis du har flyttet prosjektmappen, slå opp plasseringen først — den står oppført i innstillingsfilen denne oppryddingen er i ferd med å slette:

```sh
grep -o '"projectsPath": *"[^"]*"' "$HOME/Library/Application Support/github.com.thewh1teagle.vibe/app_config.json"
```

Slett deretter appens data:

```sh
rm -rf "$HOME/Library/Application Support/github.com.thewh1teagle.vibe"
rm -rf "${TMPDIR:-/tmp}"/vibe_temp_* "${TMPDIR:-/tmp}"/vibe*-updater*
```

Prosjektmappen (`~/Documents/Vibe` hvis du ikke har flyttet den) ligger ikke i noen av de to stiene, så den blir værende. En egendefinert modellmappe røres heller ikke — [Importer en egendefinert modell](/vibe/docs#use-a-custom-model) dekker hvor de ligger.

## Relaterte sider

- [Innstillinger og konfigurasjon](/vibe/docs#settings) for konfigurasjonsfilen og plasseringen dens.
- [Bytt oppdateringskanal](/vibe/docs#switch-update-channels) for å bytte mellom Release, Beta og Dev.
- [Installer Vibe](/vibe/docs#install) for den første installasjonen denne siden rydder opp etter.
