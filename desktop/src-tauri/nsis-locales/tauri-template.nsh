; The NSIS template's own strings that tauri's language data leaves unset, so
; that adding the locales to bundle.windows.nsis.languages introduces no blank
; template text. tauri-cli 2.10.0 ships no translated language file for six
; locales -- Catalan, Czech, Hebrew, Hindi, Polish and Vietnamese (its
; nsis/mod.rs get_lang_data list covers the other sixteen) -- so those get the
; English text; its German file omits two names, which are filled in German at
; the bottom of this file. Without a definition the maintenance page, the
; "app is running" dialog and the WebView2 prompts render blank. Remove the
; matching lines below once tauri's data covers them, so its own text is used.
;
; The text is tauri-cli v2.10.0's nsis/languages/English.nsh with the product
; name written out where that file interpolates ${PRODUCTNAME} (this include
; runs before the template defines it) and without ${VERSION} in
; alreadyInstalledLong. Variable references ($0, $1, $R4) stay, exactly as in
; the original strings; they resolve when the string is displayed.

!macro VibeTauriTemplateStrings LANGID
    LangString addOrReinstall ${LANGID} "Add/Reinstall components"
    LangString alreadyInstalled ${LANGID} "Already Installed"
    LangString alreadyInstalledLong ${LANGID} "Vibe is already installed. Select the operation you want to perform and click Next to continue."
    LangString appRunning ${LANGID} "Vibe is running! Please close it first then try again."
    LangString appRunningOkKill ${LANGID} "Vibe is running!$\nClick OK to kill it"
    LangString chooseMaintenanceOption ${LANGID} "Choose the maintenance option to perform."
    LangString choowHowToInstall ${LANGID} "Choose how you want to install Vibe."
    LangString createDesktop ${LANGID} "Create desktop shortcut"
    LangString dontUninstall ${LANGID} "Do not uninstall"
    LangString dontUninstallDowngrade ${LANGID} "Do not uninstall (Downgrading without uninstall is disabled for this installer)"
    LangString failedToKillApp ${LANGID} "Failed to kill Vibe. Please close it first then try again"
    LangString installingWebview2 ${LANGID} "Installing WebView2..."
    LangString newerVersionInstalled ${LANGID} "A newer version of Vibe is already installed! It is not recommended that you install an older version. If you really want to install this older version, it's better to uninstall the current version first. Select the operation you want to perform and click Next to continue."
    LangString older ${LANGID} "older"
    LangString olderOrUnknownVersionInstalled ${LANGID} "An $R4 version of Vibe is installed on your system. It's recommended that you uninstall the current version before installing. Select the operation you want to perform and click Next to continue."
    LangString silentDowngrades ${LANGID} "Downgrades are disabled for this installer, can't proceed with the silent installer, please use the graphical interface installer instead.$\n"
    LangString unableToUninstall ${LANGID} "Unable to uninstall!"
    LangString uninstallApp ${LANGID} "Uninstall Vibe"
    LangString uninstallBeforeInstalling ${LANGID} "Uninstall before installing"
    LangString unknown ${LANGID} "unknown"
    LangString webview2AbortError ${LANGID} "Failed to install WebView2! The app can't run without it. Try restarting the installer."
    LangString webview2DownloadError ${LANGID} "Error: Downloading WebView2 Failed - $0"
    LangString webview2DownloadSuccess ${LANGID} "WebView2 bootstrapper downloaded successfully"
    LangString webview2Downloading ${LANGID} "Downloading WebView2 bootstrapper..."
    LangString webview2InstallError ${LANGID} "Error: Installing WebView2 failed with exit code $1"
    LangString webview2InstallSuccess ${LANGID} "WebView2 installed successfully"
    LangString deleteAppData ${LANGID} "Delete the application data"
!macroend

; ca-AD (Catalan), cs-CZ (Czech), he-IL (Hebrew), hi-IN (Hindi),
; pl-PL (Polish), vi-VN (Vietnamese).
!insertmacro VibeTauriTemplateStrings 1027
!insertmacro VibeTauriTemplateStrings 1029
!insertmacro VibeTauriTemplateStrings 1037
!insertmacro VibeTauriTemplateStrings 1081
!insertmacro VibeTauriTemplateStrings 1045
!insertmacro VibeTauriTemplateStrings 1066

; tauri's German file translates olderOrUnknownVersionInstalled but not the
; two strings it interpolates, which the maintenance page assigns to $R4 --
; without them a German installer says "Eine  Version ..." and blank for
; unknown.
LangString older 1031 "älter"
LangString unknown 1031 "unbekannt"
