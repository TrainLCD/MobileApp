# 変更履歴

依存パッケージの更新や Expo SDK の移行など、アプリ全体に影響する変更の記録。
CLAUDE.md「Security & Configuration Guardrails」に従い、依存更新後に実施した
`expo-doctor` / `npm run lint` / `npm test` / `npm run typecheck` の結果をここに残す。

新しいエントリを上に追加する。

## 2027-01-02 — 外部リンクを開けない場合のエラー表示

- Android で URL を処理できる Activity がない場合、`Linking.openURL` が返す Promise は拒否されます。選択シートや更新案内のボタンは後から実行されるため、リンクを開く処理の中で失敗を受け取ります。
- ライセンス画面、障害情報、ストア更新案内では、バスデータの出典一覧と同じエラーダイアログを表示します。リンク先や選択肢は変えていません。
- Jest でリンクを開けない場合とキャンセルを区別し、出典と規約の選択、バスデータの出典一覧への遷移も検証しました。

## 2026-12-22 — React Native 0.89.1 での Android ネイティブビルドを修正

- Firebase App と Analytics（26.4.0）、React Native Maps（1.29.11）に同梱された JNI コードでは、非推奨の `invokeJavaMethod` を呼び出すため、C++ のコンパイルが失敗していました。
- React Native 側でメソッドをキャッシュするため、`patch-package` で呼び出し側のキャッシュ変数と引数を削除しました。`-Werror` は維持しています。依存更新時に同梱コードが新しい呼び出し形式に移行したら、対応するパッチを削除できます。
- `npm ci` 後の呼び出し形式を検査する回帰テストを追加しました。`npm run lint` と `npm run typecheck` は成功しました。`npm test -- --maxWorkers=3` は全5,387件が成功し、終了時にワーカーの強制終了に関する警告が出ました。
- arm64-v8a で `:app:mergeDevReleaseNativeLibs` と `:app:mergeProdReleaseNativeLibs` が成功しました。配布用 AAB の生成は実施していません。`:app:assembleLocalDebug` で作成した APK を SC-54D にインストールし、起動を確認しました。

## 2026-12-22 — Expo SDK 59 での全画面表示と Expo Doctor の検証

- 保守が終了した `react-native-edge-to-edge` を削除しました。Android では `loadReactNative(this)` で既存の `edgeToEdgeEnabled=true` を反映し、React Native の `StatusBar` と `expo-navigation-bar` の `NavigationBar` で両方のバーを非表示にします。
- iOS では引き続きルートのネイティブスタックでステータスバーを制御します。Android の非表示と自動配色の指定、iOS と Web では表示を上書きしないことをテストに追加しました。
- アプリ内で管理する `modules/audio-focus` と `modules/trainlcd-imu` を React Native Directory の照合対象から外しました。ほかのパッケージに対する未登録の警告は有効です。
- `npx expo-doctor@latest` は19項目すべて成功しました。`npm ci`、`npx expo install --check`、`npm run lint`、`npm run typecheck` も成功しました。`npm test -- --maxWorkers=3` では397スイートの5,384件がすべて成功しました。
- iOS、Android、Web のバンドルを生成しました。Android の `:app:compileDevDebugKotlin` は arm64-v8a で成功しました。`google-services.json` がないため、検証時は `:app:processDevDebugGoogleServices` を除外しました。実機での表示は確認していません。

## 2026-12-21 — Expo SDK 59 へ移行

- Expo を 59.0.5、React Native を 0.89.1 に更新しました。React は 19.3.0 を維持しました。
- iOS 本体と両 App Clip では、起動時のバンドル指定を `bundleURL()` に統一しました。Android では `DefaultReactActivityDelegate` に Fabric のフラグを渡す処理を削除しました。
- iOS の背景測位パッチとテストの参照先を `ExpoLocationObjC` に移しました。駅選択やシミュレーションで作成する位置情報には、平均海面からの高度を示す `mslAltitude` に `null` を設定します。
- Android のモーション、磁気、気圧の背景取得を Expo Modules API 2.0 に移行しました。iOS のモーションと磁気の共有処理と、Android の音声読み上げ用パッチも SDK 59 に移植しました。
- Android の `expo-quick-actions` では、Kotlin が `setIcon` の戻り値の型を推論できないため、パッチで型を明示しました。Web では SQLite のバイナリを配信できるよう、Metro のアセット対象に `.wasm` を追加しました。

### 検証結果

- Node.js 26.13.0 と npm 11.20.0 で `npm ci` を実行しました。全7件のパッチが適用され、Expo 関連の4件ではコンパイルやテストに使ったファイルと一致しました。
- `npx expo install --check`、`npm run lint`、`npm run typecheck` は成功しました。`npm test -- --maxWorkers=3` は396スイートの5,381件がすべて成功しました。
- `npx expo export` で iOS、Android、Web のバンドルを生成しました。Web の出力に SQLite の `.wasm` が含まれることを確認しました。
- Android の `:app:compileDevDebugKotlin` は arm64-v8a で成功しました。`google-services.json` がないため、検証時に `:app:processDevDebugGoogleServices` を除外しました。APK の生成、iOS のネイティブビルド、実機での動作確認は行っていません。
- `npx expo-doctor@latest` は19項目中18項目が成功しました。React Native Directory との照合で、`react-native-edge-to-edge` の保守状況と、ローカルモジュール `audio-focus`、`trainlcd-imu` の登録情報の欠落を指摘されました。
- `npm ls --all` では更新前と同じく、`expo-quick-actions` が間接的に利用する `@expo/require-utils` の要求と TypeScript 6.0.3 の不一致が残っています。

## 2026-12-05 — App Clip の依存更新後の検証

#7535 で更新した `react-native-app-clip` について、Node.js 24.22.2 で検証しました。
`npm ls react-native-app-clip` で 0.10.0 を確認しました。
`npx expo-modules-autolinking resolve --platform apple --json` では、同じバージョンの Pod と Swift モジュール `ReactNativeAppClip` を解決できました。

- `npm run lint`、`npm run typecheck`、`npm test -- --maxWorkers=3` は成功しました。
- `expo-doctor` 1.21.9 は19項目中17項目が成功しました。React Native Directory の照合では `react-native-edge-to-edge` の保守状況と `audio-focus` のメタデータ欠落を指摘されました。Expo SDK の依存照合では34パッケージのバージョンに差がありました。
- Linux 環境で検証したため、Xcode による App Clip のビルドと起動は未実施です。

