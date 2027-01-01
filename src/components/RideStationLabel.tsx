import { useCallback, useId, useMemo, useState } from 'react';
import {
  type LayoutChangeEvent,
  Platform,
  StyleSheet,
  View,
} from 'react-native';
import Svg, { Defs, FeGaussianBlur, Filter, Path } from 'react-native-svg';
import { DARK_APP_COLORS, LIGHT_APP_COLORS } from '~/constants/colorScheme';
import { ROUND_SHAPES } from '~/constants/numbering';
import {
  getRideRouteRegion,
  type RideRouteRegion,
  type RideRouteStation,
  type RideRoutes,
} from '~/utils/rideRoutes';
import Typography from './Typography';

// 年間の経路でも、端の駅が多いときに地図を埋めないようにする。
const MAX_STATION_LABELS = 30;
const FONT_SIZE = 13;
const NUMBERED_HEIGHT = 28;
const TIP_HEIGHT = 6;
const LABEL_HEIGHT = NUMBERED_HEIGHT + TIP_HEIGHT;
const TIP_HALF_WIDTH = 6;
const PADDING = 4; // 画像化するときに影を切らないための余白
const BORDER = 1.5;

const styles = StyleSheet.create({
  label: {
    alignSelf: 'flex-start',
    padding: PADDING,
    paddingBottom: PADDING + TIP_HEIGHT,
  },
  pill: { flexDirection: 'row', alignItems: 'center', paddingRight: 10 },
  name: {
    fontSize: FONT_SIZE,
    fontWeight: 'bold',
    lineHeight: 18,
    includeFontPadding: false,
  },
  badge: {
    backgroundColor: '#fff',
    borderWidth: 2,
    justifyContent: 'center',
    alignItems: 'center',
  },
  round: { width: 22, height: 22, borderRadius: 11, marginRight: 4 },
  square: { width: 20, height: 20, borderRadius: 3, marginRight: 5 },
  glyph: { fontWeight: 'bold', includeFontPadding: false, textAlign: 'center' },
  // 路線記号の上端が欠けないように行高を確保する。
  symbol: { fontSize: 6.5, lineHeight: 10 },
  number: { lineHeight: 8 },
});

export type StationLabel = {
  station: RideRouteStation;
  shift: number;
  cardSpace?: { left: number; right: number };
};

// 近接判定とカードの余白は全角の駅名で幅を見積もる。先端の位置には必ず実測幅を使う。
const estimatedWidth = (station: RideRouteStation) =>
  (station.name?.length ?? 0) * FONT_SIZE + (station.stationNumber ? 42 : 20);

export const useRideMapLayout = (routes: RideRoutes, isCard: boolean) => {
  const [size, setSize] = useState({ width: 0, height: 0 });
  const handleLayout = useCallback((event: LayoutChangeEvent) => {
    const { width, height } = event.nativeEvent.layout;
    setSize((previous) =>
      previous.width === width && previous.height === height
        ? previous
        : { width, height }
    );
  }, []);
  const terminals = useMemo(
    () =>
      routes.stations
        .filter((s) => s.isTerminal && s.name != null)
        .slice(0, MAX_STATION_LABELS),
    [routes.stations]
  );
  const initialRegion = useMemo(() => {
    if (!routes.bounds) return undefined;
    const region = getRideRouteRegion(routes.bounds);
    if (!isCard || !size.height || !size.width) return region;

    // カードは動かせないため、中心から各駅までの距離に吹き出しの余白を加えて収める。
    // 全画面と同じ範囲で収まる短い経路は、そのままの倍率で表示する。
    const halfHeight = size.height / 2 - LABEL_HEIGHT - PADDING;
    for (const station of terminals) {
      const dy = station.latitude - region.latitude;
      const dx = station.longitude - region.longitude;
      region.latitudeDelta = Math.max(
        region.latitudeDelta,
        (dy * size.height) / Math.max(1, halfHeight)
      );
      const halfWidth = size.width / 2 - estimatedWidth(station) / 2 - PADDING;
      if (halfWidth > 0) {
        region.longitudeDelta = Math.max(
          region.longitudeDelta,
          (Math.abs(dx) * size.width) / halfWidth
        );
      }
    }
    return region;
  }, [isCard, routes.bounds, size, terminals]);
  return { size, handleLayout, terminals, initialRegion };
};

export const useRideStationLabels = (
  terminals: RideRouteStation[],
  latitudeDelta: number,
  size: { width: number; height: number },
  cardRegion?: RideRouteRegion
) => {
  return useMemo(
    () =>
      terminals.map((station, index) => {
        const scale = latitudeDelta > 0 ? size.height / latitudeDelta : 0;
        let shift = 0;
        if (scale > 0) {
          const longitudeScale =
            scale * Math.cos((station.latitude * Math.PI) / 180);
          for (const [i, other] of terminals.entries()) {
            if (
              i === index ||
              Math.abs(station.latitude - other.latitude) * scale >=
                LABEL_HEIGHT
            )
              continue;
            const dx = (station.longitude - other.longitude) * longitudeScale;
            const overlap =
              (estimatedWidth(station) + estimatedWidth(other)) / 2 -
              Math.abs(dx);
            if (overlap > 0 && overlap / 2 > Math.abs(shift)) {
              shift = Math.sign(dx || index - i) * Math.ceil(overlap / 2);
            }
          }
        }
        if (!cardRegion || !size.width) return { station, shift };
        // 縦方向に合わせて地図が縮むと、駅は中央に寄る。左右とも狭い方の余白で制限する。
        const dx =
          ((station.longitude - cardRegion.longitude) * size.width) /
          cardRegion.longitudeDelta;
        return {
          station,
          shift,
          cardSpace: {
            left: size.width / 2 + Math.min(0, dx),
            right: size.width / 2 - Math.max(0, dx),
          },
        };
      }),
    [terminals, latitudeDelta, size, cardRegion]
  );
};

