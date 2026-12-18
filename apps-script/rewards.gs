/**
 * 주간 상금 백데이터 (학생 화면에는 총액만, 문항별 금액은 서버에만 둡니다)
 * - 시트 탭 "reward_table": 날짜 | 학생 | 문항번호 | 과목 | 난이도 | 배정금액 | 판정 | 기록시각 | 개념코드 | 상태 | 원배정금액
 *   상태: 정상 / 시간외 / 예외인정 (빈 값은 정상). 시간외는 배정금액 0원, 원배정금액에 원래 금액을 보관합니다.
 * - 배정 금액: 비공개 고정표(REWARD_TABLE_ID, 날짜·학생·과목·난이도별 금액)에서 읽습니다.
 *   같은 날짜·학생·과목·난이도 묶음의 채점 문항들이 묶음 금액을 나눠 갖고, 10원 단위, 끝전은 묶음의 마지막 문항에 넣습니다.
 * - 고정표에 없는 묶음은 0원입니다.
 * - 마감(서버 KST, 하루 단일): 학생 1·2 23:00, 학생 3 22:00. 마감 후 채점은 상금 0원(시간외), 해설·복습은 정상.
 *   부모 앱의 예외 인정(reward_exception)으로 당일 상금을 복원합니다.
 */
var REWARD_SHEET = "reward_table";
var REWARD_HEADER = ["날짜", "학생", "문항번호", "과목", "난이도", "배정금액", "판정", "기록시각", "개념코드", "상태", "원배정금액"];
var REWARD_TABLE_ID = "1D9ACab8Kfi2bBnq7HzdLCoPOBvUdgNLEU0-toFkKydg";   // 비공개_상금백데이터_2026-12-17_18 (소유자만 열람)
var REWARD_START_DATE = "2026-12-18";   // 마감·시간외 규칙 적용 시작일 (12/17 이전 기록은 그대로)
var DEADLINE_ = { s1: "23:00", s2: "23:00", s3: "22:00" };
var LEVEL_WEIGHT_ = { L1: 1, L2: 2, L3: 3 };
var SUBJECT_MAP_ = { "수학": "수학", "영어": "영어", "국어": "국어", "과학": "과학", "사회": "사회", "역사": "사회", "일일점검": "일일점검" };

function nowKst_() {
  return Utilities.formatDate(new Date(), "Asia/Seoul", "yyyy-MM-dd HH:mm");
}

// 채점 시각이 그 날짜의 마감보다 늦으면 시간외
function isLate_(date, student, nowStr) {
  if (date < REWARD_START_DATE) return false;
  return nowStr > date + " " + (DEADLINE_[student] || "23:00");
}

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
// 원배정금액(K)에 나눈 값을 쓰고, 배정금액(F)은 상태가 시간외면 0, 아니면 원배정금액입니다.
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
    idx.forEach(function (i) { rows[i][10] = base; sum += base; });
    rows[idx[idx.length - 1]][10] = base + (total - sum);
  });
  rows.forEach(function (r) {
    r[5] = r[9] === "시간외" ? 0 : (Number(r[10]) || 0);
  });
}

function dayTableTotal_(table, date, student) {
  return Object.keys(table).reduce(function (sum, k) {
    var p = k.split("|");
    return p[0] === date && p[1] === student ? sum + table[k] : sum;
  }, 0);
}

function ensureHeader_(sheet, header) {
  var cur = sheet.getRange(1, 1, 1, header.length).getValues()[0];
  var same = header.every(function (h, i) { return cur[i] === h; });
  if (!same) sheet.getRange(1, 1, 1, header.length).setValues([header]);
}

function getRewardSheet_() {
  var ss = SpreadsheetApp.openById(SHEET_ID);
  var sheet = ss.getSheetByName(REWARD_SHEET);
  if (!sheet) {
    sheet = ss.insertSheet(REWARD_SHEET);
    sheet.setFrozenRows(1);
  }
  ensureHeader_(sheet, REWARD_HEADER);
  return sheet;
}

function readRewardRows_(sheet) {
  var last = sheet.getLastRow();
  if (last < 2) return [];
  return sheet.getRange(2, 1, last - 1, REWARD_HEADER.length).getValues();
}

function writeRewardRows_(sheet, rows) {
  if (sheet.getLastRow() > 1) sheet.getRange(2, 1, sheet.getLastRow() - 1, REWARD_HEADER.length).clearContent();
  if (rows.length) sheet.getRange(2, 1, rows.length, REWARD_HEADER.length).setValues(rows);
}

function dateStr_(v) {
  if (v instanceof Date) return Utilities.formatDate(v, "Asia/Seoul", "yyyy-MM-dd");
  return String(v);
}

