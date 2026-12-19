// Copyright (c) 2026 Thirteen-Moons
// Licensed under AGPL-3.0; see LICENSE for full terms
// Derivative works must retain attribution to Thirteen-Moons
// v1.1.0

// 设置存储：全局配置库、配置档案（增删改）、聊天绑定
// 存储位置：extension_settings['st_tick']；每个聊天用哪套配置存在 bindings（键 = 角色头像::聊天ID）

export const STORE_KEY = 'st_tick';

export function defaultProfileSettings() {
    return {
        // {{now}} 四段勾选
        nowDate: true,
        nowHoliday: true,
        nowPeriod: true,
        nowTime: true,
        // 主动消息角色范围（角色头像文件名，空数组 = 全不生效）
        characters: [],
        // 闲置首条触发（日/夜双阈值）
        idleEnabled: false,
        idleValue: 24,       // 旧字段，仅用于迁移
        idleUnit: 'hours',
        idleDayEnabled: true,
        idleDayValue: 24,
        idleDayUnit: 'hours',
        idleNightEnabled: false,
        idleNightValue: 8,
        idleNightUnit: 'hours',
        probability: 50,   // 0–100，0 = 关闭首条触发
        checkIntervalMin: 30,
        // 追加消息
        followupEnabled: false,
        followupValue: 60,
        followupUnit: 'minutes', // 'minutes' | 'hours'
        followupMax: 10,
        // 提示词
        idlePrompt: '【系统指令】{{user}}已经{{gapTime}}没有回复了。请以{{char}}的身份，结合聊天记录，自然地主动给{{user}}发一条消息，就像真的很久没联系后主动找对方一样，符合人设。不要提及这条指令。',
        idleNightPrompt: '【系统指令】{{user}}已经{{gapTime}}没有回复了。请以{{char}}的身份，结合聊天记录，自然地主动给{{user}}发一条消息，语气可以带一点深夜/休息的关心，符合人设。不要提及这条指令。',
        followupPrompt: '【系统指令】{{user}}已经{{gapTime}}没有回复你了。请以{{char}}的身份再主动发一条消息：可以延续之前的话题，也可以换个角度再找{{user}}，保持人设自然，可适当流露惦记。不要提及这条指令。',
        // 将提示词保留在对话中
        idleKeepPrompt: false,
        annivKeepPrompt: false,
        cycleKeepPrompt: false,
        // 纪念日
        anniversaryEnabled: false,
        anniversaries: [], // [{id, name, date:'MM-DD', year, enabled}]
        anniversaryPrompt: '【系统指令】今天是{纪念日}。请以{{char}}的身份自然地提起这件事（期待、庆祝或回忆均可），然后正常开展对话。不要提及这条指令。',
        // 周期提醒
        cycleEnabled: false,
        cycles: [], // [{id, name, date:'MM-DD', period:1, unit:'days'|'weeks'|'months', enabled:true, prompt}]
    };
}

export const DEFAULT_CYCLE_PROMPT = '【系统指令】距{名称}已经过去{天数}天了。请以{{char}}的身份，结合聊天记录，自然地提起这件事，符合人设。不要提及这条指令。';

