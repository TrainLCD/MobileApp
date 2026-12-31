import type { Mode } from './engine';

const point = { latitude: 35, longitude: 139 };
const query = { op: 'nearestStop' as const, point, stops: [point] };

afterEach(() => {
  jest.restoreAllMocks();
  jest.clearAllMocks();
});

it('only runs Rust in the app even with a legacy preference', () => {
  jest.dontMock('./testMode');
  try {
    const send = jest.fn(() => 0);
    const reference = jest.fn(() => 0);
    jest.doMock('./session', () => ({
      configuredMode: 'compare',
      openGuidanceSession: () => send,
    }));
    jest.isolateModules(() => {
      const { RideGuidance } = require('./engine') as typeof import('./engine');
      expect(new RideGuidance().mode).toBe('rust');
      const ride = new RideGuidance('typescript');
      expect(() => ride.switchTo('compare')).toThrow();
      expect(() => ride.switchTo('typescript')).toThrow();
      expect(ride.query(query, reference)).toBe(0);
      expect(send).toHaveBeenCalledTimes(1);
      expect(reference).not.toHaveBeenCalled();
    });
  } finally {
    jest.doMock('./testMode', () => ({ referenceEnabled: true }));
  }
});

// The Jest transport can explicitly opt into the reference implementation.
it.each<[string | undefined, Mode]>([
  [undefined, 'rust'],
  ['', 'rust'],
  ['rust', 'rust'],
  ['compare', 'compare'],
  ['typescript', 'typescript'],
  ['unknown', 'rust'],
])('selects the initial ride publisher for %p', (configured, expected) => {
  const send = jest.fn(() => 0);
  const reference = jest.fn(() => 0);
  jest.doMock('./session', () => ({
    configuredMode: configured,
    openGuidanceSession: () => send,
  }));
  jest.isolateModules(() => {
    const { RideGuidance } = require('./engine') as typeof import('./engine');
    const ride = new RideGuidance();
    expect(ride.query(query, reference)).toBe(0);
    expect(ride.status).toMatchObject({ mode: expected, failures: 0 });
    expect(send).toHaveBeenCalledTimes(expected === 'typescript' ? 0 : 1);
    expect(reference).toHaveBeenCalledTimes(expected === 'rust' ? 0 : 1);
  });
});

it('keeps Rust when a restart fails', () => {
  jest.doMock('./session', () => ({
    configuredMode: 'rust',
    openGuidanceSession: () => {
      throw new Error('unavailable');
    },
  }));
  jest.spyOn(console, 'warn').mockImplementation(() => {});
  jest.isolateModules(() => {
    const { RideGuidance } = require('./engine') as typeof import('./engine');
    const ride = new RideGuidance();
    ride.send({ op: 'restart' });
    expect(ride.status).toMatchObject({ mode: 'rust', failures: 1 });
  });
});

it('holds a failed query and opens Rust again for the next input', () => {
  const openGuidanceSession = jest.fn((): (() => number) => {
    throw new Error('Missing native module');
  });
  jest.doMock('./session', () => ({
    configuredMode: undefined,
    openGuidanceSession,
  }));
  jest.spyOn(console, 'warn').mockImplementation(() => {});
  jest.isolateModules(() => {
    const { RideGuidance } = require('./engine') as typeof import('./engine');
    const ride = new RideGuidance();
    const reference = jest.fn(() => 0);
    expect(ride.query(query, reference)).toBe('hold');
    expect(openGuidanceSession).toHaveBeenCalledTimes(2);
    openGuidanceSession.mockImplementationOnce(() => () => 0);
    expect(ride.query(query, reference)).toBe(0);
    expect(openGuidanceSession).toHaveBeenCalledTimes(3);
    expect(reference).not.toHaveBeenCalled();
    expect(ride.status).toMatchObject({ mode: 'rust', failures: 1 });
  });
});

it.each(['open', 'query'])(
  'recovers a transient %s error without a mode switch',
  (failure) => {
    const send = jest.fn(() => 0);
    const open = jest.fn(() => send);
    const fail = () => {
      throw new Error('unavailable');
    };
    if (failure === 'open') open.mockImplementationOnce(fail);
    else open.mockReturnValueOnce(jest.fn(fail));
    jest.doMock('./session', () => ({ openGuidanceSession: open }));
    jest.isolateModules(() => {
      const { RideGuidance } = require('./engine') as typeof import('./engine');
      const ride = new RideGuidance('rust');
      const reference = jest.fn(() => -1);
      const listener = jest.fn();
      ride.onModeChange(listener);
      expect(ride.query(query, reference)).toBe(0);
      expect(ride.query(query, reference)).toBe(0);
      expect(open).toHaveBeenCalledTimes(2);
      expect(reference).not.toHaveBeenCalled();
      expect(listener).not.toHaveBeenCalled();
      expect(ride.status).toMatchObject({
        mode: 'rust',
        revision: 0,
        failures: 1,
      });
    });
  }
);
