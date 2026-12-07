import { MissingCredentialsError } from './errors.js';

export class CharusatPrivateAPI {
    private BASE_URL = "http://117.239.83.200:911";
    private E_PARA1 = "cCavZvyIrpoUEvBaP896+Q=="; // Constant Auth Token
    private studentSysId: string | null = null;

    private HEADERS = {
        "Content-Type": "application/json; charset=utf-8",
        "User-Agent": "okhttp/4.5.0"
    };

    private getCredentials() {
        const username = process.env.CHARUSAT_USERNAME;
        const password = process.env.CHARUSAT_PASSWORD;

        if (!username || !password) {
            throw new MissingCredentialsError("CHARUSAT_USERNAME or CHARUSAT_PASSWORD environment variables are missing.");
        }
        return { username, password };
    }

    // 1. Authenticate and get the internal StudentSysID
    public async getStudentInfo(): Promise<any> {
        const { username, password } = this.getCredentials();

        const payload = {
            EPara1: this.E_PARA1,
            EPara2: username,
            EPara3: password,
            EPara4: ""
        };

        const response = await fetch(`${this.BASE_URL}/api/Water/eMethod219`, {
            method: 'POST',
            headers: this.HEADERS,
            body: JSON.stringify(payload)
        });

        const data = await response.json();
        if (data.UserDetails && data.UserDetails[0] && data.UserDetails[0].Message === "Success") {
            this.studentSysId = data.UserDetails[0].studentsysid;
            return data.UserDetails[0];
        }
        throw new Error("Failed to retrieve student info from App API.");
    }

    // Helper to ensure we have the SysID before making calls
    private async ensureSysId() {
        if (!this.studentSysId) {
            await this.getStudentInfo();
        }
        return this.studentSysId;
    }

    // 2. Get the specific Exam ID for a semester
    private async getScheduleExamId(sem: number = 1, monthYear?: string): Promise<number> {
        const sysId = await this.ensureSysId();
        const { password } = this.getCredentials();

        let formattedMonthYear = monthYear;
        if (formattedMonthYear) {
            const parts = formattedMonthYear.split(" ");
            if (parts.length === 2) {
                formattedMonthYear = `${parts[0].toUpperCase()} ${parts[1]}`;
            }
        }

        const payload = {
            EPara1: this.E_PARA1,
            EPara2: sysId,
            EPara3: sem.toString(),
            EPara4: "M",
            EPara5: password
        };

        const response = await fetch(`${this.BASE_URL}/api/Water/eMethod683`, {
            method: 'POST',
            headers: this.HEADERS,
            body: JSON.stringify(payload)
        });

        const data = await response.json();
        const tblScheduleExam = data.tblScheduleExam || [];

        if (tblScheduleExam.length === 0) {
            throw new Error(`No exam schedule found for semester ${sem}`);
        }

        const first = tblScheduleExam[0];
        if (first && (first.Status !== undefined && Number(first.Status) < 0 || !first.ScheduleExamID)) {
            const apiMsg = first.Message ? `${first.Message} (Status ${first.Status ?? 'unknown'})` : 'Missing ScheduleExamID';
            throw new Error(`CHARUSAT App API rejected exam schedule request: ${apiMsg}.`);
        }

        if (formattedMonthYear) {
            const exam = tblScheduleExam.find((e: any) => e.ExamMonthYear === formattedMonthYear);
            if (exam && exam.ScheduleExamID !== undefined) return exam.ScheduleExamID;
        }

        // Default to the latest exam
        return first.ScheduleExamID;
    }

    // 3. Fetch Results (Grades, SGPA, CGPA)
    public async getResultData(sem: number = 1, monthYear?: string) {
        if (!sem || Number.isNaN(Number(sem))) {
            throw new Error("A valid semester number is required.");
        }
        const sysId = await this.ensureSysId();
        if (!sysId) {
            throw new Error("Failed to resolve student system ID from CHARUSAT App API.");
        }
        const { password } = this.getCredentials();
        const scheduleExamId = await this.getScheduleExamId(sem, monthYear);
        if (scheduleExamId === undefined || scheduleExamId === null) {
            throw new Error(`No ScheduleExamID returned for semester ${sem}.`);
        }

        const payload = {
            EPara1: this.E_PARA1,
            EPara2: sysId,
            EPara3: scheduleExamId.toString(),
            EPara4: "M",
            EPara5: password
        };

        const response = await fetch(`${this.BASE_URL}/api/Water/eMethod467`, {
            method: 'POST',
            headers: this.HEADERS,
            body: JSON.stringify(payload)
        });

        const data = await response.json();
        const resultData = { result: [] as any[], summary: [] as any[] };

        const detList = data.tblStudentResultDet || [];
        for (const res of detList) {
            resultData.result.push({
                courseName: res.SubjectName || "",
                courseCode: res.SubjectCode || "",
                padagoggy: res.Padagoggy || "",
                credit: res.Credit || "",
                grade: res.Grade || "",
                parentSubjectID: res.ParentSubjectID || ""
            });
        }

        const mstList = data.tblStudentResultMst || [];
        if (mstList.length > 0) {
            const mst = mstList[0];
            resultData.summary.push({
                studentName: mst.StudentName || "",
                studentID: mst.StudentID || "",
                sgpa: mst.sgpa || "",
                cgpa: mst.cgpa || "",
                totalCredits: mst.totCredit || "",
                creditEarned: mst.CreditEarned || "",
                noofbacklog: mst.noofbacklog || "",
                examMonthYear: mst.ExamMonthYear || ""
            });
        }

        return resultData;
    }

    // 4. Fetch Daily Slot-by-Slot Attendance
    public async getAttendanceStatus(dateStr?: string) {
        const sysId = await this.ensureSysId();
        const { password } = this.getCredentials();

        // Handle Dates and Sunday fallback
        let targetDate = new Date();
        if (dateStr) {
            const parts = dateStr.split('/');
            if (parts.length === 3) {
                targetDate = new Date(parseInt(parts[2]), parseInt(parts[1]) - 1, parseInt(parts[0]));
            }
        }

        // 0 is Sunday in JS Date
        if (targetDate.getDay() === 0) {
            targetDate.setDate(targetDate.getDate() - 1); // Fallback to Saturday
        }

        const formattedDate = `${targetDate.getDate().toString().padStart(2, '0')}/${(targetDate.getMonth() + 1).toString().padStart(2, '0')}/${targetDate.getFullYear()}`;

        const payload = {
            EPara1: this.E_PARA1,
            EPara2: sysId,
            EPara3: formattedDate,
            EPara4: password
        };

        const response = await fetch(`${this.BASE_URL}/api/Water/eMethod347`, {
            method: 'POST',
            headers: this.HEADERS,
            body: JSON.stringify(payload)
        });

        const data = await response.json();
        return data.tblActualTimeTable || [];
    }
}