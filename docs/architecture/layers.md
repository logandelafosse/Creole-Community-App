# Layer map

Generated from `layers.json` by `node tools/gen-layers-doc.js`. Do not edit by hand.

A package imports only packages in a lower layer, through `@kv/<name>` or `@kv/<name>/native`.
Leaf packages are imported only by apps.

| Layer | Packages | Notes |
| --- | --- | --- |
| L0 | catalogs, kernel, localization, ui | catalogs: data; imported only by localization. localization: may import catalogs. ui: ui; may import localization |
| L1 | identity |  |
| L2 | actors, media |  |
| L3 | graph, moderation, feedback | feedback: leaf |
| L4 | groups, messaging |  |
| L5 | content |  |
| L6 | feed, events, library | feed: leaf |
| L7 | sources, notifications | sources: leaf. notifications: leaf |
| L8 | apps/* | may import any package |
