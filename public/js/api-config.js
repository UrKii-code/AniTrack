/**
 * AniTrack - Centralized Backend API Configuration (js/api-config.js)
 *
 * Set DEFAULT_PRODUCTION_API_BASE_URL to your deployed Node.js/Express backend URL
 * (for example, your Render service URL) when hosting the frontend on GitHub Pages.
 * Leave empty ("") if no separate backend is deployed yet — normal anime/manga
 * tracking and the bundled Watch Order database continue to work offline.
 */

const ApiConfig = {
    // Example: "https://your-anitrack-api.onrender.com" (NO trailing slash)
    DEFAULT_PRODUCTION_API_BASE_URL: '',

    _normalize(raw) {
        const str = String(raw || '').trim();
        if (!str) return '';
        try {
            const parsed = new URL(str);
            if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return '';
            // Reject placeholder URLs so we never send traffic to a fake domain
            if (/YOUR[-_]?BACKEND[-_]?URL|example\.com/i.test(parsed.hostname)) return '';
            const cleanPath = parsed.pathname.replace(/\/+$/, '');
            return `${parsed.origin}${cleanPath === '/' ? '' : cleanPath}`;
        } catch {
            return '';
        }
    },

    _isLocalOrSameOriginBackend() {
        if (typeof window === 'undefined' || !window.location) return false;
        const host = window.location.hostname;
        // Local development servers and full-stack AI Studio Run previews expose /api/* on the same origin
        return (
            host === 'localhost' ||
            host === '127.0.0.1' ||
            host === '::1' ||
            host === '[::1]' ||
            host.endsWith('.run.app')
        );
    },

    getMode() {
        const explicit = this._normalize(
            (typeof window !== 'undefined' && window.ANITRACK_API_BASE_URL) ||
            this.DEFAULT_PRODUCTION_API_BASE_URL
        );
        if (explicit) return 'configured';
        if (this._isLocalOrSameOriginBackend()) return 'same_origin';
        return 'unconfigured';
    },

    getBaseUrl() {
        const explicit = this._normalize(
            (typeof window !== 'undefined' && window.ANITRACK_API_BASE_URL) ||
            this.DEFAULT_PRODUCTION_API_BASE_URL
        );
        if (explicit) return explicit;
        return '';
    },

    isConfigured() {
        return this.getMode() !== 'unconfigured';
    },

    buildUrl(apiPath) {
        const normalizedPath = String(apiPath || '').startsWith('/') ? String(apiPath) : `/${String(apiPath || '')}`;
        if (!normalizedPath.startsWith('/api/')) {
            throw new Error(`Expected /api/ path, received: ${normalizedPath}`);
        }
        const base = this.getBaseUrl();
        return base ? `${base}${normalizedPath}` : normalizedPath;
    }
};

if (typeof window !== 'undefined') {
    window.ApiConfig = ApiConfig;
}
