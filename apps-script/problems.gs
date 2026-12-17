/**
 * 공유 폴더 문제 읽기 (Apps Script)
 * - 폴더 "맞춤학습_웹앱" 안의 "문제_*.txt" 파일을 읽어 시트 "problems" 에 저장합니다.
 * - 학생 앱: GET ?action=problems&student=s1&token=... 로 목록을 받습니다.
 * - 30분마다 자동 실행 (installTrigger() 한 번 실행으로 설정)
 * - 파일 형식은 양식_문제_예시.txt 참고.
 * - Code.gs 의 doGet 에 "problems" 분기가 필요합니다 (아래 안내 참고).
 */

var PROBLEM_FOLDER_ID = "1LT8nj85px0Qf4uFHbdTlzUZq1IysZuRV";   // 맞춤학습_웹앱 폴더
var PROBLEM_SHEET_ID = "1V-NjcJlYz2-jiibqf3AlimPQ1riRLngoACMblFpDo48";  // 맞춤학습_동기화DB
var PROBLEM_SHEET = "problems";
var PROBLEM_HEADERS = ["id", "file", "student", "subject", "conceptCode", "problem", "answer", "explanation", "updatedAt"];
var PROBLEM_PREFIX = "문제_";
var PROBLEM_SUBJECTS = ["수학", "영어", "국어", "과학", "사회", "역사"];
var PROBLEM_STUDENTS = ["s1", "s2", "s3", "all"];

/* 30분마다 자동 실행되는 함수. 처음 한 번은 직접 실행해서 권한을 승인하세요. */
function syncProblems() {
  var folder = DriveApp.getFolderById(PROBLEM_FOLDER_ID);
  var it = folder.getFiles();
  var all = [];
  var skipped = [];
  while (it.hasNext()) {
    var f = it.next();
    var name = f.getName();
    if (name.indexOf(PROBLEM_PREFIX) !== 0 || !/\.txt$/i.test(name)) continue;
    var parsed = parseProblemFile_(f.getBlob().getDataAsString("UTF-8"), name);
    all = all.concat(parsed.problems);
    skipped = skipped.concat(parsed.errors);
  }
  writeProblems_(all);
  Logger.log("문제 " + all.length + "개 저장, 건너뜀 " + skipped.length + "개");
  skipped.forEach(function (msg) { Logger.log("건너뜀: " + msg); });
  return { saved: all.length, skipped: skipped };
}

/* 파일 하나를 문제 목록으로 바꿉니다. 형식이 틀린 문제는 건너뛰고 이유를 남깁니다. */
function parseProblemFile_(text, fileName) {
  var problems = [];
  var errors = [];
  var blocks = String(text).split("[문제]").slice(1);
  blocks.forEach(function (block, idx) {
    var body = block.split("[끝]")[0];
    var f = {};
    body.split(/\r?\n/).forEach(function (line) {
      var m = line.match(/^\s*([가-힣A-Za-z]+)\s*:\s*(.*)$/);
      if (m) f[m[1]] = m[2].trim();
    });
    var where = fileName + " #" + (idx + 1);
    var student = (f["학생"] || "all").toLowerCase();
    if (PROBLEM_STUDENTS.indexOf(student) < 0) { errors.push(where + " 학생 값 오류: " + f["학생"]); return; }
    if (PROBLEM_SUBJECTS.indexOf(f["과목"]) < 0) { errors.push(where + " 과목 값 오류: " + (f["과목"] || "(없음)")); return; }
    if (!f["개념코드"]) { errors.push(where + " 개념코드 없음"); return; }
    if (!f["문제"] || f["문제"].length > 500) { errors.push(where + " 문제 내용 없음 또는 너무 김"); return; }
    if (!f["정답"] || f["정답"].length > 100) { errors.push(where + " 정답 없음 또는 너무 김"); return; }
    problems.push({
      id: fileName + "#" + (idx + 1),
      file: fileName,
      student: student,
      subject: f["과목"],
      conceptCode: f["개념코드"].slice(0, 16),
      problem: f["문제"],
      answer: f["정답"],
      explanation: (f["해설"] || "").slice(0, 300)
    });
  });
  return { problems: problems, errors: errors };
}

function problemSheet_() {
  var ss = SpreadsheetApp.openById(PROBLEM_SHEET_ID);
  var sheet = ss.getSheetByName(PROBLEM_SHEET);
  if (!sheet) {
    sheet = ss.insertSheet(PROBLEM_SHEET);
    sheet.appendRow(PROBLEM_HEADERS);
    sheet.setFrozenRows(1);
  }
  return sheet;
}

/* 파일 내용이 원본이므로 시트는 매번 새로 씁니다 (파일을 지우면 목록에서도 사라집니다). */
function writeProblems_(list) {
  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    var sheet = problemSheet_();
    if (sheet.getLastRow() > 1) sheet.getRange(2, 1, sheet.getLastRow() - 1, PROBLEM_HEADERS.length).clearContent();
    if (list.length === 0) return;
    var now = new Date().toISOString();
    var rows = list.map(function (p) {
      return [p.id, p.file, p.student, p.subject, p.conceptCode, p.problem, p.answer, p.explanation, now];
    });
    sheet.getRange(2, 1, rows.length, PROBLEM_HEADERS.length).setValues(rows);
  } finally {
    lock.releaseLock();
  }
}

/* 학생 앱용 목록: student 가 s1 이면 s1 과 all 문제만 */
function listProblems_(student) {
  var sheet = problemSheet_();
  var last = sheet.getLastRow();
  if (last < 2) return [];
  var values = sheet.getRange(2, 1, last - 1, PROBLEM_HEADERS.length).getValues();
  var out = [];
  values.forEach(function (r) {
    if (!r[0]) return;
    if (student && r[2] !== "all" && r[2] !== student) return;
    out.push({ id: r[0], student: r[2], subject: r[3], conceptCode: r[4], problem: r[5], answer: r[6], explanation: r[7] });
  });
  return out;
}

/* 처음 한 번 실행: 30분마다 syncProblems 자동 실행 설정 */
function installTrigger() {
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction() === "syncProblems") ScriptApp.deleteTrigger(t);
  });
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction() === "shareStudentMaterials") ScriptApp.deleteTrigger(t);
  });
  ScriptApp.newTrigger("syncProblems").timeBased().everyMinutes(30).create();
  ScriptApp.newTrigger("shareStudentMaterials").timeBased().everyMinutes(30).create();
  return "triggers installed";
}
