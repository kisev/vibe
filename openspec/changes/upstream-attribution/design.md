# Design

## Context

The fork already records the original project once, in the README's fork note. The site footer links only its own sections, and the app's General settings offers the project site and the issue tracker. The original project is `thewh1teagle/vibe`; the author profile is `thewh1teagle`.

## Decisions

- **One wording, three placements.** "Vibe is based on the original project by @thewh1teagle — thank you" appears in the README Credits section, the site footer and Settings → General. The same text everywhere avoids three subtly different claims.
- **Links point at the source.** The project link targets `https://github.com/thewh1teagle/vibe`; the author link targets `https://github.com/thewh1teagle`. No tracking parameters.
- **Placement before depth.** In the README the credit sits above the feature tour, not at the bottom; in the site footer it is a normal footer line with the other project links; in the app it sits under the help actions, visible without scrolling far.
- **Localized in the app and site, English in the README.** The README is the repository's landing text and stays English; the site and app use their existing i18n catalogs with English fallback until translations land.

## Risks / Trade-offs

- [The credit is mistaken for an endorsement claim] → the wording says "based on" and "thank you", never "official" or "in partnership".
- [A link rots if upstream moves] → both links are in one constant per surface, easy to update.