## 2026-11-23 — iOSのバックグラウンド補完測位の開始待ち

通常の位置更新が途絶えてから補完測位を始めるまでの既定値を5秒から10秒に延ばしました。Workers KV の `config:remote` に数値 `ios_background_heartbeat_start_delay_ms` を追加すると、アプリの次回起動時に反映します。5,000〜30,000ミリ秒の整数を指定できます。未設定や範囲外の場合は10秒で動作します。

## 2026-11-22 — 駅名検索の取得項目を削減

駅名検索では候補カードの表示項目を取得し、タップした駅の詳細を個別に読み込みます。「前橋」のように多数のバス停名にも含まれる駅を、取得件数で候補を切り捨てずに検索できます。

## 2026-11-05 — iOS背景補完測位の開始待ちを短縮

- #7355で10秒に揃えていた背景補完測位の開始待ちを5秒へ分離しました。測位の取得上限30秒、失敗後の再試行待ち10秒、測位の鮮度上限10秒は維持します。前景の補完開始と通常の10m制限も維持します。
- 通常測位と補完測位のどちらも、JS側の最大許容精度を超える測位では補完を延期・終了しません。リモート設定の取得後は、許容精度の変更を背景タスクにも反映します。
- 許容精度の更新時に古い開始処理が新しい測位タスクを停止する競合を修正しました。開始と停止を直列化し、古い開始と停止の完了後に新しい設定で開始します。開始後に取り消しを検出して個別に停止する処理は、この順序保証へ置き換えました。
- `npm run lint`、`npm run typecheck`、測位関連7スイート・130テストに成功しました。未変更のexpo-location 58.0.16へパッチを適用し、検証対象のネイティブ4ファイルとの一致を確認しました。Objective-CのiOSビルドと実機走行は未実施です。
- 背景補完の回数が増えるため、電池消費と到着判定までの時間を実機で比較します。サスペンド中は開始タイマーを実行できません。適用にはiOSアプリの再ビルドが必要です。

## 2026-11-03 — iOS補完測位のビルドエラー修正

- カナリアのArchiveで、補完測位のエラー判定に使用する`kCLErrorLocationUnknown`の宣言を参照できず、コンパイルが失敗しました。`CoreLocation/CLError.h`を明示的にimportします。
- Cの判定関数テストではObjective-Cのimport不足を検出できませんでした。修正後の確認にはiOSのArchiveも必要です。

## 2026-11-03 — iOS背景測位の途絶時に限定した補完測位

- 通常測位の10m制限は維持します。背景で新しい測位が10秒以上届かない場合だけ、別の背景対応CLLocationManagerで補完します。要求精度と活動種別は通常測位から引き継ぎます。
- 新しく有効な時刻の測位を受信したら補完を停止し、既存の位置情報タスクへ即時配信します。通常測位から新しい測位が届いた場合も補完を終了します。JavaScript側の精度フィルターと重複排除を経由します。
- 補完の待機上限は30秒です。タイムアウト、取得失敗、UIKitの背景実行期限切れでは購読を閉じ、再試行まで10秒待ちます。古い測位や重複測位では待機期限を延長しません。
- 前景復帰、設定変更、タスク解除では補完用のタイマー、測位要求、背景タスクを破棄します。端末の省電力モードへの移行はネイティブ側でも監視します。常時位置情報の許可がない場合と省電力測位中には開始しません。
- #7353の継続測位の10m制限を残し、途絶時の補完要求に限って距離制限を設けません。#7257の通常の保留データ配信処理とAndroidの測位処理は維持します。
- 待機用タイマーでアプリのサスペンドを解除することはできません。補完中だけ有限のUIKit背景タスクを使用します。OSから測位が届かない場合や、座標の誤差自体は解消しません。電池消費と発熱は実機で比較する必要があります。
- `npm run lint`、`npm run typecheck`、測位関連7スイート・125テストに成功しました。ネイティブ側の判定関数はCとしてコンパイルし、途絶判定、再試行待機、古い測位と重複測位、省電力条件を検証しました。未変更のexpo-location 58.0.16へのパッチ適用と適用後のファイル一致を確認しました。
- Objective-CのiOSビルドと実機検証は未実施です。適用にはiOSアプリの再ビルドが必要です。実機では地上走行、停車、地下駅で画面ロック前後の測位時刻とaccuracyを比較します。前景復帰、省電力切り替え、案内終了時の補完停止も確認します。

## 2026-11-03 — iOS背景測位の10m間引きを復活

- #7304で追加した「背景測位の10m制限を解除」を試験的機能画面から削除しました。
- 旧設定の保存値に関係なく、通常のiOS背景測位でも10mの距離制限を適用します。
- Androidと省電力測位のオプション、保留データの配信処理は維持します。

## 2026-11-03 — 初回案内の保存失敗を処理

- 初回案内のOK操作で完了フラグの保存に失敗した場合、例外をSentryへ報告してダイアログの終了処理を完了します。
- 保存失敗時に代替の完了フラグを設けず、次回マウント時の案内から保存を再試行できます。MMKVへの同期保存と既存の文字列形式は維持します。
- 回帰テストではダイアログの終了処理を経由し、通常の保存、保存例外、再表示後の保存を検証します。

## 2026-11-03 — iOSの位置情報利用目的をInfo.plistに追加

- 位置情報の説明文は日英の `InfoPlist.strings` にだけ存在し、本体とApp Clipの `Info.plist` にはありませんでした。
- Canary・Prodの本体とApp Clipに `NSLocationWhenInUseUsageDescription` を追加しました。本体には常時利用の説明キーも追加しました。使用中の説明には既存の日本語訳を使用しています。常時利用の説明にはバックグラウンドで最寄り駅を取得する目的を明記し、日英の翻訳とExpoの設定にも反映しました。
- Expoの位置情報プラグインにも同じ説明文を設定しました。ネイティブの4つのマニフェストで説明文の欠落を検出するテストを追加しました。XMLコメント内の記述は検証対象から除外します。


## 2026-11-03 — iOS 16対応を維持して振り返りの地図をexpo-mapsへ移行

