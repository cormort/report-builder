/**
 * Pro Report Studio v10.0 - 公務報表專用版
 * 主應用程式
 */

const PX_PER_MM = 3.78;

// ============================================
// ReportBuilder Class
// ============================================
class ReportBuilder {
    constructor() {
        this.state = {
            els: [],
            data: [],
            fields: [],
            fieldTypes: {},
            sel: null,
            multiSel: [],
            cfg: {
                size: 'a4',
                orient: 'landscape',
                w: 297, h: 210,
                mode: 'single',
                splitY: 150,
                offX: 0, offY: 0,
                condFormat: 'none',
                watermark: '',
                groupField: ''
            },
            bgUrl: null
        };
        this.history = [];
        this.maxHistory = 20;
        this.renderPending = false;
        this.dom = {};
        this.db = null;
        this.init();
    }

    async init() {
        this.cacheDom();
        this.initCanvas();
        this.bindEvents();
        this.renderProps();
        this.saveState();
        await this.initDB();
        this.loadTemplates();
    }

    cacheDom() {
        this.dom = {
            canvas: document.getElementById('canvas'),
            canvasWrap: document.getElementById('canvas-wrap'),
            splitLine: document.getElementById('splitLine'),
            footerLine: document.getElementById('footerLine'),
            guideX: document.getElementById('guideX'),
            guideY: document.getElementById('guideY'),
            floatBar: document.getElementById('floatBar'),
            props: document.getElementById('props'),
            fieldList: document.getElementById('field-list'),
            bgCtrl: document.getElementById('bg-ctrl'),
            printContainer: document.getElementById('print-container'),
            watermark: document.getElementById('watermark'),
            dataInfo: document.getElementById('data-info'),
            dataCount: document.getElementById('data-count'),
            groupField: document.getElementById('group-field'),
            selectionBox: document.getElementById('selectionBox'),
            fileInputs: {
                pdf: document.getElementById('f-pdf'),
                data: document.getElementById('f-data'),
                proj: document.getElementById('f-proj')
            }
        };
    }

    bindEvents() {
        document.addEventListener('keydown', (e) => this.handleKeydown(e));
        this.dom.canvasWrap.addEventListener('mousedown', (e) => this.handleCanvasMousedown(e));
        this.dom.canvasWrap.addEventListener('dragover', (e) => e.preventDefault());
        this.dom.canvasWrap.addEventListener('drop', (e) => this.handleCanvasDrop(e));
        this.dom.splitLine.addEventListener('mousedown', (e) => this.handleSplitDrag(e, 'splitY', this.dom.splitLine));
        this.dom.footerLine.addEventListener('mousedown', (e) => this.handleSplitDrag(e, 'footerY', this.dom.footerLine));
        this.dom.fileInputs.pdf.addEventListener('change', (e) => this.loadPdfBg(e.target));
        this.dom.fileInputs.data.addEventListener('change', (e) => this.loadDataFile(e.target));
        this.dom.fileInputs.proj.addEventListener('change', (e) => this.readProject(e.target));
        document.querySelectorAll('.tab-nav').forEach(nav => {
            nav.addEventListener('click', (e) => {
                if (e.target.classList.contains('tab-btn')) {
                    this.switchTab(e.target, e.target.dataset.tab);
                }
            });
        });
    }

