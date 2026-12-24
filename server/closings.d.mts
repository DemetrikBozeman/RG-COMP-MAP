export declare const CLASSIFICATIONS: Record<'standard' | 'jv', string>;
export declare const DEFAULT_OPTIONS: { worked: string[]; differently: string[] };
export declare const OTHER: string;
export declare const FIELD_ORDER: string[];
export declare const STEPS: string[];
export declare const STEP_OF: Record<string, string>;
export declare function validDate(v: unknown): boolean;
export declare function daysToClose(contractDate: string | null | undefined, closeDate: string | null | undefined): number | null;
export declare function kpiExclusion(rec: { status?: string | null; contractDate?: string | null; closeDate?: string | null }): string | null;
export declare function lessonText(v: unknown): string | null;
export interface ClosingInput {
  address?: string | null; lon?: number | null; lat?: number | null; propertyType?: string | null; beds?: number | null; baths?: number | null; sqft?: number | null; tier?: string | null;
  contractDate?: string | null; closeDate?: string | null; contractPrice?: number | null; dispoPrice?: number | null; assignmentFee?: number | null; leadSource?: string | null; evidence?: string | null;
  photoCount?: number; worked?: { choice?: string | null; other?: string | null; legacy?: boolean } | null; differently?: { choice?: string | null; other?: string | null; legacy?: boolean } | null;
  classification?: string | null; jvPartner?: { contactId?: string | null; name?: string | null; create?: { name?: string; email?: string; phone?: string } | null } | null; jvPartnerFee?: number | null;
}
export declare function closingProblems(r: ClosingInput, opts?: { options?: { worked: string[]; differently: string[] } }): Record<string, string>;
