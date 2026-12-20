import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

export const DATA_DIR = path.resolve(
    (process.env.DATA_DIR || '').trim() || path.resolve(process.cwd(), 'data')
);
export const MASTER_DB_FILE = path.resolve(DATA_DIR, 'master-watch-orders.json');

export type EntryRole = 'essential' | 'optional' | 'recap' | 'side_story';
export type VerificationStatus = 'verified_chiaki' | 'curated_baseline' | 'manual_import' | 'incomplete';

export interface SourceRef {
    label: string;
    url: string;
}

export interface ExternalIds {
    mal: string | null;
    anilist: string | null;
    kitsu: string | null;
}

export interface MasterEntryRecord {
    entryId: string;
    franchiseId: string;
    key: string;
    titles: {
        english: string;
        romanji: string;
        japanese: string;
        alternatives: string[];
    };
    externalIds: ExternalIds;
    year: number | null;
    releaseDate: string;
    format: string;
    episodes: number | null;
    durationMinutes: number | null;
    role: EntryRole;
    relation: string;
    note: string;
    watchOrderPosition: number;
    coverUrl: string;
    sourceUrl: string;
    dataSource: 'chiaki' | 'curated' | 'manual';
}

export interface MasterFranchiseRecord {
    id: string;
    name: string;
    alternativeNames: string[];
    description: string;
    chiakiGroupId: string | null;
    chiakiCategories: string[];
    adaptationStatus: string;
    adaptationNotes: string;
    accent: string;
    secondary: string;
    coverUrl: string;
    fallbackCover: string;
    sourceReferences: SourceRef[];
    sourceUrl: string;
    dataSource: 'chiaki' | 'curated' | 'manual';
    verificationStatus: VerificationStatus;
    incompleteReason: string | null;
    lastVerifiedDate: string;
    importedAt: string;
    entries: MasterEntryRecord[];
    orders: Record<string, string[]>;
}

interface PersistedDBFile {
    schemaVersion: number;
    lastUpdatedAt: string;
    franchises: Record<string, MasterFranchiseRecord>;
}

export interface UserMatchItem {
    id: string;
    malId?: string | null;
    anilistId?: string | null;
    kitsuId?: string | null;
    titles?: string[];
}

export interface UpsertResult {
    added: boolean;
    updated: boolean;
    skipped: boolean;
    entriesAdded: number;
    entriesUpdated: number;
    duplicatesSkipped: number;
}

const SAFE_URL_RE = /^https?:\/\//i;
const VALID_ROLES = new Set<string>(['essential', 'optional', 'recap', 'side_story']);

export function sanitizeUrl(url: unknown): string {
    const str = String(url || '').trim();
    if (!str) return '';
    if (SAFE_URL_RE.test(str)) return str;
    return '';
}

