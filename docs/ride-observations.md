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
