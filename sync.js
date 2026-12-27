/* ==========================================================================
   LockIn — Mô-đun Đồng Bộ Tự Động Hai Chiều Thời Gian Thực (sync.js)
   - Firebase Realtime Database là nguồn dữ liệu gốc duy nhất (Single Source of Truth)
   - Tự động kéo & hợp nhất khi mở app, quay lại từ nền hoặc lưu cấu hình
   - Debounced Auto-Push (700ms) ở cấp từng bản ghi (tuyệt đối không ghi đè gốc)
   - Hợp nhất từng phần tử theo updatedAt (Last-Write-Wins) & Xóa mềm (Tombstone)
   - Tự dọn dẹp tombstone quá 30 ngày
   - Khóa an toàn tự động dời việc sang ngày mới qua meta.lastRolloverDate
   ========================================================================== */

(function (global) {
  'use strict';

  const STORAGE_KEY = 'focus_os_v1_data';
  const OFFLINE_QUEUE_KEY = 'lockin_offline_queue_v1';
  const DEVICE_ID_KEY = 'lockin_device_id_v1';
  const DEFAULT_FIREBASE_URL = 'https://ntt-store-44e54-default-rtdb.asia-southeast1.firebasedatabase.app';
  const DEFAULT_ROOT_BRANCH = 'trinh theo dõi kỷ luật';
  const THIRTY_DAYS_MS = 30 * 24 * 60 * 60 * 1000;
  const DEBOUNCE_PUSH_MS = 700;

  function getOrCreateDeviceId() {
    let prefix = 'web';
    try {
      if (global.Capacitor && typeof global.Capacitor.isNativePlatform === 'function' && global.Capacitor.isNativePlatform()) {
        prefix = 'apk';
      }
    } catch (e) {}

    try {
      const saved = localStorage.getItem(DEVICE_ID_KEY);
      if (saved && (saved.startsWith('web_') || saved.startsWith('apk_'))) {
        return saved;
      }
      const rand = Math.random().toString(36).slice(2, 6);
      const created = `${prefix}_${Date.now()}_${rand}`;
      localStorage.setItem(DEVICE_ID_KEY, created);
      return created;
    } catch (e) {
      return `${prefix}_${Date.now()}_local`;
    }
  }

  const DEVICE_ID = getOrCreateDeviceId();

  function generateId(prefix) {
    const rand = Math.random().toString(36).slice(2, 6);
    return `${prefix}_${Date.now()}_${rand}`;
  }

  function normalizeId(rawId, prefix) {
    if (rawId === undefined || rawId === null || rawId === '') {
      return generateId(prefix);
    }
    const str = String(rawId).trim();
    if (str.startsWith(prefix + '_')) return str;
    return `${prefix}_${str}`;
  }

  function extractNumericTimestamp(rawId, fallbackTs) {
    if (typeof rawId === 'number' && rawId > 1000000000000) return rawId;
    const match = String(rawId || '').match(/(\d{13})/);
    if (match) return Number(match[1]);
    return fallbackTs || Date.now();
  }

  function createEmptyAppData() {
    return {
      settings: {
        resetHour: 5,
        firebaseUrl: DEFAULT_FIREBASE_URL,
        rootBranch: DEFAULT_ROOT_BRANCH,
        userKey: 'ngthien52',
        updatedAt: 0
      },
      habits: {},
      habitLogs: {},
      days: {},
      milestones: {},
      workoutTemplates: {},
      workoutSessions: {},
      workoutCatalog: {},
      workoutDaySchedules: {},
      workoutV2: {
        days: { '1': [], '2': [], '3': [], '4': [], '5': [], '6': [], '0': [] },
        history: {},
        scheduleUpdatedAt: 0
      },
      meta: {
        lastRolloverDate: '',
        lastModifiedBy: DEVICE_ID,
        lastSyncedAt: 0,
        schemaVersion: 2
      },
      lastUpdated: 0
    };
  }

  function isPlainObject(val) {
    return Boolean(val) && typeof val === 'object' && !Array.isArray(val);
  }

  /* ==================== CHUẨN HÓA DỮ LIỆU TƯƠNG THÍCH NGƯỢC ==================== */

  function normalizeTaskItem(raw, dateKey, fallbackTs) {
    if (!raw || typeof raw !== 'object') return null;
    const id = normalizeId(raw.id, 'task');
    const createdAt = Number(raw.createdAt) || extractNumericTimestamp(raw.id, fallbackTs);
    const updatedAt = Number(raw.updatedAt) || Number(raw.deletedAt) || fallbackTs || createdAt;
    const text = raw.text !== undefined ? String(raw.text) : String(raw.title || '');
    const done = raw.done !== undefined ? Boolean(raw.done) : Boolean(raw.completed);
    const deleted = Boolean(raw.deleted);
    const item = {
      id,
      text,
      done,
      targetDate: raw.targetDate || dateKey || '',
      createdAt,
      updatedAt,
      deleted
    };
    if (raw.linkedGoalId) item.linkedGoalId = String(raw.linkedGoalId);
    if (raw.linkedMilestoneId) item.linkedMilestoneId = String(raw.linkedMilestoneId);
    if (deleted) {
      item.deletedAt = Number(raw.deletedAt) || updatedAt;
    }
    return item;
  }

  function normalizeSessionItem(raw, fallbackTs) {
    if (!raw || typeof raw !== 'object') return null;
    const id = normalizeId(raw.id, 'sess');
    const createdAt = Number(raw.createdAt) || extractNumericTimestamp(raw.id, fallbackTs);
    const updatedAt = Number(raw.updatedAt) || Number(raw.deletedAt) || fallbackTs || createdAt;
    const deleted = Boolean(raw.deleted);
    const item = {
      id,
      category: String(raw.category || 'Tập luyện'),
      minutes: Number(raw.minutes) || 0,
      note: String(raw.note || ''),
      timestamp: String(raw.timestamp || ''),
      createdAt,
      updatedAt,
      deleted
    };
    if (deleted) {
      item.deletedAt = Number(raw.deletedAt) || updatedAt;
    }
    return item;
  }

  function normalizeHabitTemplate(raw, fallbackTs) {
    if (!raw || typeof raw !== 'object') return null;
    const id = normalizeId(raw.id, 'habit');
    const createdAt = Number(raw.createdAt) || extractNumericTimestamp(raw.id, fallbackTs);
    const updatedAt = Number(raw.updatedAt) || Number(raw.deletedAt) || fallbackTs || createdAt;
    const deleted = Boolean(raw.deleted);
    const validFreqs = ['daily', 'weekdays', 'weekends', 'custom'];
    const validTimes = ['morning', 'afternoon', 'evening', 'anytime'];
    const frequency = validFreqs.includes(raw.frequency) ? raw.frequency : 'daily';
    const timeOfDay = validTimes.includes(raw.timeOfDay) ? raw.timeOfDay : 'anytime';
    let customDays = Array.isArray(raw.customDays)
      ? raw.customDays.map(Number).filter(n => !isNaN(n) && n >= 0 && n <= 6)
      : [];
    if (customDays.length === 0 && frequency === 'daily') {
      customDays = [0, 1, 2, 3, 4, 5, 6];
    }

    const item = {
      id,
      title: String(raw.title || raw.text || ''),
      category: String(raw.category || ''),
      timeOfDay,
      frequency,
      customDays,
      isActive: raw.isActive !== undefined ? Boolean(raw.isActive) : true,
      order: Number(raw.order) || 0,
      createdAt,
      updatedAt,
      deleted
    };
    if (raw.linkedGoalId) item.linkedGoalId = String(raw.linkedGoalId);
    if (deleted) {
      item.deletedAt = Number(raw.deletedAt) || updatedAt;
    }
    return item;
  }

  function normalizeHabitLogItem(raw, fallbackTs) {
    if (!raw || typeof raw !== 'object') return null;
    const date = String(raw.date || '');
    const habitId = String(raw.habitId || '');
    const id = raw.id ? String(raw.id) : (date && habitId ? `${date}_${habitId}` : generateId('hlog'));
    const updatedAt = Number(raw.updatedAt) || Number(raw.completedAt) || fallbackTs || Date.now();
    const validStatuses = ['pending', 'completed', 'skipped'];
    let status = validStatuses.includes(raw.status)
      ? raw.status
      : (raw.completed ? 'completed' : 'pending');
    const completed = status === 'completed';

    const item = {
      id,
      date,
      habitId,
      titleSnapshot: String(raw.titleSnapshot || ''),
      status,
      completed,
      updatedAt
    };
    if (completed && raw.completedAt) {
      item.completedAt = Number(raw.completedAt);
    }
    if (raw.deleted) {
      item.deleted = true;
      item.deletedAt = Number(raw.deletedAt) || updatedAt;
    }
    return item;
  }

  function normalizeStepItem(raw, fallbackTs) {
    if (!raw || typeof raw !== 'object') return null;
    const id = normalizeId(raw.id, 'step');
    const createdAt = Number(raw.createdAt) || extractNumericTimestamp(raw.id, fallbackTs);
    const updatedAt = Number(raw.updatedAt) || Number(raw.deletedAt) || fallbackTs || createdAt;
    const deleted = Boolean(raw.deleted);
    const item = {
      id,
      text: String(raw.text || ''),
      deadline: String(raw.deadline || ''),
      done: Boolean(raw.done),
      createdAt,
      updatedAt,
      deleted
    };
    if (deleted) {
      item.deletedAt = Number(raw.deletedAt) || updatedAt;
    }
    return item;
  }

  function normalizeMilestoneItem(raw, fallbackTs) {
    if (!raw || typeof raw !== 'object') return null;
    const id = normalizeId(raw.id, 'goal');
    const createdAt = Number(raw.createdAt) || extractNumericTimestamp(raw.id, fallbackTs);
    const updatedAt = Number(raw.updatedAt) || Number(raw.deletedAt) || fallbackTs || createdAt;
    const deleted = Boolean(raw.deleted);

    const stepsMap = {};
    const rawSteps = raw.steps || raw.milestones || {};
    const stepList = Array.isArray(rawSteps) ? rawSteps : (isPlainObject(rawSteps) ? Object.values(rawSteps) : []);
    stepList.forEach(st => {
      const norm = normalizeStepItem(st, updatedAt);
      if (norm) {
        const existing = stepsMap[norm.id];
        if (!existing || norm.updatedAt >= existing.updatedAt) {
          stepsMap[norm.id] = norm;
        }
      }
    });

    const item = {
      id,
      title: String(raw.title || ''),
      deadline: String(raw.deadline || ''),
      steps: stepsMap,
      createdAt,
      updatedAt,
      deleted
    };
    if (raw.category) item.category = String(raw.category);
    if (deleted) {
      item.deletedAt = Number(raw.deletedAt) || updatedAt;
    }
    return item;
  }

  function normalizeWorkoutCatalogItem(raw, fallbackTs) {
    if (!raw || typeof raw !== 'object') return null;
    const id = normalizeId(raw.id, 'wcat');
    const createdAt = Number(raw.createdAt) || extractNumericTimestamp(raw.id, fallbackTs);
    const updatedAt = Number(raw.updatedAt) || Number(raw.deletedAt) || fallbackTs || createdAt;
    const deleted = Boolean(raw.deleted);
    const item = {
      id,
      muscleGroup: String(raw.muscleGroup || raw.muscle || 'Ngực'),
      name: String(raw.name || raw.exerciseName || '').trim(),
      isBuiltIn: Boolean(raw.isBuiltIn),
      defaultSets: Math.max(1, parseInt(raw.defaultSets, 10) || 3),
      createdAt,
      updatedAt,
      deleted
    };
    if (deleted) {
      item.deletedAt = Number(raw.deletedAt) || updatedAt;
    }
    return item;
  }

  function normalizeWorkoutDayScheduleItem(raw, fallbackTs) {
    if (!raw || typeof raw !== 'object') return null;
    const id = normalizeId(raw.id, 'wsch');
    const createdAt = Number(raw.createdAt) || extractNumericTimestamp(raw.id, fallbackTs);
    const updatedAt = Number(raw.updatedAt) || Number(raw.deletedAt) || fallbackTs || createdAt;
    const deleted = Boolean(raw.deleted);
    const rawSets = Array.isArray(raw.sets) ? raw.sets : [];
    const sets = rawSets.length > 0
      ? rawSets.map((s, idx) => ({
        setNumber: Number(s?.setNumber) || (idx + 1),
        weightKg: Number(s?.weightKg) || 0,
        reps: parseInt(s?.reps, 10) || 0,
        done: Boolean(s?.done)
      }))
      : [
        { setNumber: 1, weightKg: 0, reps: 8, done: false },
        { setNumber: 2, weightKg: 0, reps: 8, done: false },
        { setNumber: 3, weightKg: 0, reps: 8, done: false }
      ];

    const item = {
      id,
      dayOfWeek: raw.dayOfWeek !== undefined ? Number(raw.dayOfWeek) : 1,
      catalogExerciseId: String(raw.catalogExerciseId || ''),
      muscleGroup: String(raw.muscleGroup || 'Ngực'),
      exerciseName: String(raw.exerciseName || raw.name || ''),
      sets,
      order: Number(raw.order) || 0,
      createdAt,
      updatedAt,
      deleted
    };
    if (deleted) {
      item.deletedAt = Number(raw.deletedAt) || updatedAt;
    }
    return item;
  }

  function normalizeWorkoutTemplateItem(raw, fallbackTs) {
    if (!raw || typeof raw !== 'object') return null;
    const id = normalizeId(raw.id, 'wex');
    const createdAt = Number(raw.createdAt) || extractNumericTimestamp(raw.id, fallbackTs);
    const updatedAt = Number(raw.updatedAt) || Number(raw.deletedAt) || fallbackTs || createdAt;
    const deleted = Boolean(raw.deleted);
    const rawSets = Array.isArray(raw.sets) ? raw.sets : [];
    const sets = rawSets.length > 0
      ? rawSets.map((s, idx) => ({
        setNumber: Number(s?.setNumber) || (idx + 1),
        weightKg: Number(s?.weightKg) || 0,
        reps: parseInt(s?.reps, 10) || 0,
        done: Boolean(s?.done)
      }))
      : [
        { setNumber: 1, weightKg: 0, reps: 8, done: false },
        { setNumber: 2, weightKg: 0, reps: 8, done: false },
        { setNumber: 3, weightKg: 0, reps: 8, done: false }
      ];

    const item = {
      id,
      dayOfWeek: raw.dayOfWeek !== undefined ? Number(raw.dayOfWeek) : 1,
      muscleGroup: String(raw.muscleGroup || raw.muscle || 'Chung'),
      exerciseName: String(raw.exerciseName || raw.name || ''),
      sets,
      order: Number(raw.order) || 0,
      createdAt,
      updatedAt,
      deleted
    };
    if (deleted) {
      item.deletedAt = Number(raw.deletedAt) || updatedAt;
    }
    return item;
  }

  function normalizeWorkoutHistoryItem(raw, fallbackTs) {
    if (!raw || typeof raw !== 'object') return null;
    const id = normalizeId(raw.id, 'whist');
    const createdAt = Number(raw.createdAt) || extractNumericTimestamp(raw.id, fallbackTs);
    const updatedAt = Number(raw.updatedAt) || Number(raw.deletedAt) || fallbackTs || createdAt;
    const deleted = Boolean(raw.deleted);
    const item = {
      id,
      dateKey: String(raw.dateKey || ''),
      dateStr: String(raw.dateStr || ''),
      header: String(raw.header || ''),
      lines: Array.isArray(raw.lines) ? raw.lines : [],
      items: Array.isArray(raw.items) ? raw.items : [],
      snapshot: Array.isArray(raw.snapshot) ? raw.snapshot : [],
      exercises: Array.isArray(raw.exercises) ? raw.exercises : [],
      durationSeconds: Number(raw.durationSeconds) || 0,
      dayOfWeek: raw.dayOfWeek !== undefined ? Number(raw.dayOfWeek) : undefined,
      createdAt,
      updatedAt,
      deleted
    };
    if (deleted) {
      item.deletedAt = Number(raw.deletedAt) || updatedAt;
    }
    return item;
  }

  function isAppDataEmpty(data) {
    if (!isPlainObject(data)) return true;
    const hasDays = isPlainObject(data.days) && Object.keys(data.days).some(k => {
      const d = data.days[k];
      return d && ((isPlainObject(d.goals) && Object.keys(d.goals).length > 0) || (Array.isArray(d.goals) && d.goals.length > 0));
    });
    const hasMs = (isPlainObject(data.milestones) && Object.keys(data.milestones).length > 0) || (Array.isArray(data.milestones) && data.milestones.length > 0);
    const hasHabits = isPlainObject(data.habits) && Object.keys(data.habits).length > 0;
    const hasWoDays = isPlainObject(data.workoutV2?.days) && Object.values(data.workoutV2.days).some(arr => Array.isArray(arr) && arr.length > 0);
    const hasWoTemplates = isPlainObject(data.workoutTemplates) && Object.keys(data.workoutTemplates).length > 0;
    const hasWoCatalog = isPlainObject(data.workoutCatalog) && Object.keys(data.workoutCatalog).length > 0;
    const hasWoSched = isPlainObject(data.workoutDaySchedules) && Object.keys(data.workoutDaySchedules).length > 0;
    const hasWoHist = (isPlainObject(data.workoutV2?.history) && Object.keys(data.workoutV2.history).length > 0)
      || (Array.isArray(data.workoutV2?.history) && data.workoutV2.history.length > 0)
      || (isPlainObject(data.workoutSessions) && Object.keys(data.workoutSessions).length > 0);
    return !(hasDays || hasMs || hasHabits || hasWoDays || hasWoTemplates || hasWoCatalog || hasWoSched || hasWoHist);
  }

  function hasLegacyArraySchema(raw) {
    if (!isPlainObject(raw)) return false;
    if (Array.isArray(raw.milestones) || Array.isArray(raw.goals) || Array.isArray(raw.tasks)) return true;
    if (raw.workoutV2 && Array.isArray(raw.workoutV2.history)) return true;
    if (isPlainObject(raw.days)) {
      for (const dk of Object.keys(raw.days)) {
        const d = raw.days[dk];
        if (d && (Array.isArray(d.goals) || Array.isArray(d.sessions))) return true;
      }
    }
    if (isPlainObject(raw.milestones)) {
      for (const mk of Object.keys(raw.milestones)) {
        const m = raw.milestones[mk];
        if (m && Array.isArray(m.steps)) return true;
      }
    }
    if (!raw.meta || Number(raw.meta.schemaVersion) < 2) return true;
    return false;
  }

  function sanitizeRootBranch(rawBranch) {
    const cleaned = String(rawBranch || '').trim().replace(/^\/+|\/+$/g, '');
    const obsoleteValues = ['', 'ngthien52', 'discipline_tracker', 'discipline_tracker/ngthien52'];
    if (obsoleteValues.includes(cleaned)) {
      return DEFAULT_ROOT_BRANCH;
    }
    return cleaned;
  }

  function normalizeAppData(raw) {
    const base = createEmptyAppData();
    if (!isPlainObject(raw)) return base;

    const fallbackTs = Number(raw.lastUpdated) || 0;

    if (isPlainObject(raw.settings)) {
      const rawUrl = String(raw.settings.firebaseUrl || raw.settings.databaseUrl || '').trim().replace(/\/+$/, '');
      const rawBranch = sanitizeRootBranch(raw.settings.rootBranch);
      base.settings = {
        resetHour: raw.settings.resetHour !== undefined ? Number(raw.settings.resetHour) : 5,
        firebaseUrl: rawUrl || DEFAULT_FIREBASE_URL,
        rootBranch: rawBranch,
        userKey: String(raw.settings.userKey || 'ngthien52').trim() || 'ngthien52',
        autoSync: true,
        updatedAt: Number(raw.settings.updatedAt) || fallbackTs
      };
    }

    if (isPlainObject(raw.days)) {
      Object.keys(raw.days).forEach(dateKey => {
        const rawDay = raw.days[dateKey];
        if (!isPlainObject(rawDay)) return;

        const goalsMap = {};
        const rawGoals = rawDay.goals;
        const goalList = Array.isArray(rawGoals) ? rawGoals : (isPlainObject(rawGoals) ? Object.values(rawGoals) : []);
        goalList.forEach(g => {
          const norm = normalizeTaskItem(g, dateKey, fallbackTs);
          if (norm) {
            const existing = goalsMap[norm.id];
            if (!existing || norm.updatedAt > existing.updatedAt || (norm.updatedAt === existing.updatedAt && norm.deleted)) {
              goalsMap[norm.id] = norm;
            }
          }
        });

        const sessionsMap = {};
        const rawSessions = rawDay.sessions;
        const sessList = Array.isArray(rawSessions) ? rawSessions : (isPlainObject(rawSessions) ? Object.values(rawSessions) : []);
        sessList.forEach(s => {
          const norm = normalizeSessionItem(s, fallbackTs);
          if (norm) {
            const existing = sessionsMap[norm.id];
            if (!existing || norm.updatedAt > existing.updatedAt) {
              sessionsMap[norm.id] = norm;
            }
          }
        });

        base.days[dateKey] = {
          goals: goalsMap,
          sessions: sessionsMap
        };
      });
    }

    // Hỗ trợ tương thích ngược nếu dữ liệu cũ lưu phẳng ở khóa `tasks`
    if (raw.tasks) {
      const flatTasks = Array.isArray(raw.tasks) ? raw.tasks : (isPlainObject(raw.tasks) ? Object.values(raw.tasks) : []);
      flatTasks.forEach(t => {
        if (!t || typeof t !== 'object') return;
        const dk = String(t.targetDate || t.date || new Date(Number(t.createdAt) || Date.now()).toISOString().slice(0, 10));
        if (!base.days[dk]) base.days[dk] = { goals: {}, sessions: {} };
        const norm = normalizeTaskItem(t, dk, fallbackTs);
        if (norm) {
          const existing = base.days[dk].goals[norm.id];
          if (!existing || norm.updatedAt > existing.updatedAt) {
            base.days[dk].goals[norm.id] = norm;
          }
        }
      });
    }

    const rawHabits = raw.habits;
    const habitList = Array.isArray(rawHabits) ? rawHabits : (isPlainObject(rawHabits) ? Object.values(rawHabits) : []);
    habitList.forEach(h => {
      const norm = normalizeHabitTemplate(h, fallbackTs);
      if (norm) {
        const existing = base.habits[norm.id];
        if (!existing || norm.updatedAt > existing.updatedAt || (norm.updatedAt === existing.updatedAt && norm.deleted)) {
          base.habits[norm.id] = norm;
        }
      }
    });

    const rawHabitLogs = raw.habitLogs;
    const logList = Array.isArray(rawHabitLogs) ? rawHabitLogs : (isPlainObject(rawHabitLogs) ? Object.values(rawHabitLogs) : []);
    logList.forEach(l => {
      const norm = normalizeHabitLogItem(l, fallbackTs);
      if (norm) {
        const existing = base.habitLogs[norm.id];
        if (!existing || norm.updatedAt >= existing.updatedAt) {
          base.habitLogs[norm.id] = norm;
        }
      }
    });

    const rawMilestones = raw.milestones || raw.goals;
    const msList = Array.isArray(rawMilestones) ? rawMilestones : (isPlainObject(rawMilestones) ? Object.values(rawMilestones) : []);
    msList.forEach(m => {
      const norm = normalizeMilestoneItem(m, fallbackTs);
      if (norm) {
        const existing = base.milestones[norm.id];
        if (!existing || norm.updatedAt > existing.updatedAt || (norm.updatedAt === existing.updatedAt && norm.deleted)) {
          base.milestones[norm.id] = norm;
        }
      }
    });

    const rawWo = raw.workoutV2 || raw.workouts;
    if (isPlainObject(rawWo)) {
      const rawWoDays = isPlainObject(rawWo.days) ? rawWo.days : {};
      ['1', '2', '3', '4', '5', '6', '0'].forEach(k => {
        base.workoutV2.days[k] = Array.isArray(rawWoDays[k]) ? rawWoDays[k] : [];
      });

      const rawHist = rawWo.history;
      const histList = Array.isArray(rawHist) ? rawHist : (isPlainObject(rawHist) ? Object.values(rawHist) : []);
      histList.forEach(h => {
        const norm = normalizeWorkoutHistoryItem(h, fallbackTs);
        if (norm) {
          const existing = base.workoutV2.history[norm.id];
          if (!existing || norm.updatedAt > existing.updatedAt || (norm.updatedAt === existing.updatedAt && norm.deleted)) {
            base.workoutV2.history[norm.id] = norm;
          }
        }
      });

      base.workoutV2.scheduleUpdatedAt = Number(rawWo.scheduleUpdatedAt) || fallbackTs;
    }

    // Đọc workoutTemplates (ưu tiên mới nhất, đồng thời tự động chuyển đổi từ workoutV2.days nếu chưa có)
    const rawTemplates = raw.workoutTemplates;
    const tplList = Array.isArray(rawTemplates) ? rawTemplates : (isPlainObject(rawTemplates) ? Object.values(rawTemplates) : []);
    tplList.forEach(tpl => {
      const norm = normalizeWorkoutTemplateItem(tpl, fallbackTs);
      if (norm) {
        const existing = base.workoutTemplates[norm.id];
        if (!existing || norm.updatedAt > existing.updatedAt || (norm.updatedAt === existing.updatedAt && norm.deleted)) {
          base.workoutTemplates[norm.id] = norm;
        }
      }
    });

    if (Object.keys(base.workoutTemplates).length === 0 && isPlainObject(base.workoutV2?.days)) {
      let ord = 1;
      ['1', '2', '3', '4', '5', '6', '0'].forEach(dowKey => {
        const groups = Array.isArray(base.workoutV2.days[dowKey]) ? base.workoutV2.days[dowKey] : [];
        groups.forEach(g => {
          (g.exercises || []).forEach(ex => {
            const norm = normalizeWorkoutTemplateItem({
              id: ex.id || generateId('wex'),
              dayOfWeek: Number(dowKey),
              muscleGroup: g.muscle || 'Chung',
              exerciseName: ex.name || '',
              sets: Array.isArray(ex.sets) && ex.sets.length > 0 ? ex.sets : undefined,
              order: ord++,
              createdAt: extractNumericTimestamp(ex.id, fallbackTs),
              updatedAt: Number(base.workoutV2.scheduleUpdatedAt) || fallbackTs
            }, fallbackTs);
            if (norm && norm.exerciseName) {
              base.workoutTemplates[norm.id] = norm;
            }
          });
        });
      });
    }

    // Đọc workoutSessions (gộp với workoutV2.history cũ để bảo toàn 100% lịch sử tập)
    const rawSessions = raw.workoutSessions;
    const sessList = Array.isArray(rawSessions) ? rawSessions : (isPlainObject(rawSessions) ? Object.values(rawSessions) : []);
    sessList.forEach(s => {
      const norm = normalizeWorkoutHistoryItem(s, fallbackTs);
      if (norm) {
        const existing = base.workoutSessions[norm.id];
        if (!existing || norm.updatedAt > existing.updatedAt || (norm.updatedAt === existing.updatedAt && norm.deleted)) {
          base.workoutSessions[norm.id] = norm;
        }
      }
    });
    Object.values(base.workoutV2.history || {}).forEach(h => {
      if (h && !base.workoutSessions[h.id]) {
        base.workoutSessions[h.id] = h;
      }
    });

    // Đọc workoutCatalog & workoutDaySchedules (tự động migrate từ workoutTemplates / workoutSessions cũ nếu chưa có)
    const rawCat = raw.workoutCatalog;
    const catList = Array.isArray(rawCat) ? rawCat : (isPlainObject(rawCat) ? Object.values(rawCat) : []);
    catList.forEach(c => {
      const norm = normalizeWorkoutCatalogItem(c, fallbackTs);
      if (norm && norm.name) {
        const existing = base.workoutCatalog[norm.id];
        if (!existing || norm.updatedAt > existing.updatedAt || (norm.updatedAt === existing.updatedAt && norm.deleted)) {
          base.workoutCatalog[norm.id] = norm;
        }
      }
    });

    const rawSched = raw.workoutDaySchedules;
    const schedList = Array.isArray(rawSched) ? rawSched : (isPlainObject(rawSched) ? Object.values(rawSched) : []);
    schedList.forEach(sc => {
      const norm = normalizeWorkoutDayScheduleItem(sc, fallbackTs);
      if (norm && norm.exerciseName) {
        const existing = base.workoutDaySchedules[norm.id];
        if (!existing || norm.updatedAt > existing.updatedAt || (norm.updatedAt === existing.updatedAt && norm.deleted)) {
          base.workoutDaySchedules[norm.id] = norm;
        }
      }
    });

    // Auto-migration từ workoutTemplates cũ nếu workoutCatalog / workoutDaySchedules đang trống
    if (Object.keys(base.workoutCatalog).length === 0) {
      const byKey = {};
      const ensureCat = (muscle, name, ts) => {
        const cleanName = String(name || '').trim();
        if (!cleanName) return null;
        const cleanMuscle = String(muscle || 'Ngực').trim() || 'Ngực';
        const key = `${cleanMuscle.toUpperCase()}|${cleanName.toLowerCase()}`;
        if (!byKey[key]) {
          const id = `wcat_mig_${Object.keys(byKey).length + 1}_${ts || 1}`;
          byKey[key] = normalizeWorkoutCatalogItem({
            id,
            muscleGroup: cleanMuscle,
            name: cleanName,
            defaultSets: 3,
            createdAt: ts,
            updatedAt: ts
          }, fallbackTs);
          base.workoutCatalog[id] = byKey[key];
        }
        return byKey[key];
      };

      Object.values(base.workoutTemplates).forEach(tpl => {
        if (!tpl || tpl.deleted) return;
        const cat = ensureCat(tpl.muscleGroup, tpl.exerciseName, tpl.createdAt || fallbackTs);
        if (cat && Object.keys(base.workoutDaySchedules).length === 0) {
          const schId = `wsch_mig_${tpl.id}`;
          base.workoutDaySchedules[schId] = normalizeWorkoutDayScheduleItem({
            id: schId,
            dayOfWeek: tpl.dayOfWeek,
            catalogExerciseId: cat.id,
            muscleGroup: cat.muscleGroup,
            exerciseName: cat.name,
            sets: tpl.sets,
            order: tpl.order,
            createdAt: tpl.createdAt,
            updatedAt: tpl.updatedAt
          }, fallbackTs);
        }
      });
    }

    if (isPlainObject(raw.meta)) {
      base.meta = {
        lastRolloverDate: String(raw.meta.lastRolloverDate || ''),
        lastModifiedBy: String(raw.meta.lastModifiedBy || DEVICE_ID),
        lastSyncedAt: Number(raw.meta.lastSyncedAt) || 0,
        schemaVersion: 2
      };
    }

    base.lastUpdated = fallbackTs;
    return base;
  }

  /* ==================== HÀNG ĐỢI NGOẠI TUYẾN (OFFLINE QUEUE) ==================== */

  function loadOfflineQueue() {
    try {
      const raw = localStorage.getItem(OFFLINE_QUEUE_KEY);
      if (!raw) return {};
      const parsed = JSON.parse(raw);
      return isPlainObject(parsed) ? parsed : {};
    } catch (e) {
      return {};
    }
  }

  function saveOfflineQueue(queue) {
    try {
      const keys = Object.keys(queue || {});
      if (keys.length === 0) {
        localStorage.removeItem(OFFLINE_QUEUE_KEY);
      } else {
        localStorage.setItem(OFFLINE_QUEUE_KEY, JSON.stringify(queue));
      }
    } catch (e) {}
  }

  function getQueuedIdsForPrefix(queue, pathPrefix) {
    const idSet = new Set();
    Object.keys(queue || {}).forEach(path => {
      if (path.startsWith(pathPrefix)) {
        const rest = path.slice(pathPrefix.length);
        const firstSeg = rest.split('/')[0];
        if (firstSeg) idSet.add(firstSeg);
      }
    });
    return idSet;
  }

  /* ==================== THUẬT TOÁN HỢP NHẤT TỪNG PHẦN TỬ (LWW + TOMBSTONE) ==================== */

  function mergeRecordMap(localMap, remoteMap, options) {
    const merged = {};
    const lMap = isPlainObject(localMap) ? localMap : {};
    const rMap = isPlainObject(remoteMap) ? remoteMap : {};
    const queuedIds = options.queuedIds || new Set();
    const remoteHasData = Boolean(options.remoteHasData);
    const remoteLastUpdated = Number(options.remoteLastUpdated) || 0;
    const isMilestone = Boolean(options.isMilestone);
    const pathPrefix = options.pathPrefix || '';
    const queue = options.queue || {};

    const allIds = new Set([...Object.keys(lMap), ...Object.keys(rMap)]);

    allIds.forEach(id => {
      const loc = lMap[id];
      const rem = rMap[id];

      if (rem && !loc) {
        merged[id] = rem;
        return;
      }

      if (loc && !rem) {
        const isQueued = queuedIds.has(id);
        const isNewerThanRemote = (Number(loc.updatedAt) || 0) > remoteLastUpdated;
        if (!remoteHasData || isQueued || isNewerThanRemote) {
          merged[id] = loc;
        }
        return;
      }

      const lTs = Number(loc.updatedAt) || 0;
      const rTs = Number(rem.updatedAt) || 0;
      let winner;

      if (rTs > lTs) {
        winner = { ...rem };
      } else if (lTs > rTs) {
        winner = { ...loc };
      } else {
        winner = (rem.deleted && !loc.deleted) ? { ...rem } : (loc.deleted && !rem.deleted ? { ...loc } : { ...rem });
      }

      if (isMilestone && !winner.deleted) {
        const stepPrefix = `${pathPrefix}${id}/steps/`;
        winner.steps = mergeRecordMap(loc.steps, rem.steps, {
          queuedIds: getQueuedIdsForPrefix(queue, stepPrefix),
          remoteHasData,
          remoteLastUpdated,
          isMilestone: false,
          pathPrefix: stepPrefix,
          queue
        });
      }

      merged[id] = winner;
    });

    return merged;
  }

  function mergeAppData(localData, remoteData, queue) {
    const loc = normalizeAppData(localData);
    const rem = normalizeAppData(remoteData);
    const remoteHasData = Boolean(remoteData && typeof remoteData === 'object' && Object.keys(remoteData).length > 0);
    const remoteLastUpdated = Number(rem.lastUpdated) || 0;

    const merged = createEmptyAppData();

    const locSetTs = Number(loc.settings.updatedAt) || 0;
    const remSetTs = Number(rem.settings.updatedAt) || 0;
    merged.settings = {
      resetHour: remSetTs >= locSetTs ? rem.settings.resetHour : loc.settings.resetHour,
      firebaseUrl: loc.settings.firebaseUrl || rem.settings.firebaseUrl || DEFAULT_FIREBASE_URL,
      rootBranch: sanitizeRootBranch(loc.settings.rootBranch || rem.settings.rootBranch),
      userKey: loc.settings.userKey || rem.settings.userKey || 'ngthien52',
      autoSync: true,
      updatedAt: Math.max(locSetTs, remSetTs)
    };

    const allDayKeys = new Set([...Object.keys(loc.days), ...Object.keys(rem.days)]);
    allDayKeys.forEach(dateKey => {
      const lDay = loc.days[dateKey] || { goals: {}, sessions: {} };
      const rDay = rem.days[dateKey] || { goals: {}, sessions: {} };
      const goalPrefix = `days/${dateKey}/goals/`;
      const sessPrefix = `days/${dateKey}/sessions/`;

      merged.days[dateKey] = {
        goals: mergeRecordMap(lDay.goals, rDay.goals, {
          queuedIds: getQueuedIdsForPrefix(queue, goalPrefix),
          remoteHasData,
          remoteLastUpdated,
          pathPrefix: goalPrefix,
          queue
        }),
        sessions: mergeRecordMap(lDay.sessions, rDay.sessions, {
          queuedIds: getQueuedIdsForPrefix(queue, sessPrefix),
          remoteHasData,
          remoteLastUpdated,
          pathPrefix: sessPrefix,
          queue
        })
      };
    });

    merged.habits = mergeRecordMap(loc.habits, rem.habits, {
      queuedIds: getQueuedIdsForPrefix(queue, 'habits/'),
      remoteHasData,
      remoteLastUpdated,
      pathPrefix: 'habits/',
      queue
    });

    merged.habitLogs = mergeRecordMap(loc.habitLogs, rem.habitLogs, {
      queuedIds: getQueuedIdsForPrefix(queue, 'habitLogs/'),
      remoteHasData,
      remoteLastUpdated,
      pathPrefix: 'habitLogs/',
      queue
    });

    merged.milestones = mergeRecordMap(loc.milestones, rem.milestones, {
      queuedIds: getQueuedIdsForPrefix(queue, 'milestones/'),
      remoteHasData,
      remoteLastUpdated,
      isMilestone: true,
      pathPrefix: 'milestones/',
      queue
    });

    merged.workoutCatalog = mergeRecordMap(loc.workoutCatalog, rem.workoutCatalog, {
      queuedIds: getQueuedIdsForPrefix(queue, 'workoutCatalog/'),
      remoteHasData,
      remoteLastUpdated,
      pathPrefix: 'workoutCatalog/',
      queue
    });

    merged.workoutDaySchedules = mergeRecordMap(loc.workoutDaySchedules, rem.workoutDaySchedules, {
      queuedIds: getQueuedIdsForPrefix(queue, 'workoutDaySchedules/'),
      remoteHasData,
      remoteLastUpdated,
      pathPrefix: 'workoutDaySchedules/',
      queue
    });

    merged.workoutTemplates = mergeRecordMap(loc.workoutTemplates, rem.workoutTemplates, {
      queuedIds: getQueuedIdsForPrefix(queue, 'workoutTemplates/'),
      remoteHasData,
      remoteLastUpdated,
      pathPrefix: 'workoutTemplates/',
      queue
    });

    merged.workoutSessions = mergeRecordMap(loc.workoutSessions, rem.workoutSessions, {
      queuedIds: getQueuedIdsForPrefix(queue, 'workoutSessions/'),
      remoteHasData,
      remoteLastUpdated,
      pathPrefix: 'workoutSessions/',
      queue
    });

    const locWoTs = Number(loc.workoutV2.scheduleUpdatedAt) || 0;
    const remWoTs = Number(rem.workoutV2.scheduleUpdatedAt) || 0;
    const hasQueuedWoDays = Object.keys(queue || {}).some(k => k.startsWith('workoutV2/days'));
    const useLocalSchedule = (!remoteHasData) || (hasQueuedWoDays && locWoTs >= remWoTs) || (locWoTs > remWoTs);

    merged.workoutV2 = {
      days: useLocalSchedule ? loc.workoutV2.days : rem.workoutV2.days,
      scheduleUpdatedAt: Math.max(locWoTs, remWoTs),
      history: mergeRecordMap(loc.workoutV2.history, rem.workoutV2.history, {
        queuedIds: getQueuedIdsForPrefix(queue, 'workoutV2/history/'),
        remoteHasData,
        remoteLastUpdated,
        pathPrefix: 'workoutV2/history/',
        queue
      })
    };

    const locRollover = loc.meta.lastRolloverDate || '';
    const remRollover = rem.meta.lastRolloverDate || '';
    merged.meta = {
      lastRolloverDate: remRollover >= locRollover ? remRollover : locRollover,
      lastModifiedBy: rem.lastUpdated >= loc.lastUpdated ? (rem.meta.lastModifiedBy || DEVICE_ID) : (loc.meta.lastModifiedBy || DEVICE_ID),
      lastSyncedAt: Date.now(),
      schemaVersion: 2
    };

    merged.lastUpdated = Math.max(Number(loc.lastUpdated) || 0, remoteLastUpdated);
    return merged;
  }

  /* ==================== DỌN DẸP TOMBSTONE QUÁ 30 NGÀY ==================== */

  function purgeOldTombstones(data) {
    const cutoff = Date.now() - THIRTY_DAYS_MS;
    const deletePaths = {};

    Object.keys(data.days || {}).forEach(dateKey => {
      const day = data.days[dateKey];
      if (!day) return;

      Object.keys(day.goals || {}).forEach(id => {
        const item = day.goals[id];
        if (item && item.deleted && (Number(item.deletedAt) || Number(item.updatedAt) || 0) < cutoff) {
          delete day.goals[id];
          deletePaths[`days/${dateKey}/goals/${id}`] = null;
        }
      });

      Object.keys(day.sessions || {}).forEach(id => {
        const item = day.sessions[id];
        if (item && item.deleted && (Number(item.deletedAt) || Number(item.updatedAt) || 0) < cutoff) {
          delete day.sessions[id];
          deletePaths[`days/${dateKey}/sessions/${id}`] = null;
        }
      });
    });

    Object.keys(data.habits || {}).forEach(id => {
      const h = data.habits[id];
      if (h && h.deleted && (Number(h.deletedAt) || Number(h.updatedAt) || 0) < cutoff) {
        delete data.habits[id];
        deletePaths[`habits/${id}`] = null;
      }
    });

    Object.keys(data.milestones || {}).forEach(id => {
      const ms = data.milestones[id];
      if (!ms) return;
      if (ms.deleted && (Number(ms.deletedAt) || Number(ms.updatedAt) || 0) < cutoff) {
        delete data.milestones[id];
        deletePaths[`milestones/${id}`] = null;
        return;
      }
      Object.keys(ms.steps || {}).forEach(stId => {
        const st = ms.steps[stId];
        if (st && st.deleted && (Number(st.deletedAt) || Number(st.updatedAt) || 0) < cutoff) {
          delete ms.steps[stId];
          deletePaths[`milestones/${id}/steps/${stId}`] = null;
        }
      });
    });

    Object.keys(data.workoutCatalog || {}).forEach(id => {
      const c = data.workoutCatalog[id];
      if (c && c.deleted && (Number(c.deletedAt) || Number(c.updatedAt) || 0) < cutoff) {
        delete data.workoutCatalog[id];
        deletePaths[`workoutCatalog/${id}`] = null;
      }
    });

    Object.keys(data.workoutDaySchedules || {}).forEach(id => {
      const sc = data.workoutDaySchedules[id];
      if (sc && sc.deleted && (Number(sc.deletedAt) || Number(sc.updatedAt) || 0) < cutoff) {
        delete data.workoutDaySchedules[id];
        deletePaths[`workoutDaySchedules/${id}`] = null;
      }
    });

    Object.keys(data.workoutTemplates || {}).forEach(id => {
      const t = data.workoutTemplates[id];
      if (t && t.deleted && (Number(t.deletedAt) || Number(t.updatedAt) || 0) < cutoff) {
        delete data.workoutTemplates[id];
        deletePaths[`workoutTemplates/${id}`] = null;
      }
    });

    Object.keys(data.workoutSessions || {}).forEach(id => {
      const s = data.workoutSessions[id];
      if (s && s.deleted && (Number(s.deletedAt) || Number(s.updatedAt) || 0) < cutoff) {
        delete data.workoutSessions[id];
        deletePaths[`workoutSessions/${id}`] = null;
      }
    });

    Object.keys(data.workoutV2?.history || {}).forEach(id => {
      const h = data.workoutV2.history[id];
      if (h && h.deleted && (Number(h.deletedAt) || Number(h.updatedAt) || 0) < cutoff) {
        delete data.workoutV2.history[id];
        deletePaths[`workoutV2/history/${id}`] = null;
      }
    });

    return deletePaths;
  }

  /* ==================== TRẠNG THÁI & ĐIỀU PHỐI ĐỒNG BỘ HAI CHIỀU ==================== */

  const SyncEngine = {
    DEVICE_ID,
    DEFAULT_FIREBASE_URL,
    DEFAULT_ROOT_BRANCH,
    STORAGE_KEY,
    OFFLINE_QUEUE_KEY,
    initialSyncCompleted: false,
    isSyncing: false,
    pushTimer: null,
    lastUpdatedStream: null,
    lastSuccessAt: 0,
    status: 'local', // 'synced' | 'syncing' | 'offline' | 'local'
    onStatusChange: null,
    onDataUpdated: null,
    getAppData: null,
    setAppData: null,

    generateId,
    normalizeId,
    createEmptyAppData,
    normalizeAppData,
    mergeAppData,

    configure(callbacks) {
      this.getAppData = callbacks.getAppData;
      this.setAppData = callbacks.setAppData;
      this.onStatusChange = callbacks.onStatusChange || null;
      this.onDataUpdated = callbacks.onDataUpdated || null;
    },

    setStatus(status, detail) {
      this.status = status;
      if (status === 'synced') {
        this.lastSuccessAt = Date.now();
      }
      if (typeof this.onStatusChange === 'function') {
        this.onStatusChange(status, detail, this.lastSuccessAt);
      }
    },

    getFirebaseEndpoint(subPath) {
      const data = this.getAppData ? this.getAppData() : null;
      const url = (data?.settings?.firebaseUrl || '').trim().replace(/\/+$/, '');
      const branch = (data?.settings?.rootBranch || DEFAULT_ROOT_BRANCH).trim().replace(/^\/+|\/+$/g, '');
      if (!url || !branch) return null;
      const branchPath = branch.split('/').map(seg => encodeURIComponent(seg)).join('/');
      const suffix = subPath ? `/${subPath.split('/').map(seg => encodeURIComponent(seg)).join('/')}` : '';
      return `${url}/${branchPath}${suffix}.json`;
    },

    getLegacyFallbackEndpoints() {
      const data = this.getAppData ? this.getAppData() : null;
      const url = (data?.settings?.firebaseUrl || '').trim().replace(/\/+$/, '');
      const branch = (data?.settings?.rootBranch || DEFAULT_ROOT_BRANCH).trim().replace(/^\/+|\/+$/g, '');
      const key = (data?.settings?.userKey || 'ngthien52').trim() || 'ngthien52';
      if (!url) return [];
      const branchPath = branch.split('/').map(seg => encodeURIComponent(seg)).join('/');
      return [
        `${url}/${branchPath}/${encodeURIComponent(key)}.json`,
        `${url}/discipline_tracker/${encodeURIComponent(key)}.json`
      ];
    },

    hasFirebaseConfig() {
      return Boolean(this.getFirebaseEndpoint());
    },

    saveLocalOnly(data, touchTimestamp) {
      const target = data || (this.getAppData ? this.getAppData() : null);
      if (!target) return;
      if (touchTimestamp) {
        target.lastUpdated = Date.now();
      }
      localStorage.setItem(STORAGE_KEY, JSON.stringify(target));
    },

    loadLocalData() {
      try {
        const raw = localStorage.getItem(STORAGE_KEY);
        if (!raw) return createEmptyAppData();
        return normalizeAppData(JSON.parse(raw));
      } catch (e) {
        return createEmptyAppData();
      }
    },

    enqueuePaths(pathMap) {
      const queue = loadOfflineQueue();
      Object.assign(queue, pathMap);
      saveOfflineQueue(queue);
    },

    formatHttpError(status) {
      if (status === 401 || status === 403) {
        return `Lỗi quyền truy cập Firebase (HTTP ${status} - Kiểm tra Rules)`;
      }
      if (status === 404) {
        return `Không tìm thấy đường dẫn nhánh Firebase (HTTP 404)`;
      }
      return `Lỗi kết nối Firebase (HTTP ${status})`;
    },

    async sendPatchToFirebase(pathMap) {
      const endpoint = this.getFirebaseEndpoint();
      if (!endpoint) {
        this.setStatus('local');
        return false;
      }

      if (typeof navigator !== 'undefined' && navigator.onLine === false) {
        this.enqueuePaths(pathMap);
        this.setStatus('offline', 'Thiết bị đang mất kết nối Internet');
        return false;
      }

      this.isSyncing = true;
      this.setStatus('syncing');
      try {
        const res = await fetch(endpoint, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(pathMap)
        });
        if (!res.ok) {
          const msg = this.formatHttpError(res.status);
          console.error('[LockInSync] PATCH error:', res.status, endpoint);
          this.enqueuePaths(pathMap);
          this.setStatus('error', msg);
          return false;
        }
        this.setStatus('synced');
        return true;
      } catch (e) {
        console.error('[LockInSync] PATCH network error:', e, endpoint);
        this.enqueuePaths(pathMap);
        const isOffline = typeof navigator !== 'undefined' && navigator.onLine === false;
        this.setStatus(isOffline ? 'offline' : 'error', isOffline ? 'Thiết bị đang mất kết nối Internet' : `Lỗi mạng: ${e.message}`);
        return false;
      } finally {
        this.isSyncing = false;
      }
    },

    async pushFullSnapshot(data) {
      if (this.pushTimer) {
        clearTimeout(this.pushTimer);
        this.pushTimer = null;
      }

      const target = normalizeAppData(data || (this.getAppData ? this.getAppData() : createEmptyAppData()));
      const now = Date.now();
      target.lastUpdated = now;
      target.meta.lastModifiedBy = DEVICE_ID;
      target.meta.lastSyncedAt = now;
      target.meta.schemaVersion = 2;

      if (this.setAppData) this.setAppData(target);
      this.saveLocalOnly(target, false);

      const endpoint = this.getFirebaseEndpoint();
      if (!endpoint) {
        this.setStatus('local');
        return false;
      }

      this.isSyncing = true;
      this.setStatus('syncing');
      try {
        const res = await fetch(endpoint, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(target)
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        saveOfflineQueue({});
        this.setStatus('synced');
        return true;
      } catch (e) {
        console.error('[LockInSync] pullAndMerge error:', e, endpoint);
        const isOffline = typeof navigator !== 'undefined' && navigator.onLine === false;
        this.setStatus(isOffline ? 'offline' : 'error', isOffline ? 'Thiết bị đang mất kết nối Internet' : `Lỗi kết nối Firebase: ${e.message}`);
        return false;
      } finally {
        this.isSyncing = false;
      }
    },

    /* ==================== DEBOUNCED AUTO-PUSH (700ms) ==================== */
    patchChanges(pathMap, options = {}) {
      const immediate = Boolean(options.immediate);
      const data = this.getAppData ? this.getAppData() : null;
      const now = Date.now();

      if (data) {
        data.lastUpdated = now;
        if (!data.meta) data.meta = { lastRolloverDate: '', lastModifiedBy: DEVICE_ID, lastSyncedAt: 0, schemaVersion: 2 };
        data.meta.lastModifiedBy = DEVICE_ID;
        data.meta.lastSyncedAt = now;
        data.meta.schemaVersion = 2;
        this.saveLocalOnly(data, false);
      }

      const payload = {
        ...pathMap,
        'meta/lastModifiedBy': DEVICE_ID,
        'meta/lastSyncedAt': now,
        'meta/schemaVersion': 2,
        lastUpdated: now
      };

      this.enqueuePaths(payload);

      if (!this.hasFirebaseConfig()) {
        this.setStatus('local');
        return Promise.resolve(false);
      }

      this.setStatus('syncing');

      // Nếu chưa hoàn tất lần kéo đầu tiên, giữ trong hàng đợi và đợi pullAndMerge xử lý
      if (!this.initialSyncCompleted) {
        return Promise.resolve(false);
      }

      if (immediate) {
        if (this.pushTimer) {
          clearTimeout(this.pushTimer);
          this.pushTimer = null;
        }
        return this.flushOfflineQueue();
      }

      if (this.pushTimer) {
        clearTimeout(this.pushTimer);
      }

      return new Promise(resolve => {
        this.pushTimer = setTimeout(async () => {
          this.pushTimer = null;
          const ok = await this.flushOfflineQueue();
          resolve(ok);
        }, DEBOUNCE_PUSH_MS);
      });
    },

    async flushOfflineQueue() {
      const pending = loadOfflineQueue();
      if (Object.keys(pending).length === 0) {
        if (this.hasFirebaseConfig()) this.setStatus('synced');
        return true;
      }
      if (!this.hasFirebaseConfig()) return false;
      const ok = await this.sendPatchToFirebase(pending);
      if (ok) {
        saveOfflineQueue({});
      }
      return ok;
    },

    async pullAndMerge(options = {}) {
      const silent = Boolean(options.silent);
      const isInitial = Boolean(options.isInitial);
      const forceRemote = Boolean(options.forceRemote);

      if (this.isSyncing && !isInitial && !forceRemote) return false;

      const endpoint = this.getFirebaseEndpoint();
      if (!endpoint) {
        this.initialSyncCompleted = true;
        this.setStatus('local');
        return false;
      }

      if (typeof navigator !== 'undefined' && navigator.onLine === false) {
        this.setStatus('offline', 'Thiết bị đang mất kết nối Internet');
        return false;
      }

      this.isSyncing = true;
      this.setStatus('syncing');

      try {
        const res = await fetch(`${endpoint}?t=${Date.now()}`, { cache: 'no-store' });
        if (!res.ok) {
          const msg = this.formatHttpError(res.status);
          console.error('[LockInSync] GET error:', res.status, endpoint);
          this.setStatus('error', msg);
          return false;
        }
        let remoteRaw = await res.json();

        // Nếu cấp nhánh gốc chỉ chứa sub-node userKey (hoặc nhánh cũ), tự động đọc từ đó để migrate không mất dữ liệu
        let loadedFromFallback = false;
        const hasCoreDataAtRoot = remoteRaw && typeof remoteRaw === 'object' && (
          remoteRaw.days || remoteRaw.milestones || remoteRaw.workoutV2 || remoteRaw.workoutCatalog || remoteRaw.workoutDaySchedules || remoteRaw.workoutTemplates || remoteRaw.workoutSessions || remoteRaw.habits || remoteRaw.tasks || remoteRaw.goals
        );
        if (!hasCoreDataAtRoot) {
          const localUserKey = (this.getAppData?.()?.settings?.userKey || 'ngthien52').trim();
          if (remoteRaw && typeof remoteRaw === 'object' && remoteRaw[localUserKey] && typeof remoteRaw[localUserKey] === 'object') {
            remoteRaw = remoteRaw[localUserKey];
            loadedFromFallback = true;
          } else {
            for (const fallbackUrl of this.getLegacyFallbackEndpoints()) {
              try {
                const fbRes = await fetch(`${fallbackUrl}?t=${Date.now()}`, { cache: 'no-store' });
                if (!fbRes.ok) continue;
                const fbData = await fbRes.json();
                if (fbData && typeof fbData === 'object' && (fbData.days || fbData.milestones || fbData.workoutV2 || fbData.habits || fbData.tasks || fbData.goals)) {
                  remoteRaw = fbData;
                  loadedFromFallback = true;
                  break;
                }
              } catch (err) {}
            }
          }
        }

        const localData = this.getAppData ? this.getAppData() : this.loadLocalData();
        const queue = forceRemote ? {} : loadOfflineQueue();

        let merged;
        let needsSchemaUpgradePush = false;

        if (remoteRaw && typeof remoteRaw === 'object' && Object.keys(remoteRaw).length > 0) {
          if (forceRemote) {
            merged = normalizeAppData(remoteRaw);
            merged.settings.firebaseUrl = localData.settings.firebaseUrl || merged.settings.firebaseUrl;
            merged.settings.rootBranch = sanitizeRootBranch(localData.settings.rootBranch || merged.settings.rootBranch);
            merged.settings.userKey = localData.settings.userKey || merged.settings.userKey;
            saveOfflineQueue({});
            if (loadedFromFallback) needsSchemaUpgradePush = true;
          } else if (isAppDataEmpty(localData)) {
            // Chống ghi đè rỗng: local trống thì nạp toàn bộ từ Firebase về
            needsSchemaUpgradePush = loadedFromFallback || hasLegacyArraySchema(remoteRaw);
            merged = normalizeAppData(remoteRaw);
            merged.settings.firebaseUrl = localData.settings.firebaseUrl || merged.settings.firebaseUrl;
            merged.settings.rootBranch = sanitizeRootBranch(localData.settings.rootBranch || merged.settings.rootBranch);
          } else {
            needsSchemaUpgradePush = loadedFromFallback || hasLegacyArraySchema(remoteRaw);
            merged = mergeAppData(localData, remoteRaw, queue);
          }
        } else {
          merged = normalizeAppData(localData);
          if (!isAppDataEmpty(merged) && (!silent || forceRemote)) {
            needsSchemaUpgradePush = true;
          }
        }

        const purgePaths = purgeOldTombstones(merged);

        if (this.setAppData) this.setAppData(merged);
        this.saveLocalOnly(merged, false);
        this.initialSyncCompleted = true;
        this.isSyncing = false;

        if (needsSchemaUpgradePush) {
          const now = Date.now();
          merged.lastUpdated = Math.max(now, merged.lastUpdated || 0);
          merged.meta.lastModifiedBy = DEVICE_ID;
          merged.meta.lastSyncedAt = now;
          merged.meta.schemaVersion = 2;
          this.saveLocalOnly(merged, false);
          // Dùng PATCH từng nhánh chuẩn để migrate an toàn mà không ghi đè/xóa mất các khóa khác
          const migratePayload = {
            days: merged.days,
            milestones: merged.milestones,
            habits: merged.habits,
            habitLogs: merged.habitLogs,
            workoutCatalog: merged.workoutCatalog,
            workoutDaySchedules: merged.workoutDaySchedules,
            workoutTemplates: merged.workoutTemplates,
            workoutSessions: merged.workoutSessions,
            workoutV2: merged.workoutV2,
            settings: merged.settings,
            meta: merged.meta,
            lastUpdated: merged.lastUpdated
          };
          const ok = await this.sendPatchToFirebase(migratePayload);
          if (ok) saveOfflineQueue({});
        } else {
          const pending = { ...queue, ...purgePaths };
          if (Object.keys(pending).length > 0) {
            const now = Date.now();
            pending['meta/lastModifiedBy'] = DEVICE_ID;
            pending['meta/lastSyncedAt'] = now;
            pending['meta/schemaVersion'] = 2;
            pending.lastUpdated = Math.max(now, merged.lastUpdated || 0);
            merged.lastUpdated = pending.lastUpdated;
            this.saveLocalOnly(merged, false);
            const ok = await this.sendPatchToFirebase(pending);
            if (ok) saveOfflineQueue({});
          } else {
            this.setStatus('synced');
          }
        }

        if (typeof this.onDataUpdated === 'function') {
          this.onDataUpdated(merged, { isInitial, silent, forceRemote });
        }
        return true;
      } catch (e) {
        console.error('[LockInSync] pullAndMerge error:', e, endpoint);
        const isOffline = typeof navigator !== 'undefined' && navigator.onLine === false;
        this.setStatus(isOffline ? 'offline' : 'error', isOffline ? 'Thiết bị đang mất kết nối Internet' : `Lỗi kết nối Firebase: ${e.message}`);
        return false;
      } finally {
        this.isSyncing = false;
      }
    },

    /* ==================== KHÓA AN TOÀN DỜI VIỆC SANG NGÀY MỚI ==================== */
    async runSafeAutoRollover(todayKey) {
      const data = this.getAppData ? this.getAppData() : null;
      if (!data) return 0;

      if (this.hasFirebaseConfig() && !this.initialSyncCompleted) {
        return 0;
      }

      if (!data.meta) {
        data.meta = { lastRolloverDate: '', lastModifiedBy: DEVICE_ID, lastSyncedAt: 0, schemaVersion: 2 };
      }

      if (data.meta.lastRolloverDate === todayKey) {
        return 0;
      }

      const now = Date.now();
      const patchPaths = {};
      let movedCount = 0;

      if (!data.days) data.days = {};
      if (!data.days[todayKey]) {
        data.days[todayKey] = { goals: {}, sessions: {} };
      }
      const todayGoals = data.days[todayKey].goals;

      const existingTodayTexts = new Set(
        Object.values(todayGoals)
          .filter(g => g && !g.deleted)
          .map(g => g.text.trim().toLowerCase())
      );

      Object.keys(data.days).sort().forEach(k => {
        if (k < todayKey) {
          const oldDay = data.days[k];
          if (!oldDay || !isPlainObject(oldDay.goals)) return;

          Object.keys(oldDay.goals).forEach(gId => {
            const g = oldDay.goals[gId];
            if (!g || g.deleted || g.done) return;

            g.deleted = true;
            g.deletedAt = now;
            g.updatedAt = now;
            patchPaths[`days/${k}/goals/${g.id}`] = g;

            const normalizedText = (g.text || '').trim().toLowerCase();
            if (normalizedText && !existingTodayTexts.has(normalizedText)) {
              const newId = generateId('task');
              const newTask = {
                id: newId,
                text: g.text,
                done: false,
                targetDate: todayKey,
                createdAt: g.createdAt || now,
                updatedAt: now,
                deleted: false
              };
              todayGoals[newId] = newTask;
              patchPaths[`days/${todayKey}/goals/${newId}`] = newTask;
              existingTodayTexts.add(normalizedText);
              movedCount++;
            }
          });
        }
      });

      data.meta.lastRolloverDate = todayKey;
      patchPaths['meta/lastRolloverDate'] = todayKey;

      await this.patchChanges(patchPaths, { immediate: true });
      return movedCount;
    },

    /* ==================== LẮNG NGHE THAY ĐỔI TỪ ĐÁM MÂY (SSE) ==================== */
    watchRemoteTimestamp() {
      if (this.lastUpdatedStream) {
        try { this.lastUpdatedStream.close(); } catch (e) {}
        this.lastUpdatedStream = null;
      }

      const tsEndpoint = this.getFirebaseEndpoint('lastUpdated');
      if (!tsEndpoint || typeof EventSource === 'undefined') return;

      try {
        this.lastUpdatedStream = new EventSource(tsEndpoint);
        this.lastUpdatedStream.addEventListener('put', (e) => {
          try {
            const payload = JSON.parse(e.data);
            const remoteTs = Number(payload?.data) || 0;
            const localData = this.getAppData ? this.getAppData() : null;
            const localTs = Number(localData?.lastUpdated) || 0;
            if (remoteTs > localTs + 200) {
              this.pullAndMerge({ silent: true });
            }
          } catch (err) {}
        });
      } catch (e) {}
    }
  };

  global.LockInSync = SyncEngine;
})(window);
