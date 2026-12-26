import { useNavigation } from '@react-navigation/native';
import { useQuery } from '@tanstack/react-query';
import { useAtomValue } from 'jotai';
import { useMemo, useState } from 'react';
import {
  ActivityIndicator,
  FlatList,
  Linking,
  Pressable,
  StyleSheet,
  TextInput,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import type { GetBusDataLicensesQuery } from '~/@types/graphql';
import FooterTabBar, { useFooterHeight } from '~/components/FooterTabBar';
import Typography from '~/components/Typography';
import { gqlRequest, graphqlQueryKey } from '~/lib/gql';
import { GET_BUS_DATA_LICENSES } from '~/lib/graphql/queries';
import { useAppColors } from '~/providers/AppColorsProvider';
import { isLEDThemeAtom } from '~/store/atoms/theme';
import { translate } from '~/translation';
import { showDialog } from '~/utils/dialogPresentation';

const normalize = (value: string) =>
  value.normalize('NFKC').toLowerCase().trim();

const openLink = async (url: string) => {
  try {
    await Linking.openURL(url);
  } catch {
    showDialog(translate('errorTitle'), translate('failedToOpenLink'));
  }
};

const BusDataLicenses = () => {
  const navigation = useNavigation();
  const colors = useAppColors();
  const led = useAtomValue(isLEDThemeAtom);
  const insets = useSafeAreaInsets();
  const footerHeight = useFooterHeight();
  const [search, setSearch] = useState('');
  const { data, isPending, error, refetch } = useQuery({
    queryKey: graphqlQueryKey(GET_BUS_DATA_LICENSES),
    queryFn: () => gqlRequest<GetBusDataLicensesQuery>(GET_BUS_DATA_LICENSES),
  });
  const entries = useMemo(
    () =>
      data?.busDataLicenses.map((item) => ({
        ...item,
        text: normalize(
          [item.name, ...item.operatorNames, item.license].join(' ')
        ),
      })) ?? [],
    [data]
  );
  const query = normalize(search);
  const results = useMemo(
    () =>
      query ? entries.filter((item) => item.text.includes(query)) : entries,
    [entries, query]
  );

  const secondary = led ? '#ccc' : colors.secondaryText;
  const borderColor = led ? '#555' : colors.border;
  return (
    <>
      <View
        style={[
          styles.root,
          {
            paddingTop: insets.top,
            paddingLeft: insets.left + 24,
            paddingRight: insets.right + 24,
          },
        ]}
      >
        <View style={styles.header}>
          <Pressable
            accessibilityRole="button"
            onPress={() => navigation.goBack()}
            style={styles.action}
          >
            <Typography>{translate('back')}</Typography>
          </Pressable>
          <Typography
            style={styles.title}
            accessibilityRole="header"
            numberOfLines={1}
            adjustsFontSizeToFit
          >
            {translate('busDataSources')}
          </Typography>
        </View>
        <TextInput
          accessibilityLabel={translate('busDataSearch')}
          placeholder={translate('busDataSearch')}
          placeholderTextColor={secondary}
          style={[
            styles.search,
            { borderColor, color: led ? '#fff' : colors.text },
          ]}
          clearButtonMode="while-editing"
          autoCorrect={false}
          value={search}
          onChangeText={setSearch}
        />
        <FlatList
          keyExtractor={(item) => item.id}
          data={results}
          contentContainerStyle={{ paddingBottom: footerHeight + 16 }}
          keyboardShouldPersistTaps="handled"
          keyboardDismissMode="on-drag"
          ListHeaderComponent={
            <Typography style={[styles.description, { color: secondary }]}>
              {translate('busDataUsage')}
            </Typography>
          }
          ListEmptyComponent={
            isPending ? (
              <ActivityIndicator />
            ) : error ? (
              <View>
                <Typography>{translate('busDataLoadError')}</Typography>
                <Pressable
                  accessibilityRole="button"
                  style={styles.action}
                  onPress={() => refetch()}
                >
                  <Typography style={styles.link}>
                    {translate('retry')}
                  </Typography>
                </Pressable>
              </View>
            ) : (
              <Typography>
                {translate(
                  entries.length ? 'busDataNoMatches' : 'busDataEmpty'
                )}
              </Typography>
            )
          }
          renderItem={({ item }) => {
            const { licenseUrl } = item;
            return (
              <View style={[styles.row, { borderColor }]}>
                <Pressable
                  accessibilityRole="link"
                  onPress={() => openLink(item.sourceUrl)}
                  style={styles.action}
                >
                  <Typography style={[styles.name, styles.link]}>
                    {item.name}
                  </Typography>
                  <Typography style={{ color: secondary }}>
                    {item.operatorNames.join('、')}
                  </Typography>
                </Pressable>
                {licenseUrl ? (
                  <Pressable
                    accessibilityRole="link"
                    onPress={() => openLink(licenseUrl)}
                    style={styles.action}
                  >
                    <Typography style={styles.link}>{item.license}</Typography>
                  </Pressable>
                ) : (
                  <Typography style={styles.label}>{item.license}</Typography>
                )}
              </View>
            );
          }}
        />
      </View>
      <FooterTabBar active="settings" />
    </>
  );
};

const styles = StyleSheet.create({
  root: { flex: 1 },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 16,
    marginVertical: 8,
  },
  action: { minHeight: 44, justifyContent: 'center', gap: 6 },
  title: { flex: 1, fontSize: 22, fontWeight: 'bold' },
  search: {
    fontSize: 16,
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderRadius: 12,
    borderWidth: 1,
  },
  description: { fontSize: 14, lineHeight: 21, marginVertical: 16 },
  row: {
    paddingTop: 14,
    paddingBottom: 4,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  name: { fontSize: 17, fontWeight: 'bold' },
  link: { textDecorationLine: 'underline' },
  label: { paddingVertical: 12 },
});

export default BusDataLicenses;
