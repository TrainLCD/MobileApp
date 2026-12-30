import { useAtom, useAtomValue } from 'jotai';
import { StyleSheet } from 'react-native';
import { buildGuidanceMode, rideGuidanceAtom } from '~/lib/rideGuidance/engine';
import { useAppColors } from '~/providers/AppColorsProvider';
import {
  type RideGuidancePreference,
  rideGuidancePreferenceAtom,
} from '~/store/atoms/rideGuidance';
import { translate } from '~/translation';
import { showDialog } from '~/utils/dialogPresentation';
import { ChoiceItem } from './ChoiceItem';
import Typography from './Typography';

const styles = StyleSheet.create({
  sectionTitle: {
    marginTop: 24,
    marginBottom: 8,
    fontSize: 18,
    fontWeight: 'bold',
  },
  description: { marginTop: 16, lineHeight: 21 },
});

export const RideGuidanceSettings = () => {
  const colors = useAppColors();
  const engine = useAtomValue(rideGuidanceAtom);
  const [preference, save] = useAtom(rideGuidancePreferenceAtom);
  const select = (value: RideGuidancePreference) => {
    try {
      save(value);
    } catch (error) {
      console.error('Failed to save ride guidance mode', error);
      showDialog(translate('errorTitle'), translate('failedToSavePreference'));
      return;
    }
    engine.switchTo(value === 'default' ? buildGuidanceMode : value);
  };

  const labels = {
    typescript: 'TypeScript',
    rust: 'Rust',
    compare: translate('rideGuidanceCompare'),
  };
  return (
    <>
      <Typography style={styles.sectionTitle}>
        {translate('rideGuidanceTitle')}
      </Typography>
      {(['default', 'typescript', 'rust', 'compare'] as const).map((value) => (
        <ChoiceItem
          key={value}
          title={
            value === 'default'
              ? translate('rideGuidanceDefault')
              : labels[value]
          }
          state={preference === value}
          checkedText={translate('rideGuidanceSelected')}
          isFirst={value === 'default'}
          isLast={value === 'compare'}
          onSelect={() => select(value)}
        />
      ))}
      <Typography style={[styles.description, { color: colors.secondaryText }]}>
        {translate('rideGuidanceDescription')}
      </Typography>
    </>
  );
};
