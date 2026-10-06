// よつば週間予定 プッシュ通知の「比べる・文面を作る」部分
// Firebase を使わない計算だけをここに置いています(手元で試しやすくするため)。
// 呼び出すのは index.js です。
'use strict';

const REST_KEY = 'REST'; // 「休み」行の工事キー(common.js と同じ)
const DOW = ['月', '火', '水', '木', '金', '土', '日'];

/* ---------- 日付(日本時間) ---------- */
const ymdJst = d => new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Tokyo' }).format(d); // '2026-10-06'
const isDateKey = s => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s);
const utc = s => { const [y, m, d] = s.split('-').map(Number); return Date.UTC(y, m - 1, d); };
const addDays = (s, n) => new Date(utc(s) + n * 86400000).toISOString().slice(0, 10);
const dowIndex = s => (new Date(utc(s)).getUTCDay() + 6) % 7; // 月=0 … 日=6
/** その日の週の月曜(予定は週の月曜ごとに持っています) */
const mondayOf = s => addDays(s, -dowIndex(s));
/** '2026-10-08' → '10/8(木)' */
const dayLabel = s => { const t = new Date(utc(s)); return `${t.getUTCMonth() + 1}/${t.getUTCDate()}(${DOW[dowIndex(s)]})`; };
/** 通知の対象にする日。今日〜days日後(days=10 なら11日ぶん) */
const windowDates = (today, days) => Array.from({ length: days + 1 }, (_, i) => addDays(today, i));

/* ---------- マスの出入り ---------- */
/**
 * マス(工事×日)の保存の前後で、入った人・外れた人の名前。
 * しるしや並び順だけの変更は、予定の変更ではないので数えません。
 */
function changedNames(before, after) {
  const a = Object.keys((before && before.members) || {});
  const b = Object.keys((after && after.members) || {});
  const sa = new Set(a), sb = new Set(b);
  return [...a.filter(n => !sb.has(n)), ...b.filter(n => !sa.has(n))];
}

/* ---------- 人ごとの、その日の行き先 ---------- */
/**
 * weeks: { 月曜: { assign } }。その日が入っている週(月曜)のノードだけを見ます(画面と同じ見かた)。
 * 戻り値: { 日付: { 名前: '工事id|工事id' } }。休みは 'REST'。どこにも入っていない人は出てきません。
 */
function dayStates(weeks, dates) {
  const out = {};
  dates.forEach(d => {
    const assign = ((weeks[mondayOf(d)] || {}).assign) || {};
    const per = {};
    Object.keys(assign).forEach(job => {
      const cell = (assign[job] || {})[d];
      Object.keys((cell && cell.members) || {}).forEach(n => { (per[n] = per[n] || []).push(job); });
    });
    out[d] = {};
    Object.keys(per).forEach(n => { out[d][n] = per[n].sort().join('|'); });
  });
  return out;
}

/** 前に知らせた行き先(base)と今(cur)が違う日。dates の日だけを見ます */
function personChanges(base, cur, name, dates) {
  return dates
    .map(d => ({ date: d, from: ((base[d] || {})[name]) || '', to: ((cur[d] || {})[name]) || '' }))
    .filter(c => c.from !== c.to);
}

/* ---------- 5分ごとの回で、何をするか ---------- */
/**
 * 控え(dirty・ready)だけを見て、この回にすることを決めます。
 *   due   … 最後の変更から waitMs たった人(比べて知らせる)
 *   fresh … 新しく対象に入った日(知らせずに、今の行き先を控えるだけ)
 *   stale … 対象から外れた日(控えを片づける)
 * どれも無ければ、予定を読まずに終われます。
 */
function pickWork({ dates, dirty, ready, now, waitMs }) {
  return {
    due: Object.keys(dirty).filter(n => !(dirty[n] > now - waitMs)),
    fresh: dates.filter(d => !ready[d]),
    stale: Object.keys(ready).filter(d => !dates.includes(d)),
  };
}

