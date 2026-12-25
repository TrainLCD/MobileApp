// graphql-tag は Apollo の gql と同実装で、入れ子フラグメントの
// 重複定義を自動でまとめてくれる(単純な文字列結合だと重複定義エラーになる)
import gql from 'graphql-tag';

// Fragment definitions for reusability
export const COMPANY_FRAGMENT = gql`
  fragment CompanyFields on Company {
    id
    nameEnglishShort
    nameKatakana
    nameShort
  }
`;

export const LINE_SYMBOL_FRAGMENT = gql`
  fragment LineSymbolFields on LineSymbol {
    color
    shape
    symbol
  }
`;

export const STATION_NUMBER_FRAGMENT = gql`
  fragment StationNumberFields on StationNumber {
    lineSymbol
    lineSymbolColor
    lineSymbolShape
    stationNumber
  }
`;

export const TTS_SEGMENT_FRAGMENT = gql`
  fragment TtsSegmentFields on TtsSegment {
    alphabet
    fallbackText
    lang
    pronunciation
    separator
    surface
  }
`;

export const TINY_TRAIN_TYPE_FRAGMENT = gql`
  ${TTS_SEGMENT_FRAGMENT}
  fragment TinyTrainTypeFields on TrainTypeNested {
    id
    typeId
    groupId
    name
    nameKatakana
    nameRoman
    nameRomanIpa
    nameChinese
    nameKorean
    nameTtsSegments {
      ...TtsSegmentFields
    }
    color
    direction
    kind
  }
`;

export const LINE_NESTED_FRAGMENT = gql`
  ${COMPANY_FRAGMENT}
  ${LINE_SYMBOL_FRAGMENT}
  ${STATION_NUMBER_FRAGMENT}
  ${TINY_TRAIN_TYPE_FRAGMENT}
  fragment LineNestedFields on LineNested {
    id
    color
    company {
      ...CompanyFields
    }
    lineSymbols {
      ...LineSymbolFields
    }
    station {
      id
      groupId
      name
      nameRoman
      nameRomanIpa
      nameChinese
      nameKorean
      hasTrainTypes
      nameTtsSegments {
        ...TtsSegmentFields
      }
      stationNumbers {
        ...StationNumberFields
      }
    }
    trainType {
      ...TinyTrainTypeFields
    }
    lineType
    nameFull
    nameKatakana
    nameRoman
    nameRomanIpa
    nameShort
    nameChinese
    nameKorean
    nameTtsSegments {
      ...TtsSegmentFields
    }
    status
    transportType
  }
`;

export const LINE_IN_STATION_FRAGMENT = gql`
  ${COMPANY_FRAGMENT}
  ${LINE_SYMBOL_FRAGMENT}
  ${STATION_NUMBER_FRAGMENT}
  ${TTS_SEGMENT_FRAGMENT}
  fragment LineInStationFields on LineNested {
    id
    color
    company {
      ...CompanyFields
    }
    lineSymbols {
      ...LineSymbolFields
    }
    station {
      id
      groupId
      platformCode
      name
      nameRoman
      nameChinese
      nameKorean
      hasTrainTypes
      stationNumbers {
        ...StationNumberFields
      }
    }
    lineType
    nameKatakana
    nameRoman
    nameShort
    nameChinese
    nameKorean
    nameTtsSegments {
      ...TtsSegmentFields
    }
    transportType
  }
`;

export const TRAIN_TYPE_NESTED_FRAGMENT = gql`
  ${LINE_NESTED_FRAGMENT}
  fragment TrainTypeNestedFields on TrainTypeNested {
    id
    typeId
    groupId
    name
    nameKatakana
    nameRoman
    nameRomanIpa
    nameChinese
    nameKorean
    nameTtsSegments {
      ...TtsSegmentFields
    }
    color
    direction
    kind
    line {
      ...LineNestedFields
    }
    lines {
      ...LineNestedFields
    }
  }
`;

export const STATION_FRAGMENT = gql`
  ${LINE_IN_STATION_FRAGMENT}
  ${STATION_NUMBER_FRAGMENT}
  ${TRAIN_TYPE_NESTED_FRAGMENT}
  fragment StationFields on Station {
    id
    groupId
    name
    nameKatakana
    nameRoman
    nameChinese
    nameKorean
    nameTtsSegments {
      ...TtsSegmentFields
    }
    threeLetterCode
    platformCode
    latitude
    longitude
    prefectureId
    hasTrainTypes
    stopCondition
    stationNumbers {
      ...StationNumberFields
    }
    line {
      ...LineInStationFields
    }
    lines {
      ...LineInStationFields
    }
    trainType {
      ...TrainTypeNestedFields
    }
  }
`;

