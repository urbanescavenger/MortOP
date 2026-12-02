'use strict';

/* 猫棒管理控制台前端。所有数据来自 /cgi-bin/api（ucode CGI）。 */

const $ = (sel, root) => (root || document).querySelector(sel);
const $$ = (sel, root) => Array.from((root || document).querySelectorAll(sel));

const RAW_TARGETS = [
	['status', 'PON 状态'], ['cap', '能力/注册信息'], ['optical', '光模块诊断'],
	['optical_info', 'SFP 详细'], ['alarms', '活动告警'], ['fec', 'FEC 统计'],
	['gem', 'GEM 状态'], ['gem_stats', 'GEM 统计'], ['gem_ds', 'GEM DS'], ['gem_us', 'GEM US'],
	['eth_ds', 'ETH DS 统计'], ['eth_us', 'ETH US 统计'], ['gtc', 'GTC 信息'],
	['power_save', '省电状态'], ['psm', 'PSM'], ['alloc_stats', 'Alloc 统计'],
	['ploam_ds', 'PLOAM DS'], ['ploam_us', 'PLOAM US'], ['cqm', 'CQM'],
	['datapath_ports', 'DP 端口'], ['datapath_qos', 'DP QoS'],
	['pp4_buffers', 'PPv4 缓冲'], ['pp4_pps', 'PPv4 PPS'], ['pp4_stats', 'PPv4 统计'],
	['pp4_qstats', 'PPv4 队列统计'], ['vlans/extvlans', '外部 VLAN']
];

const state = {
	csrf: null,
	user: null,
	openAccess: false,
	tab: 'overview',
	pollTimer: null,
	logTimer: null,
	lastOverview: null
};

function el(tag, attrs, ...children) {
	const node = document.createElement(tag);
	if (attrs) {
		for (const [k, v] of Object.entries(attrs)) {
			if (k === 'class') node.className = v;
			else if (k.startsWith('on') && typeof v === 'function') node.addEventListener(k.slice(2), v);
			else if (v != null) node.setAttribute(k, v);
		}
	}
	for (const child of children.flat()) {
		if (child == null) continue;
		node.append(child.nodeType ? child : document.createTextNode(String(child)));
	}
	return node;
}

function fmtBytes(n) {
	const u = ['B', 'KB', 'MB', 'GB'];
	let v = +n || 0, i = 0;
	while (v >= 1024 && i < u.length - 1) { v /= 1024; i++; }
	return (i >= 2 ? v.toFixed(1) : Math.round(v)) + ' ' + u[i];
}

function fmtUptime(sec) {
	sec = Math.floor(+sec || 0);
	const d = Math.floor(sec / 86400), h = Math.floor((sec % 86400) / 3600), m = Math.floor((sec % 3600) / 60);
	if (d > 0) return d + '天 ' + h + '时';
	if (h > 0) return h + '时 ' + m + '分';
	return m + '分钟';
}

async function api(action, params, opts) {
	opts = opts || {};
	const qs = new URLSearchParams();
	qs.set('action', action);
	for (const [k, v] of Object.entries(params || {})) qs.set(k, v);
	if (state.csrf && opts.method === 'POST') qs.set('csrf', state.csrf);

	const resp = await fetch('cgi-bin/api?' + qs.toString(), {
		method: opts.method || 'GET',
		headers: opts.body ? { 'Content-Type': 'application/json' } : {},
		body: opts.body ? JSON.stringify(opts.body) : undefined,
		cache: 'no-store'
	});

	let data = null;
	try { data = await resp.json(); } catch (e) { /* keep null */ }

	if (resp.status === 401) {
		showAuth(false);
		throw new Error((data && data.error) || '未登录');
	}

	return data;
}

/* ── auth screens ───────────────────────────────────────────── */

function showAuth(setup, message) {
	$('#auth-modal').hidden = false;
	$('#app').hidden = true;
	$('#auth-title').textContent = setup ? '创建管理员账号' : '登录猫棒控制台';
	$('#auth-hint').textContent = setup ? '首次使用，请设置控制台管理员账号。' : '使用控制台账号登录（不是猫棒本身的账号）。';
	$('#auth-submit').textContent = setup ? '创建并进入' : '登录';
	$('#auth-confirm-row').hidden = !setup;
	$('#auth-pass2').required = !!setup;
	$('#auth-pass').autocomplete = setup ? 'new-password' : 'current-password';
	const err = $('#auth-error');
	err.hidden = !message;
	err.textContent = message || '';
	$('#auth-user').focus();
	$('#auth-form').dataset.mode = setup ? 'setup' : 'login';
}

