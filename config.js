/*
 * 동기화 설정
 * - syncUrl : Google Apps Script 웹앱 URL
 * - token   : Apps Script(Code.gs)의 TOKEN 과 같은 값
 * 두 값이 비어 있으면 자동 동기화만 꺼지고, 기록 저장·백업·복원은 그대로 동작합니다.
 */
window.STUDY_CONFIG = {
  syncUrl: "https://script.google.com/macros/s/AKfycbxPKqw_-bc_-0DHnqwEsYU7fS9OaHLuJsg5pqJSDWYZyonA1iH-_h-_ifZqGQFJkPwXlA/exec",
  gradeUrl: "",   // 사진 자동 채점 서버 주소 (worker/ 배포 후 입력, 예: https://study-grade-photo.<계정>.workers.dev/api/grade-photo)
  token: "rOFOcHoJxR8zMVNxOmQh1Lp8pRrdF8mN0tOf7FWm"
};
