'use strict';
'require view';
'require rpc';
'require ui';
'require poll';

// shared compact table styling (passwall-style density)
var COMPACT_CSS = '.dockermort .cbi-section { overflow-x:auto; -webkit-overflow-scrolling:touch; }'
	+ '.dockermort table.table { width:100%; min-width:640px; table-layout:auto; }'
	+ '.dockermort table.table td, .dockermort table.table th {'
	+ '  padding:3px 8px !important; font-size:12px !important; vertical-align:middle;'
	+ '  white-space:nowrap;'
	+ '}'
	+ '.dockermort .cbi-button { padding:1px 8px !important; font-size:11px !important; line-height:1.6 !important; }'
	+ '.dockermort h2 { margin:0.5em 0 0.6em; font-size:18px; }'
	+ '.dockermort h3 { margin:0.2em 0; font-size:15px; }'
	+ '@media (max-width: 700px) {'
	+ '  .dockermort table.table td, .dockermort table.table th { padding:3px 6px !important; font-size:11px !important; }'
	+ '  .dockermort table.table { min-width:560px; }'
	+ '  .dockermort .md-label { width:96px; }'
	+ '  .dockermort h2 { font-size:16px; }'
	+ '}';

var callImages   = rpc.declare({ object: 'dockermort', method: 'images',       expect: {} });
var callImgPull  = rpc.declare({ object: 'dockermort', method: 'image_pull',   params: [ 'ref' ],         expect: {} });
var callImgRm    = rpc.declare({ object: 'dockermort', method: 'image_remove', params: [ 'id', 'force' ], expect: {} });
var callImgPrune = rpc.declare({ object: 'dockermort', method: 'image_prune',  expect: {} });

function notify(msg, level) {
	ui.addNotification(null, E('p', {}, msg), level || 'info');
}

function pre(text) {
	return E('pre', {
		style: 'white-space:pre-wrap;word-break:break-all;max-height:60vh;overflow:auto;' +
		       'background:#111;color:#d4d4d4;padding:12px;border-radius:4px;font-size:12px;line-height:1.45;'
	}, [ text ]);
}

