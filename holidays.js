// Copyright (c) 2026 Thirteen-Moons
// Licensed under AGPL-3.0; see LICENSE for full terms
// Derivative works must retain attribution to Thirteen-Moons
// v1.1.0

// 节日数据与判定：固定阳历节日 + 清明（公式）+ 农历节日（lunarInfo 位掩码算法）
// 全部离线计算，无网络依赖。数据来源：solarlunar@2.0.7（unpkg），
// 已经过 2024/2025/2026/2030 年 8 个锚点日期（春节/端午/中秋）验证。

// 1900–2100 每年一个十六进制数：低4位=闰月月份，0x10000位=闰月大小月，其余位=各月大小月
const LUNAR_INFO = [
    0x04bd8, 0x04ae0, 0x0a570, 0x054d5, 0x0d260, 0x0d950, 0x16554, 0x056a0, 0x09ad0, 0x055d2, // 1900-1909
    0x04ae0, 0x0a5b6, 0x0a4d0, 0x0d250, 0x1d255, 0x0b540, 0x0d6a0, 0x0ada2, 0x095b0, 0x14977, // 1910-1919
    0x04970, 0x0a4b0, 0x0b4b5, 0x06a50, 0x06d40, 0x1ab54, 0x02b60, 0x09570, 0x052f2, 0x04970, // 1920-1929
    0x06566, 0x0d4a0, 0x0ea50, 0x06e95, 0x05ad0, 0x02b60, 0x186e3, 0x092e0, 0x1c8d7, 0x0c950, // 1930-1939
    0x0d4a0, 0x1d8a6, 0x0b550, 0x056a0, 0x1a5b4, 0x025d0, 0x092d0, 0x0d2b2, 0x0a950, 0x0b557, // 1940-1949
    0x06ca0, 0x0b550, 0x15355, 0x04da0, 0x0a5b0, 0x14573, 0x052b0, 0x0a9a8, 0x0e950, 0x06aa0, // 1950-1959
    0x0aea6, 0x0ab50, 0x04b60, 0x0aae4, 0x0a570, 0x05260, 0x0f263, 0x0d950, 0x05b57, 0x056a0, // 1960-1969
    0x096d0, 0x04dd5, 0x04ad0, 0x0a4d0, 0x0d4d4, 0x0d250, 0x0d558, 0x0b540, 0x0b6a0, 0x195a6, // 1970-1979
    0x095b0, 0x049b0, 0x0a974, 0x0a4b0, 0x0b27a, 0x06a50, 0x06d40, 0x0af46, 0x0ab60, 0x09570, // 1980-1989
    0x04af5, 0x04970, 0x064b0, 0x074a3, 0x0ea50, 0x06b58, 0x05ac0, 0x0ab60, 0x096d5, 0x092e0, // 1990-1999
    0x0c960, 0x0d954, 0x0d4a0, 0x0da50, 0x07552, 0x056a0, 0x0abb7, 0x025d0, 0x092d0, 0x0cab5, // 2000-2009
    0x0a950, 0x0b4a0, 0x0baa4, 0x0ad50, 0x055d9, 0x04ba0, 0x0a5b0, 0x15176, 0x052b0, 0x0a930, // 2010-2019
    0x07954, 0x06aa0, 0x0ad50, 0x05b52, 0x04b60, 0x0a6e6, 0x0a4e0, 0x0d260, 0x0ea65, 0x0d530, // 2020-2029
    0x05aa0, 0x076a3, 0x096d0, 0x04afb, 0x04ad0, 0x0a4d0, 0x1d0b6, 0x0d250, 0x0d520, 0x0dd45, // 2030-2039
    0x0b5a0, 0x056d0, 0x055b2, 0x049b0, 0x0a577, 0x0a4b0, 0x0aa50, 0x1b255, 0x06d20, 0x0ada0, // 2040-2049
    0x14b63, 0x09370, 0x049f8, 0x04970, 0x064b0, 0x168a6, 0x0ea50, 0x06b20, 0x1a6c4, 0x0aae0, // 2050-2059
    0x092e0, 0x0d2e3, 0x0c960, 0x0d557, 0x0d4a0, 0x0da50, 0x05d55, 0x056a0, 0x0a6d0, 0x055d4, // 2060-2069
    0x052d0, 0x0a9b8, 0x0a950, 0x0b4a0, 0x0b6a6, 0x0ad50, 0x055a0, 0x0aba4, 0x0a5b0, 0x052b0, // 2070-2079
    0x0b273, 0x06930, 0x07337, 0x06aa0, 0x0ad50, 0x14b55, 0x04b60, 0x0a570, 0x054e4, 0x0d160, // 2080-2089
    0x0e968, 0x0d520, 0x0daa0, 0x16aa6, 0x056d0, 0x04ae0, 0x0a9d4, 0x0a4d0, 0x0d150, 0x0f252, // 2090-2099
    0x0d520,                                                                                    // 2100
];

