import { NavigationBar } from 'expo-navigation-bar';
import { StatusBar } from 'expo-status-bar';

/**
 * The phone's own bars, in the app's mode: dark icons on light screens and
 * light icons on dark ones. Android sets them once, as the app opens, from the
 * phone's setting, so without this they stay behind when Settings says otherwise.
 */
export function SystemBars() {
  return (
    <>
      <StatusBar style="auto" />
      <NavigationBar style="auto" />
    </>
  );
}
