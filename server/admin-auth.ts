import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { Request, Response, NextFunction } from 'express';
import { DATA_DIR } from './master-db.ts';

const AUTH_FILE = path.resolve(DATA_DIR, 'admin-auth.json');

interface StoredAdminHash {
    salt: string;
    hash: string;
    createdAt: string;
}

interface SessionRecord {
    token: string;
    createdAt: number;
    expiresAt: number;
}

const SESSION_TTL_MS = 1000 * 60 * 60 * 12; // 12 hours
const sessions = new Map<string, SessionRecord>();

function ensureDataDir(): void {
    if (!fs.existsSync(DATA_DIR)) {
        fs.mkdirSync(DATA_DIR, { recursive: true });
    }
}

function getEnvPasscode(): string {
    return (process.env.ADMIN_PASSCODE || '').trim();
}

function readStoredHash(): StoredAdminHash | null {
    try {
        if (!fs.existsSync(AUTH_FILE)) return null;
        const raw = fs.readFileSync(AUTH_FILE, 'utf8');
        const parsed = JSON.parse(raw) as Partial<StoredAdminHash>;
        if (typeof parsed.salt === 'string' && typeof parsed.hash === 'string' && parsed.salt && parsed.hash) {
            return {
                salt: parsed.salt,
                hash: parsed.hash,
                createdAt: typeof parsed.createdAt === 'string' ? parsed.createdAt : new Date().toISOString()
            };
        }
        return null;
    } catch {
        return null;
    }
}

function hashPassword(password: string, saltHex?: string): { salt: string; hash: string } {
    const salt = saltHex || crypto.randomBytes(16).toString('hex');
    const derived = crypto.scryptSync(password, Buffer.from(salt, 'hex'), 64).toString('hex');
    return { salt, hash: derived };
}

function safeEqualStrings(a: string, b: string): boolean {
    const bufA = Buffer.from(a, 'utf8');
    const bufB = Buffer.from(b, 'utf8');
    if (bufA.length !== bufB.length) return false;
    return crypto.timingSafeEqual(bufA, bufB);
}

function pruneExpiredSessions(): void {
    const now = Date.now();
    for (const [key, rec] of sessions.entries()) {
        if (rec.expiresAt <= now) sessions.delete(key);
    }
}

function createSession(): { token: string; expiresAt: number } {
    pruneExpiredSessions();
    const token = crypto.randomBytes(32).toString('base64url');
    const now = Date.now();
    const expiresAt = now + SESSION_TTL_MS;
    sessions.set(token, { token, createdAt: now, expiresAt });
    return { token, expiresAt };
}

export function extractBearerToken(req: Request): string | null {
    const auth = req.headers.authorization;
    if (!auth || typeof auth !== 'string') return null;
    const match = auth.match(/^Bearer\s+([A-Za-z0-9\-_]+)$/);
    return match ? match[1] : null;
}

export function isSessionValid(token: string | null): boolean {
    if (!token) return false;
    pruneExpiredSessions();
    const rec = sessions.get(token);
    if (!rec) return false;
    if (rec.expiresAt <= Date.now()) {
        sessions.delete(token);
        return false;
    }
    return true;
}

export function getAdminAuthStatus(req?: Request): {
    configured: boolean;
    mode: 'env' | 'claimed' | 'needs_setup';
    authenticated: boolean;
    expiresAt: number | null;
} {
    const envPass = getEnvPasscode();
    const stored = readStoredHash();
    const mode = envPass ? 'env' : stored ? 'claimed' : 'needs_setup';
    const token = req ? extractBearerToken(req) : null;
    const valid = isSessionValid(token);
    const rec = valid && token ? sessions.get(token) : undefined;
    return {
        configured: mode !== 'needs_setup',
        mode,
        authenticated: valid,
        expiresAt: rec ? rec.expiresAt : null
    };
}

