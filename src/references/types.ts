/** Reference board types and interfaces. */

/** Status of a reference through its lifecycle. */
export type ReferenceStatus = 'new' | 'briefed' | 'applied';

/** A reference as read from the files in the references folder. */
export interface Reference {
  /** Reference number (1, 2, ...; shown zero-padded to two digits). */
  number: number;
  /** Name part of the file, e.g. "factory-cutaway". */
  name: string;
  /** Status: new (brief is still the stub) → briefed → applied. */
  status: ReferenceStatus;
  /** Date added: the brief's "Added" line, else the image's file date (YYYY-MM-DD). */
  addedAt: string;
  /** Issues filed for this reference, from the brief's "Issues" line. */
  issueNumbers: number[];
  /** Image file name inside the references folder. */
  imageFile: string;
  /** Brief file name inside the references folder (may not exist for hand-added images). */
  briefFile: string;
}

/** Result of adding a reference to a references folder. */
export interface AddReferenceResult {
  number: number;
  name: string;
  /** Image file name inside the references folder. */
  imagePath: string;
  /** Brief file name inside the references folder. */
  briefPath: string;
  message: string;
}
