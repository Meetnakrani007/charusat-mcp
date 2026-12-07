/**
 * src/drive/types.ts — Types, constants, and helpers for the Drive paper scanner.
 */

export interface PaperEntry {
    code: string;
    name: string;
    branch: string;
    url: string;
    year: string;
    type: 'university' | 'internal';
}

export interface YearGroup {
    [year: string]: PaperEntry[];
}

export interface PaperIndex {
    university: YearGroup;
    internal: YearGroup;
    lastUpdated: string;
}

export interface FolderSnapshot {
    [folderId: string]: number;
}

export interface DriveItem {
    id: string;
    name: string;
    isFolder: boolean;
}

/**
 * Maps course-code prefixes to full branch names.
 * Extend this as new prefixes are discovered during scanning.
 */
export const BRANCH_PREFIXES: Record<string, string> = {
    'AIML': 'AI & Machine Learning',
    'CHUC': 'CHARUSAT University Core',
    'CSE': 'Computer Science & Engineering',
    'DCS': 'Computer Science (Dept.)',
    'MCA': 'Master of Computer Applications',
    'MBA': 'Master of Business Administration',
    'BME': 'Biomedical Engineering',
    'CE': 'Computer Engineering',
    'CL': 'Chemical Engineering',
    'CV': 'Civil Engineering',
    'CS': 'Cyber Security',
    'DS': 'Data Science',
    'EC': 'Electronics & Communication',
    'EE': 'Electrical Engineering',
    'IC': 'Instrumentation & Control',
    'IT': 'Information Technology',
    'ME': 'Mechanical Engineering',
    'MT': 'M.Tech',
    'AU': 'Automobile Engineering',
    'BT': 'Biotechnology',
    'BC': 'Basic Course',
    'OC': 'Open/Common Course',
    'PH': 'Pharmacy',
};

/**
 * Derive the branch prefix from a course code (e.g. "AIML313" → "AIML").
 */
export function extractBranch(code: string): string {
    const upper = code.toUpperCase();
    // Try longest prefix first so AIML matches before AI
    const sorted = Object.keys(BRANCH_PREFIXES).sort((a, b) => b.length - a.length);
    for (const prefix of sorted) {
        if (upper.startsWith(prefix)) return prefix;
    }
    // Fallback: extract alphabetic prefix
    const m = upper.match(/^([A-Z]+)/);
    return m ? m[1] : 'UNKNOWN';
}

/**
 * Parse a PDF filename into a course code and readable subject name.
 * Handles patterns found in the actual CHARUSAT Drive:
 *   1. "AIML313 SOFTWARE ENGINEERING.pdf"  → code: AIML313, name: Software Engineering
 *   2. "AOC_CHUC551.pdf"                  → code: CHUC551, name: Chuc551
 *   3. "bc102.pdf" or "bc102 (2).pdf"     → code: BC102,  name: Bc102
 */
export function parseFileName(filename: string): { code: string; name: string } {
    let base = filename.replace(/\.pdf$/i, '').trim();

    // Strip "AOC_" prefix (common in CHARUSAT papers)
    if (base.toUpperCase().startsWith('AOC_')) {
        base = base.substring(4);
    }

    // Remove copy numbering like " (2)", " (3)" etc.
    base = base.replace(/\s*\(\d+\)\s*$/, '').trim();

    // Pattern 1: "AIML313 SOFTWARE ENGINEERING" — code + subject
    const spaceMatch = base.match(/^([A-Za-z]+\d+)\s+(.+)$/);
    if (spaceMatch) {
        return {
            code: spaceMatch[1].toUpperCase(),
            name: titleCase(spaceMatch[2]),
        };
    }

    // Pattern 2: "CE303_Software_Engineering" — underscore separated
    const parts = base.split('_');
    if (parts.length >= 2 && parts[0].match(/^[A-Za-z]+\d+$/)) {
        return {
            code: parts[0].toUpperCase(),
            name: titleCase(parts.slice(1).join(' ')),
        };
    }

    // Pattern 3: bare code like "bc102" or "CHUC551"
    const codeOnly = base.match(/^([A-Za-z]+\d+)$/);
    if (codeOnly) {
        return { code: codeOnly[1].toUpperCase(), name: titleCase(codeOnly[1]) };
    }

    // Last resort
    return { code: base.toUpperCase(), name: base };
}

function titleCase(str: string): string {
    return str
        .toLowerCase()
        .split(' ')
        .map(w => w.charAt(0).toUpperCase() + w.slice(1))
        .join(' ');
}
