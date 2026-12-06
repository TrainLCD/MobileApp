# IMU と磁気併用の設定を確認する

THQ の observer 権限で、位置履歴と同じセッション ID を指定します。停車判定が一度も発生しなかったセッションも照会できます。

```graphql
query Settings($sessionId: String!) {
  interactionEvents(sessionId: $sessionId, eventName: "imu_settings_observed") {
    sessionId
    timestamp
    properties
  }
}
```

`timestamp` は端末が設定を観測した Unix 時刻（ミリ秒）です。
`imuEnabled` と `magneticPreference` は保存設定です。
`magneticEnabled` は両方が有効な場合だけ true になります。

同意後の最初の観測と再同意時には `reason: "initial"`、同意中の変更には
`reason: "change"` が入ります。同意撤回中の設定変更は遡って送信しません。
各点はその時刻の観測を表します。点の間や最初の点より前の状態は不明です。
旧版や送信失敗などで観測点がない場合も不明として扱います。

到着順が前後した場合は、同一セッション内で `sequence` の昇順に並べます。
同じセッション ID と連番の重複は一つの観測点として扱います。
セッションをまたいで設定値を引き継ぎません。
