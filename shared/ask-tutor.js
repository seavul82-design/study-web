/*
 * ask-tutor.js : "모르는 거 질문하기" (학생 1·2·3 공통)
 * - 입력 3가지: 음성(브라우저 음성 인식), 사진(압축 후 전송), 글(직접 입력). 조합 가능.
 * - 서버 주소는 config.js 의 askUrl. API 키는 이 파일에 없습니다.
 * - 질문 기록은 기기 안(localStorage)에만 저장합니다. 사진 원본은 저장하지 않습니다.
 *   키: <storageKey>__questions (기존 STORAGE_KEY 는 바꾸지 않음)
 * - 실패하면 제미나이 앱용 질문 문장 복사로 자연스럽게 넘어갑니다.
 */
(function () {
  "use strict";

  var MAX_LOG = 50;
  var SUBJECTS = ["자동 감지", "수학", "영어", "국어", "과학", "사회", "역사"];

  function esc(s) {
    return String(s == null ? "" : s)
      .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
  }

  function logKey(storageKey) { return storageKey + "__questions"; }

  function readLog(storageKey) {
    try {
      var raw = localStorage.getItem(logKey(storageKey));
      var arr = raw ? JSON.parse(raw) : [];
      return Array.isArray(arr) ? arr : [];
    } catch (e) { return []; }
  }

  function writeLog(storageKey, arr) {
    try {
      localStorage.setItem(logKey(storageKey), JSON.stringify(arr.slice(0, MAX_LOG)));
      return true;
    } catch (e) { return false; }
  }

  // 부모 화면 동기화에 넣을 최근 질문 (사진 제외, 요약만)
  function recentForSync(storageKey, student) {
    return readLog(storageKey).slice(0, 20).map(function (q) {
      return {
        date: q.date, subject: q.subject, conceptCode: q.conceptCode,
        question: String(q.question || "").slice(0, 200),
        hasPhoto: !!q.hasPhoto,
        answerSummary: String(q.answer || "").slice(0, 120)
      };
    });
  }

  function askServer(url, payload) {
    var ctl = new AbortController();
    var timer = setTimeout(function () { ctl.abort(); }, 30000);
    return fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
      signal: ctl.signal
    }).then(function (res) {
      return res.json().catch(function () { return { ok: false, code: "bad_response" }; });
    }).catch(function (err) {
      return { ok: false, code: err && err.name === "AbortError" ? "timeout" : "network",
        message: "인터넷 연결이나 서버 문제로 답을 받지 못했습니다." };
    }).then(function (j) { clearTimeout(timer); return j; });
  }

  function todayText() {
    var d = new Date();
    return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0");
  }

  function mount(opts) {
    var box = opts.container;
    if (!box) return;
    var CFG = window.STUDY_CONFIG || {};
    var enabled = !!CFG.askUrl;
    var storageKey = opts.storageKey;
    var state = { photo: null, previewUrl: null, busy: false, recognizing: false, rec: null, lastQ: null };

    box.innerHTML =
      '<div class="bg-white rounded-xl border border-slate-200 p-3.5 space-y-3" id="aq-card">' +
        '<div>' +
          '<h2 class="text-sm font-bold text-slate-800">🙋 모르는 거 질문하기</h2>' +
          '<p class="text-[11px] text-slate-500 mt-0.5">말로, 사진으로, 글로 물어보세요. 여러 방법을 같이 써도 됩니다.</p>' +
        '</div>' +
        '<div class="grid grid-cols-3 gap-2">' +
          '<button id="aq-voice" type="button" class="text-xs font-bold text-slate-800 bg-slate-100 rounded-lg py-2.5 active:scale-95">🎤 말로 질문</button>' +
          '<button id="aq-photo-open" type="button" class="text-xs font-bold text-slate-800 bg-slate-100 rounded-lg py-2.5 active:scale-95">📸 사진 찍기</button>' +
          '<input id="aq-photo" type="file" accept="image/*" capture="environment" class="hidden" />' +
          '<button id="aq-text" type="button" class="text-xs font-bold text-slate-800 bg-slate-100 rounded-lg py-2.5 active:scale-95">⌨️ 글로 질문</button>' +
        '</div>' +
        '<p id="aq-voice-hint" class="hidden text-[11px] text-amber-700"></p>' +
        '<div id="aq-photo-wrap" class="hidden relative">' +
          '<img id="aq-preview" alt="" class="w-full max-h-48 object-contain rounded-lg border border-slate-200 bg-slate-50" />' +
          '<button id="aq-photo-del" type="button" class="absolute top-1 right-1 text-xs bg-white/90 border border-slate-300 rounded px-2 py-0.5">사진 삭제</button>' +
        '</div>' +
        '<textarea id="aq-text-input" rows="3" placeholder="예: (-3)²과 -3²이 왜 다른지 모르겠어요." class="w-full text-xs bg-slate-50 border border-slate-200 rounded-lg px-3 py-2 focus:outline-none focus:ring-2 focus:ring-blue-500"></textarea>' +
        '<div class="flex gap-2">' +
          '<select id="aq-subject" class="text-xs bg-slate-50 border border-slate-200 rounded-lg px-2.5 py-2">' +
            SUBJECTS.map(function (s) { return '<option value="' + esc(s) + '">' + esc(s) + '</option>'; }).join("") +
          '</select>' +
          '<button id="aq-go" type="button" class="flex-1 text-xs font-bold text-white bg-blue-700 rounded-lg py-2 disabled:opacity-40 active:scale-95">AI에게 질문하기</button>' +
        '</div>' +
        '<p id="aq-status" class="text-[11px] text-slate-500"></p>' +
        '<div id="aq-answer" class="space-y-2"></div>' +
        '<div class="pt-1">' +
          '<p class="text-[11px] font-bold text-slate-600 mb-1">최근 질문 (이 기기에만 저장)</p>' +
          '<div id="aq-log" class="space-y-1.5"></div>' +
        '</div>' +
      '</div>';

    var $ = function (id) { return box.querySelector("#" + id); };
    var goBtn = $("aq-go");
    var statusEl = $("aq-status");
    var answerEl = $("aq-answer");
    var textEl = $("aq-text-input");

    if (!enabled) {
      goBtn.disabled = true;
      statusEl.textContent = "질문 서버가 아직 연결되지 않았습니다. 아래 제미나이 복사 방법을 써 주세요.";
      statusEl.className = "text-[11px] text-amber-700";
    } else {
      goBtn.disabled = false;
    }

    // 음성 입력 (브라우저 지원 여부 확인)
    var SR = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SR) {
      $("aq-voice-hint").classList.remove("hidden");
      $("aq-voice-hint").textContent = "이 브라우저는 음성 입력을 지원하지 않습니다. 키보드의 마이크 버튼으로 말해서 글로 입력하세요.";
      $("aq-voice").disabled = true;
      $("aq-voice").classList.add("opacity-40");
    }
    $("aq-voice").addEventListener("click", function () {
      if (!SR) return;
      if (state.recognizing) { state.rec && state.rec.stop(); return; }
      var rec = new SR();
      rec.lang = "ko-KR";
      rec.interimResults = true;
      rec.continuous = false;
      var base = textEl.value ? textEl.value + " " : "";
      rec.onresult = function (e) {
        var txt = "";
        for (var i = 0; i < e.results.length; i++) txt += e.results[i][0].transcript;
        textEl.value = base + txt;
      };
      rec.onend = function () {
        state.recognizing = false;
        $("aq-voice").textContent = "🎤 말로 질문";
        $("aq-voice").className = "text-xs font-bold text-slate-800 bg-slate-100 rounded-lg py-2.5 active:scale-95";
      };
      rec.onerror = function () {
        state.recognizing = false;
        statusEl.textContent = "음성을 인식하지 못했습니다. 다시 말하거나 글로 입력해 주세요.";
        statusEl.className = "text-[11px] text-rose-700";
      };
      state.rec = rec;
      state.recognizing = true;
      $("aq-voice").textContent = "⏹ 듣는 중… (눌러서 멈추기)";
      $("aq-voice").className = "text-xs font-bold text-white bg-rose-600 rounded-lg py-2.5 active:scale-95";
      try { rec.start(); } catch (e) { state.recognizing = false; }
    });
    $("aq-text").addEventListener("click", function () { textEl.focus(); });

    // 사진 첨부: 압축 후 미리보기
    function usePhoto(file) {
      if (!file || !window.PhotoGrader) return;
      statusEl.textContent = "사진을 줄이는 중…";
      window.PhotoGrader.compress(file).then(function (blob) {
        state.photo = blob;
        if (state.previewUrl) URL.revokeObjectURL(state.previewUrl);
        state.previewUrl = URL.createObjectURL(blob);
        $("aq-preview").src = state.previewUrl;
        $("aq-photo-wrap").classList.remove("hidden");
        statusEl.textContent = "사진을 첨부했습니다.";
        statusEl.className = "text-[11px] text-emerald-700";
      }).catch(function () {
        statusEl.textContent = "사진을 읽지 못했습니다. 다른 사진을 골라 주세요.";
        statusEl.className = "text-[11px] text-rose-700";
      });
    }

    $("aq-photo").addEventListener("change", function (e) {
      var file = e.target.files[0];
      e.target.value = "";
      usePhoto(file);
    });

    $("aq-photo-open").addEventListener("click", function () {
      if (!window.CameraCapture || !window.CameraCapture.supported()) {
        $("aq-photo").click(); // 앱 안 카메라를 못 쓰면 카메라 앱 방식
        return;
      }
      window.CameraCapture.open({
        onCapture: function (blob) { usePhoto(blob); },
        onError: function (reason) {
          statusEl.textContent = reason === "denied"
            ? "카메라 권한이 꺼져 있습니다. 허용하거나 카메라 앱으로 찍어 주세요."
            : "카메라를 열지 못했습니다. 카메라 앱으로 찍어 주세요.";
          statusEl.className = "text-[11px] text-rose-700";
        }
      });
    });

    $("aq-photo-del").addEventListener("click", function () {
      state.photo = null;
      $("aq-photo-wrap").classList.add("hidden");
    });

    function showFallback(message, question) {
      statusEl.textContent = message;
      statusEl.className = "text-[11px] text-rose-700";
      answerEl.innerHTML =
        '<button type="button" id="aq-copy" class="w-full text-xs font-bold text-slate-800 bg-slate-100 rounded-lg py-2 active:scale-95">제미나이 질문 문장 복사</button>';
      answerEl.querySelector("#aq-copy").onclick = function () { if (opts.onFallback) opts.onFallback(question); };
    }

    function renderAnswer(r, q) {
      state.lastQ = { question: q.text, subject: q.subjectLabel, hasPhoto: q.hasPhoto, result: r };
      statusEl.textContent = "답변이 도착했습니다.";
      statusEl.className = "text-[11px] text-emerald-700";
      answerEl.innerHTML =
        '<div class="rounded-xl border border-slate-200 bg-slate-50 p-3 space-y-2">' +
          '<div class="flex items-center justify-between">' +
            '<span class="text-[11px] font-bold text-blue-700">' + esc(r.conceptCode) + '</span>' +
            (q.hasPhoto ? '<span class="text-[10px] font-bold px-1.5 py-0.5 rounded bg-violet-100 text-violet-800">📸 사진 질문</span>' : '') +
          '</div>' +
          '<p class="text-xs text-slate-800 leading-relaxed whitespace-pre-wrap">' + esc(r.answer) + '</p>' +
          (r.checkQuestion ? '<div class="rounded-lg bg-white border border-emerald-200 p-2.5"><p class="text-[11px] font-bold text-emerald-800">확인 문제</p><p class="text-xs text-slate-800 mt-0.5 whitespace-pre-wrap">' + esc(r.checkQuestion) + '</p></div>' : '') +
          (r.needsVideo && r.videoTopic ? '<p class="text-[11px] text-indigo-700">개념 보충 추천 검색어: ' + esc(r.videoTopic) + '</p>' : '') +
        '</div>' +
        '<div class="flex gap-2">' +
          '<button type="button" id="aq-save" class="flex-1 text-xs font-bold text-white bg-slate-800 rounded-lg py-2 active:scale-95">오답·복습 노트에 저장</button>' +
          '<button type="button" id="aq-copy2" class="flex-1 text-xs font-bold text-slate-800 bg-slate-100 rounded-lg py-2 active:scale-95">제미나이로 더 묻기</button>' +
        '</div>';

      answerEl.querySelector("#aq-save").onclick = function () {
        var btn = this;
        try {
          if (opts.onSaveNote) opts.onSaveNote({ conceptCode: r.conceptCode, question: q.text, answer: r.answer, subject: q.subjectLabel, hasPhoto: q.hasPhoto });
          btn.textContent = "저장했습니다 ✓";
          btn.disabled = true;
        } catch (e) {
          statusEl.textContent = "저장하지 못했습니다. 다시 눌러 주세요.";
        }
      };
      answerEl.querySelector("#aq-copy2").onclick = function () { if (opts.onFallback) opts.onFallback(q.text); };
    }

    function renderLog() {
      var list = readLog(storageKey).slice(0, 5);
      var el = $("aq-log");
      if (!list.length) { el.innerHTML = '<div class="text-[11px] text-slate-400">아직 질문 기록이 없습니다.</div>'; return; }
      el.innerHTML = list.map(function (q) {
        return '<div class="text-[11px] bg-slate-50 border border-slate-100 rounded-lg px-2.5 py-1.5">' +
          '<span class="text-slate-500">' + esc(q.date) + ' · ' + esc(q.subject) + (q.hasPhoto ? ' · 📸' : '') + '</span>' +
          '<p class="text-slate-800 break-words">' + esc(String(q.question || "").slice(0, 80)) + '</p>' +
        '</div>';
      }).join("");
    }

    goBtn.addEventListener("click", function () {
      if (state.busy || !enabled) return;
      var text = textEl.value.trim();
      if (!text && !state.photo) {
        statusEl.textContent = "질문을 말하거나, 글로 쓰거나, 사진을 첨부해 주세요.";
        statusEl.className = "text-[11px] text-rose-700";
        return;
      }
      state.busy = true;
      goBtn.disabled = true;
      goBtn.textContent = "답변 중… (10~20초)";
      statusEl.textContent = "AI가 답을 준비하고 있습니다. 잠시만 기다려 주세요.";
      statusEl.className = "text-[11px] text-slate-500";
      answerEl.innerHTML = "";

      var subjectVal = $("aq-subject").value;
      var subject = subjectVal === "자동 감지" ? "" : subjectVal;
      var hasPhoto = !!state.photo;
      var photoPromise = hasPhoto && window.PhotoGrader
        ? window.PhotoGrader.blobToBase64(state.photo)
        : Promise.resolve(null);

      photoPromise.then(function (b64) {
        var payload = { student: opts.student, subject: subject, text: text };
        if (b64) { payload.image = b64; payload.mimeType = "image/jpeg"; }
        return askServer(CFG.askUrl, payload);
      }).then(function (j) {
        state.busy = false;
        goBtn.disabled = false;
        goBtn.textContent = "AI에게 질문하기";
        var q = { text: text || "(사진 질문)", subjectLabel: subjectVal, hasPhoto: hasPhoto };
        if (!j || !j.ok || !j.result) {
          showFallback((j && j.message) || "답변을 받지 못했습니다. 제미나이 앱에 질문해 주세요.", q.text);
          return;
        }
        renderAnswer(j.result, q);
        // 기록 저장 (사진 원본은 저장하지 않음)
        var log = readLog(storageKey);
        log.unshift({
          date: todayText(), subject: subjectVal, conceptCode: j.result.conceptCode,
          question: q.text, hasPhoto: hasPhoto, answer: j.result.answer.slice(0, 300)
        });
        writeLog(storageKey, log);
        renderLog();
        if (opts.onAsked) opts.onAsked();
      });
    });

    renderLog();
  }

  window.AskTutor = {
    mount: mount,
    recentForSync: recentForSync
  };
})();
