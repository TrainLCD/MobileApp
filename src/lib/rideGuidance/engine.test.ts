import type { Mode } from './engine';

const point = { latitude: 35, longitude: 139 };
const query = { op: 'nearestStop' as const, point, stops: [point] };

afterEach(() => {
  jest.restoreAllMocks();
  jest.clearAllMocks();
});

// Metro sets the build option before the engine module is evaluated.
it.each<[string | undefined, Mode]>([
  [undefined, 'rust'],
  ['', 'rust'],
  ['rust', 'rust'],
  ['compare', 'compare'],
  ['typescript', 'typescript'],
  ['unknown', 'typescript'],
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

it('keeps guiding in TypeScript if the default native session cannot open', () => {
  const openGuidanceSession = jest.fn(() => {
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
    expect(ride.query(query, reference)).toBe(0);
    expect(ride.query(query, reference)).toBe(0);
    expect(openGuidanceSession).toHaveBeenCalledTimes(1);
    expect(reference).toHaveBeenCalledTimes(2);
    expect(ride.status).toMatchObject({ mode: 'typescript', failures: 1 });
  });
});
