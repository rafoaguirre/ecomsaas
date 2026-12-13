/**
 * Optional order display data. Missing or unavailable names return null.
 * This lookup never authorizes a request or loads account preferences.
 */
export interface CustomerNameReader {
  findDisplayName(userId: string): Promise<string | null>;
}
