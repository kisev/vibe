; he-IL -- NSIS "Hebrew" (language id 1037). RTL comes from the NSIS
; language file; the page macro already calls nsDialogs::SetRTL.
; Included from nsis-locales.nsh before MUI_LANGUAGE; see that file.
!define /redef VIBE_CLEAN_LANG 1037
LangString VIBE_CLEAN_UN_TITLE      ${VIBE_CLEAN_LANG} "הסרה נקייה"
LangString VIBE_CLEAN_UN_CHECKBOX   ${VIBE_CLEAN_LANG} "מחיקת נתוני האפליקציה של Vibe גם כן"
LangString VIBE_CLEAN_UN_DELETES    ${VIBE_CLEAN_LANG} "נמחקים: מאגר ההגדרות, פרופילי הקול, הלוגים, המודלים בתיקיית ברירת המחדל, מטמון השרת, yt-dlp שהורד וקבצים זמניים."
LangString VIBE_CLEAN_UN_KEEPS      ${VIBE_CLEAN_LANG} "נשמרים: הפגישות והתמלולים שלך (תיקיית הפרויקטים, בכל מקום שבו היא נמצאת), ותיקיית מודלים שציינת במקום אחר."
LangString VIBE_CLEAN_IN_TITLE      ${VIBE_CLEAN_LANG} "התקנה נקייה"
LangString VIBE_CLEAN_IN_CHECKBOX   ${VIBE_CLEAN_LANG} "מחיקת נתוני ההתקנה הקודמת"
LangString VIBE_CLEAN_IN_DELETES    ${VIBE_CLEAN_LANG} "נמחקות אותן קטגוריות שהסרה נקייה מוחקת: מאגר ההגדרות, פרופילי הקול, הלוגים, המודלים בתיקיית ברירת המחדל, מטמון השרת, yt-dlp שהורד וקבצים זמניים."
LangString VIBE_CLEAN_IN_KEEPS      ${VIBE_CLEAN_LANG} "נשמרים: הפגישות והתמלולים שלך (תיקיית הפרויקטים, בכל מקום שבו היא נמצאת), ותיקיית מודלים שציינת במקום אחר."
