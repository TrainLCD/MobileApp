import { createStore } from 'jotai';
import type { Station } from '~/@types/graphql';
import stationState, {
  approachingAtom,
  arrivedAtom,
  guidanceFor,
  stationsAtom,
} from './station';

describe('stationState (互換ファサード)', () => {
  it('ファサードへの書き込みがフィールドatomへ分配される', () => {
    const store = createStore();
    const stations = [{ id: 1, name: 'テスト駅' }] as Station[];
    store.set(stationState, {
      ...store.get(stationState),
      arrived: true,
      approaching: false,
      stations,
    });
    expect(store.get(arrivedAtom)).toBe(true);
    expect(store.get(approachingAtom)).toBe(false);
    expect(store.get(stationsAtom)).toBe(stations);
  });

  it('関数形式の更新でもフィールドatomへ分配される', () => {
    const store = createStore();
    store.set(stationState, (prev) => ({ ...prev, approaching: true }));
    expect(store.get(approachingAtom)).toBe(true);
    expect(store.get(stationState).approaching).toBe(true);
  });

  it('stationsAtomは無関係なフィールドの変更では購読者に通知しない', () => {
    const store = createStore();
    const listener = jest.fn();
    const unsub = store.sub(stationsAtom, listener);

    // stationsはそのままarrivedだけ変更
    store.set(stationState, {
      ...store.get(stationState),
      arrived: !store.get(stationState).arrived,
    });
    expect(listener).not.toHaveBeenCalled();

    // stationsの差し替えは通知される
    store.set(stationState, {
      ...store.get(stationState),
      stations: [{ id: 2, name: '新しい駅' }] as Station[],
    });
    expect(listener).toHaveBeenCalledTimes(1);

    unsub();
  });

  it('無関係なフィールドの変更では購読者に通知しない', () => {
    const store = createStore();
    const listener = jest.fn();
    const unsub = store.sub(arrivedAtom, listener);

    // arrivedはそのままapproachingだけ変更
    store.set(stationState, {
      ...store.get(stationState),
      approaching: true,
    });
    expect(listener).not.toHaveBeenCalled();

    // arrivedの変更は通知される
    store.set(stationState, {
      ...store.get(stationState),
      arrived: !store.get(stationState).arrived,
    });
    expect(listener).toHaveBeenCalledTimes(1);

    unsub();
  });
});

it('rejects a queued event after ending a ride, even on the same service', () => {
  const store = createStore();
  const a = { id: 10 } as Station;
  const b = { id: 20 } as Station;
  const stations = [a, b];
  const begin = () =>
    store.set(stationState, (prev) => ({
      ...prev,
      stations,
      station: a,
      selectedDirection: 'INBOUND',
      selectedBound: b,
    }));
  begin();
  const engine = guidanceFor(store.get);
  const { epoch } = engine.status;
  store.set(stationState, (prev) => ({
    ...prev,
    selectedBound: null,
    selectedDirection: null,
  }));
  begin();
  const next = guidanceFor(store.get);
  const result = next.send(
    {
      op: 'manual',
      observedAt: 1000,
      position: { id: 20, index: 1 },
      arrived: true,
    },
    1000,
    epoch
  );
  expect(result.reason).toBe('stale');
  expect(result.state.position).toEqual({ id: 10, index: 0 });
  expect(result.state.visit).toBeNull();
});
