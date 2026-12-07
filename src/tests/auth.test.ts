import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { AuthState, AuthStateManager, AuthProvider } from '../scraper/captcha-manager.js';
import { CharusatScraper } from '../scraper/client.js';
import { CharusatPrivateAPI } from '../scraper/private-api.js';
import {
    MissingCredentialsError,
    CaptchaRequiredError,
    SessionExpiredError,
    AuthenticationError,
    NetworkError,
} from '../scraper/errors.js';

function makeResponse(body: string | Uint8Array, init: { status?: number; url?: string; headers?: Record<string, string> } = {}): Response {
    const res = new Response(body as any, {
        status: init.status ?? 200,
        headers: init.headers,
    });
    if (init.url) {
        Object.defineProperty(res, 'url', { value: init.url });
    }
    return res;
}

test('AuthStateManager transitions through all 6 authentication states', async () => {
    const mgr = new AuthStateManager(50);

    assert.equal(mgr.getState(), AuthState.INITIALIZING);

    mgr.beginAuthenticating();
    assert.equal(mgr.getState(), AuthState.AUTHENTICATING);

    const challenge = mgr.requireCaptcha('ZmFrZS1pbWFnZQ==', 'image/jpeg');
    assert.equal(mgr.getState(), AuthState.CAPTCHA_REQUIRED);
    assert.equal(mgr.hasValidChallenge(), true);
    assert.equal(challenge.imageBase64, 'ZmFrZS1pbWFnZQ==');

    mgr.markAuthenticated();
    assert.equal(mgr.getState(), AuthState.AUTHENTICATED);
    assert.equal(mgr.hasValidChallenge(), false);
    assert.ok(mgr.getStatusSummary().authenticatedAt !== null);

    mgr.markSessionExpired('Portal redirected to login');
    assert.equal(mgr.getState(), AuthState.SESSION_EXPIRED);
    assert.equal(mgr.getLastError(), 'Portal redirected to login');

    mgr.markFailed('Invalid credentials');
    assert.equal(mgr.getState(), AuthState.AUTH_FAILED);
    assert.equal(mgr.getLastError(), 'Invalid credentials');

    mgr.reset();
    assert.equal(mgr.getState(), AuthState.INITIALIZING);
    assert.equal(mgr.getLastError(), null);
});

test('AuthStateManager expires pending CAPTCHA challenge after TTL', async () => {
    const mgr = new AuthStateManager(20);
    mgr.requireCaptcha('ZmFrZS1pbWFnZQ==', 'image/jpeg');
    assert.equal(mgr.hasValidChallenge(), true);

    await new Promise((r) => setTimeout(r, 35));
    assert.equal(mgr.hasValidChallenge(), false);
    assert.equal(mgr.getPendingChallenge(), null);
});

test('CharusatScraper throws MissingCredentialsError when env vars are absent', async () => {
    const prevUser = process.env.CHARUSAT_USERNAME;
    const prevPass = process.env.CHARUSAT_PASSWORD;
    delete process.env.CHARUSAT_USERNAME;
    delete process.env.CHARUSAT_PASSWORD;

    try {
        const scraper = new CharusatScraper();
        await assert.rejects(() => scraper.ensureSession(), MissingCredentialsError);
    } finally {
        if (prevUser !== undefined) process.env.CHARUSAT_USERNAME = prevUser;
        if (prevPass !== undefined) process.env.CHARUSAT_PASSWORD = prevPass;
    }
});

