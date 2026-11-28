<!-- source: c290420a1e5b -->

# Navegador de reuniones

El navegador de reuniones es una sola ventana alojada por Vibe: la barra de Vibe (dirección, atrás, adelante, recargar, abrir externo, cerrar y la acción de grabar) ocupa la franja superior, y la página ocupa el resto de esa misma ventana debajo de ella. No hay una barra separada siempre visible. Esta página enumera los esquemas, la lista de permitidos y las rutas de ajustes; [la explicación](../explanation/meeting-browser.md) cubre por qué funciona así, y [la guía práctica](../how-to/use-the-meeting-browser.md) cubre los pasos.

## Esquemas de URL

| Esquema | Efecto |
| --- | --- |
| `zoommtg:` / `msteams:` / `teams:` / `webex:` | Abre la URL web equivalente en la ventana del navegador cuando su host puede cargarse; de lo contrario, en el navegador del sistema. Se activa en **Configuración → Grabación → Abrir enlaces de reuniones en Vibe**; solo Windows y Linux |
| `vibe://download/?url=<model-url>` | Importa un modelo desde una URL personalizada |

Una URL `https` pasada como argumento de inicio sigue la misma ruta: la ventana del navegador cuando su host puede cargarse, el navegador del sistema en caso contrario. Vibe no incluye ningún enlace `vibe://open/` propio: ese punto de entrada se eliminó porque ninguna página de reuniones lo emite; los esquemas de reunión de otras aplicaciones son los que esas páginas ya invocan.

## Webviews por plataforma

| Plataforma | Webview |
| --- | --- |
| Windows | WebView2 (Chromium) |
| macOS | WKWebView |
| Linux | WebKitGTK |

La página comparte el entorno WebView2 de la aplicación; WebView2 no admite un segundo directorio de datos en un mismo proceso, y el intento de usar uno es lo que antes dejaba la ventana en blanco y la aplicación sin responder. No se inyecta ningún script en la página.

La ventana contiene dos webviews hijos: la barra propiedad de la aplicación, que tiene las capacidades de la aplicación, y la página remota, que no tiene ninguna. Este diseño de múltiples webviews solo se admite en Windows y Linux de escritorio. En macOS Vibe recurre a una `WebviewWindow` simple solo de página, sin barra dentro de la ventana (la página sigue cargándose en Vibe; la grabación permanece en la ventana principal, y **Abrir en el navegador del sistema** sigue siendo la salida de emergencia).

## Dominios permitidos

El navegador integrado es una lista de permitidos. Solo pueden cargarse los hosts de `browser.allowedHosts` (editados en **Configuración → Grabación → Dominios permitidos**), y un host cubre sus subdominios por https; una URL `http` nunca se carga. No hay valores predeterminados sembrados: la lista empieza vacía y el valor anterior de `meeting.browserHosts` se migra a ella una vez al iniciar.

Toda navegación de nivel superior y toda solicitud de recurso de un origen no listado se rechaza, y el origen se registra una vez en **Bloqueados**, los más recientes primero. Permitir un host bloqueado lo agrega a la lista, lo quita de **Bloqueados** y recarga las páginas abiertas. Cada motor aplica la parte de recursos con su propio mecanismo —`WebResourceRequested` de WebView2 en Windows, un filtro de contenido compilado de WebKitGTK en Linux, una `WKContentRuleList` en macOS—, y un motor cuyo filtro no puede instalarse reporta la brecha y retira `strict` durante esa ejecución. El controlador de Windows consulta la política almacenada en caché en cada solicitud y los motores compilados intercambian su lista de reglas cuando se guarda la política, así que el modo decide cada solicitud en lugar de la antigüedad de la ventana.

Dos modos deciden hasta dónde llega eso, en `browser.policy` (**Configuración → Grabación → Política de bloqueo**). `strict` es el predeterminado: todo origen, ya sea una navegación o un recurso, debe estar en la lista. `trusted-site` permite que una página abierta en un host permitido cargue sus recursos desde cualquier lugar —útil cuando un sitio toma scripts y fuentes de un CDN—, mientras que los enlaces a otros dominios se siguen rechazando. La navegación está controlada en ambos modos; no hay ningún modo que elimine la lista de permitidos. El modo se almacena en caché al iniciar y se reemplaza cuando Configuración lo guarda, así que un cambio se aplica a una ventana que ya está abierta en su siguiente solicitud, sin cerrarla ni reabrirla. Mientras el modo estricto ha bloqueado algo, un botón de la barra hace crecer la barra para mostrar los hosts bloqueados y permite cualquiera de ellos en el momento, sin visitar Configuración. La lista forma parte del webview de la barra, no es una ventana emergente: la página se reduce debajo de ella, así que ninguna entrada queda nunca recortada.

## Ajustes y acciones

| Dónde | Qué |
| --- | --- |
| Página de inicio → **Navegador de reuniones** | Pega un enlace y ábrelo en la única ventana del navegador sin visitar Configuración |
| Configuración → Grabación → **Abrir en Vibe** | Pega un enlace y ábrelo en la única ventana del navegador |
| Configuración → Grabación → **Dominios permitidos** | Agrega o quita los dominios que el navegador puede cargar |
| Configuración → Grabación → **Bloqueados** | Permite un host que el navegador rechazó; la página se recarga |
| Barra del navegador (parte superior de la ventana) | Dirección, atrás, adelante, recargar, cerrar, **Abrir en el navegador del sistema** |
| Barra del navegador (parte superior de la ventana) | Selectores de micrófono y altavoz, que escriben los mismos dispositivos que **Configuración → Grabación** |
| Barra del navegador (parte superior de la ventana) | **Grabar esta llamada**, y detener mientras se graba |

El grabador captura el micrófono configurado y, cuando está activado, el flujo de retorno del audio del sistema. Los selectores de la barra cambian la misma selección que usa la ventana principal; mientras hay una grabación en curso, ambos están desactivados y nombran los dispositivos que realmente captura, incluida una fuente que no se está grabando. Cerrar la ventana mientras se graba pregunta si detener la grabación o seguir grabando en segundo plano.

## Límites

- Solo llega automáticamente un esquema de reunión registrado o un argumento de inicio `https`. Los clics `https` permanecen en el navegador porque Vibe no es el navegador predeterminado.
- Los sitios con mucho DRM o poco amigables con WebRTC pueden funcionar mejor en el navegador del sistema; **Abrir en el navegador del sistema** es el recurso de respaldo admitido.
- Windows es la plataforma que se valida primero. Windows y Linux obtienen el diseño completo de una sola ventana; macOS recurre a una ventana solo de página sin la barra dentro de la ventana, así que usa la ventana principal para grabar o el navegador del sistema para la llamada.
