/**
 * src/drive/scanner.ts — Google Drive public folder scanner with Smart Delta strategy.
 *
 * Scrapes public Google Drive folder HTML pages (no API key needed).
 * Structure expected: Root → Year folders (2024, 2025, …) → PDF files.
 * Two root folder IDs: one for University, one for Internal papers.
 *
 * Caching strategy:
 *   - On first run: full scan → save drive_index.json
 *   - Subsequent starts: load from disk instantly → delta check in background
 *   - Every ~4.5h: smart delta (count files, rescan only changed folders)
 *   - Searches always hit in-memory index (instant, never blocks on Drive)
 *   - Atomic writes: write to .tmp then rename (prevents corruption on crash)
 */

import fs from 'fs';
import os from 'os';
import path from 'path';
import * as cheerio from 'cheerio';
import { getEnv } from '../env.js';
import {
    PaperEntry, PaperIndex, FolderSnapshot, DriveItem,
    extractBranch, parseFileName,
} from './types.js';

// ─── Constants ──────────────────────────────────────────────────────────────
function getSnapshotFilePath(): string {
    const env = getEnv();
    return path.join(path.dirname(path.resolve(env.cachePath)), '.charusat-egov_folder_snapshot.json');
}
const CACHE_FRESH_MS = 24 * 60 * 60 * 1000; // 24 hours — cache considered "fresh"

// ─── In-memory state ────────────────────────────────────────────────────────
let memoryIndex: PaperIndex | null = null;
let folderSnapshot: FolderSnapshot = {};
let syncTimer: ReturnType<typeof setInterval> | null = null;
let scanInProgress = false; // Prevent overlapping scans

// ─── Public API ─────────────────────────────────────────────────────────────

/** Returns the current in-memory paper index (never null after startup). */
export function getIndex(): PaperIndex {
    if (!memoryIndex) {
        memoryIndex = loadIndexFromDisk();
    }
    return memoryIndex;
}

/**
 * Starts the background delta sync scheduler with smart startup logic:
 *   - Cache exists + fresh (<24h):  Load from disk, skip initial scan
 *   - Cache exists + stale (>24h):  Load from disk immediately, delta in background
 *   - No cache:                     Full scan (first-time, ~30-60s), then start scheduler
 */
export function startBackgroundSync(): void {
    const env = getEnv();

    if (!env.driveUniversityId && !env.driveInternalId) {
        process.stderr.write("⚠️  No Drive folder IDs configured. Paper scanner disabled.\n");
        return;
    }

    // 1. Load persisted cache + snapshot synchronously (sub-second)
    memoryIndex = loadIndexFromDisk();
    folderSnapshot = loadSnapshotFromDisk();

    const cacheAge = Date.now() - new Date(memoryIndex.lastUpdated).getTime();
    const hasPapers = countPapers(memoryIndex) > 0;

    if (hasPapers && cacheAge < CACHE_FRESH_MS) {
        // Cache is fresh — skip initial scan, just schedule future deltas
        const total = countPapers(memoryIndex);
        process.stderr.write(
            `📦 Loaded ${total} papers from cache (${Math.round(cacheAge / 60000)}min old). Skipping initial scan.\n`
        );
    } else if (hasPapers) {
        // Cache exists but stale — serve immediately, rescan in background
        const total = countPapers(memoryIndex);
        process.stderr.write(
            `📦 Loaded ${total} papers from cache (${Math.round(cacheAge / 3600000)}h old, stale). Refreshing in background…\n`
        );
        runScanSafe();
    } else {
        // No cache at all — first-time full scan in background
        process.stderr.write("📦 No cached index found. Running first-time full scan in background…\n");
        runScanSafe();
    }

    // 2. Schedule recurring delta checks
    const intervalMs = env.scanIntervalHours * 60 * 60 * 1000;
    syncTimer = setInterval(() => runScanSafe(), intervalMs);
    syncTimer.unref();

    process.stderr.write(
        `📡 Drive scanner started (delta every ${env.scanIntervalHours}h)\n`
    );
}

