/*
 * problem-bank.js : 공유 폴더 문제 풀기 (학생 1·2·3 공통)
 * - 문제는 Apps Script 가 폴더 "맞춤학습_웹앱"의 문제_*.txt 를 읽어 시트에 둔 것입니다.
 * - 학생 앱은 GET ?action=problems&student=...&token=... 로 목록을 받습니다. 로그인은 없습니다.
 * - 학생이 답을 입력하면 정답과 비교합니다. 틀리면 onWrong() 으로 오답 기록장에 저장합니다.
 */
(function () {
  "use strict";

  var SUBJECT_ORDER = ["수학", "영어", "국어", "과학", "사회", "역사"];

  function esc(s) {
    return String(s == null ? "" : s)
      .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
  }

  // 채점 비교용: 공백 제거, 소문자, 위첨자 기호 통일
  function normalize(s) {
    return String(s || "").replace(/\s+/g, "").toLowerCase()
      .replace(/²/g, "^2").replace(/³/g, "^3").replace(/[−–]/g, "-").replace(/×/g, "*");
  }

  function fetchProblems(syncUrl, token, student) {
    var url = syncUrl + "?action=problems&student=" + encodeURIComponent(student) + "&token=" + encodeURIComponent(token);
    return fetch(url).then(function (r) { return r.json(); }).then(function (j) {
      if (!j || !j.ok) return { ok: false, message: "문제 목록을 받지 못했습니다." };
      return { ok: true, problems: j.problems || [] };
    }).catch(function () {
      return { ok: false, message: "인터넷 연결을 확인한 뒤 다시 눌러 주세요." };
    });
  }

  function mount(opts) {
    var box = opts.container;
    if (!box) return;
    var CFG = window.STUDY_CONFIG || {};
    var enabled = !!(CFG.syncUrl && CFG.token);
    var list = [];
    var current = null;

    box.innerHTML =
      '<div class="bg-white rounded-xl border border-slate-200 p-3.5 space-y-3" id="pb-card">' +
        '<div class="flex items-center justify-between">' +
          '<h2 class="text-sm font-bold text-slate-800">📚 오늘의 문제</h2>' +
          '<button id="pb-load" type="button" class="text-xs font-bold text-white bg-slate-800 rounded-lg px-3 py-1.5 active:scale-95">문제 불러오기</button>' +
        '</div>' +
        '<p id="pb-status" class="text-[11px] text-slate-500"></p>' +
        '<div id="pb-list" class="space-y-1.5"></div>' +
        '<div id="pb-solve" class="hidden space-y-2"></div>' +
      '</div>';

    var loadBtn = box.querySelector("#pb-load");
    var statusEl = box.querySelector("#pb-status");
    var listEl = box.querySelector("#pb-list");
    var solveEl = box.querySelector("#pb-solve");

    if (!enabled) {
      loadBtn.disabled = true;
      statusEl.textContent = "문제 서버가 연결되지 않았습니다.";
      statusEl.className = "text-[11px] text-amber-700";
    }

    function setStatus(text, tone) {
      statusEl.textContent = text;
      statusEl.className = "text-[11px] " + (tone === "err" ? "text-rose-700" : tone === "ok" ? "text-emerald-700" : "text-slate-500");
    }

    function renderList() {
      if (!list.length) {
        listEl.innerHTML = '<div class="text-[11px] text-slate-400">이 학생에게 배정된 문제가 아직 없습니다.</div>';
        return;
      }
      listEl.innerHTML = list.slice(0, 30).map(function (p, idx) {
        return '<button type="button" data-idx="' + idx + '" class="w-full text-left text-xs bg-slate-50 hover:bg-slate-100 border border-slate-200 rounded-lg px-3 py-2 active:scale-[0.99]">' +
          '<span class="font-bold text-blue-700">' + esc(p.subject) + '</span> ' +
          '<span class="font-mono text-[11px] text-slate-500">' + esc(p.conceptCode) + '</span>' +
          '<span class="block text-slate-800 truncate">' + esc(p.problem) + '</span>' +
        '</button>';
      }).join("");
      listEl.querySelectorAll("button[data-idx]").forEach(function (b) {
        b.addEventListener("click", function () { openProblem(list[Number(b.dataset.idx)]); });
      });
    }

    function openProblem(p) {
      current = p;
      solveEl.classList.remove("hidden");
      solveEl.innerHTML =
        '<div class="rounded-lg border border-slate-200 bg-white p-3 space-y-2">' +
          '<p class="text-[11px] font-bold text-blue-700">' + esc(p.subject) + ' · ' + esc(p.conceptCode) + '</p>' +
          '<p class="text-sm text-slate-900 whitespace-pre-wrap">' + esc(p.problem) + '</p>' +
          '<input id="pb-answer" type="text" placeholder="답을 적어 주세요" class="w-full text-sm bg-slate-50 border border-slate-200 rounded-lg px-3 py-2 focus:outline-none focus:ring-2 focus:ring-blue-500" />' +
          '<button id="pb-check" type="button" class="w-full text-xs font-bold text-white bg-blue-700 rounded-lg py-2 active:scale-95">확인하기</button>' +
          '<div id="pb-result"></div>' +
        '</div>';
      var input = solveEl.querySelector("#pb-answer");
      input.focus();
      solveEl.querySelector("#pb-check").addEventListener("click", check);
      input.addEventListener("keydown", function (e) { if (e.key === "Enter") check(); });
    }

    function check() {
      if (!current) return;
      var my = solveEl.querySelector("#pb-answer").value.trim();
      var resEl = solveEl.querySelector("#pb-result");
      if (!my) { resEl.innerHTML = '<p class="text-[11px] text-rose-700">답을 적어 주세요.</p>'; return; }
      var ok = normalize(my) === normalize(current.answer);
      if (ok) {
        resEl.innerHTML = '<p class="text-sm font-bold text-emerald-700">맞았어요! 🎉</p>';
        return;
      }
      resEl.innerHTML =
        '<div class="rounded-lg bg-rose-50 border border-rose-200 p-2.5 space-y-1.5">' +
          '<p class="text-sm font-bold text-rose-700">아쉬워요. 정답은 ' + esc(current.answer) + '</p>' +
          (current.explanation ? '<p class="text-[11px] text-slate-700">' + esc(current.explanation) + '</p>' : '') +
          '<button id="pb-wrong" type="button" class="w-full text-xs font-bold text-white bg-slate-800 rounded-lg py-2 active:scale-95">오답 기록장에 저장</button>' +
        '</div>';
      resEl.querySelector("#pb-wrong").addEventListener("click", function () {
        var btn = this;
        try {
          if (opts.onWrong) opts.onWrong({
            conceptCode: current.conceptCode,
            problem: current.problem,
            myAnswer: my,
            answer: current.answer,
            explanation: current.explanation,
            subject: current.subject
          });
          btn.textContent = "저장했습니다 ✓";
          btn.disabled = true;
        } catch (e) {
          btn.textContent = "다시 저장하기";
        }
      });
    }

    loadBtn.addEventListener("click", function () {
      if (!enabled) return;
      loadBtn.disabled = true;
      setStatus("문제를 불러오는 중…");
      fetchProblems(CFG.syncUrl, CFG.token, opts.student).then(function (r) {
        loadBtn.disabled = false;
        if (!r.ok) { setStatus(r.message, "err"); return; }
        list = r.problems.slice().sort(function (a, b) {
          return SUBJECT_ORDER.indexOf(a.subject) - SUBJECT_ORDER.indexOf(b.subject);
        });
        setStatus(list.length ? "문제 " + list.length + "개를 불러왔습니다. 골라서 풀어 보세요." : "", "ok");
        renderList();
      });
    });
  }

  window.ProblemBank = { mount: mount, normalize: normalize };
})();
