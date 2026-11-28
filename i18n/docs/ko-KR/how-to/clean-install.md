<!-- source: 3bdf256fcf92 -->

# 클린 설치 또는 클린 제거

클린 시작은 오래된 설정, 폐기된 형식의 모델, 캐시, 로그 등 Vibe 자체 데이터를 삭제하지만, 절대 잃어서는 안 되는 단 하나, 즉 저장된 회의와 트랜스크립션은 건드리지 않습니다. 같은 정리는 제거 시, 이전 버전 위에 설치할 때 제공되며 Linux와 macOS에서는 직접 수행할 수도 있습니다.

## 삭제되는 것과 유지되는 것

클린 설치 또는 클린 제거는 앱이 소유한 세 위치의 데이터를 삭제합니다:

| 데이터 | Windows | Linux | macOS |
| ------------------------- | -------------------------------------------- | ----------------------------------------------- | -------------------------------------------------------- |
| 설정 저장소, 음성 프로필, 로그 | `%appdata%\github.com.thewh1teagle.vibe` | `~/.config/github.com.thewh1teagle.vibe` | `~/Library/Application Support/github.com.thewh1teagle.vibe` |
| 기본 모델 폴더, 서버 캐시, yt-dlp | `%localappdata%\github.com.thewh1teagle.vibe` | `~/.local/share/github.com.thewh1teagle.vibe` | *(위와 같은 폴더)* |
| 임시 파일 | `%temp%\vibe_temp_*`, `%temp%\vibe*-updater*` | `/tmp/vibe_temp_*`, `/tmp/vibe*-updater*` | 임시 폴더의 `vibe_temp_*`, `vibe*-updater*` |

macOS에서는 두 데이터 루트가 하나의 폴더로 겹치므로 정리가 그 폴더를 한 번만 삭제합니다.

항상 유지되는 것:

- **회의와 트랜스크립션** — 프로젝트 폴더이며 기본값은 `Documents/Vibe`, 옮겼다면 그 위치입니다. 정리는 무엇이든 삭제하기 전에 설정에서 위치를 확인하므로 옮긴 프로젝트도 살아남습니다.
- **다른 곳을 가리키도록 지정한 모델 폴더.** 위의 기본 위치만 앱 데이터이며, 사용자 지정 모델 폴더는 사용자의 데이터입니다.

무엇을 삭제할지에 대한 목록은 앱 자신이 가지고 있습니다. 설치 프로그램과 제거 프로그램은 설치된 바이너리의 `clean-data` 명령을 호출하고, 이 명령은 무엇이든 삭제하기 전에 설정에서 프로젝트 폴더와 모델 폴더를 읽습니다. 설정 파일이 존재하지만 읽을 수 없다면 명령은 추측하지 않고 삭제를 거부합니다.

## Windows

제거 프로그램은 마지막에 **Clean uninstall** 페이지를 표시합니다. 프로그램 파일이 제거된 후 위의 데이터를 삭제하는 확인란(기본적으로 선택하지 않음)입니다. 선택하지 않으면 프로그램 파일만 제거됩니다.

설치 프로그램은 이전 설치의 데이터를 발견할 때만 해당하는 **Clean install** 페이지를 표시합니다 — 첫 설치에서는 이 페이지가 나타나지 않습니다. 선택하면 새 버전의 첫 실행 전에 같은 삭제가 적용되어 깨끗한 기본값으로 설치가 시작됩니다.

두 페이지 모두 설치된 바이너리를 통해 정리를 실행하므로 사용자 지정 폴더도 같은 규칙으로 보호됩니다. 이 명령은 터미널에서 직접 실행할 수도 있습니다:

```console
vibe clean-data list
vibe clean-data delete
```

`list`는 삭제 목록과 제외 항목을 출력하고 `delete`는 삭제를 실행합니다.

## Linux

패키지 제거는 데이터를 유지하고, 완전 삭제(purge)는 데이터를 삭제합니다:

```console
sudo apt remove vibe    # 데이터는 남습니다
sudo apt purge vibe     # 위의 데이터가 삭제되고 프로젝트 폴더는 유지됩니다
```

rpm 배포판에서도 일반 제거는 데이터를 유지합니다. 완전 삭제에 해당하는 작업은 명시적인 옵트인입니다:

```console
sudo VIBE_PURGE=1 dnf remove vibe
```

유지 관리 스크립트도 같은 목록을 따릅니다. 삭제 전에 각 사용자의 설정에서 프로젝트 폴더와 사용자 지정 모델 폴더를 읽으므로 옮긴 프로젝트도 여기서는 살아남습니다. 설정이나 데이터 루트의 XDG 재배치는 스크립트가 해석하지 않습니다 — 그런 폴더는 유지되며 잘못 삭제되지 않습니다.

## macOS

디스크 이미지에는 설치 프로그램 페이지가 없으므로 정리는 수동입니다. 프로젝트 폴더를 옮겼다면 먼저 위치를 확인하세요 — 이 정리가 삭제하려는 설정 파일에 기록되어 있습니다:

```sh
grep -o '"projectsPath": *"[^"]*"' "$HOME/Library/Application Support/github.com.thewh1teagle.vibe/app_config.json"
```

그다음 앱의 데이터를 삭제합니다:

```sh
rm -rf "$HOME/Library/Application Support/github.com.thewh1teagle.vibe"
rm -rf "${TMPDIR:-/tmp}"/vibe_temp_* "${TMPDIR:-/tmp}"/vibe*-updater*
```

프로젝트 폴더(옮기지 않았다면 `~/Documents/Vibe`)는 두 경로 어디에도 포함되지 않으므로 그대로 남습니다. 사용자 지정 모델 폴더도 건드리지 않습니다 — 그 위치는 [사용자 지정 모델 가져오기](/vibe/docs#use-a-custom-model)에서 다룹니다.

## 관련 페이지

- 설정 파일과 그 위치는 [설정 및 구성](/vibe/docs#settings).
- Release, Beta, Dev 간 이동은 [업데이트 채널 전환](/vibe/docs#switch-update-channels).
- 이 페이지가 정리 대상으로 삼는 첫 설치는 [Vibe 설치](/vibe/docs#install).
