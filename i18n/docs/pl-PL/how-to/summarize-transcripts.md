<!-- source: 02fb5ffd25c2 -->

# Podsumuj transkrypcję

Vibe może zamienić gotową transkrypcję w podsumowanie, notatki lub tłumaczenie. Każda funkcja AI korzysta z usługi na tej maszynie — Ollama lub serwera zgodnego z OpenAI na localhost — więc transkrypcja nigdy nie opuszcza urządzenia przez aplikację. [Ustawienia i konfiguracja](/vibe/docs#settings) zawierają informacje o tym, gdzie przechowywane jest połączenie.

Podsumowania, pytania i asystent na żywo korzystają z jednego połączenia: zmień lokalny model raz, a wszystkie trzy zaczną go używać.

## Użyj lokalnego modelu Ollama

1. Zainstaluj [Ollama](https://ollama.com) i pobierz model, na przykład `ollama pull llama3.1`.
1. Otwórz **Ustawienia → Asystent AI**.
1. Ustaw **Platforma** na **Ollama**. Domyślny adres URL to `http://localhost:11434`.
1. Wybierz nazwę modelu.
1. Włącz **Podsumowania**, a opcjonalnie **Automatycznie podsumowuj nowe transkrypcje**.

Ollama działa na tej maszynie, więc transkrypcja pozostaje lokalna.

## Użyj serwera zgodnego z OpenAI

vLLM, LM Studio, serwer llama.cpp i wbudowane API OpenAI Ollamy działają, gdy nasłuchują na localhost.

1. Otwórz **Ustawienia → Asystent AI** i wybierz **Zgodny z OpenAI**.
1. Ustaw bazowy adres URL na serwer na tej maszynie, na przykład `http://localhost:1234/v1`.
1. Pozostaw klucz API pusty, chyba że lokalny serwer go wymaga.
1. Wybierz nazwę modelu.
1. Włącz **Podsumowania**.

Punkt końcowy musi wskazywać na localhost, 127.0.0.1 lub ::1. Vibe odrzuca każdy inny host, więc zdalnego punktu końcowego nie można skonfigurować przez pomyłkę.

## Podsumuj

1. Zakończ transkrypcję.
1. Otwórz akcję podsumowania w widoku transkrypcji.
1. Wybierz ustawienie wstępne i w razie potrzeby edytuj monit.
1. Uruchom je; wynik jest zapisywany wraz z projektem i można go wyeksportować obok transkrypcji.

Po włączeniu **Automatycznie podsumowuj nowe transkrypcje** podsumowanie uruchamia się, gdy tylko transkrypcja się zakończy.

## Dalsze kroki

- [Ustawienia i konfiguracja](/vibe/docs#settings) dla pliku konfiguracyjnego i sekcji ustawień.
- [Prywatność i projekt offline](/vibe/docs#privacy) — które usługi zachowują tekst na maszynie.
