import { useRouter } from 'expo-router';

import { FeedbackFromSignIn } from '@/feedback/entries';
import { SignIn } from '@/gate/SignIn';
import { getClient, getProviderAdapter } from '@/session';

export default function SigninScreen() {
  const router = useRouter();
  return (
    <SignIn
      client={getClient()}
      adapter={getProviderAdapter()}
      onSignedIn={() => router.replace('/')}
      footer={<FeedbackFromSignIn />}
    />
  );
}
