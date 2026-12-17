/**
 * 주간 상금 백데이터 (학생 화면에는 총액만, 문항별 금액은 서버에만 둡니다)
 * - 시트 탭 "reward_table": 날짜 | 학생 | 문항번호 | 과목 | 난이도 | 배정금액 | 판정 | 기록시각
 * - 배정 금액: 비공개 고정표(REWARD_TABLE_ID, 날짜·학생·과목·난이도별 금액)에서 읽습니다.
 *   같은 날짜·학생·과목·난이도 묶음의 채점 문항들이 묶음 금액을 나눠 갖고, 10원 단위, 끝전은 묶음의 마지막 문항에 넣습니다.
 * - 고정표에 없는 묶음은 0원입니다.
 */
var REWARD_SHEET = "reward_table";
var REWARD_HEADER = ["날짜", "학생", "문항번호", "과목", "난이도", "배정금액", "판정", "기록시각"];
var REWARD_TABLE_ID = "1D9ACab8Kfi2bBnq7HzdLCoPOBvUdgNLEU0-toFkKydg";   // 비공개_상금백데이터_2026-12-17_18 (소유자만 열람)
var LEVEL_WEIGHT_ = { L1: 1, L2: 2, L3: 3 };
var SUBJECT_MAP_ = { "수학": "수학", "영어": "영어", "국어": "국어", "과학": "과학", "사회": "사회", "역사": "사회", "일일점검": "일일점검" };

function loadFixedTable_() {
  var values = SpreadsheetApp.openById(REWARD_TABLE_ID).getSheets()[0].getDataRange().getValues();
  var map = {};
  for (var i = 1; i < values.length; i++) {
    var row = values[i];
    var date = dateStr_(row[0]);
    if (!date || !row[1]) continue;
    map[date + "|" + row[1] + "|" + String(row[2]) + "|" + String(row[3])] = Number(row[5]) || 0;
  }
  return map;
}

// 같은 날짜·학생·과목·난이도 묶음마다 고정 금액을 문항 수로 나눕니다.
function allocateAll_(rows, table) {
  var groups = {};
  rows.forEach(function (r, i) {
    var key = dateStr_(r[0]) + "|" + r[1] + "|" + (SUBJECT_MAP_[r[3]] || r[3]) + "|" + r[4];
    (groups[key] = groups[key] || []).push(i);
  });
  Object.keys(groups).forEach(function (key) {
    var idx = groups[key];
    var total = table[key] || 0;
    var base = Math.floor(total / idx.length / 10) * 10;
    var sum = 0;
    idx.forEach(function (i) { rows[i][5] = base; sum += base; });
    rows[idx[idx.length - 1]][5] = rows[idx[idx.length - 1]][5] + (total - sum);
  });
}

function dayTableTotal_(table, date, student) {
  return Object.keys(table).reduce(function (sum, k) {
    var p = k.split("|");
    return p[0] === date && p[1] === student ? sum + table[k] : sum;
  }, 0);
}

function getRewardSheet_() {
  var ss = SpreadsheetApp.openById(SHEET_ID);
  var sheet = ss.getSheetByName(REWARD_SHEET);
  if (!sheet) {
    sheet = ss.insertSheet(REWARD_SHEET);
    sheet.getRange(1, 1, 1, REWARD_HEADER.length).setValues([REWARD_HEADER]);
    sheet.setFrozenRows(1);
  }
  return sheet;
}

function readRewardRows_(sheet) {
  var last = sheet.getLastRow();
  if (last < 2) return [];
  return sheet.getRange(2, 1, last - 1, REWARD_HEADER.length).getValues();
}

function dateStr_(v) {
  if (v instanceof Date) return Utilities.formatDate(v, "Asia/Seoul", "yyyy-MM-dd");
  return String(v);
}

// 같은 날짜·학생의 문항 배정액을 전부 다시 계산합니다.

