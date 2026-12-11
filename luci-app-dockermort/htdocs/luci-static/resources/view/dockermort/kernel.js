'use strict';
'require view';
'require rpc';
'require ui';

var callSys    = rpc.declare({ object: 'dockermort', method: 'sys_info',       expect: {} });
var callCheck  = rpc.declare({ object: 'dockermort', method: 'luci_check',     expect: {} });
var callStatus = rpc.declare({ object: 'dockermort', method: 'upgrade_status', expect: {} });
var callStart  = rpc.declare({ object: 'dockermort', method: 'upgrade_start',  params: [ 'url' ], expect: {} });

var STAGES = {
	start: '准备',
	download: '下载安装包',
	verify: '校验 SHA256',
	install: '安装 apk',
	rpcd: '刷新 LuCI 后端'
};

function notify(msg, level) {
	ui.addNotification(null, E('p', {}, msg), level || 'info');
}

function fmt(v) {
	return (v === undefined || v === null || v === '') ? '—' : v;
}

function kvRow(label, valueNode) {
	var v = (typeof valueNode === 'string' || typeof valueNode === 'number')
		? E('span', { 'class': 'dm-mono', style: 'word-break:break-all;text-align:right' }, String(valueNode))
		: E('span', { style: 'text-align:right' }, [ valueNode ]);
	return E('div', { 'class': 'dm-kv' }, [ E('span', { 'class': 'k' }, label), E('span', { 'class': 'v' }, [ v ]) ]);
}

function jobText(st) {
	if (!st || !st.state || st.state === 'idle')
		return '空闲';
	if (st.running)
		return '进行中：' + (STAGES[st.stage] || st.stage || '准备');
	if (st.state === 'ok')
		return '完成';
	var m = /^fail:(.*)$/.exec(st.state);
	if (m)
		return '失败：' + (STAGES[m[1]] || m[1]);
	return st.state;
}

