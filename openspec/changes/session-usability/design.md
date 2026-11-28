# Design

## Context

See `proposal.md`. Running transcriptions used to disappear behind whatever view the person opened, recorded device tracks were files to hunt for, and version labels read like dates.

## Decisions

- **The meetings sidebar is the activity surface.** An in-progress section above the recents list carries every running and queued job — name, model, language, live progress, cancel — and hides when idle. It rides the sidebar, which stays put across the idle, session and recording views, so navigating cannot make running work invisible. (An earlier activity dock above the main pane was replaced by this section when the sidebar became the running-work home; the e2e suite pins that the dock stays gone.)
- **Progress lives on the queue, rendered wherever the job shows.** The queue is the single source of running state; the sidebar row, the meeting row and the versions bar all render from it, and starting a re-run finds the existing job instead of stacking a second one.
- **Recorded tracks play in the player.** The transcript player's source selector lists the mix and each recorded device track (labelled by role where known) and swaps playback without leaving the app; timestamps stay tied to the mix, so switching tracks never shifts the transcript's clock.
- **Versions are labeled, not decoded.** The selector reads "Versions" («Версии»), each entry carries a "Transcribed <date>" qualifier so it cannot be mistaken for the meeting date, and the active one is marked.
