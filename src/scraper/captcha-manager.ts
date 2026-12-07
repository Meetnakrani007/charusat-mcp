/**
 * src/scraper/captcha-manager.ts — Authentication state machine and pluggable
 * AuthProvider interface for CHARUSAT E-Gov MCP.
 *
 * Security & Compliance:
 * - Never stores or logs passwords, CAPTCHA solutions, tokens, or session cookies.
 * - Supports a human-in-the-loop CAPTCHA checkpoint (never automated solving).
 * - Allows swapping in an approved university API AuthProvider without modifying tools.
 */

export enum AuthState {
    INITIALIZING = "INITIALIZING",
    AUTHENTICATING = "AUTHENTICATING",
    CAPTCHA_REQUIRED = "CAPTCHA_REQUIRED",
    AUTHENTICATED = "AUTHENTICATED",
    SESSION_EXPIRED = "SESSION_EXPIRED",
    AUTH_FAILED = "AUTH_FAILED",
}

export interface CaptchaChallenge {
    imageBase64: string;
    mimeType: string;
    fetchedAt: number;
    expiresAt: number;
}

export interface AuthAttemptResult {
    authenticated: boolean;
    challenge?: CaptchaChallenge;
    reason?: string;
}

/**
 * Pluggable authentication provider contract.
 * An approved university integration (e.g., OAuth/API token service) can implement
 * this interface to replace web-form + CAPTCHA login without changing tool code.
 */
export interface AuthProvider {
    readonly name: string;
    initiateAuth(username: string, password: string): Promise<AuthAttemptResult>;
    submitCaptcha?(username: string, password: string, captchaCode: string): Promise<AuthAttemptResult>;
    verifyAuthenticatedSession?(): Promise<boolean>;
}

export interface AuthStatusSummary {
    state: AuthState;
    hasPendingChallenge: boolean;
    challengeExpiresAt: number | null;
    authenticatedAt: number | null;
    lastError: string | null;
}

const DEFAULT_CHALLENGE_TTL_MS = 3 * 60 * 1000; // 3 minutes

export class AuthStateManager {
    private state: AuthState = AuthState.INITIALIZING;
    private pendingChallenge: CaptchaChallenge | null = null;
    private authenticatedAt: number | null = null;
    private lastError: string | null = null;
    private readonly challengeTtlMs: number;

    constructor(challengeTtlMs: number = DEFAULT_CHALLENGE_TTL_MS) {
        this.challengeTtlMs = challengeTtlMs;
    }

    public getState(): AuthState {
        if (
            this.state === AuthState.CAPTCHA_REQUIRED &&
            this.pendingChallenge &&
            Date.now() >= this.pendingChallenge.expiresAt
        ) {
            this.pendingChallenge = null;
        }
        return this.state;
    }

    public getLastError(): string | null {
        return this.lastError;
    }

    public getPendingChallenge(): CaptchaChallenge | null {
        if (!this.pendingChallenge) return null;
        if (Date.now() >= this.pendingChallenge.expiresAt) {
            this.pendingChallenge = null;
            return null;
        }
        return this.pendingChallenge;
    }

    public hasValidChallenge(): boolean {
        return this.getState() === AuthState.CAPTCHA_REQUIRED && this.getPendingChallenge() !== null;
    }

    public beginAuthenticating(): void {
        this.state = AuthState.AUTHENTICATING;
        this.lastError = null;
    }

    public requireCaptcha(imageBase64: string, mimeType: string = "image/jpeg"): CaptchaChallenge {
        const now = Date.now();
        const challenge: CaptchaChallenge = {
            imageBase64,
            mimeType,
            fetchedAt: now,
            expiresAt: now + this.challengeTtlMs,
        };
        this.pendingChallenge = challenge;
        this.authenticatedAt = null;
        this.lastError = null;
        this.state = AuthState.CAPTCHA_REQUIRED;
        return challenge;
    }

    public markAuthenticated(): void {
        this.pendingChallenge = null;
        this.lastError = null;
        this.authenticatedAt = Date.now();
        this.state = AuthState.AUTHENTICATED;
    }

    public markSessionExpired(reason: string = "Session expired or redirected to login."): void {
        this.pendingChallenge = null;
        this.authenticatedAt = null;
        this.lastError = reason;
        this.state = AuthState.SESSION_EXPIRED;
    }

    public markFailed(reason: string): void {
        this.pendingChallenge = null;
        this.authenticatedAt = null;
        this.lastError = reason;
        this.state = AuthState.AUTH_FAILED;
    }

    public reset(): void {
        this.pendingChallenge = null;
        this.authenticatedAt = null;
        this.lastError = null;
        this.state = AuthState.INITIALIZING;
    }

    public getStatusSummary(): AuthStatusSummary {
        const activeChallenge = this.getPendingChallenge();
        return {
            state: this.getState(),
            hasPendingChallenge: activeChallenge !== null,
            challengeExpiresAt: activeChallenge ? activeChallenge.expiresAt : null,
            authenticatedAt: this.authenticatedAt,
            lastError: this.lastError,
        };
    }
}
