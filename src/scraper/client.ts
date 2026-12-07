import fs from 'fs';
import path from 'path';
import { getEnv } from '../env.js';
import {
    MissingCredentialsError,
    AuthenticationError,
    CaptchaRequiredError,
    SessionExpiredError,
    NetworkError,
} from './errors.js';
import {
    AuthProvider,
    AuthState,
    AuthStateManager,
    AuthStatusSummary,
    CaptchaChallenge,
} from './captcha-manager.js';
import {
    parseUserInfo,
    parseFeesData,
    parseAttendanceHtml,
    extractPayloadValues,
    parseTimetablePopup,
} from './parser.js';
import { CharusatPrivateAPI } from './private-api.js';

export interface ScraperOptions {
    fetchImpl?: typeof fetch;
    authProvider?: AuthProvider;
    authManager?: AuthStateManager;
    sessionPath?: string;
    sessionTtlMs?: number;
}

const DEFAULT_SESSION_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours

/**
 * Checks whether an HTTP response URL or HTML body represents the unauthenticated
 * CHARUSAT login page rather than an authenticated portal page.
 */
export function isLoginPageResponse(html: string, responseUrl?: string): boolean {
    if (responseUrl) {
        const lowerUrl = responseUrl.toLowerCase();
        if (lowerUrl.endsWith('/egov/') || lowerUrl.endsWith('/egov') || lowerUrl.includes('home.aspx')) {
            return true;
        }
    }
    return (
        html.includes('txtUserName') ||
        html.includes('txtCaptchaInput') ||
        html.includes('Captcha.ashx')
    );
}

/**
 * Checks whether an HTML response from frmAppSelection.aspx contains expected
 * authenticated dashboard markers.
 */
export function isAuthenticatedDashboardHtml(html: string): boolean {
    if (isLoginPageResponse(html)) return false;
    return (
        html.includes('grdGrossAtt') ||
        html.includes('gvfees') ||
        html.includes('gvTimetable_stu') ||
        html.includes('frmAppSelection') ||
        html.includes('lnkLogout') ||
        html.includes('lblUserName')
    );
}

export class CharusatScraper {
    private BASE_URL = "https://support.charusat.edu.in/egov";
    private cookies: Map<string, string> = new Map();
    private loginPayloadValues: Record<string, string> = {};
    private privateApi: CharusatPrivateAPI = new CharusatPrivateAPI();
    private fetchImpl: typeof fetch;
    private authManager: AuthStateManager;
    private authProvider: AuthProvider;
    private sessionPath: string;
    private sessionTtlMs: number;
    private sessionLoadedFromDisk = false;

    private HEADERS = {
        "authority": "support.charusat.edu.in",
        "accept": "*/*",
        "accept-language": "en",
        "cache-control": "no-cache",
        "content-type": "application/x-www-form-urlencoded; charset=UTF-8",
        "origin": "https://support.charusat.edu.in",
        "referer": "https://support.charusat.edu.in/egov/",
        "user-agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
        "x-microsoftajax": "Delta=true",
    };

    constructor(options: ScraperOptions = {}) {
        this.fetchImpl = options.fetchImpl || fetch;
        this.authManager = options.authManager || new AuthStateManager();
        this.sessionPath = options.sessionPath || getEnv().sessionPath;
        this.sessionTtlMs = options.sessionTtlMs ?? DEFAULT_SESSION_TTL_MS;
        this.authProvider = options.authProvider || this.createDefaultWebAuthProvider();
    }

    private saveSessionToDisk(username: string): void {
        try {
            const resolved = path.resolve(this.sessionPath);
            const tmpPath = `${resolved}.tmp.${process.pid}`;
            const payload = {
                username,
                savedAt: Date.now(),
                expiresAt: Date.now() + this.sessionTtlMs,
                cookies: Array.from(this.cookies.entries()),
            };
            fs.writeFileSync(tmpPath, JSON.stringify(payload), { encoding: 'utf-8', mode: 0o600 });
            fs.renameSync(tmpPath, resolved);
            try { fs.chmodSync(resolved, 0o600); } catch { /* ignore */ }
        } catch {
            // Non-fatal: session still works in memory for current process
        }
    }

