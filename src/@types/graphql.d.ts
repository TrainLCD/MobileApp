export type Maybe<T> = T | null | undefined;
export type InputMaybe<T> = T | null | undefined;
export type Exact<T extends { [key: string]: unknown }> = {
  [K in keyof T]: T[K];
};
export type MakeOptional<T, K extends keyof T> = Omit<T, K> & {
  [SubKey in K]?: Maybe<T[SubKey]>;
};
export type MakeMaybe<T, K extends keyof T> = Omit<T, K> & {
  [SubKey in K]: Maybe<T[SubKey]>;
};
export type MakeEmpty<
  T extends { [key: string]: unknown },
  K extends keyof T,
> = { [_ in K]?: never };
export type Incremental<T> =
  | T
  | {
      [P in keyof T]?: P extends ' $fragmentName' | '__typename' ? T[P] : never;
    };
/** All built-in and custom scalars, mapped to their actual values */
export type Scalars = {
  ID: { input: string; output: string };
  String: { input: string; output: string };
  Boolean: { input: boolean; output: boolean };
  Int: { input: number; output: number };
  Float: { input: number; output: number };
  UInt32: { input: number; output: number };
};

export type BusDataLicense = {
  __typename: 'BusDataLicense';
  id: Scalars['String']['output'];
  license: Scalars['String']['output'];
  licenseUrl: Maybe<Scalars['String']['output']>;
  name: Scalars['String']['output'];
  operatorNames: Array<Scalars['String']['output']>;
  sourceUrl: Scalars['String']['output'];
};

export type Company = {
  __typename: 'Company';
  id: Maybe<Scalars['Int']['output']>;
  name: Maybe<Scalars['String']['output']>;
  nameEnglishFull: Maybe<Scalars['String']['output']>;
  nameEnglishShort: Maybe<Scalars['String']['output']>;
  nameFull: Maybe<Scalars['String']['output']>;
  nameKatakana: Maybe<Scalars['String']['output']>;
  nameShort: Maybe<Scalars['String']['output']>;
  railroadId: Maybe<Scalars['Int']['output']>;
  status: Maybe<OperationStatus>;
  type: Maybe<CompanyType>;
  url: Maybe<Scalars['String']['output']>;
};

export enum CompanyType {
  Jr = 'JR',
  Major = 'Major',
  OtherCompany = 'OtherCompany',
  Private = 'Private',
  SemiMajor = 'SemiMajor',
}

export type ConnectedRoute = {
  __typename: 'ConnectedRoute';
  legs: Maybe<Array<RouteLeg>>;
  totalSeconds: Scalars['Int']['output'];
};

export enum ConnectedRouteSort {
  ArrivalTime = 'ArrivalTime',
  Recommended = 'Recommended',
  TransferCount = 'TransferCount',
}

export type EstimatedArrivalPage = {
  __typename: 'EstimatedArrivalPage';
  routes: Maybe<Array<EstimatedArrivalRoute>>;
};

export type EstimatedArrivalRoute = {
  __typename: 'EstimatedArrivalRoute';
  id: Maybe<Scalars['Int']['output']>;
  stops: Maybe<Array<EstimatedArrivalStop>>;
};

export type EstimatedArrivalStop = {
  __typename: 'EstimatedArrivalStop';
  cumulativeMinutes: Maybe<Scalars['Float']['output']>;
  departureCumulativeMinutes: Maybe<Scalars['Float']['output']>;
  stationGroupId: Maybe<Scalars['UInt32']['output']>;
  stationId: Maybe<Scalars['Int']['output']>;
  stopsHere: Maybe<Scalars['Boolean']['output']>;
};

export type Line = {
  __typename: 'Line';
  averageDistance: Maybe<Scalars['Float']['output']>;
  color: Maybe<Scalars['String']['output']>;
  company: Maybe<Company>;
  id: Maybe<Scalars['Int']['output']>;
  lineSymbols: Maybe<Array<LineSymbol>>;
  lineType: Maybe<LineType>;
  nameChinese: Maybe<Scalars['String']['output']>;
  nameFull: Maybe<Scalars['String']['output']>;
  nameIpa: Maybe<Scalars['String']['output']>;
  nameKatakana: Maybe<Scalars['String']['output']>;
  nameKorean: Maybe<Scalars['String']['output']>;
  nameRoman: Maybe<Scalars['String']['output']>;
  nameRomanIpa: Maybe<Scalars['String']['output']>;
  nameShort: Maybe<Scalars['String']['output']>;
  nameTtsSegments: Maybe<Array<TtsSegment>>;
  station: Maybe<StationNested>;
  status: Maybe<OperationStatus>;
  trainType: Maybe<TrainTypeNested>;
  transportType: Maybe<TransportType>;
};

export type LineNested = {
  __typename: 'LineNested';
  averageDistance: Maybe<Scalars['Float']['output']>;
  color: Maybe<Scalars['String']['output']>;
  company: Maybe<Company>;
  id: Maybe<Scalars['Int']['output']>;
  lineSymbols: Maybe<Array<LineSymbol>>;
  lineType: Maybe<LineType>;
  nameChinese: Maybe<Scalars['String']['output']>;
  nameFull: Maybe<Scalars['String']['output']>;
  nameIpa: Maybe<Scalars['String']['output']>;
  nameKatakana: Maybe<Scalars['String']['output']>;
  nameKorean: Maybe<Scalars['String']['output']>;
  nameRoman: Maybe<Scalars['String']['output']>;
  nameRomanIpa: Maybe<Scalars['String']['output']>;
  nameShort: Maybe<Scalars['String']['output']>;
  nameTtsSegments: Maybe<Array<TtsSegment>>;
  station: Maybe<StationNested>;
  status: Maybe<OperationStatus>;
  trainType: Maybe<TrainTypeNested>;
  transportType: Maybe<TransportType>;
};

export type LineSymbol = {
  __typename: 'LineSymbol';
  color: Maybe<Scalars['String']['output']>;
  shape: Maybe<Scalars['String']['output']>;
  symbol: Maybe<Scalars['String']['output']>;
};

export enum LineType {
  BulletTrain = 'BulletTrain',
  MonorailOrAgt = 'MonorailOrAGT',
  Normal = 'Normal',
  OtherLineType = 'OtherLineType',
  Subway = 'Subway',
  Tram = 'Tram',
}

export enum OperationStatus {
  Closed = 'Closed',
  InOperation = 'InOperation',
  NotOpened = 'NotOpened',
}

export type Query = {
  busDataLicenses: Array<BusDataLicense>;
  __typename: 'Query';
  connectedRoutes: Array<ConnectedRoute>;
  estimateArrivalTimes: EstimatedArrivalPage;
  line: Maybe<Line>;
  lineGroupListStations: Array<Station>;
  lineGroupStations: Array<Station>;
  lineListStations: Array<Station>;
  lineStations: Array<Station>;
  lines: Array<Line>;
  linesByName: Array<Line>;
  routeTypes: RouteTypePage;
  routes: RoutePage;
  station: Maybe<Station>;
  stationGroupStations: Array<Station>;
  stationTrainTypes: Array<TrainType>;
  stations: Array<Station>;
  stationsByName: Array<Station>;
  nearbyBusStops: Array<Station>;
  stationsNearby: Array<Station>;
  trainRoute: TrainRouteResponse;
};

export type QueryConnectedRoutesArgs = {
  fromStationGroupId: Scalars['Int']['input'];
  sortBy: InputMaybe<ConnectedRouteSort>;
  toStationGroupId: Scalars['Int']['input'];
  viaLineId: InputMaybe<Scalars['Int']['input']>;
};

export type QueryEstimateArrivalTimesArgs = {
  directionId: InputMaybe<Scalars['Int']['input']>;
  fromStationId: Scalars['Int']['input'];
  legs: InputMaybe<Array<RouteLegInput>>;
  toStationId: Scalars['Int']['input'];
  viaLineIds: InputMaybe<Array<Scalars['Int']['input']>>;
};

export type QueryLineArgs = {
  lineId: Scalars['Int']['input'];
};

export type QueryLineGroupListStationsArgs = {
  lineGroupIds: Array<Scalars['Int']['input']>;
  transportType: InputMaybe<TransportType>;
};

export type QueryLineGroupStationsArgs = {
  directionId: InputMaybe<Scalars['Int']['input']>;
  lineGroupId: Scalars['Int']['input'];
  transportType: InputMaybe<TransportType>;
};

export type QueryLineListStationsArgs = {
  lineIds: Array<Scalars['Int']['input']>;
  transportType: InputMaybe<TransportType>;
};

export type QueryLineStationsArgs = {
  directionId: InputMaybe<Scalars['Int']['input']>;
  lineId: Scalars['Int']['input'];
  stationId: InputMaybe<Scalars['Int']['input']>;
  transportType: InputMaybe<TransportType>;
};

export type QueryLinesArgs = {
  lineIds: Array<Scalars['Int']['input']>;
};

export type QueryLinesByNameArgs = {
  limit: InputMaybe<Scalars['Int']['input']>;
  name: Scalars['String']['input'];
};

export type QueryRouteTypesArgs = {
  fromStationGroupId: Scalars['Int']['input'];
  pageSize: InputMaybe<Scalars['Int']['input']>;
  pageToken: InputMaybe<Scalars['String']['input']>;
  toStationGroupId: Scalars['Int']['input'];
  viaLineId: InputMaybe<Scalars['Int']['input']>;
};

export type QueryRoutesArgs = {
  fromStationGroupId: Scalars['Int']['input'];
  pageSize: InputMaybe<Scalars['Int']['input']>;
  pageToken: InputMaybe<Scalars['String']['input']>;
  toStationGroupId: Scalars['Int']['input'];
  viaLineId: InputMaybe<Scalars['Int']['input']>;
};

export type QueryNearbyBusStopsArgs = {
  latitude: Scalars['Float']['input'];
  longitude: Scalars['Float']['input'];
};

export type QueryStationArgs = {
  id: Scalars['Int']['input'];
  transportType: InputMaybe<TransportType>;
};

export type QueryStationGroupStationsArgs = {
  groupId: Scalars['Int']['input'];
  transportType: InputMaybe<TransportType>;
};

export type QueryStationTrainTypesArgs = {
  stationId: Scalars['Int']['input'];
};

export type QueryStationsArgs = {
  ids: Array<Scalars['Int']['input']>;
  transportType: InputMaybe<TransportType>;
};

export type QueryStationsByNameArgs = {
  fromStationGroupId: InputMaybe<Scalars['Int']['input']>;
  limit: InputMaybe<Scalars['Int']['input']>;
  name: Scalars['String']['input'];
  transportType: InputMaybe<TransportType>;
};

export type QueryStationsNearbyArgs = {
  latitude: Scalars['Float']['input'];
  limit: InputMaybe<Scalars['Int']['input']>;
  longitude: Scalars['Float']['input'];
  transportType: InputMaybe<TransportType>;
};

export type QueryTrainRouteArgs = {
  fromStationId: Scalars['Int']['input'];
  legs: InputMaybe<Array<RouteLegInput>>;
  lineGroupId: InputMaybe<Scalars['Int']['input']>;
  model: InputMaybe<TrainRouteModel>;
  toStationId: Scalars['Int']['input'];
};

export type Route = {
  __typename: 'Route';
  id: Maybe<Scalars['UInt32']['output']>;
  stops: Maybe<Array<StationNested>>;
};

export type RouteLeg = {
  __typename: 'RouteLeg';
  fromStation: Maybe<Station>;
  recommendedGroupId: Scalars['Int']['output'];
  stationGroupIds: Maybe<Array<Scalars['Int']['output']>>;
  toStation: Maybe<Station>;
  trainTypes: Maybe<Array<TrainType>>;
};

export type RouteLegInput = {
  fromStationId: Scalars['Int']['input'];
  lineGroupId: Scalars['Int']['input'];
  toStationId: Scalars['Int']['input'];
};

export type RoutePage = {
  __typename: 'RoutePage';
  nextPageToken: Maybe<Scalars['String']['output']>;
  routes: Maybe<Array<Route>>;
};

export type RouteTypePage = {
  __typename: 'RouteTypePage';
  nextPageToken: Maybe<Scalars['String']['output']>;
  trainTypes: Maybe<Array<TrainType>>;
};

export type Station = {
  __typename: 'Station';
  address: Maybe<Scalars['String']['output']>;
  closedAt: Maybe<Scalars['String']['output']>;
  distance: Maybe<Scalars['Float']['output']>;
  groupId: Maybe<Scalars['UInt32']['output']>;
  hasTrainTypes: Maybe<Scalars['Boolean']['output']>;
  id: Maybe<Scalars['Int']['output']>;
  latitude: Maybe<Scalars['Float']['output']>;
  line: Maybe<LineNested>;
  lines: Maybe<Array<LineNested>>;
  longitude: Maybe<Scalars['Float']['output']>;
  name: Maybe<Scalars['String']['output']>;
  nameChinese: Maybe<Scalars['String']['output']>;
  nameIpa: Maybe<Scalars['String']['output']>;
  nameKatakana: Maybe<Scalars['String']['output']>;
  nameKorean: Maybe<Scalars['String']['output']>;
  nameRoman: Maybe<Scalars['String']['output']>;
  nameRomanIpa: Maybe<Scalars['String']['output']>;
  nameTtsSegments: Maybe<Array<TtsSegment>>;
  openedAt: Maybe<Scalars['String']['output']>;
  platformCode: Maybe<Scalars['String']['output']>;
  postalCode: Maybe<Scalars['String']['output']>;
  prefectureId: Maybe<Scalars['Int']['output']>;
  stationNumbers: Maybe<Array<StationNumber>>;
  status: Maybe<OperationStatus>;
  stopCondition: Maybe<StopCondition>;
  threeLetterCode: Maybe<Scalars['String']['output']>;
  trackDistanceFromPrevious: Maybe<Scalars['Float']['output']>;
  trainType: Maybe<TrainTypeNested>;
  transportType: Maybe<TransportType>;
};

export type StationNested = {
  __typename: 'StationNested';
  address: Maybe<Scalars['String']['output']>;
  closedAt: Maybe<Scalars['String']['output']>;
  distance: Maybe<Scalars['Float']['output']>;
  groupId: Maybe<Scalars['UInt32']['output']>;
  hasTrainTypes: Maybe<Scalars['Boolean']['output']>;
  id: Maybe<Scalars['Int']['output']>;
  latitude: Maybe<Scalars['Float']['output']>;
  line: Maybe<LineNested>;
  lines: Maybe<Array<LineNested>>;
  longitude: Maybe<Scalars['Float']['output']>;
  name: Maybe<Scalars['String']['output']>;
  nameChinese: Maybe<Scalars['String']['output']>;
  nameIpa: Maybe<Scalars['String']['output']>;
  nameKatakana: Maybe<Scalars['String']['output']>;
  nameKorean: Maybe<Scalars['String']['output']>;
  nameRoman: Maybe<Scalars['String']['output']>;
  nameRomanIpa: Maybe<Scalars['String']['output']>;
  nameTtsSegments: Maybe<Array<TtsSegment>>;
  openedAt: Maybe<Scalars['String']['output']>;
  platformCode: Maybe<Scalars['String']['output']>;
  postalCode: Maybe<Scalars['String']['output']>;
  prefectureId: Maybe<Scalars['Int']['output']>;
  stationNumbers: Maybe<Array<StationNumber>>;
  status: Maybe<OperationStatus>;
  stopCondition: Maybe<StopCondition>;
  threeLetterCode: Maybe<Scalars['String']['output']>;
  trackDistanceFromPrevious: Maybe<Scalars['Float']['output']>;
  trainType: Maybe<TrainTypeNested>;
  transportType: Maybe<TransportType>;
};

export type StationNumber = {
  __typename: 'StationNumber';
  lineSymbol: Maybe<Scalars['String']['output']>;
  lineSymbolColor: Maybe<Scalars['String']['output']>;
  lineSymbolShape: Maybe<Scalars['String']['output']>;
  stationNumber: Maybe<Scalars['String']['output']>;
};

export enum StopCondition {
  All = 'All',
  Holiday = 'Holiday',
  Not = 'Not',
  Partial = 'Partial',
  PartialStop = 'PartialStop',
  Weekday = 'Weekday',
}

export enum TrainDirection {
  Both = 'Both',
  Inbound = 'Inbound',
  Outbound = 'Outbound',
}

export enum TrainRouteModel {
  Estimated = 'Estimated',
  Legacy = 'Legacy',
}

export type TrainRouteResponse = {
  __typename: 'TrainRouteResponse';
  segments: Maybe<Array<TrainRouteSegment>>;
};

export type TrainRouteSegment = {
  __typename: 'TrainRouteSegment';
  arrivalCumulativeMinutes: Maybe<Scalars['Float']['output']>;
  departureCumulativeMinutes: Maybe<Scalars['Float']['output']>;
  distanceFromPrevious: Maybe<Scalars['Float']['output']>;
  maxAcceleration: Maybe<Scalars['Float']['output']>;
  maxDeceleration: Maybe<Scalars['Float']['output']>;
  maxSpeed: Maybe<Scalars['Float']['output']>;
  station: Maybe<StationNested>;
  stops: Maybe<Scalars['Boolean']['output']>;
};

export type TrainType = {
  __typename: 'TrainType';
  color: Maybe<Scalars['String']['output']>;
  direction: Maybe<TrainDirection>;
  groupId: Maybe<Scalars['UInt32']['output']>;
  id: Maybe<Scalars['Int']['output']>;
  kind: Maybe<TrainTypeKind>;
  line: Maybe<LineNested>;
  lines: Maybe<Array<LineNested>>;
  name: Maybe<Scalars['String']['output']>;
  nameChinese: Maybe<Scalars['String']['output']>;
  nameIpa: Maybe<Scalars['String']['output']>;
  nameKatakana: Maybe<Scalars['String']['output']>;
  nameKorean: Maybe<Scalars['String']['output']>;
  nameRoman: Maybe<Scalars['String']['output']>;
  nameRomanIpa: Maybe<Scalars['String']['output']>;
  nameTtsSegments: Maybe<Array<TtsSegment>>;
  typeId: Maybe<Scalars['Int']['output']>;
};

export enum TrainTypeKind {
  Branch = 'Branch',
  BusRoute = 'BusRoute',
  CommuterRapid = 'CommuterRapid',
  Default = 'Default',
  Express = 'Express',
  HighSpeedRapid = 'HighSpeedRapid',
  LimitedExpress = 'LimitedExpress',
  Rapid = 'Rapid',
}

export type TrainTypeNested = {
  __typename: 'TrainTypeNested';
  color: Maybe<Scalars['String']['output']>;
  direction: Maybe<TrainDirection>;
  groupId: Maybe<Scalars['UInt32']['output']>;
  id: Maybe<Scalars['Int']['output']>;
  kind: Maybe<TrainTypeKind>;
  line: Maybe<LineNested>;
  lines: Maybe<Array<LineNested>>;
  name: Maybe<Scalars['String']['output']>;
  nameChinese: Maybe<Scalars['String']['output']>;
  nameIpa: Maybe<Scalars['String']['output']>;
  nameKatakana: Maybe<Scalars['String']['output']>;
  nameKorean: Maybe<Scalars['String']['output']>;
  nameRoman: Maybe<Scalars['String']['output']>;
  nameRomanIpa: Maybe<Scalars['String']['output']>;
  nameTtsSegments: Maybe<Array<TtsSegment>>;
  typeId: Maybe<Scalars['Int']['output']>;
};

export enum TransportType {
  Bus = 'Bus',
  Rail = 'Rail',
  RailAndBus = 'RailAndBus',
  TransportTypeUnspecified = 'TransportTypeUnspecified',
}

export enum TtsAlphabet {
  Ipa = 'Ipa',
  Plain = 'Plain',
  TtsAlphabetUnspecified = 'TtsAlphabetUnspecified',
  Yomigana = 'Yomigana',
}

export type TtsSegment = {
  __typename: 'TtsSegment';
  alphabet: Maybe<TtsAlphabet>;
  fallbackText: Maybe<Scalars['String']['output']>;
  lang: Maybe<Scalars['String']['output']>;
  pronunciation: Maybe<Scalars['String']['output']>;
  separator: Maybe<Scalars['String']['output']>;
  surface: Maybe<Scalars['String']['output']>;
};

export type CompanyFieldsFragment = {
  __typename: 'Company';
  id: number | null | undefined;
  nameEnglishShort: string | null | undefined;
  nameKatakana: string | null | undefined;
  nameShort: string | null | undefined;
};

export type LineSymbolFieldsFragment = {
  __typename: 'LineSymbol';
  color: string | null | undefined;
  shape: string | null | undefined;
  symbol: string | null | undefined;
};

export type StationNumberFieldsFragment = {
  __typename: 'StationNumber';
  lineSymbol: string | null | undefined;
  lineSymbolColor: string | null | undefined;
  lineSymbolShape: string | null | undefined;
  stationNumber: string | null | undefined;
};

export type TtsSegmentFieldsFragment = {
  __typename: 'TtsSegment';
  alphabet: TtsAlphabet | null | undefined;
  fallbackText: string | null | undefined;
  lang: string | null | undefined;
  pronunciation: string | null | undefined;
  separator: string | null | undefined;
  surface: string | null | undefined;
};

export type TinyTrainTypeFieldsFragment = {
  __typename: 'TrainTypeNested';
  id: number | null | undefined;
  typeId: number | null | undefined;
  groupId: number | null | undefined;
  name: string | null | undefined;
  nameKatakana: string | null | undefined;
  nameRoman: string | null | undefined;
  nameRomanIpa: string | null | undefined;
  nameChinese: string | null | undefined;
  nameKorean: string | null | undefined;
  color: string | null | undefined;
  direction: TrainDirection | null | undefined;
  kind: TrainTypeKind | null | undefined;
  nameTtsSegments:
    | Array<{
        __typename: 'TtsSegment';
        alphabet: TtsAlphabet | null | undefined;
        fallbackText: string | null | undefined;
        lang: string | null | undefined;
        pronunciation: string | null | undefined;
        separator: string | null | undefined;
        surface: string | null | undefined;
      }>
    | null
    | undefined;
};

export type LineNestedFieldsFragment = {
  __typename: 'LineNested';
  id: number | null | undefined;
  color: string | null | undefined;
  lineType: LineType | null | undefined;
  nameFull: string | null | undefined;
  nameKatakana: string | null | undefined;
  nameRoman: string | null | undefined;
  nameRomanIpa: string | null | undefined;
  nameShort: string | null | undefined;
  nameChinese: string | null | undefined;
  nameKorean: string | null | undefined;
  status: OperationStatus | null | undefined;
  transportType: TransportType | null | undefined;
  company:
    | {
        __typename: 'Company';
        id: number | null | undefined;
        nameEnglishShort: string | null | undefined;
        nameKatakana: string | null | undefined;
        nameShort: string | null | undefined;
      }
    | null
    | undefined;
  lineSymbols:
    | Array<{
        __typename: 'LineSymbol';
        color: string | null | undefined;
        shape: string | null | undefined;
        symbol: string | null | undefined;
      }>
    | null
    | undefined;
  station:
    | {
        __typename: 'StationNested';
        id: number | null | undefined;
        groupId: number | null | undefined;
        name: string | null | undefined;
        nameRoman: string | null | undefined;
        nameRomanIpa: string | null | undefined;
        nameChinese: string | null | undefined;
        nameKorean: string | null | undefined;
        hasTrainTypes: boolean | null | undefined;
        nameTtsSegments:
          | Array<{
              __typename: 'TtsSegment';
              alphabet: TtsAlphabet | null | undefined;
              fallbackText: string | null | undefined;
              lang: string | null | undefined;
              pronunciation: string | null | undefined;
              separator: string | null | undefined;
              surface: string | null | undefined;
            }>
          | null
          | undefined;
        stationNumbers:
          | Array<{
              __typename: 'StationNumber';
              lineSymbol: string | null | undefined;
              lineSymbolColor: string | null | undefined;
              lineSymbolShape: string | null | undefined;
              stationNumber: string | null | undefined;
            }>
          | null
          | undefined;
      }
    | null
    | undefined;
  trainType:
    | {
        __typename: 'TrainTypeNested';
        id: number | null | undefined;
        typeId: number | null | undefined;
        groupId: number | null | undefined;
        name: string | null | undefined;
        nameKatakana: string | null | undefined;
        nameRoman: string | null | undefined;
        nameRomanIpa: string | null | undefined;
        nameChinese: string | null | undefined;
        nameKorean: string | null | undefined;
        color: string | null | undefined;
        direction: TrainDirection | null | undefined;
        kind: TrainTypeKind | null | undefined;
        nameTtsSegments:
          | Array<{
              __typename: 'TtsSegment';
              alphabet: TtsAlphabet | null | undefined;
              fallbackText: string | null | undefined;
              lang: string | null | undefined;
              pronunciation: string | null | undefined;
              separator: string | null | undefined;
              surface: string | null | undefined;
            }>
          | null
          | undefined;
      }
    | null
    | undefined;
  nameTtsSegments:
    | Array<{
        __typename: 'TtsSegment';
        alphabet: TtsAlphabet | null | undefined;
        fallbackText: string | null | undefined;
        lang: string | null | undefined;
        pronunciation: string | null | undefined;
        separator: string | null | undefined;
        surface: string | null | undefined;
      }>
    | null
    | undefined;
};

export type LineInStationFieldsFragment = {
  __typename: 'LineNested';
  id: number | null | undefined;
  color: string | null | undefined;
  lineType: LineType | null | undefined;
  nameKatakana: string | null | undefined;
  nameRoman: string | null | undefined;
  nameShort: string | null | undefined;
  nameChinese: string | null | undefined;
  nameKorean: string | null | undefined;
  transportType: TransportType | null | undefined;
  company:
    | {
        __typename: 'Company';
        id: number | null | undefined;
        nameEnglishShort: string | null | undefined;
        nameKatakana: string | null | undefined;
        nameShort: string | null | undefined;
      }
    | null
    | undefined;
  lineSymbols:
    | Array<{
        __typename: 'LineSymbol';
        color: string | null | undefined;
        shape: string | null | undefined;
        symbol: string | null | undefined;
      }>
    | null
    | undefined;
  station:
    | {
        __typename: 'StationNested';
        id: number | null | undefined;
        groupId: number | null | undefined;
        platformCode: string | null | undefined;
        name: string | null | undefined;
        nameRoman: string | null | undefined;
        nameChinese: string | null | undefined;
        nameKorean: string | null | undefined;
        hasTrainTypes: boolean | null | undefined;
        stationNumbers:
          | Array<{
              __typename: 'StationNumber';
              lineSymbol: string | null | undefined;
              lineSymbolColor: string | null | undefined;
              lineSymbolShape: string | null | undefined;
              stationNumber: string | null | undefined;
            }>
          | null
          | undefined;
      }
    | null
    | undefined;
  nameTtsSegments:
    | Array<{
        __typename: 'TtsSegment';
        alphabet: TtsAlphabet | null | undefined;
        fallbackText: string | null | undefined;
        lang: string | null | undefined;
        pronunciation: string | null | undefined;
        separator: string | null | undefined;
        surface: string | null | undefined;
      }>
    | null
    | undefined;
};

