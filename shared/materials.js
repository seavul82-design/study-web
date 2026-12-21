/*
 * materials.js : 학습 자료 PDF 목록 (학생 1·2·3, 부모 공통)
 * - Apps Script GET ?action=materials&student=... 로 목록을 받아 최신순으로 보여 줍니다.
 * - 항목을 누르면 구글 드라이브에서 PDF를 엽니다. (열람 권한은 드라이브 공유 설정에 따름)
 */
(function () {
  "use strict";

  function esc(s) {
    return String(s == null ? "" : s)
      .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
  }

  function mount(opts) {
    var box = opts.container;
    if (!box) return;
    var CFG = window.STUDY_CONFIG || {};
    var enabled = !!(CFG.syncUrl && CFG.token);

    box.innerHTML =
      '<div class="bg-white rounded-xl border border-slate-200 p-3.5 space-y-2" id="mt-card">' +
        '<div class="flex items-center justify-between">' +
          '<h2 class="text-sm font-bold text-slate-800">📄 학습 자료</h2>' +
          '<button id="mt-load" type="button" class="text-xs font-bold text-white bg-slate-800 rounded-lg px-3 py-1.5 active:scale-95">자료 불러오기</button>' +
        '</div>' +
        '<p id="mt-status" class="text-[11px] text-slate-500"></p>' +
        '<div id="mt-list" class="space-y-1.5"></div>' +
      '</div>';

    var loadBtn = box.querySelector("#mt-load");
    var statusEl = box.querySelector("#mt-status");
    var listEl = box.querySelector("#mt-list");

    if (!enabled) {
      loadBtn.disabled = true;
      statusEl.textContent = "자료 서버가 연결되지 않았습니다.";
      statusEl.className = "text-[11px] text-amber-700";
    }

    function setStatus(text, tone) {
      statusEl.textContent = text;
      statusEl.className = "text-[11px] " + (tone === "err" ? "text-rose-700" : "text-slate-500");
    }

    function kstToday() {
      return new Date(Date.now() + 9 * 3600 * 1000).toISOString().slice(0, 10);
    }

    function extractDate(title, folderMonth) {
      var s = String(title || "");
      var m = /(\d{4}-\d{2}-\d{2})/.exec(s);
      if (m) return m[1];
      var k = /(1[0-2]|0?[1-9])월\s*([12]\d|3[01]|0?[1-9])일/.exec(s);
      if (k) {
        var yr = /^\d{4}/.test(String(folderMonth || "")) ? String(folderMonth).slice(0, 4) : kstToday().slice(0, 4);
        return yr + "-" + ("0" + k[1]).slice(-2) + "-" + ("0" + k[2]).slice(-2);
      }
      return "";
    }

    function render(files, folderMonth) {
      if (!files.length) {
        listEl.innerHTML = '<div class="text-[11px] text-slate-400">아직 올라온 자료가 없습니다.</div>';
        return;
      }
      var today = kstToday();
      var canGrade = opts.student !== "parent" && !!(window.PhotoGrader && window.PhotoGrader.setDate);
      listEl.innerHTML = files.map(function (f) {
        var d = extractDate(f.title, folderMonth);
        var gradeBtn = (canGrade && d && d <= today)
          ? '<button type="button" data-grade-date="' + esc(d) + '" class="shrink-0 text-[11px] font-bold text-blue-700 bg-blue-50 hover:bg-blue-100 border border-blue-200 rounded-lg px-2.5 py-2 active:scale-95">이 날짜 채점</button>'
          : '';
        return '<div class="flex items-stretch gap-1.5">' +
          '<a href="' + esc(f.url) + '" target="_blank" rel="noopener" class="flex-1 min-w-0 block text-xs bg-slate-50 hover:bg-slate-100 border border-slate-200 rounded-lg px-3 py-2 text-slate-800 break-all">📄 ' + esc(f.title) + '</a>' +
          gradeBtn +
        '</div>';
      }).join("");
      if (canGrade) {
        listEl.querySelectorAll("button[data-grade-date]").forEach(function (btn) {
          btn.addEventListener("click", function () {
            window.PhotoGrader.setDate(btn.dataset.gradeDate, true);
          });
        });
      }
    }

    loadBtn.addEventListener("click", function () {
      if (!enabled) return;
      loadBtn.disabled = true;
      setStatus("자료를 불러오는 중…");
      var url = CFG.syncUrl + "?action=materials&student=" + encodeURIComponent(opts.student) +
        "&token=" + encodeURIComponent(CFG.token);
      fetch(url).then(function (r) { return r.json(); }).then(function (j) {
        loadBtn.disabled = false;
        if (!j || !j.ok) { setStatus("자료 목록을 받지 못했습니다.", "err"); return; }
        setStatus(j.month ? j.month + " 자료 " + j.files.length + "개" : "", "");
        render(j.files || [], j.month || "");
      }).catch(function () {
        loadBtn.disabled = false;
        setStatus("인터넷 연결을 확인한 뒤 다시 눌러 주세요.", "err");
      });
    });
  }

  window.Materials = { mount: mount };
})();
