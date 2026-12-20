import 'dotenv/config';
import express from 'express';
import path from 'node:path';
import fs from 'node:fs';
import { masterDB, type UserMatchItem } from './server/master-db.ts';
import { chiakiImporter } from './server/chiaki-importer.ts';
import {
    bootstrapAdminPassword,
    bootstrapRateLimiter,
    getAdminAuthStatus,
    loginAdmin,
    loginRateLimiter,
    logoutAdmin,
    requireAdmin
} from './server/admin-auth.ts';
import { DATA_DIR } from './server/master-db.ts';

const PORT = Number(process.env.PORT) || 3000;
const isProd = process.env.NODE_ENV === 'production';

function normalizeOrigin(raw: string): string {
    const str = String(raw || '').trim();
    if (!str) return '';
    try {
        const parsed = new URL(str);
        if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return '';
        return parsed.origin;
    } catch {
        return '';
    }
}

function parseAllowedOrigins(): Set<string> {
    const raw = (process.env.ALLOWED_ORIGINS || '').trim();
    const set = new Set<string>();
    if (raw) {
        for (const entry of raw.split(',')) {
            const norm = normalizeOrigin(entry);
            if (norm) set.add(norm);
        }
    }
    return set;
}

function isOriginAllowed(origin: string, reqHost: string | undefined, allowedSet: Set<string>): boolean {
    const norm = normalizeOrigin(origin);
    if (!norm) return false;
    if (allowedSet.has(norm)) return true;

    // Allow same-origin requests (e.g., AI Studio preview or direct backend hosting)
    if (reqHost) {
        try {
            if (new URL(norm).host.toLowerCase() === reqHost.toLowerCase()) return true;
        } catch {
            // ignore
        }
    }

    // In local development only, allow localhost/127.0.0.1 origins when ALLOWED_ORIGINS is unset
    if (!isProd && allowedSet.size === 0) {
        try {
            const host = new URL(norm).hostname;
            if (host === 'localhost' || host === '127.0.0.1') return true;
        } catch {
            // ignore
        }
    }
    return false;
}

