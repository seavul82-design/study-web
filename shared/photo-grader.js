/*
 * photo-grader.js : 사진 찍어 자동 채점 카드 (학생 1·2·3 공통)
 * - 사진은 브라우저에서 줄이고 압축한 뒤 /api/grade-photo 로 보냅니다. 원본 사진은 저장하지 않습니다.
 * - 결과 확인: 문항마다 "읽은 답"을 보여 주고, 학생이 ✅ 맞아요 / ✏️ 답이 달라요 로 확인합니다.
 *   답을 고치면 /api/regrade 로 그 문항만 다시 판정합니다.
 * - 저장: 학생이 확인한 문항만 onSave() 로 넘깁니다. 확인하지 않은 △·★는 저장하지 않습니다.
 * - 설정(config.js 의 gradeUrl)이 없거나 오류가 나면 수동 기록 · 제미나이 질문 복사로 안내합니다.
 * - API 키는 이 파일에 없습니다. 키는 Worker 환경변수에만 있습니다.
 */
(function () {
  "use strict";

  var CFG = window.STUDY_CONFIG || {};
  var MAX_BYTES = 1.5 * 1024 * 1024;
  var SUBJECTS = ["자동 감지", "수학", "영어", "국어", "과학", "사회", "역사"];
  var activeDateSetter = null;

  function kstDate(offsetDays) {
    var d = new Date(Date.now() + 9 * 3600 * 1000 + (offsetDays || 0) * 86400000);
    return d.toISOString().slice(0, 10);
  }

  function esc(s) {
    return String(s == null ? "" : s)
      .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
  }

  /* 사진 줄이기 · 고화질 JPEG 압축 (긴 변 1920px, 0.85 → 1600px, 0.75 → 1280px, 0.65) */
  function compress(file) {
    var url = URL.createObjectURL(file);
    var steps = [
      { maxSide: 1920, quality: 0.85 },
      { maxSide: 1600, quality: 0.75 },
      { maxSide: 1280, quality: 0.65 }
    ];
    return new Promise(function (resolve, reject) {
      var img = new Image();
      img.onload = function () {
        var attempt = 0;
        (function tryOnce() {
          var st = steps[attempt];
          var scale = Math.min(1, st.maxSide / Math.max(img.naturalWidth, img.naturalHeight));
          var w = Math.max(1, Math.round(img.naturalWidth * scale));
          var h = Math.max(1, Math.round(img.naturalHeight * scale));
          var canvas = document.createElement("canvas");
          canvas.width = w; canvas.height = h;
          var ctx = canvas.getContext("2d");
          ctx.fillStyle = "#ffffff";
          ctx.fillRect(0, 0, w, h);
          ctx.drawImage(img, 0, 0, w, h);
          canvas.toBlob(function (blob) {
            if (!blob) { URL.revokeObjectURL(url); return reject(new Error("compress")); }
            if (blob.size <= MAX_BYTES) { URL.revokeObjectURL(url); return resolve(blob); }
            attempt++;
            if (attempt >= steps.length) { URL.revokeObjectURL(url); return reject(new Error("too_large")); }
            tryOnce();
          }, "image/jpeg", st.quality);
        })();
      };
      img.onerror = function () { URL.revokeObjectURL(url); reject(new Error("image")); };
      img.src = url;
    });
  }

  function blobToBase64(blob) {
    return new Promise(function (resolve, reject) {
      var reader = new FileReader();
      reader.onload = function () { resolve(String(reader.result).split(",")[1] || ""); };
      reader.onerror = function () { reject(new Error("read")); };
      reader.readAsDataURL(blob);
    });
  }

  function postJson(url, body, ms) {
    var ctl = new AbortController();
    var timer = setTimeout(function () { ctl.abort(); }, ms);
    return fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: ctl.signal
    }).then(function (res) {
      return res.json().catch(function () { return { ok: false, code: "bad_response" }; });
    }).catch(function (err) {
      return { ok: false, code: err && err.name === "AbortError" ? "timeout" : "network",
        message: "인터넷 연결이나 서버 문제로 처리하지 못했습니다." };
    }).then(function (j) { clearTimeout(timer); return j; });
  }

  var daySchemaCache = {};

  function fetchDaySchema(student, dateStr) {
    if (!CFG.syncUrl || !CFG.token) return Promise.resolve("");
    var key = dateStr + "|" + student;
    if (Object.prototype.hasOwnProperty.call(daySchemaCache, key)) {
      return Promise.resolve(daySchemaCache[key]);
    }
    var ctl = new AbortController();
    var timer = setTimeout(function () { ctl.abort(); }, 4500);
    var url = CFG.syncUrl + "?action=day_schema&student=" + encodeURIComponent(student) +
      "&date=" + encodeURIComponent(dateStr) + "&token=" + encodeURIComponent(CFG.token);
    return fetch(url, { signal: ctl.signal })
      .then(function (r) { return r.json(); })
      .then(function (j) {
        clearTimeout(timer);
        var txt = (j && j.ok && j.hasSchema && j.text) ? String(j.text) : "";
        daySchemaCache[key] = txt;
        return txt;
      })
      .catch(function () { clearTimeout(timer); return ""; });
  }

  function requestGrade(student, subject, image, daySchema) {
    var payload = {
      student: student, subject: subject === "자동 감지" ? "" : subject, image: image, mime: "image/jpeg"
    };
    if (daySchema) payload.daySchema = daySchema;
    return postJson(CFG.gradeUrl, payload, 45000).then(function (j) {
      if (!j || !j.ok) return j;
      return j;
    });
  }

  // 학생이 고친 답 하나만 다시 판정 (사진 없이 문제 내용 + 학생 답)
  function regradeUrl() {
    return CFG.gradeUrl ? CFG.gradeUrl.replace("/api/grade-photo", "/api/regrade") : "";
  }
  function similarUrl() {
    return CFG.gradeUrl ? CFG.gradeUrl.replace("/api/grade-photo", "/api/similar") : "";
  }

  function mount(opts) {
    var box = opts.container;
    if (!box) return;
    var enabled = !!CFG.gradeUrl;
    var todayInit = kstDate(0);
    var state = { blob: null, previewUrl: null, busy: false, result: null, subject: "", studyDate: todayInit, extraMode: false, saved: false };

    box.innerHTML =
      '<div class="bg-white rounded-xl border border-slate-200 p-3.5 space-y-3" id="pg-card">' +
        '<div class="flex items-center justify-between">' +
          '<h2 class="text-sm font-bold text-slate-800">📸 사진 찍어 자동 채점</h2>' +
          '<span class="text-[11px] text-slate-500">문제 풀이를 찍으면 O · △ · ★ 로 채점</span>' +
        '</div>' +
        '<div class="rounded-lg bg-slate-50 border border-slate-200 p-2 space-y-1.5">' +
          '<div class="flex items-center gap-1.5">' +
            '<span class="text-[11px] font-bold text-slate-700 shrink-0">학습 날짜</span>' +
            '<button id="pg-date-today" type="button" class="text-[11px] font-bold px-2 py-1 rounded-md bg-slate-800 text-white active:scale-95">오늘</button>' +
            '<button id="pg-date-yest" type="button" class="text-[11px] font-bold px-2 py-1 rounded-md bg-white border border-slate-200 text-slate-700 active:scale-95">어제</button>' +
            '<input id="pg-date" type="date" value="' + todayInit + '" max="' + todayInit + '" aria-label="학습지 날짜" class="flex-1 min-w-0 text-xs bg-white border border-slate-200 rounded-md px-2 py-1 text-slate-800" />' +
          '</div>' +
          '<div class="flex items-center gap-1.5 pt-1 border-t border-slate-200/70">' +
            '<span class="text-[11px] font-bold text-slate-700 shrink-0">자료 구분</span>' +
            '<button id="pg-mode-regular" type="button" class="flex-1 text-[11px] font-bold px-2 py-1 rounded-md bg-slate-800 text-white active:scale-95">정규 학습지</button>' +
            '<button id="pg-mode-extra" type="button" class="flex-1 text-[11px] font-bold px-2 py-1 rounded-md bg-white border border-slate-200 text-slate-700 active:scale-95">추가 자율 풀이 (문제집)</button>' +
          '</div>' +
          '<p id="pg-date-hint" class="hidden text-[11px] font-semibold text-amber-800 bg-amber-50 border border-amber-200 rounded-md px-2 py-1"></p>' +
          '<p id="pg-extra-hint" class="hidden text-[11px] font-semibold text-violet-800 bg-violet-50 border border-violet-200 rounded-md px-2 py-1">📚 별도 문제집·학교 프린트 자율 풀이 모드 · 정규 학습지 상금과 별도로 기록됩니다.</p>' +
        '</div>' +
        '<div class="grid grid-cols-3 gap-2">' +
          '<button id="pg-cam-open" type="button" class="text-xs font-bold text-white bg-slate-800 rounded-lg py-2.5 active:scale-95">📷 카메라로 찍기</button>' +
          '<label class="text-center text-xs font-bold text-slate-800 bg-slate-100 rounded-lg py-2.5 cursor-pointer active:scale-95">카메라 앱으로' +
            '<input id="pg-cam" type="file" accept="image/*" capture="environment" class="hidden" /></label>' +
          '<label class="text-center text-xs font-bold text-slate-800 bg-slate-100 rounded-lg py-2.5 cursor-pointer active:scale-95">앨범에서 고르기' +
            '<input id="pg-album" type="file" accept="image/*" class="hidden" /></label>' +
        '</div>' +
        '<p class="text-[10px] text-slate-500">💡 한 번에 1쪽씩, 밝은 곳에서 글자가 선명하게 수직으로 찍으면 인식률이 가장 높아요.</p>' +
        '<img id="pg-preview" alt="" class="hidden w-full max-h-64 object-contain rounded-lg border border-slate-200 bg-slate-50" />' +
        '<div class="flex gap-2">' +
          '<select id="pg-subject" class="text-xs bg-slate-50 border border-slate-200 rounded-lg px-2.5 py-2">' +
            SUBJECTS.map(function (s) { return '<option value="' + esc(s) + '">' + esc(s) + '</option>'; }).join("") +
          '</select>' +
          '<button id="pg-go" type="button" disabled class="flex-1 text-xs font-bold text-white bg-blue-700 rounded-lg py-2 disabled:opacity-40 active:scale-95">AI 자동 채점하기</button>' +
        '</div>' +
        '<p id="pg-status" class="text-[11px] text-slate-500"></p>' +
        '<div id="pg-result" class="space-y-2"></div>' +
      '</div>';

    var camInput = box.querySelector("#pg-cam");
    var albumInput = box.querySelector("#pg-album");
    var preview = box.querySelector("#pg-preview");
    var goBtn = box.querySelector("#pg-go");
    var statusEl = box.querySelector("#pg-status");
    var resultEl = box.querySelector("#pg-result");
    var dateInput = box.querySelector("#pg-date");
    var dateTodayBtn = box.querySelector("#pg-date-today");
    var dateYestBtn = box.querySelector("#pg-date-yest");
    var dateHintEl = box.querySelector("#pg-date-hint");
    var modeRegBtn = box.querySelector("#pg-mode-regular");
    var modeExtraBtn = box.querySelector("#pg-mode-extra");
    var extraHintEl = box.querySelector("#pg-extra-hint");

    function updateModeUI() {
      var onCls = "flex-1 text-[11px] font-bold px-2 py-1 rounded-md bg-slate-800 text-white active:scale-95";
      var onExtraCls = "flex-1 text-[11px] font-bold px-2 py-1 rounded-md bg-violet-700 text-white active:scale-95";
      var offCls = "flex-1 text-[11px] font-bold px-2 py-1 rounded-md bg-white border border-slate-200 text-slate-700 active:scale-95";
      modeRegBtn.className = state.extraMode ? offCls : onCls;
      modeExtraBtn.className = state.extraMode ? onExtraCls : offCls;
      if (state.extraMode) extraHintEl.classList.remove("hidden");
      else extraHintEl.classList.add("hidden");
    }
    modeRegBtn.addEventListener("click", function () { state.extraMode = false; updateModeUI(); });
    modeExtraBtn.addEventListener("click", function () { state.extraMode = true; updateModeUI(); });
    updateModeUI();

    function updateDateUI() {
      var curToday = kstDate(0);
      var curYest = kstDate(-1);
      dateInput.max = curToday;
      dateInput.value = state.studyDate;
      var activeCls = "text-[11px] font-bold px-2 py-1 rounded-md bg-slate-800 text-white active:scale-95";
      var idleCls = "text-[11px] font-bold px-2 py-1 rounded-md bg-white border border-slate-200 text-slate-700 active:scale-95";
      dateTodayBtn.className = state.studyDate === curToday ? activeCls : idleCls;
      dateYestBtn.className = state.studyDate === curYest ? activeCls : idleCls;
      if (state.studyDate < curToday) {
        dateHintEl.textContent = "📅 지난 학습지 (" + state.studyDate + ") 채점 모드 · 오답·습관체크는 해당 날짜로 기록되며, 상금은 부모님 예외 인정 시 반영됩니다.";
        dateHintEl.classList.remove("hidden");
      } else {
        dateHintEl.classList.add("hidden");
      }
    }

    function setStudyDate(dateStr, scroll) {
      var curToday = kstDate(0);
      var d = /^\d{4}-\d{2}-\d{2}$/.test(String(dateStr || "")) ? String(dateStr) : curToday;
      if (d > curToday) d = curToday;
      state.studyDate = d;
      updateDateUI();
      if (scroll) {
        var card = box.querySelector("#pg-card");
        if (card && card.scrollIntoView) card.scrollIntoView({ behavior: "smooth", block: "start" });
        setStatus(d + " 학습지 채점이 선택되었습니다. 풀이를 찍어 주세요.", "ok");
      }
    }

    dateTodayBtn.addEventListener("click", function () { setStudyDate(kstDate(0)); });
    dateYestBtn.addEventListener("click", function () { setStudyDate(kstDate(-1)); });
    dateInput.addEventListener("change", function () { setStudyDate(dateInput.value); });
    activeDateSetter = setStudyDate;
    updateDateUI();

    if (!enabled) {
      statusEl.textContent = "자동 채점 서버가 아직 연결되지 않았습니다. 사진은 찍어 두고, 아래 방법으로 기록하세요.";
      statusEl.className = "text-[11px] text-amber-700";
    }

    function setStatus(text, tone) {
      statusEl.textContent = text;
      statusEl.className = "text-[11px] " + (tone === "err" ? "text-rose-700" : tone === "ok" ? "text-emerald-700" : "text-slate-500");
    }

    function showFallback(message) {
      setStatus(message, "err");
      resultEl.innerHTML =
        '<div class="flex gap-2">' +
          '<button type="button" id="pg-manual" class="flex-1 text-xs font-bold text-slate-800 bg-slate-100 rounded-lg py-2 active:scale-95">직접 오답 기록하기</button>' +
          '<button type="button" id="pg-copy" class="flex-1 text-xs font-bold text-slate-800 bg-slate-100 rounded-lg py-2 active:scale-95">제미나이 질문 복사</button>' +
        '</div>';
      resultEl.querySelector("#pg-manual").onclick = function () { if (opts.onManual) opts.onManual(); };
      resultEl.querySelector("#pg-copy").onclick = function () { if (opts.onFallback) opts.onFallback(); };
    }

    function onPicked(file) {
      if (!file) return;
      state.result = null;
      state.saved = false;
      resultEl.innerHTML = "";
      setStatus("사진을 줄이는 중…");
      compress(file).then(function (blob) {
        state.blob = blob;
        if (state.previewUrl) URL.revokeObjectURL(state.previewUrl);
        state.previewUrl = URL.createObjectURL(blob);
        preview.src = state.previewUrl;
        preview.classList.remove("hidden");
        goBtn.disabled = !enabled;
        setStatus(enabled ? "준비됨. [AI 자동 채점하기]를 눌러 주세요." : "사진은 준비됐습니다. 자동 채점 서버 연결 후 사용할 수 있어요.", enabled ? "ok" : "");
      }).catch(function (err) {
        state.blob = null;
        goBtn.disabled = true;
        setStatus(err && err.message === "too_large" ? "사진이 너무 큽니다. 조금 가까이서 다시 찍어 주세요." : "사진을 읽지 못했습니다. 다른 사진을 골라 주세요.", "err");
      });
    }

    camInput.addEventListener("change", function () { onPicked(camInput.files[0]); camInput.value = ""; });
    albumInput.addEventListener("change", function () { onPicked(albumInput.files[0]); albumInput.value = ""; });

    box.querySelector("#pg-cam-open").addEventListener("click", function () {
      if (!window.CameraCapture || !window.CameraCapture.supported()) {
        setStatus("이 기기에서는 앱 안 카메라를 쓸 수 없습니다. '카메라 앱으로' 찍어 주세요.", "err");
        return;
      }
      window.CameraCapture.open({
        onCapture: function (blob) { onPicked(blob); },
        onError: function (reason) {
          setStatus(reason === "denied"
            ? "카메라 권한이 꺼져 있습니다. 허용하거나 '카메라 앱으로' 찍어 주세요."
            : "카메라를 열지 못했습니다. '카메라 앱으로' 찍어 주세요.", "err");
        }
      });
    });

    goBtn.addEventListener("click", function () {
      if (!state.blob || state.busy || !enabled) return;
      state.busy = true;
      goBtn.disabled = true;
      goBtn.textContent = "채점 중… (10~20초)";
      setStatus("서버에서 채점하고 있습니다. 잠시만 기다려 주세요.");
      resultEl.innerHTML = "";
      state.subject = box.querySelector("#pg-subject").value;
      var targetDate = state.studyDate || kstDate(0);
      var targetExtra = !!state.extraMode;
      var schemaPromise = targetExtra ? Promise.resolve("") : fetchDaySchema(opts.student, targetDate);
      Promise.all([blobToBase64(state.blob), schemaPromise]).then(function (pair) {
        return requestGrade(opts.student, state.subject, pair[0], pair[1]);
      }).then(function (j) {
        state.busy = false;
        goBtn.disabled = false;
        goBtn.textContent = "AI 자동 채점하기";
        if (!j || !j.ok || !j.result) {
          showFallback((j && j.message) || "자동 채점에 실패했습니다. 수동으로 기록하거나 제미나이 앱에 질문해 주세요.");
          return;
        }
        renderResult(j.result, targetDate, targetExtra);
      });
    });

    /* ---------- 결과 확인 ---------- */

    // 항목 상태
    //  auto      : 맞음(O)이고 확신도가 높음/보통 → 확인 없이 맞은 것으로 처리
    //  pending   : 확인 필요 (아직 저장 안 됨)
    //  confirmed : 학생이 "맞아요" 로 확인 (AI 판정 그대로 저장)
    //  corrected : 학생이 답을 고쳐 다시 판정 (새 판정으로 저장)
    function initItems(r) {
      return r.items.map(function (it) {
        var auto = it.result === "O" && it.confidence !== "낮음";
        return {
          no: it.no, problem: it.problem || "", conceptCode: it.conceptCode,
          studentAnswer: it.studentAnswer || "판독불가", confidence: it.confidence || "보통",
          result: it.result, explanation: it.explanation,
          level: ["L1", "L2", "L3"].indexOf(it.level) >= 0 ? it.level : "L1",
          subject: it.subject || r.subject, printed: it.printed === true,
          correctAnswer: it.correctAnswer || "", corrected: false,
          status: auto ? "auto" : "pending", editing: false, busy: false, error: ""
        };
      });
    }

    function renderResult(r, targetDate, isExtra) {
      state.result = {
        subject: r.subject, summary: r.summary, needsVideo: r.needsVideo, videoTopic: r.videoTopic,
        items: initItems(r), checklist: r.checklist || null,
        studyDate: targetDate || state.studyDate || kstDate(0),
        extraMode: !!isExtra
      };
      state.saved = false;
      setStatus("채점 완료. 읽은 답을 확인해 주세요.", "ok");
      drawResult();
      fetchReward();
      saveChecklist(state.result);
    }

    // 습관 체크리스트(5항목 × 2점 = 10점): 사진에 체크박스가 보일 때만 저장합니다. 부모가 정정한 값은 덮어쓰지 않습니다.
    function saveChecklist(R) {
      var C = R && R.checklist;
      if (!C || !C.visible || !CFG.syncUrl || !CFG.token) return;
      var targetDate = (R && R.studyDate) || kstDate(0);
      var dateLabel = targetDate !== kstDate(0) ? targetDate + " " : "오늘 ";
      fetch(CFG.syncUrl, {
        method: "POST",
        headers: { "Content-Type": "text/plain;charset=utf-8" },
        body: JSON.stringify({ token: CFG.token, action: "checklist_save", student: opts.student, date: targetDate, items: C.items })
      }).then(function (res) { return res.json(); })
        .then(function (j) {
          if (j && j.ok) setStatus(dateLabel + "습관 체크 " + (C.score || 0) + "/10 점 기록 (AI 인식, 부모 확인 가능)", "ok");
        })
        .catch(function () { /* 저장 실패해도 채점 결과는 그대로 보입니다 */ });
    }

    // 획득 상금 총액은 서버(Apps Script)에서만 계산합니다. 문항별 금액은 받지 않습니다.
    function fetchReward() {
      var R = state.result;
      if (!R || !CFG.syncUrl || !CFG.token) { R.rewardTotal = 0; drawResult(); return; }
      R.rewardTotal = null;
      drawResult();
      var targetDate = R.studyDate || kstDate(0);
      fetch(CFG.syncUrl, {
        method: "POST",
        headers: { "Content-Type": "text/plain;charset=utf-8" },
        body: JSON.stringify({
          token: CFG.token, action: "grade_reward", student: opts.student, date: targetDate, subject: R.subject,
          extraMode: !!R.extraMode,
          items: R.items.map(function (it) { return { no: it.no, result: it.result, level: it.level, subject: it.subject, printed: it.printed === true, concept: it.conceptCode || "" }; })
        })
      }).then(function (res) { return res.json(); })
        .then(function (j) {
          if (state.result !== R) return;
          R.rewardTotal = j && j.ok ? j.batchEarned : 0;
          R.late = !!(j && j.ok && j.late);
          drawResult();
        })
        .catch(function () {
          if (state.result !== R) return;
          R.rewardTotal = 0;
          drawResult();
        });
    }

    function won(n) {
      return (Math.round(Number(n) || 0)).toLocaleString("ko-KR") + "원";
    }

    function badgeCls(res) {
      return res === "O" ? "bg-emerald-100 text-emerald-800" : res === "★" ? "bg-amber-100 text-amber-900" : "bg-sky-100 text-sky-900";
    }

    function drawResult() {
      var R = state.result;
      if (!R) return;
      var items = R.items;
      var correct = items.filter(function (it) { return it.result === "O"; }).length;
      var earned = R.rewardTotal;
      var pendingCount = items.filter(function (it) { return it.status === "pending" && it.result !== "O"; }).length;
      var saveCount = items.filter(function (it) { return (it.status === "confirmed" || it.status === "corrected") && it.result !== "O"; }).length;

      var rows = items.map(function (it, idx) {
        var statusText = {
          auto: "맞음 (확인 없이 저장 안 함)",
          pending: "확인 필요 · 저장 안 됨",
          confirmed: "확인됨 · 저장 대상",
          corrected: "정정됨 · 저장 대상"
        }[it.status];
        var statusCls = it.status === "pending" ? "text-rose-700" : it.status === "corrected" ? "text-violet-700" : "text-slate-500";

        var actions = "";
        if (it.status === "pending" && !it.editing) {
          actions =
            '<div class="flex gap-2 mt-2">' +
              '<button type="button" data-act="ok" data-idx="' + idx + '" class="flex-1 text-xs font-bold text-emerald-800 bg-emerald-50 border border-emerald-200 rounded-lg py-1.5 active:scale-95">✅ 맞아요</button>' +
              '<button type="button" data-act="edit" data-idx="' + idx + '" class="flex-1 text-xs font-bold text-slate-800 bg-slate-100 rounded-lg py-1.5 active:scale-95">✏️ 답이 달라요</button>' +
            '</div>';
        }
        if (it.editing) {
          actions =
            '<div class="mt-2 space-y-1.5">' +
              '<input type="text" data-field="answer" data-idx="' + idx + '" value="' + esc(it.studentAnswer) + '" placeholder="학생이 실제로 쓴 답" class="w-full text-xs bg-slate-50 border border-slate-200 rounded-lg px-2.5 py-2" />' +
              '<div class="flex gap-2">' +
                '<button type="button" data-act="regrade" data-idx="' + idx + '" ' + (it.busy ? "disabled" : "") + ' class="flex-1 text-xs font-bold text-white bg-blue-700 rounded-lg py-1.5 disabled:opacity-40 active:scale-95">' + (it.busy ? "다시 판정 중…" : "이 답으로 다시 판정") + '</button>' +
                '<button type="button" data-act="cancel" data-idx="' + idx + '" class="text-xs font-bold text-slate-700 bg-slate-100 rounded-lg px-3 py-1.5 active:scale-95">취소</button>' +
              '</div>' +
            '</div>';
        }
        var conf = it.confidence === "낮음" ? '<span class="text-[10px] font-bold px-1.5 py-0.5 rounded bg-amber-100 text-amber-900">읽기 어려움</span>' : "";
        var errLine = it.error ? '<p class="text-[11px] text-rose-700 mt-1">' + esc(it.error) + '</p>' : "";
        var simBlock = "";
        if (it.result !== "O" && it.problem) {
          if (it.similar) {
            simBlock = '<div class="mt-2 p-2 rounded-lg bg-indigo-50 border border-indigo-100">' +
              '<p class="text-[10px] font-bold text-indigo-800">비슷한 연습 문제</p>' +
              '<p class="text-xs text-slate-800 mt-1 break-words">' + esc(it.similar.question) + '</p>' +
              '<details class="mt-1.5"><summary class="text-[11px] font-bold text-indigo-700 cursor-pointer">정답·풀이 보기</summary>' +
                '<p class="text-[11px] text-slate-800 mt-1">정답: <strong>' + esc(it.similar.answer) + '</strong></p>' +
                '<p class="text-[11px] text-slate-600 mt-0.5 break-words">' + esc(it.similar.explanation) + '</p>' +
              '</details>' +
            '</div>';
          } else {
            simBlock = '<button type="button" data-act="similar" data-idx="' + idx + '" ' + (it.similarBusy ? "disabled" : "") + ' class="mt-2 w-full text-xs font-bold text-indigo-800 bg-indigo-50 border border-indigo-200 rounded-lg py-1.5 disabled:opacity-40 active:scale-95">' + (it.similarBusy ? "연습 문제 만드는 중…" : "🔁 비슷한 문제 풀어 보기") + '</button>' +
              (it.similarError ? '<p class="text-[11px] text-rose-700 mt-1">' + esc(it.similarError) + '</p>' : "");
          }
        }

        return '<div class="p-2.5 rounded-lg border ' + (it.status === "pending" ? "border-rose-200 bg-rose-50/40" : "border-slate-200 bg-white") + '">' +
          '<div class="flex items-center gap-1.5 flex-wrap">' +
            '<span class="text-xs font-extrabold px-1.5 py-0.5 rounded ' + badgeCls(it.result) + '">' + esc(it.result) + '</span>' +
            '<span class="text-xs font-bold text-slate-800">' + esc(it.no) + '번</span>' +
            '<span class="text-[10px] font-semibold px-1.5 py-0.5 rounded bg-slate-100 text-slate-600">' + esc(it.subject) + ' · ' + esc(it.level) + '</span>' +
            '<span class="text-[11px] font-mono text-slate-500">' + esc(it.conceptCode) + '</span>' + conf +
          '</div>' +
          '<p class="text-[11px] text-slate-700 mt-1">읽은 답: <strong>' + esc(it.studentAnswer) + '</strong>' + (it.correctAnswer ? ' · 정답: <strong class="text-emerald-700">' + esc(it.correctAnswer) + '</strong>' : '') + '</p>' +
          '<p class="text-[11px] text-slate-600 mt-0.5 break-words">' + esc(it.explanation) + '</p>' +
          '<p class="text-[10px] font-semibold mt-1 ' + statusCls + '">' + statusText + '</p>' +
          actions + simBlock + errLine +
        '</div>';
      }).join("");

      var saveBlock;
      if (state.saved) {
        saveBlock = '<p class="text-[11px] text-emerald-700 font-semibold">저장했습니다. 오답 기록장과 오늘 타임라인에 반영됩니다.</p>';
      } else {
        saveBlock =
          (pendingCount ? '<p class="text-[11px] text-rose-700 font-semibold">확인 필요 ' + pendingCount + '개는 저장되지 않습니다. 확인하거나 답을 고쳐 주세요.</p>' : "") +
          (saveCount
            ? '<button type="button" id="pg-save" class="w-full text-xs font-bold text-white bg-slate-800 rounded-lg py-2.5 active:scale-95">확인한 오답 ' + saveCount + '개 저장</button>'
            : (pendingCount ? "" : (earned > 0
                ? '<button type="button" id="pg-save" class="w-full text-xs font-bold text-white bg-slate-800 rounded-lg py-2.5 active:scale-95">채점 결과 저장하기</button>'
                : '<p class="text-[11px] text-emerald-700 font-semibold">저장할 오답이 없어요.</p>')));
      }

      var studyDate = R.studyDate || kstDate(0);
      var isPast = studyDate !== kstDate(0);
      var lateMsg = isPast
        ? "지난 날짜 학습지 채점입니다. 상금은 부모 화면에서 '예외 인정' 시 반영됩니다 (해설·오답 저장 정상)."
        : "마감 시간이 지나 이번 채점은 상금 0원입니다 (해설·복습은 정상)";

      resultEl.innerHTML =
        '<div class="rounded-xl bg-amber-50 border border-amber-200 p-4 text-center">' +
          '<p class="text-[11px] font-bold text-amber-800">' + (isPast ? esc(studyDate) + ' 지난 학습지 상금' : '이번 채점 획득 상금') + '</p>' +
          (R.late ? '<p class="text-[11px] font-semibold text-rose-700 mt-1">' + lateMsg + '</p>' : '') +
          '<p class="text-3xl font-extrabold text-amber-900 mt-1" id="pg-earned">' + (R.rewardTotal == null ? "계산 중…" : won(earned)) + '</p>' +
        '</div>' +
        '<div class="rounded-lg bg-slate-50 border border-slate-200 p-2.5">' +
          '<div class="flex items-center justify-between"><span class="text-xs font-bold text-slate-800">' + esc(R.subject) + '</span><span class="text-[11px] font-mono text-slate-500">' + esc(studyDate) + (isPast ? ' · 지난 학습지' : '') + '</span></div>' +
          '<p class="text-[11px] text-slate-600 mt-1">' + esc(R.summary) + '</p>' +
          (R.needsVideo && R.videoTopic ? '<p class="text-[11px] text-indigo-700 mt-1">개념 보충 추천: ' + esc(R.videoTopic) + '</p>' : '') +
        '</div>' +
        rows +
        saveBlock +
        '<p class="text-[10px] text-slate-400">사진은 저장되지 않고, 확인한 결과 글만 저장됩니다.</p>';

      resultEl.querySelectorAll("[data-act]").forEach(function (btn) {
        btn.addEventListener("click", function () { onAction(btn.dataset.act, Number(btn.dataset.idx)); });
      });
      var saveBtn = resultEl.querySelector("#pg-save");
      if (saveBtn) saveBtn.addEventListener("click", saveConfirmed);
    }

    function onAction(act, idx) {
      var it = state.result.items[idx];
      if (act === "ok") {
        it.status = "confirmed";
      } else if (act === "edit") {
        it.editing = true;
      } else if (act === "cancel") {
        it.editing = false;
        it.error = "";
      } else if (act === "similar") {
        fetchSimilar(it);
        return;
      } else if (act === "regrade") {
        var input = resultEl.querySelector('input[data-idx="' + idx + '"]');
        var newAnswer = input ? input.value.trim() : "";
        if (!newAnswer) { it.error = "답을 입력해 주세요."; drawResult(); return; }
        if (!it.problem) { it.error = "문제 내용을 읽지 못해 다시 판정할 수 없습니다. '맞아요'나 직접 기록을 이용해 주세요."; drawResult(); return; }
        regradeItem(it, newAnswer);
        return;
      }
      drawResult();
    }

    function fetchSimilar(it) {
      it.similarBusy = true; it.similarError = ""; drawResult();
      postJson(similarUrl(), {
        student: opts.student,
        subject: it.subject || "",
        conceptCode: it.conceptCode || "",
        level: it.level || "",
        problem: it.problem
      }, 30000).then(function (j) {
        it.similarBusy = false;
        if (!j || !j.ok || !j.result) {
          it.similarError = (j && j.message) || "연습 문제를 만들지 못했습니다. 다시 눌러 주세요.";
        } else {
          it.similar = j.result;
        }
        drawResult();
      });
    }

    function regradeItem(it, newAnswer) {
      it.busy = true; it.error = ""; drawResult();
      postJson(regradeUrl(), {
        student: opts.student,
        subject: state.subject === "자동 감지" ? "" : state.subject,
        items: [{ no: it.no, problem: it.problem, studentAnswer: newAnswer }]
      }, 30000).then(function (j) {
        it.busy = false;
        if (!j || !j.ok || !j.results || !j.results[0]) {
          it.error = (j && j.message) || "다시 판정하지 못했습니다. 잠시 후 다시 해 주세요.";
          drawResult();
          return;
        }
        var res = j.results[0];
        it.studentAnswer = newAnswer;
        it.result = res.result;
        it.explanation = res.explanation;
        it.correctAnswer = res.correctAnswer;
        it.corrected = true;
        it.status = "corrected";
        it.editing = false;
        fetchReward();
      });
    }

    function saveConfirmed() {
      var R = state.result;
      if (!R || state.saved) return;
      var chosen = R.items.filter(function (it) {
        return (it.status === "confirmed" || it.status === "corrected") && it.result !== "O";
      });
      var correct = R.items.filter(function (it) { return it.result === "O"; }).length;
      var earned = R.rewardTotal || 0;
      if (!chosen.length && earned <= 0) { setStatus("저장할 내용이 없습니다.", "err"); return; }
      var studyDate = R.studyDate || kstDate(0);
      var isPast = studyDate !== kstDate(0);
      try {
        if (opts.onSave) opts.onSave({
          studyDate: studyDate,
          subject: R.subject,
          summary: R.summary,
          totalCount: R.items.length,
          correctCount: correct,
          earned: earned,
          items: chosen.map(function (it) {
            return {
              no: it.no,
              result: it.result,
              conceptCode: it.conceptCode,
              explanation: (it.corrected ? "(학생 정정) " : "") + it.explanation
            };
          })
        });
        state.saved = true;
        drawResult();
        setStatus((isPast ? studyDate + " 학습지 결과를 " : "") + "오답 기록장과 오늘 타임라인에 저장했습니다.", "ok");
      } catch (e) {
        setStatus("저장하지 못했습니다. 다시 눌러 주세요.", "err");
      }
    }
  }

  window.PhotoGrader = {
    mount: mount,
    compress: compress,
    blobToBase64: blobToBase64,
    setDate: function (dateStr, scroll) { if (activeDateSetter) activeDateSetter(dateStr, scroll); }
  };
})();
