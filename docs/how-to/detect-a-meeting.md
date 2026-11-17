# Let Vibe offer to record a call

Vibe can notice that a supported calling app started using the microphone and offer to record that call. The offer is a small window in the corner; nothing starts on its own.

Three kinds of people use this feature differently:

- **You call from the service's own desktop app.** Turn detection on under **Settings → Recording → Meeting detection** and work in Zoom, Teams, Telegram, Telemost or Stream as usual. When the app takes the microphone, Vibe waits the configured pause and then offers to record. This is who the feature is for.
- **You meet inside Vibe's browser.** Leave the prompt out of the way: while a meeting window is open in Vibe, the external offer is suppressed because the browser bar already has the recording controls. See [Use the meeting browser](use-the-meeting-browser.md).
- **You press record yourself.** Leave detection off, or dismiss an offer once: Vibe does not show it again for that call. Starting a recording yourself also cancels the offer for the current call.

## Tune the pause

A call often starts with "can you hear me?" and a few seconds of setup. **Offer after** sets how long the same app must keep the microphone before the prompt appears: ten seconds by default, tunable from zero (offer immediately) to two minutes. If the microphone is released before the pause ends, no prompt appears.

## Check that detection works

The same section shows whether detection is running, what it last observed and when, and a **Show log** action that opens the current log file. When no prompt appeared during a call, open the setting first: it distinguishes "detection is off", "the detector ran but saw nothing", and "it saw the call and the prompt was dismissed". The log records the rest and stays on this device; nothing is sent anywhere.

## What "approximate" means

On macOS before 14.4 the operating system can only say that the microphone is in use, not which process is using it. Vibe then attributes the call to the application in front and the settings say the signal is approximate, because switching windows during a call can name the wrong app. Newer macOS versions and Windows and Linux name the process that holds the capture device, so the attribution is exact.

## Limits

- Only Zoom, Teams, Telegram, Telemost and Stream are recognised, plus meetings held in a browser whose window title identifies the service. Dictation apps, voice chat and recorders deliberately do not trigger an offer.
- Detection watches the default input device. A call routed to a device that reports no sessions may not be noticed.
- On Linux, browser window titles need an X11 session; a native Wayland session does not expose other windows' titles.
