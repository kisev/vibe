<!-- source: c290420a1e5b -->

# Besprechungsbrowser

Der Besprechungsbrowser ist ein einzelnes von Vibe gehostetes Fenster: Die Leiste von Vibe (Adresse, Zurück, Vorwärts, Neu laden, extern öffnen, Schließen und die Aufnahmeaktion) füllt den oberen Streifen, und die Seite nimmt den Rest desselben Fensters darunter ein. Es gibt keine separate, immer sichtbare Leiste. Diese Seite listet die Schemata, die Allowlist und die Einstellungspfade auf; [die Erklärung](../explanation/meeting-browser.md) behandelt, warum es so funktioniert, und [die Anleitung](../how-to/use-the-meeting-browser.md) die Schritte.

## URL-Schemata

| Schema | Wirkung |
| --- | --- |
| `zoommtg:` / `msteams:` / `teams:` / `webex:` | Öffnet die entsprechende Web-URL im Browserfenster, wenn ihr Host geladen werden darf, andernfalls im Systembrowser. Opt-in unter **Einstellungen → Aufnahme → Besprechungslinks in Vibe öffnen**; nur Windows und Linux |
| `vibe://download/?url=<model-url>` | Importiert ein Modell von einer benutzerdefinierten URL |

Eine als Startargument übergebene `https`-URL nimmt denselben Weg: das Browserfenster, wenn ihr Host geladen werden darf, andernfalls der Systembrowser. Vibe liefert keinen eigenen `vibe://open/`-Link aus — dieser Einstiegspunkt wurde entfernt, weil keine Besprechungsseite ihn ausgibt; die Besprechungsschemata anderer Anwendungen sind das, was diese Seiten bereits aufrufen.

## Plattform-Webviews

| Plattform | Webview |
| --- | --- |
| Windows | WebView2 (Chromium) |
| macOS | WKWebView |
| Linux | WebKitGTK |

Die Seite teilt sich die WebView2-Umgebung der App; WebView2 unterstützt kein zweites Datenverzeichnis in einem Prozess, und ein Versuch, eines zu verwenden, ist das, was früher das Fenster leer und die App nicht bedienbar zurückließ. Es werden keine Skripte in die Seite injiziert.

Das Fenster enthält zwei untergeordnete Webviews: die app-eigene Leiste, die die Fähigkeiten der App hat, und die entfernte Seite, die keine hat. Dieses Layout mit mehreren Webviews wird nur auf Desktop-Windows und -Linux unterstützt. Unter macOS fällt Vibe auf ein reines seitenbasiertes `WebviewWindow` ohne Leiste im Fenster zurück (die Seite lädt weiterhin in Vibe; die Aufnahme bleibt im Hauptfenster, und **Im Systembrowser öffnen** bleibt der Ausweg).

## Erlaubte Domains

Der eingebettete Browser ist eine Allowlist. Nur Hosts in `browser.allowedHosts` (bearbeitet unter **Einstellungen → Aufnahme → Erlaubte Domains**) dürfen laden, und ein Host deckt über https seine Subdomains ab; eine `http`-URL lädt nie. Es gibt keine vorbefüllten Standardwerte: Die Liste startet leer, und der frühere Wert `meeting.browserHosts` wird beim Start einmal dorthin migriert.

Jede Top-Level-Navigation und jede Ressourcenanfrage von einem nicht gelisteten Ursprung wird abgelehnt, und der Ursprung wird einmal unter **Blockiert** festgehalten, neueste zuerst. Das Zulassen eines blockierten Hosts fügt ihn zur Liste hinzu, entfernt ihn aus **Blockiert** und lädt die geöffneten Seiten neu. Jede Engine erzwingt den Ressourcenteil mit ihrem eigenen Mechanismus — `WebResourceRequested` von WebView2 unter Windows, ein kompilierter WebKitGTK-Inhaltsfilter unter Linux, eine `WKContentRuleList` unter macOS — und eine Engine, deren Filter sich nicht installieren lässt, meldet die Lücke und zieht `strict` für diesen Lauf zurück. Der Windows-Handler fragt die zwischengespeicherte Richtlinie pro Anfrage ab, und die kompilierten Engines tauschen ihre Regelliste aus, wenn die Richtlinie gespeichert wird, sodass der Modus jede Anfrage entscheidet und nicht das Alter des Fensters.

