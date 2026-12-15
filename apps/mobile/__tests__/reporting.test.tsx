import * as kernel from '@kv/kernel';
import { Slot } from 'expo-router';
import { renderRouter, screen } from 'expo-router/testing-library';

import { ErrorBoundary } from '../app/_layout';
import { startReporting } from '../src/reporting';

jest.mock('@kv/kernel', () => ({ ...jest.requireActual('@kv/kernel'), report: jest.fn() }));

describe('app reporting', () => {
  test('is off in local development and in Jest', () => {
    startReporting(true);
    expect(kernel.isReportingEnabled()).toBe(false);
    startReporting(false);
    expect(kernel.isReportingEnabled()).toBe(false);
  });

  test('the root error boundary reports the route pattern, never the URL', async () => {
    const spy = jest.mocked(kernel.report);
    jest.spyOn(console, 'error').mockImplementation(() => {});
    function Boom(): never {
      throw new Error('render failed');
    }
    await renderRouter(
      { _layout: { default: () => <Slot />, ErrorBoundary }, 'post/[id]': Boom },
      { initialUrl: '/post/abc123' },
    );
    expect(screen.getByRole('alert')).toBeTruthy();
    expect(spy).toHaveBeenCalledWith(expect.any(Error), {
      route: '/post/[id]',
      module: 'app',
      code: 'render_error',
    });
  });
});
