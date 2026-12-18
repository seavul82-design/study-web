/**
 * 맞춤 학습 동기화 서버 (Google Apps Script 웹앱 + Google 스프레드시트)
 * - 학생 앱: POST 로 study_sync_v1 기록을 보냄 → 시트에 학생+날짜 기준으로 덮어쓰기(upsert)
 * - 부모 앱: GET ?action=list 로 전체 기록을 받음
 * - 로그인 화면 없음. 대신 TOKEN 이 맞아야만 읽기·쓰기가 됩니다.
 * - TOKEN 은 아래 두 곳에 똑같이 넣어야 합니다: 이 파일의 TOKEN, deploy 폴더 config.js 의 token
 * - 시트 이름: "records" (setup() 실행 시 자동 생성)
 */

var TOKEN = "여기에_긴_임의_문자열_32자_이상";   // 예: 무작위 영숫자 40자. 외부에 공유하지 마세요.
var SHEET_NAME = "records";
var HEADERS = ["key", "student", "date", "routineName", "completionPct", "savedAt", "payload_json"];
var ALLOWED_STUDENTS = { s1: true, s2: true, s3: true };

/* 처음 한 번 실행: 시트와 헤더 만들기 */
function setup() {
  var sheet = getSheet_();
  if (sheet.getLastRow() === 0) {
    sheet.appendRow(HEADERS);
    sheet.setFrozenRows(1);
  }
  return "ready";
}

function doGet(e) {
  var p = (e && e.parameter) || {};
  if (!isAuthorized_(p.token)) return json_({ ok: false, error: "unauthorized" });
  if (p.action === "ping") return json_({ ok: true, time: new Date().toISOString() });
  if (p.action === "list") return json_({ ok: true, records: listRecords_() });
  if (p.action === "checklist") return json_(checklistList_(p.from || "", p.to || ""));   // checklist.gs
  if (p.action === "problems") return json_({ ok: true, problems: listProblems_(p.student) });   // problems.gs
  if (p.action === "rewards") return json_(Object.assign({ ok: true }, rewardReport_()));   // rewards.gs
  return json_({ ok: false, error: "unknown action" });
}

function doPost(e) {
  var body;
  try {
    body = JSON.parse((e && e.postData && e.postData.contents) || "{}");
  } catch (err) {
    return json_({ ok: false, error: "bad json" });
  }
  if (!isAuthorized_(body.token)) return json_({ ok: false, error: "unauthorized" });

  if (body.action === "grade_reward") return rewardGrade_(body);   // rewards.gs
  if (body.action === "reward_recalc") return rewardRecalc_();   // rewards.gs
  if (body.action === "reward_exception") return rewardException_(body);   // rewards.gs (시간외 예외 인정)
  if (body.action === "checklist_save") return checklistSave_(body);   // checklist.gs
  if (body.action === "checklist_set") return checklistSet_(body);   // checklist.gs

  var payload = body.payload || {};
  if (payload.type !== "study_sync_v1" || !ALLOWED_STUDENTS[payload.student] || !payload.date) {
    return json_({ ok: false, error: "invalid payload" });
  }

  var lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    upsert_(payload);
  } finally {
    lock.releaseLock();
  }
  return json_({ ok: true });
}

/* ---------- 내부 함수 ---------- */

function isAuthorized_(token) {
  return typeof token === "string" && token.length >= 16 && token === TOKEN;
}

function getSheet_() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sheet = ss.getSheetByName(SHEET_NAME);
  if (!sheet) {
    sheet = ss.insertSheet(SHEET_NAME);
    sheet.appendRow(HEADERS);
    sheet.setFrozenRows(1);
  }
  return sheet;
}

function upsert_(payload) {
  var sheet = getSheet_();
  var key = payload.student + "|" + payload.date;
  var savedAt = Number(payload.savedAt) || Date.now();
  var row = [
    key,
    payload.student,
    payload.date,
    payload.routineName || "",
    payload.completionPct == null ? "" : payload.completionPct,
    savedAt,
    JSON.stringify(payload)
  ];

  var last = sheet.getLastRow();
  if (last >= 2) {
    var keys = sheet.getRange(2, 1, last - 1, 1).getValues();
    for (var i = 0; i < keys.length; i++) {
      if (keys[i][0] === key) {
        // 더 오래된 기록이 나중에 도착해도 덮어쓰지 않음
        var oldSaved = Number(sheet.getRange(i + 2, 6).getValue()) || 0;
        if (savedAt >= oldSaved) sheet.getRange(i + 2, 1, 1, row.length).setValues([row]);
        return;
      }
    }
  }
  sheet.appendRow(row);
}

function listRecords_() {
  var sheet = getSheet_();
  var last = sheet.getLastRow();
  if (last < 2) return [];
  var values = sheet.getRange(2, 1, last - 1, HEADERS.length).getValues();
  var out = [];
  values.forEach(function (r) {
    try {
      out.push({ savedAt: Number(r[5]) || 0, payload: JSON.parse(r[6]) });
    } catch (err) {
      // 깨진 행은 건너뜀
    }
  });
  return out;
}

function json_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}