export const GET_NEARBY_BUS_STOPS = gql`
  ${LINE_IN_STATION_FRAGMENT}
  query GetNearbyBusStops($latitude: Float!, $longitude: Float!) {
    nearbyBusStops(latitude: $latitude, longitude: $longitude) {
      line {
        ...LineInStationFields
      }
    }
  }
`;

// Query for getting stations by coordinates (nearby stations)
export const GET_STATIONS_NEARBY = gql`
  ${STATION_FRAGMENT}
  query GetStationsNearby(
    $latitude: Float!
    $longitude: Float!
    $limit: Int
    $transportType: TransportType
  ) {
    stationsNearby(
      latitude: $latitude
      longitude: $longitude
      limit: $limit
      transportType: $transportType
    ) {
      ...StationFields
    }
  }
`;

// Lightweight fragment for preset cards (PresetCard + useBounds display only)
export const STATION_PRESET_FRAGMENT = gql`
  ${LINE_SYMBOL_FRAGMENT}
  ${STATION_NUMBER_FRAGMENT}
  fragment StationPresetFields on Station {
    id
    groupId
    name
    nameRoman
    nameRomanIpa
    stationNumbers {
      ...StationNumberFields
    }
    trainType {
      groupId
      kind
      name
      nameRoman
    }
    line {
      id
      color
      lineType
      nameShort
      nameFull
      nameRoman
    nameRomanIpa
      lineSymbols {
        ...LineSymbolFields
      }
      station {
        id
        stationNumbers {
          lineSymbol
          stationNumber
        }
      }
      company {
        id
      }
    }
  }
`;

// Query for getting stations by multiple line IDs (lightweight, for preset cards)
export const GET_LINE_LIST_STATIONS_PRESET = gql`
  ${STATION_PRESET_FRAGMENT}
  query GetLineListStationsPreset($lineIds: [Int!]!) {
    lineListStations(lineIds: $lineIds) {
      ...StationPresetFields
    }
  }
`;

// Query for getting stations by multiple line group IDs (lightweight, for preset cards)
export const GET_LINE_GROUP_LIST_STATIONS_PRESET = gql`
  ${STATION_PRESET_FRAGMENT}
  query GetLineGroupListStationsPreset($lineGroupIds: [Int!]!) {
    lineGroupListStations(lineGroupIds: $lineGroupIds) {
      ...StationPresetFields
    }
  }
`;

// Lightweight fragment for station cache (bounds display only)
export const STATION_LIGHT_FRAGMENT = gql`
  fragment StationLightFields on Station {
    id
    groupId
    name
    nameRoman
    nameRomanIpa
    nameChinese
    nameKorean
    line {
      id
    }
  }
`;

// Query for getting stations by multiple line IDs (lightweight, for line card bounds)
export const GET_LINE_LIST_STATIONS_LIGHT = gql`
  ${STATION_LIGHT_FRAGMENT}
  query GetLineListStationsLight($lineIds: [Int!]!) {
    lineListStations(lineIds: $lineIds) {
      ...StationLightFields
    }
  }
`;

// Query for getting stations by multiple line IDs
export const GET_LINE_LIST_STATIONS = gql`
  ${STATION_FRAGMENT}
  query GetLineListStations($lineIds: [Int!]!) {
    lineListStations(lineIds: $lineIds) {
      ...StationFields
    }
  }
`;

// Query for getting stations by line ID
export const GET_LINE_STATIONS = gql`
  ${STATION_FRAGMENT}
  query GetLineStations($lineId: Int!, $stationId: Int) {
    lineStations(lineId: $lineId, stationId: $stationId) {
      ...StationFields
      # 並びで直前にある駅からの線路の長さ(m)。振り返り機能の乗車距離に使う
      # (src/lib/trackDistances.ts)。駅を返すほかの問い合わせでは返らないので、
      # 返す問い合わせでだけ取る
      trackDistanceFromPrevious
    }
  }
`;

// 候補カードに使う項目だけを取得し、選択時にその駅の詳細を読み込みます。
export const GET_STATION_SEARCH_CANDIDATES = gql`
  ${LINE_SYMBOL_FRAGMENT}
  ${STATION_NUMBER_FRAGMENT}
  query GetStationSearchCandidates($name: String!, $transportType: TransportType) {
    stationsByName(name: $name, transportType: $transportType) {
      id
      groupId
      name
      nameRoman
      prefectureId
      threeLetterCode
      stationNumbers {
        ...StationNumberFields
      }
      line {
        id
        nameShort
        nameRoman
        color
        lineType
        transportType
        company {
          id
        }
        lineSymbols {
          ...LineSymbolFields
        }
        station {
          stationNumbers {
            lineSymbol
          }
        }
      }
      lines {
        nameShort
        nameRoman
        transportType
      }
    }
  }
`;

