// Copyright (c) 2026 Thirteen-Moons
// Licensed under AGPL-3.0; see LICENSE for full terms
// Derivative works must retain attribution to Thirteen-Moons
// v1.1.0

// 面板绑定：把 settings.html 的控件与当前聊天绑定的配置档案双向关联
// 除"配置管理"的按钮操作外，所有改动即时写入并保存。
// 注意：SillyTavern.getContext() 返回的是快照对象（characterId 等原始值会过期），
// 因此每次使用都必须重新获取实时上下文。

import * as store from './settingsStore.js';
import { buildNowText } from './macros.js';

const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => Array.from(document.querySelectorAll(sel));

let macroApi = null;
let executorRef = null;
let saveTimer = null;

/** 实时酒馆上下文（getContext 是快照，每次现取） */
const getCtx = () => SillyTavern.getContext();

function toastOk(msg) { try { toastr.success(msg, 'ST-Tick'); } catch (_) { console.log('[ST-Tick]', msg); } }
function toastErr(msg) { try { toastr.error(msg, 'ST-Tick'); } catch (_) { console.warn('[ST-Tick]', msg); } }

// 共享配置提醒：即时保存模型下"保存时确认"无拦截力，改为首次改动时非阻塞警告（每套配置一次）
const warnedProfiles = new Set();
function warnIfShared() {
    const ctx = getCtx();
    const root = store.getRoot(ctx);
    const profile = store.getBoundProfile(ctx);
    if (warnedProfiles.has(profile.id)) { return; }
    let msg = null;
    if (profile.id === root.defaultProfileId) {
        msg = '这是默认配置，改动会影响所有未单独绑定配置的聊天';
    } else {
        const n = store.countBindings(root, profile.id);
        if (n > 1) { msg = `这套配置被 ${n} 个聊天使用，改动会同步影响它们`; }
    }
    if (msg) {
        warnedProfiles.add(profile.id);
        try { toastr.warning(msg, 'ST-Tick', { timeOut: 6000 }); } catch (_) { console.warn('[ST-Tick]', msg); }
    }
}

function debouncedSave() {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => store.save(getCtx()), 400);
}

/** 写配置字段：即时保存 + 失效宏缓存 + 刷新预览 */
function setSetting(key, value) {
    warnIfShared();
    const profile = store.getBoundProfile(getCtx());
    profile.settings[key] = value;
    store.save(getCtx());
    macroApi?.invalidateNowCache();
    refreshPreview();
}

// ---------- 数值统一 clamp（失焦归位） ----------
function clampNumber(input, min, max, integer = true) {
    let v = Number(input.value);
    if (Number.isNaN(v)) { v = min; }
    v = Math.max(min, Math.min(max ?? Infinity, v));
    if (integer) { v = Math.round(v); }
    input.value = v;
    return v;
}

function bindNumberInput(selector, key, min, max) {
    $(selector).addEventListener('change', (e) => {
        setSetting(key, clampNumber(e.target, min, max));
    });
}

function bindCheckbox(selector, key) {
    $(selector).addEventListener('change', (e) => setSetting(key, e.target.checked));
}

function bindSelect(selector, key) {
    $(selector).addEventListener('change', (e) => setSetting(key, e.target.value));
}

// ---------- 配置管理 ----------
function refreshProfileControls() {
    const ctx = getCtx();
    const root = store.getRoot(ctx);
    const profile = store.getBoundProfile(ctx);
    const sel = $('#sttick_profile_select');
    sel.innerHTML = '';
    for (const p of root.profiles) {
        const opt = document.createElement('option');
        opt.value = p.id;
        opt.textContent = p.name;
        sel.appendChild(opt);
    }
    sel.value = profile.id;
    $('#sttick_profile_delete').disabled = profile.id === root.defaultProfileId;
}

// 名称弹窗（新建 / 重命名共用）
let modalCallback = null;

