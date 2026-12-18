/**
 * 습관·체크리스트 일일 10점 (Apps Script)
 * - 항목 5개 × 2점 = 일일 10점. 상금과 무관.
 * - 사진 채점 시 AI가 체크 상태를 인식해 저장(source=ai). 부모가 정정하면 source=manual 이 되고, 이후 AI 저장은 덮어쓰지 않습니다.
 * - 시트: checklist_daily (없으면 자동 생성)
 * - POST action=checklist_save  (학생 앱 사진 채점 후, 인식된 값)
 * - POST action=checklist_set   (부모 정정)
 * - GET  action=checklist&from=YYYY-MM-DD&to=YYYY-MM-DD (부모 주간 정산)
 */

var CHECK_SHEET = "checklist_daily";
var CHECK_HEADER = ["날짜", "학생", "시작전준비", "휴대폰타이머", "시간기록", "영상빈칸", "마무리", "점수", "출처", "기록시각"];
var CHECK_KEYS = ["startPrep", "phoneTimer", "timeLog", "videoBlank", "closing"];

function checkSheet_() {
  var ss = SpreadsheetApp.openById(SHEET_ID);
  var sh = ss.getSheetByName(CHECK_SHEET);
  if (!sh) {
    sh = ss.insertSheet(CHECK_SHEET);
    sh.appendRow(CHECK_HEADER);
    sh.setFrozenRows(1);
  }
  return sh;
}

/* 시트가 날짜를 Date 로 바꿔 저장해도 yyyy-MM-dd 문자열로 맞춥니다. */
function checkDateStr_(v) {
  if (v instanceof Date) return Utilities.formatDate(v, "Asia/Seoul", "yyyy-MM-dd");
  return String(v);
}

function checkNowKst_() {
  return Utilities.formatDate(new Date(), "Asia/Seoul", "yyyy-MM-dd HH:mm:ss");
}

function checkScore_(items) {
  var n = 0;
  CHECK_KEYS.forEach(function (k) { if (items[k] === true) n++; });
  return n * 2;
}

/* 같은 날짜·학생 행을 찾아 갱신(없으면 추가). manualOnly=true 면 부모 정정(manual) 행만 덮어씀. */
function checkUpsert_(student, date, items, source) {
  var sh = checkSheet_();
  var last = sh.getLastRow();
  var rowIndex = -1;
  var existingSource = "";
  if (last >= 2) {
    var rows = sh.getRange(2, 1, last - 1, CHECK_HEADER.length).getValues();
    for (var i = 0; i < rows.length; i++) {
      if (checkDateStr_(rows[i][0]) === date && String(rows[i][1]) === student) {
        rowIndex = i + 2;
        existingSource = String(rows[i][8] || "");
        break;
      }
    }
  }
  // 부모가 정정한 값은 AI 인식이 덮어쓰지 않습니다.
  if (source === "ai" && existingSource === "manual") return { ok: true, kept: "manual" };

  var line = [date, student,
    items.startPrep === true, items.phoneTimer === true, items.timeLog === true,
    items.videoBlank === true, items.closing === true,
    checkScore_(items), source, checkNowKst_()];
  if (rowIndex > 0) {
    sh.getRange(rowIndex, 1, 1, CHECK_HEADER.length).setValues([line]);
  } else {
    sh.appendRow(line);
  }
  return { ok: true, score: checkScore_(items), source: source };
}

function checklistSave_(body) {
  var student = String(body.student || "");
  var date = String(body.date || "");
  if (!ALLOWED_STUDENTS[student] || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return json_({ ok: false, error: "bad request" });
  var items = body.items || {};
  return json_(checkUpsert_(student, date, items, "ai"));
}

function checklistSet_(body) {
  var student = String(body.student || "");
  var date = String(body.date || "");
  if (!ALLOWED_STUDENTS[student] || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return json_({ ok: false, error: "bad request" });
  var items = body.items || {};
  return json_(checkUpsert_(student, date, items, "manual"));
}

/* 기간 안의 기록 목록 */
function checklistList_(from, to) {
  var sh = checkSheet_();
  var last = sh.getLastRow();
  var out = [];
  if (last < 2) return { ok: true, rows: out };
  var rows = sh.getRange(2, 1, last - 1, CHECK_HEADER.length).getValues();
  rows.forEach(function (r) {
    var date = checkDateStr_(r[0]);
    if (from && date < from) return;
    if (to && date > to) return;
    out.push({
      date: date, student: String(r[1]),
      items: { startPrep: r[2] === true, phoneTimer: r[3] === true, timeLog: r[4] === true, videoBlank: r[5] === true, closing: r[6] === true },
      score: Number(r[7]) || 0, source: String(r[8] || "")
    });
  });
  return { ok: true, rows: out };
}
