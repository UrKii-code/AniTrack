import fs from 'node:fs';
import path from 'node:path';
import {
    DATA_DIR,
    masterDB,
    makeFallbackSvg,
    sanitizeUrl,
    type EntryRole,
    type MasterEntryRecord,
    type MasterFranchiseRecord
} from './master-db.ts';

const CHIAKI_ORIGIN = 'https://chiaki.site';
const CHIAKI_HOST = 'chiaki.site';
const CACHE_DIR = path.resolve(DATA_DIR, 'cache');
const STATE_FILE = path.resolve(DATA_DIR, 'import-state.json');
const CACHE_TTL_MS = 1000 * 60 * 60 * 24 * 3; // 3 days
const USER_AGENT = 'AniTrack-WatchOrderImporter/1.0 (respects robots.txt and rate limits)';

export type ImporterStatus = 'idle' | 'discovering' | 'running' | 'paused' | 'completed' | 'stopped_error';

export interface DiscoveredGroup {
    groupId: string;
    name: string;
    expectedEntries: number | null;
    categories: string[];
    sourceUrl: string;
}

export interface FailedImportItem {
    groupId: string;
    name: string;
    reason: string;
    attempts: number;
    lastAttemptAt: string;
}

export interface ImportLogEntry {
    at: string;
    level: 'info' | 'warn' | 'error' | 'success';
    message: string;
}

export interface PersistedImportState {
    status: ImporterStatus;
    categories: string[];
    delayMs: number;
    batchSize: number;
    updateExisting: boolean;
    discovered: Record<string, DiscoveredGroup>;
    queue: string[];
    completedIds: string[];
    skippedIds: string[];
    failedItems: FailedImportItem[];
    stats: {
        totalDiscovered: number;
        totalImported: number;
        totalUpdated: number;
        totalSkipped: number;
        totalEntriesImported: number;
        totalDuplicatesSkipped: number;
        totalFailed: number;
        lastSuccessfulImport: string | null;
        pagesScanned: number;
        discoveryComplete: boolean;
    };
    recentLogs: ImportLogEntry[];
    lastError: string | null;
    updatedAt: string;
}

const DATA_TYPE_MAP: Record<string, string> = {
    '1': 'TV',
    '2': 'OVA',
    '3': 'Movie',
    '4': 'Special',
    '5': 'ONA',
    '6': 'Music',
    '7': 'CM',
    '8': 'PV',
    '9': 'TV Special'
};

function ensureDirs(): void {
    if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
    if (!fs.existsSync(CACHE_DIR)) fs.mkdirSync(CACHE_DIR, { recursive: true });
}

function safeCachePath(cacheKey: string): string {
    const clean = cacheKey.replace(/[^a-zA-Z0-9_\-]/g, '_').slice(0, 120);
    const resolved = path.resolve(CACHE_DIR, `${clean}.html`);
    if (!resolved.startsWith(CACHE_DIR + path.sep)) {
        throw new Error('Invalid cache path.');
    }
    return resolved;
}

function decodeEntities(input: string): string {
    return String(input || '')
        .replace(/&amp;/g, '&')
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/&quot;/g, '"')
        .replace(/&#0?39;/g, "'")
        .replace(/&apos;/g, "'")
        .replace(/&nbsp;/g, ' ')
        .replace(/&#(\d+);/g, (_, num) => String.fromCharCode(Number(num)))
        .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => String.fromCharCode(parseInt(hex, 16)));
}

function stripTags(html: string): string {
    return decodeEntities(String(html || '').replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim());
}

function sleep(ms: number): Promise<void> {
    return new Promise(resolve => setTimeout(resolve, ms));
}

function assertChiakiUrl(rawUrl: string): URL {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:' || parsed.hostname !== CHIAKI_HOST) {
        throw new Error('Only https://chiaki.site URLs are permitted.');
    }
    return parsed;
}

function defaultState(): PersistedImportState {
    return {
        status: 'idle',
        categories: ['popular', 'large'],
        delayMs: 1000,
        batchSize: 25,
        updateExisting: false,
        discovered: {},
        queue: [],
        completedIds: [],
        skippedIds: [],
        failedItems: [],
        stats: {
            totalDiscovered: 0,
            totalImported: 0,
            totalUpdated: 0,
            totalSkipped: 0,
            totalEntriesImported: 0,
            totalDuplicatesSkipped: 0,
            totalFailed: 0,
            lastSuccessfulImport: null,
            pagesScanned: 0,
            discoveryComplete: false
        },
        recentLogs: [],
        lastError: null,
        updatedAt: new Date().toISOString()
    };
}

