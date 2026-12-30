import { useAtomValue } from 'jotai';
import { Pressable } from 'react-native';
import { useAppColors } from '~/providers/AppColorsProvider';
import { isLEDThemeAtom } from '~/store/atoms/theme';
import { translate } from '~/translation';
import { StatePanel } from './ToggleButton';
import Typography from './Typography';

export const ChoiceItem = ({
  title,
  state,
  isFirst,
  isLast,
  onSelect,
  checkedText = translate('inUse'),
}: {
  title: string;
  state: boolean;
  isFirst: boolean;
  isLast: boolean;
  onSelect: () => void;
  checkedText?: string;
}) => {
  const isLEDTheme = useAtomValue(isLEDThemeAtom);
  const colors = useAppColors();

  return (
    <Pressable
      accessibilityRole="radio"
      accessibilityLabel={title}
      accessibilityState={{ checked: state }}
      onPress={onSelect}
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        paddingHorizontal: 24,
        paddingVertical: 16,
        backgroundColor: isLEDTheme ? '#333' : colors.card,
        borderTopLeftRadius: isFirst && !isLEDTheme ? 12 : 0,
        borderTopRightRadius: isFirst && !isLEDTheme ? 12 : 0,
        borderBottomLeftRadius: isLast && !isLEDTheme ? 12 : 0,
        borderBottomRightRadius: isLast && !isLEDTheme ? 12 : 0,
      }}
    >
      <Typography style={{ flex: 1, fontSize: 21, fontWeight: 'bold' }}>
        {title}
      </Typography>

      <StatePanel
        state={state}
        onText={checkedText}
        offText={translate('select')}
      />
    </Pressable>
  );
};