- iOS 17以降とAndroidでは `expo-maps` 58.0.11を使います。iOS 16では従来の `react-native-maps` の実装を使います。最低対応版のiOS 16.4は変更していません。
- #7145の経路線・駅の点・駅名表示と、#7253のズーム時の円の更新単位を引き継ぎます。iOS 16の実装は別コンポーネントに保存しました。
- expo-mapsでは地図の外側に見出しと凡例の高さを確保します。Androidの駅名は画像化してマーカーに渡します。iOSの全画面地図はApple Maps標準の操作を使います。Androidのカードは操作を禁止し、旧実装のliteModeは使いません。
- iOS 16.4・16.7・16.7.12の分岐、期間変更、Androidのカメラ、余白、空データをテストしています。
- WSL（Ubuntu、Node.js 24.22.1）で `npm run lint`、`npm run typecheck`、`npm test -- --runInBand` が成功しました。345スイート・4,161テストが通りました。
- `npx expo export --platform ios --platform android --max-workers 2` で両OSのHermesバンドルを生成しました。実機での描画とネイティブビルドは未実施です。
- `npx expo-doctor` は19項目中17項目が成功しました。既存の `react-native-edge-to-edge` と `audio-focus` のメタデータ、および既存依存のパッチ版不一致が指摘されました。地図以外の依存バージョンは変更していません。

## 2026-10-30 — 近くの駅一覧に TanStack DB を試験導入

- `@tanstack/react-db` 0.5.12 と `@tanstack/query-db-collection` 1.4.8 を追加しました。両者が使用する `@tanstack/db` は 0.15.2 です。
- 駅検索モーダルの近くの駅一覧を Query Collection とライブクエリに接続しました。通信には既存の TanStack Query と GraphQL を使います。
- 距離順、重複行、座標変更、再表示、通信失敗からの復旧、キャッシュ更新、Web Crypto がない環境を回帰テストで確認しました。
- `npm run lint` と `npm run typecheck` は成功しました。`npm test -- --runInBand` は342スイート・4,117テストが成功しました。
- `npx expo export --platform ios --platform android --max-workers 2` で両プラットフォームの Hermes バンドルを生成しました。実機での動作確認は行っていません。
- `npx expo-doctor` は19項目中17項目が成功しました。既存の `react-native-edge-to-edge` と `audio-focus` のメタデータ、およびExpo関連22パッケージのパッチ版不一致が指摘されました。これらの依存バージョンは変更していません。

## 2026-10-30 — iOSアーカイブの循環依存を修正

- CanaryとProdのSentryデバッグシンボル送信を、App ClipとPodsの組み込み処理より後へ移動しました。
- dSYMの入力依存は維持しました。App Clipの組み込みがシンボル送信を待つ順序を解消しました。
- ビルドフェーズの順序を検証する回帰テストを追加しました。

## 2026-10-24 — iOSの背景測位の距離制限を設定で切り替える

- 試験的機能に「背景測位の10m制限を解除」を追加しました。初期値はONです。
- #7255の距離制限解除を端末ごとに切り替えます。OFFでは背景でも設定済みの10m制限を維持します。
- 設定は端末に保存します。測位中の変更は測位プロファイルへ反映し、既存の処理でタスクを再登録します。
- 前景と省電力測位の距離制限、#7257の保留データ配信処理は変更しません。Androidには項目を表示しません。
- ネイティブパッチを含むiOSビルドが必要です。JavaScriptのみの更新では切り替わりません。

## 2026-10-24 位置情報フィルタの路線種別依存を解消

- 路線種別による限定を外し、精度履歴に1500m以上の測位がある場合に地下向け処理へ入ります。復帰には既存の精度安定判定を使います。
- iOSの1500m超に対する平滑化・速度フィルタは維持します。

## 2026-10-24 — iOS通常測位の要求精度をHighestへ戻す

### 内容

- #6395で通常測位へ昇格したHigh精度のうち、iOSだけをHighestへ戻します。expo-location 58.0.16では、背景タスクの`EXLocation.m`と前景購読の`LocationAccuracy.swift`の両方で、Highを`kCLLocationAccuracyNearestTenMeters`、Highestを`kCLLocationAccuracyBest`へ変換します。
- 前景購読・背景タスク・補完測位は共通プロファイルを使います。AndroidのHigh精度、省電力時のBalanced精度、配信間隔は維持します。
- 平滑化と到着半径は変更しません。ETAで到着や発車を確定する処理も追加しません。

### 検証と制約

