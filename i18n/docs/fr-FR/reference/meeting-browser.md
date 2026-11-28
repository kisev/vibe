<!-- source: c290420a1e5b -->

# Navigateur de réunion

Le navigateur de réunion est une fenêtre unique hébergée par Vibe : l’interface de Vibe (adresse, retour, suivant, rechargement, ouverture externe, fermeture et l’action d’enregistrement) occupe la bande supérieure, et la page remplit le reste de cette même fenêtre en dessous. Il n’y a pas de barre séparée toujours au premier plan. Cette page liste les schémas, la liste d’autorisation et les chemins des paramètres ; [l’explication](../explanation/meeting-browser.md) explique pourquoi cela fonctionne ainsi, et [le guide pratique](../how-to/use-the-meeting-browser.md) décrit les étapes.

## Schémas d’URL

| Schéma | Effet |
| --- | --- |
| `zoommtg:` / `msteams:` / `teams:` / `webex:` | Ouvre l’URL web équivalente dans la fenêtre de navigateur lorsque son hôte peut se charger, sinon dans le navigateur système. À activer sous **Paramètres → Enregistrement → Ouvrir les liens de réunion dans Vibe** ; Windows et Linux uniquement |
| `vibe://download/?url=<model-url>` | Importer un modèle depuis une URL personnalisée |

Une URL `https` transmise comme argument de lancement suit le même chemin : la fenêtre de navigateur lorsque son hôte peut se charger, le navigateur système sinon. Vibe ne fournit aucun lien `vibe://open/` de son cru — ce point d’entrée a été supprimé parce qu’aucune page de réunion ne l’émet ; les schémas de réunion des autres applications sont ce que ces pages appellent déjà.

## Webviews par plateforme

| Plateforme | Webview |
| --- | --- |
| Windows | WebView2 (Chromium) |
| macOS | WKWebView |
| Linux | WebKitGTK |

La page partage l’environnement WebView2 de l’application ; WebView2 ne prend pas en charge un second répertoire de données dans un même processus, et une tentative d’en utiliser un est ce qui laissait auparavant la fenêtre vide et l’application non réactive. Aucun script n’est injecté dans la page.

La fenêtre contient deux webviews enfants : l’interface possédée par l’application, qui a les capacités de l’application, et la page distante, qui n’en a aucune. Cette disposition multi-webview est prise en charge uniquement sur Windows et Linux de bureau. Sous macOS, Vibe se rabat sur une `WebviewWindow` simple contenant uniquement la page, sans interface dans la fenêtre (la page se charge toujours dans Vibe ; l’enregistrement reste sur la fenêtre principale, et **Ouvrir dans le navigateur système** reste la soupape).

## Domaines autorisés

Le navigateur intégré est une liste d’autorisation. Seuls les hôtes de `browser.allowedHosts` (modifiés dans **Paramètres → Enregistrement → Domaines autorisés**) peuvent se charger, et un hôte couvre ses sous-domaines en https ; une URL `http` ne se charge jamais. Aucune valeur par défaut n’est préchargée : la liste démarre vide et la valeur précédente `meeting.browserHosts` y est migrée une fois au démarrage.

Chaque navigation de premier niveau et chaque requête de ressource depuis une origine non listée est refusée, et l’origine est enregistrée une fois sous **Bloqués**, les plus récentes d’abord. Autoriser un hôte bloqué l’ajoute à la liste, le retire de **Bloqués** et recharge les pages ouvertes. Chaque moteur applique le volet des ressources avec son propre mécanisme — `WebResourceRequested` de WebView2 sous Windows, un filtre de contenu WebKitGTK compilé sous Linux, une `WKContentRuleList` sous macOS — et un moteur dont le filtre ne peut pas être installé signale la lacune et retire `strict` pour cette exécution. Le gestionnaire Windows interroge la politique mise en cache à chaque requête et les moteurs compilés échangent leur liste de règles lorsque la politique est enregistrée, si bien que le mode décide de chaque requête plutôt que de l’âge de la fenêtre.

Deux modes décident de la portée de ce filtrage, sous `browser.policy` (**Paramètres → Enregistrement → Politique de blocage**). `strict` est le mode par défaut : chaque origine, qu’il s’agisse d’une navigation ou d’une ressource, doit figurer sur la liste. `trusted-site` permet à une page ouverte sur un hôte autorisé de charger ses ressources depuis n’importe où — utile lorsqu’un site récupère des scripts et des polices depuis un CDN — tandis que les liens vers d’autres domaines restent refusés. La navigation est contrôlée dans les deux modes ; aucun mode ne supprime la liste d’autorisation. Le mode est mis en cache au démarrage et remplacé lorsque les paramètres l’enregistrent, si bien qu’un changement s’applique à une fenêtre déjà ouverte dès sa prochaine requête — sans fermeture ni réouverture. Tant que le mode strict a bloqué quelque chose, un bouton dans l’interface agrandit l’interface pour afficher les hôtes bloqués et permet d’en autoriser n’importe lequel directement, sans passer par les paramètres. La liste fait partie de la webview d’interface, et non d’une fenêtre surgissante : la page se réduit en dessous, si bien qu’aucune entrée n’est jamais rognée.

## Paramètres et actions

| Où | Quoi |
| --- | --- |
| Page d’accueil → **Navigateur de réunion** | Collez un lien et ouvrez-le dans la fenêtre de navigateur unique sans passer par les paramètres |
| Paramètres → Enregistrement → **Ouvrir dans Vibe** | Collez un lien et ouvrez-le dans la fenêtre de navigateur unique |
| Paramètres → Enregistrement → **Domaines autorisés** | Ajoutez ou supprimez les domaines que le navigateur peut charger |
| Paramètres → Enregistrement → **Bloqués** | Autorisez un hôte que le navigateur a refusé ; la page se recharge |
| Interface du navigateur (haut de la fenêtre) | Adresse, retour, suivant, rechargement, fermeture, **Ouvrir dans le navigateur système** |
| Interface du navigateur (haut de la fenêtre) | Sélecteurs de microphone et de haut-parleurs, écrivant les mêmes périphériques que **Paramètres → Enregistrement** |
| Interface du navigateur (haut de la fenêtre) | **Enregistrer cet appel**, et arrêter pendant l’enregistrement |

L’enregistreur capture le microphone configuré et, lorsqu’il est activé, la boucle d’audio du système. Les sélecteurs de l’interface modifient la même sélection que celle utilisée par la fenêtre principale ; pendant qu’un enregistrement est en cours, les deux sont désactivés et nomment les périphériques réellement capturés, y compris une source qui n’est pas en cours d’enregistrement. Fermer la fenêtre pendant un enregistrement demande s’il faut arrêter ou poursuivre l’enregistrement en arrière-plan.

## Limites

- Seul un schéma de réunion enregistré ou un argument de lancement `https` arrive automatiquement. Les clics `https` restent dans le navigateur parce que Vibe n’est pas le navigateur par défaut.
- Les sites lourds en DRM ou hostiles à WebRTC peuvent mieux fonctionner dans le navigateur système ; **Ouvrir dans le navigateur système** est la solution de repli prise en charge.
- Windows est la plateforme validée en premier. Windows et Linux disposent de la disposition complète en fenêtre unique ; macOS se rabat sur une fenêtre contenant uniquement la page, sans interface dans la fenêtre, donc utilisez la fenêtre principale pour enregistrer ou le navigateur système pour l’appel.
