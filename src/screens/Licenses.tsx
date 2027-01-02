import { useActionSheet } from '@expo/react-native-action-sheet';
import { useNavigation } from '@react-navigation/native';
import { useAtomValue } from 'jotai';
import React, { useCallback, useMemo, useRef, useState } from 'react';
import {
  Platform,
  Animated as RNAnimated,
  StyleSheet,
  TouchableOpacity,
  View,
} from 'react-native';
import { isClip } from 'react-native-app-clip';
import Button from '~/components/Button';
import FooterTabBar from '~/components/FooterTabBar';
import { SettingsHeader } from '~/components/SettingsHeader';
import Typography from '~/components/Typography';
import { useAppColors } from '~/providers/AppColorsProvider';
import { resolvedAppColorsAtom } from '~/store/atoms/colorScheme';
import { isLEDThemeAtom } from '~/store/atoms/theme';
import { translate } from '~/translation';
import { getActionSheetColorOptions } from '~/utils/actionSheetColors';
import { isDevApp } from '~/utils/isDevApp';
import { openExternalLink } from '~/utils/openExternalLink';

type ExternalLicenseId =
  | 'ekidata_jp'
  | 'toei'
  | 'tokyo_metro'
  | 'mir'
  | 'tama_monorail'
  | 'twr'
  | 'kyoto_city'
  | 'yokohama_city'
  | 'seibu_bus'
  | 'keio_bus'
  | 'tokyu_bus'
  | 'nagoya_srt'
  | 'nagoya_city_bus'
  | 'hakodate_city'
  | 'firebase'
  | 'roboto'
  | 'voicevox_tobari'
  | 'vits_ljs'
  | 'other_oss';

type LicenseItem = {
  title: string;
  icon: string;
  devOnly: boolean;
  // iOS 本体アプリだけが使う素材 (VOICEVOX など) のクレジット。App Clip も
  // Platform.OS は 'ios' だがネイティブモジュールを持たないため対象外
  iosOnly?: boolean;
} & (
  | {
      id: 'bus_data_sources';
      href?: never;
      license?: never;
      licenseUrl?: never;
    }
  | ({ id: ExternalLicenseId; href: string } & (
      | { license?: undefined; licenseUrl?: undefined }
      | { license: string; licenseUrl: string }
    ))
);

const styles = StyleSheet.create({
  root: {
    paddingHorizontal: 24,
    flex: 1,
  },
});

const LicenseHolder = ({
  item,
  isFirst,
  isLast,
  onPress,
}: {
  item: LicenseItem;
  isFirst: boolean;
  isLast: boolean;
  onPress: () => void;
}) => {
  const isLEDTheme = useAtomValue(isLEDThemeAtom);
  const colors = useAppColors();

  return (
    <TouchableOpacity
      onPress={onPress}
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'center',
        paddingHorizontal: 24,
        paddingVertical: 16,
        backgroundColor: isLEDTheme ? '#333' : colors.card,
        borderTopLeftRadius: isFirst && !isLEDTheme ? 12 : 0,
        borderTopRightRadius: isFirst && !isLEDTheme ? 12 : 0,
        borderBottomLeftRadius: isLast && !isLEDTheme ? 12 : 0,
        borderBottomRightRadius: isLast && !isLEDTheme ? 12 : 0,
      }}
    >
      <View style={{ marginRight: 12 }}>
        <Typography style={{ fontSize: 21 }}>{item.icon}</Typography>
      </View>
      <View style={{ flex: 1 }}>
        <Typography
          style={{
            flex: item.href ? 1 : undefined,
            fontSize: 21,
            fontWeight: 'bold',
          }}
        >
          {item.title}
        </Typography>
        {item.href ? (
          <Typography
            style={{
              marginTop: 4,
              color: colors.mutedText,
            }}
          >
            {item.href}
          </Typography>
        ) : null}
        {item.license ? (
          <Typography style={{ color: colors.mutedText, marginTop: 2 }}>
            {item.license}
          </Typography>
        ) : null}
      </View>
    </TouchableOpacity>
  );
};

