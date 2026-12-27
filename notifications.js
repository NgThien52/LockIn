/* ==========================================================================
   LockIn — Mô-đun Thông Báo Nhắc Nhở Việc Cần Làm Hôm Nay (notifications.js)
   - Chỉ nhắc các đầu việc ngắn hạn chưa hoàn thành trong thẻ "Hôm nay"
   - Tuyệt đối im lặng nếu không có việc hôm nay hoặc đã hoàn thành 100%
   - Không nhắc thói quen
   ========================================================================== */

(function (global) {
  'use strict';

  const REMINDER_SETTINGS_KEY = 'lockin_todo_reminders_v1';
  const CHANNEL_ID = 'lockin_daily_todos';
  const BASE_NOTIFICATION_ID = 9100;
  const TEST_NOTIFICATION_ID = 9199;
  const DEFAULT_TIMES = ['08:30', '14:30', '20:30'];

  function loadSettings() {
    try {
      const raw = localStorage.getItem(REMINDER_SETTINGS_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === 'object') {
          const times = Array.isArray(parsed.reminderTimes) && parsed.reminderTimes.length === 3
            ? parsed.reminderTimes.map(t => /^\d{2}:\d{2}$/.test(String(t)) ? String(t) : '08:30')
            : [...DEFAULT_TIMES];
          return {
            enabled: parsed.enabled !== undefined ? Boolean(parsed.enabled) : true,
            reminderTimes: times
          };
        }
      }
    } catch (e) {}
    return {
      enabled: true,
      reminderTimes: [...DEFAULT_TIMES]
    };
  }

  function saveSettings(settings) {
    try {
      localStorage.setItem(REMINDER_SETTINGS_KEY, JSON.stringify(settings));
    } catch (e) {}
  }

  function isNativeAndroid() {
    try {
      return Boolean(global.Capacitor && typeof global.Capacitor.isNativePlatform === 'function' && global.Capacitor.isNativePlatform());
    } catch (e) {
      return false;
    }
  }

  function getPlugin() {
    try {
      return global.Capacitor?.Plugins?.LocalNotifications || null;
    } catch (e) {
      return null;
    }
  }

  async function ensureNotificationChannel(plugin) {
    if (!plugin || typeof plugin.createChannel !== 'function') return;
    try {
      await plugin.createChannel({
        id: CHANNEL_ID,
        name: 'Nhắc việc cần làm hôm nay',
        description: 'Thông báo nhắc các đầu việc ngắn hạn chưa hoàn thành trong ngày',
        importance: 4,
        visibility: 1
      });
    } catch (e) {
      console.warn('[LockInNotify] Create channel error:', e);
    }
  }

  async function ensureNotificationPermission(options = {}) {
    const { promptUser = true } = options;
    const plugin = getPlugin();
    if (!isNativeAndroid() || !plugin) {
      return { granted: false, state: 'unsupported' };
    }

    await ensureNotificationChannel(plugin);

    try {
      const status = await plugin.checkPermissions();
      const displayState = status?.display || 'prompt';
      if (displayState === 'granted') {
        return { granted: true, state: 'granted' };
      }

      if (promptUser && (displayState === 'prompt' || displayState === 'prompt-with-rationale')) {
        const req = await plugin.requestPermissions();
        const afterState = req?.display || 'denied';
        return {
          granted: afterState === 'granted',
          state: afterState
        };
      }

      return { granted: false, state: displayState };
    } catch (e) {
      console.warn('[LockInNotify] Permission check error:', e);
      return { granted: false, state: 'denied' };
    }
  }

  async function cancelScheduledReminders(plugin) {
    if (!plugin) return;
    try {
      const ids = [];
      for (let i = 0; i < 10; i++) {
        ids.push({ id: BASE_NOTIFICATION_ID + i });
      }
      await plugin.cancel({ notifications: ids });
    } catch (e) {
      console.warn('[LockInNotify] Cancel error:', e);
    }
  }

  function mapPermissionStatus(native, state) {
    if (!native) {
      return {
        isNativeAndroid: false,
        permissionState: 'unsupported',
        statusLabelVi: 'Chế độ Web (Thông báo nhắc lịch hoạt động trên Android APK)',
        canRequestPopup: false
      };
    }
    if (state === 'granted') {
      return {
        isNativeAndroid: true,
        permissionState: 'granted',
        statusLabelVi: 'Đã cấp quyền thông báo trên điện thoại',
        canRequestPopup: false
      };
    }
    if (state === 'prompt' || state === 'prompt-with-rationale') {
      return {
        isNativeAndroid: true,
        permissionState: state,
        statusLabelVi: 'Chưa cấp quyền (Bấm nút bên dưới để cấp quyền)',
        canRequestPopup: true
      };
    }
    return {
      isNativeAndroid: true,
      permissionState: 'denied',
      statusLabelVi: 'Đang bị hệ thống chặn (Cần bật trong Cài đặt điện thoại)',
      canRequestPopup: false
    };
  }

  const LockInNotifications = {
    settings: loadSettings(),

    getSettings() {
      return this.settings;
    },

    updateSettings(partial) {
      this.settings = {
        ...this.settings,
        ...partial
      };
      saveSettings(this.settings);
    },

    async getPermissionStatus() {
      const plugin = getPlugin();
      if (!isNativeAndroid() || !plugin) {
        return mapPermissionStatus(false, 'unsupported');
      }
      try {
        const perm = await plugin.checkPermissions();
        return mapPermissionStatus(true, perm?.display || 'prompt');
      } catch (e) {
        return mapPermissionStatus(true, 'denied');
      }
    },

    async requestPermissionAndSync(appData, todayISO) {
      const plugin = getPlugin();
      if (!isNativeAndroid() || !plugin) {
        alert('Tính năng cấp quyền thông báo Android chỉ hoạt động khi chạy trên ứng dụng LockIn Android APK.');
        return await this.getPermissionStatus();
      }
      const res = await ensureNotificationPermission({ promptUser: true });
      if (res.granted) {
        await this.syncTodayTodoReminders(appData, todayISO);
      } else if (res.state === 'denied') {
        alert('Quyền thông báo đang bị khóa trong Cài đặt điện thoại. Hãy vào Cài đặt điện thoại → Ứng dụng → LockIn → Thông báo → Bật Cho phép thông báo.');
      }
      return await this.getPermissionStatus();
    },

    openAndroidNotificationSettings() {
      try {
        const appPlugin = global.Capacitor?.Plugins?.App;
        if (appPlugin && typeof appPlugin.openSettings === 'function') {
          appPlugin.openSettings();
          return;
        }
      } catch (e) {}

      try {
        if (isNativeAndroid()) {
          global.location.href = 'intent:#Intent;action=android.settings.APP_NOTIFICATION_SETTINGS;S.android.provider.extra.APP_PACKAGE=com.ntt.lockin;end';
          return;
        }
      } catch (e) {}

      alert('Hãy mở Cài đặt điện thoại → Ứng dụng → LockIn → Thông báo → Bật Cho phép thông báo.');
    },

    async syncTodayTodoReminders(appData, todayISO, options = {}) {
      const plugin = getPlugin();
      if (!isNativeAndroid() || !plugin) return;

      await ensureNotificationChannel(plugin);
      await cancelScheduledReminders(plugin);

      if (!this.settings.enabled) return;

      const dayGoals = appData?.days?.[todayISO]?.goals;
      const pendingTasks = dayGoals && typeof dayGoals === 'object'
        ? Object.values(dayGoals).filter(g => g && !g.deleted && !g.done)
        : [];

      // Quy tắc im lặng tuyệt đối: không có việc hoặc đã hoàn thành 100% -> hủy sạch lịch nhắc
      if (pendingTasks.length === 0) return;

      const permRes = await ensureNotificationPermission({ promptUser: Boolean(options.promptUser) });
      if (!permRes.granted) return;

      const now = new Date();
      const previewLines = pendingTasks
        .slice(0, 3)
        .map(t => `• ${String(t.text || '').trim()}`)
        .join('\n');
      const moreSuffix = pendingTasks.length > 3 ? `\n(+${pendingTasks.length - 3} việc khác)` : '';
      const body = `${previewLines}${moreSuffix}`;
      const title = `LockIn • Còn ${pendingTasks.length} việc cần làm hôm nay`;

      const notifications = [];
      this.settings.reminderTimes.forEach((timeStr, idx) => {
        if (!/^\d{2}:\d{2}$/.test(timeStr)) return;
        const [hh, mm] = timeStr.split(':').map(Number);
        const fireAt = new Date(now.getFullYear(), now.getMonth(), now.getDate(), hh, mm, 0, 0);
        if (fireAt.getTime() > now.getTime() + 15000) {
          notifications.push({
            id: BASE_NOTIFICATION_ID + idx,
            channelId: CHANNEL_ID,
            title,
            body,
            schedule: { at: fireAt, allowWhileIdle: true },
            smallIcon: 'ic_launcher',
            iconColor: '#F97316'
          });
        }
      });

      if (notifications.length > 0) {
        try {
          await plugin.schedule({ notifications });
        } catch (e) {
          console.error('[LockInNotify] Schedule error:', e);
        }
      }
    },

    async sendTestNotification(appData, todayISO) {
      const dayGoals = appData?.days?.[todayISO]?.goals;
      const pendingTasks = dayGoals && typeof dayGoals === 'object'
        ? Object.values(dayGoals).filter(g => g && !g.deleted && !g.done)
        : [];

      const title = 'LockIn • Đã kết nối thông báo thành công!';
      const body = pendingTasks.length > 0
        ? `Còn ${pendingTasks.length} việc hôm nay:\n` + pendingTasks.slice(0, 3).map(t => `• ${t.text}`).join('\n')
        : 'Hệ thống nhắc việc hôm nay đã sẵn sàng! (Sẽ tự động im lặng khi không có việc tồn đọng).';

      const plugin = getPlugin();
      if (isNativeAndroid() && plugin) {
        const permRes = await ensureNotificationPermission({ promptUser: true });
        if (!permRes.granted) {
          alert('Quyền thông báo đang bị khóa trong Cài đặt điện thoại. Hãy vào Cài đặt điện thoại → Ứng dụng → LockIn → Thông báo → Bật Cho phép thông báo.');
          return false;
        }
        try {
          await plugin.schedule({
            notifications: [{
              id: TEST_NOTIFICATION_ID,
              channelId: CHANNEL_ID,
              title,
              body,
              schedule: { at: new Date(Date.now() + 2000), allowWhileIdle: true },
              smallIcon: 'ic_launcher',
              iconColor: '#F97316'
            }]
          });
          await this.syncTodayTodoReminders(appData, todayISO);
          return true;
        } catch (e) {
          alert('Không thể gửi thông báo thử nghiệm: ' + e.message);
          return false;
        }
      } else {
        // Trên Web Browser hiển thị preview thông báo trực tiếp
        alert(`[Xem trước thông báo Android]\n\n${title}\n${body}`);
        return true;
      }
    }
  };

  global.LockInNotifications = LockInNotifications;
})(window);