export function bootstrapAdminPassword(password: string): { ok: boolean; error?: string; token?: string; expiresAt?: number } {
    if (getEnvPasscode()) {
        return { ok: false, error: 'Admin passcode is managed by environment configuration (ADMIN_PASSCODE).' };
    }
    if (readStoredHash()) {
        return { ok: false, error: 'Admin password has already been claimed.' };
    }
    const trimmed = String(password || '');
    if (trimmed.length < 8) {
        return { ok: false, error: 'Admin password must be at least 8 characters long.' };
    }
    ensureDataDir();
    const { salt, hash } = hashPassword(trimmed);
    const payload: StoredAdminHash = { salt, hash, createdAt: new Date().toISOString() };
    try {
        // Exclusive creation ('wx') guarantees only the very first setup request can claim admin access
        fs.writeFileSync(AUTH_FILE, JSON.stringify(payload, null, 2), { encoding: 'utf8', mode: 0o600, flag: 'wx' });
    } catch (err: unknown) {
        const code = err && typeof err === 'object' && 'code' in err ? String((err as { code?: unknown }).code) : '';
        if (code === 'EEXIST') {
            return { ok: false, error: 'Admin password has already been claimed.' };
        }
        throw err;
    }
    const session = createSession();
    return { ok: true, token: session.token, expiresAt: session.expiresAt };
}

export function loginAdmin(password: string): { ok: boolean; error?: string; token?: string; expiresAt?: number } {
    const candidate = String(password || '');
    if (!candidate) return { ok: false, error: 'Password is required.' };

    const envPass = getEnvPasscode();
    if (envPass) {
        // Constant-length HMAC comparison avoids leaking passcode length
        const key = crypto.createHash('sha256').update('anitrack-admin-compare').digest();
        const a = crypto.createHmac('sha256', key).update(candidate).digest('hex');
        const b = crypto.createHmac('sha256', key).update(envPass).digest('hex');
        if (!safeEqualStrings(a, b)) {
            return { ok: false, error: 'Invalid admin passcode.' };
        }
        const session = createSession();
        return { ok: true, token: session.token, expiresAt: session.expiresAt };
    }

    const stored = readStoredHash();
    if (!stored) {
        return { ok: false, error: 'No admin password has been set yet. Complete first-run setup first.' };
    }
    const { hash } = hashPassword(candidate, stored.salt);
    if (!safeEqualStrings(hash, stored.hash)) {
        return { ok: false, error: 'Invalid admin password.' };
    }
    const session = createSession();
    return { ok: true, token: session.token, expiresAt: session.expiresAt };
}

export function logoutAdmin(req: Request): void {
    const token = extractBearerToken(req);
    if (token) sessions.delete(token);
}

export function requireAdmin(req: Request, res: Response, next: NextFunction): void {
    const token = extractBearerToken(req);
    if (!isSessionValid(token)) {
        res.status(401).json({ error: 'Admin authentication required.' });
        return;
    }
    next();
}

interface RateBucket {
    count: number;
    resetAt: number;
}

function createAuthRateLimiter(maxAttempts: number, windowMs: number, message: string) {
    const buckets = new Map<string, RateBucket>();

    return (req: Request, res: Response, next: NextFunction): void => {
        const now = Date.now();
        // Prune expired buckets opportunistically to keep memory bounded
        if (buckets.size > 500) {
            for (const [key, b] of buckets.entries()) {
                if (b.resetAt <= now) buckets.delete(key);
            }
        }
        const ip = String(req.ip || req.socket?.remoteAddress || 'unknown').slice(0, 64);
        let bucket = buckets.get(ip);
        if (!bucket || bucket.resetAt <= now) {
            bucket = { count: 0, resetAt: now + windowMs };
            buckets.set(ip, bucket);
        }
        bucket.count += 1;
        if (bucket.count > maxAttempts) {
            const retryAfterSec = Math.max(1, Math.ceil((bucket.resetAt - now) / 1000));
            res.setHeader('Retry-After', String(retryAfterSec));
            res.status(429).json({ error: message, retryAfterSeconds: retryAfterSec });
            return;
        }
        next();
    };
}

export const loginRateLimiter = createAuthRateLimiter(
    10,
    15 * 60 * 1000,
    'Too many login attempts. Please wait a few minutes and try again.'
);

export const bootstrapRateLimiter = createAuthRateLimiter(
    5,
    15 * 60 * 1000,
    'Too many setup attempts. Please wait a few minutes and try again.'
);
