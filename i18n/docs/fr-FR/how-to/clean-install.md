<!-- source: 3bdf256fcf92 -->

# Installation propre ou désinstallation propre

Un départ propre supprime les données propres de Vibe — paramètres obsolètes, modèles de formats retirés, caches, journaux — sans toucher à la seule chose qui ne doit jamais être perdue : les réunions et transcriptions enregistrées. Le même nettoyage est proposé à la désinstallation, lors d’une installation par-dessus une ancienne version, et à la main sous Linux et macOS.

## Ce qui est supprimé et ce qui est conservé

Une installation propre ou une désinstallation propre supprime les données de l’application aux trois endroits qui lui appartiennent :

| Données | Windows | Linux | macOS |
| ------------------------- | -------------------------------------------- | ----------------------------------------------- | -------------------------------------------------------- |
| Stockage des paramètres, profils vocaux, journaux | `%appdata%\github.com.thewh1teagle.vibe` | `~/.config/github.com.thewh1teagle.vibe` | `~/Library/Application Support/github.com.thewh1teagle.vibe` |
| Dossier des modèles par défaut, cache du serveur, yt-dlp | `%localappdata%\github.com.thewh1teagle.vibe` | `~/.local/share/github.com.thewh1teagle.vibe` | *(le même dossier que ci-dessus)* |
| Fichiers temporaires | `%temp%\vibe_temp_*`, `%temp%\vibe*-updater*` | `/tmp/vibe_temp_*`, `/tmp/vibe*-updater*` | les `vibe_temp_*` et `vibe*-updater*` du dossier temporaire |

Sous macOS, les deux racines de données coïncident en un seul dossier, le nettoyage le supprime donc une seule fois.

Toujours conservés :

- **Vos réunions et transcriptions** — le dossier des projets, `Documents/Vibe` par défaut ou là où vous l’avez déplacé. Le nettoyage résout son emplacement depuis les paramètres avant de supprimer quoi que ce soit, donc un catalogue déplacé survit lui aussi.
- **Un dossier des modèles que vous avez pointé ailleurs.** Seul l’emplacement par défaut ci-dessus est une donnée de l’application ; un dossier des modèles personnalisé est votre donnée.

L’énumération est celle de l’application elle-même : l’installateur et le désinstalleur appellent la commande `clean-data` du binaire installé, qui lit dans les paramètres le dossier des projets et le dossier des modèles avant toute suppression. Si le fichier de paramètres existe mais ne peut pas être lu, la commande refuse de supprimer plutôt que de deviner.

## Windows

Le désinstalleur se termine par une page **Clean uninstall** : une case à cocher (décochée par défaut) qui supprime les données ci-dessus une fois les fichiers du programme retirés. Laissez-la décochée et seuls les fichiers du programme sont retirés.

L’installateur n’affiche la page correspondante **Clean install** que lorsqu’il trouve des données d’une installation précédente — une première installation ne la voit jamais. La cocher applique la même suppression avant le premier lancement de la nouvelle version, pour que l’installation neuve démarre avec des valeurs par défaut neuves.

Les deux pages exécutent le nettoyage via le binaire installé, les dossiers personnalisés sont donc protégés par les mêmes règles. La commande peut aussi être exécutée à la main depuis un terminal :

```console
vibe clean-data list
vibe clean-data delete
```

`list` affiche la liste de suppression et les exclusions ; `delete` l’exécute.

## Linux

Retirer le paquet conserve les données ; le purger les supprime :

```console
sudo apt remove vibe    # les données restent
sudo apt purge vibe     # les données ci-dessus sont supprimées, le dossier des projets est conservé
```

Sur les distributions rpm, une simple suppression conserve aussi les données ; l’équivalent de la purge est l’activation explicite :

```console
sudo VIBE_PURGE=1 dnf remove vibe
```

Les scripts du mainteneur reflètent la même énumération : ils lisent dans les paramètres de chaque utilisateur le dossier des projets et un éventuel dossier des modèles personnalisé avant de supprimer, donc un catalogue déplacé survit là aussi. Les déplacements XDG des racines de configuration ou de données ne sont pas résolus par les scripts — ces dossiers sont conservés, jamais supprimés à tort.

## macOS

L’image disque n’a pas de pages d’installateur, le nettoyage est donc manuel. Si vous avez déplacé le dossier des projets, cherchez d’abord son emplacement — il est consigné dans le fichier de paramètres que ce nettoyage est sur le point de supprimer :

```sh
grep -o '"projectsPath": *"[^"]*"' "$HOME/Library/Application Support/github.com.thewh1teagle.vibe/app_config.json"
```

Supprimez ensuite les données de l’application :

```sh
rm -rf "$HOME/Library/Application Support/github.com.thewh1teagle.vibe"
rm -rf "${TMPDIR:-/tmp}"/vibe_temp_* "${TMPDIR:-/tmp}"/vibe*-updater*
```

Le dossier des projets (`~/Documents/Vibe`, sauf si vous l’avez déplacé) n’est dans aucun des deux chemins, il est donc conservé. Un dossier des modèles personnalisé n’est pas touché non plus — [Importer un modèle personnalisé](/vibe/docs#use-a-custom-model) indique où ces fichiers se trouvent.

## Pages liées

- [Paramètres et configuration](/vibe/docs#settings) pour le fichier de configuration et son emplacement.
- [Changer de canal de mise à jour](/vibe/docs#switch-update-channels) pour basculer entre Release, Beta et Dev.
- [Installer Vibe](/vibe/docs#install) pour la première installation dont cette page nettoie les restes.