export type TrainTypeNestedFieldsFragment = {
  __typename: 'TrainTypeNested';
  id: number | null | undefined;
  typeId: number | null | undefined;
  groupId: number | null | undefined;
  name: string | null | undefined;
  nameKatakana: string | null | undefined;
  nameRoman: string | null | undefined;
  nameRomanIpa: string | null | undefined;
  nameChinese: string | null | undefined;
  nameKorean: string | null | undefined;
  color: string | null | undefined;
  direction: TrainDirection | null | undefined;
  kind: TrainTypeKind | null | undefined;
  nameTtsSegments:
    | Array<{
        __typename: 'TtsSegment';
        alphabet: TtsAlphabet | null | undefined;
        fallbackText: string | null | undefined;
        lang: string | null | undefined;
        pronunciation: string | null | undefined;
        separator: string | null | undefined;
        surface: string | null | undefined;
      }>
    | null
    | undefined;
  line:
    | {
        __typename: 'LineNested';
        id: number | null | undefined;
        color: string | null | undefined;
        lineType: LineType | null | undefined;
        nameFull: string | null | undefined;
        nameKatakana: string | null | undefined;
        nameRoman: string | null | undefined;
        nameRomanIpa: string | null | undefined;
        nameShort: string | null | undefined;
        nameChinese: string | null | undefined;
        nameKorean: string | null | undefined;
        status: OperationStatus | null | undefined;
        transportType: TransportType | null | undefined;
        company:
          | {
              __typename: 'Company';
              id: number | null | undefined;
              nameEnglishShort: string | null | undefined;
              nameKatakana: string | null | undefined;
              nameShort: string | null | undefined;
            }
          | null
          | undefined;
        lineSymbols:
          | Array<{
              __typename: 'LineSymbol';
              color: string | null | undefined;
              shape: string | null | undefined;
              symbol: string | null | undefined;
            }>
          | null
          | undefined;
        station:
          | {
              __typename: 'StationNested';
              id: number | null | undefined;
              groupId: number | null | undefined;
              name: string | null | undefined;
              nameRoman: string | null | undefined;
              nameRomanIpa: string | null | undefined;
              nameChinese: string | null | undefined;
              nameKorean: string | null | undefined;
              hasTrainTypes: boolean | null | undefined;
              nameTtsSegments:
                | Array<{
                    __typename: 'TtsSegment';
                    alphabet: TtsAlphabet | null | undefined;
                    fallbackText: string | null | undefined;
                    lang: string | null | undefined;
                    pronunciation: string | null | undefined;
                    separator: string | null | undefined;
                    surface: string | null | undefined;
                  }>
                | null
                | undefined;
              stationNumbers:
                | Array<{
                    __typename: 'StationNumber';
                    lineSymbol: string | null | undefined;
                    lineSymbolColor: string | null | undefined;
                    lineSymbolShape: string | null | undefined;
                    stationNumber: string | null | undefined;
                  }>
                | null
                | undefined;
            }
          | null
          | undefined;
        trainType:
          | {
              __typename: 'TrainTypeNested';
              id: number | null | undefined;
              typeId: number | null | undefined;
              groupId: number | null | undefined;
              name: string | null | undefined;
              nameKatakana: string | null | undefined;
              nameRoman: string | null | undefined;
              nameRomanIpa: string | null | undefined;
              nameChinese: string | null | undefined;
              nameKorean: string | null | undefined;
              color: string | null | undefined;
              direction: TrainDirection | null | undefined;
              kind: TrainTypeKind | null | undefined;
              nameTtsSegments:
                | Array<{
                    __typename: 'TtsSegment';
                    alphabet: TtsAlphabet | null | undefined;
                    fallbackText: string | null | undefined;
                    lang: string | null | undefined;
                    pronunciation: string | null | undefined;
                    separator: string | null | undefined;
                    surface: string | null | undefined;
                  }>
                | null
                | undefined;
            }
          | null
          | undefined;
        nameTtsSegments:
          | Array<{
              __typename: 'TtsSegment';
              alphabet: TtsAlphabet | null | undefined;
              fallbackText: string | null | undefined;
              lang: string | null | undefined;
              pronunciation: string | null | undefined;
              separator: string | null | undefined;
              surface: string | null | undefined;
            }>
          | null
          | undefined;
      }
    | null
    | undefined;
  lines:
    | Array<{
        __typename: 'LineNested';
        id: number | null | undefined;
        color: string | null | undefined;
        lineType: LineType | null | undefined;
        nameFull: string | null | undefined;
        nameKatakana: string | null | undefined;
        nameRoman: string | null | undefined;
        nameRomanIpa: string | null | undefined;
        nameShort: string | null | undefined;
        nameChinese: string | null | undefined;
        nameKorean: string | null | undefined;
        status: OperationStatus | null | undefined;
        transportType: TransportType | null | undefined;
        company:
          | {
              __typename: 'Company';
              id: number | null | undefined;
              nameEnglishShort: string | null | undefined;
              nameKatakana: string | null | undefined;
              nameShort: string | null | undefined;
            }
          | null
          | undefined;
        lineSymbols:
          | Array<{
              __typename: 'LineSymbol';
              color: string | null | undefined;
              shape: string | null | undefined;
              symbol: string | null | undefined;
            }>
          | null
          | undefined;
        station:
          | {
              __typename: 'StationNested';
              id: number | null | undefined;
              groupId: number | null | undefined;
              name: string | null | undefined;
              nameRoman: string | null | undefined;
              nameRomanIpa: string | null | undefined;
              nameChinese: string | null | undefined;
              nameKorean: string | null | undefined;
              hasTrainTypes: boolean | null | undefined;
              nameTtsSegments:
                | Array<{
                    __typename: 'TtsSegment';
                    alphabet: TtsAlphabet | null | undefined;
                    fallbackText: string | null | undefined;
                    lang: string | null | undefined;
                    pronunciation: string | null | undefined;
                    separator: string | null | undefined;
                    surface: string | null | undefined;
                  }>
                | null
                | undefined;
              stationNumbers:
                | Array<{
                    __typename: 'StationNumber';
                    lineSymbol: string | null | undefined;
                    lineSymbolColor: string | null | undefined;
                    lineSymbolShape: string | null | undefined;
                    stationNumber: string | null | undefined;
                  }>
                | null
                | undefined;
            }
          | null
          | undefined;
        trainType:
          | {
              __typename: 'TrainTypeNested';
              id: number | null | undefined;
              typeId: number | null | undefined;
              groupId: number | null | undefined;
              name: string | null | undefined;
              nameKatakana: string | null | undefined;
              nameRoman: string | null | undefined;
              nameRomanIpa: string | null | undefined;
              nameChinese: string | null | undefined;
              nameKorean: string | null | undefined;
              color: string | null | undefined;
              direction: TrainDirection | null | undefined;
              kind: TrainTypeKind | null | undefined;
              nameTtsSegments:
                | Array<{
                    __typename: 'TtsSegment';
                    alphabet: TtsAlphabet | null | undefined;
                    fallbackText: string | null | undefined;
                    lang: string | null | undefined;
                    pronunciation: string | null | undefined;
                    separator: string | null | undefined;
                    surface: string | null | undefined;
                  }>
                | null
                | undefined;
            }
          | null
          | undefined;
        nameTtsSegments:
          | Array<{
              __typename: 'TtsSegment';
              alphabet: TtsAlphabet | null | undefined;
              fallbackText: string | null | undefined;
              lang: string | null | undefined;
              pronunciation: string | null | undefined;
              separator: string | null | undefined;
              surface: string | null | undefined;
            }>
          | null
          | undefined;
      }>
    | null
    | undefined;
};

export type StationFieldsFragment = {
  __typename: 'Station';
  id: number | null | undefined;
  groupId: number | null | undefined;
  name: string | null | undefined;
  nameKatakana: string | null | undefined;
  nameRoman: string | null | undefined;
  nameChinese: string | null | undefined;
  nameKorean: string | null | undefined;
  threeLetterCode: string | null | undefined;
  platformCode: string | null | undefined;
  latitude: number | null | undefined;
  longitude: number | null | undefined;
  prefectureId: number | null | undefined;
  hasTrainTypes: boolean | null | undefined;
  stopCondition: StopCondition | null | undefined;
  nameTtsSegments:
    | Array<{
        __typename: 'TtsSegment';
        alphabet: TtsAlphabet | null | undefined;
        fallbackText: string | null | undefined;
        lang: string | null | undefined;
        pronunciation: string | null | undefined;
        separator: string | null | undefined;
        surface: string | null | undefined;
      }>
    | null
    | undefined;
  stationNumbers:
    | Array<{
        __typename: 'StationNumber';
        lineSymbol: string | null | undefined;
        lineSymbolColor: string | null | undefined;
        lineSymbolShape: string | null | undefined;
        stationNumber: string | null | undefined;
      }>
    | null
    | undefined;
  line:
    | {
        __typename: 'LineNested';
        id: number | null | undefined;
        color: string | null | undefined;
        lineType: LineType | null | undefined;
        nameKatakana: string | null | undefined;
        nameRoman: string | null | undefined;
        nameShort: string | null | undefined;
        nameChinese: string | null | undefined;
        nameKorean: string | null | undefined;
        transportType: TransportType | null | undefined;
        company:
          | {
              __typename: 'Company';
              id: number | null | undefined;
              nameEnglishShort: string | null | undefined;
              nameKatakana: string | null | undefined;
              nameShort: string | null | undefined;
            }
          | null
          | undefined;
        lineSymbols:
          | Array<{
              __typename: 'LineSymbol';
              color: string | null | undefined;
              shape: string | null | undefined;
              symbol: string | null | undefined;
            }>
          | null
          | undefined;
        station:
          | {
              __typename: 'StationNested';
              id: number | null | undefined;
              groupId: number | null | undefined;
              platformCode: string | null | undefined;
              name: string | null | undefined;
              nameRoman: string | null | undefined;
              nameChinese: string | null | undefined;
              nameKorean: string | null | undefined;
              hasTrainTypes: boolean | null | undefined;
              stationNumbers:
                | Array<{
                    __typename: 'StationNumber';
                    lineSymbol: string | null | undefined;
                    lineSymbolColor: string | null | undefined;
                    lineSymbolShape: string | null | undefined;
                    stationNumber: string | null | undefined;
                  }>
                | null
                | undefined;
            }
          | null
          | undefined;
        nameTtsSegments:
          | Array<{
              __typename: 'TtsSegment';
              alphabet: TtsAlphabet | null | undefined;
              fallbackText: string | null | undefined;
              lang: string | null | undefined;
              pronunciation: string | null | undefined;
              separator: string | null | undefined;
              surface: string | null | undefined;
            }>
          | null
          | undefined;
      }
    | null
    | undefined;
  lines:
    | Array<{
        __typename: 'LineNested';
        id: number | null | undefined;
        color: string | null | undefined;
        lineType: LineType | null | undefined;
        nameKatakana: string | null | undefined;
        nameRoman: string | null | undefined;
        nameShort: string | null | undefined;
        nameChinese: string | null | undefined;
        nameKorean: string | null | undefined;
        transportType: TransportType | null | undefined;
        company:
          | {
              __typename: 'Company';
              id: number | null | undefined;
              nameEnglishShort: string | null | undefined;
              nameKatakana: string | null | undefined;
              nameShort: string | null | undefined;
            }
          | null
          | undefined;
        lineSymbols:
          | Array<{
              __typename: 'LineSymbol';
              color: string | null | undefined;
              shape: string | null | undefined;
              symbol: string | null | undefined;
            }>
          | null
          | undefined;
        station:
          | {
              __typename: 'StationNested';
              id: number | null | undefined;
              groupId: number | null | undefined;
              platformCode: string | null | undefined;
              name: string | null | undefined;
              nameRoman: string | null | undefined;
              nameChinese: string | null | undefined;
              nameKorean: string | null | undefined;
              hasTrainTypes: boolean | null | undefined;
              stationNumbers:
                | Array<{
                    __typename: 'StationNumber';
                    lineSymbol: string | null | undefined;
                    lineSymbolColor: string | null | undefined;
                    lineSymbolShape: string | null | undefined;
                    stationNumber: string | null | undefined;
                  }>
                | null
                | undefined;
            }
          | null
          | undefined;
        nameTtsSegments:
          | Array<{
              __typename: 'TtsSegment';
              alphabet: TtsAlphabet | null | undefined;
              fallbackText: string | null | undefined;
              lang: string | null | undefined;
              pronunciation: string | null | undefined;
              separator: string | null | undefined;
              surface: string | null | undefined;
            }>
          | null
          | undefined;
      }>
    | null
    | undefined;
  trainType:
    | {
        __typename: 'TrainTypeNested';
        id: number | null | undefined;
        typeId: number | null | undefined;
        groupId: number | null | undefined;
        name: string | null | undefined;
        nameKatakana: string | null | undefined;
        nameRoman: string | null | undefined;
        nameRomanIpa: string | null | undefined;
        nameChinese: string | null | undefined;
        nameKorean: string | null | undefined;
        color: string | null | undefined;
        direction: TrainDirection | null | undefined;
        kind: TrainTypeKind | null | undefined;
        nameTtsSegments:
          | Array<{
              __typename: 'TtsSegment';
              alphabet: TtsAlphabet | null | undefined;
              fallbackText: string | null | undefined;
              lang: string | null | undefined;
              pronunciation: string | null | undefined;
              separator: string | null | undefined;
              surface: string | null | undefined;
            }>
          | null
          | undefined;
        line:
          | {
              __typename: 'LineNested';
              id: number | null | undefined;
              color: string | null | undefined;
              lineType: LineType | null | undefined;
              nameFull: string | null | undefined;
              nameKatakana: string | null | undefined;
              nameRoman: string | null | undefined;
              nameRomanIpa: string | null | undefined;
              nameShort: string | null | undefined;
              nameChinese: string | null | undefined;
              nameKorean: string | null | undefined;
              status: OperationStatus | null | undefined;
              transportType: TransportType | null | undefined;
              company:
                | {
                    __typename: 'Company';
                    id: number | null | undefined;
                    nameEnglishShort: string | null | undefined;
                    nameKatakana: string | null | undefined;
                    nameShort: string | null | undefined;
                  }
                | null
                | undefined;
              lineSymbols:
                | Array<{
                    __typename: 'LineSymbol';
                    color: string | null | undefined;
                    shape: string | null | undefined;
                    symbol: string | null | undefined;
                  }>
                | null
                | undefined;
              station:
                | {
                    __typename: 'StationNested';
                    id: number | null | undefined;
                    groupId: number | null | undefined;
                    name: string | null | undefined;
                    nameRoman: string | null | undefined;
                    nameRomanIpa: string | null | undefined;
                    nameChinese: string | null | undefined;
                    nameKorean: string | null | undefined;
                    hasTrainTypes: boolean | null | undefined;
                    nameTtsSegments:
                      | Array<{
                          __typename: 'TtsSegment';
                          alphabet: TtsAlphabet | null | undefined;
                          fallbackText: string | null | undefined;
                          lang: string | null | undefined;
                          pronunciation: string | null | undefined;
                          separator: string | null | undefined;
                          surface: string | null | undefined;
                        }>
                      | null
                      | undefined;
                    stationNumbers:
                      | Array<{
                          __typename: 'StationNumber';
                          lineSymbol: string | null | undefined;
                          lineSymbolColor: string | null | undefined;
                          lineSymbolShape: string | null | undefined;
                          stationNumber: string | null | undefined;
                        }>
                      | null
                      | undefined;
                  }
                | null
                | undefined;
              trainType:
                | {
                    __typename: 'TrainTypeNested';
                    id: number | null | undefined;
                    typeId: number | null | undefined;
                    groupId: number | null | undefined;
                    name: string | null | undefined;
                    nameKatakana: string | null | undefined;
                    nameRoman: string | null | undefined;
                    nameRomanIpa: string | null | undefined;
                    nameChinese: string | null | undefined;
                    nameKorean: string | null | undefined;
                    color: string | null | undefined;
                    direction: TrainDirection | null | undefined;
                    kind: TrainTypeKind | null | undefined;
                    nameTtsSegments:
                      | Array<{
                          __typename: 'TtsSegment';
                          alphabet: TtsAlphabet | null | undefined;
                          fallbackText: string | null | undefined;
                          lang: string | null | undefined;
                          pronunciation: string | null | undefined;
                          separator: string | null | undefined;
                          surface: string | null | undefined;
                        }>
                      | null
                      | undefined;
                  }
                | null
                | undefined;
              nameTtsSegments:
                | Array<{
                    __typename: 'TtsSegment';
                    alphabet: TtsAlphabet | null | undefined;
                    fallbackText: string | null | undefined;
                    lang: string | null | undefined;
                    pronunciation: string | null | undefined;
                    separator: string | null | undefined;
                    surface: string | null | undefined;
                  }>
                | null
                | undefined;
            }
          | null
          | undefined;
        lines:
          | Array<{
              __typename: 'LineNested';
              id: number | null | undefined;
              color: string | null | undefined;
              lineType: LineType | null | undefined;
              nameFull: string | null | undefined;
              nameKatakana: string | null | undefined;
              nameRoman: string | null | undefined;
              nameRomanIpa: string | null | undefined;
              nameShort: string | null | undefined;
              nameChinese: string | null | undefined;
              nameKorean: string | null | undefined;
              status: OperationStatus | null | undefined;
              transportType: TransportType | null | undefined;
              company:
                | {
                    __typename: 'Company';
                    id: number | null | undefined;
                    nameEnglishShort: string | null | undefined;
                    nameKatakana: string | null | undefined;
                    nameShort: string | null | undefined;
                  }
                | null
                | undefined;
              lineSymbols:
                | Array<{
                    __typename: 'LineSymbol';
                    color: string | null | undefined;
                    shape: string | null | undefined;
                    symbol: string | null | undefined;
                  }>
                | null
                | undefined;
              station:
                | {
                    __typename: 'StationNested';
                    id: number | null | undefined;
                    groupId: number | null | undefined;
                    name: string | null | undefined;
                    nameRoman: string | null | undefined;
                    nameRomanIpa: string | null | undefined;
                    nameChinese: string | null | undefined;
                    nameKorean: string | null | undefined;
                    hasTrainTypes: boolean | null | undefined;
                    nameTtsSegments:
                      | Array<{
                          __typename: 'TtsSegment';
                          alphabet: TtsAlphabet | null | undefined;
                          fallbackText: string | null | undefined;
                          lang: string | null | undefined;
                          pronunciation: string | null | undefined;
                          separator: string | null | undefined;
                          surface: string | null | undefined;
                        }>
                      | null
                      | undefined;
                    stationNumbers:
                      | Array<{
                          __typename: 'StationNumber';
                          lineSymbol: string | null | undefined;
                          lineSymbolColor: string | null | undefined;
                          lineSymbolShape: string | null | undefined;
                          stationNumber: string | null | undefined;
                        }>
                      | null
                      | undefined;
                  }
                | null
                | undefined;
              trainType:
                | {
                    __typename: 'TrainTypeNested';
                    id: number | null | undefined;
                    typeId: number | null | undefined;
                    groupId: number | null | undefined;
                    name: string | null | undefined;
                    nameKatakana: string | null | undefined;
                    nameRoman: string | null | undefined;
                    nameRomanIpa: string | null | undefined;
                    nameChinese: string | null | undefined;
                    nameKorean: string | null | undefined;
                    color: string | null | undefined;
                    direction: TrainDirection | null | undefined;
                    kind: TrainTypeKind | null | undefined;
                    nameTtsSegments:
                      | Array<{
                          __typename: 'TtsSegment';
                          alphabet: TtsAlphabet | null | undefined;
                          fallbackText: string | null | undefined;
                          lang: string | null | undefined;
                          pronunciation: string | null | undefined;
                          separator: string | null | undefined;
                          surface: string | null | undefined;
                        }>
                      | null
                      | undefined;
                  }
                | null
                | undefined;
              nameTtsSegments:
                | Array<{
                    __typename: 'TtsSegment';
                    alphabet: TtsAlphabet | null | undefined;
                    fallbackText: string | null | undefined;
                    lang: string | null | undefined;
                    pronunciation: string | null | undefined;
                    separator: string | null | undefined;
                    surface: string | null | undefined;
                  }>
                | null
                | undefined;
            }>
          | null
          | undefined;
      }
    | null
    | undefined;
};

export type GetNearbyBusStopsQueryVariables = Exact<{
  latitude: number;
  longitude: number;
}>;

export type GetNearbyBusStopsQuery = {
  nearbyBusStops: Array<{
    __typename: 'Station';
    line:
      | {
          __typename: 'LineNested';
          id: number | null | undefined;
          color: string | null | undefined;
          lineType: LineType | null | undefined;
          nameKatakana: string | null | undefined;
          nameRoman: string | null | undefined;
          nameShort: string | null | undefined;
          nameChinese: string | null | undefined;
          nameKorean: string | null | undefined;
          transportType: TransportType | null | undefined;
          company:
            | {
                __typename: 'Company';
                id: number | null | undefined;
                nameEnglishShort: string | null | undefined;
                nameKatakana: string | null | undefined;
                nameShort: string | null | undefined;
              }
            | null
            | undefined;
          lineSymbols:
            | Array<{
                __typename: 'LineSymbol';
                color: string | null | undefined;
                shape: string | null | undefined;
                symbol: string | null | undefined;
              }>
            | null
            | undefined;
          station:
            | {
                __typename: 'StationNested';
                id: number | null | undefined;
                groupId: number | null | undefined;
                platformCode: string | null | undefined;
                name: string | null | undefined;
                nameRoman: string | null | undefined;
                nameChinese: string | null | undefined;
                nameKorean: string | null | undefined;
                hasTrainTypes: boolean | null | undefined;
                stationNumbers:
                  | Array<{
                      __typename: 'StationNumber';
                      lineSymbol: string | null | undefined;
                      lineSymbolColor: string | null | undefined;
                      lineSymbolShape: string | null | undefined;
                      stationNumber: string | null | undefined;
                    }>
                  | null
                  | undefined;
              }
            | null
            | undefined;
          nameTtsSegments:
            | Array<{
                __typename: 'TtsSegment';
                alphabet: TtsAlphabet | null | undefined;
                fallbackText: string | null | undefined;
                lang: string | null | undefined;
                pronunciation: string | null | undefined;
                separator: string | null | undefined;
                surface: string | null | undefined;
              }>
            | null
            | undefined;
        }
      | null
      | undefined;
  }>;
};

export type GetStationsNearbyQueryVariables = Exact<{
  latitude: Scalars['Float']['input'];
  longitude: Scalars['Float']['input'];
  limit: InputMaybe<Scalars['Int']['input']>;
  transportType: InputMaybe<TransportType>;
}>;

