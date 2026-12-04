import type { Line, Station, TrainType } from '~/@types/graphql';
import { isBusLine } from './line';

export const getInitialLineTrainType = (
  line: Line,
  boardingStation: Station | null | undefined,
  trainTypes: TrainType[]
) => {
  const designatedId = boardingStation?.trainType?.id ?? null;
  return (
    trainTypes.find((type) => type.id === designatedId) ??
    (isBusLine(line) ? (trainTypes[0] ?? null) : null)
  );
};