async function boot() {
	try {
		const hello = await api('hello');
		if (hello && hello.ok) {
			const d = hello.data;
			$('#subtitle').textContent = '8311 GPON SFP · ' + (d.host || '');
			if (d.open || d.authenticated) {
				state.csrf = d.csrf || null;
				state.user = d.user || '';
				state.openAccess = !!d.open;
				if (state.openAccess)
					$('#btn-logout').hidden = true;
				return showApp();
			}
			return showAuth(false);
		}
		throw new Error((hello && hello.error) || '控制台后端无响应');
	} catch (e) {
		showAuth(false, '无法连接控制台后端：' + e.message);
	}
}

async function onAuthSubmit(ev) {
	ev.preventDefault();
	const mode = $('#auth-form').dataset.mode;
	const user = $('#auth-user').value.trim();
	const pass = $('#auth-pass').value;
	const err = $('#auth-error');
	err.hidden = true;

	if (mode === 'setup' && pass !== $('#auth-pass2').value) {
		err.textContent = '两次输入的密码不一致';
		err.hidden = false;
		return;
	}

	const action = mode === 'setup' ? 'setup' : 'login';
	try {
		const resp = await fetch('cgi-bin/api?action=' + action, {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({ user, password: pass })
		});
		const data = await resp.json();

		if (!data.ok) {
			err.textContent = data.error || '登录失败';
			err.hidden = false;
			return;
		}

		state.csrf = data.data.csrf;
		state.user = data.data.user;
		$('#auth-pass').value = '';
		$('#auth-pass2').value = '';
		showApp();
	} catch (e) {
		err.textContent = '请求失败：' + e.message;
		err.hidden = false;
	}
}

function showApp() {
	$('#auth-modal').hidden = true;
	$('#app').hidden = false;
	refreshOverview();
	startPolling();
}

function startPolling() {
	clearInterval(state.pollTimer);
	state.pollTimer = setInterval(() => {
		if (document.hidden) return;
		if (state.tab === 'overview' || state.tab === 'optical') refreshOverview();
	}, 10000);
}

/* ── overview ─────────────────────────────────────────────── */

function rxColor(dbm) {
	if (dbm == null) return '';
	if (dbm >= -22) return '';
	if (dbm >= -27) return 'warn';
	return 'bad';
}

