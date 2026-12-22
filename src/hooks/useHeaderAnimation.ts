import { useEffect, useMemo, useState } from 'react';
import { Easing, Animated as RNAnimated } from 'react-native';
import type { Station } from '~/@types/graphql';
import type { HeaderAnimationState } from '../components/Header.types';
import type { HeaderTransitionState } from '../models/HeaderTransitionState';

type UseHeaderAnimationOptions = {
  selectedBound: Station | null;
  headerState: HeaderTransitionState;
  headerTransitionDelay: number;
  stationText: string;
  stateText: string;
  stateTextRight: string;
  boundText: string;
  connectionText: string;
  isJapaneseState: boolean;
};

/**
 * Headerコンポーネントのアニメーションロジックを管理するhook
 * HeaderTokyoMetro, HeaderTY, HeaderSaikyo, HeaderJRKyushuで使用
 */
export const useHeaderAnimation = (
  options: UseHeaderAnimationOptions
): HeaderAnimationState => {
  const {
    selectedBound,
    headerState,
    headerTransitionDelay,
    stationText,
    stateText,
    stateTextRight,
    boundText,
    connectionText,
    isJapaneseState,
  } = options;

  // 言語・案内状態と文字列を同時に確定し、切り替え途中の再描画で再始動させない。
  const current = useMemo(
    () => ({
      headerState,
      stationText,
      stateText,
      stateTextRight,
      boundText,
      connectionText,
      isJapaneseState,
    }),
    [
      headerState,
      stationText,
      stateText,
      stateTextRight,
      boundText,
      connectionText,
      isJapaneseState,
    ]
  );
  const [previousTexts, setPreviousTexts] = useState(current);
  const hasBound = selectedBound != null;

  // 中断したネイティブアニメーションの通知が遅れても、次の表示の進捗には反映させない。
  const transition = useMemo(() => {
    const animateBound =
      hasBound && previousTexts.boundText !== current.boundText;
    const animate =
      hasBound &&
      (animateBound ||
        previousTexts.headerState !== current.headerState ||
        previousTexts.stationText !== current.stationText ||
        previousTexts.stateText !== current.stateText ||
        previousTexts.stateTextRight !== current.stateTextRight ||
        previousTexts.connectionText !== current.connectionText ||
        previousTexts.isJapaneseState !== current.isJapaneseState);
    return {
      animate,
      animateBound,
      progress: new RNAnimated.Value(animate ? 0 : 1),
      boundProgress: new RNAnimated.Value(animateBound ? 0 : 1),
      duration: headerTransitionDelay,
    };
  }, [current, previousTexts, hasBound, headerTransitionDelay]);
  const { progress, boundProgress } = transition;

  useEffect(() => {
    if (!transition.animate) {
      if (!hasBound) setPreviousTexts(current);
      return;
    }

    const config = {
      toValue: 1,
      duration: transition.duration,
      easing: Easing.linear,
      useNativeDriver: true,
    };
    RNAnimated.timing(progress, config).start(({ finished }) => {
      if (finished) setPreviousTexts(current);
    });
    if (transition.animateBound) {
      RNAnimated.timing(boundProgress, config).start();
    }
    return () => {
      progress.stopAnimation();
      boundProgress.stopAnimation();
    };
  }, [current, hasBound, progress, boundProgress, transition]);

  const inverseProgress = useMemo(
    () =>
      progress.interpolate({
        inputRange: [0, 1],
        outputRange: [1, 0],
      }),
    [progress]
  );

  const inverseBoundProgress = useMemo(
    () =>
      boundProgress.interpolate({
        inputRange: [0, 1],
        outputRange: [1, 0],
      }),
    [boundProgress]
  );

  const stateTopAnimatedStyles = useMemo(
    () => ({
      opacity: progress,
    }),
    [progress]
  );

  const stateBottomAnimatedStyles = useMemo(
    () => ({
      opacity: inverseProgress,
    }),
    [inverseProgress]
  );

  const stateTopAnimatedStylesRight = useMemo(
    () => ({
      opacity: progress,
    }),
    [progress]
  );

  const stateBottomAnimatedStylesRight = useMemo(
    () => ({
      opacity: inverseProgress,
    }),
    [inverseProgress]
  );

  const topNameAnimatedAnchorStyle = useMemo(
    () => ({
      transform: [{ scaleY: progress }],
    }),
    [progress]
  );

  const bottomNameAnimatedAnchorStyle = useMemo(
    () => ({
      transform: [{ scaleY: inverseProgress }],
    }),
    [inverseProgress]
  );

  const topNameAnimatedStyles = useMemo(
    () => ({
      opacity: progress,
    }),
    [progress]
  );

  const bottomNameAnimatedStyles = useMemo(
    () => ({
      opacity: inverseProgress,
    }),
    [inverseProgress]
  );

  const boundTopAnimatedStyles = useMemo(
    () => ({
      opacity: boundProgress,
    }),
    [boundProgress]
  );

  const boundBottomAnimatedStyles = useMemo(
    () => ({
      opacity: inverseBoundProgress,
    }),
    [inverseBoundProgress]
  );

  return {
    prevStationText: previousTexts.stationText,
    prevStateText: previousTexts.stateText,
    prevStateTextRight: previousTexts.stateTextRight,
    prevBoundText: previousTexts.boundText,
    prevConnectionText: previousTexts.connectionText,
    prevIsJapaneseState: previousTexts.isJapaneseState,
    stateTopAnimatedStyles,
    stateBottomAnimatedStyles,
    stateTopAnimatedStylesRight,
    stateBottomAnimatedStylesRight,
    topNameAnimatedAnchorStyle,
    bottomNameAnimatedAnchorStyle,
    topNameAnimatedStyles,
    bottomNameAnimatedStyles,
    boundTopAnimatedStyles,
    boundBottomAnimatedStyles,
  };
};
