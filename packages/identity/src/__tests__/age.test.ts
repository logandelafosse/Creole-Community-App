import { err, ok, type Client } from '@kv/kernel';

import { parseBirthMonth, signalFromRange, submitAgeCheck } from '../index';

describe('store age signal', () => {
  it('says minor only when the whole range is under 18', () => {
    expect(signalFromRange({ lowerBound: 13, upperBound: 15 })).toBe('minor');
    expect(signalFromRange({ lowerBound: null, upperBound: 17 })).toBe('minor');
  });

  it('says adult when the range starts at 18 or more', () => {
    expect(signalFromRange({ lowerBound: 18, upperBound: null })).toBe('adult');
  });

  it('says unknown when the range does not settle it', () => {
    expect(signalFromRange({ lowerBound: null, upperBound: null })).toBe('unknown');
    expect(signalFromRange({ lowerBound: 16, upperBound: 20 })).toBe('unknown');
  });
});

describe('birth month input', () => {
  it('reads a month and a four-digit year', () => {
    expect(parseBirthMonth(' 1990 ', '06')).toEqual({ year: 1990, month: 6 });
  });

  it('refuses a missing or impossible value', () => {
    expect(parseBirthMonth('90', '6')).toBeNull();
    expect(parseBirthMonth('1990', '13')).toBeNull();
    expect(parseBirthMonth('1990', '0')).toBeNull();
    expect(parseBirthMonth('', '')).toBeNull();
  });
});

describe('submitAgeCheck', () => {
  it('sends the date and signal and returns the next state', async () => {
    const rpc = jest.fn(async () => ok('pending_invite'));
    const client = { rpc, view: jest.fn() } as unknown as Client;
    await expect(submitAgeCheck(client, { year: 1990, month: 6 }, 'unknown')).resolves.toEqual(
      ok('pending_invite'),
    );
    expect(rpc).toHaveBeenCalledWith('submit_age_check', {
      birth_year: 1990,
      birth_month: 6,
      store_signal: 'unknown',
    });
  });

  it('passes on a refusal', async () => {
    const rpc = jest.fn(async () => err('invalid_transition'));
    const client = { rpc, view: jest.fn() } as unknown as Client;
    await expect(submitAgeCheck(client, { year: 1990, month: 6 }, 'adult')).resolves.toEqual(
      err('invalid_transition'),
    );
  });
});
