<!-- source: c290420a1e5b -->

# Prohlížeč schůzek

Prohlížeč schůzek je jediné okno hostované Vibe: lišta Vibe (adresa, zpět, vpřed, obnovení, otevření externě, zavření a akce nahrávání) vyplňuje horní pás, a stránka zabírá zbytek téhož okna pod ním. Neexistuje žádná samostatná lišta, která by zůstávala navrchu. Tato stránka uvádí schémata, seznam povolených domén a cesty v nastavení; [vysvětlení](../explanation/meeting-browser.md) popisuje, proč to funguje právě takto, a [návod](../how-to/use-the-meeting-browser.md) jednotlivé kroky.

## Schémata URL

| Schéma | Účinek |
| --- | --- |
| `zoommtg:` / `msteams:` / `teams:` / `webex:` | Otevře odpovídající webovou URL v okně prohlížeče, když se její hostitel smí načíst, jinak v systémovém prohlížeči. Volitelné v části **Nastavení → Nahrávání → Otevírání odkazů na schůzky ve Vibe**; jen Windows a Linux |
| `vibe://download/?url=<model-url>` | Import modelu z vlastní URL |

URL `https` předaná jako argument spuštění jde stejnou cestou: do okna prohlížeče, když se její hostitel smí načíst, jinak do systémového prohlížeče. Vibe nevydává žádný vlastní odkaz `vibe://open/` – tento vstupní bod byl odstraněn, protože jej žádná stránka schůzky nevysílá; schémata schůzek jiných aplikací jsou to, co tyto stránky už volají.

## Webview platforem

| Platforma | Webview |
| --- | --- |
| Windows | WebView2 (Chromium) |
| macOS | WKWebView |
| Linux | WebKitGTK |

Stránka sdílí prostředí WebView2 aplikace; WebView2 nepodporuje druhý datový adresář v jednom procesu a pokus o jeho použití dříve nechával okno prázdné a aplikaci nereagující. Do stránky se nevkládají žádné skripty.

Okno obsahuje dvě podřízená webview: lištu vlastněnou aplikací, která má schopnosti aplikace, a vzdálenou stránku, která nemá žádné. Toto rozložení s více webview je podporováno jen v desktopových Windows a Linuxu. V macOS Vibe přejde na prosté `WebviewWindow` pouze se stránkou, bez lišty v okně (stránka se ve Vibe stále načte; nahrávání zůstává v hlavním okně a **Otevřít v systémovém prohlížeči** zůstává únikovou cestou).

## Povolené domény

Vestavěný prohlížeč je seznam povolených domén. Načíst se mohou jen hostitelé v `browser.allowedHosts` (upravuje se v **Nastavení → Nahrávání → Povolené domény**) a hostitel přes https pokrývá i své subdomény; URL `http` se nikdy nenačte. Neexistují žádné přednastavené výchozí hodnoty: seznam začíná prázdný a dřívější hodnota `meeting.browserHosts` se do něj při spuštění jednou přenese.

Každá navigace nejvyšší úrovně a každý požadavek na prostředek z neuvedeného původu se odmítne a původ se jednou zaznamená v části **Blokováno**, nejnovější první. Povolení blokovaného hostitele jej přidá do seznamu, odebere z části **Blokováno** a znovu načte otevřené stránky. Každé jádro vynucuje prostředkovou část vlastním mechanismem – `WebResourceRequested` WebView2 ve Windows, kompilovaný filtr obsahu WebKitGTK v Linuxu, `WKContentRuleList` v macOS – a jádro, jehož filtr nelze nainstalovat, nahlásí mezeru a pro dané spuštění odvolá `strict`. Obslužná rutina ve Windows se při každém požadavku ptá na zásady v mezipaměti a kompilovaná jádra vymění svůj seznam pravidel, když se zásady uloží, takže o každém požadavku rozhoduje režim, nikoli stáří okna.

Dva režimy rozhodují, jak daleko to sahá, pod `browser.policy` (**Nastavení → Nahrávání → Zásady blokování**). `strict` je výchozí: každý původ, ať jde o navigaci nebo prostředek, musí být v seznamu. `trusted-site` umožní stránce otevřené na povoleném hostiteli načítat prostředky odkudkoli – hodí se, když web stahuje skripty a písma z CDN – zatímco odkazy na jiné domény se stále odmítají. Navigace je omezena v obou režimech; neexistuje režim, který by seznam povolených domén opustil. Režim se ukládá do mezipaměti při spuštění a nahrazuje se, když jej nastavení uloží, takže změna se projeví u již otevřeného okna při jeho dalším požadavku – bez zavření a opětovného otevření. Když striktní režim něco zablokoval, jedno tlačítko v liště lištu zvětší, aby zobrazilo blokované hostitele, a umožní povolit kterýkoli z nich na místě, bez návštěvy nastavení. Seznam je součástí webview lišty, nikoli vyskakovací okno: stránka se pod ním zmenší, takže se žádná položka nikdy neořízne.

## Nastavení a akce

| Kde | Co |
| --- | --- |
| Domovská stránka → **Prohlížeč schůzek** | Vložte odkaz a otevřete jej v jediném okně prohlížeče, aniž byste navštívili nastavení |
| Nastavení → Nahrávání → **Otevřít ve Vibe** | Vložte odkaz a otevřete jej v jediném okně prohlížeče |
| Nastavení → Nahrávání → **Povolené domény** | Přidejte nebo odeberte domény, které prohlížeč smí načíst |
| Nastavení → Nahrávání → **Blokováno** | Povolte hostitele, kterého prohlížeč odmítl; stránka se znovu načte |
| Lišta prohlížeče (horní část okna) | Adresa, zpět, vpřed, obnovení, zavření, **Otevřít v systémovém prohlížeči** |
| Lišta prohlížeče (horní část okna) | Výběry mikrofonu a reproduktorů, které zapisují stejná zařízení jako **Nastavení → Nahrávání** |
| Lišta prohlížeče (horní část okna) | **Nahrávat tento hovor** a zastavení během nahrávání |

Nahrávač zachycuje nastavený mikrofon a při zapnutí i loopback systémového zvuku. Výběry v liště mění stejnou volbu, kterou používá hlavní okno; po dobu nahrávání jsou oba zakázané a uvádějí zařízení, která nahrávání skutečně zachycuje, včetně zdroje, který se nenahrává. Zavření okna během nahrávání se zeptá, zda nahrávání zastavit, nebo pokračovat na pozadí.

## Limity

- Automaticky dorazí jen registrované schéma schůzky nebo argument spuštění `https`. Kliknutí na `https` zůstávají v prohlížeči, protože Vibe není výchozím prohlížečem.
- Stránky silně závislé na DRM nebo nepříznivé vůči WebRTC mohou lépe fungovat v systémovém prohlížeči; **Otevřít v systémovém prohlížeči** je podporovaná náhrada.
- Windows je nejprve ověřovanou platformou. Windows a Linux dostávají plné rozložení s jediným oknem; macOS přejde na okno pouze se stránkou, bez lišty v okně, takže k nahrávání použijte hlavní okno nebo pro hovor systémový prohlížeč.