async function startServer(): Promise<void> {
    masterDB.init();
    chiakiImporter.init();

    const app = express();
    app.set('trust proxy', true);

    const allowedOrigins = parseAllowedOrigins();

    // Strict env-configured CORS middleware (never sends wildcard "*" for authenticated routes)
    app.use('/api', (req, res, next) => {
        const origin = typeof req.headers.origin === 'string' ? req.headers.origin : '';
        res.setHeader('Vary', 'Origin');

        if (origin) {
            const allowed = isOriginAllowed(origin, req.get('host'), allowedOrigins);
            if (!allowed) {
                if (req.method === 'OPTIONS' || (req.path.startsWith('/admin/') && req.method !== 'GET')) {
                    res.status(403).json({ error: 'Origin not allowed by CORS policy.' });
                    return;
                }
            } else {
                res.setHeader('Access-Control-Allow-Origin', normalizeOrigin(origin));
                res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
                res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
                res.setHeader('Access-Control-Max-Age', '600');
            }
        }

        if (req.method === 'OPTIONS') {
            res.status(204).end();
            return;
        }
        next();
    });

    // Default safe JSON limit; admin bulk import routes use a higher explicit limit
    app.use('/api/admin/db', express.json({ limit: '25mb' }));
    app.use('/api/admin/db/import-csv', express.text({ type: ['text/csv', 'text/plain'], limit: '25mb' }));
    app.use(express.json({ limit: '2mb' }));

    // =====================================================
    // HEALTH CHECK (for Render / hosting probes)
    // =====================================================
    app.get('/api/health', (_req, res) => {
        const stats = masterDB.getStats();
        const auth = getAdminAuthStatus();
        res.json({
            ok: true,
            service: 'anitrack-api',
            uptimeSeconds: Math.round(process.uptime()),
            dataDirCustom: Boolean((process.env.DATA_DIR || '').trim()),
            dataDirExists: fs.existsSync(DATA_DIR),
            masterDB: {
                totalFranchises: stats.totalFranchises,
                totalEntries: stats.totalEntries
            },
            authMode: auth.mode,
            timestamp: new Date().toISOString()
        });
    });

    // =====================================================
    // PUBLIC READ-ONLY MASTER WATCH ORDER DATABASE API
    // =====================================================
    app.get('/api/master/stats', (_req, res) => {
        res.json(masterDB.getStats());
    });

    app.get('/api/master/franchises', (req, res) => {
        const result = masterDB.listFranchises({
            page: Number(req.query.page) || 1,
            limit: Number(req.query.limit) || 24,
            q: typeof req.query.q === 'string' ? req.query.q : '',
            source: typeof req.query.source === 'string' ? req.query.source : '',
            verification: typeof req.query.verification === 'string' ? req.query.verification : ''
        });
        res.json(result);
    });

    app.get('/api/master/franchises/:id', (req, res) => {
        const id = String(req.params.id || '').trim();
        if (!id || id.length > 120) {
            res.status(400).json({ error: 'Invalid franchise ID.' });
            return;
        }
        const fr = masterDB.getFranchise(id);
        if (!fr) {
            res.status(404).json({ error: 'Franchise not found.' });
            return;
        }
        res.json(fr);
    });

    // Server-side match: browser sends only lightweight IDs/titles; server returns ONLY matching franchises
    app.post('/api/master/match', (req, res) => {
        const rawItems = Array.isArray(req.body?.items) ? req.body.items : null;
        if (!rawItems) {
            res.status(400).json({ error: 'Request body must include an "items" array.' });
            return;
        }
        const sanitized: UserMatchItem[] = rawItems.slice(0, 5000).map((it: Record<string, unknown>) => ({
            id: String(it?.id || ''),
            malId: it?.malId ? String(it.malId).slice(0, 32) : null,
            anilistId: it?.anilistId ? String(it.anilistId).slice(0, 32) : null,
            kitsuId: it?.kitsuId ? String(it.kitsuId).slice(0, 32) : null,
            titles: Array.isArray(it?.titles) ? it.titles.slice(0, 8).map(t => String(t || '').slice(0, 200)) : []
        }));
        res.json(masterDB.matchUserLibrary(sanitized));
    });

    // =====================================================
    // ADMIN AUTHENTICATION (Server-verified Bearer sessions)
    // =====================================================
    app.get('/api/admin/auth/status', (req, res) => {
        res.json(getAdminAuthStatus(req));
    });

    app.post('/api/admin/auth/bootstrap', bootstrapRateLimiter, (req, res) => {
        try {
            const result = bootstrapAdminPassword(req.body?.password);
            if (!result.ok) {
                res.status(400).json({ error: result.error });
                return;
            }
            res.json({ ok: true, token: result.token, expiresAt: result.expiresAt });
        } catch (err) {
            console.error('Admin bootstrap storage error:', err);
            res.status(500).json({ error: 'Unable to persist admin credentials. Check DATA_DIR disk permissions.' });
        }
    });

    app.post('/api/admin/auth/login', loginRateLimiter, (req, res) => {
        const result = loginAdmin(req.body?.password);
        if (!result.ok) {
            res.status(401).json({ error: result.error });
            return;
        }
        res.json({ ok: true, token: result.token, expiresAt: result.expiresAt });
    });

    app.post('/api/admin/auth/logout', (req, res) => {
        logoutAdmin(req);
        res.json({ ok: true });
    });

    // =====================================================
    // ADMIN-ONLY BULK FRANCHISE IMPORT MANAGER API
    // =====================================================
    app.get('/api/admin/import/status', requireAdmin, (_req, res) => {
        res.json(chiakiImporter.getPublicDashboard());
    });

    app.post('/api/admin/import/config', requireAdmin, (req, res) => {
        chiakiImporter.updateConfig({
            delayMs: req.body?.delayMs,
            batchSize: req.body?.batchSize,
            updateExisting: req.body?.updateExisting,
            categories: req.body?.categories
        });
        res.json(chiakiImporter.getPublicDashboard());
    });

    app.post('/api/admin/import/discover', requireAdmin, async (req, res) => {
        try {
            const summary = await chiakiImporter.discoverAllCategories(Boolean(req.body?.bypassCache));
            res.json({ ok: true, summary, dashboard: chiakiImporter.getPublicDashboard() });
        } catch (err) {
            const msg = err instanceof Error ? err.message : 'Discovery failed.';
            res.status(500).json({ error: msg, dashboard: chiakiImporter.getPublicDashboard() });
        }
    });

    app.post('/api/admin/import/start', requireAdmin, (req, res) => {
        chiakiImporter.startQueueImport({
            groupIds: Array.isArray(req.body?.groupIds) ? req.body.groupIds : undefined,
            updateExisting: typeof req.body?.updateExisting === 'boolean' ? req.body.updateExisting : undefined,
            autoDiscoverIfEmpty: Boolean(req.body?.autoDiscoverIfEmpty)
        });
        res.json({ ok: true, dashboard: chiakiImporter.getPublicDashboard() });
    });

    app.post('/api/admin/import/pause', requireAdmin, (_req, res) => {
        chiakiImporter.pause();
        res.json({ ok: true, dashboard: chiakiImporter.getPublicDashboard() });
    });

    app.post('/api/admin/import/resume', requireAdmin, (_req, res) => {
        chiakiImporter.startQueueImport({ autoDiscoverIfEmpty: false });
        res.json({ ok: true, dashboard: chiakiImporter.getPublicDashboard() });
    });

    app.post('/api/admin/import/retry-failed', requireAdmin, (_req, res) => {
        chiakiImporter.retryFailed();
        res.json({ ok: true, dashboard: chiakiImporter.getPublicDashboard() });
    });

    app.post('/api/admin/import/by-group', requireAdmin, async (req, res) => {
        const groupId = String(req.body?.groupId || '').trim();
        try {
            const result = await chiakiImporter.importSingleGroup(groupId, Boolean(req.body?.bypassCache), true);
            masterDB.saveSync();
            res.json({ ok: true, franchise: result.franchise, upsert: result.upsert, dashboard: chiakiImporter.getPublicDashboard() });
        } catch (err) {
            res.status(400).json({ error: err instanceof Error ? err.message : 'Group import failed.' });
        }
    });

    app.post('/api/admin/import/by-mal', requireAdmin, async (req, res) => {
        const malId = String(req.body?.malId || '').trim();
        try {
            const result = await chiakiImporter.importByMalId(malId, Boolean(req.body?.bypassCache), true);
            res.json({ ok: true, franchise: result.franchise, upsert: result.upsert, dashboard: chiakiImporter.getPublicDashboard() });
        } catch (err) {
            res.status(400).json({ error: err instanceof Error ? err.message : 'MAL ID import failed.' });
        }
    });

    app.post('/api/admin/db/import-json', requireAdmin, (req, res) => {
        try {
            const updateExisting = req.body?.updateExisting !== false;
            const payload = req.body?.payload !== undefined ? req.body.payload : req.body;
            const summary = masterDB.importJSONPayload(payload, updateExisting);
            res.json({ ok: true, summary, stats: masterDB.getStats() });
        } catch (err) {
            res.status(400).json({ error: err instanceof Error ? err.message : 'Invalid JSON payload.' });
        }
    });

    app.post('/api/admin/db/import-csv', requireAdmin, (req, res) => {
        try {
            const csvText = typeof req.body === 'string' ? req.body : String(req.body?.csv || '');
            const updateExisting = req.query.updateExisting !== 'false';
            const summary = masterDB.importCSVText(csvText, updateExisting);
            res.json({ ok: true, summary, stats: masterDB.getStats() });
        } catch (err) {
            res.status(400).json({ error: err instanceof Error ? err.message : 'Invalid CSV data.' });
        }
    });

    app.delete('/api/admin/db/franchises/:id', requireAdmin, (req, res) => {
        const deleted = masterDB.deleteFranchise(String(req.params.id || ''));
        if (!deleted) {
            res.status(404).json({ error: 'Franchise not found.' });
            return;
        }
        res.json({ ok: true, stats: masterDB.getStats() });
    });

    app.get('/api/admin/db/export', requireAdmin, (_req, res) => {
        const data = masterDB.exportAll();
        res.setHeader('Content-Type', 'application/json');
        res.setHeader('Content-Disposition', `attachment; filename="anitrack-master-watch-orders-${new Date().toISOString().slice(0, 10)}.json"`);
        res.send(JSON.stringify(data, null, 2));
    });

    // Serve Vite in dev mode, static dist/ in production, or API-only response if dist/ is not present (e.g. Render API service)
    if (!isProd) {
        const { createServer: createViteServer } = await import('vite');
        const vite = await createViteServer({
            server: { middlewareMode: true },
            appType: 'spa'
        });
        app.use(vite.middlewares);
    } else {
        const distDir = path.resolve(process.cwd(), 'dist');
        const indexPath = path.join(distDir, 'index.html');
        if (fs.existsSync(indexPath)) {
            app.use(express.static(distDir));
            app.get('*', (req, res) => {
                if (req.path.startsWith('/api/')) {
                    res.status(404).json({ error: 'API route not found.' });
                    return;
                }
                res.sendFile(indexPath);
            });
        } else {
            app.get('/', (_req, res) => {
                res.json({ ok: true, service: 'anitrack-api', health: '/api/health' });
            });
            app.use('/api/*', (_req, res) => {
                res.status(404).json({ error: 'API route not found.' });
            });
        }
    }

    app.listen(PORT, '0.0.0.0', () => {
        const stats = masterDB.getStats();
        console.log(`AniTrack server listening on http://localhost:${PORT} (Master DB: ${stats.totalFranchises} franchises / ${stats.totalEntries} entries)`);
    });
}

startServer().catch(err => {
    console.error('Fatal server startup error:', err);
    process.exit(1);
});