export const GET_STATIONS_BY_NAME = gql`
  ${STATION_FRAGMENT}
  query GetStationsByName(
    $name: String!
    $limit: Int
    $fromStationGroupId: Int
  ) {
    stationsByName(
      name: $name
      limit: $limit
      fromStationGroupId: $fromStationGroupId
    ) {
      ...StationFields
    }
  }
`;

// Query for getting stations by line group ID (train type group)
export const GET_LINE_GROUP_STATIONS = gql`
  ${STATION_FRAGMENT}
  query GetLineGroupStations($lineGroupId: Int!) {
    lineGroupStations(lineGroupId: $lineGroupId) {
      ...StationFields
      # 並びで直前にある駅からの線路の長さ(m)。振り返り機能の乗車距離に使う
      # (src/lib/trackDistances.ts)。駅を返すほかの問い合わせでは返らないので、
      # 返す問い合わせでだけ取る
      trackDistanceFromPrevious
    }
  }
`;

// Query for getting multiple stations by their IDs (per-operator unique row IDs)
export const GET_STATIONS_BY_IDS = gql`
  ${STATION_FRAGMENT}
  query GetStationsByIds($ids: [Int!]!) {
    stations(ids: $ids) {
      ...StationFields
      # ids の並びで直前にある駅からの線路の長さ(m)。sids のディープリンクで
      # 開いた経路の乗車距離に使う(src/lib/trackDistances.ts)
      trackDistanceFromPrevious
    }
  }
`;

// Lightweight fragment for route/train-type selection (TrainTypeListModal + computeCurrentStationInRoutes)
export const LINE_ROUTE_FRAGMENT = gql`
  ${LINE_SYMBOL_FRAGMENT}
  ${STATION_NUMBER_FRAGMENT}
  fragment LineRouteFields on LineNested {
    id
    color
    lineType
    nameShort
    nameRoman
    nameRomanIpa
    lineSymbols {
      ...LineSymbolFields
    }
    station {
      id
      groupId
      name
      nameRoman
    nameRomanIpa
      nameChinese
      nameKorean
      hasTrainTypes
      stationNumbers {
        ...StationNumberFields
      }
    }
    trainType {
      typeId
      name
      nameRoman
    }
    company {
      id
      nameShort
      nameEnglishShort
    }
  }
`;

export const TRAIN_TYPE_ROUTE_FRAGMENT = gql`
  ${LINE_ROUTE_FRAGMENT}
  fragment TrainTypeRouteFields on TrainType {
    id
    typeId
    groupId
    name
    nameRoman
    color
    kind
    line {
      ...LineRouteFields
    }
    lines {
      ...LineRouteFields
    }
  }
`;

// Query for getting routes that reach the destination, possibly with transfers.
// Each leg carries every train type that serves it and its boarding/alighting stations,
// which are used to join the legs into one station list like a through service.
export const GET_CONNECTED_ROUTES = gql`
  ${TRAIN_TYPE_ROUTE_FRAGMENT}
  ${STATION_FRAGMENT}
  query GetConnectedRoutes(
    $fromStationGroupId: Int!
    $toStationGroupId: Int!
    $viaLineId: Int
  ) {
    connectedRoutes(
      fromStationGroupId: $fromStationGroupId
      toStationGroupId: $toStationGroupId
      viaLineId: $viaLineId
    ) {
      totalSeconds
      legs {
        recommendedGroupId
        trainTypes {
          ...TrainTypeRouteFields
        }
        fromStation {
          ...StationFields
        }
        toStation {
          ...StationFields
        }
        stationGroupIds
      }
    }
  }
`;

// Same as GET_CONNECTED_ROUTES but ordered by the given sort. Kept as a separate
// document because declaring $sortBy makes the whole query fail validation on an
// API that does not know ConnectedRouteSort, even when the variable is omitted.
// Only the train type list's sort sends it; the route search itself never does.
export const GET_CONNECTED_ROUTES_SORTED = gql`
  ${TRAIN_TYPE_ROUTE_FRAGMENT}
  ${STATION_FRAGMENT}
  query GetConnectedRoutesSorted(
    $fromStationGroupId: Int!
    $toStationGroupId: Int!
    $viaLineId: Int
    $sortBy: ConnectedRouteSort!
  ) {
    connectedRoutes(
      fromStationGroupId: $fromStationGroupId
      toStationGroupId: $toStationGroupId
      viaLineId: $viaLineId
      sortBy: $sortBy
    ) {
      totalSeconds
      legs {
        recommendedGroupId
        trainTypes {
          ...TrainTypeRouteFields
        }
        fromStation {
          ...StationFields
        }
        toStation {
          ...StationFields
        }
        stationGroupIds
      }
    }
  }
`;

// Query for getting train types by station ID (lightweight)
export const GET_STATION_TRAIN_TYPES_LIGHT = gql`
  ${TRAIN_TYPE_ROUTE_FRAGMENT}
  query GetStationTrainTypesLight($stationId: Int!) {
    stationTrainTypes(stationId: $stationId) {
      ...TrainTypeRouteFields
    }
  }
`;

