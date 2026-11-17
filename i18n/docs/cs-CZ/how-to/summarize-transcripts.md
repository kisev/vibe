<!-- source: 02fb5ffd25c2 -->

# Shrnutí přepisu

Vibe umí z hotového přepisu udělat shrnutí, poznámky nebo překlad. Každá funkce AI používá službu na tomto počítači — Ollama nebo server kompatibilní s OpenAI na localhostu — takže přes aplikaci neopustí zařízení žádný přepis. [Nastavení a konfigurace](/vibe/docs#settings) uvádějí, kde je připojení uloženo.

Shrnutí, dotazy a živý asistent sdílejí jedno připojení: změňte lokální model jednou a všechny tři jej použijí.

## Použití lokálního modelu Ollama

1. Nainstalujte [Ollama](https://ollama.com) a stáhněte model, například `ollama pull llama3.1`.
1. Otevřete **Nastavení → AI**.
1. Nastavte **Platforma** na **Ollama**. Výchozí URL je `http://localhost:11434`.
1. Vyberte název modelu.
1. Zapněte **Shrnutí** a volitelně **Automaticky shrnovat nové přepisy**.

Ollama běží na tomto počítači, takže přepis zůstává lokálně.

## Použití serveru kompatibilního s OpenAI

vLLM, LM Studio, server llama.cpp i vlastní OpenAI API Ollamy fungují, když naslouchají na localhostu.

1. Otevřete **Nastavení → AI** a zvolte **Kompatibilní s OpenAI**.
1. Nastavte základní URL na server na tomto počítači, například `http://localhost:1234/v1`.
1. Ponechte API klíč prázdný, pokud jej místní server nevyžaduje.
1. Vyberte název modelu.
1. Zapněte **Shrnutí**.

Koncový bod musí ukazovat na localhost, 127.0.0.1 nebo ::1. Vibe odmítá jakéhokoli jiného hostitele, takže vzdálený koncový bod nelze omylem nastavit.

## Shrnutí

1. Dokončete přepis.
1. Otevřete akci shrnutí v zobrazení přepisu.
1. Vyberte předvolbu a v případě potřeby upravte zadání (prompt).
1. Spusťte ji; výsledek se uloží s projektem a lze jej exportovat vedle přepisu.

Když je zapnuté **Automaticky shrnovat nové přepisy**, shrnutí se spustí hned po dokončení přepisu.

## Další kroky

- [Nastavení a konfigurace](/vibe/docs#settings) pro konfigurační soubor a sekce nastavení.
- [Soukromí a offline návrh](/vibe/docs#privacy) pro to, které služby drží text na počítači.
