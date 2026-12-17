/*
 * photo-grader.js : 사진 찍어 자동 채점 카드 (학생 1·2·3 공통)
 * - 사진은 브라우저에서 줄이고 압축한 뒤 /api/grade-photo 로 보냅니다. 원본 사진은 저장하지 않습니다.
 * - 채점 결과는 앱이 넘겨준 onSave() 로만 저장됩니다 (오답 기록장 · 타임라인).
 * - 설정(config.js 의 gradeUrl)이 없거나 오류가 나면 수동 기록 · 제미나이 질문 복사로 안내합니다.
 * - API 키는 이 파일에 없습니다. 키는 서버리스 함수(worker/)의 환경변수에만 있습니다.
 */
(function () {
  "use strict";

  var CFG = window.STUDY_CONFIG || {};
  var MAX_BYTES = 1.5 * 1024 * 1024;
  var SUBJECTS = ["자동 감지", "수학", "영어", "국어", "과학", "사회", "역사"];

  function esc(s) {
    return String(s == null ? "" : s)
      .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
  }

  /* 사진 줄이기 · JPEG 압축 (긴 변 1280px, 0.75 → 부족하면 1024px, 0.6) */
  function compress(file) {
    var url = URL.createObjectURL(file);
    return new Promise(function (resolve, reject) {
      var img = new Image();
      img.onload = function () {
        var maxSide = 1280, quality = 0.75, attempt = 0;
        (function tryOnce() {
          var scale = Math.min(1, maxSide / Math.max(img.naturalWidth, img.naturalHeight));
          var w = Math.max(1, Math.round(img.naturalWidth * scale));
          var h = Math.max(1, Math.round(img.naturalHeight * scale));
          var canvas = document.createElement("canvas");
          canvas.width = w; canvas.height = h;
          var ctx = canvas.getContext("2d");
          ctx.fillStyle = "#ffffff";
          ctx.fillRect(0, 0, w, h);
          ctx.drawImage(img, 0, 0, w, h);
          canvas.toBlob(function (blob) {
            URL.revokeObjectURL(url);
            if (!blob) return reject(new Error("compress"));
            if (blob.size <= MAX_BYTES) return resolve(blob);
            attempt++;
            if (attempt >= 2) return reject(new Error("too_large"));
            maxSide = 1024; quality = 0.6;
            tryOnce();
          }, "image/jpeg", quality);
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

  function requestGrade(student, subject, image) {
    var ctl = new AbortController();
    var timer = setTimeout(function () { ctl.abort(); }, 30000);
    return fetch(CFG.gradeUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ student: student, subject: subject === "자동 감지" ? "" : subject, image: image, mime: "image/jpeg" }),
      signal: ctl.signal
    }).then(function (res) {
      return res.json().catch(function () { return { ok: false, code: "bad_response" }; });
    }).catch(function (err) {
      return { ok: false, code: err && err.name === "AbortError" ? "timeout" : "network",
        message: "인터넷 연결이나 서버 문제로 채점하지 못했습니다." };
    }).then(function (j) { clearTimeout(timer); return j; });
  }

  function mount(opts) {
    var box = opts.container;
    if (!box) return;
    var enabled = !!CFG.gradeUrl;
    var state = { blob: null, previewUrl: null, busy: false, result: null };

    box.innerHTML =
      '<div class="bg-white rounded-xl border border-slate-200 p-3.5 space-y-3" id="pg-card">' +
        '<div class="flex items-center justify-between">' +
          '<h2 class="text-sm font-bold text-slate-800">📸 사진 찍어 자동 채점</h2>' +
          '<span class="text-[11px] text-slate-500">문제 풀이를 찍으면 O · △ · ★ 로 채점</span>' +
        '</div>' +
        '<div class="grid grid-cols-3 gap-2">' +
          '<button id="pg-cam-open" type="button" class="text-xs font-bold text-white bg-slate-800 rounded-lg py-2.5 active:scale-95">📷 카메라로 찍기</button>' +
          '<label class="text-center text-xs font-bold text-slate-800 bg-slate-100 rounded-lg py-2.5 cursor-pointer active:scale-95">카메라 앱으로' +
            '<input id="pg-cam" type="file" accept="image/*" capture="environment" class="hidden" /></label>' +
          '<label class="text-center text-xs font-bold text-slate-800 bg-slate-100 rounded-lg py-2.5 cursor-pointer active:scale-95">앨범에서 고르기' +
            '<input id="pg-album" type="file" accept="image/*" class="hidden" /></label>' +
        '</div>' +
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
      blobToBase64(state.blob).then(function (b64) {
        return requestGrade(opts.student, box.querySelector("#pg-subject").value, b64);
      }).then(function (j) {
        state.busy = false;
        goBtn.disabled = false;
        goBtn.textContent = "AI 자동 채점하기";
        if (!j || !j.ok || !j.result) {
          showFallback((j && j.message) || "자동 채점에 실패했습니다. 수동으로 기록하거나 제미나이 앱에 질문해 주세요.");
          return;
        }
        renderResult(j.result);
      });
    });

    function renderResult(r) {
      state.result = r;
      setStatus("채점 완료", "ok");
      var rows = r.items.map(function (it, idx) {
        var cls = it.result === "O" ? "bg-emerald-100 text-emerald-800" : it.result === "★" ? "bg-amber-100 text-amber-900" : "bg-sky-100 text-sky-900";
        var pick = it.result !== "O";
        return '<label class="flex items-start gap-2 p-2.5 rounded-lg border border-slate-200 bg-white">' +
          (pick ? '<input type="checkbox" class="pg-pick mt-1 w-4 h-4" data-idx="' + idx + '" checked />' : '<span class="w-4"></span>') +
          '<div class="min-w-0 flex-1">' +
            '<div class="flex items-center gap-1.5"><span class="text-xs font-extrabold px-1.5 py-0.5 rounded ' + cls + '">' + esc(it.result) + '</span>' +
            '<span class="text-xs font-bold text-slate-800">' + esc(it.no) + '번</span>' +
            '<span class="text-[11px] font-mono text-slate-500">' + esc(it.conceptCode) + '</span></div>' +
            '<p class="text-[11px] text-slate-600 mt-0.5 break-words">' + esc(it.explanation) + '</p>' +
          '</div></label>';
      }).join("");
      var wrong = r.items.filter(function (it) { return it.result !== "O"; }).length;
      resultEl.innerHTML =
        '<div class="rounded-lg bg-slate-50 border border-slate-200 p-2.5">' +
          '<div class="flex items-center justify-between"><span class="text-xs font-bold text-slate-800">' + esc(r.subject) + ' · 맞힌 ' + r.correctCount + ' / 전체 ' + r.totalCount + '</span></div>' +
          '<p class="text-[11px] text-slate-600 mt-1">' + esc(r.summary) + '</p>' +
          (r.needsVideo && r.videoTopic ? '<p class="text-[11px] text-indigo-700 mt-1">개념 보충 추천: ' + esc(r.videoTopic) + '</p>' : '') +
        '</div>' +
        rows +
        (wrong ? '<button type="button" id="pg-save" class="w-full text-xs font-bold text-white bg-slate-800 rounded-lg py-2.5 active:scale-95">선택한 △·★ 오답 기록장에 저장</button>' : '<p class="text-[11px] text-emerald-700 font-semibold">모두 맞혔습니다. 저장할 오답이 없어요.</p>') +
        '<p class="text-[10px] text-slate-400">사진은 저장되지 않고, 채점 결과 글만 저장됩니다.</p>';

      var saveBtn = resultEl.querySelector("#pg-save");
      if (saveBtn) {
        saveBtn.addEventListener("click", function () {
          var picked = [];
          resultEl.querySelectorAll(".pg-pick").forEach(function (cb) {
            if (cb.checked) picked.push(r.items[Number(cb.dataset.idx)]);
          });
          if (picked.length === 0) { setStatus("저장할 항목을 하나 이상 고르세요.", "err"); return; }
          saveBtn.disabled = true;
          saveBtn.textContent = "저장 중…";
          try {
            if (opts.onSave) opts.onSave({ subject: r.subject, summary: r.summary, totalCount: r.totalCount, correctCount: r.correctCount, items: picked });
            saveBtn.textContent = "저장했습니다 ✓";
            setStatus("오답 기록장과 오늘 타임라인에 저장했습니다.", "ok");
          } catch (e) {
            saveBtn.disabled = false;
            saveBtn.textContent = "선택한 △·★ 오답 기록장에 저장";
            setStatus("저장하지 못했습니다. 다시 눌러 주세요.", "err");
          }
        });
      }
    }
  }

  window.PhotoGrader = { mount: mount, compress: compress, blobToBase64: blobToBase64 };
})();
