/*
 * 동기화 설정 (배포 후 한 번만 채우기)
 * - syncUrl : Google Apps Script 웹앱 URL (apps-script/SETUP.md 참고)
 * - token   : apps-script/Code.gs 의 TOKEN 과 똑같은 긴 임의 문자열
 * 두 값이 비어 있으면 자동 동기화만 꺼지고, 기록 저장·백업·복원은 그대로 동작합니다.
 */
window.STUDY_CONFIG = {
  syncUrl: "",
  token: ""
};