export const useRideStationLabel = (
  { station, shift, cardSpace }: StationLabel,
  isDark: boolean
) => {
  const shadow = useId();
  const [width, setWidth] = useState(0);
  const colors = isDark ? DARK_APP_COLORS : LIGHT_APP_COLORS;
  const color = station.lineColor ?? '#888888';
  const symbol = station.lineSymbol?.trim();
  const raw = station.stationNumber?.trim();
  const number =
    symbol && raw?.startsWith(symbol)
      ? raw.slice(symbol.length).replace(/^-/, '')
      : raw;
  const round = ROUND_SHAPES.has(station.lineSymbolShape ?? '');
  // 中央揃えなので上下の余白を同量増やすと、路線記号は動かず数字だけが下がる。
  // Android は画面密度による丸めで上下の文字が接しないようにし、数字と枠の間にも余白を残す。
  const symbolMargin =
    Platform.OS === 'ios' ? 0 : Platform.OS === 'android' ? -0.5 : -2;
  const height = number ? NUMBERED_HEIGHT : 24;
  const radius = height / 2;
  const totalHeight = height + TIP_HEIGHT + 2 * PADDING;
  // 丸みのある両端に先端の付け根が掛からない範囲で、ピルだけを左右に逃がす。
  const maxShift = Math.max(0, width / 2 - radius - TIP_HALF_WIDTH);
  const halfWidth = width / 2 + PADDING;
  // 実測幅が見積もりを超えたときは、近くに駅がなくてもカードの内側へ寄せる。
  const cardShift = cardSpace
    ? Math.max(
        halfWidth - cardSpace.left,
        Math.min(cardSpace.right - halfWidth, shift)
      )
    : shift;
  const offset = Math.max(-maxShift, Math.min(maxShift, cardShift));
  const tip = width / 2 - offset;
  const inset = BORDER / 2;
  const r = radius - inset;
  const bottom = height - inset;
  const outline = `M ${radius} ${inset} H ${width - radius}
    a ${r} ${r} 0 0 1 0 ${2 * r}
    H ${tip + TIP_HALF_WIDTH} L ${tip} ${bottom + TIP_HEIGHT} L ${tip - TIP_HALF_WIDTH} ${bottom}
    H ${radius} a ${r} ${r} 0 0 1 0 ${-2 * r} Z`;
  const ink = round ? '#221714' : '#231e1f';
  return {
    width,
    anchor: {
      x: 0.5 - offset / (width + PADDING * 2),
      y: 1 - PADDING / totalHeight,
    },
    centerOffset: { x: offset, y: PADDING - totalHeight / 2 },
    tipPosition: { x: tip + PADDING, y: totalHeight - PADDING },
    label: (
      <View style={styles.label}>
        {width > 0 && (
          <Svg
            width={width + 2 * PADDING}
            height={totalHeight}
            style={StyleSheet.absoluteFill}
          >
            <Defs>
              <Filter id={shadow} x="-20%" y="-20%" width="140%" height="140%">
                <FeGaussianBlur stdDeviation={0.75} />
              </Filter>
            </Defs>
            <Path
              d={outline}
              x={PADDING}
              y={PADDING + 1.5}
              fill="#00000052"
              filter={`url(#${shadow})`}
            />
            <Path
              d={outline}
              x={PADDING}
              y={PADDING}
              fill={colors.background}
              stroke={color}
              strokeWidth={BORDER}
              strokeLinejoin="round"
            />
          </Svg>
        )}
        <View
          testID="ride-station-pill"
          style={[
            styles.pill,
            { height, paddingLeft: number ? (round ? 4 : 7) : 10 },
          ]}
          onLayout={(e) => setWidth(e.nativeEvent.layout.width)}
        >
          {number ? (
            <View
              testID="ride-station-number"
              style={[
                styles.badge,
                round ? styles.round : styles.square,
                { borderColor: color },
              ]}
            >
              {symbol ? (
                <Typography
                  adjustsFontSizeToFit
                  numberOfLines={1}
                  style={[
                    styles.glyph,
                    styles.symbol,
                    {
                      color: ink,
                      marginTop: symbolMargin,
                      // 数字が大きい角形は丸形より行間を少し広く取る。
                      marginBottom: symbolMargin - (round ? 1.5 : 1),
                    },
                  ]}
                >
                  {symbol}
                </Typography>
              ) : null}
              <Typography
                adjustsFontSizeToFit
                numberOfLines={1}
                style={[
                  styles.glyph,
                  styles.number,
                  { color: ink, fontSize: round ? 8.5 : 9 },
                ]}
              >
                {number}
              </Typography>
            </View>
          ) : null}
          <Typography
            numberOfLines={1}
            style={[styles.name, { color: colors.text }]}
          >
            {station.name}
          </Typography>
        </View>
      </View>
    ),
  };
};
