/* 서비스워커: 오프라인 캐시 + 새 버전 자동 반영
 * - 같은 도메인 파일: 네트워크 우선(온라인이면 항상 최신), 실패 시 캐시
 * - Tailwind CDN: 캐시 우선 후 백그라운드 갱신
 * - Apps Script(동기화) 요청은 가로채지 않음
 * 파일을 수정할 때는 아래 VERSION 숫자를 올리세요(옛 캐시 정리용).
 */
const VERSION = "study-app-v2";
const TAILWIND_HOST = "cdn.tailwindcss.com";

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(VERSION).then((cache) =>
      cache.addAll([
        "./",
        "./index.html",
        "./config.js",
        "./shared/study-core.js",
        "./학생1_반월중1_맞춤학습도우미.html",
        "./학생2_반월중1_맞춤학습도우미.html",
        "./학생3_서경초5_맞춤학습도우미.html",
        "./부모용_학습관제센터.html"
      ]).catch(() => { /* 일부 실패해도 설치는 진행 */ })
    )
  );
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== VERSION).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;

  const url = new URL(req.url);

  if (url.origin !== self.location.origin) {
    if (url.hostname === TAILWIND_HOST) {
      event.respondWith(staleWhileRevalidate(req));
    }
    return; // 동기화 서버 등 외부 요청은 그대로 통과
  }

  event.respondWith(networkFirst(req));
});

async function networkFirst(req) {
  const cache = await caches.open(VERSION);
  try {
    const res = await fetch(req);
    if (res && res.ok) cache.put(req, res.clone());
    return res;
  } catch (e) {
    const cached = (await cache.match(req)) || (await cache.match(req, { ignoreSearch: true }));
    if (cached) return cached;
    if (req.mode === "navigate") return (await cache.match("./index.html")) || Response.error();
    return Response.error();
  }
}

async function staleWhileRevalidate(req) {
  const cache = await caches.open(VERSION);
  const cached = await cache.match(req);
  const fresh = fetch(req).then((res) => {
    cache.put(req, res.clone());
    return res;
  }).catch(() => cached);
  return cached || fresh;
}
