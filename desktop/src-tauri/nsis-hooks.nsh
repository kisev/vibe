; The single installerHooks entry point for Windows builds.
;
; tauri merges tauri.conf.json <- tauri.windows.conf.json <- --config by
; replacement (RFC 7396), so only the platform config's one
; bundle.windows.nsis.installerHooks value ever reaches the NSIS template; the
; same key in the base config is silently overridden and a hook file referenced
; only there never loads. This file owns the slot: it pulls in the upstream
; vc_redist hook set and adds the fork's own hooks on top, so no consumer of
; the slot has to compete for it.
;
; NSIS resolves !include against the directory the top-level script is
; compiled from (target/<triple>/release/nsis/x64), not against the including
; file, so the path has to be built from this file's own directory or the
; compiler never finds the sibling hook file.
!include "${__FILEDIR__}\vc_redist.nsh"

; The fork deliberately keeps upstream's productName and identifier so
; settings, deep links, and the install path survive a fork install. But that
; makes the installer register under Tauri's template uninstall key
; "...\Uninstall\vibe" -- and winget takes an installed app's ProductCode from
; the uninstall KEY NAME (winget-cli ARPHelper.cpp: productCode = key name);
; the ProductCode VALUE inside the key is never consulted. A key named "vibe"
; is therefore an exact ProductCode match to the upstream community package
; (Thewh1teagle.vibe), whose catalog version outranks our dev-suffixed ones,
; so `winget upgrade` offers -- and under `--all` installs -- upstream over
; the fork. Rewriting values cannot break that: dev.47 diverged Publisher and
; ProductCode values and the match survived, and a live DisplayName rewrite
; probe failed the same way. The post-install hook instead moves the whole
; entry to a fork-named key; winget then sees ProductCode "vibe-kisev-fork",
; which
; the fork's own future winget package will declare. The Publisher override is
; load-bearing too: winget's fallback is an exact NormalizedNameAndPublisher
; filter, and the template writes the upstream publisher there. Data never
; moves: it lives under the identifier, which stays unchanged. One behavioral
; cost: the installer's "already installed" maintenance page reads the
; template key, so manual installs over an existing fork build go straight to
; an in-place install instead of offering uninstall-first.

; Copies one REG_SZ value from the template's uninstall key to the fork key,
; skipping values that are absent (the HOMEPAGE URLs are conditional).
!macro MoveUninstStrValue NAME
    ReadRegStr $R0 SHCTX "${UNINSTKEY}" "${NAME}"
    ${If} $R0 != ""
        WriteRegStr SHCTX "${UNINSTKEY}-kisev-fork" "${NAME}" "$R0"
    ${EndIf}
!macroend

; Same for the REG_DWORD values the template writes (NoModify, NoRepair,
; EstimatedSize); a missing or unreadable value is skipped.
!macro MoveUninstDWORDValue NAME
    ClearErrors
    ReadRegDWORD $R0 SHCTX "${UNINSTKEY}" "${NAME}"
    ${Unless} ${Errors}
        WriteRegDWORD SHCTX "${UNINSTKEY}-kisev-fork" "${NAME}" "$R0"
    ${EndUnless}
!macroend

