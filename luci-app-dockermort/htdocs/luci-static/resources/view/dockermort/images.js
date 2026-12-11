'use strict';
'require view';
'require rpc';
'require ui';

var callImages   = rpc.declare({ object: 'dockermort', method: 'images',       expect: {} });
var callImgPull  = rpc.declare({ object: 'dockermort', method: 'image_pull',   params: [ 'ref' ],              expect: {} });
var callImgRm    = rpc.declare({ object: 'dockermort', method: 'image_remove', params: [ 'id', 'force' ],      expect: {} });
var callImgPrune = rpc.declare({ object: 'dockermort', method: 'image_prune',  expect: {} });
var callImgSave  = rpc.declare({ object: 'dockermort', method: 'image_save',   params: [ 'ids', 'path' ],      expect: {} });
var callImgLoad  = rpc.declare({ object: 'dockermort', method: 'image_load',   params: [ 'path' ],             expect: {} });
var callImgTars  = rpc.declare({ object: 'dockermort', method: 'image_tars',   params: [ 'dir' ],              expect: {} });
var callImgTarRm = rpc.declare({ object: 'dockermort', method: 'image_tar_rm', params: [ 'path', 'dir' ],      expect: {} });
var callImgTag   = rpc.declare({ object: 'dockermort', method: 'image_tag',    params: [ 'id', 'tag' ],        expect: {} });
var callImgUntag = rpc.declare({ object: 'dockermort', method: 'image_untag',  params: [ 'ref' ],              expect: {} });

var TRASH = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M4 7h16M9 7V5h6v2M6 7l1 13h10l1-13"/></svg>';
var PLUS  = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M12 5v14M5 12h14"/></svg>';
var PULL  = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3v12m0 0l-4-4m4 4l4-4M4 20h16"/></svg>';
function icon(svg) {
	var t = document.createElement('span');
	t.innerHTML = svg;
	return t.firstChild;
}
function notify(msg, level) {
	ui.addNotification(null, E('p', {}, msg), level || 'info');
}
function fmtBytes(n) {
	n = Number(n) || 0;
	if (n >= 1024 * 1024 * 1024) return (n / 1073741824).toFixed(2) + ' GB';
	if (n >= 1024 * 1024) return (n / 1048576).toFixed(1) + ' MB';
	if (n >= 1024) return (n / 1024).toFixed(1) + ' KB';
	return n + ' B';
}
function fmtMtime(ts) {
	if (!ts) return '';
	var d = new Date(ts * 1000);
	function p(n) { return n < 10 ? '0' + n : '' + n; }
	return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
}

