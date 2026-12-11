'use strict';
'require view';
'require rpc';
'require ui';

var callEvents = rpc.declare({ object: 'dockermort', method: 'events', params: [ 'all' ], expect: {} });

function notify(msg, level) {
	ui.addNotification(null, E('p', {}, msg), level || 'info');
}

var TYPE_CLS = {
	container: 'dm-ev-container',
	image: 'dm-ev-image',
	network: 'dm-ev-network',
	volume: 'dm-ev-volume',
	daemon: 'dm-ev-daemon'
};
function typeLabel(t) {
	return { container: '容器', image: '镜像', network: '网络', volume: '卷', daemon: '守护进程' }[t] || t || '?';
}
function relTime(ts) {
	if (!ts) return '—';
	var diff = Math.floor(Date.now() / 1000 - ts);
	if (diff < 0) diff = 0;
	if (diff < 60) return diff + ' 秒前';
	if (diff < 3600) return Math.floor(diff / 60) + ' 分钟前';
	if (diff < 86400) return Math.floor(diff / 3600) + ' 小时前';
	return Math.floor(diff / 86400) + ' 天前';
}
function absTime(ts) {
	var d = new Date(ts * 1000);
	function p(n) { return n < 10 ? '0' + n : '' + n; }
	return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' +
		p(d.getHours()) + ':' + p(d.getMinutes()) + ':' + p(d.getSeconds());
}

