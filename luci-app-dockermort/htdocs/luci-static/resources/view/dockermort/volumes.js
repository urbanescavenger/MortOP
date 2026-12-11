'use strict';
'require view';
'require rpc';
'require ui';

var callVolumes     = rpc.declare({ object: 'dockermort', method: 'volumes',       expect: {} });
var callVolumeRm    = rpc.declare({ object: 'dockermort', method: 'volume_remove', params: [ 'name', 'force' ], expect: {} });
var callVolumePrune = rpc.declare({ object: 'dockermort', method: 'volume_prune',  expect: {} });

var TRASH = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M4 7h16M9 7V5h6v2M6 7l1 13h10l1-13"/></svg>';
var CHEV  = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M6 9l6 6 6-6"/></svg>';
function icon(svg) {
	var t = document.createElement('span');
	t.innerHTML = svg;
	return t.firstChild;
}
function notify(msg, level) {
	ui.addNotification(null, E('p', {}, msg), level || 'info');
}
function sizeToMB(s) {
	if (!s) return 0;
	var m = String(s).match(/([\d.]+)\s*(kB|KB|KB|MB|Mb|MB|GB|GB|GB|TB|TB|B)/i);
	if (!m) return 0;
	var n = parseFloat(m[1]);
	var u = m[2].toUpperCase().replace('K', 'K').replace('M', 'M').replace('G', 'G').replace('T', 'T');
	if (u.indexOf('G') === 0) return n * 1024;
	if (u.indexOf('M') === 0) return n;
	if (u.indexOf('K') === 0) return n / 1024;
	if (u.indexOf('T') === 0) return n * 1024 * 1024;
	return n / (1024 * 1024);
}
function isAnon(name) {
	return /^[0-9a-f]{64}$/.test(name);
}
function shortName(name) {
	return isAnon(name) ? name.slice(0, 12) + '…' : name;
}

