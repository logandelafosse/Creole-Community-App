// Expo's default Metro config detects npm workspaces and watches the repo root.
const { getDefaultConfig } = require('expo/metro-config');

module.exports = getDefaultConfig(__dirname);