// 固定阳历节日（键为 MM-DD）
const FIXED_HOLIDAYS = {
    '01-01': '元旦',
    '02-14': '情人节',
    '03-08': '妇女节',
    '05-01': '劳动节',
    '06-01': '儿童节',
    '09-10': '教师节',
    '10-01': '国庆节',
    '12-25': '圣诞节',
};

// 农历节日（键为 农历月-日，六个节日均不在闰月，无需处理闰月歧义）
const LUNAR_FESTIVALS = {
    '1-1': '春节',
    '1-15': '元宵节',
    '5-5': '端午节',
    '7-7': '七夕节',
    '8-15': '中秋节',
    '9-9': '重阳节',
};

const LUNAR_BASE = Date.UTC(1900, 0, 31); // 农历1900正月初一对应的阳历
const DAY_MS = 86400000;

function leapMonth(y) { return LUNAR_INFO[y - 1900] & 0xf; }
function leapDays(y) { return leapMonth(y) ? ((LUNAR_INFO[y - 1900] & 0x10000) ? 30 : 29) : 0; }
function monthDays(y, m) { return (LUNAR_INFO[y - 1900] & (0x10000 >> m)) ? 30 : 29; }
function lYearDays(y) {
    let sum = 348;
    for (let i = 0x8000; i > 0x8; i >>= 1) { sum += (LUNAR_INFO[y - 1900] & i) ? 1 : 0; }
    return sum + leapDays(y);
}

/** 农历转阳历（该六个节日不涉及闰月）。返回 Date（UTC 零点）或 null（超出 1900–2100）。导出供测试/调试用。 */
export function lunarToSolar(year, month, day) {
    if (year < 1900 || year > 2100) { return null; }
    let offset = 0;
    for (let y = 1900; y < year; y++) { offset += lYearDays(y); }
    const leap = leapMonth(year);
    for (let m = 1; m < month; m++) {
        offset += monthDays(year, m);
        if (leap === m) { offset += leapDays(year); } // 闰月排在其同名月之后
    }
    return new Date(LUNAR_BASE + (offset + day - 1) * DAY_MS);
}

/** 清明节（21世纪通用公式，2000–2099 有效）：date = [Y×0.2422 + 4.81] − [Y/4]，Y 为年份后两位。已用 2020–2026、2040 年实际日期核对。 */
function qingmingDay(year) {
    if (year < 2000 || year > 2099) { return null; }
    const y = year % 100;
    return Math.floor(y * 0.2422 + 4.81) - Math.floor(y / 4);
}

const yearCache = new Map(); // year -> Map('MM-DD' -> 节日名)

/** 取某一年全部节日（阳历键），带缓存。超出数据范围的年份无农历与清明，仅剩固定节日。 */
function getYearHolidays(year) {
    if (yearCache.has(year)) { return yearCache.get(year); }
    const map = new Map();
    for (const [mmdd, name] of Object.entries(FIXED_HOLIDAYS)) { map.set(mmdd, name); }
    const qm = qingmingDay(year);
    if (qm) { map.set(`04-0${qm}`, '清明节'); }
    for (const [lunarMd, name] of Object.entries(LUNAR_FESTIVALS)) {
        const [m, d] = lunarMd.split('-').map(Number);
        const solar = lunarToSolar(year, m, d);
        if (solar) {
            const mmdd = `${String(solar.getUTCMonth() + 1).padStart(2, '0')}-${String(solar.getUTCDate()).padStart(2, '0')}`;
            map.set(mmdd, name);
        }
    }
    yearCache.set(year, map);
    return map;
}

/** 判定某天是否为节日，是则返回节日名，否则返回 null。date 为本地 Date。 */
export function getHolidayName(date) {
    const mmdd = `${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
    return getYearHolidays(date.getFullYear()).get(mmdd) ?? null;
}
