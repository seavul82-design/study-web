/*
 * camera-capture.js : 앱 안 카메라 (학생 1·2·3 공통)
 * - 휴대폰 카메라 앱을 거치지 않고 영상 프레임을 직접 받아 찍습니다.
 *   그래서 원본이 휴대폰 갤러리에 저장되지 않습니다. 찍은 사진은 메모리에서만 쓰입니다.
 * - 초점: 기기가 지원하면 자동 초점(continuous)을 요청합니다.
 * - 자동 촬영: 화면이 선명해지면(가장자리 대비 계산) 잠시 후 자동으로 찍습니다. 찍기 버튼도 있습니다.
 * - 카메라를 쓸 수 없으면 onError 로 알려서 호출하는 쪽이 카메라 앱 방식으로 넘어가게 합니다.
 */
(function () {
  "use strict";

  // 선명도 기준 (가장자리 대비 분산). 실제 휴대폰에서 맞춰 볼 값입니다. 너무 자주 찍히면 올리고, 잘 안 찍히면 내리세요.
  var SHARP_THRESHOLD = 60;
  var STABLE_FRAMES = 3;       // 선명한 상태가 이만큼 연속이어야 자동 촬영
  var CHECK_MS = 400;
  var W = 160, H = 120;        // 선명도 계산용 작은 화면

  function supported() {
    return !!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia);
  }

  function btnStyle(bg, fg) {
    return "flex:1;max-width:160px;padding:12px 0;border:0;border-radius:12px;font-size:15px;font-weight:700;background:" + bg + ";color:" + fg + ";";
  }

  // 가장자리 대비 분산: 값이 클수록 선명
  function sharpnessOf(ctx) {
    var d = ctx.getImageData(0, 0, W, H).data;
    var g = new Float32Array(W * H);
    for (var i = 0, p = 0; i < g.length; i++, p += 4) {
      g[i] = 0.299 * d[p] + 0.587 * d[p + 1] + 0.114 * d[p + 2];
    }
    var sum = 0, sumSq = 0, n = 0;
    for (var y = 1; y < H - 1; y++) {
      for (var x = 1; x < W - 1; x++) {
        var c = y * W + x;
        var lap = 4 * g[c] - g[c - 1] - g[c + 1] - g[c - W] - g[c + W];
        sum += lap; sumSq += lap * lap; n++;
      }
    }
    var mean = sum / n;
    return sumSq / n - mean * mean;
  }

  function open(opts) {
    opts = opts || {};
    if (!supported()) { if (opts.onError) opts.onError("unsupported"); return; }
    navigator.mediaDevices.getUserMedia({
      video: { facingMode: { ideal: "environment" }, width: { ideal: 1920 }, height: { ideal: 1080 } },
      audio: false
    }).then(function (stream) {
      showUI(stream, opts);
    }).catch(function (e) {
      if (opts.onError) opts.onError(e && e.name === "NotAllowedError" ? "denied" : "unavailable");
    });
  }

  function showUI(stream, opts) {
    var overlay = document.createElement("div");
    overlay.setAttribute("style", "position:fixed;inset:0;z-index:9999;background:#000;display:flex;flex-direction:column;");
    overlay.innerHTML =
      '<video playsinline muted autoplay style="flex:1;width:100%;min-height:0;object-fit:contain;background:#000"></video>' +
      '<p id="cc-msg" style="color:#fff;text-align:center;font-size:14px;padding:10px;margin:0">문제를 화면에 맞추세요</p>' +
      '<div style="display:flex;gap:10px;padding:12px;justify-content:center;background:#111">' +
        '<button id="cc-cancel" type="button" style="' + btnStyle("#374151", "#fff") + '">닫기</button>' +
        '<button id="cc-shot" type="button" style="' + btnStyle("#2563eb", "#fff") + '">찍기</button>' +
      '</div>';
    document.body.appendChild(overlay);

    var video = overlay.querySelector("video");
    var msg = overlay.querySelector("#cc-msg");
    video.srcObject = stream;

    // 자동 초점 요청 (지원하는 기기만)
    var track = stream.getVideoTracks()[0];
    try {
      var caps = track.getCapabilities ? track.getCapabilities() : {};
      if (caps.focusMode && caps.focusMode.indexOf("continuous") >= 0) {
        track.applyConstraints({ advanced: [{ focusMode: "continuous" }] }).catch(function () {});
      }
    } catch (e) { /* 지원하지 않으면 기기 기본 초점 사용 */ }

    var work = document.createElement("canvas");
    work.width = W; work.height = H;
    var wctx = work.getContext("2d", { willReadFrequently: true });

    var stable = 0, timer = null, done = false;

    function close() {
      if (done) return;
      done = true;
      clearInterval(timer);
      stream.getTracks().forEach(function (t) { t.stop(); });
      overlay.remove();
    }

    function capture() {
      if (done) return;
      var c = document.createElement("canvas");
      c.width = video.videoWidth; c.height = video.videoHeight;
      c.getContext("2d").drawImage(video, 0, 0, c.width, c.height);
      c.toBlob(function (blob) {
        close();
        if (blob) { if (opts.onCapture) opts.onCapture(blob); }
        else if (opts.onError) opts.onError("capture");
      }, "image/jpeg", 0.92);
    }

    timer = setInterval(function () {
      if (done || !video.videoWidth) return;
      wctx.drawImage(video, 0, 0, W, H);
      var s = sharpnessOf(wctx);
      if (s > SHARP_THRESHOLD) {
        stable++;
        msg.textContent = stable >= STABLE_FRAMES ? "찍는 중…" : "선명해지고 있어요. 잠시만요";
        if (stable >= STABLE_FRAMES) capture();
      } else {
        stable = 0;
        msg.textContent = "문제를 가까이에서 선명하게 맞춰 주세요";
      }
    }, CHECK_MS);

    overlay.querySelector("#cc-shot").addEventListener("click", capture);
    overlay.querySelector("#cc-cancel").addEventListener("click", function () {
      close();
      if (opts.onClose) opts.onClose();
    });
  }

  window.CameraCapture = { supported: supported, open: open };
})();
