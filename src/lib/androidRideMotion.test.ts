import {
  acquireBackgroundMotion,
  acquireBackgroundSensor,
} from './androidRideMotion';

it('keeps Android background motion enabled until both waveform capture and guidance release it', () => {
  const sensor = { setRideBackgroundEnabled: jest.fn() };
  const stopGuidance = acquireBackgroundMotion(sensor);
  const stopCapture = acquireBackgroundMotion(sensor);
  stopGuidance?.();
  expect(sensor.setRideBackgroundEnabled.mock.calls).toEqual([[true]]);
  stopCapture?.();
  expect(sensor.setRideBackgroundEnabled.mock.calls).toEqual([[true], [false]]);
});

it('tracks background locks independently per sensor and ignores duplicate releases', () => {
  const magnetometer = { setRideBackgroundEnabled: jest.fn() };
  const barometer = { setRideBackgroundEnabled: jest.fn() };
  const stopMagGuidance = acquireBackgroundSensor(magnetometer);
  const stopMagCapture = acquireBackgroundSensor(magnetometer);
  const stopBarometer = acquireBackgroundSensor(barometer);

  stopMagGuidance?.();
  stopMagGuidance?.();
  expect(magnetometer.setRideBackgroundEnabled.mock.calls).toEqual([[true]]);

  stopBarometer?.();
  expect(barometer.setRideBackgroundEnabled.mock.calls).toEqual([
    [true],
    [false],
  ]);
  expect(magnetometer.setRideBackgroundEnabled.mock.calls).toEqual([[true]]);

  stopMagCapture?.();
  expect(magnetometer.setRideBackgroundEnabled.mock.calls).toEqual([
    [true],
    [false],
  ]);
});

it('no-ops when the native sensor module is absent or unpatched', () => {
  expect(acquireBackgroundSensor(null)).toBeUndefined();
  expect(acquireBackgroundSensor({})).toBeUndefined();
});
