/**
 * src/env.ts — Loads and validates environment variables at startup.
 * v4: Credentials come from process.env ONLY (injected by Claude Desktop config).
 */

export interface EnvConfig {
    charusatUsername?: string;
    charusatPassword?: string;
    driveUniversityId?: string;
    driveInternalId?: string;
    driveApiKey?: string;
    cachePath: string;
    sessionPath: string;
    scanIntervalHours: number;
}

let config: EnvConfig | null = null;

export function loadEnv(): EnvConfig {
    if (config) return config;

    const username = process.env.CHARUSAT_USERNAME;
    const password = process.env.CHARUSAT_PASSWORD;

    if (!username || !password) {
        process.stderr.write(
            "⚠️  WARNING: CHARUSAT_USERNAME or CHARUSAT_PASSWORD env vars are missing. Student tools will return errors.\n"
        );
    }

    const driveUniversityId = process.env.CHARUSAT_EGOV_DRIVE_UNIVERSITY || "1ZjYavq8Gv4fZJzO68BO2E-O3zmVP07_8";
    const driveInternalId = process.env.CHARUSAT_EGOV_DRIVE_INTERNAL || "1aGyF-v8UxDRYCeOe7Nd7Gn4obeypD7iG";

    const homeDir = require('os').homedir();
    const defaultCachePath = require('path').join(homeDir, '.charusat-egov_drive_index.json');
    const defaultSessionPath = require('path').join(homeDir, '.charusat-egov_session.json');

    config = {
        charusatUsername: username,
        charusatPassword: password,
        driveUniversityId,
        driveInternalId,
        driveApiKey: process.env.CHARUSAT_EGOV_DRIVE_API_KEY,
        cachePath: process.env.CHARUSAT_EGOV_CACHE_PATH || defaultCachePath,
        sessionPath: process.env.CHARUSAT_EGOV_SESSION_PATH || defaultSessionPath,
        scanIntervalHours: parseFloat(process.env.CHARUSAT_EGOV_SCAN_INTERVAL_HOURS || '12'),
    };

    return config;
}

export function getEnv(): EnvConfig {
    if (!config) return loadEnv();
    return config;
}
