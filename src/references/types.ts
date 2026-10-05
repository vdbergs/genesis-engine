/** Reference board types and interfaces. */

/** Status of a reference through its lifecycle. */
export type ReferenceStatus = 'new' | 'briefed' | 'applied';

/** Metadata about a reference. */
export interface Reference {
  /** Reference number (01, 02, etc). */
  number: number;
  /** Filename without extension (e.g., "factory-cutaway"). */
  name: string;
  /** Status: new → briefed → applied. */
  status: ReferenceStatus;
  /** ISO timestamp when added. */
  addedAt: string;
  /** Issues filed for this reference (issue numbers). */
  issueNumbers: number[];
  /** Brief completion status. */
  briefComplete: boolean;
  /** Style guide/asset list updated. */
  stylesUpdated: boolean;
}

/** Result of adding a reference. */
export interface AddReferenceResult {
  number: number;
  name: string;
  imagePath: string;
  briefPath: string;
  message: string;
}
