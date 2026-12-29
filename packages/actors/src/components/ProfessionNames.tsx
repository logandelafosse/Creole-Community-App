import { term } from '@kv/localization';
import { ShownText } from '@kv/localization/native';
import { Fragment } from 'react';

import type { Profession } from '../professions';

/** The names of a few professions, one after the other. Goes inside a kit Text. */
export function ProfessionNames({ codes }: { codes: readonly Profession[] }) {
  return codes.map((code, i) => (
    <Fragment key={code}>
      {i > 0 ? ', ' : null}
      <ShownText value={term(`profile.professions.${code}`)} />
    </Fragment>
  ));
}
