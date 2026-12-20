import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { compile } from '@tailwindcss/node';
import { transform } from 'esbuild';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');

const inputFiles = [
    path.join(rootDir, 'index.html'),
    ...fs.readdirSync(path.join(rootDir, 'js'))
        .filter((f) => f.endsWith('.js'))
        .map((f) => path.join(rootDir, 'js', f))
];

// Extract potential Tailwind utility class candidates cleanly from HTML & JS template strings
const candidateSet = new Set();
const tokenRegex = /[a-zA-Z0-9_:\/.\-\[\]#%!]+/g;

for (const file of inputFiles) {
    const content = fs.readFileSync(file, 'utf8');
    const matches = content.match(tokenRegex);
    if (!matches) continue;
    for (const tok of matches) {
        if (tok.length > 0 && tok.length <= 120) {
            candidateSet.add(tok);
        }
    }
}

const cssEntry = `
@import "tailwindcss";
@custom-variant dark (&:where(.dark, .dark *));
@theme {
    --color-brand-50: #eef2ff;
    --color-brand-300: #a5b4fc;
    --color-brand-400: #818cf8;
    --color-brand-500: #6366f1;
    --color-brand-600: #4f46e5;
    --color-brand-900: #312e81;
    --color-cyber-pink: #ff2a85;
    --color-cyber-cyan: #00f0ff;
    --color-cyber-purple: #ab00ff;
    --color-cyber-dark: #030712;
    --color-cyber-anilist: #3db4f2;
    --font-sans: 'Inter', ui-sans-serif, system-ui, sans-serif;
}
`;

const compiler = await compile(cssEntry, {
    base: rootDir,
    onDependency: () => {}
});

const builtCss = compiler.build(Array.from(candidateSet));
const minified = await transform(builtCss, {
    loader: 'css',
    minify: true
});

const outPath = path.join(rootDir, 'css', 'tailwind.built.css');
fs.mkdirSync(path.dirname(outPath), { recursive: true });
fs.writeFileSync(outPath, minified.code, 'utf8');

const rawBytes = Buffer.byteLength(builtCss, 'utf8');
const minBytes = Buffer.byteLength(minified.code, 'utf8');
console.log(`Built css/tailwind.built.css: ${(minBytes / 1024).toFixed(1)} KB minified (${(rawBytes / 1024).toFixed(1)} KB raw) from ${inputFiles.length} files (${candidateSet.size} tokens scanned).`);
