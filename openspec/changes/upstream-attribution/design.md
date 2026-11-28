# Design

## Context

The fork already records the original project once, in the README's fork note. The site footer links only its own sections, and the app's General settings offers the project site and the issue tracker. The original project is `thewh1teagle/vibe`; the author profile is `thewh1teagle`.

## Decisions

- **One wording, three placements.** "Vibe is based on the original project by @thewh1teagle — thank you" appears in the README Credits section, the site footer and Settings → General. The same text everywhere avoids three subtly different claims. The README's landing prose may expand the shared claim into fuller sentences (it did at implementation: "based on" plus the non-affiliation clause), as long as every placement carries the same claim — fork, thanks, no endorsement.
- **Links point at the source.** The project link targets `https://github.com/thewh1teagle/vibe`; the author link targets `https://github.com/thewh1teagle`. No tracking parameters.
- **Placement before depth.** In the README the credit sits above the feature tour, not at the bottom; in the site footer it is a normal footer line with the other project links; in the app it sits under the help actions, visible without scrolling far.
- **Localized in the app and site, English in the README.** The README is the repository's landing text and stays English; the site and app use their existing i18n catalogs with English fallback until translations land.

## The full acknowledgments section

The brief credits stay brief; the depth lives behind them. The site gains an acknowledgments section, reachable from the footer credit and linked from the README's Credits section, that names the original Vibe project and its author, every project the application depends on, and every model it distributes or downloads — each with its upstream address and license. The list is generated at build time from the workspace lockfiles and the model catalog, so a new dependency or model appears without a hand edit. The section adds no donation or funding surface: it credits, it does not solicit.

## Risks / Trade-offs

- [The credit is mistaken for an endorsement claim] → the wording says "based on" and "thank you", never "official" or "in partnership".
- [A link rots if upstream moves] → both links are in one constant per surface, easy to update.
