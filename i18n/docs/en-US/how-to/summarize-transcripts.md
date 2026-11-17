# Summarize a transcript

Vibe can turn a finished transcript into a summary, notes, or a translation. Every AI feature uses a service on this machine — Ollama, or an OpenAI-compatible server on localhost — so the transcript never leaves the device through the app. [Settings and config](/vibe/docs#settings) lists where the connection is stored.

Summaries, questions and the live assistant share one connection: change the local model once and all three use it.

## Use a local Ollama model

1. Install [Ollama](https://ollama.com) and pull a model, for example `ollama pull llama3.1`.
1. Open **Settings → AI**.
1. Set **Platform** to **Ollama**. The default URL is `http://localhost:11434`.
1. Pick the model name.
1. Turn on **Summaries**, and optionally **Auto summarize on finish**.

Ollama runs on this machine, so the transcript stays local.

## Use an OpenAI-compatible server

vLLM, LM Studio, llama.cpp server and Ollama's own OpenAI API all work when they listen on localhost.

1. Open **Settings → AI** and choose **OpenAI Compatible**.
1. Set the base URL to the server on this machine, for example `http://localhost:1234/v1`.
1. Leave the API key empty unless the local server asks for one.
1. Pick the model name.
1. Turn on **Summaries**.

The endpoint must resolve to localhost, 127.0.0.1 or ::1. Vibe refuses any other host, so a remote endpoint cannot be configured by mistake.

## Summarize

1. Finish a transcription.
1. Open the summary action in the transcript view.
1. Pick a preset and, if needed, edit the prompt.
1. Run it; the result is saved with the project and can be exported beside the transcript.

With **Auto summarize on finish** enabled, the summary runs as soon as a transcription completes.

## Next steps

- [Settings and config](/vibe/docs#settings) for the config file and the settings sections.
- [Privacy and offline design](/vibe/docs#privacy) for which services keep the text on the machine.
