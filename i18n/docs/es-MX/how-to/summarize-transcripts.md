<!-- source: 02fb5ffd25c2 -->

# Resume una transcripción

Vibe puede convertir una transcripción terminada en un resumen, notas o una traducción. Todas las funciones de IA usan un servicio en esta máquina —Ollama o un servidor compatible con OpenAI en localhost—, así que la transcripción nunca sale del dispositivo a través de la aplicación. [Configuración y ajustes](/vibe/docs#settings) indica dónde se guarda la conexión.

Los resúmenes, las preguntas y el asistente en directo comparten una sola conexión: cambia el modelo local una vez y los tres la usan.

## Usa un modelo local de Ollama

1. Instala [Ollama](https://ollama.com) y descarga un modelo, por ejemplo `ollama pull llama3.1`.
1. Abre **Configuración → Asistente de IA**.
1. Establece **Plataforma** en **Ollama**. La URL predeterminada es `http://localhost:11434`.
1. Elige el nombre del modelo.
1. Activa **Resúmenes** y, si quieres, **Resumir automáticamente las transcripciones nuevas**.

Ollama se ejecuta en esta máquina, así que la transcripción permanece local.

## Usa un servidor compatible con OpenAI

vLLM, LM Studio, el servidor de llama.cpp y la propia API de OpenAI de Ollama funcionan cuando escuchan en localhost.

1. Abre **Configuración → Asistente de IA** y elige **Compatible con OpenAI**.
1. Establece la URL base en el servidor de esta máquina, por ejemplo `http://localhost:1234/v1`.
1. Deja la clave de API vacía a menos que el servidor local pida una.
1. Elige el nombre del modelo.
1. Activa **Resúmenes**.

El endpoint debe resolverse a localhost, 127.0.0.1 o ::1. Vibe rechaza cualquier otro host, así que no se puede configurar un endpoint remoto por error.

## Resume

1. Termina una transcripción.
1. Abre la acción de resumen en la vista de transcripción.
1. Elige una opción predefinida y, si hace falta, edita el prompt.
1. Ejecútala; el resultado se guarda con el proyecto y se puede exportar junto a la transcripción.

Con **Resumir automáticamente las transcripciones nuevas** activado, el resumen se ejecuta en cuanto termina una transcripción.

## Próximos pasos

- [Configuración y ajustes](/vibe/docs#settings) para el archivo de configuración y las secciones de ajustes.
- [Privacidad y diseño sin conexión](/vibe/docs#privacy) para saber qué servicios mantienen el texto en la máquina.
