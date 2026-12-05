import { atom } from 'jotai';
import type { Station } from '~/@types/graphql';

// 現在駅を手動で選ぶ「駅名で検索」モーダルの開閉。モーダルの実体は NowHeader が持つが、
// 現在駅が無いときの案内カードや検索ボタンなど、ヘッダー以外からも開けるようにここで共有する。
export const stationSearchModalVisibleAtom = atom(false);

// 起動時の現在駅の解決に失敗したか。位置情報の取得失敗(設定ダイアログを断った、
// 測位が取れない)と最寄り駅APIの失敗・該当なしのどれでも true になる。
// NowHeader が「取得中のスケルトンを出し続ける」か「駅名検索を促す」かの分岐に使う。
export const stationResolveFailedAtom = atom(false);

// バス一覧は駅の確定時の座標を使う。検索候補のための測位には追従しない。
export type BusSearchCoords = { latitude: number; longitude: number };
export const busSearchTargetAtom = atom<{
  stationId: Station['id'] | null;
  coords: BusSearchCoords | null;
} | null>(null);

// 乗車前の検索と、測位・通信の完了を待っている検索の両方を失効させる。
// null で開始した非同期処理とも参照が一致しないようにする。
export const expireBusSearchTargetAtom = atom(null, (_get, set) => {
  set(busSearchTargetAtom, { stationId: null, coords: null });
});