test('CharusatScraper requires human CAPTCHA verification and rejects cookie-only auth without dashboard', async () => {
    process.env.CHARUSAT_USERNAME = '23DCS000';
    process.env.CHARUSAT_PASSWORD = 'test-password';

    const mockFetch: typeof fetch = async (input) => {
        const url = String(input);
        if (url.endsWith('/egov/')) {
            return makeResponse(
                '<form id="form1"><input name="__VIEWSTATE" value="vs1" /><input name="__VIEWSTATEGENERATOR" value="vsg1" /><input id="txtUserName" /><input id="txtCaptchaInput" /><img id="imgCaptcha" src="Captcha.ashx" /></form>',
                { url: 'https://support.charusat.edu.in/egov/' }
            );
        }
        if (url.endsWith('/Captcha.ashx')) {
            return makeResponse(new Uint8Array([1, 2, 3]), {
                headers: { 'content-type': 'image/jpeg', 'set-cookie': 'ASP.NET_SessionId=abc123; path=/' },
            });
        }
        if (url.endsWith('/frmAppSelection.aspx')) {
            // Even if cookies exist, returning login HTML must NOT count as authenticated
            return makeResponse('<input id="txtUserName" /><input id="txtCaptchaInput" />', {
                url: 'https://support.charusat.edu.in/egov/',
            });
        }
        return makeResponse('', { status: 200 });
    };

    const scraper = new CharusatScraper({ fetchImpl: mockFetch });

    await assert.rejects(() => scraper.getProfile(), CaptchaRequiredError);
    assert.equal(scraper.getAuthState(), AuthState.CAPTCHA_REQUIRED);

    await assert.rejects(() => scraper.submitCaptcha('WRONG'), AuthenticationError);
    assert.equal(scraper.getAuthState(), AuthState.AUTH_FAILED);
});

test('CharusatScraper authenticates with human CAPTCHA, fetches profile, and detects session expiry', async () => {
    process.env.CHARUSAT_USERNAME = '23DCS000';
    process.env.CHARUSAT_PASSWORD = 'test-password';

    let sessionValid = false;

    const mockFetch: typeof fetch = async (input, init) => {
        const url = String(input);
        if (url.endsWith('/egov/') && (!init?.method || init.method === 'GET')) {
            return makeResponse(
                '<form id="form1"><input name="__VIEWSTATE" value="vs1" /><input name="__VIEWSTATEGENERATOR" value="vsg1" /><input id="txtUserName" /><input id="txtCaptchaInput" /></form>',
                { url: 'https://support.charusat.edu.in/egov/' }
            );
        }
        if (url.endsWith('/Captcha.ashx')) {
            return makeResponse(new Uint8Array([9, 8, 7]), {
                headers: { 'content-type': 'image/jpeg', 'set-cookie': 'ASP.NET_SessionId=sess1; path=/' },
            });
        }
        if (url.endsWith('/egov/') && init?.method === 'POST') {
            sessionValid = true;
            return makeResponse('OK', {
                headers: { 'set-cookie': '.ExternalApp=ext1; path=/' },
            });
        }
        if (url.endsWith('/frmAppSelection.aspx')) {
            if (!sessionValid) {
                return makeResponse('<input id="txtUserName" />', {
                    url: 'https://support.charusat.edu.in/egov/',
                });
            }
            return makeResponse('<div id="grdGrossAtt">Dashboard</div>', {
                url: 'https://support.charusat.edu.in/egov/frmAppSelection.aspx',
            });
        }
        if (url.endsWith('/SES/frmEnrollment.aspx')) {
            if (!sessionValid) {
                return makeResponse('<input id="txtUserName" />', {
                    url: 'https://support.charusat.edu.in/egov/',
                });
            }
            return makeResponse(
                '<input name="ctl00$ContentPlaceHolder1$txtIDNo" value="23DCS000" /><input name="ctl00$ContentPlaceHolder1$txtDisplayName" value="Test Student" />',
                { url: 'https://support.charusat.edu.in/egov/SES/frmEnrollment.aspx' }
            );
        }
        return makeResponse('', { status: 404 });
    };

    const scraper = new CharusatScraper({ fetchImpl: mockFetch });

    const challenge = await scraper.initiateLoginChallenge();
    assert.ok(challenge);
    assert.equal(scraper.getAuthState(), AuthState.CAPTCHA_REQUIRED);

    const ok = await scraper.submitCaptcha('q7L7U');
    assert.equal(ok, true);
    assert.equal(scraper.getAuthState(), AuthState.AUTHENTICATED);

    const profile = await scraper.getProfile();
    assert.equal(profile.id, '23DCS000');
    assert.equal(profile.displayName, 'Test Student');

    // Simulate server-side session expiry
    sessionValid = false;
    await assert.rejects(() => scraper.getProfile(), SessionExpiredError);
    assert.equal(scraper.getAuthState(), AuthState.SESSION_EXPIRED);
});