!macro NSIS_HOOK_POSTINSTALL
    ; The clean-install option, applied before the new version's first run
    ; (this hook runs after the files are copied, before the Finish page can
    ; launch the app). The page only shows when previous data exists, so a
    ; first install never sees it and $VibeCleanInstall stays 0.
    !insertmacro VIBE_CLEAN_DELETE_DATA $VibeCleanInstall

    ; Rehome the Add/Remove-Programs entry under a fork-named key so the
    ; install stops correlating with the upstream winget package.
    ; A previous fork build may have left values here; drop them so stale
    ; entries cannot survive the copy below. Two names: dev.48 (and the
    ; manual key-rename probe) used "-fork".
    DeleteRegKey SHCTX "${UNINSTKEY}-fork"
    DeleteRegKey SHCTX "${UNINSTKEY}-kisev-fork"

    ; The product name the fork claims in Apps and Features -- not the
    ; template's "${PRODUCTNAME}", which is the upstream name winget knows.
    WriteRegStr SHCTX "${UNINSTKEY}-kisev-fork" "DisplayName" "vibe-kisev-fork"
    !insertmacro MoveUninstStrValue "DisplayIcon"
    !insertmacro MoveUninstStrValue "DisplayVersion"
    !insertmacro MoveUninstStrValue "InstallLocation"
    !insertmacro MoveUninstStrValue "UninstallString"
    !insertmacro MoveUninstStrValue "MainBinaryName"
    !insertmacro MoveUninstStrValue "URLInfoAbout"
    !insertmacro MoveUninstStrValue "URLUpdateInfo"
    !insertmacro MoveUninstStrValue "HelpLink"
    !insertmacro MoveUninstDWORDValue "NoModify"
    !insertmacro MoveUninstDWORDValue "NoRepair"
    !insertmacro MoveUninstDWORDValue "EstimatedSize"
    !if "${INSTALLMODE}" == "both"
        ; The install-mode flag is stored under a value name only known at
        ; runtime.
        ReadRegStr $R0 SHCTX "${UNINSTKEY}" "$MultiUser.InstallMode"
        ${If} $R0 != ""
            WriteRegStr SHCTX "${UNINSTKEY}-kisev-fork" "$MultiUser.InstallMode" "$R0"
        ${EndIf}
    !endif

    WriteRegStr SHCTX "${UNINSTKEY}-kisev-fork" "Publisher" "kisev"
    WriteRegStr SHCTX "${UNINSTKEY}-kisev-fork" "ProductCode" "vibe-kisev-fork"

    DeleteRegKey SHCTX "${UNINSTKEY}"
!macroend

!macro NSIS_HOOK_PREUNINSTALL
    ; The template's own "Delete the application data" checkbox deletes the
    ; two appdata roots unconditionally — no exclusions, no temp cleanup. It
    ; and the fork's page mean the same thing to the user, so both boxes
    ; drive the fork's safe deletion instead: fold its state into ours here
    ; (the pages are done by now), then zero it so the template's coarse
    ; RmDir block never runs.
    ${If} $DeleteAppDataCheckboxState = 1
        StrCpy $VibeCleanUninstall 1
        StrCpy $DeleteAppDataCheckboxState 0
    ${EndIf}
!macroend

!macro NSIS_HOOK_POSTUNINSTALL
    ; The clean-uninstall deletion, after the program files are removed: a
    ; failed program removal never leaves a half-cleaned machine.
    !insertmacro VIBE_CLEAN_DELETE_DATA $VibeCleanUninstall

    ; The uninstaller removes the template's key itself; the fork entry lives
    ; under ours, so remove it too or it would orphan a ghost in
    ; Apps and Features. Both names, for builds that used the older one.
    DeleteRegKey SHCTX "${UNINSTKEY}-fork"
    DeleteRegKey SHCTX "${UNINSTKEY}-kisev-fork"
    DeleteRegKey HKLM "${UNINSTKEY}-fork"
    DeleteRegKey HKLM "${UNINSTKEY}-kisev-fork"
    DeleteRegKey HKCU "${UNINSTKEY}-fork"
    DeleteRegKey HKCU "${UNINSTKEY}-kisev-fork"
!macroend

; =====================================================================
; Clean install / clean uninstall (openspec/changes/clean-install).
;
; One opt-in checkbox at install and uninstall that deletes the app's own
; data: the settings store, voice profiles and logs in the config root; the
; default models folder, the server cache and the downloaded yt-dlp fallback
; in the local-data root; and the app's temp files (excerpt folders and
; updater leftovers). The saved meetings and transcripts (the projects
; folder) are never touched, wherever they live; a models folder the user
; pointed somewhere else is user data and is never touched either. Both
; checkboxes default to unchecked.
;
; The text below is English only: installer strings are NSIS-side, not part
; of the app's i18n catalogs. The template's own strings come from the
; language files tauri includes after MUI_LANGUAGE; localizing these means
; LangString overrides through bundle.windows.nsis.customLanguageFiles —
; deferred with the change's 4.1.

