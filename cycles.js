// Copyright (c) 2026 Thirteen-Moons
// Licensed under AGPL-3.0; see LICENSE for full terms
// Derivative works must retain attribution to Thirteen-Moons
// v1.1.0

// 周期提醒的纯日期计算：本地日历日，全部确定性，无随机性。
// 约定：entry = { name, date:'MM-DD', period:>=1, unit:'days'|'weeks'|'months' }
// computeNextDue(todayStr, entry, lastFired) -> { due:'YYYY-MM-DD', daysSince:number } | null

const DAY_MS = 86400000;

export function parseDay(str) {
    const [y, m, d] = String(str).split('-').map(Number);
    return new Date(y, m - 1, d);
}

export function formatDay(date) {
    const y = date.getFullYear();
    const m = String(date.getMonth() + 1).padStart(2, '0');
    const d = String(date.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
}

function daysInMonth(y, m) {
    return new Date(y, m + 1, 0).getDate();
}

function clampDay(y, m, day) {
    return Math.min(day, daysInMonth(y, m));
}

/** 最近一次不晚于 today 的 MM-DD（今年未到则取去年；02-29 平年取 02-28）。 */
export function recentBase(todayStr, mmdd) {
    const today = parseDay(todayStr);
    const [mm, dd] = String(mmdd).split('-').map(Number);
    let d = new Date(today.getFullYear(), mm - 1, clampDay(today.getFullYear(), mm - 1, dd));
    if (d > today) {
        d = new Date(today.getFullYear() - 1, mm - 1, clampDay(today.getFullYear() - 1, mm - 1, dd));
    }
    return d;
}

/** 按周期推进 n 步（n 可为负）。月周期一律用 origDay（原始基准日号）钳制，避免从 2 月 28 日漂移到 3 月 28 日。 */
export function addPeriod(date, n, unit, origDay) {
    if (unit === 'months') {
        const target = new Date(date.getFullYear(), date.getMonth() + n, 1);
        return new Date(target.getFullYear(), target.getMonth(), clampDay(target.getFullYear(), target.getMonth(), origDay));
    }
    const days = unit === 'weeks' ? n * 7 : n;
    return new Date(date.getFullYear(), date.getMonth(), date.getDate() + days);
}

/**
 * 计算条目是否今天到期。
 * @returns {{due:string, daysSince:number}|null} due=到期日；daysSince=距上一周期基准点的天数（日=period、周=7、月≈28-31）
 */
export function computeNextDue(todayStr, entry, lastFired) {
    const today = parseDay(todayStr);
    const period = Math.max(1, Math.round(Number(entry.period) || 1));
    const origDay = Number(String(entry.date).split('-')[1]);
    const anchor = lastFired ? parseDay(lastFired) : recentBase(todayStr, entry.date);

    let due = addPeriod(anchor, period, entry.unit, origDay);
    if (due > today) { return null; }

    if (due < today) {
        if (entry.unit === 'months') {
            const monthsSince = (today.getFullYear() - anchor.getFullYear()) * 12 + (today.getMonth() - anchor.getMonth());
            let m = Math.max(1, Math.floor(monthsSince / period));
            while (addPeriod(anchor, m * period, 'months', origDay) < today) { m += 1; }
            due = addPeriod(anchor, m * period, 'months', origDay);
        } else {
            const periodDays = period * (entry.unit === 'weeks' ? 7 : 1);
            let k = Math.ceil((today - anchor) / DAY_MS / periodDays);
            if (k < 1) { k = 1; }
            due = addPeriod(anchor, k * period, entry.unit, origDay);
        }
    }

    if (due > today) { return null; }
    const prev = addPeriod(due, -period, entry.unit, origDay);
    const daysSince = Math.floor((due - prev) / DAY_MS);
    return { due: formatDay(due), daysSince };
}
