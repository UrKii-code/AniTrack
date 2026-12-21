/**
 * AniTrack - Master Database Local Storage Abstraction (js/master-db-store.js)
 *
 * Separates two independent layers:
 * 1. Published Master Database — read-only JSON shipped in the GitHub repository
 *    (./data/anitrack-master-database.json), visible to all visitors.
 * 2. Local Admin Draft Database — stored in the user's browser via IndexedDB
 *    (with automatic localStorage fallback) for adding/editing franchises locally.
 *
 * Personal user data (library, progress, favourites, prefs, themes) is NEVER stored here.
 *
 * Future Supabase / cloud readiness:
 * Keep all UI calls routed through MasterDBStore methods (loadPublishedDatabase,
 * loadLocalDraft, saveLocalDraft, importDatabasePayload, exportDatabaseJSON,
 * createLocalBackup, listBackups, restoreBackupById) so a remote adapter can be
 * plugged in later without rewriting the UI.
 */

const MasterDBStore = {
    PUBLISHED_URL: './data/anitrack-master-database.json',
    IDB_NAME: 'anitrack_master_db_store',
    IDB_VERSION: 1,
    STORES: {
        draft: 'draft',
        backups: 'backups',
        meta: 'meta'
    },
    LS_KEYS: {
        draft: 'anitrack_master_db_draft_v1',
        draftMeta: 'anitrack_master_db_draft_meta_v1',
        backups: 'anitrack_master_db_backups_v1',
        legacyUpdates: 'anitrack_master_db_updates_v1'
    },
    MAX_BACKUPS: 10,

    _dbPromise: null,
    _publishedCache: null,
    _publishedFingerprint: null,

    // Deep clone helper preserving plain data & unknown metadata fields
    clone(obj) {
        if (obj === null || typeof obj !== 'object') return obj;
        if (typeof structuredClone === 'function') {
            try { return structuredClone(obj); } catch { /* fallback */ }
        }
        return JSON.parse(JSON.stringify(obj));
    },

    // Deterministic lightweight fingerprint for comparing draft vs published DB
    computeFingerprint(db) {
        if (!db || typeof db !== 'object' || !db.franchises) return 'empty';
        const map = this._getFranchiseMap(db);
        const ids = Object.keys(map).sort();
        const parts = ids.map(id => {
            const f = map[id] || {};
            const entries = Array.isArray(f.entries) ? f.entries : [];
            const eSig = entries.map(e => `${e?.entryId || e?.key || ''}:${e?.format || ''}:${e?.category || ''}:${e?.role || ''}:${e?.episodes ?? ''}:${e?.titles?.english || e?.title || ''}`).join(',');
            const oSig = f.orders && typeof f.orders === 'object'
                ? Object.keys(f.orders).sort().map(k => `${k}=[${(Array.isArray(f.orders[k]) ? f.orders[k] : []).join('|')}]`).join(';')
                : '';
            return `${id}#${f.name || ''}#${f.description || ''}#${f.coverUrl || ''}#${f.adaptationStatus || ''}#${f.lastVerifiedDate || ''}#${eSig}#${oSig}`;
        });
        const str = `${db.schemaVersion || 3}::${ids.length}::${parts.join('||')}`;
        let h1 = 5381;
        let h2 = 52711;
        for (let i = 0; i < str.length; i++) {
            const ch = str.charCodeAt(i);
            h1 = ((h1 << 5) + h1) ^ ch;
            h2 = ((h2 << 5) + h2) ^ ch;
        }
        return `${ids.length}-${(h1 >>> 0).toString(16)}-${(h2 >>> 0).toString(16)}`;
    },

    _getFranchiseMap(db) {
        if (!db || typeof db !== 'object') return {};
        if (db.franchises && typeof db.franchises === 'object' && !Array.isArray(db.franchises)) {
            return db.franchises;
        }
        if (Array.isArray(db.franchises)) {
            const map = {};
            db.franchises.forEach(f => {
                if (f && f.id) map[String(f.id)] = f;
            });
            return map;
        }
        return {};
    },

    countRecords(db) {
        const map = this._getFranchiseMap(db);
        const list = Object.values(map);
        let entries = 0;
        for (let i = 0; i < list.length; i++) {
            entries += Array.isArray(list[i]?.entries) ? list[i].entries.length : 0;
        }
        return { franchises: list.length, entries };
    },

    // =====================================================
    // INDEXEDDB WITH AUTOMATIC LOCALSTORAGE FALLBACK
    // =====================================================
    _openIDB() {
        if (this._dbPromise) return this._dbPromise;
        if (typeof indexedDB === 'undefined') {
            this._dbPromise = Promise.resolve(null);
            return this._dbPromise;
        }
        this._dbPromise = new Promise((resolve) => {
            try {
                const req = indexedDB.open(this.IDB_NAME, this.IDB_VERSION);
                req.onupgradeneeded = (ev) => {
                    const db = ev.target.result;
                    if (!db.objectStoreNames.contains(this.STORES.draft)) {
                        db.createObjectStore(this.STORES.draft);
                    }
                    if (!db.objectStoreNames.contains(this.STORES.backups)) {
                        db.createObjectStore(this.STORES.backups, { keyPath: 'id' });
                    }
                    if (!db.objectStoreNames.contains(this.STORES.meta)) {
                        db.createObjectStore(this.STORES.meta);
                    }
                };
                req.onsuccess = () => resolve(req.result);
                req.onerror = () => resolve(null);
                req.onblocked = () => resolve(null);
            } catch {
                resolve(null);
            }
        });
        return this._dbPromise;
    },

    _idbGet(storeName, key) {
        return this._openIDB().then(db => {
            if (!db) return { ok: false, value: null };
            return new Promise((resolve) => {
                try {
                    const tx = db.transaction(storeName, 'readonly');
                    const store = tx.objectStore(storeName);
                    const req = store.get(key);
                    req.onsuccess = () => resolve({ ok: true, value: req.result ?? null });
                    req.onerror = () => resolve({ ok: false, value: null });
                } catch {
                    resolve({ ok: false, value: null });
                }
            });
        });
    },

    _idbPut(storeName, value, key) {
        return this._openIDB().then(db => {
            if (!db) return false;
            return new Promise((resolve) => {
                try {
                    const tx = db.transaction(storeName, 'readwrite');
                    const store = tx.objectStore(storeName);
                    const req = key !== undefined ? store.put(value, key) : store.put(value);
                    req.onsuccess = () => resolve(true);
                    req.onerror = () => resolve(false);
                } catch {
                    resolve(false);
                }
            });
        });
    },

    _idbDelete(storeName, key) {
        return this._openIDB().then(db => {
            if (!db) return false;
            return new Promise((resolve) => {
                try {
                    const tx = db.transaction(storeName, 'readwrite');
                    const req = tx.objectStore(storeName).delete(key);
                    req.onsuccess = () => resolve(true);
                    req.onerror = () => resolve(false);
                } catch {
                    resolve(false);
                }
            });
        });
    },

    _idbGetAll(storeName) {
        return this._openIDB().then(db => {
            if (!db) return { ok: false, value: [] };
            return new Promise((resolve) => {
                try {
                    const tx = db.transaction(storeName, 'readonly');
                    const req = tx.objectStore(storeName).getAll();
                    req.onsuccess = () => resolve({ ok: true, value: Array.isArray(req.result) ? req.result : [] });
                    req.onerror = () => resolve({ ok: false, value: [] });
                } catch {
                    resolve({ ok: false, value: [] });
                }
            });
        });
    },

    _safeLocalStorageGet(key) {
        try {
            if (typeof localStorage === 'undefined') return null;
            const raw = localStorage.getItem(key);
            return raw ? JSON.parse(raw) : null;
        } catch {
            return null;
        }
    },

    _safeLocalStorageSet(key, val) {
        try {
            if (typeof localStorage === 'undefined') return false;
            localStorage.setItem(key, JSON.stringify(val));
            return true;
        } catch {
            return false;
        }
    },

    _safeLocalStorageRemove(key) {
        try {
            if (typeof localStorage === 'undefined') return;
            localStorage.removeItem(key);
        } catch { /* ignore */ }
    },

    // =====================================================
    // PUBLISHED MASTER DATABASE (read-only from GitHub repo)
    // =====================================================
    async loadPublishedDatabase(force = false) {
        if (!force && this._publishedCache) {
            return {
                ok: true,
                data: this.clone(this._publishedCache),
                fingerprint: this._publishedFingerprint,
                source: 'published_cache'
            };
        }
        if (typeof fetch !== 'function') {
            return { ok: false, error: 'Fetch unavailable in this environment.', data: null };
        }
        try {
            const url = `${this.PUBLISHED_URL}${force ? `?t=${Date.now()}` : ''}`;
            const res = await fetch(url, { cache: force ? 'no-cache' : 'default' });
            if (!res.ok) {
                return { ok: false, error: `HTTP ${res.status} while loading published master database.`, data: null };
            }
            const raw = await res.json();
            const validation = this.validateDatabasePayload(raw, { allowEmpty: false });
            if (!validation.valid) {
                return { ok: false, error: validation.errors.join(' '), data: null };
            }
            this._publishedCache = validation.normalized;
            this._publishedFingerprint = this.computeFingerprint(validation.normalized);
            return {
                ok: true,
                data: this.clone(validation.normalized),
                fingerprint: this._publishedFingerprint,
                source: 'published_repo'
            };
        } catch (err) {
            return { ok: false, error: err?.message || 'Unable to load published master database.', data: null };
        }
    },

    getPublishedFingerprint() {
        return this._publishedFingerprint;
    },

    // =====================================================
    // LOCAL ADMIN DRAFT DATABASE (IndexedDB + localStorage)
    // =====================================================
    async loadLocalDraft() {
        // 1. Primary: IndexedDB
        const idbRes = await this._idbGet(this.STORES.draft, 'current');
        if (idbRes.ok && idbRes.value && idbRes.value.data) {
            const metaRes = await this._idbGet(this.STORES.meta, 'draftMeta');
            return {
                exists: true,
                data: idbRes.value.data,
                meta: metaRes.value || { savedAt: idbRes.value.savedAt || null, storage: 'indexeddb' },
                storage: 'indexeddb'
            };
        }

        // 2. Fallback: localStorage draft key
        const lsDraft = this._safeLocalStorageGet(this.LS_KEYS.draft);
        if (lsDraft && lsDraft.franchises) {
            const lsMeta = this._safeLocalStorageGet(this.LS_KEYS.draftMeta) || {};
            return {
                exists: true,
                data: lsDraft,
                meta: { ...lsMeta, storage: 'localStorage' },
                storage: 'localStorage'
            };
        }

        // 3. Non-destructive check for legacy patch bundle (never deletes it!)
        const legacy = this._safeLocalStorageGet(this.LS_KEYS.legacyUpdates);
        if (legacy && Array.isArray(legacy.franchises) && legacy.franchises.length > 0) {
            return {
                exists: false,
                legacyPatch: legacy,
                data: null,
                meta: null,
                storage: 'none'
            };
        }

        return { exists: false, data: null, meta: null, storage: 'none' };
    },

    async saveLocalDraft(dbPayload, extraMeta = {}) {
        const validation = this.validateDatabasePayload(dbPayload, { allowEmpty: true });
        if (!validation.valid) {
            return { ok: false, error: validation.errors.join(' ') };
        }
        const savedAt = new Date().toISOString();
        const data = validation.normalized;
        data.lastUpdatedAt = savedAt;
        const counts = this.countRecords(data);
        const fingerprint = this.computeFingerprint(data);
        const meta = {
            savedAt,
            franchiseCount: counts.franchises,
            entryCount: counts.entries,
            fingerprint,
            unpublished: extraMeta.unpublished !== undefined
                ? !!extraMeta.unpublished
                : (this._publishedFingerprint ? fingerprint !== this._publishedFingerprint : true),
            note: extraMeta.note || ''
        };

        let storage = 'indexeddb';
        const idbOk = await this._idbPut(this.STORES.draft, { data, savedAt }, 'current');
        if (idbOk) {
            await this._idbPut(this.STORES.meta, { ...meta, storage: 'indexeddb' }, 'draftMeta');
            // Clear stale localStorage draft mirror only if IndexedDB succeeded cleanly
            this._safeLocalStorageRemove(this.LS_KEYS.draft);
            this._safeLocalStorageSet(this.LS_KEYS.draftMeta, { ...meta, storage: 'indexeddb' });
        } else {
            storage = 'localStorage';
            const lsOk = this._safeLocalStorageSet(this.LS_KEYS.draft, data);
            if (!lsOk) {
                return { ok: false, error: 'Browser storage quota exceeded. Export a JSON backup first.' };
            }
            this._safeLocalStorageSet(this.LS_KEYS.draftMeta, { ...meta, storage: 'localStorage' });
        }

        return { ok: true, data, meta: { ...meta, storage }, storage };
    },

    async discardLocalDraft() {
        await this._idbDelete(this.STORES.draft, 'current');
        await this._idbDelete(this.STORES.meta, 'draftMeta');
        this._safeLocalStorageRemove(this.LS_KEYS.draft);
        this._safeLocalStorageRemove(this.LS_KEYS.draftMeta);
        return { ok: true };
    },

    // =====================================================
    // LOCAL BACKUPS (before destructive imports / resets)
    // =====================================================
    async createLocalBackup(dbPayload, reason = 'Manual backup') {
        if (!dbPayload || typeof dbPayload !== 'object') return { ok: false, error: 'No database to back up.' };
        const counts = this.countRecords(dbPayload);
        const backup = {
            id: `bk-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
            createdAt: new Date().toISOString(),
            reason: String(reason || 'Local backup').slice(0, 120),
            franchiseCount: counts.franchises,
            entryCount: counts.entries,
            data: this.clone(dbPayload)
        };

        const idbOk = await this._idbPut(this.STORES.backups, backup);
        if (idbOk) {
            // Prune oldest backups beyond MAX_BACKUPS
            const all = await this._idbGetAll(this.STORES.backups);
            if (all.ok && all.value.length > this.MAX_BACKUPS) {
                const sorted = all.value.sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
                for (let i = this.MAX_BACKUPS; i < sorted.length; i++) {
                    await this._idbDelete(this.STORES.backups, sorted[i].id);
                }
            }
            return { ok: true, backup: { id: backup.id, createdAt: backup.createdAt, reason: backup.reason, franchiseCount: backup.franchiseCount, entryCount: backup.entryCount } };
        }

        // Fallback to localStorage (keep up to 3 snapshots to conserve quota)
        const existing = this._safeLocalStorageGet(this.LS_KEYS.backups);
        const list = Array.isArray(existing) ? existing : [];
        list.unshift(backup);
        const trimmed = list.slice(0, 3);
        const saved = this._safeLocalStorageSet(this.LS_KEYS.backups, trimmed);
        if (!saved) {
            return { ok: false, error: 'Could not save backup (browser storage full).' };
        }
        return { ok: true, backup: { id: backup.id, createdAt: backup.createdAt, reason: backup.reason, franchiseCount: backup.franchiseCount, entryCount: backup.entryCount } };
    },

    async listBackups() {
        const idbRes = await this._idbGetAll(this.STORES.backups);
        const lsList = this._safeLocalStorageGet(this.LS_KEYS.backups);
        const combined = [
            ...(idbRes.ok ? idbRes.value : []),
            ...(Array.isArray(lsList) ? lsList : [])
        ];
        const byId = new Map();
        combined.forEach(b => {
            if (b && b.id && b.data) byId.set(b.id, b);
        });
        return Array.from(byId.values())
            .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))
            .map(b => ({
                id: b.id,
                createdAt: b.createdAt,
                reason: b.reason || 'Local backup',
                franchiseCount: b.franchiseCount ?? this.countRecords(b.data).franchises,
                entryCount: b.entryCount ?? this.countRecords(b.data).entries
            }));
    },

    async getBackupById(backupId) {
        if (!backupId) return null;
        const idbRes = await this._idbGet(this.STORES.backups, backupId);
        if (idbRes.ok && idbRes.value && idbRes.value.data) return idbRes.value;
        const lsList = this._safeLocalStorageGet(this.LS_KEYS.backups);
        if (Array.isArray(lsList)) {
            return lsList.find(b => b && b.id === backupId && b.data) || null;
        }
        return null;
    },

    async restoreLatestBackup() {
        const list = await this.listBackups();
        if (!list.length) return { ok: false, error: 'No local backups found yet.' };
        return this.restoreBackupById(list[0].id);
    },

    async restoreBackupById(backupId) {
        const rec = await this.getBackupById(backupId);
        if (!rec) return { ok: false, error: 'Selected local backup could not be found.' };
        const saveRes = await this.saveLocalDraft(rec.data, { note: `Restored backup (${rec.reason})` });
        if (!saveRes.ok) return saveRes;
        return { ok: true, backup: rec, data: saveRes.data, meta: saveRes.meta };
    },

    // =====================================================
    // VALIDATION, NORMALIZATION & EXPORT (preserves unknown fields!)
    // =====================================================
    normalizeEntry(raw, franchiseId, idx = 0) {
        const e = (raw && typeof raw === 'object') ? this.clone(raw) : {};
        const key = String(e.key || (e.entryId ? String(e.entryId).replace(`${franchiseId}::`, '') : `entry-${idx + 1}`)).trim();
        const entryId = String(e.entryId || `${franchiseId}::${key}`).trim();
        const eng = e.titles?.english ?? e.title ?? e.titleEnglish ?? 'Untitled';
        const rom = e.titles?.romanji ?? e.romaji ?? e.titleRomanji ?? eng;
        const jp = e.titles?.japanese ?? e.japanese ?? e.titleJapanese ?? '';
        const alts = Array.isArray(e.titles?.alternatives)
            ? [...e.titles.alternatives]
            : (Array.isArray(e.aliases) ? [...e.aliases] : []);

        const format = String(e.format || 'TV Series').trim();
        const inferredCategory = e.category
            ? (String(e.category).toLowerCase() === 'manga' ? 'manga' : 'anime')
            : (/manga|light novel|novel|manhwa|manhua|webtoon|one-shot/i.test(format) ? 'manga' : 'anime');

        const result = {
            ...e, // Preserve any unknown/future fields verbatim!
            entryId,
            franchiseId,
            key,
            category: inferredCategory,
            titles: {
                ...(e.titles && typeof e.titles === 'object' ? e.titles : {}),
                english: String(eng || 'Untitled').trim(),
                romanji: String(rom || eng || 'Untitled').trim(),
                japanese: String(jp || '').trim(),
                alternatives: [...new Set(alts.map(x => String(x || '').trim()).filter(Boolean))]
            },
            externalIds: {
                ...(e.externalIds && typeof e.externalIds === 'object' ? e.externalIds : {}),
                mal: (e.externalIds?.mal ?? e.mal) ? String(e.externalIds?.mal ?? e.mal) : null,
                anilist: (e.externalIds?.anilist ?? e.anilist) ? String(e.externalIds?.anilist ?? e.anilist) : null,
                kitsu: (e.externalIds?.kitsu ?? e.kitsu) ? String(e.externalIds?.kitsu ?? e.kitsu) : null
            },
            year: e.year !== undefined && e.year !== null && e.year !== '' ? Number(e.year) : null,
            releaseDate: String(e.releaseDate || (e.year ? String(e.year) : '')),
            format,
            episodes: e.episodes !== undefined && e.episodes !== null && e.episodes !== '' ? Number(e.episodes) : null,
            chapters: e.chapters !== undefined && e.chapters !== null && e.chapters !== '' ? Number(e.chapters) : null,
            durationMinutes: e.durationMinutes !== undefined && e.durationMinutes !== null && e.durationMinutes !== '' ? Number(e.durationMinutes) : null,
            role: ['essential', 'optional', 'recap', 'side_story'].includes(e.role) ? e.role : 'essential',
            relation: String(e.relation || ''),
            note: String(e.note || ''),
            watchOrderPosition: Number(e.watchOrderPosition) || (idx + 1),
            coverUrl: String(e.coverUrl || ''),
            sourceUrl: String(e.sourceUrl || ''),
            dataSource: String(e.dataSource || 'manual')
        };
        return result;
    },

    normalizeFranchise(raw) {
        const f = (raw && typeof raw === 'object') ? this.clone(raw) : {};
        const id = String(f.id || '').trim();
        const name = String(f.name || '').trim();
        const rawEntries = Array.isArray(f.entries) ? f.entries : [];
        const entries = rawEntries.map((e, i) => this.normalizeEntry(e, id, i));
        const keyToId = {};
        const validIds = new Set();
        entries.forEach(e => {
            validIds.add(e.entryId);
            if (e.key) keyToId[e.key] = e.entryId;
            keyToId[e.entryId] = e.entryId;
        });

        const orders = {};
        const rawOrders = (f.orders && typeof f.orders === 'object' && !Array.isArray(f.orders)) ? f.orders : {};
        Object.keys(rawOrders).forEach(orderKey => {
            if (!Array.isArray(rawOrders[orderKey])) return;
            const resolved = [];
            const seen = new Set();
            rawOrders[orderKey].forEach(ref => {
                const rid = keyToId[String(ref)] || (validIds.has(`${id}::${ref}`) ? `${id}::${ref}` : null);
                if (rid && !seen.has(rid)) {
                    seen.add(rid);
                    resolved.push(rid);
                }
            });
            if (resolved.length > 0) orders[orderKey] = resolved;
        });

        return {
            ...f, // Preserve any unknown/future fields verbatim!
            id,
            name,
            alternativeNames: Array.isArray(f.alternativeNames) ? [...f.alternativeNames] : [],
            description: String(f.description || ''),
            chiakiGroupId: f.chiakiGroupId ?? null,
            chiakiCategories: Array.isArray(f.chiakiCategories) ? [...f.chiakiCategories] : [],
            adaptationStatus: String(f.adaptationStatus || 'unknown'),
            adaptationNotes: String(f.adaptationNotes || ''),
            accent: String(f.accent || '#06b6d4'),
            secondary: String(f.secondary || '#6366f1'),
            coverUrl: String(f.coverUrl || ''),
            fallbackCover: String(f.fallbackCover || ''),
            sourceReferences: Array.isArray(f.sourceReferences) ? [...f.sourceReferences] : [],
            sourceUrl: String(f.sourceUrl || ''),
            dataSource: String(f.dataSource || 'manual'),
            verificationStatus: String(f.verificationStatus || 'manual_import'),
            incompleteReason: f.incompleteReason ?? null,
            lastVerifiedDate: String(f.lastVerifiedDate || new Date().toISOString().slice(0, 10)),
            entries,
            orders
        };
    },

    validateDatabasePayload(payload, options = {}) {
        const allowEmpty = !!options.allowEmpty;
        const errors = [];
        const warnings = [];

        if (!payload || typeof payload !== 'object') {
            return { valid: false, errors: ['JSON must be an object.'], warnings, franchiseCount: 0, entryCount: 0, duplicateFranchiseIds: [], duplicateEntryIds: [], invalidRecords: [], normalized: null };
        }

        // Determine franchise array from supported schemas:
        // 1. schemaVersion: 3 map `{ franchises: { id: {...} } }`
        // 2. array format `{ franchises: [ {...} ] }`
        // 3. single franchise object `{ id, name, entries }`
        let rawList = null;
        let isSingle = false;
        let baseExtras = {};

        if (payload.franchises && typeof payload.franchises === 'object' && !Array.isArray(payload.franchises)) {
            rawList = Object.entries(payload.franchises).map(([key, val]) => {
                if (val && typeof val === 'object') {
                    return val.id ? val : { ...val, id: key };
                }
                return val;
            });
            const { franchises: _f, ...rest } = payload;
            baseExtras = this.clone(rest);
        } else if (Array.isArray(payload.franchises)) {
            rawList = payload.franchises;
            const { franchises: _f, ...rest } = payload;
            baseExtras = this.clone(rest);
        } else if (payload.id && payload.name && Array.isArray(payload.entries)) {
            rawList = [payload];
            isSingle = true;
        } else {
            return {
                valid: false,
                errors: ['Invalid JSON structure. Expected a master database with a "franchises" object/array, or a single franchise object with "id", "name", and "entries".'],
                warnings,
                franchiseCount: 0,
                entryCount: 0,
                duplicateFranchiseIds: [],
                duplicateEntryIds: [],
                invalidRecords: [],
                normalized: null
            };
        }

        if (!allowEmpty && rawList.length === 0) {
            return {
                valid: false,
                errors: ['Database JSON contains 0 franchises.'],
                warnings,
                franchiseCount: 0,
                entryCount: 0,
                duplicateFranchiseIds: [],
                duplicateEntryIds: [],
                invalidRecords: [],
                normalized: null
            };
        }

        const seenFrIds = new Set();
        const duplicateFranchiseIds = [];
        const duplicateEntryIds = [];
        const invalidRecords = [];
        const franchisesMap = {};
        let entryCount = 0;

        rawList.forEach((raw, idx) => {
            if (!raw || typeof raw !== 'object') {
                invalidRecords.push(`Franchise #${idx + 1}: not an object`);
                return;
            }
            const id = String(raw.id || '').trim();
            const name = String(raw.name || '').trim();
            if (!id || !name) {
                invalidRecords.push(`Franchise #${idx + 1}: missing required "id" or "name"`);
                return;
            }
            if (seenFrIds.has(id)) {
                duplicateFranchiseIds.push(id);
                warnings.push(`Duplicate franchise ID "${id}" detected (later record skipped or requires review).`);
                return;
            }
            seenFrIds.add(id);

            if (raw.entries !== undefined && !Array.isArray(raw.entries)) {
                invalidRecords.push(`Franchise "${id}": "entries" must be an array`);
                return;
            }

            const seenEntryIds = new Set();
            const normFr = this.normalizeFranchise(raw);
            normFr.entries.forEach(e => {
                if (seenEntryIds.has(e.entryId)) {
                    duplicateEntryIds.push(e.entryId);
                    warnings.push(`Duplicate entry ID "${e.entryId}" inside "${name}".`);
                } else {
                    seenEntryIds.add(e.entryId);
                }
            });
            entryCount += normFr.entries.length;
            franchisesMap[id] = normFr;
        });

        if (invalidRecords.length > 0 && Object.keys(franchisesMap).length === 0) {
            errors.push(`All records are invalid (${invalidRecords.slice(0, 3).join('; ')}).`);
        } else if (invalidRecords.length > 0) {
            warnings.push(`${invalidRecords.length} invalid record(s) found and skipped.`);
        }

        if (duplicateFranchiseIds.length > 0) {
            warnings.push(`${duplicateFranchiseIds.length} duplicate franchise ID(s) detected: ${duplicateFranchiseIds.slice(0, 5).join(', ')}.`);
        }

        const normalized = {
            ...baseExtras, // Preserve unknown top-level metadata fields!
            schemaVersion: Number(payload.schemaVersion) || 3,
            lastUpdatedAt: String(payload.lastUpdatedAt || new Date().toISOString()),
            franchises: franchisesMap
        };

        return {
            valid: errors.length === 0,
            isSingle,
            errors,
            warnings,
            franchiseCount: Object.keys(franchisesMap).length,
            entryCount,
            duplicateFranchiseIds,
            duplicateEntryIds,
            invalidRecords,
            normalized
        };
    },

    exportDatabaseJSON(dbPayload) {
        const validation = this.validateDatabasePayload(dbPayload, { allowEmpty: true });
        if (!validation.valid || !validation.normalized) {
            throw new Error(validation.errors.join(' ') || 'Cannot export invalid database.');
        }
        return {
            ...validation.normalized,
            schemaVersion: 3,
            lastUpdatedAt: new Date().toISOString(),
            exportedAt: new Date().toISOString()
        };
    }
};

if (typeof window !== 'undefined') {
    window.MasterDBStore = MasterDBStore;
}