// Query for getting per-station speed/acceleration/distance segments along a route
// (used by useSimulationMode to drive auto-simulation physics instead of client-side constants)
export const GET_TRAIN_ROUTE = gql`
  query GetTrainRoute(
    $fromStationId: Int!
    $toStationId: Int!
    $lineGroupId: Int
  ) {
    trainRoute(
      fromStationId: $fromStationId
      toStationId: $toStationId
      lineGroupId: $lineGroupId
    ) {
      segments {
        station {
          groupId
          trackDistanceFromPrevious
        }
        distanceFromPrevious
        maxAcceleration
        maxDeceleration
        maxSpeed
      }
    }
  }
`;

// Query for getting per-station segments along a route search's transfer route.
// legs joins the line groups of each leg; lineGroupId must be omitted with legs.
export const GET_CONNECTED_TRAIN_ROUTE = gql`
  query GetConnectedTrainRoute(
    $fromStationId: Int!
    $toStationId: Int!
    $legs: [RouteLegInput!]!
  ) {
    trainRoute(
      fromStationId: $fromStationId
      toStationId: $toStationId
      legs: $legs
    ) {
      segments {
        station {
          id
          groupId
          trackDistanceFromPrevious
        }
        distanceFromPrevious
        maxAcceleration
        maxDeceleration
        maxSpeed
      }
    }
  }
`;

// Same as GET_TRAIN_ROUTE / GET_CONNECTED_TRAIN_ROUTE but with the arrival estimation's
// model (model: Estimated): the arrival/departure estimates equal estimateArrivalTimes,
// so the auto mode runs on the same times as the ETA. Kept as separate documents because
// declaring model makes the whole query fail validation on an API that does not know
// TrainRouteModel; useSimulationMode falls back to the queries above on an error.
export const GET_ESTIMATED_TRAIN_ROUTE = gql`
  query GetEstimatedTrainRoute(
    $fromStationId: Int!
    $toStationId: Int!
    $lineGroupId: Int
  ) {
    trainRoute(
      fromStationId: $fromStationId
      toStationId: $toStationId
      lineGroupId: $lineGroupId
      model: Estimated
    ) {
      segments {
        station {
          groupId
          trackDistanceFromPrevious
        }
        distanceFromPrevious
        maxAcceleration
        maxDeceleration
        maxSpeed
        arrivalCumulativeMinutes
        departureCumulativeMinutes
      }
    }
  }
`;

export const GET_ESTIMATED_CONNECTED_TRAIN_ROUTE = gql`
  query GetEstimatedConnectedTrainRoute(
    $fromStationId: Int!
    $toStationId: Int!
    $legs: [RouteLegInput!]!
  ) {
    trainRoute(
      fromStationId: $fromStationId
      toStationId: $toStationId
      legs: $legs
      model: Estimated
    ) {
      segments {
        station {
          id
          groupId
          trackDistanceFromPrevious
        }
        distanceFromPrevious
        maxAcceleration
        maxDeceleration
        maxSpeed
        arrivalCumulativeMinutes
        departureCumulativeMinutes
      }
    }
  }
`;

// Query for estimating arrival times between two stations
export const ESTIMATE_ARRIVAL_TIMES = gql`
  query EstimateArrivalTimes(
    $fromStationId: Int!
    $toStationId: Int!
    $viaLineIds: [Int!]
    $directionId: Int
  ) {
    estimateArrivalTimes(
      fromStationId: $fromStationId
      toStationId: $toStationId
      viaLineIds: $viaLineIds
      directionId: $directionId
    ) {
      routes {
        id
        stops {
          stationId
          stationGroupId
          cumulativeMinutes
          departureCumulativeMinutes
          stopsHere
        }
      }
    }
  }
`;

// Query for estimating arrival times along a route search's transfer route.
// legs joins the line groups of each leg; viaLineIds / directionId must be omitted.
export const ESTIMATE_CONNECTED_ROUTE_ARRIVAL_TIMES = gql`
  query EstimateConnectedRouteArrivalTimes(
    $fromStationId: Int!
    $toStationId: Int!
    $legs: [RouteLegInput!]!
  ) {
    estimateArrivalTimes(
      fromStationId: $fromStationId
      toStationId: $toStationId
      legs: $legs
    ) {
      routes {
        id
        stops {
          stationId
          stationGroupId
          cumulativeMinutes
          departureCumulativeMinutes
          stopsHere
        }
      }
    }
  }
`;

export const GET_BUS_DATA_LICENSES = gql`
  query GetBusDataLicenses {
    busDataLicenses {
      id
      name
      operatorNames
      sourceUrl
      license
      licenseUrl
    }
  }
`;