    handleKeydown(e) {
        if ((e.ctrlKey || e.metaKey) && e.key === 'z') { e.preventDefault(); this.undo(); return; }
        if ((e.ctrlKey || e.metaKey) && e.key === 'a') { e.preventDefault(); this.selectAll(); return; }
        if (e.key === 'Delete' && (this.state.sel || this.state.multiSel.length)) { this.deleteElement(); return; }
        if (e.key === 'Escape') { this.state.sel = null; this.state.multiSel = []; this.render(); return; }
        if (this.state.sel && ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.key)) {
            e.preventDefault();
            const delta = e.shiftKey ? 10 : 1;
            const items = this.state.multiSel.length ? this.state.multiSel.map(id => this.state.els.find(x => x.id === id)) : [this.state.els.find(x => x.id === this.state.sel)];
            items.forEach(item => {
                if (!item || item.locked) return;
                if (e.key === 'ArrowLeft') item.x -= delta;
                if (e.key === 'ArrowRight') item.x += delta;
                if (e.key === 'ArrowUp') item.y -= delta;
                if (e.key === 'ArrowDown') item.y += delta;
            });
            this.render();
        }
    }

    handleCanvasMousedown(e) {
        if (e.target.id === 'canvas-wrap' || e.target.id === 'canvas') {
            if (!e.shiftKey) { this.state.sel = null; this.state.multiSel = []; }
            this.render();
        }
    }

    handleCanvasDrop(e) {
        e.preventDefault();
        const type = e.dataTransfer.getData('type');
        if (type === 'field') {
            const field = e.dataTransfer.getData('f');
            const rect = this.dom.canvas.getBoundingClientRect();
            this.addElement('field', field, e.clientX - rect.left - this.state.cfg.offX, e.clientY - rect.top - this.state.cfg.offY);
        }
    }

    handleSplitDrag(e, key, line) {
        e.preventDefault();
        const startY = e.clientY, startSplit = key === 'footerY' ? this.footerY() : this.state.cfg[key];
        const onMove = (ev) => { this.state.cfg[key] = Math.max(0, startSplit + (ev.clientY - startY)); line.style.top = this.state.cfg[key] + 'px'; };
        const onUp = () => { document.removeEventListener('mousemove', onMove); document.removeEventListener('mouseup', onUp); this.saveState(); };
        document.addEventListener('mousemove', onMove);
        document.addEventListener('mouseup', onUp);
    }

    // ============================================
    // IndexedDB for Templates
    // ============================================
    async initDB() {
        return new Promise((resolve) => {
            const request = indexedDB.open('ReportStudioDB', 1);
            request.onerror = () => resolve();
            request.onsuccess = (e) => { this.db = e.target.result; resolve(); };
            request.onupgradeneeded = (e) => {
                const db = e.target.result;
                if (!db.objectStoreNames.contains('templates')) {
                    db.createObjectStore('templates', { keyPath: 'id', autoIncrement: true });
                }
            };
        });
    }

    async saveTemplate() {
        const name = document.getElementById('template-name').value.trim();
        if (!name) { alert('請輸入範本名稱'); return; }
        if (!this.db) { alert('範本庫初始化失敗'); return; }
        const template = { name, date: new Date().toISOString(), state: JSON.stringify(this.state) };
        const tx = this.db.transaction('templates', 'readwrite');
        tx.objectStore('templates').add(template);
        tx.oncomplete = () => { alert('範本已儲存'); this.loadTemplates(); document.getElementById('template-name').value = ''; };
    }

    async loadTemplates() {
        const list = document.getElementById('template-list');
        if (!this.db) { list.innerHTML = '<p class="hint-text">範本庫初始化失敗</p>'; return; }
        const tx = this.db.transaction('templates', 'readonly');
        const store = tx.objectStore('templates');
        const request = store.getAll();
        request.onsuccess = () => {
            const templates = request.result;
            if (!templates.length) { list.innerHTML = '<p class="hint-text">尚無儲存的範本</p>'; return; }
            list.innerHTML = templates.map(t => `
                <div class="template-item" onclick="app.loadFromTemplate(${t.id})">
                    <span class="template-item-name">${t.name}</span>
                    <span class="template-item-date">${new Date(t.date).toLocaleDateString()}</span>
                    <button class="btn btn-sm btn-danger" onclick="event.stopPropagation();app.deleteTemplate(${t.id})">刪除</button>
                </div>
            `).join('');
        };
    }

    async loadFromTemplate(id) {
        const tx = this.db.transaction('templates', 'readonly');
        const request = tx.objectStore('templates').get(id);
        request.onsuccess = () => {
            if (request.result) {
                const saved = JSON.parse(request.result.state);
                Object.assign(this.state, saved);
                this.render(); this.renderProps(); this.renderFields();
                closeModal('modal-templates');
                alert('範本已載入');
            }
        };
    }

    async deleteTemplate(id) {
        if (!confirm('確定刪除此範本？')) return;
        const tx = this.db.transaction('templates', 'readwrite');
        tx.objectStore('templates').delete(id);
        tx.oncomplete = () => this.loadTemplates();
    }

    // ============================================
    // Canvas Management
    // ============================================
    initCanvas() { this.updateCanvasSize(); }

    updateCanvasSize() {
        const sizes = { 'a4': [210, 297], 'a5': [148, 210], 'receipt80': [80, 297] };
        let [w, h] = sizes[this.state.cfg.size] || [this.state.cfg.w, this.state.cfg.h];
        if (this.state.cfg.orient === 'landscape' && this.state.cfg.size !== 'receipt80') [w, h] = [h, w];
        this.state.cfg.w = w; this.state.cfg.h = h;
        this.dom.canvas.style.width = w + 'mm';
        this.dom.canvas.style.height = this.state.cfg.size === 'receipt80' ? 'auto' : h + 'mm';
        this.dom.canvas.style.minHeight = this.state.cfg.size === 'receipt80' ? '150mm' : '0';
    }

    // ============================================
    // History (Undo)
    // ============================================
    saveState() {
        if (this.history.length > this.maxHistory) this.history.shift();
        this.history.push(JSON.stringify({ els: this.state.els, cfg: this.state.cfg }));
    }

    undo() {
        if (this.history.length > 1) {
            this.history.pop();
            const prev = JSON.parse(this.history[this.history.length - 1]);
            this.state.els = prev.els; this.state.cfg = prev.cfg;
            this.state.sel = null; this.state.multiSel = [];
            this.render(); this.renderProps(); this.updateCanvasSize();
        }
    }

    // ============================================
    // Element Operations
    // ============================================
    addElement(type, txt, x = 20, y = 20, w = 100, h = 30, fs = 12, fw = 'normal', bg = 'transparent', br = 'none') {
        const id = Math.random().toString(36).substr(2, 9);
        const item = { id, type, txt, x, y, w, h, fs, fw, bg, br, color: '#000000', align: 'center', locked: false };
        if (type === 'field') item.field = txt;
        if (type === 'footer' && y === null) item.y = (this.state.cfg.h * 3.78) - 30;
        this.state.els.push(item);
        this.state.sel = id;
        this.render(); this.saveState();
        return item;
    }

    addTable() {
        const cols = parseInt(document.getElementById('tbl-cols').value, 10);
        const headH = parseInt(document.getElementById('tbl-hh').value, 10);
        const item = { id: Math.random().toString(), type: 'table', x: 20, y: 80, w: 0, h: 0, cols: Array(cols).fill('').map((_, i) => 'H' + (i + 1)), fields: Array(cols).fill(''), colW: Array(cols).fill(50), headH, rowH: 30 };
        this.state.els.push(item);
        this.state.cfg.mode = 'group';
        this.state.sel = item.id;
        closeModal('modal-tbl');
        this.render(); this.saveState();
    }

    duplicateElement() {
        const ids = this.state.multiSel.length ? this.state.multiSel : (this.state.sel ? [this.state.sel] : []);
        ids.forEach(id => {
            const orig = this.state.els.find(x => x.id === id);
            if (orig) {
                const clone = JSON.parse(JSON.stringify(orig));
                clone.id = Math.random().toString(36);
                clone.x += 10; clone.y += 10;
                this.state.els.push(clone);
            }
        });
        this.render(); this.saveState();
    }

    deleteElement() {
        const ids = this.state.multiSel.length ? this.state.multiSel : (this.state.sel ? [this.state.sel] : []);
        this.state.els = this.state.els.filter(x => !ids.includes(x.id) || x.locked);
        this.state.sel = null; this.state.multiSel = [];
        this.render(); this.saveState();
    }

    setZOrder(direction) {
        const id = this.state.sel;
        const idx = this.state.els.findIndex(x => x.id === id);
        if (idx < 0) return;
        const el = this.state.els.splice(idx, 1)[0];
        direction === 1 ? this.state.els.push(el) : this.state.els.unshift(el);
        this.render(); this.saveState();
    }

    toggleLock() {
        const item = this.state.els.find(x => x.id === this.state.sel);
        if (item) { item.locked = !item.locked; this.render(); }
    }

    updateElement(id, key, value) {
        const el = this.state.els.find(x => x.id === id);
        if (el) { el[key] = value; this.render(); }
    }

    updateTableColumn(id, index, value) {
        const el = this.state.els.find(x => x.id === id);
        if (el) { el.cols[index] = value; this.render(); }
    }

    alignElements(direction) {
        if (this.state.multiSel.length < 2) { alert('請先按住 Shift 選取多個元件'); return; }
        const items = this.state.multiSel.map(id => this.state.els.find(x => x.id === id)).filter(x => x && !x.locked);
        if (!items.length) return;
        let ref;
        switch (direction) {
            case 'left': ref = Math.min(...items.map(i => i.x)); items.forEach(i => i.x = ref); break;
            case 'right': ref = Math.max(...items.map(i => i.x + i.w)); items.forEach(i => i.x = ref - i.w); break;
            case 'center': ref = items.reduce((a, i) => a + i.x + i.w / 2, 0) / items.length; items.forEach(i => i.x = ref - i.w / 2); break;
            case 'top': ref = Math.min(...items.map(i => i.y)); items.forEach(i => i.y = ref); break;
            case 'bottom': ref = Math.max(...items.map(i => i.y + i.h)); items.forEach(i => i.y = ref - i.h); break;
            case 'middle': ref = items.reduce((a, i) => a + i.y + i.h / 2, 0) / items.length; items.forEach(i => i.y = ref - i.h / 2); break;
        }
        this.render(); this.saveState();
    }

    selectAll() {
        if (!this.state.els.length) return;
        this.state.multiSel = this.state.els.map(el => el.id);
        this.state.sel = this.state.els[0].id;
        this.render();
    }

    // ============================================
    // Rendering
    // ============================================
    render() {
        if (this.renderPending) return;
        this.renderPending = true;
        requestAnimationFrame(() => { this.doRender(); this.renderPending = false; });
    }

    doRender() {
        const canvas = this.dom.canvas;
        const { splitLine, footerLine, guideX, guideY, watermark } = this.dom;
        canvas.innerHTML = '';
        canvas.appendChild(splitLine);
        canvas.appendChild(footerLine);
        canvas.appendChild(guideX);
        canvas.appendChild(guideY);
        canvas.appendChild(watermark);
        splitLine.style.display = this.state.cfg.mode === 'group' ? 'block' : 'none';
        splitLine.style.top = this.state.cfg.splitY + 'px';
        footerLine.style.display = splitLine.style.display;
        footerLine.style.top = this.footerY() + 'px';
        watermark.textContent = this.state.cfg.watermark;
        this.state.els.forEach((item, idx) => {
            if (item.type === 'table') this.renderTable(item, idx);
            else this.renderItem(item, idx);
        });
        const bar = this.dom.floatBar;
        if (this.state.sel) {
            const sel = this.state.els.find(x => x.id === this.state.sel);
            if (sel) {
                bar.style.display = 'flex';
                bar.style.top = (sel.y + this.state.cfg.offY - 50) + 'px';
                bar.style.left = (sel.x + this.state.cfg.offX) + 'px';
                const lockBtn = document.getElementById('btn-lock');
                if (lockBtn) lockBtn.innerHTML = `<span class="material-symbols-outlined">${sel.locked ? 'lock' : 'lock_open'}</span>`;
                this.renderProps(sel);
                return;
            }
        }
        bar.style.display = 'none';
        this.renderProps(null);
    }

    renderItem(item, idx) {
        const { cfg, sel, multiSel } = this.state;
        const div = document.createElement('div');
        div.className = 'canvas-element';
        if (sel === item.id) div.classList.add('selected');
        if (multiSel.includes(item.id)) div.classList.add('multi-selected');
        if (item.locked) div.classList.add('locked');
        if (item.type === 'formula') div.classList.add('formula-element');
        div.style.left = (item.x + cfg.offX) + 'px';
        div.style.top = (item.y + cfg.offY) + 'px';
        div.style.width = item.w + 'px';
        div.style.height = item.h + 'px';
        div.style.zIndex = idx + 1;
        div.style.background = item.bg;
        div.style.border = item.br;
        if (item.br === 'none' && sel === item.id) div.style.border = '1px dashed #ccc';
        div.style.color = item.color;
        div.style.fontSize = item.fs + 'px';
        div.style.fontWeight = item.fw;
        const txt = item.type === 'field' ? `[${item.txt}]` : (item.type === 'formula' ? item.txt : item.txt);
        const justifyMap = { center: 'center', right: 'flex-end', left: 'flex-start' };
        div.style.display = 'flex';
        div.style.alignItems = 'center';
        div.style.justifyContent = justifyMap[item.align] || 'center';
        div.innerHTML = `<div class="canvas-element-value" style="text-align:${item.align}">${txt}</div>`;
        if (sel === item.id && !item.locked) {
            const handle = document.createElement('div');
            handle.className = 'resize-handle rh-se';
            handle.addEventListener('mousedown', (e) => { e.stopPropagation(); this.startDrag(e, item, 'resize'); });
            div.appendChild(handle);
        }
        div.addEventListener('mousedown', (e) => {
            e.stopPropagation();
            if (e.shiftKey) {
                if (!this.state.multiSel.includes(item.id)) this.state.multiSel.push(item.id);
                else this.state.multiSel = this.state.multiSel.filter(id => id !== item.id);
            } else {
                this.state.sel = item.id;
                this.state.multiSel = [];
            }
            this.render();
            if (!item.locked) this.startDrag(e, item, 'move');
        });
        this.dom.canvas.appendChild(div);
    }

    renderTable(item, idx) {
        const { cfg, sel } = this.state;
        const totalWidth = item.colW.reduce((a, b) => a + b, 0);
        const totalHeight = item.headH + item.rowH;
        const div = document.createElement('div');
        div.className = 'canvas-element table-element ' + (sel === item.id ? 'selected' : '');
        div.style.left = (item.x + cfg.offX) + 'px';
        div.style.top = (item.y + cfg.offY) + 'px';
        div.style.width = totalWidth + 'px';
        div.style.height = totalHeight + 'px';
        div.style.zIndex = idx + 1;
        let html = '';
        if (item.headH > 0) {
            html += `<div style="display:flex;height:${item.headH}px">`;
            item.cols.forEach((col, i) => html += `<div style="width:${item.colW[i]}px;border:1px solid #000;background:#f8fafc;padding:4px;font-size:12px;overflow:hidden;display:flex;align-items:center;justify-content:center;text-align:center">${col}</div>`);
            html += '</div>';
        }
        html += `<div style="display:flex;height:${item.rowH}px">`;
        item.fields.forEach((field, i) => html += `<div class="drop-zone" data-id="${item.id}" data-idx="${i}" style="width:${item.colW[i]}px;border:1px solid #94a3b8;padding:4px;font-size:12px;background:rgba(255,255,255,0.8);display:flex;align-items:center;justify-content:center">${field ? `[${field}]` : ''}</div>`);
        html += '</div>';
        div.innerHTML = html;
        div.addEventListener('mousedown', (e) => { e.stopPropagation(); this.state.sel = item.id; this.render(); this.startDrag(e, item, 'move'); });
        div.querySelectorAll('.drop-zone').forEach(zone => {
            zone.addEventListener('dragover', (e) => e.preventDefault());
            zone.addEventListener('drop', (e) => { e.preventDefault(); e.stopPropagation(); const field = e.dataTransfer.getData('f'); if (field) { item.fields[zone.dataset.idx] = field; this.render(); this.saveState(); } });
        });
        this.dom.canvas.appendChild(div);
    }

    startDrag(e, item, mode) {
        const startX = e.clientX, startY = e.clientY;
        const origX = item.x, origY = item.y, origW = item.w, origH = item.h;
        const { guideX, guideY } = this.dom;
        const onMove = (ev) => {
            const dx = ev.clientX - startX, dy = ev.clientY - startY;
            if (mode === 'move') {
                let newX = origX + dx, newY = origY + dy, snapX = null, snapY = null;
                this.state.els.forEach(other => {
                    if (other.id === item.id) return;
                    if (Math.abs(newX - other.x) < 5) { newX = other.x; snapY = other.x; }
                    else if (Math.abs(newX - (other.x + other.w)) < 5) { newX = other.x + other.w; snapY = other.x + other.w; }
                    if (Math.abs(newY - other.y) < 5) { newY = other.y; snapX = other.y; }
                    else if (Math.abs(newY - (other.y + other.h)) < 5) { newY = other.y + other.h; snapX = other.y + other.h; }
                });
                item.x = newX; item.y = newY;
                guideX.style.display = snapX !== null ? 'block' : 'none';
                if (snapX) guideX.style.top = (snapX + this.state.cfg.offY) + 'px';
                guideY.style.display = snapY !== null ? 'block' : 'none';
                if (snapY) guideY.style.left = (snapY + this.state.cfg.offX) + 'px';
            } else {
                item.w = Math.max(2, origW + dx);
                item.h = Math.max(2, origH + dy);
            }
            this.render();
        };
        const onUp = () => { document.removeEventListener('mousemove', onMove); document.removeEventListener('mouseup', onUp); guideX.style.display = 'none'; guideY.style.display = 'none'; this.saveState(); };
        document.addEventListener('mousemove', onMove);
        document.addEventListener('mouseup', onUp);
    }

    // ============================================
    // Properties Panel
    // ============================================
    renderProps(item = null) {
        const props = this.dom.props;
        if (!item) {
            props.innerHTML = `
                <div class="form-group"><label class="form-label">紙張</label><select class="form-control" id="prop-size"><option value="a4" ${this.state.cfg.size === 'a4' ? 'selected' : ''}>A4</option><option value="a5" ${this.state.cfg.size === 'a5' ? 'selected' : ''}>A5</option></select></div>
                <div class="form-group"><label class="form-label">方向</label><select class="form-control" id="prop-orient"><option value="landscape" ${this.state.cfg.orient === 'landscape' ? 'selected' : ''}>橫向</option><option value="portrait" ${this.state.cfg.orient === 'portrait' ? 'selected' : ''}>直向</option></select></div>
                <div class="form-group"><label class="form-label">模式</label><select class="form-control" id="prop-mode"><option value="single" ${this.state.cfg.mode === 'single' ? 'selected' : ''}>單頁</option><option value="group" ${this.state.cfg.mode === 'group' ? 'selected' : ''}>自動分頁</option></select></div>
                <div class="form-group"><label class="form-label">全域偏移</label><div class="form-row"><input class="form-control" type="number" id="prop-offX" placeholder="X" value="${this.state.cfg.offX}"><input class="form-control" type="number" id="prop-offY" placeholder="Y" value="${this.state.cfg.offY}"></div></div>`;
            props.querySelector('#prop-size').addEventListener('change', (e) => { this.state.cfg.size = e.target.value; this.updateCanvasSize(); this.saveState(); });
            props.querySelector('#prop-orient').addEventListener('change', (e) => { this.state.cfg.orient = e.target.value; this.updateCanvasSize(); this.saveState(); });
            props.querySelector('#prop-mode').addEventListener('change', (e) => { this.state.cfg.mode = e.target.value; this.render(); this.saveState(); });
            props.querySelector('#prop-offX').addEventListener('change', (e) => { this.state.cfg.offX = parseInt(e.target.value, 10); this.render(); this.saveState(); });
            props.querySelector('#prop-offY').addEventListener('change', (e) => { this.state.cfg.offY = parseInt(e.target.value, 10); this.render(); this.saveState(); });
            return;
        }
        if (item.type !== 'table') {
            props.innerHTML = `
                <div class="form-group"><label class="form-label">文字內容</label><textarea rows="2" class="form-control" id="prop-txt">${item.txt}</textarea></div>
                <div class="form-group"><label class="form-label">字體大小</label><input type="number" class="form-control" id="prop-fs" value="${item.fs}"></div>
                <div class="form-row form-group"><div style="flex:1"><label class="form-label">文字色</label><input type="color" class="form-control" id="prop-color" style="height:30px" value="${item.color}"></div><div style="flex:1"><label class="form-label">背景色</label><input type="color" class="form-control" id="prop-bg" style="height:30px" value="${item.bg === 'transparent' ? '#ffffff' : item.bg}"></div></div>
                <div class="form-group"><label class="form-label">邊框</label><select class="form-control" id="prop-br"><option value="none" ${item.br === 'none' ? 'selected' : ''}>無</option><option value="1px solid #000000" ${item.br.includes('1px') ? 'selected' : ''}>細線</option><option value="2px solid #000000" ${item.br.includes('2px') ? 'selected' : ''}>粗線</option></select></div>
                <div class="form-group"><label class="form-label">位置 (X, Y)</label><div class="form-row"><input type="number" class="form-control" id="prop-x" value="${item.x}"><input type="number" class="form-control" id="prop-y" value="${item.y}"></div></div>
                <div class="form-group"><label class="form-label">尺寸 (W, H)</label><div class="form-row"><input type="number" class="form-control" id="prop-w" value="${item.w}"><input type="number" class="form-control" id="prop-h" value="${item.h}"></div></div>`;
            props.querySelector('#prop-txt').addEventListener('input', (e) => this.updateElement(item.id, 'txt', e.target.value));
            props.querySelector('#prop-fs').addEventListener('input', (e) => this.updateElement(item.id, 'fs', parseInt(e.target.value, 10)));
            props.querySelector('#prop-color').addEventListener('input', (e) => this.updateElement(item.id, 'color', e.target.value));
            props.querySelector('#prop-bg').addEventListener('input', (e) => this.updateElement(item.id, 'bg', e.target.value));
            props.querySelector('#prop-br').addEventListener('change', (e) => this.updateElement(item.id, 'br', e.target.value));
            props.querySelector('#prop-x').addEventListener('change', (e) => this.updateElement(item.id, 'x', parseInt(e.target.value, 10)));
            props.querySelector('#prop-y').addEventListener('change', (e) => this.updateElement(item.id, 'y', parseInt(e.target.value, 10)));
            props.querySelector('#prop-w').addEventListener('change', (e) => this.updateElement(item.id, 'w', parseInt(e.target.value, 10)));
            props.querySelector('#prop-h').addEventListener('change', (e) => this.updateElement(item.id, 'h', parseInt(e.target.value, 10)));
        } else {
            let html = `<div class="form-group"><label class="form-label">表頭高 (0=隱藏)</label><input class="form-control" type="number" id="prop-headH" value="${item.headH}"></div><div class="form-label" style="margin-top:10px">欄位名稱</div>`;
            item.cols.forEach((col, i) => html += `<div class="form-row" style="margin-top:5px;align-items:center"><input class="form-control prop-col" data-idx="${i}" value="${col}" placeholder="${item.fields[i] ? '[' + item.fields[i] + ']' : ''}"><label style="white-space:nowrap;font-size:12px"><input type="checkbox" class="prop-sum" data-idx="${i}" ${item.sum?.[i] ? 'checked' : ''}> 加總</label></div>`);
            html += `<p class="hint-text">勾選「加總」會在表尾產生合計列；搭配「分組小計」會在每組後產生小計列</p>`;
            props.innerHTML = html;
            props.querySelectorAll('.prop-sum').forEach(cb => cb.addEventListener('change', (e) => { item.sum = item.sum || []; item.sum[e.target.dataset.idx] = e.target.checked; this.saveState(); }));
            props.querySelector('#prop-headH').addEventListener('change', (e) => this.updateElement(item.id, 'headH', parseInt(e.target.value, 10)));
            props.querySelectorAll('.prop-col').forEach(input => input.addEventListener('input', (e) => this.updateTableColumn(item.id, parseInt(e.target.dataset.idx, 10), e.target.value)));
        }
    }

    switchTab(btn, tabId) {
        document.querySelectorAll('.tab-btn').forEach(x => x.classList.remove('active'));
        document.querySelectorAll('.tab-content').forEach(x => x.classList.remove('active'));
        btn.classList.add('active');
        document.getElementById(tabId).classList.add('active');
    }

    // ============================================
    // Data Import (Excel/CSV/JSON)
    // ============================================
    async loadDataFile(input) {
        const file = input.files[0];
        if (!file) return;
        try {
            // CSV 也交給 SheetJS，處理引號內的逗號（如 "1,234"）；raw:false 保留 Excel 顯示格式
            const workbook = /\.csv$/i.test(file.name)
                ? XLSX.read(await file.text(), { type: 'string' })
                : XLSX.read(await file.arrayBuffer(), { type: 'array' });
            const data = XLSX.utils.sheet_to_json(workbook.Sheets[workbook.SheetNames[0]], { defval: '', raw: false });
            if (data && data.length) {
                this.state.data = data;
                this.state.fields = Object.keys(data[0]);
                this.detectFieldTypes();
                this.renderFields();
                this.updateDataInfo();
                alert(`已載入 ${data.length} 筆資料`);
            }
        } catch (err) {
            console.error('載入失敗:', err);
            alert('檔案解析失敗');
        }
    }

    importJson() {
        try {
            const text = document.getElementById('json-input').value;
            const data = JSON.parse(text);
            if (!Array.isArray(data) || !data.length) { alert('請輸入有效的 JSON 陣列'); return; }
            this.state.data = data;
            this.state.fields = Object.keys(data[0]);
            this.detectFieldTypes();
            this.renderFields();
            this.updateDataInfo();
            closeModal('modal-json');
            alert(`已載入 ${data.length} 筆資料`);
        } catch (err) {
            alert('JSON 格式錯誤');
        }
    }

    detectFieldTypes() {
        this.state.fieldTypes = {};
        this.state.fields.forEach(field => {
            const values = this.state.data.map(d => d[field]).filter(v => v !== null && v !== undefined && v !== '');
            if (!values.length) { this.state.fieldTypes[field] = 'text'; return; }
            const isNumber = values.every(v => !isNaN(parseFloat(v)));
            const isDate = values.every(v => !isNaN(Date.parse(v)));
            this.state.fieldTypes[field] = isNumber ? 'number' : (isDate ? 'date' : 'text');
        });
    }

    updateDataInfo() {
        this.dom.dataInfo?.classList.remove('hidden');
        if (this.dom.dataCount) this.dom.dataCount.textContent = `${this.state.data.length} 筆資料`;
        if (this.dom.groupField) {
            this.dom.groupField.innerHTML = '<option value="">-- 選擇欄位 --</option>' + this.state.fields.map(f => `<option value="${f}">${f}</option>`).join('');
        }
    }

    clearData() {
        this.state.data = [];
        this.state.fields = [];
        this.state.fieldTypes = {};
        this.dom.dataInfo?.classList.add('hidden');
        this.dom.fieldList.innerHTML = '';
    }

    renderFields() {
        const container = this.dom.fieldList;
        container.innerHTML = '';
        this.state.fields.forEach(field => {
            const tag = document.createElement('div');
            tag.className = 'field-tag';
            if (this.state.fieldTypes[field] === 'number') tag.classList.add('field-number');
            if (this.state.fieldTypes[field] === 'date') tag.classList.add('field-date');
            tag.textContent = field;
            tag.draggable = true;
            tag.addEventListener('dragstart', (e) => { e.dataTransfer.setData('type', 'field'); e.dataTransfer.setData('f', field); });
            container.appendChild(tag);
        });
    }

    showDataPreview() {
        const content = document.getElementById('data-preview-content');
        const count = document.getElementById('preview-count');
        if (!this.state.data.length) { content.innerHTML = '<p class="hint-text">無資料</p>'; return; }
        const preview = this.state.data.slice(0, 20);
        count.textContent = `(顯示前 20 筆，共 ${this.state.data.length} 筆)`;
        content.innerHTML = `<table><thead><tr>${this.state.fields.map(f => `<th>${f}</th>`).join('')}</tr></thead><tbody>${preview.map(row => `<tr>${this.state.fields.map(f => `<td>${row[f] || ''}</td>`).join('')}</tr>`).join('')}</tbody></table>`;
        openModal('modal-data-preview');
    }

    // ============================================
    // Formula Engine
    // ============================================
    evaluateFormula(formula) {
        if (!formula.startsWith('=')) return formula;
        const match = formula.match(/^=\s*(SUM|COUNT|AVG)\((.+)\)\s*$/i);
        if (!match) return formula;
        const func = match[1].toUpperCase(), field = match[2].trim();
        const values = this.state.data.map(d => this.num(d[field]));
        switch (func) {
            case 'SUM': return this.fmtNum(values.reduce((a, b) => a + b, 0));
            case 'COUNT': return values.length.toString();
            case 'AVG': return values.length ? (values.reduce((a, b) => a + b, 0) / values.length).toFixed(2) : '0';
            default: return formula;
        }
    }

    applyConditionalFormat(value, format) {
        if (format === 'none') return '';
        const num = parseFloat(value);
        if (isNaN(num)) return '';
        if (format === 'sign') return num > 0 ? 'value-positive' : (num < 0 ? 'value-negative' : 'value-zero');
        return '';
    }

    setCondFormat(value) { this.state.cfg.condFormat = value; }

    setWatermark() {
        this.state.cfg.watermark = document.getElementById('watermark-text').value;
        this.render();
    }

    enableGrouping() {
        const field = this.dom.groupField?.value || '';
        this.state.cfg.groupField = field;
        this.saveState();
        alert(field ? `已啟用依「${field}」分組（自動分頁模式下生效；在表格屬性勾選要加總的欄位）` : '已取消分組');
    }

    // ============================================
    // PDF Background
    // ============================================
    async loadPdfBg(input) {
        const file = input.files[0];
        if (!file) return;
        try {
            const buffer = await file.arrayBuffer();
            const pdf = await pdfjsLib.getDocument(buffer).promise;
            const page = await pdf.getPage(1);
            const viewport = page.getViewport({ scale: 2.0 });
            const canvas = document.createElement('canvas');
            canvas.width = viewport.width;
            canvas.height = viewport.height;
            await page.render({ canvasContext: canvas.getContext('2d'), viewport }).promise;
            this.state.bgUrl = canvas.toDataURL();
            this.updateBgOpacity(50);
            this.dom.bgCtrl.classList.add('show');
        } catch (error) {
            console.error('PDF 載入失敗:', error);
            alert('PDF 載入失敗');
        }
    }

    updateBgOpacity(value) {
        if (!this.state.bgUrl) return;
        const alpha = value / 100;
        const overlay = `linear-gradient(rgba(255,255,255,${alpha}),rgba(255,255,255,${alpha}))`;
        this.dom.canvas.style.backgroundImage = `${overlay}, url(${this.state.bgUrl})`;
        this.dom.canvas.style.backgroundSize = '100% 100%';
    }

    clearBg() {
        this.state.bgUrl = null;
        this.dom.canvas.style.backgroundImage = 'linear-gradient(#e2e8f0 1px, transparent 1px), linear-gradient(90deg, #e2e8f0 1px, transparent 1px)';
        this.dom.canvas.style.backgroundSize = '20px 20px';
        this.dom.bgCtrl.classList.remove('show');
        this.dom.fileInputs.pdf.value = '';
    }

    // ============================================
    // Project Save/Load
    // ============================================
    saveProject() {
        const blob = new Blob([JSON.stringify({ v: '10.0', ...this.state })], { type: 'application/json' });
        const link = document.createElement('a');
        link.href = URL.createObjectURL(blob);
        link.download = `report-${Date.now()}.prs`;
        link.click();
    }

    loadProject() { this.dom.fileInputs.proj.click(); }

    readProject(input) {
        const file = input.files[0];
        if (!file) return;
        const reader = new FileReader();
        reader.onload = (e) => {
            try {
                const project = JSON.parse(e.target.result);
                this.state.els = project.els || [];
                this.state.cfg = project.cfg || this.state.cfg;
                this.state.data = project.data || [];
                this.state.fields = project.fields || [];
                this.render(); this.renderProps(); this.renderFields();
                alert('專案已載入');
            } catch (err) { alert('格式錯誤'); }
        };
        reader.readAsText(file);
    }

    // ============================================
    // Demo Templates
    // ============================================
    loadDemo(type) {
        if (!confirm('覆蓋目前內容？')) return;
        this.state.els = [];
        if (type === 'invoice') {
            this.state.cfg.mode = 'group';
            this.state.cfg.splitY = 160;
            this.addElement('text', '', 20, 110, 700, 2, 12, 'normal', 'transparent', '2px solid #000000');
            this.addElement('title', '電子發票', 250, 40, 300, 30, 24, 'bold');
            this.addElement('text', '日期: 2025-01-01', 500, 80, 200, 20);
            const table = { id: 't1', type: 'table', x: 40, y: 170, cols: ['品名', '數量', '單價', '金額'], fields: ['品名', '數量', '單價', '金額'], colW: [250, 80, 100, 100], headH: 30, rowH: 30 };
            this.state.els.push(table);
            this.state.data = [{ 品名: 'A', 數量: '1', 單價: '10', 金額: '10' }, { 品名: 'B', 數量: '2', 單價: '20', 金額: '40' }];
        } else if (type === 'label') {
            this.state.cfg.mode = 'single';
            this.addElement('text', '', 10, 10, 300, 180, 12, 'normal', 'transparent', '2px solid #000000');
            this.addElement('field', '品名', 50, 50, 200, 30, 20, 'bold');
            this.state.data = [{ 品名: '商品A' }];
        }
        this.state.fields = Object.keys(this.state.data[0] || {});
        this.renderFields(); this.render(); this.saveState();
    }

    generateGovTable() {
        if (!confirm('清空畫布並建立「收支概況彙總表」？')) return;
        this.state.els = [];
        this.state.cfg.orient = 'landscape';
        this.state.cfg.mode = 'group';
        this.state.cfg.splitY = 155;
        this.updateCanvasSize();

        // 標題
        this.addElement('title', '近10年度收支概況彙總表', 380, 25, 360, 30, 18, 'bold');
        const unitEl = this.addElement('text', '單位：新臺幣千元', 980, 50, 120, 18, 10, 'normal', 'transparent', 'none');
        unitEl.align = 'right';

        // 表頭第一列 (主標題) Y=70
        const row1Y = 70, row1H = 25, row2Y = 95, row2H = 25;
        const border = '1px solid #000000';

        // 第一列標題 (部分跨兩列)
        const headers1 = [
            { t: '年度別', x: 30, w: 55, h: 50 },
            { t: '業務總收入\n(含基金來源)', x: 85, w: 85, h: 50 },
            { t: '業務總支出\n(含基金用途)', x: 170, w: 85, h: 50 },
            { t: '年度賸餘\n(短 絀)', x: 255, w: 70, h: 50 },
            { t: '賸 餘\n繳庫數', x: 325, w: 55, h: 50 },
            { t: '購建固定資產', x: 380, w: 80, h: 50 },
            // 合併欄位
            { t: '國 庫 增 撥', x: 460, w: 160, h: row1H, merged: true },
            { t: '資    產', x: 620, w: 120, h: row1H, merged: true },
            { t: '負    債', x: 740, w: 80, h: row1H, merged: true },
            { t: '累積賸餘\n(基金餘額)', x: 820, w: 85, h: 50 }
        ];

        // 繪製第一列
        headers1.forEach(h => {
            const el = this.addElement('text', h.t, h.x, row1Y, h.w, h.h, 11, 'bold', 'transparent', border);
            el.align = 'center';
        });

        // 第二列 (合併欄位的子標題) Y=95
        const headers2 = [
            { t: '國庫增撥基金', x: 460, w: 80 },
            { t: '政府補助收入', x: 540, w: 80 },
            { t: '現    金', x: 620, w: 120 },
            { t: '長債餘額', x: 740, w: 80 }
        ];

        headers2.forEach(h => {
            const el = this.addElement('text', h.t, h.x, row2Y, h.w, row2H, 11, 'bold', 'transparent', border);
            el.align = 'center';
        });

        // 資料表格 (隱藏表頭)
        const colWidths = [55, 85, 85, 70, 55, 80, 80, 80, 120, 80, 85];
        const table = {
            id: Math.random().toString(),
            type: 'table',
            x: 30,
            y: 120, // 接在表頭下方
            w: 0, h: 0,
            cols: Array(11).fill(''),
            fields: Array(11).fill(''),
            colW: colWidths,
            headH: 0, // 隱藏內建表頭
            rowH: 28
        };
        this.state.els.push(table);

        // 底部備註
        const noteEl = this.addElement('text', '註：115年度為預算案數，114年度為追加決算數，餘為審定決算數。', 30, 156, 600, 20, 10, 'normal', 'transparent', 'none');
        noteEl.align = 'left';

        // 自動填入範例年度數據
        this.state.data = [];
        for (let i = 115; i >= 106; i--) {
            this.state.data.push({
                年度: i.toString(),
                業務總收入: '',
                業務總支出: '',
                年度賸餘: '',
                賸餘繳庫: '',
                購建固定資產: '',
                國庫增撥基金: '',
                政府補助收入: '',
                現金: '',
                長債餘額: '',
                累積賸餘: ''
            });
        }
        this.state.fields = Object.keys(this.state.data[0]);
        this.renderFields();

        this.state.sel = table.id;
        this.render();
        this.saveState();
        alert('報表結構已建立！請使用「資料/底圖」Tab 匯入 Excel/CSV 資料，並拖曳欄位至表格進行綁定。');
    }

    // ============================================
    // Print & PDF
    // ============================================
    // 排版：把版面 + 資料展開成「每頁有哪些東西、放在哪」，列印 / PDF / 預覽共用
    footerY() { return this.state.cfg.footerY ?? this.state.cfg.h * PX_PER_MM - 40; }

    num(v) { return parseFloat(String(v ?? '').replace(/,/g, '')) || 0; }

    fmtNum(n) { return (Math.round(n * 100) / 100).toLocaleString('en-US', { maximumFractionDigits: 2 }); }

    layout() {
        const { els, cfg, data } = this.state;
        const fixed = els.filter(e => e.type !== 'table');
        if (cfg.mode === 'single') {
            return (data.length ? data : [{}]).map(d => fixed.map(item => ({ item, data: d })));
        }
        const pages = [];
        const footerY = this.footerY();
        const tbl = els.find(e => e.type === 'table'); // ponytail: 只排第一個表格，多表格等有需求再加
        const headEls = fixed.filter(e => e.y < cfg.splitY);
        const footEls = fixed.filter(e => e.y >= footerY);
        const tailEls = fixed.filter(e => e.y >= cfg.splitY && e.y < footerY);
        let page, cy;
        const newPage = () => { page = [...headEls, ...footEls].map(item => ({ item })); pages.push(page); };
        const startRows = () => {
            cy = tbl.y;
            if (tbl.headH > 0) { page.push({ tbl, row: { kind: 'head', h: tbl.headH }, y: cy }); cy += tbl.headH; }
        };
        newPage();
        if (!tbl) { tailEls.forEach(item => page.push({ item })); return pages; }
        startRows();
        this.buildRows(tbl, data).forEach(row => {
            const need = row.kind === 'group' ? row.h + tbl.rowH : row.h; // 組頭不單獨留在頁底
            if (cy + need > footerY) { newPage(); startRows(); }
            page.push({ tbl, row, y: cy });
            cy += row.h;
        });
        // 報表尾（表格下方的備註）：維持與表格的相對距離，放不下就換頁
        if (tailEls.length) {
            let dy = cy - (tbl.y + tbl.headH + tbl.rowH);
            if (Math.max(...tailEls.map(e => e.y + e.h)) + dy > footerY) {
                newPage();
                dy = tbl.y - Math.min(...tailEls.map(e => e.y));
            }
            tailEls.forEach(item => page.push({ item, dy }));
        }
        return pages;
    }

    buildRows(tbl, data) {
        const sumIdx = tbl.fields.map((_, i) => i).filter(i => tbl.sum?.[i]);
        const labelIdx = tbl.fields.findIndex((_, i) => !sumIdx.includes(i));
        const detail = r => ({ kind: 'data', h: tbl.rowH, cells: tbl.fields.map(f => (f ? r[f] ?? '' : '')) });
        const total = (kind, label, rows) => ({
            kind, h: tbl.rowH,
            cells: tbl.fields.map((f, i) => i === labelIdx ? label
                : sumIdx.includes(i) ? this.fmtNum(rows.reduce((a, r) => a + this.num(r[f]), 0)) : '')
        });
        const gf = this.state.cfg.groupField;
        const out = [];
        if (gf) {
            const groups = new Map(); // 依資料出現順序分組，不重排
            data.forEach(r => { const k = r[gf] ?? ''; if (!groups.has(k)) groups.set(k, []); groups.get(k).push(r); });
            groups.forEach((rows, k) => {
                out.push({ kind: 'group', h: tbl.rowH, text: `${gf}：${k}` });
                rows.forEach(r => out.push(detail(r)));
                if (sumIdx.length) out.push(total('sub', '小計', rows));
            });
        } else data.forEach(r => out.push(detail(r)));
        if (sumIdx.length && data.length) out.push(total('total', '合計', data));
        return out;
    }

    renderPage(entries, no, count) {
        const { cfg } = this.state;
        const pg = document.createElement('div');
        pg.className = 'p-pg';
        pg.style.width = cfg.w + 'mm';
        pg.style.height = cfg.h + 'mm';
        if (cfg.watermark) {
            const wm = document.createElement('div');
            wm.className = 'watermark';
            wm.textContent = cfg.watermark;
            pg.appendChild(wm);
        }
        const vars = s => String(s).replaceAll('{{PAGE}}', no).replaceAll('{{TOTAL}}', count).replaceAll('{{DATE}}', new Date().toLocaleDateString());
        entries.forEach(en => pg.appendChild(en.tbl
            ? this.createPrintRow(en.tbl, en.row, en.y)
            : this.createPrintElement(en.item, en.data || this.state.data[0] || {}, en.dy || 0, vars)));
        return pg;
    }

    renderPages(container) {
        const pages = this.layout();
        container.innerHTML = '';
        pages.forEach((p, i) => container.appendChild(this.renderPage(p, i + 1, pages.length)));
        return container.querySelectorAll('.p-pg');
    }

    generatePreview() {
        const box = document.getElementById('preview-pages');
        const tmp = document.createElement('div');
        const pgs = [...this.renderPages(tmp)];
        box.innerHTML = '';
        openModal('modal-preview');
        pgs.forEach((pg, i) => {
            const card = document.createElement('div');
            card.className = 'preview-page';
            card.innerHTML = `<div class="preview-page-thumb"></div><div class="preview-page-label">第 ${i + 1} / ${pgs.length} 頁</div>`;
            const thumb = card.firstChild;
            thumb.style.aspectRatio = `${this.state.cfg.w} / ${this.state.cfg.h}`;
            thumb.appendChild(pg);
            box.appendChild(card);
            pg.style.transformOrigin = '0 0';
            pg.style.transform = `scale(${thumb.clientWidth / pg.offsetWidth})`;
        });
    }

    printDoc() {
        const { cfg } = this.state;
        const c = this.dom.printContainer;
        this.renderPages(c);
        const style = document.createElement('style');
        style.textContent = `@page{size:${cfg.size} ${cfg.orient};margin:0}`;
        c.prepend(style);
        setTimeout(() => window.print(), 500);
    }

    createPrintElement(item, data, dy, vars) {
        const div = document.createElement('div');
        div.className = 'p-el';
        div.style.left = (item.x + this.state.cfg.offX) + 'px';
        div.style.top = (item.y + dy + this.state.cfg.offY) + 'px';
        div.style.width = item.w + 'px';
        div.style.height = item.h + 'px';
        div.style.fontSize = item.fs + 'px';
        div.style.fontWeight = item.fw;
        div.style.background = item.bg;
        div.style.border = item.br;
        div.style.color = item.color;
        const justifyMap = { center: 'center', right: 'flex-end', left: 'flex-start' };
        div.style.justifyContent = justifyMap[item.align] || 'center';
        let value;
        if (item.type === 'field') value = data[item.txt] ?? '';
        else if (item.type === 'formula') value = this.evaluateFormula(item.txt);
        else value = vars(item.txt);
        const formatClass = this.applyConditionalFormat(value, this.state.cfg.condFormat);
        if (formatClass) div.classList.add(formatClass);
        const inner = document.createElement('div');
        inner.className = 'p-txt';
        inner.style.textAlign = item.align;
        inner.textContent = value;
        div.appendChild(inner);
        return div;
    }

    createPrintRow(tbl, row, y) {
        const { cfg } = this.state;
        const el = document.createElement('div');
        el.className = 'p-el p-row p-row-' + row.kind;
        const width = tbl.colW.reduce((a, b) => a + b, 0);
        el.style.left = (tbl.x + cfg.offX) + 'px';
        el.style.top = (y + cfg.offY) + 'px';
        el.style.width = width + 'px';
        el.style.height = row.h + 'px';
        const cells = row.kind === 'group' ? [row.text] : row.kind === 'head' ? tbl.cols : row.cells;
        const widths = row.kind === 'group' ? [width] : tbl.colW;
        cells.forEach((value, i) => {
            const cell = document.createElement('div');
            cell.className = 'p-cell';
            cell.style.width = widths[i] + 'px';
            cell.textContent = value;
            if (row.kind !== 'head' && row.kind !== 'group') {
                const formatClass = this.applyConditionalFormat(value, cfg.condFormat);
                if (formatClass) cell.classList.add(formatClass);
            }
            el.appendChild(cell);
        });
        return el;
    }

    async downloadPdf() {
        const { cfg } = this.state;
        const { jsPDF } = window.jspdf;
        const pdf = new jsPDF({ orientation: cfg.orient === 'landscape' ? 'l' : 'p', unit: 'mm', format: cfg.size });
        const host = document.createElement('div');
        host.style.cssText = 'position:fixed;left:-10000px;top:0';
        document.body.appendChild(host);
        try {
            const pgs = this.renderPages(host);
            for (let i = 0; i < pgs.length; i++) {
                const img = await html2canvas(pgs[i], { scale: 2, useCORS: true });
                if (i) pdf.addPage();
                pdf.addImage(img.toDataURL('image/jpeg', 0.92), 'JPEG', 0, 0, cfg.w, cfg.h);
            }
            pdf.save(`report-${Date.now()}.pdf`);
        } catch (err) {
            console.error('PDF 產生失敗:', err);
            alert('PDF 產生失敗');
        } finally {
            host.remove();
        }
    }
}

