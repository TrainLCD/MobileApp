import { useEffect, useMemo, useState } from 'react';
import { Easing, Animated as RNAnimated } from 'react-native';

export function useTrainTypeNameFade(
  trainTypeName: string | undefined,
  headerTransitionDelay: number
) {
  // 再描画中も消える側の種別名はフェード完了まで保持する。
  const [prevTrainTypeName, setPrevTrainTypeName] = useState(trainTypeName);
  // 完了時に旧表示へ巻き戻さず、新しい表示を不透明なまま残す。
  const fade = useMemo(
    () => ({
      progress: new RNAnimated.Value(
        trainTypeName === prevTrainTypeName ? 1 : 0
      ),
      duration: headerTransitionDelay,
    }),
    [trainTypeName, prevTrainTypeName, headerTransitionDelay]
  );

  useEffect(() => {
    if (trainTypeName === prevTrainTypeName) return;
    RNAnimated.timing(fade.progress, {
      toValue: 1,
      duration: fade.duration,
      easing: Easing.inOut(Easing.ease),
      useNativeDriver: true,
    }).start(({ finished }) => {
      if (finished) setPrevTrainTypeName(trainTypeName);
    });
    return () => fade.progress.stopAnimation();
  }, [fade, prevTrainTypeName, trainTypeName]);

  return { prevTrainTypeName, textOpacityAnim: fade.progress };
}
