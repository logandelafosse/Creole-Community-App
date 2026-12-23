import { term } from '@kv/localization';
import { LanguageSwitch } from '@kv/localization/native';
import { Button } from '@kv/ui/native';
import { router } from 'expo-router';

import { Placeholder } from '@/components/Placeholder';
import { appGate } from '@/gate/appGate';

// The first screen: the language applies at once, and Continue keeps it.
export default function LanguageScreen() {
  return (
    <Placeholder hero title={term('screens.gate.language.title')}>
      <LanguageSwitch />
      <Button
        label={term('screens.gate.language.continue')}
        onPress={() => {
          appGate.chooseLanguage();
          router.replace('/');
        }}
      />
    </Placeholder>
  );
}
