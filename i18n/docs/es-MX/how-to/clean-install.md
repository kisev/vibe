<!-- source: 3bdf256fcf92 -->

# Instalación limpia o desinstalación limpia

Un comienzo limpio borra los datos propios de Vibe —configuración caducada, modelos de formatos retirados, cachés, registros— sin tocar lo único que nunca debe perderse: las reuniones y transcripciones guardadas. La misma limpieza se ofrece al desinstalar, al instalar sobre una versión anterior y a mano en Linux y macOS.

## Qué se borra y qué se conserva

Una instalación limpia o una desinstalación limpia borra los datos de la aplicación en tres lugares que le pertenecen:

| Dato | Windows | Linux | macOS |
| ------------------------- | -------------------------------------------- | ----------------------------------------------- | -------------------------------------------------------- |
| Almacén de configuración, perfiles de voz, registros | `%appdata%\github.com.thewh1teagle.vibe` | `~/.config/github.com.thewh1teagle.vibe` | `~/Library/Application Support/github.com.thewh1teagle.vibe` |
| Carpeta de modelos predeterminada, caché del servidor, yt-dlp | `%localappdata%\github.com.thewh1teagle.vibe` | `~/.local/share/github.com.thewh1teagle.vibe` | *(la misma carpeta de arriba)* |
| Archivos temporales | `%temp%\vibe_temp_*`, `%temp%\vibe*-updater*` | `/tmp/vibe_temp_*`, `/tmp/vibe*-updater*` | los `vibe_temp_*` y `vibe*-updater*` de la carpeta temporal |

En macOS las dos raíces de datos coinciden en una sola carpeta, así que la limpieza la borra una vez.

Siempre se conserva:

- **Tus reuniones y transcripciones** — la carpeta de proyectos, `Documents/Vibe` de forma predeterminada o donde la hayas movido. La limpieza resuelve su ubicación desde la configuración antes de borrar algo, así que un catálogo reubicado también sobrevive.
- **Una carpeta de modelos que apuntaste a otro lugar.** Solo la ubicación predeterminada de arriba son datos de la aplicación; una carpeta de modelos personalizada son tus datos.

La enumeración es la de la propia aplicación: el instalador y el desinstalador llaman al comando `clean-data` del binario instalado, que lee la configuración de la carpeta de proyectos y de la carpeta de modelos antes de borrar nada. Si el archivo de configuración existe pero no se puede leer, el comando se niega a borrar antes que adivinar.

## Windows

El desinstalador termina con una página **Clean uninstall**: una casilla (desmarcada de forma predeterminada) que borra los datos de arriba una vez que se quitan los archivos del programa. Déjala desmarcada y solo se quitan los archivos del programa.

El instalador muestra la página correspondiente **Clean install** solo cuando encuentra datos de una instalación anterior —una primera instalación nunca la ve—. Marcarla aplica el mismo borrado antes de la primera ejecución de la nueva versión, así que la instalación nueva empieza con valores predeterminados nuevos.

Ambas páginas ejecutan la limpieza a través del binario instalado, así que las carpetas personalizadas quedan protegidas por las mismas reglas. El comando también se puede ejecutar a mano desde una terminal:

```console
vibe clean-data list
vibe clean-data delete
```

`list` imprime la lista de borrado y las exclusiones; `delete` la ejecuta.

## Linux

Quitar el paquete conserva los datos; purgar los borra:

```console
sudo apt remove vibe    # los datos se quedan
sudo apt purge vibe     # los datos de arriba se borran, la carpeta de proyectos se conserva
```

En las distribuciones rpm una eliminación simple también conserva los datos; el equivalente de purgar es la aceptación explícita:

```console
sudo VIBE_PURGE=1 dnf remove vibe
```

Los scripts del mantenedor reflejan la misma enumeración: leen la configuración de cada usuario para la carpeta de proyectos y una carpeta de modelos personalizada antes de borrar, así que un catálogo reubicado también sobrevive allí. Las reubicaciones XDG de las raíces de configuración o de datos no las resuelven los scripts —esas carpetas se conservan, nunca se borran por error.

## macOS

La imagen de disco no tiene páginas del instalador, así que la limpieza es manual. Si moviste la carpeta de proyectos, consulta su ubicación primero —queda registrada en el archivo de configuración que esta limpieza está a punto de borrar:

```sh
grep -o '"projectsPath": *"[^"]*"' "$HOME/Library/Application Support/github.com.thewh1teagle.vibe/app_config.json"
```

Después borra los datos de la aplicación:

```sh
rm -rf "$HOME/Library/Application Support/github.com.thewh1teagle.vibe"
rm -rf "${TMPDIR:-/tmp}"/vibe_temp_* "${TMPDIR:-/tmp}"/vibe*-updater*
```

La carpeta de proyectos (`~/Documents/Vibe` si no la moviste) no está dentro de ninguna de las dos rutas, así que se conserva. Una carpeta de modelos personalizada tampoco se toca —[importa un modelo personalizado](/vibe/docs#use-a-custom-model) indica dónde viven esos archivos.

## Páginas relacionadas

- [Configuración y ajustes](/vibe/docs#settings) para el archivo de configuración y su ubicación.
- [Cambia de canal de actualización](/vibe/docs#switch-update-channels) para moverte entre Release, Beta y Dev.
- [Instala Vibe](/vibe/docs#install) para la primera instalación, de la que esta página limpia los restos.