- `npm run lint`、測位関連8スイート・145テスト、`npm run typecheck`が成功しました。
- iOS実機での走行確認は実施していません。この変更は要求精度の復元であり、一駅遅れの解消を確認したものではありません。
- Appleの[desiredAccuracy仕様](https://developer.apple.com/documentation/corelocation/cllocationmanager/desiredaccuracy)では、高精度を要求しても精度の低い位置情報が届く場合があります。実測精度と電池消費は実車で比較する必要があります。

## 2026-10-21 — iOS の背景測位で保留データの配信期限を設ける

### 内容

- expo-locationの背景配信では、測位コールバック内で10秒の蓄積条件を確認します。条件を満たす前に測位が途切れると、受信済みのデータを次のコールバックまで保留します。
- 通常測位の背景配信に、一度だけ動くネイティブタイマーを追加します。保留データがあるときだけ、設定間隔の残り時間を待って配信します。後続の測位を受け取ってもタイマーを延長しません。
- 待機中はUIKitの有限の背景タスクを使います。時間を確保できない場合や期限切れの場合は保留分を配信し、背景タスクを終了します。
- 通常の配信、前景復帰、設定変更、測位終了ではタイマーと背景タスクを解除します。空のバッファではタイマーを開始しません。
- #7255の背景用距離フィルター解除を維持し、配信側の保留を修正します。省電力測位には追加の背景タスクを開始しません。
- 前景用ハートビートの変更は本修正から外します。ETAによる到着・発車判定は追加しません。Androidの処理も変更しません。

### 検証と適用

- 関連8スイート・118テスト、`npm run lint`、`npm run typecheck`が成功しました。
- ネイティブで使うC関数をコンパイルして実行し、配信から9秒後に1件だけ測位が届くケース、初回配信、時計の逆転、設定間隔の変更を確認しました。
- 未変更のexpo-location 58.0.16へパッチを適用し、検証に使ったネイティブファイルと一致することを確認しました。
- Objective-CのiOSビルドと実機走行の検証は実施していません。ネイティブパッチのため、適用にはiOSアプリの再ビルドが必要です。
- 保留中の背景実行時間を確保するため、電池消費が変わる可能性があります。OSから新しい測位自体が届かない場合や、測位座標の誤差は本修正では解消しません。

## 2026-10-21 — iOS の補完測位を測位時刻で判定する

### 内容

- 継続測位を遅れて受信した場合、受信時刻から10秒を数え直して補完測位を先送りします。これを測位自体の古さで判定するよう修正します。
- #6969の配信経過時間の記録を残し、受信時点の測位の古さを別に記録します。受信後は単調時計で経過時間を加算します。
- 精度外れ値の新しい測位は更新として扱います。精度だけを理由に補完を続けることはありません。
- 補完測位は従来どおりiOSの前景・通常測位でのみ動作します。到着・発車判定、ETAによる棄却、Androidの配信処理、背景測位のネイティブパッチは変更しません。
- 遅延受信で先送りされる経路を対象とした修正です。測位座標の誤差を補正する処理は追加しません。

### 検証

- `npm run lint`、`npm run typecheck`が成功しました。
- 補完測位、共通測位入口、到着判定、ETAアンカー、背景測位、ETA棄却の関連7スイート・126テストが成功しました。
- 34秒古い測位を受信してから前景の補完処理を開始するケースと、5秒古い測位を受信するケースを追加しました。旧判定では両方の回帰テストが失敗し、修正後は成功しました。
- iPhone実機での走行検証は実施していません。

## 2026-10-20 — iOS の背景測位の変位ゲートを切り替える

### 内容

- expo-location 58.0.16の背景測位用CLLocationManagerにパッチを適用します。通常測位では背景へ移ると距離フィルターを解除し、前景へ戻ると設定値の10mへ戻します。
- #6470の10m制限を、背景かつ通常測位の場合に限って解除します。前景と省電力測位では設定値を維持します。
- ネイティブのアプリ状態通知を使うため、JavaScriptのタイマーや前景用watchには依存しません。状態切り替え時に測位タスクを停止・再作成しません。
- Expoの既存の10秒のバッチ配信と、index.jsで最新1件を処理する方式を維持します。10秒ごとの新しい測位の取得を保証するものではありません。
- ネイティブの測位頻度が上がるため、電池消費が増える可能性があります。省電力設定中は距離フィルターと測位自動休止を維持します。

### 確認手順

1. ネイティブパッチを含むiOSビルドを作成します。JavaScriptのみの更新では反映されません。
2. 通常測位で地下鉄に乗車し、画面ロック中と別アプリ使用中に次駅へ移動します。復帰後に測位時刻と現在駅の更新を確認します。
3. 前景復帰と省電力設定の切り替え後に、距離フィルターが10mへ戻ることを確認します。
4. 同じ区間で電池消費と発熱を比較します。iOSのビルドと実車確認は未実施です。

### 参照

- [Apple: distanceFilter](https://developer.apple.com/documentation/corelocation/cllocationmanager/distancefilter)
- expo-location 58.0.16: ios/TaskConsumers/EXLocationTaskConsumer.m

## 2026-10-20 — iOS の補完測位で古い初回配信を待ち直す

### 内容

- 補完測位では、10秒を超えて古い測位や処理済み時刻以下の測位を受け取っても購読を閉じず、新しい測位を待ちます。10秒は既存の途絶判定と同じ値です。
- #6996 の「最初の1件で終了する」条件を、新しさを確認できた1件に限定しました。待機中に継続測位が更新された場合も、最新の処理済み時刻を参照します。
- 補完測位の30秒の待機上限と背景・省電力時の停止は維持します。背景の継続測位は上記のネイティブパッチで別途対応します。
- 古い初回配信だけで終了すると、その後の測位を受け取れません。補完測位の成功件数だけでは位置が更新されたことを確認できないため、時刻と重複判定も確認します。

### 実車確認手順

1. iPhoneで地下鉄の走行画面を開き、出発駅から次駅へ移動します。
2. 診断の測位時刻と現在駅が更新されることを確認します。
3. 新しい測位が届かない場合は、30秒の待機上限で再試行することを確認します。実車確認は未実施です。

## 2026-10-18 — Android の起動時に必要なコンストラクターを保持

### 内容

- Canary のビルド `100000871` の配布用 AAB を解析しました。WorkManager 2.9.1 と Room 2.5.0 が含まれており、マニフェストに `WorkManagerInitializer` が登録されています。
- DEX では `WorkDatabase_Impl`、`OverwritingInputMerger`、`ArrayCreatingInputMerger` の引数なしコンストラクターが欠落していました。Expo #51337 で報告された、R8 による起動時初期化の破損と同じ欠落です。
- アプリの ProGuard ルールに RoomDatabase と InputMerger の派生クラスの引数なしコンストラクターを保持するルールを追加しました。Expo #51349 と同じルールです。
- #5121 の Expo モジュール保持ルールは維持し、その対象外だった AndroidX のコンストラクターを補います。R8 の最適化とリソース縮小は継続します。

### 確認

- `npm run lint`、`npm run typecheck`、`npm test -- --runInBand` が成功しました。333テストファイル・3722件が通過しました。
- 修正前の配布 AAB の解析と、修正ルールの Expo #51349 との照合を実施しました。修正後の Android Release ビルドと実機起動は実施していません。

### Release の回帰確認手順

1. `:app:bundleDevRelease` で AAB をビルドします。
2. AAB 内の DEX で、上記3クラスに引数なしの `<init>()V` が残っていることを確認します。
3. Release ビルドを Galaxy Z Flip5 にインストールし、強制停止後の起動で画面が表示されることを確認します。Debug ビルドや JavaScript の単体テストでは R8 による削除を検証できません。

### 参照

- [解析した Canary ビルド](https://github.com/TrainLCD/MobileApp/actions/runs/38992827702)
- [Expo の不具合報告](https://github.com/expo/expo/issues/51337)
- [Expo の保持ルール修正](https://github.com/expo/expo/pull/51349)

## 2026-10-17 — iOS の Nitro 初期化に対応

### 内容

- React Native 0.88 の iOS Release 起動で、Nitro 0.35.9 の `installJSIBindingsWithRuntime:` が呼ばれず、JavaScript の読み込み中に例外が発生することをシミュレーターで再現しました。
- React Native 0.87 以降の `callInvoker:` を受け取る初期化メソッドを実装した Nitro 0.36.5 へ更新しました。MMKV の同期読み取りと既存設定の移行は維持します。
- 一時的な診断ワークフローで Release ビルドの画面と実行ログを取得しました。PR でフォント用秘密鍵を使う構成を残さないため、この診断ワークフローは最終差分から削除しました。

### 確認

- WSL で lint、型検査、全328テストファイル・3677件が通過しました。
- WSL で Android の `assembleLocalDebug` が成功しました。
- expo-doctor は18/19項目が通過しました。残る1項目は Expo 58.0.14 と関連5パッケージの新しいパッチ版の案内です。今回の変更では Nitro 以外の依存バージョンを変更していません。

### 参照

- [Nitro の React Native 0.87 以降への対応](https://github.com/margelo/nitro/pull/1437)
- [修正前の iOS Release 起動診断](https://github.com/TrainLCD/MobileApp/actions/runs/38970695163)

## 2026-10-16 — Expo SDK 58 へ移行

### 内容

- Expo を 58.0.13、React Native を 0.88.0、React を 19.3.0 へ更新し、Expo が指定する関連パッケージを揃えました。
- WSL の npm ci で不足を検出した任意依存パッケージ @emnapi/core と @emnapi/runtime をロックファイルに補いました。既存パッケージの解決済みバージョンは変更していません。
- React Native の Strict TypeScript API に合わせて、画面・入力欄・スクロール領域の参照型、テキスト計測イベント、アニメーションスタイル、ネイティブイベントの型を更新しました。
- iOS 本体と両 App Clip で ExpoReactNativeFactoryProvider と SceneDelegate を使い、各 Info.plist にシーン設定を追加しました。Firebase の初期化は React Native の起動より前に維持しました。
- Expo Modules V2 の Promise から PromiseHandle への変更に対して古い AAR が残る上流不具合を、expo/expo#51693 の修正版で解消しました。expo-haptics 58.0.7、expo-crypto 58.0.7、expo-application 58.1.2 を使います。Haptics のソースビルド追加や無効化は行いません。
- AGP 9 の名前空間重複検査は、MMKV 2.4.0 と annotation AAR が同じ名前空間を持つため、AGP 8 と同じ設定を維持しました。
- Android は SDK 58 の公式テンプレートに合わせて Gradle 9.4.1 と AGP 9 の互換設定を適用しました。
- Activity 破棄後から前面復帰までに音声一覧を求められた場合は、空の一覧を返します。#7184 の TTS 再接続の制限を getVoices にも適用し、破棄後にエンジンへ接続し直すことを防ぎました。
- expo-speech のパッチを 58.0.3 へ移しました。#7184 の Activity 破棄後の再初期化・前面復帰までの発話停止を維持し、58 系の言語処理も残しました。
- 音声ファイルは File.writeSync() で保存し、#6685 の保存完了後に再生パスを返す動作を維持しました。保存失敗時に失敗結果をキャッシュしない回帰テストを追加しました。
- Jest 設定を jest.config.js へ移しました。Jest 30、React Native の独立した Jest preset、React 19.3.0 用の test renderer を使用します。jest-expo の依存する jest-watch-typeahead 3 は Jest 30 を要求するため、Expo の旧 Jest 29 推奨値の検査から jest と @types/jest だけを除外しました。
- jest-expo が参照する expo-modules-core は Expo 自身の依存先から解決します。SDK 58 の公開 AssetRegistry に、従来のアセットモックを共有しました。ディープリンクのテストでは、実装が使用する4つの状態更新関数にモックを揃えました。既存の期待値は維持しています。

### 確認

- expo-doctor: 19/19 項目を通過しました。既存の appConfigFieldsNotSyncedCheck 無効設定を維持しています。
- Windows と WSL で npm ci が成功し、4件のパッチが自動適用されました。修正後のロックファイルは Windows でも npm ci --dry-run が通過しました。
- npm run lint と npm run typecheck は Windows と WSL の両方で通過しました。
- 2026-10-17 に WSL の Ubuntu 上で npm test -- --runInBand を実行し、全328ファイル・3677件が通過しました。Windows で失敗した scripts/fetch-voicevox-frameworks.test.js の署名テストも通過しました。Windows での ENOENT は更新前の Jest 29 でも再現し、対象スクリプトとテストは変更していません。
- 追加した音声保存失敗の回帰テストを含む ttsSpeechFetcher.test.ts の29件は通過しました。
- WSL の Java 25 と Gradle 9.4.1 で :app:assembleLocalDebug が成功しました。Android 13 の T12_ROW へ me.tinykitten.trainlcd.local をインストールし、開発サーバー経由での起動と路線表示を確認しました。公式修正版の Haptics で長押しメニューが開き、Android の振動履歴にアプリからの実行が記録されることも確認しました。iOS のビルド・実機確認と Android の音声再生の確認は実施していません。

### 参照

- [Expo Modules V2 の配布バイナリ修正](https://github.com/expo/expo/pull/51693)
- [Expo SDK 58 リリースノート](https://expo.dev/changelog/sdk-58)
- [iOS のシーン移行手順](https://github.com/expo/fyi/blob/main/ios-scene-lifecycle.md)
- ネイティブ設定は expo-template-bare-minimum@58.0.21 と照合しました。

## 2026-10-05 — ビルドに入っていなかった expo-task-manager のパッチを削除

対象バージョン: v10.18.0 時点の `dev`

### 内容

- `patches/expo-task-manager+57.0.13.patch` を削除した。`TaskManagerUtils.createJobInfo` の API 31+ 分岐で
  `setExpedited(true)` を `setMinimumLatency(0)` と `setOverrideDeadline` に置き換えるパッチだった。
- `expo-task-manager` はビルド済みの AAR（`local-maven-repo`）を同梱し、`expo-module.config.json` に `publication` を持つ。
  `buildFromSource` に入っていないため、Gradle は AAR を使い、`node_modules` のソースへのパッチはビルドに入らない。
  このパッチを作った時点の 14.0.9 から 57.0.13 まで、どの版も同じ構成だった。
- #5163 で `app.json` の `expo.android.autolinking.buildFromSource` に `expo-task-manager` を加えていた。
  `expo-modules-autolinking` が読むのは `package.json` の `expo.autolinking` だけなので、この設定は使われていなかった。
  その後 #5173 で `app.config.ts` へ移行したときに設定自体もなくなっている。
- ストア版の本番 APK（v10.18.0）を逆アセンブルし、`createJobInfo` が上流のまま（API 31+ は `setExpedited(true)`）であることを確かめた。
  パッチを消しても、ビルドに入るコードは変わらない。

### 確認

- `./gradlew :app:dependencies --configuration prodReleaseRuntimeClasspath` で、
  `expo-task-manager` が `host.exp.exponent:expo.modules.taskmanager:57.0.13`（AAR）として解決されることを確かめた。
- Sentry の直近 90 日間で、このパッチが対象にしていた `JobInfo.Builder.build()` の
  `You're trying to build a job with no constraints` は 0 件だった。

### 学び

- Expo のモジュールへのネイティブのパッチは、`package.json` の `expo.autolinking.android.buildFromSource` に加えないとビルドに入らない。
  `app.json` に書いても読まれない。
- 「2026-08-26 — Expo SDK 57 系の依存を推奨バージョンへ更新」の項にある、このパッチの挙動の説明は、
  パッチがビルドに入っていた前提で書かれている。実際の出荷物は上流の実装のままだった。

## 2026-10-05 — Android で一覧から消して開き直すと端末内蔵 TTS が鳴らない不具合を修正

対象バージョン: v10.18.0 の本番で発生

### 内容

- 走行中にアプリを Android の「最近使ったアプリ」の一覧から消すと、MainActivity が破棄され、
  `expo-speech` の `OnActivityDestroys` が `TextToSpeech.shutdown()` を呼ぶ。プロセスはキャッシュとして残る。
- 残ったプロセスのまま開き直すと、`expo-speech` は `by lazy` で作った shutdown 済みのインスタンスを使い続ける。
  `getVoices` と `speak` は `not bound to TTS engine` で失敗し続け、プロセスが終わるまで鳴らない。
- Android の本番は Remote Config の `remote_tts_enabled_android=false` で端末内蔵 TTS を使うため、この経路に当たった。
- `patches/expo-speech+57.0.1.patch` で、破棄したら参照を捨て、次に前面へ戻ってから作り直すようにした。
  破棄から前面へ戻るまでは `speak` を受け付けず、一覧から消したアプリが読み上げないようにしている。
  TTS の状態は AsyncFunction と同じ `modulesQueue` のスレッドだけで扱い、ロックを使わない。
- `expo-speech` は Android ではビルド済みの AAR（`local-maven-repo`）から取り込まれる。
  パッチをビルドに入れるため、`package.json` の `expo.autolinking.android.buildFromSource` に `expo-speech` を加えた。
- 以前の `patches/expo-speech+57.0.1.patch`（#6457・#6804）も同じ理由でビルドに入っておらず、本番のバイナリに
  含まれていなかった。今回のパッチには含めていない。

### 確認

- `prodRelease`（署名だけ debug 鍵に差し替え）を Android 13 の実機に入れ、走行中に一覧から消して開き直す操作を 2 回行った。
  消したあとの合成要求は 0 件で、開き直したあとは同じプロセスのまま日本語・英語とも合成された。
- `buildFromSource` を外して作った同じ版では、同じ手順で `speak failed: not bound to TTS engine` になった。
- `npm run lint`・`npm test`・`npm run typecheck` は成功した。

### 学び

- patch-package で `node_modules` のネイティブのソースを書き換えても、Expo のモジュールがビルド済みの AAR を
  同梱していればビルドに入らない。ネイティブのパッチは `buildFromSource` に加え、APK の中にパッチの
  コードがあることまで確かめる。
- patch-package はパッチを作るときに `android/build` などの生成物も差分に含める。作る前に生成物を消す。

## 2026-09-23 — Android リリースビルドの Gradle デーモンのヒープ上限を 4096m に引き上げ

対象バージョン: v10.16.0 の本番ビルド失敗への対応

### 内容

- v10.16.0 の Build Android Production が `:expo-modules-core:lintVitalAnalyzeRelease` で
  `OutOfMemoryError: Java heap space` を出して失敗した。同じ日の Canary ビルドでは同じタスクが通っている。
- lint は Gradle デーモンの中で動き、`org.gradle.parallel=true` で複数モジュールの lint が同じヒープを使う。
  そのため lint の重なり方によって 2048m を超えることがある。
- `android/gradle.properties` の `org.gradle.jvmargs` を `-Xmx4096m` に上げた。Kotlin デーモンは 2048m のまま。
- マージ前に、4096m にした状態の dry-run で実測した。ピーク時のメモリ使用量は 16GB 中 10289 MB で、swap は使われていない。
  詳細は `docs/android-build-workflows.md` の「Build memory」にある。

### 学び

- #6879 では Metaspace だけが枯渇していたのでヒープを据え置いた。ヒープの上限を決めるときは、
  Kotlin のコンパイルだけでなく lint のような Gradle デーモン内のタスクも含めて考える。

## 2026-09-12 — ストア版と同居できる Android の `local` ビルドバリアントを追加

対象バージョン: v10.15.0

### 内容

- ローカル検証は `npm run android`（`dev` フレーバー）で行っていたが、`dev` の
  applicationId `me.tinykitten.trainlcd.dev` はストア配信している Canary 版と同じため、
  検証のたびにストアの Canary 版を削除する必要があった。
- `android/app/build.gradle` に `local` フレーバー（applicationId
  `me.tinykitten.trainlcd.local`、表示名 `TrainLCD Local`、スキーム `trainlcd-local`）を追加し、
  `npm run android:local` で導入できるようにした。ストアの本番版・Canary 版と同時に
  インストールできるため、検証のための再ビルド・再インストールが不要になる。
- `react { debuggableVariants }` に `localDebug` / `localDebugOptimized` を追加した。ここに
  挙げないと debug ビルドでも JS が APK へ焼き込まれ、Metro に繋がらず Fast Refresh も
  CDP デバッガも使えなくなる（2026-08-28 のエントリを参照）。
- アイコンとスプラッシュは `src/main` を継承し、`src/local/res` では表示名・スキームと
  アダプティブアイコンの背景色（`#C8E6C9`）だけを上書きする。画像を追加せずに、白背景の
  本番版・Canary 版とランチャー上で見分けられるようにするため。
- `:wearable` にも同じ `local` フレーバーを追加した。Wear OS の Data Layer は
  applicationId が一致する場合のみ疎通するため、`:app` だけ `.local` にすると
  ローカルビルドでのみ Wear 連携が無反応になる。
- 外部参照先は Canary に合わせる。`src/utils/isDevApp.ts` は `__DEV__` でも true になるが、
  `localRelease` を焼いたときに本番 API やテレメトリーへ向かないよう、bundleId でも
  `me.tinykitten.trainlcd.local` を dev 扱いにした。
- `scripts/bump-version.js` が `local` フレーバーの `versionCode` / `versionName` も
  dev・prod と同じ値へ追従させる。配信しないフレーバーだが、アプリ内のバージョン表示が
  ずれると検証中の版を取り違えるため。
- EAS / GitHub Actions はいずれも `bundleDevRelease` / `bundleProdRelease` を名指ししており、
  配信ビルドはこの追加の影響を受けない。
- 実機検証中に、非公開フォントサブモジュール（`android/app/src/main/assets/fonts`）が
  未初期化のワークツリーではナンバリングや LED テーマのフォントが無言でシステムフォントへ
  フォールバックすることが分かった。フレーバーとは無関係で `npm run android` でも同じように
  起きるため、README の Installation に `git submodule update --init --recursive` の手順を追加した。

### 検証結果

Linux ホストで Gradle の構成と成果物を確認した（実機インストールは未実施）。

- `./gradlew :app:assembleLocalDebug --dry-run` が成功し、タスクグラフに
  `createBundleLocalDebugJsAndAssets` が現れない（`devDebug` と同じく JS は Metro から読む）。
- `./gradlew :app:processLocalDebugManifest :app:mergeLocalDebugResources` の成果物が
  `package="me.tinykitten.trainlcd.local"` / `android:versionName="10.15.0-local"` /
  `app_name=TrainLCD Local` / `app_scheme=trainlcd-local` /
  `ic_launcher_background=#C8E6C9` になっていること。
- `./gradlew :wearable:processLocalDebugManifest` の成果物が
  `package="me.tinykitten.trainlcd.local"` になっていること。
- `npm run lint` / `npm test` / `npm run typecheck`。


## 2026-08-28 — `npm run android` がアプリ起動段階で失敗する不具合を修正

対象バージョン: v10.13.1

### 内容

- `npm run android` はビルドとインストールに成功した直後、起動段階で
  `No development build (me.tinykitten.trainlcd) ... is installed.` の
  `CommandError` で失敗していた。実際に入るのは dev フレーバーの
  `me.tinykitten.trainlcd.dev` で、expo が期待するパッケージ名と食い違っていた。
- 原因は `@expo/config-plugins` の `getApplicationIdAsync` が
  `android/app/build.gradle` を正規表現で走査し、**最初に現れる `applicationId`
  だけ**を拾う実装になっていること。本プロジェクトでは
  `defaultConfig.applicationId`（`me.tinykitten.trainlcd`）が先に現れるため、
  `--variant devDebug` を指定しても product flavor 側の
  `applicationId "me.tinykitten.trainlcd.dev"` は参照されない。
- `expo run:android` に `--app-id` を渡すと `AndroidPlatformManager` が
  `openProjectInCustomRuntimeWithCustomAppIdAsync` 経路に入り、インストール判定に
  `customAppId` を、起動に `<customAppId>/<namespace>.MainActivity` を使うため、
  フレーバー付きでも正しく解決される。`package.json` の `android` スクリプトへ
  `--app-id me.tinykitten.trainlcd.dev` を追加した。

### 検証結果

Android 実機（Samsung SCG13 / Android 16・API 36）で確認した。

- `npm run android` が次の行まで到達し、`CommandError` は発生しない。

  ```text
  › Opening me.tinykitten.trainlcd.dev/me.tinykitten.trainlcd.MainActivity on SCG13
  ```

- 起動後に Metro がバンドルを配信し
  （`Android Bundled 1723ms index.js (3584 modules)`）、アプリが正常に描画される。
- `assets/translations/ja.json` の `welcomeLabel` を書き換えると、リビルドなしで
  約 1.4 秒後に画面へ反映される（Fast Refresh の動作確認）。

## 2026-08-28 — devDebug で JS が APK に焼き込まれ Fast Refresh とデバッガが使えない不具合を修正

対象バージョン: v10.13.1 / Issue [#6741](https://github.com/TrainLCD/MobileApp/issues/6741)

### 内容

- `npm run android`（`APP_VARIANT=dev expo run:android -- --variant devDebug`）で入れた
  ビルドが Metro に接続されず、Fast Refresh も CDP デバッガも使えなかった。JS だけの修正でも
  毎回フルビルドが必要になっていた。
- 原因は `android/app/build.gradle` の `react { }` ブロックで `debuggableVariants` が
  コメントアウトのままだったこと。RN の Gradle プラグインは `debuggableVariants` に
  **バリアント名が完全一致**（大文字小文字は無視）したときだけ
  `createBundle<Variant>JsAndAssets` の登録をスキップする
  （`@react-native/gradle-plugin` の `TaskConfiguration.kt` の `isDebuggableVariant`）。
  既定値は RN 0.86 時点で `["debug", "debugOptimized"]` だが、本プロジェクトは
  `flavorDimensions "environment"` を持つためバリアント名が `devDebug` / `prodDebug` になり
  既定リストに一致せず、debug ビルドでも JS が APK に同梱されていた。
- `debuggableVariants = ["devDebug", "prodDebug", "devDebugOptimized", "prodDebugOptimized"]`
  を明示した。`*DebugOptimized` は RN の Gradle プラグインが `maybeCreate` で自動生成する
  build type で、RN の既定値が `debugOptimized` を含むため同じ扱いに揃えている。
- 配布ビルドは EAS（`eas.json`）・CI（`build_android_canary.yml` /
  `build_android_production.yml`）とも `bundleDevRelease` / `bundleProdRelease` の
  **Release バリアント**を使うため、この変更の影響を受けない。
- **この変更以降、Android の debug ビルドは起動に Metro が必要**になる。

### 検証結果

Android 実機（Samsung SCG13 / Android 16・API 36）で確認した。

- `./gradlew :app:assembleDevDebug --dry-run` の差分は
  `:app:createBundleDevDebugJsAndAssets` の 1 タスク削除のみ（828 → 827 タスク）。
- `assembleDevRelease` / `assembleProdRelease` では
  `createBundle*ReleaseJsAndAssets` と Sentry のソースマップ関連タスクが従来どおり残る。
- `assembleProdDebug` と `assembleDevDebugOptimized` /
  `assembleProdDebugOptimized` はいずれもバンドルタスクが登録されない。
- ビルドした APK に `index.android.bundle` が含まれない（`unzip -l` で確認）。
- Metro がバンドルを配信する（`Android Bundled 53547ms index.js (3617 modules)`）。
- `curl -s http://localhost:8081/json/list` が CDP ターゲット
  （`React Native Bridgeless [C++ connection]`）を返す。
- CDP 経由の式評価で `__DEV__ === true`、Hermes、Metro のモジュールレジストリ
  （`__r` / `__d`）が揃っていることを確認。

## 2026-08-26 — Android の端末内蔵 TTS でダッキングが効かない不具合を修正

対象バージョン: v10.13.1 / Issue [TrainLCD/Issues#1263](https://github.com/TrainLCD/Issues/issues/1263)

### 内容

- 音楽再生中にアナウンスが流れても他アプリの音量が下がらない、という Android からの
  報告を修正した。Android のダッキングは `AUDIOFOCUS_GAIN_TRANSIENT_MAY_DUCK` の
  要求でしか起きないが、`expo-speech` の Android 実装は `AudioManager` に一切触れず、
  `expo-audio` の `setAudioModeAsync` も値を保持するだけでフォーカスを要求しない
  （要求するのはプレイヤーの再生開始時のみ）。そのため端末内蔵 TTS 経路では
  `duckOthers` を指定してもダッキングが一度も発生していなかった。
- デグレは PR [#6453](https://github.com/TrainLCD/MobileApp/pull/6453)（v10.11.0）。
  それ以前は合成済み音声を `expo-audio` のプレイヤーで再生していたため、プレイヤーが
  フォーカスを要求し結果としてダッキングが効いていた。端末内蔵 TTS へ置き換えた際に
  プレイヤーが経路から外れ、ダッキングだけが落ちた。
- 発話中だけフォーカスを保持する Android 専用ローカル Expo モジュール
  `modules/audio-focus` を追加し、`useNativeSpeechEngine` が発話の直前・直後に
  取得・返却するようにした。iOS は従来どおり `AVAudioSession` のカテゴリオプションで
  完結するため、モジュールは autolink されず何もしない。
- **ネイティブモジュールの追加を含むため、反映にはネイティブビルドが必要**で
  OTA アップデートでは配信されない。

### 検証結果

- `npm run lint` — 成功
- `npm test` — 成功
- `npm run typecheck` — 成功

### 未検証

上記は JavaScript 側のチェックのみで、ネイティブ側は未検証。

- Android SDK を用いた Kotlin のコンパイル確認（作業環境に Android SDK が無いため未実施）。
  最初の検証は canary のネイティブビルドになる。
- Android 実機での動作確認（音楽再生中にアナウンスで他アプリの音量が下がり、
  読み上げ終了後に戻るか）。

## 2026-08-26 — Expo SDK 57 系の依存を推奨バージョンへ更新

対象バージョン: v10.13.1 / PR [#6720](https://github.com/TrainLCD/MobileApp/pull/6720)

### 内容

- `npx expo install --fix` により Expo SDK 57 系 16 パッケージを推奨バージョンへ更新
  （`expo` 57.0.12 → 57.0.16、`expo-location` 57.0.9 → 57.0.13、
  `expo-notifications` 57.0.10 → 57.0.14 ほか）。
- `expo-task-manager` が 57.0.9 → 57.0.13 に上がり `patch-package` のパッチが競合したため、
  57.0.13 上でパッチを再生成（`patches/expo-task-manager+57.0.13.patch`）。
  あわせてパッチの適用範囲を **API 31+ の 1 分岐のみ** に縮小した。
- **API 28–30 分岐は上流 57.0.13 の実装に戻した**（`setImportantWhileForeground(true)` +
  `setOverrideDeadline(DEFAULT_OVERRIDE_DEADLINE)`）。旧パッチがこの分岐を置き換えていたのは、
  57.0.9 では `setImportantWhileForeground(true)` が単独で置かれており、一部 OEM の
  `JobInfo.Builder` バリデータが制約なしと判定して `IllegalArgumentException` を投げたため。
  57.0.13 は上流が late constraint である `setOverrideDeadline` を追加したことでこの原因が
  解消しており、パッチを維持する理由がなくなった。上流に戻したことで、前面実行時の
  優先度ヒントと Doze 緩和の効果が復活する。
- **API 31+ 分岐のパッチは維持**（`setExpedited(true)` → `setMinimumLatency(0)` +
  `setOverrideDeadline(DEFAULT_OVERRIDE_DEADLINE)`）。上流は未修正で、Android 14+/16 での
  `JobInfo.Builder.build()` クラッシュ要因が残っているため。この分岐の挙動は従来の
  出荷状態と同一で、この更新による変更はない。
- API 31+ 分岐のトレードオフ（従来からの継続であり、この更新で新たに生じたものではない）:
  expedited job を使わないため実行優先度が上流素の状態より低い。JS 側の
  `watchPositionAsync` バイパスは `NEEDS_JOBSCHEDULER_BYPASS`（`src/constants/native.ts`）で
  API 36+ に限定されているため、**API 31–35 ではこのバイパスによる補償が効かない**。
  当該レンジではフォアグラウンド位置情報サービスによるプロセス維持のみが緩和策で、
  Doze 下で JS 配信が遅延する可能性がある。パッチ内コメントにも同旨を明記した。

### 検証結果

```text
npx expo-doctor    → 20/20 checks passed. No issues detected!
npx expo install --check → Dependencies are up to date
npm ci             → patches/ 配下 5 件すべて適用
npm run lint       → Checked 668 files, 指摘なし
npm run typecheck  → エラーなし
npm test           → Test Suites: 236 passed / Tests: 2540 passed
```

### 未検証・申し送り

- **TODO（担当: @TinyKitten）: API 28–30 の実機／エミュレータ回帰確認。**
  この更新で `createJobInfo` の API 28–30 分岐が上流実装
  （`setImportantWhileForeground(true)` と `setOverrideDeadline` の併用）に戻り、
  旧パッチの `setMinimumLatency(0)` と `setOverrideDeadline` の併用から
  実挙動が変わる。自動テストを追加していない理由は、対象が `node_modules` 配下の
  Java コードで `patch-package` 適用後にのみ存在し、Jest からは到達できないため
  （Android の instrumentation テスト基盤はこのリポジトリに未整備）。上流が
  late constraint を設定済みなので「制約なし」例外の条件は成立せず、旧パッチが
  対処していたクラッシュは再発しない見込みだが、Android 9–11 実機での
  バックグラウンド位置情報の配信を一度確認したい。
- API 31+ 分岐は挙動を変更していないため、この更新に起因する回帰確認は不要。
  ただし expedited job を使わない現行方針を API 36+ 限定に絞り込むかどうかは、
  本番 Sentry での Android 12–15 の `IllegalArgumentException` 発生実績を確認したうえで
  別途判断する（本更新のスコープ外）。
- `expo install --fix` は最後に `expo-build-properties` を `app.config.ts` の
  `plugins` へ自動追記できず非ゼロ終了する。`app.config.ts` が dynamic config かつ
  元から当該 plugin を登録していない既存の状態に起因するため、この更新では対応していない。
