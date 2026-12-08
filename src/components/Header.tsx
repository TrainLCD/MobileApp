import { useAtomValue } from 'jotai';
import React from 'react';
import { useHeaderCommonData } from '~/hooks';
import type { AppTheme } from '~/models/Theme';
import { APP_THEME } from '~/models/Theme';
import { themeAtom } from '~/store/atoms/theme';
import type { CommonHeaderProps } from './Header.types';
import HeaderE231 from './HeaderE231';
import HeaderE235 from './HeaderE235';
import HeaderJL from './HeaderJL';
import HeaderJRKyushu from './HeaderJRKyushu';
import HeaderJRWest from './HeaderJRWest';
import HeaderLED from './HeaderLED';
import HeaderLowPower from './HeaderLowPower';
import HeaderOdakyu from './HeaderOdakyu';
import HeaderSaikyo from './HeaderSaikyo';
import HeaderSanyo from './HeaderSanyo';
import HeaderTokyoMetro from './HeaderTokyoMetro';
import HeaderTY from './HeaderTY';
import { RideDisplayObservation } from './RideDisplayObservation';

const Header = () => {
  const theme = useAtomValue(themeAtom);
  const commonData = useHeaderCommonData();

  if (!commonData) {
    return null;
  }

  const content = renderHeader(theme, commonData);
  if (!content || theme === APP_THEME.LED) return content;
  return (
    <>
      {content}
      <RideDisplayObservation
        data={commonData}
        layout="landscape"
        phase={
          theme === APP_THEME.SANYO
            ? commonData.headerState.split('_')[0]
            : undefined
        }
      />
    </>
  );
};

function renderHeader(theme: AppTheme, commonData: CommonHeaderProps) {
  switch (theme) {
    case APP_THEME.TOKYO_METRO:
    case APP_THEME.TOEI:
      return <HeaderTokyoMetro {...commonData} />;
    case APP_THEME.JR_WEST:
      return <HeaderJRWest {...commonData} />;
    case APP_THEME.YAMANOTE:
    case APP_THEME.JO:
      return <HeaderE235 {...commonData} isJO={theme === APP_THEME.JO} />;
    case APP_THEME.TY:
      return <HeaderTY {...commonData} />;
    case APP_THEME.SAIKYO:
    case APP_THEME.E131:
      return <HeaderSaikyo {...commonData} isE131={theme === APP_THEME.E131} />;
    case APP_THEME.LED:
      return <HeaderLED {...commonData} />;
    case APP_THEME.JL:
      return <HeaderJL {...commonData} />;
    case APP_THEME.JR_315:
      return <HeaderJRKyushu {...commonData} is315 />;
    case APP_THEME.JR_KYUSHU:
      return <HeaderJRKyushu {...commonData} />;
    case APP_THEME.ODAKYU:
      return <HeaderOdakyu {...commonData} />;
    case APP_THEME.E231:
      return <HeaderE231 {...commonData} />;
    case APP_THEME.SANYO:
      return <HeaderSanyo {...commonData} />;
    case APP_THEME.LOW_POWER:
      return <HeaderLowPower {...commonData} />;
    default:
      return null;
  }
}

export default React.memo(Header);