// ============================================
// Global Instance & Functions
// ============================================
let app;
document.addEventListener('DOMContentLoaded', () => { app = new ReportBuilder(); });

function undo() { app.undo(); }
function saveProject() { app.saveProject(); }
function loadProject() { app.loadProject(); }
function printDoc() { app.printDoc(); }
function downloadPdf() { app.downloadPdf(); }
function addEl(type, txt, x, y, w, h, fs, fw, bg, br) { return app.addElement(type, txt, x, y, w, h, fs, fw, bg, br); }
function addTable() { app.addTable(); }
function dupEl() { app.duplicateElement(); }
function delEl() { app.deleteElement(); }
function zOrder(d) { app.setZOrder(d); }
function toggleLock() { app.toggleLock(); }
function genGovTable() { app.generateGovTable(); }
function loadDemo(t) { app.loadDemo(t); }
function updBgOp(v) { app.updateBgOpacity(v); }
function clrBg() { app.clearBg(); }
function openModal(id) { document.getElementById(id)?.classList.add('show'); }
function closeModal(id) { document.getElementById(id)?.classList.remove('show'); }
function importJson() { app.importJson(); }
function saveTemplate() { app.saveTemplate(); }
function alignElements(d) { app.alignElements(d); }
function setCondFormat(v) { app.setCondFormat(v); }
function setWatermark() { app.setWatermark(); }
function enableGrouping() { app.enableGrouping(); }
function clearData() { app.clearData(); }
function selectAll() { app.selectAll(); }

// Panel Toggle Function
function togglePanel(side) {
    const panel = document.getElementById(`${side}-panel`);
    if (panel) {
        panel.classList.toggle('collapsed');
    }
}
