// Copyright (c) 2026 Thirteen-Moons
// Licensed under AGPL-3.0; see LICENSE for full terms
// Derivative works must retain attribution to Thirteen-Moons
// v1.1.0

// 主动消息状态机：decide 为确定性纯函数（无 Math.random / 无 new Date，时间由参数传入），掷骰在执行器内完成。
// 计时状态持久化于 chatMetadata['st_tick']，每个聊天文件各自独立。
// 注意：SillyTavern.getContext() 返回快照对象（characterId/groupId/name2/chatMetadata 都会过期），
// 执行器内每次使用都重新获取实时上下文。

import { computeNextDue } from './cycles.js';

export const META_KEY = 'st_tick';
const FAIL_COOLDOWN_MS = 5 * 60 * 1000; // 生成失败后 5 分钟内不重试
const MISS_GUARANTEE = 4;               // 连续 miss 达到此次数后，下一次必发

const UNIT_MS = { minutes: 60000, hours: 3600000, days: 86400000 };

/** 默认状态（旧数据缺字段时兜底） */
export function defaultState() {
    return {
        version: 1,
        lastUserMsgTime: null,
        lastRollTime: 0,
        missCount: 0,
        proactiveCount: 0,
        lastProactiveTime: 0,
        lastFailTime: 0,
        anniversaryFiredDay: '',
        anniversaryFiredIds: [],
        phase: 'day',
        cycleFired: {},
    };
}

function findDueCycle(state, cfg, today) {
    if (!cfg.cycleEnabled) { return null; }
    for (const entry of cfg.cycles || []) {
        if (!entry.enabled) { continue; }
        const res = computeNextDue(today.str, entry, state.cycleFired?.[entry.id]);
        if (res && res.due === today.str) { return { entry, daysSince: res.daysSince }; }
    }
    return null;
}

/**
 * 纯函数：根据当前时间与状态判定本 tick 应执行的动作。
 * @param {number} now   当前时间戳（ms），由调用方传入
 * @param {{str:string, mmdd:string}} today 今天的日期描述，由调用方传入
 * @param {object} state 聊天计时状态
 * @param {object} cfg   绑定档案的 settings
 * @returns {'roll-first'|'send-first'|'send-night-first'|'send-followup'|'send-anniversary'|'send-cycle'|null}
 */
export function decide(now, today, state, cfg) {
    const s = { ...defaultState(), ...state };
    const count = s.proactiveCount;
    const dual = cfg.idleDayEnabled && cfg.idleNightEnabled;

    // 失败冷却：任何动作都不做
    if (s.lastFailTime && now - s.lastFailTime < FAIL_COOLDOWN_MS) { return null; }

    // 纪念日（最高优先级）
    if (cfg.anniversaryEnabled) {
        const fired = s.anniversaryFiredDay === today.str ? s.anniversaryFiredIds : [];
        const hit = cfg.anniversaries.find(a => a.enabled && a.date === today.mmdd && !fired.includes(a.id));
        if (hit) { return 'send-anniversary'; }
    }

    // 周期提醒（与纪念日独立开关）
    if (findDueCycle(s, cfg, today)) { return 'send-cycle'; }

    // 闲置：总开关、阈值开关、最后一条用户消息为前置条件
    const dayEnabled = cfg.idleDayEnabled ?? true;
    const nightEnabled = cfg.idleNightEnabled ?? false;
    if (!cfg.idleEnabled || (!dayEnabled && !nightEnabled) || s.lastUserMsgTime == null) { return null; }

    const idleMs = now - s.lastUserMsgTime;
    const dayMs = (cfg.idleDayValue ?? cfg.idleValue) * UNIT_MS[cfg.idleDayUnit ?? cfg.idleUnit];
    const nightMs = cfg.idleNightValue * UNIT_MS[cfg.idleNightUnit];

    // 夜阶段首条：先于日追加判定；阶段切换不掷骰（但 probability>0），且受 followupMax 累计限制
    if (dual && s.phase === 'day' && idleMs >= nightMs && cfg.probability > 0
        && cfg.followupEnabled && count < cfg.followupMax) {
        return 'send-night-first';
    }

    // 追加：日/夜阶段均按原追加间隔
    if (cfg.followupEnabled && count >= 1 && count < cfg.followupMax
        && s.lastProactiveTime > 0 && now - s.lastProactiveTime >= cfg.followupValue * UNIT_MS[cfg.followupUnit]) {
        return 'send-followup';
    }

    // 首条（异常态 phase='night' 且 count=0 时不走日首条）
    if (count === 0 && s.phase === 'day' && cfg.probability > 0) {
        const threshold = dual ? dayMs : (dayEnabled ? dayMs : nightMs);
        if (idleMs >= threshold) {
            if (cfg.probability >= 100 || s.missCount >= MISS_GUARANTEE) { return 'send-first'; }
            if (!s.lastRollTime || now - s.lastRollTime >= cfg.checkIntervalMin * 60000) { return 'roll-first'; }
        }
    }

    return null;
}