return view.extend({

	// 自研页面没有 CBI 表单，隐藏 LuCI 通用的「保存/应用/重置」底栏
	addFooter: function() { return E([]); },

	images: [],
	selected: {},

	// 每一行是一个 tag（悬空镜像才用 id）：同一镜像的多个 tag 共用 id，
	// 用 id 做 key 会把整组 tag 一起选中/一起删除。
	rowKey: function(img) {
		return (img.ref && img.ref.indexOf('<none>') !== 0) ? img.ref : img.id;
	},

	selIds: function() {
		var out = [];
		var alive = {};
		this.images.forEach(function(img) { alive[this.rowKey(img)] = img; }, this);
		for (var k in this.selected) if (this.selected[k] && alive[k]) out.push(k);
		return out;
	},

	refreshImages: function() {
		var self = this;
		return callImages().then(function(res) {
			if (res && res.images) {
				self.images = res.images;
				var alive = {};
				self.images.forEach(function(i) { alive[self.rowKey(i)] = 1; });
				Object.keys(self.selected).forEach(function(k) { if (!alive[k]) delete self.selected[k]; });
				self.renderRows();
				self.updateBatchBar();
			} else if (res && res.error) {
				notify('镜像列表获取失败: ' + res.error, 'danger');
			}
		}).catch(function(e) { notify('镜像列表获取失败: ' + e, 'danger'); });
	},

	renderRows: function() {
		var self = this;
		var tbody = document.getElementById('dm-image-rows');
		if (!tbody) return;
		while (tbody.firstChild) tbody.removeChild(tbody.firstChild);

		var used = 0, unused = 0;
		this.images.forEach(function(img) { img.in_use ? used++ : unused++; });
		var summary = document.getElementById('dm-image-summary');
		if (summary)
			summary.textContent = this.images.length + ' 个 · 使用中 ' + used + ' · 未使用 ' + unused;

		var headBox = document.getElementById('dm-image-select-all');
		if (headBox) {
			var all = this.images.length > 0 && this.images.every(function(i) { return self.selected[self.rowKey(i)]; });
			headBox.checked = all;
		}

		this.images.forEach(function(img) {
			var isDangling = img.ref.indexOf('<none>') === 0 || img.ref === '<none>:<none>';
			var rowCls = img.in_use ? '' : 'dm-unused';
			var tr = E('tr', { 'class': rowCls }, [
				E('td', {}, [
					E('input', {
						'class': 'dm-chk', type: 'checkbox',
						checked: self.selected[self.rowKey(img)] ? 'checked' : null,
						change: function(ev) {
							var key = self.rowKey(img);
							if (ev.target.checked) self.selected[key] = true; else delete self.selected[key];
							self.updateBatchBar();
							var hb = document.getElementById('dm-image-select-all');
							if (hb) hb.checked = self.images.every(function(i) { return self.selected[self.rowKey(i)]; });
						}
					})
				]),
				E('td', {}, [
					E('div', { style: 'font-weight:650;word-break:break-all' + (isDangling ? ';color:var(--dm-bad)' : '') }, isDangling ? '<none>' : img.repository),
					E('div', { 'class': 'dm-sub' }, (img.id || '').slice(0, 12) + (img.tag && img.tag !== '<none>' ? ' · ' + img.tag : '') + (isDangling ? ' · 悬空' : '')),
					(function() {
						// tag chips（同一镜像可多个 tag；当前后端按 ref 行返回，多 tag 会以多行呈现）
						if (!img.tag || img.tag === '<none>') return E('span');
						return E('span', {
							'class': 'dm-chip',
							title: '点击删除此 tag',
							style: 'cursor:pointer;margin-top:3px',
							click: function() { self.untag(img); }
						}, img.tag + ' ✕');
					})()
				]),
				E('td', {}, (img.used_by && img.used_by.length)
					? img.used_by.map(function(n) {
						return E('a', { 'class': 'dm-chip', href: L.url('admin/services/dockermort/container', n) }, n);
					})
					: E('span', { 'class': 'dm-dim' }, '未使用')),
				E('td', { 'class': 'dm-mono' }, img.size || '—'),
				E('td', { 'class': 'dm-dim', style: 'font-size:11px' }, img.created || ''),
				E('td', { style: 'white-space:nowrap' }, [
					E('button', {
						'class': 'dm-iconbtn', title: '拉取/更新此镜像',
						click: function() { self.pullImage(img.ref); }
					}, icon(PULL)),
					E('button', {
						'class': 'dm-iconbtn', title: '添加 tag',
						click: function() { self.tagImage(img); }
					}, icon(PLUS)),
					E('button', {
						'class': 'dm-iconbtn dm-danger', title: '删除镜像',
						click: function() { self.removeImage(img); }
					}, icon(TRASH))
				])
			]);
			tbody.appendChild(tr);
		});
	},

	updateBatchBar: function() {
		var bar = document.getElementById('dm-image-batchbar');
		if (!bar) return;
		var n = this.selIds().length;
		var counter = document.getElementById('dm-image-sel-n');
		if (counter) counter.textContent = String(n);
		['dm-image-export', 'dm-image-del', 'dm-image-forcedel'].forEach(function(id) {
			var b = document.getElementById(id);
			if (b) b.disabled = n === 0;
		});
	},

	toggleSelectAll: function(checked) {
		var self = this;
		this.images.forEach(function(img) {
			var key = self.rowKey(img);
			if (checked) self.selected[key] = true; else delete self.selected[key];
		});
		this.renderRows();
		this.updateBatchBar();
	},

	pullImage: function(ref) {
		var self = this;
		notify('正在拉取 ' + ref + ' …', 'info');
		callImgPull(ref).then(function(res) {
			res = res || {};
			if (res.ok) {
				notify(res.up_to_date ? '已是最新: ' + ref : '已拉取: ' + ref, 'info');
				self.refreshImages();
			} else {
				ui.showModal('拉取失败 — ' + ref, [
					pre(res.output || res.error || '(无输出)'),
					E('div', { 'class': 'right' }, [ E('button', { 'class': 'btn', click: ui.hideModal }, '关闭') ])
				]);
			}
		}).catch(function(e) { notify(String(e), 'danger'); });
	},

	pullFromBox: function() {
		var input = document.getElementById('dm-pullref');
		var ref = (input.value || '').trim();
		if (!ref) return;
		input.value = '';
		this.pullImage(ref);
	},

	tagImage: function(img) {
		var self = this;
		var input = E('input', {
			'class': 'cbi-input-text',
			style: 'width:100%;font-family:monospace',
			placeholder: '例如: myimage:v2 或 ghcr.io/me/app:2.0'
		});
		ui.showModal('添加 tag — ' + img.ref, [
			E('p', { style: 'opacity:.8' }, '为镜像 ' + E('code', {}, img.ref) + ' 添加一个新 tag：'),
			input,
			E('div', { 'class': 'right', style: 'margin-top:12px' }, [
				E('button', { 'class': 'btn', click: ui.hideModal }, '取消'),
				E('button', { 'class': 'btn cbi-button cbi-button-apply', style: 'margin-left:8px', click: function() {
					var tag = input.value.trim();
					if (!tag) return;
					ui.hideModal();
					callImgTag(img.id, tag).then(function(res) {
						res = res || {};
						if (res.ok) { notify('已打 tag ' + tag, 'info'); self.refreshImages(); }
						else ui.showModal('打 tag 失败', [ pre(res.output || res.error || ''), E('div', { 'class': 'right' }, [ E('button', { 'class': 'btn', click: ui.hideModal }, '关闭') ]) ]);
					}).catch(function(e) { notify(String(e), 'danger'); });
				} }, '确定')
			])
		]);
		setTimeout(function() { input.focus(); }, 50);
	},

	untag: function(img) {
		var self = this;
		if (!confirm('删除 tag ' + img.ref + '？\n（只删标签，不删镜像层；没有 tag 的镜像会变成悬空镜像，可用「清理悬空」回收）'))
			return;
		callImgUntag(img.ref).then(function(res) {
			res = res || {};
			if (res.ok) { notify('已删除 tag ' + img.ref, 'info'); self.refreshImages(); }
			else ui.showModal('删除 tag 失败', [ pre(res.output || res.error || ''), E('div', { 'class': 'right' }, [ E('button', { 'class': 'btn', click: ui.hideModal }, '关闭') ]) ]);
		}).catch(function(e) { notify(String(e), 'danger'); });
	},

	pruneImages: function() {
		var self = this;
		ui.showModal('清理悬空镜像', [
			E('p', {}, '将执行 docker image prune -f，删除所有未被容器引用的悬空镜像。'),
			E('div', { 'class': 'right' }, [
				E('button', { 'class': 'btn', click: ui.hideModal }, '取消'),
				E('button', { 'class': 'btn cbi-button cbi-button-negative', style: 'margin-left:8px', click: function() {
					ui.hideModal();
					callImgPrune().then(function(res) {
						res = res || {};
						notify(res.reclaimed ? ('已回收 ' + res.reclaimed) : (res.ok ? '清理完成' : '清理失败'), res.ok ? 'info' : 'danger');
						self.refreshImages();
					}).catch(function(e) { notify(String(e), 'danger'); });
				} }, '确认清理')
			])
		]);
	},

	removeImage: function(img) {
		var self = this;
		var forceBox = E('input', { type: 'checkbox', id: 'dm-img-force' });
		ui.showModal('删除镜像 — ' + img.ref, [
			E('p', {}, [ '确定删除 ', E('code', {}, img.ref), '（' + (img.size || '未知大小') + '）？' ]),
			img.in_use ? E('p', { style: 'color:var(--dm-bad)' }, '该镜像正被容器使用：' + (img.used_by || []).join(', ') + '。必须勾选强制删除。') : E('span'),
			E('label', { style: 'display:block;margin:8px 0' }, [ forceBox, ' 强制删除 (-f)' ]),
			E('div', { 'class': 'right' }, [
				E('button', { 'class': 'btn', click: ui.hideModal }, '取消'),
				E('button', { 'class': 'btn cbi-button cbi-button-negative', style: 'margin-left:8px', click: function() {
					var force = document.getElementById('dm-img-force').checked;
					ui.hideModal();
					// 有 tag 的行只删这个 tag（docker rmi repo:tag 只会 Untagged，
					// 不会碰正在运行的容器）；悬空镜像才按 id 删。
					callImgRm(self.rowKey(img), force).then(function(res) {
						res = res || {};
						if (res.ok) {
							notify('已删除 ' + img.ref, 'info');
							self.refreshImages();
						} else {
							ui.showModal('删除失败 — ' + img.ref, [ pre(res.output || res.error || ''), E('div', { 'class': 'right' }, [ E('button', { 'class': 'btn', click: ui.hideModal }, '关闭') ]) ]);
						}
					}).catch(function(e) { notify(String(e), 'danger'); });
				} }, '删除')
			])
		]);
	},

	batchDelete: function(force) {
		var self = this;
		var keys = this.selIds();
		if (!keys.length) return;
		var byKey = {};
		this.images.forEach(function(im) { byKey[self.rowKey(im)] = im; });
		var names = keys.map(function(k) { return byKey[k] ? byKey[k].ref : k; });
		ui.showModal(force ? '强制删除镜像' : '删除镜像', [
			E('p', {}, (force ? '将强制删除' : '将删除') + '以下 ' + names.length + ' 个镜像：'),
			E('pre', { style: 'max-height:30vh;overflow:auto;background:var(--dm-soft,#f5f6f8);border-radius:6px;padding:8px;font-size:11px' }, names.join('\n')),
			E('div', { 'class': 'right' }, [
				E('button', { 'class': 'btn', click: ui.hideModal }, '取消'),
				E('button', { 'class': 'btn cbi-button cbi-button-negative', style: 'margin-left:8px', click: function() {
					ui.hideModal();
					var ok = 0, fail = [];
					var chain = Promise.resolve();
					keys.forEach(function(key) {
						chain = chain.then(function() {
							return callImgRm(key, force).then(function(res) {
								res = res || {};
								if (res.ok) ok++; else fail.push((byKey[key] ? byKey[key].ref : key) + ': ' + (res.output || res.error || ''));
							}).catch(function(e) { fail.push(key + ': ' + e); });
						});
					});
					chain.then(function() {
						notify('删除完成：成功 ' + ok + '，失败 ' + fail.length, fail.length ? 'warning' : 'info');
						self.selected = {};
						self.refreshImages();
					});
				} }, '确认')
			])
		]);
	},

	batchExport: function() {
		var self = this;
		var ids = this.selIds();
		if (!ids.length) return;
		var ts = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
		var pathBox = E('input', {
			'class': 'cbi-input-text',
			style: 'width:100%;font-family:monospace',
			value: '/opt/docker/images/dockermort-' + ts + '.tar'
		});
		ui.showModal('导出镜像 (' + ids.length + ' 个)', [
			E('p', { style: 'opacity:.85' }, '把所选镜像存成一个 tar 文件到路由器上。之后你可以用 scp 把它拷走。'),
			E('label', { style: 'font-size:11px;color:var(--dm-mut);margin-bottom:4px;display:block' }, '保存路径（.tar 结尾，目录需已存在）'),
			pathBox,
			E('div', { 'class': 'right', style: 'margin-top:12px' }, [
				E('button', { 'class': 'btn', click: ui.hideModal }, '取消'),
				E('button', { 'class': 'btn cbi-button cbi-button-apply', style: 'margin-left:8px', click: function() {
					var path = pathBox.value.trim();
					if (!path) return;
					ui.hideModal();
					notify('导出中…', 'info');
					callImgSave(ids, path).then(function(res) {
						res = res || {};
						if (res.ok) {
							ui.showModal('导出完成', [
								E('p', {}, '已导出到：'),
								E('code', { style: 'display:block;padding:8px;background:var(--dm-soft);border-radius:6px;word-break:break-all' }, res.path + '  (' + fmtBytes(res.size) + ')'),
								E('p', { style: 'font-size:11px;opacity:.75;margin-top:8px' }, 'scp 拉走示例：scp root@192.168.31.158:' + res.path + ' ./'),
								E('div', { 'class': 'right' }, [ E('button', { 'class': 'btn', click: ui.hideModal }, '关闭') ])
							]);
						} else {
							ui.showModal('导出失败', [ pre(res.output || res.error || ''), E('div', { 'class': 'right' }, [ E('button', { 'class': 'btn', click: ui.hideModal }, '关闭') ]) ]);
						}
					}).catch(function(e) { notify(String(e), 'danger'); });
				} }, '开始导出')
			])
		]);
	},

	openImport: function() {
		var self = this;
		var savedDir = '/opt/docker/images';
		try { savedDir = window.localStorage.getItem('dockermort.images.dir') || savedDir; } catch (e) {}
		var dirInput = E('input', {
			'class': 'cbi-input-text',
			style: 'flex:1;font-family:monospace',
			value: savedDir
		});
		var listBox = E('div', { style: 'margin-top:10px;max-height:320px;overflow:auto' }, [
			E('p', { style: 'opacity:.6;font-size:11px' }, '读取中…')
		]);

		function fmtRow(f) {
			return E('div', {
				style: 'display:flex;align-items:center;gap:10px;padding:6px 8px;border-bottom:1px solid rgba(128,128,128,.15)'
			}, [
				E('div', { style: 'flex:1;min-width:0' }, [
					E('div', { style: 'font-family:monospace;font-size:11px;word-break:break-all' }, f.name),
					E('div', { style: 'font-size:10px;color:var(--dm-mut)' }, fmtBytes(f.size) + ' · ' + fmtMtime(f.mtime))
				]),
				E('button', {
					'class': 'dm-btn dm-btn-pri', style: 'padding:4px 12px',
					click: function() { doLoad(f); }
				}, '导入'),
				E('button', {
					'class': 'dm-iconbtn dm-danger',
					click: function() { doRemove(f); }
				}, icon(TRASH))
			]);
		}

		function refresh() {
			while (listBox.firstChild) listBox.removeChild(listBox.firstChild);
			var dir = dirInput.value.trim();
			try { window.localStorage.setItem('dockermort.images.dir', dir); } catch (e) {}
			listBox.appendChild(E('p', { style: 'opacity:.6;font-size:11px' }, '读取 ' + dir + ' …'));
			callImgTars(dir).then(function(res) {
				while (listBox.firstChild) listBox.removeChild(listBox.firstChild);
				res = res || {};
				if (res.missing) {
					listBox.appendChild(E('p', { style: 'opacity:.6;font-size:11px' }, '目录不存在：' + dir + '（先在路由器上创建并 scp 放入 tar）'));
					return;
				}
				if (res.error) {
					listBox.appendChild(E('p', { style: 'color:var(--dm-bad)' }, res.error));
					return;
				}
				var files = res.files || [];
				if (!files.length) {
					listBox.appendChild(E('p', { style: 'opacity:.6;font-size:11px' }, '目录里没有 .tar / .tar.gz 文件。先 scp 传上去，例如：scp image.tar root@192.168.31.158:' + dir + '/'));
					return;
				}
				files.forEach(function(f) { listBox.appendChild(fmtRow(f)); });
			}).catch(function(e) {
				while (listBox.firstChild) listBox.removeChild(listBox.firstChild);
				listBox.appendChild(E('p', { style: 'color:var(--dm-bad)' }, String(e)));
			});
		}

		function doLoad(f) {
			notify('导入 ' + f.name + ' …', 'info');
			callImgLoad(f.path).then(function(res) {
				res = res || {};
				ui.showModal('导入结果 — ' + f.name, [
					pre((res.output || res.error || '(无输出)')),
					E('div', { 'class': 'right' }, [ E('button', { 'class': 'btn', click: function() { ui.hideModal(); self.refreshImages(); } }, '关闭') ])
				]);
			}).catch(function(e) { notify(String(e), 'danger'); });
		}

		function doRemove(f) {
			var dir = dirInput.value.trim();
			ui.showModal('删除 tar 文件', [
				E('p', {}, '删除后无法恢复（镜像本身若已导入不受影响）：'),
				E('code', { style: 'display:block;padding:8px;background:var(--dm-soft);border-radius:6px;word-break:break-all' }, f.path),
				E('div', { 'class': 'right', style: 'margin-top:10px' }, [
					E('button', { 'class': 'btn', click: ui.hideModal }, '取消'),
					E('button', { 'class': 'btn cbi-button cbi-button-negative', style: 'margin-left:8px', click: function() {
						ui.hideModal();
						callImgTarRm(f.path, dir).then(function(res) {
							res = res || {};
							notify(res.ok ? '已删除' : ('删除失败: ' + (res.output || res.error || '')), res.ok ? 'info' : 'danger');
							refresh();
						}).catch(function(e) { notify(String(e), 'danger'); });
					} }, '确认删除')
				])
			]);
		}

		dirInput.addEventListener('change', refresh);
		ui.showModal('导入镜像（docker load）', [
			E('p', { style: 'opacity:.8;font-size:12px' }, '先在路由器上放好 tar 文件（scp 上传），这里选中后点「导入」。支持 .tar / .tar.gz / .tgz。'),
			E('div', { style: 'display:flex;gap:8px;margin-top:8px' }, [
				dirInput,
				E('button', { 'class': 'dm-btn', click: refresh }, '刷新')
			]),
			listBox,
			E('div', { 'class': 'right', style: 'margin-top:10px' }, [
				E('button', { 'class': 'btn', click: ui.hideModal }, '关闭')
			])
		]);
		refresh();
	},

	render: function() {
		var self = this;
		var pullInput = E('input', {
			'class': 'dm-inp', id: 'dm-pullref', type: 'text',
			placeholder: '拉取镜像，例如: redis:alpine 或 ghcr.io/user/repo:tag',
			style: 'flex:1;min-width:0'
		});
		pullInput.addEventListener('keydown', function(ev) { if (ev.key === 'Enter') self.pullFromBox(); });

		this.refreshImages();

		return E('div', { 'class': 'dockermort' }, [
			E('link', { 'rel': 'stylesheet', 'href': L.resource('dockermort/dockermort.css') + '?v=20261204d' }),
			E('h2', { style: 'margin:0.4em 0 0.5em;font-size:18px' }, '镜像'),
			E('div', { 'class': 'dm-panel' }, [
				E('div', { 'class': 'dm-panel-h' }, [
					E('span', { 'class': 't' }, [ '镜像', E('small', { id: 'dm-image-summary' }, '加载中…') ]),
					E('span', { style: 'display:flex;gap:8px' }, [
						E('button', { 'class': 'dm-btn', click: function() { self.pruneImages(); } }, '清理悬空'),
						E('button', { 'class': 'dm-btn', click: function() { self.openImport(); } }, '导入…'),
						E('button', { 'class': 'dm-btn', click: function() { self.refreshImages(); } }, '刷新')
					])
				]),
				E('div', { style: 'display:flex;gap:8px;padding:10px 14px;border-bottom:1px solid var(--dm-line)' }, [
					pullInput,
					E('button', { 'class': 'dm-btn dm-btn-pri', click: function() { self.pullFromBox(); } }, '拉取')
				]),
				E('div', { 'class': 'dm-tablewrap' }, [
					E('table', { 'class': 'dm-table' }, [
						E('thead', {}, E('tr', {}, [
							E('th', { style: 'width:34px' }, [
								E('input', { 'class': 'dm-chk', type: 'checkbox', id: 'dm-image-select-all', click: function(ev) { self.toggleSelectAll(ev.target.checked); } })
							]),
							E('th', {}, '镜像 / tag'),
							E('th', {}, '使用中'),
							E('th', { style: 'width:90px' }, '大小'),
							E('th', { style: 'width:110px' }, '创建'),
							E('th', { style: 'width:120px' }, '操作')
						])),
						E('tbody', { id: 'dm-image-rows' })
					])
				]),
				E('div', { 'class': 'dm-batchbar', id: 'dm-image-batchbar' }, [
					E('span', {}, [ '已选 ', E('span', { 'class': 'dm-sel-n', id: 'dm-image-sel-n' }, '0'), ' 项' ]),
					E('button', { 'class': 'dm-btn', id: 'dm-image-export', disabled: 'disabled', click: function() { self.batchExport(); } }, '导出 tar'),
					E('button', { 'class': 'dm-btn dm-btn-danger', id: 'dm-image-del', disabled: 'disabled', click: function() { self.batchDelete(false); } }, '删除'),
					E('button', { 'class': 'dm-btn dm-btn-danger', id: 'dm-image-forcedel', disabled: 'disabled', click: function() { self.batchDelete(true); } }, '强制删除'),
					E('span', { 'class': 'dm-hint' }, '使用中的镜像需勾选「强制删除」')
				])
			])
		]);
	}
});

function pre(text) {
	return E('pre', {
		style: 'white-space:pre-wrap;word-break:break-all;max-height:60vh;overflow:auto;background:#111;color:#d4d4d4;padding:12px;border-radius:4px;font-size:11px;line-height:1.45'
	}, [ text ]);
}
