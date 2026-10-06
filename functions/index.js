// よつば週間予定(yotsuba-yotei)プッシュ通知
// 自分の予定が変わったとき(入った・外れた・別の工事へ移った・休みになった)だけ、本人に届けます。
//   1. scheduleCellWritten … マス(工事×日)が保存されたら、出入りした人と時刻を控える(今日〜NOTIFY_DAYS日後の日だけ)
//   2. sendScheduleChanges … 5分ごと。最後の変更から WAIT_MIN 分たった人だけ、前に知らせた行き先と今の行き先を
//                            日ごとに比べて、違っていれば1通にまとめて送る(A→B→A と戻したときは送らない)
//
// 届く人 = 編集アプリの「メンバー → 🔔 通知」でオン(yotei/notify/on)かつ 通知を許可した端末がある(yotei/notify/tokens)
// 予定のデータ(yotei/weeks)は読むだけで、書きこみません。
//
// 作業用の控えは notifyWork/ に置きます。ルール(rules.json)でルートが閉じているので、画面からは読み書きできません
//   notifyWork/dirty/{名前}        最後にその人の予定が変わった時刻(ミリ秒)
//   notifyWork/ready/{日付}        その日の「前の行き先」を控えたか(対象の日に入った日に、知らせずに控えます)
//   notifyWork/base/{日付}/{名前}  前に知らせた(控えた)行き先 '工事id|工事id'(休みは REST)
//   notifyWork/testToday          動作確認のときだけ置く「今日」(例 "2027-03-01")。ふだんは無い
const { onValueWritten } = require('firebase-functions/v2/database');
const { onSchedule } = require('firebase-functions/v2/scheduler');
const { setGlobalOptions, logger } = require('firebase-functions/v2');
const { initializeApp } = require('firebase-admin/app');
const { getDatabase } = require('firebase-admin/database');
const { getMessaging } = require('firebase-admin/messaging');
const L = require('./lib');

/* ■ 設定 ----------------------------------------------------------------- */
// 今日〜何日後までの予定を知らせるか。それより先は何度も組み直すので知らせません。
// 変えたら common.js の NOTIFY_DAYS(画面の説明文)も同じ数にしてください
const NOTIFY_DAYS = 10;
// 最後の変更から何分待ってまとめて送るか(事務所が組んでいる途中に何度も鳴らないように)。
// 5分ごとに見に行くので、実際に届くのは最後の変更の WAIT_MIN〜WAIT_MIN+5 分後です
const WAIT_MIN = 5;
/* ------------------------------------------------------------------------ */

const TZ = 'Asia/Tokyo';
const DB_URL = 'https://yotsuba-yotei-default-rtdb.asia-southeast1.firebasedatabase.app';
const DB_INSTANCE = 'yotsuba-yotei-default-rtdb';
initializeApp({ databaseURL: DB_URL });
const db = getDatabase();
// データベースと同じ場所(シンガポール)。場所が違うとデータベースの見張りを配信できません
setGlobalOptions({ region: 'asia-southeast1', maxInstances: 2 });

const WORK = 'notifyWork';
const NOTIFY = 'yotei/notify';

/** 今日(日本時間)。notifyWork/testToday があれば、その日を今日として扱います(動作確認用) */
async function todayKey() {
  const t = (await db.ref(`${WORK}/testToday`).get()).val();
  if (L.isDateKey(t)) { logger.warn(`動作確認中:${t} を今日として扱っています`); return t; }
  return L.ymdJst(new Date());
}

/* ---------- 1. マスが保存されたら、出入りした人を控える ---------- */
exports.scheduleCellWritten = onValueWritten(
  // 前週コピーなどでまとめて保存されると、マスの数だけ一度に呼ばれるので少し多めに
  { ref: '/yotei/weeks/{week}/assign/{jobId}/{date}', instance: DB_INSTANCE, maxInstances: 10 },
  async e => {
    const { week, date } = e.params;
    // 画面に出るのは「その日の週(月曜)」のノードだけ。ほかの場所にあるマスは見ません
    if (!L.isDateKey(date) || L.mondayOf(date) !== week) return;
    const names = L.changedNames(e.data.before.val(), e.data.after.val());
    if (!names.length) return; // しるし・並び順だけの変更
    const today = await todayKey();
    if (date < today || date > L.addDays(today, NOTIFY_DAYS)) return; // 過ぎた日・先の日は知らせない
    const now = Date.now(), up = {};
    names.forEach(n => { up[n] = now; });
    await db.ref(`${WORK}/dirty`).update(up);
  });