/** Triggers a background refresh if the cache is stale. Returns immediately. */
export function refreshIfStale(): void {
    if (!memoryIndex) return;
    const cacheAge = Date.now() - new Date(memoryIndex.lastUpdated).getTime();
    const env = getEnv();
    const ttlMs = env.scanIntervalHours * 60 * 60 * 1000;
    if (cacheAge > ttlMs) {
        runScanSafe();
    }
}

// ─── Scan Runner (prevents overlapping scans, catches errors) ───────────────

function runScanSafe(): void {
    const env = getEnv();
    if (!env.driveApiKey) {
        process.stderr.write("⏭️  No Drive API key provided. Background sync disabled (using bundled cache only).\n");
        return;
    }

    if (scanInProgress) {
        process.stderr.write("⏭️  Scan already in progress, skipping.\n");
        return;
    }
    deltaCheck().catch(err => {
        process.stderr.write(`⚠️  Scan error (will retry next interval): ${err.message}\n`);
    });
}

// ─── Smart Delta Logic ──────────────────────────────────────────────────────

async function deltaCheck(): Promise<void> {
    const env = getEnv();
    if (!env.driveUniversityId && !env.driveInternalId) return;

    scanInProgress = true;
    process.stderr.write("⏳ Running Smart Delta check…\n");

    try {
        const index: PaperIndex = memoryIndex || {
            university: {},
            internal: {},
            lastUpdated: new Date().toISOString(),
        };
        const newSnapshot: FolderSnapshot = {};
        let changed = false;
        let totalScanned = 0;

        // Check each type root
        const roots: { id: string | undefined; type: 'university' | 'internal'; label: string }[] = [
            { id: env.driveUniversityId, type: 'university', label: 'University' },
            { id: env.driveInternalId, type: 'internal', label: 'Internal' },
        ];

        for (const root of roots) {
            if (!root.id) continue;

            process.stderr.write(`  📂 Scanning ${root.label} papers root…\n`);

            // List year subfolders
            let yearFolders: DriveItem[];
            try {
                yearFolders = await listDriveFolder(root.id);
            } catch (err: any) {
                process.stderr.write(`  ⚠️  Failed to list ${root.label} root: ${err.message}. Keeping existing data.\n`);
                // Preserve old snapshot entries for this root's folders
                for (const [fid, count] of Object.entries(folderSnapshot)) {
                    if (!(fid in newSnapshot)) newSnapshot[fid] = count;
                }
                continue;
            }

            const folders = yearFolders.filter(f => f.isFolder);
            process.stderr.write(`  📂 Found ${folders.length} year folders in ${root.label}\n`);

            for (const folder of folders) {
                let files: DriveItem[];
                try {
                    files = await listDriveFolder(folder.id);
                } catch (err: any) {
                    process.stderr.write(`  ⚠️  Failed to scan "${folder.name}": ${err.message}. Skipping.\n`);
                    // Preserve old count
                    if (folder.id in folderSnapshot) {
                        newSnapshot[folder.id] = folderSnapshot[folder.id];
                    }
                    continue;
                }

                const pdfCount = files.filter(f => !f.isFolder && f.name.toLowerCase().endsWith('.pdf')).length;
                newSnapshot[folder.id] = pdfCount;

                const oldCount = folderSnapshot[folder.id];

                if (oldCount !== undefined && oldCount === pdfCount) {
                    // No change — skip rescan
                    const existingCount = (index[root.type][folder.name.trim()] || []).length;
                    process.stderr.write(`  ✓ ${root.label}/${folder.name}: ${existingCount} papers (unchanged)\n`);
                    continue;
                }

                // Mismatch → rescan
                const delta = oldCount !== undefined ? `${oldCount} → ${pdfCount}` : `new: ${pdfCount}`;
                process.stderr.write(`  🔄 ${root.label}/${folder.name}: ${delta} files. Rescanning…\n`);
                changed = true;

                const yearName = folder.name.trim();
                const pdfs = files.filter(f => !f.isFolder && f.name.toLowerCase().endsWith('.pdf'));

                const papers: PaperEntry[] = pdfs.map(pdf => {
                    const parsed = parseFileName(pdf.name);
                    return {
                        code: parsed.code,
                        name: parsed.name,
                        branch: extractBranch(parsed.code),
                        url: `https://drive.google.com/file/d/${pdf.id}/view`,
                        year: yearName,
                        type: root.type,
                    };
                });

                index[root.type][yearName] = papers;
                totalScanned += papers.length;
                process.stderr.write(`  ✅ ${root.label}/${folder.name}: indexed ${papers.length} papers\n`);
            }
        }

        index.lastUpdated = new Date().toISOString();
        memoryIndex = index;
        folderSnapshot = newSnapshot;

        // Persist to disk (atomic writes)
        atomicWriteJSON(path.resolve(env.cachePath), index);
        atomicWriteJSON(getSnapshotFilePath(), newSnapshot);

        const total = countPapers(index);
        if (changed) {
            process.stderr.write(`✅ Delta complete. ${totalScanned} papers rescanned. Index: ${total} total.\n`);
        } else {
            process.stderr.write(`✅ Delta complete. No changes. Index: ${total} papers.\n`);
        }
    } finally {
        scanInProgress = false;
    }
}

