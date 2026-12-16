// Сервис-воркер CarLab для 100% оффлайн работы приложения в машине без интернета (v60.0)
const APP_VERSION = '60.0';
const CACHE_PREFIX = 'carlab-cache-';
const CACHE_NAME = `${CACHE_PREFIX}v${APP_VERSION}`;
const LEGACY_M73_CACHE_PREFIX = 'm73-diag-cache-';
const LEGACY_VENDOR_CACHE_PREFIX = 'm73-vendor-cache-';

// Критические файлы оболочки приложения: сбой загрузки любого из них отменяет установку нового SW,
// чтобы на слабом LTE не потерять предыдущий полный оффлайн-кэш
const CORE_ASSETS = [
  './',
  './index.html',
  `./src/styles.css?v=${APP_VERSION}`,
  `./src/elm-state.js?v=${APP_VERSION}`,
  `./src/elm327.js?v=${APP_VERSION}`,
  `./src/native-ble.js?v=${APP_VERSION}`,
  `./src/formula-engine.js?v=${APP_VERSION}`,
  `./src/m73.js?v=${APP_VERSION}`,
  `./src/obd2-protocol.js?v=${APP_VERSION}`,
  `./src/vaz-protocols.js?v=${APP_VERSION}`,
  `./src/vag-tp20.js?v=${APP_VERSION}`,
  `./src/vehicle-profiles.js?v=${APP_VERSION}`,
  `./src/speed-test.js?v=${APP_VERSION}`,
  `./src/logger.js?v=${APP_VERSION}`,
  `./src/dashboard-widgets.js?v=${APP_VERSION}`,
  `./src/app.js?v=${APP_VERSION}`,
  './manifest.json'
];

// Опциональные ресурсы текущей версии (иконки)
const OPTIONAL_ASSETS = [
  `./icon-192.png?v=${APP_VERSION}`,
  './icon-192.png',
  './icon-512.png',
  `./apple-touch-icon.png?v=${APP_VERSION}`
];

function isValidResponseForUrl(urlStr, resp) {
  if (!resp || resp.status !== 200) return false;
  const ct = (resp.headers && resp.headers.get('content-type')) || '';
  const cleanPath = String(urlStr || '').split('?')[0].split('#')[0].toLowerCase();
  if (cleanPath.endsWith('.js') || cleanPath.endsWith('.mjs')) {
    return /javascript|ecmascript/i.test(ct);
  }
  if (cleanPath.endsWith('.css')) {
    return /text\/css/i.test(ct);
  }
  if (cleanPath.endsWith('.json') || cleanPath.endsWith('.webmanifest')) {
    return /json/i.test(ct);
  }
  if (cleanPath.endsWith('.png')) {
    return /image\/png/i.test(ct);
  }
  if (cleanPath === './' || cleanPath === '/' || cleanPath.endsWith('.html')) {
    return /text\/html/i.test(ct);
  }
  return true;
}

async function cleanRedirectedResponse(resp) {
  if (!resp || !resp.redirected) return resp;
  const body = await resp.arrayBuffer();
  const headers = new Headers(resp.headers);
  // Тело уже декодировано через arrayBuffer(): снимаем content-encoding и старый сжатый content-length
  headers.delete('content-encoding');
  headers.delete('content-length');
  return new Response(body, {
    status: resp.status,
    statusText: resp.statusText,
    headers
  });
}

// Установка: атомарно кэшируем ядро новой версии БЕЗ принудительного skipWaiting(),
// чтобы не удалять кэш работающей вкладки до явного подтверждения пользователя (SKIP_WAITING) или перезапуска
self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then(async (cache) => {
      await Promise.all(
        CORE_ASSETS.map(async (url) => {
          const resp = await fetch(new Request(url, { cache: 'reload' }));
          if (!isValidResponseForUrl(url, resp)) {
            const ct = (resp && resp.headers && resp.headers.get('content-type')) || 'none';
            throw new Error(`Core asset fetch invalid (${resp ? resp.status : 'no-response'}, ct=${ct}): ${url}`);
          }
          const cleanResp = (url === './' || url === './index.html')
            ? await cleanRedirectedResponse(resp)
            : resp;
          await cache.put(url, cleanResp);
        })
      );
      await Promise.all(
        OPTIONAL_ASSETS.map(async (url) => {
          try {
            const resp = await fetch(new Request(url, { cache: 'reload' }));
            if (isValidResponseForUrl(url, resp)) {
              await cache.put(url, resp);
            }
          } catch (err) {
            console.warn('Не удалось закэшировать опциональный ресурс:', url, err);
          }
        })
      );
    })
  );
});

// Активация: удаляем устаревшие кэши ЭТОГО приложения (включая старый vendor-кэш SheetJS), не затрагивая чужие PWA на том же origin
self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) => {
      return Promise.all(
        keys
          .filter((key) =>
            (key.startsWith(CACHE_PREFIX) && key !== CACHE_NAME) ||
            key.startsWith(LEGACY_M73_CACHE_PREFIX) ||
            key.startsWith(LEGACY_VENDOR_CACHE_PREFIX)
          )
          .map((key) => caches.delete(key))
      );
    }).then(() => {
      return self.clients.claim();
    })
  );
});

