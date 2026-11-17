<!-- source: 02fb5ffd25c2 -->

# Resumir uma transcrição

O Vibe pode transformar uma transcrição pronta em resumo, anotações ou tradução. Todo recurso de IA usa um serviço nesta máquina — Ollama, ou um servidor compatível com OpenAI em localhost — então a transcrição nunca sai do dispositivo pelo aplicativo. [Configurações e arquivo de configuração](/vibe/docs#settings) lista onde a conexão é armazenada.

Resumos, perguntas e o assistente ao vivo compartilham uma conexão: mude o modelo local uma vez e os três passam a usá-lo.

## Usar um modelo Ollama local

1. Instale o [Ollama](https://ollama.com) e baixe um modelo, por exemplo `ollama pull llama3.1`.
1. Abra **Configurações → IA**.
1. Defina **Plataforma** como **Ollama**. A URL padrão é `http://localhost:11434`.
1. Escolha o nome do modelo.
1. Ative **Resumos** e, opcionalmente, **Resumir novas transcrições automaticamente**.

O Ollama roda nesta máquina, então a transcrição fica local.

## Usar um servidor compatível com OpenAI

vLLM, LM Studio, servidor llama.cpp e a própria API OpenAI do Ollama funcionam quando escutam em localhost.

1. Abra **Configurações → IA** e escolha **Compatível com OpenAI**.
1. Defina a URL base para o servidor nesta máquina, por exemplo `http://localhost:1234/v1`.
1. Deixe a chave de API vazia a menos que o servidor local peça uma.
1. Escolha o nome do modelo.
1. Ative **Resumos**.

O endpoint deve resolver para localhost, 127.0.0.1 ou ::1. O Vibe recusa qualquer outro host, então um endpoint remoto não pode ser configurado por engano.

## Resumir

1. Conclua uma transcrição.
1. Abra a ação de resumo na visualização da transcrição.
1. Escolha uma predefinição e, se necessário, edite o prompt.
1. Execute; o resultado é salvo com o projeto e pode ser exportado ao lado da transcrição.

Com **Resumir novas transcrições automaticamente** ativado, o resumo roda assim que uma transcrição termina.

## Próximos passos

- [Configurações e arquivo de configuração](/vibe/docs#settings) para o arquivo de config e as seções de configurações.
- [Privacidade e design offline](/vibe/docs#privacy) para quais serviços mantêm o texto na máquina.
