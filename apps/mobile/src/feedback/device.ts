// The phone's model and system version for feedback (PRD 3.9), from
// expo-device. Never Constants.deviceName: that is the name the owner gave the
// phone, and it can hold a person's name. The web build has device.web.ts.
import * as Device from 'expo-device';
import { Platform } from 'react-native';

export function phoneDetails(): { model: string; os: string } | null {
  const model = Device.modelName ?? Device.manufacturer;
  const version = Device.osVersion;
  // On Android osName can be a build fingerprint, so the system is named here.
  const system = Platform.OS === 'ios' ? 'iOS' : 'Android';
  return model && version ? { model, os: `${system} ${version}` } : null;
}
