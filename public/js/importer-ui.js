/**
 * AniTrack - Master Database Browser & Admin Franchise Import Manager (js/importer-ui.js)
 *
 * Security & Performance Design:
 * - Never downloads the entire master database into the browser; uses paginated server queries.
 * - Admin session Bearer token is held strictly in JS memory (never persisted in localStorage/sessionStorage).
 * - All mutating bulk import routes are verified server-side.
 * - All external titles, URLs, and log strings are escaped or scheme-validated.
 */

const ImporterUI = {
    activeTab: 'browse', // 'browse' | 'admin'
    adminToken: null, // In-memory only!
    authStatus: { configured: false, mode: 'needs_setup', authenticated: false, expiresAt: null },
    authError: '',
    BACKEND_UNAVAILABLE_MSG: 'Admin backend is unavailable. Please check the server connection.',
    apiUrl(apiPath) {
        if (typeof window !== 'undefined' && window.ApiConfig && typeof window.ApiConfig.buildUrl === 'function') {
            return window.ApiConfig.buildUrl(apiPath);
        }
        return apiPath;
    },
    isBackendConfigured() {
        if (typeof window !== 'undefined' && window.ApiConfig && typeof window.ApiConfig.isConfigured === 'function') {
            return window.ApiConfig.isConfigured();
        }
        return true;
    },
    browseState: {
        page: 1,
        limit: 24,
        q: '',
        source: '',
        verification: '',
        total: 0,
        totalPages: 1,
        items: [],
        loading: false,
        searchTimer: null
    },
    dashboard: null,
    pollTimer: null,
    serverStats: null,
    _busyActions: new Set(),
    _browseAbort: null,
    _fetchTimeoutMs: 15000,

    async fetchWithTimeout(url, options = {}, timeoutMs = null) {
        const ms = timeoutMs || this._fetchTimeoutMs;
        const ownController = new AbortController();
        const externalSignal = options.signal || null;
        let timedOut = false;

        const onExternalAbort = () => ownController.abort();
        if (externalSignal) {
            if (externalSignal.aborted) {
                ownController.abort();
            } else {
                externalSignal.addEventListener('abort', onExternalAbort, { once: true });
            }
        }

        const timer = setTimeout(() => {
            timedOut = true;
            ownController.abort();
        }, ms);

        try {
            return await fetch(url, { ...options, signal: ownController.signal });
        } catch (err) {
            if (timedOut) {
                throw new Error('Request timed out. Please try again.');
            }
            throw err;
        } finally {
            clearTimeout(timer);
            if (externalSignal) {
                externalSignal.removeEventListener('abort', onExternalAbort);
            }
        }
    },

    async runGuarded(key, fn) {
        if (this._busyActions.has(key)) return;
        this._busyActions.add(key);
        try {
            return await fn();
        } finally {
            this._busyActions.delete(key);
        }
    },

    esc(str) {
        if (window.UIModule && typeof UIModule.escapeHTML === 'function') {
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

    authHeaders(extra = {}) {
        const h = { ...extra };
        if (this.adminToken) {
            h.Authorization = `Bearer ${this.adminToken}`;
        }
        return h;
    },

    toast(msg, type = 'info') {
        if (window.app && typeof app.showToast === 'function') {
            app.showToast(msg, type);
        }
    },

    open(initialTab = 'browse') {
        this.activeTab = initialTab;
        this.renderChrome();
        this.fetchBrowsePage(1);
        this.checkAuthStatus();
        if (window.app) app.openModal('master-db-modal');
    },

    onClose() {
        this.stopPolling();
    },

    switchTab(tab) {
        this.activeTab = tab === 'admin' ? 'admin' : 'browse';
        this.renderChrome();
        if (this.activeTab === 'browse') {
            this.stopPolling();
            this.fetchBrowsePage(this.browseState.page);
        } else {
            this.checkAuthStatus().then(() => {
                if (this.authStatus.authenticated) this.fetchAdminDashboard();
            });
        }
    },

    renderChrome() {
        const browseBtn = document.getElementById('master-tab-browse');
        const adminBtn = document.getElementById('master-tab-admin');
        const browsePanel = document.getElementById('master-panel-browse');
        const adminPanel = document.getElementById('master-panel-admin');
        if (!browseBtn || !adminBtn || !browsePanel || !adminPanel) return;

        if (this.activeTab === 'browse') {
            browseBtn.className = 'px-3 py-1.5 rounded-lg text-xs font-bold bg-cyber-cyan text-slate-950 transition-colors';
            adminBtn.className = 'px-3 py-1.5 rounded-lg text-xs font-bold bg-slate-950 text-slate-400 hover:text-white border border-slate-800 transition-colors';
            browsePanel.classList.remove('hidden');
            adminPanel.classList.add('hidden');
        } else {
            adminBtn.className = 'px-3 py-1.5 rounded-lg text-xs font-bold bg-indigo-500 text-white transition-colors';
            browseBtn.className = 'px-3 py-1.5 rounded-lg text-xs font-bold bg-slate-950 text-slate-400 hover:text-white border border-slate-800 transition-colors';
            adminPanel.classList.remove('hidden');
            browsePanel.classList.add('hidden');
        }
    },

    // =====================================================
    // BROWSE TAB (Paginated Server Master DB)
    // =====================================================
    onBrowseSearch(value) {
        this.browseState.q = String(value || '');
        if (this.browseState.searchTimer) clearTimeout(this.browseState.searchTimer);
        this.browseState.searchTimer = setTimeout(() => {
            this.fetchBrowsePage(1);
        }, 250);
    },

    onBrowseFilterChange() {
        const srcEl = document.getElementById('master-browse-source');
        const verEl = document.getElementById('master-browse-verification');
        this.browseState.source = srcEl ? srcEl.value : '';
        this.browseState.verification = verEl ? verEl.value : '';
        this.fetchBrowsePage(1);
    },

    async fetchBrowsePage(page = 1) {
        if (this._browseAbort) {
            try { this._browseAbort.abort(); } catch { /* ignore */ }
        }
        const controller = new AbortController();
        this._browseAbort = controller;

        this.browseState.page = Math.max(1, page);
        this.browseState.loading = true;
        const listEl = document.getElementById('master-db-franchise-list');
        if (listEl) {
            listEl.innerHTML = `<div class="p-6 text-center text-xs text-slate-400"><i class="fa-solid fa-spinner fa-spin mr-2 text-cyber-cyan"></i>Loading franchises from Master DB...</div>`;
        }

        try {
            const params = new URLSearchParams({
                page: String(this.browseState.page),
                limit: String(this.browseState.limit),
                q: this.browseState.q,
                source: this.browseState.source,
                verification: this.browseState.verification
            });
            if (!this.isBackendConfigured()) {
                throw new Error(this.BACKEND_UNAVAILABLE_MSG);
            }
            const [statsRes, listRes] = await Promise.all([
                this.fetchWithTimeout(this.apiUrl('/api/master/stats'), { cache: 'no-store', signal: controller.signal }, 10000),
                this.fetchWithTimeout(this.apiUrl(`/api/master/franchises?${params.toString()}`), { cache: 'no-store', signal: controller.signal }, 12000)
            ]);
            if (controller.signal.aborted) return;
            if (statsRes.ok) {
                this.serverStats = await statsRes.json();
                if (window.WatchOrderDB) WatchOrderDB.serverStats = this.serverStats;
                this.renderStatsBar();
            }
            if (!listRes.ok) throw new Error('Server master DB unavailable.');
            const data = await listRes.json();
            if (controller.signal.aborted) return;
            this.browseState.page = data.page;
            this.browseState.total = data.total;
            this.browseState.totalPages = data.totalPages;
            this.browseState.items = Array.isArray(data.items) ? data.items : [];
            this.renderBrowseList();
        } catch (err) {
            if (controller.signal.aborted || (err && err.name === 'AbortError' && this._browseAbort !== controller)) {
                return;
            }
            // Offline fallback to curated local baseline
            if (window.WatchOrderDB) {
                const local = WatchOrderDB.getAllFranchises();
                const q = this.browseState.q.toLowerCase().trim();
                const filtered = q ? local.filter(f => f.name.toLowerCase().includes(q)) : local;
                this.browseState.total = filtered.length;
                this.browseState.totalPages = 1;
                this.browseState.items = filtered.map(fr => ({
                    id: fr.id,
                    name: fr.name,
                    chiakiGroupId: null,
                    entryCount: WatchOrderDB.getAllEntriesForFranchise(fr.id).length,
                    orderTypes: WatchOrderDB.getAvailableOrderTypes(fr.id),
                    dataSource: 'curated',
                    verificationStatus: 'curated_baseline',
                    incompleteReason: null,
                    lastVerifiedDate: fr.lastVerifiedDate,
                    sourceUrl: ''
                }));
                this.renderStatsBar();
                this.renderBrowseList(true);
            }
        } finally {
            if (this._browseAbort === controller) {
                this._browseAbort = null;
                this.browseState.loading = false;
            }
        }
    },

    renderStatsBar() {
        const statsEl = document.getElementById('master-db-stats-bar');
        if (!statsEl) return;
        const s = this.serverStats;
        if (s) {
            const kb = Math.max(1, Math.round((s.storageBytes || 0) / 1024));
            statsEl.innerHTML = `
                <span class="px-2.5 py-1 rounded-lg bg-cyber-cyan/15 text-cyber-cyan border border-cyber-cyan/30 font-bold text-xs">${s.totalFranchises.toLocaleString()} Franchises (Unlimited)</span>
                <span class="px-2.5 py-1 rounded-lg bg-brand-500/15 text-brand-300 border border-brand-500/30 font-bold text-xs">${s.totalEntries.toLocaleString()} Entries</span>
                <span class="px-2.5 py-1 rounded-lg bg-emerald-500/15 text-emerald-300 border border-emerald-500/30 font-semibold text-xs">${s.verifiedChiaki || 0} Chiaki Verified</span>
                <span class="px-2.5 py-1 rounded-lg bg-slate-800 text-slate-300 border border-slate-700 text-xs">${(s.entriesWithMalId || 0).toLocaleString()} MAL IDs · ${kb} KB</span>
                ${s.incompleteCount ? `<span class="px-2.5 py-1 rounded-lg bg-amber-500/15 text-amber-300 border border-amber-500/30 text-xs">${s.incompleteCount} Incomplete</span>` : ''}
            `;
        } else if (window.WatchOrderDB) {
            const ls = WatchOrderDB.getStats();
            statsEl.innerHTML = `
                <span class="px-2.5 py-1 rounded-lg bg-cyber-cyan/15 text-cyber-cyan border border-cyber-cyan/30 font-bold text-xs">${ls.franchises} Local Fallback Franchises</span>
                <span class="px-2.5 py-1 rounded-lg bg-brand-500/15 text-brand-300 border border-brand-500/30 font-bold text-xs">${ls.entries} Entries</span>
            `;
        }
    },

    renderBrowseList(isOffline = false) {
        const listEl = document.getElementById('master-db-franchise-list');
        const pagerEl = document.getElementById('master-browse-pagination');
        if (!listEl) return;

        const activeIds = new Set(
            window.app && window.FranchiseModule
                ? FranchiseModule.getActiveMasterFranchises(app.entries, app.watchOrderPrefs).map(x => x.id)
                : []
        );

        if (this.browseState.items.length === 0) {
            listEl.innerHTML = `<div class="p-8 text-center text-xs text-slate-400">No franchises match your search filter.</div>`;
        } else {
            listEl.innerHTML = (isOffline ? `<div class="p-2.5 mb-2 rounded-xl bg-amber-500/10 border border-amber-500/30 text-[11px] text-amber-300">Showing offline baseline cache (server Master DB unreachable).</div>` : '')
                + this.browseState.items.map(fr => {
                    const isActive = activeIds.has(fr.id);
                    const badge = fr.verificationStatus === 'verified_chiaki'
                        ? { lbl: 'Chiaki Verified', cls: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30' }
                        : fr.verificationStatus === 'incomplete'
                            ? { lbl: 'Incomplete', cls: 'bg-amber-500/15 text-amber-300 border-amber-500/30' }
                            : fr.verificationStatus === 'manual_import'
                                ? { lbl: 'Imported', cls: 'bg-indigo-500/15 text-indigo-300 border-indigo-500/30' }
                                : { lbl: 'Curated', cls: 'bg-cyan-500/15 text-cyber-cyan border-cyan-500/30' };
                    const safeSrc = this.safeUrl(fr.sourceUrl);
                    return `
                        <div class="bg-slate-950/85 border ${isActive ? 'border-emerald-500/35' : 'border-slate-800'} rounded-xl p-3 flex items-center justify-between gap-3">
                            <div class="min-w-0 flex-1">
                                <div class="flex flex-wrap items-center gap-1.5">
                                    <span class="text-xs font-bold text-white break-words">${this.esc(fr.name)}</span>
                                    <span class="px-1.5 py-0.5 rounded text-[9px] font-bold border ${badge.cls}">${badge.lbl}</span>
                                    ${fr.chiakiGroupId ? `<span class="px-1.5 py-0.5 rounded text-[9px] bg-slate-900 text-slate-300 border border-slate-700">#${this.esc(fr.chiakiGroupId)}</span>` : ''}
                                    <span class="px-1.5 py-0.5 rounded text-[9px] font-semibold border ${isActive ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30' : 'bg-slate-900 text-slate-400 border-slate-800'}">${isActive ? 'Synced' : 'Hidden'}</span>
                                </div>
                                <p class="text-[10px] text-slate-400 mt-0.5 truncate">
                                    ${fr.entryCount} entries · Orders: ${this.esc((fr.orderTypes || []).join(', '))}
                                    ${safeSrc ? ` · <a href="${this.esc(safeSrc)}" target="_blank" rel="noopener noreferrer" class="text-cyber-cyan hover:underline">Source</a>` : ''}
                                </p>
                            </div>
                            <div class="flex items-center gap-1.5 shrink-0">
                                <button type="button" onclick="ImporterUI.previewFranchise('${this.esc(fr.id)}')" class="px-2.5 py-1 rounded-lg text-[10px] font-bold bg-cyber-cyan/15 hover:bg-cyber-cyan/25 text-cyber-cyan border border-cyber-cyan/30">Open</button>
                                ${this.authStatus.authenticated ? `<button type="button" onclick="ImporterUI.deleteFranchise('${this.esc(fr.id)}')" class="px-2 py-1 rounded-lg text-[10px] font-bold bg-rose-500/15 hover:bg-rose-500/25 text-rose-300 border border-rose-500/30" title="Delete from Master DB"><i class="fa-solid fa-trash"></i></button>` : ''}
                            </div>
                        </div>
                    `;
                }).join('');
        }

        if (pagerEl) {
            const p = this.browseState.page;
            const tp = this.browseState.totalPages;
            pagerEl.innerHTML = `
                <span class="text-[11px] text-slate-400">Page ${p} of ${tp} (${this.browseState.total.toLocaleString()} total)</span>
                <div class="flex items-center gap-1.5">
                    <button type="button" ${p <= 1 ? 'disabled' : ''} onclick="ImporterUI.fetchBrowsePage(${p - 1})" class="px-2.5 py-1 rounded-lg text-[11px] font-semibold bg-slate-900 border border-slate-800 text-slate-200 disabled:opacity-40">Prev</button>
                    <button type="button" ${p >= tp ? 'disabled' : ''} onclick="ImporterUI.fetchBrowsePage(${p + 1})" class="px-2.5 py-1 rounded-lg text-[11px] font-semibold bg-slate-900 border border-slate-800 text-slate-200 disabled:opacity-40">Next</button>
                </div>
            `;
        }
    },

    async previewFranchise(id) {
        if (!window.WatchOrderDB || !window.app) return;
        const fr = await WatchOrderDB.fetchFranchiseDetail(id);
        if (!fr && !WatchOrderDB.getFranchiseById(id)) {
            this.toast('Could not load franchise detail.', 'error');
            return;
        }
        app.closeModal('master-db-modal');
        app.setCategory('franchise');
        app.openFranchiseDetail(id);
    },

    // =====================================================
    // ADMIN AUTHENTICATION (In-memory Bearer session)
    // =====================================================
    async checkAuthStatus() {
        if (!this.isBackendConfigured()) {
            this.authStatus = { configured: false, mode: 'backend_unavailable', authenticated: false, expiresAt: null };
            this.authError = this.BACKEND_UNAVAILABLE_MSG;
            if (this.activeTab === 'admin') this.renderAdminPanel();
            return;
        }
        try {
            const res = await this.fetchWithTimeout(this.apiUrl('/api/admin/auth/status'), {
                headers: this.authHeaders(),
                cache: 'no-store'
            }, 8000);
            const ct = res.headers.get('content-type') || '';
            if (res.ok && ct.includes('application/json')) {
                this.authStatus = await res.json();
                if (!this.authStatus.authenticated && this.adminToken) {
                    this.adminToken = null;
                }
            } else {
                this.authStatus = { configured: false, mode: 'backend_unavailable', authenticated: false, expiresAt: null };
                this.authError = this.BACKEND_UNAVAILABLE_MSG;
            }
        } catch {
            this.authStatus = { configured: false, mode: 'backend_unavailable', authenticated: false, expiresAt: null };
            this.authError = this.BACKEND_UNAVAILABLE_MSG;
        }
        if (this.activeTab === 'admin') this.renderAdminPanel();
    },

    async submitBootstrap(e) {
        if (e && typeof e.preventDefault === 'function') e.preventDefault();
        return this.runGuarded('auth-bootstrap', async () => {
            const pwInput = document.getElementById('admin-bootstrap-pw');
            const submitBtn = document.getElementById('admin-bootstrap-submit');
            const errEl = document.getElementById('admin-auth-error');
            const password = pwInput ? pwInput.value : '';

            const showErr = (msg) => {
                this.authError = msg;
                if (errEl) {
                    errEl.textContent = msg;
                    errEl.classList.remove('hidden');
                }
                this.toast(this.esc(msg), 'error');
            };

            if (password.length < 8) {
                showErr('Admin password must be at least 8 characters long.');
                if (pwInput) pwInput.focus();
                return;
            }

            this.authError = '';
            if (errEl) errEl.classList.add('hidden');
            const origLabel = submitBtn ? submitBtn.textContent : '';
            if (submitBtn) {
                submitBtn.disabled = true;
                submitBtn.textContent = 'Saving...';
            }
            try {
                const res = await this.fetchWithTimeout(this.apiUrl('/api/admin/auth/bootstrap'), {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ password })
                });
                const ct = res.headers.get('content-type') || '';
                const data = ct.includes('application/json') ? await res.json().catch(() => ({})) : {};
                if (!res.ok) {
                    const fallback = ct.includes('application/json')
                        ? `Setup failed (HTTP ${res.status}).`
                        : this.BACKEND_UNAVAILABLE_MSG;
                    throw new Error(data.error || fallback);
                }
                if (!data.token) {
                    throw new Error(this.BACKEND_UNAVAILABLE_MSG);
                }
                this.adminToken = data.token;
                this.authStatus = { configured: true, mode: 'claimed', authenticated: true, expiresAt: data.expiresAt || null };
                this.authError = '';
                if (pwInput) pwInput.value = '';
                this.toast('Admin password configured & signed in!', 'success');
                await this.fetchAdminDashboard();
            } catch (err) {
                const msg = err && err.message ? err.message : 'Could not set admin password.';
                showErr(msg);
                // Refresh auth status in case the server mode changed (e.g. ADMIN_PASSCODE is active)
                await this.checkAuthStatus();
            } finally {
                if (submitBtn) {
                    submitBtn.disabled = false;
                    submitBtn.textContent = origLabel || 'Set Admin Password & Unlock';
                }
            }
        });
    },

    async submitLogin(e) {
        if (e && typeof e.preventDefault === 'function') e.preventDefault();
        return this.runGuarded('auth-login', async () => {
            const pwInput = document.getElementById('admin-login-pw');
            const submitBtn = document.getElementById('admin-login-submit');
            const errEl = document.getElementById('admin-auth-error');
            const password = pwInput ? pwInput.value : '';

            const showErr = (msg) => {
                this.authError = msg;
                if (errEl) {
                    errEl.textContent = msg;
                    errEl.classList.remove('hidden');
                }
                this.toast(this.esc(msg), 'error');
            };

            if (!password) {
                showErr('Please enter your admin password.');
                if (pwInput) pwInput.focus();
                return;
            }

            this.authError = '';
            if (errEl) errEl.classList.add('hidden');
            const origLabel = submitBtn ? submitBtn.textContent : '';
            if (submitBtn) {
                submitBtn.disabled = true;
                submitBtn.textContent = 'Checking...';
            }
            try {
                const res = await this.fetchWithTimeout(this.apiUrl('/api/admin/auth/login'), {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ password })
                });
                const ct = res.headers.get('content-type') || '';
                const data = ct.includes('application/json') ? await res.json().catch(() => ({})) : {};
                if (!res.ok) {
                    const fallback = ct.includes('application/json')
                        ? `Sign-in failed (HTTP ${res.status}).`
                        : this.BACKEND_UNAVAILABLE_MSG;
                    throw new Error(data.error || fallback);
                }
                if (!data.token) {
                    throw new Error(this.BACKEND_UNAVAILABLE_MSG);
                }
                this.adminToken = data.token;
                this.authStatus.authenticated = true;
                this.authStatus.expiresAt = data.expiresAt || null;
                this.authError = '';
                if (pwInput) pwInput.value = '';
                this.toast('Signed in as Admin', 'success');
                await this.fetchAdminDashboard();
            } catch (err) {
                showErr(err && err.message ? err.message : 'Invalid password.');
            } finally {
                if (submitBtn) {
                    submitBtn.disabled = false;
                    submitBtn.textContent = origLabel || 'Unlock Admin Import Manager';
                }
            }
        });
    },

    async logout() {
        return this.runGuarded('auth-logout', async () => {
            this.stopPolling();
            try {
                if (this.isBackendConfigured()) {
                    await this.fetchWithTimeout(this.apiUrl('/api/admin/auth/logout'), {
                        method: 'POST',
                        headers: this.authHeaders()
                    }, 8000);
                }
            } catch {
                // ignore
            }
            this.adminToken = null;
            this.dashboard = null;
            this.authStatus.authenticated = false;
            this.authStatus.expiresAt = null;
            this.authError = '';
            await this.checkAuthStatus();
            this.toast('Signed out of Admin Importer', 'info');
        });
    },

    // =====================================================
    // ADMIN IMPORT MANAGER DASHBOARD
    // =====================================================
    async fetchAdminDashboard() {
        if (!this.authStatus.authenticated || !this.isBackendConfigured()) return;
        try {
            const res = await this.fetchWithTimeout(this.apiUrl('/api/admin/import/status'), {
                headers: this.authHeaders(),
                cache: 'no-store'
            }, 10000);
            if (res.status === 401) {
                this.adminToken = null;
                this.authStatus.authenticated = false;
                this.authStatus.expiresAt = null;
                this.authError = 'Admin session expired. Please sign in again.';
                this.stopPolling();
                this.renderAdminPanel();
                return;
            }
            if (!res.ok) throw new Error('Failed to load import status.');
            this.dashboard = await res.json();
            if (this.dashboard?.dbStats) {
                this.serverStats = this.dashboard.dbStats;
                if (window.WatchOrderDB) WatchOrderDB.serverStats = this.serverStats;
                this.renderStatsBar();
            }
            this.renderAdminPanel();
            this.syncPolling();
        } catch (err) {
            this.stopPolling();
            this.toast(this.esc(err.message || this.BACKEND_UNAVAILABLE_MSG), 'error');
        }
    },

    syncPolling() {
        const active = this.activeTab === 'admin' && this.authStatus.authenticated
            && (this.dashboard?.status === 'running' || this.dashboard?.status === 'discovering');
        if (active && !this.pollTimer) {
            this.pollTimer = setInterval(() => this.fetchAdminDashboard(), 2500);
        } else if (!active && this.pollTimer) {
            this.stopPolling();
        }
    },

    stopPolling() {
        if (this.pollTimer) {
            clearInterval(this.pollTimer);
            this.pollTimer = null;
        }
    },

    async adminPost(path, body = {}, timeoutMs = 20000) {
        if (!this.isBackendConfigured()) {
            throw new Error(this.BACKEND_UNAVAILABLE_MSG);
        }
        const res = await this.fetchWithTimeout(this.apiUrl(path), {
            method: 'POST',
            headers: this.authHeaders({ 'Content-Type': 'application/json' }),
            body: JSON.stringify(body)
        }, timeoutMs);
        const data = await res.json().catch(() => ({}));
        if (res.status === 401) {
            this.adminToken = null;
            this.authStatus.authenticated = false;
            this.renderAdminPanel();
            throw new Error('Admin session expired. Please sign in again.');
        }
        if (!res.ok) throw new Error(data.error || 'Action failed.');
        if (data.dashboard) {
            this.dashboard = data.dashboard;
            if (data.dashboard.dbStats) {
                this.serverStats = data.dashboard.dbStats;
                if (window.WatchOrderDB) WatchOrderDB.serverStats = this.serverStats;
                this.renderStatsBar();
            }
            this.renderAdminPanel();
            this.syncPolling();
        }
        return data;
    },

    async saveImporterConfig() {
        const delayEl = document.getElementById('imp-delay-ms');
        const batchEl = document.getElementById('imp-batch-size');
        const updEl = document.getElementById('imp-update-existing');
        const popEl = document.getElementById('imp-cat-popular');
        const largeEl = document.getElementById('imp-cat-large');
        const categories = [];
        if (popEl?.checked) categories.push('popular');
        if (largeEl?.checked) categories.push('large');
        try {
            await this.adminPost('/api/admin/import/config', {
                delayMs: Number(delayEl?.value) || 1000,
                batchSize: Number(batchEl?.value) || 25,
                updateExisting: Boolean(updEl?.checked),
                categories: categories.length ? categories : ['popular', 'large']
            });
        } catch (err) {
            this.toast(this.esc(err.message), 'error');
        }
    },

    async discoverCategories() {
        return this.runGuarded('discover', async () => {
            try {
                await this.saveImporterConfig();
                this.toast('Discovering all Chiaki franchise pages...', 'info');
                if (this.dashboard) {
                    this.dashboard.status = 'discovering';
                    this.renderAdminPanel();
                    this.syncPolling();
                }
                const data = await this.adminPost('/api/admin/import/discover', { bypassCache: false }, 60000);
                this.toast(`Discovered ${data.summary?.discovered || 0} unique franchises across ${data.summary?.pagesScanned || 0} pages!`, 'success');
            } catch (err) {
                this.toast(this.esc(err.message), 'error');
                this.fetchAdminDashboard();
            }
        });
    },

    async startImportAll() {
        return this.runGuarded('start-import', async () => {
            try {
                await this.saveImporterConfig();
                const upd = Boolean(document.getElementById('imp-update-existing')?.checked);
                await this.adminPost('/api/admin/import/start', { autoDiscoverIfEmpty: true, updateExisting: upd });
                this.toast('Bulk Chiaki import started in background.', 'success');
            } catch (err) {
                this.toast(this.esc(err.message), 'error');
            }
        });
    },

    async pauseImport() {
        return this.runGuarded('pause-import', async () => {
            try {
                await this.adminPost('/api/admin/import/pause');
                this.toast('Pause requested — finishing current franchise safely.', 'info');
            } catch (err) {
                this.toast(this.esc(err.message), 'error');
            }
        });
    },

    async resumeImport() {
        return this.runGuarded('resume-import', async () => {
            try {
                await this.adminPost('/api/admin/import/resume');
                this.toast('Resumed bulk import queue.', 'success');
            } catch (err) {
                this.toast(this.esc(err.message), 'error');
            }
        });
    },

    async retryFailed() {
        return this.runGuarded('retry-failed', async () => {
            try {
                await this.adminPost('/api/admin/import/retry-failed');
                this.toast('Re-queued failed franchises.', 'info');
            } catch (err) {
                this.toast(this.esc(err.message), 'error');
            }
        });
    },

    async importSelectedGroups() {
        return this.runGuarded('import-groups', async () => {
            const input = document.getElementById('imp-selected-groups');
            const raw = input ? input.value : '';
            const ids = raw.split(/[\s,;]+/).map(s => s.replace(/[^\d]/g, '')).filter(Boolean);
            if (!ids.length) {
                this.toast('Enter one or more Chiaki group IDs (comma-separated).', 'error');
                return;
            }
            try {
                await this.adminPost('/api/admin/import/start', { groupIds: ids, updateExisting: true });
                if (input) input.value = '';
                this.toast(`Queued ${ids.length} Chiaki franchise group(s).`, 'success');
            } catch (err) {
                this.toast(this.esc(err.message), 'error');
            }
        });
    },

    async importByMalId() {
        return this.runGuarded('import-mal', async () => {
            const input = document.getElementById('imp-mal-id');
            const malId = (input ? input.value : '').replace(/[^\d]/g, '');
            if (!malId) {
                this.toast('Enter a valid MyAnimeList anime ID.', 'error');
                return;
            }
            try {
                this.toast(`Looking up MAL #${malId} on Chiaki...`, 'info');
                const data = await this.adminPost('/api/admin/import/by-mal', { malId }, 30000);
                if (input) input.value = '';
                this.toast(`Imported "${this.esc(data.franchise?.name || '')}" (${data.franchise?.entries?.length || 0} entries)!`, 'success');
                if (window.app && window.WatchOrderDB) {
                    await WatchOrderDB.syncMatchedWithServer(app.entries);
                    app.render();
                }
            } catch (err) {
                this.toast(this.esc(err.message), 'error');
            }
        });
    },

    async uploadJSONFile(e) {
        const file = e.target.files?.[0];
        if (!file) return;
        const upd = Boolean(document.getElementById('imp-update-existing')?.checked ?? true);
        return this.runGuarded('upload-json', async () => {
            try {
                const text = await file.text();
                const payload = JSON.parse(text);
                const data = await this.adminPost('/api/admin/db/import-json', { payload, updateExisting: upd }, 30000);
                const s = data.summary;
                this.toast(`JSON imported: +${s.franchisesAdded} franchises, ${s.franchisesUpdated} updated, +${s.entriesAdded} entries (${s.duplicatesSkipped} duplicates skipped).`, 'success');
                await this.fetchAdminDashboard();
                if (window.app && window.WatchOrderDB) {
                    await WatchOrderDB.syncMatchedWithServer(app.entries);
                    app.render();
                }
            } catch (err) {
                this.toast(`JSON import failed: ${this.esc(err.message)}`, 'error');
            } finally {
                e.target.value = '';
            }
        });
    },

    async uploadCSVFile(e) {
        const file = e.target.files?.[0];
        if (!file) return;
        const upd = Boolean(document.getElementById('imp-update-existing')?.checked ?? true);
        return this.runGuarded('upload-csv', async () => {
            try {
                const csvText = await file.text();
                const res = await this.fetchWithTimeout(this.apiUrl(`/api/admin/db/import-csv?updateExisting=${upd}`), {
                    method: 'POST',
                    headers: this.authHeaders({ 'Content-Type': 'text/csv' }),
                    body: csvText
                }, 30000);
                const data = await res.json();
                if (!res.ok) throw new Error(data.error || 'CSV import failed.');
                const s = data.summary;
                this.toast(`CSV imported: +${s.franchisesAdded} franchises, ${s.franchisesUpdated} updated, +${s.entriesAdded} entries.`, 'success');
                await this.fetchAdminDashboard();
                if (window.app && window.WatchOrderDB) {
                    await WatchOrderDB.syncMatchedWithServer(app.entries);
                    app.render();
                }
            } catch (err) {
                this.toast(`CSV import failed: ${this.esc(err.message)}`, 'error');
            } finally {
                e.target.value = '';
            }
        });
    },

    async deleteFranchise(id) {
        return this.runGuarded(`delete-${id}`, async () => {
            try {
                const res = await this.fetchWithTimeout(this.apiUrl(`/api/admin/db/franchises/${encodeURIComponent(id)}`), {
                    method: 'DELETE',
                    headers: this.authHeaders()
                }, 12000);
                const data = await res.json();
                if (!res.ok) throw new Error(data.error || 'Delete failed.');
                this.toast('Removed franchise from Master DB (your personal library is unchanged).', 'info');
                this.fetchBrowsePage(this.browseState.page);
            } catch (err) {
                this.toast(this.esc(err.message), 'error');
            }
        });
    },

    async exportFullDatabase() {
        return this.runGuarded('export-db', async () => {
            try {
                const res = await this.fetchWithTimeout(this.apiUrl('/api/admin/db/export'), {
                    headers: this.authHeaders(),
                    cache: 'no-store'
                }, 30000);
                if (!res.ok) throw new Error('Admin sign-in required to export full database.');
                const blob = await res.blob();
                const url = URL.createObjectURL(blob);
                const a = document.createElement('a');
                a.href = url;
                a.download = `anitrack-master-watch-orders-${new Date().toISOString().slice(0, 10)}.json`;
                a.click();
                URL.revokeObjectURL(url);
                this.toast('Exported complete Master Watch Order Database JSON!', 'success');
            } catch (err) {
                this.toast(this.esc(err.message), 'error');
            }
        });
    },

    renderAdminPanel() {
        const panel = document.getElementById('master-panel-admin');
        if (!panel) return;

        if (!this.authStatus.authenticated) {
            const errBox = `<div id="admin-auth-error" class="${this.authError ? '' : 'hidden '}text-[11px] text-rose-200 bg-rose-500/15 border border-rose-500/35 rounded-xl px-3 py-2 leading-snug">${this.esc(this.authError)}</div>`;
            if (this.authStatus.mode === 'backend_unavailable') {
                const cfgHint = !this.isBackendConfigured()
                    ? `<p class="text-[11px] text-slate-400 leading-relaxed">If this site is hosted on GitHub Pages, deploy the Node.js backend (for example on Render) and set <code>DEFAULT_PRODUCTION_API_BASE_URL</code> in <code>js/api-config.js</code>.</p>`
                    : '';
                panel.innerHTML = `
                    <div class="max-w-md mx-auto my-6 bg-slate-950/90 border border-amber-500/30 rounded-2xl p-5 space-y-3">
                        <div class="flex items-center gap-2 text-amber-300 font-bold text-sm">
                            <i class="fa-solid fa-plug-circle-xmark"></i>
                            <span>Admin Backend Unavailable</span>
                        </div>
                        <p class="text-xs text-amber-100 leading-relaxed font-semibold">${this.esc(this.BACKEND_UNAVAILABLE_MSG)}</p>
                        ${cfgHint}
                        <p class="text-[11px] text-slate-500 leading-relaxed">Your Anime, Manga, and Watch Order tracking continue to work normally offline.</p>
                        <button type="button" onclick="ImporterUI.authError=''; ImporterUI.checkAuthStatus();" class="w-full py-2.5 rounded-xl text-xs font-bold bg-slate-800 hover:bg-slate-700 text-white border border-slate-700 cursor-pointer">Retry Connection</button>
                    </div>
                `;
            } else if (this.authStatus.mode === 'needs_setup') {
                panel.innerHTML = `
                    <form novalidate onsubmit="ImporterUI.submitBootstrap(event)" class="max-w-md mx-auto my-6 bg-slate-950/90 border border-cyber-cyan/30 rounded-2xl p-5 space-y-3">
                        <div class="flex items-center gap-2 text-cyber-cyan font-bold text-sm">
                            <i class="fa-solid fa-shield-halved"></i>
                            <span>First-Run Admin Setup</span>
                        </div>
                        <p class="text-xs text-slate-400 leading-relaxed">
                            No <code>ADMIN_PASSCODE</code> secret is configured yet. Create an admin password once (stored hashed on the server with scrypt) to lock the Bulk Franchise Import Manager.
                        </p>
                        <input id="admin-bootstrap-pw" type="password" autocomplete="new-password" placeholder="Choose admin password (min 8 chars)" class="w-full bg-slate-900 border border-slate-700 focus:border-cyber-cyan rounded-xl px-3 py-2.5 text-xs text-white outline-none">
                        ${errBox}
                        <button id="admin-bootstrap-submit" type="submit" class="w-full py-2.5 rounded-xl text-xs font-bold bg-gradient-to-r from-cyber-cyan to-brand-500 text-slate-950 hover:brightness-110 active:scale-95 transition-transform cursor-pointer">Set Admin Password &amp; Unlock</button>
                    </form>
                `;
            } else {
                const envHint = this.authStatus.mode === 'env'
                    ? `<div class="text-[11px] text-amber-200 bg-amber-500/10 border border-amber-500/30 rounded-xl px-3 py-2 leading-snug">Password is currently locked by the <code>ADMIN_PASSCODE</code> server environment secret. If you just removed it in Secrets, refresh or restart/republish the app to switch to First-Run Admin Setup.</div>`
                    : '';
                panel.innerHTML = `
                    <form novalidate onsubmit="ImporterUI.submitLogin(event)" class="max-w-md mx-auto my-6 bg-slate-950/90 border border-indigo-500/30 rounded-2xl p-5 space-y-3">
                        <div class="flex items-center gap-2 text-indigo-300 font-bold text-sm">
                            <i class="fa-solid fa-lock"></i>
                            <span>Admin Sign-In Required</span>
                        </div>
                        <p class="text-xs text-slate-400 leading-relaxed">
                            Bulk Chiaki importing, CSV/JSON database updates, and full exports are restricted to authenticated admins.
                        </p>
                        ${envHint}
                        <input id="admin-login-pw" type="password" autocomplete="current-password" placeholder="Enter admin password" class="w-full bg-slate-900 border border-slate-700 focus:border-indigo-400 rounded-xl px-3 py-2.5 text-xs text-white outline-none">
                        ${errBox}
                        <button id="admin-login-submit" type="submit" class="w-full py-2.5 rounded-xl text-xs font-bold bg-indigo-500 hover:bg-indigo-400 text-white active:scale-95 transition-transform cursor-pointer">Unlock Admin Import Manager</button>
                    </form>
                `;
            }
            return;
        }

        const d = this.dashboard;
        if (!d) {
            panel.innerHTML = `<div class="p-6 text-center text-xs text-slate-400"><i class="fa-solid fa-spinner fa-spin mr-2 text-cyber-cyan"></i>Loading Admin Import Dashboard...</div>`;
            return;
        }

        const st = d.stats || {};
        const statusColor = d.status === 'running' || d.status === 'discovering'
            ? 'text-cyber-cyan border-cyber-cyan/40 bg-cyber-cyan/10'
            : d.status === 'completed'
                ? 'text-emerald-300 border-emerald-500/40 bg-emerald-500/10'
                : d.status === 'paused'
                    ? 'text-amber-300 border-amber-500/40 bg-amber-500/10'
                    : d.status === 'stopped_error'
                        ? 'text-rose-300 border-rose-500/40 bg-rose-500/10'
                        : 'text-slate-300 border-slate-700 bg-slate-900';

        const lastSuccess = st.lastSuccessfulImport ? new Date(st.lastSuccessfulImport).toLocaleString() : 'Never';
        const isBusy = d.status === 'running' || d.status === 'discovering';

        panel.innerHTML = `
            <div class="space-y-3.5">
                <!-- Header status & lock -->
                <div class="flex flex-wrap items-center justify-between gap-2">
                    <div class="flex flex-wrap items-center gap-2">
                        <span class="px-2.5 py-1 rounded-lg border text-[11px] font-bold uppercase tracking-wider ${statusColor}">${this.esc(d.status.replace('_', ' '))}</span>
                        <span class="text-[11px] text-slate-400">Last import: ${this.esc(lastSuccess)}</span>
                    </div>
                    <div class="flex items-center gap-2">
                        <button type="button" onclick="ImporterUI.fetchAdminDashboard()" class="px-2.5 py-1 rounded-lg bg-slate-900 hover:bg-slate-800 border border-slate-700 text-[11px] text-slate-300"><i class="fa-solid fa-rotate"></i></button>
                        <button type="button" onclick="ImporterUI.logout()" class="px-2.5 py-1 rounded-lg bg-slate-900 hover:bg-slate-800 border border-slate-700 text-[11px] text-slate-300"><i class="fa-solid fa-right-from-bracket mr-1"></i>Lock</button>
                    </div>
                </div>

                <!-- Source Limitation Notice -->
                <div class="p-3 rounded-xl bg-amber-500/10 border border-amber-500/30 text-[11px] text-amber-200 leading-relaxed">
                    <i class="fa-solid fa-circle-info mr-1"></i>${this.esc(d.sourceNotice)}
                </div>

                <!-- Dashboard KPI Grid -->
                <div class="grid grid-cols-2 sm:grid-cols-4 gap-2">
                    <div class="bg-slate-950/90 border border-slate-800 rounded-xl p-2.5">
                        <span class="text-[10px] text-slate-400 block">Discovered Groups</span>
                        <span class="text-sm font-black text-white">${(st.totalDiscovered || 0).toLocaleString()}</span>
                    </div>
                    <div class="bg-slate-950/90 border border-slate-800 rounded-xl p-2.5">
                        <span class="text-[10px] text-slate-400 block">Imported Franchises</span>
                        <span class="text-sm font-black text-emerald-300">${(st.totalImported || 0).toLocaleString()}</span>
                    </div>
                    <div class="bg-slate-950/90 border border-slate-800 rounded-xl p-2.5">
                        <span class="text-[10px] text-slate-400 block">Anime Entries Added</span>
                        <span class="text-sm font-black text-cyber-cyan">${(st.totalEntriesImported || 0).toLocaleString()}</span>
                    </div>
                    <div class="bg-slate-950/90 border border-slate-800 rounded-xl p-2.5">
                        <span class="text-[10px] text-slate-400 block">Pending Queue</span>
                        <span class="text-sm font-black text-indigo-300">${(d.pendingCount || 0).toLocaleString()}</span>
                    </div>
                    <div class="bg-slate-950/90 border border-slate-800 rounded-xl p-2.5">
                        <span class="text-[10px] text-slate-400 block">Failed Imports</span>
                        <span class="text-sm font-black text-rose-300">${(st.totalFailed || 0).toLocaleString()}</span>
                    </div>
                    <div class="bg-slate-950/90 border border-slate-800 rounded-xl p-2.5">
                        <span class="text-[10px] text-slate-400 block">Duplicates Skipped</span>
                        <span class="text-sm font-black text-amber-300">${(st.totalDuplicatesSkipped || 0).toLocaleString()}</span>
                    </div>
                    <div class="bg-slate-950/90 border border-slate-800 rounded-xl p-2.5">
                        <span class="text-[10px] text-slate-400 block">Updated Records</span>
                        <span class="text-sm font-black text-brand-300">${(st.totalUpdated || 0).toLocaleString()}</span>
                    </div>
                    <div class="bg-slate-950/90 border border-slate-800 rounded-xl p-2.5">
                        <span class="text-[10px] text-slate-400 block">Progress</span>
                        <span class="text-sm font-black text-cyber-cyan">${d.progressPct || 0}%</span>
                    </div>
                </div>

                <!-- Progress Bar -->
                <div class="w-full bg-slate-950 rounded-full h-2.5 overflow-hidden border border-slate-800 p-0.5">
                    <div class="h-full rounded-full bg-gradient-to-r from-cyber-cyan to-indigo-500 transition-all duration-300" style="width:${d.progressPct || 0}%"></div>
                </div>

                <!-- Controls & Rate-Limit Config -->
                <div class="bg-slate-950/80 border border-slate-800 rounded-2xl p-3 space-y-3">
                    <div class="flex flex-wrap items-center gap-2">
                        <button type="button" ${isBusy ? 'disabled' : ''} onclick="ImporterUI.discoverCategories()" class="px-3 py-1.5 rounded-xl text-xs font-bold bg-slate-800 hover:bg-slate-700 text-white border border-slate-700 disabled:opacity-40">
                            <i class="fa-solid fa-magnifying-glass mr-1"></i>Discover All Pages
                        </button>
                        <button type="button" ${isBusy ? 'disabled' : ''} onclick="ImporterUI.startImportAll()" class="px-3 py-1.5 rounded-xl text-xs font-bold bg-gradient-to-r from-cyber-cyan to-brand-500 text-slate-950 hover:brightness-110 disabled:opacity-40">
                            <i class="fa-solid fa-play mr-1"></i>Import All
                        </button>
                        <button type="button" ${!isBusy ? 'disabled' : ''} onclick="ImporterUI.pauseImport()" class="px-3 py-1.5 rounded-xl text-xs font-bold bg-amber-500/20 hover:bg-amber-500/30 text-amber-300 border border-amber-500/40 disabled:opacity-40">
                            <i class="fa-solid fa-pause mr-1"></i>Pause
                        </button>
                        <button type="button" ${isBusy || !(d.pendingCount > 0) ? 'disabled' : ''} onclick="ImporterUI.resumeImport()" class="px-3 py-1.5 rounded-xl text-xs font-bold bg-emerald-500/20 hover:bg-emerald-500/30 text-emerald-300 border border-emerald-500/40 disabled:opacity-40">
                            <i class="fa-solid fa-forward mr-1"></i>Resume
                        </button>
                        <button type="button" ${!(st.totalFailed > 0) ? 'disabled' : ''} onclick="ImporterUI.retryFailed()" class="px-3 py-1.5 rounded-xl text-xs font-bold bg-rose-500/20 hover:bg-rose-500/30 text-rose-300 border border-rose-500/40 disabled:opacity-40">
                            <i class="fa-solid fa-rotate-right mr-1"></i>Retry Failed (${st.totalFailed || 0})
                        </button>
                    </div>

                    <div class="grid grid-cols-1 sm:grid-cols-3 gap-2 text-[11px] text-slate-300">
                        <label class="flex items-center justify-between gap-2 bg-slate-900 px-2.5 py-1.5 rounded-lg border border-slate-800">
                            <span>Delay (ms)</span>
                            <input id="imp-delay-ms" type="number" min="800" max="5000" step="100" value="${d.delayMs || 1000}" onchange="ImporterUI.saveImporterConfig()" class="w-16 bg-slate-950 border border-slate-700 rounded px-1.5 py-0.5 text-right text-white">
                        </label>
                        <label class="flex items-center justify-between gap-2 bg-slate-900 px-2.5 py-1.5 rounded-lg border border-slate-800">
                            <span>Batch Size</span>
                            <input id="imp-batch-size" type="number" min="1" max="100" value="${d.batchSize || 25}" onchange="ImporterUI.saveImporterConfig()" class="w-14 bg-slate-950 border border-slate-700 rounded px-1.5 py-0.5 text-right text-white">
                        </label>
                        <label class="flex items-center gap-2 bg-slate-900 px-2.5 py-1.5 rounded-lg border border-slate-800 cursor-pointer">
                            <input id="imp-update-existing" type="checkbox" ${d.updateExisting ? 'checked' : ''} onchange="ImporterUI.saveImporterConfig()" class="rounded bg-slate-950 border-slate-700 text-cyber-cyan">
                            <span>Update existing</span>
                        </label>
                    </div>

                    <div class="flex flex-wrap items-center gap-4 text-[11px] text-slate-400">
                        <span class="font-semibold text-slate-300">Chiaki categories:</span>
                        <label class="flex items-center gap-1.5 cursor-pointer">
                            <input id="imp-cat-popular" type="checkbox" ${d.categories?.includes('popular') ? 'checked' : ''} onchange="ImporterUI.saveImporterConfig()" class="rounded bg-slate-950 border-slate-700 text-cyber-cyan">
                            <span>Popular</span>
                        </label>
                        <label class="flex items-center gap-1.5 cursor-pointer">
                            <input id="imp-cat-large" type="checkbox" ${d.categories?.includes('large') ? 'checked' : ''} onchange="ImporterUI.saveImporterConfig()" class="rounded bg-slate-950 border-slate-700 text-cyber-cyan">
                            <span>Large</span>
                        </label>
                    </div>
                </div>

                <!-- Direct Batch / MAL Lookup + JSON / CSV Manual Importers -->
                <div class="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                    <div class="bg-slate-950/80 border border-slate-800 rounded-xl p-3 space-y-2">
                        <span class="text-[11px] font-bold text-slate-200 block">Import Selected Chiaki Group ID(s)</span>
                        <div class="flex gap-1.5">
                            <input id="imp-selected-groups" type="text" placeholder="e.g. 910, 4274, 7734" class="flex-1 min-w-0 bg-slate-900 border border-slate-700 rounded-lg px-2.5 py-1.5 text-xs text-white outline-none">
                            <button type="button" onclick="ImporterUI.importSelectedGroups()" class="px-3 py-1.5 rounded-lg text-xs font-bold bg-indigo-500 hover:bg-indigo-400 text-white shrink-0">Queue</button>
                        </div>
                    </div>
                    <div class="bg-slate-950/80 border border-slate-800 rounded-xl p-3 space-y-2">
                        <span class="text-[11px] font-bold text-slate-200 block">Import Any Franchise by MAL Anime ID</span>
                        <div class="flex gap-1.5">
                            <input id="imp-mal-id" type="text" placeholder="e.g. 20 (Naruto)" class="flex-1 min-w-0 bg-slate-900 border border-slate-700 rounded-lg px-2.5 py-1.5 text-xs text-white outline-none">
                            <button type="button" onclick="ImporterUI.importByMalId()" class="px-3 py-1.5 rounded-lg text-xs font-bold bg-cyber-cyan text-slate-950 shrink-0">Fetch</button>
                        </div>
                    </div>
                </div>

                <div class="flex flex-wrap items-center gap-2">
                    <label class="px-3 py-1.5 rounded-xl bg-cyber-cyan/15 hover:bg-cyber-cyan/25 text-cyber-cyan border border-cyber-cyan/30 text-xs font-bold cursor-pointer flex items-center gap-1.5">
                        <i class="fa-solid fa-file-code"></i><span>Import JSON</span>
                        <input type="file" accept=".json,application/json" onchange="ImporterUI.uploadJSONFile(event)" class="hidden">
                    </label>
                    <label class="px-3 py-1.5 rounded-xl bg-indigo-500/15 hover:bg-indigo-500/25 text-indigo-300 border border-indigo-500/30 text-xs font-bold cursor-pointer flex items-center gap-1.5">
                        <i class="fa-solid fa-file-csv"></i><span>Import CSV</span>
                        <input type="file" accept=".csv,text/csv" onchange="ImporterUI.uploadCSVFile(event)" class="hidden">
                    </label>
                    <button type="button" onclick="ImporterUI.exportFullDatabase()" class="px-3 py-1.5 rounded-xl bg-slate-900 hover:bg-slate-800 text-slate-200 border border-slate-700 text-xs font-semibold flex items-center gap-1.5">
                        <i class="fa-solid fa-download"></i><span>Export Full DB JSON</span>
                    </button>
                </div>

                ${d.failedItems?.length ? `
                    <div class="bg-rose-950/30 border border-rose-500/30 rounded-xl p-3 space-y-1.5 max-h-36 overflow-y-auto">
                        <span class="text-[11px] font-bold text-rose-300 block">Failed Imports (${d.failedItems.length})</span>
                        ${d.failedItems.slice(0, 20).map(f => `
                            <div class="text-[10px] text-rose-200/90 flex justify-between gap-2">
                                <span class="truncate">#${this.esc(f.groupId)} ${this.esc(f.name)} — ${this.esc(f.reason)}</span>
                                <span class="shrink-0 text-rose-400">x${f.attempts}</span>
                            </div>
                        `).join('')}
                    </div>
                ` : ''}

                <!-- Recent Activity Log -->
                <div class="bg-slate-950/90 border border-slate-800 rounded-xl p-3 space-y-1.5">
                    <span class="text-[11px] font-bold text-slate-300 block">Recent Import Activity</span>
                    <div class="max-h-40 overflow-y-auto space-y-1 font-mono text-[10px]">
                        ${(d.recentLogs || []).length === 0
                            ? '<div class="text-slate-500">No import activity yet. Click "Discover All Pages" or enter a MAL/Group ID above.</div>'
                            : d.recentLogs.map(l => {
                                const c = l.level === 'error' ? 'text-rose-300' : l.level === 'warn' ? 'text-amber-300' : l.level === 'success' ? 'text-emerald-300' : 'text-slate-400';
                                return `<div class="${c} break-words">[${this.esc(new Date(l.at).toLocaleTimeString())}] ${this.esc(l.message)}</div>`;
                            }).join('')}
                    </div>
                </div>
            </div>
        `;
    }
};

window.ImporterUI = ImporterUI;
