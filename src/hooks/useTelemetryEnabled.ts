import { useAtomValue } from 'jotai';
import { telemetryEnabledAtom } from '~/store/atoms/telemetry';

export const useTelemetryEnabled = (): boolean =>
  useAtomValue(telemetryEnabledAtom);
