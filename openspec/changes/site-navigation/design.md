# Design

## Context

See `proposal.md`. Navigation was split between header and footer, and at phone width the header hid its links entirely, so sections were reachable only through the footer.

## Decisions

- **One list.** Every section is declared once in `website/src/lib/nav.ts` (`sectionLinks`) and rendered by the header: inline at `sm` and above, through a collapsed menu below `sm` with the download entry added. Adding a section means editing that one list.
- **The footer carries no navigation.** It keeps only non-navigation items — language, licence, repository, contact and the privacy policy — and the footer test iterates `sectionLinks`, so any new section is automatically asserted absent from the footer.
- **The roadmap is a first-class section.** The roadmap entry joins the header list, so its page is reachable at every viewport width through the same navigation; the roadmap's own requirement was updated to say exactly that (header navigation, including the collapsed menu) instead of the older plain-reachability wording.
