import { useAtomValue } from 'jotai';
import { useEffect } from 'react';
import type { Station } from '~/@types/graphql';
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
  travelsInStoredOrder: boolean
): EtaFallbackStop[] => {
  const stops = route?.stops;
  if (!stops) {
    return [];
  }
  const result: EtaFallbackStop[] = [];
  const service = getTimetableService(stops, stations, travelsInStoredOrder);
  for (const [index, s] of stops.entries()) {
    if (
      s.stopsHere !== true ||
      s.stationId == null ||
      s.cumulativeMinutes == null ||
      s.departureCumulativeMinutes == null
    ) {
      continue;
    }
    // The GPS anchor and progress limit both use platform IDs from the app's station list.
    const stationId = service.stationAt(index, true)?.id ?? s.stationId;
    const aliases = service.platformIds[index]?.filter(
      (id) => id !== stationId
    );
    result.push({
      stationId,
      ...(aliases?.length ? { aliases } : {}),
      cumulativeMinutes: s.cumulativeMinutes,
      departureCumulativeMinutes: s.departureCumulativeMinutes,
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
    store.set(
      etaStopsAtom,
      extractStops(route, stations, travelsInStoredOrder)
    );
    return () => {
      store.set(etaStopsAtom, []);
    };
  }, [route, stations, travelsInStoredOrder]);
};
