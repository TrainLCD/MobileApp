# IMU と GPS の Rust 版を比較する

[#7790](https://github.com/TrainLCD/MobileApp/issues/7790) の第1段階として、
[#7789](https://github.com/TrainLCD/MobileApp/issues/7789) の走行推定と発車・停車判定を比較します。
第2段階の [#7791](https://github.com/TrainLCD/MobileApp/issues/7791) では、
GPS の測位処理、最寄り駅の選択、接近・到着の判定半径を比較します。
駅の確定、表示、通知には引き続き TypeScript 版の結果だけを使います。

## 端末を使わずに比較する

Node.js 26、npm 11 以降、Rust の stable ツールチェーンを使います。
リポジトリのルートで実行します。

```bash
cargo test --locked --manifest-path rust/imu/Cargo.toml
npm run test:imu-rust
npm run test:gps-rust
```

Rust のビルド時に、`assets/imu/stop-forest.json` と
`assets/imu/brake-release-forest.json` から決定木を生成します。
モデルを更新した場合は端末用のライブラリも再ビルドしてください。

`scripts/imu-rust.replay.ts` では通常走行、持ち替え、欠測、重複配信を再現します。
区間変更、バックグラウンドへの引き継ぎ後の空白、気圧の変動と安定も検証します。
各入力に対して、観測を返さない場合も含めて両実装の結果を照合します。

| 比較項目 | 許容する絶対誤差 |
| --- | --- |
| 発車・停車の順序、判定時刻、発車起点、状態、無効化の理由、候補と補助判定の有無 | 完全一致 |
| 距離と距離の標準偏差 | 0.000001 m |
| 速度 | 0.000001 m/s |
| 磁場強度の標準偏差 | 0.000001 µT |
| 停車確率 | 0.000000000001 |

手元に [IMU 記録](imu-shadow.md) がある場合は、次のように指定します。

```bash
IMU_RECORDING=/path/to/imu-shadow.json npm run test:imu-rust
```

`schemaVersion: 1` の IMU 記録には、気圧の全サンプルや案内側の発車時刻の変更履歴は含まれません。
この再生ではモーションと、各モーションの時刻までに計測した磁気を使います。
記録の区間が変わると距離推定を作り直します。
手動の発着ラベルや GPS の正解を判定器には渡しません。

`legs[].missingMotionSample` が `true` の区間には、`motion` に保存できなかった通知があります。
ファイルからの再生と端末での単独再生では、両実装に保存済みの入力だけを渡します。
通知が欠けた時刻や内容は復元できないため、その区間の再生結果から記録中の距離推定を検証することはできません。

[既存の検証データ](../research/imu/README.md) がある場合は、次の環境変数を個別に指定できます。

```bash
data="$HOME/Documents/TrainLCD-imu-data"
TRAINLCD_REPLAY_ROOT="$data" npm run test:imu-rust
IMU_VALIDATION_ROOT="$data" npm run test:imu-rust
```

- `TRAINLCD_REPLAY_ROOT` では既存の `imu-guidance.replay.tsx` も実行します。
  案内側が渡す区間情報と到着確定の順序を含めて照合し、従来の駅表示の検証も行います。
- `IMU_VALIDATION_ROOT` では `magnetic-stop`、`restart`、`stop-release`、
  `recovery`、`recovery-diagnostic` の各 `*-validation/input.json` を使います。

## GPS の比較範囲

`scripts/gps-rust.replay.tsx` では、アプリの測位処理とフックを実行します。
開発版でネイティブモジュールに渡す入力を順に Rust の CLI に送り、各回の出力を照合します。
同じ GPX を iOS と Android の両方の処理で再生します。
山手線と東北新幹線では報告精度を 30 m に設定します。
F ライナーでは各点に記録した精度を使い、測位が途切れた区間は補間せずに再生します。
合成データでは重複と遅延、時計の巻き戻り、地下からの復帰を検証します。
鉄道とバスの同距離の候補、直通運転の接続駅、通過駅、環状線で駅配列の端をまたぐ場合も確認します。

| 比較項目 | 許容する絶対誤差 |
| --- | --- |
| 受理・棄却の理由、精度履歴、精度外れ値と平滑化の省略の有無 | 完全一致 |
| 駅 ID、元の駅配列での位置、接近・到着の判定半径 | 完全一致 |
| 受理した緯度と経度 | それぞれ 0.0000000001 度 |

`src/lib/gpsRust.ts` の `GpsEvent` は IMU と同じ CLI とネイティブモジュールで扱います。
`kind` は `gps` です。次の処理を `op` で指定します。

| 入力 | 処理 |
| --- | --- |
| `probe` | 補完測位が新しいかどうかを調べます。処理済み時刻は更新しません。 |
| `fix` | 測位時刻と受信時の時計を照合し、精度と速度を判定して位置を平滑化します。 |
| `route` | 選択済みの駅一覧を置き換えます。座標のない駅も元の位置に残します。 |
| `nearest` | Rust で最後に受理した位置から最寄り駅を選びます。表示位置を直接変更した場合は、指定の座標を今回の探索だけに使います。 |
| `threshold` | 現在駅と次駅の座標から判定半径を求めます。距離が 0 の場合や計算できない場合は上限値を使います。 |
| `effective` | 報告精度による補正と、IMU の対象駅へ向かう速度による到着圏の制限を適用します。 |
| `resetClock`、`resetFilter` | テストで処理済み時刻とフィルタを個別に初期化します。 |

継続測位と単発測位で処理済み時刻を共有します。単発測位では `maxAccuracy` を `null` にします。
継続測位では受信時の許容上限を使います。地下向け処理に入る基準はどちらも 1,500 m です。
ETA の上限を超えたかどうかは TypeScript で一度だけ判定し、`etaRejected` で渡します。
速度の失効による到着の再判定や IMU 到着後の駅の補正は TypeScript で続けます。

速度と最寄り駅の計算には球面距離を使い、駅間の判定半径には楕円体上の距離を使います。
どちらもメートル単位に丸めます。最短距離の座標が複数ある場合は、配列で最初の座標を選びます。
その座標に現在駅と次駅が重なる場合は現在駅を優先します。
配列外の駅を選んだときは `routeIndex` を `null` にします。
駅一覧を切り替えても測位の履歴は維持します。

## IMU の入力と状態の寿命

`src/lib/imuParity.ts` の `ImuEvent` と Rust の `Session` を共通の境界にします。
端末では Expo Modules から C ABI を呼び出します。Android では JNI を経由します。
CLI では標準入力に1行ずつ JSON を渡します。各行に対して結果を1行返します。

| 入力 | 処理 |
| --- | --- |
| `deviceMotion` | 各センサーの時刻を照合します。判定も距離の到着候補もない場合は `null` を返します。 |
| `leg` | 距離と ETA から距離推定を初期化します。停車判定の履歴は残します。 |
| `estimate`、`observe`、`invalidate` | モーションの積分、受信時刻での失効確認、明示的な無効化を行います。 |
| `resetTrial` | 基準・磁気併用・再発車確認・気圧補助の判定と履歴を初期化します。 |
| `field`、`motion` | 磁場強度とモーションを受信順に渡します。 |
| `moving` | 乗車途中から観測を始める際、案内側で確認した走行を反映します。 |
| `stopped` | 到着や現在駅の修正に合わせて再発車判定を同期します。直近24秒の観測は残します。 |
| `applied` | 到着を適用した際に判定履歴を同期します。保留した場合は観測時刻と適用時刻を区別します。 |
| `profile` | 乗車中の状態から独立して記録を一括再生します。 |

開発版での並行比較では従来のセンサー購読を共有します。
案内側では `readMotionSample` を通った入力について、Expo のイベントを JS からネイティブモジュールにも渡します。
Rust 側でセンサー間の時刻差と回転速度を計算します。
記録側では欠測も扱うため、変換後のモーションを比較します。
加速度の時刻は起動後の秒数からミリ秒に変換します。
重力を含む加速度との時刻差が500 msを超える場合は見送ります。
回転速度は同じ範囲を外れた場合に欠測として扱います。
案内側では回転速度を欠く入力を見送り、記録側では欠測を判定器に渡します。
受信時刻には別の単調時計を使います。距離も同時に推定する場合は
`deviceMotion` に受信時刻を `receivedAtMs` として渡します。
重複した入力や時刻がそろわない入力では、距離推定の受信時刻を更新しません。

`deviceMotion` と `motion` にはその時点の区間、発車起点、気圧の判定と直近の変動幅を添えます。
気圧補助が無効な場合は `pressure` を省略します。
有効でも観測窓がない場合は `series: null` とします。
気圧の観測系列が切り替わると系列番号を更新します。

距離推定と停車判定には別々のネイティブインスタンスを使います。
記録からバックグラウンドの案内へ引き継ぐ場合は、停車判定のインスタンスも引き継ぎます。
500 msを超える空白をまたいで距離を積分しません。
走行中の引き継ぎでは発車の確定を維持し、停車モデルの観測窓を作り直します。
通常の案内で停車判定を作り直した場合は、Rust 側も新しいインスタンスで開始します。

## 開発ビルドで並行比較する

端末向けバイナリは Git に含めません。通常の開発環境に Rust は不要です。
比較する端末向けに以下を実行してからアプリを再ビルドします。

### Android

`ANDROID_NDK_HOME` にインストール済みの NDK のディレクトリを指定します。

```bash
rustup target add aarch64-linux-android
bash scripts/build-imu-rust.sh android
npm run android
```

既定では arm64-v8a 用にビルドします。
他の ABI を含める場合は対応する Rust ターゲットを追加し、
`IMU_ANDROID_ABIS="arm64-v8a x86_64"` のように空白で区切って指定します。
共有ライブラリは Android の debug 用ディレクトリに配置します。

### iOS

Xcode のある Mac で以下を実行します。

```bash
rustup target add aarch64-apple-ios aarch64-apple-ios-sim x86_64-apple-ios
bash scripts/build-imu-rust.sh ios
(cd ios && pod install)
npm run ios
```

### 比較中の動作と切り戻し

Rust ライブラリを組み込んだ開発ビルドでは、通常案内と記録パネルで両実装を比較します。
差異があれば `[IMU] Rust mismatch` と最初に異なった項目を開発ログに出します。
差異や通信エラーが発生したインスタンスでは比較を止めます。
Rust の出力は案内のアトムに書き込みません。
ネイティブモジュールがない場合も従来の処理を続けます。
比較を無効にするには `EXPO_PUBLIC_IMU_ENGINE=typescript` で Metro を起動し直してアプリを再読み込みします。

`EXPO_PUBLIC_IMU_PROFILE=1` で起動した場合は、開発コンソールから
`globalThis.trainLCDImuStatus()` を呼び出して比較の進み具合を確認できます。
`sessions` は生成したインスタンス数です。`matches` は一致した入力の数です。
`mismatches` は不一致、`errors` は呼び出し失敗の累計です。
ライブラリがない場合や比較を無効にした場合は、案内を始めても `sessions` は増えません。

GPS の比較状況は同じ設定で `globalThis.trainLCDGpsStatus()` から確認できます。
`matches` には駅一覧の更新や判定半径の比較も含みます。
不一致の場合は `[GPS] Rust mismatch` と処理名、項目名を出力します。測位の比較では時刻も出力します。
座標はログに出しません。GPS の比較が止まっても IMU の比較は続けます。
`EXPO_PUBLIC_IMU_ENGINE=typescript` で両方の比較を無効にできます。

両実装で距離推定が同じ理由で無効になった場合も、`matches` に数えます。
距離推定を確認するときは、記録の `observations[].estimate` で `phase` と `reason` も確認してください。
例えば記録パネルで加速度の一部を欠く通知を受けると、`missing-motion` でその区間の距離推定を打ち切ります。
次の区間で距離推定を作り直します。発車・停車の判定は、その間も有効な入力で続けます。

## 端末で単独再生する

`EXPO_PUBLIC_IMU_PROFILE=1` で Metro を起動し、開発版で IMU 記録を終了します。
乗車案内を終了した後、同じ記録を保持している間に開発コンソールから各コマンドを別々に実行します。

```js
await globalThis.trainLCDImuProfile('typescript');
await globalThis.trainLCDImuProfile('rust');
```

Rust 版ではネイティブ側に記録をまとめて渡し、判定回数、状態遷移、距離推定の到着候補と処理時間を返します。
記録の駅 ID、GPS 観測、手動ラベルは渡しません。
両実装とも記録の順に待ち時間なしで再生します。

- `computeMs` は判定ループの経過時間です。
- `p95SampleMs` は1回のモーション処理にかかった時間の95パーセンタイルです。
- `totalMs` は入力の準備やネイティブとの受け渡しを含む経過時間です。

単独再生では OS のセンサー配信から通知までの遅延は測れません。
並行比較では TypeScript 版のために JS でもセンサー値を受け取ります。
本番の案内を切り替える前に、iOS と Android の実機で CPU 使用率、JS スレッドの負荷、
消費電力、判定遅延をそれぞれ記録します。
同じ端末と記録で比較し、実乗車では画面ロックと復帰を含めて案内の欠落や重複も確認します。

## Android 実機で合成データを比較する

アプリをインストールせず、USB 接続した arm64-v8a の Android 実機 1 台で実行できます。
API レベル 26 以上の端末で USB デバッグを許可してください。
端末の一時ディレクトリに実行用ライブラリ、合成入力、計測用コードを転送し、終了時に削除します。
実際の乗車記録は転送しません。

Android SDK、NDK、JDK のパスをそれぞれ `ANDROID_HOME`、`ANDROID_NDK_HOME`、
`JAVA_HOME` に設定し、`javac` を実行できるようにします。
プロジェクトの依存関係をインストールした後、次の手順で Gradle のキャッシュを準備します。

```bash
rustup target add aarch64-linux-android
(cd android && ./gradlew :trainlcd-imu:assembleDebug :trainlcd-imu:assembleRelease)
bash research/imu/android-profile/run.sh
```

再生テストと同じ [合成入力](../scripts/imu-profile-scenario.ts) を使います。
TypeScript 版は Hermes のバイトコードに変換し、Rust 版は Android 用の JNI ライブラリを呼び出します。
端末で実装ごとに 4 プロセスを順序を入れ替えて起動します。
各プロセスで 6 回ずつ再生し、初回を除いた各 20 回の中央値を出力します。
全 48 回で判定回数、状態遷移とその時刻、距離による到着候補の時刻を照合します。

### SC-54D での単独再生結果

Android API レベル 37、Hermes `260318099.0.4`、Rust の release ビルドで測定しました。
1,250 件のモーションに対して、両実装で 203 回の判定を返しました。
走行開始は 1,100 ms、停車は 111,000 ms、再発車は 121,000 ms で一致しました。
距離による到着候補は 42,600 ms の 1 回でした。

| 指標 | TypeScript | Rust |
| --- | ---: | ---: |
| 判定ループの経過時間 | 236.70 ms | 2.96 ms |
| 1 件の処理時間の 95 パーセンタイル | 1.305 ms | 0.015 ms |
| JSON の変換と受け渡しを含む経過時間 | 239.40 ms | 6.58 ms |
| プロセスの CPU 時間 | 238.18 ms | 6.54 ms |
| 1 コアに対する CPU 使用率 | 99.47% | 99.38% |
| 実行スレッドの CPU 時間 | 238.18 ms | 6.54 ms |

実行スレッドは TypeScript 版では Hermes で JS を実行し、Rust 版では JNI を呼び出します。
どちらも待ち時間なしで処理するため、処理中はほぼ 1 コアを使い切ります。
ファイルの読み込みとプロセスの起動は計測に含めません。
実際の乗車案内での JS スレッドの負荷、消費電力、センサー配信から案内までの遅延は別途計測します。
