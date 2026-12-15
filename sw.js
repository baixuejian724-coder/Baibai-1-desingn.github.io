/* 圣经打卡 Service Worker — 自动更新 + 离线读经
   策略：
   - 导航 / index.html：network-first（每次打开拿最新版，离线回退缓存）
   - 经文 assets/bible-*.js 等静态资源：cache-first（后台悄悄 revalidate，下次打开生效）
   - assets/hymns.json、manifest.json：network-first（共享诗歌/配置及时更新）
   - 音频与 Range 请求：不拦截，走网络，保证播放/拖进度正常
   路径全部相对 SW 所在目录，适配 GitHub Pages 子路径。 */
"use strict";

var VERSION = "v1";
var SHELL_CACHE = "bible-shell-" + VERSION;
var ASSET_CACHE = "bible-assets-" + VERSION;
var KEEP_CACHES = [SHELL_CACHE, ASSET_CACHE];

var SHELL_URLS = [
  "./",
  "./index.html",
  "./assets/manifest.json",
  "./assets/icon-180-v4.png",
  "./assets/icon-192-v4.png",
  "./assets/icon-512-v4.png",
  "./assets/icon-maskable-512-v4.png"
];

/* 66 卷经文全部预缓存，离线也能读全本（约 4MB，失败不阻塞安装） */
var BIBLE_URLS = [];
for (var i = 0; i < 66; i++) {
  BIBLE_URLS.push("./assets/bible-" + (i < 10 ? "0" : "") + i + ".js");
}

self.addEventListener("install", function (event) {
  /* shell only at install: 66-book precache must not compete with first paint */
  event.waitUntil(
    caches.open(SHELL_CACHE).then(function (cache) {
      return Promise.allSettled(SHELL_URLS.map(function (url) {
        return cache.add(new Request(url, { cache: "reload" }));
      }));
    }).then(function () { return self.skipWaiting(); })
  );
});

/* page asks at idle; cache books in small chunks with pauses */
self.addEventListener("message", function (event) {
  if (!event.data || event.data.type !== "precache-bible") return;
  event.waitUntil(
    caches.open(ASSET_CACHE).then(function (cache) {
      var i = 0;
      function chunk() {
        var batch = BIBLE_URLS.slice(i, i + 6);
        i += 6;
        if (!batch.length) return Promise.resolve();
        return Promise.allSettled(batch.map(function (url) {
          return cache.match(url).then(function (hit) {
            return hit || cache.add(url);
          });
        })).then(function () {
          return new Promise(function (r) { setTimeout(r, 120); }).then(chunk);
        });
      }
      return chunk();
    })
  );
});

self.addEventListener("activate", function (event) {
  event.waitUntil(
    caches.keys().then(function (keys) {
      return Promise.all(keys.map(function (key) {
        return KEEP_CACHES.indexOf(key) === -1 ? caches.delete(key) : null;
      }));
    }).then(function () {
      return self.clients.claim();
    })
  );
});

function isAudio(url, request) {
  return request.destination === "audio" ||
    request.destination === "video" ||
    /\.(mp3|m4a|wav|ogg|aac)$/i.test(url.pathname);
}

function networkFirst(request, cacheName, fallbackUrl) {
  return fetch(request.url, { cache: "no-store", credentials: "same-origin" })
    .then(function (response) {
      if (response && response.ok) {
        var copy = response.clone();
        caches.open(cacheName).then(function (cache) {
          /* 导航统一存到 index.html，忽略 ?v= 等查询参数 */
          cache.put(fallbackUrl || request, copy);
        });
      }
      return response;
    })
    .catch(function () {
      return caches.match(fallbackUrl || request, { ignoreSearch: true })
        .then(function (cached) {
          if (cached) return cached;
          return caches.match("./index.html", { ignoreSearch: true });
        });
    });
}

function cacheFirst(request, event) {
  return caches.match(request, { ignoreSearch: true }).then(function (cached) {
    var network = fetch(request).then(function (response) {
      if (response && response.ok) {
        var copy = response.clone();
        caches.open(ASSET_CACHE).then(function (cache) {
          cache.put(request, copy);
        });
      }
      return response;
    });
    if (cached) {
      /* 先给缓存，后台更新，下次打开是新版 */
      event.waitUntil(network.catch(function () {}));
      return cached;
    }
    return network;
  });
}

self.addEventListener("fetch", function (event) {
  var request = event.request;
  if (request.method !== "GET") return;

  var url = new URL(request.url);
  if (url.origin !== self.location.origin) return;      /* 跨域直链不拦截 */
  if (request.headers.has("range")) return;              /* 音频拖进度不拦截 */
  if (isAudio(url, request)) return;

  /* 导航：network-first，打开即最新，离线用缓存 */
  if (request.mode === "navigate") {
    event.respondWith(networkFirst(request, SHELL_CACHE, "./index.html"));
    return;
  }

  /* 共享诗歌清单 / manifest：network-first，及时同步 */
  if (/\/(hymns|manifest)\.json$/i.test(url.pathname)) {
    event.respondWith(networkFirst(request, SHELL_CACHE));
    return;
  }

  /* index.html 本体（非导航请求时）：network-first */
  if (/\/index\.html$/i.test(url.pathname) || url.pathname.endsWith("/")) {
    event.respondWith(networkFirst(request, SHELL_CACHE, "./index.html"));
    return;
  }

  /* 其余同源静态资源（经文 JS、图标等）：cache-first */
  event.respondWith(cacheFirst(request, event));
});