    private loadSessionFromDisk(username: string): boolean {
        try {
            const resolved = path.resolve(this.sessionPath);
            if (!fs.existsSync(resolved)) return false;
            const raw = fs.readFileSync(resolved, 'utf-8');
            const parsed = JSON.parse(raw);
            if (
                !parsed ||
                parsed.username !== username ||
                typeof parsed.expiresAt !== 'number' ||
                Date.now() >= parsed.expiresAt ||
                !Array.isArray(parsed.cookies)
            ) {
                this.clearSessionFromDisk();
                return false;
            }
            this.cookies.clear();
            for (const entry of parsed.cookies) {
                if (Array.isArray(entry) && entry.length === 2 && typeof entry[0] === 'string' && typeof entry[1] === 'string') {
                    this.cookies.set(entry[0], entry[1]);
                }
            }
            return this.cookies.size > 0;
        } catch {
            return false;
        }
    }

    private clearSessionFromDisk(): void {
        try {
            const resolved = path.resolve(this.sessionPath);
            if (fs.existsSync(resolved)) fs.unlinkSync(resolved);
        } catch {
            // Ignore cleanup failure
        }
    }

    private extractCookies(response: Response) {
        const setCookieHeaders = response.headers.getSetCookie();
        for (const cookieStr of setCookieHeaders) {
            const match = cookieStr.match(/^([^=]+)=([^;]+)/);
            if (match) this.cookies.set(match[1], match[2]);
        }
    }

    private getCookieString(): string {
        return Array.from(this.cookies.entries())
            .map(([key, value]) => `${key}=${value}`)
            .join('; ');
    }

    public async fetchWithCookies(url: string, options: RequestInit = {}): Promise<Response> {
        const headers = new Headers(options.headers || Object.entries(this.HEADERS));
        if (this.cookies.size > 0) headers.set('Cookie', this.getCookieString());

        try {
            const response = await this.fetchImpl(url, { ...options, headers });
            this.extractCookies(response);
            return response;
        } catch (err: any) {
            throw new NetworkError(`Network request failed: ${err?.message || 'Unknown error'}`);
        }
    }

    private getCredentials(): { username: string; password: string } {
        const username = process.env.CHARUSAT_USERNAME;
        const password = process.env.CHARUSAT_PASSWORD;

        if (!username || !password) {
            throw new MissingCredentialsError();
        }
        return { username, password };
    }

    public getAuthState(): AuthState {
        return this.authManager.getState();
    }

    public getAuthStatus(): AuthStatusSummary {
        return this.authManager.getStatusSummary();
    }

    /**
     * Clears in-memory cookies, persisted 24h session file, and resets auth state.
     */
    public logout(): void {
        this.cookies.clear();
        this.loginPayloadValues = {};
        this.sessionLoadedFromDisk = false;
        this.clearSessionFromDisk();
        this.authManager.reset();
    }

