// 通知の動きを手元で確かめるテスト(本物の Firebase にはつながりません)
//   node test.js
// index.js をそのまま読み込み、Firebase の部品だけを手元のにせもの(メモリ上のデータベース)に差し替えて動かします。
// 名前・工事はすべて架空です。
'use strict';
const assert = require('assert');
const Module = require('module');

/* ---------- にせものの Realtime Database ---------- */
const clone = v => (v === undefined ? null : JSON.parse(JSON.stringify(v)));
let DATA = {};
const parts = p => p.split('/').filter(Boolean);
function getAt(p) { let o = DATA; for (const k of parts(p)) { if (o == null || typeof o !== 'object') return null; o = o[k]; } return o === undefined ? null : o; }
function setAt(p, v) {
  const ks = parts(p); const stack = [DATA]; let o = DATA;
  for (const k of ks.slice(0, -1)) { if (typeof o[k] !== 'object' || o[k] === null) o[k] = {}; o = o[k]; stack.push(o); }
  const last = ks[ks.length - 1];
  if (v === null || v === undefined) delete o[last]; else o[last] = clone(v);
  // 空になった親は消す(Realtime Database と同じ)
  for (let i = stack.length - 1; i > 0; i--) { if (Object.keys(stack[i]).length) break; delete stack[i - 1][ks[i - 1]]; }
}
const fakeDb = {
  ref: p => ({
    get: async () => ({ val: () => clone(getAt(p)) }),
    update: async obj => { for (const k of Object.keys(obj)) setAt(`${p}/${k}`, obj[k]); },
    remove: async () => setAt(p, null),
    transaction: async fn => { const v = fn(clone(getAt(p))); if (v !== undefined) setAt(p, v); },
  }),
};

/* ---------- にせものの送信 ---------- */
let SENT = [];
const fakeMessaging = {
  sendEachForMulticast: async m => {
    SENT.push(m);
    return {
      successCount: m.tokens.filter(t => !t.startsWith('dead')).length,
      responses: m.tokens.map(t => (t.startsWith('dead')
        ? { success: false, error: { code: 'messaging/registration-token-not-registered' } } : { success: true })),
    };
  },
};

/* ---------- Firebase の部品を差し替えて index.js を読む ---------- */
const quiet = { info: () => {}, warn: () => {} };
const fakes = {
  'firebase-functions/v2/database': { onValueWritten: (opts, run) => ({ opts, run }) },
  'firebase-functions/v2/scheduler': { onSchedule: (opts, run) => ({ opts, run }) },
  'firebase-functions/v2': { setGlobalOptions: () => {}, logger: quiet },
  'firebase-admin/app': { initializeApp: () => {} },
  'firebase-admin/database': { getDatabase: () => fakeDb },
  'firebase-admin/messaging': { getMessaging: () => fakeMessaging },
};
const load0 = Module._load;
Module._load = function (req, ...rest) { return fakes[req] || load0.call(this, req, ...rest); };
const fn = require('./index.js');
const L = require('./lib.js');

/* ---------- 時計 ---------- */
let NOW = Date.UTC(2027, 2, 1, 0, 0); // 2027-03-01 09:00 JST
const realNow = Date.now;
Date.now = () => NOW;
const minutes = n => { NOW += n * 60000; };

/* ---------- 画面からの保存のまね(マスを書いて、見張り役を呼ぶ) ---------- */
async function saveCell(date, job, names) {
  const week = L.mondayOf(date);
  const path = `yotei/weeks/${week}/assign/${job}/${date}`;
  const before = clone(getAt(path));
  const after = names.length ? { members: Object.fromEntries(names.map((n, i) => [n, { mark: '', ord: i }])) } : null;
  setAt(path, after);
  await fn.scheduleCellWritten.run({ params: { week, jobId: job, date }, data: { before: { val: () => before }, after: { val: () => clone(after) } } });
}
const tick = async () => { SENT = []; await fn.sendScheduleChanges.run(); return SENT; };
const bodies = sent => sent.map(m => `${m.data.title}|${m.data.body}`);

