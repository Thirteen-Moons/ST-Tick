// Copyright (c) 2026 Thirteen-Moons
// Licensed under AGPL-3.0; see LICENSE for full terms
// Derivative works must retain attribution to Thirteen-Moons
// v1.1.0

// 宏：{{now}}（日期-节日/周几-时段-时间，勾选段用 - 连接）与 {{gapTime}}（距最后一条用户消息）
// {{now}} 做分钟级缓存，设置写入/切聊天/切配置时由外部调用 invalidateNowCache() 强制失效；
// {{gapTime}} 不缓存，每次现算。

import { getHolidayName } from './holidays.js';

// 时段八段（半开区间；深夜跨午夜）
const PERIODS = [
    { label: '深夜', test: h => h >= 23 || h < 1 },
    { label: '凌晨', test: h => h >= 1 && h < 5 },
    { label: '早晨', test: h => h >= 5 && h < 8 },
    { label: '上午', test: h => h >= 8 && h < 11 },
    { label: '中午', test: h => h >= 11 && h < 13 },
    { label: '下午', test: h => h >= 13 && h < 17 },
    { label: '傍晚', test: h => h >= 17 && h < 19 },
    { label: '夜晚', test: h => h >= 19 && h < 23 },
];
const WEEKDAYS = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];

/** 组装 {{now}} 文本（纯函数，便于测试）。date 为本地 Date。 */
export function buildNowText(cfg, date) {
    const segs = [];
    if (cfg.nowDate) {
        segs.push(`${date.getFullYear()}年${date.getMonth() + 1}月${date.getDate()}日`);
    }
    if (cfg.nowHoliday) {
        segs.push(getHolidayName(date) ?? WEEKDAYS[date.getDay()]);
    }
    if (cfg.nowPeriod) {
        segs.push(PERIODS.find(p => p.test(date.getHours())).label);
    }
    if (cfg.nowTime) {
        segs.push(`${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`);
    }
    return segs.join('-');
}

/** 组装 {{gapTime}} 文本（纯函数）。不足1分钟→刚刚；否则取最大的两个非零单位，向下取整。 */
export function buildGapText(ms) {
    if (ms < 60000) { return '刚刚'; }
    const days = Math.floor(ms / 86400000);
    const hours = Math.floor((ms % 86400000) / 3600000);
    const minutes = Math.floor((ms % 3600000) / 60000);
    const parts = [];
    if (days) { parts.push(`${days}天`); }
    if (hours) { parts.push(`${hours}小时`); }
    if (minutes) { parts.push(`${minutes}分钟`); }
    return parts.slice(0, 2).join('');
}

let cache = { minuteKey: null, text: '' };

export function invalidateNowCache() { cache.minuteKey = null; }

/**
 * 注册/注销宏。getNowCfg() 返回当前应使用的 {{now}} 勾选配置（绑定档案或默认配置）。
 * @param {object} ctx 酒馆上下文
 * @param {() => object} getNowCfg 取当前生效的四段勾选
 * @param {() => number|null} getLastUserMsgTime 取当前聊天最后用户消息时间（无则 null）
 * @returns {{register: Function, unregister: Function}}
 */
export function createMacroRegistry(ctx, getNowCfg, getLastUserMsgTime) {
    function nowHandler() {
        const now = new Date();
        const minuteKey = `${now.getFullYear()}-${now.getMonth()}-${now.getDate()}-${now.getHours()}-${now.getMinutes()}`;
        if (cache.minuteKey !== minuteKey) {
            cache = { minuteKey, text: buildNowText(getNowCfg(), now) };
        }
        return cache.text;
    }

    function gapHandler() {
        const last = getLastUserMsgTime();
        if (last == null) { return ''; }
        return buildGapText(Date.now() - last);
    }

    let registeredMode = null; // 'new' | 'legacy'，注销时按注册时的模式走对应接口

    function register() {
        // 用户关闭"实验性宏引擎"时，新注册表不会被读取，必须走旧接口（二者都注册会冲突，按开关二选一）
        const legacyMode = ctx.powerUserSettings && ctx.powerUserSettings.experimental_macro_engine === false;
        if (!legacyMode && ctx.macros && typeof ctx.macros.register === 'function') {
            registeredMode = 'new';
            ctx.macros.register('now', { handler: nowHandler, description: 'ST-Tick：当前时间（日期-节日/周几-时段-时间，按插件面板勾选组合）' });
            ctx.macros.register('gapTime', { handler: gapHandler, description: 'ST-Tick：距当前聊天最后一条用户消息的时间' });
        } else if (typeof ctx.registerMacro === 'function') {
            registeredMode = 'legacy';
            ctx.registerMacro('now', nowHandler);
            ctx.registerMacro('gapTime', gapHandler);
        }
    }

    function unregister() {
        try {
            if (registeredMode === 'legacy' && typeof ctx.unregisterMacro === 'function') {
                ctx.unregisterMacro('now');
                ctx.unregisterMacro('gapTime');
            } else if (registeredMode === 'new' && ctx.macros?.registry && typeof ctx.macros.registry.unregisterMacro === 'function') {
                ctx.macros.registry.unregisterMacro('now');
                ctx.macros.registry.unregisterMacro('gapTime');
            }
        } catch (_) { /* 未注册时注销可能抛错，忽略 */ }
        registeredMode = null;
    }

    return { register, unregister };
}
