# よつば週間予定

よつば建設工業の週間予定アプリです。ビルドはありません。HTMLをそのまま置いています。

## 画面

| ファイル | 用途 | 誰が使うか |
|---|---|---|
| `yotei.html` | 予定を見る(じぶん / 予定表) | 全員。LINEでURLを配ります |
| `hensyu.html` | 予定を組む(予定を組む / チェック / 配信 / メンバー) | 事務所 |
| `shukei.html` | 人工の集計(工事別 × 日) | 事務所・PC |
| `common.js` | 共通の処理。3つの画面から読みます | — |
| `sw.js` | プッシュ通知を表示する service worker(画面の保存はしません) | — |
| `yotei.webmanifest` `icons/` | 確認用アプリをホーム画面に追加したときの設定とアイコン | — |
| `functions/` | プッシュ通知を送る Cloud Functions | — |

## データ

Firebase Realtime Database(`yotsuba-yotei`)を使っています。

```
yotei/
  members/{id}   名簿      { id, name, kubun, shozoku, order, active }
  jobs/{id}      工事      { id, name, no, category, order, active }
  weeks/{月曜日}  予定      assign/{工事id}/{日付}/members/{名前}/{mark, ord}
                            休みの行は工事idの代わりに "REST"
  notify/on/{名前}          通知を届ける人(true)。編集アプリの メンバー → 🔔 通知
  notify/tokens/{トークン}   通知を許可した端末 { name, platform, updatedAt }
notifyWork/                 通知の作業用の控え(Functions だけが使う。画面からは読めません)
```

- 週は月曜はじまり。表示中の週だけを読みます
- 保存はセル単位の `update()`。週まるごとの `set()` はしません
- しるし(mark)は4文字までの自由な文字。`◎` だけは「そのマスの職長」で、名前が先頭に並びます
- 集計では、しるしにかかわらず 1人=1 として数えます(休みは数えません)

`rules.json` は Firebase のセキュリティルールの控えです。Firebaseコンソールに貼って使います。

## プッシュ通知

自分の予定が変わったとき(入った・外れた・別の工事へ移った・休みになった)だけ、本人のスマホに届けます。
車両管理アプリと同じ仕組み(Firebase Cloud Messaging + Cloud Functions + `sw.js`)です。

- 届く人 = 編集アプリの「メンバー → 🔔 通知」でオン かつ 本人が確認用アプリで「🔔 通知を許可する」を押した端末がある
- 対象は **今日〜10日後** の予定だけ。それより先は知らせません
- 組んでいる途中に何度も鳴らないよう、その人の最後の変更から5分待って、1通にまとめて送ります(5分ごとに見に行くので、届くのは5〜10分後)。A→B→A と戻したときは送りません
- 文面:タイトル「📅 予定が変わりました」、本文「10/8(木) ○○工事 → △△工事」。何日か重なったときは1日1行(iPhone は本文がおよそ4行までなので、長い工事名は「…」で切り、5日以上は3日ぶん+「ほか○日」)
- 通知を押して開くと、「じぶん」のいちばん上に「変更のお知らせ」(全部の日を、工事名を切らずに)が出て、変わった日のカードに「変更」の札が付きます。「閉じる」で消えます
- iPhone はホーム画面に追加したアイコンから開いたときだけ届きます(iOS 16.4 以上)

| 変えたいこと | 直す所 |
|---|---|
| 何日先まで知らせるか | `functions/index.js` の `NOTIFY_DAYS` と、`common.js` の `NOTIFY_DAYS`(説明文用)を同じ数に |
| 何分待ってまとめるか | `functions/index.js` の `WAIT_MIN` と、`common.js` の `NOTIFY_WAIT_MIN` |
| 通知の公開鍵 | `common.js` の `VAPID_KEY`(Firebase コンソール → プロジェクトの設定 → Cloud Messaging → ウェブプッシュ証明書) |

`functions/` を直したときは、GitHub に上げるだけでは変わりません。配信が要ります:

```
cd functions && npm install && node test.js && cd ..
firebase deploy --only functions
```

`firebase.json` にルールは入れていません(`firebase deploy` でルールが上書きされないように)。ルールは今までどおり `rules.json` をコンソールに貼ります。

動作確認で「今日」をずらしたいときは、`notifyWork/testToday` に日付(例 `"2027-03-01"`)を入れます。終わったら必ず消してください。

## 直したとき

1. ファイルを直す
2. GitHub Desktop で Commit → Push origin
3. 1〜2分で GitHub Pages に反映されます
