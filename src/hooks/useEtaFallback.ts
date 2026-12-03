import { useAtomValue } from 'jotai';
import { useEffect } from 'react';
import { type Station, StopCondition } from '~/@types/graphql';
import { isEtaAssistEnabled } from '~/lib/remoteConfig';
import { store } from '~/store';
import { etaStopsAtom } from '~/store/atoms/etaFallback';
import { stationsAtom } from '~/store/atoms/station';
import type { EtaFallbackStop } from '~/utils/etaFallback';
import { getTimetableService } from '~/utils/isPass';
import { useEstimateArrivalTimesRoute } from './useEstimateArrivalTimesRoute';

/**
 * route.stops(絶対累積分・全stops)から、停車駅かつ累積分が揃っているものだけを
 * 進行方向順のまま estimateEtaPhase 用の配列へ変換する。
 */
const extractStops = (
  route: ReturnType<typeof useEstimateArrivalTimesRoute>['route'],
  stations: Station[],
  travelsInStoredOrder: boolean,
  holiday: boolean
): EtaFallbackStop[] => {
  const stops = route?.stops;
  if (!stops) {
    return [];
  }
  const result: EtaFallbackStop[] = [];
  const service = getTimetableService(stops, stations, travelsInStoredOrder);
  for (const visit of service.visits) {
    const scheduled = visit.filter(
      (i) =>
        stops[i].stopsHere &&
        stops[i].stationId != null &&
        service.servesStop(stops[i], i, holiday)
    );
    if (!scheduled.length) continue;
    const platformIndex =
      scheduled.find((i) => service.platformRowAt(i, holiday) != null) ??
      scheduled[0];
    const routeIndex = service.platformRowAt(platformIndex, holiday);
    const platformId = routeIndex == null ? undefined : stations[routeIndex].id;
    const stationId = platformId ?? stops[platformIndex].stationId;
    const rows = visit.map((i) => stops[i]);
    const cumulativeMinutes = rows.find(
      (s) => s.cumulativeMinutes != null
    )?.cumulativeMinutes;
    const departureCumulativeMinutes = rows
      .slice()
      .reverse()
      .find(
        (s) => s.departureCumulativeMinutes != null
      )?.departureCumulativeMinutes;
    if (
      stationId == null ||
      cumulativeMinutes == null ||
      departureCumulativeMinutes == null
    )
      continue;
    // The clock has one arrival/departure per physical visit. Either line's
    // platform ID can be recorded by the GPS anchor at the interchange.
    const ids = new Set(
      visit.flatMap((i) => service.platformIds[i] ?? stops[i].stationId ?? [])
    );
    ids.delete(stationId);
    result.push({
      stationId,
      ...(platformId != null ? { routeIndex } : {}),
      ...(ids.size ? { aliases: [...ids] } : {}),
      cumulativeMinutes,
      departureCumulativeMinutes,
    });
  }
  return result;
};

/**
 * ETA(サーバー計算の到着予測)ルートを取得し、推定フェーズの入力となる停車駅リストを
 * etaStopsAtom へ公開するフック。
 *
 * 位置・到着・接近の状態は**駆動しない**(GPS = useRefreshStation を唯一の権威に保つ)。
 * かつて ETA が状態を独占駆動する R2 フォールバックを備えていたが、GPSが凍結する地下では
 * ETA時刻がそのまま位置を進め、駅に到着後も現在地が勝手に動く重大なデグレを招いたため撤去した。
 * その後、到着しきい値を緩和する R1 も実走で到着判定を悪化させたため廃止したので、
 * 現在の ETA の役割は「明らかに行き過ぎた測位を棄却する」ことだけに限定されている:
 * - setLocation(store/atoms/location.ts) が getEtaPhaseNow で仮想時計フェーズをオンデマンド
 *   計算し、ETAが許す進行量を超えた測位を受理しない(#6939)。到着・接近・現在地の判定は
 *   常にGPSが行い、ETAがこれらを広げたり進めたりすることはない。
 * - 以前は本フックが1秒間隔の常駐タイマーでフェーズを計算しatomへ公開していたが、
 *   参照頻度の低い値のために毎秒JSスレッドを起こすのは電池・発熱面で無駄なため、
 *   タイマーを廃してオンデマンド計算(utils/etaPhaseNow.ts)へ移行した。
 */
export const useEtaFallback = (): void => {
  // 機能が無効な間はETAルートのGraphQL取得自体を止める(LineBoard表示側が
  // 取得しないテーマでも、無効時に不要なフェッチを走らせない)。
  const stations = useAtomValue(stationsAtom);
  const { route, travelsInStoredOrder } = useEstimateArrivalTimesRoute({
    skip: !isEtaAssistEnabled(),
  });

  useEffect(() => {
    const weekday = extractStops(route, stations, travelsInStoredOrder, false);
    const variesByDay = stations.some(
      ({ stopCondition }) =>
        stopCondition === StopCondition.Weekday ||
        stopCondition === StopCondition.Holiday
    );
    store.set(
      etaStopsAtom,
      variesByDay
        ? {
            weekday,
            holiday: extractStops(route, stations, travelsInStoredOrder, true),
          }
        : weekday
    );
    return () => {
      store.set(etaStopsAtom, []);
    };
  }, [route, stations, travelsInStoredOrder]);
};