(async () => {
  // 架空のデータ。今日は 2027-03-01(月)とします
  DATA = {
    notifyWork: { testToday: '2027-03-01' },
    yotei: {
      jobs: { J1: { name: 'A工事' }, J2: { name: 'B工事' }, J3: { name: 'B工事' } }, // J2 と J3 は同じ名前
      notify: {
        on: { 太郎: true, 花子: true, 三郎: true },
        tokens: { tok1: { name: '太郎', updatedAt: 1 }, tok2: { name: '花子', updatedAt: 1 }, dead1: { name: '三郎', updatedAt: 1 } },
      },
    },
  };
  await saveCell('2027-03-03', 'J1', ['太郎', '花子', '次郎']);
  await saveCell('2027-03-04', 'J1', ['太郎']);
  DATA.notifyWork.dirty = {}; // ここまでは前からある予定(印は消しておく)

  // 1回目:11日ぶんの行き先を控えるだけ。誰にも送らない
  assert.deepStrictEqual(await tick(), []);
  assert.strictEqual(Object.keys(getAt('notifyWork/ready')).length, 11);
  assert.strictEqual(getAt('notifyWork/base/2027-03-03/太郎'), 'J1');

  // 2. 太郎を A→B に移す。5分たつまでは送らない
  await saveCell('2027-03-03', 'J1', ['花子', '次郎']);
  await saveCell('2027-03-03', 'J2', ['太郎']);
  assert.ok(getAt('notifyWork/dirty/太郎'));
  minutes(3); assert.deepStrictEqual(await tick(), []);
  minutes(3);
  let s = await tick();
  assert.deepStrictEqual(bodies(s), ['📅 予定が変わりました|3/3(水) A工事 → B工事']);
  assert.deepStrictEqual(s[0].tokens, ['tok1']);
  assert.strictEqual(s[0].data.url, './yotei.html?week=2027-03-01');
  assert.deepStrictEqual(JSON.parse(s[0].data.chg), [['2027-03-03', 'J1', 'J2']]); // 開いた画面の「変更のお知らせ」用
  assert.strictEqual(getAt('notifyWork/dirty/太郎'), null);
  assert.strictEqual(getAt('notifyWork/base/2027-03-03/太郎'), 'J2');

  // 3. 途中でもう一度変えると、待ち直す(組んでいる途中に何度も鳴らない)
  await saveCell('2027-03-04', 'J1', []);
  minutes(4);
  await saveCell('2027-03-05', 'REST', ['太郎']);
  minutes(3); assert.deepStrictEqual(await tick(), []); // 最後の変更から3分
  minutes(3);
  assert.deepStrictEqual(bodies(await tick()),
    ['📅 予定が変わりました(2日分)|3/4(木) A工事 → 未定\n3/5(金) 未定 → 休み']);

  // 4. A→B→A と戻したときは送らない
  await saveCell('2027-03-03', 'J2', []);
  await saveCell('2027-03-03', 'J1', ['花子', '次郎', '太郎']);
  await saveCell('2027-03-03', 'J1', ['花子', '次郎']);
  await saveCell('2027-03-03', 'J2', ['太郎']);
  minutes(6); assert.deepStrictEqual(await tick(), []);

  // 5. しるし・並び順だけの変更は数えない
  const p = 'yotei/weeks/2027-03-01/assign/J1/2027-03-03';
  const before = clone(getAt(p)); const after = clone(before); after.members['花子'].mark = '◎';
  setAt(p, after);
  await fn.scheduleCellWritten.run({ params: { week: '2027-03-01', jobId: 'J1', date: '2027-03-03' }, data: { before: { val: () => before }, after: { val: () => after } } });
  assert.strictEqual(getAt('notifyWork/dirty'), null);

  // 6. 11日目より先(3/12〜)と、過ぎた日は知らせない
  await saveCell('2027-03-12', 'J1', ['太郎']);
  await saveCell('2027-02-26', 'J1', ['太郎']);
  assert.strictEqual(getAt('notifyWork/dirty'), null);
  await saveCell('2027-03-11', 'J1', ['太郎']); // 10日後はぎりぎり対象
  minutes(6);
  assert.deepStrictEqual(bodies(await tick()), ['📅 予定が変わりました|3/11(木) 未定 → A工事']);

  // 7. オンでない人には送らない(控えは進めるので、あとでオンにしても古い変更は届かない)
  await saveCell('2027-03-03', 'J1', ['花子']); // 次郎が外れる(次郎はオンでない)
  minutes(6); assert.deepStrictEqual(bodies(await tick()), []);
  assert.strictEqual(getAt('notifyWork/base/2027-03-03/次郎'), null);

  // 8. 同じ名前の工事どうしの入れ替えは、文面が同じなので送らない
  await saveCell('2027-03-03', 'J2', []);
  await saveCell('2027-03-03', 'J3', ['太郎']);
  minutes(6); assert.deepStrictEqual(await tick(), []);

  // 9. 無効になった端末は消す
  await saveCell('2027-03-08', 'J1', ['三郎']);
  minutes(6);
  s = await tick();
  assert.deepStrictEqual(s[0].tokens, ['dead1']);
  assert.strictEqual(getAt('yotei/notify/tokens/dead1'), null);

  // 10. 週の月曜でないノードにあるマス(画面に出ない)は見ない
  setAt('yotei/weeks/2027-03-08/assign/J1/2027-03-03', { members: { 太郎: { mark: '' } } });
  await fn.scheduleCellWritten.run({ params: { week: '2027-03-08', jobId: 'J1', date: '2027-03-03' }, data: { before: { val: () => null }, after: { val: () => ({ members: { 太郎: {} } }) } } });
  assert.strictEqual(getAt('notifyWork/dirty'), null);

  // 11. 日が変わると、過ぎた日の控えを片づけ、新しく入った日は知らせずに控える
  DATA.notifyWork.testToday = '2027-03-02';
  await saveCell('2027-03-12', 'J1', ['太郎', '花子']); // 3/12 は 3/2 から10日後なので、今日から対象に入る日
  minutes(6);
  s = await tick();
  assert.strictEqual(getAt('notifyWork/ready/2027-03-01'), null);
  assert.strictEqual(getAt('notifyWork/base/2027-03-01'), null);
  assert.strictEqual(getAt('notifyWork/ready/2027-03-12'), true);
  assert.deepStrictEqual(bodies(s), []); // 3/12 は今回はじめて控えるので知らせない

  // 12. 送るより前に次の変更が来ていたら(印の時刻が新しくなっていたら)、印を残して次の回に回す
  await saveCell('2027-03-04', 'J1', ['太郎']);
  minutes(6);
  const t0 = fakeDb.ref;
  let bumped = false;
  fakeDb.ref = p2 => {
    const r = t0(p2);
    if (p2 === 'notifyWork' && !bumped) {
      return { ...r, update: async o => { await r.update(o); bumped = true; setAt('notifyWork/dirty/太郎', NOW + 1); } };
    }
    return r;
  };
  s = await tick();
  fakeDb.ref = t0;
  assert.deepStrictEqual(bodies(s), ['📅 予定が変わりました|3/4(木) 未定 → A工事']);
  assert.strictEqual(getAt('notifyWork/dirty/太郎'), NOW + 1);

  // 13. 文面は短く:長い工事名は切る。5日以上は3日ぶん + 「ほか○日」。通知の中身は 4KB に収まる
  const longName = 'トレロン回収 ANタンク ステッカー設置工事のための足場の組立と解体および片付け'; // 39文字
  const jobs13 = { JL: { name: longName }, J1: { name: 'A工事' } };
  const one = L.buildMessage([{ date: '2027-03-03', from: '', to: 'JL' }], jobs13);
  assert.strictEqual(one.body, '3/3(水) 未定 → トレロン回収 ANタンク ステッカー設…');
  const days = L.windowDates('2027-03-01', 10).map(d => ({ date: d, from: 'JL', to: 'J1|REST' }));
  const many = L.buildMessage(days, jobs13);
  assert.strictEqual(many.title, '📅 予定が変わりました(11日分)');
  assert.deepStrictEqual(many.body.split('\n'), [
    '3/1(月) トレロン回収 AN… → A工事・休み', '3/2(火) トレロン回収 AN… → A工事・休み', '3/3(水) トレロン回収 AN… → A工事・休み',
    'ほか8日(開いて確認してください)']);
  const four = L.buildMessage(days.slice(0, 4), jobs13);
  assert.strictEqual(four.body.split('\n').length, 4); // 4日までは全部並べる
  // 工事 id は push() の20文字。11日ぶん・どの日も2つの工事に入っていても、FCM の上限 4096 バイトより十分小さい
  const id20 = 'x'.repeat(20);
  const big = L.windowDates('2027-03-01', 10).map(d => ({ date: d, from: `${id20}|${id20}`, to: `${id20}|REST` }));
  const data = { title: many.title, body: many.body, tag: 'yotei_1791264366183', url: './yotei.html?week=2027-03-01', chg: L.changePayload(big) };
  assert.ok(Buffer.byteLength(JSON.stringify(data)) < 2000, Buffer.byteLength(JSON.stringify(data)));

  // 予定のデータ(weeks)には、Functions は何も書いていない
  Date.now = realNow;
  console.log('ok: すべてのテストに通りました');
})().catch(e => { Date.now = realNow; console.error(e); process.exit(1); });