const ListFooter = ({
  isLEDTheme,
  onPressOK,
}: {
  isLEDTheme: boolean;
  onPressOK: () => void;
}) => {
  const colors = useAppColors();

  return (
    <>
      <Typography
        style={[
          { marginTop: 24, fontSize: 14, lineHeight: 21 },
          !isLEDTheme && { color: colors.mutedText },
        ]}
      >
        {translate('odptDisclaimer')}
      </Typography>
      <Button
        style={{ width: 128, alignSelf: 'center', marginTop: 32 }}
        textStyle={{ fontWeight: 'bold' }}
        onPress={onPressOK}
      >
        OK
      </Button>
    </>
  );
};

const CC_BY_URL = 'https://creativecommons.org/licenses/by/4.0/';
const APACHE_2_URL = 'https://www.apache.org/licenses/LICENSE-2.0';
const MIT_URL = 'https://opensource.org/licenses/MIT';
// VOICEVOX 音声ライブラリ「夜語トバリ」の利用規約。iOS のオンデバイス TTS フォールバック
// (docs/spec/tts/on-device-tts-ios.md) で使う音声で、クレジット表記が利用条件
const VOICEVOX_URL = 'https://voicevox.hiroshiba.jp/';
const VOICEVOX_TOBARI_TERMS_URL = 'https://yogataritobari.studio.site/#rules';
// 英語のオンデバイス TTS で使う音声モデル。icefall の LJSpeech レシピで学習されたもので、
// モデルは Apache-2.0、学習データ (LJSpeech) はパブリックドメイン
const VITS_LJS_URL = 'https://huggingface.co/csukuangfj/vits-ljs';
const ODPT_BASIC_LICENSE_URL =
  'https://developer.odpt.org/terms/data_basic_license.html';
// 公共交通オープンデータセンターのGTFSデータ利用規約 (ckan.odpt.org の函館市電データセットが指定するライセンス)
const GTFS_RUL_URL = 'https://gtfs-jp.org/GTFS-RUL(ODPT).pdf';

