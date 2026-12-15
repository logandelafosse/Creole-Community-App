import { Redirect } from 'expo-router';

// The gate decides between sign-up and Home once identity exists; for now, Home.
export default function Index() {
  return <Redirect href="/home" />;
}
