# よつば週間予定

よつば建設工業の週間予定アプリです。ビルドはありません。HTMLをそのまま置いています。

## 画面

| ファイル | 用途 | 誰が使うか |
|---|---|---|
| `yotei.html` | 予定を見る(じぶん / 予定表) | 全員。LINEでURLを配ります |
| `hensyu.html` | 予定を組む(予定を組む / チェック / 配信 / メンバー) | 事務所 |
| `shukei.html` | 人工の集計(工事別 × 日) | 事務所・PC |
| `common.js` | 共通の処理。3つの画面から読みます | — |

## データ

Firebase Realtime Database(`yotsuba-yotei`)を使っています。

```
yotei/
  members/{id}   名簿      { id, name, kubun, shozoku, order, active }
  jobs/{id}      工事      { id, name, no, category, order, active }
  weeks/{月曜日}  予定      assign/{工事id}/{日付}/members/{名前}/{mark, ord}
                            休みの行は工事idの代わりに "REST"
```

- 週は月曜はじまり。表示中の週だけを読みます
- 保存はセル単位の `update()`。週まるごとの `set()` はしません
- しるし(mark)は4文字までの自由な文字。`◎` だけは「そのマスの職長」で、名前が先頭に並びます
- 集計では、しるしにかかわらず 1人=1 として数えます(休みは数えません)

`rules.json` は Firebase のセキュリティルールの控えです。Firebaseコンソールに貼って使います。

## 直したとき

1. ファイルを直す
2. GitHub Desktop で Commit → Push origin
3. 1〜2分で GitHub Pages に反映されます
