// Light or dark, chosen in Settings: applied to the whole app, remembered on
// the device, and in place before any component loads.
import fs from 'node:fs';
import path from 'node:path';

type Module = typeof import('@/appearance');

const mockSaved = new Map<string, string>();
const mockStore = {
  getItem: jest.fn((k: string) => mockSaved.get(k) ?? null),
  setItem: jest.fn((k: string, v: string) => void mockSaved.set(k, v)),
};
const mockPhone = {
  getColorScheme: jest.fn(() => 'light'),
  setColorScheme: jest.fn(),
  addChangeListener: jest.fn(),
};
let mockOS = 'android';

jest.mock('expo-secure-store', () => mockStore);
jest.mock('react-native', () => ({
  Appearance: mockPhone,
  Platform: {
    get OS() {
      return mockOS;
    },
  },
}));

/** The app opened anew: module state is gone, what was saved stays. */
function open(): Module {
  let mod!: Module;
  jest.isolateModules(() => {
    mod = require('@/appearance');
  });
  mod.startAppearance();
  return mod;
}

beforeEach(() => {
  mockOS = 'android';
  mockSaved.clear();
  jest.clearAllMocks();
  mockPhone.getColorScheme.mockReturnValue('light');
});

describe('on a phone', () => {
  test('with nothing chosen it leaves the app following the phone', () => {
    open();
    expect(mockPhone.setColorScheme).not.toHaveBeenCalled();
  });

  test('a choice applies at once and again the next time the app opens', () => {
    open().setAppearance('dark');
    expect(mockPhone.setColorScheme.mock.calls).toEqual([['dark']]);
    open();
    expect(mockPhone.setColorScheme.mock.calls).toEqual([['dark'], ['dark']]);
  });

  test('Match my phone hands the choice back to the phone, for good', () => {
    const app = open();
    app.setAppearance('light');
    app.setAppearance('system');
    expect(mockPhone.setColorScheme).toHaveBeenLastCalledWith('auto');
    mockPhone.setColorScheme.mockClear();
    open();
    expect(mockPhone.setColorScheme).not.toHaveBeenCalled();
  });

  test('storage that fails: the choice still applies, and the app still opens', () => {
    mockStore.setItem.mockImplementationOnce(() => {
      throw new Error('keystore');
    });
    open().setAppearance('dark');
    expect(mockPhone.setColorScheme).toHaveBeenLastCalledWith('dark');
    mockStore.getItem.mockImplementationOnce(() => {
      throw new Error('keystore');
    });
    expect(open).not.toThrow();
  });

  test('a saved value it does not know counts as nothing chosen', () => {
    mockSaved.set('kv.appearance', 'sepia');
    open();
    expect(mockPhone.setColorScheme).not.toHaveBeenCalled();
  });
});

describe('on the web', () => {
  const g = globalThis as Record<string, unknown>;
  const classes = new Set<string>();
  const style: { colorScheme?: string } = {};
  const shown = () => [classes.has('dark') ? 'dark' : 'light', style.colorScheme];

  beforeEach(() => {
    mockOS = 'web';
    classes.clear();
    g.localStorage = mockStore;
    g.document = {
      documentElement: {
        style,
        classList: {
          toggle: (c: string, on: boolean) => void (on ? classes.add(c) : classes.delete(c)),
        },
      },
    };
  });
  afterEach(() => {
    delete g.localStorage;
    delete g.document;
  });

  test('it follows the browser until something is chosen, then holds the choice', () => {
    mockPhone.getColorScheme.mockReturnValue('dark');
    const app = open();
    expect(shown()).toEqual(['dark', 'dark']);
    const browserChanged = mockPhone.addChangeListener.mock.calls[0][0] as () => void;
    mockPhone.getColorScheme.mockReturnValue('light');
    browserChanged();
    expect(shown()).toEqual(['light', 'light']);

    app.setAppearance('dark');
    browserChanged();
    expect(shown()).toEqual(['dark', 'dark']);
    open();
    expect(shown()).toEqual(['dark', 'dark']);
  });
});

// NativeWind reads the scheme once, as it loads. Loaded first, it would draw
// the first screen in the phone's mode, then switch.
describe('the app entry', () => {
  test('applies the choice before the router loads any screen', () => {
    const source = fs.readFileSync(path.join(__dirname, '..', 'index.ts'), 'utf8');
    const imports = [...source.matchAll(/^import '([^']+)';/gm)].map((m) => m[1]);
    expect(imports).toEqual(['@expo/metro-runtime', './src/startAppearance', 'expo-router/entry']);
    const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8'));
    expect(pkg.main).toBe('index.ts');
  });

  test('and does so without loading NativeWind', () => {
    const loaded = () => {
      throw new Error('NativeWind loaded before the choice was applied');
    };
    jest.isolateModules(() => {
      jest.doMock('nativewind', loaded);
      jest.doMock('react-native-css-interop', loaded);
      mockSaved.set('kv.appearance', 'dark');
      require('@/startAppearance');
    });
    expect(mockPhone.setColorScheme).toHaveBeenCalledWith('dark');
  });
});
