// The app's entry. Order matters: Fast Refresh on the web needs
// @expo/metro-runtime first, and the light or dark choice must be in place
// before any component file loads, because NativeWind reads the colour scheme
// once as it loads. From inside app/_layout.tsx it would already be too late.
import '@expo/metro-runtime';
import './src/startAppearance';
import 'expo-router/entry';
