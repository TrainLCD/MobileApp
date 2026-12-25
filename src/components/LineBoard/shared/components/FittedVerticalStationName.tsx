import type React from 'react';
import {
  createContext,
  useCallback,
  useContext,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { View } from 'react-native';

type BoardView = React.ComponentRef<typeof View>;
const BoardContext = createContext<{ node: BoardView } | null>(null);

// 画面全体が回転するため、ウィンドウ座標ではなくヘッダー直下の路線図を基準にする。
export function LineBoardFrame({ children }: React.PropsWithChildren) {
  const ref = useRef<BoardView>(null);
  const [board, setBoard] = useState<{ node: BoardView } | null>(null);
  // ヘッダーの高さが変わると、列自体の寸法が同じでも再計測が必要になる。
  const onLayout = useCallback(() => {
    if (ref.current) setBoard({ node: ref.current });
  }, []);
  return (
    <View ref={ref} collapsable={false} style={{ flex: 1 }} onLayout={onLayout}>
      <BoardContext.Provider value={board}>{children}</BoardContext.Provider>
    </View>
  );
}

export function FittedVerticalStationName({
  children,
  bottom = 0,
}: React.PropsWithChildren<{ bottom?: number }>) {
  const board = useContext(BoardContext);
  const column = useRef<BoardView>(null);
  const [scale, setScale] = useState(1);
  const measure = useCallback(() => {
    const frame = board?.node;
    const node = column.current;
    if (!frame || !node) return;
    node.measureLayout(frame, (_, y, _width, height) => {
      if (column.current === node && height > 0) {
        setScale(y < 0 && y + height > 0 ? (y + height) / height : 1);
      }
    });
  }, [board]);
  useLayoutEffect(() => {
    measure();
  }, [measure]);
  // 未変形の列を測り、文字と文字間隔を一緒に縮めて下端を保つ。
  return (
    <View
      ref={column}
      collapsable={false}
      onLayout={measure}
      style={{ bottom }}
    >
      <View
        style={
          scale < 1
            ? {
                transformOrigin: 'center bottom',
                transform: [{ scaleY: scale }],
              }
            : undefined
        }
      >
        {children}
      </View>
    </View>
  );
}
