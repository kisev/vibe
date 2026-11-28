# Tasks

> Post-archive lint fix (2026-11-28): `openspec validate --all --strict` flagged the first
> requirement (>500 characters). The model/language snapshot detail moved into the scenarios
> (with a queued per-run choice scenario); the main spec and this delta were updated together.
> Behaviour and code are unchanged.

- [x] 1. Add the persistent activity surface listing running and queued jobs with meeting, model, language, progress, cancel and open, mounted above the main-pane switch.
- [x] 2. Make a meeting's job reuse the live job on hydration so navigation and re-runs keep progress, and show progress on the meeting row and versions bar.
- [x] 3. Add the player track selector for the mix and each recorded device track with role labels, keeping timestamps tied to the mix.
- [x] 4. Rename the variants UI to versions (ru: «Версии») and label dates as transcription dates.
- [x] 5. Keep the meetings sidebar visible during a re-run and add the result as a version, not a second sidebar.
- [x] 6. Restyle the model sections as unboxed rounded groups and place the speech-to-text catalog last.
- [x] 7. Round odd video dimensions before libx264 and offer an allow action for a host refused from the address bar.
- [x] 8. Language detection prompt acceptance is left open for the person; no behaviour change in this change.
