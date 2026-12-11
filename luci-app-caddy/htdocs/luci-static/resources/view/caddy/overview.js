'use strict';
'require view';
'require rpc';
'require ui';

var callStatus    = rpc.declare({ object: 'caddy', method: 'status',        expect: {} });
var callGetConfig = rpc.declare({ object: 'caddy', method: 'get_config',   expect: {} });
var callValidate  = rpc.declare({ object: 'caddy', method: 'validate',     params: [ 'config' ],  expect: {} });
var callSave      = rpc.declare({ object: 'caddy', method: 'save_config',  params: [ 'config' ],  expect: {} });
var callAction    = rpc.declare({ object: 'caddy', method: 'action',       params: [ 'action' ],  expect: {} });
var callAutoStart = rpc.declare({ object: 'caddy', method: 'set_autostart', params: [ 'enabled' ], expect: {} });
var callLogs      = rpc.declare({ object: 'caddy', method: 'logs',         params: [ 'tail' ],    expect: {} });

function notify(msg, level) {
	ui.addNotification(null, E('p', {}, msg), level || 'info');
}

function fmtSize(n) {
	n = Number(n) || 0;
	if (n >= 1048576) return (n / 1048576).toFixed(1) + ' MB';
	if (n >= 1024) return (n / 1024).toFixed(1) + ' KB';
	return n + ' B';
}

function fmtTime(sec) {
	if (!sec) return '—';
	try { return new Date(Number(sec) * 1000).toLocaleString(); }
	catch (e) { return '—'; }
}

function kv(label, value) {
	return E('div', {
		style: 'display:flex;gap:10px;padding:6px 0;border-bottom:1px solid var(--border-color,#e5e7eb)'
	}, [
		E('span', { style: 'flex:0 0 92px;color:var(--secondary-text-color,#6b7280);font-size:13px' }, label),
		E('span', { style: 'flex:1;word-break:break-all;font-size:13px' }, [ value ])
	]);
}

function dot(ok) {
	return E('span', {
		style: 'display:inline-block;width:8px;height:8px;border-radius:50%;margin-right:6px;background:'
			+ (ok ? '#16a34a' : '#dc2626')
	});
}

function logsText(out) {
	if (out && out.trim() !== '')
		return out;
	return 'syslog 中没有 caddy 日志。\n'
		+ '可能原因：日志已轮转、服务刚启动，或 Caddyfile 里把日志写到了文件'
		+ '（例如 output file /path/access.log），可在配置里查看具体路径。';
}

function preBox(text, maxh) {
	return E('pre', {
		style: 'white-space:pre-wrap;word-break:break-all;background:#111;color:#d4d4d4;padding:10px;'
			+ 'border-radius:6px;font-size:12px;max-height:' + (maxh || 240)
			+ 'px;overflow:auto;margin:0'
	}, [ text || '(空)' ]);
}

