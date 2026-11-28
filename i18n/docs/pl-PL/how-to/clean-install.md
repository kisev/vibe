<!-- source: 3bdf256fcf92 -->

# Czysta instalacja lub czysta deinstalacja

Czysty start usuwa dane samego Vibe — przestarzałe ustawienia, modele z wycofanych formatów, pamięci podręczne, logi — nie dotykając jedynego, czego nigdy nie wolno stracić: zapisanych spotkań i transkrypcji. To samo czyszczenie jest oferowane przy deinstalacji, przy instalacji na starszą wersję i ręcznie na Linux i macOS.

## Co jest usuwane, a co zachowywane

Czysta instalacja lub czysta deinstalacja usuwa dane aplikacji w trzech miejscach, które do niej należą:

| Dane | Windows | Linux | macOS |
| ------------------------- | -------------------------------------------- | ----------------------------------------------- | -------------------------------------------------------- |
| Magazyn ustawień, profile głosowe, logi | `%appdata%\github.com.thewh1teagle.vibe` | `~/.config/github.com.thewh1teagle.vibe` | `~/Library/Application Support/github.com.thewh1teagle.vibe` |
| Domyślny folder modeli, pamięć podręczna serwera, yt-dlp | `%localappdata%\github.com.thewh1teagle.vibe` | `~/.local/share/github.com.thewh1teagle.vibe` | *(ten sam folder co powyżej)* |
| Pliki tymczasowe | `%temp%\vibe_temp_*`, `%temp%\vibe*-updater*` | `/tmp/vibe_temp_*`, `/tmp/vibe*-updater*` | `vibe_temp_*`, `vibe*-updater*` w folderze tymczasowym |

W macOS oba korzenie danych pokrywają się w jednym folderze, więc czyszczenie usuwa go tylko raz.

Zawsze zachowywane:

- **Twoje spotkania i transkrypcje** — folder projektów, domyślnie `Documents/Vibe` lub tam, gdzie go przeniosłeś. Czyszczenie odczytuje jego lokalizację z ustawień, zanim cokolwiek usunie, więc przeniesiony katalog też przetrwa.
- **Folder modeli wskazany w inne miejsce.** Tylko domyślna lokalizacja powyżej to dane aplikacji; własny folder modeli to Twoje dane.

Wyliczenie należy do samej aplikacji: instalator i deinstalator wywołują polecenie `clean-data` zainstalowanego pliku binarnego, które przed usunięciem czegokolwiek odczytuje z ustawień folder projektów i folder modeli. Jeśli plik ustawień istnieje, ale nie da się go odczytać, polecenie odmawia usunięcia zamiast zgadywać.

## Windows

Deinstalator kończy się stroną **Clean uninstall**: polem wyboru (domyślnie odznaczonym), które usuwa powyższe dane po usunięciu plików programu. Zostaw je odznaczone, a usunięte zostaną tylko pliki programu.

Instalator pokazuje odpowiadającą stronę **Clean install** tylko wtedy, gdy znajdzie dane z poprzedniej instalacji — przy pierwszej instalacji nigdy się nie pojawi. Zaznaczenie tego pola wykonuje to samo usunięcie przed pierwszym uruchomieniem nowej wersji, więc świeża instalacja zaczyna od świeżych wartości domyślnych.

Obie strony wykonują czyszczenie przez zainstalowany plik binarny, więc własne foldery chronią te same reguły. Polecenie można też uruchomić ręcznie z terminala:

```console
vibe clean-data list
vibe clean-data delete
```

`list` wypisuje listę usuwanych elementów i wykluczenia; `delete` ją wykonuje.

## Linux

Usunięcie pakietu zachowuje dane; całkowite usunięcie je usuwa:

```console
sudo apt remove vibe    # dane zostają
sudo apt purge vibe     # powyższe dane są usuwane, folder projektów zostaje
```

W dystrybucjach rpm zwykłe usunięcie również zachowuje dane; odpowiednikiem całkowitego usunięcia jest wyraźne włączenie opcji:

```console
sudo VIBE_PURGE=1 dnf remove vibe
```

Skrypty opiekuna pakietu odzwierciedlają to samo wyliczenie: przed usunięciem odczytują ustawienia każdego użytkownika dla folderu projektów i własnego folderu modeli, więc przeniesiony katalog przetrwa również tam. Przeniesienia korzeni konfiguracji lub danych przez XDG nie są rozwiązywane przez skrypty — takie foldery są zachowywane, nigdy błędnie usunięte.

## macOS

Obraz dysku nie ma stron instalatora, więc czyszczenie jest ręczne. Jeśli przeniosłeś folder projektów, najpierw sprawdź jego lokalizację — jest zapisana w pliku ustawień, który to czyszczenie właśnie ma usunąć:

```sh
grep -o '"projectsPath": *"[^"]*"' "$HOME/Library/Application Support/github.com.thewh1teagle.vibe/app_config.json"
```

Następnie usuń dane aplikacji:

```sh
rm -rf "$HOME/Library/Application Support/github.com.thewh1teagle.vibe"
rm -rf "${TMPDIR:-/tmp}"/vibe_temp_* "${TMPDIR:-/tmp}"/vibe*-updater*
```

Folder projektów (`~/Documents/Vibe`, chyba że go przeniosłeś) nie leży w żadnej z tych ścieżek, więc zostaje. Własny folder modeli też nie jest dotykany — [Importuj własny model](/vibe/docs#use-a-custom-model) opisuje, gdzie takie modele żyją.

## Powiązane strony

- [Ustawienia i konfiguracja](/vibe/docs#settings) o pliku konfiguracyjnym i jego lokalizacji.
- [Przełączanie kanałów aktualizacji](/vibe/docs#switch-update-channels) o przechodzeniu między Release, Beta i Dev.
- [Zainstaluj Vibe](/vibe/docs#install) o pierwszej instalacji, po której ta strona sprząta.
