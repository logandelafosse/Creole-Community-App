import { Stack } from 'expo-router';

// Sign-up steps. The gate logic (which step comes next) arrives with identity.
export default function GateLayout() {
  return <Stack screenOptions={{ headerShown: false }} />;
}