// 히든 보너스: 학생 화면에는 나오지 않고 부모 앱·시트에만 있습니다.
// 맞은(O) 문항 배점 × 100원, 날짜·학생별 하루 2,000원 한도. 시간외 문항은 적립하지 않습니다.
var HIDDEN_SHEET = "hidden_bonus";
var HIDDEN_HEADER = ["날짜", "학생", "문항번호", "과목", "난이도", "판정", "점수", "히든금액", "기록시각", "상태"];
var HIDDEN_START_DATE = "2026-12-21";  // 히든 보너스 적용 시작일 (이 날짜부터 적립)
var HIDDEN_UNIT = 100;
var HIDDEN_DAY_CAP = 2000;

function getHiddenSheet_() {
  var ss = SpreadsheetApp.openById(SHEET_ID);
  var sheet = ss.getSheetByName(HIDDEN_SHEET);
  if (!sheet) {
    sheet = ss.insertSheet(HIDDEN_SHEET);
    sheet.setFrozenRows(1);
  }
  ensureHeader_(sheet, HIDDEN_HEADER);
  return sheet;
}

function readHiddenRows_(sheet) {
  var last = sheet.getLastRow();
  if (last < 2) return [];
  return sheet.getRange(2, 1, last - 1, HIDDEN_HEADER.length).getValues();
}

function writeHiddenRows_(sheet, rows) {
  if (sheet.getLastRow() > 1) sheet.getRange(2, 1, sheet.getLastRow() - 1, HIDDEN_HEADER.length).clearContent();
  if (rows.length) sheet.getRange(2, 1, rows.length, HIDDEN_HEADER.length).setValues(rows);
}

// 날짜·학생별 히든 금액을 나눕니다. 한도(2,000원)를 넘으면 비율대로 줄이고, 끝전은 마지막 O 문항에 넣습니다.
function allocateHidden_(rows) {
  var days = {};
  rows.forEach(function (r, i) {
    r[7] = 0;
    if (r[5] !== "O" || r[9] === "시간외") return;
    var key = dateStr_(r[0]) + "|" + r[1];
    (days[key] = days[key] || []).push(i);
  });
  Object.keys(days).forEach(function (key) {
    var idx = days[key];
    var raw = idx.reduce(function (s, i) { return s + (LEVEL_WEIGHT_[rows[i][4]] || 1) * HIDDEN_UNIT; }, 0);
    var total = Math.min(raw, HIDDEN_DAY_CAP);
    var ratio = raw > HIDDEN_DAY_CAP ? HIDDEN_DAY_CAP / raw : 1;
    var sum = 0;
    idx.forEach(function (i) {
      var amt = Math.floor((LEVEL_WEIGHT_[rows[i][4]] || 1) * HIDDEN_UNIT * ratio / 10) * 10;
      rows[i][7] = amt;
      sum += amt;
    });
    rows[idx[idx.length - 1]][7] += total - sum;
  });
}

// 같은 묶음에서 예외 인정된 문항(문항번호|과목) 목록
function exceptionKeys_(rows, date, student, batchSubjects) {
  var map = {};
  rows.forEach(function (r) {
    if (dateStr_(r[0]) === date && r[1] === student && batchSubjects[String(r[3])] && r[9] === "예외인정") {
      map[String(r[2]) + "|" + String(r[3])] = true;
    }
  });
  return map;
}

