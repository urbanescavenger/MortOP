'use strict';
'require view';
'require rpc';
'require ui';

var callStatus    = rpc.declare({ object: 'caddy', method: 'status',       expect: {} });
var callGetConfig = rpc.declare({ object: 'caddy', method: 'get_config',  expect: {} });
var callValidate  = rpc.declare({ object: 'caddy', method: 'validate',    params: [ 'config' ], expect: {} });
var callSave      = rpc.declare({ object: 'caddy', method: 'save_config', params: [ 'config' ], expect: {} });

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
		E('span', { style: 'flex:0 0 84px;color:var(--secondary-text-color,#6b7280);font-size:13px' }, label),
		E('span', { style: 'flex:1;word-break:break-all;font-size:13px' }, [ value ])
	]);
}

function preBox(text, maxh) {
	return E('pre', {
		style: 'white-space:pre-wrap;word-break:break-all;background:#111;color:#d4d4d4;padding:10px;'
			+ 'border-radius:6px;font-size:12px;max-height:' + (maxh || 240)
			+ 'px;overflow:auto;margin:0'
	}, [ text || '(空)' ]);
}

function card(children, style) {
	return E('div', {
		'class': 'cbi-section',
		style: 'padding:14px;border:1px solid var(--border-color,#e5e7eb);border-radius:8px;'
			+ 'background:var(--background-color,#fff);' + (style || '')
	}, children);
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
			safe(callGetConfig(), {})
		]);
	},

	render: function(data) {
		var self = this;
		var st = data[0] || {};
		var cfg = data[1] || {};

		this.original = cfg.content || '';

		var ta = E('textarea', {
			id: 'caddy-conf',
			spellcheck: 'false',
			rows: 28,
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

		var editorPanel = card([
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

		var infoPanel = card([
			E('h3', { style: 'margin:0 0 8px;font-size:15px' }, '配置信息'),
			kv('路径', cfg.path || '/etc/caddy/Caddyfile'),
			kv('文件', cfg.exists ? fmtSize(cfg.size) : '不存在'),
			kv('修改时间', fmtTime(cfg.mtime)),
			kv('自动备份', String(st.backups || 0) + ' 个（保留最近 5 份）'),
			kv('服务', st.running ? ('运行中 ' + (st.version || '')) : '已停止'),
			E('div', { style: 'margin-top:10px;font-size:12px;color:var(--secondary-text-color,#6b7280)' },
				'在 SSH/scp 里直接改文件不会自动生效，也不会实时出现在本页；外部修改后刷新页面再编辑。')
		]);

		return E('div', {}, [
			E('h2', { style: 'margin:0.4em 0 0.6em;font-size:18px' }, 'Caddy'),
			E('div', {
				style: 'display:flex;flex-wrap:wrap;gap:16px;align-items:flex-start'
			}, [
				E('div', { style: 'flex:1 1 560px;min-width:320px' }, [ editorPanel ]),
				E('div', { style: 'flex:0 1 320px;min-width:260px' }, [ infoPanel ])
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
				preBox(res.output || '(无输出)', 320),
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