/* ---------- 2. 5分ごと:落ち着いた人の変更をまとめて送る ---------- */
exports.sendScheduleChanges = onSchedule(
  { schedule: 'every 5 minutes', timeZone: TZ, maxInstances: 1, retryCount: 0, timeoutSeconds: 120 },
  async () => {
    const today = await todayKey();
    const dates = L.windowDates(today, NOTIFY_DAYS);
    const [dirtyS, readyS] = await Promise.all([db.ref(`${WORK}/dirty`).get(), db.ref(`${WORK}/ready`).get()]);
    const dirty = dirtyS.val() || {}, ready = readyS.val() || {};
    const now = Date.now();
    // due = 最後の変更から WAIT_MIN 分たった人 / fresh = 新しく対象に入った日 / stale = 対象から外れた日
    const { due, fresh, stale } = L.pickWork({ dates, dirty, ready, now, waitMs: WAIT_MIN * 60000 });
    if (!due.length && !fresh.length && !stale.length) return; // ふだんはここで終わり(読むのは小さな2か所だけ)

    // 対象の日の予定(2〜3週ぶん)を読んで、人ごとの行き先にする
    const mondays = [...new Set(dates.map(L.mondayOf))];
    const [assigns, baseS] = await Promise.all([
      Promise.all(mondays.map(m => db.ref(`yotei/weeks/${m}/assign`).get())),
      due.length ? db.ref(`${WORK}/base`).get() : null,
    ]);
    const weeks = {};
    mondays.forEach((m, i) => { weeks[m] = { assign: assigns[i].val() || {} }; });
    const cur = L.dayStates(weeks, dates);
    const base = (baseS && baseS.val()) || {};
    // 新しく対象に入った日は今の行き先を控えるだけ。落ち着いた人は、前に知らせた行き先と比べる
    const { up, found } = L.planUpdates({ dates, ready, due, fresh, stale, base, cur });
    // 先に「知らせた」と控えてから送ります(送るのに失敗しても、同じ通知を2回は送らない)
    await db.ref(WORK).update(up);
    // 控えた人の印を消す。読んだあとにまた変わっていたら(時刻が新しくなっていたら)残して、次の回に回します
    await Promise.all(due.map(n => db.ref(`${WORK}/dirty/${n}`).transaction(v => (v === dirty[n] ? null : v))));
    if (!found.length) return;

    const [onS, tokensS, jobsS] = await Promise.all([
      db.ref(`${NOTIFY}/on`).get(), db.ref(`${NOTIFY}/tokens`).get(), db.ref('yotei/jobs').get(),
    ]);
    const on = onS.val() || {}, jobs = jobsS.val() || {};
    const byName = new Map();
    Object.entries(tokensS.val() || {}).forEach(([token, v]) => {
      const n = v && v.name; if (!n) return;
      if (!byName.has(n)) byName.set(n, []);
      byName.get(n).push(token);
    });
    for (const { name, changes } of found) {
      if (!on[name] || !byName.has(name)) continue; // オンでない人・許可した端末がない人には送らない
      const shown = L.visibleChanges(changes, jobs);
      if (!shown.length) continue;
      const msg = L.buildMessage(shown, jobs);
      // 押したら、変わった日の週の「じぶん」を開き、上に「変更のお知らせ」を出す(chg)
      await send(byName.get(name), {
        ...msg, tag: `yotei_${now}`, url: `./yotei.html?week=${L.mondayOf(shown[0].date)}`, chg: L.changePayload(shown),
      }, name);
    }
  });

/* ---------- 送る(車両管理アプリと同じ形) ---------- */
// 無効になった端末(アプリを消した・許可を取り消した など)
const DEAD = new Set(['messaging/registration-token-not-registered', 'messaging/invalid-registration-token']);

async function send(tokens, { title, body, tag, url, chg }, name) {
  // data だけで送り、表示は sw.js が行う(iPhone でも同じ動きにするため)
  const res = await getMessaging().sendEachForMulticast({
    tokens,
    data: { title, body, tag, url, chg },
    webpush: { headers: { Urgency: 'high', TTL: String(24 * 3600) } },
  });
  const dead = [];
  res.responses.forEach((r, j) => {
    if (r.success) return;
    if (DEAD.has(r.error && r.error.code)) dead.push(tokens[j]);
    else logger.warn('送れませんでした', r.error && r.error.code, r.error && r.error.message);
  });
  await Promise.all(dead.map(t => db.ref(`${NOTIFY}/tokens/${t}`).remove().catch(() => {})));
  logger.info(`通知「${title}」${name}さんへ ${res.successCount}件送信、無効な端末 ${dead.length}件を削除`);
}
