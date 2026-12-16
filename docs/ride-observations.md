# 乗車中の発着・案内表示の観測

カナリアでテレメトリを有効にすると、THQ の `interactionEvents` に `ride_observation` を送ります。IMU をオフにした通常案内にも対応します。`timestamp` は各操作または表示のコミット時に端末で取得した Unix ミリ秒です。同じセッション内の同時刻のイベントは `properties.sequence` で並べます。

| kind | 時刻と駅の意味 |
| --- | --- |
| actual_arrival / actual_departure | IMU の録画画面で実到着・実発車のボタンを押した時刻と対象の駅 ID です。 |
| cancel_actual | 取り消した実入力の識別子を targetLabelId に記録します。 |
| manual_correction | 手動補正が適用された時刻と、補正前後の駅 ID です。 |
| display | 乗車画面にコミットされた案内状態と駅です。連続観測中に対象駅で最初に CURRENT に変わった時刻が、初回の「ただいま」に相当します。reason=initial は画面・観測の開始時点の表示です。ARRIVING は「まもなく」です。英語などへの切替のみでは追加送信しません。 |
| display_end | アプリの非アクティブ化、画面の切替、走行中の設定を開くなどで表示の観測が途切れた時刻です。 |

IMU の録画画面で記録した実発着には `source=recorder_tap` が付きます。無操作の駅の実発着は不明です。手動補正やセンサーの STOP を代用すると早着・遅れの採点が変わります。

各イベントには選択した路線・行先・方面、列車種別の typeId・groupId、実機フラグ、オートモード・録画・IMU・磁気の設定が付きます。表示には案内中の路線と列車種別も付きます。値を取得できない項目は null です。測位の mocked は端末から取得できた値です。false や欠測だけで実乗を証明することはできません。

表示時刻は React が画面を更新した時刻です。アニメーション完了時刻や利用者が表示を読んだ時刻は計測しません。PiP の画面は集計対象外です。送信失敗時は同意が続いていれば同じ時刻・連番で一度再送します。応答だけを失った場合の重複はセッションと連番で除きます。通信断が続いた場合やアプリ終了時には届かないイベントがあります。観測開始前や欠測をまたぐ表示履歴は不明として扱います。

THQ の observer では次のクエリで、指定したセッションの観測を読み取れます。

```graphql
query RideObservations($session: String!, $from: DateTime!, $to: DateTime!) {
  interactionEvents(sessionId: $session, eventName: "ride_observation", from: $from, to: $to) {
    timestamp
    appVersion
    properties
  }
}
```

IMU 録画画面で実発着を記録した後は「直前の実入力を取り消す」でその到着または発車だけを採点対象から外せます。取消も同じセッションの観測として記録されます。THQ の `rideLabels(sessionId: ...)` は有効なラベルを返し、`includeDisabled: true` を指定すると取消済みおよび停車単位の除外も確認できます。Theia の復元操作は停車の除外だけを解除します。

録画の書き出しには元の実入力とセンサー試料が残ります。THQ に紐付く録画の再採点には `THQ_GRAPHQL_URL` と `THQ_OBSERVER_AUTH_TOKEN` を設定してください。接続情報のない旧形式のローカル録画は従来のラベルで評価します。

## 実到着の記録がない乗車を調べる

内部調査用の `scripts/diagnose-thq-ride.mjs` で、Canary の案内が進まなかった区間を探せます。THQ の閲覧用の環境変数 `THQ_GRAPHQL_URL` と `THQ_OBSERVER_AUTH_TOKEN` を設定します。出力には駅 ID や乗車時刻が含まれるため、リポジトリに保存しないでください。

### 時間帯からセッションを探す

開始時刻と終了時刻にタイムゾーンを付けます。開始時刻は検索範囲に含み、終了時刻は含みません。出力の時刻は UTC です。

```bash
FROM_ISO='2026-12-15T08:00:00+09:00'
TO_ISO='2026-12-15T09:00:00+09:00'
node scripts/diagnose-thq-ride.mjs --list "$FROM_ISO" "$TO_ISO"
```

`lineIds` で選択路線や案内中の路線を確認します。`corrections` には手動補正の時刻と補正前後の駅 ID が入ります。手動補正がなければ、`longestDisplay` で最も長く続いた案内とその時間（ミリ秒）を確認します。長い駅間でも同じ表示が続くため、長さだけで不具合とは判断できません。

セッション ID はアプリのプロセス内で共通です。複数の乗車を含む場合は調べたい時間帯に絞ります。一覧には `ride_observation` を取得できたセッションだけが出ます。波形だけが残っている場合は[収録の一覧](imu-shadow.md#canaryの乗車波形をthqから再生する)からも探せます。

### 補正前の案内と停車判定を照合する

一覧の `sessionId` を `SESSION_ID` に設定します。

```bash
node scripts/diagnose-thq-ride.mjs "$SESSION_ID" "$FROM_ISO" "$TO_ISO"
```

| 項目 | 確認する内容 |
| --- | --- |
| `corrections[].previousStationId` / `stationId` | アプリが保持していた現在駅と、利用者が指定した駅です。補正時刻から実到着時刻は求められません。 |
| `corrections[].lastDisplay` | 最後に観測した案内です。「次は」の駅と補正前の現在駅は異なる場合があります。`endedAt` 以降に何が見えていたかは不明です。 |
| `corrections[].lastLocations` | 補正より前の最後の測位送信です。`ageAtCorrectionMs` は OS の測位から補正までの時間です。測位時刻がない場合や補正より後なら null です。 |
| `corrections[].lastDecisions` | 補正より前の最後の IMU 判定です。対象駅と保留理由を確認できます。 |
| `heldWithoutObservedApplication` | 指定範囲で到着を保留し、同じ停車 ID で到着を適用した記録がないものです。通常測位での到着や通信断もあり得るため、見逃しの件数には使えません。 |
| `displayIntervals` / `discontinuities` | 表示から次の表示変更または観測終了までの時間と、観測の連番が途切れた箇所です。経路変更や欠測をまたいだ時間は集計しません。 |
| `timeline` | 案内や操作は `ride`、測位送信は `location`、当時の IMU 判定は `imu` です。測位の緯度・経度は取得しません。 |

補正前の集計では、観測開始前や前回の補正以前の履歴を引き継ぎません。補正と同じミリ秒の測位や IMU 判定は前後を区別できないため、時系列だけに残します。直前の同じミリ秒に複数の判定があればすべて残します。再送で重複した観測はセッション ID と連番でまとめます。

### 停車判定器の修正を試す

[乗車波形の再生手順](imu-shadow.md#canaryの乗車波形をthqから再生する)で停車判定器をコンパイルして、同じ時間帯を指定します。収録開始前から終了後までを含めてください。

```bash
node scripts/diagnose-thq-ride.mjs "$SESSION_ID" "$FROM_ISO" "$TO_ISO" \
  --replay "$out/src/lib/imuStopTrial.js"
```

`timeline` の `replay` で、波形を再生したときの走行・停車候補を当時の案内と照合できます。補正や実発着の時刻は判定器に入力しません。`captures` で波形の欠落や収録終了の有無を確認できます。再生を指定しなければ null、波形を取得できなければ空配列です。駅案内全体の再現や実到着との誤差の採点は行いません。
