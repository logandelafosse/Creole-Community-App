const { getSentryExpoConfig } = require('@sentry/react-native/metro');
const { withNativeWind } = require('nativewind/metro');

// Expo's default config, plus an id in each bundle that matches it to its source
// map in Sentry. The parts of Sentry the app never uses are left out.
const config = getSentryExpoConfig(__dirname, {
  injectReleaseForWeb: false,
  includeWebReplay: false,
  includeWebFeedback: false,
  enableSourceContextInDevelopment: false,
  optionsFile: false,
});

module.exports = withNativeWind(config, { input: './global.css' });