/** 从聊天记录尾部扫描最后一条用户消息的时间戳（坏条目跳过；无则 null）。
    兼容数字、数字字符串、Date.parse 可解析格式；传入 parseFn（如 ctx.timestampToMoment 包装）可支持更多格式。 */
export function scanLastUserMsgTime(chat, parseFn) {
    if (!Array.isArray(chat)) { return null; }
    for (let i = chat.length - 1; i >= 0; i--) {
        const m = chat[i];
        const sd = m?.is_user ? m.send_date : null;
        if (sd == null || sd === '') { continue; }
        let t;
        if (typeof sd === 'number') { t = sd; }
        else if (typeof sd === 'string' && /^\d+$/.test(sd.trim())) { t = Number(sd); }
        else if (parseFn) { try { t = parseFn(sd); } catch (_) { t = NaN; } }
        else { t = Date.parse(sd); }
        if (Number.isFinite(t)) { return t; }
    }
    return null;
}

function todayParts(now) {
    const d = new Date(now);
    const mm = String(d.getMonth() + 1).padStart(2, '0');
    const dd = String(d.getDate()).padStart(2, '0');
    return { str: `${d.getFullYear()}-${mm}-${dd}`, mmdd: `${mm}-${dd}` };
}

/**
 * 创建执行器。所有函数内部均通过 getCtx() 获取实时上下文（快照会过期）。
 * @param {object} dep { getRoot, getBoundProfile, bindingKey } 来自 settingsStore 的访问函数
 */