// ─── Google Drive Folder Listing ────────────────────────────────────────────

/**
 * Lists items in a public Google Drive folder.
 * Two strategies:
 *   1. REST API (if CHARUSAT_EGOV_DRIVE_API_KEY is set) — full pagination, gets ALL files
 *   2. HTML scraping (fallback) — limited to ~50 items per page
 */
async function listDriveFolder(folderId: string): Promise<DriveItem[]> {
    const env = getEnv();
    if (env.driveApiKey) {
        return listDriveFolderViaAPI(folderId, env.driveApiKey);
    }
    return listDriveFolderViaHTML(folderId);
}

// ─── Strategy 1: REST API with full pagination ─────────────────────────────

async function listDriveFolderViaAPI(folderId: string, apiKey: string): Promise<DriveItem[]> {
    const items: DriveItem[] = [];
    let pageToken: string | undefined = undefined;

    do {
        const params = new URLSearchParams({
            q: `'${folderId}' in parents and trashed=false`,
            fields: 'nextPageToken,files(id,name,mimeType)',
            pageSize: '1000',
            key: apiKey,
        });
        if (pageToken) params.set('pageToken', pageToken);

        const url = `https://www.googleapis.com/drive/v3/files?${params.toString()}`;
        const res = await fetch(url);

        if (!res.ok) {
            const body = await res.text();
            throw new Error(`Drive API error (HTTP ${res.status}): ${body.substring(0, 200)}`);
        }

        const data = await res.json() as {
            nextPageToken?: string;
            files: { id: string; name: string; mimeType: string }[];
        };

        for (const file of data.files) {
            items.push({
                id: file.id,
                name: file.name,
                isFolder: file.mimeType === 'application/vnd.google-apps.folder',
            });
        }

        pageToken = data.nextPageToken;
    } while (pageToken);

    return items;
}

// ─── Strategy 2: HTML scraping (fallback, ~50 items per page) ───────────────