const Licenses: React.FC = () => {
  const [headerHeight, setHeaderHeight] = useState(0);

  const scrollY = useRef(new RNAnimated.Value(0)).current;

  const isLEDTheme = useAtomValue(isLEDThemeAtom);
  const colors = useAppColors();
  // アクションシートはOS側のレイヤーに描かれるため、電光掲示板風テーマ中も
  // 配色設定に追従させる。詳細は getActionSheetColorOptions のコメントを参照
  const actionSheetColors = useAtomValue(resolvedAppColorsAtom);

  const navigation = useNavigation();
  const { showActionSheetWithOptions } = useActionSheet();

  const LICENSE_ITEMS: LicenseItem[] = useMemo(
    () =>
      (
        [
          {
            id: 'ekidata_jp',
            title: translate('ekidatajp'),
            icon: '🚃',
            href: 'https://www.ekidata.jp/',
            devOnly: false,
          },
          {
            id: 'bus_data_sources',
            title: translate('busDataSources'),
            icon: '🚌',
            devOnly: false,
          },
          {
            id: 'toei',
            title: translate('toei'),
            icon: '🚌',
            href: 'https://www.kotsu.metro.tokyo.jp/',
            license: translate('ccby'),
            licenseUrl: CC_BY_URL,
            devOnly: false,
          },
          {
            id: 'tokyo_metro',
            title: translate('tokyoMetro'),
            icon: '🚇',
            href: 'https://www.tokyometro.jp/',
            license: translate('odptBasicLicense'),
            licenseUrl: ODPT_BASIC_LICENSE_URL,
            devOnly: false,
          },
          {
            id: 'mir',
            title: translate('mir'),
            icon: '🚃',
            href: 'https://www.mir.co.jp/',
            license: translate('odptBasicLicense'),
            licenseUrl: ODPT_BASIC_LICENSE_URL,
            devOnly: false,
          },
          {
            id: 'tama_monorail',
            title: translate('tamaMonorail'),
            icon: '🚝',
            href: 'https://www.tama-monorail.co.jp/',
            license: translate('odptBasicLicense'),
            licenseUrl: ODPT_BASIC_LICENSE_URL,
            devOnly: false,
          },
          {
            id: 'twr',
            title: translate('twr'),
            icon: '🚃',
            href: 'https://www.twr.co.jp/',
            license: translate('odptBasicLicense'),
            licenseUrl: ODPT_BASIC_LICENSE_URL,
            devOnly: false,
          },
          {
            id: 'kyoto_city',
            title: translate('kyotoCity'),
            icon: '🚇',
            href: 'https://www.city.kyoto.lg.jp/kotsu/',
            license: translate('odptBasicLicense'),
            licenseUrl: ODPT_BASIC_LICENSE_URL,
            devOnly: false,
          },
          {
            id: 'yokohama_city',
            title: translate('yokohamaCity'),
            icon: '🚇',
            href: 'https://www.city.yokohama.lg.jp/kotsu/',
            license: translate('odptBasicLicense'),
            licenseUrl: ODPT_BASIC_LICENSE_URL,
            devOnly: false,
          },
          {
            id: 'seibu_bus',
            title: translate('seibuBus'),
            icon: '🚌',
            href: 'https://www.seibubus.co.jp/',
            license: translate('odptBasicLicense'),
            licenseUrl: ODPT_BASIC_LICENSE_URL,
            devOnly: false,
          },
          {
            id: 'keio_bus',
            title: translate('keioBus'),
            icon: '🚌',
            href: 'https://www.keio-bus.com/',
            license: translate('odptBasicLicense'),
            licenseUrl: ODPT_BASIC_LICENSE_URL,
            devOnly: false,
          },
          {
            id: 'tokyu_bus',
            title: translate('tokyuBus'),
            icon: '🚌',
            href: 'https://www.tokyubus.co.jp/',
            license: translate('odptBasicLicense'),
            licenseUrl: ODPT_BASIC_LICENSE_URL,
            devOnly: false,
          },
          {
            id: 'nagoya_srt',
            title: translate('nagoyaSrt'),
            icon: '🚌',
            href: 'https://ckan.odpt.org/dataset/nagoya_housing_city_planning_bureau_nagoya_srt_all_lines',
            license: translate('ccby'),
            licenseUrl: CC_BY_URL,
            devOnly: false,
          },
          {
            id: 'nagoya_city_bus',
            title: translate('nagoyaCityBus'),
            icon: '🚌',
            href: 'https://data.bodik.jp/dataset/231002_7109030000_bus-gtfs-jp',
            license: translate('ccby'),
            licenseUrl: CC_BY_URL,
            devOnly: false,
          },
          {
            id: 'hakodate_city',
            title: translate('hakodateCity'),
            icon: '🚋',
            href: 'https://www.city.hakodate.hokkaido.jp/tram/',
            license: translate('odptGtfs'),
            licenseUrl: GTFS_RUL_URL,
            devOnly: false,
          },
          {
            id: 'firebase',
            title: 'Firebase',
            icon: '🔥',
            href: 'https://firebase.google.com/',
            license: 'Apache License 2.0',
            licenseUrl: APACHE_2_URL,
            devOnly: false,
          },
          {
            id: 'roboto',
            title: 'Roboto Font',
            icon: '🔤',
            href: 'https://fonts.google.com/specimen/Roboto',
            license: 'Apache License 2.0',
            licenseUrl: APACHE_2_URL,
            devOnly: false,
          },
          {
            // クレジット表記「VOICEVOX:夜語トバリ」は規約で定められた文言のため翻訳しない
            id: 'voicevox_tobari',
            title: 'VOICEVOX:夜語トバリ',
            icon: '🗣️',
            href: VOICEVOX_URL,
            license: translate('voicevoxTobariTerms'),
            licenseUrl: VOICEVOX_TOBARI_TERMS_URL,
            devOnly: false,
            iosOnly: true,
          },
          {
            id: 'vits_ljs',
            title: translate('vitsLjsLicense'),
            icon: '🗣️',
            href: VITS_LJS_URL,
            license: 'Apache License 2.0',
            licenseUrl: APACHE_2_URL,
            devOnly: false,
            iosOnly: true,
          },
          {
            id: 'other_oss',
            title: translate('otherOss'),
            icon: '📦',
            href: MIT_URL,
            license: 'MIT License',
            licenseUrl: MIT_URL,
            devOnly: false,
          },
        ] as const
      ).filter(
        (it) =>
          (isDevApp ? true : !it.devOnly) &&
          (!('iosOnly' in it && it.iosOnly) ||
            (Platform.OS === 'ios' && !isClip()))
      ),
    []
  );

  const handlePressLicenseItem = useCallback(
    (item: LicenseItem) => {
      if (item.id === 'bus_data_sources') {
        navigation.navigate('BusDataLicenses' as never);
        return;
      }
      const { license, licenseUrl } = item;

      if (license && licenseUrl) {
        const options = [item.title, license, translate('cancel')];
        const cancelButtonIndex = 2;

        showActionSheetWithOptions(
          {
            options,
            cancelButtonIndex,
            ...getActionSheetColorOptions(actionSheetColors),
          },
          (selectedIndex) => {
            if (selectedIndex === 0) {
              void openExternalLink(item.href);
            } else if (selectedIndex === 1) {
              void openExternalLink(licenseUrl);
            }
          }
        );
      } else {
        void openExternalLink(item.href);
      }
    },
    [actionSheetColors, navigation, showActionSheetWithOptions]
  );

  const renderItem = useCallback(
    ({ item, index }: { item: LicenseItem; index: number }) => {
      return (
        <LicenseHolder
          item={item}
          isFirst={index === 0}
          isLast={index === LICENSE_ITEMS.length - 1}
          onPress={() => handlePressLicenseItem(item)}
        />
      );
    },
    [LICENSE_ITEMS.length, handlePressLicenseItem]
  );

  const keyExtractor = useCallback((item: LicenseItem) => item.id, []);

  const getItemLayout = useCallback(
    (_data: ArrayLike<LicenseItem> | null | undefined, index: number) => ({
      length: 76,
      offset: 76 * index,
      index,
    }),
    []
  );

  const handleScroll = useRef(
    RNAnimated.event([{ nativeEvent: { contentOffset: { y: scrollY } } }], {
      useNativeDriver: true,
    })
  ).current;

  return (
    <>
      <View
        style={[
          styles.root,
          !isLEDTheme && { backgroundColor: colors.background },
        ]}
      >
        <RNAnimated.FlatList
          data={LICENSE_ITEMS}
          keyExtractor={keyExtractor}
          getItemLayout={getItemLayout}
          removeClippedSubviews={Platform.OS === 'android'}
          contentContainerStyle={[
            headerHeight
              ? { marginTop: headerHeight, paddingBottom: headerHeight }
              : null,
          ]}
          renderItem={renderItem}
          onScroll={handleScroll}
          scrollEventThrottle={16}
          ListFooterComponent={
            <ListFooter
              isLEDTheme={isLEDTheme}
              onPressOK={() => navigation.goBack()}
            />
          }
        />
      </View>
      <SettingsHeader
        title={translate('license')}
        onLayout={(e) => setHeaderHeight(e.nativeEvent.layout.height + 32)}
        scrollY={scrollY}
      />
      <FooterTabBar active="settings" />
    </>
  );
};

export default React.memo(Licenses);
