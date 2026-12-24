import { QueryClient } from '@tanstack/react-query';
import {
  type DocumentNode,
  Kind,
  type OperationDefinitionNode,
  print,
} from 'graphql';
import { GraphQLClient, type Variables } from 'graphql-request';
import { createRouteRecommendationRequest } from './graphql/routeRecommendations';
import { stationApiUrl } from './stationApiUrl';
import { rememberTrackDistancesFromResponse } from './trackDistances';

const graphQLClient = new GraphQLClient(stationApiUrl);
const routeRecommendationRequest = createRouteRecommendationRequest(
  <T>(document: DocumentNode, variables?: object) =>
    graphQLClient.request<T>(document, variables as Variables)
);

// Apollo InMemoryCache (cache-first) 相当: 一度取得したクエリは同一セッション中
// 再フェッチしない。強制的に再取得したい箇所は queryClient.removeQueries で
// 該当キーを破棄してからフェッチする。
export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      retry: false,
      staleTime: Number.POSITIVE_INFINITY,
      refetchOnWindowFocus: false,
      refetchOnReconnect: false,
    },
  },
});

const operationNameCache = new WeakMap<DocumentNode, string>();

const getOperationKey = (document: DocumentNode): string => {
  const cached = operationNameCache.get(document);
  if (cached) {
    return cached;
  }
  // 無名オペレーションは想定外だが、キーの衝突を避けるため全文へフォールバック
  const name =
    document.definitions.find(
      (def): def is OperationDefinitionNode =>
        def.kind === Kind.OPERATION_DEFINITION
    )?.name?.value ?? print(document);
  operationNameCache.set(document, name);
  return name;
};

export const graphqlQueryKey = (
  document: DocumentNode,
  variables?: object
): readonly unknown[] => [getOperationKey(document), variables ?? null];

export const gqlRequest = <TData>(
  document: DocumentNode,
  variables?: object
): Promise<TData> =>
  routeRecommendationRequest<TData>(document, variables).then((data) => {
    // 駅の並びを返す問い合わせから、隣り合う駅のあいだの線路の長さを覚える。
    // 呼び出し側が並べ替える前の、API の並びのまま受け取れるのはここだけなので
    // (src/lib/trackDistances.ts)
    rememberTrackDistancesFromResponse(data);
    return data;
  });

// Apollo Client の client.query 互換ファサード。フック外からの命令的フェッチ用。
// queryClient.fetchQuery 経由なのでキャッシュ済みなら再フェッチしない。
export const gqlClient = {
  query: async <TData>({
    query,
    variables,
  }: {
    query: DocumentNode;
    variables?: object;
  }): Promise<{ data: TData }> => {
    const data = await queryClient.fetchQuery<TData>({
      queryKey: graphqlQueryKey(query, variables),
      queryFn: () => gqlRequest<TData>(query, variables),
    });
    return { data };
  },
};
