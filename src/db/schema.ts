import {
  boolean,
  index,
  integer,
  jsonb,
  pgTable,
  serial,
  text,
  timestamp,
  uniqueIndex,
} from 'drizzle-orm/pg-core';

// 1. Users (RBAC + Auth link)
export const users = pgTable('users', {
  id: serial('id').primaryKey(),
  uid: text('uid').notNull().unique(), // Firebase Auth UID or sandbox:<slug>
  email: text('email').notNull().unique(),
  name: text('name').notNull(),
  role: text('role').notNull().default('STAFF'), // SUPER_ADMIN | ADMIN | STAFF | LEARNER
  status: text('status').notNull().default('ACTIVE'), // ACTIVE | INACTIVE
  isSandboxPersona: boolean('is_sandbox_persona').notNull().default(false),
  activePersonaId: integer('active_persona_id'), // Only honored when real user role === SUPER_ADMIN
  linkedLearnerId: text('linked_learner_id'), // Used when role === LEARNER
  createdAt: timestamp('created_at').defaultNow().notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});

// 2. Courses
export const courses = pgTable('courses', {
  courseId: text('course_id').primaryKey(), // e.g., CRS-2026-01
  courseName: text('course_name').notNull(),
  description: text('description').notNull().default(''),
  startDate: text('start_date').notNull(), // YYYY-MM-DD
  endDate: text('end_date').notNull(), // YYYY-MM-DD
  venue: text('venue').notNull().default(''),
  status: text('status').notNull().default('ACTIVE'), // ACTIVE | UPCOMING | COMPLETED | ARCHIVED
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});

// 3. Learners
export const learners = pgTable('learners', {
  learnerId: text('learner_id').primaryKey(), // Stable key e.g., LRN-0001
  name: text('name').notNull(),
  email: text('email').notNull(),
  phone: text('phone').notNull().default(''),
  status: text('status').notNull().default('ACTIVE'), // ACTIVE | INACTIVE | SUSPENDED
  source: text('source').notNull().default('ADMIN_PLATFORM_API'),
  syncedAt: timestamp('synced_at').defaultNow().notNull(),
});