function renderOverview(d) {
	const banner = $('#offline-banner');

	if (d.reachable === false || d.error) {
		banner.hidden = false;
		$('#offline-detail').textContent = d.error || '无法连接猫棒';
		setStickDot('bad', '猫棒不可达');
		$('#subtitle').textContent = 'GPON SFP · ' + (d.host || '?');
		return;
	}

	banner.hidden = true;
	setStickDot('ok', '猫棒在线');

	const b = d.board || {}, info = d.info || {}, pon = d.pon || {}, fec = d.fec || {};
	const opt = d.optical || {}, sfp = d.sfp || {}, cap = d.cap || {};

	// header
	$('#subtitle').textContent = (b.model || 'PRX126') + ' · ' + (b.hostname || '');

	// RX power hero
	const rx = opt.rx_dbm;
	$('#rx-value').textContent = rx == null ? '--' : rx.toFixed(2);
	const rxCls = rxColor(rx);
	$('#rx-value').className = 'rx-value' + (rxCls ? ' ' + rxCls : '');
	$('#tx-power').textContent = opt.tx_dbm != null ? opt.tx_dbm.toFixed(2) + ' dBm' : '--';
	$('#bias').textContent = opt.bias_ma != null ? opt.bias_ma.toFixed(2) + ' mA' : '--';
	$('#temp').textContent = opt.temperature_c != null ? opt.temperature_c.toFixed(0) + ' ℃' : '--';
	$('#volt').textContent = opt.voltage_v != null ? opt.voltage_v.toFixed(2) + ' V' : '--';
	const pct = rx == null ? 0 : Math.max(0, Math.min(100, (rx + 30) / 20 * 100));
	$('#rx-bar-fill').style.width = pct.toFixed(1) + '%';

	// PON
	$('#ploam').textContent = pon['PON PLOAM Status'] || '--';
	$('#pon-fw').textContent = pon['PON IP FW version'] || '--';
	$('#pon-hw').textContent = pon['PON IP HW version'] || '--';
	$('#pon-sw').textContent = pon['PON IP SW version'] || '--';
	$('#fec-state').textContent = (pon['FEC upstream'] || '?') + ' / ' + (pon['FEC downstream'] || '?');
	$('#onu-auth').textContent = pon['ONU Authentication Status'] ?? '--';

	// system
	$('#m-model').textContent = b.model || '--';
	$('#m-fw').textContent = (b.release && b.release.version) ? b.release.version : '--';
	$('#m-host').textContent = b.hostname || '--';
	$('#m-uptime').textContent = fmtUptime(info.uptime);
	$('#m-load').textContent = Array.isArray(info.load) ? info.load.map(x => (x / 65536).toFixed(2)).join(' / ') : '--';
	if (info.memory) {
		const total = info.memory.total || 0, free = (info.memory.free || 0) + (info.memory.cached || 0) + (info.memory.buffered || 0);
		$('#m-mem').textContent = fmtBytes(total - free) + ' / ' + fmtBytes(total);
	}

	// SFP
	$('#sfp-vendor').textContent = sfp.vendor || '--';
	$('#sfp-part').textContent = sfp.part || '--';
	$('#sfp-sn').textContent = sfp.serial || '--';
	$('#sfp-date').textContent = sfp.date || '--';
	$('#sfp-wave').textContent = sfp.wavelength || '--';

	// FEC counters
	$('#fec-corrected').textContent = fmtNum(fec.corrected);
	$('#fec-uncorrected').textContent = fmtNum(fec.uncorrected);
	$('#fec-bip').textContent = fmtNum(fec.bip);
	$('#fec-es').textContent = fmtNum(fec.errored_seconds);

	// alarms
	const box = $('#alarm-list');
	box.textContent = '';
	const alarms = d.alarms || [];
	if (alarms.length === 0) {
		box.append(el('div', { class: 'alarm-ok' }, '无活动告警 ✓'));
	} else {
		for (const a of alarms) box.append(el('div', { class: 'alarm-item' }, a));
	}
}

function fmtNum(n) {
	if (n == null) return '--';
	return Number(n).toLocaleString('en-US');
}

function setStickDot(kind, text) {
	const dot = $('#stick-dot');
	dot.className = 'dot ' + kind;
	$('#stick-text').textContent = text;
}

async function refreshOverview() {
	try {
		const resp = await api('overview');
		if (resp && resp.ok) {
			state.lastOverview = resp.data;
			renderOverview(resp.data);
			renderOpticalTables(resp.data);
			renderPonTables(resp.data);
		} else {
			throw new Error((resp && resp.error) || '读取失败');
		}
	} catch (e) {
		$('#offline-banner').hidden = false;
		$('#offline-detail').textContent = e.message;
		setStickDot('bad', '读取失败');
	}
}

/* ── tables ───────────────────────────────────────────────── */

function kvRows(obj) {
	const frag = document.createDocumentFragment();
	const keys = Object.keys(obj || {});
	if (keys.length === 0) {
		frag.append(el('div', { class: 'muted' }, '无数据'));
		return frag;
	}
	for (const k of keys) {
		frag.append(el('div', { class: 'kv' }, [el('span', {}, k), el('b', { class: 'mono' }, String(obj[k]))]));
	}
	return frag;
}

function renderOpticalTables(d) {
	const opt = $('#optical-table');
	opt.textContent = '';
	opt.append(kvRows((d.optical && d.optical.raw) || {}));
	const sfp = $('#sfp-table');
	sfp.textContent = '';
	sfp.append(kvRows((d.sfp && d.sfp.raw) || {}));
}

function renderPonTables(d) {
	const cap = $('#cap-table');
	cap.textContent = '';
	cap.append(kvRows(d.cap || {}));
	const pon = $('#pon-table');
	pon.textContent = '';
	const merged = Object.assign({}, d.pon || {}, (d.fec && d.fec.raw) || {});
	pon.append(kvRows(merged));
}

/* ── raw views ─────────────────────────────────────────────── */

function initRawSelect() {
	const sel = $('#raw-select');
	for (const [value, label] of RAW_TARGETS) {
		sel.append(el('option', { value }, label + ' (' + value + ')'));
	}
	$('#raw-load').addEventListener('click', loadRaw);
}

