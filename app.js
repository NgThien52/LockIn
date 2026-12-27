/* ==========================================================================
   LockIn — Logic nghiệp vụ, quản lý trạng thái, tính toán & giao diện (app.js)
   ========================================================================== */

const WO_TIMER_PERSIST_KEY = 'lockin_wo_timer_v1';

const ICON_CHECK = '<svg class="ico ico-sm" viewBox="0 0 24 24" style="stroke-width:3;"><polyline points="20 6 9 17 4 12"/></svg>';
const ICON_X = '<svg class="ico ico-sm" viewBox="0 0 24 24"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>';

const DOW_LIST = [
  { key: '1', label: 'T2' },
  { key: '2', label: 'T3' },
  { key: '3', label: 'T4' },
  { key: '4', label: 'T5' },
  { key: '5', label: 'T6' },
  { key: '6', label: 'T7' },
  { key: '0', label: 'CN' }
];

let appData = LockInSync.createEmptyAppData();

let selectedBioKey = null;
let viewYear = null;
let viewMonth = null;
let selectedWoDow = String(new Date().getDay());
let lastAddedId = null;

function animateExitAndRun(selector, callback) {
  const el = document.querySelector(selector);
  if (el) {
    el.classList.add('anim-exit');
    setTimeout(callback, 210);
  } else {
    callback();
  }
}