function rewardGrade_(body) {
  var date = String(body.date || "");
  var student = body.student;
  var subject = String(body.subject || "");
  var items = Array.isArray(body.items) ? body.items : [];
  if (!ALLOWED_STUDENTS[student] || !/^\d{4}-\d{2}-\d{2}$/.test(date) || !items.length || items.length > 40) {
    return json_({ ok: false, error: "invalid reward payload" });
  }
  var now = Utilities.formatDate(new Date(), "Asia/Seoul", "yyyy-MM-dd HH:mm");
  // 이번 채점에 든 과목들(문항별 과목 우선)
  var batchSubjects = {};
  items.forEach(function (it) { batchSubjects[String(it.subject || subject).slice(0, 10)] = true; });
  var lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    var sheet = getRewardSheet_();
    var rows = readRewardRows_(sheet).filter(function (r) {
      return !(dateStr_(r[0]) === date && r[1] === student && batchSubjects[String(r[3])]);
    });
    var batchStart = rows.length;
    items.forEach(function (it) {
      var level = LEVEL_WEIGHT_[it.level] ? it.level : "L1";
      var result = ["O", "△", "★"].indexOf(it.result) >= 0 ? it.result : "△";
      var subj = String(it.subject || subject).slice(0, 10);
      rows.push([date, student, String(it.no || "").slice(0, 24), subj, level, 0, result, now]);
    });
    allocateAll_(rows, loadFixedTable_());
    if (sheet.getLastRow() > 1) sheet.getRange(2, 1, sheet.getLastRow() - 1, REWARD_HEADER.length).clearContent();
    if (rows.length) sheet.getRange(2, 1, rows.length, REWARD_HEADER.length).setValues(rows);

    var batchEarned = 0, batchAssigned = 0, dayEarned = 0, dayAssigned = 0;
    rows.forEach(function (r, i) {
      if (dateStr_(r[0]) !== date || r[1] !== student) return;
      dayAssigned += Number(r[5]) || 0;
      if (r[6] === "O") dayEarned += Number(r[5]) || 0;
      if (i >= batchStart) {
        batchAssigned += Number(r[5]) || 0;
        if (r[6] === "O") batchEarned += Number(r[5]) || 0;
      }
    });
    return json_({ ok: true, batchEarned: batchEarned, batchAssigned: batchAssigned, dayEarned: dayEarned, dayAssigned: dayAssigned, dayPool: dayTableTotal_(loadFixedTable_(), date, student) });
  } finally {
    lock.releaseLock();
  }
}

// 부모 앱용: 전체 백데이터와 학생별 주간 합계 (월요일 기준)
function rewardReport_() {
  var rows = readRewardRows_(getRewardSheet_());
  var weeks = {};
  rows.forEach(function (r) {
    var d = dateStr_(r[0]);
    var dt = new Date(d + "T12:00:00+09:00");
    var dow = Number(Utilities.formatDate(dt, "Asia/Seoul", "u"));
    var monday = new Date(dt.getTime() - (dow - 1) * 86400000);
    var key = r[1] + "|" + Utilities.formatDate(monday, "Asia/Seoul", "yyyy-MM-dd");
    if (!weeks[key]) weeks[key] = { student: r[1], weekStart: Utilities.formatDate(monday, "Asia/Seoul", "yyyy-MM-dd"), assigned: 0, earned: 0 };
    weeks[key].assigned += Number(r[5]) || 0;
    if (r[6] === "O") weeks[key].earned += Number(r[5]) || 0;
  });
  return {
    rows: rows.map(function (r) {
      return { date: dateStr_(r[0]), student: r[1], no: r[2], subject: r[3], level: r[4], amount: Number(r[5]) || 0, result: r[6] };
    }),
    weeks: Object.keys(weeks).map(function (k) { return weeks[k]; })
  };
}

// 고정표 기준으로 전체 배정 금액을 다시 계산합니다 (한 번 실행용).
function rewardRecalc_() {
  var lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    var sheet = getRewardSheet_();
    var rows = readRewardRows_(sheet);
    allocateAll_(rows, loadFixedTable_());
    if (rows.length) sheet.getRange(2, 1, rows.length, REWARD_HEADER.length).setValues(rows);
    return json_({ ok: true, recalculated: rows.length });
  } finally {
    lock.releaseLock();
  }
}