export type GetStationsNearbyQuery = {
  stationsNearby: Array<{
    __typename: 'Station';
    id: number | null | undefined;
    groupId: number | null | undefined;
    name: string | null | undefined;
    nameKatakana: string | null | undefined;
    nameRoman: string | null | undefined;
    nameChinese: string | null | undefined;
    nameKorean: string | null | undefined;
    threeLetterCode: string | null | undefined;
    platformCode: string | null | undefined;
    latitude: number | null | undefined;
    longitude: number | null | undefined;
    prefectureId: number | null | undefined;
    hasTrainTypes: boolean | null | undefined;
    stopCondition: StopCondition | null | undefined;
    nameTtsSegments:
      | Array<{
          __typename: 'TtsSegment';
          alphabet: TtsAlphabet | null | undefined;
          fallbackText: string | null | undefined;
          lang: string | null | undefined;
          pronunciation: string | null | undefined;
          separator: string | null | undefined;
          surface: string | null | undefined;
        }>
      | null
      | undefined;
    stationNumbers:
      | Array<{
          __typename: 'StationNumber';
          lineSymbol: string | null | undefined;
          lineSymbolColor: string | null | undefined;
          lineSymbolShape: string | null | undefined;
          stationNumber: string | null | undefined;
        }>
      | null
      | undefined;
    line:
      | {
          __typename: 'LineNested';
          id: number | null | undefined;
          color: string | null | undefined;
          lineType: LineType | null | undefined;
          nameKatakana: string | null | undefined;
          nameRoman: string | null | undefined;
          nameShort: string | null | undefined;
          nameChinese: string | null | undefined;
          nameKorean: string | null | undefined;
          transportType: TransportType | null | undefined;
          company:
            | {
                __typename: 'Company';
                id: number | null | undefined;
                nameEnglishShort: string | null | undefined;
                nameKatakana: string | null | undefined;
                nameShort: string | null | undefined;
              }
            | null
            | undefined;
          lineSymbols:
            | Array<{
                __typename: 'LineSymbol';
                color: string | null | undefined;
                shape: string | null | undefined;
                symbol: string | null | undefined;
              }>
            | null
            | undefined;
          station:
            | {
                __typename: 'StationNested';
                id: number | null | undefined;
                groupId: number | null | undefined;
                platformCode: string | null | undefined;
                name: string | null | undefined;
                nameRoman: string | null | undefined;
                nameChinese: string | null | undefined;
                nameKorean: string | null | undefined;
                hasTrainTypes: boolean | null | undefined;
                stationNumbers:
                  | Array<{
                      __typename: 'StationNumber';
                      lineSymbol: string | null | undefined;
                      lineSymbolColor: string | null | undefined;
                      lineSymbolShape: string | null | undefined;
                      stationNumber: string | null | undefined;
                    }>
                  | null
                  | undefined;
              }
            | null
            | undefined;
          nameTtsSegments:
            | Array<{
                __typename: 'TtsSegment';
                alphabet: TtsAlphabet | null | undefined;
                fallbackText: string | null | undefined;
                lang: string | null | undefined;
                pronunciation: string | null | undefined;
                separator: string | null | undefined;
                surface: string | null | undefined;
              }>
            | null
            | undefined;
        }
      | null
      | undefined;
    lines:
      | Array<{
          __typename: 'LineNested';
          id: number | null | undefined;
          color: string | null | undefined;
          lineType: LineType | null | undefined;
          nameKatakana: string | null | undefined;
          nameRoman: string | null | undefined;
          nameShort: string | null | undefined;
          nameChinese: string | null | undefined;
          nameKorean: string | null | undefined;
          transportType: TransportType | null | undefined;
          company:
            | {
                __typename: 'Company';
                id: number | null | undefined;
                nameEnglishShort: string | null | undefined;
                nameKatakana: string | null | undefined;
                nameShort: string | null | undefined;
              }
            | null
            | undefined;
          lineSymbols:
            | Array<{
                __typename: 'LineSymbol';
                color: string | null | undefined;
                shape: string | null | undefined;
                symbol: string | null | undefined;
              }>
            | null
            | undefined;
          station:
            | {
                __typename: 'StationNested';
                id: number | null | undefined;
                groupId: number | null | undefined;
                platformCode: string | null | undefined;
                name: string | null | undefined;
                nameRoman: string | null | undefined;
                nameChinese: string | null | undefined;
                nameKorean: string | null | undefined;
                hasTrainTypes: boolean | null | undefined;
                stationNumbers:
                  | Array<{
                      __typename: 'StationNumber';
                      lineSymbol: string | null | undefined;
                      lineSymbolColor: string | null | undefined;
                      lineSymbolShape: string | null | undefined;
                      stationNumber: string | null | undefined;
                    }>
                  | null
                  | undefined;
              }
            | null
            | undefined;
          nameTtsSegments:
            | Array<{
                __typename: 'TtsSegment';
                alphabet: TtsAlphabet | null | undefined;
                fallbackText: string | null | undefined;
                lang: string | null | undefined;
                pronunciation: string | null | undefined;
                separator: string | null | undefined;
                surface: string | null | undefined;
              }>
            | null
            | undefined;
        }>
      | null
      | undefined;
    trainType:
      | {
          __typename: 'TrainTypeNested';
          id: number | null | undefined;
          typeId: number | null | undefined;
          groupId: number | null | undefined;
          name: string | null | undefined;
          nameKatakana: string | null | undefined;
          nameRoman: string | null | undefined;
          nameRomanIpa: string | null | undefined;
          nameChinese: string | null | undefined;
          nameKorean: string | null | undefined;
          color: string | null | undefined;
          direction: TrainDirection | null | undefined;
          kind: TrainTypeKind | null | undefined;
          nameTtsSegments:
            | Array<{
                __typename: 'TtsSegment';
                alphabet: TtsAlphabet | null | undefined;
                fallbackText: string | null | undefined;
                lang: string | null | undefined;
                pronunciation: string | null | undefined;
                separator: string | null | undefined;
                surface: string | null | undefined;
              }>
            | null
            | undefined;
          line:
            | {
                __typename: 'LineNested';
                id: number | null | undefined;
                color: string | null | undefined;
                lineType: LineType | null | undefined;
                nameFull: string | null | undefined;
                nameKatakana: string | null | undefined;
                nameRoman: string | null | undefined;
                nameRomanIpa: string | null | undefined;
                nameShort: string | null | undefined;
                nameChinese: string | null | undefined;
                nameKorean: string | null | undefined;
                status: OperationStatus | null | undefined;
                transportType: TransportType | null | undefined;
                company:
                  | {
                      __typename: 'Company';
                      id: number | null | undefined;
                      nameEnglishShort: string | null | undefined;
                      nameKatakana: string | null | undefined;
                      nameShort: string | null | undefined;
                    }
                  | null
                  | undefined;
                lineSymbols:
                  | Array<{
                      __typename: 'LineSymbol';
                      color: string | null | undefined;
                      shape: string | null | undefined;
                      symbol: string | null | undefined;
                    }>
                  | null
                  | undefined;
                station:
                  | {
                      __typename: 'StationNested';
                      id: number | null | undefined;
                      groupId: number | null | undefined;
                      name: string | null | undefined;
                      nameRoman: string | null | undefined;
                      nameRomanIpa: string | null | undefined;
                      nameChinese: string | null | undefined;
                      nameKorean: string | null | undefined;
                      hasTrainTypes: boolean | null | undefined;
                      nameTtsSegments:
                        | Array<{
                            __typename: 'TtsSegment';
                            alphabet: TtsAlphabet | null | undefined;
                            fallbackText: string | null | undefined;
                            lang: string | null | undefined;
                            pronunciation: string | null | undefined;
                            separator: string | null | undefined;
                            surface: string | null | undefined;
                          }>
                        | null
                        | undefined;
                      stationNumbers:
                        | Array<{
                            __typename: 'StationNumber';
                            lineSymbol: string | null | undefined;
                            lineSymbolColor: string | null | undefined;
                            lineSymbolShape: string | null | undefined;
                            stationNumber: string | null | undefined;
                          }>
                        | null
                        | undefined;
                    }
                  | null
                  | undefined;
                trainType:
                  | {
                      __typename: 'TrainTypeNested';
                      id: number | null | undefined;
                      typeId: number | null | undefined;
                      groupId: number | null | undefined;
                      name: string | null | undefined;
                      nameKatakana: string | null | undefined;
                      nameRoman: string | null | undefined;
                      nameRomanIpa: string | null | undefined;
                      nameChinese: string | null | undefined;
                      nameKorean: string | null | undefined;
                      color: string | null | undefined;
                      direction: TrainDirection | null | undefined;
                      kind: TrainTypeKind | null | undefined;
                      nameTtsSegments:
                        | Array<{
                            __typename: 'TtsSegment';
                            alphabet: TtsAlphabet | null | undefined;
                            fallbackText: string | null | undefined;
                            lang: string | null | undefined;
                            pronunciation: string | null | undefined;
                            separator: string | null | undefined;
                            surface: string | null | undefined;
                          }>
                        | null
                        | undefined;
                    }
                  | null
                  | undefined;
                nameTtsSegments:
                  | Array<{
                      __typename: 'TtsSegment';
                      alphabet: TtsAlphabet | null | undefined;
                      fallbackText: string | null | undefined;
                      lang: string | null | undefined;
                      pronunciation: string | null | undefined;
                      separator: string | null | undefined;
                      surface: string | null | undefined;
                    }>
                  | null
                  | undefined;
              }
            | null
            | undefined;
          lines:
            | Array<{
                __typename: 'LineNested';
                id: number | null | undefined;
                color: string | null | undefined;
                lineType: LineType | null | undefined;
                nameFull: string | null | undefined;
                nameKatakana: string | null | undefined;
                nameRoman: string | null | undefined;
                nameRomanIpa: string | null | undefined;
                nameShort: string | null | undefined;
                nameChinese: string | null | undefined;
                nameKorean: string | null | undefined;
                status: OperationStatus | null | undefined;
                transportType: TransportType | null | undefined;
                company:
                  | {
                      __typename: 'Company';
                      id: number | null | undefined;
                      nameEnglishShort: string | null | undefined;
                      nameKatakana: string | null | undefined;
                      nameShort: string | null | undefined;
                    }
                  | null
                  | undefined;
                lineSymbols:
                  | Array<{
                      __typename: 'LineSymbol';
                      color: string | null | undefined;
                      shape: string | null | undefined;
                      symbol: string | null | undefined;
                    }>
                  | null
                  | undefined;
                station:
                  | {
                      __typename: 'StationNested';
                      id: number | null | undefined;
                      groupId: number | null | undefined;
                      name: string | null | undefined;
                      nameRoman: string | null | undefined;
                      nameRomanIpa: string | null | undefined;
                      nameChinese: string | null | undefined;
                      nameKorean: string | null | undefined;
                      hasTrainTypes: boolean | null | undefined;
                      nameTtsSegments:
                        | Array<{
                            __typename: 'TtsSegment';
                            alphabet: TtsAlphabet | null | undefined;
                            fallbackText: string | null | undefined;
                            lang: string | null | undefined;
                            pronunciation: string | null | undefined;
                            separator: string | null | undefined;
                            surface: string | null | undefined;
                          }>
                        | null
                        | undefined;
                      stationNumbers:
                        | Array<{
                            __typename: 'StationNumber';
                            lineSymbol: string | null | undefined;
                            lineSymbolColor: string | null | undefined;
                            lineSymbolShape: string | null | undefined;
                            stationNumber: string | null | undefined;
                          }>
                        | null
                        | undefined;
                    }
                  | null
                  | undefined;
                trainType:
                  | {
                      __typename: 'TrainTypeNested';
                      id: number | null | undefined;
                      typeId: number | null | undefined;
                      groupId: number | null | undefined;
                      name: string | null | undefined;
                      nameKatakana: string | null | undefined;
                      nameRoman: string | null | undefined;
                      nameRomanIpa: string | null | undefined;
                      nameChinese: string | null | undefined;
                      nameKorean: string | null | undefined;
                      color: string | null | undefined;
                      direction: TrainDirection | null | undefined;
                      kind: TrainTypeKind | null | undefined;
                      nameTtsSegments:
                        | Array<{
                            __typename: 'TtsSegment';
                            alphabet: TtsAlphabet | null | undefined;
                            fallbackText: string | null | undefined;
                            lang: string | null | undefined;
                            pronunciation: string | null | undefined;
                            separator: string | null | undefined;
                            surface: string | null | undefined;
                          }>
                        | null
                        | undefined;
                    }
                  | null
                  | undefined;
                nameTtsSegments:
                  | Array<{
                      __typename: 'TtsSegment';
                      alphabet: TtsAlphabet | null | undefined;
                      fallbackText: string | null | undefined;
                      lang: string | null | undefined;
                      pronunciation: string | null | undefined;
                      separator: string | null | undefined;
                      surface: string | null | undefined;
                    }>
                  | null
                  | undefined;
              }>
            | null
            | undefined;
        }
      | null
      | undefined;
  }>;
};

export type StationPresetFieldsFragment = {
  __typename: 'Station';
  id: number | null | undefined;
  groupId: number | null | undefined;
  name: string | null | undefined;
  nameRoman: string | null | undefined;
  nameRomanIpa: string | null | undefined;
  stationNumbers:
    | Array<{
        __typename: 'StationNumber';
        lineSymbol: string | null | undefined;
        lineSymbolColor: string | null | undefined;
        lineSymbolShape: string | null | undefined;
        stationNumber: string | null | undefined;
      }>
    | null
    | undefined;
  trainType:
    | {
        __typename: 'TrainTypeNested';
        groupId: number | null | undefined;
        kind: TrainTypeKind | null | undefined;
        name: string | null | undefined;
        nameRoman: string | null | undefined;
      }
    | null
    | undefined;
  line:
    | {
        __typename: 'LineNested';
        id: number | null | undefined;
        color: string | null | undefined;
        lineType: LineType | null | undefined;
        nameShort: string | null | undefined;
        nameFull: string | null | undefined;
        nameRoman: string | null | undefined;
        nameRomanIpa: string | null | undefined;
        lineSymbols:
          | Array<{
              __typename: 'LineSymbol';
              color: string | null | undefined;
              shape: string | null | undefined;
              symbol: string | null | undefined;
            }>
          | null
          | undefined;
        station:
          | {
              __typename: 'StationNested';
              id: number | null | undefined;
              stationNumbers:
                | Array<{
                    __typename: 'StationNumber';
                    lineSymbol: string | null | undefined;
                    stationNumber: string | null | undefined;
                  }>
                | null
                | undefined;
            }
          | null
          | undefined;
        company:
          | { __typename: 'Company'; id: number | null | undefined }
          | null
          | undefined;
      }
    | null
    | undefined;
};

export type GetLineListStationsPresetQueryVariables = Exact<{
  lineIds: Array<Scalars['Int']['input']> | Scalars['Int']['input'];
}>;

export type GetLineListStationsPresetQuery = {
  lineListStations: Array<{
    __typename: 'Station';
    id: number | null | undefined;
    groupId: number | null | undefined;
    name: string | null | undefined;
    nameRoman: string | null | undefined;
    nameRomanIpa: string | null | undefined;
    stationNumbers:
      | Array<{
          __typename: 'StationNumber';
          lineSymbol: string | null | undefined;
          lineSymbolColor: string | null | undefined;
          lineSymbolShape: string | null | undefined;
          stationNumber: string | null | undefined;
        }>
      | null
      | undefined;
    trainType:
      | {
          __typename: 'TrainTypeNested';
          groupId: number | null | undefined;
          kind: TrainTypeKind | null | undefined;
          name: string | null | undefined;
          nameRoman: string | null | undefined;
        }
      | null
      | undefined;
    line:
      | {
          __typename: 'LineNested';
          id: number | null | undefined;
          color: string | null | undefined;
          lineType: LineType | null | undefined;
          nameShort: string | null | undefined;
          nameFull: string | null | undefined;
          nameRoman: string | null | undefined;
          nameRomanIpa: string | null | undefined;
          lineSymbols:
            | Array<{
                __typename: 'LineSymbol';
                color: string | null | undefined;
                shape: string | null | undefined;
                symbol: string | null | undefined;
              }>
            | null
            | undefined;
          station:
            | {
                __typename: 'StationNested';
                id: number | null | undefined;
                stationNumbers:
                  | Array<{
                      __typename: 'StationNumber';
                      lineSymbol: string | null | undefined;
                      stationNumber: string | null | undefined;
                    }>
                  | null
                  | undefined;
              }
            | null
            | undefined;
          company:
            | { __typename: 'Company'; id: number | null | undefined }
            | null
            | undefined;
        }
      | null
      | undefined;
  }>;
};

export type GetLineGroupListStationsPresetQueryVariables = Exact<{
  lineGroupIds: Array<Scalars['Int']['input']> | Scalars['Int']['input'];
}>;

export type GetLineGroupListStationsPresetQuery = {
  lineGroupListStations: Array<{
    __typename: 'Station';
    id: number | null | undefined;
    groupId: number | null | undefined;
    name: string | null | undefined;
    nameRoman: string | null | undefined;
    nameRomanIpa: string | null | undefined;
    stationNumbers:
      | Array<{
          __typename: 'StationNumber';
          lineSymbol: string | null | undefined;
          lineSymbolColor: string | null | undefined;
          lineSymbolShape: string | null | undefined;
          stationNumber: string | null | undefined;
        }>
      | null
      | undefined;
    trainType:
      | {
          __typename: 'TrainTypeNested';
          groupId: number | null | undefined;
          kind: TrainTypeKind | null | undefined;
          name: string | null | undefined;
          nameRoman: string | null | undefined;
        }
      | null
      | undefined;
    line:
      | {
          __typename: 'LineNested';
          id: number | null | undefined;
          color: string | null | undefined;
          lineType: LineType | null | undefined;
          nameShort: string | null | undefined;
          nameFull: string | null | undefined;
          nameRoman: string | null | undefined;
          nameRomanIpa: string | null | undefined;
          lineSymbols:
            | Array<{
                __typename: 'LineSymbol';
                color: string | null | undefined;
                shape: string | null | undefined;
                symbol: string | null | undefined;
              }>
            | null
            | undefined;
          station:
            | {
                __typename: 'StationNested';
                id: number | null | undefined;
                stationNumbers:
                  | Array<{
                      __typename: 'StationNumber';
                      lineSymbol: string | null | undefined;
                      stationNumber: string | null | undefined;
                    }>
                  | null
                  | undefined;
              }
            | null
            | undefined;
          company:
            | { __typename: 'Company'; id: number | null | undefined }
            | null
            | undefined;
        }
      | null
      | undefined;
  }>;
};

export type StationLightFieldsFragment = {
  __typename: 'Station';
  id: number | null | undefined;
  groupId: number | null | undefined;
  name: string | null | undefined;
  nameRoman: string | null | undefined;
  nameRomanIpa: string | null | undefined;
  nameChinese: string | null | undefined;
  nameKorean: string | null | undefined;
  line:
    | { __typename: 'LineNested'; id: number | null | undefined }
    | null
    | undefined;
};

export type GetLineListStationsLightQueryVariables = Exact<{
  lineIds: Array<Scalars['Int']['input']> | Scalars['Int']['input'];
}>;

export type GetLineListStationsLightQuery = {
  lineListStations: Array<{
    __typename: 'Station';
    id: number | null | undefined;
    groupId: number | null | undefined;
    name: string | null | undefined;
    nameRoman: string | null | undefined;
    nameRomanIpa: string | null | undefined;
    nameChinese: string | null | undefined;
    nameKorean: string | null | undefined;
    line:
      | { __typename: 'LineNested'; id: number | null | undefined }
      | null
      | undefined;
  }>;
};

export type GetLineListStationsQueryVariables = Exact<{
  lineIds: Array<Scalars['Int']['input']> | Scalars['Int']['input'];
}>;

export type GetLineListStationsQuery = {
  lineListStations: Array<{
    __typename: 'Station';
    id: number | null | undefined;
    groupId: number | null | undefined;
    name: string | null | undefined;
    nameKatakana: string | null | undefined;
    nameRoman: string | null | undefined;
    nameChinese: string | null | undefined;
    nameKorean: string | null | undefined;
    threeLetterCode: string | null | undefined;
    platformCode: string | null | undefined;
    latitude: number | null | undefined;
    longitude: number | null | undefined;
    prefectureId: number | null | undefined;
    hasTrainTypes: boolean | null | undefined;
    stopCondition: StopCondition | null | undefined;
    nameTtsSegments:
      | Array<{
          __typename: 'TtsSegment';
          alphabet: TtsAlphabet | null | undefined;
          fallbackText: string | null | undefined;
          lang: string | null | undefined;
          pronunciation: string | null | undefined;
          separator: string | null | undefined;
          surface: string | null | undefined;
        }>
      | null
      | undefined;
    stationNumbers:
      | Array<{
          __typename: 'StationNumber';
          lineSymbol: string | null | undefined;
          lineSymbolColor: string | null | undefined;
          lineSymbolShape: string | null | undefined;
          stationNumber: string | null | undefined;
        }>
      | null
      | undefined;
    line:
      | {
          __typename: 'LineNested';
          id: number | null | undefined;
          color: string | null | undefined;
          lineType: LineType | null | undefined;
          nameKatakana: string | null | undefined;
          nameRoman: string | null | undefined;
          nameShort: string | null | undefined;
          nameChinese: string | null | undefined;
          nameKorean: string | null | undefined;
          transportType: TransportType | null | undefined;
          company:
            | {
                __typename: 'Company';
                id: number | null | undefined;
                nameEnglishShort: string | null | undefined;
                nameKatakana: string | null | undefined;
                nameShort: string | null | undefined;
              }
            | null
            | undefined;
          lineSymbols:
            | Array<{
                __typename: 'LineSymbol';
                color: string | null | undefined;
                shape: string | null | undefined;
                symbol: string | null | undefined;
              }>
            | null
            | undefined;
          station:
            | {
                __typename: 'StationNested';
                id: number | null | undefined;
                groupId: number | null | undefined;
                platformCode: string | null | undefined;
                name: string | null | undefined;
                nameRoman: string | null | undefined;
                nameChinese: string | null | undefined;
                nameKorean: string | null | undefined;
                hasTrainTypes: boolean | null | undefined;
                stationNumbers:
                  | Array<{
                      __typename: 'StationNumber';
                      lineSymbol: string | null | undefined;
                      lineSymbolColor: string | null | undefined;
                      lineSymbolShape: string | null | undefined;
                      stationNumber: string | null | undefined;
                    }>
                  | null
                  | undefined;
              }
            | null
            | undefined;
          nameTtsSegments:
            | Array<{
                __typename: 'TtsSegment';
                alphabet: TtsAlphabet | null | undefined;
                fallbackText: string | null | undefined;
                lang: string | null | undefined;
                pronunciation: string | null | undefined;
                separator: string | null | undefined;
                surface: string | null | undefined;
              }>
            | null
            | undefined;
        }
      | null
      | undefined;
    lines:
      | Array<{
          __typename: 'LineNested';
          id: number | null | undefined;
          color: string | null | undefined;
          lineType: LineType | null | undefined;
          nameKatakana: string | null | undefined;
          nameRoman: string | null | undefined;
          nameShort: string | null | undefined;
          nameChinese: string | null | undefined;
          nameKorean: string | null | undefined;
          transportType: TransportType | null | undefined;
          company:
            | {
                __typename: 'Company';
                id: number | null | undefined;
                nameEnglishShort: string | null | undefined;
                nameKatakana: string | null | undefined;
                nameShort: string | null | undefined;
              }
            | null
            | undefined;
          lineSymbols:
            | Array<{
                __typename: 'LineSymbol';
                color: string | null | undefined;
                shape: string | null | undefined;
                symbol: string | null | undefined;
              }>
            | null
            | undefined;
          station:
            | {
                __typename: 'StationNested';
                id: number | null | undefined;
                groupId: number | null | undefined;
                platformCode: string | null | undefined;
                name: string | null | undefined;
                nameRoman: string | null | undefined;
                nameChinese: string | null | undefined;
                nameKorean: string | null | undefined;
                hasTrainTypes: boolean | null | undefined;
                stationNumbers:
                  | Array<{
                      __typename: 'StationNumber';
                      lineSymbol: string | null | undefined;
                      lineSymbolColor: string | null | undefined;
                      lineSymbolShape: string | null | undefined;
                      stationNumber: string | null | undefined;
                    }>
                  | null
                  | undefined;
              }
            | null
            | undefined;
          nameTtsSegments:
            | Array<{
                __typename: 'TtsSegment';
                alphabet: TtsAlphabet | null | undefined;
                fallbackText: string | null | undefined;
                lang: string | null | undefined;
                pronunciation: string | null | undefined;
                separator: string | null | undefined;
                surface: string | null | undefined;
              }>
            | null
            | undefined;
        }>
      | null
      | undefined;
    trainType:
      | {
          __typename: 'TrainTypeNested';
          id: number | null | undefined;
          typeId: number | null | undefined;
          groupId: number | null | undefined;
          name: string | null | undefined;
          nameKatakana: string | null | undefined;
          nameRoman: string | null | undefined;
          nameRomanIpa: string | null | undefined;
          nameChinese: string | null | undefined;
          nameKorean: string | null | undefined;
          color: string | null | undefined;
          direction: TrainDirection | null | undefined;
          kind: TrainTypeKind | null | undefined;
          nameTtsSegments:
            | Array<{
                __typename: 'TtsSegment';
                alphabet: TtsAlphabet | null | undefined;
                fallbackText: string | null | undefined;
                lang: string | null | undefined;
                pronunciation: string | null | undefined;
                separator: string | null | undefined;
                surface: string | null | undefined;
              }>
            | null
            | undefined;
          line:
            | {
                __typename: 'LineNested';
                id: number | null | undefined;
                color: string | null | undefined;
                lineType: LineType | null | undefined;
                nameFull: string | null | undefined;
                nameKatakana: string | null | undefined;
                nameRoman: string | null | undefined;
                nameRomanIpa: string | null | undefined;
                nameShort: string | null | undefined;
                nameChinese: string | null | undefined;
                nameKorean: string | null | undefined;
                status: OperationStatus | null | undefined;
                transportType: TransportType | null | undefined;
                company:
                  | {
                      __typename: 'Company';
                      id: number | null | undefined;
                      nameEnglishShort: string | null | undefined;
                      nameKatakana: string | null | undefined;
                      nameShort: string | null | undefined;
                    }
                  | null
                  | undefined;
                lineSymbols:
                  | Array<{
                      __typename: 'LineSymbol';
                      color: string | null | undefined;
                      shape: string | null | undefined;
                      symbol: string | null | undefined;
                    }>
                  | null
                  | undefined;
                station:
                  | {
                      __typename: 'StationNested';
                      id: number | null | undefined;
                      groupId: number | null | undefined;
                      name: string | null | undefined;
                      nameRoman: string | null | undefined;
                      nameRomanIpa: string | null | undefined;
                      nameChinese: string | null | undefined;
                      nameKorean: string | null | undefined;
                      hasTrainTypes: boolean | null | undefined;
                      nameTtsSegments:
                        | Array<{
                            __typename: 'TtsSegment';
                            alphabet: TtsAlphabet | null | undefined;
                            fallbackText: string | null | undefined;
                            lang: string | null | undefined;
                            pronunciation: string | null | undefined;
                            separator: string | null | undefined;
                            surface: string | null | undefined;
                          }>
                        | null
                        | undefined;
                      stationNumbers:
                        | Array<{
                            __typename: 'StationNumber';
                            lineSymbol: string | null | undefined;
                            lineSymbolColor: string | null | undefined;
                            lineSymbolShape: string | null | undefined;
                            stationNumber: string | null | undefined;
                          }>
                        | null
                        | undefined;
                    }
                  | null
                  | undefined;
                trainType:
                  | {
                      __typename: 'TrainTypeNested';
                      id: number | null | undefined;
                      typeId: number | null | undefined;
                      groupId: number | null | undefined;
                      name: string | null | undefined;
                      nameKatakana: string | null | undefined;
                      nameRoman: string | null | undefined;
                      nameRomanIpa: string | null | undefined;
                      nameChinese: string | null | undefined;
                      nameKorean: string | null | undefined;
                      color: string | null | undefined;
                      direction: TrainDirection | null | undefined;
                      kind: TrainTypeKind | null | undefined;
                      nameTtsSegments:
                        | Array<{
                            __typename: 'TtsSegment';
                            alphabet: TtsAlphabet | null | undefined;
                            fallbackText: string | null | undefined;
                            lang: string | null | undefined;
                            pronunciation: string | null | undefined;
                            separator: string | null | undefined;
                            surface: string | null | undefined;
                          }>
                        | null
                        | undefined;
                    }
                  | null
                  | undefined;
                nameTtsSegments:
                  | Array<{
                      __typename: 'TtsSegment';
                      alphabet: TtsAlphabet | null | undefined;
                      fallbackText: string | null | undefined;
                      lang: string | null | undefined;
                      pronunciation: string | null | undefined;
                      separator: string | null | undefined;
                      surface: string | null | undefined;
                    }>
                  | null
                  | undefined;
              }
            | null
            | undefined;
          lines:
            | Array<{
                __typename: 'LineNested';
                id: number | null | undefined;
                color: string | null | undefined;
                lineType: LineType | null | undefined;
                nameFull: string | null | undefined;
                nameKatakana: string | null | undefined;
                nameRoman: string | null | undefined;
                nameRomanIpa: string | null | undefined;
                nameShort: string | null | undefined;
                nameChinese: string | null | undefined;
                nameKorean: string | null | undefined;
                status: OperationStatus | null | undefined;
                transportType: TransportType | null | undefined;
                company:
                  | {
                      __typename: 'Company';
                      id: number | null | undefined;
                      nameEnglishShort: string | null | undefined;
                      nameKatakana: string | null | undefined;
                      nameShort: string | null | undefined;
                    }
                  | null
                  | undefined;
                lineSymbols:
                  | Array<{
                      __typename: 'LineSymbol';
                      color: string | null | undefined;
                      shape: string | null | undefined;
                      symbol: string | null | undefined;
                    }>
                  | null
                  | undefined;
                station:
                  | {
                      __typename: 'StationNested';
                      id: number | null | undefined;
                      groupId: number | null | undefined;
                      name: string | null | undefined;
                      nameRoman: string | null | undefined;
                      nameRomanIpa: string | null | undefined;
                      nameChinese: string | null | undefined;
                      nameKorean: string | null | undefined;
                      hasTrainTypes: boolean | null | undefined;
                      nameTtsSegments:
                        | Array<{
                            __typename: 'TtsSegment';
                            alphabet: TtsAlphabet | null | undefined;
                            fallbackText: string | null | undefined;
                            lang: string | null | undefined;
                            pronunciation: string | null | undefined;
                            separator: string | null | undefined;
                            surface: string | null | undefined;
                          }>
                        | null
                        | undefined;
                      stationNumbers:
                        | Array<{
                            __typename: 'StationNumber';
                            lineSymbol: string | null | undefined;
                            lineSymbolColor: string | null | undefined;
                            lineSymbolShape: string | null | undefined;
                            stationNumber: string | null | undefined;
                          }>
                        | null
                        | undefined;
                    }
                  | null
                  | undefined;
                trainType:
                  | {
                      __typename: 'TrainTypeNested';
                      id: number | null | undefined;
                      typeId: number | null | undefined;
                      groupId: number | null | undefined;
                      name: string | null | undefined;
                      nameKatakana: string | null | undefined;
                      nameRoman: string | null | undefined;
                      nameRomanIpa: string | null | undefined;
                      nameChinese: string | null | undefined;
                      nameKorean: string | null | undefined;
                      color: string | null | undefined;
                      direction: TrainDirection | null | undefined;
                      kind: TrainTypeKind | null | undefined;
                      nameTtsSegments:
                        | Array<{
                            __typename: 'TtsSegment';
                            alphabet: TtsAlphabet | null | undefined;
                            fallbackText: string | null | undefined;
                            lang: string | null | undefined;
                            pronunciation: string | null | undefined;
                            separator: string | null | undefined;
                            surface: string | null | undefined;
                          }>
                        | null
                        | undefined;
                    }
                  | null
                  | undefined;
                nameTtsSegments:
                  | Array<{
                      __typename: 'TtsSegment';
                      alphabet: TtsAlphabet | null | undefined;
                      fallbackText: string | null | undefined;
                      lang: string | null | undefined;
                      pronunciation: string | null | undefined;
                      separator: string | null | undefined;
                      surface: string | null | undefined;
                    }>
                  | null
                  | undefined;
              }>
            | null
            | undefined;
        }
      | null
      | undefined;
  }>;
};