return view.extend({

	// 自研页面没有 CBI 表单，隐藏 LuCI 通用的「保存/应用/重置」底栏
	addFooter: function() { return E([]); },

	render: function() {
		var self = this;
		var curType = '';
		var includeExec = false;
		var query = '';

		var tbody = E('tbody', {});
		var counter = E('span', { 'class': 't' }, [ '事件', E('small', {}, '加载中…') ]);
		var filterBtns = {};

		var chips = [['', '全部'], ['container', '容器'], ['image', '镜像'], ['network', '网络'], ['volume', '卷']];

		function setChip(name) {
			curType = name;
			Object.keys(filterBtns).forEach(function(k) {
				filterBtns[k].classList.toggle('on', k === curType);
			});
			refresh();
		}

		function actionClass(a) {
			a = a || '';
			if (/^(start|start:|start_)/.test(a) || a === 'start') return 'dm-ev-act-start';
			if (/^(die|stop|kill|oom)/.test(a)) return 'dm-ev-act-stop';
			if (/^(create|create:)/.test(a)) return 'dm-ev-act-create';
			if (/^(pull|push|tag|untag|delete|save|load)/.test(a)) return 'dm-ev-act-image';
			return '';
		}

		function matches(ev) {
			if (curType && ev.type !== curType) return false;
			if (query) {
				var hay = ((ev.actor || '') + ' ' + (ev.action || '') + ' ' + (ev.type || '')).toLowerCase();
				if (hay.indexOf(query) < 0) return false;
			}
			return true;
		}

		function renderRows(list) {
			while (tbody.firstChild) tbody.removeChild(tbody.firstChild);
			var shown = 0;
			list.forEach(function(ev) {
				if (!matches(ev)) return;
				shown++;
				var isContainer = ev.type === 'container';
				var tr = E('tr', {}, [
					E('td', { 'class': 'dm-mono', style: 'white-space:nowrap', title: absTime(ev.time) }, relTime(ev.time)),
					E('td', {}, [ E('span', { 'class': 'dm-ev-chip ' + (TYPE_CLS[ev.type] || '') }, typeLabel(ev.type)) ]),
					E('td', { 'class': 'dm-mono ' + actionClass(ev.action) }, ev.action || ''),
					E('td', { 'class': 'dm-mono', style: 'word-break:break-all' },
						isContainer
							? E('a', { 'class': 'dm-link', href: L.url('admin/services/dockermort/container', ev.actor) }, ev.actor || '')
							: (ev.actor || ''))
				]);
				tbody.appendChild(tr);
			});
			if (!shown)
				tbody.appendChild(E('tr', {}, [ E('td', { colspan: 4, 'class': 'dm-dim', style: 'text-align:center;padding:28px' },
					query || curType ? '没有匹配的事件' : '过去 24 小时没有事件') ]));
			var c = counter.querySelector('small');
			if (c) c.textContent = '24h 内 ' + list.length + ' 条' + (query || curType ? '（筛选后 ' + shown + ' 条）' : '');
		}

		var lastEvents = [];
		var refresh = function() {
			callEvents(includeExec).then(function(res) {
				if (res && res.error) { notify('事件获取失败: ' + res.error, 'danger'); return; }
				lastEvents = (res && res.events) || [];
				renderRows(lastEvents);
			}).catch(function(e) { notify('事件获取失败: ' + e, 'danger'); });
		};

		var view = E('div', { 'class': 'dockermort dm-events' }, [
			E('link', { 'rel': 'stylesheet', 'href': L.resource('dockermort/dockermort.css') + '?v=20261204d' }),
			E('style', {},
				'.dm-events .dm-ev-chip{display:inline-block;font-size:10px;font-weight:600;border-radius:5px;padding:1px 7px;border:1px solid transparent}'
				+ '.dm-ev-container{background:var(--dm-ok-bg);color:var(--dm-ok);border-color:var(--dm-ok-line)}'
				+ '.dm-ev-image{background:var(--dm-accent-soft);color:var(--dm-accent);border-color:var(--dm-line)}'
				+ '.dm-ev-network{background:var(--dm-warn-bg);color:var(--dm-warn);border-color:var(--dm-warn-line)}'
				+ '.dm-ev-volume{background:#f3edfb;color:#6d3bd1;border-color:#ddd0f5}'
				+ '.dm-ev-daemon{background:var(--dm-bad-bg);color:var(--dm-bad);border-color:var(--dm-bad-line)}'
				+ '.dm-ev-act-start{color:var(--dm-ok)} .dm-ev-act-stop{color:var(--dm-warn)} .dm-ev-act-create{color:var(--dm-mut)} .dm-ev-act-image{color:var(--dm-accent)}'
				+ '.dm-fchip{font:inherit;font-size:11px;border:1px solid var(--dm-line);background:var(--dm-panel);color:var(--dm-mut);border-radius:999px;padding:3px 12px;cursor:pointer}'
				+ '.dm-fchip.on{background:var(--dm-accent-soft);border-color:var(--dm-accent);color:var(--dm-accent);font-weight:600}'
			),
			E('h2', { style: 'margin:0.4em 0 0.5em;font-size:18px' }, '事件'),
			E('div', { 'class': 'dm-panel' }, [
				E('div', { 'class': 'dm-panel-h' }, [
					counter,
					E('span', { style: 'display:flex;gap:8px;align-items:center' }, [
						E('label', { style: 'display:flex;align-items:center;gap:5px;font-size:11px;color:var(--dm-mut);cursor:pointer' }, [
							E('input', { type: 'checkbox', 'class': 'dm-chk', change: function(ev) { includeExec = ev.target.checked; refresh(); } }),
							'显示健康检查噪声'
						]),
						E('button', { 'class': 'dm-btn', click: refresh }, '刷新')
					])
				]),
				E('div', { style: 'display:flex;gap:6px;padding:8px 14px;border-bottom:1px solid var(--dm-line);flex-wrap:wrap;align-items:center' },
					chips.map(function(c) {
						var b = E('button', { 'class': 'dm-fchip' + (c[0] === '' ? ' on' : ''), click: function() { setChip(c[0]); } }, c[1]);
						filterBtns[c[0]] = b;
						return b;
					}).concat([
						E('input', {
							type: 'text', 'class': 'dm-inp', placeholder: '搜索对象 / 动作…',
							style: 'width:170px;margin-left:auto',
							input: function(ev) { query = ev.target.value.trim().toLowerCase(); renderRows(lastEvents); }
						})
					])
				),
				E('div', { 'class': 'dm-tablewrap' }, [
					E('table', { 'class': 'dm-table' }, [
						E('thead', {}, E('tr', {}, [
							E('th', { style: 'width:110px' }, '时间'),
							E('th', { style: 'width:80px' }, '类型'),
							E('th', { style: 'width:120px' }, '动作'),
							E('th', {}, '对象')
						])),
						tbody
					])
				]),
				E('div', { 'class': 'dm-batchbar' }, [
					E('span', { 'class': 'dm-hint' }, '手动刷新 · 最近 24 小时 · 默认已过滤 exec_* 健康检查噪声')
				])
			])
		]);

		refresh();
		return view;
	}
});
