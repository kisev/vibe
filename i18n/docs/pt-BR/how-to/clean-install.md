<!-- source: 3bdf256fcf92 -->

# Instalação limpa ou desinstalação limpa

Um começo limpo apaga os dados do próprio Vibe — configurações defasadas, modelos de formatos desativados, caches, registros — sem tocar na única coisa que nunca pode ser perdida: as reuniões e transcrições salvas. A mesma limpeza é oferecida na desinstalação, na instalação sobre uma versão antiga e manualmente no Linux e no macOS.

## O que é apagado e o que é mantido

Uma instalação limpa ou uma desinstalação limpa apaga os dados do aplicativo nos três lugares que lhe pertencem:

| Dado | Windows | Linux | macOS |
| ------------------------- | -------------------------------------------- | ----------------------------------------------- | -------------------------------------------------------- |
| Armazenamento de configurações, perfis de voz, registros | `%appdata%\github.com.thewh1teagle.vibe` | `~/.config/github.com.thewh1teagle.vibe` | `~/Library/Application Support/github.com.thewh1teagle.vibe` |
| Pasta de modelos padrão, cache do servidor, yt-dlp | `%localappdata%\github.com.thewh1teagle.vibe` | `~/.local/share/github.com.thewh1teagle.vibe` | *(a mesma pasta acima)* |
| Arquivos temporários | `%temp%\vibe_temp_*`, `%temp%\vibe*-updater*` | `/tmp/vibe_temp_*`, `/tmp/vibe*-updater*` | os `vibe_temp_*` e `vibe*-updater*` da pasta temporária |

No macOS as duas raízes de dados coincidem em uma só pasta, então a limpeza a apaga uma única vez.

Mantido, sempre:

- **Suas reuniões e transcrições** — a pasta de projetos, `Documents/Vibe` por padrão ou para onde você a moveu. A limpeza resolve a localização dela a partir das configurações antes de apagar qualquer coisa, então um catálogo realocado também sobrevive.
- **Uma pasta de modelos que você apontou para outro lugar.** Só o local padrão acima é dado do aplicativo; uma pasta de modelos personalizada é seu dado.

A enumeração é a do próprio aplicativo: o instalador e o desinstalador chamam o comando `clean-data` do binário instalado, que lê as configurações da pasta de projetos e da pasta de modelos antes de qualquer coisa ser apagada. Se o arquivo de configurações existe mas não pode ser lido, o comando se recusa a apagar em vez de adivinhar.

## Windows

O desinstalador termina com uma página **Clean uninstall**: uma caixa de seleção (desmarcada por padrão) que apaga os dados acima assim que os arquivos do programa são removidos. Deixe-a desmarcada e somente os arquivos do programa são removidos.

O instalador mostra a página correspondente **Clean install** apenas quando encontra dados de uma instalação anterior — uma primeira instalação nunca a vê. Marcá-la aplica o mesmo apagamento antes da primeira execução da nova versão, então a instalação nova começa com padrões novos.

Ambas as páginas executam a limpeza pelo binário instalado, então pastas personalizadas ficam protegidas pelas mesmas regras. O comando também pode ser executado manualmente em um terminal:

```console
vibe clean-data list
vibe clean-data delete
```

`list` imprime a lista do que será apagado e o que fica de fora; `delete` a executa.

## Linux

Remover o pacote mantém os dados; purgar os apaga:

```console
sudo apt remove vibe    # os dados ficam
sudo apt purge vibe     # os dados acima são apagados, a pasta de projetos é mantida
```

Em distribuições rpm, uma remoção simples também mantém os dados; o equivalente ao purge é o consentimento explícito:

```console
sudo VIBE_PURGE=1 dnf remove vibe
```

Os scripts do mantenedor espelham a mesma enumeração: eles leem as configurações de cada usuário para a pasta de projetos e uma pasta de modelos personalizada antes de apagar, então um catálogo realocado também sobrevive lá. Realocações XDG das raízes de configuração ou de dados não são resolvidas pelos scripts — essas pastas são mantidas, nunca apagadas por engano.

## macOS

A imagem de disco não tem páginas do instalador, então a limpeza é manual. Se você moveu a pasta de projetos, procure a localização dela primeiro — ela está registrada no arquivo de configurações que esta limpeza está prestes a apagar:

```sh
grep -o '"projectsPath": *"[^"]*"' "$HOME/Library/Application Support/github.com.thewh1teagle.vibe/app_config.json"
```

Depois apague os dados do aplicativo:

```sh
rm -rf "$HOME/Library/Application Support/github.com.thewh1teagle.vibe"
rm -rf "${TMPDIR:-/tmp}"/vibe_temp_* "${TMPDIR:-/tmp}"/vibe*-updater*
```

A pasta de projetos (`~/Documents/Vibe`, a menos que você a tenha movido) não está dentro de nenhum dos dois caminhos, então ela fica. Uma pasta de modelos personalizada também não é tocada — [importar um modelo personalizado](/vibe/docs#use-a-custom-model) mostra onde esses arquivos ficam.

## Páginas relacionadas

- [Configurações e arquivo de configuração](/vibe/docs#settings) para o arquivo de configuração e sua localização.
- [Alternar canais de atualização](/vibe/docs#switch-update-channels) para mudar entre Release, Beta e Dev.
- [Instalar o Vibe](/vibe/docs#install) para a primeira instalação, cujos restos esta página limpa.