export function createExecutor(dep, hooks = {}) {
    const getCtx = () => SillyTavern.getContext();
    let selfGenerating = false; // 本插件正在生成
    let anyGenerating = false;  // 酒馆任何生成进行中
    let chatReady = false;      // 首个 CHAT_CHANGED（聊天与元数据加载完成）后才允许 tick，防刷新竞态误发
    let userSendSeq = 0;        // 用户发言序号（单调递增，仅内存）：区分"生成期间用户回复"与"删消息校准"（删除不改序号）
    let timer = null;

    const notify = (type, msg) => { try { toastr[type](msg, 'ST-Tick'); } catch (_) { console.warn('[ST-Tick]', msg); } };

    function loadState() {
        const meta = getCtx().chatMetadata?.[META_KEY];
        return { ...defaultState(), ...(meta && typeof meta === 'object' ? meta : {}) };
    }

    function writeState(state) {
        const ctx = getCtx();
        ctx.chatMetadata[META_KEY] = state;
        ctx.saveMetadataDebounced();
    }

    function guardsPass() {
        if (!chatReady) { return false; }
        const ctx = getCtx();
        const root = dep.getRoot(ctx);
        if (!root.enabled) { return false; }
        if (selfGenerating || anyGenerating) { return false; }
        if (!ctx.getCurrentChatId() || ctx.groupId) { return false; } // 群聊不生效
        const profile = dep.getBoundProfile(ctx);
        const avatar = ctx.characters?.[ctx.characterId]?.avatar;
        if (!avatar || !profile.settings.characters.includes(avatar)) { return false; } // 空名单 = 全不生效
        return true;
    }

    /** 找到当天应发但未发的纪念日条目（只解析一次） */
    function findDueAnniversary(state, profile, today) {
        const fired = state.anniversaryFiredDay === today.str ? state.anniversaryFiredIds : [];
        return profile.settings.anniversaries.find(a => a.enabled && a.date === today.mmdd && !fired.includes(a.id)) || null;
    }

    function buildPrompt(action, profile, anniItem, cycleHit) {
        const ctx = getCtx();
        const s = profile.settings;
        let text;
        if (action === 'send-first') {
            text = s.idleNightEnabled && !s.idleDayEnabled ? s.idleNightPrompt : s.idlePrompt;
        } else if (action === 'send-night-first') {
            text = s.idleNightPrompt;
        } else if (action === 'send-followup') {
            text = s.followupPrompt;
        } else if (action === 'send-cycle' && cycleHit) {
            text = (cycleHit.entry.prompt || '')
                .replaceAll('{名称}', () => cycleHit.entry.name)
                .replaceAll('{天数}', () => String(cycleHit.daysSince));
        } else {
            text = s.anniversaryPrompt;
        }
        if (action === 'send-anniversary' && anniItem) {
            let label = anniItem.name;
            const y = parseInt(anniItem.year, 10);
            if (!Number.isNaN(y) && anniItem.year !== '') { label += `（第${new Date().getFullYear() - y + 1}年）`; }
            text = text.replaceAll('{纪念日}', () => label); // 用函数返回值，避免名称中的 $ 被当作替换模式
        }
        return ctx.substituteParams(text);
    }

    /** 生成并插入一条角色消息（可选先插一条 narrator 提示词记录）。
        onSuccess(st, now, seqBefore)：生成成功后回调；st 为【生成后重新读取】的状态（含并发事件更新），
        seqBefore 为生成前的用户发言序号；回调在 saveChat 之前执行，确保计数随聊天文件一起落盘，
        且只应用增量、不回写旧快照；"生成期间用户是否回复"以序号为据（删除消息不会改变序号）。
        keepPrompt=true 时在写角色消息前先写 narrator（手动 push，禁止 /sys，防 emit MESSAGE_SENT 污染计数）。
        失败统一记 lastFailTime + 5 分钟冷却；生成期间切聊天则丢弃且不写任何状态。返回 {ok, now?} */
    async function generateAndInsert(prompt, onSuccess, keepPrompt = false) {
        const chatIdBefore = ctx_chatId();
        const charIdBefore = getCtx().characterId; // 同名聊天文件跨角色也视为切换（plan 绑定键即按角色区分）
        const seqBefore = userSendSeq;
        const fail = (msg) => {
            notify('error', msg);
            if (ctx_chatId() === chatIdBefore) { // 切聊天后的失败不把冷却写进新聊天
                const st = loadState();
                st.lastFailTime = Date.now();
                writeState(st);
            }
            return { ok: false };
        };
        selfGenerating = true;
        try {
            const ctx = getCtx();
            const text = ((await ctx.generateQuietPrompt({ quietPrompt: prompt })) || '').trim();
            const ctxAfter = getCtx(); // 生成后重新取上下文（防原地重载导致快照过期）
            if (ctxAfter.getCurrentChatId() !== chatIdBefore || ctxAfter.characterId !== charIdBefore) {
                notify('warning', '生成完成时已切换聊天，本次主动消息已丢弃');
                return { ok: false };
            }
            if (!text) { return fail('主动消息生成结果为空，已暂停 5 分钟'); }
            const now = Date.now();
            if (keepPrompt) {
                // 与内置 /sys compact 相同的结构：is_system=false 才会进 prompt，is_user=false 不计入用户发言
                ctxAfter.chat.push({
                    name: 'System',
                    is_user: false,
                    is_system: false,
                    send_date: new Date(now).toISOString(),
                    mes: prompt,
                    swipe_id: 0,
                    swipes: [prompt],
                    extra: { type: 'narrator', isSmallSys: true, st_tickKeep: true, fromPlugin: 'st_tick' },
                });
                try { ctxAfter.addOneMessage(ctxAfter.chat[ctxAfter.chat.length - 1]); } catch (e) { console.warn('[ST-Tick] 提示词渲染失败', e); }
                try { hooks.onNarratorInserted?.(); } catch (e) { console.warn('[ST-Tick] 提示词样式更新失败', e); }
            }
            const charName = ctxAfter.name2 || '角色';
            ctxAfter.chat.push({
                name: charName,
                is_user: false,
                is_system: false,
                send_date: new Date(now).toISOString(),
                mes: text,
                swipe_id: 0,
                swipes: [text],
                extra: { isAutoMessage: true, fromPlugin: 'st_tick' },
            });
            try { ctxAfter.addOneMessage(ctxAfter.chat[ctxAfter.chat.length - 1]); } catch (e) { console.warn('[ST-Tick] 消息渲染失败', e); }
            if (onSuccess) {
                const st = loadState(); // 生成后重读，保留并发事件（用户回复/删消息）的更新
                onSuccess(st, now, seqBefore);
                getCtx().chatMetadata[META_KEY] = st; // 挂到当前 metadata 上，随下面的 saveChat 一起落盘
            }
            await ctxAfter.saveChat(); // 等待落盘完成，避免落盘前切聊天丢失消息与计数
            return { ok: true, now };
        } catch (e) {
            console.warn('[ST-Tick] 生成失败', e);
            return fail('主动消息生成失败，已暂停 5 分钟');
        } finally {
            selfGenerating = false;
        }
    }

    function ctx_chatId() { return getCtx().getCurrentChatId(); }

    async function execute(action) {
        const ctx = getCtx();
        const profile = dep.getBoundProfile(ctx);
        const state = loadState();
        const today = todayParts(Date.now());
        const anniItem = action === 'send-anniversary' ? findDueAnniversary(state, profile, today) : null;
        if (action === 'send-anniversary' && !anniItem) { return; } // 午夜跨日等窄窗口下条目已不存在
        const cycleHit = action === 'send-cycle' ? findDueCycle(state, profile.settings, today) : null;
        if (action === 'send-cycle' && !cycleHit) { return; }
        const prompt = buildPrompt(action, profile, anniItem, cycleHit);
        if (!prompt) { return; }

        const keepMap = {
            'send-first': profile.settings.idleKeepPrompt,
            'send-night-first': profile.settings.idleKeepPrompt,
            'send-followup': profile.settings.idleKeepPrompt,
            'send-anniversary': profile.settings.annivKeepPrompt,
            'send-cycle': profile.settings.cycleKeepPrompt,
        };
        // "生成期间用户是否回复"以发言序号为据：MESSAGE_SENT 会使序号+1并重置计数；删除消息只改时间不改序号
        const onSuccess = action === 'send-first'
            ? (st, now, seq) => { if (userSendSeq === seq) { st.proactiveCount = 1; st.missCount = 0; st.lastProactiveTime = now; } }
            : action === 'send-night-first'
                ? (st, now, seq) => { if (userSendSeq === seq) { st.proactiveCount += 1; st.missCount = 0; st.lastProactiveTime = now; st.phase = 'night'; } }
                : action === 'send-followup'
                    ? (st, now, seq) => { if (userSendSeq === seq) { st.proactiveCount += 1; st.lastProactiveTime = now; } }
                    : action === 'send-cycle'
                        ? (st, now) => { st.cycleFired = { ...st.cycleFired, [cycleHit.entry.id]: todayParts(now).str }; }
                        : (st, now) => {
                            const t = todayParts(now);
                            if (st.anniversaryFiredDay !== t.str) { st.anniversaryFiredDay = t.str; st.anniversaryFiredIds = []; }
                            if (anniItem) { st.anniversaryFiredIds.push(anniItem.id); }
                        };
        await generateAndInsert(prompt, onSuccess, !!keepMap[action]);
    }

    /** 测试消息：无视阈值/概率/计数，用当前主动消息提示词直接发一条（需插件已启用，否则宏不展开；不写 narrator 记录） */
    async function testMessage() {
        const ctx = getCtx();
        if (!dep.getRoot(ctx).enabled) { notify('warning', '请先启用插件再发送测试消息'); return; }
        if (selfGenerating || anyGenerating) { notify('warning', '正在生成中，请稍候再试'); return; }
        if (!ctx.getCurrentChatId() || ctx.groupId) { notify('warning', '请先打开一个角色聊天'); return; }
        const profile = dep.getBoundProfile(ctx);
        const prompt = ctx.substituteParams(profile.settings.idlePrompt);
        const r = await generateAndInsert(prompt);
        if (r.ok) { notify('success', '测试消息已发送'); }
    }

    /** 掷骰并处理结果（随机性只存在于这里） */
    async function rollAndMaybeSend() {
        const ctx = getCtx();
        const profile = dep.getBoundProfile(ctx);
        const state = loadState();
        state.lastRollTime = Date.now();
        if (Math.random() * 100 < profile.settings.probability) {
            await execute('send-first');
        } else {
            state.missCount += 1;
            writeState(state);
        }
    }

    async function tick() {
        try {
            if (!guardsPass()) { return; }
            const ctx = getCtx();
            const profile = dep.getBoundProfile(ctx);
            const action = decide(Date.now(), todayParts(Date.now()), loadState(), profile.settings);
            if (!action) { return; }
            if (action === 'roll-first') { await rollAndMaybeSend(); }
            else { await execute(action); }
        } catch (e) {
            console.warn('[ST-Tick] tick 异常', e);
        }
    }

    return {
        start() { if (!timer) { timer = setInterval(tick, 30000); } },
        stop() { if (timer) { clearInterval(timer); timer = null; } },
        /** CHAT_CHANGED：重扫计时锚点 + 立即检查一次（同一条守卫链） */
        onChatChanged() {
            chatReady = true;
            const ctx = getCtx();
            const parse = (sd) => ctx.timestampToMoment(sd).valueOf();
            const t = scanLastUserMsgTime(ctx.chat, parse);
            const state = loadState();
            if (t !== state.lastUserMsgTime) { state.lastUserMsgTime = t; writeState(state); }
            tick();
        },
        /** MESSAGE_SENT：增量更新锚点并重置触发状态 */
        onUserMessageSent() {
            userSendSeq += 1; // 发言序号 +1：生成期间以此判定"用户回复"（删除消息不改序号）
            const state = loadState();
            state.lastUserMsgTime = Date.now();
            state.proactiveCount = 0;
            state.missCount = 0;
            state.lastRollTime = 0;
            state.phase = 'day';
            writeState(state);
        },
        /** MESSAGE_DELETED：删除消息后立刻重扫校准 */
        onMessageDeleted() {
            const ctx = getCtx();
            const parse = (sd) => ctx.timestampToMoment(sd).valueOf();
            const t = scanLastUserMsgTime(ctx.chat, parse);
            const state = loadState();
            state.lastUserMsgTime = t;
            writeState(state);
        },
        setAnyGenerating(v) { anyGenerating = v; },
        testMessage,
    };
}