test('CharusatScraper supports pluggable approved AuthProvider without CAPTCHA', async () => {
    process.env.CHARUSAT_USERNAME = '23DCS000';
    process.env.CHARUSAT_PASSWORD = 'test-password';

    const mockProvider: AuthProvider = {
        name: 'approved-mock-sso',
        initiateAuth: async () => ({ authenticated: true }),
        verifyAuthenticatedSession: async () => true,
    };

    const mockFetch: typeof fetch = async (input) => {
        const url = String(input);
        if (url.endsWith('/SES/frmEnrollment.aspx')) {
            return makeResponse('<input name="ctl00$ContentPlaceHolder1$txtIDNo" value="23DCS000" />', {
                url: 'https://support.charusat.edu.in/egov/SES/frmEnrollment.aspx',
            });
        }
        return makeResponse('', { status: 200 });
    };

    const scraper = new CharusatScraper({ fetchImpl: mockFetch, authProvider: mockProvider });
    const profile = await scraper.getProfile();
    assert.equal(scraper.getAuthState(), AuthState.AUTHENTICATED);
    assert.equal(profile.id, '23DCS000');
});

test('CharusatScraper surfaces NetworkError and marks AUTH_FAILED on transport failure', async () => {
    process.env.CHARUSAT_USERNAME = '23DCS000';
    process.env.CHARUSAT_PASSWORD = 'test-password';

    const failingFetch: typeof fetch = async () => {
        throw new Error('ECONNREFUSED');
    };

    const scraper = new CharusatScraper({ fetchImpl: failingFetch });
    await assert.rejects(() => scraper.initiateLoginChallenge(), NetworkError);
    assert.equal(scraper.getAuthState(), AuthState.AUTH_FAILED);
});

test('CharusatScraper restores persisted 24h session across instances without re-prompting CAPTCHA', async () => {
    process.env.CHARUSAT_USERNAME = '23DCS000';
    process.env.CHARUSAT_PASSWORD = 'test-password';

    const tmpSession = path.join(os.tmpdir(), `charusat-test-session-${Date.now()}.json`);
    let serverSessionAlive = true;

    const mockFetch: typeof fetch = async (input, init) => {
        const url = String(input);
        if (url.endsWith('/egov/') && (!init?.method || init.method === 'GET')) {
            return makeResponse(
                '<form id="form1"><input name="__VIEWSTATE" value="vs1" /><input name="__VIEWSTATEGENERATOR" value="vsg1" /><input id="txtUserName" /><input id="txtCaptchaInput" /></form>',
                { url: 'https://support.charusat.edu.in/egov/' }
            );
        }
        if (url.endsWith('/Captcha.ashx')) {
            return makeResponse(new Uint8Array([9, 8, 7]), {
                headers: { 'content-type': 'image/jpeg', 'set-cookie': 'ASP.NET_SessionId=sess1; path=/' },
            });
        }
        if (url.endsWith('/egov/') && init?.method === 'POST') {
            return makeResponse('OK', {
                headers: { 'set-cookie': '.ExternalApp=ext1; path=/' },
            });
        }
        if (url.endsWith('/frmAppSelection.aspx')) {
            if (!serverSessionAlive) {
                return makeResponse('<input id="txtUserName" />', {
                    url: 'https://support.charusat.edu.in/egov/',
                });
            }
            return makeResponse('<div id="grdGrossAtt">Dashboard</div>', {
                url: 'https://support.charusat.edu.in/egov/frmAppSelection.aspx',
            });
        }
        if (url.endsWith('/SES/frmEnrollment.aspx')) {
            return makeResponse('<input name="ctl00$ContentPlaceHolder1$txtIDNo" value="23DCS000" />', {
                url: 'https://support.charusat.edu.in/egov/SES/frmEnrollment.aspx',
            });
        }
        return makeResponse('', { status: 404 });
    };

    try {
        // Instance 1: authenticate with human CAPTCHA
        const scraper1 = new CharusatScraper({ fetchImpl: mockFetch, sessionPath: tmpSession, sessionTtlMs: 24 * 60 * 60 * 1000 });
        await scraper1.initiateLoginChallenge();
        await scraper1.submitCaptcha('q7L7U');
        assert.equal(fs.existsSync(tmpSession), true);

        // Instance 2 (simulates MCP/Claude restart within 24h): restores & verifies without CAPTCHA
        const scraper2 = new CharusatScraper({ fetchImpl: mockFetch, sessionPath: tmpSession, sessionTtlMs: 24 * 60 * 60 * 1000 });
        const profile = await scraper2.getProfile();
        assert.equal(scraper2.getAuthState(), AuthState.AUTHENTICATED);
        assert.equal(profile.id, '23DCS000');

        // Instance 3 when server expires session: clears disk file & prompts CAPTCHA again
        serverSessionAlive = false;
        const scraper3 = new CharusatScraper({ fetchImpl: mockFetch, sessionPath: tmpSession, sessionTtlMs: 24 * 60 * 60 * 1000 });
        await assert.rejects(() => scraper3.getProfile(), CaptchaRequiredError);
        assert.equal(fs.existsSync(tmpSession), false);
    } finally {
        if (fs.existsSync(tmpSession)) fs.unlinkSync(tmpSession);
    }
});