export type GetLineStationsQueryVariables = Exact<{
  lineId: Scalars['Int']['input'];
  stationId: InputMaybe<Scalars['Int']['input']>;
}>;

export type GetLineStationsQuery = {
  lineStations: Array<{
    __typename: 'Station';
    trackDistanceFromPrevious: number | null | undefined;
    id: number | null | undefined;
    groupId: number | null | undefined;
    name: string | null | undefined;
    nameKatakana: string | null | undefined;
    nameRoman: string | null | undefined;
    nameChinese: string | null | undefined;
    nameKorean: string | null | undefined;
    threeLetterCode: string | null | undefined;
    platformCode: string | null | undefined;
    latitude: number | null | undefined;
    longitude: number | null | undefined;
    prefectureId: number | null | undefined;
    hasTrainTypes: boolean | null | undefined;
    stopCondition: StopCondition | null | undefined;
    nameTtsSegments:
      | Array<{
          __typename: 'TtsSegment';
          alphabet: TtsAlphabet | null | undefined;
          fallbackText: string | null | undefined;
          lang: string | null | undefined;
          pronunciation: string | null | undefined;
          separator: string | null | undefined;
          surface: string | null | undefined;
        }>
      | null
      | undefined;
    stationNumbers:
      | Array<{
          __typename: 'StationNumber';
          lineSymbol: string | null | undefined;
          lineSymbolColor: string | null | undefined;
          lineSymbolShape: string | null | undefined;
          stationNumber: string | null | undefined;
        }>
      | null
      | undefined;
    line:
      | {
          __typename: 'LineNested';
          id: number | null | undefined;
          color: string | null | undefined;
          lineType: LineType | null | undefined;
          nameKatakana: string | null | undefined;
          nameRoman: string | null | undefined;
          nameShort: string | null | undefined;
          nameChinese: string | null | undefined;
          nameKorean: string | null | undefined;
          transportType: TransportType | null | undefined;
          company:
            | {
                __typename: 'Company';
                id: number | null | undefined;
                nameEnglishShort: string | null | undefined;
                nameKatakana: string | null | undefined;
                nameShort: string | null | undefined;
              }
            | null
            | undefined;
          lineSymbols:
            | Array<{
                __typename: 'LineSymbol';
                color: string | null | undefined;
                shape: string | null | undefined;
                symbol: string | null | undefined;
              }>
            | null
            | undefined;
          station:
            | {
                __typename: 'StationNested';
                id: number | null | undefined;
                groupId: number | null | undefined;
                platformCode: string | null | undefined;
                name: string | null | undefined;
                nameRoman: string | null | undefined;
                nameChinese: string | null | undefined;
                nameKorean: string | null | undefined;
                hasTrainTypes: boolean | null | undefined;
                stationNumbers:
                  | Array<{
                      __typename: 'StationNumber';
                      lineSymbol: string | null | undefined;
                      lineSymbolColor: string | null | undefined;
                      lineSymbolShape: string | null | undefined;
                      stationNumber: string | null | undefined;
                    }>
                  | null
                  | undefined;
              }
            | null
            | undefined;
          nameTtsSegments:
            | Array<{
                __typename: 'TtsSegment';
                alphabet: TtsAlphabet | null | undefined;
                fallbackText: string | null | undefined;
                lang: string | null | undefined;
                pronunciation: string | null | undefined;
                separator: string | null | undefined;
                surface: string | null | undefined;
              }>
            | null
            | undefined;
        }
      | null
      | undefined;
    lines:
      | Array<{
          __typename: 'LineNested';
          id: number | null | undefined;
          color: string | null | undefined;
          lineType: LineType | null | undefined;
          nameKatakana: string | null | undefined;
          nameRoman: string | null | undefined;
          nameShort: string | null | undefined;
          nameChinese: string | null | undefined;
          nameKorean: string | null | undefined;
          transportType: TransportType | null | undefined;
          company:
            | {
                __typename: 'Company';
                id: number | null | undefined;
                nameEnglishShort: string | null | undefined;
                nameKatakana: string | null | undefined;
                nameShort: string | null | undefined;
              }
            | null
            | undefined;
          lineSymbols:
            | Array<{
                __typename: 'LineSymbol';
                color: string | null | undefined;
                shape: string | null | undefined;
                symbol: string | null | undefined;
              }>
            | null
            | undefined;
          station:
            | {
                __typename: 'StationNested';
                id: number | null | undefined;
                groupId: number | null | undefined;
                platformCode: string | null | undefined;
                name: string | null | undefined;
                nameRoman: string | null | undefined;
                nameChinese: string | null | undefined;
                nameKorean: string | null | undefined;
                hasTrainTypes: boolean | null | undefined;
                stationNumbers:
                  | Array<{
                      __typename: 'StationNumber';
                      lineSymbol: string | null | undefined;
                      lineSymbolColor: string | null | undefined;
                      lineSymbolShape: string | null | undefined;
                      stationNumber: string | null | undefined;
                    }>
                  | null
                  | undefined;
              }
            | null
            | undefined;
          nameTtsSegments:
            | Array<{
                __typename: 'TtsSegment';
                alphabet: TtsAlphabet | null | undefined;
                fallbackText: string | null | undefined;
                lang: string | null | undefined;
                pronunciation: string | null | undefined;
                separator: string | null | undefined;
                surface: string | null | undefined;
              }>
            | null
            | undefined;
        }>
      | null
      | undefined;
    trainType:
      | {
          __typename: 'TrainTypeNested';
          id: number | null | undefined;
          typeId: number | null | undefined;
          groupId: number | null | undefined;
          name: string | null | undefined;
          nameKatakana: string | null | undefined;
          nameRoman: string | null | undefined;
          nameRomanIpa: string | null | undefined;
          nameChinese: string | null | undefined;
          nameKorean: string | null | undefined;
          color: string | null | undefined;
          direction: TrainDirection | null | undefined;
          kind: TrainTypeKind | null | undefined;
          nameTtsSegments:
            | Array<{
                __typename: 'TtsSegment';
                alphabet: TtsAlphabet | null | undefined;
                fallbackText: string | null | undefined;
                lang: string | null | undefined;
                pronunciation: string | null | undefined;
                separator: string | null | undefined;
                surface: string | null | undefined;
              }>
            | null
            | undefined;
          line:
            | {
                __typename: 'LineNested';
                id: number | null | undefined;
                color: string | null | undefined;
                lineType: LineType | null | undefined;
                nameFull: string | null | undefined;
                nameKatakana: string | null | undefined;
                nameRoman: string | null | undefined;
                nameRomanIpa: string | null | undefined;
                nameShort: string | null | undefined;
                nameChinese: string | null | undefined;
                nameKorean: string | null | undefined;
                status: OperationStatus | null | undefined;
                transportType: TransportType | null | undefined;
                company:
                  | {
                      __typename: 'Company';
                      id: number | null | undefined;
                      nameEnglishShort: string | null | undefined;
                      nameKatakana: string | null | undefined;
                      nameShort: string | null | undefined;
                    }
                  | null
                  | undefined;
                lineSymbols:
                  | Array<{
                      __typename: 'LineSymbol';
                      color: string | null | undefined;
                      shape: string | null | undefined;
                      symbol: string | null | undefined;
                    }>
                  | null
                  | undefined;
                station:
                  | {
                      __typename: 'StationNested';
                      id: number | null | undefined;
                      groupId: number | null | undefined;
                      name: string | null | undefined;
                      nameRoman: string | null | undefined;
                      nameRomanIpa: string | null | undefined;
                      nameChinese: string | null | undefined;
                      nameKorean: string | null | undefined;
                      hasTrainTypes: boolean | null | undefined;
                      nameTtsSegments:
                        | Array<{
                            __typename: 'TtsSegment';
                            alphabet: TtsAlphabet | null | undefined;
                            fallbackText: string | null | undefined;
                            lang: string | null | undefined;
                            pronunciation: string | null | undefined;
                            separator: string | null | undefined;
                            surface: string | null | undefined;
                          }>
                        | null
                        | undefined;
                      stationNumbers:
                        | Array<{
                            __typename: 'StationNumber';
                            lineSymbol: string | null | undefined;
                            lineSymbolColor: string | null | undefined;
                            lineSymbolShape: string | null | undefined;
                            stationNumber: string | null | undefined;
                          }>
                        | null
                        | undefined;
                    }
                  | null
                  | undefined;
                trainType:
                  | {
                      __typename: 'TrainTypeNested';
                      id: number | null | undefined;
                      typeId: number | null | undefined;
                      groupId: number | null | undefined;
                      name: string | null | undefined;
                      nameKatakana: string | null | undefined;
                      nameRoman: string | null | undefined;
                      nameRomanIpa: string | null | undefined;
                      nameChinese: string | null | undefined;
                      nameKorean: string | null | undefined;
                      color: string | null | undefined;
                      direction: TrainDirection | null | undefined;
                      kind: TrainTypeKind | null | undefined;
                      nameTtsSegments:
                        | Array<{
                            __typename: 'TtsSegment';
                            alphabet: TtsAlphabet | null | undefined;
                            fallbackText: string | null | undefined;
                            lang: string | null | undefined;
                            pronunciation: string | null | undefined;
                            separator: string | null | undefined;
                            surface: string | null | undefined;
                          }>
                        | null
                        | undefined;
                    }
                  | null
                  | undefined;
                nameTtsSegments:
                  | Array<{
                      __typename: 'TtsSegment';
                      alphabet: TtsAlphabet | null | undefined;
                      fallbackText: string | null | undefined;
                      lang: string | null | undefined;
                      pronunciation: string | null | undefined;
                      separator: string | null | undefined;
                      surface: string | null | undefined;
                    }>
                  | null
                  | undefined;
              }
            | null
            | undefined;
          lines:
            | Array<{
                __typename: 'LineNested';
                id: number | null | undefined;
                color: string | null | undefined;
                lineType: LineType | null | undefined;
                nameFull: string | null | undefined;
                nameKatakana: string | null | undefined;
                nameRoman: string | null | undefined;
                nameRomanIpa: string | null | undefined;
                nameShort: string | null | undefined;
                nameChinese: string | null | undefined;
                nameKorean: string | null | undefined;
                status: OperationStatus | null | undefined;
                transportType: TransportType | null | undefined;
                company:
                  | {
                      __typename: 'Company';
                      id: number | null | undefined;
                      nameEnglishShort: string | null | undefined;
                      nameKatakana: string | null | undefined;
                      nameShort: string | null | undefined;
                    }
                  | null
                  | undefined;
                lineSymbols:
                  | Array<{
                      __typename: 'LineSymbol';
                      color: string | null | undefined;
                      shape: string | null | undefined;
                      symbol: string | null | undefined;
                    }>
                  | null
                  | undefined;
                station:
                  | {
                      __typename: 'StationNested';
                      id: number | null | undefined;
                      groupId: number | null | undefined;
                      name: string | null | undefined;
                      nameRoman: string | null | undefined;
                      nameRomanIpa: string | null | undefined;
                      nameChinese: string | null | undefined;
                      nameKorean: string | null | undefined;
                      hasTrainTypes: boolean | null | undefined;
                      nameTtsSegments:
                        | Array<{
                            __typename: 'TtsSegment';
                            alphabet: TtsAlphabet | null | undefined;
                            fallbackText: string | null | undefined;
                            lang: string | null | undefined;
                            pronunciation: string | null | undefined;
                            separator: string | null | undefined;
                            surface: string | null | undefined;
                          }>
                        | null
                        | undefined;
                      stationNumbers:
                        | Array<{
                            __typename: 'StationNumber';
                            lineSymbol: string | null | undefined;
                            lineSymbolColor: string | null | undefined;
                            lineSymbolShape: string | null | undefined;
                            stationNumber: string | null | undefined;
                          }>
                        | null
                        | undefined;
                    }
                  | null
                  | undefined;
                trainType:
                  | {
                      __typename: 'TrainTypeNested';
                      id: number | null | undefined;
                      typeId: number | null | undefined;
                      groupId: number | null | undefined;
                      name: string | null | undefined;
                      nameKatakana: string | null | undefined;
                      nameRoman: string | null | undefined;
                      nameRomanIpa: string | null | undefined;
                      nameChinese: string | null | undefined;
                      nameKorean: string | null | undefined;
                      color: string | null | undefined;
                      direction: TrainDirection | null | undefined;
                      kind: TrainTypeKind | null | undefined;
                      nameTtsSegments:
                        | Array<{
                            __typename: 'TtsSegment';
                            alphabet: TtsAlphabet | null | undefined;
                            fallbackText: string | null | undefined;
                            lang: string | null | undefined;
                            pronunciation: string | null | undefined;
                            separator: string | null | undefined;
                            surface: string | null | undefined;
                          }>
                        | null
                        | undefined;
                    }
                  | null
                  | undefined;
                nameTtsSegments:
                  | Array<{
                      __typename: 'TtsSegment';
                      alphabet: TtsAlphabet | null | undefined;
                      fallbackText: string | null | undefined;
                      lang: string | null | undefined;
                      pronunciation: string | null | undefined;
                      separator: string | null | undefined;
                      surface: string | null | undefined;
                    }>
                  | null
                  | undefined;
              }>
            | null
            | undefined;
        }
      | null
      | undefined;
  }>;
};

export type GetStationSearchCandidatesQueryVariables = Exact<{
  name: string;
  transportType: TransportType | null | undefined;
}>;

export type GetStationSearchCandidatesQuery = {
  stationsByName: Array<{
    __typename: 'Station';
    id: number | null | undefined;
    groupId: number | null | undefined;
    name: string | null | undefined;
    nameRoman: string | null | undefined;
    prefectureId: number | null | undefined;
    threeLetterCode: string | null | undefined;
    stationNumbers:
      | Array<{
          __typename: 'StationNumber';
          lineSymbol: string | null | undefined;
          lineSymbolColor: string | null | undefined;
          lineSymbolShape: string | null | undefined;
          stationNumber: string | null | undefined;
        }>
      | null
      | undefined;
    line:
      | {
          __typename: 'LineNested';
          id: number | null | undefined;
          nameShort: string | null | undefined;
          nameRoman: string | null | undefined;
          color: string | null | undefined;
          lineType: LineType | null | undefined;
          transportType: TransportType | null | undefined;
          company:
            | { __typename: 'Company'; id: number | null | undefined }
            | null
            | undefined;
          lineSymbols:
            | Array<{
                __typename: 'LineSymbol';
                color: string | null | undefined;
                shape: string | null | undefined;
                symbol: string | null | undefined;
              }>
            | null
            | undefined;
          station:
            | {
                __typename: 'StationNested';
                stationNumbers:
                  | Array<{
                      __typename: 'StationNumber';
                      lineSymbol: string | null | undefined;
                    }>
                  | null
                  | undefined;
              }
            | null
            | undefined;
        }
      | null
      | undefined;
    lines:
      | Array<{
          __typename: 'LineNested';
          nameShort: string | null | undefined;
          nameRoman: string | null | undefined;
          transportType: TransportType | null | undefined;
        }>
      | null
      | undefined;
  }>;
};

export type GetStationsByNameQueryVariables = Exact<{
  name: Scalars['String']['input'];
  limit: InputMaybe<Scalars['Int']['input']>;
  fromStationGroupId: InputMaybe<Scalars['Int']['input']>;
}>;

export type GetStationsByNameQuery = {
  stationsByName: Array<{
    __typename: 'Station';
    id: number | null | undefined;
    groupId: number | null | undefined;
    name: string | null | undefined;
    nameKatakana: string | null | undefined;
    nameRoman: string | null | undefined;
    nameChinese: string | null | undefined;
    nameKorean: string | null | undefined;
    threeLetterCode: string | null | undefined;
    platformCode: string | null | undefined;
    latitude: number | null | undefined;
    longitude: number | null | undefined;
    prefectureId: number | null | undefined;
    hasTrainTypes: boolean | null | undefined;
    stopCondition: StopCondition | null | undefined;
    nameTtsSegments:
      | Array<{
          __typename: 'TtsSegment';
          alphabet: TtsAlphabet | null | undefined;
          fallbackText: string | null | undefined;
          lang: string | null | undefined;
          pronunciation: string | null | undefined;
          separator: string | null | undefined;
          surface: string | null | undefined;
        }>
      | null
      | undefined;
    stationNumbers:
      | Array<{
          __typename: 'StationNumber';
          lineSymbol: string | null | undefined;
          lineSymbolColor: string | null | undefined;
          lineSymbolShape: string | null | undefined;
          stationNumber: string | null | undefined;
        }>
      | null
      | undefined;
    line:
      | {
          __typename: 'LineNested';
          id: number | null | undefined;
          color: string | null | undefined;
          lineType: LineType | null | undefined;
          nameKatakana: string | null | undefined;
          nameRoman: string | null | undefined;
          nameShort: string | null | undefined;
          nameChinese: string | null | undefined;
          nameKorean: string | null | undefined;
          transportType: TransportType | null | undefined;
          company:
            | {
                __typename: 'Company';
                id: number | null | undefined;
                nameEnglishShort: string | null | undefined;
                nameKatakana: string | null | undefined;
                nameShort: string | null | undefined;
              }
            | null
            | undefined;
          lineSymbols:
            | Array<{
                __typename: 'LineSymbol';
                color: string | null | undefined;
                shape: string | null | undefined;
                symbol: string | null | undefined;
              }>
            | null
            | undefined;
          station:
            | {
                __typename: 'StationNested';
                id: number | null | undefined;
                groupId: number | null | undefined;
                platformCode: string | null | undefined;
                name: string | null | undefined;
                nameRoman: string | null | undefined;
                nameChinese: string | null | undefined;
                nameKorean: string | null | undefined;
                hasTrainTypes: boolean | null | undefined;
                stationNumbers:
                  | Array<{
                      __typename: 'StationNumber';
                      lineSymbol: string | null | undefined;
                      lineSymbolColor: string | null | undefined;
                      lineSymbolShape: string | null | undefined;
                      stationNumber: string | null | undefined;
                    }>
                  | null
                  | undefined;
              }
            | null
            | undefined;
          nameTtsSegments:
            | Array<{
                __typename: 'TtsSegment';
                alphabet: TtsAlphabet | null | undefined;
                fallbackText: string | null | undefined;
                lang: string | null | undefined;
                pronunciation: string | null | undefined;
                separator: string | null | undefined;
                surface: string | null | undefined;
              }>
            | null
            | undefined;
        }
      | null
      | undefined;
    lines:
      | Array<{
          __typename: 'LineNested';
          id: number | null | undefined;
          color: string | null | undefined;
          lineType: LineType | null | undefined;
          nameKatakana: string | null | undefined;
          nameRoman: string | null | undefined;
          nameShort: string | null | undefined;
          nameChinese: string | null | undefined;
          nameKorean: string | null | undefined;
          transportType: TransportType | null | undefined;
          company:
            | {
                __typename: 'Company';
                id: number | null | undefined;
                nameEnglishShort: string | null | undefined;
                nameKatakana: string | null | undefined;
                nameShort: string | null | undefined;
              }
            | null
            | undefined;
          lineSymbols:
            | Array<{
                __typename: 'LineSymbol';
                color: string | null | undefined;
                shape: string | null | undefined;
                symbol: string | null | undefined;
              }>
            | null
            | undefined;
          station:
            | {
                __typename: 'StationNested';
                id: number | null | undefined;
                groupId: number | null | undefined;
                platformCode: string | null | undefined;
                name: string | null | undefined;
                nameRoman: string | null | undefined;
                nameChinese: string | null | undefined;
                nameKorean: string | null | undefined;
                hasTrainTypes: boolean | null | undefined;
                stationNumbers:
                  | Array<{
                      __typename: 'StationNumber';
                      lineSymbol: string | null | undefined;
                      lineSymbolColor: string | null | undefined;
                      lineSymbolShape: string | null | undefined;
                      stationNumber: string | null | undefined;
                    }>
                  | null
                  | undefined;
              }
            | null
            | undefined;
          nameTtsSegments:
            | Array<{
                __typename: 'TtsSegment';
                alphabet: TtsAlphabet | null | undefined;
                fallbackText: string | null | undefined;
                lang: string | null | undefined;
                pronunciation: string | null | undefined;
                separator: string | null | undefined;
                surface: string | null | undefined;
              }>
            | null
            | undefined;
        }>
      | null
      | undefined;
    trainType:
      | {
          __typename: 'TrainTypeNested';
          id: number | null | undefined;
          typeId: number | null | undefined;
          groupId: number | null | undefined;
          name: string | null | undefined;
          nameKatakana: string | null | undefined;
          nameRoman: string | null | undefined;
          nameRomanIpa: string | null | undefined;
          nameChinese: string | null | undefined;
          nameKorean: string | null | undefined;
          color: string | null | undefined;
          direction: TrainDirection | null | undefined;
          kind: TrainTypeKind | null | undefined;
          nameTtsSegments:
            | Array<{
                __typename: 'TtsSegment';
                alphabet: TtsAlphabet | null | undefined;
                fallbackText: string | null | undefined;
                lang: string | null | undefined;
                pronunciation: string | null | undefined;
                separator: string | null | undefined;
                surface: string | null | undefined;
              }>
            | null
            | undefined;
          line:
            | {
                __typename: 'LineNested';
                id: number | null | undefined;
                color: string | null | undefined;
                lineType: LineType | null | undefined;
                nameFull: string | null | undefined;
                nameKatakana: string | null | undefined;
                nameRoman: string | null | undefined;
                nameRomanIpa: string | null | undefined;
                nameShort: string | null | undefined;
                nameChinese: string | null | undefined;
                nameKorean: string | null | undefined;
                status: OperationStatus | null | undefined;
                transportType: TransportType | null | undefined;
                company:
                  | {
                      __typename: 'Company';
                      id: number | null | undefined;
                      nameEnglishShort: string | null | undefined;
                      nameKatakana: string | null | undefined;
                      nameShort: string | null | undefined;
                    }
                  | null
                  | undefined;
                lineSymbols:
                  | Array<{
                      __typename: 'LineSymbol';
                      color: string | null | undefined;
                      shape: string | null | undefined;
                      symbol: string | null | undefined;
                    }>
                  | null
                  | undefined;
                station:
                  | {
                      __typename: 'StationNested';
                      id: number | null | undefined;
                      groupId: number | null | undefined;
                      name: string | null | undefined;
                      nameRoman: string | null | undefined;
                      nameRomanIpa: string | null | undefined;
                      nameChinese: string | null | undefined;
                      nameKorean: string | null | undefined;
                      hasTrainTypes: boolean | null | undefined;
                      nameTtsSegments:
                        | Array<{
                            __typename: 'TtsSegment';
                            alphabet: TtsAlphabet | null | undefined;
                            fallbackText: string | null | undefined;
                            lang: string | null | undefined;
                            pronunciation: string | null | undefined;
                            separator: string | null | undefined;
                            surface: string | null | undefined;
                          }>
                        | null
                        | undefined;
                      stationNumbers:
                        | Array<{
                            __typename: 'StationNumber';
                            lineSymbol: string | null | undefined;
                            lineSymbolColor: string | null | undefined;
                            lineSymbolShape: string | null | undefined;
                            stationNumber: string | null | undefined;
                          }>
                        | null
                        | undefined;
                    }
                  | null
                  | undefined;
                trainType:
                  | {
                      __typename: 'TrainTypeNested';
                      id: number | null | undefined;
                      typeId: number | null | undefined;
                      groupId: number | null | undefined;
                      name: string | null | undefined;
                      nameKatakana: string | null | undefined;
                      nameRoman: string | null | undefined;
                      nameRomanIpa: string | null | undefined;
                      nameChinese: string | null | undefined;
                      nameKorean: string | null | undefined;
                      color: string | null | undefined;
                      direction: TrainDirection | null | undefined;
                      kind: TrainTypeKind | null | undefined;
                      nameTtsSegments:
                        | Array<{
                            __typename: 'TtsSegment';
                            alphabet: TtsAlphabet | null | undefined;
                            fallbackText: string | null | undefined;
                            lang: string | null | undefined;
                            pronunciation: string | null | undefined;
                            separator: string | null | undefined;
                            surface: string | null | undefined;
                          }>
                        | null
                        | undefined;
                    }
                  | null
                  | undefined;
                nameTtsSegments:
                  | Array<{
                      __typename: 'TtsSegment';
                      alphabet: TtsAlphabet | null | undefined;
                      fallbackText: string | null | undefined;
                      lang: string | null | undefined;
                      pronunciation: string | null | undefined;
                      separator: string | null | undefined;
                      surface: string | null | undefined;
                    }>
                  | null
                  | undefined;
              }
            | null
            | undefined;
          lines:
            | Array<{
                __typename: 'LineNested';
                id: number | null | undefined;
                color: string | null | undefined;
                lineType: LineType | null | undefined;
                nameFull: string | null | undefined;
                nameKatakana: string | null | undefined;
                nameRoman: string | null | undefined;
                nameRomanIpa: string | null | undefined;
                nameShort: string | null | undefined;
                nameChinese: string | null | undefined;
                nameKorean: string | null | undefined;
                status: OperationStatus | null | undefined;
                transportType: TransportType | null | undefined;
                company:
                  | {
                      __typename: 'Company';
                      id: number | null | undefined;
                      nameEnglishShort: string | null | undefined;
                      nameKatakana: string | null | undefined;
                      nameShort: string | null | undefined;
                    }
                  | null
                  | undefined;
                lineSymbols:
                  | Array<{
                      __typename: 'LineSymbol';
                      color: string | null | undefined;
                      shape: string | null | undefined;
                      symbol: string | null | undefined;
                    }>
                  | null
                  | undefined;
                station:
                  | {
                      __typename: 'StationNested';
                      id: number | null | undefined;
                      groupId: number | null | undefined;
                      name: string | null | undefined;
                      nameRoman: string | null | undefined;
                      nameRomanIpa: string | null | undefined;
                      nameChinese: string | null | undefined;
                      nameKorean: string | null | undefined;
                      hasTrainTypes: boolean | null | undefined;
                      nameTtsSegments:
                        | Array<{
                            __typename: 'TtsSegment';
                            alphabet: TtsAlphabet | null | undefined;
                            fallbackText: string | null | undefined;
                            lang: string | null | undefined;
                            pronunciation: string | null | undefined;
                            separator: string | null | undefined;
                            surface: string | null | undefined;
                          }>
                        | null
                        | undefined;
                      stationNumbers:
                        | Array<{
                            __typename: 'StationNumber';
                            lineSymbol: string | null | undefined;
                            lineSymbolColor: string | null | undefined;
                            lineSymbolShape: string | null | undefined;
                            stationNumber: string | null | undefined;
                          }>
                        | null
                        | undefined;
                    }
                  | null
                  | undefined;
                trainType:
                  | {
                      __typename: 'TrainTypeNested';
                      id: number | null | undefined;
                      typeId: number | null | undefined;
                      groupId: number | null | undefined;
                      name: string | null | undefined;
                      nameKatakana: string | null | undefined;
                      nameRoman: string | null | undefined;
                      nameRomanIpa: string | null | undefined;
                      nameChinese: string | null | undefined;
                      nameKorean: string | null | undefined;
                      color: string | null | undefined;
                      direction: TrainDirection | null | undefined;
                      kind: TrainTypeKind | null | undefined;
                      nameTtsSegments:
                        | Array<{
                            __typename: 'TtsSegment';
                            alphabet: TtsAlphabet | null | undefined;
                            fallbackText: string | null | undefined;
                            lang: string | null | undefined;
                            pronunciation: string | null | undefined;
                            separator: string | null | undefined;
                            surface: string | null | undefined;
                          }>
                        | null
                        | undefined;
                    }
                  | null
                  | undefined;
                nameTtsSegments:
                  | Array<{
                      __typename: 'TtsSegment';
                      alphabet: TtsAlphabet | null | undefined;
                      fallbackText: string | null | undefined;
                      lang: string | null | undefined;
                      pronunciation: string | null | undefined;
                      separator: string | null | undefined;
                      surface: string | null | undefined;
                    }>
                  | null
                  | undefined;
              }>
            | null
            | undefined;
        }
      | null
      | undefined;
  }>;
};