class ChiakiImporterManager {
    private state: PersistedImportState = defaultState();
    private initialized = false;
    private activeLoop = false;
    private pauseRequested = false;
    private lastRequestAt = 0;

    init(): void {
        if (this.initialized) return;
        this.initialized = true;
        ensureDirs();
        if (fs.existsSync(STATE_FILE)) {
            try {
                const raw = fs.readFileSync(STATE_FILE, 'utf8');
                const parsed = JSON.parse(raw) as Partial<PersistedImportState>;
                this.state = {
                    ...defaultState(),
                    ...parsed,
                    stats: { ...defaultState().stats, ...(parsed.stats || {}) },
                    discovered: parsed.discovered && typeof parsed.discovered === 'object' ? parsed.discovered : {},
                    queue: Array.isArray(parsed.queue) ? parsed.queue : [],
                    completedIds: Array.isArray(parsed.completedIds) ? parsed.completedIds : [],
                    skippedIds: Array.isArray(parsed.skippedIds) ? parsed.skippedIds : [],
                    failedItems: Array.isArray(parsed.failedItems) ? parsed.failedItems : [],
                    recentLogs: Array.isArray(parsed.recentLogs) ? parsed.recentLogs.slice(0, 80) : []
                };
                // If process restarted mid-run, surface as paused so admin can resume safely
                if (this.state.status === 'running' || this.state.status === 'discovering') {
                    this.state.status = 'paused';
                    this.log('warn', 'Server restarted while import was active. State preserved — click Resume to continue.');
                    this.saveState();
                }
            } catch {
                this.state = defaultState();
            }
        }
    }

    private saveState(): void {
        ensureDirs();
        this.state.updatedAt = new Date().toISOString();
        this.state.stats.totalDiscovered = Object.keys(this.state.discovered).length;
        this.state.stats.totalFailed = this.state.failedItems.length;
        const tmp = `${STATE_FILE}.tmp`;
        fs.writeFileSync(tmp, JSON.stringify(this.state), 'utf8');
        fs.renameSync(tmp, STATE_FILE);
    }

    private log(level: ImportLogEntry['level'], message: string): void {
        this.state.recentLogs.unshift({
            at: new Date().toISOString(),
            level,
            message: String(message).slice(0, 400)
        });
        if (this.state.recentLogs.length > 80) {
            this.state.recentLogs.length = 80;
        }
    }

    getPublicDashboard(): {
        status: ImporterStatus;
        categories: string[];
        delayMs: number;
        batchSize: number;
        updateExisting: boolean;
        pendingCount: number;
        progressPct: number;
        stats: PersistedImportState['stats'];
        failedItems: FailedImportItem[];
        recentLogs: ImportLogEntry[];
        lastError: string | null;
        updatedAt: string;
        sampleDiscovered: DiscoveredGroup[];
        sourceNotice: string;
        dbStats: ReturnType<typeof masterDB.getStats>;
    } {
        this.init();
        const total = Object.keys(this.state.discovered).length || (this.state.queue.length + this.state.completedIds.length + this.state.skippedIds.length);
        const done = this.state.completedIds.length + this.state.skippedIds.length;
        const progressPct = total > 0 ? Math.min(100, Math.round((done / total) * 100)) : 0;

        return {
            status: this.state.status,
            categories: this.state.categories,
            delayMs: this.state.delayMs,
            batchSize: this.state.batchSize,
            updateExisting: this.state.updateExisting,
            pendingCount: this.state.queue.length,
            progressPct,
            stats: this.state.stats,
            failedItems: this.state.failedItems.slice(0, 100),
            recentLogs: this.state.recentLogs.slice(0, 40),
            lastError: this.state.lastError,
            updatedAt: this.state.updatedAt,
            sampleDiscovered: Object.values(this.state.discovered).slice(0, 20),
            sourceNotice: 'Respects chiaki.site/robots.txt (Allow: /, Content-Signal: use=reference) with polite rate limiting and caching. Chiaki does not publish a complete API/index of all anime; automated discovery scans every accessible page of its "popular" and "large" listings plus on-demand group ID / MAL ID imports.',
            dbStats: masterDB.getStats()
        };
    }

