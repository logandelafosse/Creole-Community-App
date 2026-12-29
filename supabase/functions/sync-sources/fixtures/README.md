# sync-sources fixtures

**Synthetic**: written by hand, not recorded from the Jou Jòrdi feed, which could not be checked [verify]. Replace them with recorded samples (headlines swapped for placeholders) once decision K74 confirms the feed. Only the category values (section names) are Jou Jòrdi's data; all other text is a placeholder.

`export.json` is a **synthetic** Nouzòt export (K78) in the format `importer.ts` defines, which is our own: Nouzòt's real export could not be checked [verify]. All text is a placeholder. Replace it with a recorded sample (titles and names swapped for placeholders) once Nouzòt shares one.

`events.ics` is synthetic too: an iCalendar feed in the shape K86 assumes for Jou Jòrdi's events [verify], with English placeholder text only.

`squarespace-kr.xml` and `squarespace-en.xml` are synthetic: the two language feeds of one Jou Jòrdi section, in the structure their Squarespace site sends (the whole article in `description`, no category, a guid that isn't a link, the same last path part in both links). Only the site address and section path are theirs; all text is an English placeholder.