function openNameModal(title, defaultName, callback) {
    $('#sttick_modal_title').textContent = title;
    const input = $('#sttick_modal_input');
    input.value = defaultName;
    modalCallback = callback;
    $('#sttick_modal').classList.add('open');
    setTimeout(() => { input.focus(); input.select(); }, 0);
}

function closeNameModal() {
    $('#sttick_modal').classList.remove('open');
    modalCallback = null;
}

function bindNameModal() {
    $('#sttick_modal_cancel').addEventListener('click', closeNameModal);
    $('#sttick_modal').addEventListener('click', (e) => {
        e.stopPropagation(); // 阻止冒泡到酒馆的"点击扩展面板外部收起"监听
        if (e.target.id === 'sttick_modal') { closeNameModal(); }
    });
    $('#sttick_modal').addEventListener('mousedown', (e) => e.stopPropagation());
    $('#sttick_modal_input').addEventListener('keydown', (e) => { if (e.key === 'Enter') { $('#sttick_modal_ok').click(); } });
    $('#sttick_modal_ok').addEventListener('click', () => {
        const name = $('#sttick_modal_input').value.trim();
        const cb = modalCallback;
        closeNameModal();
        if (name && cb) { cb(name); }
    });
}

function bindProfileControls() {
    $('#sttick_profile_select').addEventListener('change', (e) => {
        const ctx = getCtx();
        if (!ctx.getCurrentChatId()) { toastOk('未打开聊天，无法绑定'); refreshAll(); return; }
        if (!store.bindCurrentChat(ctx, e.target.value)) { toastOk('绑定失败：无法获取当前聊天或角色'); refreshAll(); return; }
        macroApi?.invalidateNowCache();
        refreshAll();
    });

    $('#sttick_profile_save').addEventListener('click', () => {
        // 即时保存模型下改动早已落盘，保存键仅作兜底提示（共享提醒由"首次改动警告"承担）
        store.save(getCtx());
        macroApi?.invalidateNowCache();
        toastOk('配置已保存');
    });

    $('#sttick_profile_new').addEventListener('click', () => {
        const profile = store.getBoundProfile(getCtx());
        openNameModal('新建配置', `${profile.name}-副本`, (name) => {
            const ctx = getCtx(); // 弹窗期间上下文可能已变化，重新获取
            const p = store.copyProfile(ctx, profile.id);
            if (!p) { return; }
            p.name = name;
            store.save(ctx);
            if (ctx.getCurrentChatId() && store.bindCurrentChat(ctx, p.id)) {
                macroApi?.invalidateNowCache();
                refreshAll();
                toastOk(`已新建并绑定「${p.name}」`);
            } else {
                refreshAll();
                toastOk(`已新建「${p.name}」（未打开聊天，未绑定）`);
            }
        });
    });

    $('#sttick_profile_rename').addEventListener('click', () => {
        const ctx = getCtx();
        const profile = store.getBoundProfile(ctx);
        openNameModal('重命名配置', profile.name, (name) => {
            profile.name = name;
            store.save(ctx);
            refreshAll();
            toastOk('已重命名');
        });
    });

    $('#sttick_profile_delete').addEventListener('click', () => {
        const ctx = getCtx();
        const root = store.getRoot(ctx);
        const profile = store.getBoundProfile(ctx);
        if (profile.id === root.defaultProfileId) { return; }
        if (!confirm(`确定删除配置「${profile.name}」吗？使用它的聊天将回落到默认配置。`)) { return; }
        store.removeProfile(ctx, profile.id);
        macroApi?.invalidateNowCache();
        refreshAll();
        toastOk('配置已删除');
    });
}

