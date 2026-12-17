// node_modules that ship untranspiled JSX/ESM and must go through Babel in Jest.
// Extends jest-expo's default list.
const transpile = [
  '(jest-)?react-native',
  '@react-native(-community)?',
  'expo(nent)?',
  '@expo(nent)?/.*',
  '@expo-google-fonts/.*',
  'react-navigation',
  '@react-navigation/.*',
  '@sentry/react-native',
  'native-base',
  'react-native-svg',
  '@rn-primitives/.*',
  'nativewind',
  'react-native-css-interop',
  'standard-navigation',
  '@shopify/flash-list',
];

module.exports = [`node_modules/(?!(${transpile.join('|')}))`];