async function loadRaw() {
	const target = $('#raw-select').value;
	const out = $('#raw-output');
	out.textContent = '加载中…';
	const resp = await api('raw', { target });
	if (resp && resp.ok) out.textContent = resp.data.text || '(空)';
	else out.textContent = '错误: ' + ((resp && resp.error) || '未知错误');
}

/* ── logs ──────────────────────────────────────────────────── */

let logsCache = '';

async function loadLogs() {
	const out = $('#log-output');
	const source = $('#log-source').value;
	out.textContent = '加载中…';

	const resp = await api('logs', { log: source });
	if (!resp || !resp.ok) {
		out.textContent = '错误: ' + ((resp && resp.error) || '读取失败');
		return;
	}
	logsCache = resp.data.text || '';
	renderLogs();
}

function renderLogs() {
	const filter = $('#log-filter').value.trim().toLowerCase();
	let text = logsCache;
	if (filter) {
		text = text.split('\n').filter(l => l.toLowerCase().includes(filter)).join('\n');
	}
	const out = $('#log-output');
	const atBottom = out.scrollHeight - out.scrollTop - out.clientHeight < 40;
	out.textContent = text || '(无匹配日志)';
	if (atBottom) out.scrollTop = out.scrollHeight;
}

function initLogs() {
	$('#log-refresh').addEventListener('click', loadLogs);
	$('#log-source').addEventListener('change', loadLogs);
	$('#log-filter').addEventListener('input', renderLogs);
	$('#log-auto').addEventListener('change', (ev) => {
		clearInterval(state.logTimer);
		state.logTimer = ev.target.checked ? setInterval(loadLogs, 5000) : null;
	});
}

/* ── actions ───────────────────────────────────────────────── */

function initActions() {
	$('#btn-reboot').addEventListener('click', async () => {
		if (!confirm('确定重启猫棒？PPPoE 会短暂掉线，IPTV/网络会中断约 30–60 秒。')) return;
		const btn = $('#btn-reboot');
		btn.disabled = true;
		btn.textContent = '重启中…';
		try {
			const resp = await api('reboot', {}, { method: 'POST', body: {} });
			if (resp && resp.ok) {
				alert('已发送重启指令。猫棒重启期间本页会显示“不可达”，恢复后自动恢复。');
				setTimeout(refreshOverview, 25000);
			} else {
				alert('重启失败: ' + ((resp && resp.error) || '未知错误'));
			}
		} catch (e) {
			alert('请求失败: ' + e.message);
		} finally {
			btn.disabled = false;
			btn.textContent = '重启';
		}
	});

	$('#btn-open-stick').addEventListener('click', () => {
		const host = (state.lastOverview && state.lastOverview.host) || '192.168.11.1';
		window.open('https://' + host + '/', '_blank', 'noopener');
	});
}

/* ── 8311 原生配置（读/写 /cgi-bin/luci/admin/8311） ─────────────────── */

const cfgState = {
	loaded: false,
	fields: [],
	tab: 'pon',
	controls: {},   // key -> element
	initial: {},    // key -> string value ('1'/'0' for checkbox)
	dirty: new Set()
};

function cfgToast(msg, kind) {
	const t = document.createElement('div');
	t.className = 'cfg-toast' + (kind === 'warn' ? ' warn' : '');
	t.textContent = msg;
	document.body.append(t);
	setTimeout(function () { t.remove(); }, 6000);
}

function cfgFieldControl(f) {
	if (f.type === 'checkbox') {
		const input = el('input', { type: 'checkbox', class: 'cfg-check', id: 'cfg-' + f.key });
		input.checked = f.value === '1';
		return input;
	}
	if (f.type === 'select') {
		const sel = el('select', { class: 'cfg-select', id: 'cfg-' + f.key });
		const opts = (f.options || []).slice();
		// 固件里“未设置（用默认值）”在 select 上不标记 selected：补一个占位项，避免误写
		if (!opts.some(function (o) { return o.value === f.value; })) {
			const label = (f.value == null || f.value === '') ? '（默认/未设置）' : f.value;
			opts.unshift({ value: f.value || '', label: label });
		}
		for (const o of opts) {
			const opt = el('option', { value: o.value }, o.label);
			if (o.value === f.value) opt.selected = true;
			sel.append(opt);
		}
		return sel;
	}
	const input = el('input', {
		type: f.type === 'number' ? 'number' : 'text',
		class: 'cfg-input',
		id: 'cfg-' + f.key,
		value: f.value == null ? '' : String(f.value),
		autocomplete: 'off',
		spellcheck: 'false'
	});
	if (f.maxlength) input.maxLength = f.maxlength;
	if (f.pattern) input.pattern = f.pattern;
	if (f.min != null) input.min = f.min;
	if (f.max != null) input.max = f.max;
	return input;
}

