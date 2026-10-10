import { AnswerPayload, Explanation, SaveResponse } from "./autosave";
import { Http, Tokens } from "./http";

/** Shape of data this client does not need to look inside. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type Doc = any;

export type ExamCode = "UTME" | "WASSCE" | "NECO" | "POST_UTME";
export type SessionKind = "diagnostic" | "full_mock" | "drill";

export interface AuthSession extends Tokens {
  expiresIn: number;
}

export interface Me {
  id: string;
  nickname: string;
  status: "active" | "pending_consent" | "suspended" | "deleted" | string;
  roles: { role: string; schoolId: string | null; verified: boolean }[];
  isMinor: boolean | null;
  age: number | null;
  consentRequired: boolean;
  profile: {
    classLevel: string | null;
    schoolId: string | null;
    schoolNameFreeText: string | null;
    dailyMinutes: number | null;
    notifyTime: string | null;
    targetScore: number | null;
    referralCode: string | null;
  } | null;
}

export interface QuestionView {
  id: string;
  position: number;
  subject: string;
  stem: string;
  options: string[];
  imageUrls: string[];
}

export interface SessionBase {
  id: string;
  kind: SessionKind;
  exam: ExamCode;
  subjects: string[];
  status: string;
  supervised: boolean;
  questionCount: number;
  short: boolean;
  startedAt: string;
  deadlineAt: string | null;
  serverNow: string;
  remainingSeconds: number | null;
  paused: boolean;
}

export interface SessionPaper {
  session: SessionBase;
  questions?: QuestionView[];
  answers?: { questionId: string; selectedPosition: number | null; flagged: boolean; clientSeq: number }[];
  resultAvailable?: boolean;
}

export interface ReviewItem {
  position: number;
  questionId: string;
  subject: string;
  topicId: string;
  stem: string;
  options: string[];
  selectedPosition: number | null;
  correctPosition: number;
  correct: boolean;
  flagged: boolean;
  explanation: Explanation;
}

export interface SessionResult {
  session: { id: string; kind: SessionKind; exam: ExamCode; subjects: string[]; status: string; supervised: boolean; short: boolean; startedAt: string; submittedAt: string; autoSubmitted: boolean };
  result: {
    totalPoints: number;
    totalMax: number;
    overallPercent: number;
    subjects: { code: string; total: number; answered: number; correct: number; points: number; percent: number }[];
    topicLoss: { subject: string; topicId: string; questions: number; wrong: number; marksLost: number }[];
    countsTowardPrediction: boolean;
    notCountedBecause: string[];
  };
  timeManagement: Doc;
  review: ReviewItem[];
  newBadges?: { code: string; name: string }[];
}

export interface Availability {
  exam: ExamCode;
  plan: string;
  quota: { drillQuestionsRemainingToday: number | null; fullMocksRemainingThisMonth: number | null };
  subjects: { subject: string; fullNeeded: number; diagnosticNeeded: number; unseenAvailable: number; fullMockReady: boolean }[];
  selectionProblems: string[];
  fullMockAvailable: boolean;
  fullMockAllowedByPlan: boolean;
  diagnosticAvailable: boolean;
}

export interface Home {
  exam: ExamCode | null;
  xp: Doc;
  streak: { current: number; longest: number; freezesHeld: number; practisedToday: boolean; endsTonight: boolean };
  countdown: { exam: ExamCode; examDate: string | null; daysLeft: number | null; note: string | null } | null;
  dailyTarget: { questions: number; answeredToday: number; done: boolean };
  questionOfTheDay: { exam: ExamCode; answered: boolean | null } | null;
  recentBadges: Doc[];
}

export interface MyExam {
  exam: ExamCode;
  year: number;
  editionId: string;
  subjects: string[];
  primary: boolean;
}

export interface ExamInfo {
  editionId: string;
  exam: ExamCode;
  name: string;
  year: number;
  subjects: { code: string; name: string; questions: number }[];
  requiredSubjects: string[];
  subjectsPerSitting: { min: number; max: number };
  timeLimitMinutes: number;
  timeLimitScope: string;
}

export interface BillingCatalog {
  exam: ExamCode;
  currency: "NGN";
  plan: string;
  passes: {
    plan: "weekly" | "season";
    name: string;
    priceKobo: number;
    regularPriceKobo?: number;
    earlyBird?: { untilDay: string } | null;
    available: boolean;
    days?: number;
    endsOn?: string | null;
  }[];
  siblingDiscountPercent: number;
  upgradeCreditNote: string;
}

export interface Quote {
  plan: "weekly" | "season";
  exam: ExamCode;
  listKobo: number;
  netKobo: number;
  upgradeCreditKobo: number;
  summary: string;
  accessUntil: string;
  [key: string]: Doc;
}

export interface RegisterStudentInput {
  nickname: string;
  dateOfBirth: string;
  phone?: string;
  otp?: string;
  email?: string;
  password?: string;
  realName?: string;
  referralCode?: string;
  acceptTerms: true;
}

export interface StartSessionInput {
  kind: SessionKind;
  exam: ExamCode;
  subjects?: string[];
  topicId?: string;
  count?: number;
}

/** Everything the apps call, grouped by area. Each method is one request. */
export function createApi(http: Http) {
  const device = http.device;

  const signedIn = async (r: { session: AuthSession }) => {
    await http.setTokens({ accessToken: r.session.accessToken, refreshToken: r.session.refreshToken });
    return r;
  };

  return {
    http,

    auth: {
      requestOtp: (phone: string, purpose: "signup" | "login" | "password_reset") => http.post<{ ok: true }>("/auth/otp/request", { phone, purpose }),
      nicknameAvailable: (nickname: string) => http.get<{ available: boolean }>("/auth/nickname", { nickname }),
      registerStudent: async (b: RegisterStudentInput) =>
        signedIn(await http.post<{ session: AuthSession; user: { id: string }; status: string; consentRequired: boolean }>("/auth/register/student", { ...b, device })),
      registerParent: async (b: { phone?: string; otp?: string; email?: string; password?: string; realName?: string; acceptTerms: true }) =>
        signedIn(await http.post<{ session: AuthSession; userId: string }>("/auth/register/parent", { ...b, device })),
      registerTeacher: async (b: { phone?: string; otp?: string; email?: string; password?: string; realName?: string; schoolId: string; acceptTerms: true }) =>
        signedIn(await http.post<{ session: AuthSession; userId: string; verification: "pending" }>("/auth/register/teacher", { ...b, device })),
      login: async (identifier: string, password: string) => signedIn(await http.post<{ session: AuthSession }>("/auth/login", { identifier, password, device })),
      loginOtp: async (phone: string, otp: string) => signedIn(await http.post<{ session: AuthSession }>("/auth/login/otp", { phone, otp, device })),
      logout: async () => {
        const t = await http.tokens();
        try {
          if (t) await http.post("/auth/logout", { refreshToken: t.refreshToken });
        } finally {
          await http.setTokens(null);
        }
      },
      forgotPassword: (identifier: string) => http.post<Doc>("/auth/password/forgot", { identifier }),
      resetPassword: (identifier: string, otp: string, newPassword: string) => http.post<{ ok: true }>("/auth/password/reset", { identifier, otp, newPassword }),
      me: () => http.get<Me>("/me"),
    },

    consent: {
      requestParent: (parentPhone: string) => http.post<Doc>("/consent/parent/request", { parentPhone }),
      parentInvite: () => http.post<Doc>("/me/parent-invite"),
      get: (id: string) => http.get<Doc>(`/consent/${id}`),
      resend: (id: string) => http.post<Doc>(`/consent/${id}/resend`),
      confirm: (id: string, b: { otp: string; agree: boolean; allowParentReports?: boolean }) => http.post<Doc>(`/consent/${id}/confirm`, b),
    },

    onboarding: {
      exams: () => http.get<ExamInfo[]>("/exams"),
      schools: (q: string) => http.get<Doc>("/schools", { q }),
      saveProfile: (b: {
        classLevel?: "SS1" | "SS2" | "SS3" | "graduate";
        schoolId?: string | null;
        schoolNameFreeText?: string | null;
        dailyMinutes?: number;
        notifyTime?: string | null;
        targetScore?: number | null;
      }) => http.put<{ ok: true }>("/me/profile", b),
      myExams: () => http.get<MyExam[]>("/me/exams"),
      saveExams: (b: { exams: { exam: ExamCode; subjects: string[]; primary?: boolean }[] }) => http.put<MyExam[]>("/me/exams", b),
      cutoffs: (q: { exam?: ExamCode; query?: string }) => http.get<Doc>("/cutoffs", q),
      target: (exam: ExamCode) => http.get<Doc>("/me/target", { exam }),
      setTarget: (b: { exam: ExamCode; cutoffId?: string; score?: number }) => http.put<Doc>("/me/target", b),
      clearTarget: (exam: ExamCode) => http.delete<Doc>("/me/target", { exam }),
    },

    sessions: {
      availability: (exam: ExamCode, subjects?: string[]) => http.get<Availability>("/sessions/availability", { exam, subjects }),
      start: (b: StartSessionInput) => http.post<SessionPaper>("/sessions", b),
      get: (id: string) => http.get<SessionPaper>(`/sessions/${id}`),
      history: () => http.get<Doc[]>("/sessions"),
      saveAnswers: (id: string, answers: AnswerPayload[]) => http.put<SaveResponse>(`/sessions/${id}/answers`, { answers }),
      pause: (id: string) => http.post<Doc>(`/sessions/${id}/events`, { type: "pause" }),
      resume: (id: string) => http.post<Doc>(`/sessions/${id}/events`, { type: "resume" }),
      submit: (id: string, answers?: AnswerPayload[]) => http.post<SessionResult>(`/sessions/${id}/submit`, answers?.length ? { answers } : {}),
      abandon: (id: string) => http.post<{ ok: true }>(`/sessions/${id}/abandon`),
      result: (id: string) => http.get<SessionResult>(`/sessions/${id}/result`),
      hint: (id: string, questionId: string) => http.post<Doc>(`/sessions/${id}/hint`, { questionId }),
    },

    practice: {
      plan: (exam: ExamCode) => http.get<Doc>("/practice/plan", { exam }),
      startPlanItem: (index: number, exam: ExamCode) => http.post<SessionPaper>(`/practice/plan/items/${index}/start`, { exam }),
      revenge: (exam: ExamCode) => http.get<Doc>("/practice/revenge", { exam }),
      startRevenge: (exam: ExamCode, count?: number) => http.post<SessionPaper>("/practice/revenge/start", { exam, count }),
      mistakes: (q: { subject?: string; topicId?: string; status?: "open" | "mastered" | "all"; limit?: number; offset?: number } = {}) => http.get<Doc>("/practice/mistakes", q),
      startMistakes: (b: { exam: ExamCode; subject?: string; topicId?: string; count?: number }) => http.post<SessionPaper>("/practice/mistakes/start", b),
      reportQuestion: (questionId: string, b: { category: string; detail?: string }) => http.post<Doc>(`/questions/${questionId}/report`, b),
    },

    reports: {
      result: (sessionId: string) => http.get<Doc>(`/reports/result/${sessionId}`),
      prediction: (exam: ExamCode) => http.get<Doc>("/reports/prediction", { exam }),
      predictionHistory: (exam: ExamCode) => http.get<Doc>("/reports/prediction/history", { exam }),
      readiness: (exam: ExamCode) => http.get<Doc>("/reports/readiness", { exam }),
      readinessPdf: (exam: ExamCode) => http.post<Doc>("/reports/readiness/pdf", { exam }),
      job: (id: string) => http.get<Doc>(`/reports/jobs/${id}`),
      jobFile: (id: string) => http.download(`/reports/jobs/${id}/file`),
    },

    rewards: {
      home: (exam?: ExamCode) => http.get<Home>("/me/home", { exam }),
      xp: () => http.get<Doc>("/me/xp"),
      streak: () => http.get<Doc>("/me/streak"),
      badges: () => http.get<{ earned: Doc[]; toEarn: Doc[] }>("/me/badges"),
      qotd: (exam: ExamCode) => http.get<Doc>("/me/qotd", { exam }),
      answerQotd: (b: { exam: ExamCode; selectedPosition: number }) => http.post<Doc>("/me/qotd/answer", b),
      ranks: () => http.get<Doc>("/ranks"),
      leaderboardVisibility: () => http.get<{ showOnLeaderboards: boolean }>("/me/leaderboard-visibility"),
      setLeaderboardVisibility: (showOnLeaderboards: boolean) => http.put<Doc>("/me/leaderboard-visibility", { showOnLeaderboards }),
      national: (q: { exam: ExamCode; measure?: string; period?: string }) => http.get<Doc>("/leaderboards/national", q),
      school: (q: { exam: ExamCode; measure?: string; period?: string }) => http.get<Doc>("/leaderboards/school", q),
    },

    groups: {
      mine: () => http.get<Doc>("/me/groups"),
      create: (b: Doc) => http.post<Doc>("/groups", b),
      join: (code: string) => http.post<Doc>("/groups/join", { code }),
      invite: (id: string) => http.post<Doc>(`/groups/${id}/invite`),
      leave: (id: string) => http.post<Doc>(`/groups/${id}/leave`),
      members: (type: "class" | "friends", id: string) => http.get<Doc>(`/groups/${type}/${id}/members`),
      leaderboard: (type: "class" | "friends", id: string, q: { measure?: string; period?: string } = {}) => http.get<Doc>(`/groups/${type}/${id}/leaderboard`, q),
      goals: (type: "class" | "friends", id: string) => http.get<Doc>(`/groups/${type}/${id}/goals`),
      challenges: (id: string) => http.get<Doc>(`/groups/friends/${id}/challenges`),
      startChallenge: (challengeId: string) => http.post<SessionPaper>(`/me/challenges/${challengeId}/start`),
    },

    sharing: {
      createShareCard: (b: Doc) => http.post<Doc>("/share-cards", b),
      shareCardImage: (id: string, target: "whatsapp_status" | "instagram_story" | "tiktok") => http.download(`/share-cards/${id}/image`, { target }),
      createChallenge: (b: Doc) => http.post<Doc>("/challenges", b),
      myChallenges: () => http.get<Doc>("/me/challenges"),
      referrals: () => http.get<Doc>("/me/referrals"),
      publicChallenge: (token: string) => http.get<Doc>(`/public/challenges/${token}`),
      startPublicPlay: (token: string, b: Doc = {}) => http.post<Doc>(`/public/challenges/${token}/plays`, b),
      submitPublicPlay: (token: string, playId: string, b: Doc) => http.post<Doc>(`/public/challenges/${token}/plays/${playId}/submit`, b),
      claimChallenge: (token: string, b: Doc) => http.post<Doc>(`/public/challenges/${token}/claim`, b),
      referralLanding: (code: string) => http.get<Doc>(`/r/${code}`),
    },

    billing: {
      plans: (exam: ExamCode) => http.get<BillingCatalog>("/billing/plans", { exam }),
      me: (exam?: ExamCode) => http.get<Doc>("/billing/me", { exam }),
      quote: (b: { plan: "weekly" | "season"; exam: ExamCode; studentId?: string; coupon?: string }) => http.post<Quote>("/billing/quote", b),
      checkout: (b: { plan: "weekly" | "season"; exam: ExamCode; studentId?: string; coupon?: string }) =>
        http.post<{ reference: string; checkoutUrl: string; amountKobo: number; status: "pending"; gateway: string }>("/billing/checkout", b),
      payments: () => http.get<Doc>("/billing/payments"),
      payment: (reference: string) => http.get<Doc>(`/billing/payments/${reference}`),
      verify: (reference: string) => http.post<Doc>(`/billing/payments/${reference}/verify`),
      receipt: (reference: string) => http.get<Doc>(`/billing/payments/${reference}/receipt`),
      receiptPdf: (reference: string) => http.download(`/billing/payments/${reference}/receipt.pdf`),
      redeemVoucher: (code: string, exam?: ExamCode) => http.post<Doc>("/billing/vouchers/redeem", { code, exam }),
    },

    notifications: {
      settings: () => http.get<Doc>("/me/notification-settings"),
      saveSettings: (b: Doc) => http.put<Doc>("/me/notification-settings", b),
      registerDevice: (b: { token: string; platform: string }) => http.post<Doc>("/me/devices", b),
      removeDevice: (token: string) => http.delete<Doc>(`/me/devices/${encodeURIComponent(token)}`),
      inbox: () => http.get<Doc>("/me/notifications"),
      markRead: (id: string) => http.post<Doc>(`/me/notifications/${id}/read`),
    },

    /** Your data: download it, see what you agreed to, or ask for the account to be deleted. */
    privacy: {
      exportMine: () => http.download("/me/data-export"),
      requests: () => http.get<{ requests: Doc[] }>("/me/data-requests"),
      requestDeletion: (password?: string) => http.post<Doc>("/me/data-requests/delete", { confirm: true, password }),
      cancelDeletion: (id: string) => http.delete<Doc>(`/me/data-requests/${id}`),
      consents: () => http.get<{ consents: Doc[] }>("/me/consents"),
      exportChild: (studentId: string) => http.download(`/parent/children/${studentId}/data-export`),
      childRequests: (studentId: string) => http.get<{ requests: Doc[] }>(`/parent/children/${studentId}/data-requests`),
      requestChildDeletion: (studentId: string, password?: string) => http.post<Doc>(`/parent/children/${studentId}/data-requests/delete`, { confirm: true, password }),
      cancelChildDeletion: (studentId: string, id: string) => http.delete<Doc>(`/parent/children/${studentId}/data-requests/${id}`),
    },

    realResults: {
      mine: () => http.get<Doc>("/me/real-results"),
      submit: (b: Doc) => http.post<Doc>("/me/real-results", b),
      consent: () => http.put<Doc>("/me/results-consent"),
      withdrawConsent: () => http.delete<Doc>("/me/results-consent"),
    },

    events: {
      track: (events: { name: string; props?: Record<string, string | number | boolean> }[]) => http.post<Doc>("/me/events", { events }),
    },

    classes: {
      create: (b: Doc) => http.post<Doc>("/classes", b),
      mine: () => http.get<Doc>("/classes"),
      archive: (id: string) => http.post<Doc>(`/classes/${id}/archive`),
      invite: (id: string) => http.post<Doc>(`/classes/${id}/invite`),
      members: (id: string) => http.get<Doc>(`/classes/${id}/members`),
      removeMember: (id: string, studentId: string) => http.delete<Doc>(`/classes/${id}/members/${studentId}`),
      overview: (id: string) => http.get<Doc>(`/classes/${id}/overview`),
      student: (id: string, studentId: string) => http.get<Doc>(`/classes/${id}/students/${studentId}`),
      createAssignment: (id: string, b: Doc) => http.post<Doc>(`/classes/${id}/assignments`, b),
      assignments: (id: string) => http.get<Doc>(`/classes/${id}/assignments`),
      cancelAssignment: (id: string, assignmentId: string) => http.post<Doc>(`/classes/${id}/assignments/${assignmentId}/cancel`),
      createSitting: (id: string, b: Doc) => http.post<Doc>(`/classes/${id}/sittings`, b),
      sittings: (id: string) => http.get<Doc>(`/classes/${id}/sittings`),
      closeSitting: (id: string, sittingId: string) => http.post<Doc>(`/classes/${id}/sittings/${sittingId}/close`),
    },

    studentClasses: {
      join: (code: string) => http.post<Doc>("/classes/join", { code }),
      mine: () => http.get<Doc>("/me/classes"),
      leave: (id: string) => http.post<Doc>(`/me/classes/${id}/leave`),
      assignments: () => http.get<Doc>("/me/assignments"),
      startAssignment: (id: string) => http.post<SessionPaper>(`/me/assignments/${id}/start`),
      joinSitting: (code: string) => http.post<SessionPaper>("/me/sittings/join", { code }),
      sharing: () => http.get<Doc>("/me/school-sharing"),
      agreeToShare: () => http.post<Doc>("/me/school-sharing"),
      stopSharing: () => http.delete<Doc>("/me/school-sharing"),
      parentReports: () => http.get<Doc>("/me/parent-reports"),
    },

    school: {
      overview: () => http.get<Doc>("/school/overview"),
      seats: () => http.get<Doc>("/school/seats"),
      assignSeats: (b: Doc) => http.post<Doc>("/school/seats", b),
      releaseSeat: (studentId: string) => http.delete<Doc>(`/school/seats/${studentId}`),
      termReportPdf: (q: Doc = {}) => http.download("/school/reports/term.pdf", q),
      uploadResults: (b: Doc) => http.post<Doc>("/school/results", b),
      pendingTeachers: (schoolId: string) => http.get<Doc>(`/schools/${schoolId}/teachers/pending`),
      decideTeacher: (schoolId: string, userId: string, approve: boolean, note?: string) => http.post<Doc>(`/schools/${schoolId}/teachers/${userId}/decision`, { approve, note }),
      licences: () => http.get<Doc>("/school/licences"),
      invoices: () => http.get<Doc>("/school/invoices"),
      invoicePdf: (id: string) => http.download(`/school/invoices/${id}/pdf`),
      payInvoice: (id: string) => http.post<Doc>(`/school/invoices/${id}/pay`),
      requestLicence: (b: Doc) => http.post<Doc>("/schools/licence-requests", b),
    },

    parent: {
      children: () => http.get<Doc>("/parent/children"),
      link: (b: Doc) => http.post<Doc>("/parent/link", b),
      overview: (studentId: string) => http.get<Doc>(`/parent/children/${studentId}/overview`),
      reports: () => http.get<Doc>("/parent/reports"),
      report: (id: string) => http.get<Doc>(`/parent/reports/${id}`),
      consent: (studentId: string, allowParentReports = true) => http.post<Doc>(`/parent/children/${studentId}/consent`, { allowParentReports }),
      withdrawConsent: (studentId: string, purpose: "account_processing" | "parent_reports" | "school_data_sharing" | "marketing") => http.post<Doc>(`/parent/children/${studentId}/consent/withdraw`, { purpose }),
      allowSchoolSharing: (studentId: string) => http.post<Doc>(`/parent/children/${studentId}/school-sharing`),
      allowResults: (studentId: string) => http.post<Doc>(`/parent/children/${studentId}/results-consent`),
    },

    reseller: {
      vouchers: () => http.get<Doc>("/reseller/vouchers"),
      markSold: (b: Doc) => http.post<Doc>("/reseller/vouchers/sold", b),
      commission: () => http.get<Doc>("/reseller/commission"),
    },

    /** Platform admin and content manager calls. Every one is permission checked on the server. */
    admin: {
      questions: (q: Doc = {}) => http.get<Doc>("/admin/questions", q),
      question: (id: string) => http.get<Doc>(`/admin/questions/${id}`),
      createQuestion: (b: Doc) => http.post<Doc>("/admin/questions", b),
      updateQuestion: (id: string, b: Doc) => http.put<Doc>(`/admin/questions/${id}`, b),
      submitQuestion: (id: string) => http.post<Doc>(`/admin/questions/${id}/submit`),
      sendBack: (id: string, b: Doc) => http.post<Doc>(`/admin/questions/${id}/send-back`, b),
      approve: (id: string) => http.post<Doc>(`/admin/questions/${id}/approve`),
      retire: (id: string, b: Doc) => http.post<Doc>(`/admin/questions/${id}/retire`, b),
      aiDraft: (id: string) => http.post<Doc>(`/admin/questions/${id}/ai-draft`),
      aiDrafts: (id: string) => http.get<Doc>(`/admin/questions/${id}/ai-drafts`),
      decideAiDraft: (id: string, b: Doc) => http.post<Doc>(`/admin/ai-drafts/${id}/decision`, b),
      previewImport: (b: Doc) => http.post<Doc>("/admin/imports/preview", b),
      commitImport: (id: string) => http.post<Doc>(`/admin/imports/${id}/commit`),
      discardImport: (id: string) => http.post<Doc>(`/admin/imports/${id}/discard`),
      topics: (exam: ExamCode) => http.get<Doc>(`/admin/syllabus/${exam}/topics`),
      addTopic: (exam: ExamCode, b: Doc) => http.post<Doc>(`/admin/syllabus/${exam}/topics`, b),
      updateTopic: (id: string, b: Doc) => http.patch<Doc>(`/admin/topics/${id}`, b),
      setPrerequisites: (id: string, b: Doc) => http.put<Doc>(`/admin/topics/${id}/prerequisites`, b),
      editions: () => http.get<Doc>("/admin/exam-editions"),
      saveEditionConfig: (id: string, b: Doc) => http.put<Doc>(`/admin/exam-editions/${id}/config`, b),
      resolveConfirm: (id: string, b: Doc) => http.post<Doc>(`/admin/exam-editions/${id}/resolve-confirm`, b),
      setEditionStatus: (id: string, b: Doc) => http.post<Doc>(`/admin/exam-editions/${id}/status`, b),
      questionReports: () => http.get<Doc>("/admin/question-reports"),
      updateQuestionReport: (id: string, b: Doc) => http.patch<Doc>(`/admin/question-reports/${id}`, b),
      cutoffs: () => http.get<Doc>("/admin/cutoffs"),
      saveCutoff: (b: Doc) => http.put<Doc>("/admin/cutoffs", b),
      deleteCutoff: (id: string) => http.delete<Doc>(`/admin/cutoffs/${id}`),
      realResults: () => http.get<Doc>("/admin/real-results"),
      realResultSlip: (id: string) => http.get<Doc>(`/admin/real-results/${id}/slip`),
      decideRealResult: (id: string, b: Doc) => http.post<Doc>(`/admin/real-results/${id}/decision`, b),
      setExamDate: (b: Doc) => http.put<Doc>("/admin/exam-date", b),
      setRanks: (b: Doc) => http.put<Doc>("/admin/ranks", b),
      kpi: (q: Doc = {}) => http.get<Doc>("/admin/kpi", q),
      kpiSeason: (q: Doc = {}) => http.get<Doc>("/admin/kpi/season", q),
      billingOverview: () => http.get<Doc>("/admin/billing/overview"),
      payments: (q: Doc = {}) => http.get<Doc>("/admin/payments", q),
      refund: (reference: string, b: Doc) => http.post<Doc>(`/admin/payments/${reference}/refund`, b),
      coupons: () => http.get<Doc>("/admin/coupons"),
      voucherBatches: () => http.get<Doc>("/admin/voucher-batches"),
      commission: () => http.get<Doc>("/admin/commission"),
      licences: () => http.get<Doc>("/admin/licences"),
      invoices: () => http.get<Doc>("/admin/invoices"),
      createSchool: (b: Doc) => http.post<Doc>("/admin/schools", b),
      createSchoolAdmin: (schoolId: string, b: Doc) => http.post<Doc>(`/admin/schools/${schoolId}/admins`, b),
      schools: () => http.get<Doc>("/admin/schools"),
      licenceRequests: () => http.get<Doc>("/admin/licence-requests"),
      setPrice: (plan: string, b: Doc) => http.put<Doc>(`/admin/billing/prices/${plan}`, b),
      setLimits: (b: Doc) => http.put<Doc>("/admin/billing/limits", b),
      setBillingSettings: (b: Doc) => http.put<Doc>("/admin/billing/settings", b),
      createSeason: (b: Doc) => http.post<Doc>("/admin/seasons", b),
      updateSeason: (id: string, b: Doc) => http.patch<Doc>(`/admin/seasons/${id}`, b),
      createCoupon: (b: Doc) => http.post<Doc>("/admin/coupons", b),
      updateCoupon: (id: string, b: Doc) => http.patch<Doc>(`/admin/coupons/${id}`, b),
      grantPass: (b: Doc) => http.post<Doc>("/admin/grants", b),
      createVoucherBatch: (b: Doc) => http.post<Doc>("/admin/voucher-batches", b),
      batchVouchers: (id: string) => http.get<Doc>(`/admin/voucher-batches/${id}/vouchers`),
      voidVoucher: (id: string, b: Doc) => http.post<Doc>(`/admin/vouchers/${id}/void`, b),
      recordPayout: (b: Doc) => http.post<Doc>("/admin/commission/payouts", b),
      createLicence: (b: Doc) => http.post<Doc>("/admin/licences", b),
      markInvoicePaid: (id: string, b: Doc) => http.post<Doc>(`/admin/invoices/${id}/mark-paid`, b),
      voidInvoice: (id: string, b: Doc) => http.post<Doc>(`/admin/invoices/${id}/void`, b),
      institutions: () => http.get<Doc>("/admin/institutions"),
      courses: () => http.get<Doc>("/admin/courses"),
      createInstitution: (b: Doc) => http.post<Doc>("/admin/institutions", b),
      createCourse: (b: Doc) => http.post<Doc>("/admin/courses", b),
      users: (q: string) => http.get<Doc>("/admin/users", { q }),
      revokeSessions: (id: string, b: Doc) => http.post<Doc>(`/admin/users/${id}/revoke-sessions`, b),
      auditLog: (q: Doc = {}) => http.get<Doc>("/admin/audit-log", q),
      dataRequests: () => http.get<Doc>("/admin/data-requests"),
    },
  };
}

export type Api = ReturnType<typeof createApi>;
