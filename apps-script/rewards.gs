/**
 * 주간 상금 백데이터 (학생 화면에는 총액만, 문항별 금액은 서버에만 둡니다)
 * - 시트 탭 "reward_table": 날짜 | 학생 | 문항번호 | 과목 | 난이도 | 배정금액 | 판정 | 기록시각
 * - 하루 배정액: 월~금 3,000원 (2026-12-17·18 은 2,500원), 토·일 0원
 * - 문항 배정: 그날 학생의 전체 문항 가중치(L1=1, L2=2, L3=3)로 나눠 10원 단위, 끝전은 마지막(가장 높은 난이도) 문항에서 보정
 */
var REWARD_SHEET = "reward_table";
var REWARD_HEADER = ["날짜", "학생", "문항번호", "과목", "난이도", "배정금액", "판정", "기록시각"];
var LEVEL_WEIGHT_ = { L1: 1, L2: 2, L3: 3 };

function dayPool_(date) {
  var dow = Number(Utilities.formatDate(new Date(date + "T12:00:00+09:00"), "Asia/Seoul", "u")); // 1=월 ... 7=일
  if (dow > 5) return 0;
  if (date === "2026-12-17" || date === "2026-12-18") return 2500;
  return 3000;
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
function allocateDay_(rows, date, student) {
  var pool = dayPool_(date);
  var idx = [];
  rows.forEach(function (r, i) {
    if (dateStr_(r[0]) === date && r[1] === student) idx.push(i);
  });
  if (!idx.length) return;
  var totalW = idx.reduce(function (s, i) { return s + (LEVEL_WEIGHT_[r_level_(rows[i])] || 1); }, 0);
  var assigned = 0;
  var topIdx = idx[0];
  idx.forEach(function (i) {
    var w = LEVEL_WEIGHT_[r_level_(rows[i])] || 1;
    var amt = Math.floor((pool * w / totalW) / 10) * 10;
    rows[i][5] = amt;
    assigned += amt;
    if (w >= (LEVEL_WEIGHT_[r_level_(rows[topIdx])] || 1)) topIdx = i;
  });
  rows[topIdx][5] = rows[topIdx][5] + (pool - assigned);
}

function r_level_(row) { return row[4]; }

function rewardGrade_(body) {
  var date = String(body.date || "");
  var student = body.student;
  var subject = String(body.subject || "");
  var items = Array.isArray(body.items) ? body.items : [];
  if (!ALLOWED_STUDENTS[student] || !/^\d{4}-\d{2}-\d{2}$/.test(date) || !items.length || items.length > 40) {
    return json_({ ok: false, error: "invalid reward payload" });
  }
  var now = Utilities.formatDate(new Date(), "Asia/Seoul", "yyyy-MM-dd HH:mm");
  var lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    var sheet = getRewardSheet_();
    var rows = readRewardRows_(sheet).filter(function (r) {
      return !(dateStr_(r[0]) === date && r[1] === student && r[3] === subject);
    });
    items.forEach(function (it) {
      var level = LEVEL_WEIGHT_[it.level] ? it.level : "L1";
      var result = ["O", "△", "★"].indexOf(it.result) >= 0 ? it.result : "△";
      rows.push([date, student, String(it.no || "").slice(0, 24), subject.slice(0, 10), level, 0, result, now]);
    });
    allocateDay_(rows, date, student);
    if (sheet.getLastRow() > 1) sheet.getRange(2, 1, sheet.getLastRow() - 1, REWARD_HEADER.length).clearContent();
    if (rows.length) sheet.getRange(2, 1, rows.length, REWARD_HEADER.length).setValues(rows);

    var batchEarned = 0, batchAssigned = 0, dayEarned = 0, dayAssigned = 0;
    rows.forEach(function (r) {
      if (dateStr_(r[0]) !== date || r[1] !== student) return;
      dayAssigned += Number(r[5]) || 0;
      if (r[6] === "O") dayEarned += Number(r[5]) || 0;
      if (r[3] === subject) {
        batchAssigned += Number(r[5]) || 0;
        if (r[6] === "O") batchEarned += Number(r[5]) || 0;
      }
    });
    return json_({ ok: true, batchEarned: batchEarned, batchAssigned: batchAssigned, dayEarned: dayEarned, dayAssigned: dayAssigned, dayPool: dayPool_(date) });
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