// ---------- 角色范围多选下拉 ----------
function refreshCharDropdown() {
    const ctx = getCtx();
    const profile = store.getBoundProfile(ctx);
    const panel = $('#sttick_char_msdpanel');
    panel.innerHTML = '';
    const chars = Array.isArray(ctx.characters) ? ctx.characters : [];
    chars.forEach((c, i) => {
        if (!c || !c.avatar) { return; }
        const item = document.createElement('label');
        item.className = 'sttick-msd-item';
        const cb = document.createElement('input');
        cb.type = 'checkbox';
        cb.checked = profile.settings.characters.includes(c.avatar);
        cb.addEventListener('change', () => {
            warnIfShared();
            const list = profile.settings.characters;
            const idx = list.indexOf(c.avatar);
            if (cb.checked && idx === -1) { list.push(c.avatar); }
            else if (!cb.checked && idx !== -1) { list.splice(idx, 1); }
            store.save(ctx);
            updateCharLabel();
        });
        const span = document.createElement('span');
        span.textContent = c.name || `角色${i}`;
        item.append(cb, span);
        panel.appendChild(item);
    });
    updateCharLabel();
}

function updateCharLabel() {
    const ctx = getCtx();
    const profile = store.getBoundProfile(ctx);
    const chars = Array.isArray(ctx.characters) ? ctx.characters : [];
    const names = profile.settings.characters
        .map(av => (chars.find(c => c.avatar === av) || {}).name || av)
        .filter(Boolean);
    $('#sttick_char_msdlabel').textContent = names.length ? names.join('、') : '未选择（不生效）';
}

function bindCharDropdown() {
    const btn = $('#sttick_char_msdbtn');
    const panel = $('#sttick_char_msdpanel');
    btn.addEventListener('click', (e) => { e.stopPropagation(); panel.classList.toggle('open'); });
    document.addEventListener('click', (e) => {
        if (!panel.contains(e.target) && e.target !== btn) { panel.classList.remove('open'); }
    });
}

