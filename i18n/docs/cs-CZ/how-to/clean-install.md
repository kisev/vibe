<!-- source: 3bdf256fcf92 -->

# Čistá instalace nebo čistá odinstalace

Čistý začátek smaže data samotného Vibe — zastaralá nastavení, modely z vyřazených formátů, mezipaměti, logy — aniž by se dotkl jediné věci, která se nikdy nesmí ztratit: uložených schůzek a přepisů. Stejné vyčištění se nabízí při odinstalaci, při instalaci přes starou verzi a ručně na Linuxu a macOS.

## Co se maže a co zůstává

Čistá instalace nebo čistá odinstalace smaže data aplikace na třech místech, která jí patří:

| Data | Windows | Linux | macOS |
| ------------------------- | -------------------------------------------- | ----------------------------------------------- | -------------------------------------------------------- |
| Úložiště nastavení, hlasové profily, logy | `%appdata%\github.com.thewh1teagle.vibe` | `~/.config/github.com.thewh1teagle.vibe` | `~/Library/Application Support/github.com.thewh1teagle.vibe` |
| Výchozí složka s modely, mezipaměť serveru, yt-dlp | `%localappdata%\github.com.thewh1teagle.vibe` | `~/.local/share/github.com.thewh1teagle.vibe` | *(stejná složka jako výše)* |
| Dočasné soubory | `%temp%\vibe_temp_*`, `%temp%\vibe*-updater*` | `/tmp/vibe_temp_*`, `/tmp/vibe*-updater*` | `vibe_temp_*`, `vibe*-updater*` v dočasné složce |

V macOS se oba kořeny dat kryjí v jedné složce, takže vyčištění ji maže jen jednou.

Vždy se zachovává:

- **Vaše schůzky a přepisy** — složka projektů, výchozí `Documents/Vibe`, nebo kdekoli jste ji přesunuli. Vyčištění před smazáním čehokoli zjistí její umístění z nastavení, takže přežije i přesunutý katalog.
- **Složka s modely, kterou jste nasměrovali jinam.** Jen výchozí umístění výše je data aplikace; vlastní složka s modely jsou vaše data.

Výčet patří samotné aplikaci: instalační i odinstalační program volají příkaz `clean-data` nainstalované binárky, který před smazáním čehokoli přečte nastavení pro složku projektů a složku s modely. Pokud soubor s nastavením existuje, ale nejde přečíst, příkaz smazání raději odmítne, než aby hádal.

## Windows

Odinstalační program končí stránkou **Clean uninstall**: zaškrtávacím políčkem (ve výchozím stavu nezaškrtnutým), které po odstranění souborů programu smaže výše uvedená data. Nechte ho nezaškrtnuté a odstraní se jen soubory programu.

Instalační program zobrazí odpovídající stránku **Clean install** jen tehdy, když najde data z předchozí instalace — při první instalaci se nikdy neukáže. Zaškrtnutím se před prvním spuštěním nové verze provede stejné smazání, takže čerstvá instalace začíná s čerstvými výchozími hodnotami.

Obě stránky spouštějí vyčištění přes nainstalovanou binárku, takže vlastní složky chrání stejná pravidla. Příkaz lze spustit i ručně z terminálu:

```console
vibe clean-data list
vibe clean-data delete
```

`list` vypíše seznam ke smazání a výjimky; `delete` ho provede.

## Linux

Odebrání balíčku data ponechá; úplné odstranění je smaže:

```console
sudo apt remove vibe    # data zůstávají
sudo apt purge vibe     # výše uvedená data se mažou, složka projektů zůstává
```

V distribucích rpm obyčejné odebrání data také ponechá; ekvivalent úplného odstranění je výslovný souhlas:

```console
sudo VIBE_PURGE=1 dnf remove vibe
```

Skripty správce balíčku zrcadlí stejný výčet: před mazáním přečtou nastavení každého uživatele pro složku projektů a vlastní složku s modely, takže přežije přesunutý katalog i tam. Přemístění kořenů konfigurace nebo dat přes XDG skripty nerozřeší — takové složky se zachovávají, nikdy se omylem nesmažou.

## macOS

Diskový obraz nemá stránky instalačního programu, takže vyčištění je ruční. Pokud jste složku projektů přesunuli, nejdřív si zjistěte její umístění — je zaznamenané v souboru nastavení, který se toto vyčištění chystá smazat:

```sh
grep -o '"projectsPath": *"[^"]*"' "$HOME/Library/Application Support/github.com.thewh1teagle.vibe/app_config.json"
```

Pak smažte data aplikace:

```sh
rm -rf "$HOME/Library/Application Support/github.com.thewh1teagle.vibe"
rm -rf "${TMPDIR:-/tmp}"/vibe_temp_* "${TMPDIR:-/tmp}"/vibe*-updater*
```

Složka projektů (`~/Documents/Vibe`, pokud jste ji nepřesunuli) není v žádné z těchto cest, takže zůstává. Vlastní složka s modely zůstává nedotčená — [Import vlastního modelu](/vibe/docs#use-a-custom-model) popisuje, kde takové modely žijí.

## Související stránky

- [Nastavení a konfigurace](/vibe/docs#settings) o konfiguračním souboru a jeho umístění.
- [Přepínání kanálů aktualizací](/vibe/docs#switch-update-channels) o přecházení mezi Release, Beta a Dev.
- [Instalace Vibe](/vibe/docs#install) o první instalaci, po které tato stránka uklízí.
