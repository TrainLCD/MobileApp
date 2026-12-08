import { acquireBackgroundMotion } from './androidRideMotion';

it('keeps Android background motion enabled until both waveform capture and guidance release it', () => {
  const sensor = { setRideBackgroundEnabled: jest.fn() };
  const stopGuidance = acquireBackgroundMotion(sensor);
  const stopCapture = acquireBackgroundMotion(sensor);
  stopGuidance?.();
  expect(sensor.setRideBackgroundEnabled.mock.calls).toEqual([[true]]);
  stopCapture?.();
  expect(sensor.setRideBackgroundEnabled.mock.calls).toEqual([[true], [false]]);
});
