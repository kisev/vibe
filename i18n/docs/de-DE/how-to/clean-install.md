<!-- source: 3bdf256fcf92 -->

# Saubere Installation oder saubere Deinstallation

Ein sauberer Start löscht Vibes eigene Daten — veraltete Einstellungen, Modelle aus zurückgezogenen Formaten, Caches, Protokolle — ohne das eine zu berühren, das niemals verloren gehen darf: die gespeicherten Besprechungen und Transkripte. Dieselbe Bereinigung wird bei der Deinstallation, bei der Installation über eine alte Version und von Hand unter Linux und macOS angeboten.

## Was gelöscht wird und was bleibt

Eine saubere Installation oder saubere Deinstallation löscht die Daten der App an drei Orten, die ihr gehören:

| Daten | Windows | Linux | macOS |
| ------------------------- | -------------------------------------------- | ----------------------------------------------- | -------------------------------------------------------- |
| Einstellungsspeicher, Stimmprofile, Protokolle | `%appdata%\github.com.thewh1teagle.vibe` | `~/.config/github.com.thewh1teagle.vibe` | `~/Library/Application Support/github.com.thewh1teagle.vibe` |
| Standard-Modellordner, Server-Cache, yt-dlp | `%localappdata%\github.com.thewh1teagle.vibe` | `~/.local/share/github.com.thewh1teagle.vibe` | *(derselbe Ordner wie oben)* |
| Temporäre Dateien | `%temp%\vibe_temp_*`, `%temp%\vibe*-updater*` | `/tmp/vibe_temp_*`, `/tmp/vibe*-updater*` | die `vibe_temp_*` und `vibe*-updater*` im Ordner für temporäre Dateien |

Unter macOS fallen die beiden Datenwurzeln in einen Ordner zusammen, daher löscht die Bereinigung ihn nur einmal.

Bleibt immer erhalten:

- **Ihre Besprechungen und Transkripte** — der Projektordner, standardmäßig `Documents/Vibe` oder wohin Sie ihn verschoben haben. Die Bereinigung ermittelt seinen Ort aus den Einstellungen, bevor irgendetwas gelöscht wird, sodass auch ein verschobener Katalog überlebt.
- **Ein Modellordner, den Sie an einen anderen Ort gelegt haben.** Nur der obige Standardort ist App-Daten; ein eigener Modellordner gehört zu Ihren Daten.

Die Aufzählung stammt aus der App selbst: Installations- und Deinstallationsprogramm rufen den `clean-data`-Befehl der installierten Binärdatei auf, der die Einstellungen für den Projektordner und den Modellordner liest, bevor irgendetwas gelöscht wird. Existiert die Einstellungsdatei, lässt sie sich aber nicht lesen, verweigert der Befehl die Löschung, statt zu raten.

## Windows

Das Deinstallationsprogramm endet mit der Seite **Clean uninstall**: ein Kontrollkästchen (standardmäßig nicht gesetzt), das die obigen Daten löscht, sobald die Programmdateien entfernt sind. Lassen Sie es ungesetzt, dann verschwinden nur die Programmdateien.

Das Installationsprogramm zeigt die passende Seite **Clean install** nur, wenn es Daten einer früheren Installation findet — eine Erstinstallation sieht sie nie. Ein Häkchen wendet dieselbe Löschung vor dem ersten Start der neuen Version an, sodass die frische Installation mit frischen Standardwerten beginnt.

Beide Seiten führen die Bereinigung über die installierte Binärdatei aus, sodass eigene Ordner durch dieselben Regeln geschützt sind. Der Befehl lässt sich auch von Hand in einem Terminal ausführen:

```console
vibe clean-data list
vibe clean-data delete
```

`list` gibt die Löschliste und die Ausschlüsse aus; `delete` führt sie aus.

## Linux

Das Entfernen des Pakets behält die Daten; das vollständige Entfernen löscht sie:

```console
sudo apt remove vibe    # Daten bleiben erhalten
sudo apt purge vibe     # die obigen Daten werden gelöscht, der Projektordner bleibt
```

Auf rpm-Distributionen behält auch eine einfache Entfernung die Daten; das Gegenstück zu purge ist das ausdrückliche Opt-in:

```console
sudo VIBE_PURGE=1 dnf remove vibe
```

Die Betreuungsskripte spiegeln dieselbe Aufzählung: Sie lesen vor dem Löschen die Einstellungen jedes Benutzers für den Projektordner und einen eigenen Modellordner, sodass dort ebenfalls ein verschobener Katalog überlebt. XDG-Verlagerungen der Konfigurations- oder Datenwurzeln werden von den Skripten nicht aufgelöst — solche Ordner bleiben erhalten und werden nie zu Unrecht gelöscht.

## macOS

Das Disk-Image hat keine Installationsseiten, daher erfolgt die Bereinigung von Hand. Haben Sie den Projektordner verschoben, sehen Sie zuerst seinen Ort nach — er steht in der Einstellungsdatei, die diese Bereinigung gleich löschen wird:

```sh
grep -o '"projectsPath": *"[^"]*"' "$HOME/Library/Application Support/github.com.thewh1teagle.vibe/app_config.json"
```

Löschen Sie danach die Daten der App:

```sh
rm -rf "$HOME/Library/Application Support/github.com.thewh1teagle.vibe"
rm -rf "${TMPDIR:-/tmp}"/vibe_temp_* "${TMPDIR:-/tmp}"/vibe*-updater*
```

Der Projektordner (`~/Documents/Vibe`, falls Sie ihn nicht verschoben haben) liegt in keinem der beiden Pfade, daher bleibt er erhalten. Ein eigener Modellordner wird ebenfalls nicht angetastet — [Eigenes Modell importieren](/vibe/docs#use-a-custom-model) deckt ab, wo diese liegen.

## Verwandte Seiten

- [Einstellungen und Konfiguration](/vibe/docs#settings) für die Konfigurationsdatei und ihren Speicherort.
- [Update-Kanäle wechseln](/vibe/docs#switch-update-channels) für den Wechsel zwischen Release, Beta und Dev.
- [Vibe installieren](/vibe/docs#install) für die erste Installation, nach der diese Seite aufräumt.
