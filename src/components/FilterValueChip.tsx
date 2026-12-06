import { Ionicons } from '@expo/vector-icons';
import { useAtomValue } from 'jotai';
import { StyleSheet, TouchableOpacity } from 'react-native';
import { LED_THEME_BG_COLOR } from '~/constants';
import { useAppColors } from '~/providers/AppColorsProvider';
import { isLEDThemeAtom } from '~/store/atoms/theme';
import Typography from './Typography';

const styles = StyleSheet.create({
  valueChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    minHeight: 36,
    paddingHorizontal: 12,
    borderRadius: 8,
    borderWidth: 1,
  },
  valueChipText: {
    fontSize: 14,
    fontWeight: 'bold',
  },
});

type Props = {
  label: string;
  selected: boolean;
  onPress: () => void;
  testID?: string;
};
export const FilterValueChip = ({
  label,
  selected,
  onPress,
  testID,
}: Props) => {
  const colors = useAppColors();
  const isLEDTheme = useAtomValue(isLEDThemeAtom);
  const accent = isLEDTheme ? '#fff' : colors.accent;
  const textOn = isLEDTheme ? LED_THEME_BG_COLOR : '#fff';
  return (
    <TouchableOpacity
      activeOpacity={1}
      accessibilityRole="button"
      accessibilityState={{ selected }}
      testID={testID}
      onPress={onPress}
      style={[
        styles.valueChip,
        {
          borderColor: selected ? accent : isLEDTheme ? '#fff' : colors.border,
          backgroundColor: selected
            ? accent
            : isLEDTheme
              ? LED_THEME_BG_COLOR
              : colors.card,
        },
      ]}
    >
      <Typography
        numberOfLines={1}
        style={[
          styles.valueChipText,
          { color: selected ? textOn : isLEDTheme ? '#fff' : colors.text },
        ]}
      >
        {label}
      </Typography>
      {selected ? <Ionicons name="checkmark" size={14} color={textOn} /> : null}
    </TouchableOpacity>
  );
};