    updateConfig(opts: { delayMs?: number; batchSize?: number; updateExisting?: boolean; categories?: string[] }): void {
        this.init();
        if (typeof opts.delayMs === 'number' && Number.isFinite(opts.delayMs)) {
            this.state.delayMs = Math.min(5000, Math.max(800, Math.round(opts.delayMs)));
        }
        if (typeof opts.batchSize === 'number' && Number.isFinite(opts.batchSize)) {
            this.state.batchSize = Math.min(100, Math.max(1, Math.round(opts.batchSize)));
        }
        if (typeof opts.updateExisting === 'boolean') {
            this.state.updateExisting = opts.updateExisting;
        }
        if (Array.isArray(opts.categories)) {
            const allowed = opts.categories.filter(c => c === 'popular' || c === 'large');
            if (allowed.length > 0) this.state.categories = Array.from(new Set(allowed));
        }
        this.saveState();
    }

    private async fetchChiakiHtml(targetUrl: string, cacheKey: string, bypassCache = false): Promise<{ html: string; finalUrl: string; fromCache: boolean }> {
        const safeUrl = assertChiakiUrl(targetUrl);
        ensureDirs();
        const cacheFile = safeCachePath(cacheKey);

        if (!bypassCache && fs.existsSync(cacheFile)) {
            try {
                const stat = fs.statSync(cacheFile);
                if (Date.now() - stat.mtimeMs < CACHE_TTL_MS) {
                    const html = fs.readFileSync(cacheFile, 'utf8');
                    if (html.length > 200) {
                        return { html, finalUrl: safeUrl.toString(), fromCache: true };
                    }
                }
            } catch {
                // ignore cache read error
            }
        }

        // Enforce polite rate limit
        const elapsed = Date.now() - this.lastRequestAt;
        const waitMs = Math.max(0, this.state.delayMs - elapsed);
        if (waitMs > 0) await sleep(waitMs);

        let lastErr: Error | null = null;
        for (let attempt = 1; attempt <= 3; attempt++) {
            this.lastRequestAt = Date.now();
            const controller = new AbortController();
            const timer = setTimeout(() => controller.abort(), 15000);
            try {
                const res = await fetch(safeUrl.toString(), {
                    method: 'GET',
                    redirect: 'follow',
                    signal: controller.signal,
                    headers: {
                        'User-Agent': USER_AGENT,
                        'Accept': 'text/html,application/xhtml+xml'
                    }
                });
                clearTimeout(timer);

                // Ensure redirect stayed on chiaki.site
                if (res.url) assertChiakiUrl(res.url);

                if (res.status === 429 || res.status === 503) {
                    const backoff = attempt * 2500;
                    this.log('warn', `HTTP ${res.status} from Chiaki for ${cacheKey}; backing off ${backoff}ms (attempt ${attempt}/3).`);
                    await sleep(backoff);
                    lastErr = new Error(`Rate limited (HTTP ${res.status}).`);
                    continue;
                }
                if (res.status === 403) {
                    throw new Error('Access blocked (HTTP 403). Stopping to respect site restrictions.');
                }
                if (!res.ok) {
                    throw new Error(`HTTP ${res.status} fetching ${safeUrl.pathname}${safeUrl.search}`);
                }

                const html = await res.text();
                if (/cf-browser-verification|Just a moment\.\.\./i.test(html) && !html.includes('wo_title') && !html.includes('watch_order/group_id')) {
                    throw new Error('Chiaki returned a browser verification challenge. Stopping cleanly; use manual JSON/CSV import instead.');
                }

                fs.writeFileSync(cacheFile, html, 'utf8');
                return { html, finalUrl: res.url || safeUrl.toString(), fromCache: false };
            } catch (err) {
                clearTimeout(timer);
                lastErr = err instanceof Error ? err : new Error(String(err));
                if (/HTTP 403|verification challenge|Only https:\/\/chiaki\.site/i.test(lastErr.message)) {
                    throw lastErr;
                }
                if (attempt < 3) await sleep(attempt * 1500);
            }
        }
        throw lastErr || new Error('Failed to fetch from Chiaki.');
    }

