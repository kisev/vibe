<!-- source: 3bdf256fcf92 -->

# 干净安装或干净卸载

干净重来会删除 Vibe 自有的数据——过时的设置、已淘汰格式的模型、缓存、日志——但绝不触碰那件绝不能丢失的东西：已保存的会议和转录。同样的清理在卸载时、在旧版本上覆盖安装时提供，在 Linux 和 macOS 上也可以手动进行。

## 会删除什么，会保留什么

干净安装或干净卸载会删除应用在它拥有的三个位置的数据：

| 数据 | Windows | Linux | macOS |
| ------------------------- | -------------------------------------------- | ----------------------------------------------- | -------------------------------------------------------- |
| 设置存储、声音档案、日志 | `%appdata%\github.com.thewh1teagle.vibe` | `~/.config/github.com.thewh1teagle.vibe` | `~/Library/Application Support/github.com.thewh1teagle.vibe` |
| 默认模型文件夹、服务器缓存、yt-dlp | `%localappdata%\github.com.thewh1teagle.vibe` | `~/.local/share/github.com.thewh1teagle.vibe` | *（与上方相同的文件夹）* |
| 临时文件 | `%temp%\vibe_temp_*`、`%temp%\vibe*-updater*` | `/tmp/vibe_temp_*`、`/tmp/vibe*-updater*` | 临时文件夹中的 `vibe_temp_*`、`vibe*-updater*` |

在 macOS 上，两个数据根目录重合为同一个文件夹，因此清理只删除一次。

始终保留：

- **你的会议和转录**——项目文件夹，默认为 `Documents/Vibe`，或你移动到的任何位置。清理在删除任何内容之前会先从设置解析它的位置，因此移动过的保存库也能保留。
- \*\*你指向别处的模型文件夹。\*\*只有上方的默认位置是应用数据；自定义模型文件夹是你的数据。

这份删除清单由应用自己给出：安装程序和卸载程序会调用已安装二进制文件的 `clean-data` 命令，该命令在删除任何内容之前会先从设置读取项目文件夹和模型文件夹。如果设置文件存在但无法读取，命令会拒绝删除，而不是靠猜测。

## Windows

卸载程序最后会有一个 **Clean uninstall** 页面：一个复选框（默认不勾选），在程序文件移除后删除上述数据。保持不勾选，则只会移除程序文件。

安装程序只有在发现先前安装的数据时才会显示对应的 **Clean install** 页面——首次安装永远不会看到它。勾选后会在新版本首次运行之前执行同样的删除，让全新的安装以全新的默认值开始。

这两个页面都通过已安装的二进制文件执行清理，因此自定义文件夹受到同样的规则保护。这个命令也可以在终端中手动运行：

```console
vibe clean-data list
vibe clean-data delete
```

`list` 打印删除清单和排除项；`delete` 执行删除。

## Linux

移除软件包会保留数据；清除（purge）则会删除数据：

```console
sudo apt remove vibe    # 数据保留
sudo apt purge vibe     # 删除上述数据，保留项目文件夹
```

在 rpm 发行版上，普通移除同样保留数据；相当于清除的操作需要显式选择加入：

```console
sudo VIBE_PURGE=1 dnf remove vibe
```

维护者脚本遵循同样的清单：删除之前会读取每个用户的设置，获取项目文件夹和自定义模型文件夹的位置，因此移动过的保存库在这里同样保留。脚本不会解析配置根目录或数据根目录的 XDG 重定位——这类文件夹会被保留，绝不会误删。

## macOS

磁盘映像没有安装页面，因此清理是手动的。如果你移动过项目文件夹，请先查找它的位置——它记录在此次清理即将删除的设置文件里：

```sh
grep -o '"projectsPath": *"[^"]*"' "$HOME/Library/Application Support/github.com.thewh1teagle.vibe/app_config.json"
```

然后删除应用的数据：

```sh
rm -rf "$HOME/Library/Application Support/github.com.thewh1teagle.vibe"
rm -rf "${TMPDIR:-/tmp}"/vibe_temp_* "${TMPDIR:-/tmp}"/vibe*-updater*
```

项目文件夹（除非你移动过，否则是 `~/Documents/Vibe`）不在上述任一路径中，因此会保留。自定义模型文件夹也不会被触碰——[导入自定义模型](/vibe/docs#use-a-custom-model)介绍了它们的位置。

## 相关页面

- [设置与配置](/vibe/docs#settings)介绍配置文件及其位置。
- [切换更新通道](/vibe/docs#switch-update-channels)介绍如何在 Release、Beta 和 Dev 之间切换。
- [安装 Vibe](/vibe/docs#install)——本页面清理的就是那次首次安装。
