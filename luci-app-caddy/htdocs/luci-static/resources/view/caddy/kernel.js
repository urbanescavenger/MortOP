'use strict';
'require view';
'require rpc';
'require ui';

var callCaddyCheck = rpc.declare({ object: 'caddy', method: 'caddy_check', expect: {} });
var callLuciCheck  = rpc.declare({ object: 'caddy', method: 'luci_check',  expect: {} });
var callJobStatus  = rpc.declare({ object: 'caddy', method: 'job_status',  params: [ 'kind' ], expect: {} });
var callJobStart   = rpc.declare({ object: 'caddy', method: 'job_start',   params: [ 'kind', 'url' ], expect: {} });

var STAGES = {
	download: '下载',
	verify: '校验',
	backup: '备份当前版本',
	install: '安装 / 替换',
	restart: '重启并验证',
	rollback: '回滚',
	rpcd: '刷新 LuCI 后端'
};

function notify(msg, level) {
	ui.addNotification(null, E('p', {}, msg), level || 'info');
}

function kv(label, value) {
	return E('div', {
		style: 'display:flex;gap:10px;padding:6px 0;border-bottom:1px solid var(--border-color,#e5e7eb)'
	}, [
		E('span', { style: 'flex:0 0 88px;color:var(--secondary-text-color,#6b7280);font-size:13px' }, label),
		E('span', { style: 'flex:1;word-break:break-all;font-size:13px' }, [ value ])
	]);
}

function card(children, style) {
	return E('div', {
		'class': 'cbi-section',
		style: 'padding:14px;border:1px solid var(--border-color,#e5e7eb);border-radius:8px;'
			+ 'background:var(--background-color,#fff);' + (style || '')
	}, children);
}

function preBox(maxh) {
	return E('pre', {
		style: 'white-space:pre-wrap;word-break:break-all;background:#111;color:#d4d4d4;padding:10px;'
			+ 'border-radius:6px;font-size:12px;max-height:' + (maxh || 220)
			+ 'px;overflow:auto;margin:8px 0 0'
	}, [ '' ]);
}

