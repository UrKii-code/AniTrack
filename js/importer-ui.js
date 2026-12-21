/**
 * AniTrack - Local Master Franchise Database Browser & Admin Editor (js/importer-ui.js)
 *
 * 100% Static / GitHub Pages compatible:
 * - Zero backend API calls, zero login/passwords, zero secrets or GitHub tokens.
 * - Uses MasterDBStore (IndexedDB with localStorage fallback) to keep Local Admin Drafts
 *   completely separate from the read-only Published Master Database (./data/anitrack-master-database.json)
 *   and completely separate from personal user library/progress data.
 */

const ImporterUI = {
    activeTab: 'browse', // 'browse' | 'admin'
    workingDb: null,     // Complete schemaVersion 3 draft object edited in Admin Editor
    dbSource: 'baseline', // 'baseline' | 'published' | 'local_draft'
    savedMeta: null,
    hasUnsavedEdits: false,
    hasUnpublishedChanges: false,
    editingFranchiseId: null,
    editingFranchise: null,
    editingOrderKey: 'recommended',
    editingEntryIndex: -1, // -1 = adding new, >=0 = editing existing
    showEntryForm: false,
    pendingImport: null,   // { fileName, validation, rawText }
    showBackupsDrawer: false,
    backupsList: [],

    browseState: {
        page: 1,
        limit: 24,
        q: '',
        source: '',
        verification: '',
        searchTimer: null
    },
    adminState: {
        q: '',
        page: 1,
        limit: 20,
        searchTimer: null
    },

    ORDER_KEYS: [
        'recommended',
        'broadcast',
        'release',
        'chronological',
        'completionist',
        'alternative',
        'reading',
        'reading_recommended',
        'reading_release',
        'reading_chronological'
    ],

    ENTRY_FORMATS: [
        'TV Series', 'TV', 'Season', 'Movie', 'OVA', 'ONA', 'Special', 'TV Special',
        'Recap Episode', 'Recap Movie', 'Spin-off', 'CM',
        'Manga', 'Light Novel', 'Novel', 'One-shot', 'Manhwa', 'Manhua', 'Webtoon'
    ],

    esc(str) {
        if (typeof window !== 'undefined' && window.UIModule && typeof UIModule.escapeHTML === 'function') {
            return UIModule.escapeHTML(String(str ?? ''));
        }
        return String(str ?? '')
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;');
    },

    safeUrl(url) {
        const s = String(url || '').trim();
        return /^https?:\/\//i.test(s) ? s : '';
    },

    toast(msg, type = 'info') {
        if (typeof window !== 'undefined' && window.app && typeof app.showToast === 'function') {
            app.showToast(msg, type);
        }
    },

    slugify(str) {
        const base = String(str || '')
            .toLowerCase()
            .replace(/[^a-z0-9]+/g, '-')
            .replace(/^-+|-+$/g, '')
            .slice(0, 48);
        return base || `franchise-${Date.now().toString(36)}`;
    },

    _clone(obj) {
        if (window.MasterDBStore?.clone) return MasterDBStore.clone(obj);
        return JSON.parse(JSON.stringify(obj));
    },

    _getCounts(db) {
        if (window.MasterDBStore?.countRecords) return MasterDBStore.countRecords(db);
        const list = Object.values(db?.franchises || {});
        const entries = list.reduce((s, f) => s + (Array.isArray(f?.entries) ? f.entries.length : 0), 0);
        return { franchises: list.length, entries };
    },

    _updateUnpublishedFlag() {
        if (!this.workingDb || !window.MasterDBStore) {
            this.hasUnpublishedChanges = this.hasUnsavedEdits;
            return;
        }
        const pubFp = MasterDBStore.getPublishedFingerprint();
        const curFp = MasterDBStore.computeFingerprint(this.workingDb);
        this.hasUnpublishedChanges = this.hasUnsavedEdits || (pubFp ? curFp !== pubFp : this.dbSource === 'local_draft');
    },

    _ensureWorkingDb() {
        if (this.workingDb && this.workingDb.franchises) return this.workingDb;
        if (window.WatchOrderDB && typeof WatchOrderDB.exportFullDatabaseJSON === 'function') {
            this.workingDb = WatchOrderDB.exportFullDatabaseJSON();
            this.dbSource = WatchOrderDB._activeSource || 'baseline';
            this.savedMeta = WatchOrderDB._activeMeta || null;
        } else {
            this.workingDb = { schemaVersion: 3, lastUpdatedAt: new Date().toISOString(), franchises: {} };
        }
        this._updateUnpublishedFlag();
        return this.workingDb;
    },

    _applyWorkingDbToApp() {
        if (!this.workingDb || !window.WatchOrderDB) return;
        const source = this.dbSource === 'local_draft' ? 'local_draft' : (this.hasUnpublishedChanges ? 'local_draft' : 'published');
        WatchOrderDB.applyFullDatabase(this.workingDb, source, this.savedMeta);
        if (window.FranchiseModule && typeof FranchiseModule.invalidateCache === 'function') {
            FranchiseModule.invalidateCache();
        }
        if (window.app) {
            if (typeof app.checkFranchiseActivationChanges === 'function') {
                app.checkFranchiseActivationChanges(false);
            }
            if (typeof app.renderStats === 'function') app.renderStats();
            if (app.activeCategory === 'franchise' && typeof app.renderGrid === 'function') app.renderGrid();
        }
    },

    async open(tab = 'browse') {
        if (window.app) app.openModal('master-db-modal');
        await this.syncFromStoreIfNeeded();
        this.switchTab(tab || 'browse');
    },

    onClose() {
        if (this.browseState.searchTimer) clearTimeout(this.browseState.searchTimer);
        if (this.adminState.searchTimer) clearTimeout(this.adminState.searchTimer);
    },

    async syncFromStoreIfNeeded() {
        // Never overwrite unsaved in-memory edits when re-opening the modal
        if (this.hasUnsavedEdits && this.workingDb) {
            this._updateUnpublishedFlag();
            return;
        }
        if (!window.MasterDBStore) {
            this._ensureWorkingDb();
            return;
        }
        const draftRes = await MasterDBStore.loadLocalDraft();
        if (draftRes.exists && draftRes.data) {
            this.workingDb = this._clone(draftRes.data);
            this.dbSource = 'local_draft';
            this.savedMeta = draftRes.meta || null;
            this.hasUnsavedEdits = false;
        } else {
            const pubRes = await MasterDBStore.loadPublishedDatabase(false);
            if (pubRes.ok && pubRes.data) {
                this.workingDb = this._clone(pubRes.data);
                this.dbSource = 'published';
                this.savedMeta = null;
                this.hasUnsavedEdits = false;
            } else {
                this._ensureWorkingDb();
            }
        }
        this._updateUnpublishedFlag();
    },

    switchTab(tab) {
        this.activeTab = tab === 'admin' ? 'admin' : 'browse';
        const browseBtn = document.getElementById('master-tab-browse');
        const adminBtn = document.getElementById('master-tab-admin');
        const browsePanel = document.getElementById('master-panel-browse');
        const adminPanel = document.getElementById('master-panel-admin');

        const activeCls = 'px-3 py-1.5 rounded-lg text-xs font-bold bg-cyber-cyan text-slate-950 cursor-pointer';
        const idleCls = 'px-3 py-1.5 rounded-lg text-xs font-bold bg-slate-950 text-slate-400 hover:text-white border border-slate-800 cursor-pointer';

        if (browseBtn) browseBtn.className = this.activeTab === 'browse' ? activeCls : idleCls;
        if (adminBtn) adminBtn.className = this.activeTab === 'admin' ? activeCls : idleCls;
        if (browsePanel) browsePanel.classList.toggle('hidden', this.activeTab !== 'browse');
        if (adminPanel) adminPanel.classList.toggle('hidden', this.activeTab !== 'admin');

        this.renderStatsBar();
        if (this.activeTab === 'browse') {
            this.renderBrowse();
        } else {
            this.renderAdminPanel();
        }
    },

    renderStatsBar() {
        const statsEl = document.getElementById('master-db-stats-bar');
        if (!statsEl) return;
        const db = this._ensureWorkingDb();
        const counts = this._getCounts(db);
        const frList = Object.values(db.franchises || {});
        const verifiedChiaki = frList.filter(f => f.verificationStatus === 'verified_chiaki').length;
        const curated = frList.filter(f => f.verificationStatus === 'curated_baseline').length;

        const isDraft = this.dbSource === 'local_draft' || this.hasUnpublishedChanges;
        const statusBadge = this.hasUnsavedEdits
            ? `<span class="px-2.5 py-1 rounded-lg bg-amber-500/20 text-amber-300 border border-amber-500/40 font-bold text-[11px]"><i class="fa-solid fa-circle-exclamation mr-1"></i>Unsaved Changes</span>`
            : isDraft
                ? `<span class="px-2.5 py-1 rounded-lg bg-indigo-500/20 text-indigo-300 border border-indigo-500/40 font-bold text-[11px]"><i class="fa-solid fa-pen-to-square mr-1"></i>Local Draft${this.hasUnpublishedChanges ? ' • Unpublished Changes' : ''}</span>`
                : `<span class="px-2.5 py-1 rounded-lg bg-emerald-500/15 text-emerald-300 border border-emerald-500/35 font-bold text-[11px]"><i class="fa-solid fa-globe mr-1"></i>Published Database</span>`;

        const savedBadge = this.savedMeta?.savedAt && !this.hasUnsavedEdits
            ? `<span class="px-2 py-1 rounded-lg bg-slate-800/90 text-slate-300 border border-slate-700 text-[10px]">Saved Locally: ${this.esc(new Date(this.savedMeta.savedAt).toLocaleString())}</span>`
            : '';

        statsEl.innerHTML = `
            <span class="px-2.5 py-1 rounded-lg bg-cyber-cyan/15 text-cyber-cyan border border-cyber-cyan/30 font-bold text-[11px]">${counts.franchises.toLocaleString()} Franchises</span>
            <span class="px-2.5 py-1 rounded-lg bg-brand-500/15 text-brand-300 border border-brand-500/30 font-bold text-[11px]">${counts.entries.toLocaleString()} Entries</span>
            ${curated ? `<span class="px-2 py-1 rounded-lg bg-slate-800 text-slate-300 border border-slate-700 text-[10px]">${curated} Curated</span>` : ''}
            ${verifiedChiaki ? `<span class="px-2 py-1 rounded-lg bg-indigo-500/15 text-indigo-300 border border-indigo-500/30 text-[10px]">${verifiedChiaki} Chiaki</span>` : ''}
            ${statusBadge}
            ${savedBadge}
        `;
    },

    // =====================================================
    // BROWSE TAB (read-only local search & pagination)
    // =====================================================
    onBrowseSearch(val) {
        this.browseState.q = String(val || '').trim();
        this.browseState.page = 1;
        if (this.browseState.searchTimer) clearTimeout(this.browseState.searchTimer);
        this.browseState.searchTimer = setTimeout(() => this.renderBrowse(), 180);
    },

    onBrowseFilterChange() {
        const srcEl = document.getElementById('master-browse-source');
        const verEl = document.getElementById('master-browse-verification');
        this.browseState.source = srcEl ? srcEl.value : '';
        this.browseState.verification = verEl ? verEl.value : '';
        this.browseState.page = 1;
        this.renderBrowse();
    },

    goToBrowsePage(page) {
        this.browseState.page = Math.max(1, Number(page) || 1);
        this.renderBrowse();
    },

    _filterFranchises(q, source = '', verification = '') {
        const db = this._ensureWorkingDb();
        const needle = String(q || '').toLowerCase().trim();
        const all = Object.values(db.franchises || {}).filter(f => f && f.id && f.name);

        const filtered = all.filter(fr => {
            if (source && String(fr.dataSource || '') !== source) return false;
            if (verification && String(fr.verificationStatus || '') !== verification) return false;
            if (!needle) return true;
            if (String(fr.name || '').toLowerCase().includes(needle)) return true;
            if (String(fr.id || '').toLowerCase().includes(needle)) return true;
            if (String(fr.chiakiGroupId || '').toLowerCase().includes(needle)) return true;
            if (Array.isArray(fr.alternativeNames) && fr.alternativeNames.some(a => String(a || '').toLowerCase().includes(needle))) return true;
            if (Array.isArray(fr.entries) && fr.entries.some(e =>
                String(e?.titles?.english || '').toLowerCase().includes(needle) ||
                String(e?.titles?.romanji || '').toLowerCase().includes(needle) ||
                String(e?.externalIds?.mal || '').includes(needle) ||
                String(e?.externalIds?.anilist || '').includes(needle) ||
                String(e?.externalIds?.kitsu || '').includes(needle)
            )) return true;
            return false;
        });

        return filtered.sort((a, b) => String(a.name).localeCompare(String(b.name)));
    },

    renderBrowse() {
        const listEl = document.getElementById('master-db-franchise-list');
        const pagEl = document.getElementById('master-browse-pagination');
        if (!listEl) return;

        const filtered = this._filterFranchises(this.browseState.q, this.browseState.source, this.browseState.verification);
        const total = filtered.length;
        const totalPages = Math.max(1, Math.ceil(total / this.browseState.limit));
        if (this.browseState.page > totalPages) this.browseState.page = totalPages;
        const start = (this.browseState.page - 1) * this.browseState.limit;
        const items = filtered.slice(start, start + this.browseState.limit);

        const activeIds = new Set(
            window.FranchiseModule && window.app
                ? FranchiseModule.getActiveMasterFranchises(app.entries, app.watchOrderPrefs).map(x => x.id)
                : []
        );

        if (items.length === 0) {
            listEl.innerHTML = `<div class="p-8 text-center text-xs text-slate-400">No franchises match your current filters.</div>`;
        } else {
            listEl.innerHTML = items.map(fr => {
                const isActive = activeIds.has(fr.id);
                const entries = Array.isArray(fr.entries) ? fr.entries : [];
                const animeCount = entries.filter(e => e.category !== 'manga').length;
                const mangaCount = entries.filter(e => e.category === 'manga').length;
                const orderLabels = Object.keys(fr.orders || {})
                    .filter(k => Array.isArray(fr.orders[k]) && fr.orders[k].length > 0)
                    .map(k => (window.WatchOrderDB?.ORDER_TYPE_LABELS?.[k] || k).replace(' Order', ''))
                    .join(', ');
                const srcUrl = this.safeUrl(fr.sourceUrl || fr.sourceReferences?.[0]?.url || '');
                const badge = fr.verificationStatus === 'verified_chiaki'
                    ? `<span class="px-1.5 py-0.5 rounded text-[9px] font-bold bg-indigo-500/15 text-indigo-300 border border-indigo-500/30">Chiaki</span>`
                    : fr.verificationStatus === 'curated_baseline'
                        ? `<span class="px-1.5 py-0.5 rounded text-[9px] font-bold bg-cyan-500/15 text-cyber-cyan border border-cyan-500/30">Curated</span>`
                        : `<span class="px-1.5 py-0.5 rounded text-[9px] font-bold bg-slate-800 text-slate-300 border border-slate-700">${this.esc(fr.verificationStatus || 'Local')}</span>`;

                return `
                    <div class="bg-slate-950/85 border ${isActive ? 'border-emerald-500/35' : 'border-slate-800'} rounded-xl p-3 flex items-center justify-between gap-3">
                        <div class="min-w-0 flex-1">
                            <div class="flex flex-wrap items-center gap-1.5">
                                <span class="text-xs font-bold text-white">${this.esc(fr.name)}</span>
                                ${badge}
                                <span class="px-1.5 py-0.5 rounded text-[9px] font-bold border ${isActive ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30' : 'bg-slate-800 text-slate-400 border-slate-700'}">${isActive ? 'Active (Synced)' : 'Stored (Hidden)'}</span>
                            </div>
                            <p class="text-[10px] text-slate-400 mt-0.5 truncate">
                                ${entries.length} entries${animeCount ? ` (${animeCount} anime` : ''}${mangaCount ? `${animeCount ? ', ' : ' ('}${mangaCount} manga` : ''}${(animeCount || mangaCount) ? ')' : ''}
                                ${orderLabels ? ` · Orders: ${this.esc(orderLabels)}` : ''}
                            </p>
                        </div>
                        <div class="flex items-center gap-1.5 shrink-0">
                            ${srcUrl ? `<a href="${this.esc(srcUrl)}" target="_blank" rel="noopener noreferrer" class="px-2 py-1 rounded-lg text-[10px] text-slate-300 hover:text-white bg-slate-900 border border-slate-800" title="Source"><i class="fa-solid fa-arrow-up-right-from-square"></i></a>` : ''}
                            ${isActive ? `<button type="button" onclick="app.closeModal('master-db-modal'); app.setCategory('franchise'); app.openFranchiseDetail('${this.esc(fr.id)}');" class="px-2.5 py-1 rounded-lg text-[10px] font-bold bg-cyber-cyan/15 hover:bg-cyber-cyan/25 text-cyber-cyan border border-cyber-cyan/30 cursor-pointer">Open</button>` : ''}
                        </div>
                    </div>
                `;
            }).join('');
        }

        if (pagEl) {
            pagEl.innerHTML = `
                <span class="text-[11px] text-slate-400">${total} franchise${total === 1 ? '' : 's'} · Page ${this.browseState.page} of ${totalPages}</span>
                <div class="flex items-center gap-1.5">
                    <button type="button" onclick="ImporterUI.goToBrowsePage(${this.browseState.page - 1})" ${this.browseState.page <= 1 ? 'disabled' : ''} class="px-2.5 py-1 rounded-lg text-[11px] font-semibold bg-slate-900 border border-slate-800 text-slate-300 disabled:opacity-40 cursor-pointer">Prev</button>
                    <button type="button" onclick="ImporterUI.goToBrowsePage(${this.browseState.page + 1})" ${this.browseState.page >= totalPages ? 'disabled' : ''} class="px-2.5 py-1 rounded-lg text-[11px] font-semibold bg-slate-900 border border-slate-800 text-slate-300 disabled:opacity-40 cursor-pointer">Next</button>
                </div>
            `;
        }
    },

    // =====================================================
    // ADMIN EDITOR TAB (local draft editing, no backend!)
    // =====================================================
    onAdminSearch(val) {
        this.adminState.q = String(val || '').trim();
        this.adminState.page = 1;
        if (this.adminState.searchTimer) clearTimeout(this.adminState.searchTimer);
        this.adminState.searchTimer = setTimeout(() => this.renderAdminPanel(), 180);
    },

    goToAdminPage(page) {
        this.adminState.page = Math.max(1, Number(page) || 1);
        this.renderAdminPanel();
    },

    async saveLocally(showConfirmation = true) {
        if (!window.MasterDBStore) {
            this.toast('Local storage helper failed to load.', 'error');
            return false;
        }
        const db = this._ensureWorkingDb();
        const res = await MasterDBStore.saveLocalDraft(db);
        if (!res.ok) {
            this.toast(res.error || 'Failed to save draft locally.', 'error');
            return false;
        }
        this.workingDb = this._clone(res.data);
        this.dbSource = 'local_draft';
        this.savedMeta = res.meta;
        this.hasUnsavedEdits = false;
        this._updateUnpublishedFlag();
        this._applyWorkingDbToApp();
        this.renderStatsBar();
        this.renderAdminPanel();
        if (showConfirmation) {
            const counts = this._getCounts(this.workingDb);
            this.toast(`Saved locally to ${res.storage === 'indexeddb' ? 'IndexedDB' : 'localStorage'} (${counts.franchises} franchises, ${counts.entries} entries).`, 'success');
        }
        return true;
    },

    exportMasterDatabase() {
        try {
            const db = this._ensureWorkingDb();
            const exported = window.MasterDBStore
                ? MasterDBStore.exportDatabaseJSON(db)
                : WatchOrderDB.exportFullDatabaseJSON();
            const blob = new Blob([JSON.stringify(exported, null, 2)], { type: 'application/json' });
            const url = URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = url;
            a.download = 'anitrack-master-database.json';
            document.body.appendChild(a);
            a.click();
            a.remove();
            URL.revokeObjectURL(url);
            const counts = this._getCounts(exported);
            this.toast(`Exported anitrack-master-database.json (${counts.franchises} franchises, ${counts.entries} entries).`, 'success');
        } catch (err) {
            this.toast(err?.message || 'Failed to export Master Database JSON.', 'error');
        }
    },

    async loadPublishedDatabaseAction() {
        const proceed = async () => {
            if (!window.MasterDBStore) return;
            const current = this._ensureWorkingDb();
            // Always create a local backup before replacing draft
            if (this.dbSource === 'local_draft' || this.hasUnpublishedChanges) {
                await MasterDBStore.createLocalBackup(current, 'Before reloading Published Database');
            }
            const res = await MasterDBStore.loadPublishedDatabase(true);
            if (!res.ok || !res.data) {
                this.toast(res.error || 'Could not load ./data/anitrack-master-database.json.', 'error');
                return;
            }
            await MasterDBStore.discardLocalDraft();
            this.workingDb = this._clone(res.data);
            this.dbSource = 'published';
            this.savedMeta = null;
            this.hasUnsavedEdits = false;
            this.editingFranchiseId = null;
            this.editingFranchise = null;
            this.pendingImport = null;
            this._updateUnpublishedFlag();
            this._applyWorkingDbToApp();
            this.renderStatsBar();
            this.renderAdminPanel();
            const counts = this._getCounts(this.workingDb);
            this.toast(`Loaded Published Database (${counts.franchises} franchises, ${counts.entries} entries).`, 'success');
        };

        if (this.hasUnpublishedChanges) {
            if (window.app?.showConfirmDialog) {
                app.showConfirmDialog(
                    'Discard Unpublished Changes?',
                    'Loading the Published Database from the repository will replace your local draft. A local backup will be saved first.',
                    proceed
                );
                return;
            }
        }
        await proceed();
    },

    async toggleBackupsDrawer() {
        this.showBackupsDrawer = !this.showBackupsDrawer;
        if (this.showBackupsDrawer && window.MasterDBStore) {
            this.backupsList = await MasterDBStore.listBackups();
        }
        this.renderAdminPanel();
    },

    async restoreBackup(backupId) {
        if (!window.MasterDBStore) return;
        const doRestore = async () => {
            const current = this._ensureWorkingDb();
            await MasterDBStore.createLocalBackup(current, 'Before restoring local backup');
            const res = await MasterDBStore.restoreBackupById(backupId);
            if (!res.ok) {
                this.toast(res.error || 'Failed to restore backup.', 'error');
                return;
            }
            this.workingDb = this._clone(res.data);
            this.dbSource = 'local_draft';
            this.savedMeta = res.meta;
            this.hasUnsavedEdits = false;
            this.editingFranchiseId = null;
            this.editingFranchise = null;
            this.showBackupsDrawer = false;
            this._updateUnpublishedFlag();
            this._applyWorkingDbToApp();
            this.renderStatsBar();
            this.renderAdminPanel();
            this.toast('Local backup restored into your draft!', 'success');
        };

        if (this.hasUnpublishedChanges && window.app?.showConfirmDialog) {
            app.showConfirmDialog(
                'Restore Local Backup?',
                'This will replace your current local draft with the selected backup (your current state will be backed up first).',
                doRestore
            );
            return;
        }
        await doRestore();
    },

    // =====================================================
    // JSON IMPORT WITH VALIDATION & BACKUP
    // =====================================================
    handleImportFile(event) {
        const file = event?.target?.files?.[0];
        if (!file) return;
        const reader = new FileReader();
        reader.onload = (ev) => {
            this.stageImportJSON(String(ev?.target?.result || ''), file.name);
        };
        reader.onerror = () => this.toast('Failed to read JSON file.', 'error');
        reader.readAsText(file);
        if (event.target) event.target.value = '';
    },

    stageImportFromTextarea() {
        const el = document.getElementById('admin-import-textarea');
        if (!el || !el.value.trim()) {
            this.toast('Paste JSON data or choose a .json file first.', 'warning');
            return;
        }
        this.stageImportJSON(el.value.trim(), 'Pasted JSON');
    },

    stageImportJSON(rawText, fileName = 'import.json') {
        let parsed;
        try {
            parsed = JSON.parse(rawText);
        } catch (err) {
            this.pendingImport = {
                fileName,
                validation: { valid: false, errors: [`Invalid JSON syntax: ${err.message}`], warnings: [], franchiseCount: 0, entryCount: 0, duplicateFranchiseIds: [], duplicateEntryIds: [], invalidRecords: [] }
            };
            this.renderAdminPanel();
            this.toast('Invalid JSON syntax — import blocked.', 'error');
            return;
        }
        const validation = MasterDBStore.validateDatabasePayload(parsed, { allowEmpty: false });
        this.pendingImport = { fileName, validation };
        this.renderAdminPanel();
        if (!validation.valid) {
            this.toast(validation.errors[0] || 'Invalid database JSON.', 'error');
        } else {
            this.toast(`Validated ${validation.franchiseCount} franchise(s) and ${validation.entryCount} entries. Confirm below to import.`, 'info');
        }
    },

    cancelPendingImport() {
        this.pendingImport = null;
        this.renderAdminPanel();
    },

    async applyPendingImport(mode = 'replace') {
        if (!this.pendingImport?.validation?.valid || !this.pendingImport.validation.normalized) return;
        const incoming = this.pendingImport.validation.normalized;
        const current = this._ensureWorkingDb();

        // Always create a local backup before modifying/replacing draft!
        await MasterDBStore.createLocalBackup(current, `Before JSON ${mode} (${this.pendingImport.fileName})`);

        if (mode === 'merge') {
            const merged = this._clone(current);
            merged.franchises = { ...(merged.franchises || {}) };
            Object.entries(incoming.franchises || {}).forEach(([id, fr]) => {
                merged.franchises[id] = this._clone(fr);
            });
            this.workingDb = merged;
        } else {
            this.workingDb = this._clone(incoming);
        }

        this.pendingImport = null;
        this.hasUnsavedEdits = true;
        this.dbSource = 'local_draft';
        await this.saveLocally(false);
        const counts = this._getCounts(this.workingDb);
        this.toast(`Imported (${mode === 'merge' ? 'merged' : 'replaced'}) and saved locally: ${counts.franchises} franchises, ${counts.entries} entries. Backup created.`, 'success');
    },

    // =====================================================
    // FRANCHISE CRUD (ADD / EDIT / DELETE)
    // =====================================================
    startAddFranchise() {
        const today = new Date().toISOString().slice(0, 10);
        this.editingFranchiseId = '__new__';
        this.editingFranchise = {
            id: '',
            name: '',
            alternativeNames: [],
            description: '',
            chiakiGroupId: null,
            chiakiCategories: [],
            adaptationStatus: 'unknown',
            adaptationNotes: '',
            accent: '#06b6d4',
            secondary: '#6366f1',
            coverUrl: '',
            fallbackCover: '',
            sourceReferences: [],
            sourceUrl: '',
            dataSource: 'manual',
            verificationStatus: 'manual_import',
            incompleteReason: null,
            lastVerifiedDate: today,
            entries: [],
            orders: {}
        };
        this.editingOrderKey = 'recommended';
        this.showEntryForm = false;
        this.editingEntryIndex = -1;
        this.renderAdminPanel();
    },

    startEditFranchise(franchiseId) {
        const db = this._ensureWorkingDb();
        const fr = db.franchises?.[franchiseId];
        if (!fr) {
            this.toast('Franchise not found in draft.', 'error');
            return;
        }
        this.editingFranchiseId = franchiseId;
        this.editingFranchise = this._clone(fr);
        if (!Array.isArray(this.editingFranchise.entries)) this.editingFranchise.entries = [];
        if (!this.editingFranchise.orders || typeof this.editingFranchise.orders !== 'object') this.editingFranchise.orders = {};
        const existingOrderKeys = Object.keys(this.editingFranchise.orders).filter(k => Array.isArray(this.editingFranchise.orders[k]) && this.editingFranchise.orders[k].length > 0);
        this.editingOrderKey = existingOrderKeys[0] || 'recommended';
        this.showEntryForm = false;
        this.editingEntryIndex = -1;
        this.renderAdminPanel();
    },

    cancelEditFranchise() {
        this.editingFranchiseId = null;
        this.editingFranchise = null;
        this.showEntryForm = false;
        this.editingEntryIndex = -1;
        this.renderAdminPanel();
    },

    _syncFranchiseFormFieldsToDraft() {
        if (!this.editingFranchise) return;
        const val = (id) => {
            const el = document.getElementById(id);
            return el ? el.value : undefined;
        };
        const f = this.editingFranchise;
        if (val('ed-fr-name') !== undefined) f.name = val('ed-fr-name').trim();
        if (val('ed-fr-id') !== undefined && this.editingFranchiseId === '__new__') f.id = val('ed-fr-id').trim();
        if (val('ed-fr-alts') !== undefined) f.alternativeNames = val('ed-fr-alts').split(',').map(s => s.trim()).filter(Boolean);
        if (val('ed-fr-desc') !== undefined) f.description = val('ed-fr-desc').trim();
        if (val('ed-fr-cover') !== undefined) f.coverUrl = val('ed-fr-cover').trim();
        if (val('ed-fr-accent') !== undefined) f.accent = val('ed-fr-accent').trim() || '#06b6d4';
        if (val('ed-fr-adaptation') !== undefined) f.adaptationStatus = val('ed-fr-adaptation');
        if (val('ed-fr-adaptation-notes') !== undefined) f.adaptationNotes = val('ed-fr-adaptation-notes').trim();
        if (val('ed-fr-source-url') !== undefined) f.sourceUrl = val('ed-fr-source-url').trim();
        if (val('ed-fr-verification') !== undefined) f.verificationStatus = val('ed-fr-verification');
    },

    async saveEditedFranchise() {
        if (!this.editingFranchise) return;
        this._syncFranchiseFormFieldsToDraft();
        const f = this.editingFranchise;
        if (!f.name) {
            this.toast('Franchise name is required.', 'error');
            return;
        }
        const isNew = this.editingFranchiseId === '__new__';
        const finalId = isNew ? (f.id || `fr-${this.slugify(f.name)}`) : this.editingFranchiseId;
        const db = this._ensureWorkingDb();
        if (!db.franchises) db.franchises = {};
        if (isNew && db.franchises[finalId]) {
            this.toast(`Franchise ID "${finalId}" already exists. Choose a unique ID.`, 'error');
            return;
        }
        f.id = finalId;
        f.lastVerifiedDate = new Date().toISOString().slice(0, 10);

        const normalized = window.MasterDBStore ? MasterDBStore.normalizeFranchise(f) : f;
        db.franchises[finalId] = normalized;
        this.editingFranchiseId = null;
        this.editingFranchise = null;
        this.showEntryForm = false;
        this.editingEntryIndex = -1;
        this.hasUnsavedEdits = true;
        this.dbSource = 'local_draft';
        await this.saveLocally(false);
        this.toast(`${isNew ? 'Added' : 'Updated'} "${this.esc(normalized.name)}" and saved locally!`, 'success');
    },

    deleteFranchise(franchiseId) {
        const db = this._ensureWorkingDb();
        const fr = db.franchises?.[franchiseId];
        if (!fr) return;
        const doDelete = async () => {
            await MasterDBStore.createLocalBackup(db, `Before deleting "${fr.name}"`);
            delete db.franchises[franchiseId];
            if (this.editingFranchiseId === franchiseId) {
                this.editingFranchiseId = null;
                this.editingFranchise = null;
            }
            this.hasUnsavedEdits = true;
            this.dbSource = 'local_draft';
            await this.saveLocally(false);
            this.toast(`Deleted "${this.esc(fr.name)}" from local draft (backup saved).`, 'success');
        };
        if (window.app?.showConfirmDialog) {
            app.showConfirmDialog(
                'Delete Franchise?',
                `Delete "${fr.name}" from your local draft database? A local backup will be created first. The Published Database on GitHub is not affected until you export and commit.`,
                doDelete
            );
            return;
        }
        doDelete();
    },

    // =====================================================
    // ENTRY CRUD INSIDE FRANCHISE EDITOR
    // =====================================================
    openEntryForm(idx = -1) {
        this._syncFranchiseFormFieldsToDraft();
        this.editingEntryIndex = idx;
        this.showEntryForm = true;
        this.renderAdminPanel();
    },

    closeEntryForm() {
        this._syncFranchiseFormFieldsToDraft();
        this.showEntryForm = false;
        this.editingEntryIndex = -1;
        this.renderAdminPanel();
    },

    saveEntryInEditor() {
        this._syncFranchiseFormFieldsToDraft();
        if (!this.editingFranchise) return;
        const frId = this.editingFranchise.id || `fr-${this.slugify(this.editingFranchise.name || 'new')}`;
        const v = (id) => (document.getElementById(id)?.value ?? '').trim();

        const titleEng = v('ed-en-title');
        if (!titleEng) {
            this.toast('Entry English title is required.', 'error');
            return;
        }
        const category = v('ed-en-category') === 'manga' ? 'manga' : 'anime';
        const format = v('ed-en-format') || (category === 'manga' ? 'Manga' : 'TV Series');
        const existing = this.editingEntryIndex >= 0 ? this.editingFranchise.entries[this.editingEntryIndex] : null;
        const rawKey = v('ed-en-key') || existing?.key || this.slugify(titleEng);
        const entryId = existing?.entryId || `${frId}::${rawKey}`;

        const entryObj = {
            ...(existing ? this._clone(existing) : {}), // Preserve unknown entry fields!
            entryId,
            franchiseId: frId,
            key: rawKey,
            category,
            titles: {
                ...(existing?.titles || {}),
                english: titleEng,
                romanji: v('ed-en-romaji') || titleEng,
                japanese: v('ed-en-jp'),
                alternatives: v('ed-en-alts').split(',').map(s => s.trim()).filter(Boolean)
            },
            externalIds: {
                ...(existing?.externalIds || {}),
                mal: v('ed-en-mal') || null,
                anilist: v('ed-en-anilist') || null,
                kitsu: v('ed-en-kitsu') || null
            },
            format,
            year: v('ed-en-year') ? Number(v('ed-en-year')) : null,
            releaseDate: v('ed-en-release') || v('ed-en-year'),
            episodes: category === 'anime' && v('ed-en-count') ? Number(v('ed-en-count')) : (existing?.episodes ?? null),
            chapters: category === 'manga' && v('ed-en-count') ? Number(v('ed-en-count')) : (existing?.chapters ?? null),
            role: v('ed-en-role') || 'essential',
            relation: v('ed-en-relation'),
            coverUrl: v('ed-en-cover'),
            sourceUrl: v('ed-en-source-url'),
            note: v('ed-en-note'),
            watchOrderPosition: existing?.watchOrderPosition || (this.editingFranchise.entries.length + 1),
            dataSource: existing?.dataSource || 'manual'
        };

        if (this.editingEntryIndex >= 0) {
            this.editingFranchise.entries[this.editingEntryIndex] = entryObj;
        } else {
            this.editingFranchise.entries.push(entryObj);
            // Automatically append to the currently selected order sequence for convenience
            if (!this.editingFranchise.orders) this.editingFranchise.orders = {};
            const defaultOrder = category === 'manga' ? 'reading' : this.editingOrderKey;
            if (!Array.isArray(this.editingFranchise.orders[defaultOrder])) {
                this.editingFranchise.orders[defaultOrder] = [];
            }
            if (!this.editingFranchise.orders[defaultOrder].includes(entryId)) {
                this.editingFranchise.orders[defaultOrder].push(entryId);
            }
        }

        this.showEntryForm = false;
        this.editingEntryIndex = -1;
        this.renderAdminPanel();
        this.toast(existing ? 'Entry updated (click Save Franchise to apply).' : 'Entry added (click Save Franchise to apply).', 'info');
    },

    deleteEntryInEditor(idx) {
        this._syncFranchiseFormFieldsToDraft();
        if (!this.editingFranchise) return;
        const removed = this.editingFranchise.entries[idx];
        if (!removed) return;
        this.editingFranchise.entries.splice(idx, 1);
        if (this.editingFranchise.orders) {
            Object.keys(this.editingFranchise.orders).forEach(k => {
                if (Array.isArray(this.editingFranchise.orders[k])) {
                    this.editingFranchise.orders[k] = this.editingFranchise.orders[k].filter(id => id !== removed.entryId && id !== removed.key);
                }
            });
        }
        this.renderAdminPanel();
    },

    // =====================================================
    // WATCH ORDER / READING ORDER SEQUENCE EDITOR
    // =====================================================
    selectOrderKey(key) {
        this._syncFranchiseFormFieldsToDraft();
        this.editingOrderKey = key;
        this.renderAdminPanel();
    },

    _getOrderEntryIds(fr, orderKey) {
        if (!fr.orders || !Array.isArray(fr.orders[orderKey])) return [];
        const entryMap = new Map(fr.entries.map(e => [e.entryId, e]));
        const keyMap = new Map(fr.entries.map(e => [e.key, e.entryId]));
        return fr.orders[orderKey]
            .map(ref => entryMap.has(ref) ? ref : (keyMap.get(ref) || null))
            .filter(Boolean);
    },

    addEntryToOrder(entryId) {
        this._syncFranchiseFormFieldsToDraft();
        const fr = this.editingFranchise;
        if (!fr) return;
        if (!fr.orders) fr.orders = {};
        const list = this._getOrderEntryIds(fr, this.editingOrderKey);
        if (!list.includes(entryId)) list.push(entryId);
        fr.orders[this.editingOrderKey] = list;
        this.renderAdminPanel();
    },

    removeEntryFromOrder(entryId) {
        this._syncFranchiseFormFieldsToDraft();
        const fr = this.editingFranchise;
        if (!fr?.orders) return;
        fr.orders[this.editingOrderKey] = this._getOrderEntryIds(fr, this.editingOrderKey).filter(id => id !== entryId);
        this.renderAdminPanel();
    },

    moveOrderEntry(entryId, dir) {
        this._syncFranchiseFormFieldsToDraft();
        const fr = this.editingFranchise;
        if (!fr?.orders) return;
        const list = this._getOrderEntryIds(fr, this.editingOrderKey);
        const idx = list.indexOf(entryId);
        const target = dir === 'up' ? idx - 1 : idx + 1;
        if (idx === -1 || target < 0 || target >= list.length) return;
        [list[idx], list[target]] = [list[target], list[idx]];
        fr.orders[this.editingOrderKey] = list;
        this.renderAdminPanel();
    },

    // =====================================================
    // RENDER ADMIN PANEL
    // =====================================================
    renderAdminPanel() {
        const panel = document.getElementById('master-panel-admin');
        if (!panel) return;
        this.renderStatsBar();

        if (this.editingFranchise) {
            panel.innerHTML = this._renderFranchiseEditorHTML();
            return;
        }

        const db = this._ensureWorkingDb();
        const counts = this._getCounts(db);
        const filtered = this._filterFranchises(this.adminState.q);
        const total = filtered.length;
        const totalPages = Math.max(1, Math.ceil(total / this.adminState.limit));
        if (this.adminState.page > totalPages) this.adminState.page = totalPages;
        const start = (this.adminState.page - 1) * this.adminState.limit;
        const pageItems = filtered.slice(start, start + this.adminState.limit);

        const statusHeadline = this.hasUnsavedEdits
            ? `<span class="text-amber-300 font-bold">Unsaved Changes</span>`
            : this.dbSource === 'local_draft'
                ? `<span class="text-indigo-300 font-bold">Local Draft</span>${this.hasUnpublishedChanges ? ' · <span class="text-amber-300">Unpublished Changes</span>' : ' · <span class="text-emerald-300">Matches Published</span>'}`
                : `<span class="text-emerald-300 font-bold">Published Database</span> (read-only repo baseline)`;

        const pendingHTML = this.pendingImport ? this._renderPendingImportHTML() : '';
        const backupsHTML = this.showBackupsDrawer ? this._renderBackupsDrawerHTML() : '';

        panel.innerHTML = `
            <div class="space-y-3.5">
                <!-- Local Status & Workflow Bar -->
                <div class="bg-slate-950/90 border border-slate-800 rounded-2xl p-3.5 space-y-2.5">
                    <div class="flex flex-wrap items-center justify-between gap-2">
                        <div class="text-xs text-slate-300">
                            <i class="fa-solid fa-database text-cyber-cyan mr-1.5"></i>
                            Status: ${statusHeadline}
                            ${this.savedMeta?.savedAt ? `<span class="text-[10px] text-slate-500 ml-2">Last saved ${this.esc(new Date(this.savedMeta.savedAt).toLocaleString())} (${this.esc(this.savedMeta.storage || 'browser')})</span>` : ''}
                        </div>
                        <span class="text-[10px] text-slate-400">${counts.franchises} franchises · ${counts.entries} entries</span>
                    </div>

                    <div class="flex flex-wrap gap-1.5">
                        <button type="button" onclick="ImporterUI.startAddFranchise()" class="px-3 py-1.5 rounded-lg text-xs font-bold bg-gradient-to-r from-cyber-cyan to-brand-500 text-slate-950 hover:brightness-110 cursor-pointer"><i class="fa-solid fa-plus mr-1"></i>Add Franchise</button>
                        <button type="button" onclick="ImporterUI.saveLocally(true)" class="px-3 py-1.5 rounded-lg text-xs font-bold bg-emerald-600 hover:bg-emerald-500 text-white cursor-pointer"><i class="fa-solid fa-floppy-disk mr-1"></i>Save Locally</button>
                        <button type="button" onclick="ImporterUI.exportMasterDatabase()" class="px-3 py-1.5 rounded-lg text-xs font-bold bg-indigo-600 hover:bg-indigo-500 text-white cursor-pointer"><i class="fa-solid fa-download mr-1"></i>Export Master Database</button>
                        <label class="px-3 py-1.5 rounded-lg text-xs font-bold bg-slate-800 hover:bg-slate-700 text-slate-100 border border-slate-700 cursor-pointer inline-flex items-center">
                            <i class="fa-solid fa-file-import mr-1 text-cyber-cyan"></i>Import JSON
                            <input type="file" accept=".json,application/json" onchange="ImporterUI.handleImportFile(event)" class="hidden">
                        </label>
                        <button type="button" onclick="ImporterUI.loadPublishedDatabaseAction()" class="px-3 py-1.5 rounded-lg text-xs font-semibold bg-slate-900 hover:bg-slate-800 text-slate-300 border border-slate-700 cursor-pointer"><i class="fa-solid fa-rotate mr-1"></i>Load Published Database</button>
                        <button type="button" onclick="ImporterUI.toggleBackupsDrawer()" class="px-3 py-1.5 rounded-lg text-xs font-semibold bg-slate-900 hover:bg-slate-800 text-amber-300 border border-amber-500/30 cursor-pointer"><i class="fa-solid fa-clock-rotate-left mr-1"></i>Restore Local Backup</button>
                    </div>
                </div>

                ${pendingHTML}
                ${backupsHTML}

                <!-- Paste JSON helper (collapsible via details) -->
                <details class="bg-slate-950/70 border border-slate-800 rounded-xl px-3.5 py-2">
                    <summary class="text-[11px] font-semibold text-slate-300 cursor-pointer select-none">Paste JSON directly or view manual GitHub publishing steps</summary>
                    <div class="pt-3 space-y-2.5">
                        <textarea id="admin-import-textarea" rows="3" placeholder='Paste master database JSON ({"schemaVersion":3,"franchises":{...}}) or single franchise JSON...' class="w-full bg-slate-900 border border-slate-800 focus:border-cyber-cyan rounded-xl px-3 py-2 text-[11px] text-slate-200 font-mono outline-none"></textarea>
                        <button type="button" onclick="ImporterUI.stageImportFromTextarea()" class="px-3 py-1.5 rounded-lg text-xs font-bold bg-slate-800 hover:bg-slate-700 text-cyber-cyan border border-cyber-cyan/30 cursor-pointer">Validate Pasted JSON</button>
                        <div class="p-2.5 rounded-lg bg-slate-900/90 border border-slate-800 text-[11px] text-slate-400 leading-relaxed">
                            <strong class="text-slate-200">Manual GitHub Publishing Workflow:</strong>
                            1. Edit franchises &amp; click <strong>Save Locally</strong>.
                            2. Click <strong>Export Master Database</strong> (downloads <code>anitrack-master-database.json</code>).
                            3. Replace <code>data/anitrack-master-database.json</code> (and <code>public/data/anitrack-master-database.json</code> if using Vite build) in your GitHub repo and commit.
                            4. GitHub Pages automatically publishes the update for all visitors.
                        </div>
                    </div>
                </details>

                <!-- Search & Franchise CRUD List -->
                <div class="space-y-2">
                    <div class="flex items-center justify-between gap-2">
                        <input type="text" value="${this.esc(this.adminState.q)}" oninput="ImporterUI.onAdminSearch(this.value)" placeholder="Filter franchises to edit or delete..." class="flex-1 bg-slate-950 border border-slate-800 focus:border-cyber-cyan rounded-xl px-3 py-2 text-xs text-slate-200 outline-none">
                        <span class="text-[11px] text-slate-400 shrink-0">${total} found</span>
                    </div>

                    <div class="space-y-1.5">
                        ${pageItems.map(fr => {
                            const entries = Array.isArray(fr.entries) ? fr.entries : [];
                            const orderCount = Object.keys(fr.orders || {}).filter(k => fr.orders[k]?.length > 0).length;
                            return `
                                <div class="bg-slate-950/85 border border-slate-800 rounded-xl px-3 py-2.5 flex items-center justify-between gap-2">
                                    <div class="min-w-0 flex-1">
                                        <div class="flex flex-wrap items-center gap-1.5">
                                            <span class="text-xs font-bold text-white truncate">${this.esc(fr.name)}</span>
                                            <code class="text-[9px] text-slate-500 bg-slate-900 px-1.5 py-0.5 rounded border border-slate-800">${this.esc(fr.id)}</code>
                                        </div>
                                        <p class="text-[10px] text-slate-400 mt-0.5">${entries.length} entries · ${orderCount} order list${orderCount === 1 ? '' : 's'} · Updated ${this.esc(fr.lastVerifiedDate || '-')}</p>
                                    </div>
                                    <div class="flex items-center gap-1.5 shrink-0">
                                        <button type="button" onclick="ImporterUI.startEditFranchise('${this.esc(fr.id)}')" class="px-2.5 py-1 rounded-lg text-[11px] font-bold bg-cyber-cyan/15 hover:bg-cyber-cyan/25 text-cyber-cyan border border-cyber-cyan/30 cursor-pointer"><i class="fa-solid fa-pen mr-1"></i>Edit</button>
                                        <button type="button" onclick="ImporterUI.deleteFranchise('${this.esc(fr.id)}')" class="px-2.5 py-1 rounded-lg text-[11px] font-bold bg-rose-500/15 hover:bg-rose-500/25 text-rose-300 border border-rose-500/30 cursor-pointer"><i class="fa-solid fa-trash"></i></button>
                                    </div>
                                </div>
                            `;
                        }).join('')}
                        ${pageItems.length === 0 ? `<div class="p-6 text-center text-xs text-slate-500">No franchises match your search.</div>` : ''}
                    </div>

                    ${totalPages > 1 ? `
                        <div class="flex items-center justify-between pt-1 text-[11px] text-slate-400">
                            <span>Page ${this.adminState.page} of ${totalPages}</span>
                            <div class="flex gap-1.5">
                                <button type="button" onclick="ImporterUI.goToAdminPage(${this.adminState.page - 1})" ${this.adminState.page <= 1 ? 'disabled' : ''} class="px-2.5 py-1 rounded-lg bg-slate-900 border border-slate-800 disabled:opacity-40 cursor-pointer">Prev</button>
                                <button type="button" onclick="ImporterUI.goToAdminPage(${this.adminState.page + 1})" ${this.adminState.page >= totalPages ? 'disabled' : ''} class="px-2.5 py-1 rounded-lg bg-slate-900 border border-slate-800 disabled:opacity-40 cursor-pointer">Next</button>
                            </div>
                        </div>
                    ` : ''}
                </div>
            </div>
        `;
    },

    _renderPendingImportHTML() {
        const p = this.pendingImport;
        const v = p.validation;
        if (!v.valid) {
            return `
                <div class="bg-rose-500/10 border border-rose-500/40 rounded-xl p-3.5 space-y-2 text-xs">
                    <div class="font-bold text-rose-300"><i class="fa-solid fa-circle-xmark mr-1"></i>Import Validation Failed (${this.esc(p.fileName)})</div>
                    <ul class="list-disc list-inside text-rose-200 text-[11px] space-y-0.5">
                        ${v.errors.map(e => `<li>${this.esc(e)}</li>`).join('')}
                    </ul>
                    <button type="button" onclick="ImporterUI.cancelPendingImport()" class="px-3 py-1 rounded-lg bg-slate-900 text-slate-200 border border-slate-700 text-[11px] cursor-pointer">Dismiss</button>
                </div>
            `;
        }
        return `
            <div class="bg-cyan-500/10 border border-cyber-cyan/40 rounded-xl p-3.5 space-y-2.5 text-xs">
                <div class="font-bold text-cyber-cyan"><i class="fa-solid fa-circle-check mr-1"></i>Ready to Import: ${this.esc(p.fileName)}</div>
                <p class="text-[11px] text-slate-200">
                    Detected <strong>${v.franchiseCount}</strong> franchise(s) and <strong>${v.entryCount}</strong> total entries.
                    A local backup will be created automatically before modifying your draft. The Published Database on GitHub will NOT be changed.
                </p>
                ${v.warnings.length ? `
                    <div class="text-[11px] text-amber-200 bg-amber-500/10 border border-amber-500/30 rounded-lg p-2 space-y-0.5">
                        ${v.warnings.slice(0, 6).map(w => `<div>• ${this.esc(w)}</div>`).join('')}
                    </div>
                ` : ''}
                <div class="flex flex-wrap gap-2">
                    <button type="button" onclick="ImporterUI.applyPendingImport('replace')" class="px-3 py-1.5 rounded-lg text-xs font-bold bg-amber-600 hover:bg-amber-500 text-slate-950 cursor-pointer">Replace Local Draft</button>
                    <button type="button" onclick="ImporterUI.applyPendingImport('merge')" class="px-3 py-1.5 rounded-lg text-xs font-bold bg-cyber-cyan hover:brightness-110 text-slate-950 cursor-pointer">Merge Into Local Draft</button>
                    <button type="button" onclick="ImporterUI.cancelPendingImport()" class="px-3 py-1.5 rounded-lg text-xs font-semibold bg-slate-900 text-slate-300 border border-slate-700 cursor-pointer">Cancel</button>
                </div>
            </div>
        `;
    },

    _renderBackupsDrawerHTML() {
        return `
            <div class="bg-amber-500/5 border border-amber-500/30 rounded-xl p-3.5 space-y-2">
                <div class="flex items-center justify-between">
                    <span class="text-xs font-bold text-amber-300"><i class="fa-solid fa-clock-rotate-left mr-1"></i>Local Backups (Latest ${MasterDBStore?.MAX_BACKUPS || 10})</span>
                    <button type="button" onclick="ImporterUI.toggleBackupsDrawer()" class="text-[11px] text-slate-400 hover:text-white cursor-pointer">Close</button>
                </div>
                ${this.backupsList.length === 0
                    ? `<p class="text-[11px] text-slate-400">No local backups yet. Backups are created automatically before imports, deletes, or reloading the published database.</p>`
                    : `<div class="space-y-1.5 max-h-48 overflow-y-auto">
                        ${this.backupsList.map(b => `
                            <div class="flex items-center justify-between gap-2 bg-slate-950/90 border border-slate-800 rounded-lg px-3 py-2 text-[11px]">
                                <div class="min-w-0">
                                    <div class="text-slate-200 font-semibold truncate">${this.esc(b.reason)}</div>
                                    <div class="text-[10px] text-slate-500">${this.esc(new Date(b.createdAt).toLocaleString())} · ${b.franchiseCount} franchises · ${b.entryCount} entries</div>
                                </div>
                                <button type="button" onclick="ImporterUI.restoreBackup('${this.esc(b.id)}')" class="px-2.5 py-1 rounded-lg bg-amber-500/20 hover:bg-amber-500/30 text-amber-200 border border-amber-500/40 font-bold text-[10px] shrink-0 cursor-pointer">Restore</button>
                            </div>
                        `).join('')}
                    </div>`
                }
            </div>
        `;
    },

    _renderFranchiseEditorHTML() {
        const f = this.editingFranchise;
        const isNew = this.editingFranchiseId === '__new__';
        const orderIds = this._getOrderEntryIds(f, this.editingOrderKey);
        const orderIdSet = new Set(orderIds);
        const entryById = new Map(f.entries.map(e => [e.entryId, e]));
        const unassigned = f.entries.filter(e => !orderIdSet.has(e.entryId));
        const editingEntry = this.editingEntryIndex >= 0 ? f.entries[this.editingEntryIndex] : null;

        return `
            <div class="space-y-4">
                <div class="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-slate-800">
                    <h4 class="text-sm font-extrabold text-white flex items-center gap-2">
                        <i class="fa-solid ${isNew ? 'fa-plus text-cyber-cyan' : 'fa-pen text-indigo-400'}"></i>
                        <span>${isNew ? 'Add New Franchise' : `Edit Franchise: ${this.esc(f.name)}`}</span>
                    </h4>
                    <div class="flex gap-2">
                        <button type="button" onclick="ImporterUI.cancelEditFranchise()" class="px-3 py-1.5 rounded-lg text-xs font-semibold bg-slate-900 hover:bg-slate-800 text-slate-300 border border-slate-700 cursor-pointer">Cancel</button>
                        <button type="button" onclick="ImporterUI.saveEditedFranchise()" class="px-3.5 py-1.5 rounded-lg text-xs font-bold bg-emerald-600 hover:bg-emerald-500 text-white cursor-pointer"><i class="fa-solid fa-floppy-disk mr-1"></i>Save Franchise Locally</button>
                    </div>
                </div>

                <!-- Franchise Metadata -->
                <div class="grid grid-cols-1 sm:grid-cols-2 gap-3 bg-slate-950/80 border border-slate-800 rounded-xl p-3.5 text-xs">
                    <div>
                        <label class="block text-[10px] uppercase font-bold text-slate-400 mb-1">Franchise Name *</label>
                        <input id="ed-fr-name" type="text" value="${this.esc(f.name)}" placeholder="e.g. Demon Slayer" class="w-full bg-slate-900 border border-slate-700 focus:border-cyber-cyan rounded-lg px-2.5 py-2 text-white outline-none">
                    </div>
                    <div>
                        <label class="block text-[10px] uppercase font-bold text-slate-400 mb-1">Franchise ID ${isNew ? '(optional auto-slug)' : '(locked)'}</label>
                        <input id="ed-fr-id" type="text" value="${this.esc(f.id)}" ${isNew ? '' : 'readonly'} placeholder="e.g. fr-demon-slayer" class="w-full bg-slate-900 border border-slate-700 rounded-lg px-2.5 py-2 text-slate-200 font-mono outline-none ${isNew ? '' : 'opacity-60'}">
                    </div>
                    <div class="sm:col-span-2">
                        <label class="block text-[10px] uppercase font-bold text-slate-400 mb-1">Alternative Names (comma-separated)</label>
                        <input id="ed-fr-alts" type="text" value="${this.esc((f.alternativeNames || []).join(', '))}" placeholder="Kimetsu no Yaiba, KnY" class="w-full bg-slate-900 border border-slate-700 rounded-lg px-2.5 py-2 text-white outline-none">
                    </div>
                    <div class="sm:col-span-2">
                        <label class="block text-[10px] uppercase font-bold text-slate-400 mb-1">Description</label>
                        <textarea id="ed-fr-desc" rows="2" class="w-full bg-slate-900 border border-slate-700 rounded-lg px-2.5 py-2 text-white outline-none">${this.esc(f.description)}</textarea>
                    </div>
                    <div>
                        <label class="block text-[10px] uppercase font-bold text-slate-400 mb-1">Cover Image URL</label>
                        <input id="ed-fr-cover" type="url" value="${this.esc(f.coverUrl)}" placeholder="https://..." class="w-full bg-slate-900 border border-slate-700 rounded-lg px-2.5 py-2 text-white outline-none">
                    </div>
                    <div>
                        <label class="block text-[10px] uppercase font-bold text-slate-400 mb-1">Source URL</label>
                        <input id="ed-fr-source-url" type="url" value="${this.esc(f.sourceUrl)}" placeholder="https://chiaki.site/..." class="w-full bg-slate-900 border border-slate-700 rounded-lg px-2.5 py-2 text-white outline-none">
                    </div>
                    <div>
                        <label class="block text-[10px] uppercase font-bold text-slate-400 mb-1">Adaptation Status</label>
                        <select id="ed-fr-adaptation" class="w-full bg-slate-900 border border-slate-700 rounded-lg px-2.5 py-2 text-white outline-none">
                            ${['unknown', 'anime_original', 'completed_adaptation', 'manga_ongoing', 'ln_ongoing', 'partial_adaptation'].map(opt =>
                                `<option value="${opt}" ${f.adaptationStatus === opt ? 'selected' : ''}>${opt.replace(/_/g, ' ')}</option>`
                            ).join('')}
                        </select>
                    </div>
                    <div>
                        <label class="block text-[10px] uppercase font-bold text-slate-400 mb-1">Verification Status</label>
                        <select id="ed-fr-verification" class="w-full bg-slate-900 border border-slate-700 rounded-lg px-2.5 py-2 text-white outline-none">
                            ${['manual_import', 'curated_baseline', 'verified_chiaki', 'incomplete'].map(opt =>
                                `<option value="${opt}" ${f.verificationStatus === opt ? 'selected' : ''}>${opt.replace(/_/g, ' ')}</option>`
                            ).join('')}
                        </select>
                    </div>
                    <div>
                        <label class="block text-[10px] uppercase font-bold text-slate-400 mb-1">Accent Color</label>
                        <input id="ed-fr-accent" type="text" value="${this.esc(f.accent || '#06b6d4')}" class="w-full bg-slate-900 border border-slate-700 rounded-lg px-2.5 py-2 text-white font-mono outline-none">
                    </div>
                    <div>
                        <label class="block text-[10px] uppercase font-bold text-slate-400 mb-1">Adaptation Notes</label>
                        <input id="ed-fr-adaptation-notes" type="text" value="${this.esc(f.adaptationNotes)}" class="w-full bg-slate-900 border border-slate-700 rounded-lg px-2.5 py-2 text-white outline-none">
                    </div>
                </div>

                <!-- Entries Manager -->
                <div class="bg-slate-950/80 border border-slate-800 rounded-xl p-3.5 space-y-2.5">
                    <div class="flex items-center justify-between gap-2">
                        <h5 class="text-xs font-bold text-cyber-cyan"><i class="fa-solid fa-list mr-1"></i>Entries (${f.entries.length}) — Anime, Manga, Movies, OVAs, Specials</h5>
                        <button type="button" onclick="ImporterUI.openEntryForm(-1)" class="px-2.5 py-1 rounded-lg text-[11px] font-bold bg-cyber-cyan text-slate-950 cursor-pointer"><i class="fa-solid fa-plus mr-1"></i>Add Entry</button>
                    </div>

                    ${this.showEntryForm ? this._renderEntryFormHTML(editingEntry) : ''}

                    <div class="space-y-1.5 max-h-60 overflow-y-auto pr-1">
                        ${f.entries.map((e, idx) => `
                            <div class="bg-slate-900/90 border border-slate-800 rounded-lg px-2.5 py-2 flex items-center justify-between gap-2 text-[11px]">
                                <div class="min-w-0 flex-1">
                                    <div class="font-bold text-white truncate">
                                        <span class="px-1.5 py-0.5 mr-1 rounded text-[9px] uppercase border ${e.category === 'manga' ? 'bg-pink-500/15 text-pink-300 border-pink-500/30' : 'bg-brand-500/15 text-brand-300 border-brand-500/30'}">${this.esc(e.format || e.category || 'TV')}</span>
                                        ${this.esc(e.titles?.english || 'Untitled')}
                                    </div>
                                    <div class="text-[10px] text-slate-400 truncate">
                                        Role: ${this.esc(e.role || 'essential')}${e.year ? ` · ${e.year}` : ''}${e.category === 'manga' && e.chapters ? ` · ${e.chapters} ch` : (e.episodes ? ` · ${e.episodes} ep` : '')}${e.externalIds?.mal ? ` · MAL:${this.esc(e.externalIds.mal)}` : ''}${e.externalIds?.anilist ? ` · AL:${this.esc(e.externalIds.anilist)}` : ''}
                                    </div>
                                </div>
                                <div class="flex gap-1 shrink-0">
                                    <button type="button" onclick="ImporterUI.openEntryForm(${idx})" class="px-2 py-1 rounded bg-slate-800 hover:bg-slate-700 text-cyber-cyan text-[10px] cursor-pointer"><i class="fa-solid fa-pen"></i></button>
                                    <button type="button" onclick="ImporterUI.deleteEntryInEditor(${idx})" class="px-2 py-1 rounded bg-slate-800 hover:bg-rose-500/20 text-rose-300 text-[10px] cursor-pointer"><i class="fa-solid fa-trash"></i></button>
                                </div>
                            </div>
                        `).join('')}
                        ${f.entries.length === 0 ? `<div class="text-center text-[11px] text-slate-500 py-3">No entries yet. Click "Add Entry" to add anime, manga, movies, OVAs, or specials.</div>` : ''}
                    </div>
                </div>

                <!-- Watch Order & Reading Order Editor -->
                <div class="bg-slate-950/80 border border-slate-800 rounded-xl p-3.5 space-y-2.5">
                    <div class="flex flex-wrap items-center justify-between gap-2">
                        <h5 class="text-xs font-bold text-indigo-300"><i class="fa-solid fa-arrow-down-1-9 mr-1"></i>Watch Order &amp; Reading Order</h5>
                        <select onchange="ImporterUI.selectOrderKey(this.value)" class="bg-slate-900 border border-slate-700 rounded-lg px-2.5 py-1 text-[11px] text-white outline-none">
                            ${this.ORDER_KEYS.map(k => `<option value="${k}" ${this.editingOrderKey === k ? 'selected' : ''}>${this.esc(window.WatchOrderDB?.ORDER_TYPE_LABELS?.[k] || k)} (${this._getOrderEntryIds(f, k).length})</option>`).join('')}
                        </select>
                    </div>

                    <div class="space-y-1">
                        ${orderIds.map((eid, i) => {
                            const e = entryById.get(eid);
                            if (!e) return '';
                            return `
                                <div class="flex items-center justify-between gap-2 bg-slate-900 border border-slate-800 rounded-lg px-2.5 py-1.5 text-[11px]">
                                    <span class="text-slate-200 truncate"><strong class="text-cyber-cyan mr-1.5">${i + 1}.</strong>${this.esc(e.titles?.english || eid)} <span class="text-slate-500">(${this.esc(e.format || e.category)})</span></span>
                                    <div class="flex gap-1 shrink-0">
                                        <button type="button" onclick="ImporterUI.moveOrderEntry('${this.esc(eid)}', 'up')" ${i === 0 ? 'disabled' : ''} class="px-1.5 py-0.5 rounded bg-slate-800 text-slate-300 disabled:opacity-30 cursor-pointer"><i class="fa-solid fa-chevron-up text-[9px]"></i></button>
                                        <button type="button" onclick="ImporterUI.moveOrderEntry('${this.esc(eid)}', 'down')" ${i === orderIds.length - 1 ? 'disabled' : ''} class="px-1.5 py-0.5 rounded bg-slate-800 text-slate-300 disabled:opacity-30 cursor-pointer"><i class="fa-solid fa-chevron-down text-[9px]"></i></button>
                                        <button type="button" onclick="ImporterUI.removeEntryFromOrder('${this.esc(eid)}')" class="px-1.5 py-0.5 rounded bg-slate-800 hover:bg-rose-500/20 text-rose-300 cursor-pointer"><i class="fa-solid fa-xmark text-[9px]"></i></button>
                                    </div>
                                </div>
                            `;
                        }).join('')}
                        ${orderIds.length === 0 ? `<div class="text-[11px] text-slate-500 py-2">No entries in this order list yet. Add entries below.</div>` : ''}
                    </div>

                    ${unassigned.length > 0 ? `
                        <div class="pt-2 border-t border-slate-800/70">
                            <div class="text-[10px] uppercase font-bold text-slate-500 mb-1.5">Add to ${this.esc(window.WatchOrderDB?.ORDER_TYPE_LABELS?.[this.editingOrderKey] || this.editingOrderKey)}:</div>
                            <div class="flex flex-wrap gap-1.5">
                                ${unassigned.map(e => `
                                    <button type="button" onclick="ImporterUI.addEntryToOrder('${this.esc(e.entryId)}')" class="px-2 py-1 rounded-lg bg-slate-900 hover:bg-slate-800 text-slate-300 hover:text-white border border-slate-700 text-[10px] cursor-pointer">+ ${this.esc(e.titles?.english || e.key)}</button>
                                `).join('')}
                            </div>
                        </div>
                    ` : ''}
                </div>
            </div>
        `;
    },

    _renderEntryFormHTML(e) {
        const isEdit = !!e;
        const cat = e?.category || 'anime';
        return `
            <div class="bg-slate-900 border border-cyber-cyan/30 rounded-xl p-3 space-y-2.5 text-[11px]">
                <div class="font-bold text-cyber-cyan">${isEdit ? 'Edit Entry' : 'Add New Entry'}</div>
                <div class="grid grid-cols-1 sm:grid-cols-3 gap-2">
                    <div class="sm:col-span-2">
                        <label class="block text-[9px] uppercase text-slate-400 mb-0.5">English Title *</label>
                        <input id="ed-en-title" type="text" value="${this.esc(e?.titles?.english || '')}" class="w-full bg-slate-950 border border-slate-700 rounded-lg px-2 py-1.5 text-white outline-none">
                    </div>
                    <div>
                        <label class="block text-[9px] uppercase text-slate-400 mb-0.5">Category</label>
                        <select id="ed-en-category" class="w-full bg-slate-950 border border-slate-700 rounded-lg px-2 py-1.5 text-white outline-none">
                            <option value="anime" ${cat !== 'manga' ? 'selected' : ''}>Anime</option>
                            <option value="manga" ${cat === 'manga' ? 'selected' : ''}>Manga / Novel</option>
                        </select>
                    </div>
                    <div>
                        <label class="block text-[9px] uppercase text-slate-400 mb-0.5">Romaji Title</label>
                        <input id="ed-en-romaji" type="text" value="${this.esc(e?.titles?.romanji || '')}" class="w-full bg-slate-950 border border-slate-700 rounded-lg px-2 py-1.5 text-white outline-none">
                    </div>
                    <div>
                        <label class="block text-[9px] uppercase text-slate-400 mb-0.5">Japanese Title</label>
                        <input id="ed-en-jp" type="text" value="${this.esc(e?.titles?.japanese || '')}" class="w-full bg-slate-950 border border-slate-700 rounded-lg px-2 py-1.5 text-white outline-none">
                    </div>
                    <div>
                        <label class="block text-[9px] uppercase text-slate-400 mb-0.5">Format</label>
                        <select id="ed-en-format" class="w-full bg-slate-950 border border-slate-700 rounded-lg px-2 py-1.5 text-white outline-none">
                            ${this.ENTRY_FORMATS.map(fmt => `<option value="${fmt}" ${(e?.format || 'TV Series') === fmt ? 'selected' : ''}>${fmt}</option>`).join('')}
                        </select>
                    </div>
                    <div>
                        <label class="block text-[9px] uppercase text-slate-400 mb-0.5">Year</label>
                        <input id="ed-en-year" type="number" value="${this.esc(e?.year ?? '')}" class="w-full bg-slate-950 border border-slate-700 rounded-lg px-2 py-1.5 text-white outline-none">
                    </div>
                    <div>
                        <label class="block text-[9px] uppercase text-slate-400 mb-0.5">Episodes / Chapters</label>
                        <input id="ed-en-count" type="number" value="${this.esc(cat === 'manga' ? (e?.chapters ?? '') : (e?.episodes ?? ''))}" class="w-full bg-slate-950 border border-slate-700 rounded-lg px-2 py-1.5 text-white outline-none">
                    </div>
                    <div>
                        <label class="block text-[9px] uppercase text-slate-400 mb-0.5">Role</label>
                        <select id="ed-en-role" class="w-full bg-slate-950 border border-slate-700 rounded-lg px-2 py-1.5 text-white outline-none">
                            ${['essential', 'optional', 'side_story', 'recap'].map(r => `<option value="${r}" ${(e?.role || 'essential') === r ? 'selected' : ''}>${r.replace('_', ' ')}</option>`).join('')}
                        </select>
                    </div>
                    <div>
                        <label class="block text-[9px] uppercase text-slate-400 mb-0.5">MAL ID</label>
                        <input id="ed-en-mal" type="text" value="${this.esc(e?.externalIds?.mal || '')}" class="w-full bg-slate-950 border border-slate-700 rounded-lg px-2 py-1.5 text-white outline-none">
                    </div>
                    <div>
                        <label class="block text-[9px] uppercase text-slate-400 mb-0.5">AniList ID</label>
                        <input id="ed-en-anilist" type="text" value="${this.esc(e?.externalIds?.anilist || '')}" class="w-full bg-slate-950 border border-slate-700 rounded-lg px-2 py-1.5 text-white outline-none">
                    </div>
                    <div>
                        <label class="block text-[9px] uppercase text-slate-400 mb-0.5">Kitsu ID</label>
                        <input id="ed-en-kitsu" type="text" value="${this.esc(e?.externalIds?.kitsu || '')}" class="w-full bg-slate-950 border border-slate-700 rounded-lg px-2 py-1.5 text-white outline-none">
                    </div>
                    <div>
                        <label class="block text-[9px] uppercase text-slate-400 mb-0.5">Entry Key (optional)</label>
                        <input id="ed-en-key" type="text" value="${this.esc(e?.key || '')}" placeholder="auto-slug" class="w-full bg-slate-950 border border-slate-700 rounded-lg px-2 py-1.5 text-white font-mono outline-none">
                    </div>
                    <div>
                        <label class="block text-[9px] uppercase text-slate-400 mb-0.5">Release Date Text</label>
                        <input id="ed-en-release" type="text" value="${this.esc(e?.releaseDate || '')}" class="w-full bg-slate-950 border border-slate-700 rounded-lg px-2 py-1.5 text-white outline-none">
                    </div>
                    <div>
                        <label class="block text-[9px] uppercase text-slate-400 mb-0.5">Relation</label>
                        <input id="ed-en-relation" type="text" value="${this.esc(e?.relation || '')}" placeholder="Sequel, Prequel, Spin-off" class="w-full bg-slate-950 border border-slate-700 rounded-lg px-2 py-1.5 text-white outline-none">
                    </div>
                    <div class="sm:col-span-2">
                        <label class="block text-[9px] uppercase text-slate-400 mb-0.5">Alternative Titles (comma-separated)</label>
                        <input id="ed-en-alts" type="text" value="${this.esc((e?.titles?.alternatives || []).join(', '))}" class="w-full bg-slate-950 border border-slate-700 rounded-lg px-2 py-1.5 text-white outline-none">
                    </div>
                    <div>
                        <label class="block text-[9px] uppercase text-slate-400 mb-0.5">Cover URL</label>
                        <input id="ed-en-cover" type="url" value="${this.esc(e?.coverUrl || '')}" class="w-full bg-slate-950 border border-slate-700 rounded-lg px-2 py-1.5 text-white outline-none">
                    </div>
                    <div class="sm:col-span-2">
                        <label class="block text-[9px] uppercase text-slate-400 mb-0.5">Note</label>
                        <input id="ed-en-note" type="text" value="${this.esc(e?.note || '')}" class="w-full bg-slate-950 border border-slate-700 rounded-lg px-2 py-1.5 text-white outline-none">
                    </div>
                    <div>
                        <label class="block text-[9px] uppercase text-slate-400 mb-0.5">Source URL</label>
                        <input id="ed-en-source-url" type="url" value="${this.esc(e?.sourceUrl || '')}" class="w-full bg-slate-950 border border-slate-700 rounded-lg px-2 py-1.5 text-white outline-none">
                    </div>
                </div>
                <div class="flex justify-end gap-2">
                    <button type="button" onclick="ImporterUI.closeEntryForm()" class="px-3 py-1 rounded-lg bg-slate-800 text-slate-300 cursor-pointer">Cancel</button>
                    <button type="button" onclick="ImporterUI.saveEntryInEditor()" class="px-3 py-1 rounded-lg bg-cyber-cyan text-slate-950 font-bold cursor-pointer">${isEdit ? 'Update Entry' : 'Add Entry'}</button>
                </div>
            </div>
        `;
    }
};

if (typeof window !== 'undefined') {
    window.ImporterUI = ImporterUI;
}