function escapeHTML(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function escapeJsArg(str) {
  return String(str ?? '')
    .replace(/\\/g, '\\\\')
    .replace(/'/g, "\\'")
    .replace(/"/g, '&quot;');
}

function getBioDateKey(dateObj = new Date()) {
  const resetH = Number(appData.settings?.resetHour) || 5;
  const shifted = new Date(dateObj.getTime() - resetH * 3600 * 1000);
  return `${shifted.getFullYear()}-${String(shifted.getMonth() + 1).padStart(2, '0')}-${String(shifted.getDate()).padStart(2, '0')}`;
}

function formatKey(y, mZeroIndexed, d) {
  return `${y}-${String(mZeroIndexed + 1).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

function shiftBioKey(bioKey, deltaDays) {
  const [y, m, d] = bioKey.split('-').map(Number);
  const dt = new Date(y, m - 1, d);
  dt.setDate(dt.getDate() + deltaDays);
  return formatKey(dt.getFullYear(), dt.getMonth(), dt.getDate());
}

function ensureDayRecord(bioKey) {
  if (!appData.days || typeof appData.days !== 'object') appData.days = {};
  if (!appData.days[bioKey] || typeof appData.days[bioKey] !== 'object') {
    appData.days[bioKey] = { goals: {}, sessions: {} };
  }
  const day = appData.days[bioKey];
  if (!day.goals || typeof day.goals !== 'object' || Array.isArray(day.goals)) day.goals = {};
  if (!day.sessions || typeof day.sessions !== 'object' || Array.isArray(day.sessions)) day.sessions = {};
  return day;
}

function getActiveGoalsForDay(bioKey) {
  const rec = appData.days?.[bioKey];
  if (!rec || !rec.goals || typeof rec.goals !== 'object') return [];
  return Object.values(rec.goals)
    .filter(g => g && !g.deleted)
    .sort((a, b) => (Number(a.createdAt) || 0) - (Number(b.createdAt) || 0));
}

function getActiveSessionsForDay(bioKey) {
  const rec = appData.days?.[bioKey];
  if (!rec || !rec.sessions || typeof rec.sessions !== 'object') return [];
  return Object.values(rec.sessions)
    .filter(s => s && !s.deleted)
    .sort((a, b) => (Number(b.createdAt) || 0) - (Number(a.createdAt) || 0));
}

function parseIsoDateUtc(dateStr) {
  if (!dateStr || !/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) return null;
  const [y, m, d] = dateStr.split('-').map(Number);
  return Date.UTC(y, m - 1, d);
}

function getGoalCompletionRatio(ms) {
  const steps = getActiveSteps(ms);
  if (steps.length === 0) return 0;
  const doneCnt = steps.filter(s => s.done).length;
  return doneCnt / steps.length;
}

function isGoalCompleted(ms) {
  const steps = getActiveSteps(ms);
  return steps.length > 0 && steps.every(s => s.done);
}

function getGoalSortTier(ms) {
  if (isGoalCompleted(ms)) return 2;
  return parseIsoDateUtc(ms.deadline) !== null ? 0 : 1;
}

function sortGoalsByDeadline(list) {
  return [...list].sort((a, b) => {
    const aTier = getGoalSortTier(a);
    const bTier = getGoalSortTier(b);
    if (aTier !== bTier) return aTier - bTier;

    // Tầng 0: Chưa hoàn thành & có hạn chót (tăng dần theo deadline)
    if (aTier === 0) {
      const aTime = parseIsoDateUtc(a.deadline);
      const bTime = parseIsoDateUtc(b.deadline);
      if (aTime !== bTime) return aTime - bTime;
      const aRatio = getGoalCompletionRatio(a);
      const bRatio = getGoalCompletionRatio(b);
      if (aRatio !== bRatio) return aRatio - bRatio;
      return (Number(a.createdAt) || 0) - (Number(b.createdAt) || 0);
    }

    // Tầng 1: Chưa hoàn thành & không đặt hạn chót (mới tạo lên trước)
    if (aTier === 1) {
      return (Number(b.createdAt) || 0) - (Number(a.createdAt) || 0);
    }

    // Tầng 2: Đã hoàn thành 100% (mới hoàn thành gần nhất xếp trước)
    return (Number(b.updatedAt) || 0) - (Number(a.updatedAt) || 0);
  });
}

function getActiveMilestones() {
  if (!appData.milestones || typeof appData.milestones !== 'object') return [];
  const active = Object.values(appData.milestones).filter(m => m && !m.deleted);
  return sortGoalsByDeadline(active);
}

function getActiveSteps(ms) {
  if (!ms || !ms.steps || typeof ms.steps !== 'object') return [];
  return Object.values(ms.steps)
    .filter(st => st && !st.deleted)
    .sort((a, b) => {
      const aDl = parseIsoDateUtc(a.deadline);
      const bDl = parseIsoDateUtc(b.deadline);
      if (!a.done && !b.done) {
        if (aDl !== null && bDl !== null && aDl !== bDl) return aDl - bDl;
        if (aDl !== null && bDl === null) return -1;
        if (aDl === null && bDl !== null) return 1;
      }
      return (Number(a.createdAt) || 0) - (Number(b.createdAt) || 0);
    });
}

/* ==================== THÓI QUEN HẰNG NGÀY & CÔNG THỨC CHUỖI MỚI ==================== */
const HABIT_TIME_ORDER = ['morning', 'afternoon', 'evening', 'anytime'];
const HABIT_TIME_LABELS = {
  morning: 'Buổi sáng',
  afternoon: 'Buổi chiều',
  evening: 'Buổi tối',
  anytime: 'Bất kỳ lúc nào'
};
const HABIT_TIME_SHORT = {
  morning: 'Sáng',
  afternoon: 'Chiều',
  evening: 'Tối',
  anytime: 'Linh hoạt'
};
const ICON_SHIELD = '<svg class="ico ico-sm" style="width:12px;height:12px;" viewBox="0 0 24 24"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/></svg>';

let selectedNewHabitTime = 'anytime';

function getHabitLogStatus(log) {
  if (!log || log.deleted) return 'pending';
  if (log.status === 'completed' || log.status === 'skipped') return log.status;
  return log.completed ? 'completed' : 'pending';
}

function getActiveHabits() {
  if (!appData.habits || typeof appData.habits !== 'object') return [];
  return Object.values(appData.habits)
    .filter(h => h && !h.deleted)
    .sort((a, b) => {
      const ordDiff = (Number(a.order) || 0) - (Number(b.order) || 0);
      if (ordDiff !== 0) return ordDiff;
      return (Number(a.createdAt) || 0) - (Number(b.createdAt) || 0);
    });
}

function doesHabitApplyToDate(habit, dateISO) {
  if (!habit || habit.deleted || !habit.isActive) return false;
  const [y, m, d] = dateISO.split('-').map(Number);
  const dow = new Date(y, m - 1, d).getDay(); // 0 = CN, 1..6 = T2..T7
  const freq = habit.frequency || 'daily';

  if (freq === 'daily') return true;
  if (freq === 'weekdays') return dow >= 1 && dow <= 5;
  if (freq === 'weekends') return dow === 0 || dow === 6;
  if (freq === 'custom') {
    const days = Array.isArray(habit.customDays) ? habit.customDays : [];
    return days.includes(dow);
  }
  return true;
}

function getHabitsForDate(dateISO) {
  const todayKey = getBioDateKey();
  const logsMap = (appData.habitLogs && typeof appData.habitLogs === 'object') ? appData.habitLogs : {};
  const habitsMap = (appData.habits && typeof appData.habits === 'object') ? appData.habits : {};

  if (dateISO < todayKey) {
    const dayLogs = Object.values(logsMap)
      .filter(l => l && !l.deleted && l.date === dateISO);

    if (dayLogs.length > 0) {
      return dayLogs
        .map(l => {
          const tpl = habitsMap[l.habitId];
          const status = getHabitLogStatus(l);
          return {
            habitId: l.habitId,
            title: l.titleSnapshot || tpl?.title || 'Thói quen',
            timeOfDay: tpl?.timeOfDay || 'anytime',
            status,
            completed: status === 'completed',
            order: Number(tpl?.order) || 0,
            createdAt: Number(tpl?.createdAt) || 0
          };
        })
        .sort((a, b) => {
          const tDiff = HABIT_TIME_ORDER.indexOf(a.timeOfDay) - HABIT_TIME_ORDER.indexOf(b.timeOfDay);
          if (tDiff !== 0) return tDiff;
          return (a.order - b.order) || (a.createdAt - b.createdAt);
        });
    }
    return [];
  }

  return getActiveHabits()
    .filter(h => doesHabitApplyToDate(h, dateISO))
    .map(h => {
      const logId = `${dateISO}_${h.id}`;
      const log = logsMap[logId];
      const status = getHabitLogStatus(log);
      return {
        habitId: h.id,
        title: h.title,
        timeOfDay: h.timeOfDay || 'anytime',
        status,
        completed: status === 'completed',
        order: Number(h.order) || 0,
        createdAt: Number(h.createdAt) || 0
      };
    })
    .sort((a, b) => {
      const tDiff = HABIT_TIME_ORDER.indexOf(a.timeOfDay) - HABIT_TIME_ORDER.indexOf(b.timeOfDay);
      if (tDiff !== 0) return tDiff;
      return (a.order - b.order) || (a.createdAt - b.createdAt);
    });
}

function isDayHitStandard(bioKey) {
  const habitsForDay = getHabitsForDate(bioKey);
  if (habitsForDay.length === 0) return false;
  const allHandled = habitsForDay.every(h => h.status === 'completed' || h.status === 'skipped');
  const hasRealCompletion = habitsForDay.some(h => h.status === 'completed');
  return allHandled && hasRealCompletion;
}

function calculateCoreStreak() {
  const todayKey = getBioDateKey();
  let streak = 0;

  if (isDayHitStandard(todayKey)) {
    streak = 1;
  }

  let checkKey = shiftBioKey(todayKey, -1);
  while (isDayHitStandard(checkKey)) {
    streak++;
    checkKey = shiftBioKey(checkKey, -1);
  }
  return streak;
}

function calculateHabitIndividualStats(habit) {
  const todayKey = getBioDateKey();
  const logsMap = (appData.habitLogs && typeof appData.habitLogs === 'object') ? appData.habitLogs : {};
  const createdKey = habit.createdAt ? getBioDateKey(new Date(habit.createdAt)) : shiftBioKey(todayKey, -27);
  const effectiveHabit = { ...habit, isActive: true };

  // 1. Lưới nhiệt 28 ngày gần nhất (từ -27 đến hôm nay)
  const last28DaysMatrix = [];
  let completed28 = 0;
  let missed28 = 0;

  for (let offset = -27; offset <= 0; offset++) {
    const dk = shiftBioKey(todayKey, offset);
    const log = logsMap[`${dk}_${habit.id}`];
    const status = getHabitLogStatus(log);
    const scheduled = doesHabitApplyToDate(effectiveHabit, dk);

    let state = 'unscheduled';
    if (status === 'completed') {
      state = 'completed';
      completed28++;
    } else if (status === 'skipped') {
      state = 'skipped';
    } else if (dk === todayKey) {
      state = scheduled ? 'today_pending' : 'unscheduled';
    } else if (dk >= createdKey && scheduled) {
      state = 'missed';
      missed28++;
    }

    last28DaysMatrix.push({ date: dk, state });
  }

  const denom = completed28 + missed28;
  const completionRate28d = denom > 0 ? Math.round((completed28 / denom) * 100) : 0;

  // 2. Chuỗi hiện tại (currentStreak) & Kỷ lục (bestStreak)
  let currentStreak = 0;
  const todayStatus = getHabitLogStatus(logsMap[`${todayKey}_${habit.id}`]);
  if (todayStatus === 'completed') currentStreak = 1;

  let backKey = shiftBioKey(todayKey, -1);
  for (let i = 0; i < 365; i++) {
    const st = getHabitLogStatus(logsMap[`${backKey}_${habit.id}`]);
    if (st === 'completed') {
      currentStreak++;
      backKey = shiftBioKey(backKey, -1);
      continue;
    }
    if (st === 'skipped' || !doesHabitApplyToDate(effectiveHabit, backKey)) {
      if (backKey < createdKey) break;
      backKey = shiftBioKey(backKey, -1);
      continue;
    }
    break;
  }

  // Tính bestStreak từ ngày tạo (hoặc tối đa 365 ngày) đến hôm nay
  let bestStreak = currentStreak;
  let running = 0;
  let scanKey = createdKey < shiftBioKey(todayKey, -364) ? shiftBioKey(todayKey, -364) : createdKey;
  while (scanKey <= todayKey) {
    const st = getHabitLogStatus(logsMap[`${scanKey}_${habit.id}`]);
    if (st === 'completed') {
      running++;
      if (running > bestStreak) bestStreak = running;
    } else if (st !== 'skipped' && doesHabitApplyToDate(effectiveHabit, scanKey) && scanKey < todayKey) {
      running = 0;
    }
    scanKey = shiftBioKey(scanKey, 1);
  }

  return {
    habitId: habit.id,
    currentStreak,
    bestStreak,
    completionRate28d,
    last28DaysMatrix
  };
}

function selectDate(bioKey) {
  selectedBioKey = bioKey;
  const [y, m] = bioKey.split('-').map(Number);
  viewYear = y;
  viewMonth = m - 1;
  renderAll();
}

function changeMonth(delta) {
  viewMonth += delta;
  if (viewMonth > 11) { viewMonth = 0; viewYear++; }
  else if (viewMonth < 0) { viewMonth = 11; viewYear--; }
  renderAll();
}

function jumpToToday() {
  selectDate(getBioDateKey());
}

/* ==================== CHỈ BÁO TRẠNG THÁI ĐỒNG BỘ ==================== */
function formatSyncTimeLabel(ts) {
  if (!ts) return '';
  const diff = Date.now() - ts;
  if (diff < 60000) return 'Vừa xong';
  const dt = new Date(ts);
  return `${String(dt.getHours()).padStart(2, '0')}:${String(dt.getMinutes()).padStart(2, '0')}`;
}

function renderSyncStatusUI(status, detail, lastSuccessAt) {
  const pill = document.getElementById('syncBadge');
  const label = document.getElementById('syncLabel');
  const settingsPill = document.getElementById('settingsSyncBadge');
  const settingsLabel = document.getElementById('settingsSyncLabel');

  let desktopText = 'Lưu trên máy';
  let mobileText = 'Lưu máy';
  let fullText = 'Lưu trên máy';
  let titleText = 'Chưa cấu hình Firebase URL — Dữ liệu đang lưu cục bộ trên thiết bị';

  if (status === 'synced') {
    const timeTag = formatSyncTimeLabel(lastSuccessAt || LockInSync.lastSuccessAt || appData?.meta?.lastSyncedAt);
    desktopText = timeTag ? `Đã đồng bộ tự động • ${timeTag}` : 'Đã đồng bộ tự động';
    mobileText = 'Đã đồng bộ';
    fullText = timeTag ? `Đã đồng bộ tự động (${timeTag})` : 'Đã đồng bộ tự động';
    titleText = 'Dữ liệu đã đồng bộ tự động hai chiều với Firebase Realtime Database';
  } else if (status === 'syncing') {
    desktopText = 'Đang đồng bộ...';
    mobileText = 'Đang đồng bộ...';
    fullText = 'Đang đồng bộ...';
    titleText = 'Đang tự động gửi/nhận dữ liệu với đám mây';
  } else if (status === 'offline') {
    desktopText = 'Mất kết nối mạng';
    mobileText = 'Lưu tạm';
    fullText = detail || 'Thiết bị đang mất kết nối Internet';
    titleText = fullText;
  } else if (status === 'error') {
    desktopText = 'Lỗi kết nối Firebase';
    mobileText = 'Lỗi đồng bộ';
    fullText = detail || 'Lỗi kết nối Firebase';
    titleText = fullText;
  }

  if (pill && label) {
    pill.className = `sync-pill ${status}`;
    label.innerHTML = `<span class="sync-label-full">${escapeHTML(desktopText)}</span><span class="sync-label-short">${escapeHTML(mobileText)}</span>`;
    pill.title = titleText;
  }
  if (settingsPill && settingsLabel) {
    settingsPill.className = `sync-pill ${status}`;
    settingsLabel.textContent = fullText;
    settingsPill.title = titleText;
  }

  renderSyncMetaInfo();
  loadReminderSettingsUI();
}

function renderSyncMetaInfo() {
  const box = document.getElementById('syncMetaInfo');
  if (!box) return;
  const meta = appData.meta || {};
  const isApk = LockInSync.DEVICE_ID.startsWith('apk_');
  const deviceLabel = isApk ? `Ứng dụng Android (${LockInSync.DEVICE_ID})` : `Trình duyệt Web (${LockInSync.DEVICE_ID})`;
  const lastRollover = meta.lastRolloverDate || 'Chưa chạy';
  const lastSyncStr = meta.lastSyncedAt
    ? new Date(meta.lastSyncedAt).toLocaleString('vi-VN')
    : 'Chưa đồng bộ';
  const modBy = String(meta.lastModifiedBy || '');
  const lastBy = modBy.startsWith('apk_') || modBy === 'android_apk'
    ? 'Điện thoại (Android APK)'
    : (modBy.startsWith('web_') || modBy === 'web_pc' ? 'Máy tính / Web' : 'Chưa rõ');

  box.innerHTML = `
    <div>Thiết bị hiện tại: <strong>${escapeHTML(deviceLabel)}</strong></div>
    <div>Cập nhật gần nhất bởi: <strong>${escapeHTML(lastBy)}</strong> (${escapeHTML(lastSyncStr)})</div>
    <div>Ngày đã dời việc tự động: <strong>${escapeHTML(lastRollover)}</strong></div>
  `;
}

function manualSyncClick() {
  if (LockInSync.hasFirebaseConfig()) {
    LockInSync.flushOfflineQueue().then(() =>
      LockInSync.pullAndMerge({ silent: false })
    ).then(async (ok) => {
      if (ok) {
        await LockInSync.runSafeAutoRollover(getBioDateKey());
        renderAll();
      }
    });
  } else {
    switchTab('settings', document.querySelector('.nav-btn[data-tab="settings"]'));
  }
}

function getActiveWorkoutHistory() {
  const merged = {};
  const addFrom = (map) => {
    if (!map || typeof map !== 'object') return;
    Object.values(map).forEach(h => {
      if (!h || !h.id) return;
      const existing = merged[h.id];
      if (!existing || (Number(h.updatedAt) || 0) >= (Number(existing.updatedAt) || 0)) {
        merged[h.id] = h;
      }
    });
  };
  addFrom(appData.workoutV2?.history);
  addFrom(appData.workoutSessions);
  return Object.values(merged)
    .filter(h => h && !h.deleted)
    .sort((a, b) => (Number(b.createdAt) || 0) - (Number(a.createdAt) || 0));
}
/* ==================== CÂU NÓI ĐỘNG LỰC MỖI NGÀY ==================== */
function renderDailyQuote() {
  const box = document.getElementById('dailyQuoteBox');
  if (!box) return;

  const pool = (typeof DAILY_QUOTES !== 'undefined' && Array.isArray(DAILY_QUOTES) && DAILY_QUOTES.length > 0)
    ? DAILY_QUOTES
    : [{ t: 'Kỷ luật là chọn thứ mình muốn nhất thay vì thứ mình muốn ngay lúc này.', a: 'Abraham Lincoln' }];

  const todayKey = getBioDateKey();
  const [y, m, d] = todayKey.split('-').map(Number);

  const epochDays = Math.floor(Date.UTC(y, m - 1, d) / 86400000) - Math.floor(Date.UTC(2026, 0, 1) / 86400000);
  const idx = (((epochDays * 7919) % pool.length) + pool.length) % pool.length;

  const q = pool[idx] || pool[0];
  box.innerHTML = `
    <div class="daily-quote-tag">
      <svg class="ico ico-sm" viewBox="0 0 24 24" style="width:12px;height:12px;"><polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2"/></svg>
      <span>Tư duy hôm nay</span>
    </div>
    <div class="daily-quote-text">“${escapeHTML(q.t)}”</div>
    <span class="daily-quote-author">— ${escapeHTML(q.a)}</span>
  `;
}

function populateGoalLinkSelects() {
  const activeGoals = getActiveMilestones().filter(ms => !isGoalCompleted(ms));
  const optionsHtml = `<option value="">🎯 Gắn mục tiêu (Không bắt buộc)</option>` +
    activeGoals.map(ms => `<option value="${escapeHTML(ms.id)}">🎯 ${escapeHTML(ms.title)}</option>`).join('');

  const coreSel = document.getElementById('newCoreGoalSelect');
  if (coreSel) {
    const prev = coreSel.value;
    coreSel.innerHTML = optionsHtml;
    if (prev && activeGoals.some(ms => ms.id === prev)) {
      coreSel.value = prev;
    }
    onCoreGoalSelectChange();
  }

  const habitSel = document.getElementById('newHabitGoalSelect');
  if (habitSel) {
    const prev = habitSel.value;
    habitSel.innerHTML = optionsHtml;
    if (prev && activeGoals.some(ms => ms.id === prev)) {
      habitSel.value = prev;
    }
  }
}

function onCoreGoalSelectChange() {
  const coreSel = document.getElementById('newCoreGoalSelect');
  const stepSel = document.getElementById('newCoreStepSelect');
  if (!coreSel || !stepSel) return;

  const goalId = coreSel.value;
  if (!goalId || !appData.milestones?.[goalId]) {
    stepSel.style.display = 'none';
    stepSel.innerHTML = `<option value="">-- Gắn chặng nhỏ (Tùy chọn) --</option>`;
    return;
  }

  const pendingSteps = getActiveSteps(appData.milestones[goalId]).filter(st => !st.done);
  if (pendingSteps.length === 0) {
    stepSel.style.display = 'none';
    stepSel.innerHTML = `<option value="">-- Gắn chặng nhỏ (Tùy chọn) --</option>`;
    return;
  }

  const prevStep = stepSel.value;
  stepSel.style.display = 'block';
  stepSel.innerHTML = `<option value="">-- Gắn chặng nhỏ (Tùy chọn) --</option>` +
    pendingSteps.map(st => `<option value="${escapeHTML(st.id)}">↳ ${escapeHTML(st.text)}</option>`).join('');
  if (prevStep && pendingSteps.some(st => st.id === prevStep)) {
    stepSel.value = prevStep;
  }
}

function getGoalLinkLabelHTML(linkedGoalId, linkedMilestoneId) {
  if (!linkedGoalId) return '';
  const ms = appData.milestones?.[linkedGoalId];
  if (!ms || ms.deleted) return '';
  let label = `🎯 ${ms.title}`;
  if (linkedMilestoneId && ms.steps?.[linkedMilestoneId] && !ms.steps[linkedMilestoneId].deleted) {
    label += ` • ${ms.steps[linkedMilestoneId].text}`;
  }
  return `<div class="goal-link-badge">${escapeHTML(label)}</div>`;
}

function getGoalActionStats(ms) {
  const todayKey = getBioDateKey();
  const [ty, tm, td] = todayKey.split('-').map(Number);
  const todayUtc = Date.UTC(ty, tm - 1, td);
  let actionCount = 0;
  let lastActionKey = '';

  Object.keys(appData.days || {}).forEach(dk => {
    const goals = appData.days[dk]?.goals;
    if (!goals || typeof goals !== 'object') return;
    Object.values(goals).forEach(t => {
      if (t && !t.deleted && t.done && t.linkedGoalId === ms.id) {
        actionCount++;
        if (!lastActionKey || dk > lastActionKey) lastActionKey = dk;
      }
    });
  });

  const habitsMap = appData.habits || {};
  Object.values(appData.habitLogs || {}).forEach(l => {
    if (!l || l.deleted) return;
    const status = getHabitLogStatus(l);
    if (status === 'completed') {
      const h = habitsMap[l.habitId];
      if (h && !h.deleted && h.linkedGoalId === ms.id) {
        actionCount++;
        if (l.date && (!lastActionKey || l.date > lastActionKey)) lastActionKey = l.date;
      }
    }
  });

  let daysSinceLast = 0;
  let lastLabel = 'Chưa có';
  if (lastActionKey && /^\d{4}-\d{2}-\d{2}$/.test(lastActionKey)) {
    const [ly, lm, ld] = lastActionKey.split('-').map(Number);
    daysSinceLast = Math.max(0, Math.round((todayUtc - Date.UTC(ly, lm - 1, ld)) / 86400000));
    lastLabel = daysSinceLast === 0 ? 'Hôm nay' : `${daysSinceLast} ngày trước`;
  } else if (ms.createdAt) {
    const createdKey = getBioDateKey(new Date(ms.createdAt));
    const [cy, cm, cd] = createdKey.split('-').map(Number);
    daysSinceLast = Math.max(0, Math.round((todayUtc - Date.UTC(cy, cm - 1, cd)) / 86400000));
  }

  return { actionCount, lastActionKey, lastLabel, daysSinceLast };
}

function syncTodoRemindersIfReady() {
  if (window.LockInNotifications && typeof window.LockInNotifications.syncTodayTodoReminders === 'function') {
    window.LockInNotifications.syncTodayTodoReminders(appData, getBioDateKey());
  }
}

/* ==================== VIỆC NGẮN HẠN TRONG NGÀY (XÓA MỀM + PATCH TỪNG ID) ==================== */
function addCoreGoal() {
  const input = document.getElementById('newCoreInput');
  const text = input.value.trim();
  if (!text) return;

  const goalSel = document.getElementById('newCoreGoalSelect');
  const stepSel = document.getElementById('newCoreStepSelect');
  const linkedGoalId = goalSel ? goalSel.value : '';
  const linkedMilestoneId = (linkedGoalId && stepSel && stepSel.style.display !== 'none') ? stepSel.value : '';

  const activeKey = selectedBioKey || getBioDateKey();
  const day = ensureDayRecord(activeKey);
  const now = Date.now();
  const id = LockInSync.generateId('task');
  const task = {
    id,
    text,
    done: false,
    targetDate: activeKey,
    createdAt: now,
    updatedAt: now,
    deleted: false
  };
  if (linkedGoalId) task.linkedGoalId = linkedGoalId;
  if (linkedMilestoneId) task.linkedMilestoneId = linkedMilestoneId;

  day.goals[id] = task;
  lastAddedId = id;
  input.value = '';
  renderAll();
  syncTodoRemindersIfReady();
  LockInSync.patchChanges({
    [`days/${activeKey}/goals/${id}`]: task
  });
}

function toggleCoreGoal(id) {
  const activeKey = selectedBioKey || getBioDateKey();
  const day = ensureDayRecord(activeKey);
  const g = day.goals[id];
  if (!g || g.deleted) return;

  const now = Date.now();
  g.done = !g.done;
  g.updatedAt = now;

  const patches = {
    [`days/${activeKey}/goals/${id}`]: g
  };

  // Nếu việc hôm nay gắn thẳng vào một chặng nhỏ của mục tiêu -> tự động hoàn thành chặng nhỏ đó
  if (g.done && g.linkedGoalId && g.linkedMilestoneId) {
    const ms = appData.milestones?.[g.linkedGoalId];
    const st = ms?.steps?.[g.linkedMilestoneId];
    if (ms && !ms.deleted && st && !st.deleted && !st.done) {
      st.done = true;
      st.updatedAt = now;
      ms.updatedAt = now;
      patches[`milestones/${g.linkedGoalId}/steps/${g.linkedMilestoneId}`] = st;
      patches[`milestones/${g.linkedGoalId}/updatedAt`] = now;
    }
  }

  renderAll();
  syncTodoRemindersIfReady();
  LockInSync.patchChanges(patches);
}

function deleteCoreGoal(id) {
  const activeKey = selectedBioKey || getBioDateKey();
  const day = ensureDayRecord(activeKey);
  const g = day.goals[id];
  if (!g) return;

  animateExitAndRun(`.goal-item[data-task-id="${CSS.escape ? CSS.escape(id) : id}"]`, () => {
    const now = Date.now();
    g.deleted = true;
    g.deletedAt = now;
    g.updatedAt = now;

    renderAll();
    syncTodoRemindersIfReady();
    LockInSync.patchChanges({
      [`days/${activeKey}/goals/${id}`]: g
    });
  });
}

/* ==================== MỤC TIÊU DÀI HẠN & ĐẾM NGƯỢC DEADLINE ==================== */
function addMilestone() {
  const input = document.getElementById('newMilestoneTitle');
  const dlInput = document.getElementById('newMilestoneDeadline');
  const title = input.value.trim();
  if (!title) return;

  if (!appData.milestones || typeof appData.milestones !== 'object') {
    appData.milestones = {};
  }

  const now = Date.now();
  const id = LockInSync.generateId('goal');
  const ms = {
    id,
    title,
    deadline: dlInput ? (dlInput.value || '') : '',
    steps: {},
    createdAt: now,
    updatedAt: now,
    deleted: false
  };

  appData.milestones[id] = ms;
  lastAddedId = id;
  input.value = '';
  if (dlInput) dlInput.value = '';

  renderMilestonesAndStats();
  LockInSync.patchChanges({
    [`milestones/${id}`]: ms
  });
}

function editMilestoneDeadline(msId) {
  const ms = appData.milestones?.[msId];
  if (!ms || ms.deleted) return;
  const val = prompt('Nhập ngày hạn chót mới theo định dạng YYYY-MM-DD (để trống để xóa hạn):', ms.deadline || '');
  if (val === null) return;
  const trimmed = val.trim();
  if (trimmed && !/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
    return alert('Định dạng ngày chưa đúng! Hãy nhập dạng YYYY-MM-DD (VD: 2027-05-15).');
  }
  const now = Date.now();
  ms.deadline = trimmed;
  ms.updatedAt = now;
  renderMilestonesAndStats();
  LockInSync.patchChanges({
    [`milestones/${msId}/deadline`]: trimmed,
    [`milestones/${msId}/updatedAt`]: now
  });
}

function deleteMilestone(msId) {
  if (!confirm('Xóa mục tiêu dài hạn này?')) return;
  const ms = appData.milestones?.[msId];
  if (!ms) return;

  animateExitAndRun(`.ms-card[data-ms-id="${CSS.escape ? CSS.escape(msId) : msId}"]`, () => {
    const now = Date.now();
    ms.deleted = true;
    ms.deletedAt = now;
    ms.updatedAt = now;

    renderMilestonesAndStats();
    LockInSync.patchChanges({
      [`milestones/${msId}/deleted`]: true,
      [`milestones/${msId}/deletedAt`]: now,
      [`milestones/${msId}/updatedAt`]: now
    });
  });
}

function addMilestoneStep(msId) {
  const inp = document.getElementById(`msStepInput_${msId}`);
  if (!inp) return;
  const text = inp.value.trim();
  if (!text) return;

  const ms = appData.milestones?.[msId];
  if (!ms || ms.deleted) return;
  if (!ms.steps || typeof ms.steps !== 'object') ms.steps = {};

  const now = Date.now();
  const stepId = LockInSync.generateId('step');
  const step = {
    id: stepId,
    text,
    done: false,
    createdAt: now,
    updatedAt: now,
    deleted: false
  };

  ms.steps[stepId] = step;
  ms.updatedAt = now;
  inp.value = '';

  renderMilestonesAndStats();
  LockInSync.patchChanges({
    [`milestones/${msId}/steps/${stepId}`]: step,
    [`milestones/${msId}/updatedAt`]: now
  });
}

function toggleMilestoneStep(msId, stepId) {
  const ms = appData.milestones?.[msId];
  const st = ms?.steps?.[stepId];
  if (!st || st.deleted) return;

  // FLIP First: chụp vị trí Y của các thẻ mục tiêu trước khi sắp xếp lại
  const firstTops = {};
  document.querySelectorAll('#milestonesContainer .ms-card[data-ms-id]').forEach(el => {
    firstTops[el.getAttribute('data-ms-id')] = el.getBoundingClientRect().top;
  });

  const now = Date.now();
  st.done = !st.done;
  st.updatedAt = now;
  ms.updatedAt = now;

  renderMilestonesAndStats();

  // FLIP Invert & Play: trượt mượt nếu thứ tự mục tiêu thay đổi (đạt 100% đẩy xuống cuối)
  requestAnimationFrame(() => {
    document.querySelectorAll('#milestonesContainer .ms-card[data-ms-id]').forEach(el => {
      const id = el.getAttribute('data-ms-id');
      const oldTop = firstTops[id];
      if (oldTop === undefined) return;
      const newTop = el.getBoundingClientRect().top;
      const deltaY = oldTop - newTop;
      if (Math.abs(deltaY) > 2) {
        el.style.transition = 'none';
        el.style.transform = `translateY(${deltaY}px)`;
        el.getBoundingClientRect();
        el.style.transition = 'transform 320ms var(--ease-spring), opacity 220ms ease';
        el.style.transform = 'translateY(0)';
      }
    });
  });

  LockInSync.patchChanges({
    [`milestones/${msId}/steps/${stepId}`]: st,
    [`milestones/${msId}/updatedAt`]: now
  });
}

function deleteMilestoneStep(msId, stepId) {
  const ms = appData.milestones?.[msId];
  const st = ms?.steps?.[stepId];
  if (!st) return;

  const now = Date.now();
  st.deleted = true;
  st.deletedAt = now;
  st.updatedAt = now;
  ms.updatedAt = now;

  renderMilestonesAndStats();
  LockInSync.patchChanges({
    [`milestones/${msId}/steps/${stepId}`]: st,
    [`milestones/${msId}/updatedAt`]: now
  });
}

function getDeadlineBadgeHTML(ms, pct, todayKey) {
  const steps = getActiveSteps(ms);
  const safeId = escapeJsArg(ms.id);
  if (pct === 100 && steps.length > 0) {
    return `<span class="ms-deadline-pill done-all" onclick="editMilestoneDeadline('${safeId}')">✓ Đã hoàn thành mục tiêu</span>`;
  }
  if (!ms.deadline) {
    return `<span class="ms-deadline-pill" onclick="editMilestoneDeadline('${safeId}')">+ Đặt hạn chót</span>`;
  }
  const [ty, tm, td] = todayKey.split('-').map(Number);
  const [dy, dm, dd] = ms.deadline.split('-').map(Number);
  const diffDays = Math.round((Date.UTC(dy, dm - 1, dd) - Date.UTC(ty, tm - 1, td)) / 86400000);
  const dateLabel = `${String(dd).padStart(2, '0')}/${String(dm).padStart(2, '0')}/${dy}`;

  if (diffDays <= 0) {
    const label = diffDays === 0 ? `Hạn chót HÔM NAY (${dateLabel})` : `Quá hạn ${Math.abs(diffDays)} ngày (${dateLabel})`;
    return `<span class="ms-deadline-pill urgent" onclick="editMilestoneDeadline('${safeId}')">${label}</span>`;
  }
  const cls = diffDays < 7 ? 'warn' : '';
  return `<span class="ms-deadline-pill ${cls}" onclick="editMilestoneDeadline('${safeId}')">Còn ${diffDays} ngày • Đích ${dateLabel}</span>`;
}

function renderMilestonesAndStats() {
  const todayKey = getBioDateKey();
  const monthPrefix = todayKey.slice(0, 7);
  const [y, m] = todayKey.split('-').map(Number);
  const daysInMonth = new Date(y, m, 0).getDate();

  let monthHitDays = 0;
  let monthWoCount = 0;

  Object.keys(appData.days || {}).forEach(k => {
    if (k.startsWith(monthPrefix) && isDayHitStandard(k)) {
      monthHitDays++;
    }
  });

  getActiveWorkoutHistory().forEach(h => {
    if ((h.dateKey && h.dateKey.startsWith(monthPrefix)) || (h.header && h.header.includes(`/${String(m).padStart(2, '0')}/${y}`))) {
      monthWoCount++;
    }
  });

  const streakEl = document.getElementById('statStreakDays');
  if (streakEl) {
    streakEl.textContent = `${calculateCoreStreak()} ngày`;
    document.getElementById('statMonthHit').textContent = `${monthHitDays}/${daysInMonth}`;
    document.getElementById('statMonthWo').textContent = `${monthWoCount} buổi`;
  }

  const container = document.getElementById('milestonesContainer');
  if (!container) return;

  const activeMilestones = getActiveMilestones();

  if (activeMilestones.length === 0) {
    container.innerHTML = `<div class="forge-card" style="text-align:center; color:var(--muted); font-size:0.82rem;">Chưa có mục tiêu dài hạn nào. Nhập tên mục tiêu và hạn chót ở trên để bắt đầu!</div>`;
    return;
  }

  container.innerHTML = activeMilestones.map(ms => {
    const steps = getActiveSteps(ms);
    const total = steps.length;
    const doneCnt = steps.filter(s => s.done).length;
    const pct = total > 0 ? Math.round((doneCnt / total) * 100) : 0;
    const isDoneAll = total > 0 && doneCnt === total;
    const dlBadge = getDeadlineBadgeHTML(ms, pct, todayKey);
    const safeMsId = escapeJsArg(ms.id);

    const isNew = lastAddedId === ms.id;
    const actionStats = getGoalActionStats(ms);
    const showNeglect = !isDoneAll && actionStats.daysSinceLast >= 5;

    return `
      <div class="ms-card ${isDoneAll ? 'ms-done-all' : ''} ${isNew ? 'anim-enter' : ''}" data-ms-id="${escapeHTML(ms.id)}">
        <div class="ms-header">
          <div>
            <div class="ms-title">${escapeHTML(ms.title)}</div>
            ${dlBadge}
            <div class="ms-action-stats">⚡ Đã hành động: ${actionStats.actionCount} lượt • Gần nhất: ${escapeHTML(actionStats.lastLabel)}</div>
            ${showNeglect ? `<div class="ms-neglect-pill">⚠️ Bỏ quên ${actionStats.daysSinceLast} ngày chưa có hành động</div>` : ''}
          </div>
          <div style="display:flex; align-items:center; gap:6px;">
            <span class="ms-pct">${doneCnt}/${total} (${pct}%)</span>
            <button class="filter-chip" style="padding:4px 7px;" onclick="deleteMilestone('${safeMsId}')" title="Xóa mục tiêu">${ICON_X}</button>
          </div>
        </div>
        <div class="ms-track">
          <div class="ms-fill" style="width:${pct}%;"></div>
        </div>
        <div class="ms-steps">
          ${steps.map(st => {
            const safeStId = escapeJsArg(st.id);
            return `
              <div class="ms-step ${st.done ? 'done' : ''}">
                <div class="ms-step-left" onclick="toggleMilestoneStep('${safeMsId}', '${safeStId}')">
                  <div class="ms-box">${st.done ? ICON_CHECK : ''}</div>
                  <span>${escapeHTML(st.text)}</span>
                </div>
                <button style="background:none; border:none; color:var(--muted); cursor:pointer; padding:2px;" onclick="deleteMilestoneStep('${safeMsId}', '${safeStId}')">${ICON_X}</button>
              </div>
            `;
          }).join('')}
        </div>
        <div style="display:flex; gap:6px; margin-top:10px;">
          <input type="text" class="forge-input" style="margin-bottom:0; padding:7px 10px; font-size:0.78rem;" id="msStepInput_${escapeHTML(ms.id)}" placeholder="Thêm chặng nhỏ tiếp theo..." onkeypress="if(event.key==='Enter') addMilestoneStep('${safeMsId}')"/>
          <button class="filter-chip active" style="border-radius:10px; padding:0 12px;" onclick="addMilestoneStep('${safeMsId}')">+</button>
        </div>
      </div>
    `;
  }).join('');
}

/* ==================== TAB THÓI QUEN & ĐỔ DỮ LIỆU SANG HÔM NAY ==================== */
function formatHabitFrequencyLabel(habit) {
  const freq = habit.frequency || 'daily';
  if (freq === 'daily') return 'Mỗi ngày';
  if (freq === 'weekdays') return 'T2 – T6';
  if (freq === 'weekends') return 'T7 – CN';
  if (freq === 'custom') {
    const map = { 1: 'T2', 2: 'T3', 3: 'T4', 4: 'T5', 5: 'T6', 6: 'T7', 0: 'CN' };
    const order = [1, 2, 3, 4, 5, 6, 0];
    const days = Array.isArray(habit.customDays) ? habit.customDays : [];
    const labels = order.filter(d => days.includes(d)).map(d => map[d]);
    return labels.length > 0 ? labels.join(', ') : 'Chưa chọn thứ';
  }
  return 'Mỗi ngày';
}

function selectHabitTimePill(btn) {
  if (!btn) return;
  document.querySelectorAll('#habitTimePills .filter-chip').forEach(b => b.classList.remove('active'));
  btn.classList.add('active');
  selectedNewHabitTime = btn.getAttribute('data-time') || 'anytime';
}

function quickAddHabit(title, timeOfDay) {
  const inp = document.getElementById('newHabitInput');
  if (inp) inp.value = title;
  const pill = document.querySelector(`#habitTimePills .filter-chip[data-time="${timeOfDay}"]`);
  if (pill) selectHabitTimePill(pill);
  addHabitTemplate();
}

function toggleHabitCustomDaysUI() {
  const freqEl = document.getElementById('newHabitFreq');
  const rowEl = document.getElementById('habitCustomDaysRow');
  if (!freqEl || !rowEl) return;
  rowEl.style.display = freqEl.value === 'custom' ? 'grid' : 'none';
}

function toggleCustomDayBtn(btn) {
  if (btn) btn.classList.toggle('active');
}

function addHabitTemplate() {
  const inp = document.getElementById('newHabitInput');
  const freqEl = document.getElementById('newHabitFreq');
  if (!inp || !freqEl) return;

  const title = inp.value.trim();
  if (!title) return;

  const frequency = freqEl.value || 'daily';
  let customDays = [0, 1, 2, 3, 4, 5, 6];
  if (frequency === 'weekdays') customDays = [1, 2, 3, 4, 5];
  else if (frequency === 'weekends') customDays = [0, 6];
  else if (frequency === 'custom') {
    customDays = Array.from(document.querySelectorAll('#habitCustomDaysRow .habit-day-btn.active'))
      .map(btn => Number(btn.getAttribute('data-day')))
      .filter(n => !isNaN(n));
    if (customDays.length === 0) {
      return alert('Hãy chọn ít nhất 1 ngày trong tuần cho thói quen này!');
    }
  }

  if (!appData.habits || typeof appData.habits !== 'object') {
    appData.habits = {};
  }

  const goalSel = document.getElementById('newHabitGoalSelect');
  const linkedGoalId = goalSel ? goalSel.value : '';

  const now = Date.now();
  const id = LockInSync.generateId('habit');
  const activeHabits = getActiveHabits();
  const maxOrder = activeHabits.reduce((max, h) => Math.max(max, Number(h.order) || 0), -1);
  const habit = {
    id,
    title,
    category: '',
    timeOfDay: selectedNewHabitTime || 'anytime',
    frequency,
    customDays,
    isActive: true,
    order: maxOrder + 1,
    createdAt: now,
    updatedAt: now,
    deleted: false
  };
  if (linkedGoalId) habit.linkedGoalId = linkedGoalId;

  appData.habits[id] = habit;
  lastAddedId = id;
  inp.value = '';
  renderAll();
  LockInSync.patchChanges({
    [`habits/${id}`]: habit
  });
}

function moveHabitOrder(habitId, delta) {
  const habits = getActiveHabits();
  const idx = habits.findIndex(h => h.id === habitId);
  const swapIdx = idx + delta;
  if (idx < 0 || swapIdx < 0 || swapIdx >= habits.length) return;

  const now = Date.now();
  // Chuẩn hóa lại toàn bộ chỉ số order trước khi hoán đổi
  habits.forEach((h, i) => { h.order = i; });
  const a = habits[idx];
  const b = habits[swapIdx];
  const tmp = a.order;
  a.order = b.order;
  b.order = tmp;
  a.updatedAt = now;
  b.updatedAt = now;

  renderAll();
  LockInSync.patchChanges({
    [`habits/${a.id}/order`]: a.order,
    [`habits/${a.id}/updatedAt`]: now,
    [`habits/${b.id}/order`]: b.order,
    [`habits/${b.id}/updatedAt`]: now
  });
}

function toggleHabitActive(habitId) {
  const habit = appData.habits?.[habitId];
  if (!habit || habit.deleted) return;

  const now = Date.now();
  habit.isActive = !habit.isActive;
  habit.updatedAt = now;
  renderAll();
  LockInSync.patchChanges({
    [`habits/${habitId}/isActive`]: habit.isActive,
    [`habits/${habitId}/updatedAt`]: now
  });
}

function editHabitTemplate(habitId) {
  const habit = appData.habits?.[habitId];
  if (!habit || habit.deleted) return;

  const nextTitle = prompt('Chỉnh sửa tên thói quen:', habit.title || '');
  if (nextTitle === null) return;
  const trimmed = nextTitle.trim();
  if (!trimmed) return;

  const now = Date.now();
  habit.title = trimmed;
  habit.updatedAt = now;
  renderAll();
  LockInSync.patchChanges({
    [`habits/${habitId}/title`]: trimmed,
    [`habits/${habitId}/updatedAt`]: now
  });
}

function deleteHabitTemplate(habitId) {
  if (!confirm('Xóa thói quen này? (Lịch sử các ngày trước vẫn được giữ nguyên)')) return;
  const habit = appData.habits?.[habitId];
  if (!habit) return;

  animateExitAndRun(`.habit-card[data-habit-id="${CSS.escape ? CSS.escape(habitId) : habitId}"]`, () => {
    const now = Date.now();
    habit.deleted = true;
    habit.deletedAt = now;
    habit.updatedAt = now;
    renderAll();
    LockInSync.patchChanges({
      [`habits/${habitId}/deleted`]: true,
      [`habits/${habitId}/deletedAt`]: now,
      [`habits/${habitId}/updatedAt`]: now
    });
  });
}

function toggleDailyHabit(dateISO, habitId, titleSnapshot) {
  if (!appData.habitLogs || typeof appData.habitLogs !== 'object') {
    appData.habitLogs = {};
  }
  const logId = `${dateISO}_${habitId}`;
  const existing = appData.habitLogs[logId];
  const currentStatus = getHabitLogStatus(existing);
  const nextStatus = currentStatus === 'completed' ? 'pending' : 'completed';
  const nextCompleted = nextStatus === 'completed';
  const now = Date.now();

  const logEntry = {
    id: logId,
    date: dateISO,
    habitId,
    titleSnapshot: titleSnapshot || existing?.titleSnapshot || appData.habits?.[habitId]?.title || 'Thói quen',
    status: nextStatus,
    completed: nextCompleted,
    updatedAt: now
  };
  if (nextCompleted) {
    logEntry.completedAt = now;
  }

  appData.habitLogs[logId] = logEntry;
  renderAll();
  LockInSync.patchChanges({
    [`habitLogs/${logId}`]: logEntry
  });
}

function toggleSkipDailyHabit(dateISO, habitId, titleSnapshot) {
  if (!appData.habitLogs || typeof appData.habitLogs !== 'object') {
    appData.habitLogs = {};
  }
  const logId = `${dateISO}_${habitId}`;
  const existing = appData.habitLogs[logId];
  const currentStatus = getHabitLogStatus(existing);
  const nextStatus = currentStatus === 'skipped' ? 'pending' : 'skipped';
  const now = Date.now();

  const logEntry = {
    id: logId,
    date: dateISO,
    habitId,
    titleSnapshot: titleSnapshot || existing?.titleSnapshot || appData.habits?.[habitId]?.title || 'Thói quen',
    status: nextStatus,
    completed: false,
    updatedAt: now
  };

  appData.habitLogs[logId] = logEntry;
  renderAll();
  LockInSync.patchChanges({
    [`habitLogs/${logId}`]: logEntry
  });
}

function getHeatmapTooltip(cell) {
  const [, m, d] = cell.date.split('-');
  const map = {
    completed: 'Đã hoàn thành',
    skipped: 'Tạm nghỉ bảo lưu chuỗi',
    missed: 'Bỏ lỡ',
    today_pending: 'Chờ thực hiện hôm nay',
    unscheduled: 'Không có lịch'
  };
  return `${d}/${m}: ${map[cell.state] || ''}`;
}

function renderHabitsTab() {
  const listEl = document.getElementById('habitsManagerList');
  const badgeEl = document.getElementById('habitsTotalBadge');
  if (!listEl) return;

  const habits = getActiveHabits();
  if (badgeEl) badgeEl.textContent = `${habits.length} thói quen`;

  if (habits.length === 0) {
    listEl.innerHTML = `<div class="forge-card" style="text-align:center; color:var(--muted); font-size:0.82rem;">Chưa có thói quen nào. Nhập tên hoặc chọn mẫu nhanh ở trên để bắt đầu!</div>`;
    return;
  }

  listEl.innerHTML = habits.map((h, idx) => {
    const safeId = escapeJsArg(h.id);
    const freqLabel = formatHabitFrequencyLabel(h);
    const timeLabel = HABIT_TIME_SHORT[h.timeOfDay || 'anytime'] || 'Linh hoạt';
    const stats = calculateHabitIndividualStats(h);

    const isNew = lastAddedId === h.id;

    return `
      <div class="habit-card ${h.isActive ? '' : 'paused'} ${isNew ? 'anim-enter' : ''}" data-habit-id="${escapeHTML(h.id)}">
        <div class="habit-card-top">
          <div style="flex:1; min-width:0;">
            <div style="font-weight:800; font-size:0.92rem; color:var(--text); word-break:break-word;">${escapeHTML(h.title)}</div>
            ${getGoalLinkLabelHTML(h.linkedGoalId)}
            <div class="habit-meta">
              <span class="habit-badge time">${escapeHTML(timeLabel)}</span>
              <span class="habit-badge">${escapeHTML(freqLabel)}</span>
            </div>
          </div>
          <div class="habit-actions">
            <button type="button" class="habit-order-btn" ${idx === 0 ? 'disabled' : ''} onclick="moveHabitOrder('${safeId}', -1)" title="Đưa lên trên">↑</button>
            <button type="button" class="habit-order-btn" ${idx === habits.length - 1 ? 'disabled' : ''} onclick="moveHabitOrder('${safeId}', 1)" title="Đưa xuống dưới">↓</button>
            <label class="habit-switch" title="${h.isActive ? 'Đang bật — bấm để tạm ngưng' : 'Đang tạm ngưng — bấm để bật lại'}">
              <input type="checkbox" ${h.isActive ? 'checked' : ''} onchange="toggleHabitActive('${safeId}')"/>
              <span class="habit-slider"></span>
            </label>
            <button type="button" class="filter-chip" style="padding:4px 7px; font-size:0.7rem;" onclick="editHabitTemplate('${safeId}')" title="Sửa tên">✎</button>
            <button type="button" class="filter-chip" style="padding:4px 6px;" onclick="deleteHabitTemplate('${safeId}')" title="Xóa thói quen">${ICON_X}</button>
          </div>
        </div>

        <div class="habit-stats-row">
          <span class="habit-stat-pill">🔥 Chuỗi: ${stats.currentStreak} ngày</span>
          <span class="habit-stat-pill">🏆 Kỷ lục: ${stats.bestStreak} ngày</span>
          <span class="habit-stat-pill">📊 Đều đặn: ${stats.completionRate28d}%</span>
        </div>

        <div class="habit-heatmap" aria-label="Lưới nhiệt 28 ngày gần nhất">
          ${stats.last28DaysMatrix.map(cell => {
            const cls = cell.state === 'completed'
              ? 'hm-completed'
              : (cell.state === 'skipped' ? 'hm-skipped' : (cell.state === 'missed' ? 'hm-missed' : 'hm-neutral'));
            return `<div class="hm-cell ${cls}" title="${escapeHTML(getHeatmapTooltip(cell))}"></div>`;
          }).join('')}
        </div>
      </div>
    `;
  }).join('');
}

function renderDailyHabitsOnHome(todayKey) {
  const listEl = document.getElementById('dailyHabitList');
  const badgeEl = document.getElementById('dailyHabitCountBadge');
  const titleEl = document.getElementById('habitSectionTitle');
  if (!listEl || !badgeEl) return;

  const isToday = selectedBioKey === todayKey;
  const [, selM, selD] = selectedBioKey.split('-');
  if (titleEl) {
    titleEl.textContent = isToday ? 'Thói quen hằng ngày' : `Thói quen ngày ${selD}/${selM}`;
  }

  const habitsForDay = getHabitsForDate(selectedBioKey);
  const doneCnt = habitsForDay.filter(h => h.status === 'completed' || h.status === 'skipped').length;
  badgeEl.textContent = `${doneCnt} / ${habitsForDay.length} Xong`;

  if (habitsForDay.length === 0) {
    listEl.innerHTML = `<div class="forge-card" style="text-align:center; color:var(--muted); font-size:0.8rem; padding:12px;">${selectedBioKey < todayKey ? 'Không có bản ghi thói quen nào trong ngày này.' : 'Chưa có thói quen nào đến lịch hôm nay. Hãy mở thẻ Thói quen để tạo!'}</div>`;
    return;
  }

  const safeDate = escapeJsArg(selectedBioKey);
  let html = '';

  HABIT_TIME_ORDER.forEach(slot => {
    const groupItems = habitsForDay.filter(h => (h.timeOfDay || 'anytime') === slot);
    if (groupItems.length === 0) return;

    html += `<div class="habit-time-group-hdr">${escapeHTML(HABIT_TIME_LABELS[slot])}</div>`;
    html += groupItems.map(h => {
      const safeHabitId = escapeJsArg(h.habitId);
      const safeTitle = escapeJsArg(h.title);
      const isDone = h.status === 'completed';
      const isSkipped = h.status === 'skipped';

      return `
        <div class="goal-item habit-daily-item ${isDone ? 'done' : ''} ${isSkipped ? 'skipped' : ''}">
          <div class="goal-left" onclick="toggleDailyHabit('${safeDate}', '${safeHabitId}', '${safeTitle}')">
            <div class="goal-ring">${isDone ? ICON_CHECK : (isSkipped ? ICON_SHIELD : '')}</div>
            <div>
              <div class="goal-text" style="font-weight:700; font-size:0.9rem;">${escapeHTML(h.title)}</div>
              ${getGoalLinkLabelHTML(appData.habits?.[h.habitId]?.linkedGoalId)}
              <div class="habit-daily-tag">
                ${isSkipped
                  ? `${ICON_SHIELD}<span>Đã bảo lưu chuỗi hôm nay</span>`
                  : `<svg class="ico ico-sm" style="width:11px;height:11px;" viewBox="0 0 24 24"><polyline points="17 1 21 5 17 9"/><path d="M3 11V9a4 4 0 0 1 4-4h14"/><polyline points="7 23 3 19 7 15"/><path d="M21 13v2a4 4 0 0 1-4 4H3"/></svg><span>Thói quen tính chuỗi</span>`
                }
              </div>
            </div>
          </div>
          <button type="button" class="habit-skip-btn ${isSkipped ? 'active' : ''}" onclick="toggleSkipDailyHabit('${safeDate}', '${safeHabitId}', '${safeTitle}')" title="Tạm nghỉ hôm nay nhưng vẫn bảo lưu chuỗi">
            ${ICON_SHIELD}
            <span>${isSkipped ? 'Đang bảo lưu' : 'Tạm nghỉ'}</span>
          </button>
        </div>
      `;
    }).join('');
  });

  listEl.innerHTML = html;
}

/* ==================== CALENDAR & HOME RENDER ==================== */
function renderMonthCalendar(todayKey) {
  const [tY, tM] = todayKey.split('-').map(Number);
  if (viewYear === null || viewMonth === null) {
    viewYear = tY;
    viewMonth = tM - 1;
  }

  document.getElementById('calMonthLabel').textContent = `Tháng ${viewMonth + 1} / ${viewYear}`;
  const isViewingToday = (selectedBioKey === todayKey && viewYear === tY && viewMonth === tM - 1);
  document.getElementById('backTodayBtn').style.display = isViewingToday ? 'none' : 'inline-flex';

  const firstDayJS = new Date(viewYear, viewMonth, 1).getDay();
  const startOffset = (firstDayJS + 6) % 7;
  const daysInMonth = new Date(viewYear, viewMonth + 1, 0).getDate();
  const prevMonthLastDay = new Date(viewYear, viewMonth, 0).getDate();

  const totalCells = Math.ceil((startOffset + daysInMonth) / 7) * 7;
  let html = '';

  for (let i = 0; i < totalCells; i++) {
    let cellYear = viewYear;
    let cellMonth = viewMonth;
    let cellDay = 1;
    let isOtherMonth = false;

    if (i < startOffset) {
      isOtherMonth = true;
      cellDay = prevMonthLastDay - startOffset + i + 1;
      cellMonth = viewMonth - 1;
      if (cellMonth < 0) { cellMonth = 11; cellYear--; }
    } else if (i >= startOffset + daysInMonth) {
      isOtherMonth = true;
      cellDay = i - (startOffset + daysInMonth) + 1;
      cellMonth = viewMonth + 1;
      if (cellMonth > 11) { cellMonth = 0; cellYear++; }
    } else {
      cellDay = i - startOffset + 1;
    }

    const key = formatKey(cellYear, cellMonth, cellDay);
    const activeGoals = getActiveGoalsForDay(key);
    const habitsForDay = getHabitsForDate(key);
    const hasItem = activeGoals.length > 0 || habitsForDay.length > 0;
    const hitStd = isDayHitStandard(key);
    const isSelected = key === selectedBioKey;
    const isRealToday = key === todayKey;

    html += `
      <div class="m-cell ${isOtherMonth ? 'other-month' : ''} ${isSelected ? 'selected' : ''} ${isRealToday ? 'is-today' : ''} ${hitStd ? 'hit-standard' : (hasItem ? 'has-item' : '')}" onclick="selectDate('${key}')">
        <span class="m-num">${cellDay}</span>
        <span class="m-dot"></span>
      </div>
    `;
  }

  document.getElementById('monthGrid').innerHTML = html;
}

function renderAll() {
  const todayKey = getBioDateKey();
  if (!selectedBioKey) selectedBioKey = todayKey;
  const isToday = selectedBioKey === todayKey;

  renderDailyQuote();
  renderMonthCalendar(todayKey);
  populateGoalLinkSelects();
  renderDailyHabitsOnHome(todayKey);

  const viewGoals = getActiveGoalsForDay(selectedBioKey);
  const todayGoals = getActiveGoalsForDay(todayKey);
  const todayHabits = getHabitsForDate(todayKey);
  const [, selM, selD] = selectedBioKey.split('-');

  const todayDone = todayGoals.filter(g => g.done).length + todayHabits.filter(h => h.status === 'completed' || h.status === 'skipped').length;
  const todayTotal = todayGoals.length + todayHabits.length;
  document.getElementById('headerCoreBadge').textContent = `${todayDone}/${todayTotal} xong`;

  document.getElementById('coreSectionTitle').textContent = isToday
    ? 'Việc cần làm hôm nay'
    : `Việc cần làm ngày ${selD}/${selM}`;
  const coreDone = viewGoals.filter(g => g.done).length;
  document.getElementById('coreCountBadge').textContent = `${coreDone} / ${viewGoals.length} Xong`;

  document.getElementById('coreGoalList').innerHTML = viewGoals.length === 0
    ? `<div class="forge-card" style="text-align:center; color:var(--muted); font-size:0.82rem;">Chưa có việc cần làm nào cho ngày ${selD}/${selM}.</div>`
    : viewGoals.map(g => {
      const safeId = escapeJsArg(g.id);
      const isNew = lastAddedId === g.id;
      return `
        <div class="goal-item ${g.done ? 'done' : ''} ${isNew ? 'anim-enter' : ''}" data-task-id="${escapeHTML(g.id)}">
          <div class="goal-left" onclick="toggleCoreGoal('${safeId}')">
            <div class="goal-ring">${g.done ? ICON_CHECK : ''}</div>
            <div>
              <div class="goal-text" style="font-weight:700; font-size:0.9rem;">${escapeHTML(g.text)}</div>
              ${getGoalLinkLabelHTML(g.linkedGoalId, g.linkedMilestoneId)}
            </div>
          </div>
          <button class="filter-chip" style="padding:6px 8px;" onclick="deleteCoreGoal('${safeId}')" aria-label="Xóa việc">${ICON_X}</button>
        </div>
      `;
    }).join('');

  renderHabitsTab();
  renderWorkoutTab();
  renderMilestonesAndStats();
  renderSyncMetaInfo();
  lastAddedId = null;
}

/* ==================== WORKOUT TAB ==================== */
let woTimerState = {
  baseElapsedSec: 0,
  startedAt: null,
  elapsedSec: 0,
  running: false,
  intervalId: null
};

function persistWoTimer() {
  localStorage.setItem(WO_TIMER_PERSIST_KEY, JSON.stringify({
    baseElapsedSec: woTimerState.baseElapsedSec || 0,
    startedAt: woTimerState.startedAt || null,
    running: woTimerState.running
  }));
}

function syncWoTimerClock() {
  const extra = (woTimerState.running && woTimerState.startedAt)
    ? Math.max(0, Math.floor((Date.now() - woTimerState.startedAt) / 1000))
    : 0;
  woTimerState.elapsedSec = (woTimerState.baseElapsedSec || 0) + extra;
  updateWoTimerUI();
}

function updateWoTimerUI() {
  const disp = document.getElementById('woTimerDisplay');
  if (!disp) return;
  const sec = woTimerState.elapsedSec || 0;
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec % 60;
  disp.textContent = h > 0
    ? `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`
    : `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;

  const btn = document.getElementById('woStartPauseBtn');
  if (btn) btn.textContent = woTimerState.running ? 'Tạm dừng' : 'Bắt đầu';

  const todaySessions = getActiveSessionsForDay(getBioDateKey());
  const woMin = todaySessions
    .filter(item => item.category === 'Tập luyện')
    .reduce((sum, item) => sum + (Number(item.minutes) || 0), 0);
  const totalEl = document.getElementById('woTodayTotalLabel');
  if (totalEl) totalEl.textContent = `${Math.round(woMin)}p`;
}

function toggleWoTimer() {
  if (woTimerState.running) {
    syncWoTimerClock();
    clearInterval(woTimerState.intervalId);
    woTimerState.baseElapsedSec = woTimerState.elapsedSec;
    woTimerState.startedAt = null;
    woTimerState.running = false;
  } else {
    woTimerState.baseElapsedSec = woTimerState.elapsedSec || 0;
    woTimerState.startedAt = Date.now();
    woTimerState.running = true;
    woTimerState.intervalId = setInterval(syncWoTimerClock, 500);
  }
  persistWoTimer();
  updateWoTimerUI();
}

function saveWoTimerSession() {
  if (woTimerState.running && woTimerState.startedAt) {
    syncWoTimerClock();
  }
  clearInterval(woTimerState.intervalId);
  woTimerState.running = false;

  const workedMinutes = Math.round((woTimerState.elapsedSec / 60) * 10) / 10;
  if (workedMinutes < 1) {
    woTimerState.baseElapsedSec = 0;
    woTimerState.startedAt = null;
    woTimerState.elapsedSec = 0;
    persistWoTimer();
    updateWoTimerUI();
    return alert('Thời gian tập cần tối thiểu 1 phút để lưu!');
  }

  const bioKey = getBioDateKey();
  const day = ensureDayRecord(bioKey);
  const dayGroups = appData.workoutV2?.days?.[selectedWoDow] || [];
  const planName = dayGroups.length > 0
    ? dayGroups.map(g => g.muscle).join(' - ')
    : 'Buổi tập luyện';

  const now = Date.now();
  const id = LockInSync.generateId('sess');
  const session = {
    id,
    category: 'Tập luyện',
    minutes: workedMinutes,
    note: planName,
    timestamp: new Date().toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' }),
    createdAt: now,
    updatedAt: now,
    deleted: false
  };

  day.sessions[id] = session;

  woTimerState.baseElapsedSec = 0;
  woTimerState.startedAt = null;
  woTimerState.elapsedSec = 0;
  persistWoTimer();
  updateWoTimerUI();
  LockInSync.patchChanges({
    [`days/${bioKey}/sessions/${id}`]: session
  });
  alert(`Đã lưu ${workedMinutes} phút tập luyện (${planName})!`);
}

const WO_MUSCLE_GROUPS = ['Ngực', 'Lưng', 'Vai', 'Tay', 'Chân', 'Bụng'];
let selectedModalMuscle = 'Ngực';
let expandedWoScheduleId = null;
const activeEmptyMusclesByDow = {};

function getEmptyMusclesSetForDow(dowKey) {
  const key = String(dowKey);
  if (!activeEmptyMusclesByDow[key]) {
    activeEmptyMusclesByDow[key] = new Set();
  }
  return activeEmptyMusclesByDow[key];
}

function cleanupBuiltInCatalogDuplicates(shouldPushRemote = true) {
  ensureWorkoutData();
  const now = Date.now();
  const patchMap = {};
  const seenUserKeys = new Map();

  const entries = Object.entries(appData.workoutCatalog || {}).sort((a, b) => {
    const ta = Number((a[1] && (a[1].updatedAt || a[1].createdAt)) || 0);
    const tb = Number((b[1] && (b[1].updatedAt || b[1].createdAt)) || 0);
    return tb - ta;
  });

  entries.forEach(([key, cat]) => {
    if (!cat || cat.deleted) return;
    const idStr = String(cat.id || key || '');
    const isBuiltInPrefix = /^(wcat_)?cat_(chest|back|shoulder|arm|leg|abs)_/i.test(idStr);
    if (cat.isBuiltIn === true || isBuiltInPrefix) {
      cat.deleted = true;
      cat.deletedAt = now;
      cat.updatedAt = now;
      patchMap[`workoutCatalog/${idStr}`] = cat;
      return;
    }

    const dedupeKey = `${String(cat.muscleGroup || '').trim().toLowerCase()}::${String(cat.name || '').trim().toLowerCase()}`;
    if (seenUserKeys.has(dedupeKey)) {
      cat.deleted = true;
      cat.deletedAt = now;
      cat.updatedAt = now;
      patchMap[`workoutCatalog/${idStr}`] = cat;
    } else {
      seenUserKeys.set(dedupeKey, idStr);
    }
  });

  Object.entries(appData.workoutDaySchedules || {}).forEach(([key, sc]) => {
    if (!sc || sc.deleted) return;
    const idStr = String(sc.id || key || '');
    const catIdStr = String(sc.catalogExerciseId || '');
    if (/^(wcat_)?cat_(chest|back|shoulder|arm|leg|abs)_/i.test(catIdStr)) {
      sc.deleted = true;
      sc.deletedAt = now;
      sc.updatedAt = now;
      patchMap[`workoutDaySchedules/${idStr}`] = sc;
    }
  });

  if (Object.keys(patchMap).length > 0) {
    LockInSync.saveLocalOnly(appData, false);
    if (shouldPushRemote) {
      LockInSync.patchChanges(patchMap, { immediate: true });
    }
  }
}

function ensureWorkoutData() {
  if (!appData.workoutCatalog || typeof appData.workoutCatalog !== 'object' || Array.isArray(appData.workoutCatalog)) {
    appData.workoutCatalog = {};
  }
  if (!appData.workoutDaySchedules || typeof appData.workoutDaySchedules !== 'object' || Array.isArray(appData.workoutDaySchedules)) {
    appData.workoutDaySchedules = {};
  }
  if (!appData.workoutTemplates || typeof appData.workoutTemplates !== 'object' || Array.isArray(appData.workoutTemplates)) {
    appData.workoutTemplates = {};
  }
  if (!appData.workoutSessions || typeof appData.workoutSessions !== 'object' || Array.isArray(appData.workoutSessions)) {
    appData.workoutSessions = {};
  }
  if (!appData.workoutV2 || !appData.workoutV2.days) {
    appData.workoutV2 = {
      days: { '1': [], '2': [], '3': [], '4': [], '5': [], '6': [], '0': [] },
      history: {},
      scheduleUpdatedAt: 0
    };
  }
  DOW_LIST.forEach(d => {
    if (!Array.isArray(appData.workoutV2.days[d.key])) {
      appData.workoutV2.days[d.key] = [];
    }
  });
  if (!appData.workoutV2.history || typeof appData.workoutV2.history !== 'object' || Array.isArray(appData.workoutV2.history)) {
    appData.workoutV2.history = {};
  }
}

function getActiveCatalogByMuscle(muscleGroup) {
  ensureWorkoutData();
  const target = String(muscleGroup || '').trim().toUpperCase();
  return Object.values(appData.workoutCatalog)
    .filter(c => c && !c.deleted && (!target || String(c.muscleGroup || '').trim().toUpperCase() === target))
    .sort((a, b) => (Number(a.createdAt) || 0) - (Number(b.createdAt) || 0));
}

function getWorkoutSchedulesForDow(dowKey) {
  ensureWorkoutData();
  const targetDow = Number(dowKey);
  return Object.values(appData.workoutDaySchedules)
    .filter(sc => sc && !sc.deleted && Number(sc.dayOfWeek) === targetDow)
    .sort((a, b) => {
      const oDiff = (Number(a.order) || 0) - (Number(b.order) || 0);
      if (oDiff !== 0) return oDiff;
      return (Number(a.createdAt) || 0) - (Number(b.createdAt) || 0);
    });
}

function getGroupedWorkoutSchedulesForDow(dowKey) {
  const list = getWorkoutSchedulesForDow(dowKey);
  const groups = [];
  const byMuscle = {};
  list.forEach(sc => {
    const mName = String(sc.muscleGroup || 'Ngực').trim() || 'Ngực';
    const key = mName.toUpperCase();
    if (!byMuscle[key]) {
      byMuscle[key] = { muscle: mName, exercises: [] };
      groups.push(byMuscle[key]);
    }
    byMuscle[key].exercises.push(sc);
  });
  return groups;
}

function getExerciseHistorySummary(exerciseName, activeHistory, catalogExerciseId) {
  const needle = String(exerciseName || '').trim().toLowerCase();
  const catId = String(catalogExerciseId || '').trim();
  if (!needle && !catId) return { lastSession: null, personalRecord: null };

  let lastSession = null;
  let personalRecord = null;

  for (const h of (activeHistory || [])) {
    const dLabel = h.dateStr || (h.header?.match(/\(([^)]+)\)/)?.[1]) || '';
    const shortDate = dLabel.length >= 5 ? dLabel.slice(0, 5) : dLabel;
    let found = null;

    if (Array.isArray(h.exercises) && h.exercises.length > 0) {
      const match = h.exercises.find(e =>
        (catId && e.catalogExerciseId && e.catalogExerciseId === catId) ||
        (needle && String(e.exerciseName || '').trim().toLowerCase() === needle)
      );
      if (match) {
        const setsCount = Array.isArray(match.sets) ? match.sets.length : 0;
        const maxWeightKg = Number(match.maxWeightKg) || 0;
        const bestReps = Number(match.bestRepsAtMaxWeight || match.bestReps)
          || (Array.isArray(match.sets) ? Math.max(0, ...match.sets.map(s => parseInt(s.reps, 10) || 0)) : 0);
        found = { dateStr: shortDate, setsCount, maxWeightKg, bestReps };
      }
    } else if (Array.isArray(h.items)) {
      const match = h.items.find(it => needle && String(it.name || '').trim().toLowerCase() === needle);
      if (match) {
        const parts = String(match.reps || '').split('/').map(v => parseInt(v.trim(), 10)).filter(n => !isNaN(n));
        const maxWeightKg = parseFloat(match.weight) || Number(match.maxWeightKg) || 0;
        const bestReps = Number(match.bestReps) || (parts.length > 0 ? Math.max(...parts) : 0);
        found = { dateStr: shortDate, setsCount: parts.length || 1, maxWeightKg, bestReps };
      }
    }

    if (found) {
      if (!lastSession) lastSession = found;
      if (
        !personalRecord ||
        found.maxWeightKg > personalRecord.maxWeightKg ||
        (found.maxWeightKg === personalRecord.maxWeightKg && found.bestReps > personalRecord.bestReps)
      ) {
        personalRecord = { maxWeightKg: found.maxWeightKg, bestReps: found.bestReps };
      }
    }
  }

  return { lastSession, personalRecord };
}

function getProgressiveAdvice(sc, historyList) {
  const exName = sc.exerciseName || sc.name || '';
  const catId = sc.catalogExerciseId || '';
  const pastSessions = [];
  for (const h of (historyList || [])) {
    if (Array.isArray(h.exercises) && h.exercises.length > 0) {
      const found = h.exercises.find(it =>
        (catId && it.catalogExerciseId && it.catalogExerciseId === catId) ||
        String(it.exerciseName || '').toLowerCase() === exName.toLowerCase()
      );
      if (found) {
        pastSessions.push({ weight: String(found.maxWeightKg || 0), reps: (found.sets || []).map(s => s.reps).join('/') });
        if (pastSessions.length === 3) break;
      }
    } else if (Array.isArray(h.items)) {
      const found = h.items.find(it => String(it.name || '').toLowerCase() === exName.toLowerCase());
      if (found) {
        pastSessions.push(found);
        if (pastSessions.length === 3) break;
      }
    }
  }

  let isPlateau = false;
  if (pastSessions.length === 3) {
    const sigs = pastSessions.map(s => `${s.weight || '0'}|${s.reps || ''}`);
    if (sigs[0] === sigs[1] && sigs[1] === sigs[2]) {
      isPlateau = true;
    }
  }

  const { lastSession } = getExerciseHistorySummary(exName, historyList, catId);
  let targetText = '';
  if (lastSession && lastSession.maxWeightKg > 0) {
    if (lastSession.bestReps >= 12) {
      const nextW = Math.round((lastSession.maxWeightKg + 2.5) * 10) / 10;
      targetText = `Mục tiêu: ${nextW}kg • 8–10 reps`;
    } else {
      targetText = `Mục tiêu: ${lastSession.maxWeightKg}kg • ${lastSession.bestReps + 1} reps (+1 rep)`;
    }
  }

  return { isPlateau, targetText };
}

function selectWoDow(dowKey) {
  selectedWoDow = dowKey;
  expandedWoScheduleId = null;
  renderWorkoutTab();
}

function saveWorkoutScheduleChange(sc, immediate = false) {
  if (!sc) return;
  sc.updatedAt = Date.now();
  LockInSync.saveLocalOnly(appData, false);
  LockInSync.patchChanges({
    [`workoutDaySchedules/${sc.id}`]: sc
  }, { immediate });
}

function addCatalogItemToDowSchedule(catItem, dowKey, patchMap, existingList, activeHistory) {
  const alreadyInDay = existingList.some(sc =>
    (sc.catalogExerciseId && sc.catalogExerciseId === catItem.id) ||
    String(sc.exerciseName || '').trim().toLowerCase() === catItem.name.trim().toLowerCase()
  );
  if (alreadyInDay) return null;

  const now = Date.now();
  const maxOrder = existingList.reduce((mx, item) => Math.max(mx, Number(item.order) || 0), 0);
  const { lastSession } = getExerciseHistorySummary(catItem.name, activeHistory, catItem.id);
  const initWeight = lastSession ? (Number(lastSession.maxWeightKg) || 0) : 0;
  const initReps = lastSession && lastSession.bestReps > 0 ? lastSession.bestReps : 8;
  const setsCount = Math.max(1, parseInt(catItem.defaultSets, 10) || 3);

  const schId = LockInSync.generateId('wsch');
  const schItem = {
    id: schId,
    dayOfWeek: Number(dowKey),
    catalogExerciseId: catItem.id,
    muscleGroup: catItem.muscleGroup,
    exerciseName: catItem.name,
    sets: Array.from({ length: setsCount }, (_, idx) => ({
      setNumber: idx + 1,
      weightKg: initWeight,
      reps: initReps,
      done: false
    })),
    order: maxOrder + 1,
    createdAt: now,
    updatedAt: now,
    deleted: false
  };

  appData.workoutDaySchedules[schId] = schItem;
  existingList.push(schItem);
  patchMap[`workoutDaySchedules/${schId}`] = schItem;
  return schItem;
}

function getActiveMusclesForDow(dowKey) {
  const groups = getGroupedWorkoutSchedulesForDow(dowKey);
  return groups.map(g => g.muscle);
}

function toggleWorkoutMuscleForDay(muscleName) {
  ensureWorkoutData();
  const existingForDow = getWorkoutSchedulesForDow(selectedWoDow);
  const matchingInDay = existingForDow.filter(
    sc => String(sc.muscleGroup || '').trim().toUpperCase() === muscleName.toUpperCase()
  );
  const emptySet = getEmptyMusclesSetForDow(selectedWoDow);
  const now = Date.now();
  const patchMap = {};

  if (matchingInDay.length > 0) {
    // Tắt nhóm cơ này khỏi thứ đang chọn (xóa mềm dòng schedule, giữ nguyên kho gốc)
    matchingInDay.forEach(sc => {
      sc.deleted = true;
      sc.deletedAt = now;
      sc.updatedAt = now;
      patchMap[`workoutDaySchedules/${sc.id}`] = sc;
      if (expandedWoScheduleId === sc.id) expandedWoScheduleId = null;
    });
    emptySet.delete(muscleName);
  } else {
    // Bật nhóm cơ này: nạp toàn bộ bài tập thuộc nhóm cơ từ Kho vào thứ đang chọn
    const catalogItems = getActiveCatalogByMuscle(muscleName);
    if (catalogItems.length > 0) {
      const activeHistory = getActiveWorkoutHistory();
      catalogItems.forEach(cat => {
        const added = addCatalogItemToDowSchedule(cat, selectedWoDow, patchMap, existingForDow, activeHistory);
        if (added && !expandedWoScheduleId) expandedWoScheduleId = added.id;
      });
      emptySet.delete(muscleName);
    } else if (emptySet.has(muscleName)) {
      emptySet.delete(muscleName);
    } else {
      emptySet.add(muscleName);
    }
  }

  renderWorkoutTab();
  if (Object.keys(patchMap).length > 0) {
    LockInSync.saveLocalOnly(appData, false);
    LockInSync.patchChanges(patchMap, { immediate: true });
  }
}

function setModalCatalogFeedback(msg) {
  const fbEl = document.getElementById('woModalFeedback');
  if (!fbEl) return;
  fbEl.textContent = msg || '';
  fbEl.style.display = msg ? 'block' : 'none';
}

function openWorkoutCatalogModal(targetMuscle) {
  const modal = document.getElementById('woCatalogModal');
  if (!modal) return;
  if (targetMuscle && WO_MUSCLE_GROUPS.includes(targetMuscle)) {
    selectedModalMuscle = targetMuscle;
  } else {
    const activeMuscles = getActiveMusclesForDow(selectedWoDow);
    if (activeMuscles.length > 0 && WO_MUSCLE_GROUPS.includes(activeMuscles[0])) {
      selectedModalMuscle = activeMuscles[0];
    }
  }
  setModalCatalogFeedback('');
  modal.classList.add('open');
  modal.setAttribute('aria-hidden', 'false');
  renderWorkoutCatalogModal();
}

function closeWorkoutCatalogModal() {
  const modal = document.getElementById('woCatalogModal');
  if (!modal) return;
  modal.classList.remove('open');
  modal.setAttribute('aria-hidden', 'true');
  setModalCatalogFeedback('');
}

function selectModalCatalogMuscle(muscleName) {
  selectedModalMuscle = muscleName || 'Ngực';
  setModalCatalogFeedback('');
  renderWorkoutCatalogModal();
}

function toggleCatalogExerciseInDay(catId) {
  ensureWorkoutData();
  const catItem = appData.workoutCatalog[catId];
  if (!catItem || catItem.deleted) return;

  const existingForDow = getWorkoutSchedulesForDow(selectedWoDow);
  const existingSch = existingForDow.find(sc =>
    (sc.catalogExerciseId && sc.catalogExerciseId === catId) ||
    String(sc.exerciseName || '').trim().toLowerCase() === catItem.name.trim().toLowerCase()
  );

  const patchMap = {};
  if (existingSch) {
    const now = Date.now();
    existingSch.deleted = true;
    existingSch.deletedAt = now;
    existingSch.updatedAt = now;
    patchMap[`workoutDaySchedules/${existingSch.id}`] = existingSch;
    if (expandedWoScheduleId === existingSch.id) expandedWoScheduleId = null;
  } else {
    const activeHistory = getActiveWorkoutHistory();
    const added = addCatalogItemToDowSchedule(catItem, selectedWoDow, patchMap, existingForDow, activeHistory);
    if (added && !expandedWoScheduleId) expandedWoScheduleId = added.id;
  }

  renderWorkoutTab();
  renderWorkoutCatalogModal();
  if (Object.keys(patchMap).length > 0) {
    LockInSync.saveLocalOnly(appData, false);
    LockInSync.patchChanges(patchMap, { immediate: true });
  }
}

let _lastAddCatalogAt = 0;
function addCatalogExerciseFromModal() {
  const now = Date.now();
  if (now - _lastAddCatalogAt < 180) return;
  _lastAddCatalogAt = now;

  ensureWorkoutData();
  const inp = document.getElementById('woModalNewExInput');
  const name = (inp?.value || '').trim();
  if (!name) return alert('Hãy nhập tên bài tập để lưu vào kho!');

  const existingInCat = getActiveCatalogByMuscle(selectedModalMuscle).find(
    c => String(c.name || '').trim().toLowerCase() === name.toLowerCase()
  );

  const patchMap = {};
  let catItem = existingInCat;
  let feedbackMsg = '';
  if (!catItem) {
    const catId = LockInSync.generateId('wcat');
    catItem = {
      id: catId,
      muscleGroup: selectedModalMuscle,
      name,
      isBuiltIn: false,
      defaultSets: 3,
      createdAt: now,
      updatedAt: now,
      deleted: false
    };
    appData.workoutCatalog[catId] = catItem;
    patchMap[`workoutCatalog/${catId}`] = catItem;
  } else {
    feedbackMsg = 'Bài tập này đã có trong kho — Đã tự động chọn vào lịch tập!';
  }

  getEmptyMusclesSetForDow(selectedWoDow).delete(selectedModalMuscle);
  const existingForDow = getWorkoutSchedulesForDow(selectedWoDow);
  const activeHistory = getActiveWorkoutHistory();
  const added = addCatalogItemToDowSchedule(catItem, selectedWoDow, patchMap, existingForDow, activeHistory);
  if (added) {
    expandedWoScheduleId = added.id;
  }

  if (inp) inp.value = '';
  renderWorkoutTab();
  renderWorkoutCatalogModal();
  setModalCatalogFeedback(feedbackMsg);
  if (Object.keys(patchMap).length > 0) {
    LockInSync.saveLocalOnly(appData, false);
    LockInSync.patchChanges(patchMap, { immediate: true });
  }
}

function deleteCatalogExercise(catId) {
  if (!confirm('Xóa bài tập này khỏi Kho bài tập? (Lịch sử tập trước đây vẫn được giữ nguyên)')) return;
  ensureWorkoutData();
  const catItem = appData.workoutCatalog[catId];
  if (!catItem) return;
  const now = Date.now();
  catItem.deleted = true;
  catItem.deletedAt = now;
  catItem.updatedAt = now;

  renderWorkoutTab();
  renderWorkoutCatalogModal();
  LockInSync.saveLocalOnly(appData, false);
  LockInSync.patchChanges({
    [`workoutCatalog/${catId}`]: catItem
  }, { immediate: true });
}

function renderWorkoutCatalogModal() {
  const titleEl = document.getElementById('woModalTitle');
  const listEl = document.getElementById('woModalCatalogList');
  const inpEl = document.getElementById('woModalNewExInput');
  const dowLabel = DOW_LIST.find(d => d.key === selectedWoDow)?.label || '';

  if (titleEl) titleEl.textContent = `Chọn bài & Kho bài tập (${dowLabel})`;
  if (inpEl) inpEl.placeholder = `+ Thêm tên bài tập mới vào nhóm ${selectedModalMuscle}...`;

  document.querySelectorAll('#woModalMuscleTabs .filter-chip').forEach(btn => {
    const m = btn.getAttribute('data-muscle');
    btn.classList.toggle('active', m === selectedModalMuscle);
  });

  if (!listEl) return;
  const catItems = getActiveCatalogByMuscle(selectedModalMuscle);
  const dowSchedules = getWorkoutSchedulesForDow(selectedWoDow);

  if (catItems.length === 0) {
    listEl.innerHTML = `<div style="text-align:center; color:var(--muted); font-size:0.8rem; padding:16px;">Chưa có bài tập nào trong nhóm ${escapeHTML(selectedModalMuscle)}. Nhập tên bài tập bên dưới để tự thêm vào kho!</div>`;
    return;
  }

  listEl.innerHTML = catItems.map(cat => {
    const safeCatId = escapeJsArg(cat.id);
    const isChecked = dowSchedules.some(sc =>
      (sc.catalogExerciseId && sc.catalogExerciseId === cat.id) ||
      String(sc.exerciseName || '').trim().toLowerCase() === cat.name.trim().toLowerCase()
    );
    return `
      <div class="modal-cat-row ${isChecked ? 'checked' : ''}">
        <div class="modal-cat-left" onclick="toggleCatalogExerciseInDay('${safeCatId}')">
          <div class="ms-box" style="${isChecked ? 'background:var(--green); border-color:var(--green);' : ''}">${isChecked ? ICON_CHECK : ''}</div>
          <span>${escapeHTML(cat.name)}</span>
        </div>
        <button type="button" style="background:none; border:none; color:var(--muted); cursor:pointer; padding:2px 4px;" onclick="deleteCatalogExercise('${safeCatId}')" title="Xóa khỏi kho">${ICON_X}</button>
      </div>
    `;
  }).join('');
}

function ensureExerciseSets(ex) {
  if (!ex) return [];
  if (Array.isArray(ex.sets) && ex.sets.length > 0) {
    return ex.sets;
  }
  ex.sets = [
    { setNumber: 1, weightKg: 0, reps: 8, done: false },
    { setNumber: 2, weightKg: 0, reps: 8, done: false },
    { setNumber: 3, weightKg: 0, reps: 8, done: false }
  ];
  return ex.sets;
}

function adjustWorkoutSetWeight(schId, sIdx, delta) {
  ensureWorkoutData();
  const sc = appData.workoutDaySchedules[schId];
  const sets = ensureExerciseSets(sc);
  const st = sets[sIdx];
  if (!st) return;
  st.weightKg = Math.max(0, Math.round(((Number(st.weightKg) || 0) + delta) * 10) / 10);
  renderWorkoutTab();
  saveWorkoutScheduleChange(sc, false);
}

function adjustWorkoutSetReps(schId, sIdx, delta) {
  ensureWorkoutData();
  const sc = appData.workoutDaySchedules[schId];
  const sets = ensureExerciseSets(sc);
  const st = sets[sIdx];
  if (!st) return;
  st.reps = Math.max(0, (parseInt(st.reps, 10) || 0) + delta);
  renderWorkoutTab();
  saveWorkoutScheduleChange(sc, false);
}

function updateWorkoutSetField(schId, sIdx, field, val) {
  ensureWorkoutData();
  const sc = appData.workoutDaySchedules[schId];
  const sets = ensureExerciseSets(sc);
  const st = sets[sIdx];
  if (!st) return;
  const num = parseFloat(val);
  st[field] = isNaN(num) ? 0 : Math.max(0, num);
  saveWorkoutScheduleChange(sc, false);
}

function toggleWorkoutAccordion(schId) {
  expandedWoScheduleId = (expandedWoScheduleId === schId) ? null : schId;
  renderWorkoutTab();
}

function toggleWorkoutSetDone(schId, sIdx) {
  ensureWorkoutData();
  const sc = appData.workoutDaySchedules[schId];
  const sets = ensureExerciseSets(sc);
  const st = sets[sIdx];
  if (!st) return;
  st.done = !st.done;

  const allDone = sets.length > 0 && sets.every(s => s.done);
  renderWorkoutTab();
  saveWorkoutScheduleChange(sc, false);

  if (allDone) {
    setTimeout(() => {
      const latestSc = appData.workoutDaySchedules[schId];
      const latestSets = latestSc && ensureExerciseSets(latestSc);
      if (latestSets && latestSets.length > 0 && latestSets.every(s => s.done)) {
        // Tự động thu gọn bài đã xong và mở tiếp bài chưa hoàn thành kế tiếp
        const dowList = getWorkoutSchedulesForDow(selectedWoDow);
        const curIdx = dowList.findIndex(item => item.id === schId);
        const nextPending = dowList.slice(curIdx + 1).find(item => !ensureExerciseSets(item).every(s => s.done))
          || dowList.find(item => item.id !== schId && !ensureExerciseSets(item).every(s => s.done));
        expandedWoScheduleId = nextPending ? nextPending.id : null;
        renderWorkoutTab();
      }
    }, 350);
  }
}

function addEmptyWorkoutSet(schId) {
  ensureWorkoutData();
  const sc = appData.workoutDaySchedules[schId];
  const sets = ensureExerciseSets(sc);
  sets.push({
    setNumber: sets.length + 1,
    weightKg: 0,
    reps: 8,
    done: false
  });
  renderWorkoutTab();
  saveWorkoutScheduleChange(sc, false);
}

function copyPrevWorkoutSet(schId) {
  ensureWorkoutData();
  const sc = appData.workoutDaySchedules[schId];
  const sets = ensureExerciseSets(sc);
  const last = sets[sets.length - 1] || { weightKg: 0, reps: 8 };
  sets.push({
    setNumber: sets.length + 1,
    weightKg: Number(last.weightKg) || 0,
    reps: parseInt(last.reps, 10) || 8,
    done: false
  });
  renderWorkoutTab();
  saveWorkoutScheduleChange(sc, false);
}

function deleteWorkoutExercise(schId) {
  ensureWorkoutData();
  const sc = appData.workoutDaySchedules[schId];
  if (!sc) return;
  const now = Date.now();
  sc.deleted = true;
  sc.deletedAt = now;
  sc.updatedAt = now;
  if (expandedWoScheduleId === schId) expandedWoScheduleId = null;
  renderWorkoutTab();
  LockInSync.saveLocalOnly(appData, false);
  LockInSync.patchChanges({
    [`workoutDaySchedules/${schId}`]: sc
  }, { immediate: true });
}

function commitWorkoutSession() {
  ensureWorkoutData();
  const groups = getGroupedWorkoutSchedulesForDow(selectedWoDow);
  if (!groups || groups.length === 0) return alert('Ngày này chưa có bài tập nào!');

  const lines = [];
  const items = [];
  const snapshot = [];
  const exercisesRecord = [];
  const bioKey = getBioDateKey();
  const dateStr = bioKey.split('-').reverse().join('/');
  const now = Date.now();
  const patchMap = {};

  groups.forEach(g => {
    const snapExs = [];
    g.exercises.forEach(sc => {
      const sets = ensureExerciseSets(sc);
      const doneSets = sets.filter(s => s.done);
      const activeSets = doneSets.length > 0 ? doneSets : sets.filter(s => (Number(s.weightKg) || 0) > 0 || (parseInt(s.reps, 10) || 0) > 0);

      if (activeSets.length > 0) {
        let maxWeightKg = 0;
        let bestRepsAtMaxWeight = 0;
        activeSets.forEach(s => {
          const w = Number(s.weightKg) || 0;
          const r = parseInt(s.reps, 10) || 0;
          if (w > maxWeightKg || (w === maxWeightKg && r > bestRepsAtMaxWeight)) {
            maxWeightKg = w;
            bestRepsAtMaxWeight = r;
          }
        });
        const totalVolume = Math.round(activeSets.reduce((sum, s) => sum + ((Number(s.weightKg) || 0) * (parseInt(s.reps, 10) || 0)), 0) * 10) / 10;
        const repsJoin = activeSets.map(s => s.reps || 0).join(' / ');

        lines.push(`${sc.exerciseName}: ${maxWeightKg ? maxWeightKg + 'kg' : '-'} (${repsJoin})`);
        items.push({
          muscle: g.muscle,
          name: sc.exerciseName,
          catalogExerciseId: sc.catalogExerciseId || '',
          weight: String(maxWeightKg),
          reps: repsJoin,
          maxWeightKg,
          bestReps: bestRepsAtMaxWeight,
          totalVolume
        });
        snapExs.push({
          name: sc.exerciseName,
          weight: String(maxWeightKg),
          s1: activeSets[0] ? `${activeSets[0].weightKg}kg×${activeSets[0].reps}` : '',
          s2: activeSets[1] ? `${activeSets[1].weightKg}kg×${activeSets[1].reps}` : '',
          s3: activeSets[2] ? `${activeSets[2].weightKg}kg×${activeSets[2].reps}` : '',
          s4: activeSets[3] ? `${activeSets[3].weightKg}kg×${activeSets[3].reps}` : ''
        });
        exercisesRecord.push({
          catalogExerciseId: sc.catalogExerciseId || sc.id,
          muscleGroup: g.muscle,
          exerciseName: sc.exerciseName,
          sets: activeSets.map((s, idx) => ({
            setNumber: idx + 1,
            weightKg: Number(s.weightKg) || 0,
            reps: parseInt(s.reps, 10) || 0,
            done: true
          })),
          maxWeightKg,
          bestRepsAtMaxWeight,
          totalVolume
        });

        sets.forEach(s => { s.done = false; });
        sc.updatedAt = now;
        patchMap[`workoutDaySchedules/${sc.id}`] = sc;
      }
    });
    if (snapExs.length > 0) snapshot.push({ muscle: g.muscle, exercises: snapExs });
  });

  if (lines.length === 0) {
    return alert('Hãy tick hoàn thành ít nhất 1 hiệp tập hoặc nhập mức tạ/reps trước khi chốt buổi tập!');
  }

  const dowObj = DOW_LIST.find(d => d.key === selectedWoDow);
  const muscleTags = groups.map(g => g.muscle).join(' - ');
  const sessId = LockInSync.generateId('wses');

  const sessionEntry = {
    id: sessId,
    date: bioKey,
    dateKey: bioKey,
    dateStr,
    dayOfWeek: Number(selectedWoDow),
    durationSeconds: woTimerState.elapsedSec || 0,
    header: `${dowObj ? dowObj.label : ''} (${dateStr}) • ${muscleTags}`,
    lines,
    items,
    snapshot,
    exercises: exercisesRecord,
    createdAt: now,
    updatedAt: now,
    deleted: false
  };

  appData.workoutSessions[sessId] = sessionEntry;
  patchMap[`workoutSessions/${sessId}`] = sessionEntry;
  expandedWoScheduleId = null;

  renderAll();
  LockInSync.saveLocalOnly(appData, false);
  LockInSync.patchChanges(patchMap, { immediate: true });
  alert('Đã chốt buổi tập! Kỷ lục mới đã cập nhật & lưu vào lịch sử dài hạn.');
}

function deleteWorkoutHistory(id) {
  ensureWorkoutData();
  const now = Date.now();
  const patchMap = {};
  if (appData.workoutSessions[id]) {
    appData.workoutSessions[id].deleted = true;
    appData.workoutSessions[id].deletedAt = now;
    appData.workoutSessions[id].updatedAt = now;
    patchMap[`workoutSessions/${id}`] = appData.workoutSessions[id];
  }
  if (appData.workoutV2?.history?.[id]) {
    appData.workoutV2.history[id].deleted = true;
    appData.workoutV2.history[id].deletedAt = now;
    appData.workoutV2.history[id].updatedAt = now;
    patchMap[`workoutV2/history/${id}/deleted`] = true;
    patchMap[`workoutV2/history/${id}/deletedAt`] = now;
    patchMap[`workoutV2/history/${id}/updatedAt`] = now;
  }

  renderAll();
  if (Object.keys(patchMap).length > 0) {
    LockInSync.patchChanges(patchMap, { immediate: true });
  }
}

let expandedHistoryId = null;
function toggleHistorySnapshot(id) {
  expandedHistoryId = (expandedHistoryId === id) ? null : id;
  renderWorkoutTab();
}

let currentCompareRecords = [];

function filterHistoryByRange(historyList, rangeKey) {
  if (!rangeKey || rangeKey === 'ALL') return historyList;
  const daysBack = rangeKey === '30d' ? 30 : (rangeKey === '90d' ? 90 : 0);
  if (!daysBack) return historyList;
  const cutoffKey = shiftBioKey(getBioDateKey(), -daysBack);
  return historyList.filter(h => !h.dateKey || h.dateKey >= cutoffKey);
}

function renderWorkoutProgressSVG(records) {
  const chartEl = document.getElementById('woProgressChart');
  if (!chartEl) return;
  if (!records || records.length === 0) {
    chartEl.innerHTML = '';
    return;
  }

  const w = 320;
  const h = 110;
  const padX = 24;
  const padY = 20;
  const weights = records.map(r => parseFloat(r.weight) || 0);
  const minW = Math.min(...weights);
  const maxW = Math.max(...weights);
  const spanW = Math.max(1, maxW - minW);

  const pts = records.map((r, i) => {
    const x = records.length === 1
      ? w / 2
      : padX + (i / (records.length - 1)) * (w - padX * 2);
    const val = parseFloat(r.weight) || 0;
    const y = (h - padY) - ((val - minW) / spanW) * (h - padY * 2);
    return { x: Math.round(x * 10) / 10, y: Math.round(y * 10) / 10, val, date: r.date };
  });

  const polyPoints = pts.map(p => `${p.x},${p.y}`).join(' ');
  const dotsHtml = pts.map(p => `
    <circle cx="${p.x}" cy="${p.y}" r="4" fill="#ff6b00" stroke="#262a33" stroke-width="1.5">
      <title>${escapeHTML(p.date)}: ${p.val}kg</title>
    </circle>
    <text x="${p.x}" y="${Math.max(10, p.y - 7)}" text-anchor="middle" fill="#e2e8f0" font-size="8" font-weight="700">${p.val}kg</text>
  `).join('');

  chartEl.innerHTML = `
    <div style="font-size:0.68rem; color:var(--muted); font-weight:800; margin-bottom:4px;">Biểu đồ mức tạ tối đa (kg)</div>
    <svg viewBox="0 0 ${w} ${h}" style="width:100%; height:auto; display:block;">
      <line x1="${padX}" y1="${h - padY}" x2="${w - padX}" y2="${h - padY}" stroke="#4b5366" stroke-width="1" stroke-dasharray="3 3"/>
      ${pts.length > 1 ? `<polyline fill="none" stroke="#ff6b00" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" points="${polyPoints}"/>` : ''}
      ${dotsHtml}
    </svg>
  `;
}

function renderWorkoutCompare() {
  const exSelect = document.getElementById('woCompareExSelect');
  const box = document.getElementById('woCompareBox');
  const plateauEl = document.getElementById('woPlateauAlert');
  if (!exSelect || !box) return;

  const chosenVal = exSelect.value;
  if (!chosenVal) { box.style.display = 'none'; return; }

  const catMatch = appData.workoutCatalog?.[chosenVal];
  const chosenCatId = catMatch ? catMatch.id : '';
  const chosenName = catMatch ? catMatch.name : chosenVal;

  const rangeKey = document.getElementById('woFilterRangeSelect')?.value || 'ALL';
  const records = [];
  const histAsc = filterHistoryByRange([...getActiveWorkoutHistory()].reverse(), rangeKey);

  histAsc.forEach(h => {
    const dLabel = h.dateStr || (h.header.match(/\(([^)]+)\)/)?.[1]) || 'Không rõ ngày';
    if (Array.isArray(h.exercises) && h.exercises.length > 0) {
      h.exercises.filter(ex =>
        (chosenCatId && ex.catalogExerciseId && ex.catalogExerciseId === chosenCatId) ||
        String(ex.exerciseName || '').toLowerCase() === chosenName.toLowerCase()
      ).forEach(ex => {
        const repsList = (ex.sets || []).map(s => s.reps || 0);
        records.push({
          date: dLabel,
          weight: String(ex.maxWeightKg || 0),
          reps: repsList.join(' / '),
          bestReps: ex.bestRepsAtMaxWeight || ex.bestReps || Math.max(0, ...repsList),
          totalReps: repsList.reduce((a, b) => a + b, 0)
        });
      });
    } else if (Array.isArray(h.items)) {
      h.items.filter(it =>
        (chosenCatId && it.catalogExerciseId && it.catalogExerciseId === chosenCatId) ||
        String(it.name || '').toLowerCase() === chosenName.toLowerCase()
      ).forEach(it => {
        const parts = String(it.reps || '').split('/').map(x => parseInt(x.trim(), 10)).filter(n => !isNaN(n));
        records.push({
          date: dLabel,
          weight: it.weight,
          reps: it.reps,
          bestReps: parts.length > 0 ? Math.max(...parts) : 0,
          totalReps: parts.reduce((a, b) => a + b, 0)
        });
      });
    }
  });

  if (records.length === 0) { box.style.display = 'none'; return; }

  currentCompareRecords = records;
  box.style.display = 'block';

  const first = records[0];
  document.getElementById('woFirstDate').textContent = first.date;
  document.getElementById('woFirstPerf').textContent = `${first.weight ? first.weight + 'kg' : '-'} • ${first.reps || '-'}`;

  const targetSel = document.getElementById('woCompareTargetSelect');
  targetSel.innerHTML = records.map((r, idx) =>
    `<option value="${idx}" ${idx === records.length - 1 ? 'selected' : ''}>${idx === records.length - 1 ? 'Mới nhất: ' : ''}${r.date}</option>`
  ).join('');

  updateWoTargetDetail();
  renderWorkoutProgressSVG(records);

  // Phát hiện chững tạ qua 3 buổi liên tiếp
  if (plateauEl) {
    if (records.length >= 3) {
      const last3 = records.slice(-3);
      const w0 = parseFloat(last3[0].weight) || 0;
      const w1 = parseFloat(last3[1].weight) || 0;
      const w2 = parseFloat(last3[2].weight) || 0;
      const r0 = last3[0].totalReps;
      const r1 = last3[1].totalReps;
      const r2 = last3[2].totalReps;
      if (w2 <= w1 && w1 <= w0 && r2 <= r1 && r1 <= r0) {
        plateauEl.style.display = 'block';
        plateauEl.textContent = `⚠️ Phát hiện chững tạ (3 buổi giữ nguyên ${w2}kg × ${last3[2].bestReps || 0} lần) — Gợi ý buổi tới tăng thêm +2.5kg ở hiệp 1 hoặc cố thêm +1–2 lần lặp.`;
      } else {
        plateauEl.style.display = 'none';
      }
    } else {
      plateauEl.style.display = 'none';
    }
  }
}

function updateWoTargetDetail() {
  if (!currentCompareRecords.length) return;
  const first = currentCompareRecords[0];
  const idx = Number(document.getElementById('woCompareTargetSelect').value) || 0;
  const target = currentCompareRecords[idx];

  document.getElementById('woTargetPerf').textContent = `${target.weight ? target.weight + 'kg' : '-'} • ${target.reps || '-'}`;

  const w1 = parseFloat(first.weight);
  const w2 = parseFloat(target.weight);
  const diffEl = document.getElementById('woDiffSummary');
  if (!isNaN(w1) && !isNaN(w2)) {
    const diff = Math.round((w2 - w1) * 10) / 10;
    const sign = diff > 0 ? '+' : '';
    diffEl.textContent = `Chênh lệch mức tạ: ${sign}${diff}kg (Qua ${currentCompareRecords.length} buổi ghi nhận)`;
  } else {
    diffEl.textContent = `Đã ghi nhận tổng cộng ${currentCompareRecords.length} buổi cho bài tập này`;
  }
}

function renderHistorySnapshotTable(h) {
  if (Array.isArray(h.snapshot) && h.snapshot.length > 0) {
    return h.snapshot.map(grp => `
      <div class="wo-sheet-card" style="margin-top:8px; margin-bottom:4px;">
        <div class="wo-muscle-banner" style="padding:5px 10px; font-size:0.74rem;">
          <span>${escapeHTML(grp.muscle)}</span>
        </div>
        <table class="wo-sheet-table" style="font-size:0.74rem;">
          <thead>
            <tr>
              <th style="width:42%;">Bài tập</th>
              <th style="color:var(--fire-bright);">Tạ</th>
              <th>S1</th>
              <th>S2</th>
              <th>S3</th>
              <th>S4</th>
            </tr>
          </thead>
          <tbody>
            ${grp.exercises.map(ex => `
              <tr>
                <td class="wo-ex-cell" style="padding:5px 8px !important; font-weight:700;">${escapeHTML(ex.name)}</td>
                <td style="color:var(--fire-bright); font-weight:800;">${ex.weight ? escapeHTML(ex.weight) + 'kg' : '-'}</td>
                <td>${escapeHTML(ex.s1 || '-')}</td>
                <td>${escapeHTML(ex.s2 || '-')}</td>
                <td>${escapeHTML(ex.s3 || '-')}</td>
                <td>${escapeHTML(ex.s4 || '-')}</td>
              </tr>
            `).join('')}
          </tbody>
        </table>
      </div>
    `).join('') + emptyCardsHtml;
  }
  return `<div style="font-size:0.75rem; color:var(--text-dim); margin-top:6px; line-height:1.5;">${escapeHTML((h.lines || []).join(' • '))}</div>`;
}

function renderWorkoutTab() {
  const barEl = document.getElementById('woWeekBar');
  if (!barEl) return;
  ensureWorkoutData();
  updateWoTimerUI();
  const activeHistory = getActiveWorkoutHistory();

  barEl.innerHTML = DOW_LIST.map(d => {
    const grps = getGroupedWorkoutSchedulesForDow(d.key);
    let tag = 'Nghỉ';
    if (grps.length === 1 || grps.length === 2) {
      tag = grps.map(g => g.muscle).join('•');
    } else if (grps.length > 2) {
      tag = `${grps[0].muscle} +${grps.length - 1}`;
    }
    const isAct = d.key === selectedWoDow;
    return `
      <div class="wo-dow-btn ${isAct ? 'active' : ''} ${grps.length > 0 ? 'has-plan' : ''}" onclick="selectWoDow('${d.key}')">
        <span class="dow-lbl">${d.label}</span>
        <span class="dow-tag">${escapeHTML(tag)}</span>
      </div>
    `;
  }).join('');

  const dowSchedules = getWorkoutSchedulesForDow(selectedWoDow);
  const emptySet = getEmptyMusclesSetForDow(selectedWoDow);
  const activeMusclesUpper = new Set(dowSchedules.map(sc => String(sc.muscleGroup || '').trim().toUpperCase()));
  emptySet.forEach(m => activeMusclesUpper.add(String(m).trim().toUpperCase()));
  document.querySelectorAll('#woMuscleChips .filter-chip').forEach(btn => {
    const m = String(btn.getAttribute('data-muscle') || '');
    const isOn = activeMusclesUpper.has(m.toUpperCase());
    btn.classList.toggle('active', isOn);
    btn.textContent = isOn ? `✓ ${m}` : m;
  });

  // Mặc định mở sẵn bài đầu tiên chưa hoàn thành nếu chưa có bài nào đang mở
  if (!expandedWoScheduleId || !dowSchedules.some(sc => sc.id === expandedWoScheduleId)) {
    const firstPending = dowSchedules.find(sc => !ensureExerciseSets(sc).every(s => s.done));
    expandedWoScheduleId = firstPending ? firstPending.id : null;
  }

  const dowLabel = DOW_LIST.find(d => d.key === selectedWoDow)?.label || '';
  const groups = getGroupedWorkoutSchedulesForDow(selectedWoDow);
  const existingGroupUpper = new Set(groups.map(g => String(g.muscle || '').trim().toUpperCase()));
  const emptyMuscles = Array.from(emptySet).filter(m => !existingGroupUpper.has(String(m).trim().toUpperCase()));
  const bodyEl = document.getElementById('workoutScheduleBody');

  if (groups.length === 0 && emptyMuscles.length === 0) {
    bodyEl.innerHTML = `<div class="forge-card" style="text-align:center; color:var(--muted); font-size:0.82rem;">${dowLabel} chưa có bài tập nào. Bấm chọn nhóm cơ ở trên hoặc mở <strong>⚙ Chọn bài / Kho bài tập</strong> để tự thêm bài tập của bạn!</div>`;
  } else {
    const emptyCardsHtml = emptyMuscles.map(m => `
      <div class="wo-sheet-card">
        <div class="wo-muscle-banner">
          <span>${escapeHTML(m)}</span>
          <span style="font-size:0.68rem; color:var(--muted); font-weight:700;">0 bài</span>
        </div>
        <div style="padding:12px; text-align:center;">
          <div style="font-size:0.78rem; color:var(--muted); margin-bottom:8px;">Kho nhóm ${escapeHTML(m)} hiện đang trống.</div>
          <button type="button" class="wo-open-catalog-btn" onclick="openWorkoutCatalogModal('${escapeJsArg(m)}')">+ Thêm bài tập cho nhóm ${escapeHTML(m)}</button>
        </div>
      </div>
    `).join('');

    bodyEl.innerHTML = groups.map(grp => `
      <div class="wo-sheet-card">
        <div class="wo-muscle-banner">
          <span>${escapeHTML(grp.muscle)}</span>
          <span style="font-size:0.68rem; color:var(--muted); font-weight:700;">${grp.exercises.length} bài</span>
        </div>
        ${grp.exercises.map(sc => {
          const safeSchId = escapeJsArg(sc.id);
          const sets = ensureExerciseSets(sc);
          const doneCount = sets.filter(s => s.done).length;
          const allDone = sets.length > 0 && doneCount === sets.length;
          const isOpen = expandedWoScheduleId === sc.id;
          const advice = getProgressiveAdvice(sc, activeHistory);
          const { lastSession, personalRecord } = getExerciseHistorySummary(sc.exerciseName, activeHistory, sc.catalogExerciseId);

          const quickRef = lastSession
            ? `Trước: ${lastSession.maxWeightKg}kg×${lastSession.bestReps || '-'}`
            : (personalRecord ? `PR: ${personalRecord.maxWeightKg}kg×${personalRecord.bestReps || '-'}` : 'Chưa có kỷ lục');

          return `
            <div class="wo-acc-item ${isOpen ? 'open' : ''} ${allDone ? 'all-done' : ''}" data-wsch-id="${escapeHTML(sc.id)}">
              <div class="wo-acc-hdr" onclick="toggleWorkoutAccordion('${safeSchId}')">
                <div class="wo-acc-left">
                  <div class="wo-acc-dot">${allDone ? ICON_CHECK : ''}</div>
                  <div class="wo-acc-title-wrap">
                    <div class="wo-acc-name">${escapeHTML(sc.exerciseName)}</div>
                    <div class="wo-acc-sub">${escapeHTML(quickRef)}</div>
                  </div>
                </div>
                <div class="wo-acc-right">
                  <span class="wo-acc-prog">${doneCount}/${sets.length} hiệp</span>
                  <span style="font-size:0.74rem; color:var(--muted);">${isOpen ? '▴' : '▾'}</span>
                  <button type="button" style="background:none; border:none; color:var(--muted); cursor:pointer; padding:2px;" onclick="event.stopPropagation(); deleteWorkoutExercise('${safeSchId}')" title="Gỡ khỏi ${dowLabel}">${ICON_X}</button>
                </div>
              </div>

              ${isOpen ? `
                <div class="wo-acc-body">
                  <div style="padding:7px 0 6px;">
                    ${lastSession ? `
                      <div>
                        <span class="wo-prev-badge">🕒 Buổi trước${lastSession.dateStr ? ' (' + escapeHTML(lastSession.dateStr) + ')' : ''}: ${lastSession.setsCount} hiệp • Cao nhất ${lastSession.maxWeightKg}kg × ${lastSession.bestReps || '-'} lần</span>
                        ${personalRecord ? `<span class="wo-pr-badge">🏆 Kỷ lục (PR): ${personalRecord.maxWeightKg}kg × ${personalRecord.bestReps || '-'} lần</span>` : ''}
                      </div>
                    ` : `<div class="wo-empty-prev">Chưa có kỷ lục trước — Nhập tạ/số lần và bấm "Chốt buổi tập" để lưu mốc đầu tiên</div>`}
                    ${advice.targetText ? `<div class="wo-target-badge">${escapeHTML(advice.targetText)}</div>` : ''}
                    ${advice.isPlateau ? `<div class="wo-plateau-badge">⚠ Chững 3 buổi • Tăng +2.5kg hoặc +1–2 lần</div>` : ''}
                  </div>

                  <div class="wo-set-header">
                    <div></div>
                    <div>TẠ (KG)</div>
                    <div>LẦN (REPS)</div>
                    <div>XONG</div>
                  </div>

                  ${sets.map((st, sIdx) => `
                    <div class="wo-set-row">
                      <div class="wo-set-num">H${sIdx + 1}</div>
                      <div class="wo-stepper">
                        <button type="button" class="wo-step-btn" onclick="adjustWorkoutSetWeight('${safeSchId}',${sIdx},-2.5)">−</button>
                        <input type="number" inputmode="decimal" step="0.5" class="wo-step-input w" value="${Number(st.weightKg) || 0}" onchange="updateWorkoutSetField('${safeSchId}',${sIdx},'weightKg',this.value)" aria-label="Mức tạ (kg)"/>
                        <button type="button" class="wo-step-btn" onclick="adjustWorkoutSetWeight('${safeSchId}',${sIdx},2.5)">+</button>
                      </div>
                      <div class="wo-stepper">
                        <button type="button" class="wo-step-btn" onclick="adjustWorkoutSetReps('${safeSchId}',${sIdx},-1)">−</button>
                        <input type="number" inputmode="numeric" class="wo-step-input" value="${parseInt(st.reps, 10) || 0}" onchange="updateWorkoutSetField('${safeSchId}',${sIdx},'reps',this.value)" aria-label="Số lần (reps)"/>
                        <button type="button" class="wo-step-btn" onclick="adjustWorkoutSetReps('${safeSchId}',${sIdx},1)">+</button>
                      </div>
                      <button type="button" class="wo-set-check ${st.done ? 'done' : ''}" onclick="toggleWorkoutSetDone('${safeSchId}',${sIdx})" aria-label="Hoàn thành hiệp">${st.done ? ICON_CHECK : ''}</button>
                    </div>
                  `).join('')}

                  <div class="wo-set-actions">
                    <button type="button" class="wo-link-action" onclick="addEmptyWorkoutSet('${safeSchId}')">+ Thêm hiệp</button>
                    <button type="button" class="wo-link-action accent" onclick="copyPrevWorkoutSet('${safeSchId}')">⧉ Nhân bản hiệp cuối</button>
                  </div>
                </div>
              ` : ''}
            </div>
          `;
        }).join('')}
      </div>
    `).join('') + emptyCardsHtml;
  }

  // Danh sách thả xuống lấy từ Kho bài tập nhóm theo từng nhóm cơ + lịch sử cũ
  const exSel = document.getElementById('woCompareExSelect');
  const prevExVal = exSel.value;
  let optGroupsHtml = `<option value="">-- Chọn bài tập để xem tiến bộ --</option>`;
  const listedNames = new Set();

  WO_MUSCLE_GROUPS.forEach(mGrp => {
    const items = getActiveCatalogByMuscle(mGrp);
    if (items.length > 0) {
      optGroupsHtml += `<optgroup label="${escapeHTML(mGrp)}">` +
        items.map(c => {
          listedNames.add(c.name.toLowerCase());
          return `<option value="${escapeHTML(c.id)}" ${c.id === prevExVal ? 'selected' : ''}>${escapeHTML(c.name)}</option>`;
        }).join('') +
        `</optgroup>`;
    }
  });

  // Thêm các bài tập trong lịch sử cũ nếu chưa nằm trong kho
  const extraNames = new Set();
  activeHistory.forEach(h => {
    if (Array.isArray(h.items)) h.items.forEach(it => { if (it.name && !listedNames.has(it.name.toLowerCase())) extraNames.add(it.name); });
    if (Array.isArray(h.exercises)) h.exercises.forEach(ex => { if (ex.exerciseName && !listedNames.has(ex.exerciseName.toLowerCase())) extraNames.add(ex.exerciseName); });
  });
  if (extraNames.size > 0) {
    optGroupsHtml += `<optgroup label="Lịch sử cũ">` +
      Array.from(extraNames).map(name => `<option value="${escapeHTML(name)}" ${name === prevExVal ? 'selected' : ''}>${escapeHTML(name)}</option>`).join('') +
      `</optgroup>`;
  }
  exSel.innerHTML = optGroupsHtml;

  const rangeKey = document.getElementById('woFilterRangeSelect')?.value || 'ALL';
  renderWorkoutCompare();

  const filteredHist = filterHistoryByRange(activeHistory, rangeKey);

  document.getElementById('woHistoryCount').textContent = `${filteredHist.length} buổi`;
  document.getElementById('workoutHistoryList').innerHTML = filteredHist.length === 0
    ? `<div style="font-size:0.8rem; color:var(--muted); text-align:center;">Nhập số rep/tạ hôm nay rồi bấm "Chốt buổi tập" để lưu mốc tiến độ.</div>`
    : filteredHist.map(h => {
      const isOpen = expandedHistoryId === h.id;
      const safeId = escapeJsArg(h.id);
      return `
        <div class="log-row" style="flex-direction:column; align-items:stretch;">
          <div style="display:flex; justify-content:space-between; align-items:center; gap:8px;">
            <div style="flex:1; cursor:pointer;" onclick="toggleHistorySnapshot('${safeId}')">
              <strong style="color:var(--fire-bright);">${escapeHTML(h.header)}</strong>
              <span style="font-size:0.7rem; color:var(--muted); margin-left:6px;">${isOpen ? '▲ Thu gọn bảng' : '▼ Xem bảng'}</span>
            </div>
            <button class="filter-chip" style="padding:5px 7px;" onclick="deleteWorkoutHistory('${safeId}')">${ICON_X}</button>
          </div>
          ${isOpen ? renderHistorySnapshotTable(h) : ''}
        </div>
      `;
    }).join('');
}

/* ==================== CÀI ĐẶT, SAO LƯU & ĐỒNG BỘ ==================== */
function getFirebaseUrlInputEl() {
  return document.getElementById('firebase-db-url') || document.getElementById('cfgFirebaseUrl');
}

function getFirebaseBranchInputEl() {
  return document.getElementById('firebase-root-branch')
    || document.getElementById('cfgRootBranch')
    || document.getElementById('cfgUserKey');
}

function showFirebaseSaveFeedback(message, isError = false) {
  const fb = document.getElementById('firebase-save-feedback');
  if (!fb) return;
  fb.textContent = message;
  fb.className = isError ? 'sync-save-feedback err' : 'sync-save-feedback';
  fb.style.display = 'block';
  clearTimeout(showFirebaseSaveFeedback._timer);
  showFirebaseSaveFeedback._timer = setTimeout(() => {
    fb.style.display = 'none';
  }, 5000);
}

function loadReminderSettingsUI() {
  if (!window.LockInNotifications) return;
  const r = window.LockInNotifications.getSettings();
  const enEl = document.getElementById('cfgReminderEnabled');
  const mEl = document.getElementById('cfgReminderMorning');
  const aEl = document.getElementById('cfgReminderAfternoon');
  const eEl = document.getElementById('cfgReminderEvening');
  if (enEl) enEl.checked = Boolean(r.enabled);
  if (mEl) mEl.value = r.reminderTimes?.[0] || '08:30';
  if (aEl) aEl.value = r.reminderTimes?.[1] || '14:30';
  if (eEl) eEl.value = r.reminderTimes?.[2] || '20:30';
}

function saveReminderSettingsUI() {
  if (!window.LockInNotifications) return;
  const enEl = document.getElementById('cfgReminderEnabled');
  const mEl = document.getElementById('cfgReminderMorning');
  const aEl = document.getElementById('cfgReminderAfternoon');
  const eEl = document.getElementById('cfgReminderEvening');
  window.LockInNotifications.updateSettings({
    enabled: enEl ? enEl.checked : true,
    reminderTimes: [
      mEl?.value || '08:30',
      aEl?.value || '14:30',
      eEl?.value || '20:30'
    ]
  });
  syncTodoRemindersIfReady();
}

function testTodoReminder() {
  if (window.LockInNotifications) {
    window.LockInNotifications.sendTestNotification(appData, getBioDateKey());
  }
}

function loadSettingsUI() {
  const s = appData.settings || {};
  const resetEl = document.getElementById('cfgResetHour');
  if (resetEl) {
    resetEl.value = s.resetHour ?? 5;
  }

  const urlEl = getFirebaseUrlInputEl();
  if (urlEl) {
    urlEl.value = s.firebaseUrl || LockInSync.DEFAULT_FIREBASE_URL;
  }

  const branchEl = getFirebaseBranchInputEl();
  if (branchEl) {
    branchEl.value = s.rootBranch || LockInSync.DEFAULT_ROOT_BRANCH;
  }

  renderSyncMetaInfo();
  loadReminderSettingsUI();
}

function saveSettings() {
  const resetEl = document.getElementById('cfgResetHour');
  const now = Date.now();
  if (resetEl) {
    appData.settings.resetHour = Number(resetEl.value);
  }
  appData.settings.updatedAt = now;
  LockInSync.patchChanges({
    settings: appData.settings
  });
  renderAll();
  alert('Đã lưu cài đặt thành công!');
}

function toggleBranchVisibility() {
  const inp = getFirebaseBranchInputEl();
  const icon = document.getElementById('branch-eye-icon') || document.getElementById('userKeyEyeIcon');
  if (!inp) return;
  const isHidden = inp.type === 'password';
  inp.type = isHidden ? 'text' : 'password';
  if (icon) {
    icon.innerHTML = isHidden
      ? '<path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/>'
      : '<path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19m-6.72-1.07a3 3 0 1 1-4.24-4.24"/><line x1="1" y1="1" x2="23" y2="23"/>';
  }
}

// Giữ bí danh tương thích ngược nếu có tham chiếu cũ
const toggleUserKeyVisibility = toggleBranchVisibility;

async function saveFirebaseConfig(silent = false) {
  const urlEl = getFirebaseUrlInputEl();
  const branchEl = getFirebaseBranchInputEl();

  const url = (urlEl?.value ?? appData.settings?.firebaseUrl ?? LockInSync.DEFAULT_FIREBASE_URL)
    .trim()
    .replace(/\/+$/, '');
  const branch = (branchEl?.value ?? appData.settings?.rootBranch ?? LockInSync.DEFAULT_ROOT_BRANCH)
    .trim()
    .replace(/^\/+|\/+$/g, '') || LockInSync.DEFAULT_ROOT_BRANCH;

  appData.settings.firebaseUrl = url;
  appData.settings.rootBranch = branch;
  appData.settings.autoSync = true;
  appData.settings.updatedAt = Date.now();
  LockInSync.saveLocalOnly(appData, false);

  if (branchEl && !branchEl.value.trim()) {
    branchEl.value = branch;
  }

  if (!url) {
    LockInSync.setStatus('local');
    if (!silent) {
      showFirebaseSaveFeedback('Đã ngắt kết nối Firebase. Dữ liệu hiện chỉ lưu cục bộ trên máy.', false);
    }
    return;
  }

  // Luôn kéo & hợp nhất từ Firebase trước để không bao giờ ghi đè mất dữ liệu đám mây
  LockInSync.initialSyncCompleted = false;
  const ok = await LockInSync.pullAndMerge({ isInitial: true, silent });
  if (ok) {
    await LockInSync.runSafeAutoRollover(getBioDateKey());
    LockInSync.watchRemoteTimestamp();
    renderAll();
    if (!silent) {
      showFirebaseSaveFeedback(`✓ Đã lưu cấu hình và đồng bộ tự động hai chiều với nhánh "${branch}"!`, false);
    }
  } else if (!silent) {
    showFirebaseSaveFeedback('Không thể kết nối tới Firebase. Hãy kiểm tra lại URL, tên nhánh hoặc Quy tắc bảo mật (Rules).', true);
  }
}

function bindSettingsDOMEvents() {
  const saveBtn = document.getElementById('save-firebase-config-btn');
  if (saveBtn) {
    saveBtn.addEventListener('click', () => saveFirebaseConfig(false));
  }

  const toggleBtn = document.getElementById('toggle-branch-visibility');
  if (toggleBtn) {
    toggleBtn.addEventListener('click', toggleBranchVisibility);
  }

  const urlEl = getFirebaseUrlInputEl();
  if (urlEl) {
    urlEl.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') saveFirebaseConfig(false);
    });
  }

  const branchEl = getFirebaseBranchInputEl();
  if (branchEl) {
    branchEl.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') saveFirebaseConfig(false);
    });
  }
}

async function forcePullFromFirebase() {
  if (!LockInSync.hasFirebaseConfig()) {
    return alert('Chưa cấu hình Firebase Database URL.');
  }
  const confirmed = confirm(
    'Ép tải lại toàn bộ dữ liệu từ đám mây?\n\nCác thay đổi cục bộ chưa đẩy lên (nếu có) sẽ được thay thế bằng bản đang lưu trên Firebase.'
  );
  if (!confirmed) return;

  const ok = await LockInSync.pullAndMerge({ silent: false, forceRemote: true });
  if (ok) {
    await LockInSync.runSafeAutoRollover(getBioDateKey());
    LockInSync.watchRemoteTimestamp();
    renderAll();
    alert('Đã ép tải lại dữ liệu mới nhất từ Firebase!');
  } else {
    alert('Không thể tải dữ liệu từ Firebase. Vui lòng kiểm tra kết nối mạng.');
  }
}

async function forcePushToFirebase() {
  if (!LockInSync.hasFirebaseConfig()) {
    return alert('Chưa cấu hình Firebase Database URL.');
  }
  const confirmed = confirm(
    'Ép đẩy toàn bộ dữ liệu hiện tại trên máy lên Firebase?\n\nThao tác này sẽ ghi đè bản hiện tại của thiết bị này lên nhánh đám mây.'
  );
  if (!confirmed) return;

  const ok = await LockInSync.pushFullSnapshot(appData);
  if (ok) {
    renderAll();
    alert('Đã ép đẩy toàn bộ dữ liệu hiện tại lên Firebase!');
  } else {
    alert('Không thể đẩy dữ liệu lên Firebase. Vui lòng kiểm tra kết nối mạng.');
  }
}

function backupJSON() {
  const exportPayload = {
    exportedAt: new Date().toISOString(),
    app: 'LockIn',
    schemaVersion: 2,
    data: appData
  };
  const blob = new Blob([JSON.stringify(exportPayload, null, 2)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `LockIn_Backup_${getBioDateKey()}.json`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}

function restoreJSON(e) {
  const file = e.target.files[0];
  if (!file) return;
  const inputEl = e.target;

  const reader = new FileReader();
  reader.onload = async ev => {
    try {
      const parsed = JSON.parse(ev.target.result);
      const rawData = (parsed && parsed.data && typeof parsed.data === 'object') ? parsed.data : parsed;
      if (!rawData || typeof rawData !== 'object' || (!rawData.days && !rawData.milestones && !rawData.settings)) {
        throw new Error('Cấu trúc JSON không hợp lệ');
      }

      const confirmed = confirm(
        'Xác nhận khôi phục dữ liệu từ file sao lưu?\n\nDữ liệu hiện tại trên thiết bị này (và đám mây nếu đang kết nối Firebase) sẽ được thay thế bằng bản sao lưu bạn vừa chọn.'
      );
      if (!confirmed) {
        inputEl.value = '';
        return;
      }

      const currentUrl = appData.settings.firebaseUrl;
      const currentKey = appData.settings.userKey;
      const normalized = LockInSync.normalizeAppData(rawData);
      if (!normalized.settings.firebaseUrl && currentUrl) {
        normalized.settings.firebaseUrl = currentUrl;
        normalized.settings.userKey = currentKey;
      }

      appData = normalized;
      await LockInSync.pushFullSnapshot(appData);
      loadSettingsUI();
      renderAll();
      alert('Khôi phục dữ liệu thành công!');
    } catch (err) {
      alert('File sao lưu không hợp lệ hoặc bị hỏng!');
    } finally {
      inputEl.value = '';
    }
  };
  reader.readAsText(file);
}

const TAB_ORDER = ['home', 'habits', 'workout', 'stats', 'settings'];
const tabNavState = {
  currentTabIndex: 0,
  scrollPositions: { home: 0, habits: 0, workout: 0, stats: 0, settings: 0 }
};

function switchTab(tabName, btn) {
  const newIndex = TAB_ORDER.indexOf(tabName);
  const oldIndex = tabNavState.currentTabIndex;
  if (newIndex < 0) return;

  const pane = document.getElementById('tab-' + tabName);
  if (!pane) return;

  // Nếu bấm lại đúng thẻ đang mở -> bỏ qua để tránh nháy màn hình
  if (newIndex === oldIndex && pane.classList.contains('active')) {
    return;
  }

  // Lưu lại vị trí cuộn của thẻ cũ trước khi rời đi
  const oldTabName = TAB_ORDER[oldIndex];
  if (oldTabName) {
    tabNavState.scrollPositions[oldTabName] = window.scrollY || document.documentElement.scrollTop || 0;
  }

  // Cập nhật thanh điều hướng đáy & thanh chỉ báo trượt
  const navBtns = Array.from(document.querySelectorAll('.nav-btn'));
  navBtns.forEach(b => b.classList.remove('active'));
  const activeBtn = btn || document.querySelector(`.nav-btn[data-tab="${tabName}"]`);
  if (activeBtn) {
    activeBtn.classList.add('active');
    const ind = document.getElementById('navIndicator');
    if (ind) {
      ind.style.transform = `translateX(${newIndex * 100}%)`;
    }
  }

  // Xóa trạng thái và lớp animation cũ trên mọi thẻ
  document.querySelectorAll('.tab-pane').forEach(p => {
    p.classList.remove('active', 'tab-enter-from-right', 'tab-enter-from-left');
  });

  // Hiện thẻ mới và cập nhật DOM trước khi chạy animation
  pane.classList.add('active');
  tabNavState.currentTabIndex = newIndex;
  renderAll();

  // Ép trình duyệt nhận frame khởi đầu rồi mới kích hoạt lướt có hướng qua requestAnimationFrame
  const directionClass = newIndex > oldIndex ? 'tab-enter-from-right' : 'tab-enter-from-left';
  void pane.offsetWidth;
  requestAnimationFrame(() => {
    pane.classList.add(directionClass);
    const savedY = tabNavState.scrollPositions[tabName] || 0;
    window.scrollTo(0, savedY);
  });
}

function restoreActiveWoTimer() {
  try {
    const raw = localStorage.getItem(WO_TIMER_PERSIST_KEY);
    if (!raw) return;
    const saved = JSON.parse(raw);
    woTimerState.baseElapsedSec = saved.baseElapsedSec || 0;
    woTimerState.startedAt = saved.startedAt || null;
    woTimerState.running = !!saved.running;
    if (woTimerState.running) {
      syncWoTimerClock();
      woTimerState.intervalId = setInterval(syncWoTimerClock, 500);
    } else if (woTimerState.baseElapsedSec > 0) {
      syncWoTimerClock();
    }
  } catch (e) {}
}

/* ==================== SỰ KIỆN MẠNG, FOCUS & KHỞI ĐỘNG ==================== */
window.addEventListener('online', async () => {
  if (LockInSync.hasFirebaseConfig()) {
    const ok = await LockInSync.pullAndMerge({ silent: true });
    if (ok) {
      await LockInSync.runSafeAutoRollover(getBioDateKey());
      LockInSync.watchRemoteTimestamp();
      renderAll();
    }
  }
});

window.addEventListener('offline', () => {
  if (LockInSync.hasFirebaseConfig()) {
    LockInSync.setStatus('offline', 'Mất kết nối mạng');
  }
});

document.addEventListener('visibilitychange', () => {
  if (!document.hidden) {
    if (woTimerState.running) syncWoTimerClock();
    if (LockInSync.hasFirebaseConfig()) {
      LockInSync.pullAndMerge({ silent: true });
    }
  }
});

window.addEventListener('focus', () => {
  if (LockInSync.hasFirebaseConfig()) {
    LockInSync.pullAndMerge({ silent: true });
  }
});

setInterval(() => {
  if (!document.hidden && LockInSync.hasFirebaseConfig()) {
    LockInSync.pullAndMerge({ silent: true });
  }
}, 20000);

/* ==================== HỦY SERVICE WORKER CŨ & OTA ANDROID ==================== */
function cleanupLegacyPWA() {
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.getRegistrations()
      .then(regs => Promise.all(regs.map(r => r.unregister())))
      .catch(() => {});
  }
  if ('caches' in window) {
    caches.keys()
      .then(keys => Promise.all(keys.map(k => caches.delete(k))))
      .catch(() => {});
  }
}

function setupNativeAndroidBackButton() {
  if (window.Capacitor && window.Capacitor.isNativePlatform && window.Capacitor.isNativePlatform()) {
    const capApp = window.Capacitor.Plugins && window.Capacitor.Plugins.App;
    if (capApp && capApp.addListener) {
      capApp.addListener('appStateChange', ({ isActive }) => {
        if (isActive && LockInSync.hasFirebaseConfig()) {
          LockInSync.pullAndMerge({ silent: true });
        }
      });

      capApp.addListener('backButton', () => {
        const openModal = document.querySelector('.modal.open, .modal.active, .modal-overlay.open, .modal-overlay.active, dialog[open], [role="dialog"][aria-hidden="false"]');
        if (openModal) {
          if (typeof openModal.close === 'function') {
            openModal.close();
          } else {
            openModal.classList.remove('open', 'active');
            openModal.setAttribute('aria-hidden', 'true');
          }
          return;
        }
        if (expandedHistoryId !== null) {
          expandedHistoryId = null;
          renderWorkoutTab();
          return;
        }
        const activePane = document.querySelector('.tab-pane.active');
        if (activePane && activePane.id !== 'tab-home') {
          switchTab('home', document.querySelector('.nav-btn'));
          return;
        }
        capApp.exitApp();
      });
    }
  }
}

/* ==================== KHỞI ĐỘNG ỨNG DỤNG (SINGLE SOURCE OF TRUTH) ==================== */
(async function init() {
  LockInSync.configure({
    getAppData: () => appData,
    setAppData: (next) => { appData = next; },
    onStatusChange: (status, detail, lastSuccessAt) => renderSyncStatusUI(status, detail, lastSuccessAt),
    onDataUpdated: () => {
      // Chống nháy giao diện khi đang nhập liệu
      const activeTag = document.activeElement && document.activeElement.tagName;
      if (activeTag === 'INPUT' || activeTag === 'TEXTAREA' || activeTag === 'SELECT') {
        return;
      }
      loadSettingsUI();
      cleanupBuiltInCatalogDuplicates(true);
      renderAll();
      syncTodoRemindersIfReady();
    }
  });

  // Bước 1: Hiển thị nhanh từ bộ nhớ đệm cục bộ, dọn sạch bài tập mẫu & chống trùng lặp
  appData = LockInSync.loadLocalData();
  cleanupBuiltInCatalogDuplicates(false);

  const todayKey = getBioDateKey();
  selectedBioKey = todayKey;
  const [tY, tM] = todayKey.split('-').map(Number);
  viewYear = tY;
  viewMonth = tM - 1;

  bindSettingsDOMEvents();
  loadSettingsUI();
  restoreActiveWoTimer();
  renderAll();

  cleanupLegacyPWA();
  setupNativeAndroidBackButton();
  if (window.LockInOTA && typeof window.LockInOTA.init === 'function') {
    window.LockInOTA.init();
  }

  // Bước 2: Tải & hợp nhất dữ liệu từ Firebase trước, SAU ĐÓ mới chạy rollover an toàn
  if (LockInSync.hasFirebaseConfig()) {
    const ok = await LockInSync.pullAndMerge({ isInitial: true, silent: true });
    if (ok) {
      const moved = await LockInSync.runSafeAutoRollover(getBioDateKey());
      if (moved > 0) renderAll();
      LockInSync.watchRemoteTimestamp();
    }
  } else {
    LockInSync.initialSyncCompleted = true;
    LockInSync.setStatus('local');
    const moved = await LockInSync.runSafeAutoRollover(getBioDateKey());
    if (moved > 0) renderAll();
  }
  syncTodoRemindersIfReady();
})();
