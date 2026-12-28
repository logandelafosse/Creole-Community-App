/**
 * Runs before every test file in every project.
 * - Network guard: fetch, XMLHttpRequest, and WebSocket throw unless a test mocks them.
 * - Supabase environment variables are cleared so no test can reach a real project.
 */
process.env.TZ = 'America/Chicago';

for (const key of Object.keys(process.env)) {
  if (key.startsWith('EXPO_PUBLIC_SUPABASE_')) delete process.env[key];
}

class NetworkCallInTest extends Error {
  constructor(api) {
    super(
      `Network call through ${api} in a test. Unit tests must not reach the network: ` +
        `mock it (for example jest.spyOn(global, '${api}')) or use a fake client.`,
    );
    this.name = 'NetworkCallInTest';
  }
}

function guardFunction(api) {
  const guarded = () => {
    throw new NetworkCallInTest(api);
  };
  guarded.isNetworkGuard = true;
  return guarded;
}

function guardClass(api) {
  const Guarded = class {
    constructor() {
      throw new NetworkCallInTest(api);
    }
  };
  Guarded.isNetworkGuard = true;
  return Guarded;
}

global.fetch = guardFunction('fetch');
global.XMLHttpRequest = guardClass('XMLHttpRequest');
global.WebSocket = guardClass('WebSocket');

// jest-expo's native module mocks make expo's isRunningInExpoGo() say yes.
// Tests run as a development build unless a test says otherwise
// (jest.mocked(isRunningInExpoGo).mockReturnValue(true)).
if (typeof jest !== 'undefined') {
  jest.mock('expo', () => ({
    ...jest.requireActual('expo'),
    isRunningInExpoGo: jest.fn(() => false),
  }));
}

// Jest stops a test after 5 s. A busy machine with an empty cache can need that long
// for a test with nothing wrong in it: it broke main three times on Dec 18, 2026, and
// the slowest tests still take 4 to 5 s there. The limit is for a test that hangs.
jest.setTimeout(30_000);
