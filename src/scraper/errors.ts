/**
 * src/scraper/errors.ts — Typed error classes for the scraper module.
 */

export interface CaptchaImagePayload {
    imageBase64: string;
    mimeType: string;
    expiresAt: number;
}

export class MissingCredentialsError extends Error {
    constructor(message?: string) {
        super(
            message ||
            "CHARUSAT_USERNAME and CHARUSAT_PASSWORD must be set in claude_desktop_config.json env section."
        );
        this.name = "MissingCredentialsError";
    }
}

export class CaptchaRequiredError extends Error {
    public readonly challenge?: CaptchaImagePayload;

    constructor(message?: string, challenge?: CaptchaImagePayload) {
        super(
            message ||
            "CHARUSAT e-Governance requires human CAPTCHA verification. Call get_login_captcha, view the image, and submit the code with submit_captcha."
        );
        this.name = "CaptchaRequiredError";
        this.challenge = challenge;
    }
}

export class SessionExpiredError extends Error {
    constructor(message?: string) {
        super(
            message ||
            "Your CHARUSAT e-Governance session has expired. Please re-verify using get_login_captcha and submit_captcha."
        );
        this.name = "SessionExpiredError";
    }
}

export class AuthenticationError extends Error {
    constructor(message: string) {
        super(message);
        this.name = "AuthenticationError";
    }
}

export class NetworkError extends Error {
    constructor(message: string) {
        super(message);
        this.name = "NetworkError";
    }
}

export class ParseError extends Error {
    constructor(message: string) {
        super(message);
        this.name = "ParseError";
    }
}
