/**
 * AniTrack - Franchise Synchronization & Rendering Module (js/franchise.js)
 * Connects the permanent Master Franchise Database (WatchOrderDB) with the user's library
 * and user watch order preferences WITHOUT duplicating or mutating master records.
 */

const FranchiseModule = {
    normalize(str) {
        if (window.UIModule && typeof UIModule.normalizeTitle === 'function') {
            return UIModule.normalizeTitle(str || '');
        }
        return String(str || '').toLowerCase().trim().replace(/[^a-z0-9\s]/g, '').replace(/\s+/g, ' ');
    },

    cleanFranchiseName(str) {
        return this.normalize(String(str || '').replace(/\b(franchise|series|watch order|saga)\b/gi, ''));
    },

    getEntryTitleSet(entry) {
        const set = new Set();
        if (!entry) return set;
        const candidates = [
            entry.titleEnglish,
            entry.titleRomanji,
            entry.titleJapanese,
            entry.title,
            entry.titles?.english,
            entry.titles?.romanji,
            entry.titles?.japanese,
            ...(Array.isArray(entry.titles?.alternatives) ? entry.titles.alternatives : [])
        ];
        candidates.forEach(c => {
            const raw = String(c || '').trim();
            if (!raw) return;
            // Preserve exact non-ASCII (Japanese) normalized forms as well as Latin normalized forms
            const hasNonAscii = /[^\x00-\x7F]/.test(raw);
            if (hasNonAscii) {
                set.add(raw.toLowerCase().replace(/\s+/g, ''));
            }
            const norm = this.normalize(raw);
            if (norm) set.add(norm);
        });
        return set;
    },

    entriesMatchExact(a, b) {
        if (!a || !b) return false;
        const aCat = a.category || 'anime';
        const bCat = b.category || 'anime';
        if (aCat !== bCat) return false;

        // 1. Prefer stable official anime IDs whenever available
        const aKitsu = a.externalIds?.kitsu ? String(a.externalIds.kitsu) : null;
        const bKitsu = b.externalIds?.kitsu ? String(b.externalIds.kitsu) : null;
        if (aKitsu && bKitsu && aKitsu === bKitsu) return true;

        const aAni = a.externalIds?.anilist ? String(a.externalIds.anilist) : null;
        const bAni = b.externalIds?.anilist ? String(b.externalIds.anilist) : null;
        if (aAni && bAni && aAni === bAni) return true;

        const aMal = a.externalIds?.mal ? String(a.externalIds.mal) : (a.source?.provider === 'mal' && a.source?.providerId ? String(a.source.providerId) : null);
        const bMal = b.externalIds?.mal ? String(b.externalIds.mal) : (b.source?.provider === 'mal' && b.source?.providerId ? String(b.source.providerId) : null);
        if (aMal && bMal && aMal === bMal) return true;

        // 2. Strict exact normalized equality on English, Romaji, Japanese, or Alternative titles (NEVER substring matching!)
        const aTitles = this.getEntryTitleSet(a);
        const bTitles = this.getEntryTitleSet(b);
        for (const t of aTitles) {
            if (bTitles.has(t)) return true;
        }
        return false;
    },

    matchEntryToCollection(masterOrLegacyEntry, collectionEntries = []) {
        if (!masterOrLegacyEntry || !Array.isArray(collectionEntries)) return null;
        const cid = masterOrLegacyEntry.collectionId || masterOrLegacyEntry.linkedCollectionId;
        if (cid) {
            const byId = collectionEntries.find(item => item.id === cid);
            if (byId) return byId;
        }
        return collectionEntries.find(item => (item.category || 'anime') === 'anime' && this.entriesMatchExact(masterOrLegacyEntry, item)) || null;
    },

    getLibraryStatus(linkedRec) {
        if (!linkedRec) return { key: 'not_added', label: 'Not Added', badgeClass: 'bg-slate-800/90 text-slate-300 border-slate-700' };
        if (linkedRec.status === 'completed') return { key: 'completed', label: 'Completed', badgeClass: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/35' };
        return { key: 'watching', label: 'Watching', badgeClass: 'bg-cyan-500/15 text-cyber-cyan border-cyan-500/35' };
    },

    getRoleMeta(role) {
        switch (role) {
            case 'optional':
                return { label: 'Optional', cls: 'bg-amber-500/15 text-amber-300 border-amber-500/30', icon: 'fa-circle-dot' };
            case 'recap':
                return { label: 'Recap', cls: 'bg-slate-700/60 text-slate-300 border-slate-600/60', icon: 'fa-rotate' };
            case 'side_story':
                return { label: 'Side Story', cls: 'bg-fuchsia-500/15 text-fuchsia-300 border-fuchsia-500/30', icon: 'fa-code-branch' };
            case 'essential':
            default:
                return { label: 'Essential', cls: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30', icon: 'fa-star' };
        }
    },

    safeExternalUrl(url) {
        const str = String(url || '').trim();
        return /^https?:\/\//i.test(str) ? str : '';
    },

    getVerificationBadge(status) {
        switch (status) {
            case 'verified_chiaki':
                return { label: 'Verified Chiaki', cls: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30' };
            case 'incomplete':
                return { label: 'Incomplete Record', cls: 'bg-amber-500/15 text-amber-300 border-amber-500/30' };
            case 'manual_import':
                return { label: 'Imported', cls: 'bg-indigo-500/15 text-indigo-300 border-indigo-500/30' };
            case 'curated_baseline':
            default:
                return { label: 'Curated Baseline', cls: 'bg-cyan-500/15 text-cyber-cyan border-cyan-500/30' };
        }
    },

    // Returns the active ordered list of entries for a master franchise given user preferences
    getResolvedMasterEntries(franchiseId, userPrefs = {}) {
        if (!window.WatchOrderDB) return { orderType: 'recommended', availableTypes: [], entries: [], hasCustom: false };
        const frPrefs = userPrefs[franchiseId] || {};
        const availableTypes = WatchOrderDB.getAvailableOrderTypes(franchiseId);
        const hasCustom = Array.isArray(frPrefs.customOrder) && frPrefs.customOrder.length > 0;
        const selected = frPrefs.selectedOrderType || (availableTypes.includes('recommended') ? 'recommended' : availableTypes[0]);

        let orderedEntries = [];
        let effectiveType = selected;

        if (selected === 'custom' && hasCustom) {
            const allEntries = WatchOrderDB.getAllEntriesForFranchise(franchiseId);
            const entryMap = new Map(allEntries.map(e => [e.entryId, e]));
            const used = new Set();
            frPrefs.customOrder.forEach(eid => {
                const found = entryMap.get(eid);
                if (found) {
                    orderedEntries.push(found);
                    used.add(eid);
                }
            });
            // Append any newly added master entries so updates never disappear from custom orders!
            allEntries.forEach(e => {
                if (!used.has(e.entryId)) orderedEntries.push(e);
            });
            effectiveType = 'custom';
        } else {
            effectiveType = availableTypes.includes(selected) ? selected : (availableTypes[0] || 'recommended');
            orderedEntries = WatchOrderDB.getOrderedEntries(franchiseId, effectiveType);
        }

        return {
            orderType: effectiveType,
            availableTypes: hasCustom ? [...availableTypes, 'custom'] : availableTypes,
            entries: orderedEntries,
            hasCustom
        };
    },

    // =====================================================
    // O(1) USER LIBRARY INDEX & FRANCHISE PROGRESS CACHE
    // =====================================================
    _userIndexCache: {
        ref: null,
        length: -1,
        mutationStamp: -1,
        index: null
    },
    _libraryMutationVersion: 0,
    _progressCache: new Map(), // key: `${franchiseId}|${orderTypeKey}|${dbVer}|${libVer}` -> progress
    _activeCacheKey: '',
    _activeCacheList: null,

    invalidateCache(franchiseId = null) {
        this._libraryMutationVersion++;
        this._activeCacheKey = '';
        this._activeCacheList = null;
        if (franchiseId) {
            for (const k of this._progressCache.keys()) {
                if (k.startsWith(franchiseId + '|')) this._progressCache.delete(k);
            }
        } else {
            this._progressCache.clear();
        }
    },

    _buildUserIndex(collectionEntries = []) {
        const len = Array.isArray(collectionEntries) ? collectionEntries.length : 0;
        const c = this._userIndexCache;
        if (
            c.index &&
            c.ref === collectionEntries &&
            c.length === len &&
            c.mutationStamp === this._libraryMutationVersion
        ) {
            return c.index;
        }

        const byId = new Map();
        const byMal = new Map();
        const byAnilist = new Map();
        const byKitsu = new Map();
        const byTitle = new Map();

        for (let i = 0; i < len; i++) {
            const item = collectionEntries[i];
            if (!item) continue;
            if (item.id) byId.set(item.id, item);
            if ((item.category || 'anime') !== 'anime') continue;

            const mal = item.externalIds?.mal ? String(item.externalIds.mal) : (item.source?.provider === 'mal' && item.source?.providerId ? String(item.source.providerId) : null);
            const ani = item.externalIds?.anilist ? String(item.externalIds.anilist) : (item.source?.provider === 'anilist' && item.source?.providerId ? String(item.source.providerId) : null);
            const kit = item.externalIds?.kitsu ? String(item.externalIds.kitsu) : (item.source?.provider === 'kitsu' && item.source?.providerId ? String(item.source.providerId) : null);
            if (mal && !byMal.has(mal)) byMal.set(mal, item);
            if (ani && !byAnilist.has(ani)) byAnilist.set(ani, item);
            if (kit && !byKitsu.has(kit)) byKitsu.set(kit, item);

            const tSet = this.getEntryTitleSet(item);
            for (const t of tSet) {
                if (!byTitle.has(t)) byTitle.set(t, item);
            }
        }

        const index = { byId, byMal, byAnilist, byKitsu, byTitle };
        this._userIndexCache = {
            ref: collectionEntries,
            length: len,
            mutationStamp: this._libraryMutationVersion,
            index
        };
        return index;
    },

    matchEntryWithIndex(masterOrLegacyEntry, userIndex) {
        if (!masterOrLegacyEntry || !userIndex) return null;
        const cid = masterOrLegacyEntry.collectionId || masterOrLegacyEntry.linkedCollectionId;
        if (cid) {
            const byId = userIndex.byId.get(cid);
            if (byId) return byId;
        }
        const mal = masterOrLegacyEntry.externalIds?.mal ? String(masterOrLegacyEntry.externalIds.mal) : (masterOrLegacyEntry.source?.provider === 'mal' && masterOrLegacyEntry.source?.providerId ? String(masterOrLegacyEntry.source.providerId) : null);
        if (mal) {
            const hit = userIndex.byMal.get(mal);
            if (hit) return hit;
        }
        const ani = masterOrLegacyEntry.externalIds?.anilist ? String(masterOrLegacyEntry.externalIds.anilist) : (masterOrLegacyEntry.source?.provider === 'anilist' && masterOrLegacyEntry.source?.providerId ? String(masterOrLegacyEntry.source.providerId) : null);
        if (ani) {
            const hit = userIndex.byAnilist.get(ani);
            if (hit) return hit;
        }
        const kit = masterOrLegacyEntry.externalIds?.kitsu ? String(masterOrLegacyEntry.externalIds.kitsu) : (masterOrLegacyEntry.source?.provider === 'kitsu' && masterOrLegacyEntry.source?.providerId ? String(masterOrLegacyEntry.source.providerId) : null);
        if (kit) {
            const hit = userIndex.byKitsu.get(kit);
            if (hit) return hit;
        }
        const titles = this.getEntryTitleSet(masterOrLegacyEntry);
        for (const t of titles) {
            const hit = userIndex.byTitle.get(t);
            if (hit) return hit;
        }
        return null;
    },

    // Compute all 4 required progress metrics independently using O(1) indexed lookups + caching
    computeMasterProgress(franchiseId, collectionEntries = [], userPrefs = {}, prebuiltIndex = null) {
        const dbVer = window.WatchOrderDB?.getVersion ? WatchOrderDB.getVersion() : 0;
        const frPrefs = userPrefs[franchiseId] || {};
        const orderKey = `${frPrefs.selectedOrderType || 'recommended'}:${Array.isArray(frPrefs.customOrder) ? frPrefs.customOrder.length : 0}`;
        const cacheKey = `${franchiseId}|${orderKey}|${dbVer}|${this._libraryMutationVersion}|${Array.isArray(collectionEntries) ? collectionEntries.length : 0}`;

        if (!prebuiltIndex && this._progressCache.has(cacheKey)) {
            return this._progressCache.get(cacheKey);
        }

        const userIndex = prebuiltIndex || this._buildUserIndex(collectionEntries);
        const allEntries = window.WatchOrderDB ? WatchOrderDB.getAllEntriesForFranchise(franchiseId) : [];
        const resolved = this.getResolvedMasterEntries(franchiseId, userPrefs);
        const activeEntries = resolved.entries;

        let allSavedCount = 0;
        let allCompletedCount = 0;
        let savedInOrder = 0;
        let completedInOrder = 0;
        let essentialTotal = 0;
        let essentialCompleted = 0;
        let firstCover = '';

        // Single pass matching across allEntries using O(1) Map lookup
        const matchCache = new Map();
        for (let i = 0; i < allEntries.length; i++) {
            const e = allEntries[i];
            const rec = this.matchEntryWithIndex(e, userIndex);
            if (rec) {
                matchCache.set(e.entryId, rec);
                allSavedCount++;
                if (!firstCover && rec.coverUrl) firstCover = rec.coverUrl;
                if (rec.status === 'completed') allCompletedCount++;
            }
        }

        for (let i = 0; i < activeEntries.length; i++) {
            const e = activeEntries[i];
            const isEssential = e.role === 'essential';
            if (isEssential) essentialTotal++;
            const rec = matchCache.has(e.entryId) ? matchCache.get(e.entryId) : this.matchEntryWithIndex(e, userIndex);
            if (rec) {
                savedInOrder++;
                if (rec.status === 'completed') {
                    completedInOrder++;
                    if (isEssential) essentialCompleted++;
                }
            }
        }

        const totalInOrder = activeEntries.length;
        const missingInOrder = Math.max(0, totalInOrder - savedInOrder);

        const result = {
            totalEntries: totalInOrder,
            allEntriesCount: allEntries.length,
            savedEntries: savedInOrder,
            allSavedCount,
            completedEntries: completedInOrder,
            allCompletedCount,
            missingEntries: missingInOrder,
            essentialTotal,
            essentialCompleted,
            libraryPct: totalInOrder > 0 ? Math.round((savedInOrder / totalInOrder) * 100) : 0,
            watchPct: savedInOrder > 0 ? Math.round((completedInOrder / savedInOrder) * 100) : 0,
            essentialPct: essentialTotal > 0 ? Math.round((essentialCompleted / essentialTotal) * 100) : 0,
            fullPct: allEntries.length > 0 ? Math.round((allCompletedCount / allEntries.length) * 100) : 0,
            firstCover,
            orderType: resolved.orderType
        };

        if (this._progressCache.size > 4000) this._progressCache.clear();
        this._progressCache.set(cacheKey, result);
        return result;
    },

    // Determine which master franchises are automatically active using reverse index (~O(U) instead of O(F*E*U)!)
    getActiveMasterFranchises(collectionEntries = [], userPrefs = {}) {
        if (!window.WatchOrderDB || !Array.isArray(collectionEntries) || collectionEntries.length === 0) return [];
        const dbVer = WatchOrderDB.getVersion ? WatchOrderDB.getVersion() : 0;
        const activeKey = `${dbVer}|${this._libraryMutationVersion}|${collectionEntries.length}`;
        if (this._activeCacheList && this._activeCacheKey === activeKey) {
            return this._activeCacheList;
        }

        const userIndex = this._buildUserIndex(collectionEntries);
        const candidateIds = WatchOrderDB.findCandidateFranchiseIds
            ? WatchOrderDB.findCandidateFranchiseIds(collectionEntries)
            : new Set(WatchOrderDB.getAllFranchises().map(f => f.id));

        const results = [];
        for (const frId of candidateIds) {
            const fr = WatchOrderDB.getFranchiseById(frId);
            if (!fr) continue;
            const progress = this.computeMasterProgress(fr.id, collectionEntries, userPrefs, userIndex);
            if (progress.allSavedCount > 0) {
                results.push({
                    sourceType: 'master',
                    id: fr.id,
                    franchise: fr,
                    progress,
                    isActive: true,
                    coverUrl: progress.firstCover || fr.coverUrl || fr.fallbackCover
                });
            }
        }

        this._activeCacheKey = activeKey;
        this._activeCacheList = results;
        return results;
    },

    // Find which master franchise matches a legacy custom franchise (for Compare w/ Master)
    findMatchingMasterFranchise(legacyFranc) {
        if (!legacyFranc || !window.WatchOrderDB) return null;
        const all = WatchOrderDB.getAllFranchises();

        if (legacyFranc.masterFranchiseId) {
            const explicit = all.find(f => f.id === legacyFranc.masterFranchiseId);
            if (explicit) return explicit;
        }

        const normName = this.cleanFranchiseName(legacyFranc.name);
        if (normName) {
            const byName = all.find(f =>
                this.cleanFranchiseName(f.name) === normName ||
                (f.alternativeNames || []).some(a => this.cleanFranchiseName(a) === normName)
            );
            if (byName) return byName;
        }

        let best = null;
        let bestOverlap = 0;
        const entries = Array.isArray(legacyFranc.entries) ? legacyFranc.entries : [];
        all.forEach(fr => {
            const frEntries = WatchOrderDB.getAllEntriesForFranchise(fr.id);
            let overlap = 0;
            entries.forEach(le => {
                if (frEntries.some(me => this.entriesMatchExact(le, me))) overlap++;
            });
            if (overlap > bestOverlap) {
                bestOverlap = overlap;
                best = fr;
            }
        });
        return bestOverlap > 0 ? best : null;
    },

    getWatchOrderDisplayTitle(entry, linkedCollectionEntry = null, watchOrderTitleDisplayMode = 'english') {
        if (!entry) return 'Untitled';
        const override = entry.watchOrderTitleOverride || 'global';
        const mode = override === 'global' ? watchOrderTitleDisplayMode : override;

        const source = linkedCollectionEntry || entry;
        const english = source.titles?.english || source.titleEnglish || entry.titles?.english || entry.titleEnglish || entry.title || '';
        const romanji = source.titles?.romanji || source.titleRomanji || entry.titles?.romanji || entry.titleRomanji || '';
        const legacy = entry.title || source.title || '';

        const order = mode === 'romanji' ? [romanji, english, legacy] : [english, romanji, legacy];
        return order.find(v => String(v || '').trim()) || 'Untitled';
    },

    // Legacy custom franchise progress helper (preserved for existing saved franchises)
    getFranchiseProgress(franc, entries = []) {
        if (!franc || !Array.isArray(franc.entries)) {
            return { totalEntries: 0, savedEntries: 0, completedEntries: 0, missingEntries: 0, pct: 0 };
        }
        const totalEntries = franc.entries.length;
        let completedEntries = 0;
        let savedEntries = 0;
        franc.entries.forEach(e => {
            const rec = this.matchEntryToCollection(e, entries);
            if (rec) {
                savedEntries++;
                if (rec.status === 'completed') completedEntries++;
            }
        });
        const pct = totalEntries > 0 ? Math.round((completedEntries / totalEntries) * 100) : 0;
        return { totalEntries, savedEntries, completedEntries, missingEntries: Math.max(0, totalEntries - savedEntries), pct };
    },

    // Card HTML for a Master Franchise (synchronized with user library)
    createMasterFranchiseCardHTML(item, matchedTitle = null, isHidden = false) {
        const fr = item.franchise;
        const p = item.progress;
        const coverSrc = item.coverUrl || fr.fallbackCover || UIModule.SVG_POSTER_FALLBACK;
        const fallbackSrc = fr.fallbackCover || UIModule.SVG_POSTER_FALLBACK;
        const orderLabel = (window.WatchOrderDB?.ORDER_TYPE_LABELS?.[p.orderType]) || 'Recommended Order';

        return `
            <div class="group glass-card rounded-xl sm:rounded-2xl overflow-hidden flex flex-col justify-between transition-all duration-300 hover:-translate-y-1 hover:shadow-xl relative border border-slate-800/90 cursor-pointer h-full" onclick="app.openFranchiseDetail('${UIModule.escapeHTML(fr.id)}')">
                <div class="relative aspect-[2/3] overflow-hidden bg-slate-900">
                    <img src="${UIModule.escapeHTML(coverSrc)}" alt="${UIModule.escapeHTML(fr.name)}" width="240" height="360" loading="lazy" decoding="async" onerror="this.onerror=null;this.src='${fallbackSrc}';" class="w-full h-full object-cover transition-transform duration-500 group-hover:scale-105">
                    <div class="absolute inset-0 bg-gradient-to-t from-slate-950 via-slate-950/30 to-transparent opacity-95"></div>

                    <div class="absolute top-2 left-2 z-20 flex flex-wrap items-center gap-1">
                        ${isHidden ? `<span class="px-2 py-0.5 rounded text-[9px] font-bold bg-amber-500/20 text-amber-300 border border-amber-500/40 backdrop-blur-sm">Hidden</span>` : `<span class="px-2 py-0.5 rounded text-[9px] font-bold bg-cyber-cyan/20 text-cyber-cyan border border-cyber-cyan/40 backdrop-blur-sm"><i class="fa-solid fa-bolt text-[8px] mr-0.5"></i> Synced</span>`}
                    </div>

                    <div class="absolute top-2 right-2 z-30">
                        <button onclick="app.toggleCardMenu('franc-${UIModule.escapeHTML(fr.id)}', event)" aria-label="Franchise menu" class="card-action-btn w-7 h-7 rounded-full bg-slate-900/90 hover:bg-slate-800 text-slate-200 border border-slate-700/80 flex items-center justify-center shadow-lg active:scale-90 transition-transform">
                            <i class="fa-solid fa-ellipsis-vertical text-xs"></i>
                        </button>
                        <div id="card-menu-franc-${UIModule.escapeHTML(fr.id)}" class="card-action-menu hidden absolute right-0 top-full mt-1.5 w-44 bg-slate-900 border border-slate-800 rounded-xl shadow-2xl p-1 z-40 text-left">
                            <button onclick="app.openFranchiseDetail('${UIModule.escapeHTML(fr.id)}'); event.stopPropagation();" class="w-full text-left px-3 py-2 rounded-lg text-xs font-medium text-cyber-cyan hover:bg-slate-800 flex items-center gap-2 transition-colors">
                                <i class="fa-solid fa-list-ol text-cyber-cyan"></i> Open Watch Order
                            </button>
                            ${isHidden ? `
                                <button onclick="app.restoreFranchise('${UIModule.escapeHTML(fr.id)}', event)" class="w-full text-left px-3 py-2 rounded-lg text-xs font-medium text-emerald-300 hover:bg-emerald-950/40 flex items-center gap-2 transition-colors">
                                    <i class="fa-solid fa-eye text-emerald-400"></i> Restore
                                </button>
                            ` : `
                                <button onclick="app.hideFranchise('${UIModule.escapeHTML(fr.id)}', event)" class="w-full text-left px-3 py-2 rounded-lg text-xs font-medium text-amber-300 hover:bg-amber-950/40 flex items-center gap-2 transition-colors">
                                    <i class="fa-solid fa-eye-slash text-amber-400"></i> Hide Franchise
                                </button>
                            `}
                        </div>
                    </div>

                    <div class="absolute bottom-2 left-2 right-2 z-10 space-y-1">
                        <p class="text-[9px] font-semibold text-cyber-cyan uppercase tracking-wider truncate">${UIModule.escapeHTML(orderLabel)} · ${p.totalEntries} entries</p>
                        <h4 class="text-xs sm:text-sm font-bold text-white leading-snug break-words">${UIModule.escapeHTML(fr.name)}</h4>
                        ${matchedTitle ? `<p class="text-[10px] text-amber-300 bg-slate-950/85 px-2 py-0.5 rounded border border-amber-500/30 truncate"><i class="fa-solid fa-magnifying-glass mr-1"></i> ${UIModule.escapeHTML(matchedTitle)}</p>` : ''}
                    </div>
                </div>

                <div class="p-3 bg-slate-900/95 space-y-2.5 flex-grow flex flex-col justify-between">
                    <div class="grid grid-cols-3 gap-1 text-center text-[10px]">
                        <div class="bg-slate-950/90 border border-slate-800/80 rounded-lg py-1">
                            <span class="block font-bold text-cyan-300">${p.savedEntries}</span>
                            <span class="text-slate-500">Saved</span>
                        </div>
                        <div class="bg-slate-950/90 border border-slate-800/80 rounded-lg py-1">
                            <span class="block font-bold text-emerald-300">${p.completedEntries}</span>
                            <span class="text-slate-500">Done</span>
                        </div>
                        <div class="bg-slate-950/90 border border-slate-800/80 rounded-lg py-1">
                            <span class="block font-bold text-amber-300">${p.missingEntries}</span>
                            <span class="text-slate-500">Missing</span>
                        </div>
                    </div>

                    <div class="space-y-1.5">
                        <div class="flex items-center justify-between text-[10px]">
                            <span class="text-slate-400 font-medium">Completion</span>
                            <span class="font-bold text-cyber-cyan">${p.fullPct}%</span>
                        </div>
                        <div class="w-full bg-slate-950 rounded-full h-1.5 overflow-hidden p-0.5 border border-slate-800">
                            <div class="h-full rounded-full bg-gradient-to-r from-cyber-cyan to-brand-500 transition-all duration-300" style="width: ${p.fullPct}%"></div>
                        </div>
                    </div>

                    <button type="button" onclick="app.openFranchiseDetail('${UIModule.escapeHTML(fr.id)}'); event.stopPropagation();" class="w-full py-1.5 rounded-lg text-[11px] font-bold bg-slate-950 hover:bg-brand-600/25 text-cyber-cyan border border-cyber-cyan/30 transition-colors">
                        Open Watch Order
                    </button>
                </div>
            </div>
        `;
    },

    // Card HTML for legacy user-created custom franchises
    createFranchiseCardHTML(franc, matchedTitle = null, isHidden = false, entries = []) {
        const { totalEntries, savedEntries, completedEntries, missingEntries, pct } = this.getFranchiseProgress(franc, entries);
        const matchingMaster = this.findMatchingMasterFranchise(franc);

        return `
            <div class="group glass-card rounded-xl sm:rounded-2xl overflow-hidden flex flex-col justify-between transition-all duration-300 hover:-translate-y-1 hover:shadow-xl relative border border-slate-800/85 cursor-pointer h-full" onclick="app.openFranchiseDetail('${UIModule.escapeHTML(franc.id)}')">
                <div class="relative aspect-[2/3] overflow-hidden bg-slate-900">
                    <img src="${UIModule.escapeHTML(franc.coverUrl || UIModule.SVG_POSTER_FALLBACK)}" alt="${UIModule.escapeHTML(franc.name)}" loading="lazy" onerror="this.onerror=null;this.src='${UIModule.SVG_POSTER_FALLBACK}';" class="w-full h-full object-cover transition-transform duration-500 group-hover:scale-105">
                    <div class="absolute inset-0 bg-gradient-to-t from-slate-950 via-slate-950/25 to-transparent opacity-90"></div>

                    <div class="absolute top-2 left-2 z-20 flex items-center gap-1">
                        ${isHidden ? `<span class="px-2 py-0.5 rounded text-[9px] font-bold bg-amber-500/20 text-amber-300 border border-amber-500/40">Hidden</span>` : `<span class="px-2 py-0.5 rounded text-[9px] font-bold bg-indigo-500/25 text-indigo-200 border border-indigo-400/40">Custom</span>`}
                    </div>

                    <div class="absolute top-2 right-2 z-30">
                        <button onclick="app.toggleCardMenu('franc-${UIModule.escapeHTML(franc.id)}', event)" aria-label="Franchise menu" class="card-action-btn w-7 h-7 rounded-full bg-slate-900/90 hover:bg-slate-800 text-slate-200 border border-slate-700/80 flex items-center justify-center shadow-lg active:scale-90 transition-transform">
                            <i class="fa-solid fa-ellipsis-vertical text-xs"></i>
                        </button>
                        <div id="card-menu-franc-${UIModule.escapeHTML(franc.id)}" class="card-action-menu hidden absolute right-0 top-full mt-1.5 w-44 bg-slate-900 border border-slate-800 rounded-xl shadow-2xl p-1 z-40 text-left">
                            ${matchingMaster ? `
                                <button onclick="app.openFranchiseDetail('${UIModule.escapeHTML(matchingMaster.id)}'); event.stopPropagation();" class="w-full text-left px-3 py-2 rounded-lg text-xs font-medium text-cyber-cyan hover:bg-slate-800 flex items-center gap-2 transition-colors">
                                    <i class="fa-solid fa-code-compare text-cyber-cyan"></i> View Master Order
                                </button>
                            ` : ''}
                            <button onclick="app.openEditFranchiseModal('${UIModule.escapeHTML(franc.id)}', event)" class="w-full text-left px-3 py-2 rounded-lg text-xs font-medium text-slate-200 hover:bg-slate-800 flex items-center gap-2 transition-colors">
                                <i class="fa-solid fa-pen-to-square text-cyber-cyan"></i> Edit Franchise
                            </button>
                            <button onclick="app.openCoverFranchiseModal('${UIModule.escapeHTML(franc.id)}', event)" class="w-full text-left px-3 py-2 rounded-lg text-xs font-medium text-slate-200 hover:bg-slate-800 flex items-center gap-2 transition-colors">
                                <i class="fa-solid fa-image text-brand-400"></i> Change Cover
                            </button>
                            ${isHidden ? `
                                <button onclick="app.restoreFranchise('${UIModule.escapeHTML(franc.id)}', event)" class="w-full text-left px-3 py-2 rounded-lg text-xs font-medium text-emerald-300 hover:bg-emerald-950/40 flex items-center gap-2 transition-colors">
                                    <i class="fa-solid fa-eye text-emerald-400"></i> Restore
                                </button>
                            ` : `
                                <button onclick="app.hideFranchise('${UIModule.escapeHTML(franc.id)}', event)" class="w-full text-left px-3 py-2 rounded-lg text-xs font-medium text-amber-300 hover:bg-amber-950/40 flex items-center gap-2 transition-colors">
                                    <i class="fa-solid fa-eye-slash text-amber-400"></i> Hide Franchise
                                </button>
                            `}
                            <button onclick="app.deleteFranchise('${UIModule.escapeHTML(franc.id)}', event)" class="w-full text-left px-3 py-2 rounded-lg text-xs font-medium text-rose-300 hover:bg-rose-950/40 flex items-center gap-2 transition-colors">
                                <i class="fa-solid fa-trash-can text-rose-400"></i> Delete Franchise
                            </button>
                        </div>
                    </div>

                    <div class="absolute bottom-2 left-2 right-2 z-10 space-y-1">
                        <p class="text-[9px] font-semibold text-indigo-300 uppercase tracking-wider truncate">${totalEntries} entries · ${savedEntries} saved</p>
                        <h4 class="text-xs sm:text-sm font-bold text-white leading-snug break-words">${UIModule.escapeHTML(franc.name)}</h4>
                        ${matchedTitle ? `<p class="text-[10px] text-amber-300 bg-slate-950/80 px-2 py-0.5 rounded border border-amber-500/30 truncate"><i class="fa-solid fa-magnifying-glass mr-1"></i> ${UIModule.escapeHTML(matchedTitle)}</p>` : ''}
                    </div>
                </div>

                <div class="p-3 bg-slate-900/95 space-y-2.5 flex-grow flex flex-col justify-between">
                    <div class="grid grid-cols-3 gap-1 text-center text-[10px]">
                        <div class="bg-slate-950/90 border border-slate-800/80 rounded-lg py-1">
                            <span class="block font-bold text-cyan-300">${savedEntries}</span>
                            <span class="text-slate-500">Saved</span>
                        </div>
                        <div class="bg-slate-950/90 border border-slate-800/80 rounded-lg py-1">
                            <span class="block font-bold text-emerald-300">${completedEntries}</span>
                            <span class="text-slate-500">Done</span>
                        </div>
                        <div class="bg-slate-950/90 border border-slate-800/80 rounded-lg py-1">
                            <span class="block font-bold text-amber-300">${missingEntries}</span>
                            <span class="text-slate-500">Missing</span>
                        </div>
                    </div>

                    <div class="space-y-1.5">
                        <div class="flex items-center justify-between text-[10px]">
                            <span class="text-slate-400 font-medium">Completion</span>
                            <span class="font-bold text-indigo-300">${pct}%</span>
                        </div>
                        <div class="w-full bg-slate-950 rounded-full h-1.5 overflow-hidden p-0.5 border border-slate-800">
                            <div class="h-full rounded-full bg-gradient-to-r from-indigo-400 to-cyber-cyan transition-all duration-300" style="width: ${pct}%"></div>
                        </div>
                    </div>

                    <button type="button" onclick="app.openFranchiseDetail('${UIModule.escapeHTML(franc.id)}'); event.stopPropagation();" class="w-full py-1.5 rounded-lg text-[11px] font-bold bg-slate-950 hover:bg-indigo-600/25 text-indigo-200 border border-indigo-500/30 transition-colors">
                        Open Watch Order
                    </button>
                </div>
            </div>
        `;
    },

    // Detail view for a Master Franchise (multi-order selector, 4 progress bars, Missing Anime filter, custom reordering, Add to Library)
    renderMasterFranchiseDetail(franchiseId, collectionEntries, watchOrderTitleDisplayMode, userPrefs = {}) {
        const container = document.getElementById('franchise-detail-container');
        if (!container || !window.WatchOrderDB) return;

        const fr = WatchOrderDB.getFranchiseById(franchiseId);
        if (!fr) return;

        const frPrefs = userPrefs[franchiseId] || {};
        const resolved = this.getResolvedMasterEntries(franchiseId, userPrefs);
        const progress = this.computeMasterProgress(franchiseId, collectionEntries, userPrefs);
        const adaptInfo = UIModule.getAdaptationBadgeInfo(fr.adaptationStatus);

        const entryFilter = frPrefs.entryFilter || 'all'; // all | missing | saved | essential
        const hideOptional = !!frPrefs.hideOptional;
        const hideRecaps = !!frPrefs.hideRecaps;

        const bannerCover = progress.firstCover || fr.coverUrl || fr.fallbackCover;
        const orderOptionsHTML = resolved.availableTypes.map(type => `
            <option value="${UIModule.escapeHTML(type)}" ${type === resolved.orderType ? 'selected' : ''}>${UIModule.escapeHTML(WatchOrderDB.ORDER_TYPE_LABELS[type] || type)}</option>
        `).join('');

        const sourceLinksHTML = (fr.sourceReferences || []).map(ref => `
            <a href="${UIModule.escapeHTML(ref.url)}" target="_blank" rel="noopener noreferrer" class="text-cyber-cyan hover:underline inline-flex items-center gap-1">
                <i class="fa-solid fa-arrow-up-right-from-square text-[9px]"></i> ${UIModule.escapeHTML(ref.label)}
            </a>
        `).join('');

        // Filter entries for display while keeping true sequence numbering (O(1) indexed lookup)
        const userIndex = this._buildUserIndex(collectionEntries);
        const visibleRows = resolved.entries
            .map((entry, idx) => ({ entry, idx, linkedRec: this.matchEntryWithIndex(entry, userIndex) }))
            .filter(({ entry, linkedRec }) => {
                if (hideOptional && (entry.role === 'optional' || entry.role === 'side_story')) return false;
                if (hideRecaps && entry.role === 'recap') return false;
                if (entryFilter === 'missing') return !linkedRec;
                if (entryFilter === 'saved') return !!linkedRec;
                if (entryFilter === 'essential') return entry.role === 'essential';
                return true;
            });

        const rowsHTML = visibleRows.length > 0 ? visibleRows.map(({ entry, idx, linkedRec }) => {
            const status = this.getLibraryStatus(linkedRec);
            const roleMeta = this.getRoleMeta(entry.role);
            const displayTitle = this.getWatchOrderDisplayTitle(entry, linkedRec, watchOrderTitleDisplayMode);
            const altTitle = watchOrderTitleDisplayMode === 'romanji' ? entry.titles.english : entry.titles.romanji;
            const posterSrc = linkedRec?.coverUrl || entry.coverUrl || fr.fallbackCover || UIModule.SVG_POSTER_FALLBACK;
            const epText = entry.episodes ? `${entry.episodes} ep${entry.episodes === 1 ? '' : 's'}` : 'Ongoing';

            return `
                <div class="relative flex gap-2.5 sm:gap-4">
                    <!-- Vertical timeline line & node -->
                    <div class="hidden sm:flex flex-col items-center shrink-0 pt-2">
                        <div class="w-8 h-8 rounded-full flex items-center justify-center text-xs font-black border ${linkedRec ? (linkedRec.status === 'completed' ? 'bg-emerald-500/20 text-emerald-300 border-emerald-400/60' : 'bg-cyan-500/20 text-cyber-cyan border-cyber-cyan/60') : 'bg-slate-900 text-slate-400 border-slate-700'}">
                            ${idx + 1}
                        </div>
                        <div class="w-px flex-1 bg-slate-800 mt-1"></div>
                    </div>

                    <div class="glass-card bg-slate-900/90 rounded-2xl p-3 sm:p-4 flex-1 min-w-0 border ${linkedRec ? (linkedRec.status === 'completed' ? 'border-emerald-500/30' : 'border-cyber-cyan/30') : 'border-slate-800'} flex flex-col md:flex-row md:items-center justify-between gap-3">
                        <div class="flex items-start gap-2.5 sm:gap-3.5 min-w-0 flex-1">
                            <span class="sm:hidden w-7 h-7 rounded-lg bg-slate-950 border border-slate-800 text-[11px] font-black text-cyber-cyan flex items-center justify-center shrink-0 mt-0.5">${idx + 1}</span>
                            <img src="${UIModule.escapeHTML(posterSrc)}" alt="${UIModule.escapeHTML(displayTitle)}" width="56" height="80" loading="lazy" decoding="async" onerror="this.onerror=null;this.src='${UIModule.escapeHTML(fr.fallbackCover || UIModule.SVG_POSTER_FALLBACK)}';" class="w-12 h-16 sm:w-14 sm:h-20 object-cover rounded-xl bg-slate-950 border border-slate-800 shrink-0">
                            <div class="min-w-0 flex-1 space-y-1">
                                <div class="flex flex-wrap items-center gap-1.5">
                                    <h4 class="text-xs sm:text-sm font-bold text-white leading-tight break-words">${UIModule.escapeHTML(displayTitle)}</h4>
                                    <span class="px-1.5 py-0.5 rounded text-[9px] sm:text-[10px] font-bold border ${status.badgeClass}">${status.label}</span>
                                </div>
                                ${altTitle && altTitle !== displayTitle ? `<p class="text-[10px] sm:text-[11px] text-slate-400 truncate">${UIModule.escapeHTML(altTitle)}</p>` : ''}
                                <div class="flex flex-wrap items-center gap-1.5 text-[10px] text-slate-400">
                                    <span class="px-1.5 py-0.5 rounded border font-semibold ${roleMeta.cls}"><i class="fa-solid ${roleMeta.icon} text-[8px] mr-0.5"></i>${roleMeta.label}</span>
                                    <span class="px-1.5 py-0.5 rounded bg-slate-950 border border-slate-800 text-slate-300 font-semibold">${UIModule.escapeHTML(entry.format)}</span>
                                    ${entry.releaseDate ? `<span>${UIModule.escapeHTML(entry.releaseDate)}</span>` : (entry.year ? `<span>${entry.year}</span>` : '')}
                                    <span>• ${epText}</span>
                                    ${entry.relation ? `<span class="text-indigo-300">• ${UIModule.escapeHTML(entry.relation)}</span>` : ''}
                                    ${entry.externalIds?.mal ? `<a href="${UIModule.escapeHTML(this.safeExternalUrl(entry.sourceUrl) || `https://myanimelist.net/anime/${encodeURIComponent(entry.externalIds.mal)}`)}" target="_blank" rel="noopener noreferrer" class="text-blue-300 hover:underline">• MAL #${UIModule.escapeHTML(String(entry.externalIds.mal))}</a>` : ''}
                                </div>
                                ${entry.note ? `<p class="text-[10px] sm:text-[11px] text-cyan-300/90 leading-snug"><i class="fa-solid fa-circle-info text-[9px] mr-1 opacity-75"></i>${UIModule.escapeHTML(entry.note)}</p>` : ''}
                            </div>
                        </div>

                        <div class="flex flex-wrap md:flex-col items-center md:items-end justify-between gap-2 border-t md:border-t-0 pt-2.5 md:pt-0 border-slate-800/80 shrink-0">
                            ${linkedRec ? `
                                <div class="flex items-center gap-1.5">
                                    <span class="px-2.5 py-1 rounded-lg text-[11px] font-bold bg-slate-950 border border-slate-800 text-emerald-300">${linkedRec.currentProgress}/${linkedRec.totalProgress || entry.episodes || '∞'}</span>
                                    <button type="button" onclick="app.incrementProgress('${UIModule.escapeHTML(linkedRec.id)}', event)" class="px-2.5 py-1 rounded-lg text-[10px] font-bold bg-emerald-600 hover:bg-emerald-500 text-white active:scale-95 transition-all" title="Add 1 episode">+1</button>
                                    ${linkedRec.status !== 'completed' ? `<button type="button" onclick="app.markEntryCompleted('${UIModule.escapeHTML(linkedRec.id)}', event)" class="px-2 py-1 rounded-lg text-[10px] font-bold bg-brand-600/80 hover:bg-brand-500 text-white active:scale-95 transition-all" title="Mark Completed"><i class="fa-solid fa-check"></i></button>` : ''}
                                    <button type="button" onclick="app.openModal('entry-modal', '${UIModule.escapeHTML(linkedRec.id)}')" class="px-2 py-1 rounded-lg text-[10px] font-semibold bg-slate-950 hover:bg-slate-800 text-slate-300 border border-slate-700" title="Edit status & progress"><i class="fa-solid fa-pen"></i></button>
                                </div>
                            ` : `
                                <button type="button" onclick="app.addMasterEntryToLibrary('${UIModule.escapeHTML(fr.id)}', '${UIModule.escapeHTML(entry.entryId)}')" class="px-3 py-1.5 rounded-xl text-xs font-bold bg-gradient-to-r from-cyber-cyan to-brand-500 text-slate-950 hover:brightness-110 active:scale-95 transition-all shadow flex items-center gap-1.5">
                                    <i class="fa-solid fa-plus text-[10px]"></i> Add to Library
                                </button>
                            `}

                            <div class="flex items-center gap-1 bg-slate-950 p-1 rounded-xl border border-slate-800">
                                <button type="button" onclick="app.moveMasterCustomOrder('${UIModule.escapeHTML(fr.id)}', '${UIModule.escapeHTML(entry.entryId)}', 'up')" class="w-7 h-7 flex items-center justify-center rounded-lg text-slate-400 hover:text-white hover:bg-slate-800" title="Move Up in Personal Custom Order"><i class="fa-solid fa-chevron-up text-[10px]"></i></button>
                                <button type="button" onclick="app.moveMasterCustomOrder('${UIModule.escapeHTML(fr.id)}', '${UIModule.escapeHTML(entry.entryId)}', 'down')" class="w-7 h-7 flex items-center justify-center rounded-lg text-slate-400 hover:text-white hover:bg-slate-800" title="Move Down in Personal Custom Order"><i class="fa-solid fa-chevron-down text-[10px]"></i></button>
                            </div>
                        </div>
                    </div>
                </div>
            `;
        }).join('') : `
            <div class="glass-card rounded-2xl p-6 text-center text-xs text-slate-400 border border-slate-800">
                ${entryFilter === 'missing' ? 'You have added every entry in this watch order!' : 'No entries match your current filter settings.'}
            </div>
        `;

        container.innerHTML = `
            <!-- Hero Banner -->
            <div class="glass-card rounded-2xl overflow-hidden border border-slate-800">
                <div class="relative p-4 sm:p-6 bg-gradient-to-r from-slate-950 via-slate-900/95 to-slate-950 flex flex-col md:flex-row md:items-center gap-4">
                    <button type="button" onclick="app.closeFranchiseDetail()" class="self-start p-2.5 rounded-xl bg-slate-900 border border-slate-800 text-slate-300 hover:text-white shrink-0 active:scale-90 transition-transform" aria-label="Back to watch orders">
                        <i class="fa-solid fa-arrow-left"></i>
                    </button>
                    <img src="${UIModule.escapeHTML(bannerCover)}" onerror="this.onerror=null;this.src='${UIModule.escapeHTML(fr.fallbackCover || UIModule.SVG_POSTER_FALLBACK)}';" class="w-16 h-24 sm:w-20 sm:h-28 object-cover rounded-xl border border-slate-700/80 shadow-lg shrink-0">
                    <div class="min-w-0 flex-1 space-y-1.5">
                        <div class="flex flex-wrap items-center gap-2">
                            <h3 class="text-base sm:text-xl font-extrabold text-white">${UIModule.escapeHTML(fr.name)}</h3>
                            <span class="px-2 py-0.5 rounded text-[10px] font-semibold border ${adaptInfo.class}">${adaptInfo.text}</span>
                            ${(() => { const vb = this.getVerificationBadge(fr.verificationStatus); return `<span class="px-2 py-0.5 rounded text-[10px] font-bold border ${vb.cls}">${vb.label}</span>`; })()}
                            ${fr.chiakiGroupId ? `<span class="px-2 py-0.5 rounded text-[10px] font-semibold bg-indigo-500/15 text-indigo-300 border border-indigo-500/30">Chiaki #${UIModule.escapeHTML(String(fr.chiakiGroupId))}</span>` : ''}
                        </div>
                        <p class="text-xs text-slate-300 leading-relaxed">${UIModule.escapeHTML(fr.description)}</p>
                        ${fr.incompleteReason ? `<p class="text-[11px] text-amber-300"><i class="fa-solid fa-triangle-exclamation mr-1"></i>${UIModule.escapeHTML(fr.incompleteReason)}</p>` : ''}
                        <div class="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-slate-400 pt-0.5">
                            <span>Verified: ${UIModule.escapeHTML(fr.lastVerifiedDate)}</span>
                            ${sourceLinksHTML}
                        </div>
                    </div>
                </div>

                <!-- 4 Independent Progress Metrics -->
                <div class="p-3.5 sm:p-4 bg-slate-950/60 border-t border-slate-800/80 grid grid-cols-2 lg:grid-cols-4 gap-2.5 sm:gap-3">
                    <div class="bg-slate-900/80 border border-slate-800 rounded-xl p-2.5 space-y-1.5">
                        <div class="flex justify-between text-[11px]"><span class="text-slate-400">Library Collection</span><span class="font-bold text-cyan-300">${progress.savedEntries}/${progress.totalEntries} (${progress.libraryPct}%)</span></div>
                        <div class="h-1.5 bg-slate-950 rounded-full overflow-hidden"><div class="h-full bg-cyber-cyan" style="width:${progress.libraryPct}%"></div></div>
                    </div>
                    <div class="bg-slate-900/80 border border-slate-800 rounded-xl p-2.5 space-y-1.5">
                        <div class="flex justify-between text-[11px]"><span class="text-slate-400">Saved Watch Done</span><span class="font-bold text-brand-300">${progress.completedEntries}/${progress.savedEntries} (${progress.watchPct}%)</span></div>
                        <div class="h-1.5 bg-slate-950 rounded-full overflow-hidden"><div class="h-full bg-brand-400" style="width:${progress.watchPct}%"></div></div>
                    </div>
                    <div class="bg-slate-900/80 border border-slate-800 rounded-xl p-2.5 space-y-1.5">
                        <div class="flex justify-between text-[11px]"><span class="text-slate-400">Essential Complete</span><span class="font-bold text-emerald-300">${progress.essentialCompleted}/${progress.essentialTotal} (${progress.essentialPct}%)</span></div>
                        <div class="h-1.5 bg-slate-950 rounded-full overflow-hidden"><div class="h-full bg-emerald-400" style="width:${progress.essentialPct}%"></div></div>
                    </div>
                    <div class="bg-slate-900/80 border border-slate-800 rounded-xl p-2.5 space-y-1.5">
                        <div class="flex justify-between text-[11px]"><span class="text-slate-400">Full Franchise</span><span class="font-bold text-amber-300">${progress.allCompletedCount}/${progress.allEntriesCount} (${progress.fullPct}%)</span></div>
                        <div class="h-1.5 bg-slate-950 rounded-full overflow-hidden"><div class="h-full bg-gradient-to-r from-cyber-cyan to-amber-400" style="width:${progress.fullPct}%"></div></div>
                    </div>
                </div>
            </div>

            <!-- Watch Order Selector & Filters -->
            <div class="glass-card p-3 sm:p-4 rounded-2xl border border-slate-800 space-y-3">
                <div class="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
                    <div class="flex flex-wrap items-center gap-2">
                        <label class="flex items-center gap-1.5 text-xs text-slate-300 bg-slate-950 border border-slate-800 rounded-xl px-2.5 py-1.5">
                            <span class="text-slate-400 font-semibold">Order:</span>
                            <select onchange="app.setFranchiseOrderType('${UIModule.escapeHTML(fr.id)}', this.value)" class="bg-transparent text-cyber-cyan font-bold outline-none cursor-pointer">
                                ${orderOptionsHTML}
                            </select>
                        </label>
                        <label class="flex items-center gap-1.5 text-xs text-slate-300 bg-slate-950 border border-slate-800 rounded-xl px-2.5 py-1.5">
                            <span class="text-slate-400">Titles:</span>
                            <select onchange="app.setWatchOrderTitleDisplayMode(this.value)" class="bg-transparent text-slate-200 font-semibold outline-none cursor-pointer">
                                <option value="english" ${watchOrderTitleDisplayMode === 'english' ? 'selected' : ''}>English</option>
                                <option value="romanji" ${watchOrderTitleDisplayMode === 'romanji' ? 'selected' : ''}>Romaji</option>
                            </select>
                        </label>
                    </div>

                    <div class="flex flex-wrap items-center gap-2">
                        ${resolved.hasCustom ? `
                            <button type="button" onclick="app.resetMasterCustomOrder('${UIModule.escapeHTML(fr.id)}')" class="px-2.5 py-1.5 rounded-xl text-[11px] font-semibold bg-amber-500/15 hover:bg-amber-500/25 text-amber-300 border border-amber-500/30">
                                <i class="fa-solid fa-rotate-left mr-1"></i> Reset Custom Order
                            </button>
                        ` : ''}
                    </div>
                </div>

                <div class="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-800/80">
                    <div class="flex flex-wrap items-center gap-1.5">
                        ${[
                            ['all', `All (${progress.totalEntries})`],
                            ['missing', `Missing Anime (${progress.missingEntries})`],
                            ['saved', `Saved (${progress.savedEntries})`],
                            ['essential', `Essential (${progress.essentialTotal})`]
                        ].map(([k, lbl]) => `
                            <button type="button" onclick="app.setMasterEntryFilter('${UIModule.escapeHTML(fr.id)}', '${k}')" class="px-2.5 py-1 rounded-lg text-[11px] font-bold transition-colors ${entryFilter === k ? 'bg-cyber-cyan text-slate-950' : 'bg-slate-950 text-slate-400 hover:text-white border border-slate-800'}">${lbl}</button>
                        `).join('')}
                    </div>

                    <div class="flex flex-wrap items-center gap-3 text-xs text-slate-400">
                        <label class="flex items-center gap-1.5 cursor-pointer">
                            <input type="checkbox" ${hideOptional ? 'checked' : ''} onchange="app.toggleMasterPrefFlag('${UIModule.escapeHTML(fr.id)}', 'hideOptional', this.checked)" class="rounded bg-slate-900 border-slate-700 text-cyber-cyan cursor-pointer">
                            <span>Hide Optional</span>
                        </label>
                        <label class="flex items-center gap-1.5 cursor-pointer">
                            <input type="checkbox" ${hideRecaps ? 'checked' : ''} onchange="app.toggleMasterPrefFlag('${UIModule.escapeHTML(fr.id)}', 'hideRecaps', this.checked)" class="rounded bg-slate-900 border-slate-700 text-cyber-cyan cursor-pointer">
                            <span>Hide Recaps</span>
                        </label>
                    </div>
                </div>
            </div>

            <!-- Timeline Entries -->
            <div class="space-y-2.5 sm:space-y-3">
                ${rowsHTML}
            </div>
        `;
    },

    // Existing legacy custom franchise detail renderer (preserved for user-created custom franchises)
    renderFranchiseDetail(franc, entries, watchOrderTitleDisplayMode) {
        const container = document.getElementById('franchise-detail-container');
        if (!franc || !container) return;

        const mainEntries = franc.entries.filter(e => e.classification === 'Main story');
        const extraEntries = franc.entries.filter(e => e.classification === 'Optional extra');
        const adaptInfo = UIModule.getAdaptationBadgeInfo(franc.adaptationStatus);
        const matchingMaster = this.findMatchingMasterFranchise(franc);

        const legacyUserIndex = this._buildUserIndex(entries);
        const renderEntryRow = (entry, idx) => {
            const linkedRec = this.matchEntryWithIndex(entry, legacyUserIndex);
            return `
                <div data-franchise-entry-id="${UIModule.escapeHTML(entry.id)}" draggable="true" ondragstart="app.startFranchiseEntryDrag(event, '${franc.id}', '${entry.id}')" ondragend="this.classList.remove('opacity-50')" ondragover="app.allowFranchiseEntryDrop(event)" ondrop="app.dropFranchiseEntry(event, '${franc.id}', '${entry.id}')" class="franchise-entry-row glass-card bg-slate-900/90 rounded-2xl p-3 sm:p-4 flex flex-col md:flex-row items-stretch md:items-center justify-between gap-3 sm:gap-4 border border-slate-800 w-full min-w-0">
                    <div class="flex items-start sm:items-center gap-2.5 sm:gap-4 min-w-0 w-full md:w-auto flex-1">
                        <div class="flex flex-col items-center justify-center bg-slate-950 w-7 h-12 sm:w-8 sm:h-14 rounded-xl border border-slate-800 text-xs font-black text-brand-400 shrink-0">#${idx + 1}</div>
                        <img src="${UIModule.escapeHTML(linkedRec?.coverUrl || entry.coverUrl || UIModule.SVG_POSTER_FALLBACK)}" alt="${UIModule.escapeHTML(entry.titleEnglish || entry.title || '')}" width="56" height="80" loading="lazy" decoding="async" onerror="this.onerror=null;this.src='${UIModule.SVG_POSTER_FALLBACK}';" class="w-12 h-16 sm:w-14 sm:h-20 object-cover rounded-xl bg-slate-950 border border-slate-800 shrink-0">
                        <div class="min-w-0 flex-1 space-y-1">
                            <h4 class="text-xs sm:text-sm font-bold text-white line-clamp-2 leading-tight break-words">${UIModule.escapeHTML(this.getWatchOrderDisplayTitle(entry, linkedRec, watchOrderTitleDisplayMode))}</h4>
                            <div class="flex flex-wrap items-center gap-1.5 text-[10px] sm:text-xs text-slate-400">
                                ${entry.seasonInfo ? `<span class="px-1.5 py-0.5 rounded text-[9px] sm:text-[10px] font-bold bg-slate-950 border border-slate-800 text-slate-300 uppercase">${UIModule.escapeHTML(entry.seasonInfo)}</span>` : ''}
                                <span>${entry.totalProgress ? `${entry.totalProgress} eps` : 'Ongoing'}</span>
                            </div>
                            <div class="flex flex-wrap items-center gap-1.5 pt-1">
                                <select onchange="app.updateFranchiseEntryClassification('${franc.id}', '${entry.id}', this.value)" class="bg-slate-950 border border-slate-800 text-[10px] sm:text-[11px] text-slate-200 rounded-lg px-2 py-1 outline-none cursor-pointer">
                                    <option value="Main story" ${entry.classification === 'Main story' ? 'selected' : ''}>Main Order</option>
                                    <option value="Optional extra" ${entry.classification === 'Optional extra' ? 'selected' : ''}>Extra</option>
                                </select>
                                <select onchange="app.setFranchiseEntryTitleOverride('${franc.id}', '${entry.id}', this.value)" class="bg-slate-950 border border-slate-800 text-[10px] sm:text-[11px] text-slate-300 rounded-lg px-2 py-1 outline-none cursor-pointer">
                                    <option value="global" ${(entry.watchOrderTitleOverride || 'global') === 'global' ? 'selected' : ''}>Global</option>
                                    <option value="english" ${entry.watchOrderTitleOverride === 'english' ? 'selected' : ''}>ENG</option>
                                    <option value="romanji" ${entry.watchOrderTitleOverride === 'romanji' ? 'selected' : ''}>ROM</option>
                                </select>
                            </div>
                        </div>
                    </div>
                    <div class="flex flex-row md:flex-col items-center md:items-end justify-between gap-2 border-t md:border-t-0 pt-2.5 md:pt-0 border-slate-800/80 shrink-0">
                        ${linkedRec ? `
                            <div class="bg-emerald-500/10 border border-emerald-500/30 px-2.5 py-1 rounded-xl text-[11px] text-emerald-300 flex items-center gap-2">
                                <span><i class="fa-solid fa-check-circle mr-1"></i>${linkedRec.currentProgress}/${linkedRec.totalProgress || '∞'}</span>
                                <button onclick="app.incrementProgress('${linkedRec.id}', event)" class="px-2 py-0.5 bg-emerald-600 hover:bg-emerald-500 text-white rounded-lg text-[10px] font-bold">+1</button>
                            </div>
                        ` : `
                            <button onclick="app.linkFranchiseEntryToCollection('${franc.id}', '${entry.id}')" class="bg-slate-950 hover:bg-slate-800 text-brand-300 border border-brand-500/30 px-2.5 py-1.5 rounded-xl text-xs font-semibold flex items-center gap-1.5"><i class="fa-solid fa-link text-[10px]"></i> Link Collection</button>
                        `}
                        <div class="flex items-center gap-1 bg-slate-950 p-1 rounded-xl border border-slate-800">
                            <button onclick="app.moveFranchiseEntryOrder('${franc.id}', '${entry.id}', 'up')" class="w-8 h-8 flex items-center justify-center text-slate-400 hover:text-white rounded-lg hover:bg-slate-800"><i class="fa-solid fa-chevron-up text-xs"></i></button>
                            <button onclick="app.moveFranchiseEntryOrder('${franc.id}', '${entry.id}', 'down')" class="w-8 h-8 flex items-center justify-center text-slate-400 hover:text-white rounded-lg hover:bg-slate-800"><i class="fa-solid fa-chevron-down text-xs"></i></button>
                            <button onclick="app.removeEntryFromFranchise('${franc.id}', '${entry.id}')" class="w-8 h-8 flex items-center justify-center text-rose-400 hover:text-rose-300 rounded-lg hover:bg-rose-950/40"><i class="fa-solid fa-xmark text-xs"></i></button>
                        </div>
                    </div>
                </div>
            `;
        };

        container.innerHTML = `
            <div class="flex flex-col sm:flex-row sm:items-center justify-between glass-card p-3.5 sm:p-4 rounded-2xl gap-3">
                <div class="flex items-center gap-3">
                    <button onclick="app.closeFranchiseDetail()" class="p-2.5 rounded-xl bg-slate-900 border border-slate-800 text-slate-300 hover:text-white shrink-0"><i class="fa-solid fa-arrow-left"></i></button>
                    <div class="min-w-0">
                        <div class="flex flex-wrap items-center gap-1.5 sm:gap-2">
                            <h3 class="text-sm sm:text-lg font-extrabold text-white leading-tight">${UIModule.escapeHTML(franc.name)}</h3>
                            <span class="px-2 py-0.5 rounded text-[9px] sm:text-[10px] font-semibold border ${adaptInfo.class}">${adaptInfo.text}</span>
                        </div>
                        <p class="text-[11px] sm:text-xs text-slate-400 mt-0.5">${franc.entries.length} entries · Custom Saved Order</p>
                    </div>
                </div>
                <div class="flex flex-wrap items-center gap-1.5 sm:gap-2">
                    ${matchingMaster ? `<button onclick="app.openFranchiseDetail('${UIModule.escapeHTML(matchingMaster.id)}')" class="px-3 py-1.5 bg-indigo-600/80 hover:bg-indigo-500 text-white rounded-xl text-xs font-bold"><i class="fa-solid fa-book-bookmark mr-1"></i> Open Master Order</button>` : ''}
                    <button onclick="app.openAddFranchiseEntryModal('${franc.id}')" class="px-3 py-1.5 bg-gradient-to-r from-cyber-cyan to-brand-500 text-slate-950 rounded-xl text-xs font-bold"><i class="fa-solid fa-plus mr-1"></i> Add Title</button>
                    <button onclick="app.openEditFranchiseModal('${franc.id}')" class="px-2.5 py-1.5 bg-slate-900 text-slate-200 border border-slate-700 rounded-xl text-xs font-semibold">Edit</button>
                    <button onclick="app.deleteFranchise('${franc.id}', event)" class="px-2.5 py-1.5 bg-rose-950/40 text-rose-300 border border-rose-900/40 rounded-xl text-xs font-semibold">Delete</button>
                </div>
            </div>
            <div class="space-y-3">
                <h4 class="text-xs sm:text-sm font-bold text-cyber-cyan uppercase tracking-wider"><i class="fa-solid fa-play mr-1"></i> Main Watch Order (${mainEntries.length})</h4>
                <div class="space-y-2.5">${mainEntries.length ? mainEntries.map((e, i) => renderEntryRow(e, i)).join('') : `<p class="text-xs text-slate-500 italic p-3 glass-card rounded-xl">No main watch order titles added yet.</p>`}</div>
            </div>
            <div class="space-y-3 pt-2">
                <h4 class="text-xs sm:text-sm font-bold text-amber-400 uppercase tracking-wider"><i class="fa-solid fa-gift mr-1"></i> Optional Extras (${extraEntries.length})</h4>
                <div class="space-y-2.5">${extraEntries.length ? extraEntries.map((e, i) => renderEntryRow(e, mainEntries.length + i)).join('') : `<p class="text-xs text-slate-500 italic p-3 glass-card rounded-xl">No optional extras added.</p>`}</div>
            </div>
        `;
    }
};

window.FranchiseModule = FranchiseModule;
