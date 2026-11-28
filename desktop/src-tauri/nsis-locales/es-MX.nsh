; es-MX -- NSIS "SpanishInternational" (language id 3082). Included before
; es-ES so a generic Spanish primary-language match lands here (nsis-locales.nsh).
; Included from nsis-locales.nsh before MUI_LANGUAGE; see that file.
!define /redef VIBE_CLEAN_LANG 3082
LangString VIBE_CLEAN_UN_TITLE      ${VIBE_CLEAN_LANG} "Desinstalación limpia"
LangString VIBE_CLEAN_UN_CHECKBOX   ${VIBE_CLEAN_LANG} "Eliminar también los datos de Vibe"
LangString VIBE_CLEAN_UN_DELETES    ${VIBE_CLEAN_LANG} "Se eliminan: el almacén de configuración, los perfiles de voz, los registros, los modelos de la carpeta predeterminada, la caché del servidor, el yt-dlp descargado y los archivos temporales."
LangString VIBE_CLEAN_UN_KEEPS      ${VIBE_CLEAN_LANG} "Se conservan: tus reuniones y transcripciones (la carpeta de proyectos, esté donde esté) y una carpeta de modelos que hayas indicado en otro lugar."
LangString VIBE_CLEAN_IN_TITLE      ${VIBE_CLEAN_LANG} "Instalación limpia"
LangString VIBE_CLEAN_IN_CHECKBOX   ${VIBE_CLEAN_LANG} "Eliminar los datos de la instalación anterior"
LangString VIBE_CLEAN_IN_DELETES    ${VIBE_CLEAN_LANG} "Elimina las mismas categorías que una desinstalación limpia: el almacén de configuración, los perfiles de voz, los registros, los modelos de la carpeta predeterminada, la caché del servidor, el yt-dlp descargado y los archivos temporales."
LangString VIBE_CLEAN_IN_KEEPS      ${VIBE_CLEAN_LANG} "Se conservan: tus reuniones y transcripciones (la carpeta de proyectos, esté donde esté) y una carpeta de modelos que hayas indicado en otro lugar."
