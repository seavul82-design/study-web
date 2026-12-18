/*
 * review-card.js : 어제 ★ 3분 복습 + [✓ 졸업] + 오늘의 3분 개념 영상 (학생 1·2·3 공통)
 * - 어제 ★(개념 미숙) 기록: 오답 기록장에서 type "star", 미해결, 날짜가 어제인 항목 (날짜는 사진 채점 저장부터 기록됩니다)
 * - [✓ 졸업]: 재풀이해서 맞혔을 때 누르면 해결 처리합니다.
 * - 영상: window.DAILY_VIDEOS[날짜] = { title, url, newUnit } 로 넣습니다. 비어 있으면 "준비 중"으로 보입니다.
 *   newUnit 이 true 이거나 전날 ★ 과목이 있으면 필수 시청입니다 (시청 확인 + 핵심 1줄).
 * - 기록: state.videoLog[학생][날짜] = { watched, note }
 */
(function () {
  "use strict";

  var SUBJECT_BY_CODE = { "수": "수학", "영": "영어", "국": "국어", "과": "과학", "사": "사회", "역": "역사" };

  function kstDate(offsetDays) {
    var d = new Date(Date.now() + 9 * 3600 * 1000 + (offsetDays || 0) * 86400000);
    return d.toISOString().slice(0, 10);
  }

  function esc(s) {
    return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
    });
  }

  function subjectOf(code) {
    var m = /\[?([가-힣])-/.exec(String(code || ""));
    return m ? (SUBJECT_BY_CODE[m[1]] || "") : "";
  }

  function mount(opts) {
    var container = opts.container;
    var state = opts.state;
    var saveState = opts.saveState;
    if (!container || !state) return;
    var student = state.student;
    var errs = (state.errors && state.errors[student]) || [];
    var yesterday = kstDate(-1);
    var today = kstDate(0);

    if (!state.videoLog) state.videoLog = {};
    if (!state.videoLog[student]) state.videoLog[student] = {};
    var logs = state.videoLog[student];

    var stars = errs.filter(function (e) { return e.type === "star" && !e.resolved && e.date === yesterday; });
    var starSubjects = {};
    stars.forEach(function (e) { var s = subjectOf(e.code); if (s) starSubjects[s] = true; });
    var video = (window.DAILY_VIDEOS && window.DAILY_VIDEOS[today]) || null;
    var mandatory = !!(video && video.newUnit) || Object.keys(starSubjects).length > 0;
    var log = logs[today] || { watched: false, note: "" };

    var starHtml = stars.length
      ? stars.map(function (e) {
          return '<div class="flex items-start justify-between gap-2 p-2.5 rounded-lg border border-amber-200 bg-amber-50/60">' +
            '<div class="min-w-0"><p class="text-xs font-bold text-slate-800">★ ' + esc(e.code) + '</p>' +
            '<p class="text-[11px] text-slate-600 break-words">' + esc(e.memo || "메모 없음") + '</p></div>' +
            '<button type="button" data-grad="' + esc(e.id) + '" class="shrink-0 text-xs font-bold text-emerald-800 bg-emerald-50 border border-emerald-200 rounded-lg px-2.5 py-1.5 active:scale-95">✓ 졸업</button>' +
          '</div>';
        }).join("")
      : '<p class="text-[11px] text-slate-500">어제 ★ 항목이 없어요. 오늘은 3분 복습을 건너뛰어도 돼요.</p>';

    var videoHtml;
    if (!video) {
      videoHtml = '<p class="text-[11px] text-slate-500">오늘 3분 개념 영상은 아직 준비 중이에요.</p>';
    } else {
      videoHtml =
        '<p class="text-xs font-bold text-slate-800">' + esc(video.title || "오늘의 3분 개념 영상") + '</p>' +
        '<a href="' + esc(video.url) + '" target="_blank" rel="noopener" class="inline-block mt-1.5 text-xs font-bold text-white bg-indigo-700 rounded-lg px-3 py-2 active:scale-95">▶ 3분 영상 보기</a>' +
        (mandatory ? '<p class="text-[11px] font-semibold text-rose-700 mt-1.5">필수 시청 (새 단원 첫날 또는 전날 ★ 과목)</p>' : '') +
        '<label class="flex items-center gap-2 text-xs text-slate-700 mt-2"><input type="checkbox" id="rv-watched" ' + (log.watched ? "checked" : "") + ' class="rounded text-indigo-600" /> 영상을 봤어요</label>' +
        '<input type="text" id="rv-note" value="' + esc(log.note) + '" placeholder="핵심 한 줄 (예: 분수는 나눗셈과 같다)" class="mt-1.5 w-full text-xs bg-slate-50 border border-slate-200 rounded-lg px-2.5 py-2" />';
    }

    container.innerHTML =
      '<section class="bg-white rounded-xl border border-slate-200 p-3.5 space-y-3">' +
        '<div class="flex items-center justify-between">' +
          '<h2 class="text-sm font-bold text-slate-800">어제 ★ 3분 복습</h2>' +
          '<span class="text-[11px] text-slate-500">' + esc(yesterday) + '</span>' +
        '</div>' +
        '<div class="space-y-2">' + starHtml + '</div>' +
        '<div class="border-t border-slate-100 pt-3 space-y-2">' +
          '<h2 class="text-sm font-bold text-slate-800">오늘의 3분 개념 영상</h2>' +
          videoHtml +
        '</div>' +
      '</section>';

    container.querySelectorAll("[data-grad]").forEach(function (btn) {
      btn.addEventListener("click", function () {
        var target = errs.find(function (x) { return x.id === btn.dataset.grad; });
        if (target) { target.resolved = true; target.graduatedAt = today; }
        saveState();
        mount(opts);
      });
    });

    var watched = container.querySelector("#rv-watched");
    var note = container.querySelector("#rv-note");
    function saveLog() {
      logs[today] = {
        watched: !!(watched && watched.checked),
        note: note ? String(note.value || "").slice(0, 120) : ""
      };
      saveState();
    }
    if (watched) watched.addEventListener("change", saveLog);
    if (note) note.addEventListener("change", saveLog);
  }

  window.ReviewCard = { mount: mount, subjectOf: subjectOf, yesterday: function () { return kstDate(-1); } };
})();