test('CharusatPrivateAPI surfaces clear error when App API returns Invalid Access Key instead of TypeError', async () => {
    process.env.CHARUSAT_USERNAME = '23DCS000';
    process.env.CHARUSAT_PASSWORD = 'test-password';

    const origFetch = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes('eMethod219')) {
            return makeResponse(JSON.stringify({ UserDetails: [{ Message: 'Success', studentsysid: 12345 }] }));
        }
        if (url.includes('eMethod683')) {
            return makeResponse(JSON.stringify({ tblScheduleExam: [{ Message: 'Invalid Access Key', Status: -5 }] }));
        }
        return makeResponse('{}');
    }) as typeof fetch;

    try {
        const api = new CharusatPrivateAPI();
        await assert.rejects(
            () => api.getResultData(1),
            /CHARUSAT App API rejected exam schedule request: Invalid Access Key \(Status -5\)/
        );
    } finally {
        globalThis.fetch = origFetch;
    }
});

test('CharusatScraper.logout clears cookies, persisted session file, and resets auth state', async () => {
    process.env.CHARUSAT_USERNAME = '23DCS000';
    process.env.CHARUSAT_PASSWORD = 'test-password';

    const tmpSession = path.join(os.tmpdir(), `charusat-test-logout-${Date.now()}.json`);
    const mockFetch: typeof fetch = async (input, init) => {
        const url = String(input);
        if (url.endsWith('/egov/') && (!init?.method || init.method === 'GET')) {
            return makeResponse(
                '<form id="form1"><input name="__VIEWSTATE" value="vs1" /><input name="__VIEWSTATEGENERATOR" value="vsg1" /><input id="txtUserName" /><input id="txtCaptchaInput" /></form>',
                { url: 'https://support.charusat.edu.in/egov/' }
            );
        }
        if (url.endsWith('/Captcha.ashx')) {
            return makeResponse(new Uint8Array([9, 8, 7]), {
                headers: { 'content-type': 'image/jpeg', 'set-cookie': 'ASP.NET_SessionId=sess1; path=/' },
            });
        }
        if (url.endsWith('/egov/') && init?.method === 'POST') {
            return makeResponse('OK', { headers: { 'set-cookie': '.ExternalApp=ext1; path=/' } });
        }
        if (url.endsWith('/frmAppSelection.aspx')) {
            return makeResponse('<div id="grdGrossAtt">Dashboard</div>', {
                url: 'https://support.charusat.edu.in/egov/frmAppSelection.aspx',
            });
        }
        return makeResponse('', { status: 404 });
    };

    try {
        const scraper = new CharusatScraper({ fetchImpl: mockFetch, sessionPath: tmpSession });
        await scraper.initiateLoginChallenge();
        await scraper.submitCaptcha('q7L7U');
        assert.equal(scraper.getAuthState(), AuthState.AUTHENTICATED);
        assert.equal(fs.existsSync(tmpSession), true);

        scraper.logout();
        assert.equal(scraper.getAuthState(), AuthState.INITIALIZING);
        assert.equal(fs.existsSync(tmpSession), false);
    } finally {
        if (fs.existsSync(tmpSession)) fs.unlinkSync(tmpSession);
    }
});
