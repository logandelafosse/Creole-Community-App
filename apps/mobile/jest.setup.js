/* global jest */
// Runs before each mobile test file, after tools/jest/setup.js.
// FlashList measures nothing in Jest; its setup gives every list a size.
require('@shopify/flash-list/jestSetup');
// The web view is native code. article-page.test.tsx has a stand-in that says more.
jest.mock('react-native-webview', () => ({ WebView: () => null }));