return view.extend({

	original: '',

	load: function() {
		function safe(p, dflt) {
			return p.then(function(r) { return r || dflt; })
				.catch(function() { return dflt; });
		}
		return Promise.all([
			safe(callStatus(), {}),
			safe(callGetConfig(), {}),
			safe(callLogs(200), {})
		]);
	},

	render: function(data) {
		var self = this;
		var st = data[0] || {};
		var cfg = data[1] || {};
		var logres = data[2] || {};

		this.original = cfg.content || '';

		/* ---------------- 编辑器 ---------------- */
		var ta = E('textarea', {
			id: 'caddy-conf',
			spellcheck: 'false',
			rows: 26,
			style: 'width:100%;box-sizing:border-box;font-family:ui-monospace,Consolas,monospace;'
				+ 'font-size:12.5px;line-height:1.5;padding:10px;border:1px solid var(--border-color,#d1d5db);'
				+ 'border-radius:6px;background:var(--background-color,#fff);color:inherit;resize:vertical'
		});
		ta.value = this.original;

		var btnSave = E('button', {
			'class': 'btn cbi-button cbi-button-apply',
			style: 'margin-right:8px',
			click: function() { self.save(ta); }
		}, '保存并应用');

		var btnCheck = E('button', {
			'class': 'btn cbi-button',
			style: 'margin-right:8px',
			click: function() { self.check(ta); }
		}, '仅校验');

		var btnDiscard = E('button', {
			'class': 'btn cbi-button',
			click: function() {
				ta.value = self.original;
				notify('已恢复为磁盘上的当前配置', 'info');
			}
		}, '放弃修改');

		var editorPanel = E('div', {
			'class': 'cbi-section',
			style: 'padding:14px;border:1px solid var(--border-color,#e5e7eb);border-radius:8px;'
				+ 'background:var(--background-color,#fff)'
		}, [
			E('h3', { style: 'margin:0 0 6px;font-size:15px' }, [
				'Caddyfile',
				E('small', {
					style: 'font-weight:normal;margin-left:8px;color:var(--secondary-text-color,#6b7280)'
				}, cfg.path || '/etc/caddy/Caddyfile')
			]),
			E('div', {
				style: 'font-size:12px;color:var(--secondary-text-color,#6b7280);margin:0 0 10px'
			}, '保存前会执行 caddy validate，校验失败不会改动现有配置；应用时先尝试 reload，'
				+ 'Caddyfile 里 admin off 时自动 restart；启动失败会自动回滚到上一版。'),
			ta,
			E('div', { style: 'margin-top:10px' }, [ btnSave, btnCheck, btnDiscard ])
		]);

		/* ---------------- 状态 ---------------- */
		var statusRows = [
			kv('运行状态', E('span', {}, [
				dot(!!st.running),
				st.running ? ('运行中' + (st.pid ? ' (pid ' + st.pid + ')' : '')) : '已停止'
			])),
			kv('版本', st.version || '—'),
			kv('二进制', st.binary || '/usr/bin/caddy'),
			kv('模块', (st.modules && st.modules.length)
				? st.modules.join(', ')
				: E('span', { style: 'color:#b45309' }, '未检测到 layer4 / webdav')),
			kv('配置文件', st.config || '/etc/caddy/Caddyfile'),
			kv('文件状态', st.exists ? (fmtSize(st.size) + ' · ' + fmtTime(st.mtime)) : '不存在'),
			kv('备份', String(st.backups || 0) + ' 个')
		];

		if (st.modules && st.modules.length === 0) {
			statusRows.push(E('div', {
				style: 'margin-top:8px;font-size:12px;color:#b45309'
			}, '⚠ 当前 Caddy 二进制可能不含 layer4/webdav 模块，请确认固件里的 caddy 是带模块的版本。'));
		}

		var statusPanel = E('div', {
			'class': 'cbi-section',
			style: 'padding:14px;border:1px solid var(--border-color,#e5e7eb);border-radius:8px;'
				+ 'background:var(--background-color,#fff);margin-bottom:16px'
		}, [
			E('h3', { style: 'margin:0 0 8px;font-size:15px' }, '服务状态'),
			E('div', {}, statusRows)
		]);

		/* ---------------- 服务操作 ---------------- */
		var svcBtn = function(label, act) {
			return E('button', {
				'class': 'btn cbi-button',
				style: 'margin:0 6px 6px 0',
				click: function() {
					callAction(act).then(function(res) {
						res = res || {};
						if (res.ok) {
							notify(label + '成功', 'info');
							setTimeout(function() { window.location.reload(); }, 800);
						} else {
							notify(label + '失败: ' + (res.error || res.output || '未知错误'), 'danger');
						}
					}).catch(function(e) { notify(String(e), 'danger'); });
				}
			}, label);
		};

		var cbAuto = E('input', { type: 'checkbox', style: 'margin-right:6px' });
		cbAuto.checked = !!st.enabled;
		cbAuto.addEventListener('change', function(ev) {
			var want = ev.target.checked;
			callAutoStart(want).then(function(res) {
				res = res || {};
				if (res.ok) {
					notify(res.enabled ? '已启用开机自启' : '已关闭开机自启', 'info');
				} else {
					ev.target.checked = !want;
					notify('切换失败: ' + (res.output || res.error || '未知错误'), 'danger');
				}
			}).catch(function(e) {
				ev.target.checked = !want;
				notify(String(e), 'danger');
			});
		});

		var servicePanel = E('div', {
			'class': 'cbi-section',
			style: 'padding:14px;border:1px solid var(--border-color,#e5e7eb);border-radius:8px;'
				+ 'background:var(--background-color,#fff);margin-bottom:16px'
		}, [
			E('h3', { style: 'margin:0 0 8px;font-size:15px' }, '服务操作'),
			E('div', {}, [
				svcBtn('启动', 'start'),
				svcBtn('停止', 'stop'),
				svcBtn('重启', 'restart')
			]),
			E('label', { style: 'display:flex;align-items:center;font-size:13px;margin-top:4px' }, [
				cbAuto, '开机自启'
			])
		]);

		/* ---------------- 日志 ---------------- */
		var logPre = preBox(logsText(logres.output), 280);
		var logPanel = E('div', {
			'class': 'cbi-section',
			style: 'padding:14px;border:1px solid var(--border-color,#e5e7eb);border-radius:8px;'
				+ 'background:var(--background-color,#fff)'
		}, [
			E('h3', { style: 'margin:0 0 8px;font-size:15px' }, '日志'),
			logPre,
			E('div', { style: 'margin-top:8px' }, [
				E('button', {
					'class': 'btn cbi-button',
					click: function() {
						callLogs(300).then(function(r) {
							logPre.textContent = logsText(r && r.output);
						}).catch(function(e) { notify(String(e), 'danger'); });
					}
				}, '刷新日志')
			])
		]);

		return E('div', {}, [
			E('h2', { style: 'margin:0.4em 0 0.6em;font-size:18px' }, 'Caddy'),
			E('div', {
				style: 'display:flex;flex-wrap:wrap;gap:16px;align-items:flex-start'
			}, [
				E('div', { style: 'flex:1 1 560px;min-width:320px' }, [ editorPanel ]),
				E('div', { style: 'flex:0 1 360px;min-width:280px' }, [
					statusPanel, servicePanel, logPanel
				])
			])
		]);
	},

	check: function(ta) {
		callValidate(ta.value).then(function(res) {
			res = res || {};
			ui.showModal('校验结果', [
				E('p', { style: 'margin-top:0' }, res.ok
					? '✓ caddy validate 通过'
					: '✗ 校验未通过，现有配置未被改动'),
				preBox(res.output || (res.ok ? '(无输出)' : '(无输出)'), 320),
				E('div', { 'class': 'right' }, [
					E('button', { 'class': 'btn', click: ui.hideModal }, '关闭')
				])
			]);
		}).catch(function(e) { notify('校验失败: ' + e, 'danger'); });
	},

	save: function(ta) {
		var self = this;

		if (ta.value === this.original) {
			notify('内容与磁盘上的配置相同，无需保存', 'info');
			return;
		}

		ui.showModal('保存 Caddyfile', [
			E('p', { style: 'margin-top:0' }, '流程：caddy validate → 备份当前文件 → 写入 /etc/caddy/Caddyfile '
				+ '→ 尝试 reload（admin off 时自动 restart）；启动失败会自动回滚。'),
			E('div', { 'class': 'right' }, [
				E('button', { 'class': 'btn', click: ui.hideModal }, '取消'),
				E('button', {
					'class': 'btn cbi-button cbi-button-apply',
					style: 'margin-left:8px',
					click: function() {
						ui.hideModal();
						callSave(ta.value).then(function(res) {
							self.showResult('保存并应用', res, ta);
						}).catch(function(e) {
							notify('保存失败: ' + e, 'danger');
						});
					}
				}, '确认')
			])
		]);
	},

	showResult: function(title, res, ta) {
		res = res || {};

		var text = '';
		if (res.error)  text += '错误: ' + res.error + '\n';
		if (res.note)   text += res.note + '\n';
		if (res.method) text += '应用方式: ' + res.method + '\n';
		if (res.backup) text += '备份: ' + res.backup + '\n';
		if (res.output) text += '\n' + res.output;
		if (res.logs)   text += '\n\n---- 最近日志 ----\n' + res.logs;

		if (res.ok && ta)
			this.original = ta.value;

		ui.showModal(title + (res.ok ? ' — 成功' : ' — 失败'), [
			preBox(text, 380),
			E('div', { 'class': 'right' }, [
				E('button', {
					'class': 'btn cbi-button cbi-button-apply',
					click: function() { ui.hideModal(); window.location.reload(); }
				}, '关闭并刷新')
			])
		]);

		if (res.ok)
			notify('已应用', 'info');
		else
			notify(res.error || '应用失败', 'danger');
	}
});