self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'SKIP_WAITING') {
    const p = self.skipWaiting();
    if (typeof event.waitUntil === 'function' && p) {
      event.waitUntil(p);
    }
  }
});

async function fetchNoCacheWithTimeout(url, timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { cache: 'no-cache', signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

// Перехват запросов: консистентная выдача ресурсов из кэша текущей версии SW (исключает Version Skew HTML/JS/CSS)
self.addEventListener('fetch', (event) => {
  const request = event.request;

  if (request.cache === 'only-if-cached' && request.mode !== 'same-origin') {
    return;
  }

  // Обрабатываем только GET-запросы к своему же сайту и не перехватываем Range-запросы (206)
  if (request.method !== 'GET' || request.headers.has('range') || new URL(request.url).origin !== self.location.origin) {
    return;
  }

  // Открытие страницы: Cache-First из CACHE_NAME только для оболочки приложения (index.html / корень),
  // а отдельные HTML-документы (например privacy.html) обслуживаются через Network-First без подмены на index.html.
  if (request.mode === 'navigate') {
    const navUrl = new URL(request.url);
    const scopePath = (self.registration && self.registration.scope)
      ? new URL(self.registration.scope).pathname
      : '/';
    const normalizedScope = scopePath.endsWith('/') ? scopePath : `${scopePath}/`;
    const isAppShellNav = (
      navUrl.pathname === normalizedScope ||
      navUrl.pathname === normalizedScope.slice(0, -1) ||
      navUrl.pathname === `${normalizedScope}index.html`
    );

    if (!isAppShellNav) {
      event.respondWith(
        caches.open(CACHE_NAME).then(async (cache) => {
          try {
            const networkResponse = await fetchNoCacheWithTimeout(request.url, 5000);
            if (networkResponse) {
              if (isValidResponseForUrl(navUrl.pathname, networkResponse)) {
                const cleanResp = await cleanRedirectedResponse(networkResponse);
                event.waitUntil(cache.put(request, cleanResp.clone()).catch(() => {}));
                return cleanResp;
              }
              return networkResponse;
            }
          } catch (e) {}
          const cachedDoc = await cache.match(request);
          if (cachedDoc) return cachedDoc.redirected ? cleanRedirectedResponse(cachedDoc) : cachedDoc;
          return new Response('Страница недоступна в оффлайн-режиме', {
            status: 503,
            headers: { 'Content-Type': 'text/plain; charset=utf-8' }
          });
        })
      );
      return;
    }

    event.respondWith(
      caches.open(CACHE_NAME).then(async (cache) => {
        const cached = (await cache.match('./index.html')) || (await cache.match('./'));
        if (cached) {
          return cached.redirected ? cleanRedirectedResponse(cached) : cached;
        }

        try {
          const networkResponse = await fetchNoCacheWithTimeout(request.url, 3000);
          if (isValidResponseForUrl('./index.html', networkResponse)) {
            const cleanResp = await cleanRedirectedResponse(networkResponse);
            const checkClone = cleanResp.clone();
            const storeClone = cleanResp.clone();
            event.waitUntil(
              checkClone.text().then((html) => {
                if (html.includes(`?v=${APP_VERSION}`)) {
                  return cache.put('./index.html', storeClone);
                }
              }).catch(() => {})
            );
            return cleanResp;
          }
        } catch (e) {}

        return new Response('Оффлайн режим. Запустите приложение с интернетом хотя бы один раз.', {
          status: 503,
          headers: { 'Content-Type': 'text/plain; charset=utf-8' }
        });
      })
    );
    return;
  }

  // Скрипты, стили и иконки: строгое совпадение внутри CACHE_NAME (без смешивания версий JS/CSS)
  const reqUrl = new URL(request.url);
  const isVersionedCode = /\.(js|css)$/i.test(reqUrl.pathname) && reqUrl.search.includes('v=');

  event.respondWith(
    caches.open(CACHE_NAME).then(async (cache) => {
      const exactCached = await cache.match(request);
      if (exactCached) return exactCached;

      try {
        const networkResponse = await fetchNoCacheWithTimeout(request.url, 12000);
        if (isValidResponseForUrl(reqUrl.pathname, networkResponse)) {
          const clone = networkResponse.clone();
          // Не кэшируем в старый кэш версионированные скрипты другой версии и ответы captive-порталов
          if (!isVersionedCode || reqUrl.searchParams.get('v') === APP_VERSION) {
            event.waitUntil(cache.put(request, clone).catch(() => {}));
          }
          return networkResponse;
        }
        // Реальные ошибки 4xx (например 404) возвращаем как есть без кэширования и без подмены на 503 Оффлайн
        if (networkResponse && networkResponse.status >= 400 && networkResponse.status < 500) {
          return networkResponse;
        }
      } catch (e) {}

      // Для иконок и неверсионированных ресурсов допускаем ignoreSearch fallback, но никогда — для JS/CSS другой версии
      if (!isVersionedCode) {
        const fallbackCached = await cache.match(request, { ignoreSearch: true });
        if (fallbackCached) return fallbackCached;
      }

      return new Response('Ресурс недоступен в оффлайн-режиме', {
        status: 503,
        headers: { 'Content-Type': 'text/plain; charset=utf-8' }
      });
    })
  );
});