export type GetLineGroupStationsQueryVariables = Exact<{
  lineGroupId: Scalars['Int']['input'];
}>;

export type GetLineGroupStationsQuery = {
  lineGroupStations: Array<{
    __typename: 'Station';
    trackDistanceFromPrevious: number | null | undefined;
    id: number | null | undefined;
    groupId: number | null | undefined;
    name: string | null | undefined;
    nameKatakana: string | null | undefined;
    nameRoman: string | null | undefined;
    nameChinese: string | null | undefined;
    nameKorean: string | null | undefined;
    threeLetterCode: string | null | undefined;
    platformCode: string | null | undefined;
    latitude: number | null | undefined;
    longitude: number | null | undefined;
    prefectureId: number | null | undefined;
    hasTrainTypes: boolean | null | undefined;
    stopCondition: StopCondition | null | undefined;
    nameTtsSegments:
      | Array<{
          __typename: 'TtsSegment';
          alphabet: TtsAlphabet | null | undefined;
          fallbackText: string | null | undefined;
          lang: string | null | undefined;
          pronunciation: string | null | undefined;
          separator: string | null | undefined;
          surface: string | null | undefined;
        }>
      | null
      | undefined;
    stationNumbers:
      | Array<{
          __typename: 'StationNumber';
          lineSymbol: string | null | undefined;
          lineSymbolColor: string | null | undefined;
          lineSymbolShape: string | null | undefined;
          stationNumber: string | null | undefined;
        }>
      | null
      | undefined;
    line:
      | {
          __typename: 'LineNested';
          id: number | null | undefined;
          color: string | null | undefined;
          lineType: LineType | null | undefined;
          nameKatakana: string | null | undefined;
          nameRoman: string | null | undefined;
          nameShort: string | null | undefined;
          nameChinese: string | null | undefined;
          nameKorean: string | null | undefined;
          transportType: TransportType | null | undefined;
          company:
            | {
                __typename: 'Company';
                id: number | null | undefined;
                nameEnglishShort: string | null | undefined;
                nameKatakana: string | null | undefined;
                nameShort: string | null | undefined;
              }
            | null
            | undefined;
          lineSymbols:
            | Array<{
                __typename: 'LineSymbol';
                color: string | null | undefined;
                shape: string | null | undefined;
                symbol: string | null | undefined;
              }>
            | null
            | undefined;
          station:
            | {
                __typename: 'StationNested';
                id: number | null | undefined;
                groupId: number | null | undefined;
                platformCode: string | null | undefined;
                name: string | null | undefined;
                nameRoman: string | null | undefined;
                nameChinese: string | null | undefined;
                nameKorean: string | null | undefined;
                hasTrainTypes: boolean | null | undefined;
                stationNumbers:
                  | Array<{
                      __typename: 'StationNumber';
                      lineSymbol: string | null | undefined;
                      lineSymbolColor: string | null | undefined;
                      lineSymbolShape: string | null | undefined;
                      stationNumber: string | null | undefined;
                    }>
                  | null
                  | undefined;
              }
            | null
            | undefined;
          nameTtsSegments:
            | Array<{
                __typename: 'TtsSegment';
                alphabet: TtsAlphabet | null | undefined;
                fallbackText: string | null | undefined;
                lang: string | null | undefined;
                pronunciation: string | null | undefined;
                separator: string | null | undefined;
                surface: string | null | undefined;
              }>
            | null
            | undefined;
        }
      | null
      | undefined;
    lines:
      | Array<{
          __typename: 'LineNested';
          id: number | null | undefined;
          color: string | null | undefined;
          lineType: LineType | null | undefined;
          nameKatakana: string | null | undefined;
          nameRoman: string | null | undefined;
          nameShort: string | null | undefined;
          nameChinese: string | null | undefined;
          nameKorean: string | null | undefined;
          transportType: TransportType | null | undefined;
          company:
            | {
                __typename: 'Company';
                id: number | null | undefined;
                nameEnglishShort: string | null | undefined;
                nameKatakana: string | null | undefined;
                nameShort: string | null | undefined;
              }
            | null
            | undefined;
          lineSymbols:
            | Array<{
                __typename: 'LineSymbol';
                color: string | null | undefined;
                shape: string | null | undefined;
                symbol: string | null | undefined;
              }>
            | null
            | undefined;
          station:
            | {
                __typename: 'StationNested';
                id: number | null | undefined;
                groupId: number | null | undefined;
                platformCode: string | null | undefined;
                name: string | null | undefined;
                nameRoman: string | null | undefined;
                nameChinese: string | null | undefined;
                nameKorean: string | null | undefined;
                hasTrainTypes: boolean | null | undefined;
                stationNumbers:
                  | Array<{
                      __typename: 'StationNumber';
                      lineSymbol: string | null | undefined;
                      lineSymbolColor: string | null | undefined;
                      lineSymbolShape: string | null | undefined;
                      stationNumber: string | null | undefined;
                    }>
                  | null
                  | undefined;
              }
            | null
            | undefined;
          nameTtsSegments:
            | Array<{
                __typename: 'TtsSegment';
                alphabet: TtsAlphabet | null | undefined;
                fallbackText: string | null | undefined;
                lang: string | null | undefined;
                pronunciation: string | null | undefined;
                separator: string | null | undefined;
                surface: string | null | undefined;
              }>
            | null
            | undefined;
        }>
      | null
      | undefined;
    trainType:
      | {
          __typename: 'TrainTypeNested';
          id: number | null | undefined;
          typeId: number | null | undefined;
          groupId: number | null | undefined;
          name: string | null | undefined;
          nameKatakana: string | null | undefined;
          nameRoman: string | null | undefined;
          nameRomanIpa: string | null | undefined;
          nameChinese: string | null | undefined;
          nameKorean: string | null | undefined;
          color: string | null | undefined;
          direction: TrainDirection | null | undefined;
          kind: TrainTypeKind | null | undefined;
          nameTtsSegments:
            | Array<{
                __typename: 'TtsSegment';
                alphabet: TtsAlphabet | null | undefined;
                fallbackText: string | null | undefined;
                lang: string | null | undefined;
                pronunciation: string | null | undefined;
                separator: string | null | undefined;
                surface: string | null | undefined;
              }>
            | null
            | undefined;
          line:
            | {
                __typename: 'LineNested';
                id: number | null | undefined;
                color: string | null | undefined;
                lineType: LineType | null | undefined;
                nameFull: string | null | undefined;
                nameKatakana: string | null | undefined;
                nameRoman: string | null | undefined;
                nameRomanIpa: string | null | undefined;
                nameShort: string | null | undefined;
                nameChinese: string | null | undefined;
                nameKorean: string | null | undefined;
                status: OperationStatus | null | undefined;
                transportType: TransportType | null | undefined;
                company:
                  | {
                      __typename: 'Company';
                      id: number | null | undefined;
                      nameEnglishShort: string | null | undefined;
                      nameKatakana: string | null | undefined;
                      nameShort: string | null | undefined;
                    }
                  | null
                  | undefined;
                lineSymbols:
                  | Array<{
                      __typename: 'LineSymbol';
                      color: string | null | undefined;
                      shape: string | null | undefined;
                      symbol: string | null | undefined;
                    }>
                  | null
                  | undefined;
                station:
                  | {
                      __typename: 'StationNested';
                      id: number | null | undefined;
                      groupId: number | null | undefined;
                      name: string | null | undefined;
                      nameRoman: string | null | undefined;
                      nameRomanIpa: string | null | undefined;
                      nameChinese: string | null | undefined;
                      nameKorean: string | null | undefined;
                      hasTrainTypes: boolean | null | undefined;
                      nameTtsSegments:
                        | Array<{
                            __typename: 'TtsSegment';
                            alphabet: TtsAlphabet | null | undefined;
                            fallbackText: string | null | undefined;
                            lang: string | null | undefined;
                            pronunciation: string | null | undefined;
                            separator: string | null | undefined;
                            surface: string | null | undefined;
                          }>
                        | null
                        | undefined;
                      stationNumbers:
                        | Array<{
                            __typename: 'StationNumber';
                            lineSymbol: string | null | undefined;
                            lineSymbolColor: string | null | undefined;
                            lineSymbolShape: string | null | undefined;
                            stationNumber: string | null | undefined;
                          }>
                        | null
                        | undefined;
                    }
                  | null
                  | undefined;
                trainType:
                  | {
                      __typename: 'TrainTypeNested';
                      id: number | null | undefined;
                      typeId: number | null | undefined;
                      groupId: number | null | undefined;
                      name: string | null | undefined;
                      nameKatakana: string | null | undefined;
                      nameRoman: string | null | undefined;
                      nameRomanIpa: string | null | undefined;
                      nameChinese: string | null | undefined;
                      nameKorean: string | null | undefined;
                      color: string | null | undefined;
                      direction: TrainDirection | null | undefined;
                      kind: TrainTypeKind | null | undefined;
                      nameTtsSegments:
                        | Array<{
                            __typename: 'TtsSegment';
                            alphabet: TtsAlphabet | null | undefined;
                            fallbackText: string | null | undefined;
                            lang: string | null | undefined;
                            pronunciation: string | null | undefined;
                            separator: string | null | undefined;
                            surface: string | null | undefined;
                          }>
                        | null
                        | undefined;
                    }
                  | null
                  | undefined;
                nameTtsSegments:
                  | Array<{
                      __typename: 'TtsSegment';
                      alphabet: TtsAlphabet | null | undefined;
                      fallbackText: string | null | undefined;
                      lang: string | null | undefined;
                      pronunciation: string | null | undefined;
                      separator: string | null | undefined;
                      surface: string | null | undefined;
                    }>
                  | null
                  | undefined;
              }
            | null
            | undefined;
          lines:
            | Array<{
                __typename: 'LineNested';
                id: number | null | undefined;
                color: string | null | undefined;
                lineType: LineType | null | undefined;
                nameFull: string | null | undefined;
                nameKatakana: string | null | undefined;
                nameRoman: string | null | undefined;
                nameRomanIpa: string | null | undefined;
                nameShort: string | null | undefined;
                nameChinese: string | null | undefined;
                nameKorean: string | null | undefined;
                status: OperationStatus | null | undefined;
                transportType: TransportType | null | undefined;
                company:
                  | {
                      __typename: 'Company';
                      id: number | null | undefined;
                      nameEnglishShort: string | null | undefined;
                      nameKatakana: string | null | undefined;
                      nameShort: string | null | undefined;
                    }
                  | null
                  | undefined;
                lineSymbols:
                  | Array<{
                      __typename: 'LineSymbol';
                      color: string | null | undefined;
                      shape: string | null | undefined;
                      symbol: string | null | undefined;
                    }>
                  | null
                  | undefined;
                station:
                  | {
                      __typename: 'StationNested';
                      id: number | null | undefined;
                      groupId: number | null | undefined;
                      name: string | null | undefined;
                      nameRoman: string | null | undefined;
                      nameRomanIpa: string | null | undefined;
                      nameChinese: string | null | undefined;
                      nameKorean: string | null | undefined;
                      hasTrainTypes: boolean | null | undefined;
                      nameTtsSegments:
                        | Array<{
                            __typename: 'TtsSegment';
                            alphabet: TtsAlphabet | null | undefined;
                            fallbackText: string | null | undefined;
                            lang: string | null | undefined;
                            pronunciation: string | null | undefined;
                            separator: string | null | undefined;
                            surface: string | null | undefined;
                          }>
                        | null
                        | undefined;
                      stationNumbers:
                        | Array<{
                            __typename: 'StationNumber';
                            lineSymbol: string | null | undefined;
                            lineSymbolColor: string | null | undefined;
                            lineSymbolShape: string | null | undefined;
                            stationNumber: string | null | undefined;
                          }>
                        | null
                        | undefined;
                    }
                  | null
                  | undefined;
                trainType:
                  | {
                      __typename: 'TrainTypeNested';
                      id: number | null | undefined;
                      typeId: number | null | undefined;
                      groupId: number | null | undefined;
                      name: string | null | undefined;
                      nameKatakana: string | null | undefined;
                      nameRoman: string | null | undefined;
                      nameRomanIpa: string | null | undefined;
                      nameChinese: string | null | undefined;
                      nameKorean: string | null | undefined;
                      color: string | null | undefined;
                      direction: TrainDirection | null | undefined;
                      kind: TrainTypeKind | null | undefined;
                      nameTtsSegments:
                        | Array<{
                            __typename: 'TtsSegment';
                            alphabet: TtsAlphabet | null | undefined;
                            fallbackText: string | null | undefined;
                            lang: string | null | undefined;
                            pronunciation: string | null | undefined;
                            separator: string | null | undefined;
                            surface: string | null | undefined;
                          }>
                        | null
                        | undefined;
                    }
                  | null
                  | undefined;
                nameTtsSegments:
                  | Array<{
                      __typename: 'TtsSegment';
                      alphabet: TtsAlphabet | null | undefined;
                      fallbackText: string | null | undefined;
                      lang: string | null | undefined;
                      pronunciation: string | null | undefined;
                      separator: string | null | undefined;
                      surface: string | null | undefined;
                    }>
                  | null
                  | undefined;
              }>
            | null
            | undefined;
        }
      | null
      | undefined;
  }>;
};

export type GetStationsByIdsQueryVariables = Exact<{
  ids: Array<Scalars['Int']['input']> | Scalars['Int']['input'];
}>;

export type GetStationsByIdsQuery = {
  stations: Array<{
    __typename: 'Station';
    trackDistanceFromPrevious: number | null | undefined;
    id: number | null | undefined;
    groupId: number | null | undefined;
    name: string | null | undefined;
    nameKatakana: string | null | undefined;
    nameRoman: string | null | undefined;
    nameChinese: string | null | undefined;
    nameKorean: string | null | undefined;
    threeLetterCode: string | null | undefined;
    platformCode: string | null | undefined;
    latitude: number | null | undefined;
    longitude: number | null | undefined;
    prefectureId: number | null | undefined;
    hasTrainTypes: boolean | null | undefined;
    stopCondition: StopCondition | null | undefined;
    nameTtsSegments:
      | Array<{
          __typename: 'TtsSegment';
          alphabet: TtsAlphabet | null | undefined;
          fallbackText: string | null | undefined;
          lang: string | null | undefined;
          pronunciation: string | null | undefined;
          separator: string | null | undefined;
          surface: string | null | undefined;
        }>
      | null
      | undefined;
    stationNumbers:
      | Array<{
          __typename: 'StationNumber';
          lineSymbol: string | null | undefined;
          lineSymbolColor: string | null | undefined;
          lineSymbolShape: string | null | undefined;
          stationNumber: string | null | undefined;
        }>
      | null
      | undefined;
    line:
      | {
          __typename: 'LineNested';
          id: number | null | undefined;
          color: string | null | undefined;
          lineType: LineType | null | undefined;
          nameKatakana: string | null | undefined;
          nameRoman: string | null | undefined;
          nameShort: string | null | undefined;
          nameChinese: string | null | undefined;
          nameKorean: string | null | undefined;
          transportType: TransportType | null | undefined;
          company:
            | {
                __typename: 'Company';
                id: number | null | undefined;
                nameEnglishShort: string | null | undefined;
                nameKatakana: string | null | undefined;
                nameShort: string | null | undefined;
              }
            | null
            | undefined;
          lineSymbols:
            | Array<{
                __typename: 'LineSymbol';
                color: string | null | undefined;
                shape: string | null | undefined;
                symbol: string | null | undefined;
              }>
            | null
            | undefined;
          station:
            | {
                __typename: 'StationNested';
                id: number | null | undefined;
                groupId: number | null | undefined;
                platformCode: string | null | undefined;
                name: string | null | undefined;
                nameRoman: string | null | undefined;
                nameChinese: string | null | undefined;
                nameKorean: string | null | undefined;
                hasTrainTypes: boolean | null | undefined;
                stationNumbers:
                  | Array<{
                      __typename: 'StationNumber';
                      lineSymbol: string | null | undefined;
                      lineSymbolColor: string | null | undefined;
                      lineSymbolShape: string | null | undefined;
                      stationNumber: string | null | undefined;
                    }>
                  | null
                  | undefined;
              }
            | null
            | undefined;
          nameTtsSegments:
            | Array<{
                __typename: 'TtsSegment';
                alphabet: TtsAlphabet | null | undefined;
                fallbackText: string | null | undefined;
                lang: string | null | undefined;
                pronunciation: string | null | undefined;
                separator: string | null | undefined;
                surface: string | null | undefined;
              }>
            | null
            | undefined;
        }
      | null
      | undefined;
    lines:
      | Array<{
          __typename: 'LineNested';
          id: number | null | undefined;
          color: string | null | undefined;
          lineType: LineType | null | undefined;
          nameKatakana: string | null | undefined;
          nameRoman: string | null | undefined;
          nameShort: string | null | undefined;
          nameChinese: string | null | undefined;
          nameKorean: string | null | undefined;
          transportType: TransportType | null | undefined;
          company:
            | {
                __typename: 'Company';
                id: number | null | undefined;
                nameEnglishShort: string | null | undefined;
                nameKatakana: string | null | undefined;
                nameShort: string | null | undefined;
              }
            | null
            | undefined;
          lineSymbols:
            | Array<{
                __typename: 'LineSymbol';
                color: string | null | undefined;
                shape: string | null | undefined;
                symbol: string | null | undefined;
              }>
            | null
            | undefined;
          station:
            | {
                __typename: 'StationNested';
                id: number | null | undefined;
                groupId: number | null | undefined;
                platformCode: string | null | undefined;
                name: string | null | undefined;
                nameRoman: string | null | undefined;
                nameChinese: string | null | undefined;
                nameKorean: string | null | undefined;
                hasTrainTypes: boolean | null | undefined;
                stationNumbers:
                  | Array<{
                      __typename: 'StationNumber';
                      lineSymbol: string | null | undefined;
                      lineSymbolColor: string | null | undefined;
                      lineSymbolShape: string | null | undefined;
                      stationNumber: string | null | undefined;
                    }>
                  | null
                  | undefined;
              }
            | null
            | undefined;
          nameTtsSegments:
            | Array<{
                __typename: 'TtsSegment';
                alphabet: TtsAlphabet | null | undefined;
                fallbackText: string | null | undefined;
                lang: string | null | undefined;
                pronunciation: string | null | undefined;
                separator: string | null | undefined;
                surface: string | null | undefined;
              }>
            | null
            | undefined;
        }>
      | null
      | undefined;
    trainType:
      | {
          __typename: 'TrainTypeNested';
          id: number | null | undefined;
          typeId: number | null | undefined;
          groupId: number | null | undefined;
          name: string | null | undefined;
          nameKatakana: string | null | undefined;
          nameRoman: string | null | undefined;
          nameRomanIpa: string | null | undefined;
          nameChinese: string | null | undefined;
          nameKorean: string | null | undefined;
          color: string | null | undefined;
          direction: TrainDirection | null | undefined;
          kind: TrainTypeKind | null | undefined;
          nameTtsSegments:
            | Array<{
                __typename: 'TtsSegment';
                alphabet: TtsAlphabet | null | undefined;
                fallbackText: string | null | undefined;
                lang: string | null | undefined;
                pronunciation: string | null | undefined;
                separator: string | null | undefined;
                surface: string | null | undefined;
              }>
            | null
            | undefined;
          line:
            | {
                __typename: 'LineNested';
                id: number | null | undefined;
                color: string | null | undefined;
                lineType: LineType | null | undefined;
                nameFull: string | null | undefined;
                nameKatakana: string | null | undefined;
                nameRoman: string | null | undefined;
                nameRomanIpa: string | null | undefined;
                nameShort: string | null | undefined;
                nameChinese: string | null | undefined;
                nameKorean: string | null | undefined;
                status: OperationStatus | null | undefined;
                transportType: TransportType | null | undefined;
                company:
                  | {
                      __typename: 'Company';
                      id: number | null | undefined;
                      nameEnglishShort: string | null | undefined;
                      nameKatakana: string | null | undefined;
                      nameShort: string | null | undefined;
                    }
                  | null
                  | undefined;
                lineSymbols:
                  | Array<{
                      __typename: 'LineSymbol';
                      color: string | null | undefined;
                      shape: string | null | undefined;
                      symbol: string | null | undefined;
                    }>
                  | null
                  | undefined;
                station:
                  | {
                      __typename: 'StationNested';
                      id: number | null | undefined;
                      groupId: number | null | undefined;
                      name: string | null | undefined;
                      nameRoman: string | null | undefined;
                      nameRomanIpa: string | null | undefined;
                      nameChinese: string | null | undefined;
                      nameKorean: string | null | undefined;
                      hasTrainTypes: boolean | null | undefined;
                      nameTtsSegments:
                        | Array<{
                            __typename: 'TtsSegment';
                            alphabet: TtsAlphabet | null | undefined;
                            fallbackText: string | null | undefined;
                            lang: string | null | undefined;
                            pronunciation: string | null | undefined;
                            separator: string | null | undefined;
                            surface: string | null | undefined;
                          }>
                        | null
                        | undefined;
                      stationNumbers:
                        | Array<{
                            __typename: 'StationNumber';
                            lineSymbol: string | null | undefined;
                            lineSymbolColor: string | null | undefined;
                            lineSymbolShape: string | null | undefined;
                            stationNumber: string | null | undefined;
                          }>
                        | null
                        | undefined;
                    }
                  | null
                  | undefined;
                trainType:
                  | {
                      __typename: 'TrainTypeNested';
                      id: number | null | undefined;
                      typeId: number | null | undefined;
                      groupId: number | null | undefined;
                      name: string | null | undefined;
                      nameKatakana: string | null | undefined;
                      nameRoman: string | null | undefined;
                      nameRomanIpa: string | null | undefined;
                      nameChinese: string | null | undefined;
                      nameKorean: string | null | undefined;
                      color: string | null | undefined;
                      direction: TrainDirection | null | undefined;
                      kind: TrainTypeKind | null | undefined;
                      nameTtsSegments:
                        | Array<{
                            __typename: 'TtsSegment';
                            alphabet: TtsAlphabet | null | undefined;
                            fallbackText: string | null | undefined;
                            lang: string | null | undefined;
                            pronunciation: string | null | undefined;
                            separator: string | null | undefined;
                            surface: string | null | undefined;
                          }>
                        | null
                        | undefined;
                    }
                  | null
                  | undefined;
                nameTtsSegments:
                  | Array<{
                      __typename: 'TtsSegment';
                      alphabet: TtsAlphabet | null | undefined;
                      fallbackText: string | null | undefined;
                      lang: string | null | undefined;
                      pronunciation: string | null | undefined;
                      separator: string | null | undefined;
                      surface: string | null | undefined;
                    }>
                  | null
                  | undefined;
              }
            | null
            | undefined;
          lines:
            | Array<{
                __typename: 'LineNested';
                id: number | null | undefined;
                color: string | null | undefined;
                lineType: LineType | null | undefined;
                nameFull: string | null | undefined;
                nameKatakana: string | null | undefined;
                nameRoman: string | null | undefined;
                nameRomanIpa: string | null | undefined;
                nameShort: string | null | undefined;
                nameChinese: string | null | undefined;
                nameKorean: string | null | undefined;
                status: OperationStatus | null | undefined;
                transportType: TransportType | null | undefined;
                company:
                  | {
                      __typename: 'Company';
                      id: number | null | undefined;
                      nameEnglishShort: string | null | undefined;
                      nameKatakana: string | null | undefined;
                      nameShort: string | null | undefined;
                    }
                  | null
                  | undefined;
                lineSymbols:
                  | Array<{
                      __typename: 'LineSymbol';
                      color: string | null | undefined;
                      shape: string | null | undefined;
                      symbol: string | null | undefined;
                    }>
                  | null
                  | undefined;
                station:
                  | {
                      __typename: 'StationNested';
                      id: number | null | undefined;
                      groupId: number | null | undefined;
                      name: string | null | undefined;
                      nameRoman: string | null | undefined;
                      nameRomanIpa: string | null | undefined;
                      nameChinese: string | null | undefined;
                      nameKorean: string | null | undefined;
                      hasTrainTypes: boolean | null | undefined;
                      nameTtsSegments:
                        | Array<{
                            __typename: 'TtsSegment';
                            alphabet: TtsAlphabet | null | undefined;
                            fallbackText: string | null | undefined;
                            lang: string | null | undefined;
                            pronunciation: string | null | undefined;
                            separator: string | null | undefined;
                            surface: string | null | undefined;
                          }>
                        | null
                        | undefined;
                      stationNumbers:
                        | Array<{
                            __typename: 'StationNumber';
                            lineSymbol: string | null | undefined;
                            lineSymbolColor: string | null | undefined;
                            lineSymbolShape: string | null | undefined;
                            stationNumber: string | null | undefined;
                          }>
                        | null
                        | undefined;
                    }
                  | null
                  | undefined;
                trainType:
                  | {
                      __typename: 'TrainTypeNested';
                      id: number | null | undefined;
                      typeId: number | null | undefined;
                      groupId: number | null | undefined;
                      name: string | null | undefined;
                      nameKatakana: string | null | undefined;
                      nameRoman: string | null | undefined;
                      nameRomanIpa: string | null | undefined;
                      nameChinese: string | null | undefined;
                      nameKorean: string | null | undefined;
                      color: string | null | undefined;
                      direction: TrainDirection | null | undefined;
                      kind: TrainTypeKind | null | undefined;
                      nameTtsSegments:
                        | Array<{
                            __typename: 'TtsSegment';
                            alphabet: TtsAlphabet | null | undefined;
                            fallbackText: string | null | undefined;
                            lang: string | null | undefined;
                            pronunciation: string | null | undefined;
                            separator: string | null | undefined;
                            surface: string | null | undefined;
                          }>
                        | null
                        | undefined;
                    }
                  | null
                  | undefined;
                nameTtsSegments:
                  | Array<{
                      __typename: 'TtsSegment';
                      alphabet: TtsAlphabet | null | undefined;
                      fallbackText: string | null | undefined;
                      lang: string | null | undefined;
                      pronunciation: string | null | undefined;
                      separator: string | null | undefined;
                      surface: string | null | undefined;
                    }>
                  | null
                  | undefined;
              }>
            | null
            | undefined;
        }
      | null
      | undefined;
  }>;
};

