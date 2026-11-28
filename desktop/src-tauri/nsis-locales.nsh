; The clean-install and clean-uninstall page strings, one file per desktop
; locale, plus the template-string fallback for the locales tauri does not
; translate. Included from nsis-hooks.nsh, which the NSIS template includes
; before its MUI_LANGUAGE block; that is why each locale file names its
; language by id instead of ${LANG_<Name>}, and why the strings are declared
; here rather than through bundle.windows.nsis.customLanguageFiles: tauri
; swaps a custom language file in place of its own for that language, so a
; file holding only these strings would drop every LangString the template
; itself uses (the maintenance page, the WebView2 prompts, createDesktop).
; Declared additively, both sets survive and tauri's translations stay put.
;
; The language ids are the ones in <NSIS>/Contrib/Language files/<Name>.nlf.
; A wrong id leaves the translation out of the runtime table, which makensis
; reports as warning 6040; the compile check in this change fails on it.
;
; Include order matters for the languages NSIS does not match exactly: when a
; Windows language only matches by primary language (0x3ff), the first table
; created wins, so the variant wanted for generic primary matches is included
; first -- es-MX (SpanishInternational) before es-ES, zh-HK (TradChinese)
; before zh-CN. en-US is first so it stays the fallback for unknown locales.

!include "${__FILEDIR__}\nsis-locales\en-US.nsh"
!include "${__FILEDIR__}\nsis-locales\bg-BG.nsh"
!include "${__FILEDIR__}\nsis-locales\ca-AD.nsh"
!include "${__FILEDIR__}\nsis-locales\cs-CZ.nsh"
!include "${__FILEDIR__}\nsis-locales\de-DE.nsh"
!include "${__FILEDIR__}\nsis-locales\es-MX.nsh"
!include "${__FILEDIR__}\nsis-locales\es-ES.nsh"
!include "${__FILEDIR__}\nsis-locales\fr-FR.nsh"
!include "${__FILEDIR__}\nsis-locales\he-IL.nsh"
!include "${__FILEDIR__}\nsis-locales\hi-IN.nsh"
!include "${__FILEDIR__}\nsis-locales\it-IT.nsh"
!include "${__FILEDIR__}\nsis-locales\ja-JP.nsh"
!include "${__FILEDIR__}\nsis-locales\ko-KR.nsh"
!include "${__FILEDIR__}\nsis-locales\no-NO.nsh"
!include "${__FILEDIR__}\nsis-locales\pl-PL.nsh"
!include "${__FILEDIR__}\nsis-locales\pt-BR.nsh"
!include "${__FILEDIR__}\nsis-locales\ru-RU.nsh"
!include "${__FILEDIR__}\nsis-locales\sv-SE.nsh"
!include "${__FILEDIR__}\nsis-locales\tr-TR.nsh"
!include "${__FILEDIR__}\nsis-locales\vi-VN.nsh"
!include "${__FILEDIR__}\nsis-locales\zh-HK.nsh"
!include "${__FILEDIR__}\nsis-locales\zh-CN.nsh"
!include "${__FILEDIR__}\nsis-locales\tauri-template.nsh"