Zwei Modi entscheiden, wie weit das reicht, unter `browser.policy` (**Einstellungen → Aufnahme → Blockierungsrichtlinie**). `strict` ist der Standard: Jeder Ursprung, ob Navigation oder Ressource, muss auf der Liste stehen. `trusted-site` lässt eine auf einem erlaubten Host geöffnete Seite ihre Ressourcen von überall laden — nützlich, wenn eine Seite Skripte und Schriftarten von einem CDN bezieht —, während Links zu anderen Domains weiterhin abgelehnt werden. Die Navigation ist in beiden Modi geschützt; es gibt keinen Modus, der die Allowlist fallen lässt. Der Modus wird beim Start zwischengespeichert und ersetzt, wenn die Einstellungen ihn speichern, sodass eine Änderung ein bereits geöffnetes Fenster bei seiner nächsten Anfrage erreicht — kein Schließen und erneutes Öffnen. Solange der strikte Modus etwas blockiert hat, lässt eine Schaltfläche in der Leiste die Leiste wachsen, um die blockierten Hosts anzuzeigen, und erlaubt jeden von ihnen direkt, ohne die Einstellungen zu besuchen. Die Liste ist Teil der Leisten-Webview, kein Popup: Die Seite schrumpft darunter, sodass kein Eintrag je abgeschnitten wird.

## Einstellungen und Aktionen

| Wo | Was |
| --- | --- |
| Startseite → **Besprechungsbrowser** | Fügen Sie einen Link ein und öffnen Sie ihn im einzigen Browserfenster, ohne die Einstellungen zu besuchen |
| Einstellungen → Aufnahme → **In Vibe öffnen** | Fügen Sie einen Link ein und öffnen Sie ihn im einzigen Browserfenster |
| Einstellungen → Aufnahme → **Erlaubte Domains** | Fügen Sie die Domains hinzu, die der Browser laden darf, oder entfernen Sie sie |
| Einstellungen → Aufnahme → **Blockiert** | Erlauben Sie einen Host, den der Browser abgelehnt hat; die Seite lädt neu |
| Browserleiste (oben im Fenster) | Adresse, Zurück, Vorwärts, Neu laden, Schließen, **Im Systembrowser öffnen** |
| Browserleiste (oben im Fenster) | Mikrofon- und Lautsprecherauswahl, die dieselben Geräte schreibt wie **Einstellungen → Aufnahme** |
| Browserleiste (oben im Fenster) | **Diese Besprechung aufnehmen** und Beenden während einer Aufnahme |

Der Recorder erfasst das konfigurierte Mikrofon und, wenn aktiviert, das Systemaudio-Loopback. Die Auswahlen in der Leiste ändern dieselbe Auswahl, die das Hauptfenster verwendet; während eine Aufnahme läuft, sind beide deaktiviert und nennen die Geräte, die tatsächlich erfasst werden, einschließlich einer Quelle, die nicht aufgenommen wird. Das Schließen des Fensters während einer Aufnahme fragt, ob beendet oder im Hintergrund weiter aufgenommen werden soll.

## Grenzen

- Nur ein registriertes Besprechungsschema oder ein `https`-Startargument kommt automatisch an. `https`-Klicks bleiben im Browser, weil Vibe nicht der Standardbrowser ist.
- DRM-lastige oder WebRTC-feindliche Seiten funktionieren möglicherweise besser im Systembrowser; **Im Systembrowser öffnen** ist der unterstützte Ausweichweg.
- Windows ist die zuerst validierte Plattform. Windows und Linux erhalten das vollständige Einzelfenster-Layout; macOS fällt auf ein reines Seitenfenster ohne Leiste im Fenster zurück, verwenden Sie daher das Hauptfenster zum Aufnehmen oder den Systembrowser für den Anruf.