export type LineRouteFieldsFragment = {
  __typename: 'LineNested';
  id: number | null | undefined;
  color: string | null | undefined;
  lineType: LineType | null | undefined;
  nameShort: string | null | undefined;
  nameRoman: string | null | undefined;
  nameRomanIpa: string | null | undefined;
  lineSymbols:
    | Array<{
        __typename: 'LineSymbol';
        color: string | null | undefined;
        shape: string | null | undefined;
        symbol: string | null | undefined;
      }>
    | null
    | undefined;
  station:
    | {
        __typename: 'StationNested';
        id: number | null | undefined;
        groupId: number | null | undefined;
        name: string | null | undefined;
        nameRoman: string | null | undefined;
        nameRomanIpa: string | null | undefined;
        nameChinese: string | null | undefined;
        nameKorean: string | null | undefined;
        hasTrainTypes: boolean | null | undefined;
        stationNumbers:
          | Array<{
              __typename: 'StationNumber';
              lineSymbol: string | null | undefined;
              lineSymbolColor: string | null | undefined;
              lineSymbolShape: string | null | undefined;
              stationNumber: string | null | undefined;
            }>
          | null
          | undefined;
      }
    | null
    | undefined;
  trainType:
    | {
        __typename: 'TrainTypeNested';
        typeId: number | null | undefined;
        name: string | null | undefined;
        nameRoman: string | null | undefined;
      }
    | null
    | undefined;
  company:
    | {
        __typename: 'Company';
        id: number | null | undefined;
        nameShort: string | null | undefined;
        nameEnglishShort: string | null | undefined;
      }
    | null
    | undefined;
};

export type TrainTypeRouteFieldsFragment = {
  __typename: 'TrainType';
  id: number | null | undefined;
  typeId: number | null | undefined;
  groupId: number | null | undefined;
  name: string | null | undefined;
  nameRoman: string | null | undefined;
  color: string | null | undefined;
  kind: TrainTypeKind | null | undefined;
  line:
    | {
        __typename: 'LineNested';
        id: number | null | undefined;
        color: string | null | undefined;
        lineType: LineType | null | undefined;
        nameShort: string | null | undefined;
        nameRoman: string | null | undefined;
        nameRomanIpa: string | null | undefined;
        lineSymbols:
          | Array<{
              __typename: 'LineSymbol';
              color: string | null | undefined;
              shape: string | null | undefined;
              symbol: string | null | undefined;
            }>
          | null
          | undefined;
        station:
          | {
              __typename: 'StationNested';
              id: number | null | undefined;
              groupId: number | null | undefined;
              name: string | null | undefined;
              nameRoman: string | null | undefined;
              nameRomanIpa: string | null | undefined;
              nameChinese: string | null | undefined;
              nameKorean: string | null | undefined;
              hasTrainTypes: boolean | null | undefined;
              stationNumbers:
                | Array<{
                    __typename: 'StationNumber';
                    lineSymbol: string | null | undefined;
                    lineSymbolColor: string | null | undefined;
                    lineSymbolShape: string | null | undefined;
                    stationNumber: string | null | undefined;
                  }>
                | null
                | undefined;
            }
          | null
          | undefined;
        trainType:
          | {
              __typename: 'TrainTypeNested';
              typeId: number | null | undefined;
              name: string | null | undefined;
              nameRoman: string | null | undefined;
            }
          | null
          | undefined;
        company:
          | {
              __typename: 'Company';
              id: number | null | undefined;
              nameShort: string | null | undefined;
              nameEnglishShort: string | null | undefined;
            }
          | null
          | undefined;
      }
    | null
    | undefined;
  lines:
    | Array<{
        __typename: 'LineNested';
        id: number | null | undefined;
        color: string | null | undefined;
        lineType: LineType | null | undefined;
        nameShort: string | null | undefined;
        nameRoman: string | null | undefined;
        nameRomanIpa: string | null | undefined;
        lineSymbols:
          | Array<{
              __typename: 'LineSymbol';
              color: string | null | undefined;
              shape: string | null | undefined;
              symbol: string | null | undefined;
            }>
          | null
          | undefined;
        station:
          | {
              __typename: 'StationNested';
              id: number | null | undefined;
              groupId: number | null | undefined;
              name: string | null | undefined;
              nameRoman: string | null | undefined;
              nameRomanIpa: string | null | undefined;
              nameChinese: string | null | undefined;
              nameKorean: string | null | undefined;
              hasTrainTypes: boolean | null | undefined;
              stationNumbers:
                | Array<{
                    __typename: 'StationNumber';
                    lineSymbol: string | null | undefined;
                    lineSymbolColor: string | null | undefined;
                    lineSymbolShape: string | null | undefined;
                    stationNumber: string | null | undefined;
                  }>
                | null
                | undefined;
            }
          | null
          | undefined;
        trainType:
          | {
              __typename: 'TrainTypeNested';
              typeId: number | null | undefined;
              name: string | null | undefined;
              nameRoman: string | null | undefined;
            }
          | null
          | undefined;
        company:
          | {
              __typename: 'Company';
              id: number | null | undefined;
              nameShort: string | null | undefined;
              nameEnglishShort: string | null | undefined;
            }
          | null
          | undefined;
      }>
    | null
    | undefined;
};

export type GetConnectedRoutesQueryVariables = Exact<{
  fromStationGroupId: Scalars['Int']['input'];
  toStationGroupId: Scalars['Int']['input'];
  viaLineId: InputMaybe<Scalars['Int']['input']>;
}>;

export type GetConnectedRoutesQuery = {
  connectedRoutes: Array<{
    __typename: 'ConnectedRoute';
    totalSeconds: number;
    legs:
      | Array<{
          __typename: 'RouteLeg';
          recommendedGroupId: number;
          stationGroupIds: Array<number> | null | undefined;
          trainTypes:
            | Array<{
                __typename: 'TrainType';
                id: number | null | undefined;
                typeId: number | null | undefined;
                groupId: number | null | undefined;
                name: string | null | undefined;
                nameRoman: string | null | undefined;
                color: string | null | undefined;
                kind: TrainTypeKind | null | undefined;
                line:
                  | {
                      __typename: 'LineNested';
                      id: number | null | undefined;
                      color: string | null | undefined;
                      lineType: LineType | null | undefined;
                      nameShort: string | null | undefined;
                      nameRoman: string | null | undefined;
                      nameRomanIpa: string | null | undefined;
                      lineSymbols:
                        | Array<{
                            __typename: 'LineSymbol';
                            color: string | null | undefined;
                            shape: string | null | undefined;
                            symbol: string | null | undefined;
                          }>
                        | null
                        | undefined;
                      station:
                        | {
                            __typename: 'StationNested';
                            id: number | null | undefined;
                            groupId: number | null | undefined;
                            name: string | null | undefined;
                            nameRoman: string | null | undefined;
                            nameRomanIpa: string | null | undefined;
                            nameChinese: string | null | undefined;
                            nameKorean: string | null | undefined;
                            hasTrainTypes: boolean | null | undefined;
                            stationNumbers:
                              | Array<{
                                  __typename: 'StationNumber';
                                  lineSymbol: string | null | undefined;
                                  lineSymbolColor: string | null | undefined;
                                  lineSymbolShape: string | null | undefined;
                                  stationNumber: string | null | undefined;
                                }>
                              | null
                              | undefined;
                          }
                        | null
                        | undefined;
                      trainType:
                        | {
                            __typename: 'TrainTypeNested';
                            typeId: number | null | undefined;
                            name: string | null | undefined;
                            nameRoman: string | null | undefined;
                          }
                        | null
                        | undefined;
                      company:
                        | {
                            __typename: 'Company';
                            id: number | null | undefined;
                            nameShort: string | null | undefined;
                            nameEnglishShort: string | null | undefined;
                          }
                        | null
                        | undefined;
                    }
                  | null
                  | undefined;
                lines:
                  | Array<{
                      __typename: 'LineNested';
                      id: number | null | undefined;
                      color: string | null | undefined;
                      lineType: LineType | null | undefined;
                      nameShort: string | null | undefined;
                      nameRoman: string | null | undefined;
                      nameRomanIpa: string | null | undefined;
                      lineSymbols:
                        | Array<{
                            __typename: 'LineSymbol';
                            color: string | null | undefined;
                            shape: string | null | undefined;
                            symbol: string | null | undefined;
                          }>
                        | null
                        | undefined;
                      station:
                        | {
                            __typename: 'StationNested';
                            id: number | null | undefined;
                            groupId: number | null | undefined;
                            name: string | null | undefined;
                            nameRoman: string | null | undefined;
                            nameRomanIpa: string | null | undefined;
                            nameChinese: string | null | undefined;
                            nameKorean: string | null | undefined;
                            hasTrainTypes: boolean | null | undefined;
                            stationNumbers:
                              | Array<{
                                  __typename: 'StationNumber';
                                  lineSymbol: string | null | undefined;
                                  lineSymbolColor: string | null | undefined;
                                  lineSymbolShape: string | null | undefined;
                                  stationNumber: string | null | undefined;
                                }>
                              | null
                              | undefined;
                          }
                        | null
                        | undefined;
                      trainType:
                        | {
                            __typename: 'TrainTypeNested';
                            typeId: number | null | undefined;
                            name: string | null | undefined;
                            nameRoman: string | null | undefined;
                          }
                        | null
                        | undefined;
                      company:
                        | {
                            __typename: 'Company';
                            id: number | null | undefined;
                            nameShort: string | null | undefined;
                            nameEnglishShort: string | null | undefined;
                          }
                        | null
                        | undefined;
                    }>
                  | null
                  | undefined;
              }>
            | null
            | undefined;
          fromStation:
            | {
                __typename: 'Station';
                id: number | null | undefined;
                groupId: number | null | undefined;
                name: string | null | undefined;
                nameKatakana: string | null | undefined;
                nameRoman: string | null | undefined;
                nameChinese: string | null | undefined;
                nameKorean: string | null | undefined;
                threeLetterCode: string | null | undefined;
                platformCode: string | null | undefined;
                latitude: number | null | undefined;
                longitude: number | null | undefined;
                prefectureId: number | null | undefined;
                hasTrainTypes: boolean | null | undefined;
                stopCondition: StopCondition | null | undefined;
                nameTtsSegments:
                  | Array<{
                      __typename: 'TtsSegment';
                      alphabet: TtsAlphabet | null | undefined;
                      fallbackText: string | null | undefined;
                      lang: string | null | undefined;
                      pronunciation: string | null | undefined;
                      separator: string | null | undefined;
                      surface: string | null | undefined;
                    }>
                  | null
                  | undefined;
                stationNumbers:
                  | Array<{
                      __typename: 'StationNumber';
                      lineSymbol: string | null | undefined;
                      lineSymbolColor: string | null | undefined;
                      lineSymbolShape: string | null | undefined;
                      stationNumber: string | null | undefined;
                    }>
                  | null
                  | undefined;
                line:
                  | {
                      __typename: 'LineNested';
                      id: number | null | undefined;
                      color: string | null | undefined;
                      lineType: LineType | null | undefined;
                      nameKatakana: string | null | undefined;
                      nameRoman: string | null | undefined;
                      nameShort: string | null | undefined;
                      nameChinese: string | null | undefined;
                      nameKorean: string | null | undefined;
                      transportType: TransportType | null | undefined;
                      company:
                        | {
                            __typename: 'Company';
                            id: number | null | undefined;
                            nameEnglishShort: string | null | undefined;
                            nameKatakana: string | null | undefined;
                            nameShort: string | null | undefined;
                          }
                        | null
                        | undefined;
                      lineSymbols:
                        | Array<{
                            __typename: 'LineSymbol';
                            color: string | null | undefined;
                            shape: string | null | undefined;
                            symbol: string | null | undefined;
                          }>
                        | null
                        | undefined;
                      station:
                        | {
                            __typename: 'StationNested';
                            id: number | null | undefined;
                            groupId: number | null | undefined;
                            platformCode: string | null | undefined;
                            name: string | null | undefined;
                            nameRoman: string | null | undefined;
                            nameChinese: string | null | undefined;
                            nameKorean: string | null | undefined;
                            hasTrainTypes: boolean | null | undefined;
                            stationNumbers:
                              | Array<{
                                  __typename: 'StationNumber';
                                  lineSymbol: string | null | undefined;
                                  lineSymbolColor: string | null | undefined;
                                  lineSymbolShape: string | null | undefined;
                                  stationNumber: string | null | undefined;
                                }>
                              | null
                              | undefined;
                          }
                        | null
                        | undefined;
                      nameTtsSegments:
                        | Array<{
                            __typename: 'TtsSegment';
                            alphabet: TtsAlphabet | null | undefined;
                            fallbackText: string | null | undefined;
                            lang: string | null | undefined;
                            pronunciation: string | null | undefined;
                            separator: string | null | undefined;
                            surface: string | null | undefined;
                          }>
                        | null
                        | undefined;
                    }
                  | null
                  | undefined;
                lines:
                  | Array<{
                      __typename: 'LineNested';
                      id: number | null | undefined;
                      color: string | null | undefined;
                      lineType: LineType | null | undefined;
                      nameKatakana: string | null | undefined;
                      nameRoman: string | null | undefined;
                      nameShort: string | null | undefined;
                      nameChinese: string | null | undefined;
                      nameKorean: string | null | undefined;
                      transportType: TransportType | null | undefined;
                      company:
                        | {
                            __typename: 'Company';
                            id: number | null | undefined;
                            nameEnglishShort: string | null | undefined;
                            nameKatakana: string | null | undefined;
                            nameShort: string | null | undefined;
                          }
                        | null
                        | undefined;
                      lineSymbols:
                        | Array<{
                            __typename: 'LineSymbol';
                            color: string | null | undefined;
                            shape: string | null | undefined;
                            symbol: string | null | undefined;
                          }>
                        | null
                        | undefined;
                      station:
                        | {
                            __typename: 'StationNested';
                            id: number | null | undefined;
                            groupId: number | null | undefined;
                            platformCode: string | null | undefined;
                            name: string | null | undefined;
                            nameRoman: string | null | undefined;
                            nameChinese: string | null | undefined;
                            nameKorean: string | null | undefined;
                            hasTrainTypes: boolean | null | undefined;
                            stationNumbers:
                              | Array<{
                                  __typename: 'StationNumber';
                                  lineSymbol: string | null | undefined;
                                  lineSymbolColor: string | null | undefined;
                                  lineSymbolShape: string | null | undefined;
                                  stationNumber: string | null | undefined;
                                }>
                              | null
                              | undefined;
                          }
                        | null
                        | undefined;
                      nameTtsSegments:
                        | Array<{
                            __typename: 'TtsSegment';
                            alphabet: TtsAlphabet | null | undefined;
                            fallbackText: string | null | undefined;
                            lang: string | null | undefined;
                            pronunciation: string | null | undefined;
                            separator: string | null | undefined;
                            surface: string | null | undefined;
                          }>
                        | null
                        | undefined;
                    }>
                  | null
                  | undefined;
                trainType:
                  | {
                      __typename: 'TrainTypeNested';
                      id: number | null | undefined;
                      typeId: number | null | undefined;
                      groupId: number | null | undefined;
                      name: string | null | undefined;
                      nameKatakana: string | null | undefined;
                      nameRoman: string | null | undefined;
                      nameRomanIpa: string | null | undefined;
                      nameChinese: string | null | undefined;
                      nameKorean: string | null | undefined;
                      color: string | null | undefined;
                      direction: TrainDirection | null | undefined;
                      kind: TrainTypeKind | null | undefined;
                      nameTtsSegments:
                        | Array<{
                            __typename: 'TtsSegment';
                            alphabet: TtsAlphabet | null | undefined;
                            fallbackText: string | null | undefined;
                            lang: string | null | undefined;
                            pronunciation: string | null | undefined;
                            separator: string | null | undefined;
                            surface: string | null | undefined;
                          }>
                        | null
                        | undefined;
                      line:
                        | {
                            __typename: 'LineNested';
                            id: number | null | undefined;
                            color: string | null | undefined;
                            lineType: LineType | null | undefined;
                            nameFull: string | null | undefined;
                            nameKatakana: string | null | undefined;
                            nameRoman: string | null | undefined;
                            nameRomanIpa: string | null | undefined;
                            nameShort: string | null | undefined;
                            nameChinese: string | null | undefined;
                            nameKorean: string | null | undefined;
                            status: OperationStatus | null | undefined;
                            transportType: TransportType | null | undefined;
                            company:
                              | {
                                  __typename: 'Company';
                                  id: number | null | undefined;
                                  nameEnglishShort: string | null | undefined;
                                  nameKatakana: string | null | undefined;
                                  nameShort: string | null | undefined;
                                }
                              | null
                              | undefined;
                            lineSymbols:
                              | Array<{
                                  __typename: 'LineSymbol';
                                  color: string | null | undefined;
                                  shape: string | null | undefined;
                                  symbol: string | null | undefined;
                                }>
                              | null
                              | undefined;
                            station:
                              | {
                                  __typename: 'StationNested';
                                  id: number | null | undefined;
                                  groupId: number | null | undefined;
                                  name: string | null | undefined;
                                  nameRoman: string | null | undefined;
                                  nameRomanIpa: string | null | undefined;
                                  nameChinese: string | null | undefined;
                                  nameKorean: string | null | undefined;
                                  hasTrainTypes: boolean | null | undefined;
                                  nameTtsSegments:
                                    | Array<{
                                        __typename: 'TtsSegment';
                                        alphabet:
                                          | TtsAlphabet
                                          | null
                                          | undefined;
                                        fallbackText: string | null | undefined;
                                        lang: string | null | undefined;
                                        pronunciation:
                                          | string
                                          | null
                                          | undefined;
                                        separator: string | null | undefined;
                                        surface: string | null | undefined;
                                      }>
                                    | null
                                    | undefined;
                                  stationNumbers:
                                    | Array<{
                                        __typename: 'StationNumber';
                                        lineSymbol: string | null | undefined;
                                        lineSymbolColor:
                                          | string
                                          | null
                                          | undefined;
                                        lineSymbolShape:
                                          | string
                                          | null
                                          | undefined;
                                        stationNumber:
                                          | string
                                          | null
                                          | undefined;
                                      }>
                                    | null
                                    | undefined;
                                }
                              | null
                              | undefined;
                            trainType:
                              | {
                                  __typename: 'TrainTypeNested';
                                  id: number | null | undefined;
                                  typeId: number | null | undefined;
                                  groupId: number | null | undefined;
                                  name: string | null | undefined;
                                  nameKatakana: string | null | undefined;
                                  nameRoman: string | null | undefined;
                                  nameRomanIpa: string | null | undefined;
                                  nameChinese: string | null | undefined;
                                  nameKorean: string | null | undefined;
                                  color: string | null | undefined;
                                  direction: TrainDirection | null | undefined;
                                  kind: TrainTypeKind | null | undefined;
                                  nameTtsSegments:
                                    | Array<{
                                        __typename: 'TtsSegment';
                                        alphabet:
                                          | TtsAlphabet
                                          | null
                                          | undefined;
                                        fallbackText: string | null | undefined;
                                        lang: string | null | undefined;
                                        pronunciation:
                                          | string
                                          | null
                                          | undefined;
                                        separator: string | null | undefined;
                                        surface: string | null | undefined;
                                      }>
                                    | null
                                    | undefined;
                                }
                              | null
                              | undefined;
                            nameTtsSegments:
                              | Array<{
                                  __typename: 'TtsSegment';
                                  alphabet: TtsAlphabet | null | undefined;
                                  fallbackText: string | null | undefined;
                                  lang: string | null | undefined;
                                  pronunciation: string | null | undefined;
                                  separator: string | null | undefined;
                                  surface: string | null | undefined;
                                }>
                              | null
                              | undefined;
                          }
                        | null
                        | undefined;
                      lines:
                        | Array<{
                            __typename: 'LineNested';
                            id: number | null | undefined;
                            color: string | null | undefined;
                            lineType: LineType | null | undefined;
                            nameFull: string | null | undefined;
                            nameKatakana: string | null | undefined;
                            nameRoman: string | null | undefined;
                            nameRomanIpa: string | null | undefined;
                            nameShort: string | null | undefined;
                            nameChinese: string | null | undefined;
                            nameKorean: string | null | undefined;
                            status: OperationStatus | null | undefined;
                            transportType: TransportType | null | undefined;
                            company:
                              | {
                                  __typename: 'Company';
                                  id: number | null | undefined;
                                  nameEnglishShort: string | null | undefined;
                                  nameKatakana: string | null | undefined;
                                  nameShort: string | null | undefined;
                                }
                              | null
                              | undefined;
                            lineSymbols:
                              | Array<{
                                  __typename: 'LineSymbol';
                                  color: string | null | undefined;
                                  shape: string | null | undefined;
                                  symbol: string | null | undefined;
                                }>
                              | null
                              | undefined;
                            station:
                              | {
                                  __typename: 'StationNested';
                                  id: number | null | undefined;
                                  groupId: number | null | undefined;
                                  name: string | null | undefined;
                                  nameRoman: string | null | undefined;
                                  nameRomanIpa: string | null | undefined;
                                  nameChinese: string | null | undefined;
                                  nameKorean: string | null | undefined;
                                  hasTrainTypes: boolean | null | undefined;
                                  nameTtsSegments:
                                    | Array<{
                                        __typename: 'TtsSegment';
                                        alphabet:
                                          | TtsAlphabet
                                          | null
                                          | undefined;
                                        fallbackText: string | null | undefined;
                                        lang: string | null | undefined;
                                        pronunciation:
                                          | string
                                          | null
                                          | undefined;
                                        separator: string | null | undefined;
                                        surface: string | null | undefined;
                                      }>
                                    | null
                                    | undefined;
                                  stationNumbers:
                                    | Array<{
                                        __typename: 'StationNumber';
                                        lineSymbol: string | null | undefined;
                                        lineSymbolColor:
                                          | string
                                          | null
                                          | undefined;
                                        lineSymbolShape:
                                          | string
                                          | null
                                          | undefined;
                                        stationNumber:
                                          | string
                                          | null
                                          | undefined;
                                      }>
                                    | null
                                    | undefined;
                                }
                              | null
                              | undefined;
                            trainType:
                              | {
                                  __typename: 'TrainTypeNested';
                                  id: number | null | undefined;
                                  typeId: number | null | undefined;
                                  groupId: number | null | undefined;
                                  name: string | null | undefined;
                                  nameKatakana: string | null | undefined;
                                  nameRoman: string | null | undefined;
                                  nameRomanIpa: string | null | undefined;
                                  nameChinese: string | null | undefined;
                                  nameKorean: string | null | undefined;
                                  color: string | null | undefined;
                                  direction: TrainDirection | null | undefined;
                                  kind: TrainTypeKind | null | undefined;
                                  nameTtsSegments:
                                    | Array<{
                                        __typename: 'TtsSegment';
                                        alphabet:
                                          | TtsAlphabet
                                          | null
                                          | undefined;
                                        fallbackText: string | null | undefined;
                                        lang: string | null | undefined;
                                        pronunciation:
                                          | string
                                          | null
                                          | undefined;
                                        separator: string | null | undefined;
                                        surface: string | null | undefined;
                                      }>
                                    | null
                                    | undefined;
                                }
                              | null
                              | undefined;
                            nameTtsSegments:
                              | Array<{
                                  __typename: 'TtsSegment';
                                  alphabet: TtsAlphabet | null | undefined;
                                  fallbackText: string | null | undefined;
                                  lang: string | null | undefined;
                                  pronunciation: string | null | undefined;
                                  separator: string | null | undefined;
                                  surface: string | null | undefined;
                                }>
                              | null
                              | undefined;
                          }>
                        | null
                        | undefined;
                    }
                  | null
                  | undefined;
              }
            | null
            | undefined;
          toStation:
            | {
                __typename: 'Station';
                id: number | null | undefined;
                groupId: number | null | undefined;
                name: string | null | undefined;
                nameKatakana: string | null | undefined;
                nameRoman: string | null | undefined;
                nameChinese: string | null | undefined;
                nameKorean: string | null | undefined;
                threeLetterCode: string | null | undefined;
                platformCode: string | null | undefined;
                latitude: number | null | undefined;
                longitude: number | null | undefined;
                prefectureId: number | null | undefined;
                hasTrainTypes: boolean | null | undefined;
                stopCondition: StopCondition | null | undefined;
                nameTtsSegments:
                  | Array<{
                      __typename: 'TtsSegment';
                      alphabet: TtsAlphabet | null | undefined;
                      fallbackText: string | null | undefined;
                      lang: string | null | undefined;
                      pronunciation: string | null | undefined;
                      separator: string | null | undefined;
                      surface: string | null | undefined;
                    }>
                  | null
                  | undefined;
                stationNumbers:
                  | Array<{
                      __typename: 'StationNumber';
                      lineSymbol: string | null | undefined;
                      lineSymbolColor: string | null | undefined;
                      lineSymbolShape: string | null | undefined;
                      stationNumber: string | null | undefined;
                    }>
                  | null
                  | undefined;
                line:
                  | {
                      __typename: 'LineNested';
                      id: number | null | undefined;
                      color: string | null | undefined;
                      lineType: LineType | null | undefined;
                      nameKatakana: string | null | undefined;
                      nameRoman: string | null | undefined;
                      nameShort: string | null | undefined;
                      nameChinese: string | null | undefined;
                      nameKorean: string | null | undefined;
                      transportType: TransportType | null | undefined;
                      company:
                        | {
                            __typename: 'Company';
                            id: number | null | undefined;
                            nameEnglishShort: string | null | undefined;
                            nameKatakana: string | null | undefined;
                            nameShort: string | null | undefined;
                          }
                        | null
                        | undefined;
                      lineSymbols:
                        | Array<{
                            __typename: 'LineSymbol';
                            color: string | null | undefined;
                            shape: string | null | undefined;
                            symbol: string | null | undefined;
                          }>
                        | null
                        | undefined;
                      station:
                        | {
                            __typename: 'StationNested';
                            id: number | null | undefined;
                            groupId: number | null | undefined;
                            platformCode: string | null | undefined;
                            name: string | null | undefined;
                            nameRoman: string | null | undefined;
                            nameChinese: string | null | undefined;
                            nameKorean: string | null | undefined;
                            hasTrainTypes: boolean | null | undefined;
                            stationNumbers:
                              | Array<{
                                  __typename: 'StationNumber';
                                  lineSymbol: string | null | undefined;
                                  lineSymbolColor: string | null | undefined;
                                  lineSymbolShape: string | null | undefined;
                                  stationNumber: string | null | undefined;
                                }>
                              | null
                              | undefined;
                          }
                        | null
                        | undefined;
                      nameTtsSegments:
                        | Array<{
                            __typename: 'TtsSegment';
                            alphabet: TtsAlphabet | null | undefined;
                            fallbackText: string | null | undefined;
                            lang: string | null | undefined;
                            pronunciation: string | null | undefined;
                            separator: string | null | undefined;
                            surface: string | null | undefined;
                          }>
                        | null
                        | undefined;
                    }
                  | null
                  | undefined;
                lines:
                  | Array<{
                      __typename: 'LineNested';
                      id: number | null | undefined;
                      color: string | null | undefined;
                      lineType: LineType | null | undefined;
                      nameKatakana: string | null | undefined;
                      nameRoman: string | null | undefined;
                      nameShort: string | null | undefined;
                      nameChinese: string | null | undefined;
                      nameKorean: string | null | undefined;
                      transportType: TransportType | null | undefined;
                      company:
                        | {
                            __typename: 'Company';
                            id: number | null | undefined;
                            nameEnglishShort: string | null | undefined;
                            nameKatakana: string | null | undefined;
                            nameShort: string | null | undefined;
                          }
                        | null
                        | undefined;
                      lineSymbols:
                        | Array<{
                            __typename: 'LineSymbol';
                            color: string | null | undefined;
                            shape: string | null | undefined;
                            symbol: string | null | undefined;
                          }>
                        | null
                        | undefined;
                      station:
                        | {
                            __typename: 'StationNested';
                            id: number | null | undefined;
                            groupId: number | null | undefined;
                            platformCode: string | null | undefined;
                            name: string | null | undefined;
                            nameRoman: string | null | undefined;
                            nameChinese: string | null | undefined;
                            nameKorean: string | null | undefined;
                            hasTrainTypes: boolean | null | undefined;
                            stationNumbers:
                              | Array<{
                                  __typename: 'StationNumber';
                                  lineSymbol: string | null | undefined;
                                  lineSymbolColor: string | null | undefined;
                                  lineSymbolShape: string | null | undefined;
                                  stationNumber: string | null | undefined;
                                }>
                              | null
                              | undefined;
                          }
                        | null
                        | undefined;
                      nameTtsSegments:
                        | Array<{
                            __typename: 'TtsSegment';
                            alphabet: TtsAlphabet | null | undefined;
                            fallbackText: string | null | undefined;
                            lang: string | null | undefined;
                            pronunciation: string | null | undefined;
                            separator: string | null | undefined;
                            surface: string | null | undefined;
                          }>
                        | null
                        | undefined;
                    }>
                  | null
                  | undefined;
                trainType:
                  | {
                      __typename: 'TrainTypeNested';
                      id: number | null | undefined;
                      typeId: number | null | undefined;
                      groupId: number | null | undefined;
                      name: string | null | undefined;
                      nameKatakana: string | null | undefined;
                      nameRoman: string | null | undefined;
                      nameRomanIpa: string | null | undefined;
                      nameChinese: string | null | undefined;
                      nameKorean: string | null | undefined;
                      color: string | null | undefined;
                      direction: TrainDirection | null | undefined;
                      kind: TrainTypeKind | null | undefined;
                      nameTtsSegments:
                        | Array<{
                            __typename: 'TtsSegment';
                            alphabet: TtsAlphabet | null | undefined;
                            fallbackText: string | null | undefined;
                            lang: string | null | undefined;
                            pronunciation: string | null | undefined;
                            separator: string | null | undefined;
                            surface: string | null | undefined;
                          }>
                        | null
                        | undefined;
                      line:
                        | {
                            __typename: 'LineNested';
                            id: number | null | undefined;
                            color: string | null | undefined;
                            lineType: LineType | null | undefined;
                            nameFull: string | null | undefined;
                            nameKatakana: string | null | undefined;
                            nameRoman: string | null | undefined;
                            nameRomanIpa: string | null | undefined;
                            nameShort: string | null | undefined;
                            nameChinese: string | null | undefined;
                            nameKorean: string | null | undefined;
                            status: OperationStatus | null | undefined;
                            transportType: TransportType | null | undefined;
                            company:
                              | {
                                  __typename: 'Company';
                                  id: number | null | undefined;
                                  nameEnglishShort: string | null | undefined;
                                  nameKatakana: string | null | undefined;
                                  nameShort: string | null | undefined;
                                }
                              | null
                              | undefined;
                            lineSymbols:
                              | Array<{
                                  __typename: 'LineSymbol';
                                  color: string | null | undefined;
                                  shape: string | null | undefined;
                                  symbol: string | null | undefined;
                                }>
                              | null
                              | undefined;
                            station:
                              | {
                                  __typename: 'StationNested';
                                  id: number | null | undefined;
                                  groupId: number | null | undefined;
                                  name: string | null | undefined;
                                  nameRoman: string | null | undefined;
                                  nameRomanIpa: string | null | undefined;
                                  nameChinese: string | null | undefined;
                                  nameKorean: string | null | undefined;
                                  hasTrainTypes: boolean | null | undefined;
                                  nameTtsSegments:
                                    | Array<{
                                        __typename: 'TtsSegment';
                                        alphabet:
                                          | TtsAlphabet
                                          | null
                                          | undefined;
                                        fallbackText: string | null | undefined;
                                        lang: string | null | undefined;
                                        pronunciation:
                                          | string
                                          | null
                                          | undefined;
                                        separator: string | null | undefined;
                                        surface: string | null | undefined;
                                      }>
                                    | null
                                    | undefined;
                                  stationNumbers:
                                    | Array<{
                                        __typename: 'StationNumber';
                                        lineSymbol: string | null | undefined;
                                        lineSymbolColor:
                                          | string
                                          | null
                                          | undefined;
                                        lineSymbolShape:
                                          | string
                                          | null
                                          | undefined;
                                        stationNumber:
                                          | string
                                          | null
                                          | undefined;
                                      }>
                                    | null
                                    | undefined;
                                }
                              | null
                              | undefined;
                            trainType:
                              | {
                                  __typename: 'TrainTypeNested';
                                  id: number | null | undefined;
                                  typeId: number | null | undefined;
                                  groupId: number | null | undefined;
                                  name: string | null | undefined;
                                  nameKatakana: string | null | undefined;
                                  nameRoman: string | null | undefined;
                                  nameRomanIpa: string | null | undefined;
                                  nameChinese: string | null | undefined;
                                  nameKorean: string | null | undefined;
                                  color: string | null | undefined;
                                  direction: TrainDirection | null | undefined;
                                  kind: TrainTypeKind | null | undefined;
                                  nameTtsSegments:
                                    | Array<{
                                        __typename: 'TtsSegment';
                                        alphabet:
                                          | TtsAlphabet
                                          | null
                                          | undefined;
                                        fallbackText: string | null | undefined;
                                        lang: string | null | undefined;
                                        pronunciation:
                                          | string
                                          | null
                                          | undefined;
                                        separator: string | null | undefined;
                                        surface: string | null | undefined;
                                      }>
                                    | null
                                    | undefined;
                                }
                              | null
                              | undefined;
                            nameTtsSegments:
                              | Array<{
                                  __typename: 'TtsSegment';
                                  alphabet: TtsAlphabet | null | undefined;
                                  fallbackText: string | null | undefined;
                                  lang: string | null | undefined;
                                  pronunciation: string | null | undefined;
                                  separator: string | null | undefined;
                                  surface: string | null | undefined;
                                }>
                              | null
                              | undefined;
                          }
                        | null
                        | undefined;
                      lines:
                        | Array<{
                            __typename: 'LineNested';
                            id: number | null | undefined;
                            color: string | null | undefined;
                            lineType: LineType | null | undefined;
                            nameFull: string | null | undefined;
                            nameKatakana: string | null | undefined;
                            nameRoman: string | null | undefined;
                            nameRomanIpa: string | null | undefined;
                            nameShort: string | null | undefined;
                            nameChinese: string | null | undefined;
                            nameKorean: string | null | undefined;
                            status: OperationStatus | null | undefined;
                            transportType: TransportType | null | undefined;
                            company:
                              | {
                                  __typename: 'Company';
                                  id: number | null | undefined;
                                  nameEnglishShort: string | null | undefined;
                                  nameKatakana: string | null | undefined;
                                  nameShort: string | null | undefined;
                                }
                              | null
                              | undefined;
                            lineSymbols:
                              | Array<{
                                  __typename: 'LineSymbol';
                                  color: string | null | undefined;
                                  shape: string | null | undefined;
                                  symbol: string | null | undefined;
                                }>
                              | null
                              | undefined;
                            station:
                              | {
                                  __typename: 'StationNested';
                                  id: number | null | undefined;
                                  groupId: number | null | undefined;
                                  name: string | null | undefined;
                                  nameRoman: string | null | undefined;
                                  nameRomanIpa: string | null | undefined;
                                  nameChinese: string | null | undefined;
                                  nameKorean: string | null | undefined;
                                  hasTrainTypes: boolean | null | undefined;
                                  nameTtsSegments:
                                    | Array<{
                                        __typename: 'TtsSegment';
                                        alphabet:
                                          | TtsAlphabet
                                          | null
                                          | undefined;
                                        fallbackText: string | null | undefined;
                                        lang: string | null | undefined;
                                        pronunciation:
                                          | string
                                          | null
                                          | undefined;
                                        separator: string | null | undefined;
                                        surface: string | null | undefined;
                                      }>
                                    | null
                                    | undefined;
                                  stationNumbers:
                                    | Array<{
                                        __typename: 'StationNumber';
                                        lineSymbol: string | null | undefined;
                                        lineSymbolColor:
                                          | string
                                          | null
                                          | undefined;
                                        lineSymbolShape:
                                          | string
                                          | null
                                          | undefined;
                                        stationNumber:
                                          | string
                                          | null
                                          | undefined;
                                      }>
                                    | null
                                    | undefined;
                                }
                              | null
                              | undefined;
                            trainType:
                              | {
                                  __typename: 'TrainTypeNested';
                                  id: number | null | undefined;
                                  typeId: number | null | undefined;
                                  groupId: number | null | undefined;
                                  name: string | null | undefined;
                                  nameKatakana: string | null | undefined;
                                  nameRoman: string | null | undefined;
                                  nameRomanIpa: string | null | undefined;
                                  nameChinese: string | null | undefined;
                                  nameKorean: string | null | undefined;
                                  color: string | null | undefined;
                                  direction: TrainDirection | null | undefined;
                                  kind: TrainTypeKind | null | undefined;
                                  nameTtsSegments:
                                    | Array<{
                                        __typename: 'TtsSegment';
                                        alphabet:
                                          | TtsAlphabet
                                          | null
                                          | undefined;
                                        fallbackText: string | null | undefined;
                                        lang: string | null | undefined;
                                        pronunciation:
                                          | string
                                          | null
                                          | undefined;
                                        separator: string | null | undefined;
                                        surface: string | null | undefined;
                                      }>
                                    | null
                                    | undefined;
                                }
                              | null
                              | undefined;
                            nameTtsSegments:
                              | Array<{
                                  __typename: 'TtsSegment';
                                  alphabet: TtsAlphabet | null | undefined;
                                  fallbackText: string | null | undefined;
                                  lang: string | null | undefined;
                                  pronunciation: string | null | undefined;
                                  separator: string | null | undefined;
                                  surface: string | null | undefined;
                                }>
                              | null
                              | undefined;
                          }>
                        | null
                        | undefined;
                    }
                  | null
                  | undefined;
              }
            | null
            | undefined;
        }>
      | null
      | undefined;
  }>;
};