    /**
     * Default web-portal AuthProvider supporting ASP.NET ViewState, session cookies,
     * and human-in-the-loop CAPTCHA verification.
     */
    private createDefaultWebAuthProvider(): AuthProvider {
        return {
            name: "charusat-web-captcha",
            initiateAuth: async () => {
                this.cookies.clear();
                this.loginPayloadValues = {};

                const initialRes = await this.fetchWithCookies(`${this.BASE_URL}/`, {
                    method: 'GET',
                    headers: {
                        "accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
                        "user-agent": this.HEADERS["user-agent"],
                    },
                });
                if (!initialRes.ok) {
                    return {
                        authenticated: false,
                        reason: `Login page returned HTTP ${initialRes.status}.`,
                    };
                }

                const html = await initialRes.text();
                this.loginPayloadValues = extractPayloadValues(html);

                if (html.includes('txtCaptchaInput') || html.includes('Captcha.ashx')) {
                    const captchaRes = await this.fetchWithCookies(`${this.BASE_URL}/Captcha.ashx`, {
                        method: 'GET',
                        headers: {
                            "accept": "image/avif,image/webp,image/apng,image/*,*/*;q=0.8",
                            "referer": `${this.BASE_URL}/`,
                            "user-agent": this.HEADERS["user-agent"],
                        },
                    });

                    if (!captchaRes.ok) {
                        return {
                            authenticated: false,
                            reason: `Failed to load CAPTCHA image (HTTP ${captchaRes.status}).`,
                        };
                    }

                    const arrayBuf = await captchaRes.arrayBuffer();
                    const imageBase64 = Buffer.from(arrayBuf).toString('base64');
                    const mimeType = captchaRes.headers.get('content-type') || 'image/jpeg';

                    return {
                        authenticated: false,
                        challenge: {
                            imageBase64,
                            mimeType,
                            fetchedAt: Date.now(),
                            expiresAt: Date.now() + 3 * 60 * 1000,
                        },
                    };
                }

                return {
                    authenticated: false,
                    reason: "Unexpected login page structure.",
                };
            },

            submitCaptcha: async (username: string, password: string, captchaCode: string) => {
                const trimmedCode = captchaCode.trim();
                if (!trimmedCode) {
                    return { authenticated: false, reason: "CAPTCHA code cannot be empty." };
                }

                const formData = new URLSearchParams();
                formData.append("ScriptManager1", "up1|btnLogin");
                formData.append("__EVENTTARGET", "btnLogin");
                formData.append("__EVENTARGUMENT", "");
                formData.append("__VIEWSTATE", this.loginPayloadValues["__VIEWSTATE"] || "");
                formData.append("__VIEWSTATEGENERATOR", this.loginPayloadValues["__VIEWSTATEGENERATOR"] || "");
                if (this.loginPayloadValues["__EVENTVALIDATION"]) {
                    formData.append("__EVENTVALIDATION", this.loginPayloadValues["__EVENTVALIDATION"]);
                }
                formData.append("txtUserName", username);
                formData.append("txtPassword", password);
                formData.append("txtCaptchaInput", trimmedCode);
                formData.append("__ASYNCPOST", "true");

                const loginRes = await this.fetchWithCookies(`${this.BASE_URL}/`, {
                    method: 'POST',
                    body: formData.toString(),
                    headers: this.HEADERS,
                });

                const loginBody = await loginRes.text();
                const lowerBody = loginBody.toLowerCase();

                if (lowerBody.includes('invalid captcha') || lowerBody.includes('captcha')) {
                    if (lowerBody.includes('invalid') || lowerBody.includes('incorrect') || lowerBody.includes('wrong')) {
                        return { authenticated: false, reason: "Invalid CAPTCHA code. Please request a fresh CAPTCHA." };
                    }
                }
                if (lowerBody.includes('invalid user') || lowerBody.includes('invalid password') || lowerBody.includes('incorrect')) {
                    return { authenticated: false, reason: "Invalid CHARUSAT username or password." };
                }

                // Do not rely on cookie presence alone: verify an actual authenticated page response.
                const verified = await this.verifyPortalSession();
                if (!verified) {
                    return {
                        authenticated: false,
                        reason: "Login was not accepted by the portal (credentials or CAPTCHA may be incorrect).",
                    };
                }

                return { authenticated: true };
            },

            verifyAuthenticatedSession: async () => {
                return this.verifyPortalSession();
            },
        };
    }

    /**
     * Verifies session validity by requesting frmAppSelection.aspx and checking
     * for authenticated dashboard content rather than cookies alone.
     */
    private async verifyPortalSession(): Promise<boolean> {
        const res = await this.fetchWithCookies(`${this.BASE_URL}/frmAppSelection.aspx`, {
            method: 'GET',
            headers: {
                "accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
                "user-agent": this.HEADERS["user-agent"],
            },
        });
        if (!res.ok) return false;
        const html = await res.text();
        if (isLoginPageResponse(html, res.url)) return false;
        return isAuthenticatedDashboardHtml(html);
    }

    /**
     * Starts a login attempt or returns the active CAPTCHA challenge for human verification.
     */
    public async initiateLoginChallenge(): Promise<CaptchaChallenge | null> {
        const { username, password } = this.getCredentials();
        this.authManager.beginAuthenticating();

        try {
            const result = await this.authProvider.initiateAuth(username, password);

            if (result.authenticated) {
                const verified = this.authProvider.verifyAuthenticatedSession
                    ? await this.authProvider.verifyAuthenticatedSession()
                    : true;
                if (verified) {
                    this.authManager.markAuthenticated();
                    return null;
                }
                this.authManager.markFailed("Authenticated session verification failed.");
                throw new AuthenticationError("Authenticated session verification failed.");
            }

            if (result.challenge) {
                return this.authManager.requireCaptcha(
                    result.challenge.imageBase64,
                    result.challenge.mimeType
                );
            }

            const reason = result.reason || "Authentication failed.";
            this.authManager.markFailed(reason);
            throw new AuthenticationError(reason);
        } catch (err) {
            if (
                err instanceof MissingCredentialsError ||
                err instanceof AuthenticationError ||
                err instanceof CaptchaRequiredError
            ) {
                throw err;
            }
            const msg = err instanceof Error ? err.message : "Network error during authentication.";
            this.authManager.markFailed(msg);
            throw new NetworkError(msg);
        }
    }

