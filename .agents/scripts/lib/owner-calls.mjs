// Presses on GitHub that are the owner's alone (docs/agents/hosted-jobs.md): approving a run on the
// live project, and changing an environment's rules or secrets. Agents use the owner's GitHub
// account, so GitHub can't tell the two apart; hook-guard-paths.mjs refuses the plain commands.
import { simpleCommands } from './shell.mjs';

const OWNER_ROUTES =
  /\/(pending_deployments|deployment_protection_rule|environments|secrets)(\/|\?|$)/;
const SENDS =
  /^(-f|-F|-d|-T|--(raw-)?field|--input|--data(-[a-z]+)?|--json|--form|--upload-file)(=|$)/;

function writes(words) {
  return words.some((word, i) => {
    const method = /^(?:-X|--method=|--request=)(\w+)$/.exec(word)?.[1];
    if (method) return method.toUpperCase() !== 'GET';
    if (['-X', '--method', '--request'].includes(word)) {
      return (words[i + 1] ?? '').toUpperCase() !== 'GET';
    }
    return SENDS.test(word) && !words.some((w) => /^(-X=?)?GET$/i.test(w));
  });
}

/** Whether a shell command plainly does one of these. */
export function ownerCall(command) {
  return (simpleCommands(command) ?? []).some(({ words }) => {
    const text = words.map((w) => w.text);
    const at = text.findIndex((w) => /^(.*\/)?(gh|curl)$/.test(w));
    if (at === -1) return false;
    const args = text.slice(at + 1);
    if (/gh$/.test(text[at]) && args[0] === 'secret') return ['set', 'delete'].includes(args[1]);
    return args.some((w) => OWNER_ROUTES.test(w)) && writes(args);
  });
}
