/**
 * 학습 자료 PDF 목록 (Apps Script)
 * - 상위 폴더 "02_보험·학교·학습"(18ekKD5PmZkqzj_WNKsGiGu-Jxepn9kWx) 안의 최신 월별 폴더(YYYY-MM)에서 PDF를 읽습니다.
 * - 학생 앱: GET ?action=materials&student=s1|s2|s3&token=...
 * - 부모 앱: GET ?action=materials&student=parent&token=...  (전체 목록)
 * - 파일 이름 규칙:
 *     "학생1·2·3" 또는 "통합" 포함 → 학생 1·2·3 모두 (부모 목록 포함)
 *     "학생N용" 포함 → 학생 N 만
 *     "서경초5" 포함 → 학생 3 (서경초 5학년 자료)
 *     "반월중1" 포함 → 학생 1, 2 (공통 자료)
 *     그 외(교과서 목록 등) → 부모 목록에만 표시
 */

var MATERIAL_ROOT_ID = "18ekKD5PmZkqzj_WNKsGiGu-Jxepn9kWx";

function materialTargets_(name) {
  // 학생 1·2·3 통합 PDF (예: "2026-12-19~21_학생1·2·3_주말월요학습.pdf", "…통합….pdf") → 학생 1·2·3 모두
  if (/학생\s*1\s*[·.,\/]\s*2\s*[·.,\/]\s*3/.test(name) || name.indexOf("통합") >= 0) return ["s1", "s2", "s3"];
  var m = name.match(/학생([123])/);
  if (m) return ["s" + m[1]];
  if (name.indexOf("서경초5") >= 0) return ["s3"];
  if (name.indexOf("반월중1") >= 0) return ["s1", "s2"];
  return [];
}

/* 최신 월별 폴더(YYYY-MM 중 가장 늦은 달)를 찾습니다. */
function latestMonthFolder_() {
  var it = DriveApp.getFolderById(MATERIAL_ROOT_ID).getFolders();
  var best = null;
  var bestName = "";
  while (it.hasNext()) {
    var f = it.next();
    var n = f.getName();
    if (/^\d{4}-\d{2}$/.test(n) && n > bestName) {
      bestName = n;
      best = f;
    }
  }
  return best;
}

/* 학생 자료 PDF(학생N·반월중1·서경초5 표시가 있는 파일)를 "링크가 있는 사람 - 보기"로 공개합니다.
 * 2027 교과서 목록처럼 학생 표시가 없는 파일은 건드리지 않습니다. 이미 공개된 파일은 건너뜁니다. */
function shareStudentMaterials() {
  var folder = latestMonthFolder_();
  if (!folder) return 0;
  var changed = 0;
  var it = folder.getFiles();
  while (it.hasNext()) {
    var f = it.next();
    if (f.getMimeType() !== MimeType.PDF) continue;
    if (materialTargets_(f.getName()).length === 0) continue;
    if (f.getSharingAccess() !== DriveApp.Access.ANYONE_WITH_LINK || f.getSharingPermission() !== DriveApp.Permission.VIEW) {
      f.setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW);
      changed++;
    }
  }
  Logger.log("공개 설정 변경 " + changed + "개");
  return changed;
}

/* student: s1|s2|s3 이면 해당 학생 자료, parent 이면 전체 PDF */
function listMaterials_(student) {
  var folder = latestMonthFolder_();
  if (!folder) return { month: "", files: [] };
  var out = [];
  var it = folder.getFiles();
  while (it.hasNext()) {
    var f = it.next();
    if (f.getMimeType() !== MimeType.PDF) continue;
    var name = f.getName();
    if (student !== "parent") {
      var targets = materialTargets_(name);
      if (targets.indexOf(student) < 0) continue;
    }
    out.push({ title: name, url: f.getUrl(), updated: f.getLastUpdated().toISOString() });
  }
  out.sort(function (a, b) { return a.updated < b.updated ? 1 : a.updated > b.updated ? -1 : 0; });
  return { month: folder.getName(), files: out };
}