    /**
     * Completes human-verified login using the CAPTCHA code entered by the user.
     */
    public async submitCaptcha(captchaCode: string): Promise<boolean> {
        const { username, password } = this.getCredentials();

        if (!this.authManager.hasValidChallenge()) {
            throw new CaptchaRequiredError(
                "No active CAPTCHA challenge (or it expired). Call get_login_captcha to fetch a new CAPTCHA image."
            );
        }

        if (!this.authProvider.submitCaptcha) {
            throw new AuthenticationError("Configured auth provider does not use CAPTCHA submission.");
        }

        this.authManager.beginAuthenticating();
        try {
            const result = await this.authProvider.submitCaptcha(username, password, captchaCode);
            if (!result.authenticated) {
                const reason = result.reason || "CAPTCHA or credential verification failed.";
                this.authManager.markFailed(reason);
                throw new AuthenticationError(reason);
            }

            this.authManager.markAuthenticated();
            this.saveSessionToDisk(username);
            return true;
        } catch (err) {
            if (err instanceof AuthenticationError || err instanceof MissingCredentialsError) {
                throw err;
            }
            const msg = err instanceof Error ? err.message : "Network error during CAPTCHA verification.";
            this.authManager.markFailed(msg);
            throw new NetworkError(msg);
        }
    }

    /**
     * Ensures an active, verified session exists before running portal scraping tools.
     * Throws CaptchaRequiredError or SessionExpiredError when human verification is needed.
     */
    public async ensureSession(): Promise<boolean> {
        const { username } = this.getCredentials();

        let currentState = this.authManager.getState();

        // Attempt to restore a persisted 24h session once on cold start, then verify it live.
        if (currentState === AuthState.INITIALIZING && !this.sessionLoadedFromDisk) {
            this.sessionLoadedFromDisk = true;
            if (this.loadSessionFromDisk(username)) {
                const stillValid = this.authProvider.verifyAuthenticatedSession
                    ? await this.authProvider.verifyAuthenticatedSession()
                    : false;
                if (stillValid) {
                    this.authManager.markAuthenticated();
                    return true;
                }
                this.cookies.clear();
                this.clearSessionFromDisk();
            }
        }

        currentState = this.authManager.getState();

        if (currentState === AuthState.AUTHENTICATED) {
            if (this.authProvider.verifyAuthenticatedSession) {
                const stillValid = await this.authProvider.verifyAuthenticatedSession();
                if (!stillValid) {
                    this.cookies.clear();
                    this.clearSessionFromDisk();
                    this.authManager.markSessionExpired();
                    throw new SessionExpiredError();
                }
            }
            return true;
        }

        if (currentState === AuthState.SESSION_EXPIRED) {
            const challenge = await this.initiateLoginChallenge();
            if (challenge) {
                throw new SessionExpiredError(
                    "Your CHARUSAT session expired. A new CAPTCHA is ready—please view it with get_login_captcha and verify with submit_captcha."
                );
            }
            return true;
        }

        if (this.authManager.hasValidChallenge()) {
            throw new CaptchaRequiredError(undefined, this.authManager.getPendingChallenge()!);
        }

        const challenge = await this.initiateLoginChallenge();
        if (challenge) {
            throw new CaptchaRequiredError(undefined, challenge);
        }

        return true;
    }

    private assertNotLoginRedirect(html: string, responseUrl?: string): void {
        if (isLoginPageResponse(html, responseUrl)) {
            this.cookies.clear();
            this.clearSessionFromDisk();
            this.authManager.markSessionExpired();
            throw new SessionExpiredError();
        }
    }

    // ==========================================
    // SCRAPING METHODS
    // ==========================================

    public async getProfile() {
        await this.ensureSession();
        const response = await this.fetchWithCookies(`${this.BASE_URL}/SES/frmEnrollment.aspx`);
        const html = await response.text();
        this.assertNotLoginRedirect(html, response.url);
        return parseUserInfo(html);
    }

