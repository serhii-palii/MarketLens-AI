// FILE: api/src/schemas.ts
// Runtime validation schemas for API request bodies.
import { z } from "zod";
import { REJECTION_MESSAGES, checkMonitoredUrl } from "./url-safety";

// Intelligence categories are configuration: adding a value here makes it available for monitored pages.
export const INTELLIGENCE_CATEGORIES = ["marketing", "product"] as const;
export type IntelligenceCategory = (typeof INTELLIGENCE_CATEGORIES)[number];

export const loginRequestSchema = z.strictObject({
  accessKey: z.string().min(1).max(256),
});

// Accepts http and https addresses without embedded credentials and removes the fragment.
// Used for informational links that the collection engine never contacts.
const webUrlSchema = z
  .string()
  .trim()
  .max(2048)
  .transform((value, context) => {
    let parsed: URL;
    try {
      parsed = new URL(value);
    } catch {
      context.addIssue({ code: "custom", message: "Enter a valid URL." });
      return z.NEVER;
    }
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      context.addIssue({
        code: "custom",
        message: "Only http and https URLs are allowed.",
      });
      return z.NEVER;
    }
    if (parsed.username !== "" || parsed.password !== "") {
      context.addIssue({
        code: "custom",
        message: "URLs with embedded credentials are not allowed.",
      });
      return z.NEVER;
    }
    parsed.hash = "";
    return parsed.toString();
  });

// Addresses the collection engine will contact must also pass the destination safety rules.
const monitoredUrlSchema = z.string().transform((value, context) => {
  const result = checkMonitoredUrl(value);
  if (!result.ok) {
    context.addIssue({
      code: "custom",
      message: REJECTION_MESSAGES[result.reason],
    });
    return z.NEVER;
  }
  return result.url;
});

const atLeastOneField = (value: object) => Object.keys(value).length > 0;
const atLeastOneFieldMessage = { message: "At least one field is required." };

export const createCompetitorSchema = z.strictObject({
  name: z.string().trim().min(1).max(120),
  websiteUrl: webUrlSchema.nullable().optional(),
  notes: z.string().trim().max(5000).optional(),
});

export const updateCompetitorSchema = z
  .strictObject({
    name: z.string().trim().min(1).max(120),
    websiteUrl: webUrlSchema.nullable(),
    notes: z.string().trim().max(5000),
    isActive: z.boolean(),
  })
  .partial()
  .refine(atLeastOneField, atLeastOneFieldMessage);

export const createPageSchema = z.strictObject({
  url: monitoredUrlSchema,
  label: z.string().trim().max(200).optional(),
  category: z.enum(INTELLIGENCE_CATEGORIES),
  checkIntervalHours: z.number().int().min(1).max(720).optional(),
});

// The URL is fixed once a page exists; a different address is a different page.
export const updatePageSchema = z
  .strictObject({
    label: z.string().trim().max(200),
    category: z.enum(INTELLIGENCE_CATEGORIES),
    checkIntervalHours: z.number().int().min(1).max(720),
    isActive: z.boolean(),
  })
  .partial()
  .refine(atLeastOneField, atLeastOneFieldMessage);

export type LoginRequest = z.infer<typeof loginRequestSchema>;
export type CreateCompetitorInput = z.infer<typeof createCompetitorSchema>;
export type UpdateCompetitorInput = z.infer<typeof updateCompetitorSchema>;
export type CreatePageInput = z.infer<typeof createPageSchema>;
export type UpdatePageInput = z.infer<typeof updatePageSchema>;

// Model output. Unknown keys are dropped; everything else must match exactly.
export const FINDING_CATEGORIES = [
  "pricing",
  "product",
  "messaging",
  "integration",
  "other",
  "none",
] as const;
export const TOOL_NAMES = [
  "get_previous_findings",
  "get_recent_changes",
  "get_text_excerpt",
] as const;

export const findingSchema = z.object({
  significant: z.boolean(),
  category: z.enum(FINDING_CATEGORIES),
  title: z.string().trim().min(1).max(160),
  observed_change: z.string().trim().min(1).max(800),
  interpretation: z.string().trim().max(1000),
  potential_impact: z.string().trim().max(800),
  priority: z.enum(["low", "medium", "high"]),
  confidence: z.number().min(0).max(1),
  uncertainty: z.string().trim().max(800),
  evidence: z
    .array(
      z.object({
        source: z.enum(["before", "after"]),
        quote: z.string().trim().min(3).max(300),
      }),
    )
    .max(6),
});

export const analysisStepSchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("call_tool"),
    tool: z.enum(TOOL_NAMES),
    arguments: z.record(z.string(), z.unknown()).default({}),
  }),
  z.object({ action: z.literal("final"), finding: findingSchema }),
]);

export const toolArgumentSchemas = {
  get_previous_findings: z.object({
    limit: z.number().int().min(1).max(5).default(3),
  }),
  get_recent_changes: z.object({
    limit: z.number().int().min(1).max(8).default(5),
  }),
  get_text_excerpt: z.object({
    snapshot: z.enum(["before", "after"]),
    contains: z.string().trim().min(2).max(60),
    max_chars: z.number().int().min(100).max(800).default(500),
  }),
} as const;

export const analyzeRequestSchema = z.strictObject({
  force: z.boolean().optional(),
});

export type Finding = z.infer<typeof findingSchema>;
export type AnalysisStep = z.infer<typeof analysisStepSchema>;

// Human review of an analysis. Each action is appended to the history; the newest one is the current state.
export const REVIEW_STATES = [
  "pending",
  "approved",
  "rejected",
  "needs_review",
] as const;
export type ReviewState = (typeof REVIEW_STATES)[number];
// Keep in step with the rejection trigger in migration 0004.
export const MIN_REJECTION_NOTE_LENGTH = 5;

export const reviewRequestSchema = z
  .strictObject({
    state: z.enum(REVIEW_STATES),
    note: z.string().trim().max(5000).default(""),
  })
  .refine(
    (value) =>
      value.state !== "rejected" ||
      value.note.length >= MIN_REJECTION_NOTE_LENGTH,
    {
      message: `A rejection needs a reason of at least ${MIN_REJECTION_NOTE_LENGTH} characters.`,
      path: ["note"],
    },
  );

// Query-string values arrive as text; these helpers accept plain positive integers and "true" or "false" only.
const idParam = z
  .string()
  .regex(/^[1-9]\d{0,11}$/)
  .transform(Number);
const flagParam = z
  .enum(["true", "false"])
  .transform((value) => value === "true");

export const reviewQuerySchema = z.strictObject({
  state: z.enum(REVIEW_STATES).optional(),
  priority: z.enum(["low", "medium", "high"]).optional(),
  category: z.enum(FINDING_CATEGORIES).optional(),
  competitorId: idParam.optional(),
  pageId: idParam.optional(),
  includeMinor: flagParam.optional(),
  includeSuperseded: flagParam.optional(),
  limit: idParam
    .refine((value) => value <= 100, { message: "Use a limit of 100 or less." })
    .optional(),
  before: idParam.optional(),
});

export const reviewSummaryQuerySchema = z.strictObject({
  includeMinor: flagParam.optional(),
  includeSuperseded: flagParam.optional(),
});

export type ReviewRequest = z.infer<typeof reviewRequestSchema>;
