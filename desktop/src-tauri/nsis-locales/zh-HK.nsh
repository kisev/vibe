; zh-HK -- NSIS "TradChinese" (language id 1028). Included before zh-CN so a
; generic Chinese primary-language match lands on Traditional (nsis-locales.nsh).
; Included from nsis-locales.nsh before MUI_LANGUAGE; see that file.
!define /redef VIBE_CLEAN_LANG 1028
LangString VIBE_CLEAN_UN_TITLE      ${VIBE_CLEAN_LANG} "徹底解除安裝"
LangString VIBE_CLEAN_UN_CHECKBOX   ${VIBE_CLEAN_LANG} "同時刪除 Vibe 的應用程式資料"
LangString VIBE_CLEAN_UN_DELETES    ${VIBE_CLEAN_LANG} "將刪除：設定存放區、聲紋設定、日誌、預設資料夾中的模型、伺服器快取、已下載的 yt-dlp 以及臨時檔案。"
LangString VIBE_CLEAN_UN_KEEPS      ${VIBE_CLEAN_LANG} "將保留：你的會議和轉錄 (專案資料夾，無論位於何處)，以及你指定到其他位置的模型資料夾。"
LangString VIBE_CLEAN_IN_TITLE      ${VIBE_CLEAN_LANG} "全新安裝"
LangString VIBE_CLEAN_IN_CHECKBOX   ${VIBE_CLEAN_LANG} "刪除先前安裝的應用程式資料"
LangString VIBE_CLEAN_IN_DELETES    ${VIBE_CLEAN_LANG} "刪除與徹底解除安裝相同的類別：設定存放區、聲紋設定、日誌、預設資料夾中的模型、伺服器快取、已下載的 yt-dlp 以及臨時檔案。"
LangString VIBE_CLEAN_IN_KEEPS      ${VIBE_CLEAN_LANG} "將保留：你的會議和轉錄 (專案資料夾，無論位於何處)，以及你指定到其他位置的模型資料夾。"
