<!-- source: 02fb5ffd25c2 -->

# Transkript zusammenfassen

Vibe kann aus einem fertigen Transkript eine Zusammenfassung, Notizen oder eine Übersetzung machen. Jede KI-Funktion nutzt einen Dienst auf diesem Rechner — Ollama oder einen OpenAI-kompatiblen Server auf localhost —, daher verlässt das Transkript das Gerät nie über die App. [Einstellungen und Konfiguration](/vibe/docs#settings) listet, wo die Verbindung gespeichert ist.

Zusammenfassungen, Fragen und der Live-Assistent teilen sich eine Verbindung: Ändern Sie das lokale Modell einmal, und alle drei nutzen es.

## Ein lokales Ollama-Modell verwenden

1. Installieren Sie [Ollama](https://ollama.com) und laden Sie ein Modell, zum Beispiel `ollama pull llama3.1`.
1. Öffnen Sie **Einstellungen → KI**.
1. Setzen Sie **Plattform** auf **Ollama**. Die Standard-URL ist `http://localhost:11434`.
1. Wählen Sie den Modellnamen.
1. Aktivieren Sie **Zusammenfassungen** und optional **Neue Transkripte automatisch zusammenfassen**.

Ollama läuft auf diesem Rechner, daher bleibt das Transkript lokal.

## Einen OpenAI-kompatiblen Server verwenden

vLLM, LM Studio, llama.cpp-Server und Ollamas eigene OpenAI-API funktionieren alle, wenn sie auf localhost lauschen.

1. Öffnen Sie **Einstellungen → KI** und wählen Sie **OpenAI-kompatibel**.
1. Setzen Sie die Basis-URL auf den Server auf diesem Rechner, zum Beispiel `http://localhost:1234/v1`.
1. Lassen Sie den API-Schlüssel leer, sofern der lokale Server keinen verlangt.
1. Wählen Sie den Modellnamen.
1. Aktivieren Sie **Zusammenfassungen**.

Der Endpunkt muss auf localhost, 127.0.0.1 oder ::1 auflösen. Vibe lehnt jeden anderen Host ab, daher lässt sich ein entfernter Endpunkt nicht versehentlich konfigurieren.

## Zusammenfassen

1. Schließen Sie eine Transkription ab.
1. Öffnen Sie die Zusammenfassungsaktion in der Transkriptansicht.
1. Wählen Sie eine Voreinstellung und bearbeiten Sie bei Bedarf den Prompt.
1. Führen Sie sie aus; das Ergebnis wird mit dem Projekt gespeichert und kann neben dem Transkript exportiert werden.

Wenn **Neue Transkripte automatisch zusammenfassen** aktiviert ist, läuft die Zusammenfassung, sobald eine Transkription abgeschlossen ist.

## Nächste Schritte

- [Einstellungen und Konfiguration](/vibe/docs#settings) für die Konfigurationsdatei und die Einstellungsbereiche.
- [Datenschutz und Offline-Design](/vibe/docs#privacy) dafür, welche Dienste den Text auf dem Rechner lassen.
