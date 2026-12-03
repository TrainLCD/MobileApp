import { useAtomValue } from 'jotai';
import { useEffect } from 'react';
import { type Station, StopCondition } from '~/@types/graphql';
import type { RouteStop } from '~/lib/imuShadow';
import { isEtaAssistEnabled } from '~/lib/remoteConfig';
import { store } from '~/store';
import { etaStopsAtom } from '~/store/atoms/etaFallback';
import { stationsAtom } from '~/store/atoms/station';
import type { EtaFallbackStop, EtaPlatformTime } from '~/utils/etaFallback';
import { getTimetableService } from '~/utils/isPass';
import { memoizeLastCalls } from '~/utils/memoizeLastCalls';
import { uniqueVisitIndex } from '~/utils/stationVisits';
import { useEstimateArrivalTimesRoute } from './useEstimateArrivalTimesRoute';

/**
 * route.stops(絶対累積分・全stops)から、停車駅かつ累積分が揃っているものだけを
 * 進行方向順のまま estimateEtaPhase 用の配列へ変換する。
 */
const extractStops = (
  stops: readonly RouteStop[],
  stations: Station[],
  service: ReturnType<typeof getTimetableService>,
  holiday: boolean,
  retainedVisit?: number[]
): EtaFallbackStop[] => {
  const result: EtaFallbackStop[] = [];
  const timings = service.timings(holiday, retainedVisit);
  for (const visit of service.visits) {
    const visitHoliday = visit === retainedVisit ? !holiday : holiday;
    const scheduled = visit.filter(
      (i) =>
        stops[i].stopsHere &&
        stops[i].stationId != null &&
        service.servesStop(stops[i], i, visitHoliday)
    );
    if (!scheduled.length) continue;
    const platformIndex =
      scheduled.find((i) => service.platformRowAt(i, visitHoliday) != null) ??
      scheduled[0];
    const routeIndex = service.platformRowAt(platformIndex, visitHoliday);
    const platformId = routeIndex == null ? undefined : stations[routeIndex].id;
    const stationId = platformId ?? stops[platformIndex].stationId;
    const { cumulativeMinutes, departureCumulativeMinutes } =
      timings[platformIndex];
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
    // A connected route includes the transfer walk between the two arrivals.
    // The clock starts at the platform actually observed by GPS.
    const platforms: EtaPlatformTime[] = [];
    const firstArrival = scheduled
      .map((i) => stops[i].cumulativeMinutes)
      .find((time) => time != null);
    if (
      firstArrival != null &&
      scheduled.some(
        (i) => (stops[i].cumulativeMinutes ?? firstArrival) > firstArrival
      )
    ) {
      for (const i of scheduled) {
        const row = stops[i];
        if (row.stationId == null || row.cumulativeMinutes == null) continue;
        const mapped = service.platformRowAt(i, visitHoliday);
        const aliases = service
          .servedIdsAt(i, visitHoliday)
          .filter(
            (id) =>
              id !== row.stationId &&
              !scheduled.some((j) => stops[j].stationId === id)
          );
        const id =
          mapped == null
            ? row.stationId
            : (stations[mapped].id ?? row.stationId);
        const platformAliases = new Set([row.stationId, ...aliases]);
        platformAliases.delete(id);
        platforms.push({
          stationId: id,
          aliases: [...platformAliases],
          routeIndex: mapped,
          cumulativeMinutes:
            cumulativeMinutes + (row.cumulativeMinutes - firstArrival),
          departureCumulativeMinutes:
            cumulativeMinutes +
            ((row.departureCumulativeMinutes ?? row.cumulativeMinutes) -
              firstArrival),
        });
      }
    }
    ids.delete(stationId);
    result.push({
      stationId,
      ...(platformId != null ? { routeIndex } : {}),
      ...(ids.size ? { aliases: [...ids] } : {}),
      ...(platforms.length > 1 ? { platforms } : {}),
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
    const stops = route?.stops ?? [];
    const service = getTimetableService(stops, stations, travelsInStoredOrder);
    const weekday = extractStops(stops, stations, service, false);
    const variesByDay = stations.some(
      ({ stopCondition }) =>
        stopCondition === StopCondition.Weekday ||
        stopCondition === StopCondition.Holiday
    );
    if (variesByDay) {
      const holidayStops = extractStops(stops, stations, service, true);
      // A train can still be at yesterday's stop when today's service skips it.
      // Restore only that observed visit, including its dwell, on today's clock.
      const fromPreviousDay = memoizeLastCalls(
        (holiday: boolean, stationId: number) => {
          const index = uniqueVisitIndex(
            service.visits,
            (visit) =>
              visit.some(
                (i) =>
                  stops[i].stopsHere &&
                  service.servesStop(stops[i], i, !holiday)
              ) &&
              visit.some(
                (i) =>
                  service.platformIds[i]?.includes(stationId) ??
                  stops[i].stationId === stationId
              )
          );
          if (index < 0) return [];
          return extractStops(
            stops,
            stations,
            service,
            holiday,
            service.visits[index]
          );
        }
      );
      store.set(etaStopsAtom, {
        weekday,
        holiday: holidayStops,
        fromPreviousDay,
      });
    } else {
      store.set(etaStopsAtom, weekday);
    }
    return () => {
      store.set(etaStopsAtom, []);
    };
  }, [route, stations, travelsInStoredOrder]);
};