async function listDriveFolderViaHTML(folderId: string): Promise<DriveItem[]> {
    const url = `https://drive.google.com/drive/folders/${folderId}?usp=sharing`;

    const res = await fetch(url, {
        headers: {
            'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
            'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
            'Accept-Language': 'en-US,en;q=0.9',
        },
        redirect: 'follow',
    });

    if (!res.ok) {
        throw new Error(`Drive folder fetch failed (HTTP ${res.status}) for ${folderId}`);
    }

    const html = await res.text();
    const items: DriveItem[] = [];
    const seenIds = new Set<string>();

    // ── Folders via data-id + data-tooltip ──────────────────────────────────
    const $ = cheerio.load(html);

    $('[data-id][data-tooltip]').each((_, el) => {
        const id = $(el).attr('data-id');
        const tooltip = $(el).attr('data-tooltip') || '';

        if (!id || id.length < 20 || id === folderId || id === '_gd') return;
        if (seenIds.has(id)) return;

        if (tooltip.includes('Shared folder')) {
            seenIds.add(id);
            const name = tooltip
                .replace(/\s*Shared folder\s*$/i, '')
                .replace(/\s*Google Drive folder\s*$/i, '')
                .trim();
            items.push({ id, name: name || id, isFolder: true });
        }
    });

    // ── PDFs from embedded JS data ──────────────────────────────────────────
    const pdfBlockPattern = /\[null,&quot;([\w_-]{25,})&quot;\][^]*?&quot;([^&]+\.pdf)&quot;/gi;
    let match;
    while ((match = pdfBlockPattern.exec(html)) !== null) {
        const id = match[1];
        const name = match[2];
        if (id !== folderId && !seenIds.has(id)) {
            seenIds.add(id);
            items.push({ id, name, isFolder: false });
        }
    }

    // ── Fallback: pair PDF names with IDs by order ──────────────────────────
    if (items.filter(i => !i.isFolder).length === 0) {
        const pdfNamePattern = /&quot;([^&]+\.pdf)&quot;/gi;
        const pdfNames: string[] = [];
        while ((match = pdfNamePattern.exec(html)) !== null) {
            if (!pdfNames.includes(match[1])) pdfNames.push(match[1]);
        }

        const fileIdPattern = /\[null,&quot;([\w_-]{25,})&quot;\]/g;
        const fileIds: string[] = [];
        while ((match = fileIdPattern.exec(html)) !== null) {
            if (!fileIds.includes(match[1]) && match[1] !== folderId) {
                fileIds.push(match[1]);
            }
        }

        const count = Math.min(fileIds.length, pdfNames.length);
        for (let i = 0; i < count; i++) {
            if (!seenIds.has(fileIds[i])) {
                seenIds.add(fileIds[i]);
                items.push({ id: fileIds[i], name: pdfNames[i], isFolder: false });
            }
        }
    }

    return items;
}

// ─── Persistence Helpers ────────────────────────────────────────────────────

/**
 * Atomic write: writes to a temp file in the same directory, then renames.
 * Prevents corruption if the process crashes mid-write.
 */
function atomicWriteJSON(filePath: string, data: any): void {
    const resolved = path.resolve(filePath);
    const tmpPath = resolved + '.tmp.' + process.pid;
    try {
        fs.writeFileSync(tmpPath, JSON.stringify(data, null, 2), 'utf-8');
        fs.renameSync(tmpPath, resolved);
    } catch (err: any) {
        process.stderr.write(`⚠️  Failed to save ${resolved}: ${err.message}\n`);
        // Clean up temp file if rename failed
        try { fs.unlinkSync(tmpPath); } catch { /* ignore */ }
    }
}

function loadIndexFromDisk(): PaperIndex {
    const env = getEnv();
    const cachePath = path.resolve(env.cachePath);
    
    // If cache doesn't exist in home dir, try to copy the bundled one
    if (!fs.existsSync(cachePath)) {
        // __dirname is usually dist/drive, so go up two levels to root
        const bundledCache = path.join(__dirname, '..', '..', 'drive_index.json');
        if (fs.existsSync(bundledCache)) {
            try {
                fs.copyFileSync(bundledCache, cachePath);
                process.stderr.write(`📥 Copied bundled pre-built cache to ${cachePath}\n`);
            } catch (err: any) {
                process.stderr.write(`⚠️ Failed to copy bundled cache: ${err.message}\n`);
            }
        }
    }

    try {
        if (fs.existsSync(cachePath)) {
            const raw = fs.readFileSync(cachePath, 'utf-8');
            const parsed = JSON.parse(raw) as PaperIndex;
            process.stderr.write(`📂 Cache loaded from ${cachePath}\n`);
            return parsed;
        }
    } catch (err: any) {
        process.stderr.write(`⚠️  Failed to load cache from ${cachePath}: ${err.message}\n`);
    }
    return { university: {}, internal: {}, lastUpdated: new Date(0).toISOString() };
}

function loadSnapshotFromDisk(): FolderSnapshot {
    try {
        const snapshotFile = getSnapshotFilePath();
        if (fs.existsSync(snapshotFile)) {
            return JSON.parse(fs.readFileSync(snapshotFile, 'utf-8'));
        }
    } catch {
        // Ignore
    }
    return {};
}

function countPapers(index: PaperIndex): number {
    let total = 0;
    for (const yearGroup of [index.university, index.internal]) {
        for (const papers of Object.values(yearGroup)) {
            total += papers.length;
        }
    }
    return total;
}