export function normalizeTitle(str: unknown): string {
    return String(str || '')
        .toLowerCase()
        .normalize('NFKD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/[^a-z0-9\s]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
}

export function normalizeKeyExact(str: unknown): string[] {
    const raw = String(str || '').trim();
    if (!raw) return [];
    const out: string[] = [];
    if (/[^\x00-\x7F]/.test(raw)) {
        out.push(raw.toLowerCase().replace(/\s+/g, ''));
    }
    const norm = normalizeTitle(raw);
    if (norm) out.push(norm);
    return out;
}

export function makeFallbackSvg(title: string, accent = '#06b6d4', secondary = '#6366f1'): string {
    const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
    const clean = String(title || 'Anime Franchise').slice(0, 28);
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="320" height="480" viewBox="0 0 320 480">
<defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="#0f172a"/><stop offset="55%" stop-color="${esc(secondary)}" stop-opacity="0.35"/><stop offset="100%" stop-color="#020617"/></linearGradient></defs>
<rect width="320" height="480" fill="url(#g)"/>
<rect x="18" y="18" width="284" height="444" rx="18" fill="none" stroke="${esc(accent)}" stroke-opacity="0.45" stroke-width="2"/>
<text x="160" y="218" fill="${esc(accent)}" font-family="system-ui,sans-serif" font-size="13" font-weight="700" text-anchor="middle" letter-spacing="2">WATCH ORDER</text>
<text x="160" y="256" fill="#f8fafc" font-family="system-ui,sans-serif" font-size="20" font-weight="800" text-anchor="middle">${esc(clean)}</text>
</svg>`;
    return `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`;
}

function slugify(str: string): string {
    return String(str || 'item')
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, 60) || 'item';
}

function ensureDataDir(): void {
    if (!fs.existsSync(DATA_DIR)) {
        fs.mkdirSync(DATA_DIR, { recursive: true });
    }
}

class MasterDatabaseStore {
    private franchises = new Map<string, MasterFranchiseRecord>();
    private byChiakiGroup = new Map<string, string>();
    private byMalId = new Map<string, Set<string>>();
    private byAnilistId = new Map<string, Set<string>>();
    private byKitsuId = new Map<string, Set<string>>();
    private byTitle = new Map<string, Set<string>>();
    private lastUpdatedAt = new Date().toISOString();
    private initialized = false;
    private saveTimer: ReturnType<typeof setTimeout> | null = null;
    private dirty = false;
    private _statsCache: {
        totalFranchises: number;
        totalEntries: number;
        verifiedChiaki: number;
        curatedBaseline: number;
        manualImports: number;
        incompleteCount: number;
        entriesWithMalId: number;
        entriesWithAnilistId: number;
        lastUpdatedAt: string;
        storageBytes: number;
        sourceLimitation: string;
    } | null = null;

    init(): void {
        if (this.initialized) return;
        this.initialized = true;
        ensureDataDir();

        if (fs.existsSync(MASTER_DB_FILE)) {
            try {
                const raw = fs.readFileSync(MASTER_DB_FILE, 'utf8');
                const parsed = JSON.parse(raw) as Partial<PersistedDBFile>;
                if (parsed.franchises && typeof parsed.franchises === 'object') {
                    for (const [id, fr] of Object.entries(parsed.franchises)) {
                        if (fr && typeof fr === 'object' && fr.id && fr.name) {
                            this.franchises.set(id, fr);
                        }
                    }
                    if (typeof parsed.lastUpdatedAt === 'string') {
                        this.lastUpdatedAt = parsed.lastUpdatedAt;
                    }
                }
            } catch (err) {
                console.error('Failed to read master-watch-orders.json; starting with baseline seed:', err);
            }
        }

        // Seed baseline 30 curated franchises if DB is empty (never overwrites existing records)
        if (this.franchises.size === 0) {
            this.seedCuratedBaseline();
            this.saveSync();
        }

        this.rebuildIndexes();
    }

    private seedCuratedBaseline(): void {
        const baselinePath = path.resolve(process.cwd(), 'js', 'watch-order-db.js');
        if (!fs.existsSync(baselinePath)) return;
        try {
            const code = fs.readFileSync(baselinePath, 'utf8');
            const sandbox: Record<string, unknown> = {
                console,
                encodeURIComponent,
                Date, Math, Array, Object, String, Number, Boolean, RegExp, Set, Map, JSON
            };
            sandbox.window = sandbox;
            vm.createContext(sandbox);
            vm.runInContext(code, sandbox, { filename: 'watch-order-db.js' });
            const db = sandbox.WatchOrderDB as {
                exportMasterDBJSON?: () => { franchises?: Array<Record<string, unknown>> };
                LAST_VERIFIED_DATE?: string;
            } | undefined;
            if (!db || typeof db.exportMasterDBJSON !== 'function') return;
            const exported = db.exportMasterDBJSON();
            const list = Array.isArray(exported.franchises) ? exported.franchises : [];
            const now = new Date().toISOString();

            for (const rawFr of list) {
                const frId = String(rawFr.id || '').trim();
                const frName = String(rawFr.name || '').trim();
                if (!frId || !frName) continue;

                const rawEntries = Array.isArray(rawFr.entries) ? rawFr.entries : [];
                const keyToEntryId = new Map<string, string>();
                const entries: MasterEntryRecord[] = [];

                rawEntries.forEach((rawE: Record<string, unknown>, idx: number) => {
                    const key = String(rawE.key || slugify(String(rawE.title || idx)));
                    const entryId = `${frId}::${key}`;
                    keyToEntryId.set(key, entryId);
                    const ext = (rawE.externalIds && typeof rawE.externalIds === 'object')
                        ? (rawE.externalIds as Record<string, unknown>)
                        : {};
                    const mal = ext.mal ? String(ext.mal) : null;
                    const anilist = ext.anilist ? String(ext.anilist) : null;
                    const kitsu = ext.kitsu ? String(ext.kitsu) : null;
                    const title = String(rawE.title || 'Unknown Title');
                    const roleStr = String(rawE.role || 'essential');
                    entries.push({
                        entryId,
                        franchiseId: frId,
                        key,
                        titles: {
                            english: title,
                            romanji: String(rawE.romaji || title),
                            japanese: String(rawE.japanese || ''),
                            alternatives: Array.isArray(rawE.aliases) ? rawE.aliases.map(a => String(a)) : []
                        },
                        externalIds: { mal, anilist, kitsu },
                        year: typeof rawE.year === 'number' ? rawE.year : null,
                        releaseDate: rawE.year ? String(rawE.year) : '',
                        format: String(rawE.format || 'TV Series'),
                        episodes: typeof rawE.episodes === 'number' ? rawE.episodes : null,
                        durationMinutes: null,
                        role: (VALID_ROLES.has(roleStr) ? roleStr : 'essential') as EntryRole,
                        relation: String(rawE.relation || ''),
                        note: String(rawE.note || ''),
                        watchOrderPosition: idx + 1,
                        coverUrl: sanitizeUrl(rawE.coverUrl),
                        sourceUrl: mal ? `https://myanimelist.net/anime/${mal}` : '',
                        dataSource: 'curated'
                    });
                });

                const rawOrders = (rawFr.orders && typeof rawFr.orders === 'object')
                    ? (rawFr.orders as Record<string, unknown>)
                    : {};
                const orders: Record<string, string[]> = {};
                for (const [oKey, ids] of Object.entries(rawOrders)) {
                    if (Array.isArray(ids)) {
                        const mapped = ids
                            .map(k => keyToEntryId.get(String(k)) || (String(k).includes('::') ? String(k) : `${frId}::${String(k)}`))
                            .filter(eid => entries.some(e => e.entryId === eid));
                        if (mapped.length > 0) orders[oKey] = mapped;
                    }
                }

                const refs: SourceRef[] = Array.isArray(rawFr.sourceReferences)
                    ? rawFr.sourceReferences
                        .filter((r: unknown): r is Record<string, unknown> => !!r && typeof r === 'object')
                        .map(r => ({ label: String(r.label || 'Source'), url: sanitizeUrl(r.url) }))
                        .filter(r => r.url)
                    : [];

                const record: MasterFranchiseRecord = {
                    id: frId,
                    name: frName,
                    alternativeNames: Array.isArray(rawFr.alternativeNames) ? rawFr.alternativeNames.map(String) : [],
                    description: String(rawFr.description || ''),
                    chiakiGroupId: null,
                    chiakiCategories: [],
                    adaptationStatus: String(rawFr.adaptationStatus || ''),
                    adaptationNotes: String(rawFr.adaptationNotes || ''),
                    accent: '#06b6d4',
                    secondary: '#6366f1',
                    coverUrl: '',
                    fallbackCover: makeFallbackSvg(frName),
                    sourceReferences: refs,
                    sourceUrl: refs[0]?.url || '',
                    dataSource: 'curated',
                    verificationStatus: 'curated_baseline',
                    incompleteReason: null,
                    lastVerifiedDate: String(rawFr.lastVerifiedDate || db.LAST_VERIFIED_DATE || now.slice(0, 10)),
                    importedAt: now,
                    entries,
                    orders
                };
                this.franchises.set(frId, record);
            }
        } catch (err) {
            console.error('Could not seed curated baseline franchises:', err);
        }
    }

    private addToIndex(map: Map<string, Set<string>>, key: string | null, franchiseId: string): void {
        if (!key) return;
        let set = map.get(key);
        if (!set) {
            set = new Set<string>();
            map.set(key, set);
        }
        set.add(franchiseId);
    }

    private rebuildIndexes(): void {
        this.byChiakiGroup.clear();
        this.byMalId.clear();
        this.byAnilistId.clear();
        this.byKitsuId.clear();
        this.byTitle.clear();
        for (const fr of this.franchises.values()) {
            this.indexFranchise(fr);
        }
        this._statsCache = null;
    }

    private indexFranchise(fr: MasterFranchiseRecord): void {
        if (fr.chiakiGroupId) {
            this.byChiakiGroup.set(String(fr.chiakiGroupId), fr.id);
        }
        for (const e of fr.entries) {
            if (e.externalIds?.mal) this.addToIndex(this.byMalId, String(e.externalIds.mal), fr.id);
            if (e.externalIds?.anilist) this.addToIndex(this.byAnilistId, String(e.externalIds.anilist), fr.id);
            if (e.externalIds?.kitsu) this.addToIndex(this.byKitsuId, String(e.externalIds.kitsu), fr.id);

            const allTitles = [
                e.titles.english,
                e.titles.romanji,
                e.titles.japanese,
                ...(e.titles.alternatives || [])
            ];
            for (const t of allTitles) {
                for (const key of normalizeKeyExact(t)) {
                    this.addToIndex(this.byTitle, key, fr.id);
                }
            }
        }
    }

    private scheduleSave(): void {
        this.dirty = true;
        if (this.saveTimer) return;
        this.saveTimer = setTimeout(() => {
            this.saveTimer = null;
            if (this.dirty) this.saveSync();
        }, 600);
    }

    saveSync(): void {
        this.init();
        ensureDataDir();
        const obj: Record<string, MasterFranchiseRecord> = {};
        for (const [id, fr] of this.franchises.entries()) {
            obj[id] = fr;
        }
        const payload: PersistedDBFile = {
            schemaVersion: 3,
            lastUpdatedAt: this.lastUpdatedAt,
            franchises: obj
        };
        const tmpPath = `${MASTER_DB_FILE}.tmp`;
        fs.writeFileSync(tmpPath, JSON.stringify(payload), 'utf8');
        fs.renameSync(tmpPath, MASTER_DB_FILE);
        this.dirty = false;
        this._statsCache = null;
    }

    hasChiakiGroup(groupId: string): boolean {
        this.init();
        return this.byChiakiGroup.has(String(groupId));
    }

    getByChiakiGroup(groupId: string): MasterFranchiseRecord | null {
        this.init();
        const id = this.byChiakiGroup.get(String(groupId));
        return id ? (this.franchises.get(id) || null) : null;
    }

    getFranchise(id: string): MasterFranchiseRecord | null {
        this.init();
        return this.franchises.get(id) || this.getByChiakiGroup(id);
    }

    getStats(): {
        totalFranchises: number;
        totalEntries: number;
        verifiedChiaki: number;
        curatedBaseline: number;
        manualImports: number;
        incompleteCount: number;
        entriesWithMalId: number;
        entriesWithAnilistId: number;
        lastUpdatedAt: string;
        storageBytes: number;
        sourceLimitation: string;
    } {
        this.init();
        if (this._statsCache) return this._statsCache;

        let totalEntries = 0;
        let verifiedChiaki = 0;
        let curatedBaseline = 0;
        let manualImports = 0;
        let incompleteCount = 0;
        let entriesWithMalId = 0;
        let entriesWithAnilistId = 0;

        for (const fr of this.franchises.values()) {
            totalEntries += fr.entries.length;
            if (fr.verificationStatus === 'verified_chiaki') verifiedChiaki++;
            else if (fr.verificationStatus === 'curated_baseline') curatedBaseline++;
            else if (fr.verificationStatus === 'manual_import') manualImports++;
            else if (fr.verificationStatus === 'incomplete') incompleteCount++;

            for (const e of fr.entries) {
                if (e.externalIds?.mal) entriesWithMalId++;
                if (e.externalIds?.anilist) entriesWithAnilistId++;
            }
        }

        let storageBytes = 0;
        try {
            if (fs.existsSync(MASTER_DB_FILE)) {
                storageBytes = fs.statSync(MASTER_DB_FILE).size;
            }
        } catch {
            storageBytes = 0;
        }

        this._statsCache = {
            totalFranchises: this.franchises.size,
            totalEntries,
            verifiedChiaki,
            curatedBaseline,
            manualImports,
            incompleteCount,
            entriesWithMalId,
            entriesWithAnilistId,
            lastUpdatedAt: this.lastUpdatedAt,
            storageBytes,
            sourceLimitation: 'Chiaki does not provide a public API or a complete index of all anime franchises. Automated discovery covers all pages of Chiaki’s public "popular" and "large" group listings, plus on-demand lookup by group ID or MyAnimeList ID and manual JSON/CSV imports.'
        };
        return this._statsCache;
    }

    listFranchises(opts: {
        page?: number;
        limit?: number;
        q?: string;
        source?: string;
        verification?: string;
    }): {
        page: number;
        limit: number;
        total: number;
        totalPages: number;
        items: Array<{
            id: string;
            name: string;
            chiakiGroupId: string | null;
            chiakiCategories: string[];
            entryCount: number;
            orderTypes: string[];
            dataSource: string;
            verificationStatus: string;
            incompleteReason: string | null;
            lastVerifiedDate: string;
            sourceUrl: string;
            coverUrl: string;
            fallbackCover: string;
        }>;
    } {
        this.init();
        const page = Math.max(1, Number(opts.page) || 1);
        const limit = Math.min(100, Math.max(1, Number(opts.limit) || 24));
        const q = normalizeTitle(opts.q || '');
        const source = String(opts.source || '').trim();
        const verification = String(opts.verification || '').trim();

        const filtered: MasterFranchiseRecord[] = [];
        for (const fr of this.franchises.values()) {
            if (source && fr.dataSource !== source) continue;
            if (verification && fr.verificationStatus !== verification) continue;
            if (q) {
                const matchName = normalizeTitle(fr.name).includes(q)
                    || (fr.chiakiGroupId && String(fr.chiakiGroupId).includes(q))
                    || fr.alternativeNames.some(a => normalizeTitle(a).includes(q))
                    || fr.entries.some(e =>
                        normalizeTitle(e.titles.english).includes(q)
                        || normalizeTitle(e.titles.romanji).includes(q)
                        || (e.externalIds?.mal && String(e.externalIds.mal) === q)
                    );
                if (!matchName) continue;
            }
            filtered.push(fr);
        }

        filtered.sort((a, b) => {
            if (a.entries.length !== b.entries.length) return b.entries.length - a.entries.length;
            return a.name.localeCompare(b.name);
        });

        const total = filtered.length;
        const totalPages = Math.max(1, Math.ceil(total / limit));
        const safePage = Math.min(page, totalPages);
        const start = (safePage - 1) * limit;
        const slice = filtered.slice(start, start + limit);

        return {
            page: safePage,
            limit,
            total,
            totalPages,
            items: slice.map(fr => ({
                id: fr.id,
                name: fr.name,
                chiakiGroupId: fr.chiakiGroupId,
                chiakiCategories: fr.chiakiCategories,
                entryCount: fr.entries.length,
                orderTypes: Object.keys(fr.orders),
                dataSource: fr.dataSource,
                verificationStatus: fr.verificationStatus,
                incompleteReason: fr.incompleteReason,
                lastVerifiedDate: fr.lastVerifiedDate,
                sourceUrl: fr.sourceUrl,
                coverUrl: fr.coverUrl || fr.entries.find(e => e.coverUrl)?.coverUrl || '',
                fallbackCover: fr.fallbackCover || makeFallbackSvg(fr.name)
            }))
        };
    }

    matchUserLibrary(items: UserMatchItem[]): {
        matchedFranchises: Array<{
            id: string;
            franchise: MasterFranchiseRecord;
            matchedBy: string[];
        }>;
    } {
        this.init();
        const hitMap = new Map<string, Set<string>>();

        const recordHit = (frId: string, reason: string) => {
            let set = hitMap.get(frId);
            if (!set) {
                set = new Set<string>();
                hitMap.set(frId, set);
            }
            set.add(reason);
        };

        for (const item of items) {
            if (!item || typeof item !== 'object') continue;
            if (item.malId) {
                const hits = this.byMalId.get(String(item.malId).trim());
                if (hits) hits.forEach(fid => recordHit(fid, `mal:${item.malId}`));
            }
            if (item.anilistId) {
                const hits = this.byAnilistId.get(String(item.anilistId).trim());
                if (hits) hits.forEach(fid => recordHit(fid, `anilist:${item.anilistId}`));
            }
            if (item.kitsuId) {
                const hits = this.byKitsuId.get(String(item.kitsuId).trim());
                if (hits) hits.forEach(fid => recordHit(fid, `kitsu:${item.kitsuId}`));
            }
            if (Array.isArray(item.titles)) {
                for (const t of item.titles) {
                    for (const key of normalizeKeyExact(t)) {
                        const hits = this.byTitle.get(key);
                        if (hits) hits.forEach(fid => recordHit(fid, `title:${key}`));
                    }
                }
            }
        }

        const matchedFranchises: Array<{
            id: string;
            franchise: MasterFranchiseRecord;
            matchedBy: string[];
        }> = [];
        for (const [frId, reasons] of hitMap.entries()) {
            const fr = this.franchises.get(frId);
            if (fr) {
                matchedFranchises.push({
                    id: fr.id,
                    franchise: fr,
                    matchedBy: Array.from(reasons).slice(0, 5)
                });
            }
        }

        return { matchedFranchises };
    }

    upsertFranchise(incoming: MasterFranchiseRecord, opts: { updateExisting?: boolean; flushNow?: boolean } = {}): UpsertResult {
        this.init();
        const updateExisting = opts.updateExisting !== false;

        // Deduplicate by Chiaki group ID first, then explicit franchise ID
        let existingId: string | undefined;
        if (incoming.chiakiGroupId && this.byChiakiGroup.has(incoming.chiakiGroupId)) {
            existingId = this.byChiakiGroup.get(incoming.chiakiGroupId);
        } else if (this.franchises.has(incoming.id)) {
            existingId = incoming.id;
        }

        const existing = existingId ? this.franchises.get(existingId) : undefined;
        if (existing && !updateExisting) {
            return {
                added: false,
                updated: false,
                skipped: true,
                entriesAdded: 0,
                entriesUpdated: 0,
                duplicatesSkipped: incoming.entries.length
            };
        }

        const now = new Date().toISOString();

        if (!existing) {
            // Ensure unique entry IDs inside new franchise
            const seenKeys = new Set<string>();
            const dedupEntries: MasterEntryRecord[] = [];
            let duplicatesSkipped = 0;

            for (const entry of incoming.entries) {
                const stableKey = entry.externalIds?.mal ? `mal:${entry.externalIds.mal}` : entry.entryId;
                if (seenKeys.has(stableKey)) {
                    duplicatesSkipped++;
                    continue;
                }
                seenKeys.add(stableKey);
                dedupEntries.push({
                    ...entry,
                    franchiseId: incoming.id,
                    coverUrl: sanitizeUrl(entry.coverUrl),
                    sourceUrl: sanitizeUrl(entry.sourceUrl)
                });
            }

            const validIds = new Set(dedupEntries.map(e => e.entryId));
            const cleanOrders: Record<string, string[]> = {};
            for (const [k, list] of Object.entries(incoming.orders || {})) {
                const filtered = Array.from(new Set(list.filter(id => validIds.has(id))));
                if (filtered.length > 0) cleanOrders[k] = filtered;
            }
            if (Object.keys(cleanOrders).length === 0 && dedupEntries.length > 0) {
                cleanOrders.broadcast = dedupEntries.map(e => e.entryId);
            }

            const fr: MasterFranchiseRecord = {
                ...incoming,
                coverUrl: sanitizeUrl(incoming.coverUrl) || dedupEntries.find(e => e.coverUrl)?.coverUrl || '',
                fallbackCover: incoming.fallbackCover || makeFallbackSvg(incoming.name, incoming.accent, incoming.secondary),
                sourceUrl: sanitizeUrl(incoming.sourceUrl),
                sourceReferences: (incoming.sourceReferences || [])
                    .map(r => ({ label: String(r.label || 'Source'), url: sanitizeUrl(r.url) }))
                    .filter(r => r.url),
                importedAt: now,
                lastVerifiedDate: incoming.lastVerifiedDate || now.slice(0, 10),
                entries: dedupEntries,
                orders: cleanOrders
            };

            this.franchises.set(fr.id, fr);
            this.indexFranchise(fr);
            this._statsCache = null;
            this.lastUpdatedAt = now;
            if (opts.flushNow) this.saveSync();
            else this.scheduleSave();

            return {
                added: true,
                updated: false,
                skipped: false,
                entriesAdded: dedupEntries.length,
                entriesUpdated: 0,
                duplicatesSkipped
            };
        }

        // Merge into existing franchise without duplicating entries or losing richer metadata
        const entryByMal = new Map<string, MasterEntryRecord>();
        const entryById = new Map<string, MasterEntryRecord>();
        for (const e of existing.entries) {
            entryById.set(e.entryId, e);
            if (e.externalIds?.mal) entryByMal.set(String(e.externalIds.mal), e);
        }

        let entriesAdded = 0;
        let entriesUpdated = 0;
        let duplicatesSkipped = 0;
        const incomingIdMap = new Map<string, string>(); // maps incoming entryId -> merged entryId

        for (const inEntry of incoming.entries) {
            const match = (inEntry.externalIds?.mal && entryByMal.get(String(inEntry.externalIds.mal)))
                || entryById.get(inEntry.entryId);

            if (match) {
                incomingIdMap.set(inEntry.entryId, match.entryId);
                const mergedAlts = Array.from(new Set([...(match.titles.alternatives || []), ...(inEntry.titles.alternatives || [])].filter(Boolean)));
                match.titles = {
                    english: match.titles.english || inEntry.titles.english,
                    romanji: inEntry.titles.romanji || match.titles.romanji,
                    japanese: match.titles.japanese || inEntry.titles.japanese,
                    alternatives: mergedAlts
                };
                match.externalIds = {
                    mal: match.externalIds?.mal || inEntry.externalIds?.mal || null,
                    anilist: match.externalIds?.anilist || inEntry.externalIds?.anilist || null,
                    kitsu: match.externalIds?.kitsu || inEntry.externalIds?.kitsu || null
                };
                if (!match.coverUrl && inEntry.coverUrl) match.coverUrl = sanitizeUrl(inEntry.coverUrl);
                if (!match.releaseDate && inEntry.releaseDate) match.releaseDate = inEntry.releaseDate;
                if (match.year == null && inEntry.year != null) match.year = inEntry.year;
                if (match.episodes == null && inEntry.episodes != null) match.episodes = inEntry.episodes;
                if (match.durationMinutes == null && inEntry.durationMinutes != null) match.durationMinutes = inEntry.durationMinutes;
                if (!match.relation && inEntry.relation) match.relation = inEntry.relation;
                if (!match.sourceUrl && inEntry.sourceUrl) match.sourceUrl = sanitizeUrl(inEntry.sourceUrl);
                if (inEntry.watchOrderPosition) match.watchOrderPosition = inEntry.watchOrderPosition;
                if (inEntry.format && (!match.format || match.format === 'Unknown')) match.format = inEntry.format;
                if (match.titles.english === inEntry.titles.english && match.episodes === inEntry.episodes && match.format === inEntry.format) {
                    duplicatesSkipped++;
                } else {
                    entriesUpdated++;
                }
            } else {
                const newEntry: MasterEntryRecord = {
                    ...inEntry,
                    franchiseId: existing.id,
                    coverUrl: sanitizeUrl(inEntry.coverUrl),
                    sourceUrl: sanitizeUrl(inEntry.sourceUrl)
                };
                existing.entries.push(newEntry);
                entryById.set(newEntry.entryId, newEntry);
                if (newEntry.externalIds?.mal) entryByMal.set(String(newEntry.externalIds.mal), newEntry);
                incomingIdMap.set(inEntry.entryId, newEntry.entryId);
                entriesAdded++;
            }
        }

        // Merge watch orders (preserving existing curated orders + adding Chiaki broadcast order!)
        const mergedOrders: Record<string, string[]> = { ...existing.orders };
        for (const [orderKey, list] of Object.entries(incoming.orders || {})) {
            const mapped = Array.from(new Set(
                list.map(id => incomingIdMap.get(id) || id).filter(id => entryById.has(id))
            ));
            if (mapped.length > 0) {
                mergedOrders[orderKey] = mapped;
            }
        }

        // Merge source references without duplicating URLs
        const refMap = new Map<string, SourceRef>();
        for (const r of [...existing.sourceReferences, ...(incoming.sourceReferences || [])]) {
            const safe = sanitizeUrl(r.url);
            if (safe && !refMap.has(safe)) refMap.set(safe, { label: String(r.label || 'Source'), url: safe });
        }

        const catSet = new Set([...(existing.chiakiCategories || []), ...(incoming.chiakiCategories || [])]);
        existing.chiakiGroupId = existing.chiakiGroupId || incoming.chiakiGroupId || null;
        existing.chiakiCategories = Array.from(catSet);
        existing.alternativeNames = Array.from(new Set([...(existing.alternativeNames || []), ...(incoming.alternativeNames || [])].filter(Boolean)));
        existing.sourceReferences = Array.from(refMap.values());
        if (!existing.sourceUrl && incoming.sourceUrl) existing.sourceUrl = sanitizeUrl(incoming.sourceUrl);
        if (!existing.coverUrl && incoming.coverUrl) existing.coverUrl = sanitizeUrl(incoming.coverUrl);
        existing.orders = mergedOrders;
        existing.lastVerifiedDate = incoming.lastVerifiedDate || now.slice(0, 10);
        if (incoming.verificationStatus === 'verified_chiaki' || existing.verificationStatus === 'incomplete') {
            existing.verificationStatus = incoming.verificationStatus;
            existing.incompleteReason = incoming.incompleteReason;
        }

        this.indexFranchise(existing);
        this._statsCache = null;
        this.lastUpdatedAt = now;
        if (opts.flushNow) this.saveSync();
        else this.scheduleSave();

        return {
            added: false,
            updated: true,
            skipped: false,
            entriesAdded,
            entriesUpdated,
            duplicatesSkipped
        };
    }

    deleteFranchise(id: string): boolean {
        this.init();
        const existing = this.getFranchise(id);
        if (!existing) return false;
        this.franchises.delete(existing.id);
        this.lastUpdatedAt = new Date().toISOString();
        this.rebuildIndexes();
        this.saveSync();
        return true;
    }

    importJSONPayload(payload: unknown, updateExisting = true): {
        franchisesAdded: number;
        franchisesUpdated: number;
        franchisesSkipped: number;
        entriesAdded: number;
        entriesUpdated: number;
        duplicatesSkipped: number;
    } {
        const obj = payload as Record<string, unknown> | null;
        const list = Array.isArray(obj?.franchises)
            ? (obj.franchises as Array<Record<string, unknown>>)
            : (obj?.id && obj?.name ? [obj] : Array.isArray(payload) ? (payload as Array<Record<string, unknown>>) : null);

        if (!list || list.length === 0) {
            throw new Error('JSON must contain a "franchises" array or a single franchise object with "id", "name", and "entries".');
        }

        let franchisesAdded = 0;
        let franchisesUpdated = 0;
        let franchisesSkipped = 0;
        let entriesAdded = 0;
        let entriesUpdated = 0;
        let duplicatesSkipped = 0;
        const now = new Date().toISOString();

        for (const rawFr of list) {
            if (!rawFr || typeof rawFr !== 'object') continue;
            const rawId = String(rawFr.id || (rawFr.chiakiGroupId ? `chiaki-${rawFr.chiakiGroupId}` : '')).trim();
            const rawName = String(rawFr.name || '').trim();
            if (!rawId || !rawName) continue;

            const rawEntries = Array.isArray(rawFr.entries) ? (rawFr.entries as Array<Record<string, unknown>>) : [];
            const keyToEntryId = new Map<string, string>();
            const entries: MasterEntryRecord[] = [];

            rawEntries.forEach((rawE, idx) => {
                if (!rawE || typeof rawE !== 'object') return;
                const ext = (rawE.externalIds && typeof rawE.externalIds === 'object')
                    ? (rawE.externalIds as Record<string, unknown>)
                    : {};
                const mal = ext.mal ? String(ext.mal) : (rawE.malId ? String(rawE.malId) : null);
                const anilist = ext.anilist ? String(ext.anilist) : (rawE.anilistId ? String(rawE.anilistId) : null);
                const kitsu = ext.kitsu ? String(ext.kitsu) : (rawE.kitsuId ? String(rawE.kitsuId) : null);
                const key = String(rawE.key || (mal ? `mal-${mal}` : slugify(String(rawE.title || rawE.english || idx))));
                const entryId = String(rawE.entryId || `${rawId}::${key}`);
                keyToEntryId.set(key, entryId);
                keyToEntryId.set(entryId, entryId);

                const titlesObj = (rawE.titles && typeof rawE.titles === 'object') ? (rawE.titles as Record<string, unknown>) : null;
                const engTitle = String(titlesObj?.english || rawE.title || rawE.english || 'Untitled');
                const roleStr = String(rawE.role || 'essential');

                entries.push({
                    entryId,
                    franchiseId: rawId,
                    key,
                    titles: {
                        english: engTitle,
                        romanji: String(titlesObj?.romanji || rawE.romaji || engTitle),
                        japanese: String(titlesObj?.japanese || rawE.japanese || ''),
                        alternatives: Array.isArray(titlesObj?.alternatives)
                            ? titlesObj.alternatives.map(String)
                            : Array.isArray(rawE.aliases) ? rawE.aliases.map(String) : []
                    },
                    externalIds: { mal, anilist, kitsu },
                    year: typeof rawE.year === 'number' ? rawE.year : (rawE.year ? Number(rawE.year) || null : null),
                    releaseDate: String(rawE.releaseDate || (rawE.year ? String(rawE.year) : '')),
                    format: String(rawE.format || 'Unknown'),
                    episodes: typeof rawE.episodes === 'number' ? rawE.episodes : (rawE.episodes ? Number(rawE.episodes) || null : null),
                    durationMinutes: typeof rawE.durationMinutes === 'number' ? rawE.durationMinutes : null,
                    role: (VALID_ROLES.has(roleStr) ? roleStr : 'essential') as EntryRole,
                    relation: String(rawE.relation || ''),
                    note: String(rawE.note || ''),
                    watchOrderPosition: Number(rawE.watchOrderPosition) || (idx + 1),
                    coverUrl: sanitizeUrl(rawE.coverUrl),
                    sourceUrl: sanitizeUrl(rawE.sourceUrl) || (mal ? `https://myanimelist.net/anime/${mal}` : ''),
                    dataSource: rawFr.dataSource === 'chiaki' ? 'chiaki' : 'manual'
                });
            });

            const rawOrders = (rawFr.orders && typeof rawFr.orders === 'object') ? (rawFr.orders as Record<string, unknown>) : {};
            const orders: Record<string, string[]> = {};
            for (const [k, v] of Object.entries(rawOrders)) {
                if (Array.isArray(v)) {
                    orders[k] = v.map(x => keyToEntryId.get(String(x)) || `${rawId}::${String(x)}`);
                }
            }
            if (Object.keys(orders).length === 0 && entries.length > 0) {
                orders.recommended = entries.map(e => e.entryId);
            }

            const record: MasterFranchiseRecord = {
                id: rawId,
                name: rawName,
                alternativeNames: Array.isArray(rawFr.alternativeNames) ? rawFr.alternativeNames.map(String) : [],
                description: String(rawFr.description || ''),
                chiakiGroupId: rawFr.chiakiGroupId ? String(rawFr.chiakiGroupId) : null,
                chiakiCategories: Array.isArray(rawFr.chiakiCategories) ? rawFr.chiakiCategories.map(String) : [],
                adaptationStatus: String(rawFr.adaptationStatus || ''),
                adaptationNotes: String(rawFr.adaptationNotes || ''),
                accent: '#06b6d4',
                secondary: '#6366f1',
                coverUrl: sanitizeUrl(rawFr.coverUrl),
                fallbackCover: makeFallbackSvg(rawName),
                sourceReferences: Array.isArray(rawFr.sourceReferences)
                    ? (rawFr.sourceReferences as Array<Record<string, unknown>>)
                        .map(r => ({ label: String(r.label || 'Source'), url: sanitizeUrl(r.url) }))
                        .filter(r => r.url)
                    : [],
                sourceUrl: sanitizeUrl(rawFr.sourceUrl),
                dataSource: rawFr.dataSource === 'chiaki' ? 'chiaki' : 'manual',
                verificationStatus: rawFr.dataSource === 'chiaki' ? 'verified_chiaki' : (entries.length > 0 ? 'manual_import' : 'incomplete'),
                incompleteReason: entries.length === 0 ? 'No anime entries supplied.' : null,
                lastVerifiedDate: String(rawFr.lastVerifiedDate || now.slice(0, 10)),
                importedAt: now,
                entries,
                orders
            };

            const res = this.upsertFranchise(record, { updateExisting, flushNow: false });
            if (res.added) franchisesAdded++;
            else if (res.updated) franchisesUpdated++;
            else if (res.skipped) franchisesSkipped++;
            entriesAdded += res.entriesAdded;
            entriesUpdated += res.entriesUpdated;
            duplicatesSkipped += res.duplicatesSkipped;
        }

        this.saveSync();
        return { franchisesAdded, franchisesUpdated, franchisesSkipped, entriesAdded, entriesUpdated, duplicatesSkipped };
    }

    importCSVText(csvText: string, updateExisting = true): {
        franchisesAdded: number;
        franchisesUpdated: number;
        franchisesSkipped: number;
        entriesAdded: number;
        entriesUpdated: number;
        duplicatesSkipped: number;
    } {
        const rows = parseCSV(csvText);
        if (rows.length < 2) throw new Error('CSV must include a header row and at least one data row.');
        const headers = rows[0].map(h => h.trim().toLowerCase());
        const col = (...names: string[]) => headers.findIndex(h => names.includes(h));

        const idxFrId = col('franchise_id', 'franchiseid', 'group_id', 'chiaki_group_id');
        const idxFrName = col('franchise_name', 'franchisename', 'franchise');
        const idxMal = col('mal_id', 'malid', 'myanimelist_id');
        const idxAnilist = col('anilist_id', 'anilistid');
        const idxTitle = col('title', 'anime_title', 'english_title');
        const idxAlt = col('alternative_titles', 'alt_titles', 'aliases');
        const idxPos = col('position', 'watch_order_position', 'order');
        const idxFormat = col('format', 'type');
        const idxEps = col('episodes', 'episode_count', 'eps');
        const idxDate = col('release_date', 'date', 'year');
        const idxRole = col('role');
        const idxRelation = col('relation');
        const idxSource = col('source_url', 'url');

        if (idxFrName < 0 || idxTitle < 0) {
            throw new Error('CSV must contain at least "franchise_name" and "title" columns.');
        }

        const grouped = new Map<string, { id: string; name: string; groupId: string | null; sourceUrl: string; entries: Array<Record<string, unknown>> }>();
        for (let r = 1; r < rows.length; r++) {
            const cells = rows[r];
            if (!cells || cells.every(c => !c.trim())) continue;
            const frName = (cells[idxFrName] || '').trim();
            const title = (cells[idxTitle] || '').trim();
            if (!frName || !title) continue;

            const rawGroupId = idxFrId >= 0 ? (cells[idxFrId] || '').trim() : '';
            const frId = rawGroupId
                ? (rawGroupId.startsWith('chiaki-') || rawGroupId.startsWith('fr-') ? rawGroupId : `manual-${slugify(rawGroupId)}`)
                : `manual-${slugify(frName)}`;
            const malId = idxMal >= 0 ? (cells[idxMal] || '').trim().replace(/[^\d]/g, '') : '';
            const anilistId = idxAnilist >= 0 ? (cells[idxAnilist] || '').trim().replace(/[^\d]/g, '') : '';
            const releaseDate = idxDate >= 0 ? (cells[idxDate] || '').trim() : '';
            const yearMatch = releaseDate.match(/\b(19|20)\d{2}\b/);
            const altStr = idxAlt >= 0 ? (cells[idxAlt] || '').trim() : '';
            const sourceUrl = idxSource >= 0 ? sanitizeUrl(cells[idxSource]) : '';

            let bucket = grouped.get(frId);
            if (!bucket) {
                bucket = {
                    id: frId,
                    name: frName,
                    groupId: /^\d+$/.test(rawGroupId) ? rawGroupId : null,
                    sourceUrl,
                    entries: []
                };
                grouped.set(frId, bucket);
            }
            bucket.entries.push({
                key: malId ? `mal-${malId}` : slugify(`${title}-${r}`),
                title,
                aliases: altStr ? altStr.split(/[;|]/).map(s => s.trim()).filter(Boolean) : [],
                malId: malId || null,
                anilistId: anilistId || null,
                watchOrderPosition: idxPos >= 0 ? (Number(cells[idxPos]) || bucket.entries.length + 1) : bucket.entries.length + 1,
                format: idxFormat >= 0 ? ((cells[idxFormat] || '').trim() || 'Unknown') : 'Unknown',
                episodes: idxEps >= 0 ? (Number(cells[idxEps]) || null) : null,
                releaseDate,
                year: yearMatch ? Number(yearMatch[0]) : null,
                role: idxRole >= 0 && VALID_ROLES.has((cells[idxRole] || '').trim().toLowerCase()) ? (cells[idxRole] || '').trim().toLowerCase() : 'essential',
                relation: idxRelation >= 0 ? (cells[idxRelation] || '').trim() : '',
                sourceUrl
            });
        }

        const franchises = Array.from(grouped.values()).map(g => {
            g.entries.sort((a, b) => Number(a.watchOrderPosition) - Number(b.watchOrderPosition));
            return {
                id: g.id,
                name: g.name,
                chiakiGroupId: g.groupId,
                sourceUrl: g.sourceUrl,
                sourceReferences: g.sourceUrl ? [{ label: 'Imported Source', url: g.sourceUrl }] : [],
                dataSource: 'manual',
                entries: g.entries,
                orders: { recommended: g.entries.map(e => String(e.key)) }
            };
        });

        return this.importJSONPayload({ franchises }, updateExisting);
    }

    exportAll(): {
        schemaVersion: number;
        exportedAt: string;
        stats: ReturnType<MasterDatabaseStore['getStats']>;
        franchises: MasterFranchiseRecord[];
    } {
        this.init();
        return {
            schemaVersion: 3,
            exportedAt: new Date().toISOString(),
            stats: this.getStats(),
            franchises: Array.from(this.franchises.values())
        };
    }
}

function parseCSV(text: string): string[][] {
    const rows: string[][] = [];
    let row: string[] = [];
    let cell = '';
    let inQuotes = false;
    const clean = String(text || '').replace(/^\uFEFF/, '');

    for (let i = 0; i < clean.length; i++) {
        const ch = clean[i];
        const next = clean[i + 1];
        if (inQuotes) {
            if (ch === '"' && next === '"') {
                cell += '"';
                i++;
            } else if (ch === '"') {
                inQuotes = false;
            } else {
                cell += ch;
            }
        } else {
            if (ch === '"') {
                inQuotes = true;
            } else if (ch === ',') {
                row.push(cell);
                cell = '';
            } else if (ch === '\r' && next === '\n') {
                row.push(cell);
                rows.push(row);
                row = [];
                cell = '';
                i++;
            } else if (ch === '\n' || ch === '\r') {
                row.push(cell);
                rows.push(row);
                row = [];
                cell = '';
            } else {
                cell += ch;
            }
        }
    }
    if (cell.length > 0 || row.length > 0) {
        row.push(cell);
        rows.push(row);
    }
    return rows;
}

export const masterDB = new MasterDatabaseStore();