return view.extend({

	// 自研页面没有 CBI 表单，隐藏 LuCI 通用的「保存/应用/重置」底栏
	addFooter: function() { return E([]); },

	render: function() {
		var self = this;
		var tbody = E('tbody', { id: 'dm-vol-rows' }, [
			E('tr', {}, [ E('td', { colspan: 7, 'class': 'dm-dim', style: 'text-align:center;padding:24px' }, '加载中…') ])
		]);
		var summary = E('span', { 'class': 't' }, [ '卷标 · 加载中…' ]);

		var bindRows = E('div', {});
		var bindDetails = E('details', { style: 'margin-top:10px' }, [
			E('summary', { style: 'cursor:pointer;font-size:12px;color:var(--dm-mut);padding:8px 4px' }, '绑定挂载一览（宿主机路径 → 容器路径）'),
			E('div', { style: 'border:1px solid var(--dm-line);border-radius:8px;overflow:auto;margin-top:6px' }, [ bindRows ])
		]);

		this.refresh = function() {
			callVolumes().then(function(res) {
				while (tbody.firstChild) tbody.removeChild(tbody.firstChild);
				while (bindRows.firstChild) bindRows.removeChild(bindRows.firstChild);
				if (res && res.error) {
					notify('卷列表获取失败: ' + res.error, 'danger');
					return;
				}
				var list = (res && res.volumes) || [];
				var unused = list.filter(function(v) { return !v.in_use; });
				var reclaim = 0;
				unused.forEach(function(v) { reclaim += sizeToMB(v.size); });
				summary.textContent = '卷标 · ' + list.length + ' · 使用中 ' + (list.length - unused.length) +
					' · 可回收 ' + unused.length + (reclaim > 0 ? '（' + reclaim.toFixed(1) + ' MB）' : '');
				renderPruneButton(unused.length);

				list.forEach(function(v) {
					var tr = E('tr', { 'class': v.in_use ? '' : 'dm-unused' }, [
						E('td', {}, [
							E('input', {
								'class': 'dm-chk', type: 'checkbox',
								'data-name': v.name,
								disabled: v.in_use ? 'disabled' : null,
								'aria-label': '选择 ' + v.name
							})
						]),
						E('td', {}, [
							E('div', { 'class': 'dm-mono', style: 'font-weight:600', title: v.name }, shortName(v.name)),
							isAnon(v.name) ? E('div', { 'class': 'dm-sub' }, '匿名卷') : E('span')
						]),
						E('td', { 'class': 'dm-dim' }, v.driver || 'local'),
						E('td', { 'class': 'dm-mono dm-dim', title: v.mountpoint || '', style: 'max-width:320px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap' }, v.mountpoint || '—'),
						E('td', {}, (v.used_by && v.used_by.length)
							? v.used_by.map(function(n) { return E('a', { 'class': 'dm-chip', href: L.url('admin/services/dockermort/container', n) }, n); })
							: E('span', { 'class': 'dm-dim' }, '未使用')),
						E('td', { 'class': 'dm-mono' }, v.size || '—'),
						E('td', { style: 'white-space:nowrap' }, [
							v.in_use
								? E('button', { 'class': 'dm-iconbtn', disabled: 'disabled', title: '被容器使用中，无法删除' }, icon(TRASH))
								: E('button', { 'class': 'dm-iconbtn dm-danger', title: '删除卷', click: function() { self.removeVolume(v); } }, icon(TRASH))
						])
					]);
					tbody.appendChild(tr);
				});
				if (!list.length)
					tbody.appendChild(E('tr', {}, [ E('td', { colspan: 7, 'class': 'dm-dim', style: 'text-align:center;padding:24px' }, '没有卷') ]));

				// bind mounts
				var binds = (res && res.bind_mounts) || [];
				if (!binds.length) {
					bindRows.appendChild(E('div', { style: 'padding:10px;color:var(--dm-mut);font-size:11px' }, '没有绑定挂载'));
				} else {
					binds.forEach(function(m) {
						bindRows.appendChild(E('div', {
							style: 'display:flex;gap:10px;align-items:baseline;padding:6px 10px;border-bottom:1px solid var(--dm-line);font-size:11px;flex-wrap:wrap'
						}, [
							E('a', { 'class': 'dm-link', style: 'flex:0 0 130px;font-weight:600', href: L.url('admin/services/dockermort/container', m.container) }, m.container),
							E('span', { 'class': 'dm-chip', style: 'flex:0 0 auto' }, m.type + (m.rw ? '' : ' · ro')),
							E('span', { 'class': 'dm-mono', style: 'word-break:break-all' }, m.source),
							E('span', { 'class': 'dm-dim' }, '→'),
							E('span', { 'class': 'dm-mono' }, m.destination)
						]));
					});
				}
			}).catch(function(e) { notify('卷列表获取失败: ' + e, 'danger'); });
		};

		var pruneBtn = null;
		function renderPruneButton(n) {
			if (pruneBtn) {
				pruneBtn.textContent = '清理未使用' + (n ? '（' + n + '）' : '');
				pruneBtn.disabled = n === 0;
			}
		}

		this.selectedNames = function() {
			var out = [];
			var boxes = document.querySelectorAll('#dm-vol-rows input[data-name]:checked');
			for (var i = 0; i < boxes.length; i++) out.push(boxes[i].getAttribute('data-name'));
			return out;
		};

		this.removeVolume = function(v) {
			ui.showModal('删除卷 ' + shortName(v.name), [
				E('p', {}, '删除后卷内数据不可恢复。' + (v.used_by && v.used_by.length ? '注意：该卷正被 ' + v.used_by.join(', ') + ' 使用，docker 会拒绝删除。' : '')),
				E('code', { style: 'display:block;padding:8px;background:var(--dm-soft);border-radius:6px;word-break:break-all' }, v.name),
				E('div', { 'class': 'right', style: 'margin-top:12px' }, [
					E('button', { 'class': 'btn', click: ui.hideModal }, '取消'),
					E('button', { 'class': 'btn cbi-button cbi-button-negative', style: 'margin-left:8px', click: function() {
						ui.hideModal();
						callVolumeRm(v.name, false).then(function(res) {
							res = res || {};
							if (res.ok) notify('已删除', 'info');
							else notify('删除失败: ' + (res.output || res.error || '卷可能正被使用'), 'danger');
							self.refresh();
						});
					} }, '删除')
				])
			]);
		};

		var pruneBtnHolder = E('span', {});
		pruneBtn = E('button', {
			'class': 'dm-btn dm-btn-danger',
			click: function() {
				ui.showModal('清理未使用的卷', [
					E('p', {}, '将执行 docker volume prune -f，删除所有未被任何容器使用的卷。'),
					E('div', { 'class': 'right' }, [
						E('button', { 'class': 'btn', click: ui.hideModal }, '取消'),
						E('button', { 'class': 'btn cbi-button cbi-button-negative', style: 'margin-left:8px', click: function() {
							ui.hideModal();
							callVolumePrune().then(function(res) {
								res = res || {};
								notify(res.ok ? ('清理完成' + (res.reclaimed ? '，回收 ' + res.reclaimed : '')) : ('清理失败: ' + (res.output || '')), res.ok ? 'info' : 'danger');
								self.refresh();
							}).catch(function(e) { notify(String(e), 'danger'); });
						} }, '确认清理')
					])
				]);
			}
		}, '清理未使用');
		pruneBtnHolder.appendChild(pruneBtn);

		this.refresh();

		return E('div', { 'class': 'dockermort' }, [
			E('link', { 'rel': 'stylesheet', 'href': L.resource('dockermort/dockermort.css') + '?v=20261204d' }),
			E('h2', { style: 'margin:0.4em 0 0.5em;font-size:18px' }, '卷标'),
			E('div', { 'class': 'dm-panel' }, [
				E('div', { 'class': 'dm-panel-h' }, [
					summary,
					E('span', { style: 'display:flex;gap:8px' }, [
						pruneBtnHolder,
						E('button', { 'class': 'dm-btn', click: function() { self.refresh(); } }, '刷新')
					])
				]),
				E('div', { 'class': 'dm-tablewrap' }, [
					E('table', { 'class': 'dm-table' }, [
						E('thead', {}, E('tr', {}, [
							E('th', { style: 'width:34px' }, ''),
							E('th', {}, '卷'),
							E('th', {}, '驱动'),
							E('th', {}, '挂载点'),
							E('th', {}, '使用中'),
							E('th', { style: 'width:90px' }, '大小'),
							E('th', { style: 'width:60px' }, '操作')
						])),
						tbody
					])
				]),
				E('div', { 'class': 'dm-batchbar' }, [
					E('button', { 'class': 'dm-btn dm-btn-danger', click: function() {
						var names = self.selectedNames();
						if (!names.length) { notify('先勾选要删除的卷', 'warning'); return; }
						ui.showModal('批量删除卷', [
							E('p', {}, '将删除 ' + names.length + ' 个卷（数据不可恢复）：'),
							E('pre', { style: 'max-height:30vh;overflow:auto;background:var(--dm-soft);border-radius:6px;padding:8px;font-size:11px' }, names.join('\n')),
							E('div', { 'class': 'right' }, [
								E('button', { 'class': 'btn', click: ui.hideModal }, '取消'),
								E('button', { 'class': 'btn cbi-button cbi-button-negative', style: 'margin-left:8px', click: function() {
									ui.hideModal();
									var ok = 0, fail = 0;
									var i = 0;
									function step() {
										if (i >= names.length) {
											notify('删除完成：成功 ' + ok + '，失败 ' + fail, fail ? 'warning' : 'info');
											self.refresh();
											return;
										}
										callVolumeRm(names[i], false).then(function(res) {
											res = res || {};
											if (res.ok) ok++; else fail++;
											i++; step();
										}).catch(function() { fail++; i++; step(); });
									}
									step();
								} }, '确认删除')
							])
						]);
					} }, '删除选中'),
					E('span', { 'class': 'dm-hint' }, '使用中的卷无法勾选 · 删除前校验占用')
				])
			]),
			bindDetails
		]);
	}
});
