<!-- source: c290420a1e5b -->

# Przeglądarka spotkań

Przeglądarka spotkań to jedno okno hostowane przez Vibe: pasek Vibe (adres, wstecz, dalej, odświeżenie, otwarcie w przeglądarce systemowej, zamknięcie i akcja nagrywania) wypełnia górny pas, a strona zajmuje resztę tego samego okna pod nim. Nie ma osobnego paska zawsze na wierzchu. Ta strona wymienia schematy, listę dozwolonych i ścieżki ustawień; [wyjaśnienie](../explanation/meeting-browser.md) opisuje, dlaczego działa to w ten sposób, a [instrukcja](../how-to/use-the-meeting-browser.md) — poszczególne kroki.

## Schematy URL

| Schemat | Efekt |
| --- | --- |
| `zoommtg:` / `msteams:` / `teams:` / `webex:` | Otwórz równoważny adres internetowy w oknie przeglądarki, gdy jego host może się wczytać, w przeciwnym razie w przeglądarce systemowej. Opcja do włączenia w **Ustawienia → Nagrywanie → Otwieraj linki do spotkań w Vibe**; tylko Windows i Linux |
| `vibe://download/?url=<model-url>` | Zaimportuj model z niestandardowego adresu URL |

Adres `https` przekazany jako argument uruchomienia przechodzi tą samą drogą: okno przeglądarki, gdy jego host może się wczytać, w przeciwnym razie przeglądarka systemowa. Vibe nie dostarcza własnego linku `vibe://open/` — ten punkt wejścia został usunięty, ponieważ żadna strona spotkania go nie emituje; schematy spotkań innych aplikacji to właśnie to, co te strony już wywołują.

## Webview platform

| Platforma | Webview |
| --- | --- |
| Windows | WebView2 (Chromium) |
| macOS | WKWebView |
| Linux | WebKitGTK |

Strona współdzieli środowisko WebView2 aplikacji; WebView2 nie obsługuje drugiego katalogu danych w jednym procesie, a próba użycia takiego katalogu jest właśnie tym, co kiedyś pozostawiało okno puste, a aplikację niereagującą. Do strony nie są wstrzykiwane żadne skrypty.

Okno zawiera dwa podrzędne webview: pasek należący do aplikacji, który ma uprawnienia aplikacji, oraz zdalną stronę, która nie ma żadnych. Ten układ wielu webview jest obsługiwany tylko na desktopowym Windows i Linux. W macOS Vibe przechodzi do zwykłego `WebviewWindow` tylko ze stroną, bez paska w oknie (strona nadal wczytuje się w Vibe; nagrywanie pozostaje w głównym oknie, a **Otwórz w przeglądarce systemowej** pozostaje wyjściem awaryjnym).

## Dozwolone domeny

Osadzona przeglądarka jest listą dozwolonych. Wczytywać mogą się tylko hosty z `browser.allowedHosts` (edytowane w **Ustawienia → Nagrywanie → Dozwolone domeny**), a host obejmuje swoje subdomeny przez https; adres `http` nigdy się nie wczytuje. Nie ma żadnych domyślnych wpisów: lista zaczyna się pusta, a poprzednia wartość `meeting.browserHosts` jest do niej migrowana raz przy uruchomieniu.

Każda nawigacja najwyższego poziomu i każde żądanie zasobu z niewymienionego źródła jest odrzucane, a źródło jest zapisywane raz w sekcji **Zablokowane**, najnowsze pierwsze. Zezwolenie na zablokowany host dodaje go do listy, usuwa z **Zablokowane** i ponownie wczytuje otwarte strony. Każdy silnik wymusza część dotyczącą zasobów własnym mechanizmem — `WebResourceRequested` WebView2 w Windows, skompilowany filtr treści WebKitGTK w Linuksie, `WKContentRuleList` w macOS — a silnik, którego filtru nie da się zainstalować, zgłasza lukę i wycofuje `strict` na czas tego uruchomienia. Procedura obsługi w Windows pyta przy każdym żądaniu o buforowane zasady, a skompilowane silniki podmieniają swoją listę reguł, gdy zasady zostaną zapisane, więc o każdym żądaniu decyduje tryb, a nie wiek okna.

