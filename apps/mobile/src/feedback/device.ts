// The phone's system version for feedback (PRD 3.9), from expo-device. Not its
// model: feedback is public, and among a few testers the model says whose phone
// it is. Never Constants.deviceName either: that is the name the owner gave the
// phone, and it can hold a person's name. The web build has device.web.ts.
import * as Device from 'expo-device';
import { Platform } from 'react-native';

export function phoneDetails(): { browser: null; os: string } | null {
  const version = Device.osVersion;
  // On Android osName can be a build fingerprint, so the system is named here.
  const system = Platform.OS === 'ios' ? 'iOS' : 'Android';
  return version ? { browser: null, os: `${system} ${version}` } : null;
}