function cfgReadControl(f) {
	const c = cfgState.controls[f.key];
	if (!c) return null;
	if (f.type === 'checkbox') return c.checked ? '1' : '0';
	return c.value;
}

function cfgUpdateDepends(changedKey) {
	for (const f of cfgState.fields) {
		if (!f.depends || f.depends.id !== changedKey) continue;
		const parent = cfgState.controls[f.depends.id];
		const parentVal = parent ? (parent.type === 'checkbox' ? (parent.checked ? '1' : '0') : parent.value) : '';
		const visible = f.depends.values.map(String).includes(String(parentVal));
		const row = document.getElementById('cfg-row-' + f.key);
		if (row) row.classList.toggle('hidden', !visible);
	}
}

function cfgRefreshDirty() {
	cfgState.dirty.clear();
	for (const f of cfgState.fields) {
		const cur = cfgReadControl(f);
		if (cur !== cfgState.initial[f.key]) {
			cfgState.dirty.add(f.key);
			cfgState.controls[f.key].classList.add('dirty');
		} else {
			cfgState.controls[f.key].classList.remove('dirty');
		}
	}
	const bar = $('#cfg-savebar');
	const n = cfgState.dirty.size;
	bar.hidden = n === 0;
	$('#cfg-dirty-text').textContent = '有 ' + n + ' 处未保存的修改';
}

function renderConfigFields(tab) {
	const box = $('#cfg-fields');
	box.textContent = '';
	cfgState.controls = {};
	for (const f of cfgState.fields) {
		if (f.tab !== tab) continue;
		const row = el('div', { class: 'cfg-row' + (f.identity ? ' identity' : ''), id: 'cfg-row-' + f.key });
		const left = el('div', { class: 'cfg-label' }, [
			document.createTextNode(f.label),
			f.label_en && f.label_en !== f.label ? el('span', { class: 'en' }, f.label_en) : null,
			f.desc ? el('div', { class: 'cfg-desc' }, f.desc) : null
		]);
		const ctrl = cfgFieldControl(f);
		row.append(left, ctrl);
		box.append(row);
		cfgState.controls[f.key] = ctrl;
		cfgState.initial[f.key] = f.type === 'checkbox' ? (f.value === '1' ? '1' : '0') : (f.value == null ? '' : String(f.value));
		ctrl.addEventListener('change', function () { cfgUpdateDepends(f.key); cfgRefreshDirty(); });
		ctrl.addEventListener('input', function () { cfgRefreshDirty(); });
	}
	// apply dependency visibility for this tab
	for (const f of cfgState.fields) {
		if (f.tab === tab && f.depends) cfgUpdateDepends(f.depends.id);
	}
	cfgRefreshDirty();
}

function renderConfigTabs(tabs) {
	const bar = $('#cfg-tabs');
	bar.textContent = '';
	const all = (tabs || []).concat([{ id: 'hook', label: 'Hook 脚本' }]);
	for (const t of all) {
		const b = el('button', {
			type: 'button',
			class: 'cfg-subtab' + (t.id === cfgState.tab ? ' active' : ''),
			'data-tab': t.id
		}, t.label);
		b.addEventListener('click', function () {
			cfgState.tab = t.id;
			$$('.cfg-subtab', bar).forEach(function (x) { x.classList.toggle('active', x.dataset.tab === t.id); });
			const isHook = t.id === 'hook';
			$('#cfg-hook-wrap').hidden = !isHook;
			$('#cfg-fields').hidden = isHook;
			$('#cfg-savebar').hidden = isHook || cfgState.dirty.size === 0;
			if (isHook) loadHook();
			else renderConfigFields(t.id);
		});
		bar.append(b);
	}
}

async function loadConfig() {
	$('#cfg-offline').hidden = true;
	$('#cfg-fields').textContent = '';
	const resp = await api('config_get');
	if (!resp || !resp.ok) {
		$('#cfg-offline').hidden = false;
		$('#cfg-savebar').hidden = true;
		$('#cfg-fields').textContent = '';
		return;
	}
	cfgState.fields = resp.data.fields || [];
	cfgState.loaded = true;
	renderConfigTabs(resp.data.tabs);
	if (cfgState.tab === 'hook') {
		$('#cfg-hook-wrap').hidden = false;
		$('#cfg-fields').hidden = true;
		loadHook();
	} else {
		$('#cfg-hook-wrap').hidden = true;
		$('#cfg-fields').hidden = false;
		renderConfigFields(cfgState.tab);
	}
}