    public async getAttendance() {
        await this.ensureSession();
        const payloadRes = await this.fetchWithCookies(`${this.BASE_URL}/frmAppSelection.aspx`);
        const dashHtml = await payloadRes.text();
        this.assertNotLoginRedirect(dashHtml, payloadRes.url);

        const payloadValues = extractPayloadValues(dashHtml);

        const formData = new URLSearchParams();
        formData.append("ScriptManager1", "UpGrossAtt|grdGrossAtt$ctl01$lnkRequestViewTT");
        formData.append("__EVENTTARGET", "");
        formData.append("__EVENTARGUMENT", "");
        formData.append("__VIEWSTATE", payloadValues["__VIEWSTATE"] || "");
        formData.append("__VIEWSTATEGENERATOR", payloadValues["__VIEWSTATEGENERATOR"] || "");
        formData.append("__EVENTVALIDATION", payloadValues["__EVENTVALIDATION"] || "");
        formData.append("__ASYNCPOST", "true");
        formData.append("grdGrossAtt$ctl01$lnkRequestViewTT.x", "242");
        formData.append("grdGrossAtt$ctl01$lnkRequestViewTT.y", "80");

        const response = await this.fetchWithCookies(`${this.BASE_URL}/frmAppSelection.aspx`, {
            method: 'POST',
            body: formData.toString(),
            headers: this.HEADERS,
        });

        const html = await response.text();
        this.assertNotLoginRedirect(html, response.url);
        return parseAttendanceHtml(html);
    }

    public async getFees() {
        await this.ensureSession();
        const payloadRes = await this.fetchWithCookies(`${this.BASE_URL}/frmAppSelection.aspx`);
        const dashHtml = await payloadRes.text();
        this.assertNotLoginRedirect(dashHtml, payloadRes.url);

        const payloadValues = extractPayloadValues(dashHtml);

        const formData = new URLSearchParams();
        formData.append("ScriptManager1", "upPendingAtt|gvfees$ctl01$lnkgvFees");
        formData.append("__EVENTTARGET", "ddlsemester");
        formData.append("__EVENTARGUMENT", "");
        formData.append("__VIEWSTATE", payloadValues["__VIEWSTATE"] || "");
        formData.append("__VIEWSTATEGENERATOR", payloadValues["__VIEWSTATEGENERATOR"] || "");
        formData.append("__EVENTVALIDATION", payloadValues["__EVENTVALIDATION"] || "");
        formData.append("__ASYNCPOST", "true");
        formData.append("gvfees$ctl01$lnkgvFees.x", "281");
        formData.append("gvfees$ctl01$lnkgvFees.y", "127");

        const response = await this.fetchWithCookies(`${this.BASE_URL}/frmAppSelection.aspx`, {
            method: 'POST',
            body: formData.toString(),
            headers: this.HEADERS,
        });

        const html = await response.text();
        this.assertNotLoginRedirect(html, response.url);
        return parseFeesData(html);
    }

    // ==========================================
    // API METHODS
    // ==========================================

    public async getResult(semester: number) {
        return await this.privateApi.getResultData(semester);
    }

    public async getAttendanceStatus(dateStr?: string) {
        await this.ensureSession();

        const dashRes = await this.fetchWithCookies(`${this.BASE_URL}/frmAppSelection.aspx`);
        const dashHtml = await dashRes.text();
        this.assertNotLoginRedirect(dashHtml, dashRes.url);

        const payloadValues = extractPayloadValues(dashHtml);

        const formData = new URLSearchParams();
        formData.append("ScriptManager1", "upTimeTable|gvTimetable_stu$ctl01$lnkRequestViewTT");
        formData.append("__EVENTTARGET", "");
        formData.append("__EVENTARGUMENT", "");
        formData.append("__VIEWSTATE", payloadValues["__VIEWSTATE"] || "");
        formData.append("__VIEWSTATEGENERATOR", payloadValues["__VIEWSTATEGENERATOR"] || "");
        formData.append("__EVENTVALIDATION", payloadValues["__EVENTVALIDATION"] || "");

        if (dateStr) {
            formData.append("txtdate", dateStr);
        }

        formData.append("__ASYNCPOST", "true");
        formData.append("gvTimetable_stu$ctl01$lnkRequestViewTT.x", "10");
        formData.append("gvTimetable_stu$ctl01$lnkRequestViewTT.y", "10");

        const response = await this.fetchWithCookies(`${this.BASE_URL}/frmAppSelection.aspx`, {
            method: 'POST',
            body: formData.toString(),
            headers: this.HEADERS,
        });

        const html = await response.text();
        this.assertNotLoginRedirect(html, response.url);
        return parseTimetablePopup(html);
    }
}