function rewardGrade_(body) {
  var date = String(body.date || "");
  var student = body.student;
  var subject = String(body.subject || "");
  var items = Array.isArray(body.items) ? body.items : [];
  if (!ALLOWED_STUDENTS[student] || !/^\d{4}-\d{2}-\d{2}$/.test(date) || !items.length || items.length > 40) {
    return json_({ ok: false, error: "invalid reward payload" });
  }
  var now = nowKst_();
  var late = isLate_(date, student, now);
  // 이번 채점에 든 과목들(문항별 과목 우선)
  var batchSubjects = {};
  items.forEach(function (it) { batchSubjects[String(it.subject || subject).slice(0, 10)] = true; });
  var lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    var sheet = getRewardSheet_();
    var all = readRewardRows_(sheet);
    var exc = exceptionKeys_(all, date, student, batchSubjects);
    var rows = all.filter(function (r) {
      return !(dateStr_(r[0]) === date && r[1] === student && batchSubjects[String(r[3])]);
    });
    var batchStart = rows.length;
    var newRows = [];
    items.forEach(function (it) {
      var level = LEVEL_WEIGHT_[it.level] ? it.level : "L1";
      var result = ["O", "△", "★"].indexOf(it.result) >= 0 ? it.result : "△";
      var subj = String(it.subject || subject).slice(0, 10);
      var no = String(it.no || "").slice(0, 24);
      var status = late ? "시간외" : (exc[no + "|" + subj] ? "예외인정" : "정상");
      var concept = String(it.concept || "").slice(0, 16);
      var row = [date, student, no, subj, level, 0, result, now, concept, status, 0];
      rows.push(row);
      newRows.push(row);
    });
    allocateAll_(rows, loadFixedTable_());
    writeRewardRows_(sheet, rows);

    // 히든 보너스 (같은 묶음 과목만 교체, 응답에는 넣지 않음). HIDDEN_START_DATE 이전 날짜는 적립하지 않습니다.
    if (date >= HIDDEN_START_DATE) {
      var hsheet = getHiddenSheet_();
      var hrows = readHiddenRows_(hsheet).filter(function (r) {
        return !(dateStr_(r[0]) === date && r[1] === student && batchSubjects[String(r[3])]);
      });
      items.forEach(function (it) {
        // 난이도 코드가 인쇄된 학습자료(printed 가 true 이거나 값 없음)는 히든 대상이 아닙니다.
        if (it.printed !== false) return;
        var level = LEVEL_WEIGHT_[it.level] ? it.level : "L1";
        var result = ["O", "△", "★"].indexOf(it.result) >= 0 ? it.result : "△";
        var subj = String(it.subject || subject).slice(0, 10);
        var no = String(it.no || "").slice(0, 24);
        var score = result === "O" ? LEVEL_WEIGHT_[level] : 0;
        var status = late ? "시간외" : (exc[no + "|" + subj] ? "예외인정" : "정상");
        hrows.push([date, student, no, subj, level, result, score, 0, now, status]);
      });
      allocateHidden_(hrows);
      writeHiddenRows_(hsheet, hrows);
    }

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
    return json_({ ok: true, late: late, batchEarned: batchEarned, batchAssigned: batchAssigned, dayEarned: dayEarned, dayAssigned: dayAssigned, dayPool: dayTableTotal_(loadFixedTable_(), date, student) });
  } finally {
    lock.releaseLock();
  }
}

// 부모 앱: 시간외 → 예외인정(grant) 또는 예외인정 → 시간외(revoke). 날짜·학생(과목 선택) 단위로 상금과 히든을 다시 계산합니다.
function rewardException_(body) {
  var date = String(body.date || "");
  var student = body.student;
  var subject = body.subject ? String(body.subject).slice(0, 10) : "";
  var mode = body.mode === "revoke" ? "revoke" : "grant";
  if (!ALLOWED_STUDENTS[student] || !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    return json_({ ok: false, error: "invalid exception payload" });
  }
  var lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    var changed = 0;
    function flip_(r) {
      if (dateStr_(r[0]) !== date || r[1] !== student) return;
      if (subject && String(r[3]) !== subject) return;
      if (mode === "grant" && r[9] === "시간외") { r[9] = "예외인정"; changed++; }
      if (mode === "revoke" && r[9] === "예외인정") { r[9] = "시간외"; changed++; }
    }
    var sheet = getRewardSheet_();
    var rows = readRewardRows_(sheet);
    rows.forEach(flip_);
    allocateAll_(rows, loadFixedTable_());
    writeRewardRows_(sheet, rows);

    var hsheet = getHiddenSheet_();
    var hrows = readHiddenRows_(hsheet);
    hrows.forEach(flip_);
    allocateHidden_(hrows);
    writeHiddenRows_(hsheet, hrows);
    return json_({ ok: true, mode: mode, changed: changed });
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
  // 히든 보너스: 날짜·학생별 점수와 금액 (부모 앱 전용). 시간외 문항은 금액에서 뺍니다.
  var hiddenMap = {};
  readHiddenRows_(getHiddenSheet_()).forEach(function (r) {
    var key = dateStr_(r[0]) + "|" + r[1];
    if (!hiddenMap[key]) hiddenMap[key] = { date: dateStr_(r[0]), student: r[1], points: 0, amount: 0, late: false };
    hiddenMap[key].points += Number(r[6]) || 0;
    if (r[9] === "시간외") { hiddenMap[key].late = true; } else { hiddenMap[key].amount += Number(r[7]) || 0; }
  });
  return {
    hidden: Object.keys(hiddenMap).map(function (k) { return hiddenMap[k]; }),
    rows: rows.map(function (r) {
      return {
        date: dateStr_(r[0]), student: r[1], no: r[2], subject: r[3], level: r[4],
        amount: Number(r[5]) || 0, result: r[6], concept: String(r[8] || ""),
        status: r[9] || "정상", original: Number(r[10]) || 0
      };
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
    writeRewardRows_(sheet, rows);
    return json_({ ok: true, recalculated: rows.length });
  } finally {
    lock.releaseLock();
  }
}