!define VIBE_CLEAN_IDENTIFIER "github.com.thewh1teagle.vibe"
!define VIBE_CLEAN_UN_TITLE "Clean uninstall"
!define VIBE_CLEAN_UN_CHECKBOX "Also delete Vibe's app data"
!define VIBE_CLEAN_UN_DELETES "Deletes: the settings store, voice profiles, logs, models in the default folder, the server cache, the downloaded yt-dlp, and temp files."
!define VIBE_CLEAN_UN_KEEPS "Kept: your meetings and transcripts (the projects folder, wherever it lives), and a models folder you pointed somewhere else."
!define VIBE_CLEAN_IN_TITLE "Clean install"
!define VIBE_CLEAN_IN_CHECKBOX "Delete the previous installation's app data"
!define VIBE_CLEAN_IN_DELETES "Deletes the same categories a clean uninstall removes: the settings store, voice profiles, logs, models in the default folder, the server cache, the downloaded yt-dlp, and temp files."
!define VIBE_CLEAN_IN_KEEPS "Kept: your meetings and transcripts (the projects folder, wherever it lives), and a models folder you pointed somewhere else."

Var VibeCleanUninstallCheckbox
Var VibeCleanUninstall
Var VibeCleanInstallCheckbox
Var VibeCleanInstall

; Both pages are declared here, which the template includes before its own
; page declarations: the uninstaller shows the clean-uninstall page before
; its confirm page, and the installer shows the clean-install page before
; the welcome page — and only when previous app data exists, so a first
; install never sees it.

; Is there app data from a previous installation? APPDATA and LOCALAPPDATA
; are read from the environment so the answer does not depend on the shell
; context the template set for its install mode.
!macro VIBE_CLEAN_DATA_EXISTS JUMP_IF_NONE
    ReadEnvStr $0 "APPDATA"
    ReadEnvStr $1 "LOCALAPPDATA"
    ${If} ${FileExists} "$0\${VIBE_CLEAN_IDENTIFIER}\*.*"
    ${OrIf} ${FileExists} "$1\${VIBE_CLEAN_IDENTIFIER}\*.*"
    ${OrIf} ${FileExists} "$TEMP\vibe_temp_*"
    ${OrIf} ${FileExists} "$TEMP\vibe*-updater*"
    ${Else}
        ${JUMP_IF_NONE}
    ${EndIf}
!macroend

; The page's controls, shared by both dialogs: a title, the opt-in checkbox
; (unchecked), the category list, and the kept-things statement.
!macro VIBE_CLEAN_PAGE_CONTROLS TITLE CHECKBOX_TEXT DELETES_TEXT KEEPS_TEXT CHECKBOX_VAR
    StrCpy ${CHECKBOX_VAR} 0
    nsDialogs::Create 1018
    Pop $2
    ${IfThen} $(^RTL) = 1 ${|} nsDialogs::SetRTL $(^RTL) ${|}
    CreateFont $3 "Tahoma" 9 700
    ${NSD_CreateLabel} 0 0 100% 14u "${TITLE}"
    Pop $2
    SendMessage $2 ${WM_SETFONT} $3 1
    ${NSD_CreateCheckbox} 0 20u 100% 10u "${CHECKBOX_TEXT}"
    Pop ${CHECKBOX_VAR}
    SendMessage ${CHECKBOX_VAR} ${BM_SETCHECK} ${BST_UNCHECKED} 0
    ${NSD_CreateLabel} 0 34u 100% 52u "${DELETES_TEXT}"
    Pop $2
    ${NSD_CreateLabel} 0 90u 100% 44u "${KEEPS_TEXT}"
    Pop $2
    ${NSD_SetFocus} ${CHECKBOX_VAR}
    nsDialogs::Show
!macroend

UninstPage custom un.CleanUninstallCreate un.CleanUninstallLeave

; The clean-uninstall page. The deletion itself runs from
; NSIS_HOOK_POSTUNINSTALL, after the program files are removed.
Function un.CleanUninstallCreate
    ; The choice must be a human's: never in passive or update reruns.
    ClearErrors
    ${un.GetOptions} $CMDLINE "/P" $0
    ${IfNot} ${Errors}
        Abort
    ${EndIf}
    ClearErrors
    ${un.GetOptions} $CMDLINE "/UPDATE" $0
    ${IfNot} ${Errors}
        Abort
    ${EndIf}
    !insertmacro VIBE_CLEAN_DATA_EXISTS Abort
    !insertmacro VIBE_CLEAN_PAGE_CONTROLS "${VIBE_CLEAN_UN_TITLE}" "${VIBE_CLEAN_UN_CHECKBOX}" "${VIBE_CLEAN_UN_DELETES}" "${VIBE_CLEAN_UN_KEEPS}" $VibeCleanUninstallCheckbox
