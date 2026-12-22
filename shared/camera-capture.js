/*
 * camera-capture.js : 앱 안 카메라 (학생 1·2·3 공통)
 * - 휴대폰 카메라 앱을 거치지 않고 영상 프레임을 직접 받아 찍습니다.
 *   그래서 원본이 휴대폰 갤러리에 저장되지 않습니다. 찍은 사진은 메모리에서만 쓰입니다.
 * - 초점: 기기가 지원하면 자동 초점(continuous)을 요청합니다.
 * - 촬영: 찍기 버튼을 눌러야만 찍힙니다 (자동 촬영 없음).
 * - 카메라를 쓸 수 없으면 onError 로 알려서 호출하는 쪽이 카메라 앱 방식으로 넘어가게 합니다.
 */
(function () {
  "use strict";

  function supported() {
    return !!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia);
  }

  function btnStyle(bg, fg) {
    return "flex:1;max-width:160px;padding:12px 0;border:0;border-radius:12px;font-size:15px;font-weight:700;background:" + bg + ";color:" + fg + ";";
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
      '<p id="cc-msg" style="color:#fff;text-align:center;font-size:14px;padding:10px;margin:0">문제를 화면에 맞추고 찍기 버튼을 누르세요</p>' +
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

    var done = false;

    function close() {
      if (done) return;
      done = true;
      stream.getTracks().forEach(function (t) { t.stop(); });
      overlay.remove();
    }

    function capture() {
      if (done) return;
      if (video.readyState < 2 || !video.videoWidth || !video.videoHeight) {
        msg.textContent = "카메라 화면을 준비 중입니다. 1초 뒤 다시 찍기를 눌러 주세요.";
        return;
      }
      var c = document.createElement("canvas");
      c.width = video.videoWidth; c.height = video.videoHeight;
      c.getContext("2d").drawImage(video, 0, 0, c.width, c.height);
      c.toBlob(function (blob) {
        close();
        if (blob) { if (opts.onCapture) opts.onCapture(blob); }
        else if (opts.onError) opts.onError("capture");
      }, "image/jpeg", 0.92);
    }

    overlay.querySelector("#cc-shot").addEventListener("click", capture);
    overlay.querySelector("#cc-cancel").addEventListener("click", function () {
      close();
      if (opts.onClose) opts.onClose();
    });
  }

  window.CameraCapture = { supported: supported, open: open };
})();