export type GetConnectedRoutesSortedQueryVariables = Exact<{
  fromStationGroupId: Scalars['Int']['input'];
  toStationGroupId: Scalars['Int']['input'];
  viaLineId: InputMaybe<Scalars['Int']['input']>;
  sortBy: ConnectedRouteSort;
}>;

export type GetConnectedRoutesSortedQuery = {
  connectedRoutes: Array<{
    __typename: 'ConnectedRoute';
    totalSeconds: number;
    legs:
      | Array<{
          __typename: 'RouteLeg';
          recommendedGroupId: number;
          stationGroupIds: Array<number> | null | undefined;
          trainTypes:
            | Array<{
                __typename: 'TrainType';
                id: number | null | undefined;
                typeId: number | null | undefined;
                groupId: number | null | undefined;
                name: string | null | undefined;
                nameRoman: string | null | undefined;
                color: string | null | undefined;
                kind: TrainTypeKind | null | undefined;
                line:
                  | {
                      __typename: 'LineNested';
                      id: number | null | undefined;
                      color: string | null | undefined;
                      lineType: LineType | null | undefined;
                      nameShort: string | null | undefined;
                      nameRoman: string | null | undefined;
                      nameRomanIpa: string | null | undefined;
                      lineSymbols:
                        | Array<{
                            __typename: 'LineSymbol';
                            color: string | null | undefined;
                            shape: string | null | undefined;
                            symbol: string | null | undefined;
                          }>
                        | null
                        | undefined;
                      station:
                        | {
                            __typename: 'StationNested';
                            id: number | null | undefined;
                            groupId: number | null | undefined;
                            name: string | null | undefined;
                            nameRoman: string | null | undefined;
                            nameRomanIpa: string | null | undefined;
                            nameChinese: string | null | undefined;
                            nameKorean: string | null | undefined;
                            hasTrainTypes: boolean | null | undefined;
                            stationNumbers:
                              | Array<{
                                  __typename: 'StationNumber';
                                  lineSymbol: string | null | undefined;
                                  lineSymbolColor: string | null | undefined;
                                  lineSymbolShape: string | null | undefined;
                                  stationNumber: string | null | undefined;
                                }>
                              | null
                              | undefined;
                          }
                        | null
                        | undefined;
                      trainType:
                        | {
                            __typename: 'TrainTypeNested';
                            typeId: number | null | undefined;
                            name: string | null | undefined;
                            nameRoman: string | null | undefined;
                          }
                        | null
                        | undefined;
                      company:
                        | {
                            __typename: 'Company';
                            id: number | null | undefined;
                            nameShort: string | null | undefined;
                            nameEnglishShort: string | null | undefined;
                          }
                        | null
                        | undefined;
                    }
                  | null
                  | undefined;
                lines:
                  | Array<{
                      __typename: 'LineNested';
                      id: number | null | undefined;
                      color: string | null | undefined;
                      lineType: LineType | null | undefined;
                      nameShort: string | null | undefined;
                      nameRoman: string | null | undefined;
                      nameRomanIpa: string | null | undefined;
                      lineSymbols:
                        | Array<{
                            __typename: 'LineSymbol';
                            color: string | null | undefined;
                            shape: string | null | undefined;
                            symbol: string | null | undefined;
                          }>
                        | null
                        | undefined;
                      station:
                        | {
                            __typename: 'StationNested';
                            id: number | null | undefined;
                            groupId: number | null | undefined;
                            name: string | null | undefined;
                            nameRoman: string | null | undefined;
                            nameRomanIpa: string | null | undefined;
                            nameChinese: string | null | undefined;
                            nameKorean: string | null | undefined;
                            hasTrainTypes: boolean | null | undefined;
                            stationNumbers:
                              | Array<{
                                  __typename: 'StationNumber';
                                  lineSymbol: string | null | undefined;
                                  lineSymbolColor: string | null | undefined;
                                  lineSymbolShape: string | null | undefined;
                                  stationNumber: string | null | undefined;
                                }>
                              | null
                              | undefined;
                          }
                        | null
                        | undefined;
                      trainType:
                        | {
                            __typename: 'TrainTypeNested';
                            typeId: number | null | undefined;
                            name: string | null | undefined;
                            nameRoman: string | null | undefined;
                          }
                        | null
                        | undefined;
                      company:
                        | {
                            __typename: 'Company';
                            id: number | null | undefined;
                            nameShort: string | null | undefined;
                            nameEnglishShort: string | null | undefined;
                          }
                        | null
                        | undefined;
                    }>
                  | null
                  | undefined;
              }>
            | null
            | undefined;
          fromStation:
            | {
                __typename: 'Station';
                id: number | null | undefined;
                groupId: number | null | undefined;
                name: string | null | undefined;
                nameKatakana: string | null | undefined;
                nameRoman: string | null | undefined;
                nameChinese: string | null | undefined;
                nameKorean: string | null | undefined;
                threeLetterCode: string | null | undefined;
                platformCode: string | null | undefined;
                latitude: number | null | undefined;
                longitude: number | null | undefined;
                prefectureId: number | null | undefined;
                hasTrainTypes: boolean | null | undefined;
                stopCondition: StopCondition | null | undefined;
                nameTtsSegments:
                  | Array<{
                      __typename: 'TtsSegment';
                      alphabet: TtsAlphabet | null | undefined;
                      fallbackText: string | null | undefined;
                      lang: string | null | undefined;
                      pronunciation: string | null | undefined;
                      separator: string | null | undefined;
                      surface: string | null | undefined;
                    }>
                  | null
                  | undefined;
                stationNumbers:
                  | Array<{
                      __typename: 'StationNumber';
                      lineSymbol: string | null | undefined;
                      lineSymbolColor: string | null | undefined;
                      lineSymbolShape: string | null | undefined;
                      stationNumber: string | null | undefined;
                    }>
                  | null
                  | undefined;
                line:
                  | {
                      __typename: 'LineNested';
                      id: number | null | undefined;
                      color: string | null | undefined;
                      lineType: LineType | null | undefined;
                      nameKatakana: string | null | undefined;
                      nameRoman: string | null | undefined;
                      nameShort: string | null | undefined;
                      nameChinese: string | null | undefined;
                      nameKorean: string | null | undefined;
                      transportType: TransportType | null | undefined;
                      company:
                        | {
                            __typename: 'Company';
                            id: number | null | undefined;
                            nameEnglishShort: string | null | undefined;
                            nameKatakana: string | null | undefined;
                            nameShort: string | null | undefined;
                          }
                        | null
                        | undefined;
                      lineSymbols:
                        | Array<{
                            __typename: 'LineSymbol';
                            color: string | null | undefined;
                            shape: string | null | undefined;
                            symbol: string | null | undefined;
                          }>
                        | null
                        | undefined;
                      station:
                        | {
                            __typename: 'StationNested';
                            id: number | null | undefined;
                            groupId: number | null | undefined;
                            platformCode: string | null | undefined;
                            name: string | null | undefined;
                            nameRoman: string | null | undefined;
                            nameChinese: string | null | undefined;
                            nameKorean: string | null | undefined;
                            hasTrainTypes: boolean | null | undefined;
                            stationNumbers:
                              | Array<{
                                  __typename: 'StationNumber';
                                  lineSymbol: string | null | undefined;
                                  lineSymbolColor: string | null | undefined;
                                  lineSymbolShape: string | null | undefined;
                                  stationNumber: string | null | undefined;
                                }>
                              | null
                              | undefined;
                          }
                        | null
                        | undefined;
                      nameTtsSegments:
                        | Array<{
                            __typename: 'TtsSegment';
                            alphabet: TtsAlphabet | null | undefined;
                            fallbackText: string | null | undefined;
                            lang: string | null | undefined;
                            pronunciation: string | null | undefined;
                            separator: string | null | undefined;
                            surface: string | null | undefined;
                          }>
                        | null
                        | undefined;
                    }
                  | null
                  | undefined;
                lines:
                  | Array<{
                      __typename: 'LineNested';
                      id: number | null | undefined;
                      color: string | null | undefined;
                      lineType: LineType | null | undefined;
                      nameKatakana: string | null | undefined;
                      nameRoman: string | null | undefined;
                      nameShort: string | null | undefined;
                      nameChinese: string | null | undefined;
                      nameKorean: string | null | undefined;
                      transportType: TransportType | null | undefined;
                      company:
                        | {
                            __typename: 'Company';
                            id: number | null | undefined;
                            nameEnglishShort: string | null | undefined;
                            nameKatakana: string | null | undefined;
                            nameShort: string | null | undefined;
                          }
                        | null
                        | undefined;
                      lineSymbols:
                        | Array<{
                            __typename: 'LineSymbol';
                            color: string | null | undefined;
                            shape: string | null | undefined;
                            symbol: string | null | undefined;
                          }>
                        | null
                        | undefined;
                      station:
                        | {
                            __typename: 'StationNested';
                            id: number | null | undefined;
                            groupId: number | null | undefined;
                            platformCode: string | null | undefined;
                            name: string | null | undefined;
                            nameRoman: string | null | undefined;
                            nameChinese: string | null | undefined;
                            nameKorean: string | null | undefined;
                            hasTrainTypes: boolean | null | undefined;
                            stationNumbers:
                              | Array<{
                                  __typename: 'StationNumber';
                                  lineSymbol: string | null | undefined;
                                  lineSymbolColor: string | null | undefined;
                                  lineSymbolShape: string | null | undefined;
                                  stationNumber: string | null | undefined;
                                }>
                              | null
                              | undefined;
                          }
                        | null
                        | undefined;
                      nameTtsSegments:
                        | Array<{
                            __typename: 'TtsSegment';
                            alphabet: TtsAlphabet | null | undefined;
                            fallbackText: string | null | undefined;
                            lang: string | null | undefined;
                            pronunciation: string | null | undefined;
                            separator: string | null | undefined;
                            surface: string | null | undefined;
                          }>
                        | null
                        | undefined;
                    }>
                  | null
                  | undefined;
                trainType:
                  | {
                      __typename: 'TrainTypeNested';
                      id: number | null | undefined;
                      typeId: number | null | undefined;
                      groupId: number | null | undefined;
                      name: string | null | undefined;
                      nameKatakana: string | null | undefined;
                      nameRoman: string | null | undefined;
                      nameRomanIpa: string | null | undefined;
                      nameChinese: string | null | undefined;
                      nameKorean: string | null | undefined;
                      color: string | null | undefined;
                      direction: TrainDirection | null | undefined;
                      kind: TrainTypeKind | null | undefined;
                      nameTtsSegments:
                        | Array<{
                            __typename: 'TtsSegment';
                            alphabet: TtsAlphabet | null | undefined;
                            fallbackText: string | null | undefined;
                            lang: string | null | undefined;
                            pronunciation: string | null | undefined;
                            separator: string | null | undefined;
                            surface: string | null | undefined;
                          }>
                        | null
                        | undefined;
                      line:
                        | {
                            __typename: 'LineNested';
                            id: number | null | undefined;
                            color: string | null | undefined;
                            lineType: LineType | null | undefined;
                            nameFull: string | null | undefined;
                            nameKatakana: string | null | undefined;
                            nameRoman: string | null | undefined;
                            nameRomanIpa: string | null | undefined;
                            nameShort: string | null | undefined;
                            nameChinese: string | null | undefined;
                            nameKorean: string | null | undefined;
                            status: OperationStatus | null | undefined;
                            transportType: TransportType | null | undefined;
                            company:
                              | {
                                  __typename: 'Company';
                                  id: number | null | undefined;
                                  nameEnglishShort: string | null | undefined;
                                  nameKatakana: string | null | undefined;
                                  nameShort: string | null | undefined;
                                }
                              | null
                              | undefined;
                            lineSymbols:
                              | Array<{
                                  __typename: 'LineSymbol';
                                  color: string | null | undefined;
                                  shape: string | null | undefined;
                                  symbol: string | null | undefined;
                                }>
                              | null
                              | undefined;
                            station:
                              | {
                                  __typename: 'StationNested';
                                  id: number | null | undefined;
                                  groupId: number | null | undefined;
                                  name: string | null | undefined;
                                  nameRoman: string | null | undefined;
                                  nameRomanIpa: string | null | undefined;
                                  nameChinese: string | null | undefined;
                                  nameKorean: string | null | undefined;
                                  hasTrainTypes: boolean | null | undefined;
                                  nameTtsSegments:
                                    | Array<{
                                        __typename: 'TtsSegment';
                                        alphabet:
                                          | TtsAlphabet
                                          | null
                                          | undefined;
                                        fallbackText: string | null | undefined;
                                        lang: string | null | undefined;
                                        pronunciation:
                                          | string
                                          | null
                                          | undefined;
                                        separator: string | null | undefined;
                                        surface: string | null | undefined;
                                      }>
                                    | null
                                    | undefined;
                                  stationNumbers:
                                    | Array<{
                                        __typename: 'StationNumber';
                                        lineSymbol: string | null | undefined;
                                        lineSymbolColor:
                                          | string
                                          | null
                                          | undefined;
                                        lineSymbolShape:
                                          | string
                                          | null
                                          | undefined;
                                        stationNumber:
                                          | string
                                          | null
                                          | undefined;
                                      }>
                                    | null
                                    | undefined;
                                }
                              | null
                              | undefined;
                            trainType:
                              | {
                                  __typename: 'TrainTypeNested';
                                  id: number | null | undefined;
                                  typeId: number | null | undefined;
                                  groupId: number | null | undefined;
                                  name: string | null | undefined;
                                  nameKatakana: string | null | undefined;
                                  nameRoman: string | null | undefined;
                                  nameRomanIpa: string | null | undefined;
                                  nameChinese: string | null | undefined;
                                  nameKorean: string | null | undefined;
                                  color: string | null | undefined;
                                  direction: TrainDirection | null | undefined;
                                  kind: TrainTypeKind | null | undefined;
                                  nameTtsSegments:
                                    | Array<{
                                        __typename: 'TtsSegment';
                                        alphabet:
                                          | TtsAlphabet
                                          | null
                                          | undefined;
                                        fallbackText: string | null | undefined;
                                        lang: string | null | undefined;
                                        pronunciation:
                                          | string
                                          | null
                                          | undefined;
                                        separator: string | null | undefined;
                                        surface: string | null | undefined;
                                      }>
                                    | null
                                    | undefined;
                                }
                              | null
                              | undefined;
                            nameTtsSegments:
                              | Array<{
                                  __typename: 'TtsSegment';
                                  alphabet: TtsAlphabet | null | undefined;
                                  fallbackText: string | null | undefined;
                                  lang: string | null | undefined;
                                  pronunciation: string | null | undefined;
                                  separator: string | null | undefined;
                                  surface: string | null | undefined;
                                }>
                              | null
                              | undefined;
                          }
                        | null
                        | undefined;
                      lines:
                        | Array<{
                            __typename: 'LineNested';
                            id: number | null | undefined;
                            color: string | null | undefined;
                            lineType: LineType | null | undefined;
                            nameFull: string | null | undefined;
                            nameKatakana: string | null | undefined;
                            nameRoman: string | null | undefined;
                            nameRomanIpa: string | null | undefined;
                            nameShort: string | null | undefined;
                            nameChinese: string | null | undefined;
                            nameKorean: string | null | undefined;
                            status: OperationStatus | null | undefined;
                            transportType: TransportType | null | undefined;
                            company:
                              | {
                                  __typename: 'Company';
                                  id: number | null | undefined;
                                  nameEnglishShort: string | null | undefined;
                                  nameKatakana: string | null | undefined;
                                  nameShort: string | null | undefined;
                                }
                              | null
                              | undefined;
                            lineSymbols:
                              | Array<{
                                  __typename: 'LineSymbol';
                                  color: string | null | undefined;
                                  shape: string | null | undefined;
                                  symbol: string | null | undefined;
                                }>
                              | null
                              | undefined;
                            station:
                              | {
                                  __typename: 'StationNested';
                                  id: number | null | undefined;
                                  groupId: number | null | undefined;
                                  name: string | null | undefined;
                                  nameRoman: string | null | undefined;
                                  nameRomanIpa: string | null | undefined;
                                  nameChinese: string | null | undefined;
                                  nameKorean: string | null | undefined;
                                  hasTrainTypes: boolean | null | undefined;
                                  nameTtsSegments:
                                    | Array<{
                                        __typename: 'TtsSegment';
                                        alphabet:
                                          | TtsAlphabet
                                          | null
                                          | undefined;
                                        fallbackText: string | null | undefined;
                                        lang: string | null | undefined;
                                        pronunciation:
                                          | string
                                          | null
                                          | undefined;
                                        separator: string | null | undefined;
                                        surface: string | null | undefined;
                                      }>
                                    | null
                                    | undefined;
                                  stationNumbers:
                                    | Array<{
                                        __typename: 'StationNumber';
                                        lineSymbol: string | null | undefined;
                                        lineSymbolColor:
                                          | string
                                          | null
                                          | undefined;
                                        lineSymbolShape:
                                          | string
                                          | null
                                          | undefined;
                                        stationNumber:
                                          | string
                                          | null
                                          | undefined;
                                      }>
                                    | null
                                    | undefined;
                                }
                              | null
                              | undefined;
                            trainType:
                              | {
                                  __typename: 'TrainTypeNested';
                                  id: number | null | undefined;
                                  typeId: number | null | undefined;
                                  groupId: number | null | undefined;
                                  name: string | null | undefined;
                                  nameKatakana: string | null | undefined;
                                  nameRoman: string | null | undefined;
                                  nameRomanIpa: string | null | undefined;
                                  nameChinese: string | null | undefined;
                                  nameKorean: string | null | undefined;
                                  color: string | null | undefined;
                                  direction: TrainDirection | null | undefined;
                                  kind: TrainTypeKind | null | undefined;
                                  nameTtsSegments:
                                    | Array<{
                                        __typename: 'TtsSegment';
                                        alphabet:
                                          | TtsAlphabet
                                          | null
                                          | undefined;
                                        fallbackText: string | null | undefined;
                                        lang: string | null | undefined;
                                        pronunciation:
                                          | string
                                          | null
                                          | undefined;
                                        separator: string | null | undefined;
                                        surface: string | null | undefined;
                                      }>
                                    | null
                                    | undefined;
                                }
                              | null
                              | undefined;
                            nameTtsSegments:
                              | Array<{
                                  __typename: 'TtsSegment';
                                  alphabet: TtsAlphabet | null | undefined;
                                  fallbackText: string | null | undefined;
                                  lang: string | null | undefined;
                                  pronunciation: string | null | undefined;
                                  separator: string | null | undefined;
                                  surface: string | null | undefined;
                                }>
                              | null
                              | undefined;
                          }>
                        | null
                        | undefined;
                    }
                  | null
                  | undefined;
              }
            | null
            | undefined;
          toStation:
            | {
                __typename: 'Station';
                id: number | null | undefined;
                groupId: number | null | undefined;
                name: string | null | undefined;
                nameKatakana: string | null | undefined;
                nameRoman: string | null | undefined;
                nameChinese: string | null | undefined;
                nameKorean: string | null | undefined;
                threeLetterCode: string | null | undefined;
                platformCode: string | null | undefined;
                latitude: number | null | undefined;
                longitude: number | null | undefined;
                prefectureId: number | null | undefined;
                hasTrainTypes: boolean | null | undefined;
                stopCondition: StopCondition | null | undefined;
                nameTtsSegments:
                  | Array<{
                      __typename: 'TtsSegment';
                      alphabet: TtsAlphabet | null | undefined;
                      fallbackText: string | null | undefined;
                      lang: string | null | undefined;
                      pronunciation: string | null | undefined;
                      separator: string | null | undefined;
                      surface: string | null | undefined;
                    }>
                  | null
                  | undefined;
                stationNumbers:
                  | Array<{
                      __typename: 'StationNumber';
                      lineSymbol: string | null | undefined;
                      lineSymbolColor: string | null | undefined;
                      lineSymbolShape: string | null | undefined;
                      stationNumber: string | null | undefined;
                    }>
                  | null
                  | undefined;
                line:
                  | {
                      __typename: 'LineNested';
                      id: number | null | undefined;
                      color: string | null | undefined;
                      lineType: LineType | null | undefined;
                      nameKatakana: string | null | undefined;
                      nameRoman: string | null | undefined;
                      nameShort: string | null | undefined;
                      nameChinese: string | null | undefined;
                      nameKorean: string | null | undefined;
                      transportType: TransportType | null | undefined;
                      company:
                        | {
                            __typename: 'Company';
                            id: number | null | undefined;
                            nameEnglishShort: string | null | undefined;
                            nameKatakana: string | null | undefined;
                            nameShort: string | null | undefined;
                          }
                        | null
                        | undefined;
                      lineSymbols:
                        | Array<{
                            __typename: 'LineSymbol';
                            color: string | null | undefined;
                            shape: string | null | undefined;
                            symbol: string | null | undefined;
                          }>
                        | null
                        | undefined;
                      station:
                        | {
                            __typename: 'StationNested';
                            id: number | null | undefined;
                            groupId: number | null | undefined;
                            platformCode: string | null | undefined;
                            name: string | null | undefined;
                            nameRoman: string | null | undefined;
                            nameChinese: string | null | undefined;
                            nameKorean: string | null | undefined;
                            hasTrainTypes: boolean | null | undefined;
                            stationNumbers:
                              | Array<{
                                  __typename: 'StationNumber';
                                  lineSymbol: string | null | undefined;
                                  lineSymbolColor: string | null | undefined;
                                  lineSymbolShape: string | null | undefined;
                                  stationNumber: string | null | undefined;
                                }>
                              | null
                              | undefined;
                          }
                        | null
                        | undefined;
                      nameTtsSegments:
                        | Array<{
                            __typename: 'TtsSegment';
                            alphabet: TtsAlphabet | null | undefined;
                            fallbackText: string | null | undefined;
                            lang: string | null | undefined;
                            pronunciation: string | null | undefined;
                            separator: string | null | undefined;
                            surface: string | null | undefined;
                          }>
                        | null
                        | undefined;
                    }
                  | null
                  | undefined;
                lines:
                  | Array<{
                      __typename: 'LineNested';
                      id: number | null | undefined;
                      color: string | null | undefined;
                      lineType: LineType | null | undefined;
                      nameKatakana: string | null | undefined;
                      nameRoman: string | null | undefined;
                      nameShort: string | null | undefined;
                      nameChinese: string | null | undefined;
                      nameKorean: string | null | undefined;
                      transportType: TransportType | null | undefined;
                      company:
                        | {
                            __typename: 'Company';
                            id: number | null | undefined;
                            nameEnglishShort: string | null | undefined;
                            nameKatakana: string | null | undefined;
                            nameShort: string | null | undefined;
                          }
                        | null
                        | undefined;
                      lineSymbols:
                        | Array<{
                            __typename: 'LineSymbol';
                            color: string | null | undefined;
                            shape: string | null | undefined;
                            symbol: string | null | undefined;
                          }>
                        | null
                        | undefined;
                      station:
                        | {
                            __typename: 'StationNested';
                            id: number | null | undefined;
                            groupId: number | null | undefined;
                            platformCode: string | null | undefined;
                            name: string | null | undefined;
                            nameRoman: string | null | undefined;
                            nameChinese: string | null | undefined;
                            nameKorean: string | null | undefined;
                            hasTrainTypes: boolean | null | undefined;
                            stationNumbers:
                              | Array<{
                                  __typename: 'StationNumber';
                                  lineSymbol: string | null | undefined;
                                  lineSymbolColor: string | null | undefined;
                                  lineSymbolShape: string | null | undefined;
                                  stationNumber: string | null | undefined;
                                }>
                              | null
                              | undefined;
                          }
                        | null
                        | undefined;
                      nameTtsSegments:
                        | Array<{
                            __typename: 'TtsSegment';
                            alphabet: TtsAlphabet | null | undefined;
                            fallbackText: string | null | undefined;
                            lang: string | null | undefined;
                            pronunciation: string | null | undefined;
                            separator: string | null | undefined;
                            surface: string | null | undefined;
                          }>
                        | null
                        | undefined;
                    }>
                  | null
                  | undefined;
                trainType:
                  | {
                      __typename: 'TrainTypeNested';
                      id: number | null | undefined;
                      typeId: number | null | undefined;
                      groupId: number | null | undefined;
                      name: string | null | undefined;
                      nameKatakana: string | null | undefined;
                      nameRoman: string | null | undefined;
                      nameRomanIpa: string | null | undefined;
                      nameChinese: string | null | undefined;
                      nameKorean: string | null | undefined;
                      color: string | null | undefined;
                      direction: TrainDirection | null | undefined;
                      kind: TrainTypeKind | null | undefined;
                      nameTtsSegments:
                        | Array<{
                            __typename: 'TtsSegment';
                            alphabet: TtsAlphabet | null | undefined;
                            fallbackText: string | null | undefined;
                            lang: string | null | undefined;
                            pronunciation: string | null | undefined;
                            separator: string | null | undefined;
                            surface: string | null | undefined;
                          }>
                        | null
                        | undefined;
                      line:
                        | {
                            __typename: 'LineNested';
                            id: number | null | undefined;
                            color: string | null | undefined;
                            lineType: LineType | null | undefined;
                            nameFull: string | null | undefined;
                            nameKatakana: string | null | undefined;
                            nameRoman: string | null | undefined;
                            nameRomanIpa: string | null | undefined;
                            nameShort: string | null | undefined;
                            nameChinese: string | null | undefined;
                            nameKorean: string | null | undefined;
                            status: OperationStatus | null | undefined;
                            transportType: TransportType | null | undefined;
                            company:
                              | {
                                  __typename: 'Company';
                                  id: number | null | undefined;
                                  nameEnglishShort: string | null | undefined;
                                  nameKatakana: string | null | undefined;
                                  nameShort: string | null | undefined;
                                }
                              | null
                              | undefined;
                            lineSymbols:
                              | Array<{
                                  __typename: 'LineSymbol';
                                  color: string | null | undefined;
                                  shape: string | null | undefined;
                                  symbol: string | null | undefined;
                                }>
                              | null
                              | undefined;
                            station:
                              | {
                                  __typename: 'StationNested';
                                  id: number | null | undefined;
                                  groupId: number | null | undefined;
                                  name: string | null | undefined;
                                  nameRoman: string | null | undefined;
                                  nameRomanIpa: string | null | undefined;
                                  nameChinese: string | null | undefined;
                                  nameKorean: string | null | undefined;
                                  hasTrainTypes: boolean | null | undefined;
                                  nameTtsSegments:
                                    | Array<{
                                        __typename: 'TtsSegment';
                                        alphabet:
                                          | TtsAlphabet
                                          | null
                                          | undefined;
                                        fallbackText: string | null | undefined;
                                        lang: string | null | undefined;
                                        pronunciation:
                                          | string
                                          | null
                                          | undefined;
                                        separator: string | null | undefined;
                                        surface: string | null | undefined;
                                      }>
                                    | null
                                    | undefined;
                                  stationNumbers:
                                    | Array<{
                                        __typename: 'StationNumber';
                                        lineSymbol: string | null | undefined;
                                        lineSymbolColor:
                                          | string
                                          | null
                                          | undefined;
                                        lineSymbolShape:
                                          | string
                                          | null
                                          | undefined;
                                        stationNumber:
                                          | string
                                          | null
                                          | undefined;
                                      }>
                                    | null
                                    | undefined;
                                }
                              | null
                              | undefined;
                            trainType:
                              | {
                                  __typename: 'TrainTypeNested';
                                  id: number | null | undefined;
                                  typeId: number | null | undefined;
                                  groupId: number | null | undefined;
                                  name: string | null | undefined;
                                  nameKatakana: string | null | undefined;
                                  nameRoman: string | null | undefined;
                                  nameRomanIpa: string | null | undefined;
                                  nameChinese: string | null | undefined;
                                  nameKorean: string | null | undefined;
                                  color: string | null | undefined;
                                  direction: TrainDirection | null | undefined;
                                  kind: TrainTypeKind | null | undefined;
                                  nameTtsSegments:
                                    | Array<{
                                        __typename: 'TtsSegment';
                                        alphabet:
                                          | TtsAlphabet
                                          | null
                                          | undefined;
                                        fallbackText: string | null | undefined;
                                        lang: string | null | undefined;
                                        pronunciation:
                                          | string
                                          | null
                                          | undefined;
                                        separator: string | null | undefined;
                                        surface: string | null | undefined;
                                      }>
                                    | null
                                    | undefined;
                                }
                              | null
                              | undefined;
                            nameTtsSegments:
                              | Array<{
                                  __typename: 'TtsSegment';
                                  alphabet: TtsAlphabet | null | undefined;
                                  fallbackText: string | null | undefined;
                                  lang: string | null | undefined;
                                  pronunciation: string | null | undefined;
                                  separator: string | null | undefined;
                                  surface: string | null | undefined;
                                }>
                              | null
                              | undefined;
                          }
                        | null
                        | undefined;
                      lines:
                        | Array<{
                            __typename: 'LineNested';
                            id: number | null | undefined;
                            color: string | null | undefined;
                            lineType: LineType | null | undefined;
                            nameFull: string | null | undefined;
                            nameKatakana: string | null | undefined;
                            nameRoman: string | null | undefined;
                            nameRomanIpa: string | null | undefined;
                            nameShort: string | null | undefined;
                            nameChinese: string | null | undefined;
                            nameKorean: string | null | undefined;
                            status: OperationStatus | null | undefined;
                            transportType: TransportType | null | undefined;
                            company:
                              | {
                                  __typename: 'Company';
                                  id: number | null | undefined;
                                  nameEnglishShort: string | null | undefined;
                                  nameKatakana: string | null | undefined;
                                  nameShort: string | null | undefined;
                                }
                              | null
                              | undefined;
                            lineSymbols:
                              | Array<{
                                  __typename: 'LineSymbol';
                                  color: string | null | undefined;
                                  shape: string | null | undefined;
                                  symbol: string | null | undefined;
                                }>
                              | null
                              | undefined;
                            station:
                              | {
                                  __typename: 'StationNested';
                                  id: number | null | undefined;
                                  groupId: number | null | undefined;
                                  name: string | null | undefined;
                                  nameRoman: string | null | undefined;
                                  nameRomanIpa: string | null | undefined;
                                  nameChinese: string | null | undefined;
                                  nameKorean: string | null | undefined;
                                  hasTrainTypes: boolean | null | undefined;
                                  nameTtsSegments:
                                    | Array<{
                                        __typename: 'TtsSegment';
                                        alphabet:
                                          | TtsAlphabet
                                          | null
                                          | undefined;
                                        fallbackText: string | null | undefined;
                                        lang: string | null | undefined;
                                        pronunciation:
                                          | string
                                          | null
                                          | undefined;
                                        separator: string | null | undefined;
                                        surface: string | null | undefined;
                                      }>
                                    | null
                                    | undefined;
                                  stationNumbers:
                                    | Array<{
                                        __typename: 'StationNumber';
                                        lineSymbol: string | null | undefined;
                                        lineSymbolColor:
                                          | string
                                          | null
                                          | undefined;
                                        lineSymbolShape:
                                          | string
                                          | null
                                          | undefined;
                                        stationNumber:
                                          | string
                                          | null
                                          | undefined;
                                      }>
                                    | null
                                    | undefined;
                                }
                              | null
                              | undefined;
                            trainType:
                              | {
                                  __typename: 'TrainTypeNested';
                                  id: number | null | undefined;
                                  typeId: number | null | undefined;
                                  groupId: number | null | undefined;
                                  name: string | null | undefined;
                                  nameKatakana: string | null | undefined;
                                  nameRoman: string | null | undefined;
                                  nameRomanIpa: string | null | undefined;
                                  nameChinese: string | null | undefined;
                                  nameKorean: string | null | undefined;
                                  color: string | null | undefined;
                                  direction: TrainDirection | null | undefined;
                                  kind: TrainTypeKind | null | undefined;
                                  nameTtsSegments:
                                    | Array<{
                                        __typename: 'TtsSegment';
                                        alphabet:
                                          | TtsAlphabet
                                          | null
                                          | undefined;
                                        fallbackText: string | null | undefined;
                                        lang: string | null | undefined;
                                        pronunciation:
                                          | string
                                          | null
                                          | undefined;
                                        separator: string | null | undefined;
                                        surface: string | null | undefined;
                                      }>
                                    | null
                                    | undefined;
                                }
                              | null
                              | undefined;
                            nameTtsSegments:
                              | Array<{
                                  __typename: 'TtsSegment';
                                  alphabet: TtsAlphabet | null | undefined;
                                  fallbackText: string | null | undefined;
                                  lang: string | null | undefined;
                                  pronunciation: string | null | undefined;
                                  separator: string | null | undefined;
                                  surface: string | null | undefined;
                                }>
                              | null
                              | undefined;
                          }>
                        | null
                        | undefined;
                    }
                  | null
                  | undefined;
              }
            | null
            | undefined;
        }>
      | null
      | undefined;
  }>;
};