FunctionEnd

Function un.CleanUninstallLeave
    ${NSD_GetState} $VibeCleanUninstallCheckbox $VibeCleanUninstall
FunctionEnd

Page custom CleanInstallCreate CleanInstallLeave

; The clean-install page: shown only when data from a previous installation
; exists; the deletion runs from NSIS_HOOK_POSTINSTALL, before the new
; version's first run.
Function CleanInstallCreate
    ; The choice must be a human's: never in passive or update runs (an
    ; update must never offer to delete the data it is updating over).
    ClearErrors
    ${GetOptions} $CMDLINE "/P" $0
    ${IfNot} ${Errors}
        Abort
    ${EndIf}
    ClearErrors
    ${GetOptions} $CMDLINE "/UPDATE" $0
    ${IfNot} ${Errors}
        Abort
    ${EndIf}
    !insertmacro VIBE_CLEAN_DATA_EXISTS Abort
    !insertmacro VIBE_CLEAN_PAGE_CONTROLS "${VIBE_CLEAN_IN_TITLE}" "${VIBE_CLEAN_IN_CHECKBOX}" "${VIBE_CLEAN_IN_DELETES}" "${VIBE_CLEAN_IN_KEEPS}" $VibeCleanInstallCheckbox
FunctionEnd

Function CleanInstallLeave
    ${NSD_GetState} $VibeCleanInstallCheckbox $VibeCleanInstall
FunctionEnd

; Delete the app's temp entries: the excerpt folders (vibe_temp_*) and the
; updater leftovers (vibe*-updater*), the same patterns the app's own
; startup cleanup matches. Labels are section-local, so the two expansions
; (install and uninstall sections) do not collide.
!macro VIBE_CLEAN_DELETE_TEMP
    FindFirst $0 $1 "$TEMP\vibe_temp_*"
    ${Do}
        ${If} $1 == ""
            ${ExitDo}
        ${EndIf}
        RmDir /r "$TEMP\$1"
        FindNext $0 $1
    ${Loop}
    FindClose $0
    FindFirst $0 $1 "$TEMP\vibe*-updater*"
    ${Do}
        ${If} $1 == ""
            ${ExitDo}
        ${EndIf}
        RmDir /r "$TEMP\$1"
        FindNext $0 $1
    ${Loop}
    FindClose $0
!macroend

; Delete the app's data when the flag is set. The installed binary's
; clean-data command is preferred: it resolves the configured projects
; folder and a custom models folder from the settings before deleting
; anything, so folders relocated into an app-owned root are protected. When
; the binary is gone (the usual uninstall case: the section removed it
; first), the enumerated default roots are deleted instead. The default
; projects folder lives outside every root and is kept by construction; a
; folder relocated *into* a root can only be protected through the binary,
; which is exactly when this fork's uninstall flow uses it. A non-zero exit
; from the command (its refusal) deletes nothing further: the safe failure.
!macro VIBE_CLEAN_DELETE_DATA FLAG
    ${If} ${FLAG} = 1
        SetShellVarContext current
        ${If} ${FileExists} "$INSTDIR\${MAINBINARYNAME}.exe"
            DetailPrint "vibe clean: running ${MAINBINARYNAME}.exe clean-data delete"
            ExecWait '"$INSTDIR\${MAINBINARYNAME}.exe" clean-data delete' $0
            ${If} $0 <> 0
                DetailPrint "vibe clean: the clean-data command exited with $0; no fallback deletion ran"
            ${EndIf}
        ${Else}
            DetailPrint "vibe clean: app binary not present, deleting the enumerated default roots"
            RmDir /r "$APPDATA\${BUNDLEID}"
            RmDir /r "$LOCALAPPDATA\${BUNDLEID}"
            !insertmacro VIBE_CLEAN_DELETE_TEMP
        ${EndIf}
    ${EndIf}
!macroend