O tym, jak daleko to sięga, decydują dwa tryby w `browser.policy` (**Ustawienia → Nagrywanie → Zasady blokowania**). `strict` jest domyślny: każde źródło, czy to nawigacja, czy zasób, musi znajdować się na liście. `trusted-site` pozwala stronie otwartej na dozwolonym hoście wczytywać zasoby z dowolnego miejsca — przydatne, gdy witryna pobiera skrypty i czcionki z CDN — podczas gdy linki do innych domen nadal są odrzucane. Nawigacja jest ograniczana w obu trybach; nie ma trybu, który usuwa listę dozwolonych. Tryb jest buforowany przy starcie i zastępowany, gdy Ustawienia go zapisują, więc zmiana dotyczy już otwartego okna przy jego następnym żądaniu — bez zamykania i ponownego otwierania. Dopóki tryb ścisły coś zablokował, jeden przycisk na pasku powiększa pasek, aby pokazać zablokowane hosty i zezwolić na dowolny z nich na miejscu, bez odwiedzania Ustawień. Lista jest częścią webview paska, a nie wyskakującym oknem: strona kurczy się pod nią, więc żaden wpis nigdy nie jest przycięty.

## Ustawienia i akcje

| Gdzie | Co |
| --- | --- |
| Strona główna → **Przeglądarka spotkań** | Wklej link i otwórz go w jednym oknie przeglądarki, bez odwiedzania Ustawień |
| Ustawienia → Nagrywanie → **Otwórz w Vibe** | Wklej link i otwórz go w jednym oknie przeglądarki |
| Ustawienia → Nagrywanie → **Dozwolone domeny** | Dodaj lub usuń domeny, które przeglądarka może wczytywać |
| Ustawienia → Nagrywanie → **Zablokowane** | Zezwól na host, którego przeglądarka odmówiła; strona wczytuje się ponownie |
| Pasek przeglądarki (góra okna) | Adres, wstecz, dalej, odświeżenie, zamknięcie, **Otwórz w przeglądarce systemowej** |
| Pasek przeglądarki (góra okna) | Selektory mikrofonu i głośników, zapisujące te same urządzenia co **Ustawienia → Nagrywanie** |
| Pasek przeglądarki (góra okna) | **Nagraj tę rozmowę** i zatrzymanie podczas nagrywania |

Rejestrator przechwytuje skonfigurowany mikrofon i, gdy włączono, pętlę zwrotną dźwięku systemowego. Selektory na pasku zmieniają ten sam wybór, którego używa główne okno; podczas nagrywania oba są wyłączone i nazywają urządzenia, które faktycznie przechwytuje, w tym źródło, którego to nagranie nie przechwytuje. Zamknięcie okna podczas nagrywania pyta, czy zatrzymać nagrywanie, czy kontynuować je w tle.

## Ograniczenia

- Tylko zarejestrowany schemat spotkania lub argument uruchomienia `https` trafia automatycznie. Kliknięcia `https` pozostają w przeglądarce, ponieważ Vibe nie jest domyślną przeglądarką.
- Witryny z dużym DRM lub nieprzyjazne WebRTC mogą działać lepiej w przeglądarce systemowej; **Otwórz w przeglądarce systemowej** to obsługiwany wariant awaryjny.
- Windows jest platformą sprawdzoną jako pierwsza. Windows i Linux otrzymują pełny układ jednego okna; macOS przechodzi do okna tylko ze stroną, bez paska w oknie, więc nagrywaj z głównego okna albo użyj przeglądarki systemowej do rozmowy.
