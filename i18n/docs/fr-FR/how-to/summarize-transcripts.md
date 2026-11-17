<!-- source: 02fb5ffd25c2 -->

# Résumer une transcription

Vibe peut transformer une transcription terminée en résumé, en notes ou en traduction. Chaque fonctionnalité d’IA utilise un service sur cette machine — Ollama, ou un serveur compatible OpenAI sur localhost — si bien que la transcription ne quitte jamais l’appareil via l’application. [Paramètres et configuration](/vibe/docs#settings) liste où la connexion est stockée.

Les résumés, les questions et l’assistant en direct partagent une seule connexion : modifiez le modèle local une fois et les trois l’utilisent.

## Utiliser un modèle Ollama local

1. Installez [Ollama](https://ollama.com) et récupérez un modèle, par exemple `ollama pull llama3.1`.
1. Ouvrez **Paramètres → IA**.
1. Réglez **Plate-forme** sur **Ollama**. L’URL par défaut est `http://localhost:11434`.
1. Choisissez le nom du modèle.
1. Activez **Résumés**, et éventuellement **Résumer automatiquement les nouvelles transcriptions**.

Ollama s’exécute sur cette machine, si bien que la transcription reste locale.

## Utiliser un serveur compatible OpenAI

vLLM, LM Studio, le serveur llama.cpp et l’API OpenAI d’Ollama fonctionnent tous lorsqu’ils écoutent sur localhost.

1. Ouvrez **Paramètres → IA** et choisissez **Compatible OpenAI**.
1. Réglez l’URL de base sur le serveur de cette machine, par exemple `http://localhost:1234/v1`.
1. Laissez la clé API vide, sauf si le serveur local en demande une.
1. Choisissez le nom du modèle.
1. Activez **Résumés**.

Le point de terminaison doit se résoudre en localhost, 127.0.0.1 ou ::1. Vibe refuse tout autre hôte, si bien qu’un point de terminaison distant ne peut pas être configuré par erreur.

## Résumer

1. Terminez une transcription.
1. Ouvrez l’action de résumé dans la vue de transcription.
1. Choisissez un préréglage et, si nécessaire, modifiez le prompt.
1. Lancez-le ; le résultat est enregistré avec le projet et peut être exporté à côté de la transcription.

Avec **Résumer automatiquement les nouvelles transcriptions** activé, le résumé s’exécute dès qu’une transcription se termine.

## Étapes suivantes

- [Paramètres et configuration](/vibe/docs#settings) pour le fichier de configuration et les sections de paramètres.
- [Confidentialité et conception hors ligne](/vibe/docs#privacy) pour savoir quels services gardent le texte sur la machine.
