<!-- source: 3bdf256fcf92 -->

# 乾淨安裝或乾淨解除安裝

一次乾淨的重新開始會刪除 Vibe 自身的數據——過時的設定、已淘汰格式的模型、快取、日誌——但不會碰唯一絕不能遺失的東西：已儲存的會議和轉錄。同樣的清理會在解除安裝時、在覆蓋舊版本安裝時，以及在 Linux 和 macOS 上手動執行時提供。

## 會刪除什麼，會保留什麼

乾淨安裝或乾淨解除安裝會在應用程式擁有的三個位置刪除其數據：

| 數據 | Windows | Linux | macOS |
| ------------------------- | -------------------------------------------- | ----------------------------------------------- | -------------------------------------------------------- |
| 設定儲存、聲紋、日誌 | `%appdata%\github.com.thewh1teagle.vibe` | `~/.config/github.com.thewh1teagle.vibe` | `~/Library/Application Support/github.com.thewh1teagle.vibe` |
| 預設模型資料夾、伺服器快取、yt-dlp | `%localappdata%\github.com.thewh1teagle.vibe` | `~/.local/share/github.com.thewh1teagle.vibe` | *（與上方相同的資料夾）* |
| 臨時檔案 | `%temp%\vibe_temp_*`、`%temp%\vibe*-updater*` | `/tmp/vibe_temp_*`、`/tmp/vibe*-updater*` | 臨時資料夾中的 `vibe_temp_*`、`vibe*-updater*` |

在 macOS 上，兩個數據根目錄合而為同一個資料夾，因此清理只會刪除它一次。

一律保留：

- **你的會議和轉錄**——專案資料夾，預設為 `Documents/Vibe`，或你移動後的位置。清理會在刪除任何內容前，先從設定解析其位置，因此已搬遷的目錄亦會保留。
- \*\*你指向其他位置的模型資料夾。\*\*上方只有預設位置屬於應用程式數據；自訂模型資料夾是你的數據。

要刪除的項目清單由應用程式自行掌握：安裝程式和解除安裝程式會呼叫已安裝二進位檔的 `clean-data` 命令，該命令會在刪除任何內容之前，先讀取設定中的專案資料夾和模型資料夾。如果設定檔存在但無法讀取，該命令寧可拒絕刪除，也不會靠猜測。

## Windows

解除安裝程式最後會顯示**Clean uninstall**頁面：一個核取方塊（預設不勾選），會在程式檔案移除後刪除上述數據。保持不勾選，就只會移除程式檔案。

安裝程式只會在發現先前安裝留下的數據時，才顯示對應的**Clean install**頁面——首次安裝不會見到它。勾選後，會在新版本首次執行前套用同樣的刪除，讓全新的安裝以全新的預設值開始。

兩個頁面都會透過已安裝的二進位檔執行清理，因此自訂資料夾受到相同規則保護。此命令亦可在終端機手動執行：

```console
vibe clean-data list
vibe clean-data delete
```

`list` 會印出刪除清單和排除項目；`delete` 則執行刪除。

## Linux

移除套件會保留數據；purge 則會刪除：

```console
sudo apt remove vibe    # 數據保留
sudo apt purge vibe     # 刪除上述數據，保留專案資料夾
```

在 rpm 發行版上，單純移除同樣會保留數據；等同 purge 的做法是明確選擇加入：

```console
sudo VIBE_PURGE=1 dnf remove vibe
```

維護者指令碼遵循同一套清單：刪除前會讀取每位使用者的設定，以取得專案資料夾和自訂模型資料夾的位置，因此已搬遷的目錄在那裡亦會保留。指令碼不會解析配置根目錄或數據根目錄的 XDG 搬遷——這類資料夾一律保留，絕不會誤刪。

## macOS

磁碟映像檔沒有安裝頁面，因此清理需要手動進行。如果你曾移動專案資料夾，請先查詢其位置——它記錄在這次清理即將刪除的設定檔中：

```sh
grep -o '"projectsPath": *"[^"]*"' "$HOME/Library/Application Support/github.com.thewh1teagle.vibe/app_config.json"
```

然後刪除應用程式的數據：

```sh
rm -rf "$HOME/Library/Application Support/github.com.thewh1teagle.vibe"
rm -rf "${TMPDIR:-/tmp}"/vibe_temp_* "${TMPDIR:-/tmp}"/vibe*-updater*
```

專案資料夾（除非你移動過，否則為 `~/Documents/Vibe`）不在任何一個路徑之內，因此會保留。自訂模型資料夾亦不受影響——[匯入自訂模型](/vibe/docs#use-a-custom-model)涵蓋這類模型的位置。

## 相關頁面

- [設定與配置](/vibe/docs#settings)涵蓋配置檔及其位置。
- [切換更新頻道](/vibe/docs#switch-update-channels)涵蓋 Release、Beta 和 Dev 之間的切換。
- [安裝 Vibe](/vibe/docs#install)涵蓋本頁所清理的首次安裝。
