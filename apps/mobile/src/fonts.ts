import { AtkinsonHyperlegible_400Regular } from '@expo-google-fonts/atkinson-hyperlegible/400Regular';
import { AtkinsonHyperlegible_700Bold } from '@expo-google-fonts/atkinson-hyperlegible/700Bold';
import { BricolageGrotesque_700Bold } from '@expo-google-fonts/bricolage-grotesque/700Bold';
import { fonts } from '@kv/ui';
import { useFonts } from 'expo-font';

// The design's two typefaces (docs/design/README.md), one file per weight, keyed
// by the names the kit's font-* classes use. Both are under the SIL Open Font
// License.
const FILES = {
  [fonts.body]: AtkinsonHyperlegible_400Regular,
  [fonts.bodyBold]: AtkinsonHyperlegible_700Bold,
  [fonts.heading]: BricolageGrotesque_700Bold,
};

/**
 * True once the fonts are ready. A font that fails to load is not fatal: the
 * app goes on with the system font rather than a blank screen.
 */
export function useAppFonts(): boolean {
  const [loaded, error] = useFonts(FILES);
  return loaded || Boolean(error);
}
