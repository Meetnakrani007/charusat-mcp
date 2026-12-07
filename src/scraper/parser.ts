import * as cheerio from 'cheerio';

// ==========================================
// 1. Parse Profile & User Info
// ==========================================
export function parseUserInfo(html: string) {
    const $ = cheerio.load(html);
    const data: Record<string, string> = {};

    const fields = {
        'ctl00$ContentPlaceHolder1$txtIDNo': 'id',
        'ctl00$ContentPlaceHolder1$txtRegDate': 'registrationDate',
        'ctl00$ContentPlaceHolder1$txtDateOfAdmission': 'admissionDate',
        'ctl00$ContentPlaceHolder1$txtDisplayName': 'displayName',
        'ctl00$ContentPlaceHolder1$txtNationality': 'nationality',
        'ctl00$ContentPlaceHolder1$txtBirthDate': 'birthDate',
        'ctl00$ContentPlaceHolder1$txtBirthPlace': 'birthplace',
    };

    // Extract basic fields
    for (const [fieldName, key] of Object.entries(fields)) {
        const val = $(`input[name="${fieldName}"]`).val();
        if (val) data[key] = val.toString().trim();
    }

    return data;
}

// ==========================================
// 2. Parse Previous Exam Details (SSC/HSC)
// ==========================================
export function parsePreviousExamDetails(html: string) {
    const $ = cheerio.load(html);
    const exams: any[] = [];

    $('#gvPrevExam tr').each((index, element) => {
        if (index === 0) return; // Skip header
        const cols = $(element).find('td');
        if (cols.length >= 4) {
            exams.push({
                examName: $(cols[0]).text().trim(),
                board: $(cols[1]).text().trim(),
                year: $(cols[2]).text().trim(),
                percentage: $(cols[3]).text().trim(),
            });
        }
    });

    return exams;
}

// ==========================================
// 3. Parse Fees Data
// ==========================================
export function parseFeesData(html: string) {
    const $ = cheerio.load(html);
    const feesData: any[] = [];

    $('#gvfees_details tr').each((index, element) => {
        if (index === 0) return; // Skip the header row

        const columns = $(element).find('td');
        if (columns.length >= 5) {
            feesData.push({
                semester: $(columns[0]).text().trim(),
                totalFees: $(columns[1]).text().trim(),
                receivedFees: $(columns[2]).text().trim(),
                scholarshipAmount: $(columns[3]).text().trim(),
                pendingFees: $(columns[4]).text().trim()
            });
        }
    });

    return feesData;
}

// ==========================================
// 4. Parse Gross Attendance
// ==========================================
function calculateGrossAttendance(attendanceList: string[]): number {
    let present = 0;
    let total = 0;

    for (const subject of attendanceList) {
        const parts = subject.split("/");
        if (parts.length === 2) {
            present += parseInt(parts[0], 10) || 0;
            total += parseInt(parts[1], 10) || 0;
        }
    }
    return total > 0 ? (present / total) * 100 : 0;
}

export function parseAttendanceHtml(html: string) {
    const $ = cheerio.load(html);
    const json_data: any = { data: [] };

    const lectureGrossText = $("#lblHeadAnnouncement").text();

    // Fallback in case the page layout changes
    if (!lectureGrossText) {
        return { error: "Could not find attendance data on the page." };
    }

    // Extract Semester Number
    const semMatch = lectureGrossText.match(/Semester\s+(\d+)/i);
    if (semMatch) {
        json_data.semester = semMatch[1];
    }

    // Build Course Name Mapping
    const courseNames: Record<string, string> = {};
    $('#gvGAttSubjectsPop td').each((i, el) => {
        const text = $(el).text().trim();
        if (text.match(/^[A-Z0-9]+$/)) { // Looks like a course code
            const nextTdText = $(el).next('td').text().trim();
            if (nextTdText) courseNames[text] = nextTdText;
        }
    });

    // Parse Main Attendance Table
    $('#gvGrossAttPop tr').each((index, element) => {
        if (index === 0) return; // Skip header

        const columns = $(element).find('td');
        if (columns.length >= 4) {
            const courseCode = $(columns[0]).find('span').text().trim();
            const classType = $(columns[1]).find('span').text().trim();
            const presentTotal = $(columns[2]).text().replace(/[\n\r ]/g, '').trim();
            const percentage = $(columns[3]).text().trim();

            json_data.data.push({
                courseCode: courseCode,
                courseName: courseNames[courseCode] || '',
                classType: classType,
                attendance: presentTotal,
                percentage: percentage
            });
        }
    });

    // Calculate overall LECT and LAB percentages
    const lectAttendanceList = json_data.data
        .filter((s: any) => s.classType === "LECT")
        .map((s: any) => s.attendance);

    const labAttendanceList = json_data.data
        .filter((s: any) => s.classType === "LAB")
        .map((s: any) => s.attendance);

    json_data.lecture_gross = `${calculateGrossAttendance(lectAttendanceList).toFixed(2)}%`;
    json_data.lab_gross = `${calculateGrossAttendance(labAttendanceList).toFixed(2)}%`;

    return json_data;
}

// ==========================================
// 5. Extract ViewState Payload Values
// ==========================================
export function extractPayloadValues(html: string): Record<string, string> {
    const pattern = /<input[^>]*name=("__VIEWSTATEGENERATOR"|"__EVENTVALIDATION"|"__VIEWSTATE")[^>]*value="([^"]*)"/g;
    const values: Record<string, string> = {};
    let match;
    while ((match = pattern.exec(html)) !== null) {
        values[match[1].replace(/"/g, '')] = match[2];
    }
    return values;
}

// ==========================================
// 6. Parse Timetable Popup
// ==========================================
export function parseTimetablePopup(html: string) {
    const $ = cheerio.load(html);
    const slots: any[] = [];
    
    // Parse course names from gvfullform
    const courseNames: Record<string, string> = {};
    $('#gvfullform tr').each((i, el) => {
        if (i === 0) return;
        const cols = $(el).find('td');
        if (cols.length >= 2) {
            const code = $(cols[0]).text().trim();
            const name = $(cols[1]).text().trim();
            courseNames[code] = name;
        }
    });

    // Parse the timetable rows
    $('#gvtimetableDetails tr').each((i, el) => {
        if (i === 0) return; // skip header
        const cols = $(el).find('td');
        if (cols.length >= 4) {
            const time = $(cols[0]).text().trim();
            const faculty = $(cols[1]).text().trim();
            const courseCode = $(cols[2]).text().trim();
            const status = $(cols[3]).text().trim();
            
            slots.push({
                time,
                faculty,
                courseCode,
                courseName: courseNames[courseCode] || courseCode,
                status
            });
        }
    });

    return slots;
}
