/* ==========================================================================
   LockIn — Mô-đun Thông Báo Nhắc Nhở Việc Cần Làm Hôm Nay (notifications.js)
   - Chỉ nhắc các đầu việc ngắn hạn chưa hoàn thành trong thẻ "Hôm nay"
   - Tuyệt đối im lặng nếu không có việc hôm nay hoặc đã hoàn thành 100%
   - Không nhắc thói quen
   ========================================================================== */

(function (global) {
  'use strict';

  const REMINDER_SETTINGS_KEY = 'lockin_todo_reminders_v1';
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

  async function ensurePermission(plugin) {
    if (!plugin) return false;
    try {
      const perm = await plugin.checkPermissions();
      if (perm?.display === 'granted') return true;
      const req = await plugin.requestPermissions();
      return req?.display === 'granted';
    } catch (e) {
      console.warn('[LockInNotify] Permission check error:', e);
      return false;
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

    async syncTodayTodoReminders(appData, todayISO) {
      const plugin = getPlugin();
      if (!isNativeAndroid() || !plugin) return;

      await cancelScheduledReminders(plugin);

      if (!this.settings.enabled) return;

      const dayGoals = appData?.days?.[todayISO]?.goals;
      const pendingTasks = dayGoals && typeof dayGoals === 'object'
        ? Object.values(dayGoals).filter(g => g && !g.deleted && !g.done)
        : [];

      // Quy tắc im lặng tuyệt đối: không có việc hoặc đã hoàn thành 100% -> hủy sạch lịch nhắc
      if (pendingTasks.length === 0) return;

      const granted = await ensurePermission(plugin);
      if (!granted) return;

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
            title,
            body,
            schedule: { at: fireAt, allowWhileIdle: true },
            smallIcon: 'ic_launcher',
            iconColor: '#ff6b00'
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

      const title = pendingTasks.length > 0
        ? `LockIn • Còn ${pendingTasks.length} việc cần làm hôm nay`
        : 'LockIn • Thông báo thử nghiệm';
      const body = pendingTasks.length > 0
        ? pendingTasks.slice(0, 3).map(t => `• ${t.text}`).join('\n')
        : 'Hệ thống nhắc việc hôm nay đã sẵn sàng! (Hiện tại bạn chưa có việc tồn đọng hôm nay).';

      const plugin = getPlugin();
      if (isNativeAndroid() && plugin) {
        const granted = await ensurePermission(plugin);
        if (!granted) {
          alert('Ứng dụng chưa được cấp quyền Thông báo trên Android. Hãy bật quyền trong Cài đặt hệ thống!');
          return false;
        }
        try {
          await plugin.schedule({
            notifications: [{
              id: TEST_NOTIFICATION_ID,
              title,
              body,
              schedule: { at: new Date(Date.now() + 2000), allowWhileIdle: true },
              smallIcon: 'ic_launcher',
              iconColor: '#ff6b00'
            }]
          });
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
