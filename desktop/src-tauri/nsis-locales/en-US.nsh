; en-US -- NSIS "English" (language id 1033). Base wording and fallback.
; Included from nsis-locales.nsh before MUI_LANGUAGE; see that file.
!define /redef VIBE_CLEAN_LANG 1033
LangString VIBE_CLEAN_UN_TITLE      ${VIBE_CLEAN_LANG} "Clean uninstall"
LangString VIBE_CLEAN_UN_CHECKBOX   ${VIBE_CLEAN_LANG} "Also delete Vibe's app data"
LangString VIBE_CLEAN_UN_DELETES    ${VIBE_CLEAN_LANG} "Deletes: the settings store, voice profiles, logs, models in the default folder, the server cache, the downloaded yt-dlp, and temp files."
LangString VIBE_CLEAN_UN_KEEPS      ${VIBE_CLEAN_LANG} "Kept: your meetings and transcripts (the projects folder, wherever it lives), and a models folder you pointed somewhere else."
LangString VIBE_CLEAN_IN_TITLE      ${VIBE_CLEAN_LANG} "Clean install"
LangString VIBE_CLEAN_IN_CHECKBOX   ${VIBE_CLEAN_LANG} "Delete the previous installation's app data"
LangString VIBE_CLEAN_IN_DELETES    ${VIBE_CLEAN_LANG} "Deletes the same categories a clean uninstall removes: the settings store, voice profiles, logs, models in the default folder, the server cache, the downloaded yt-dlp, and temp files."
LangString VIBE_CLEAN_IN_KEEPS      ${VIBE_CLEAN_LANG} "Kept: your meetings and transcripts (the projects folder, wherever it lives), and a models folder you pointed somewhere else."