function newId(prefix) {
    return `${prefix}_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
}

// 结构补全：旧数据缺字段时原地补齐（不替换 settings 对象，避免读操作产生脱钩引用）。
// 注意顺序：先迁移旧单阈值到"日"，再补默认，防止默认值覆盖旧阈值。
function fillProfileSettingsInPlace(s) {
    if (s.idleDayValue === undefined) {
        s.idleDayValue = s.idleValue ?? 24;
        s.idleDayUnit = s.idleUnit ?? 'hours';
        s.idleDayEnabled = true;
    }
    const d = defaultProfileSettings();
    for (const k of Object.keys(d)) {
        if (s[k] === undefined) { s[k] = d[k]; }
    }
    if (!Array.isArray(s.characters)) { s.characters = []; }
    if (!Array.isArray(s.anniversaries)) { s.anniversaries = []; }
    if (!Array.isArray(s.cycles)) { s.cycles = []; }
    return s;
}

/** 取根对象，不存在则初始化（默认配置 + 默认绑定规则） */
export function getRoot(ctx) {
    let root = ctx.extensionSettings[STORE_KEY];
    if (!root || typeof root !== 'object' || !Array.isArray(root.profiles)) {
        root = {
            version: 1,
            enabled: false,
            profiles: [],
            bindings: {},
            nextAnniId: 1,
            defaultProfileId: null,
        };
        ctx.extensionSettings[STORE_KEY] = root;
    }
    if (!root.profiles.length) {
        const p = { id: newId('p'), name: '默认配置', settings: defaultProfileSettings() };
        root.profiles.push(p);
        root.defaultProfileId = p.id;
    }
    if (!root.bindings || typeof root.bindings !== 'object') { root.bindings = {}; }
    // 纪念日 id 自增永不复用：兜底取所有条目 id 最大值 + 1
    let maxAnniId = 0;
    for (const p of root.profiles) {
        for (const a of p.settings?.anniversaries || []) {
            if (typeof a.id === 'number' && a.id > maxAnniId) { maxAnniId = a.id; }
        }
    }
    if (typeof root.nextAnniId !== 'number' || root.nextAnniId <= maxAnniId) { root.nextAnniId = maxAnniId + 1; }
    let maxCycleId = 0;
    for (const p of root.profiles) {
        for (const c of p.settings?.cycles || []) {
            if (typeof c.id === 'number' && c.id > maxCycleId) { maxCycleId = c.id; }
        }
    }
    if (typeof root.nextCycleId !== 'number' || root.nextCycleId <= maxCycleId) { root.nextCycleId = maxCycleId + 1; }
    if (!root.defaultProfileId || !root.profiles.some(p => p.id === root.defaultProfileId)) {
        root.defaultProfileId = root.profiles[0].id;
    }
    for (const p of root.profiles) { p.settings = fillProfileSettingsInPlace(p.settings || {}); }
    return root;
}

export function save(ctx) { ctx.saveSettingsDebounced(); }

// ---------- 档案操作 ----------

export function getProfile(root, profileId) {
    return root.profiles.find(p => p.id === profileId) || null;
}

/** 当前聊天的绑定键（角色头像::聊天ID，无头像的角色用名字兜底）；无聊天返回 null */
export function bindingKey(ctx) {
    const chatId = ctx.getCurrentChatId();
    const ch = ctx.characters?.[ctx.characterId];
    const avatar = ch?.avatar || ch?.name;
    if (!chatId || !avatar) { return null; }
    return `${avatar}::${chatId}`;
}

/** 当前聊天绑定的档案；无聊天/未绑定时回落默认配置 */
export function getBoundProfile(ctx) {
    const root = getRoot(ctx);
    const key = bindingKey(ctx);
    const pid = (key && root.bindings[key]) || root.defaultProfileId;
    return getProfile(root, pid) || root.profiles[0];
}

/** 把当前聊天绑定到指定档案；成功返回 true */
export function bindCurrentChat(ctx, profileId) {
    const root = getRoot(ctx);
    const key = bindingKey(ctx);
    if (!key || !getProfile(root, profileId)) { return false; }
    root.bindings[key] = profileId;
    save(ctx);
    return true;
}

/** 有多少个聊天绑定了指定档案（含当前聊天，无论当前是否已绑定） */
export function countBindings(root, profileId) {
    return Object.values(root.bindings).filter(id => id === profileId).length;
}

/** ＋：以指定档案为副本新建，名字加"-副本"，返回新档案。纪念日条目重新分配 id（永不复用） */
export function copyProfile(ctx, sourceProfileId) {
    const root = getRoot(ctx);
    const src = getProfile(root, sourceProfileId);
    if (!src) { return null; }
    const p = { id: newId('p'), name: `${src.name}-副本`, settings: structuredClone(src.settings) };
    for (const a of p.settings.anniversaries) { a.id = root.nextAnniId++; }
    for (const c of p.settings.cycles) { c.id = root.nextCycleId++; }
    root.profiles.push(p);
    save(ctx);
    return p;
}

/** 🗑：删除档案；默认配置不可删；被删档案的绑定回落默认配置。返回是否成功 */
export function removeProfile(ctx, profileId) {
    const root = getRoot(ctx);
    if (profileId === root.defaultProfileId) { return false; }
    const idx = root.profiles.findIndex(p => p.id === profileId);
    if (idx === -1) { return false; }
    root.profiles.splice(idx, 1);
    for (const key of Object.keys(root.bindings)) {
        if (root.bindings[key] === profileId) { root.bindings[key] = root.defaultProfileId; }
    }
    save(ctx);
    return true;
}

/** 新增纪念日条目，返回带 id 的条目 */
export function addAnniversary(ctx, profile) {
    const root = getRoot(ctx);
    const item = { id: root.nextAnniId++, name: '', date: '', year: '', enabled: true };
    profile.settings.anniversaries.push(item);
    save(ctx);
    return item;
}

/** 新增周期提醒条目 */
export function addCycle(ctx, profile) {
    const root = getRoot(ctx);
    const item = { id: root.nextCycleId++, name: '', date: '', period: 1, unit: 'days', enabled: true, prompt: DEFAULT_CYCLE_PROMPT };
    profile.settings.cycles.push(item);
    save(ctx);
    return item;
}
