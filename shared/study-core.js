/*
 * study-core.js : 자동 동기화(학생 → 부모), 전체 백업/복원, 상태 표시, 서비스워커 등록.
 * - 로그인 화면 없음. config.js 의 syncUrl/token 이 비어 있으면 동기화만 꺼지고 나머지는 그대로 동작.
 * - 기존 localStorage 키(STORAGE_KEY)와 수동 JSON 복사/불러오기는 건드리지 않는다.
 * - 동기화 실패·오프라인 시 "__sync_pending" 표시를 남겨 두었다가 재연결 시 자동 재전송한다.
 */
(function () {
  "use strict";

  var SELF_SRC = (document.currentScript && document.currentScript.src) || "";
  var APP = window.STUDY_APP;
  if (!APP || !APP.storageKey) return;

  var CFG = window.STUDY_CONFIG || {};
  var SYNC_ON = !!(CFG.syncUrl && CFG.token);
  var PENDING_KEY = APP.storageKey + "__sync_pending";
  var LAST_OK_KEY = APP.storageKey + "__sync_last_ok";
  var BEFORE_RESTORE_KEY = APP.storageKey + "__before_restore";

  var flushTimer = null, retryTimer = null, pullTimer = null, busy = false;
  var pill = null;

  /* ---------- 공통 유틸 ---------- */
  function nowTs() { return Date.now(); }
  function pad(n) { return ("0" + n).slice(-2); }
  function fmtTime(ts) { var d = new Date(ts); return pad(d.getHours()) + ":" + pad(d.getMinutes()); }
  function todayStr() { var d = new Date(); return d.getFullYear() + pad(d.getMonth() + 1) + pad(d.getDate()); }

  function setStatus(text, tone) {
    if (!pill) return;
    pill.textContent = text;
    pill.style.background = tone === "ok" ? "#065f46" : tone === "err" ? "#9f1239" : "#334155";
  }

  function markPending() { try { localStorage.setItem(PENDING_KEY, "1"); } catch (e) { /* ignore */ } }
  function clearPending() { try { localStorage.removeItem(PENDING_KEY); } catch (e) { /* ignore */ } }
  function isPending() { try { return localStorage.getItem(PENDING_KEY) === "1"; } catch (e) { return false; } }
  function currentSnapshot() { try { return localStorage.getItem(APP.storageKey) || ""; } catch (e) { return ""; } }

  /* ---------- 학생 → 부모 전송 (student 모드) ---------- */
  function queueSync() {
    if (APP.mode !== "student" || !SYNC_ON) return;
    markPending();
    clearTimeout(flushTimer);
    flushTimer = setTimeout(flush, 2500); // 연속 입력은 2.5초 뒤 한 번만 전송
  }

  function flush() {
    if (!SYNC_ON || APP.mode !== "student") return;
    if (!isPending()) return;
    if (busy) return; // 전송 끝난 뒤 스냅샷 비교로 다시 보냄
    if (navigator.onLine === false) {
      setStatus("오프라인 · 기기에 저장됨 (연결되면 자동 전송)", "err");
      return;
    }

    var snapshot = currentSnapshot();
    var payload;
    try {
      payload = APP.buildPayload();
    } catch (e) {
      setStatus("동기화 데이터 생성 실패", "err");
      return;
    }
    payload.savedAt = nowTs();

    busy = true;
    setStatus("자동 동기화 중…");
    fetch(CFG.syncUrl, {
      method: "POST",
      headers: { "Content-Type": "text/plain;charset=utf-8" },
      body: JSON.stringify({ token: CFG.token, payload: payload })
    })
      .then(function (r) { return r.json(); })
      .then(function (res) {
        busy = false;
        if (!res || !res.ok) throw new Error((res && res.error) || "server");
        try { localStorage.setItem(LAST_OK_KEY, String(nowTs())); } catch (e) { /* ignore */ }
        if (currentSnapshot() === snapshot) {
          clearPending();
          setStatus("자동 동기화 완료 · " + fmtTime(nowTs()), "ok");
        } else {
          flush(); // 전송 도중 새로 입력된 내용이 있으면 한 번 더 보냄
        }
      })
      .catch(function () {
        busy = false;
        setStatus("동기화 대기 중 · 1분 뒤 재시도", "err");
        clearTimeout(retryTimer);
        retryTimer = setTimeout(flush, 60000);
      });
  }

  /* ---------- 부모 대시보드 가져오기 (parent 모드) ---------- */
  function pull() {
    if (!SYNC_ON || APP.mode !== "parent" || typeof APP.onRemote !== "function") return;
    if (navigator.onLine === false) {
      setStatus("오프라인 · 마지막 기록 표시 중", "err");
      return;
    }
    setStatus("기록 가져오는 중…");
    fetch(CFG.syncUrl + "?action=list&token=" + encodeURIComponent(CFG.token))
      .then(function (r) { return r.json(); })
      .then(function (res) {
        if (!res || !res.ok) throw new Error((res && res.error) || "server");
        APP.onRemote(Array.isArray(res.records) ? res.records : []);
        setStatus("자동 동기화 완료 · " + fmtTime(nowTs()), "ok");
      })
      .catch(function () {
        setStatus("자동 동기화 실패 · 수동 복원은 가능", "err");
      });
  }

  /* ---------- 전체 백업 / 복원 ---------- */
  function exportBackup() {
    var raw = currentSnapshot();
    if (!raw) {
      alert("백업할 기록이 아직 없습니다.");
      return;
    }
    var data;
    try { data = JSON.parse(raw); } catch (e) { alert("저장된 기록을 읽을 수 없어 백업하지 못했습니다."); return; }
    var out = {
      type: "study_backup_v1",
      app: APP.storageKey,
      exportedAt: new Date().toISOString(),
      data: data
    };
    var blob = new Blob([JSON.stringify(out)], { type: "application/json" });
    var url = URL.createObjectURL(blob);
    var a = document.createElement("a");
    a.href = url;
    a.download = (APP.backupName || "학습기록") + "_백업_" + todayStr() + ".json";
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 1500);
    setStatus("백업 파일을 저장했습니다", "ok");
  }

  function restoreFromFile(file) {
    var reader = new FileReader();
    reader.onload = function () {
      var obj;
      try { obj = JSON.parse(reader.result); } catch (e) { alert("백업 파일 형식이 올바르지 않습니다."); return; }
      if (!obj || obj.type !== "study_backup_v1" || !obj.data || obj.app !== APP.storageKey) {
        alert("이 앱의 백업 파일이 아닙니다.\n(학생 1·2·3, 부모용 백업은 각각 해당 앱에서 복원하세요.)");
        return;
      }
      if (!confirm("이 기기의 현재 기록을 백업 파일 내용으로 바꿉니다.\n(바꾸기 전 기록은 자동으로 한 번 보관됩니다.)\n계속할까요?")) return;
      try {
        var before = currentSnapshot();
        if (before) localStorage.setItem(BEFORE_RESTORE_KEY, before);
        localStorage.setItem(APP.storageKey, JSON.stringify(obj.data));
        if (APP.mode === "student") markPending(); // 복원한 내용도 부모 화면으로 보냄
      } catch (e) {
        alert("저장 공간 문제로 복원하지 못했습니다.");
        return;
      }
      location.reload();
    };
    reader.readAsText(file);
  }

  /* ---------- 하단 고정 바 UI (기존 화면 레이아웃을 건드리지 않음) ---------- */
  function buildBar() {
    var bar = document.createElement("div");
    bar.id = "study-core-bar";
    // 고정(fixed) 배치는 하단 메뉴를 가리므로, 페이지 맨 아래에 일반 배치하고 메뉴 높이만큼 여백을 둡니다.
    bar.setAttribute("style",
      "position:relative;margin:18px 12px 100px;display:flex;gap:6px;align-items:center;" +
      "justify-content:space-between;padding:8px 10px;border-radius:12px;" +
      "background:rgba(15,23,42,.95);color:#fff;font:12px -apple-system,'Apple SD Gothic Neo','Noto Sans KR',sans-serif;");

    pill = document.createElement("span");
    pill.setAttribute("style",
      "padding:3px 8px;border-radius:999px;background:#334155;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;min-width:0;");
    pill.textContent = SYNC_ON ? (APP.mode === "student" ? "자동 동기화 대기" : "기록 불러오는 중…") : "동기화 꺼짐 (config.js 설정 필요)";

    var btnStyle = "padding:5px 9px;border-radius:8px;border:1px solid #475569;background:#1e293b;color:#fff;font-size:12px;white-space:nowrap;";
    var btnBackup = document.createElement("button");
    btnBackup.type = "button";
    btnBackup.textContent = "전체 기록 백업";
    btnBackup.setAttribute("style", btnStyle);
    btnBackup.addEventListener("click", exportBackup);

    var btnRestore = document.createElement("button");
    btnRestore.type = "button";
    btnRestore.textContent = "복원";
    btnRestore.setAttribute("style", btnStyle);
    var fileInput = document.createElement("input");
    fileInput.type = "file";
    fileInput.accept = "application/json,.json";
    fileInput.style.display = "none";
    btnRestore.addEventListener("click", function () { fileInput.click(); });
    fileInput.addEventListener("change", function () {
      if (fileInput.files && fileInput.files[0]) restoreFromFile(fileInput.files[0]);
      fileInput.value = "";
    });

    var right = document.createElement("span");
    right.setAttribute("style", "display:flex;gap:6px;flex-shrink:0;");
    right.appendChild(btnBackup);
    right.appendChild(btnRestore);

    bar.appendChild(pill);
    bar.appendChild(right);
    bar.appendChild(fileInput);
    document.body.appendChild(bar);
  }

  /* ---------- 서비스워커 (오프라인 캐시 + 새 버전 자동 반영) ---------- */
  function registerSW() {
    if (!("serviceWorker" in navigator) || location.protocol === "file:") return;
    var swUrl = SELF_SRC ? new URL("../sw.js", SELF_SRC).href : "./sw.js";
    navigator.serviceWorker.register(swUrl).then(function (reg) {
      reg.update();
    }).catch(function () { /* 미지원·로컬 환경은 무시 */ });

    navigator.serviceWorker.addEventListener("controllerchange", function () {
      // 새 버전이 활성화되면 한 번만 새로고침 (기록은 이미 localStorage에 있음)
      if (sessionStorage.getItem("study-core-reloaded") === "1") return;
      sessionStorage.setItem("study-core-reloaded", "1");
      location.reload();
    });
  }

  /* ---------- 초기화 ---------- */
  function init() {
    buildBar();
    registerSW();

    window.addEventListener("online", function () {
      if (APP.mode === "student") flush();
      else pull();
    });
    document.addEventListener("visibilitychange", function () {
      if (document.visibilityState !== "visible") return;
      if (APP.mode === "student") { if (isPending()) flush(); }
      else pull();
    });

    if (SYNC_ON && APP.mode === "student" && isPending()) {
      setTimeout(flush, 1500); // 지난번 전송 실패분 재시도
    }
    if (SYNC_ON && APP.mode === "parent") {
      setTimeout(pull, 300);
      pullTimer = setInterval(pull, 5 * 60 * 1000);
    }
  }

  // 외부(앱 스크립트)에서 호출하는 API
  window.StudyCore = {
    queueSync: queueSync,
    flushNow: flush,
    pullNow: pull,
    exportBackup: exportBackup,
    syncEnabled: SYNC_ON
  };

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
  else init();
})();
