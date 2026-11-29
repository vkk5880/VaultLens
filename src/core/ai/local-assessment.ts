import {z} from 'zod';
export const localAssessmentSchema=z.object({
 intent:z.enum(['chat','retrieve','calculate','extract','current-info','clarify']),
 searchTerms:z.array(z.string().trim().min(1).max(256)).max(8),
 filters:z.array(z.object({field:z.enum(['kind','tag','date']),value:z.string().min(1).max(128)}).strict()).max(8),
 needsCurrentInfo:z.boolean(),needsTool:z.boolean(),sensitivity:z.enum(['public','private','unknown']),
 advisoryConfidence:z.number().int().min(0).max(100).optional(),rationale:z.string().max(256).optional(),
}).strict();
export type LocalAssessment=z.infer<typeof localAssessmentSchema>;
export function assessment(input:unknown):LocalAssessment|null{
 const parsed=localAssessmentSchema.safeParse(input);return parsed.success?parsed.data:null;
}