// ---------- 纪念日列表 ----------
const DATE_RE = /^(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;

/** 校验 MM-DD 是真实存在的日期（允许 02-29），用闰年 2024 检验 */
function isRealDate(v) {
    if (!DATE_RE.test(v)) { return false; }
    const [mm, dd] = v.split('-').map(Number);
    const d = new Date(2024, mm - 1, dd);
    return d.getMonth() === mm - 1 && d.getDate() === dd;
}

function refreshAnnivList() {
    const ctx = getCtx();
    const profile = store.getBoundProfile(ctx);
    const listEl = $('#sttick_anniv_list');
    listEl.innerHTML = '';
    for (const item of profile.settings.anniversaries) {
        const row = document.createElement('div');
        row.className = 'sttick-anniv-item';

        const name = document.createElement('input');
        name.type = 'text';
        name.className = 'text_pole sttick-anniv-name';
        name.placeholder = '名称';
        name.value = item.name;
        name.addEventListener('change', () => { warnIfShared(); item.name = name.value; store.save(ctx); });

        const date = document.createElement('input');
        date.type = 'text';
        date.className = 'text_pole sttick-anniv-date';
        date.placeholder = 'MM-DD';
        date.value = item.date;
        date.addEventListener('change', () => {
            const v = date.value.trim();
            if (isRealDate(v)) { warnIfShared(); item.date = v; store.save(ctx); }
            else { date.value = item.date; toastErr('日期格式应为 MM-DD 且真实存在'); }
        });

        const year = document.createElement('input');
        year.type = 'text';
        year.className = 'text_pole sttick-anniv-year';
        year.placeholder = '年份(可选)';
        year.value = item.year ?? '';
        year.addEventListener('change', () => {
            const v = year.value.trim();
            if (v === '' || /^\d{4}$/.test(v)) { warnIfShared(); item.year = v; store.save(ctx); }
            else { year.value = item.year ?? ''; toastErr('年份应为四位数字或留空'); }
        });

        const enabled = document.createElement('input');
        enabled.type = 'checkbox';
        enabled.checked = !!item.enabled;
        enabled.title = '启用';
        enabled.addEventListener('change', () => { warnIfShared(); item.enabled = enabled.checked; store.save(ctx); });

        const del = document.createElement('button');
        del.className = 'sttick-icon-btn';
        del.title = '删除';
        del.innerHTML = '<i class="fa-solid fa-trash-can"></i>';
        del.addEventListener('click', () => {
            warnIfShared();
            const arr = profile.settings.anniversaries;
            const idx = arr.indexOf(item);
            if (idx !== -1) { arr.splice(idx, 1); store.save(ctx); refreshAnnivList(); }
        });

        row.append(name, date, year, enabled, del);
        listEl.appendChild(row);
    }
}

// ---------- 周期提醒 ----------
let cyclePromptCallback = null;

function openCyclePromptModal(item) {
    $('#sttick_cycle_prompt').value = item.prompt;
    cyclePromptCallback = (text) => {
        item.prompt = text;
        store.save(getCtx());
        refreshCycleList();
    };
    $('#sttick_cycle_modal').classList.add('open');
}

function refreshCycleList() {
    const ctx = getCtx();
    const profile = store.getBoundProfile(ctx);
    const listEl = $('#sttick_cycle_list');
    listEl.innerHTML = '';
    for (const item of profile.settings.cycles) {
        const row = document.createElement('div');
        row.className = 'sttick-anniv-item sttick-cycle-item';

        const name = document.createElement('input');
        name.type = 'text';
        name.className = 'text_pole sttick-anniv-name';
        name.placeholder = '名称';
        name.value = item.name;
        name.addEventListener('change', () => { warnIfShared(); item.name = name.value; store.save(ctx); });

        const date = document.createElement('input');
        date.type = 'text';
        date.className = 'text_pole sttick-anniv-date';
        date.placeholder = 'MM-DD';
        date.value = item.date;
        date.addEventListener('change', () => {
            const v = date.value.trim();
            if (isRealDate(v)) { warnIfShared(); item.date = v; clearCycleFired(ctx, item.id); store.save(ctx); }
            else { date.value = item.date; toastErr('日期格式应为 MM-DD 且真实存在'); }
        });

        const period = document.createElement('input');
        period.type = 'number';
        period.min = '1';
        period.className = 'text_pole sttick-num';
        period.value = item.period;
        period.addEventListener('change', () => {
            warnIfShared();
            item.period = clampNumber(period, 1, undefined, true);
            clearCycleFired(ctx, item.id);
            store.save(ctx);
        });

        const unit = document.createElement('select');
        unit.className = 'text_pole sttick-unit';
        for (const [val, label] of [['days', '日'], ['weeks', '周'], ['months', '月']]) {
            const opt = document.createElement('option');
            opt.value = val;
            opt.textContent = label;
            unit.appendChild(opt);
        }
        unit.value = item.unit;
        unit.addEventListener('change', () => { warnIfShared(); item.unit = unit.value; clearCycleFired(ctx, item.id); store.save(ctx); });

        const edit = document.createElement('button');
        edit.className = 'sttick-icon-btn';
        edit.title = '编辑提示词';
        edit.innerHTML = '<i class="fa-solid fa-pen"></i>';
        edit.addEventListener('click', () => openCyclePromptModal(item));

        const del = document.createElement('button');
        del.className = 'sttick-icon-btn';
        del.title = '删除';
        del.innerHTML = '<i class="fa-solid fa-trash-can"></i>';
        del.addEventListener('click', () => {
            warnIfShared();
            const arr = profile.settings.cycles;
            const idx = arr.indexOf(item);
            if (idx !== -1) { arr.splice(idx, 1); clearCycleFired(ctx, item.id); store.save(ctx); refreshCycleList(); }
        });

        const enabled = document.createElement('input');
        enabled.type = 'checkbox';
        enabled.checked = !!item.enabled;
        enabled.title = '启用';
        enabled.addEventListener('change', () => { warnIfShared(); item.enabled = enabled.checked; store.save(ctx); });

        row.append(name, date, period, unit, edit, del, enabled);
        listEl.appendChild(row);
    }
}

function clearCycleFired(ctx, id) {
    const meta = ctx.chatMetadata?.st_tick;
    if (meta?.cycleFired) {
        delete meta.cycleFired[id];
        ctx.saveMetadataDebounced();
    }
}

function bindCycleControls() {
    $('#sttick_cycle_modal').addEventListener('click', (e) => {
        e.stopPropagation(); // 同上：防止关闭扩展面板
        if (e.target.id === 'sttick_cycle_modal') { $('#sttick_cycle_modal').classList.remove('open'); cyclePromptCallback = null; }
    });
    $('#sttick_cycle_modal').addEventListener('mousedown', (e) => e.stopPropagation());
    $('#sttick_cycle_add').addEventListener('click', () => {
        const ctx = getCtx();
        warnIfShared();
        const profile = store.getBoundProfile(ctx);
        store.addCycle(ctx, profile);
        refreshCycleList();
    });
    $('#sttick_cycle_prompt_cancel').addEventListener('click', () => {
        $('#sttick_cycle_modal').classList.remove('open');
        cyclePromptCallback = null;
    });
    $('#sttick_cycle_prompt_ok').addEventListener('click', () => {
        const cb = cyclePromptCallback;
        const text = $('#sttick_cycle_prompt').value;
        $('#sttick_cycle_modal').classList.remove('open');
        cyclePromptCallback = null;
        if (cb) { cb(text); }
    });
}

/** 给"保留在对话中"的 narrator 消息重新挂上淡色样式（刷新/切聊天/加载更多后调用） */
export function applyKeepStyles() {
    const ctx = getCtx();
    const chat = Array.isArray(ctx.chat) ? ctx.chat : [];
    for (let i = 0; i < chat.length; i++) {
        if (!chat[i]?.extra?.st_tickKeep) { continue; }
        const el = document.querySelector(`.mes[mesid="${i}"]`);
        if (el && !el.classList.contains('sttick-keep-msg')) { el.classList.add('sttick-keep-msg'); }
    }
}

// ---------- 预览 ----------
function refreshPreview() {
    const profile = store.getBoundProfile(getCtx());
    $('#sttick_now_preview').textContent = buildNowText(profile.settings, new Date());
}

// ---------- 总刷新 / 初始化 ----------
function refreshAll() {
    const ctx = getCtx();
    const root = store.getRoot(ctx);
    const profile = store.getBoundProfile(ctx);
    const s = profile.settings;

    $('#sttick_enabled').checked = !!root.enabled;
    refreshProfileControls();

    $$('.sttick-now-seg').forEach(cb => { cb.checked = !!s[cb.dataset.key]; });

    $('#sttick_idle_enabled').checked = !!s.idleEnabled;
    $('#sttick_idle_keep').checked = !!s.idleKeepPrompt;
    $('#sttick_idle_day_value').value = s.idleDayValue;
    $('#sttick_idle_day_unit').value = s.idleDayUnit;
    $('#sttick_idle_day_enabled').checked = !!s.idleDayEnabled;
    $('#sttick_idle_night_value').value = s.idleNightValue;
    $('#sttick_idle_night_unit').value = s.idleNightUnit;
    $('#sttick_idle_night_enabled').checked = !!s.idleNightEnabled;
    $('#sttick_probability').value = s.probability;
    $('#sttick_check_interval').value = s.checkIntervalMin;
    $('#sttick_followup_enabled').checked = !!s.followupEnabled;
    $('#sttick_followup_value').value = s.followupValue;
    $('#sttick_followup_unit').value = s.followupUnit;
    $('#sttick_followup_max').value = s.followupMax;

    $('#sttick_idle_prompt').value = s.idlePrompt;
    $('#sttick_idle_night_prompt').value = s.idleNightPrompt;
    $('#sttick_followup_prompt').value = s.followupPrompt;

    $('#sttick_anniv_enabled').checked = !!s.anniversaryEnabled;
    $('#sttick_anniv_keep').checked = !!s.annivKeepPrompt;
    $('#sttick_anniv_prompt').value = s.anniversaryPrompt;

    $('#sttick_cycle_enabled').checked = !!s.cycleEnabled;
    $('#sttick_cycle_keep').checked = !!s.cycleKeepPrompt;

    refreshCharDropdown();
    refreshAnnivList();
    refreshCycleList();
    refreshPreview();
}

function bindAll() {
    $('#sttick_enabled').addEventListener('change', (e) => {
        const ctx = getCtx();
        const root = store.getRoot(ctx);
        root.enabled = e.target.checked;
        store.save(ctx);
        macroApi?.onEnabledChange(root.enabled);
    });

    $$('.sttick-now-seg').forEach(cb => cb.addEventListener('change', () => setSetting(cb.dataset.key, cb.checked)));

    bindCheckbox('#sttick_idle_enabled', 'idleEnabled');
    bindCheckbox('#sttick_idle_keep', 'idleKeepPrompt');
    bindNumberInput('#sttick_idle_day_value', 'idleDayValue', 1);
    bindSelect('#sttick_idle_day_unit', 'idleDayUnit');
    bindCheckbox('#sttick_idle_day_enabled', 'idleDayEnabled');
    bindNumberInput('#sttick_idle_night_value', 'idleNightValue', 1);
    bindSelect('#sttick_idle_night_unit', 'idleNightUnit');
    bindCheckbox('#sttick_idle_night_enabled', 'idleNightEnabled');
    bindNumberInput('#sttick_probability', 'probability', 0, 100);
    bindNumberInput('#sttick_check_interval', 'checkIntervalMin', 1);
    bindCheckbox('#sttick_followup_enabled', 'followupEnabled');
    bindNumberInput('#sttick_followup_value', 'followupValue', 1);
    bindSelect('#sttick_followup_unit', 'followupUnit');
    bindNumberInput('#sttick_followup_max', 'followupMax', 1);
    bindCheckbox('#sttick_anniv_enabled', 'anniversaryEnabled');
    bindCheckbox('#sttick_anniv_keep', 'annivKeepPrompt');
    bindCheckbox('#sttick_cycle_enabled', 'cycleEnabled');
    bindCheckbox('#sttick_cycle_keep', 'cycleKeepPrompt');

    const promptKeys = [
        ['#sttick_idle_prompt', 'idlePrompt'],
        ['#sttick_idle_night_prompt', 'idleNightPrompt'],
        ['#sttick_followup_prompt', 'followupPrompt'],
        ['#sttick_anniv_prompt', 'anniversaryPrompt'],
    ];
    for (const [sel, key] of promptKeys) {
        $(sel).addEventListener('input', (e) => {
            warnIfShared();
            const profile = store.getBoundProfile(getCtx());
            profile.settings[key] = e.target.value;
            debouncedSave();
        });
    }
    $$('.sttick-prompt-save').forEach(btn => btn.addEventListener('click', () => {
        // 提交三个 textarea 当前值后保存（防御性，input 事件通常已写入）
        for (const [sel, key] of promptKeys) {
            store.getBoundProfile(getCtx()).settings[key] = $(sel).value;
        }
        store.save(getCtx());
        toastOk('提示词已保存');
    }));

    bindProfileControls();
    bindCharDropdown();
    bindNameModal();
    bindCycleControls();

    $('#sttick_anniv_add').addEventListener('click', () => {
        const ctx = getCtx();
        warnIfShared();
        const profile = store.getBoundProfile(ctx);
        store.addAnniversary(ctx, profile);
        refreshAnnivList();
    });

    $('#sttick_test_msg').addEventListener('click', async () => {
        if (!executorRef) { return; }
        await executorRef.testMessage();
    });

    setInterval(refreshPreview, 1000);
}

export function initUI(macroApiRef, executor) {
    macroApi = macroApiRef;
    executorRef = executor;
    // 模态框挂到 body：避免内联抽屉的 transform/filter 使 position:fixed 相对抽屉定位
    document.body.appendChild($('#sttick_modal'));
    document.body.appendChild($('#sttick_cycle_modal'));
    bindAll();
    refreshAll();
}

export { refreshAll };