// 4. Enrollments
export const enrollments = pgTable(
  'enrollments',
  {
    enrollmentId: text('enrollment_id').primaryKey(),
    learnerId: text('learner_id')
      .notNull()
      .references(() => learners.learnerId, { onDelete: 'cascade' }),
    courseId: text('course_id')
      .notNull()
      .references(() => courses.courseId, { onDelete: 'cascade' }),
    enrollmentStatus: text('enrollment_status').notNull().default('CONFIRMED'), // CONFIRMED | PENDING | CANCELLED | COMPLETED
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [uniqueIndex('enrollments_learner_course_uidx').on(table.learnerId, table.courseId)],
);

// 5. EmailTemplates
export const emailTemplates = pgTable('email_templates', {
  templateId: text('template_id').primaryKey(),
  name: text('name').notNull(),
  category: text('category').notNull().default('GENERAL'), // ORIENTATION | REMINDER | SCHEDULE_CHANGE | FOLLOW_UP | GENERAL
  subject: text('subject').notNull(),
  body: text('body').notNull(),
  version: integer('version').notNull().default(1),
  status: text('status').notNull().default('ACTIVE'), // ACTIVE | DRAFT | ARCHIVED
  updatedBy: text('updated_by').notNull().default('system'),
  createdAt: timestamp('created_at').defaultNow().notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});

// 6. Campaigns
export const campaigns = pgTable(
  'campaigns',
  {
    campaignId: text('campaign_id').primaryKey(),
    name: text('name').notNull(),
    objective: text('objective').notNull().default(''),
    courseId: text('course_id')
      .notNull()
      .references(() => courses.courseId),
    templateId: text('template_id')
      .notNull()
      .references(() => emailTemplates.templateId),
    enrollmentStatuses: jsonb('enrollment_statuses').$type<string[]>().notNull(),
    subjectSnapshot: text('subject_snapshot').notNull(),
    bodySnapshot: text('body_snapshot').notNull(),
    attachmentName: text('attachment_name').notNull().default(''),
    version: integer('version').notNull().default(1),
    status: text('status').notNull().default('DRAFT'), // DRAFT | PENDING_REVIEW | APPROVED | REJECTED | QUEUED | SENDING | SENT | PARTIALLY_FAILED | FAILED | CANCELLED
    recipientCount: integer('recipient_count').notNull().default(0),
    sentCount: integer('sent_count').notNull().default(0),
    failedCount: integer('failed_count').notNull().default(0),
    skippedCount: integer('skipped_count').notNull().default(0),
    batchSize: integer('batch_size').notNull().default(50),
    rateLimitPerMin: integer('rate_limit_per_min').notNull().default(60),
    aiRiskSummary: jsonb('ai_risk_summary').$type<{
      riskLevel: string;
      warnings: string[];
      suggestions: string[];
      checkedVariables: string[];
      footerOk: boolean;
      analyzedAt: string;
    } | null>(),
    checklistConfirmed: boolean('checklist_confirmed').notNull().default(false),
    createdById: text('created_by_id').notNull(),
    createdByName: text('created_by_name').notNull(),
    approvedById: text('approved_by_id'),
    approvedByName: text('approved_by_name'),
    approvedAt: timestamp('approved_at'),
    rejectedReason: text('rejected_reason'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [
    index('campaigns_status_idx').on(table.status),
    index('campaigns_course_idx').on(table.courseId),
  ],
);

// 7. EmailRecipients (Snapshot per Campaign Version with strict Idempotency Key)
export const emailRecipients = pgTable(
  'email_recipients',
  {
    id: serial('id').primaryKey(),
    campaignId: text('campaign_id')
      .notNull()
      .references(() => campaigns.campaignId, { onDelete: 'cascade' }),
    campaignVersion: integer('campaign_version').notNull(),
    learnerId: text('learner_id')
      .notNull()
      .references(() => learners.learnerId),
    learnerName: text('learner_name').notNull(),
    email: text('email').notNull(),
    idempotencyKey: text('idempotency_key').notNull().unique(), // `${campaignId}:${learnerId}:v${campaignVersion}`
    sendStatus: text('send_status').notNull().default('PENDING'), // PENDING | QUEUED | SENT | FAILED | BOUNCED | SUPPRESSED | CANCELLED
    providerMessageId: text('provider_message_id'),
    retryCount: integer('retry_count').notNull().default(0),
    lastError: text('last_error'),
    sentAt: timestamp('sent_at'),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [
    index('email_recipients_campaign_ver_idx').on(table.campaignId, table.campaignVersion),
    index('email_recipients_provider_msg_idx').on(table.providerMessageId),
  ],
);

// 8. ApprovalLogs (append-only)
export const approvalLogs = pgTable(
  'approval_logs',
  {
    approvalId: serial('approval_id').primaryKey(),
    campaignId: text('campaign_id')
      .notNull()
      .references(() => campaigns.campaignId, { onDelete: 'cascade' }),
    campaignVersion: integer('campaign_version').notNull(),
    approverId: text('approver_id').notNull(),
    approverName: text('approver_name').notNull(),
    approverRole: text('approver_role').notNull(),
    decision: text('decision').notNull(), // SUBMITTED | APPROVED | OVERRIDE_APPROVED | REJECTED | REVOKED_FOR_EDIT | CANCELLED
    reason: text('reason').notNull().default(''),
    recipientSnapshotCount: integer('recipient_snapshot_count').notNull().default(0),
    timestamp: timestamp('timestamp').defaultNow().notNull(),
  },
  (table) => [index('approval_logs_campaign_idx').on(table.campaignId)],
);

// 9. EmailLogs (append-only supplementary table)
export const emailLogs = pgTable(
  'email_logs',
  {
    logId: serial('log_id').primaryKey(),
    campaignId: text('campaign_id')
      .notNull()
      .references(() => campaigns.campaignId, { onDelete: 'cascade' }),
    campaignVersion: integer('campaign_version').notNull(),
    recipientId: integer('recipient_id'),
    learnerId: text('learner_id').notNull(),
    email: text('email').notNull(),
    idempotencyKey: text('idempotency_key').notNull(),
    eventType: text('event_type').notNull(), // QUEUED | SENT | FAILED | BOUNCED | SUPPRESSED | RETRY_SKIPPED_IDEMPOTENT | CANCELLED
    providerMessageId: text('provider_message_id'),
    errorCode: text('error_code'),
    errorMessage: text('error_message'),
    retryCount: integer('retry_count').notNull().default(0),
    timestamp: timestamp('timestamp').defaultNow().notNull(),
  },
  (table) => [index('email_logs_campaign_ts_idx').on(table.campaignId, table.timestamp)],
);

// 10. AuditLogs (append-only supplementary table)
export const auditLogs = pgTable(
  'audit_logs',
  {
    auditId: serial('audit_id').primaryKey(),
    actorId: text('actor_id').notNull(),
    actorName: text('actor_name').notNull(),
    actorRole: text('actor_role').notNull(),
    action: text('action').notNull(),
    entityType: text('entity_type').notNull(),
    entityId: text('entity_id').notNull(),
    beforeValue: jsonb('before_value').$type<Record<string, unknown> | null>(),
    afterValue: jsonb('after_value').$type<Record<string, unknown> | null>(),
    source: text('source').notNull().default('WEB_APP'),
    timestamp: timestamp('timestamp').defaultNow().notNull(),
  },
  (table) => [index('audit_logs_entity_idx').on(table.entityType, table.entityId)],
);

// 11. InboundEmails (supplementary table with AI classification suggestions)
export const inboundEmails = pgTable(
  'inbound_emails',
  {
    id: serial('id').primaryKey(),
    messageId: text('message_id').notNull().unique(),
    threadRef: text('thread_ref').notNull(),
    senderEmail: text('sender_email').notNull(),
    senderName: text('sender_name').notNull(),
    learnerId: text('learner_id'),
    courseId: text('course_id'),
    subject: text('subject').notNull(),
    body: text('body').notNull(),
    receivedAt: timestamp('received_at').defaultNow().notNull(),
    aiCategory: text('ai_category'), // INFO_REQUEST | RESCHEDULE | DATA_UPDATE | ENROLLMENT_ISSUE | OPT_OUT | OTHER
    aiConfidence: integer('ai_confidence'), // 0 - 100
    aiSummary: text('ai_summary'),
    aiDraftReply: text('ai_draft_reply'),
    aiRiskFlags: jsonb('ai_risk_flags').$type<string[]>(),
    aiProcessedAt: timestamp('ai_processed_at'),
    reviewStatus: text('review_status').notNull().default('NEW'), // NEW | AI_SUGGESTED | VERIFIED | REPLIED | ESCALATED
    verifiedCategory: text('verified_category'),
    staffReplyDraft: text('staff_reply_draft'),
    reviewedBy: text('reviewed_by'),
    reviewedAt: timestamp('reviewed_at'),
  },
  (table) => [index('inbound_emails_review_status_idx').on(table.reviewStatus)],
);

// 12. SuppressionList (supplementary table)
export const suppressionList = pgTable('suppression_list', {
  email: text('email').primaryKey(), // lowercase trimmed email
  reason: text('reason').notNull(), // HARD_BOUNCE | OPT_OUT | SUSPENDED | POLICY_BLOCK
  source: text('source').notNull().default('MANUAL'),
  note: text('note').notNull().default(''),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

// 13. SystemSettings (non-secret runtime config)
export const systemSettings = pgTable('system_settings', {
  key: text('key').primaryKey(),
  value: jsonb('value').$type<Record<string, unknown>>().notNull(),
  updatedBy: text('updated_by').notNull().default('system'),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});