async function saveConfig() {
	const changed = Array.from(cfgState.dirty);
	if (changed.length === 0) return;
	const identity = changed.filter(function (k) {
		const f = cfgState.fields.find(function (x) { return x.key === k; });
		return f && f.identity;
	});
	if (identity.length > 0) {
		const labels = identity.map(function (k) {
			const f = cfgState.fields.find(function (x) { return x.key === k; });
			return f ? f.label : k;
		}).join('、');
		if (!confirm('你修改了 PON 身份相关字段：\n' + labels + '\n\n错误的身份参数可能导致 OLT 侧重新认证、宽带掉线，甚至需要运营商重新开通。确定继续？'))
			return;
	}
	// 8311 固件的保存语义：POST 中缺失的字段会被清成默认值，因此必须像浏览器
	// 一样提交全部字段（勾选框不勾选则整个字段省略）。
	const values = {};
	for (const f of cfgState.fields) {
		const v = cfgReadControl(f);
		if (f.type === 'checkbox' && v !== '1') continue;
		values[f.key] = v;
	}
	const btn = $('#cfg-save');
	btn.disabled = true;
	btn.textContent = '保存中…';
	try {
		const resp = await api('config_set', {}, { method: 'POST', body: { values: values } });
		if (!resp || !resp.ok) throw new Error((resp && resp.error) || '保存失败');
		cfgToast('已保存 ' + changed.length + ' 处修改' + (identity.length ? '；PON 身份字段变更后通常需要重启猫棒生效' : ''), identity.length ? 'warn' : undefined);
		cfgState.dirty.clear();
		await loadConfig();
	} catch (e) {
		cfgToast('保存失败：' + e.message, 'warn');
	} finally {
		btn.disabled = false;
		btn.textContent = '保存到猫棒';
	}
}

async function loadHook() {
	const ta = $('#cfg-hook');
	ta.value = '加载中…';
	const resp = await api('hook_get');
	ta.value = (resp && resp.ok) ? (resp.data.text || '') : ('读取失败：' + ((resp && resp.error) || '未知错误'));
}

async function saveHook() {
	const ta = $('#cfg-hook');
	const btn = $('#cfg-hook-save');
	btn.disabled = true;
	try {
		const resp = await api('hook_set', {}, { method: 'POST', body: { content: ta.value } });
		cfgToast(resp && resp.ok ? 'Hook 脚本已保存' : '保存失败', resp && resp.ok ? undefined : 'warn');
	} catch (e) {
		cfgToast('保存失败：' + e.message, 'warn');
	} finally {
		btn.disabled = false;
	}
}

function initConfig() {
	$('#cfg-reload').addEventListener('click', loadConfig);
	$('#cfg-save').addEventListener('click', saveConfig);
	$('#cfg-discard').addEventListener('click', loadConfig);
	$('#cfg-hook-save').addEventListener('click', saveHook);
	$('#cfg-hook-reload').addEventListener('click', loadHook);
}

/* ── tabs ─────────────────────────────────────────────────── */

function initTabs() {
	$('#tabs').addEventListener('click', (ev) => {
		const btn = ev.target.closest('.tab');
		if (!btn) return;
		state.tab = btn.dataset.tab;
		$$('.tab').forEach(t => t.classList.toggle('active', t === btn));
		$$('.tabpanel').forEach(p => { p.hidden = p.id !== 'tab-' + state.tab; });
		if (state.tab === 'logs' && !logsCache) loadLogs();
		if (state.tab === 'config' && !cfgState.loaded) loadConfig();
	});
}

/* ── boot ─────────────────────────────────────────────────── */

$('#auth-form').addEventListener('submit', onAuthSubmit);
$('#btn-logout').addEventListener('click', async () => {
	try { await api('logout', {}, { method: 'POST', body: {} }); } catch (e) { /* ignore */ }
	location.reload();
});
$('#btn-refresh').addEventListener('click', refreshOverview);

initTabs();
initRawSelect();
initLogs();
initActions();
initConfig();
boot();
