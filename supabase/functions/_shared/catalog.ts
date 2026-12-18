// Text a function sends (push copy) comes from the app's string catalogs,
// never from the function: the catalog files in packages/catalogs and the
// renderer in packages/localization/src/render.ts, the same ones the app uses.
// English is the source; fr, lou and es text is used only for keys checked.json
// lists.

import checked from '../../../packages/catalogs/checked.json' with { type: 'json' };
import en from '../../../packages/catalogs/en.json' with { type: 'json' };
import es from '../../../packages/catalogs/es.json' with { type: 'json' };
import fr from '../../../packages/catalogs/fr.json' with { type: 'json' };
import lou from '../../../packages/catalogs/lou.json' with { type: 'json' };
import {
  makeRenderMessage,
  type PushParams,
  type PushText,
  type RenderMessage,
} from '../../../packages/localization/src/render.ts';

export type { PushParams, PushText, RenderMessage };

/** A notification's push title and body in `lang`, English when unchecked; null for no push text. */
export const renderMessage: RenderMessage = makeRenderMessage(
  { en, fr, lou, es },
  checked as Readonly<Record<string, readonly string[] | undefined>>,
);