function jobText(st) {
	if (!st || st.state === 'idle' || !st.state)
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

function fmt(n) {
	return (n === undefined || n === null || n === '') ? '—' : n;
}

return view.extend({

	load: function() {
		function safe(p, dflt) {
			return p.then(function(r) { return r || dflt; })
				.catch(function() { return dflt; });
		}
		return Promise.all([
			safe(callCaddyCheck(), {}),
			safe(callLuciCheck(), {}),
			safe(callJobStatus('caddy'), {}),
			safe(callJobStatus('luci'), {})
		]);
	},

	render: function(data) {
		var self = this;
		var caddyInfo = data[0] || {};
		var luciInfo = data[1] || {};
		var caddyJob = data[2] || {};
		var luciJob = data[3] || {};

		this.luciUrl = luciInfo.url || '';

		/* ---------------- Caddy 升级 ---------------- */
		var cCur = E('code', {}, fmt(caddyInfo.current));
		var cLatest = E('code', {}, fmt(caddyInfo.latest));
		var cArch = E('code', {}, fmt(caddyInfo.arch));

		var cUrl = E('input', {
			type: 'text',
			'class': 'cbi-input-text',
			style: 'width:100%;box-sizing:border-box;font-family:ui-monospace,Consolas,monospace;font-size:11.5px',
			value: caddyInfo.url || ''
		});

		var cState = E('span', { style: 'font-size:13px' }, jobText(caddyJob));
		var cLog = preBox(200);

		var cBtnCheck = E('button', {
			'class': 'btn cbi-button',
			style: 'margin-right:8px',
			click: function() {
				callCaddyCheck().then(function(info) {
					info = info || {};
					cCur.textContent = fmt(info.current);
					cLatest.textContent = fmt(info.latest);
					cArch.textContent = fmt(info.arch);
					if (info.url) cUrl.value = info.url;
					if (info.update_available)
						notify('有新版本可升级：' + info.latest, 'info');
					else
						notify('当前已是最新版本', 'info');
				}).catch(function(e) { notify('检查失败: ' + e, 'danger'); });
			}
		}, '检查最新版');

		var cBtnUp = E('button', {
			'class': 'btn cbi-button cbi-button-apply',
			click: function() {
				var url = cUrl.value.trim();
				if (!/^https?:\/\//.test(url)) {
					notify('下载地址必须是 http(s) URL', 'danger');
					return;
				}
				ui.showModal('升级 Caddy', [
					E('p', { style: 'margin-top:0' }, '将下载新二进制并替换 /usr/bin/caddy，然后重启服务。'
						+ '下载的二进制必须带 layer4 和 webdav 模块；失败会自动回滚到 /usr/bin/caddy.bak。'),
					E('div', { 'class': 'right' }, [
						E('button', { 'class': 'btn', click: ui.hideModal }, '取消'),
						E('button', {
							'class': 'btn cbi-button cbi-button-apply',
							style: 'margin-left:8px',
							click: function() {
								ui.hideModal();
								self.startJob('caddy', url);
							}
						}, '开始升级')
					])
				]);
			}
		}, '下载并升级');

		var caddyJobBox = E('div', {}, [
			E('div', { style: 'font-size:13px;margin-bottom:6px' }, [ '任务状态：', cState ]),
			cLog
		]);

		var caddyCard = card([
			E('h3', { style: 'margin:0 0 8px;font-size:15px' }, 'Caddy 升级'),
			kv('当前版本', cCur),
			kv('最新版本', cLatest),
			kv('架构', cArch),
			E('div', { style: 'margin-top:10px' }, [
				E('div', { style: 'font-size:12px;color:var(--secondary-text-color,#6b7280);margin-bottom:4px' },
					'下载地址（默认取官方门户，已带 layer4@v0.1.2 + webdav）'),
				cUrl
			]),
			E('div', { style: 'margin-top:10px' }, [ cBtnCheck, cBtnUp ]),
			caddyJobBox,
			E('div', { style: 'margin-top:8px;font-size:12px;color:var(--secondary-text-color,#6b7280)' },
				'说明：升级会替换 overlay 里的 /usr/bin/caddy，重启后仍保留；sysupgrade 会恢复为固件自带版本。')
		], 'margin-bottom:16px');

		/* ---------------- LuCI 升级 ---------------- */
		var lCur = E('code', {}, fmt(luciInfo.current));
		var lLatest = E('code', {}, fmt(luciInfo.latest));
		var lState = E('span', { style: 'font-size:13px' }, jobText(luciJob));
		var lLog = preBox(200);

		var lBtnCheck = E('button', {
			'class': 'btn cbi-button',
			style: 'margin-right:8px',
			click: function() {
				callLuciCheck().then(function(info) {
					info = info || {};
					lCur.textContent = fmt(info.current);
					lLatest.textContent = fmt(info.latest);
					self.luciUrl = info.url || self.luciUrl;
					if (info.update_available)
						notify('有新版本可升级：' + info.latest, 'info');
					else
						notify('当前已是最新版本', 'info');
				}).catch(function(e) { notify('检查失败: ' + e, 'danger'); });
			}
		}, '检查更新');

		var lBtnUp = E('button', {
			'class': 'btn cbi-button cbi-button-apply',
			click: function() {
				ui.showModal('升级 LuCI 应用', [
					E('p', { style: 'margin-top:0' }, '将从 GitHub Release 下载 luci-app-caddy 最新 apk，'
						+ '校验 SHA256 后用 apk 安装。安装会重启 rpcd，完成后请刷新页面。'),
					E('div', { 'class': 'right' }, [
						E('button', { 'class': 'btn', click: ui.hideModal }, '取消'),
						E('button', {
							'class': 'btn cbi-button cbi-button-apply',
							style: 'margin-left:8px',
							click: function() {
								ui.hideModal();
								self.startJob('luci', self.luciUrl);
							}
						}, '开始升级')
					])
				]);
			}
		}, '下载并升级');

		var luciCard = card([
			E('h3', { style: 'margin:0 0 8px;font-size:15px' }, 'LuCI 升级'),
			kv('当前版本', lCur),
			kv('最新版本', lLatest),
			kv('升级地址', E('span', { style: 'font-size:11.5px' }, luciInfo.url || '—')),
			E('div', { style: 'margin-top:10px' }, [ lBtnCheck, lBtnUp ]),
			E('div', {}, [
				E('div', { style: 'font-size:13px;margin-bottom:6px' }, [ '任务状态：', lState ]),
				lLog
			]),
			E('div', { style: 'margin-top:8px;font-size:12px;color:var(--secondary-text-color,#6b7280)' },
				'说明：升级包来自本仓库的滚动 Release（caddy-latest），SHA256SUMS 随包发布。升级后页面需要刷新。')
		]);

		/* 保存节点引用，供轮询更新 */
		this.el = {
			caddy: { state: cState, log: cLog, btnUp: cBtnUp, btnCheck: cBtnCheck, cur: cCur, latest: cLatest },
			luci:  { state: lState, log: lLog, btnUp: lBtnUp, btnCheck: lBtnCheck, cur: lCur, latest: lLatest }
		};

		if (caddyJob.running) this.pollJob('caddy');
		if (luciJob.running) this.pollJob('luci');

		return E('div', {}, [
			E('h2', { style: 'margin:0.4em 0 0.6em;font-size:18px' }, 'Caddy'),
			caddyCard,
			luciCard
		]);
	},

	startJob: function(kind, url) {
		var self = this;
		callJobStart(kind, url).then(function(res) {
			res = res || {};
			if (res.error) {
				notify('启动失败: ' + res.error, 'danger');
				return;
			}
			self.setRunning(kind, true);
			self.el[kind].state.textContent = '进行中：准备';
			self.pollJob(kind);
		}).catch(function(e) { notify('启动失败: ' + e, 'danger'); });
	},

	setRunning: function(kind, running) {
		var e = this.el[kind];
		if (!e) return;
		e.btnUp.disabled = running;
		if (e.btnCheck) e.btnCheck.disabled = running;
	},

	pollJob: function(kind) {
		var self = this;
		var e = this.el[kind];
		if (!e) return;

		function tick(retry) {
			callJobStatus(kind).then(function(st) {
				st = st || {};
				e.state.textContent = jobText(st);
				if (st.log) e.log.textContent = st.log;

				if (st.running) {
					self.setRunning(kind, true);
					setTimeout(function() { tick(0); }, 2000);
					return;
				}

				self.setRunning(kind, false);
				if (st.state === 'ok') {
					notify(kind === 'caddy' ? 'Caddy 升级完成' : 'LuCI 应用升级完成，请刷新页面', 'info');
					setTimeout(function() { self.refresh(kind, e); }, 1500);
				} else if (st.state && st.state.indexOf('fail:') === 0) {
					notify('升级失败：' + (st.state.slice(5)), 'danger');
				}
			}).catch(function() {
				/* 升级 LuCI 时 rpcd 会短暂重启，重试即可 */
				if ((retry || 0) < 60)
					setTimeout(function() { tick((retry || 0) + 1); }, 3000);
			});
		}

		tick(0);
	},

	refresh: function(kind, e) {
		var self = this;
		if (kind === 'caddy') {
			callCaddyCheck().then(function(info) {
				info = info || {};
				e.cur.textContent = fmt(info.current);
				e.latest.textContent = fmt(info.latest);
			}).catch(function() {});
		} else {
			callLuciCheck().then(function(info) {
				info = info || {};
				e.cur.textContent = fmt(info.current);
				e.latest.textContent = fmt(info.latest);
				if (info.url) self.luciUrl = info.url;
			}).catch(function() {});
		}
	}
});
