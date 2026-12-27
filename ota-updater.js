/* ==========================================================================
   LockIn — Mô-đun Tự Động Cập Nhật OTA từ GitHub Releases (ota-updater.js)
   - Gọi CapacitorUpdater.notifyAppReady() ngay khi khởi động trên Android
   - Tự động kiểm tra GitHub Releases API khi mở app & khi appStateChange (isActive)
   - Tải ota-bundle.zip / web-bundle.zip và kích hoạt ngay qua CapacitorUpdater.set()
   ========================================================================== */

(function (global) {
  'use strict';

  const APP_VERSION = '1.5.2';
  const GITHUB_API_LATEST = 'https://api.github.com/repos/NgThien52/LockIn/releases/latest';
  const LATEST_OTA_ZIP_URL = 'https://github.com/NgThien52/LockIn/releases/latest/download/ota-bundle.zip';
  const LATEST_WEB_ZIP_URL = 'https://github.com/NgThien52/LockIn/releases/latest/download/web-bundle.zip';
  const OTA_STATE_KEY = 'lockin_ota_state_v1';

  function cleanSemVer(ver) {
    return String(ver || '').trim().replace(/^v/i, '');
  }

  function compareSemVer(a, b) {
    const pa = cleanSemVer(a).split('.').map(n => parseInt(n, 10) || 0);
    const pb = cleanSemVer(b).split('.').map(n => parseInt(n, 10) || 0);
    const len = Math.max(pa.length, pb.length, 3);
    for (let i = 0; i < len; i++) {
      const va = pa[i] || 0;
      const vb = pb[i] || 0;
      if (va > vb) return 1;
      if (va < vb) return -1;
    }
    return 0;
  }

  function isNativeAndroid() {
    try {
      return Boolean(global.Capacitor && typeof global.Capacitor.isNativePlatform === 'function' && global.Capacitor.isNativePlatform());
    } catch (e) {
      return false;
    }
  }

  function getUpdaterPlugin() {
    try {
      return global.Capacitor?.Plugins?.CapacitorUpdater || null;
    } catch (e) {
      return null;
    }
  }

  function loadOtaState() {
    try {
      const raw = localStorage.getItem(OTA_STATE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === 'object') {
          return {
            installedVersion: cleanSemVer(parsed.installedVersion) || APP_VERSION,
            lastCheckedAt: Number(parsed.lastCheckedAt) || 0,
            statusMessage: String(parsed.statusMessage || `Đang dùng bản ${APP_VERSION}`)
          };
        }
      }
    } catch (e) {}
    return {
      installedVersion: APP_VERSION,
      lastCheckedAt: 0,
      statusMessage: `Đang dùng bản ${APP_VERSION}`
    };
  }

  function saveOtaState(state) {
    try {
      localStorage.setItem(OTA_STATE_KEY, JSON.stringify(state));
    } catch (e) {}
  }

  const LockInOTA = {
    APP_VERSION,
    checking: false,
    initialized: false,
    state: loadOtaState(),
    onStateChange: null,

    setState(partial) {
      this.state = { ...this.state, ...partial };
      saveOtaState(this.state);
      this.renderUI();
      if (typeof this.onStateChange === 'function') {
        this.onStateChange(this.state);
      }
    },

    showToast(message, tone = 'info') {
      const toast = document.getElementById('otaToast');
      if (!toast) return;
      toast.textContent = message;
      toast.className = `ota-toast show ${tone}`;
      clearTimeout(this._toastTimer);
      this._toastTimer = setTimeout(() => {
        toast.classList.remove('show');
      }, 4500);
    },

    renderUI() {
      const verEl = document.getElementById('otaVersionLabel');
      const statusEl = document.getElementById('otaStatusLabel');
      const btnEl = document.getElementById('checkOtaBtn');

      const displayVer = cleanSemVer(this.state.installedVersion) || APP_VERSION;
      if (verEl) verEl.textContent = `v${displayVer}`;
      if (statusEl) statusEl.textContent = this.state.statusMessage || `Đang dùng bản v${displayVer}`;
      if (btnEl) {
        btnEl.disabled = this.checking;
        btnEl.textContent = this.checking ? 'Đang kiểm tra...' : 'Kiểm tra cập nhật ngay';
      }
    },

    async getInstalledVersion() {
      const updater = getUpdaterPlugin();
      if (updater && typeof updater.current === 'function') {
        try {
          const cur = await updater.current();
          const bundleVer = cleanSemVer(cur?.bundle?.version);
          // Nếu đang chạy bundle tích hợp sẵn (builtin), dùng APP_VERSION đóng gói trong JS
          if (bundleVer && bundleVer !== 'builtin') {
            return compareSemVer(bundleVer, APP_VERSION) >= 0 ? bundleVer : APP_VERSION;
          }
        } catch (e) {
          console.warn('[LockInOTA] CapacitorUpdater.current() error:', e);
        }
      }
      return APP_VERSION;
    },

    async fetchLatestReleaseInfo() {
      const res = await fetch(`${GITHUB_API_LATEST}?t=${Date.now()}`, {
        headers: { Accept: 'application/vnd.github+json' },
        cache: 'no-store'
      });

      if (res.status === 403 || res.status === 429) {
        // Bị giới hạn lượt gọi GitHub API -> dùng đường dẫn chuẩn /releases/latest/download/
        console.warn('[LockInOTA] GitHub API rate limit HTTP', res.status, '-> dùng fallback URL chuẩn');
        return {
          tagName: 'latest',
          cleanVersion: APP_VERSION,
          otaZipDownloadUrl: LATEST_OTA_ZIP_URL,
          fallbackUrls: [LATEST_WEB_ZIP_URL],
          rateLimited: true,
          publishedAt: ''
        };
      }

      if (!res.ok) {
        throw new Error(`GitHub API HTTP ${res.status}`);
      }
      const release = await res.json();
      const tagName = String(release?.tag_name || '');
      const releaseName = String(release?.name || '');
      const releaseBody = String(release?.body || '');
      const assets = Array.isArray(release?.assets) ? release.assets : [];

      const zipAsset = assets.find(a => a.name === 'ota-bundle.zip' && Number(a.size) > 10240)
        || assets.find(a => a.name === 'web-bundle.zip' && Number(a.size) > 10240)
        || assets.find(a => String(a.name || '').toLowerCase().endsWith('.zip') && Number(a.size) > 10240);

      let cleanVersion = '';
      const verMatch = (tagName.match(/v?(\d+\.\d+\.\d+)/i))
        || (releaseName.match(/v?(\d+\.\d+\.\d+)/i))
        || (releaseBody.match(/version:\s*v?(\d+\.\d+\.\d+)/i));
      if (verMatch) {
        cleanVersion = cleanSemVer(verMatch[1]);
      }

      // Trích xuất mã SHA-256 (bắt buộc với @capgo/capacitor-updater v7.54+)
      let checksum = '';
      const digestStr = String(zipAsset?.digest || '');
      const digestMatch = digestStr.match(/sha256:([a-f0-9]{64})/i) || releaseBody.match(/sha256:\s*([a-f0-9]{64})/i);
      if (digestMatch) {
        checksum = digestMatch[1].toLowerCase();
      }

      const candidateUrls = zipAsset
        ? [zipAsset.browser_download_url, LATEST_OTA_ZIP_URL, LATEST_WEB_ZIP_URL].filter((u, idx, arr) => Boolean(u) && arr.indexOf(u) === idx)
        : [];

      return {
        tagName,
        cleanVersion: cleanVersion || APP_VERSION,
        hasZipAsset: Boolean(zipAsset),
        otaZipDownloadUrl: candidateUrls[0] || '',
        fallbackUrls: candidateUrls.slice(1),
        checksum,
        rateLimited: false,
        publishedAt: String(release?.published_at || '')
      };
    },

    async notifyReady() {
      const updater = getUpdaterPlugin();
      if (!isNativeAndroid() || !updater || typeof updater.notifyAppReady !== 'function') return;
      try {
        await updater.notifyAppReady();
        console.log('[LockInOTA] notifyAppReady() thành công cho v' + APP_VERSION);
      } catch (e) {
        console.error('[LockInOTA] notifyAppReady() lỗi:', e);
      }
    },

    async checkForUpdates(manual = false) {
      if (this.checking) return;
      this.checking = true;
      this.setState({ statusMessage: 'Đang kiểm tra bản cập nhật từ GitHub...' });

      try {
        const installedVer = await this.getInstalledVersion();
        const remote = await this.fetchLatestReleaseInfo();
        console.log('[LockInOTA] Phiên bản máy:', installedVer, '| GitHub mới nhất:', remote.cleanVersion, '| Zip:', remote.otaZipDownloadUrl);

        const hasNewer = compareSemVer(remote.cleanVersion, installedVer) > 0;
        if (!hasNewer) {
          const msg = `Đang dùng bản mới nhất (v${installedVer})`;
          this.setState({
            installedVersion: installedVer,
            lastCheckedAt: Date.now(),
            statusMessage: msg
          });
          if (manual) this.showToast(msg, 'ok');
          return;
        }

        const updater = getUpdaterPlugin();
        if (!isNativeAndroid() || !updater) {
          const msg = `Có bản mới v${remote.cleanVersion} trên GitHub (tải lại trang Web để nhận bản mới)`;
          this.setState({
            installedVersion: installedVer,
            lastCheckedAt: Date.now(),
            statusMessage: msg
          });
          if (manual) this.showToast(msg, 'info');
          return;
        }

        if (!remote.hasZipAsset || !remote.otaZipDownloadUrl) {
          const msg = 'Bản phát hành mới chưa có gói cập nhật nhanh (ota-bundle.zip), vui lòng tải APK trực tiếp';
          this.setState({
            installedVersion: installedVer,
            lastCheckedAt: Date.now(),
            statusMessage: msg
          });
          if (manual) this.showToast(msg, 'err');
          return;
        }

        if (!remote.checksum) {
          const msg = 'Bản phát hành mới thiếu mã kiểm tra toàn vẹn (SHA-256), vui lòng tải APK trực tiếp';
          this.setState({
            installedVersion: installedVer,
            lastCheckedAt: Date.now(),
            statusMessage: msg
          });
          if (manual) this.showToast(msg, 'err');
          return;
        }

        // Bắt đầu tải gói OTA trên Android (truyền đủ checksum SHA-256 bắt buộc của CapacitorUpdater v7.54+)
        this.setState({
          installedVersion: installedVer,
          lastCheckedAt: Date.now(),
          statusMessage: `Đang tải bản cập nhật v${remote.cleanVersion}...`
        });
        this.showToast(`Đang tải bản cập nhật v${remote.cleanVersion}...`, 'info');

        const urlsToTry = [remote.otaZipDownloadUrl, ...(remote.fallbackUrls || [])];
        let bundle = null;
        let lastErr = null;
        for (const tryUrl of urlsToTry) {
          try {
            console.log('[LockInOTA] Downloading OTA bundle:', tryUrl, 'sha256:', remote.checksum);
            bundle = await updater.download({
              url: tryUrl,
              version: remote.cleanVersion,
              checksum: remote.checksum
            });
            if (bundle && bundle.id) break;
          } catch (dlErr) {
            console.warn('[LockInOTA] Download failed for', tryUrl, dlErr);
            lastErr = dlErr;
          }
        }

        if (!bundle || !bundle.id) {
          throw lastErr || new Error('Không nhận được bundle.id sau khi tải');
        }

        this.setState({
          installedVersion: remote.cleanVersion,
          lastCheckedAt: Date.now(),
          statusMessage: `Đã cập nhật lên v${remote.cleanVersion} — Đang khởi động lại giao diện...`
        });
        this.showToast(`Đã cập nhật lên v${remote.cleanVersion} — Đang khởi động lại giao diện...`, 'ok');
        console.log('[LockInOTA] Activating OTA bundle id:', bundle.id);

        await updater.set({ id: bundle.id });
      } catch (e) {
        console.error('[LockInOTA] Lỗi kiểm tra/tải OTA:', e);
        const msg = `Kiểm tra cập nhật thất bại: ${e.message || 'Lỗi mạng'}`;
        this.setState({
          lastCheckedAt: Date.now(),
          statusMessage: msg
        });
        if (manual) this.showToast(msg, 'err');
      } finally {
        this.checking = false;
        this.renderUI();
      }
    },

    init() {
      if (this.initialized) return;
      this.initialized = true;
      this.setState({ installedVersion: APP_VERSION });

      if (isNativeAndroid()) {
        this.notifyReady();

        const capApp = global.Capacitor?.Plugins?.App;
        if (capApp && typeof capApp.addListener === 'function') {
          capApp.addListener('appStateChange', ({ isActive }) => {
            if (isActive) {
              console.log('[LockInOTA] App active -> kiểm tra OTA...');
              this.checkForUpdates(false);
            }
          });
        }

        this.checkForUpdates(false);
      } else {
        this.renderUI();
      }
    }
  };

  global.LockInOTA = LockInOTA;
})(window);
