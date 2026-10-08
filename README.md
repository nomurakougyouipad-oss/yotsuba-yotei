# よつば週間予定

よつば建設工業の週間予定アプリです。ビルドはありません。HTMLをそのまま置いています。

## 画面

| ファイル | 用途 | 誰が使うか |
|---|---|---|
| `yotei.html` | 予定を見る(じぶん / 予定表) | 全員。LINEでURLを配ります |
| `hensyu.html` | 予定を組む(予定を組む / チェック / 配信 / メンバー) | 事務所 |
| `shukei.html` | 人工の集計(工事別 × 日) | 事務所・PC |
| `common.js` | 共通の処理。3つの画面から読みます | — |
| `sw.js` | プッシュ通知を表示し、「変更のお知らせ」の中身を端末に控える service worker(画面の保存はしません。Firebase の部品は読みません) | — |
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
  notify/fails/{自動の番号}  通知をオンにできなかった記録 { name, code, kind, detail, perm, platform, home, ua, at }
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
- 通知を押して開くと、変わった日の週の「じぶん」が開き、いちばん上に「変更のお知らせ」(全部の日を、工事名を切らずに)が出て、変わった日のカードに「変更」の札が付きます。「閉じる」で消えます
- 「変更のお知らせ」の中身は、`sw.js` が通知を受け取ったときにその端末の Cache Storage(`yotei-notice`)に控え、確認用アプリが開いたとき・前に出たとき・通知が届いたときに読み直して出します。
  通知を押したときにアプリが閉じていても、裏で開いたままでも同じように出ます(押さずにアイコンから開いても出ます)
  - 押したとき:閉じていた → 中身つきの URL で開く / 裏で開いていた → 前に出して中身つきの URL で開き直す(開き直せない端末はメッセージで渡す)
  - 同じ日が何度も変わったときは、最初の行き先 → 最後の行き先にまとめます。結局もとどおり(A→B→A)の日と、過ぎた日は出しません
  - 控えは「閉じる」で消え、7日たつか20件をこえると古いものから捨てます。別の人に選び直したときも消えます
- 通知が届くたびに、アプリのアイコンに数字(未読の数)を1つ足します。確認用アプリを開く(前に出す)と0に戻ります。見ているあいだに届いた通知は数えたままにせず、すぐ0に戻します
  - `sw.js` が通知のたびに `setAppBadge` で付け、数は Cache Storage(`yotei-notice` の `badge.json`)に控えます。0に戻すのは `yotei.html` の `clearBadge`
  - iPhone はホーム画面のアプリ(iOS 16.4 以上)で付きます。Android は多くの機種で付きません(代わりに機種の通知の点が出ることがあります)。付けられない端末では何もせず、通知はいつもどおり出ます
- iPhone はホーム画面に追加したアイコンから開いたときだけ届きます(iOS 16.4 以上)
- LINE の中のブラウザ(iPhone・Android とも)では届きません。確認用アプリが見分けて、Safari / Chrome で開き直す案内を出します

### 通知をオンにできなかったとき

確認用アプリは、理由ごとに本人向けの説明を出し、その理由を `yotei/notify/fails` に1件ずつ残します。
編集アプリの「メンバー → 🔔 通知」で、**未許可の人の名前の下に、最後の理由が赤字で出ます**(マウスを乗せると、どの段階・エラー・機種が出ます)。

| code | 理由 | 本人に出す説明 |
|---|---|---|
| `line` | LINE の中で開いている | Chrome(iPhone は Safari)で開き直すリンク |
| `inapp` | ほかのアプリの中で開いている | ブラウザで開く |
| `ios-browser` | iPhone でホーム画面のアイコンから開いていない | ホーム画面に追加。古いアイコンなら置き直す |
| `ios-old` | iOS が 16.4 より前 | iOS を新しくする |
| `unsupported` | ブラウザが通知に対応していない | Chrome で開く |
| `blocked` / `deny` | 前に「許可しない」を選んだ / 今「許可しない」を押した | 端末・Chrome の設定で通知を許可する |
| `dismiss` | 許可の確認を閉じた | もう一度押して「許可」 |
| `offline` / `network` / `timeout` / `sdk-load` | 電波がない・弱い | 電波のよい所でもう一度(「電波」の説明が出るのはこれだけ) |
| `push-service` | スマホ・ブラウザの通知の仕組みが使えない | Chrome で開いてもう一度。だめなら事務所へ |
| `version` | 同じ住所のほかのアプリと、Firebase の部品の版がぶつかっている | 事務所へ(下の「部品の版」を直す) |
| `sw` / `token` / `save` / `error` | 通知の登録・保存の失敗、そのほか | 事務所へ(くわしい中身は detail に) |

- `kind` が `press` は「通知を許可する」を押して失敗したとき、`guide` はボタンを出せない状態(LINE の中 など)で開いていたとき(同じ端末・同じ理由は1回だけ)
- 記録は増えていくだけです。多くなったら、Firebase コンソールで `yotei/notify/fails` を丸ごと消してかまいません(予定には関係ありません)

### Firebase の部品の版(通知が Android だけ失敗するとき)

通知の部品は、端末の中に `firebase-messaging-database` という置き場を作ります。
この置き場は **同じ住所(github.io)のアプリどうしで共有** です(Android の Chrome。iPhone のホーム画面アプリはアプリごとに別なので、ぶつかりません)。
同じ住所の車両管理アプリ(`yotsuba-sharyo`)も通知を使っているので、どちらかだけが新しい版の Firebase を使うと置き場の版が上がり、古いままのほうが
`VersionError The requested version (1) is less than the existing version (2)` で通知を登録できなくなります(2026-10-07、福本さんの Android で起きた。車両管理アプリが 12.19.0、こちらが 9.23.0 だった)。

- 版を上げるときは、**車両管理アプリと同じ日に、同じ版** にします。片方だけ上げません。いまは両方とも 12.19.0
  - こちら:`yotei.html` の `<head>` の Firebase 2つと `MESSAGING_SDK`(3か所とも同じ版)
  - 車両管理アプリ:`firebase-config.js` の `FIREBASE_SDK_VERSION`(向こうの README にも同じ注意を書いてあります)
- Firebase 12.14 から置き場が「版2」になりました。12.13 までに戻すと、また同じことが起きます
- `hensyu.html` `shukei.html` は通知の部品を使わないので 9.23.0 のままで動きます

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
