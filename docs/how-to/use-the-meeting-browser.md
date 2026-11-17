# Use the meeting browser

Vibe can host a call in its own Chromium-based window: the app's chrome (address, back, forward, reload, open-external, close and **Record this call**) sits at the top, and the page fills the rest of that same window. There is no separate bar window. See [Meeting browser reference](../reference/meeting-browser.md) for the URL schemes and the allowlist, and [the explanation](../explanation/meeting-browser.md) for why the mechanism works this way.

## Open a call in Vibe

Use one of these paths:

- From another app or the system: turn on **Open meeting links in Vibe** under **Settings → Recording** to register Zoom, Teams, and Webex links (Windows and Linux, not macOS). The app validates the mapped URL and opens it in the browser window when its host may load, the system browser otherwise.
- Inside Vibe: the home page's **Meeting browser** source, or **Settings → Recording → Open in Vibe**; paste the link and press **Open in Vibe**.
- The link's host must be in the allowlist; top-level navigation and cross-origin resources outside it are refused. The chrome's recording controls are present on every allowed page.

Clicking an https link in Chrome, Edge, or Firefox still opens that browser. Vibe does not register as the default browser.

## Record a call

1. Open the meeting in Vibe.
1. Press **Record this call** in the window's chrome before or during the call.
1. Stop from the chrome or from the main window.

Recording is manual; a meeting window never starts recording on its own. The recorder captures every configured microphone and, when enabled, every system-audio loopback, so both sides of the call are recorded. See [Record a meeting from several devices](record-a-meeting.md) for combining devices and for the tracks a recording keeps.

The microphone and speaker pickers in the chrome change the same devices the main window uses, so a call can be routed without leaving it. Choosing a device adds it to the captured set and choosing it again removes it. While a recording runs they are disabled and name the devices it is capturing; a source the run does not capture reads **None**.

Closing the window while recording asks whether to stop or keep recording in the background.

## Record the window as video

The bar's **Video** action captures the content window's picture, so a shared slide deck or a demo survives the call alongside the voices. It can run with the audio recorder or on its own.

1. Press **Video** in the chrome before or during the call.
1. Press **Stop video**, stop the audio recording, or close the window to finish the file.

The MP4 is written locally in the projects folder (the same place meetings are saved) and nothing leaves the device. Capture uses the platform's own compositor — `gdigrab` on Windows, X11 `x11grab` on Linux, `avfoundation` on macOS — so no page code or browser permission is involved.

If the platform offers no capture backend, the action is disabled and explains why: Wayland sessions do not expose window capture to ffmpeg, and a missing ffmpeg install disables video on every platform. A capture that fails reports the backend's error in the bar instead of writing an empty file. On macOS, `avfoundation` records the display and crops it to the window, so a window moved to a second display may need the display's coordinates rather than a window ID.

The transcription path is untouched: video is an extra file beside the meeting, not a second audio source.

## Allow the sites you use

**Settings → Recording → Allowed domains** is the browser's allowlist; it starts empty. Add each domain you need and its subdomains are included over https.

Only listed domains may load. A link to another host is refused, and so is any script, font, or image an allowed page pulls from an unlisted origin. Refused hosts appear under **Blocked** with an **Allow** action that adds the domain and reloads the page. The chrome shows the same offer when it refuses a navigation.

The strict list can break a page whose assets come from a CDN until that CDN is allowed; that is the intended trade-off, and the Blocked list makes the fix one click.

## Fall back to the system browser

If a service refuses to run in the embedded webview, use **Open in system browser** in the chrome. The system browser is the supported fallback for DRM-heavy or WebRTC-hostile sites.

On macOS the embedded browser has no in-window chrome: the page opens in a page-only window, recording stays available from the main window, and the system browser is the fallback for the whole call.
