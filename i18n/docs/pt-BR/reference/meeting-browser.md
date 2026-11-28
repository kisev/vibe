<!-- source: c290420a1e5b -->

# Navegador de reuniões

O navegador de reuniões é uma única janela hospedada pelo Vibe: a barra do Vibe (endereço, voltar, avançar, recarregar, abrir externo, fechar e a ação de gravação) preenche a faixa superior, e a página ocupa o restante dessa mesma janela abaixo dela. Não existe uma barra separada sempre visível. Esta página lista os esquemas, a lista de permitidos e os caminhos de configuração; [a explicação](../explanation/meeting-browser.md) explica por que funciona assim, e [o guia prático](../how-to/use-the-meeting-browser.md) cobre as etapas.

## Esquemas de URL

| Esquema | Efeito |
| --- | --- |
| `zoommtg:` / `msteams:` / `teams:` / `webex:` | Abre a URL web equivalente na janela do navegador quando o host dela pode carregar, ou no navegador do sistema caso contrário. Opcional em **Configurações → Gravação → Abrir links de reunião no Vibe**; apenas Windows e Linux |
| `vibe://download/?url=<model-url>` | Importa um modelo de uma URL personalizada |

Uma URL `https` passada como argumento de inicialização segue o mesmo caminho: a janela do navegador quando o host dela pode carregar, o navegador do sistema caso contrário. O Vibe não traz nenhum link `vibe://open/` próprio — esse ponto de entrada foi removido porque nenhuma página de reunião o emite; os esquemas de reunião de outros aplicativos são o que essas páginas já chamam.

## Webviews por plataforma

| Plataforma | Webview |
| --- | --- |
| Windows | WebView2 (Chromium) |
| macOS | WKWebView |
| Linux | WebKitGTK |

A página compartilha o ambiente WebView2 do app; o WebView2 não suporta um segundo diretório de dados em um mesmo processo, e a tentativa de usar um era o que deixava a janela em branco e o app sem resposta. Nenhum script é injetado na página.

A janela contém dois webviews filhos: a barra de propriedade do app, que tem as capacidades do app, e a página remota, que não tem nenhuma. Esse layout de múltiplos webviews tem suporte apenas em desktop Windows e Linux. No macOS, o Vibe recorre a um `WebviewWindow` simples apenas com a página, sem barra na janela (a página ainda carrega no Vibe; a gravação continua na janela principal, e **Abrir no navegador do sistema** continua sendo a saída de emergência).

## Domínios permitidos

O navegador incorporado é uma lista de permitidos. Só podem carregar os hosts em `browser.allowedHosts` (editados em **Configurações → Gravação → Domínios permitidos**), e um host cobre seus subdomínios via https; uma URL `http` nunca carrega. Não há padrões iniciais: a lista começa vazia e o valor anterior de `meeting.browserHosts` é migrado para ela uma única vez na inicialização.

Toda navegação de nível superior e toda solicitação de recurso de uma origem não listada é recusada, e a origem é registrada uma vez em **Bloqueados**, mais recentes primeiro. Permitir um host bloqueado o adiciona à lista, o remove de **Bloqueados** e recarrega as páginas abertas. Cada motor aplica a parte de recursos com seu próprio mecanismo — o `WebResourceRequested` do WebView2 no Windows, um filtro de conteúdo compilado do WebKitGTK no Linux, uma `WKContentRuleList` no macOS — e um motor cujo filtro não pode ser instalado reporta a lacuna e retira `strict` durante essa execução. O manipulador do Windows consulta a política em cache a cada solicitação e os motores compilados trocam a lista de regras quando a política é salva, então o modo decide cada solicitação, não a idade da janela.

Dois modos decidem até onde isso chega, em `browser.policy` (**Configurações → Gravação → Política de bloqueio**). `strict` é o padrão: toda origem, seja uma navegação ou um recurso, precisa estar na lista. `trusted-site` permite que uma página aberta em um host permitido carregue seus recursos de qualquer lugar — útil quando um site busca scripts e fontes de um CDN — enquanto links para outros domínios continuam sendo recusados. A navegação é controlada nos dois modos; não há modo que abandone a lista de permitidos. O modo é armazenado em cache na inicialização e substituído quando Configurações o salva, então uma alteração se aplica a uma janela já aberta na próxima solicitação dela — sem fechar e reabrir. Enquanto o modo estrito tiver bloqueado algo, um botão na barra faz a barra crescer para mostrar os hosts bloqueados e permite qualquer um deles ali mesmo, sem visitar Configurações. A lista faz parte do webview da barra, não é um popup: a página encolhe abaixo dela, então nenhuma entrada é cortada.

## Configurações e ações

| Onde | O quê |
| --- | --- |
| Página inicial → **Navegador de reuniões** | Cole um link e abra-o na única janela do navegador sem visitar Configurações |
| Configurações → Gravação → **Abrir no Vibe** | Cole um link e abra-o na única janela do navegador |
| Configurações → Gravação → **Domínios permitidos** | Adicione ou remova os domínios que o navegador pode carregar |
| Configurações → Gravação → **Bloqueados** | Permita um host que o navegador recusou; a página recarrega |
| Barra do navegador (topo da janela) | Endereço, voltar, avançar, recarregar, fechar, **Abrir no navegador do sistema** |
| Barra do navegador (topo da janela) | Seletores de microfone e caixa de som, registrando os mesmos dispositivos que **Configurações → Gravação** |
| Barra do navegador (topo da janela) | **Gravar esta chamada**, e pare enquanto grava |

O gravador captura o microfone configurado e, quando ativado, o loopback de áudio do sistema. Os seletores da barra alteram a mesma seleção que a janela principal usa; enquanto uma gravação está em andamento, ambos ficam desativados e indicam os dispositivos que ela está capturando, incluindo uma fonte que não está sendo gravada. Fechar a janela durante a gravação pergunta se deve parar ou continuar gravando em segundo plano.

## Limites

- Apenas um esquema de reunião registrado ou um argumento de inicialização `https` chega automaticamente. Cliques `https` ficam no navegador porque o Vibe não é o navegador padrão.
- Sites fortemente dependentes de DRM ou hostis a WebRTC podem funcionar melhor no navegador do sistema; **Abrir no navegador do sistema** é a alternativa suportada.
- O Windows é a primeira plataforma validada. Windows e Linux recebem o layout completo de janela única; o macOS recorre a uma janela apenas com a página, sem a barra na janela, então use a janela principal para gravar ou o navegador do sistema para a chamada.
