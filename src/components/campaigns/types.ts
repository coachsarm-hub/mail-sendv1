import type { CampaignStatus, RecipientSendStatus } from '../../lib/shared-types.ts';

export interface CampaignSummary {
  campaignId: string;
  name: string;
  objective: string;
  courseId: string;
  courseName: string;
  templateId: string;
  enrollmentStatuses: string[];
  subjectSnapshot: string;
  bodySnapshot: string;
  attachmentName: string;
  version: number;
  status: CampaignStatus;
  recipientCount: number;
  sentCount: number;
  failedCount: number;
  skippedCount: number;
  batchSize: number;
  rateLimitPerMin: number;
  aiRiskSummary: {
    riskLevel: string;
    warnings: string[];
    suggestions: string[];
    checkedVariables: string[];
    footerOk: boolean;
    analyzedAt: string;
  } | null;
  createdById: string;
  createdByName: string;
  approvedByName: string | null;
  approvedAt: string | null;
  rejectedReason: string | null;
  updatedAt: string;
}

export interface CampaignDetail {
  campaign: CampaignSummary;
  course: {
    courseId: string;
    courseName: string;
    startDate: string;
    endDate: string;
    venue: string;
  } | null;
  recipients: Array<{
    id: number;
    learnerId: string;
    learnerName: string;
    email: string;
    idempotencyKey: string;
    sendStatus: RecipientSendStatus;
    providerMessageId: string | null;
    retryCount: number;
    lastError: string | null;
    sentAt: string | null;
  }>;
  approvalLogs: Array<{
    approvalId: number;
    campaignVersion: number;
    approverName: string;
    approverRole: string;
    decision: string;
    reason: string;
    recipientSnapshotCount: number;
    timestamp: string;
  }>;
  emailLogs: Array<{
    logId: number;
    eventType: string;
    learnerId: string;
    email: string;
    idempotencyKey: string;
    errorMessage: string | null;
    timestamp: string;
  }>;
}

export interface CourseOpt {
  courseId: string;
  courseName: string;
  startDate: string;
  endDate: string;
  venue: string;
}

export interface TemplateOpt {
  templateId: string;
  name: string;
  subject: string;
  body: string;
  version: number;
}
