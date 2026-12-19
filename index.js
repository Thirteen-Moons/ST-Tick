// Copyright (c) 2026 Thirteen-Moons
// Licensed under AGPL-3.0; see LICENSE for full terms
// Derivative works must retain attribution to Thirteen-Moons
// v1.1.0

// ST-Tick 入口：初始化、事件订阅、宏注册调度
// 注意：SillyTavern.getContext() 返回快照对象，所有闭包内使用都要现取（见各模块注释）。
import * as store from './settingsStore.js';
import { createExecutor, decide, scanLastUserMsgTime, META_KEY } from './proactive.js';
import { createMacroRegistry, invalidateNowCache, buildNowText } from './macros.js';
import { initUI, refreshAll, applyKeepStyles } from './ui.js';

const MODULE_LOG = '[ST-Tick]';

jQuery(async () => {
    // 结构初始化
    store.getRoot(SillyTavern.getContext());

    // 宏注册（跟随全局启用开关）
    const macros = createMacroRegistry(
        SillyTavern.getContext(),
        () => store.getBoundProfile(SillyTavern.getContext()).settings,
        () => {
            const meta = SillyTavern.getContext().chatMetadata?.[META_KEY];
            return meta?.lastUserMsgTime ?? null;
        },
    );

    const macroApi = {
        invalidateNowCache,
        onEnabledChange(enabled) {
            if (enabled) { macros.register(); } else { macros.unregister(); }
            invalidateNowCache();
        },
    };

    // 主动消息执行器
    const executor = createExecutor(store, { onNarratorInserted: applyKeepStyles });

    // 面板
    try {
        const html = await SillyTavern.getContext().renderExtensionTemplateAsync('third-party/ST-Tick', 'settings');
        jQuery('#extensions_settings').append(html);
        initUI(macroApi, executor);
    } catch (e) {
        console.error(MODULE_LOG, '面板加载失败', e);
    }

    const eventTypes = SillyTavern.getContext().eventTypes || SillyTavern.getContext().event_types;
    const { eventSource } = SillyTavern.getContext();

    // 事件订阅
    eventSource.on(eventTypes.APP_READY, async () => {
        // 只注册宏与样式；不手动 tick——首个 CHAT_CHANGED（聊天与元数据加载完成）后再检查，防刷新竞态
        if (store.getRoot(SillyTavern.getContext()).enabled) { macros.register(); }
        applyKeepStyles();
        executor.start();
    });

    eventSource.on(eventTypes.CHAT_CHANGED, () => {
        invalidateNowCache(); // 先失效缓存再检查，避免用到上个聊天的缓存
        applyKeepStyles();
        executor.onChatChanged();
        try { refreshAll(); } catch (e) { console.warn(MODULE_LOG, '面板刷新失败', e); }
    });

    eventSource.on(eventTypes.MORE_MESSAGES_LOADED, () => applyKeepStyles());

    eventSource.on(eventTypes.MESSAGE_SENT, () => executor.onUserMessageSent());
    eventSource.on(eventTypes.MESSAGE_DELETED, () => executor.onMessageDeleted());
    // 注意：GENERATION_STARTED 的第三参是 dryRun；dry-run 不会触发 GENERATION_ENDED，必须忽略，否则守卫永久卡死
    eventSource.on(eventTypes.GENERATION_STARTED, (_type, _options, dryRun) => { if (!dryRun) { executor.setAnyGenerating(true); } });
    eventSource.on(eventTypes.GENERATION_ENDED, () => executor.setAnyGenerating(false));
    eventSource.on(eventTypes.GENERATION_STOPPED, () => executor.setAnyGenerating(false));

    // 调试句柄
    window.STTick = {
        version: '1.1.0',
        decide,
        scanLastUserMsgTime,
        /** 查看任意日期 {{now}} 的节日段输出，如 debugEvaluate('2026-10-01') */
        debugEvaluate(dateStr) {
            const cfg = store.getBoundProfile(SillyTavern.getContext()).settings;
            const [y, m, d] = String(dateStr).split('-').map(Number); // 用本地时区构造，避免 UTC 偏移一天
            const dt = new Date(y, (m || 1) - 1, d || 1);
            return {
                now: buildNowText(cfg, dt),
                holiday: buildNowText({ ...cfg, nowDate: false, nowPeriod: false, nowTime: false }, dt),
            };
        },
        state() {
            const meta = SillyTavern.getContext().chatMetadata?.[META_KEY];
            return meta ?? null;
        },
    };

    console.log(MODULE_LOG, '已加载');
});