    parseGroupListPage(html: string, category: string): { groups: DiscoveredGroup[]; maxPage: number } {
        const groups: DiscoveredGroup[] = [];
        const seen = new Set<string>();

        const rowRe = /<tr[^>]*>([\s\S]*?)<\/tr>/gi;
        let rowMatch: RegExpExecArray | null;
        while ((rowMatch = rowRe.exec(html)) !== null) {
            const rowHtml = rowMatch[1];
            const linkMatch = rowHtml.match(/href=["']\?\/tools\/watch_order\/group_id\/(\d+)["'][^>]*>([\s\S]*?)<\/a>/i);
            if (!linkMatch) continue;
            const groupId = linkMatch[1];
            if (seen.has(groupId)) continue;
            seen.add(groupId);
            const name = stripTags(linkMatch[2]);
            const rightTdMatches = [...rowHtml.matchAll(/<td[^>]*class=["'][^"']*uk-text-right[^"']*["'][^>]*>([\s\S]*?)<\/td>/gi)];
            const countText = rightTdMatches.length ? stripTags(rightTdMatches[rightTdMatches.length - 1][1]) : '';
            const expectedEntries = /^\d+$/.test(countText) ? Number(countText) : null;

            groups.push({
                groupId,
                name: name || `Chiaki Group #${groupId}`,
                expectedEntries,
                categories: [category],
                sourceUrl: `${CHIAKI_ORIGIN}/?/tools/watch_order/group_id/${groupId}`
            });
        }

        // Dynamic pagination discovery — never hardcode page count!
        let maxPage = 1;
        const pageRe = new RegExp(`watch_order_groups\\/type\\/${category}\\/page\\/(\\d+)`, 'gi');
        let pMatch: RegExpExecArray | null;
        while ((pMatch = pageRe.exec(html)) !== null) {
            const num = Number(pMatch[1]);
            if (num > maxPage) maxPage = num;
        }

        return { groups, maxPage };
    }

    parseWatchOrderPage(html: string, fallbackGroupId: string | null, finalUrl: string): MasterFranchiseRecord {
        let groupId = fallbackGroupId;
        const urlGroupMatch = finalUrl.match(/group_id\/(\d+)/i);
        if (urlGroupMatch) groupId = urlGroupMatch[1];
        if (!groupId) {
            const htmlGroupMatch = html.match(/watch_order\/group_id\/(\d+)/i);
            if (htmlGroupMatch) groupId = htmlGroupMatch[1];
        }

        const headingMatch = html.match(/<h2[^>]*>([\s\S]*?)<\/h2>/i) || html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i);
        let franchiseName = headingMatch ? stripTags(headingMatch[1]).replace(/\s+Watch\s+Order\s*$/i, '').trim() : '';
        if (!franchiseName) franchiseName = groupId ? `Chiaki Group #${groupId}` : 'Imported Chiaki Franchise';

        const frId = groupId ? `chiaki-${groupId}` : `chiaki-mal-${Date.now()}`;
        const entries: MasterEntryRecord[] = [];
        const seenMalIds = new Set<string>();
        let position = 0;

        const rowRe = /<tr\s+([^>]*data-id=["']\d+["'][^>]*)>([\s\S]*?)<\/tr>/gi;
        let rowMatch: RegExpExecArray | null;
        while ((rowMatch = rowRe.exec(html)) !== null) {
            const attrs = rowMatch[1];
            const inner = rowMatch[2];

            const getAttr = (name: string): string => {
                const m = attrs.match(new RegExp(`${name}=["']([^"']*)["']`, 'i'));
                return m ? decodeEntities(m[1]).trim() : '';
            };

            const malId = getAttr('data-id');
            if (!malId || seenMalIds.has(malId)) continue;
            seenMalIds.add(malId);

            position++;
            const anilistId = getAttr('data-anilist-id') || null;
            const dataType = getAttr('data-type');
            const epsAttr = getAttr('data-eps');
            const durAttr = getAttr('data-duration');
            const episodes = /^\d+$/.test(epsAttr) && Number(epsAttr) > 0 ? Number(epsAttr) : null;
            const durationMinutes = /^\d+$/.test(durAttr) && Number(durAttr) > 0 ? Math.round(Number(durAttr) / 60) : null;

            const titleMatch = inner.match(/<span[^>]*class=["'][^"']*wo_title[^"']*["'][^>]*>([\s\S]*?)<\/span>/i);
            const mainTitle = titleMatch ? stripTags(titleMatch[1]) : `MAL #${malId}`;

            const altMatch = inner.match(/<span[^>]*class=["'][^"']*uk-text-small[^"']*["'][^>]*>([\s\S]*?)<\/span>/i);
            const altTitle = altMatch ? stripTags(altMatch[1]) : '';

            const relMatch = inner.match(/<div[^>]*class=["'][^"']*wo_relation[^"']*["'][^>]*>([\s\S]*?)<\/div>/i);
            const relation = relMatch ? stripTags(relMatch[1]) : '';

            const metaMatch = inner.match(/<span[^>]*class=["'][^"']*wo_meta[^"']*["'][^>]*>([\s\S]*?)<\/span>/i);
            let releaseDate = '';
            let year: number | null = null;
            let format = DATA_TYPE_MAP[dataType] || 'Unknown';
            if (metaMatch) {
                const metaRaw = stripTags(metaMatch[1].split('<span class="wo_rating">')[0].split('<a ')[0]);
                const parts = metaRaw.split('|').map(p => p.trim()).filter(Boolean);
                if (parts.length > 0 && /\d{4}/.test(parts[0])) {
                    releaseDate = parts[0];
                    const ym = releaseDate.match(/\b(19|20)\d{2}\b/);
                    if (ym) year = Number(ym[0]);
                }
                if (parts.length > 1 && /^[A-Za-z0-9\s\-]{2,16}$/.test(parts[1])) {
                    format = parts[1];
                }
            }

            const imgMatch = inner.match(/background-image\s*:\s*url\(['"]?([^'")]+)['"]?\)/i);
            let coverUrl = '';
            if (imgMatch) {
                const rawPath = imgMatch[1].trim();
                coverUrl = rawPath.startsWith('http')
                    ? sanitizeUrl(rawPath)
                    : sanitizeUrl(`${CHIAKI_ORIGIN}/${rawPath.replace(/^\/+/, '')}`);
            }

            const role = classifyRole(format, relation, mainTitle);
            const entryId = `mal:${malId}`;

            entries.push({
                entryId,
                franchiseId: frId,
                key: `mal-${malId}`,
                titles: {
                    english: altTitle || mainTitle,
                    romanji: mainTitle,
                    japanese: '',
                    alternatives: altTitle && altTitle !== mainTitle ? [mainTitle, altTitle] : []
                },
                externalIds: {
                    mal: malId,
                    anilist: anilistId,
                    kitsu: null
                },
                year,
                releaseDate,
                format,
                episodes,
                durationMinutes,
                role,
                relation,
                note: '',
                watchOrderPosition: position,
                coverUrl,
                sourceUrl: `https://myanimelist.net/anime/${malId}`,
                dataSource: 'chiaki'
            });
        }

        const sourceUrl = groupId
            ? `${CHIAKI_ORIGIN}/?/tools/watch_order/group_id/${groupId}`
            : sanitizeUrl(finalUrl);

        const incompleteReason = entries.length === 0
            ? 'No anime entries were found on this Chiaki watch order page.'
            : (entries.some(e => !e.externalIds.mal) ? 'One or more entries lack MyAnimeList IDs.' : null);

        const discoveredMeta = groupId ? this.state.discovered[groupId] : undefined;

        return {
            id: frId,
            name: franchiseName,
            alternativeNames: [],
            description: `Watch order imported from Chiaki (${sourceUrl}). Original broadcast/air-date sequence preserved.`,
            chiakiGroupId: groupId || null,
            chiakiCategories: discoveredMeta ? [...discoveredMeta.categories] : [],
            adaptationStatus: '',
            adaptationNotes: '',
            accent: '#06b6d4',
            secondary: '#6366f1',
            coverUrl: entries.find(e => e.coverUrl)?.coverUrl || '',
            fallbackCover: makeFallbackSvg(franchiseName),
            sourceReferences: [
                { label: 'Chiaki Watch Order', url: sourceUrl },
                { label: 'AnimeInOrder', url: 'https://animeinorder.com/' }
            ],
            sourceUrl,
            dataSource: 'chiaki',
            verificationStatus: incompleteReason ? 'incomplete' : 'verified_chiaki',
            incompleteReason,
            lastVerifiedDate: new Date().toISOString().slice(0, 10),
            importedAt: new Date().toISOString(),
            entries,
            orders: entries.length > 0 ? { broadcast: entries.map(e => e.entryId) } : {}
        };
    }

    async discoverAllCategories(bypassCache = false): Promise<{ discovered: number; pagesScanned: number; categories: Record<string, number> }> {
        this.init();
        if (this.activeLoop) {
            throw new Error('Another discovery or import task is already running.');
        }
        this.activeLoop = true;
        this.pauseRequested = false;
        this.state.status = 'discovering';
        this.state.lastError = null;
        this.log('info', `Starting discovery across Chiaki categories: ${this.state.categories.join(', ')}`);
        this.saveState();

        const categoryCounts: Record<string, number> = {};
        let pagesScanned = 0;

        try {
            for (const category of this.state.categories) {
                let page = 1;
                let maxPage = 1;
                let countInCat = 0;

                while (page <= maxPage && !this.pauseRequested) {
                    const url = page === 1
                        ? `${CHIAKI_ORIGIN}/?/tools/watch_order_groups/type/${category}`
                        : `${CHIAKI_ORIGIN}/?/tools/watch_order_groups/type/${category}/page/${page}`;
                    const { html, fromCache } = await this.fetchChiakiHtml(url, `list_${category}_p${page}`, bypassCache);
                    pagesScanned++;
                    const parsed = this.parseGroupListPage(html, category);
                    if (parsed.maxPage > maxPage) maxPage = parsed.maxPage;

                    for (const g of parsed.groups) {
                        countInCat++;
                        const existing = this.state.discovered[g.groupId];
                        if (existing) {
                            if (!existing.categories.includes(category)) existing.categories.push(category);
                            if (g.expectedEntries && !existing.expectedEntries) existing.expectedEntries = g.expectedEntries;
                        } else {
                            this.state.discovered[g.groupId] = g;
                        }
                    }

                    this.log('info', `Discovered ${parsed.groups.length} groups from "${category}" page ${page}/${maxPage}${fromCache ? ' (cached)' : ''}.`);
                    this.saveState();
                    page++;
                }
                categoryCounts[category] = countInCat;
            }

            // Build pending queue for newly discovered groups (skipping already completed unless updateExisting is true)
            const doneSet = new Set(this.state.completedIds);
            const queueSet = new Set(this.state.queue);
            for (const gid of Object.keys(this.state.discovered)) {
                if (this.state.updateExisting || (!doneSet.has(gid) && !masterDB.hasChiakiGroup(gid))) {
                    queueSet.add(gid);
                }
            }
            this.state.queue = Array.from(queueSet);
            this.state.stats.pagesScanned += pagesScanned;
            this.state.stats.discoveryComplete = !this.pauseRequested;
            this.state.status = this.pauseRequested ? 'paused' : 'idle';
            this.log('success', `Discovery complete: ${Object.keys(this.state.discovered).length} unique franchises found across ${pagesScanned} pages (${this.state.queue.length} queued).`);
            this.saveState();

            return {
                discovered: Object.keys(this.state.discovered).length,
                pagesScanned,
                categories: categoryCounts
            };
        } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            this.state.status = 'stopped_error';
            this.state.lastError = msg;
            this.log('error', `Discovery stopped: ${msg}`);
            this.saveState();
            throw err;
        } finally {
            this.activeLoop = false;
        }
    }

    async importSingleGroup(groupId: string, bypassCache = false, forceUpdate?: boolean): Promise<{ franchise: MasterFranchiseRecord; upsert: ReturnType<typeof masterDB.upsertFranchise> }> {
        this.init();
        const cleanId = String(groupId || '').trim().replace(/[^\d]/g, '');
        if (!cleanId) throw new Error('Valid numeric Chiaki group ID is required.');

        const url = `${CHIAKI_ORIGIN}/?/tools/watch_order/group_id/${cleanId}`;
        const { html, finalUrl } = await this.fetchChiakiHtml(url, `group_${cleanId}`, bypassCache);
        const record = this.parseWatchOrderPage(html, cleanId, finalUrl);
        const upsert = masterDB.upsertFranchise(record, {
            updateExisting: forceUpdate !== undefined ? forceUpdate : this.state.updateExisting,
            flushNow: false
        });
        return { franchise: record, upsert };
    }

    async importByMalId(malId: string, bypassCache = false, forceUpdate = true): Promise<{ franchise: MasterFranchiseRecord; upsert: ReturnType<typeof masterDB.upsertFranchise> }> {
        this.init();
        const cleanMal = String(malId || '').trim().replace(/[^\d]/g, '');
        if (!cleanMal) throw new Error('Valid numeric MyAnimeList anime ID is required.');

        const url = `${CHIAKI_ORIGIN}/?/tools/watch_order/id/${cleanMal}`;
        const { html, finalUrl } = await this.fetchChiakiHtml(url, `mal_${cleanMal}`, bypassCache);
        const record = this.parseWatchOrderPage(html, null, finalUrl);
        if (record.chiakiGroupId && !this.state.discovered[record.chiakiGroupId]) {
            this.state.discovered[record.chiakiGroupId] = {
                groupId: record.chiakiGroupId,
                name: record.name,
                expectedEntries: record.entries.length,
                categories: ['direct'],
                sourceUrl: record.sourceUrl
            };
        }
        const upsert = masterDB.upsertFranchise(record, { updateExisting: forceUpdate, flushNow: true });
        if (record.chiakiGroupId && !this.state.completedIds.includes(record.chiakiGroupId)) {
            this.state.completedIds.push(record.chiakiGroupId);
        }
        if (upsert.added) this.state.stats.totalImported++;
        if (upsert.updated) this.state.stats.totalUpdated++;
        this.state.stats.totalEntriesImported += upsert.entriesAdded;
        this.state.stats.totalDuplicatesSkipped += upsert.duplicatesSkipped;
        this.state.stats.lastSuccessfulImport = new Date().toISOString();
        this.log('success', `Imported "${record.name}" via MAL #${cleanMal} (${record.entries.length} entries).`);
        this.saveState();
        return { franchise: record, upsert };
    }

    startQueueImport(opts: { groupIds?: string[]; updateExisting?: boolean; autoDiscoverIfEmpty?: boolean } = {}): void {
        this.init();
        if (typeof opts.updateExisting === 'boolean') this.state.updateExisting = opts.updateExisting;

        if (Array.isArray(opts.groupIds) && opts.groupIds.length > 0) {
            const clean = opts.groupIds.map(g => String(g).trim().replace(/[^\d]/g, '')).filter(Boolean);
            const qSet = new Set(this.state.queue);
            clean.forEach(gid => {
                qSet.add(gid);
                if (!this.state.discovered[gid]) {
                    this.state.discovered[gid] = {
                        groupId: gid,
                        name: `Chiaki Group #${gid}`,
                        expectedEntries: null,
                        categories: ['selected'],
                        sourceUrl: `${CHIAKI_ORIGIN}/?/tools/watch_order/group_id/${gid}`
                    };
                }
            });
            this.state.queue = Array.from(qSet);
        }

        if (this.activeLoop) {
            this.pauseRequested = false;
            return;
        }

        this.pauseRequested = false;
        this.state.lastError = null;
        this.saveState();

        void this.runWorker(!!opts.autoDiscoverIfEmpty);
    }

    pause(): void {
        this.init();
        this.pauseRequested = true;
        if (this.state.status === 'running' || this.state.status === 'discovering') {
            this.state.status = 'paused';
            this.log('warn', 'Pause requested — finishing current item safely.');
            this.saveState();
        }
    }

    retryFailed(): void {
        this.init();
        if (this.state.failedItems.length === 0) return;
        const retryIds = this.state.failedItems.map(f => f.groupId);
        this.state.failedItems = [];
        const qSet = new Set([...retryIds, ...this.state.queue]);
        this.state.queue = Array.from(qSet);
        this.log('info', `Re-queued ${retryIds.length} failed franchise(s) for retry.`);
        this.saveState();
        this.startQueueImport({ updateExisting: true });
    }

    private async runWorker(autoDiscoverIfEmpty: boolean): Promise<void> {
        if (this.activeLoop) return;
        this.activeLoop = true;

        try {
            if (autoDiscoverIfEmpty && Object.keys(this.state.discovered).length === 0) {
                this.activeLoop = false;
                await this.discoverAllCategories(false);
                this.activeLoop = true;
                if (this.pauseRequested) return;
            }

            if (this.state.queue.length === 0 && this.state.updateExisting) {
                const doneSet = new Set<string>();
                this.state.queue = Object.keys(this.state.discovered).filter(id => !doneSet.has(id));
            }

            this.state.status = 'running';
            this.log('info', `Batch importer started (${this.state.queue.length} queued, delay ${this.state.delayMs}ms, updateExisting=${this.state.updateExisting}).`);
            this.saveState();

            let processedInRun = 0;
            while (this.state.queue.length > 0 && !this.pauseRequested) {
                const gid = this.state.queue.shift()!;
                try {
                    const { franchise, upsert } = await this.importSingleGroup(gid, false, this.state.updateExisting);
                    processedInRun++;

                    // Clear from failed list if previously failed
                    this.state.failedItems = this.state.failedItems.filter(f => f.groupId !== gid);

                    if (upsert.skipped) {
                        if (!this.state.skippedIds.includes(gid)) this.state.skippedIds.push(gid);
                        this.state.stats.totalSkipped++;
                        this.log('info', `Skipped existing "${franchise.name}" (#${gid}).`);
                    } else {
                        if (!this.state.completedIds.includes(gid)) this.state.completedIds.push(gid);
                        if (upsert.added) this.state.stats.totalImported++;
                        if (upsert.updated) this.state.stats.totalUpdated++;
                        this.state.stats.totalEntriesImported += upsert.entriesAdded;
                        this.state.stats.totalDuplicatesSkipped += upsert.duplicatesSkipped;
                        this.state.stats.lastSuccessfulImport = new Date().toISOString();
                        this.log('success', `${upsert.added ? 'Imported' : 'Updated'} "${franchise.name}" (#${gid}) — ${franchise.entries.length} entries.`);
                    }

                    if (processedInRun % this.state.batchSize === 0) {
                        masterDB.saveSync();
                        this.saveState();
                    } else {
                        this.saveState();
                    }
                } catch (err) {
                    const msg = err instanceof Error ? err.message : String(err);
                    const prev = this.state.failedItems.find(f => f.groupId === gid);
                    const name = this.state.discovered[gid]?.name || `Chiaki Group #${gid}`;
                    if (prev) {
                        prev.attempts++;
                        prev.reason = msg;
                        prev.lastAttemptAt = new Date().toISOString();
                    } else {
                        this.state.failedItems.push({
                            groupId: gid,
                            name,
                            reason: msg,
                            attempts: 1,
                            lastAttemptAt: new Date().toISOString()
                        });
                    }
                    this.log('error', `Failed #${gid} (${name}): ${msg}`);
                    if (/HTTP 403|verification challenge/i.test(msg)) {
                        // Put back in queue and stop cleanly
                        this.state.queue.unshift(gid);
                        this.state.status = 'stopped_error';
                        this.state.lastError = msg;
                        masterDB.saveSync();
                        this.saveState();
                        return;
                    }
                    this.saveState();
                }
            }

            masterDB.saveSync();
            this.state.status = this.pauseRequested ? 'paused' : 'completed';
            if (this.state.status === 'completed') {
                this.log('success', `Import run finished. Total DB: ${masterDB.getStats().totalFranchises} franchises / ${masterDB.getStats().totalEntries} entries.`);
            }
            this.saveState();
        } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            this.state.status = 'stopped_error';
            this.state.lastError = msg;
            this.log('error', `Worker stopped unexpectedly: ${msg}`);
            this.saveState();
        } finally {
            this.activeLoop = false;
        }
    }
}

function classifyRole(format: string, relation: string, title: string): EntryRole {
    const f = format.toLowerCase();
    const r = relation.toLowerCase();
    const t = title.toLowerCase();
    if (r.includes('summary') || r.includes('recap') || /\brecap\b|\bsummary\b/.test(t)) return 'recap';
    if (r.includes('side story') || r.includes('spin-off') || r.includes('spinoff') || r.includes('alternative')) return 'side_story';
    if (f === 'music' || f === 'pv' || f === 'cm' || f === 'special' || f === 'tv special') return 'optional';
    if (r.includes('sequel') || r.includes('prequel') || f === 'tv' || f === 'movie') return 'essential';
    return 'optional';
}

export const chiakiImporter = new ChiakiImporterManager();