return view.extend({

	// 自研页面没有 CBI 表单，隐藏 LuCI 通用的「保存/应用/重置」底栏
	addFooter: function() { return E([]); },

	load: function() {
		function safe(p, dflt) {
			return p.then(function(r) { return r || dflt; })
				.catch(function() { return dflt; });
		}
		return Promise.all([
			safe(callSys(), {}),
			safe(callCheck(), {}),
			safe(callStatus(), {})
		]);
	},

	render: function(data) {
		var self = this;
		var sys = data[0] || {};
		var chk = data[1] || {};
		var job = data[2] || {};

		this.luciUrl = chk.url || '';

		// ---- 系统信息
		var sysPanel = E('div', { 'class': 'dm-panel' }, [
			E('div', { 'class': 'dm-panel-h' }, [ E('span', { 'class': 't' }, '系统信息') ]),
			E('div', { 'class': 'dm-panel-b' }, [
				kvRow('系统版本', fmt(sys.dist)),
				kvRow('内核版本', E('code', { 'class': 'dm-mono' }, fmt(sys.kernel))),
				kvRow('架构', fmt(sys.arch)),
				kvRow('Docker 引擎', fmt(sys.docker))
			])
		]);

		// ---- LuCI 应用升级
		var curEl = E('code', { 'class': 'dm-mono' }, fmt(chk.current));
		var latestEl = E('code', { 'class': 'dm-mono' }, fmt(chk.latest));
		var stateEl = E('span', { 'class': 'dm-dim' }, jobText(job));
		var logEl = E('pre', {
			style: 'white-space:pre-wrap;word-break:break-all;background:#0d1420;color:#c9d6e4;padding:10px;border-radius:10px;font-size:11px;line-height:1.6;max-height:220px;overflow:auto;margin:8px 0 0'
		}, [ job.log || '' ]);

		var btnCheck = E('button', {
			'class': 'dm-btn',
			click: function() {
				callCheck().then(function(info) {
					info = info || {};
					curEl.textContent = fmt(info.current);
					latestEl.textContent = fmt(info.latest);
					self.luciUrl = info.url || self.luciUrl;
					if (info.update_available)
						notify('有新版本可升级: ' + info.latest, 'info');
					else
						notify('当前已是最新版本', 'info');
				}).catch(function(e) { notify('检查失败: ' + e, 'danger'); });
			}
		}, '检查更新');

		var btnUp = E('button', {
			'class': 'dm-btn dm-btn-pri',
			click: function() {
				var url = self.luciUrl;
				if (!/^https?:\/\//.test(url)) {
					notify('升级地址无效，请先检查更新', 'danger');
					return;
				}
				ui.showModal('升级 luci-app-dockermort', [
					E('p', { style: 'margin-top:0' }, '将从 GitHub Release(dockermort-latest)下载最新 apk，'
						+ '校验 SHA256 后用 apk 安装，然后刷新 rpcd。安装失败不会影响现有页面，完成后刷新页面生效。'),
					E('div', { 'class': 'right' }, [
						E('button', { 'class': 'btn', click: ui.hideModal }, '取消'),
						E('button', {
							'class': 'btn cbi-button cbi-button-apply',
							style: 'margin-left:8px',
							click: function() {
								ui.hideModal();
								self.startJob(url);
							}
						}, '开始升级')
					])
				]);
			}
		}, '下载并升级');

		var upgradePanel = E('div', { 'class': 'dm-panel' }, [
			E('div', { 'class': 'dm-panel-h' }, [ E('span', { 'class': 't' }, [ 'LuCI 应用升级', E('small', {}, 'luci-app-dockermort') ]) ]),
			E('div', { 'class': 'dm-panel-b' }, [
				kvRow('当前版本', curEl),
				kvRow('最新版本', latestEl),
				kvRow('升级通道', E('span', { style: 'font-size:11px;word-break:break-all' }, chk.url || '—')),
				E('div', { 'class': 'dm-btn-row', style: 'display:flex;gap:8px;margin-top:10px' }, [ btnCheck, btnUp ]),
				E('div', { 'style': 'margin-top:12px;font-size:12px' }, [ '任务状态：', stateEl ]),
				logEl,
				E('div', { 'class': 'dm-dim', style: 'margin-top:8px;font-size:11px' },
					'包来自本仓库滚动 Release(dockermort-latest)，产物由 CI 在每次推送后更新；SHA256SUMS 随包发布，校验失败会自动中止。')
			])
		]);

		this.el = { cur: curEl, latest: latestEl, state: stateEl, log: logEl, btnUp: btnUp, btnCheck: btnCheck };

		if (job.running) this.pollJob();

		return E('div', { 'class': 'dockermort' }, [
			E('link', { 'rel': 'stylesheet', 'href': L.resource('dockermort/dockermort.css') + '?v=20261211b' }),
			E('h2', { style: 'margin:0.4em 0 0.6em;font-size:18px' }, '内核'),
			sysPanel,
			upgradePanel
		]);
	},

	startJob: function(url) {
		var self = this;
		callStart(url).then(function(res) {
			res = res || {};
			if (res.error) {
				notify('启动失败: ' + res.error, 'danger');
				return;
			}
			self.setRunning(true);
			self.el.state.textContent = '进行中：准备';
			self.pollJob();
		}).catch(function(e) { notify('启动失败: ' + e, 'danger'); });
	},

	setRunning: function(running) {
		if (!this.el) return;
		this.el.btnUp.disabled = running;
		if (this.el.btnCheck) this.el.btnCheck.disabled = running;
	},

	pollJob: function() {
		var self = this;
		if (!this.el) return;

		function tick(retry) {
			callStatus().then(function(st) {
				st = st || {};
				self.el.state.textContent = jobText(st);
				if (st.log) self.el.log.textContent = st.log;

				if (st.running) {
					self.setRunning(true);
					setTimeout(function() { tick(0); }, 2000);
					return;
				}

				self.setRunning(false);
				if (st.state === 'ok') {
					notify('luci-app-dockermort 升级完成，请刷新页面', 'info');
					callCheck().then(function(info) {
						info = info || {};
						self.el.cur.textContent = fmt(info.current);
						self.el.latest.textContent = fmt(info.latest);
					}).catch(function() {});
				} else if (st.state && st.state.indexOf('fail:') === 0) {
					notify('升级失败：' + (st.state.slice(5)), 'danger');
				}
			}).catch(function() {
				/* 安装后 rpcd 会短暂重启，重试即可 */
				if ((retry || 0) < 60)
					setTimeout(function() { tick((retry || 0) + 1); }, 3000);
			});
		}

		tick(0);
	}
});