return view.extend({

	images: [],

	refreshImages: function() {
		var self = this;
		return callImages().then(function(res) {
			if (res && res.images) {
				self.images = res.images;
				self.renderRows();
			} else if (res && res.error) {
				notify('镜像列表获取失败: ' + res.error, 'danger');
			}
		}).catch(function(e) { notify('镜像列表获取失败: ' + e, 'danger'); });
	},

	renderRows: function() {
		var self = this;
		var tbody = document.getElementById('dockermort-image-rows');
		if (!tbody) return;
		while (tbody.firstChild) tbody.removeChild(tbody.firstChild);

		var used = 0, unused = 0;
		this.images.forEach(function(img) { img.in_use ? used++ : unused++; });
		var summary = document.getElementById('dockermort-image-summary');
		if (summary)
			summary.textContent = this.images.length + ' 个镜像 · ' + used + ' 个使用中 · ' + unused + ' 个未使用';

		this.images.forEach(function(img) {
			function btn(label, cls, handler) {
				return E('button', {
					'class': 'btn cbi-button ' + cls,
					style: 'margin:2px;font-size:12px;padding:3px 10px;',
					click: handler
				}, label);
			}

			tbody.appendChild(E('tr', { 'class': 'tr' }, [
				E('td', { 'class': 'td' }, [
					E('strong', {}, img.ref),
					img.in_use ? E('span', { style: 'margin-left:6px;font-size:11px;color:#2e9e5b' }, '● 使用中') : ''
				]),
				E('td', { 'class': 'td', style: 'font-size:12px' }, img.id),
				E('td', { 'class': 'td', style: 'font-size:12px' }, img.size),
				E('td', { 'class': 'td', style: 'font-size:12px' }, img.created),
				E('td', { 'class': 'td', style: 'white-space:nowrap' }, [
					btn('拉取更新', 'cbi-button-action', function() { self.pullImage(img.ref); }),
					btn('删除', 'cbi-button-negative', function() { self.removeImage(img); })
				])
			]));
		});
	},

	pullImage: function(ref) {
		var self = this;
		notify('正在拉取 ' + ref + ' …(大镜像可能需要几分钟)', 'info');
		callImgPull(ref).then(function(res) {
			res = res || {};
			if (res.ok) {
				if (res.up_to_date)
					notify('已是最新，未下载: ' + ref, 'info');
				else
					notify('已拉取新镜像: ' + ref, 'info');
			} else {
				ui.showModal('拉取失败 — ' + ref, [
					pre(res.output || res.error || '(无输出)'),
					E('div', { 'class': 'right' }, [
						E('button', { 'class': 'btn', click: ui.hideModal }, '关闭')
					])
				]);
			}
			self.refreshImages();
		}).catch(function(e) { notify(String(e), 'danger'); });
	},

	pullFromBox: function() {
		var input = document.getElementById('dockermort-pullref');
		var ref = (input.value || '').trim();
		if (!ref) return;
		input.value = '';
		this.pullImage(ref);
	},

	pruneImages: function() {
		var self = this;
		ui.showModal('清理未使用镜像', [
			E('p', {}, '将执行 docker image prune -f,删除所有未被容器引用的 dangling 镜像。不可恢复。'),
			E('div', { 'class': 'right' }, [
				E('button', { 'class': 'btn', click: ui.hideModal }, '取消'),
				E('button', {
					'class': 'btn cbi-button cbi-button-negative',
					style: 'margin-left:8px',
					click: function() {
						ui.hideModal();
						callImgPrune().then(function(res) {
							res = res || {};
							ui.showModal('清理结果', [
								pre((res.error ? '错误: ' + res.error + '\n' : '') + (res.output || '(无输出)')),
								E('div', { 'class': 'right' }, [
									E('button', { 'class': 'btn', click: ui.hideModal }, '关闭')
								])
							]);
							self.refreshImages();
						}).catch(function(e) { notify(String(e), 'danger'); });
					}
				}, '确认清理')
			])
		]);
	},

	removeImage: function(img) {
		var self = this;
		var forceBox = E('input', { type: 'checkbox', id: 'dockermort-force' });
		ui.showModal('删除镜像 — ' + img.ref, [
			E('p', {}, [ '确定删除镜像 ', E('code', {}, img.ref), ' (' + img.size + ')?' ]),
			img.in_use ? E('p', { style: 'color:#c0504d' }, '该镜像正被容器使用,必须勾选强制删除才会执行。') : E('span'),
			E('label', { style: 'display:block;margin:8px 0' }, [ forceBox, ' 强制删除 (-f)' ]),
			E('div', { 'class': 'right' }, [
				E('button', { 'class': 'btn', click: ui.hideModal }, '取消'),
				E('button', {
					'class': 'btn cbi-button cbi-button-negative',
					style: 'margin-left:8px',
					click: function() {
						var force = document.getElementById('dockermort-force').checked;
						ui.hideModal();
						callImgRm(img.ref, force).then(function(res) {
							res = res || {};
							if (res.ok) {
								notify('已删除 ' + img.ref, 'info');
							} else {
								ui.showModal('删除失败 — ' + img.ref, [
									pre(res.output || res.error || '(无输出)'),
									E('div', { 'class': 'right' }, [
										E('button', { 'class': 'btn', click: ui.hideModal }, '关闭')
									])
								]);
							}
							self.refreshImages();
						}).catch(function(e) { notify(String(e), 'danger'); });
					}
				}, '删除')
			])
		]);
	},

	render: function() {
		var self = this;

		var pullInput = E('input', {
			id: 'dockermort-pullref',
			type: 'text',
			'class': 'cbi-input-text',
			placeholder: '拉取镜像,例如: redis:alpine 或 ghcr.io/user/repo:tag',
			style: 'flex:1;font-family:monospace'
		});
		pullInput.addEventListener('keydown', function(ev) { if (ev.key === 'Enter') self.pullFromBox(); });

		this.refreshImages();
		poll.add(function() { return self.refreshImages(); }, 10);

		return E('div', { 'class': 'dockermort cbi-map' }, [ E('style', {}, COMPACT_CSS),
			E('h2', {}, '镜像'),
			E('div', { 'class': 'cbi-section' }, [
				E('div', { style: 'display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px' }, [
					E('span', { id: 'dockermort-image-summary', style: 'opacity:.8' }, '加载中…'),
					E('div', {}, [
						E('button', {
							'class': 'btn cbi-button cbi-button-negative',
							style: 'padding:2px 12px;margin-right:6px',
							click: function() { self.pruneImages(); }
						}, '清理未使用'),
						E('button', {
							'class': 'btn cbi-button cbi-button-action',
							style: 'padding:2px 12px',
							click: function() { self.refreshImages(); }
						}, '刷新')
					])
				]),
				E('div', { style: 'display:flex;gap:8px;margin:8px 0' }, [
					pullInput,
					E('button', {
						'class': 'btn cbi-button cbi-button-apply',
						click: function() { self.pullFromBox(); }
					}, '拉取')
				]),
				E('table', { 'class': 'table', style: 'width:100%' }, [
					E('thead', {}, E('tr', { 'class': 'tr table-titles' }, [
						E('th', { 'class': 'th', style: 'width:40%' }, '镜像'),
						E('th', { 'class': 'th', style: 'width:14%' }, 'ID'),
						E('th', { 'class': 'th', style: 'width:12%' }, '大小'),
						E('th', { 'class': 'th', style: 'width:12%' }, '创建'),
						E('th', { 'class': 'th', style: 'width:22%' }, '操作')
					])),
					E('tbody', { id: 'dockermort-image-rows' })
				])
			])
		]);
	}
});