export type GetStationTrainTypesLightQueryVariables = Exact<{
  stationId: Scalars['Int']['input'];
}>;

export type GetStationTrainTypesLightQuery = {
  stationTrainTypes: Array<{
    __typename: 'TrainType';
    id: number | null | undefined;
    typeId: number | null | undefined;
    groupId: number | null | undefined;
    name: string | null | undefined;
    nameRoman: string | null | undefined;
    color: string | null | undefined;
    kind: TrainTypeKind | null | undefined;
    line:
      | {
          __typename: 'LineNested';
          id: number | null | undefined;
          color: string | null | undefined;
          lineType: LineType | null | undefined;
          nameShort: string | null | undefined;
          nameRoman: string | null | undefined;
          nameRomanIpa: string | null | undefined;
          lineSymbols:
            | Array<{
                __typename: 'LineSymbol';
                color: string | null | undefined;
                shape: string | null | undefined;
                symbol: string | null | undefined;
              }>
            | null
            | undefined;
          station:
            | {
                __typename: 'StationNested';
                id: number | null | undefined;
                groupId: number | null | undefined;
                name: string | null | undefined;
                nameRoman: string | null | undefined;
                nameRomanIpa: string | null | undefined;
                nameChinese: string | null | undefined;
                nameKorean: string | null | undefined;
                hasTrainTypes: boolean | null | undefined;
                stationNumbers:
                  | Array<{
                      __typename: 'StationNumber';
                      lineSymbol: string | null | undefined;
                      lineSymbolColor: string | null | undefined;
                      lineSymbolShape: string | null | undefined;
                      stationNumber: string | null | undefined;
                    }>
                  | null
                  | undefined;
              }
            | null
            | undefined;
          trainType:
            | {
                __typename: 'TrainTypeNested';
                typeId: number | null | undefined;
                name: string | null | undefined;
                nameRoman: string | null | undefined;
              }
            | null
            | undefined;
          company:
            | {
                __typename: 'Company';
                id: number | null | undefined;
                nameShort: string | null | undefined;
                nameEnglishShort: string | null | undefined;
              }
            | null
            | undefined;
        }
      | null
      | undefined;
    lines:
      | Array<{
          __typename: 'LineNested';
          id: number | null | undefined;
          color: string | null | undefined;
          lineType: LineType | null | undefined;
          nameShort: string | null | undefined;
          nameRoman: string | null | undefined;
          nameRomanIpa: string | null | undefined;
          lineSymbols:
            | Array<{
                __typename: 'LineSymbol';
                color: string | null | undefined;
                shape: string | null | undefined;
                symbol: string | null | undefined;
              }>
            | null
            | undefined;
          station:
            | {
                __typename: 'StationNested';
                id: number | null | undefined;
                groupId: number | null | undefined;
                name: string | null | undefined;
                nameRoman: string | null | undefined;
                nameRomanIpa: string | null | undefined;
                nameChinese: string | null | undefined;
                nameKorean: string | null | undefined;
                hasTrainTypes: boolean | null | undefined;
                stationNumbers:
                  | Array<{
                      __typename: 'StationNumber';
                      lineSymbol: string | null | undefined;
                      lineSymbolColor: string | null | undefined;
                      lineSymbolShape: string | null | undefined;
                      stationNumber: string | null | undefined;
                    }>
                  | null
                  | undefined;
              }
            | null
            | undefined;
          trainType:
            | {
                __typename: 'TrainTypeNested';
                typeId: number | null | undefined;
                name: string | null | undefined;
                nameRoman: string | null | undefined;
              }
            | null
            | undefined;
          company:
            | {
                __typename: 'Company';
                id: number | null | undefined;
                nameShort: string | null | undefined;
                nameEnglishShort: string | null | undefined;
              }
            | null
            | undefined;
        }>
      | null
      | undefined;
  }>;
};

export type GetTrainRouteQueryVariables = Exact<{
  fromStationId: Scalars['Int']['input'];
  toStationId: Scalars['Int']['input'];
  lineGroupId: InputMaybe<Scalars['Int']['input']>;
}>;

export type GetTrainRouteQuery = {
  trainRoute: {
    __typename: 'TrainRouteResponse';
    segments:
      | Array<{
          __typename: 'TrainRouteSegment';
          distanceFromPrevious: number | null | undefined;
          maxAcceleration: number | null | undefined;
          maxDeceleration: number | null | undefined;
          maxSpeed: number | null | undefined;
          station:
            | {
                __typename: 'StationNested';
                groupId: number | null | undefined;
                trackDistanceFromPrevious: number | null | undefined;
              }
            | null
            | undefined;
        }>
      | null
      | undefined;
  };
};

export type GetConnectedTrainRouteQueryVariables = Exact<{
  fromStationId: Scalars['Int']['input'];
  toStationId: Scalars['Int']['input'];
  legs: Array<RouteLegInput> | RouteLegInput;
}>;

export type GetConnectedTrainRouteQuery = {
  trainRoute: {
    __typename: 'TrainRouteResponse';
    segments:
      | Array<{
          __typename: 'TrainRouteSegment';
          distanceFromPrevious: number | null | undefined;
          maxAcceleration: number | null | undefined;
          maxDeceleration: number | null | undefined;
          maxSpeed: number | null | undefined;
          station:
            | {
                __typename: 'StationNested';
                id: number | null | undefined;
                groupId: number | null | undefined;
                trackDistanceFromPrevious: number | null | undefined;
              }
            | null
            | undefined;
        }>
      | null
      | undefined;
  };
};

export type GetEstimatedTrainRouteQueryVariables = Exact<{
  fromStationId: Scalars['Int']['input'];
  toStationId: Scalars['Int']['input'];
  lineGroupId: InputMaybe<Scalars['Int']['input']>;
}>;

export type GetEstimatedTrainRouteQuery = {
  trainRoute: {
    __typename: 'TrainRouteResponse';
    segments:
      | Array<{
          __typename: 'TrainRouteSegment';
          distanceFromPrevious: number | null | undefined;
          maxAcceleration: number | null | undefined;
          maxDeceleration: number | null | undefined;
          maxSpeed: number | null | undefined;
          arrivalCumulativeMinutes: number | null | undefined;
          departureCumulativeMinutes: number | null | undefined;
          station:
            | {
                __typename: 'StationNested';
                groupId: number | null | undefined;
                trackDistanceFromPrevious: number | null | undefined;
              }
            | null
            | undefined;
        }>
      | null
      | undefined;
  };
};

export type GetEstimatedConnectedTrainRouteQueryVariables = Exact<{
  fromStationId: Scalars['Int']['input'];
  toStationId: Scalars['Int']['input'];
  legs: Array<RouteLegInput> | RouteLegInput;
}>;

export type GetEstimatedConnectedTrainRouteQuery = {
  trainRoute: {
    __typename: 'TrainRouteResponse';
    segments:
      | Array<{
          __typename: 'TrainRouteSegment';
          distanceFromPrevious: number | null | undefined;
          maxAcceleration: number | null | undefined;
          maxDeceleration: number | null | undefined;
          maxSpeed: number | null | undefined;
          arrivalCumulativeMinutes: number | null | undefined;
          departureCumulativeMinutes: number | null | undefined;
          station:
            | {
                __typename: 'StationNested';
                id: number | null | undefined;
                groupId: number | null | undefined;
                trackDistanceFromPrevious: number | null | undefined;
              }
            | null
            | undefined;
        }>
      | null
      | undefined;
  };
};

export type EstimateArrivalTimesQueryVariables = Exact<{
  fromStationId: Scalars['Int']['input'];
  toStationId: Scalars['Int']['input'];
  viaLineIds: InputMaybe<
    Array<Scalars['Int']['input']> | Scalars['Int']['input']
  >;
  directionId: InputMaybe<Scalars['Int']['input']>;
}>;

export type EstimateArrivalTimesQuery = {
  estimateArrivalTimes: {
    __typename: 'EstimatedArrivalPage';
    routes:
      | Array<{
          __typename: 'EstimatedArrivalRoute';
          id: number | null | undefined;
          stops:
            | Array<{
                __typename: 'EstimatedArrivalStop';
                stationId: number | null | undefined;
                stationGroupId: number | null | undefined;
                cumulativeMinutes: number | null | undefined;
                departureCumulativeMinutes: number | null | undefined;
                stopsHere: boolean | null | undefined;
              }>
            | null
            | undefined;
        }>
      | null
      | undefined;
  };
};

export type EstimateConnectedRouteArrivalTimesQueryVariables = Exact<{
  fromStationId: Scalars['Int']['input'];
  toStationId: Scalars['Int']['input'];
  legs: Array<RouteLegInput> | RouteLegInput;
}>;

export type EstimateConnectedRouteArrivalTimesQuery = {
  estimateArrivalTimes: {
    __typename: 'EstimatedArrivalPage';
    routes:
      | Array<{
          __typename: 'EstimatedArrivalRoute';
          id: number | null | undefined;
          stops:
            | Array<{
                __typename: 'EstimatedArrivalStop';
                stationId: number | null | undefined;
                stationGroupId: number | null | undefined;
                cumulativeMinutes: number | null | undefined;
                departureCumulativeMinutes: number | null | undefined;
                stopsHere: boolean | null | undefined;
              }>
            | null
            | undefined;
        }>
      | null
      | undefined;
  };
};

export type GetBusDataLicensesQueryVariables = Exact<{ [key: string]: never }>;

export type GetBusDataLicensesQuery = {
  busDataLicenses: Array<{
    __typename: 'BusDataLicense';
    id: string;
    name: string;
    operatorNames: Array<string>;
    sourceUrl: string;
    license: string;
    licenseUrl: string | null | undefined;
  }>;
};
