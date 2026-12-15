/**
 * Pro Report Studio v10.0 - 公務報表專用版
 * 主應用程式
 */

const PX_PER_MM = 3.78;

function escapeHtml(str) {
    return String(str ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

function generateId() {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
        return crypto.randomUUID();
    }
    return 'el-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10);
}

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
            fieldFormats: {}, // 每欄的 Excel 數字格式，顯示用
            sel: null,
            multiSel: [],
            cfg: this.defaultCfg(),
            bgUrl: null
        };
        this.history = [];
        this.maxHistory = 20;
        this.renderPending = false;
        this.lastPropKey = null;
        this.arrowDirty = false;
        this.dom = {};
        this.db = null;
        this.init();
    }

    defaultCfg() {
        return {
            size: 'a4',
            orient: 'landscape',
            w: 297, h: 210,
            mode: 'single',
            splitY: 150,
            offX: 0, offY: 0,
            condFormat: 'none',
            watermark: '',
            groupField: '',
            groupPageBreak: false,
            padRows: false
        };
    }

    getItemSize(item) {
        if (item.type === 'table') {
            return {
                w: item.colW.reduce((a, b) => a + b, 0),
                h: item.headH + item.rowH
            };
        }
        return { w: item.w, h: item.h };
    }

    syncUiFromState() {
        this.updateCanvasSize();
        const condEl = document.getElementById('cond-format');
        if (condEl) condEl.value = this.state.cfg.condFormat || 'none';
        const wmEl = document.getElementById('watermark-text');
        if (wmEl) wmEl.value = this.state.cfg.watermark || '';
        if (this.state.data.length) {
            if (!this.state.fields.length) this.state.fields = Object.keys(this.state.data[0]);
            this.detectFieldTypes();
            this.renderFields();
            this.updateDataInfo();
        } else {
            this.dom.dataInfo?.classList.add('hidden');
            this.dom.fieldList.innerHTML = '';
            if (this.dom.groupField) {
                this.dom.groupField.innerHTML = '<option value="">-- 選擇欄位 --</option>';
            }
        }
        if (this.dom.groupField) this.dom.groupField.value = this.state.cfg.groupField || '';
        this.lastPropKey = null;
        this.render();
        const sel = this.state.sel ? this.state.els.find(x => x.id === this.state.sel) : null;
        this.renderProps(sel || null);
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
        document.addEventListener('keyup', (e) => this.handleKeyup(e));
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
        const target = e.target;
        if (target && (['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName) || target.isContentEditable)) {
            return;
        }
        if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') { e.preventDefault(); this.undo(); return; }
        if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'a') { e.preventDefault(); this.selectAll(); return; }
        if (e.key === 'Delete' && (this.state.sel || this.state.multiSel.length)) { e.preventDefault(); this.deleteElement(); return; }
        if (e.key === 'Escape') { this.state.sel = null; this.state.multiSel = []; this.render(); return; }
        if ((this.state.sel || this.state.multiSel.length) && ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.key)) {
            e.preventDefault();
            const delta = e.shiftKey ? 10 : 1;
            const ids = this.state.multiSel.length ? this.state.multiSel : [this.state.sel];
            const items = ids.map(id => this.state.els.find(x => x.id === id)).filter(x => x && !x.locked);
            if (!items.length) return;
            items.forEach(item => {
                if (e.key === 'ArrowLeft') item.x -= delta;
                if (e.key === 'ArrowRight') item.x += delta;
                if (e.key === 'ArrowUp') item.y -= delta;
                if (e.key === 'ArrowDown') item.y += delta;
            });
            this.arrowDirty = true;
            this.render();
            this.syncPropCoords();
        }
    }

    handleKeyup(e) {
        if (this.arrowDirty && ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.key)) {
            this.arrowDirty = false;
            this.saveState();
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
        const onMove = (ev) => {
            const v = startSplit + (ev.clientY - startY);
            const pageH = this.state.cfg.h * PX_PER_MM;
            // 頁首線 ≤ 頁尾線 ≤ 頁面底部，避免兩區重疊或表格排到頁外
            this.state.cfg[key] = key === 'footerY' ? Math.min(Math.max(v, this.state.cfg.splitY), pageH) : Math.min(Math.max(v, 0), this.footerY());
            line.style.top = this.state.cfg[key] + 'px';
        };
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

    idbRequest(request) {
        return new Promise((resolve, reject) => {
            request.onsuccess = () => resolve(request.result);
            request.onerror = () => reject(request.error || new Error('IndexedDB request failed'));
        });
    }

    async saveTemplate() {
        const input = document.getElementById('template-name');
        const name = input.value.trim();
        if (!name) { alert('請輸入範本名稱'); return; }
        if (!this.db) { alert('範本庫初始化失敗'); return; }
        try {
            const template = { name, date: new Date().toISOString(), state: JSON.stringify(this.state) };
            const tx = this.db.transaction('templates', 'readwrite');
            await this.idbRequest(tx.objectStore('templates').add(template));
            alert('範本已儲存');
            input.value = '';
            await this.loadTemplates();
        } catch (err) {
            console.error('儲存範本失敗:', err);
            alert('範本儲存失敗');
        }
    }

    async loadTemplates() {
        const list = document.getElementById('template-list');
        if (!this.db) { list.innerHTML = '<p class="hint-text">範本庫初始化失敗</p>'; return; }
        try {
            const tx = this.db.transaction('templates', 'readonly');
            const templates = await this.idbRequest(tx.objectStore('templates').getAll());
            list.innerHTML = '';
            if (!templates.length) {
                list.innerHTML = '<p class="hint-text">尚無儲存的範本</p>';
                return;
            }
            templates.forEach(t => {
                const row = document.createElement('div');
                row.className = 'template-item';
                row.addEventListener('click', () => this.loadFromTemplate(t.id));

                const nameSpan = document.createElement('span');
                nameSpan.className = 'template-item-name';
                nameSpan.textContent = t.name;

                const dateSpan = document.createElement('span');
                dateSpan.className = 'template-item-date';
                dateSpan.textContent = new Date(t.date).toLocaleDateString();

                const delBtn = document.createElement('button');
                delBtn.className = 'btn btn-sm btn-danger';
                delBtn.textContent = '刪除';
                delBtn.addEventListener('click', (e) => {
                    e.stopPropagation();
                    this.deleteTemplate(t.id);
                });

                row.append(nameSpan, dateSpan, delBtn);
                list.appendChild(row);
            });
        } catch (err) {
            console.error('載入範本列表失敗:', err);
            list.innerHTML = '<p class="hint-text">範本載入失敗</p>';
        }
    }

    async loadFromTemplate(id) {
        if (!this.db) return;
        try {
            const tx = this.db.transaction('templates', 'readonly');
            const record = await this.idbRequest(tx.objectStore('templates').get(id));
            if (!record) return;
            const saved = JSON.parse(record.state);
            this.state.els = Array.isArray(saved.els) ? saved.els : [];
            this.state.cfg = { ...this.defaultCfg(), ...(saved.cfg || {}) };
            this.state.data = Array.isArray(saved.data) ? saved.data : [];
            this.state.fields = Array.isArray(saved.fields) ? saved.fields : [];
            this.state.fieldFormats = saved.fieldFormats || {};
            this.state.sel = null;
            this.state.multiSel = [];
            this.syncUiFromState();
            this.saveState();
            closeModal('modal-templates');
            alert('範本已載入');
        } catch (err) {
            console.error('載入範本失敗:', err);
            alert('範本載入失敗');
        }
    }

    async deleteTemplate(id) {
        if (!this.db || !confirm('確定刪除此範本？')) return;
        try {
            const tx = this.db.transaction('templates', 'readwrite');
            await this.idbRequest(tx.objectStore('templates').delete(id));
            await this.loadTemplates();
        } catch (err) {
            console.error('刪除範本失敗:', err);
            alert('範本刪除失敗');
        }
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
        if (this.history.length >= this.maxHistory) this.history.shift();
        this.history.push(JSON.stringify({ els: this.state.els, cfg: this.state.cfg }));
    }

    undo() {
        if (this.history.length > 1) {
            this.history.pop();
            const prev = JSON.parse(this.history[this.history.length - 1]);
            this.state.els = prev.els;
            this.state.cfg = { ...this.defaultCfg(), ...prev.cfg };
            this.state.sel = null;
            this.state.multiSel = [];
            this.syncUiFromState();
        }
    }

    // ============================================
    // Element Operations
    // ============================================
    addElement(type, txt, x = 20, y = 20, w = 100, h = 30, fs = 12, fw = 'normal', bg = 'transparent', br = 'none') {
        const id = generateId();
        const item = { id, type, txt, x, y, w, h, fs, fw, bg, br, color: '#000000', align: 'center', locked: false };
        if (type === 'field') item.field = txt;
        if (type === 'footer' && y === null) item.y = (this.state.cfg.h * PX_PER_MM) - 30;
        this.state.els.push(item);
        this.state.sel = id;
        this.render(); this.saveState();
        return item;
    }

    addTable() {
        const cols = parseInt(document.getElementById('tbl-cols').value, 10);
        const headH = parseInt(document.getElementById('tbl-hh').value, 10);
        if (!Number.isInteger(cols) || cols < 1 || cols > 50) {
            alert('欄位數量請輸入 1 到 50 之間的整數');
            return;
        }
        if (!Number.isInteger(headH) || headH < 0) {
            alert('表頭高度請輸入大於或等於 0 的整數');
            return;
        }
        const item = { id: generateId(), type: 'table', x: 20, y: 80, w: 0, h: 0, cols: Array(cols).fill('').map((_, i) => 'H' + (i + 1)), fields: Array(cols).fill(''), colW: Array(cols).fill(50), headH, rowH: 30, locked: false };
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
                clone.id = generateId();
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
        if (item) { item.locked = !item.locked; this.render(); this.saveState(); }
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
            case 'right': ref = Math.max(...items.map(i => i.x + this.getItemSize(i).w)); items.forEach(i => i.x = ref - this.getItemSize(i).w); break;
            case 'center': ref = items.reduce((a, i) => a + i.x + this.getItemSize(i).w / 2, 0) / items.length; items.forEach(i => i.x = ref - this.getItemSize(i).w / 2); break;
            case 'top': ref = Math.min(...items.map(i => i.y)); items.forEach(i => i.y = ref); break;
            case 'bottom': ref = Math.max(...items.map(i => i.y + this.getItemSize(i).h)); items.forEach(i => i.y = ref - this.getItemSize(i).h); break;
            case 'middle': ref = items.reduce((a, i) => a + i.y + this.getItemSize(i).h / 2, 0) / items.length; items.forEach(i => i.y = ref - this.getItemSize(i).h / 2); break;
        }
        this.render();
        this.syncPropCoords();
        this.saveState();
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
        const sel = this.state.sel ? this.state.els.find(x => x.id === this.state.sel) : null;
        if (sel) {
            bar.style.display = 'flex';
            bar.style.top = (sel.y + this.state.cfg.offY - 50) + 'px';
            bar.style.left = (sel.x + this.state.cfg.offX) + 'px';
            const lockBtn = document.getElementById('btn-lock');
            if (lockBtn) lockBtn.innerHTML = `<span class="material-symbols-outlined">${sel.locked ? 'lock' : 'lock_open'}</span>`;
        } else {
            bar.style.display = 'none';
        }
        const propKey = sel ? `${sel.id}:${sel.type}` : 'canvas';
        if (propKey !== this.lastPropKey) {
            this.lastPropKey = propKey;
            this.renderProps(sel || null);
        }
    }

    syncPropCoords() {
        const sel = this.state.sel ? this.state.els.find(x => x.id === this.state.sel) : null;
        if (!sel || sel.type === 'table') return;
        const setVal = (id, v) => {
            const el = document.getElementById(id);
            if (el && document.activeElement !== el) el.value = Math.round(v);
        };
        setVal('prop-x', sel.x);
        setVal('prop-y', sel.y);
        setVal('prop-w', sel.w);
        setVal('prop-h', sel.h);
    }

    renderItem(item, idx) {
        const { cfg, sel, multiSel } = this.state;
        const div = document.createElement('div');
        div.className = 'canvas-element';
        div.dataset.id = item.id;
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
        const txt = item.type === 'field' ? `[${item.txt}]` : item.txt;
        const justifyMap = { center: 'center', right: 'flex-end', left: 'flex-start' };
        div.style.display = 'flex';
        div.style.alignItems = 'center';
        div.style.justifyContent = justifyMap[item.align] || 'center';
        const valEl = document.createElement('div');
        valEl.className = 'canvas-element-value';
        valEl.style.textAlign = item.align;
        valEl.textContent = txt;
        div.appendChild(valEl);
        if (sel === item.id && !item.locked) {
            const handle = document.createElement('div');
            handle.className = 'resize-handle rh-se';
            handle.addEventListener('mousedown', (e) => { e.stopPropagation(); this.startDrag(e, item, 'resize', div); });
            div.appendChild(handle);
        }
        div.addEventListener('mousedown', (e) => {
            e.stopPropagation();
            if (e.shiftKey) {
                if (!this.state.multiSel.includes(item.id)) this.state.multiSel.push(item.id);
                else this.state.multiSel = this.state.multiSel.filter(id => id !== item.id);
                this.render();
            } else {
                const selectionChanged = this.state.sel !== item.id || this.state.multiSel.length > 0;
                this.state.sel = item.id;
                this.state.multiSel = [];
                if (selectionChanged) this.render();
                if (!item.locked) this.startDrag(e, item, 'move', div);
            }
        });
        this.dom.canvas.appendChild(div);
    }

    renderTable(item, idx) {
        const { cfg, sel, multiSel } = this.state;
        const { w: totalWidth, h: totalHeight } = this.getItemSize(item);
        const div = document.createElement('div');
        div.className = 'canvas-element table-element';
        div.dataset.id = item.id;
        if (sel === item.id) div.classList.add('selected');
        if (multiSel.includes(item.id)) div.classList.add('multi-selected');
        if (item.locked) div.classList.add('locked');
        div.style.left = (item.x + cfg.offX) + 'px';
        div.style.top = (item.y + cfg.offY) + 'px';
        div.style.width = totalWidth + 'px';
        div.style.height = totalHeight + 'px';
        div.style.zIndex = idx + 1;
        if (item.headH > 0) {
            const headRow = document.createElement('div');
            headRow.style.cssText = `display:flex;height:${item.headH}px`;
            item.cols.forEach((col, i) => {
                const cell = document.createElement('div');
                cell.style.cssText = `width:${item.colW[i]}px;border:1px solid #000;background:#f8fafc;padding:4px;font-size:12px;overflow:hidden;display:flex;align-items:center;justify-content:center;text-align:center`;
                cell.textContent = col;
                headRow.appendChild(cell);
            });
            div.appendChild(headRow);
        }
        const dataRow = document.createElement('div');
        dataRow.style.cssText = `display:flex;height:${item.rowH}px`;
        item.fields.forEach((field, i) => {
            const zone = document.createElement('div');
            zone.className = 'drop-zone';
            zone.dataset.id = item.id;
            zone.dataset.idx = i;
            zone.style.cssText = `width:${item.colW[i]}px;border:1px solid #94a3b8;padding:4px;font-size:12px;background:rgba(255,255,255,0.8);display:flex;align-items:center;justify-content:center`;
            zone.textContent = field ? `[${field}]` : '';
            zone.addEventListener('dragover', (e) => e.preventDefault());
            zone.addEventListener('drop', (e) => {
                e.preventDefault();
                e.stopPropagation();
                const droppedField = e.dataTransfer.getData('f');
                if (droppedField) {
                    item.fields[i] = droppedField;
                    if (this.state.sel === item.id) {
                        const fieldInput = this.dom.props.querySelector(`.prop-field[data-idx="${i}"]`);
                        if (fieldInput) fieldInput.value = droppedField;
                    }
                    this.render();
                    this.saveState();
                }
            });
            dataRow.appendChild(zone);
        });
        div.appendChild(dataRow);
        div.addEventListener('mousedown', (e) => {
            e.stopPropagation();
            if (e.shiftKey) {
                if (!this.state.multiSel.includes(item.id)) this.state.multiSel.push(item.id);
                else this.state.multiSel = this.state.multiSel.filter(id => id !== item.id);
                this.render();
            } else {
                const selectionChanged = this.state.sel !== item.id || this.state.multiSel.length > 0;
                this.state.sel = item.id;
                this.state.multiSel = [];
                if (selectionChanged) this.render();
                if (!item.locked) this.startDrag(e, item, 'move', div);
            }
        });
        this.dom.canvas.appendChild(div);
    }

    startDrag(e, item, mode, targetEl) {
        const startX = e.clientX, startY = e.clientY;
        const origX = item.x, origY = item.y, origW = item.w, origH = item.h;
        const { guideX, guideY, floatBar } = this.dom;
        let moved = false;
        const getEl = () => targetEl?.isConnected ? targetEl : this.dom.canvas.querySelector(`[data-id="${CSS.escape(item.id)}"]`);
        const onMove = (ev) => {
            const dx = ev.clientX - startX, dy = ev.clientY - startY;
            if (dx === 0 && dy === 0) return;
            moved = true;
            const el = getEl();
            if (mode === 'move') {
                let newX = origX + dx, newY = origY + dy, snapX = null, snapY = null;
                this.state.els.forEach(other => {
                    if (other.id === item.id) return;
                    const { w: ow, h: oh } = this.getItemSize(other);
                    if (Math.abs(newX - other.x) < 5) { newX = other.x; snapY = other.x; }
                    else if (Math.abs(newX - (other.x + ow)) < 5) { newX = other.x + ow; snapY = other.x + ow; }
                    if (Math.abs(newY - other.y) < 5) { newY = other.y; snapX = other.y; }
                    else if (Math.abs(newY - (other.y + oh)) < 5) { newY = other.y + oh; snapX = other.y + oh; }
                });
                item.x = newX; item.y = newY;
                if (el) {
                    el.style.left = (item.x + this.state.cfg.offX) + 'px';
                    el.style.top = (item.y + this.state.cfg.offY) + 'px';
                }
                if (this.state.sel === item.id && floatBar.style.display === 'flex') {
                    floatBar.style.left = (item.x + this.state.cfg.offX) + 'px';
                    floatBar.style.top = (item.y + this.state.cfg.offY - 50) + 'px';
                }
                guideX.style.display = snapX !== null ? 'block' : 'none';
                if (snapX !== null) guideX.style.top = (snapX + this.state.cfg.offY) + 'px';
                guideY.style.display = snapY !== null ? 'block' : 'none';
                if (snapY !== null) guideY.style.left = (snapY + this.state.cfg.offX) + 'px';
            } else {
                item.w = Math.max(2, origW + dx);
                item.h = Math.max(2, origH + dy);
                if (el) {
                    el.style.width = item.w + 'px';
                    el.style.height = item.h + 'px';
                }
            }
            this.syncPropCoords();
        };
        const onUp = () => {
            document.removeEventListener('mousemove', onMove);
            document.removeEventListener('mouseup', onUp);
            guideX.style.display = 'none';
            guideY.style.display = 'none';
            if (moved) {
                this.syncPropCoords();
                this.saveState();
            }
        };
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
                <div class="form-group"><label class="form-label">列印控制（自動分頁模式）</label><label style="display:block;font-size:12px"><input type="checkbox" id="prop-groupPageBreak" ${this.state.cfg.groupPageBreak ? 'checked' : ''} ${this.state.cfg.mode !== 'group' ? 'disabled' : ''}> 每組從新頁開始</label><label style="display:block;font-size:12px"><input type="checkbox" id="prop-padRows" ${this.state.cfg.padRows ? 'checked' : ''} ${this.state.cfg.mode !== 'group' ? 'disabled' : ''}> 補足空行到頁尾</label></div>
                <div class="form-group"><label class="form-label">全域偏移</label><div class="form-row"><input class="form-control" type="number" id="prop-offX" placeholder="X" value="${this.state.cfg.offX}"><input class="form-control" type="number" id="prop-offY" placeholder="Y" value="${this.state.cfg.offY}"></div></div>`;
            props.querySelector('#prop-size').addEventListener('change', (e) => { this.state.cfg.size = e.target.value; this.updateCanvasSize(); this.saveState(); });
            props.querySelector('#prop-orient').addEventListener('change', (e) => { this.state.cfg.orient = e.target.value; this.updateCanvasSize(); this.saveState(); });
            props.querySelector('#prop-mode').addEventListener('change', (e) => {
                this.state.cfg.mode = e.target.value;
                const isGroup = this.state.cfg.mode === 'group';
                ['groupPageBreak', 'padRows'].forEach(key => { props.querySelector('#prop-' + key).disabled = !isGroup; });
                this.render();
                this.saveState();
            });
            ['groupPageBreak', 'padRows'].forEach(key => props.querySelector('#prop-' + key).addEventListener('change', (e) => { this.state.cfg[key] = e.target.checked; this.saveState(); }));
            props.querySelector('#prop-offX').addEventListener('change', (e) => { const v = parseInt(e.target.value, 10); if (!isNaN(v)) { this.state.cfg.offX = v; this.render(); this.saveState(); } });
            props.querySelector('#prop-offY').addEventListener('change', (e) => { const v = parseInt(e.target.value, 10); if (!isNaN(v)) { this.state.cfg.offY = v; this.render(); this.saveState(); } });
            return;
        }
        if (item.type !== 'table') {
            props.innerHTML = `
                <div class="form-group"><label class="form-label">文字內容</label><textarea rows="2" class="form-control" id="prop-txt">${escapeHtml(item.txt)}</textarea></div>
                <div class="form-group"><label class="form-label">字體大小</label><input type="number" class="form-control" id="prop-fs" min="6" value="${item.fs}"></div>
                <div class="form-row form-group"><div style="flex:1"><label class="form-label">文字色</label><input type="color" class="form-control" id="prop-color" style="height:30px" value="${escapeHtml(item.color)}"></div><div style="flex:1"><label class="form-label">背景色</label><input type="color" class="form-control" id="prop-bg" style="height:30px" value="${item.bg === 'transparent' ? '#ffffff' : escapeHtml(item.bg)}"></div></div>
                <div class="form-group"><label class="form-label">邊框</label><select class="form-control" id="prop-br"><option value="none" ${item.br === 'none' ? 'selected' : ''}>無</option><option value="1px solid #000000" ${item.br.includes('1px') ? 'selected' : ''}>細線</option><option value="2px solid #000000" ${item.br.includes('2px') ? 'selected' : ''}>粗線</option></select></div>
                <div class="form-group"><label class="form-label">位置 (X, Y)</label><div class="form-row"><input type="number" class="form-control" id="prop-x" value="${Math.round(item.x)}"><input type="number" class="form-control" id="prop-y" value="${Math.round(item.y)}"></div></div>
                <div class="form-group"><label class="form-label">尺寸 (W, H)</label><div class="form-row"><input type="number" class="form-control" id="prop-w" value="${Math.round(item.w)}"><input type="number" class="form-control" id="prop-h" value="${Math.round(item.h)}"></div></div>`;
            const bindNum = (selId, key, evType = 'change', min = -Infinity) => {
                const el = props.querySelector(selId);
                el.addEventListener(evType, (e) => {
                    const v = parseInt(e.target.value, 10);
                    if (!isNaN(v) && v >= min) this.updateElement(item.id, key, v);
                });
                el.addEventListener('change', () => this.saveState());
            };
            const txtEl = props.querySelector('#prop-txt');
            txtEl.addEventListener('input', (e) => this.updateElement(item.id, 'txt', e.target.value));
            txtEl.addEventListener('change', () => this.saveState());
            bindNum('#prop-fs', 'fs', 'input', 6);
            const colorEl = props.querySelector('#prop-color');
            colorEl.addEventListener('input', (e) => this.updateElement(item.id, 'color', e.target.value));
            colorEl.addEventListener('change', () => this.saveState());
            const bgEl = props.querySelector('#prop-bg');
            bgEl.addEventListener('input', (e) => this.updateElement(item.id, 'bg', e.target.value));
            bgEl.addEventListener('change', () => this.saveState());
            props.querySelector('#prop-br').addEventListener('change', (e) => { this.updateElement(item.id, 'br', e.target.value); this.saveState(); });
            bindNum('#prop-x', 'x');
            bindNum('#prop-y', 'y');
            bindNum('#prop-w', 'w', 'change', 0);
            bindNum('#prop-h', 'h', 'change', 0);
        } else {
            let html = `<div class="form-group"><label class="form-label">表頭高 (0=隱藏)</label><input class="form-control" type="number" min="0" id="prop-headH" value="${item.headH}"></div><div class="form-label" style="margin-top:10px">欄位名稱</div>`;
            item.cols.forEach((col, i) => html += `<div style="margin-top:6px;padding-top:6px;border-top:1px solid var(--border)"><div class="form-row" style="align-items:center"><input class="form-control prop-col" data-idx="${i}" value="${escapeHtml(col)}" placeholder="欄名"><label style="white-space:nowrap;font-size:12px"><input type="checkbox" class="prop-sum" data-idx="${i}" ${item.sum?.[i] ? 'checked' : ''}> 加總</label></div><input class="form-control prop-field" style="margin-top:3px" data-idx="${i}" value="${escapeHtml(item.fields[i] || '')}" placeholder="資料欄位，或公式如 =決算數/預算數*100"></div>`);
            html += `<p class="hint-text">勾選「加總」會在表尾產生合計列；搭配「分組小計」會在每組後產生小計列。公式欄的小計／合計會用加總後的數值重算（例如執行率）</p>`;
            props.innerHTML = html;
            props.querySelectorAll('.prop-field').forEach(input => {
                input.addEventListener('input', (e) => { item.fields[parseInt(e.target.dataset.idx, 10)] = e.target.value.trim(); this.render(); });
                input.addEventListener('change', () => this.saveState());
            });
            props.querySelectorAll('.prop-sum').forEach(cb => cb.addEventListener('change', (e) => { item.sum = item.sum || []; item.sum[parseInt(e.target.dataset.idx, 10)] = e.target.checked; this.saveState(); }));
            props.querySelector('#prop-headH').addEventListener('change', (e) => {
                const v = parseInt(e.target.value, 10);
                if (!isNaN(v) && v >= 0) { this.updateElement(item.id, 'headH', v); this.saveState(); }
            });
            props.querySelectorAll('.prop-col').forEach(input => {
                input.addEventListener('input', (e) => this.updateTableColumn(item.id, parseInt(e.target.dataset.idx, 10), e.target.value));
                input.addEventListener('change', () => this.saveState());
            });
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
            // CSV 用 raw:true 當純文字讀（不把 1-2、3/4 推成日期）；SheetJS 仍處理引號內的逗號（如 "1,234"）
            const workbook = /\.csv$/i.test(file.name)
                ? XLSX.read(this.decodeText(await file.arrayBuffer()), { type: 'string', raw: true })
                : XLSX.read(await file.arrayBuffer(), { type: 'array', cellNF: true }); // cellNF：保留各格數字格式
            const { data, formats } = this.readSheet(workbook.Sheets[workbook.SheetNames[0]]);
            if (data.length) {
                this.state.data = data;
                this.state.fields = Object.keys(data[0]);
                this.state.fieldFormats = formats;
                this.detectFieldTypes();
                this.renderFields();
                this.updateDataInfo();
                alert(`已載入 ${data.length} 筆資料`);
            }
        } catch (err) {
            console.error('載入失敗:', err);
            alert('檔案解析失敗');
        } finally {
            input.value = '';
        }
    }

    // CSV 編碼：先當 UTF-8（含 BOM）解，不合法就改 Big5（繁中 Windows Excel「另存 CSV」的預設）
    decodeText(buf) {
        try { return new TextDecoder('utf-8', { fatal: true }).decode(buf); }
        catch { return new TextDecoder('big5').decode(buf); }
    }

    // 讀第一個工作表：數值存原始值（計算不失真），另記每欄的數字格式（顯示時照 Excel 格式）
    readSheet(ws) {
        if (!ws?.['!ref']) return { data: [], formats: {} };
        const range = XLSX.utils.decode_range(ws['!ref']);
        const at = (r, c) => ws[XLSX.utils.encode_cell({ r, c })];
        const names = [], seen = {};
        for (let c = range.s.c; c <= range.e.c; c++) { // 欄名規則同 sheet_to_json：空白為 __EMPTY，重複加 _1、_2
            const h = at(range.s.r, c);
            const base = String(h?.w ?? h?.v ?? '') || '__EMPTY';
            names.push(seen[base] ? `${base}_${seen[base]++}` : (seen[base] = 1, base));
        }
        const data = [], formats = {};
        for (let r = range.s.r + 1; r <= range.e.r; r++) {
            const row = {};
            let filled = false;
            names.forEach((name, i) => {
                const cell = at(r, range.s.c + i);
                row[name] = '';
                if (!cell || cell.v === undefined || cell.v === null || cell.v === '') return;
                filled = true;
                if (cell.t === 'n') {
                    row[name] = cell.v;
                    if (cell.z && !(name in formats)) formats[name] = cell.z;
                } else row[name] = cell.w ?? String(cell.v);
            });
            if (filled) data.push(row);
        }
        return { data, formats };
    }

    importJson() {
        try {
            const text = document.getElementById('json-input').value;
            const data = JSON.parse(text);
            if (!Array.isArray(data) || !data.length) { alert('請輸入有效的 JSON 陣列'); return; }
            this.state.data = data;
            this.state.fields = Object.keys(data[0]);
            this.state.fieldFormats = {};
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
        const numRe = /^[+-]?(\d{1,3}(,\d{3})+|\d+)(\.\d+)?$/;
        const dateHintRe = /^\d{4}[-/]\d{1,2}[-/]\d{1,2}([T\s].*)?$/;
        this.state.fields.forEach(field => {
            const values = this.state.data
                .map(d => d[field])
                .filter(v => v !== null && v !== undefined && String(v).trim() !== '');
            if (!values.length) { this.state.fieldTypes[field] = 'text'; return; }
            const strs = values.map(v => String(v).trim());
            const isNumber = strs.every(s => numRe.test(s));
            const isDate = !isNumber && strs.every(s => dateHintRe.test(s) && !isNaN(Date.parse(s)));
            this.state.fieldTypes[field] = isNumber ? 'number' : (isDate ? 'date' : 'text');
        });
    }

    updateDataInfo() {
        this.dom.dataInfo?.classList.remove('hidden');
        if (this.dom.dataCount) this.dom.dataCount.textContent = `${this.state.data.length} 筆資料`;
        if (this.dom.groupField) {
            const prev = this.state.cfg.groupField || '';
            this.dom.groupField.innerHTML = '';
            const emptyOpt = document.createElement('option');
            emptyOpt.value = '';
            emptyOpt.textContent = '-- 選擇欄位 --';
            this.dom.groupField.appendChild(emptyOpt);
            this.state.fields.forEach(f => {
                const opt = document.createElement('option');
                opt.value = f;
                opt.textContent = f;
                this.dom.groupField.appendChild(opt);
            });
            this.dom.groupField.value = this.state.fields.includes(prev) ? prev : '';
        }
    }

    clearData() {
        this.state.data = [];
        this.state.fields = [];
        this.state.fieldTypes = {};
        this.state.fieldFormats = {};
        this.state.cfg.groupField = '';
        this.dom.dataInfo?.classList.add('hidden');
        this.dom.fieldList.innerHTML = '';
        if (this.dom.groupField) {
            this.dom.groupField.innerHTML = '<option value="">-- 選擇欄位 --</option>';
        }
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
        if (!this.state.data.length) {
            count.textContent = '';
            content.innerHTML = '<p class="hint-text">無資料</p>';
            openModal('modal-data-preview');
            return;
        }
        const preview = this.state.data.slice(0, 20);
        count.textContent = `(顯示前 ${preview.length} 筆，共 ${this.state.data.length} 筆)`;
        content.innerHTML = `<table><thead><tr>${this.state.fields.map(f => `<th>${escapeHtml(f)}</th>`).join('')}</tr></thead><tbody>${preview.map(row => `<tr>${this.state.fields.map(f => `<td>${escapeHtml(row[f] ?? '')}</td>`).join('')}</tr>`).join('')}</tbody></table>`;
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
        if (format !== 'sign') return '';
        const cleaned = String(value ?? '').trim().replace(/,/g, '');
        if (cleaned === '' || !/^[+-]?\d+(\.\d+)?$/.test(cleaned)) return '';
        const num = Number(cleaned);
        return num > 0 ? 'value-positive' : (num < 0 ? 'value-negative' : 'value-zero');
    }

    setCondFormat(value) { this.state.cfg.condFormat = value; this.saveState(); }

    setWatermark() {
        this.state.cfg.watermark = document.getElementById('watermark-text').value;
        this.render();
        this.saveState();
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
            const pdf = await pdfjsLib.getDocument({ data: buffer, isEvalSupported: false }).promise;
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
        } finally {
            input.value = '';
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
        const url = URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.href = url;
        link.download = `report-${Date.now()}.prs`;
        link.click();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
    }

    loadProject() { this.dom.fileInputs.proj.click(); }

    readProject(input) {
        const file = input.files[0];
        if (!file) return;
        const reader = new FileReader();
        reader.onload = (e) => {
            try {
                const project = JSON.parse(e.target.result);
                this.state.els = Array.isArray(project.els) ? project.els : [];
                this.state.cfg = { ...this.defaultCfg(), ...(project.cfg || {}) };
                this.state.data = Array.isArray(project.data) ? project.data : [];
                this.state.fields = Array.isArray(project.fields) ? project.fields : [];
                this.state.fieldFormats = project.fieldFormats || {};
                this.state.sel = null;
                this.state.multiSel = [];
                this.syncUiFromState();
                this.saveState();
                alert('專案已載入');
            } catch (err) { alert('格式錯誤'); }
            finally { input.value = ''; }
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
        this.state.fieldFormats = {};
        this.detectFieldTypes();
        this.renderFields();
        this.updateDataInfo();
        this.render();
        this.saveState();
    }

    generateGovTable() {
        if (!confirm('清空畫布並建立「收支概況彙總表」？')) return;
        this.state.els = [];
        this.state.cfg.orient = 'landscape';
        this.state.cfg.mode = 'group';
        this.state.cfg.splitY = 155;
        this.updateCanvasSize();

        // 標題
        this.addElement('title', '近10年度收支概況彙總表', 288, 25, 360, 30, 18, 'bold');
        const unitEl = this.addElement('text', '單位：新臺幣千元', 785, 50, 120, 18, 10, 'normal', 'transparent', 'none');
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
            id: generateId(),
            type: 'table',
            x: 30,
            y: 120, // 接在表頭下方
            w: 0, h: 0,
            cols: Array(11).fill(''),
            fields: Array(11).fill(''),
            colW: colWidths,
            headH: 0, // 隱藏內建表頭
            rowH: 28,
            locked: false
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
        this.state.fieldFormats = {};
        this.detectFieldTypes();
        this.renderFields();
        this.updateDataInfo();

        this.state.sel = table.id;
        this.render();
        this.saveState();
        alert('報表結構已建立！請使用「資料/底圖」Tab 匯入 Excel/CSV 資料，並拖曳欄位至表格進行綁定。');
    }

    // ============================================
    // Print & PDF
    // ============================================
    // 排版：把版面 + 資料展開成「每頁有哪些東西、放在哪」，列印 / PDF / 預覽共用
    footerY() {
        const pageH = this.state.cfg.h * PX_PER_MM;
        return Math.min(this.state.cfg.footerY ?? pageH - 40, pageH); // 換成較短的紙張/方向後不超出頁面
    }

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
        const splitY = Math.min(cfg.splitY, footerY); // 三區不重疊
        const headEls = fixed.filter(e => e.y < splitY);
        const footEls = fixed.filter(e => e.y >= footerY);
        const tailEls = fixed.filter(e => e.y >= splitY && e.y < footerY);
        let page, cy, hasRows;
        const newPage = () => { page = [...headEls, ...footEls].map(item => ({ item })); pages.push(page); };
        const startRows = () => {
            cy = tbl.y;
            hasRows = false;
            if (tbl.headH > 0) { page.push({ tbl, row: { kind: 'head', h: tbl.headH }, y: cy }); cy += tbl.headH; }
        };
        const padTo = limit => { // 補足空行
            if (!cfg.padRows || tbl.rowH <= 0) return;
            for (; cy + tbl.rowH <= limit; cy += tbl.rowH) page.push({ tbl, row: { kind: 'data', h: tbl.rowH, cells: tbl.fields.map(() => '') }, y: cy });
        };
        newPage();
        if (!tbl) { tailEls.forEach(item => page.push({ item })); return pages; }
        startRows();
        this.buildRows(tbl, data).forEach(row => {
            const need = row.kind === 'group' ? row.h + tbl.rowH : row.h; // 組頭不單獨留在頁底
            const groupBreak = cfg.groupPageBreak && row.kind === 'group' && hasRows;
            if (groupBreak || (cy + need > footerY && hasRows)) { padTo(footerY); newPage(); startRows(); }
            page.push({ tbl, row, y: cy });
            cy += row.h;
            hasRows = true;
        });
        const tailH = tailEls.length ? Math.max(0, Math.max(...tailEls.map(e => e.y + e.h)) - (tbl.y + tbl.headH + tbl.rowH)) : 0;
        padTo(footerY - tailH);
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

    // 計算欄：「=決算數/預算數*100」；遞迴下降解析器，不依賴 Function/eval；回傳數字，公式錯誤回傳 null
    evalExpr(expr, row) {
        let s = expr.slice(1).trim();
        if (!s) return null;
        const vals = [];
        [...this.state.fields].sort((a, b) => b.length - a.length).forEach(f => {
            if (f && s.includes(f)) { s = s.split(f).join(`\u0001${vals.length}\u0002`); vals.push(this.num(row[f])); }
        });
        const tokens = [];
        const tokenRe = /\s*(?:(\u0001(\d+)\u0002)|(\d+(?:\.\d+)?|\.\d+)|([+\-*/()]))/gy;
        let idx = 0;
        while (idx < s.length) {
            tokenRe.lastIndex = idx;
            const m = tokenRe.exec(s);
            if (!m) return null;
            if (m[2] !== undefined) tokens.push({ t: 'num', v: vals[Number(m[2])] });
            else if (m[3] !== undefined) tokens.push({ t: 'num', v: Number(m[3]) });
            else tokens.push({ t: m[4] });
            idx = tokenRe.lastIndex;
        }
        if (!tokens.length) return null;
        let pos = 0;
        const parsePrimary = () => {
            const tok = tokens[pos];
            if (!tok) throw new Error('unexpected end');
            if (tok.t === 'num') { pos++; return tok.v; }
            if (tok.t === '(') {
                pos++;
                const val = parseExpr();
                if (tokens[pos]?.t !== ')') throw new Error('missing )');
                pos++;
                return val;
            }
            throw new Error('unexpected token');
        };
        const parseUnary = () => {
            if (tokens[pos]?.t === '+') { pos++; return parseUnary(); }
            if (tokens[pos]?.t === '-') { pos++; return -parseUnary(); }
            return parsePrimary();
        };
        const parseTerm = () => {
            let left = parseUnary();
            while (tokens[pos]?.t === '*' || tokens[pos]?.t === '/') {
                const op = tokens[pos++].t;
                const right = parseUnary();
                left = op === '*' ? left * right : left / right;
            }
            return left;
        };
        const parseExpr = () => {
            let left = parseTerm();
            while (tokens[pos]?.t === '+' || tokens[pos]?.t === '-') {
                const op = tokens[pos++].t;
                const right = parseTerm();
                left = op === '+' ? left + right : left - right;
            }
            return left;
        };
        try {
            const n = parseExpr();
            if (pos !== tokens.length) return null;
            return n;
        } catch { return null; }
    }

    // 原始值（計算、匯出用）：公式欄為數字或 null
    rawValue(f, row) { return !f ? '' : f.startsWith('=') ? this.evalExpr(f, row) : row[f] ?? ''; }

    // 顯示值：公式欄與小計/合計用千分位；匯入的數值照該欄原本的 Excel 數字格式
    display(f, v, isTotal = false) {
        if (v === null) return '#公式錯誤';
        if (typeof v !== 'number') return v;
        if (!Number.isFinite(v)) return '';
        if (isTotal || f?.startsWith('=')) return this.fmtNum(v);
        const z = this.state.fieldFormats?.[f];
        return z && z !== 'General' ? XLSX.SSF.format(z, v) : String(v);
    }

    cellValue(f, row) { return this.display(f, this.rawValue(f, row)); }

    buildRows(tbl, data) {
        const sumIdx = tbl.fields.map((_, i) => i).filter(i => tbl.sum?.[i]);
        const labelIdx = tbl.fields.findIndex((_, i) => !sumIdx.includes(i));
        // vals 是原始值（匯出 Excel 用），cells 是顯示字串
        const detail = r => {
            const vals = tbl.fields.map(f => this.rawValue(f, r));
            return { kind: 'data', h: tbl.rowH, vals, cells: vals.map((v, i) => this.display(tbl.fields[i], v)) };
        };
        const total = (kind, label, rows) => {
            // 公式欄用加總後的各欄重算（比率不能直接相加）
            const agg = Object.fromEntries(this.state.fields.map(k => [k, rows.reduce((a, r) => a + this.num(r[k]), 0)]));
            const vals = tbl.fields.map((f, i) => i === labelIdx ? label
                : !sumIdx.includes(i) ? ''
                : f?.startsWith('=') ? this.evalExpr(f, agg) : agg[f] ?? 0);
            return { kind, h: tbl.rowH, vals, cells: vals.map((v, i) => this.display(tbl.fields[i], v, true)) };
        };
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
        if (item.type === 'field') value = this.cellValue(item.txt, data);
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

    // 匯出 Excel：表格的排版結果（含組頭、小計、合計）；SheetJS 社群版不支援框線／底色
    exportExcel() {
        if (typeof XLSX === 'undefined') { alert('Excel 匯出元件未載入'); return; }
        const tbl = this.state.els.find(e => e.type === 'table');
        if (!tbl) { alert('請先插入表格'); return; }
        const n = tbl.fields.length;
        const aoa = [], merges = [];
        const span = r => { if (n > 1) merges.push({ s: { r, c: 0 }, e: { r, c: n - 1 } }); };
        const title = this.state.els.find(e => e.type === 'title');
        if (title) { span(aoa.length); aoa.push([title.txt]); }
        aoa.push(tbl.fields.map((f, i) => tbl.cols[i] || f));
        const numRe = /^[+-]?(\d{1,3}(,\d{3})+|\d+)(\.\d+)?$/;
        const commaFmt = n => Number.isInteger(n) ? '#,##0' : '#,##0.00';
        // 回傳 [值, 數字格式]。千分位只給公式欄、小計/合計、原本就帶千分位的值；
        // 匯入的數值沿用原 Excel 格式；年度、統編等不帶逗號的整數維持一般格式
        const toCell = (v, f, isTotal) => {
            if (v === null) return ['#公式錯誤'];
            if (typeof v === 'number') {
                if (!Number.isFinite(v)) return [''];
                return [v, isTotal || f?.startsWith('=') ? commaFmt(v) : this.state.fieldFormats?.[f]];
            }
            const s = String(v ?? '').trim();
            if (!numRe.test(s) || /^[+-]?0\d+$/.test(s)) return [s]; // 保留前導零（代碼/郵遞區號）
            const n = this.num(s);
            return [n, s.includes(',') ? commaFmt(n) : undefined];
        };
        const fmts = []; // fmts[列][欄] = 數字格式，與 aoa 同位置
        this.buildRows(tbl, this.state.data).forEach(row => {
            if (row.kind === 'group') { span(aoa.length); aoa.push([row.text]); return; }
            const isTotal = row.kind === 'sub' || row.kind === 'total';
            const cells = row.vals.map((v, i) => toCell(v, tbl.fields[i], isTotal));
            fmts[aoa.length] = cells.map(c => c[1]);
            aoa.push(cells.map(c => c[0]));
        });
        const ws = XLSX.utils.aoa_to_sheet(aoa);
        ws['!merges'] = merges;
        ws['!cols'] = tbl.colW.map(w => ({ wpx: w }));
        fmts.forEach((row, r) => row?.forEach((z, c) => {
            const cell = ws[XLSX.utils.encode_cell({ r, c })];
            if (z && cell?.t === 'n') cell.z = z;
        }));
        const wb = XLSX.utils.book_new();
        XLSX.utils.book_append_sheet(wb, ws, '報表');
        XLSX.writeFile(wb, `report-${Date.now()}.xlsx`);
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
function exportExcel() { app.exportExcel(); }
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