/**
 * 控えの書きかえ(notifyWork からの相対パス → 値)と、知らせる人ごとの変更を作ります。
 * base は前に知らせた行き先、cur は今の行き先(dayStates の形)。
 */
function planUpdates({ dates, ready, due, fresh, stale, base, cur }) {
  const up = {};
  stale.forEach(d => { up[`ready/${d}`] = null; up[`base/${d}`] = null; });
  fresh.forEach(d => { up[`ready/${d}`] = true; up[`base/${d}`] = Object.keys(cur[d] || {}).length ? cur[d] : null; });
  const readyDates = dates.filter(d => ready[d]);
  const found = [];
  due.forEach(name => {
    const changes = personChanges(base, cur, name, readyDates);
    changes.forEach(c => { up[`base/${c.date}/${name}`] = c.to || null; });
    if (changes.length) found.push({ name, changes });
  });
  return { up, found };
}

/* ---------- 文面 ---------- */
/** '工事id|REST' → '○○工事・休み'。どこにも入っていなければ '未定' */
function stateText(state, jobs) {
  if (!state) return '未定';
  const ids = state.split('|');
  ids.sort((a, b) => (a === REST_KEY) - (b === REST_KEY)); // 工事が先、休みは後ろ
  return ids.map(id => (id === REST_KEY ? '休み' : ((jobs[id] && jobs[id].name) || '(消された工事)'))).join('・');
}

/** 長い工事名は n 文字までにして「…」を付けます(通知の本文が切れないように) */
function shortText(s, n) {
  const a = [...s];
  return a.length > n ? a.slice(0, n - 1).join('') + '…' : s;
}

// iPhone の通知は本文がおよそ4行までしか出ないので、短くまとめます。
// 全部の変更は、通知を押して開いた画面の「変更のお知らせ」に出ます
const ONE_DAY_CHARS = 20;  // 1日だけのとき、工事名を何文字まで出すか
const MANY_DAY_CHARS = 10; // 何日か変わったとき(1日1行)、工事名を何文字まで出すか
const MAX_DAY_LINES = 4;   // 本文に並べる日数。これを超えたら、3日ぶん + 「ほか○日」

/**
 * 1人ぶんの通知。
 *   1日だけ … タイトル「📅 予定が変わりました」/ 本文「3/3(水) 未定 → 伊予工場」
 *   何日か  … タイトル「📅 予定が変わりました(2日分)」/ 本文は1日1行
 */
function buildMessage(changes, jobs) {
  const line = (c, n) => `${dayLabel(c.date)} ${shortText(stateText(c.from, jobs), n)} → ${shortText(stateText(c.to, jobs), n)}`;
  if (changes.length === 1) {
    return { title: '📅 予定が変わりました', body: line(changes[0], ONE_DAY_CHARS) };
  }
  const shown = changes.length > MAX_DAY_LINES ? changes.slice(0, MAX_DAY_LINES - 1) : changes;
  const rest = changes.length - shown.length;
  return {
    title: `📅 予定が変わりました(${changes.length}日分)`,
    body: shown.map(c => line(c, MANY_DAY_CHARS)).join('\n') + (rest ? `\nほか${rest}日(開いて確認してください)` : ''),
  };
}

/**
 * 通知を押して開いた画面に「変更のお知らせ」を出すための中身。
 * [[日付, 前の行き先, 今の行き先], …]。行き先は工事idのまま('' は未定、REST は休み)。
 * 工事名は画面のほうで、いまの工事一覧から出します(通知の中身は 4KB までなので、小さく送るため)
 */
const changePayload = changes => JSON.stringify(changes.map(c => [c.date, c.from, c.to]));

/** 文面にすると同じになる変更(同じ名前の工事どうしの入れ替えなど)は知らせません */
const visibleChanges = (changes, jobs) => changes.filter(c => stateText(c.from, jobs) !== stateText(c.to, jobs));

module.exports = {
  REST_KEY, ymdJst, isDateKey, addDays, mondayOf, dayLabel, windowDates,
  changedNames, dayStates, personChanges, pickWork, planUpdates, stateText, shortText, buildMessage,
  changePayload, visibleChanges,
};
